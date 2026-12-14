import type * as THREE from "three";
import { rendererName } from "./gpu-health";
import { installMrtGuard, watchEmptyOutputs } from "./mrt-guard";
import { countContext, countDevice } from "./gpu-counters";
import { compileIdle } from "./compile-queue";
import { isStandaloneHeadset } from "../vr/headset";

/**
 * The renderer a session asked for in the address:
 * - `webgl` (default): today's WebGLRenderer, created synchronously in the session as before.
 * - `webgpu` (`?renderer=webgpu`): three's WebGPURenderer on a WebGPU device.
 * - `webgpu-gl` (`?renderer=webgpu-gl`): the same WebGPURenderer forced onto its WebGL2 backend, a measuring aid for
 *   whether one node-material code path could serve the WebGL players later.
 *
 * The WebGPU build of three is imported only for the last two, so WebGL players download nothing extra.
 */
export type RendererRequest = "webgl" | "webgpu" | "webgpu-gl";

export function requestedRenderer(search: string = typeof window !== "undefined" ? window.location.search : ""): RendererRequest {
  return rendererOverride(search) ?? "webgl";
}

/** The renderer the address names (`?renderer=webgl|webgpu|webgpu-gl`, a testing override over the preset), or null */
export function rendererOverride(search: string = typeof window !== "undefined" ? window.location.search : ""): RendererRequest | null {
  const value = new URLSearchParams(search).get("renderer");
  return value === "webgpu" || value === "webgpu-gl" || value === "webgl" ? value : null;
}

/**
 * The renderer a session starts on: the address's override when it names one; else WebGPU for the Ultra preset on a
 * desktop (phones, tablets and standalone VR headsets never run Ultra) whose WebGPU hasn't failed recently
 * (gpu-health.ts); else WebGL.
 */
export function rendererFor(
  quality: string,
  ctx: { override: RendererRequest | null; touch: boolean; webgpuFailedRecently: boolean; firefox?: boolean }
): RendererRequest {
  if (ctx.override) return ctx.override;
  return quality === "ultra" && !ctx.touch && !ctx.webgpuFailedRecently && !ctx.firefox ? "webgpu" : "webgl";
}

/**
 * Firefox: Ultra runs on WebGL there for now. Firefox 161's WebGPU on a Windows PC failed most of the scene's
 * pipelines ("Missing required 'format' member of GPUDepthStencilState"), left the objects they were for undrawn and
 * held the page for 16 s on the switch; it can't be reproduced here (no adapter in the test Firefox). `?renderer=webgpu`
 * still asks for it
 */
export function webgpuHeldBackInFirefox(userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : ""): boolean {
  return /\bFirefox\//.test(userAgent) && !/\bSeamonkey\//i.test(userAgent);
}

/**
 * The stripped-down "bare" scene: no post-processing chain, no physical sky or environment bake, no reflection probe,
 * no mirrors and no GPU pacing through WebGL fences. A prepared WebGPU renderer always runs bare until the ports land
 * (the WebGL-only pieces would fail there); `?bare` asks for it on WebGL too, so the two renderers can be measured on
 * the same scene. A WebGPU request that falls back to WebGL gets the full scene. Sun shadows stay on.
 */
export function bareRequested(search: string = typeof window !== "undefined" ? window.location.search : ""): boolean {
  return new URLSearchParams(search).has("bare");
}

/** True for three's WebGPURenderer, on either of its backends (no import of the WebGPU build needed to ask) */
export function isWebGPURenderer(renderer: unknown): boolean {
  return Boolean(renderer && (renderer as { isWebGPURenderer?: boolean }).isWebGPURenderer);
}

/** The device features the later ports care about, as the device reports them */
const WATCHED_FEATURES = ["timestamp-query", "float32-filterable", "shader-f16", "texture-compression-bc", "texture-compression-astc"] as const;

export interface PreparedRenderer {
  /**
   * A WebGPURenderer, typed as the WebGLRenderer the session's helpers take. A prepared renderer always runs the bare
   * scene, so the session never hands it to a WebGL-only helper (the context, fences, the composer, the probe).
   */
  renderer: THREE.WebGLRenderer;
  backend: Exclude<RendererRequest, "webgl">;
  gpuName: string | null;
  /** Of WATCHED_FEATURES, those the device has (empty on the WebGL2 backend) */
  features: string[];
  /** Called once if the device goes (driver reset, GPU unplugged): the session treats it as a lost context */
  onDeviceLost(listener: (message: string) => void): void;
  /** Resolves when the GPU has finished the work handed to it so far */
  queueDone(): Promise<void>;
  /** The WebGPU-only builders (src/lib/render/webgpu/), loaded with the renderer */
  kit: import("./webgpu").WebGPUKit;
  /**
   * The session is done with the renderer (in place of `renderer.dispose()`): it is kept for the next session (a new
   * circuit, Ultra chosen again) with its device and every pipeline built, its state put back as it was made; or
   * disposed, when its device was lost or another renderer is kept already
   */
  release(): void;
}

