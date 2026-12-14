/**
 * How the content keys (docs/HOSTED-CONTENT.md) reach the game's bundle: next.config.ts masks LIBRECORSA_CONTENT_KEY
 * into LC_CONTENT_SEAL, and the game unmasks it here (sealed-content.ts). A mask, not a lock: anyone who reads the
 * bundle and this file gets the key back. It only keeps the key from being a plain string to search the bundle for.
 */

const KEY_BYTES = 32;

/** The mask's bytes for the key at `index`: a fixed xorshift32 stream */
function maskStream(index: number): Uint8Array {
  let s = (0x6c63_6b31 ^ Math.imul(index + 1, 0x9e37_79b9)) >>> 0 || 1;
  const out = new Uint8Array(KEY_BYTES);
  for (let i = 0; i < KEY_BYTES; i++) {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    out[i] = s & 0xff;
  }
  return out;
}

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Each key xor its mask, base64, joined with "." and reversed */
function xorEach(keys: readonly Uint8Array[]): string {
  return keys
    .map((key, i) => {
      const mask = maskStream(i);
      return toBase64(key.map((b, j) => b ^ mask[j]));
    })
    .join(".")
    .split("")
    .reverse()
    .join("");
}

/**
 * The bundle's form of LIBRECORSA_CONTENT_KEY (base64 keys, comma- or space-separated; "" when unset). Throws on a
 * key that isn't 32 bytes, so a mistyped secret stops the build rather than shipping a build that can't open anything.
 */
export function maskContentKeys(raw: string | undefined): string {
  const parts = (raw ?? "").split(/[\s,]+/).filter(Boolean);
  const keys = parts.map((part, i) => {
    let key: Uint8Array;
    try {
      key = fromBase64(part);
    } catch {
      throw new Error(`LIBRECORSA_CONTENT_KEY: key ${i + 1} is not base64`);
    }
    if (key.length !== KEY_BYTES) throw new Error(`LIBRECORSA_CONTENT_KEY: key ${i + 1} is ${key.length} bytes, expected ${KEY_BYTES}`);
    return key;
  });
  return xorEach(keys);
}

/** The keys from the bundle's LC_CONTENT_SEAL (none when it is empty or doesn't read) */
export function unmaskContentKeys(masked: string | undefined): Uint8Array[] {
  if (!masked) return [];
  try {
    return masked
      .split("")
      .reverse()
      .join("")
      .split(".")
      .map((part, i) => {
        const mask = maskStream(i);
        return fromBase64(part).map((b, j) => b ^ mask[j]);
      })
      .filter((key) => key.length === KEY_BYTES);
  } catch {
    return [];
  }
}
