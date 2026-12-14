import type * as THREE from "three";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import type { KTX2LoaderWorkerConfig } from "three/examples/jsm/loaders/KTX2Loader.js";
import type { GLTFLoaderPlugin, GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { withBasePath } from "@/lib/base-path";
import { isXboxBrowser } from "@/lib/browser-support";
import { deviceGpuClass } from "@/lib/render/gpu-health";
import { mobileClassGpu } from "@/lib/vr/headset";

/**
 * GPU-compressed circuit textures: KTX2 files with Basis Universal data (scripts/tracks/ktx2-track-textures.mjs), which
 * the GPU keeps compressed. A WebP texture takes 4 bytes per texel on the GPU; the transcoded ones take half a byte
 * (opaque) or one (with alpha, and normal maps).
 *
 * Phones and tablets (the same test that starts them on Medium graphics: a coarse primary pointer, touch-input.ts)
 * transcode ETC1S to ETC2 and UASTC to ASTC, which take any texture size.
 *
 * Desktops transcode to the BC formats every desktop GPU has: ETC1S to BC1 (BC3 with alpha), UASTC to BC7
 * (`WEBGL_compressed_texture_s3tc` / `EXT_texture_compression_bptc`, WebGPU's `texture-compression-bc`). BC works in
 * 4 x 4 blocks, and WebGL takes a mip level only when its sides are multiples of 4 (or 1 or 2 below level 0), which
 * many textures of the phone builds aren't (Grobnik's 597 x 597; WebGPU asks it of level 0 only). Each texture is
 * sorted by its KTX2 header before it is transcoded: one whose sizes don't fit goes to ETC2/ASTC where WebGL has them
 * (Apple silicon), and to plain RGBA otherwise (the memory of its WebP texture, no worse than before; WebGPU wants
 * block-sized textures in every compressed format). Desktop builds made with `--desktop`
 * have only block-friendly sizes. A desktop without BC loads the WebP files.
 *
 * The transcoder (public/basis/, the copy that ships with three) runs in workers, which hold a WebAssembly heap that
 * never shrinks: a circuit load acquires the loader, and the last release frees the workers once its textures are in.
 * Each new loader first transcodes a 4 x 4 texture (ktx2Ready): a transcoder that can't start (a corrupt or blocked
 * .wasm aborts its worker, and the textures would never arrive) sends that load and every later one to WebP.
 *
 * `?ktx2=off` loads the WebP files; `?ktx2=on` loads KTX2 the phones' way on any device with ETC2 or ASTC (a desktop,
 * for testing); `?ktx2=etc` or `astc` does that with one format only. `?ktx2=bc` takes the desktops' way on any
 * device; `?ktx2=bc7` does that with BC7 for every texture (twice BC1's memory); `?ktx2=bc-only` without ETC2/ASTC
 * (a Windows or Linux desktop's set, to test on a Mac). `?ktx2res=2k|4k` picks the desktop
 * texture set whatever the graphics preset (ktx2HiresWanted).
 */

type Ktx2Mode = "auto" | "on" | "off" | "etc" | "astc" | "bc" | "bc7" | "bc-only";

let renderer: THREE.WebGLRenderer | null = null;
/** The session's preset asks for the 4K desktop textures (High, Ultra) */
let hiresPreset = false;
let loader: KTX2Loader | null = null;
let ready: Promise<void> | null = null;
let users = 0;
/** The transcoder failed its probe once: this page loads WebP from then on */
let transcoderFailed = false;

/** A 4 x 4 ETC1S texture, transcoded once per loader before a circuit's textures are trusted to arrive */
const PROBE_KTX2 = "q0tUWCAyMLsNChoKAAAAAAEAAAAEAAAABAAAAAAAAAAAAAAAAQAAAAEAAAABAAAAaAAAACwAAACUAAAAJAAAALgAAAAAAAAAgQAAAAAAAAA5AQAAAAAAAAEAAAAAAAAAAAAAAAAAAAAsAAAAAAAAAAIAKACjAQIAAwMAAAgAAAAAAAAAAAA/AAAAAAAAAAAA/////x8AAABLVFh3cml0ZXIAQmFzaXMgVW5pdmVyc2FsIDIuNTAAAAEAAQApAAAABQAAACsAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAABwAQAAAAAAAACBJgIAAAAAABAnAgAJgAAAAAAABAFwAwAAAAAAAAyCPxVrQoAAMFEAAAAAAAA8l8tAJgAAAAAAABACAATAAIAAAAAiAHABAAAAAAAAAIIAAA=";
/** How long the probe may take once the transcoder has downloaded (ms) */
const PROBE_MS = 5_000;

function probe(next: KTX2Loader): Promise<void> {
  const bytes = Uint8Array.from(atob(PROBE_KTX2), (c) => c.charCodeAt(0));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the KTX2 transcoder did not answer")), PROBE_MS);
    next.parse(
      bytes.buffer,
      (texture) => {
        clearTimeout(timer);
        texture.dispose();
        resolve();
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * The renderer whose GPU formats the transcoder targets (the drive session's: a WebGLRenderer or three's
 * WebGPURenderer, which KTX2Loader.detectSupport tells apart), and whether its preset wants the 4K desktop textures
 */
export function setKtx2Renderer(next: THREE.WebGLRenderer | null, hires = false): void {
  renderer = next;
  hiresPreset = hires;
}

function ktx2Mode(): Ktx2Mode {
  if (typeof window === "undefined") return "off";
  const value = new URLSearchParams(window.location.search).get("ktx2");
  return value === "off" || value === "on" || value === "etc" || value === "astc" || value === "bc" || value === "bc7" || value === "bc-only" ? value : "auto";
}

/** Whether this page takes the desktops' way (BC) rather than the phones' (ETC2 / ASTC) */
function desktopWay(mode: Ktx2Mode): boolean {
  return mode === "bc" || mode === "bc7" || mode === "bc-only" || (mode === "auto" && !mobileClassGpu());
}

/** Tight memory container or CPU software rasteriser (Xbox Edge UWP, Microsoft Basic Render Driver / SwiftShader) */
const isConstrainedKtx2Device = (): boolean => isXboxBrowser() || deviceGpuClass() === "software";

/**
 * Whether a circuit load should try its 4K desktop textures first (ktx2-models.ts `hires`): the desktops' way on
 * High or Ultra, or `?ktx2res=4k`; `?ktx2res=2k` keeps the standard set
 */
export function ktx2HiresWanted(): boolean {
  const mode = ktx2Mode();
  if (!renderer || mode === "off" || transcoderFailed || !desktopWay(mode)) return false;
  const res = new URLSearchParams(window.location.search).get("ktx2res");
  if (res === "4k") return true;
  if (res === "2k" || isConstrainedKtx2Device()) return false;
  return hiresPreset;
}

/** KTX2 header fields (KTX 2.0, section 3.1) the desktop loader sorts a texture by */
function ktx2Header(buffer: ArrayBuffer): { vkFormat: number; width: number; height: number; levels: number; etc1s: boolean } | null {
  if (buffer.byteLength < 48) return null;
  const v = new DataView(buffer);
  return {
    vkFormat: v.getUint32(12, true),
    width: v.getUint32(20, true),
    height: v.getUint32(24, true),
    levels: Math.max(1, v.getUint32(40, true)),
    // Supercompression 1 is BasisLZ, which only ETC1S uses; UASTC is uncompressed or Zstandard
    etc1s: v.getUint32(44, true) === 1,
  };
}

/**
 * Whether a texture's mip levels fit 4 x 4 blocks the way the API takes them: WebGL wants every level's sides in
 * multiples of 4 (1 or 2 below level 0), WebGPU only level 0's
 */
export function bcFriendlySize(width: number, height: number, levels: number, webgpu = false): boolean {
  for (let level = 0; level < (webgpu ? 1 : levels); level++) {
    const fits = (side: number) => side % 4 === 0 || (level > 0 && side <= 2);
    if (!fits(Math.max(1, width >> level)) || !fits(Math.max(1, height >> level))) return false;
  }
  return true;
}

type DesktopTarget = "etc1s" | "uastc" | "any";
type CreateTexture = (buffer: ArrayBuffer, config?: object) => Promise<THREE.Texture>;

/**
 * Worker count per transcoder pool, scaled to the machine's logical cores so a 4-core laptop isn't flooded with up to
 * 8 Basis WASM threads alongside the main thread, GPU process and simulation worker (#381). On memory-constrained
 * environments (Xbox Edge's ~1 GB UWP container, whose 8-16 logical cores would otherwise spawn up to 8 Basis WASM
 * heaps that never shrink until release), cap each pool to 1 worker.
 */
export function ktx2WorkerLimit(
  target: DesktopTarget | "phone",
  cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4,
  constrained = isConstrainedKtx2Device(),
): number {
  if (constrained) return 1;
  const n = Number.isFinite(cores) && cores > 0 ? cores : 4;
  if (target === "etc1s" || target === "phone") return n <= 4 ? 2 : n <= 8 ? 3 : 4;
  return n <= 8 ? 1 : 2;
}

/**
 * The desktops' KTX2 loader: sends each texture to one of up to three transcoders, each set up for one target
 * (KTX2Loader picks a texture's format from its file's set of GPU formats alone): ETC1S to BC1/BC3 (BC7 under
 * `?ktx2=bc7` or without S3TC), UASTC to BC7 (BC3 without BPTC), and a texture whose sizes BC can't take to
 * ETC2/ASTC (WebGL) or plain RGBA. A transcoder starts with its first texture; the ETC1S one at once (init, the probe).
 * three warns about several active KTX2 loaders when a second one starts; that is these, and expected.
 */
class DesktopKtx2Loader extends KTX2Loader {
  private readonly children = new Map<DesktopTarget, KTX2Loader>();

  constructor(
    private readonly device: KTX2LoaderWorkerConfig,
    private readonly bc7Everywhere: boolean,
    private readonly webgpu: boolean
  ) {
    super();
  }

  private child(target: DesktopTarget): KTX2Loader {
    const d = this.device;
    // When ETC1S and UASTC share the exact same format set (BC7 everywhere, or only one of S3TC/BPTC), reuse one pool
    const key: DesktopTarget =
      target === "uastc" && (this.bc7Everywhere || !d.dxtSupported || !d.bptcSupported) ? "etc1s" : target;
    let next = this.children.get(key);
    if (next) return next;
    const none = { ...d, astcSupported: false, astcHDRSupported: false, etc1Supported: false, etc2Supported: false, dxtSupported: false, bptcSupported: false, pvrtcSupported: false };
    const config: KTX2LoaderWorkerConfig =
      key === "etc1s"
        ? { ...none, dxtSupported: d.dxtSupported, bptcSupported: d.bptcSupported && (this.bc7Everywhere || !d.dxtSupported) }
        : key === "uastc"
          ? { ...none, dxtSupported: d.dxtSupported, bptcSupported: d.bptcSupported }
          : this.webgpu
            ? none
            : { ...none, etc2Supported: d.etc2Supported, astcSupported: d.astcSupported };
    next = new KTX2Loader().setTranscoderPath(this.transcoderPath).setWorkerLimit(ktx2WorkerLimit(key));
    next.workerConfig = config;
    this.children.set(key, next);
    return next;
  }

  override init(): Promise<void> {
    return this.child("etc1s").init();
  }

  override dispose(): this {
    for (const c of this.children.values()) c.dispose();
    this.children.clear();
    return this;
  }

  /** KTX2Loader.parse hands every texture's bytes to this (three's own, undocumented, hook) */
  _createTexture(buffer: ArrayBuffer): Promise<THREE.Texture> {
    const h = ktx2Header(buffer);
    const target: DesktopTarget = !h || (h.vkFormat === 0 && !bcFriendlySize(h.width, h.height, h.levels, this.webgpu)) ? "any" : h.etc1s ? "etc1s" : "uastc";
    const create = (this.child(target) as unknown as { _createTexture: CreateTexture })._createTexture;
    return create.call(this.child(target), buffer);
  }
}

/** The phones' loader: ETC2 and ASTC only (they take any texture size, which the phone builds keep) */
function phoneLoader(mode: Ktx2Mode): KTX2Loader | null {
  const next = new KTX2Loader().setTranscoderPath(withBasePath("/basis/")).setWorkerLimit(ktx2WorkerLimit("phone")).detectSupport(renderer!);
  const config = next.workerConfig;
  config.bptcSupported = config.dxtSupported = config.etc1Supported = config.pvrtcSupported = false;
  if (mode === "etc") config.astcSupported = false;
  if (mode === "astc") config.etc2Supported = false;
  return config.astcSupported || config.etc2Supported ? next : null;
}

/** The desktops' loader, or null without BC (such a desktop loads WebP) */
function desktopLoader(mode: Ktx2Mode): KTX2Loader | null {
  const device = new KTX2Loader().detectSupport(renderer!).workerConfig;
  const webgpu = (renderer as unknown as { isWebGPURenderer?: boolean }).isWebGPURenderer === true;
  // three uploads an sRGB colour texture in S3TC only through this extension (else no format at all, nothing to see)
  if (!webgpu && !renderer!.extensions.has("WEBGL_compressed_texture_s3tc_srgb")) device.dxtSupported = false;
  if (mode === "bc-only") device.etc2Supported = device.astcSupported = false;
  if (!device.dxtSupported && !device.bptcSupported) return null;
  const next = new DesktopKtx2Loader({ ...device }, mode === "bc7", webgpu).setTranscoderPath(withBasePath("/basis/"));
  next.workerConfig = { ...device };
  return next;
}

/**
 * The KTX2 loader for a circuit load, or null when this device should load the WebP files: no renderer yet,
 * `?ktx2=off`, a transcoder that failed before, or none of the GPU formats its way needs (a phone without ETC2 and
 * ASTC, a desktop without BC). Starts fetching the transcoder at once, alongside the model. Pair with releaseKtx2Loader.
 */
export function acquireKtx2Loader(): KTX2Loader | null {
  const mode = ktx2Mode();
  if (!renderer || mode === "off" || transcoderFailed) return null;
  if (!loader) {
    const next = desktopWay(mode) ? desktopLoader(mode) : phoneLoader(mode);
    if (!next) return null;
    ready = next.init().then(() => probe(next));
    ready.catch((err) => {
      // A loader released before its probe answered was disposed, not broken
      if (loader !== next) return;
      transcoderFailed = true;
      console.warn("KTX2 textures are off for this page:", err);
    });
    loader = next;
  }
  users++;
  return loader;
}

/** Ends an acquireKtx2Loader; the last one frees the transcoder's workers */
export function releaseKtx2Loader(): void {
  if (users === 0) return;
  users--;
  if (users === 0 && loader) {
    loader.dispose();
    loader = null;
    ready = null;
  }
}

/**
 * Settles once the current loader's transcoder has transcoded the probe; rejects if it can't. A load that depends on
 * the transcoder waits for it alongside its own, so a transcoder that never answers fails the load instead of leaving
 * it waiting.
 */
export function ktx2Ready(): Promise<void> {
  return ready ?? Promise.reject(new Error("no KTX2 loader"));
}

/** The KTX2 loader while a circuit load holds it (gltf-loader.ts gives it to every GLTFLoader) */
export function activeKtx2Loader(): KTX2Loader | null {
  return loader;
}

/**
 * Fails a model's load when one of its KTX2 textures didn't load. GLTFLoader turns a texture that fails into a
 * missing one (null) and loads the model without it; a circuit that loses its textures this way should load its WebP
 * model instead. Only textures the load asked for are checked: an unused one is never loaded.
 */
export function ktx2TextureCheck(parser: GLTFParser): GLTFLoaderPlugin {
  return {
    name: "LC_ktx2_texture_check",
    afterRoot: async () => {
      const json = parser.json as { images?: { mimeType?: string }[]; textures?: { extensions?: Record<string, { source?: number }> }[] };
      const cache = (parser as unknown as { cache: { get(key: string): Promise<unknown> | undefined } }).cache;
      const pending: Promise<unknown>[] = [];
      (json.textures ?? []).forEach((tex, i) => {
        const image = tex.extensions?.KHR_texture_basisu?.source;
        if (image === undefined || json.images?.[image]?.mimeType !== "image/ktx2") return;
        const texture = cache.get(`texture:${i}`);
        if (texture) pending.push(texture);
      });
      if (!pending.length) return;
      const failed = (await Promise.all(pending)).filter((t) => !t).length;
      if (failed) throw new Error(`${failed} of ${pending.length} KTX2 textures did not load`);
    },
  };
}

const NO_TEXELS = new Uint8Array(0);

/** Called by three once a texture is on the GPU: the texture lets go of its transcoded copy */
function releaseTexels(texture: THREE.Texture): void {
  const t = texture as THREE.CompressedTexture;
  // New mip objects: a clone of this texture (another sampler) still holds the old ones until its own upload
  t.mipmaps = t.mipmaps.map((m) => ({ width: m.width, height: m.height, data: NO_TEXELS })) as typeof t.mipmaps;
  t.onUpdate = null;
}

/**
 * Lets a model's KTX2 textures drop their transcoded data once the GPU has it. three keeps a compressed texture's mip
 * data in memory after the upload, which on a phone is the tab's own memory (Monaco: about 110 MB in the iOS
 * simulator's Safari) on top of the GPU's copy. Only a lost and restored WebGL context would need the data again; the
 * game doesn't restore a lost context, so such a texture would stay black until the circuit is loaded again.
 */
export function ktx2ReleaseTexels(): GLTFLoaderPlugin {
  return {
    name: "LC_ktx2_release_texels",
    afterRoot: async (result) => {
      for (const scene of result.scenes) {
        scene.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            for (const v of Object.values(m)) {
              const t = v as THREE.CompressedTexture | null;
              if (t?.isCompressedTexture && t.userData.mimeType === "image/ktx2") t.onUpdate = releaseTexels;
            }
          }
        });
      }
    },
  };
}