const INIT_TIMEOUT_MS = 5000;

/**
 * One WebGPU renderer is kept for the page between sessions. A new circuit (the simulator mounts again), a restart or
 * Ultra chosen again after High used to make a new renderer and device: every node build and every pipeline was made
 * again from nothing (~400 pipelines on Monaco; on Windows each one goes WGSL -> HLSL -> DXC, so many seconds). The
 * kept one keeps its device and its pipelines (webgpu/pipeline-retention.ts); its node builds are dropped (they may
 * hold the last session's uniforms and textures) and its state is put back as made. A device that was lost is never
 * kept: the next session makes a new one (the loss handling and the WebGL fallback are as before).
 */
interface KeptRenderer {
  /** Backend, depth and HDR: what the renderer was made with */
  key: string;
  prepared: PreparedRenderer;
  /** A session runs on it now */
  busy: boolean;
  lost: () => boolean;
  /** Puts its state back as it was made (release); throws when it can't */
  reset: () => void;
  dispose: () => void;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}
let kept: KeptRenderer | null = null;
/** A kept renderer no session took again in this long goes (Ultra left for a lower preset and not chosen again) */
const KEPT_IDLE_MS = 120_000;
/** How long a new session waits for a precompile the last one left queued */
const KEPT_QUEUE_WAIT_MS = 8000;

/** `?renderer-reuse=off`: a new renderer per session, as before (to measure the difference) */
function reuseWanted(): boolean {
  return typeof window === "undefined" || new URLSearchParams(window.location.search).get("renderer-reuse") !== "off";
}

function dropKept(entry: KeptRenderer): void {
  if (entry.idleTimer !== undefined) clearTimeout(entry.idleTimer);
  if (kept === entry) kept = null;
  try {
    entry.dispose();
  } catch {
    // a lost device's renderer may refuse to go; nothing else holds it
  }
}

/** The kept renderer for `key`, made ready for a new session, or null */
async function takeKept(key: string): Promise<PreparedRenderer | null> {
  const entry = kept;
  if (!entry || entry.busy) return null;
  if (entry.lost() || entry.key !== key || !reuseWanted()) {
    dropKept(entry);
    return null;
  }
  entry.busy = true;
  if (entry.idleTimer !== undefined) clearTimeout(entry.idleTimer);
  entry.idleTimer = undefined;
  // A precompile the last session queued must finish before this one draws (compile-queue.ts holds its frames)
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([compileIdle(entry.prepared.renderer), new Promise<void>((resolve) => (timer = setTimeout(resolve, KEPT_QUEUE_WAIT_MS)))]);
  clearTimeout(timer);
  if (entry.lost()) {
    dropKept(entry);
    return null;
  }
  console.info("[gpu] WebGPU renderer kept from the last session: its pipelines are built");
  return entry.prepared;
}

