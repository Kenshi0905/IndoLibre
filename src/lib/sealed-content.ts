import { unmaskContentKeys } from "@/lib/content-key-mask";

/**
 * Sealed hosted models (docs/HOSTED-CONTENT.md). The car, cockpit and circuit GLBs on librecorsa.org's R2 bucket go up
 * sealed (scripts/site/upload-hosted.mjs): AES-256-GCM over the gzip-compressed GLB, so a copied file (from the site,
 * the service worker's cache or the desktop app's) doesn't open in a 3D tool. The game opens them here, with the key
 * the build was given (LIBRECORSA_CONTENT_KEY, masked into the bundle by next.config.ts), and hands the GLB on to the
 * loader as before. Every GLB passes through here (render/gltf-loader.ts): one without the seal's magic, such as the
 * repository's own files, a developer's plain files in public/ and players' mod packages, is used as it is.
 *
 * The container (scripts/lib/content-seal.mjs seals it): "LCE1", the format version, a key id byte, a 12-byte IV,
 * then the ciphertext with its 16-byte tag; the first 18 bytes are the cipher's additional data.
 *
 * This deters copying. It doesn't stop a determined person: the key is in every build that can open the files.
 */

const MAGIC = [0x4c, 0x43, 0x45, 0x31]; // "LCE1"
const VERSION = 1;
const HEADER_BYTES = 18;
const TAG_BYTES = 16;
/** Bytes handed to the decompressor at a time */
const INFLATE_SLICE = 1 << 20;

/**
 * Why a sealed file didn't open: "no-key" (a build without the content key, as a clone builds), "no-crypto" (no
 * WebCrypto: a page over plain http on a LAN address rather than https or localhost), "wrong-key" (sealed with a key
 * this build doesn't have), "damaged" (cut short or altered), "format" (a newer container than this build reads)
 */
export type SealedProblem = "no-key" | "no-crypto" | "wrong-key" | "damaged" | "format";

export class SealedContentError extends Error {
  constructor(
    readonly problem: SealedProblem,
    message: string
  ) {
    super(message);
    this.name = "SealedContentError";
  }
}

/** A content key, ready for WebCrypto, with the id byte containers name it by */
export interface ContentKey {
  id: number;
  key: CryptoKey;
}

let lastProblem: SealedProblem | null = null;

/** Why the last sealed file this page couldn't open failed (null when none failed): the loading screen says so */
export function sealedContentProblem(): SealedProblem | null {
  return lastProblem;
}

/** Whether these bytes are a sealed container (by its magic) */
export function isSealed(data: ArrayBuffer | ArrayBufferView): boolean {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.length < HEADER_BYTES + TAG_BYTES) return false;
  return MAGIC.every((b, i) => bytes[i] === b);
}

const subtle = (): SubtleCrypto | null => (typeof crypto !== "undefined" && crypto.subtle ? crypto.subtle : null);

/** Raw 32-byte keys as WebCrypto keys (not extractable), each with its id byte */
export async function importContentKeys(raw: readonly Uint8Array[]): Promise<ContentKey[]> {
  const s = subtle();
  if (!s) return [];
  return Promise.all(
    raw.map(async (bytes) => {
      const material = new Uint8Array(bytes);
      const id = new Uint8Array(await s.digest("SHA-256", material))[0];
      const key = await s.importKey("raw", material, { name: "AES-GCM" }, false, ["decrypt"]);
      material.fill(0);
      return { id, key };
    })
  );
}

let bundled: Promise<ContentKey[]> | null = null;

/** The build's own keys (none in a build without LIBRECORSA_CONTENT_KEY) */
function bundledKeys(): Promise<ContentKey[]> {
  if (!bundled) {
    const raw = unmaskContentKeys(process.env.LC_CONTENT_SEAL);
    bundled = importContentKeys(raw);
    for (const key of raw) key.fill(0);
  }
  return bundled;
}

function fail(problem: SealedProblem, message: string): never {
  lastProblem = problem;
  throw new SealedContentError(problem, message);
}