/** The renderer state a session may change, read when it is made and put back on release */
function rendererState(renderer: Record<string, unknown> & { shadowMap: Record<string, unknown>; xr: { enabled: boolean }; info: { autoReset: boolean } }) {
  const keys = ["toneMapping", "toneMappingExposure", "outputColorSpace", "autoClear", "autoClearColor", "autoClearDepth", "autoClearStencil", "sortObjects", "localClippingEnabled", "lighting", "contextNode", "inspector"] as const;
  const own = Object.fromEntries(keys.map((k) => [k, renderer[k]]));
  const shadow = { enabled: renderer.shadowMap.enabled, type: renderer.shadowMap.type, autoUpdate: renderer.shadowMap.autoUpdate };
  const backend = renderer.backend as { trackTimestamp?: boolean };
  const trackTimestamp = backend.trackTimestamp;
  const xrEnabled = renderer.xr.enabled;
  const autoReset = renderer.info.autoReset;
  const clear = (renderer as unknown as { getClearColor(c: { r: number; g: number; b: number }): unknown; getClearAlpha(): number });
  // (three copies its clear colour into the one passed: anything with `copy` will do)
  const clearColor = {
    r: 0,
    g: 0,
    b: 0,
    isColor: true,
    copy(c: { r: number; g: number; b: number }) {
      this.r = c.r;
      this.g = c.g;
      this.b = c.b;
      return this;
    },
  };
  clear.getClearColor(clearColor);
  const clearAlpha = clear.getClearAlpha();
  return () => {
    const r = renderer as unknown as {
      setAnimationLoop(f: null): void;
      setRenderTarget(t: null): void;
      setMRT(m: null): void;
      setClearColor(c: unknown, a: number): void;
      domElement: HTMLCanvasElement;
      _objects?: { dispose(): void };
      _geometries?: { dispose(): void };
      _attributes?: { dispose(): void };
      _bindings?: { dispose(): void };
      _textures?: { dispose(): void };
      _renderContexts?: { dispose(): void };
      _renderLists?: { dispose(): void };
      _nodes?: { dispose(): void };
      lighting?: { dispose(): void };
    };
    r.setAnimationLoop(null);
    r.setRenderTarget(null);
    r.setMRT(null);
    for (const k of keys) if (renderer[k] !== own[k]) renderer[k] = own[k];
    Object.assign(renderer.shadowMap, shadow);
    backend.trackTimestamp = trackTimestamp;
    renderer.xr.enabled = xrEnabled;
    renderer.info.autoReset = autoReset;
    r.setClearColor(clearColor, clearAlpha);
    // The last session goes from the GPU as it did with its own renderer: what three's dispose() frees, but the device,
    // the pipelines and shader modules (pipeline-retention.ts keeps those the render objects let go of). three holds
    // every render object (its mesh, material, geometry, scene and camera) in a set until its material or geometry is
    // disposed, and a session leaves most of its circuit to the garbage collector: kept as it was, the renderer held
    // every circuit driven (+0.4-0.8 GB of heap per switch) and its buffers and textures on the GPU. Anything a later
    // session draws again (a cached car model) is uploaded again, as on a new renderer. The node builds go too: one may
    // hold the last session's uniforms and textures, and three shares a build between every material with its key.
    r.lighting?.dispose();
    r._objects?.dispose();
    r._geometries?.dispose();
    r._attributes?.dispose();
    r._nodes?.dispose();
    r._bindings?.dispose();
    r._renderLists?.dispose();
    r._renderContexts?.dispose();
    r._textures?.dispose();
    r.domElement.remove();
    r.domElement.style.cursor = "";
    r.domElement.style.touchAction = "";
  };
}

/**
 * Whether the canvas should carry HDR (Ultra on WebGPU). Opt-in for now with `?ultra-hdr=on`, on a screen that reports
 * a high dynamic range (`?ultra-hdr=force` skips that check, for testing on an SDR screen): the look has not been seen
 * on a real HDR screen yet. The canvas format is fixed when the renderer is made, so moving the window to another
 * screen keeps what it started with.
 */
export function wantsHdrOutput(): boolean {
  if (typeof window === "undefined") return false;
  const flag = new URLSearchParams(window.location.search).get("ultra-hdr");
  if (flag === "force") return true;
  return flag === "on" && typeof window.matchMedia === "function" && window.matchMedia("(dynamic-range: high)").matches;
}

interface BackendLike {
  isWebGPUBackend?: boolean;
  /** three asks for a compatibility-level adapter; true when the device it got lacks core WebGPU */
  compatibilityMode?: boolean | null;
  isWebGLBackend?: boolean;
  device?: GPUDevice & { adapterInfo?: GPUAdapterInfo };
  gl?: WebGL2RenderingContext;
}

/**
 * Creates and initialises a WebGPURenderer for `?renderer=webgpu` / `webgpu-gl`. Resolves null when it can't (no
 * WebGPU in this browser, init failed or took over 5 s, or three quietly fell back to its WebGL2 backend when WebGPU was
 * asked for); the caller then makes the usual WebGLRenderer. Never throws.
 */