/** The gzip stream's contents, sized from its trailer (the size mod 2^32, which a GLB never reaches) */
async function gunzip(gz: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === "undefined") {
    // Browsers before DecompressionStream (Safari 16.3 and older): three's copy of fflate
    const { gunzipSync } = await import("three/examples/jsm/libs/fflate.module.js");
    const out = gunzipSync(gz);
    return out.byteOffset === 0 && out.byteLength === out.buffer.byteLength ? (out.buffer as ArrayBuffer) : out.slice().buffer;
  }
  const size = new DataView(gz.buffer, gz.byteOffset + gz.byteLength - 4, 4).getUint32(0, true);
  const inflate = new DecompressionStream("gzip");
  const writer = inflate.writable.getWriter();
  // Fed in slices while the output is read, so neither side waits on the other
  const writing = (async () => {
    for (let at = 0; at < gz.byteLength; at += INFLATE_SLICE) {
      await writer.ready;
      await writer.write(gz.subarray(at, at + INFLATE_SLICE));
    }
    await writer.close();
  })();
  writing.catch(() => {});
  const out = new Uint8Array(size);
  let filled = 0;
  const reader = inflate.readable.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (filled + value.byteLength > out.byteLength) throw new Error("longer than its gzip trailer says");
      out.set(value, filled);
      filled += value.byteLength;
    }
  } catch (err) {
    // Lets the writing side go too, rather than leaving it waiting for a reader
    await reader.cancel().catch(() => {});
    throw err;
  }
  await writing;
  if (filled !== out.byteLength) throw new Error("shorter than its gzip trailer says");
  return out.buffer;
}

/**
 * The file in `data`, opened: a sealed container is decrypted and decompressed; anything else comes back as it is.
 * `keys` replaces the build's own (the verify suite). Rejects with a SealedContentError when a sealed file can't be
 * opened.
 */
export async function openSealed(data: ArrayBuffer, keys?: readonly ContentKey[]): Promise<ArrayBuffer> {
  if (!isSealed(data)) return data;
  const started = typeof performance !== "undefined" ? performance.now() : 0;
  const head = new Uint8Array(data, 0, HEADER_BYTES);
  if (head[4] !== VERSION) fail("format", `a sealed model of format ${head[4]}: this build of LibreCorsa reads format ${VERSION}; reload the page for the newest build`);
  const s = subtle();
  if (!s) fail("no-crypto", "a sealed model can't be opened on this page: WebCrypto needs https or localhost (this page is on plain http)");
  const ring = keys ?? (await bundledKeys());
  if (!ring.length) fail("no-key", "a sealed model can't be opened: this build of LibreCorsa has no content key (LIBRECORSA_CONTENT_KEY, docs/HOSTED-CONTENT.md)");
  const candidates = ring.filter((k) => k.id === head[5]);
  if (!candidates.length) fail("wrong-key", "a sealed model was sealed with a key this build of LibreCorsa doesn't have");

  const iv = new Uint8Array(data, 6, 12);
  const additionalData = new Uint8Array(data, 0, HEADER_BYTES);
  const body = new Uint8Array(data, HEADER_BYTES);
  let compressed: ArrayBuffer | null = null;
  for (const { key } of candidates) {
    try {
      compressed = await s.decrypt({ name: "AES-GCM", iv, additionalData, tagLength: TAG_BYTES * 8 }, key, body);
      break;
    } catch {
      // Another key with the same id byte, or a damaged file
    }
  }
  if (!compressed) fail("damaged", "a sealed model is damaged (cut short or altered), or sealed with another key");
  let plain: ArrayBuffer;
  try {
    plain = await gunzip(new Uint8Array(compressed));
  } catch (err) {
    fail("damaged", `a sealed model's contents don't decompress: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof performance !== "undefined" && typeof performance.measure === "function") {
    try {
      performance.measure("librecorsa:open-sealed", { start: started, detail: { sealedBytes: data.byteLength, bytes: plain.byteLength } });
    } catch {
      // A browser without measure options
    }
  }
  return plain;
}