export async function prepareWebGPURenderer(
  request: Exclude<RendererRequest, "webgl">,
  options: { reversedDepthBuffer: boolean; timeoutMs?: number; hdr?: boolean; allowStandaloneHeadset?: boolean }
): Promise<PreparedRenderer | null> {
  // Standalone VR headsets (Meta Quest, Pico, Wolvic) stay on WebGL for WebXR eye buffers and phone-class GPU paths
  // unless explicitly forced via `?renderer=webgpu` (developer override) or `allowStandaloneHeadset`.
  if (request === "webgpu" && isStandaloneHeadset() && !options.allowStandaloneHeadset && rendererOverride() !== "webgpu") {
    console.warn("[gpu] WebGPU skipped on standalone VR headset (WebXR requires WebGL): WebGL instead");
    return null;
  }
  if (request === "webgpu" && (typeof navigator === "undefined" || !("gpu" in navigator) || !navigator.gpu)) {
    console.warn("[gpu] WebGPU asked for, but this browser has none: WebGL instead");
    return null;
  }
  const hdr = Boolean(options.hdr && request === "webgpu");
  const key = `${request}|${options.reversedDepthBuffer ? "reversed" : "standard"}|${hdr ? "hdr" : "sdr"}`;
  const reused = await takeKept(key);
  if (reused) return reused;
  let made: { dispose(): void } | null = null;
  try {
    const [webgpu, { SunLight }, { loadWebGPUKit }] = await Promise.all([
      import("three/webgpu"),
      import("three/examples/jsm/lights/SunLight.js"),
      // The WebGPU-only modules (node patches, post chain, sky, ...): registered before the session builds anything
      import("./webgpu"),
    ]);
    // The sun's cascaded shadows: SunLight carries its own node for the WebGPU renderer (three's, vendored to draw
    // as many cascades as the shadow has active: webgpu/sun-shadow-node.ts)
    const kit = loadWebGPUKit();
    SunLight.registerNode(kit.sunLightNode as unknown as Parameters<typeof SunLight.registerNode>[0]);
    const renderer = new webgpu.WebGPURenderer({
      // As on WebGL: the canvas is opaque and the scene draws its own background
      alpha: false,
      antialias: false,
      stencil: false,
      powerPreference: "high-performance",
      reversedDepthBuffer: options.reversedDepthBuffer,
      forceWebGL: request === "webgpu-gl",
      // GPU timing (gpu-layer.ts): three keeps it only where the device has timestamp queries, and the session's GPU
      // layer switches it off again when nothing reads the times
      trackTimestamp: true,
      // HDR screens: a half-float canvas in extended range, so the post chain's highlights can go past SDR white
      // (webgpu/post.ts); the SDR canvas is untouched otherwise
      ...(hdr ? { outputType: webgpu.HalfFloatType } : {}),
    });
    if (hdr) console.info("[gpu] HDR canvas (extended range)");
    made = renderer;
    const timeoutMs = options.timeoutMs ?? INIT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        renderer.init(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`init took over ${timeoutMs} ms`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    const backend = renderer.backend as unknown as BackendLike;
    if (request === "webgpu" && !backend.isWebGPUBackend) throw new Error("three fell back to its WebGL2 backend");
    // A compatibility-mode device (no core WebGPU: older GPUs and drivers, OpenGL ES-backed adapters) runs without
    // MSAA and with storage and texture limits the Ultra chain was not built for: such a machine is better on WebGL
    if (request === "webgpu" && backend.compatibilityMode === true) throw new Error("a compatibility-mode WebGPU device (no core WebGPU)");
    if (request === "webgpu-gl" && !backend.isWebGLBackend) throw new Error("no WebGL2 backend");

    const device = backend.device;
    // `?profile`: the pipelines and shader modules it makes from here on
    countDevice(device);
    countContext(backend.gl);
    const info = device?.adapterInfo;
    const gpuName = device
      ? [info?.description, info?.vendor && `${info.vendor} ${info.architecture ?? ""}`.trim()].find((s) => s) || null
      : rendererName(backend.gl ?? null);
    const features = device ? WATCHED_FEATURES.filter((f) => device.features.has(f)) : [];

    let lostListener: ((message: string) => void) | null = null;
    let lostMessage: string | null = null;
    // three's own handler first: it logs the loss and stops the renderer submitting to the dead device
    const threeOnDeviceLost = renderer.onDeviceLost.bind(renderer);
    renderer.onDeviceLost = (lost: { message?: string | null; reason?: string | null }) => {
      threeOnDeviceLost(lost as Parameters<typeof threeOnDeviceLost>[0]);
      lostMessage = lost?.message || lost?.reason || "device lost";
      console.warn(`[gpu] WebGPU device lost: ${lostMessage}`);
      lostListener?.(lostMessage);
      // Kept with no session on it: it goes now (the next session makes a new device)
      if (kept && kept.prepared.renderer === (renderer as unknown) && !kept.busy) dropKept(kept);
    };

    // Pipelines outlive their last user: a switch back to a sky, a car or a post chain seen before builds nothing
    // (`?pipelines=release` lets them go at once, as three does, to measure the difference)
    if (new URLSearchParams(window.location.search).get("pipelines") !== "release") kit.retainPipelines(renderer);
    kit.retryFailedPipelines(renderer);
    // configureRenderer sets THREE.CustomToneMapping on either renderer: here it is GT7's TSL, as WebGL's is its GLSL
    kit.installGt7ToneMapping(renderer);
    // Uniform buffers go up in one write each, not one per changed range (`?uploads=ranges` keeps three's)
    if (new URLSearchParams(window.location.search).get("uploads") !== "ranges") {
      kit.mergeUniformUploads(renderer);
      // Dynamic-usage vertex buffers go up once a frame or when written, not on every render (`?profile`: window.__lcDynUploads)
      const dynamic = kit.dedupeDynamicUploads(renderer);
      if (dynamic && new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcDynUploads?: unknown }).__lcDynUploads = dynamic;
    }
    // A render can reuse the scene's list of draws from earlier in the frame (Ultra's OIT pass; drawing-pipeline.ts)
    const drawing = kit.installDrawingPipeline(renderer);
    if (drawing && new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcDrawing?: unknown }).__lcDrawing = drawing;
    // Draws of fixed objects skip three's per-draw uniform refresh while nothing they read changes (static-draws.ts;
    // `?staticDraws=0` keeps three's, to compare; `?profile` exposes the switch and counts as window.__lcStaticDraws)
    if (new URLSearchParams(window.location.search).get("staticDraws") !== "0") {
      const staticDraws = kit.installStaticDraws(renderer);
      if (staticDraws && new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcStaticDraws?: unknown }).__lcStaticDraws = staticDraws;
    }
    // A draw's render object is found without three's lookup when the draw is as last time (render-object-cache.ts;
    // `?roCache=0` keeps three's lookup; `?profile` exposes the switch and counts as window.__lcRoCache)
    if (new URLSearchParams(window.location.search).get("roCache") !== "0") {
      const roCache = kit.installRenderObjectCache(renderer);
      if (roCache && new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcRoCache?: unknown }).__lcRoCache = roCache;
    }
    // A render's fixed opaque draws go in one recorded bundle while nothing they bind changes (static-bundles.ts;
    // `?bundles=0` draws them one by one, to compare; `?profile` exposes the switch and counts as window.__lcBundles)
    if (new URLSearchParams(window.location.search).get("bundles") !== "0") {
      const bundles = kit.installStaticBundles(renderer);
      if (bundles && new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcBundles?: unknown }).__lcBundles = bundles;
    }
    // A draw into a target without the bound MRT's outputs would build an empty output struct (mrt-guard.ts)
    installMrtGuard(renderer);
    watchEmptyOutputs(renderer);
    console.info(`[gpu] ${request === "webgpu" ? "WebGPU" : "WebGPURenderer on WebGL2"}: ${gpuName ?? "unnamed GPU"}${features.length ? ` (${features.join(", ")})` : ""}`);
    // Keeping it for the next session is a bonus: if its state can't be read, it goes with its session as before
    let reset: (() => void) | null = null;
    try {
      reset = rendererState(renderer as unknown as Parameters<typeof rendererState>[0]);
    } catch (reason) {
      console.warn("[gpu] the WebGPU renderer will not be kept between sessions:", reason);
    }
    let entry: KeptRenderer | null = null;
    const prepared: PreparedRenderer = {
      renderer: renderer as unknown as THREE.WebGLRenderer,
      backend: request,
      gpuName,
      features,
      onDeviceLost(listener) {
        lostListener = listener;
        if (lostMessage !== null) listener(lostMessage);
      },
      kit,
      queueDone: () => (device ? device.queue.onSubmittedWorkDone() : new Promise((resolve) => setTimeout(resolve, 16))),
      release() {
        lostListener = null;
        const own = entry;
        if (!own || kept !== own || !own.busy || lostMessage !== null || !reuseWanted()) {
          if (own) dropKept(own);
          else renderer.dispose();
          return;
        }
        own.busy = false;
        try {
          own.reset();
        } catch (reason) {
          console.warn("[gpu] the WebGPU renderer could not be kept:", reason);
          dropKept(own);
          return;
        }
        own.idleTimer = setTimeout(() => {
          if (kept === own && !own.busy) dropKept(own);
        }, KEPT_IDLE_MS);
      },
    };
    // Kept for the next session, unless one is kept and in use already (then this one goes with its session)
    if (reset && (!kept || !kept.busy)) {
      if (kept) dropKept(kept);
      entry = kept = {
        key,
        prepared,
        busy: true,
        lost: () => lostMessage !== null,
        reset,
        dispose: () => renderer.dispose(),
        idleTimer: undefined,
      };
    }
    return prepared;
  } catch (reason) {
    console.warn(`[gpu] ${request} renderer unavailable, WebGL instead:`, reason);
    try {
      made?.dispose();
    } catch {
      // a half-made renderer may refuse to go; nothing else holds it
    }
    return null;
  }
}
