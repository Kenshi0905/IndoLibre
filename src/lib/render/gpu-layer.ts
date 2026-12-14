import type * as THREE from "three";
import { gpuFinished } from "./gpu-pace";
import type { PreparedRenderer } from "./webgpu-renderer";
import { currentPassScope } from "./pass-meter";

/**
 * The GPU as one small interface for both renderers (WebGLRenderer, and three's WebGPURenderer on either backend):
 *   - timing: how long the GPU spent on each drawn frame, split into the scene, the sun's shadow maps and the
 *     post-processing where that is cheap. WebGL reads EXT_disjoint_timer_query_webgl2 (Chrome and Edge on desktop;
 *     not iOS, and Firefox only behind a pref); WebGPU reads three's timestamp queries (the `timestamp-query` feature,
 *     src/lib/render/webgpu/gpu-timing.ts). Results come a few frames late and never block a frame.
 *     What a timer counts depends on the GPU and driver. Measured on an M4 Max (Rwanda High, 120 Hz): WebGPU reads
 *     9-10 ms a frame at 120 fps, and WebGL over Metal 30-40 ms; neither drops at 640x360, so they count more than
 *     the pixels' work (likely passes the tile-based GPU overlaps, summed, and for WebGL waiting between submit and
 *     finish; not confirmed). Readers treat GPU ms above the frame interval as untrusted (adaptive-quality.ts
 *     GPU_TIME_TRUSTED_RATIO). Whether D3D / Vulkan read the work itself is untested.
 *   - pacing: `finished()`, the loading's wait for the GPU between pieces of work (a WebGL fence, gpu-pace.ts, or the
 *     WebGPU queue's own signal).
 *   - loss: one listener for a lost WebGL context or a lost WebGPU device.
 *
 * The timer runs only when asked for (`?perf=1`, or automatic quality on a WebGPU desktop, which reads it to tell a
 * GPU-bound frame from a CPU-bound one; drive-session.ts decides); with none asked for, or none on the device, `timer`
 * is null and nothing is wrapped.
 */

/** "probe" and "mirrors": what the reflection probe and the mirrors drew while they said so (pass-meter.ts setPassScope) */
export type GpuPass = "scene" | "shadows" | "post" | "probe" | "mirrors";
export const GPU_PASSES: readonly GpuPass[] = ["scene", "shadows", "post", "probe", "mirrors"];

/** One drawn frame's GPU time (ms): the whole, and the passes the timer could tell apart */
export interface GpuFrameTime {
  totalMs: number;
  passes: Partial<Record<GpuPass, number>>;
}

/** A GPU timer (one per renderer). Frames are bracketed by beginFrame / endFrame; results arrive frames later */
export interface GpuTimer {
  /** What it reads: "timer query" (WebGL) or "timestamp query" (WebGPU) */
  readonly source: string;
  beginFrame(): void;
  /** `drawn`: the frame drew the scene (a frame that drew nothing is not a GPU time) */
  endFrame(drawn: boolean): void;
  /** The frames whose times came in since the last call, oldest first */
  drain(out: (frame: GpuFrameTime) => void): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------------------------
// WebGL: EXT_disjoint_timer_query_webgl2
// ---------------------------------------------------------------------------------------------

interface TimerQueryExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

interface Segment {
  pass: GpuPass;
  query: WebGLQuery;
}

/** Frames waiting for their results; past this the oldest is let go (a GPU that far behind is timed later) */
const MAX_PENDING_FRAMES = 8;

/**
 * Sequential TIME_ELAPSED queries (only one may be open at a time): a new one starts whenever the pass changes. The
 * renderer's `render` and its shadow map's `render` are wrapped to say which pass is drawing: a render through an
 * orthographic camera (or of something that isn't a Scene) is a full-screen pass (the post chain's: the
 * postprocessing library draws each pass as a one-quad Scene with an orthographic camera; the sky's lookup tables
 * too), the shadow map's own render (inside the scene's) is the shadows, a render while the reflection probe or a
 * mirror updates is theirs, and every other render is the scene.
 */
class WebGLGpuTimer implements GpuTimer {
  readonly source = "timer query";
  private readonly free: WebGLQuery[] = [];
  private readonly pending: Segment[][] = [];
  private frame: Segment[] | null = null;
  private open: GpuPass | null = null;
  private readonly unwrap: () => void;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly gl: WebGL2RenderingContext,
    private readonly ext: TimerQueryExt
  ) {
    const render = renderer.render;
    const shadowMap = renderer.shadowMap as THREE.WebGLShadowMap & {
      render: (lights: unknown[], scene: THREE.Object3D, camera: THREE.Camera) => void;
    };
    const shadowRender = shadowMap.render;
    renderer.render = (scene, camera) => {
      if (this.frame) {
        const fullScreen = !(scene as { isScene?: boolean }).isScene || (camera as { isOrthographicCamera?: boolean }).isOrthographicCamera;
        this.mark(currentPassScope() ?? (fullScreen ? "post" : "scene"));
      }
      render.call(renderer, scene, camera);
    };
    shadowMap.render = (lights, scene, camera) => {
      // As WebGLShadowMap.render's own early outs: no pass when nothing would draw
      const draws = shadowMap.enabled && (shadowMap.autoUpdate || shadowMap.needsUpdate) && lights.length > 0;
      const prev = this.open;
      if (!draws || !this.frame || !prev) {
        shadowRender.call(shadowMap, lights, scene, camera);
        return;
      }
      this.mark("shadows");
      try {
        shadowRender.call(shadowMap, lights, scene, camera);
      } finally {
        this.mark(prev);
      }
    };
    this.unwrap = () => {
      renderer.render = render;
      shadowMap.render = shadowRender;
    };
  }

  private mark(pass: GpuPass): void {
    if (this.open === pass || !this.frame) return;
    const gl = this.gl;
    if (this.open) gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    const query = this.free.pop() ?? gl.createQuery();
    if (!query) {
      this.open = null;
      return;
    }
    gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    this.open = pass;
    this.frame.push({ pass, query });
  }

  beginFrame(): void {
    if (this.gl.isContextLost()) return;
    this.frame = [];
    this.open = null;
  }

  endFrame(drawn: boolean): void {
    const frame = this.frame;
    this.frame = null;
    if (!frame) return;
    if (this.open && !this.gl.isContextLost()) this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.open = null;
    if (!drawn || frame.length === 0) {
      this.recycle(frame);
      return;
    }
    this.pending.push(frame);
    if (this.pending.length > MAX_PENDING_FRAMES) this.recycle(this.pending.shift()!);
  }

  private recycle(frame: Segment[]): void {
    for (const s of frame) this.free.push(s.query);
  }

  drain(out: (frame: GpuFrameTime) => void): void {
    const gl = this.gl;
    if (gl.isContextLost()) {
      this.pending.length = 0;
      return;
    }
    // The GPU's clock jumped (power state, another context): every result in flight is meaningless
    if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
      while (this.pending.length) this.recycle(this.pending.shift()!);
      return;
    }
    while (this.pending.length) {
      const frame = this.pending[0];
      if (!gl.getQueryParameter(frame[frame.length - 1].query, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      const passes: Partial<Record<GpuPass, number>> = {};
      let totalMs = 0;
      for (const s of frame) {
        const ms = Number(gl.getQueryParameter(s.query, gl.QUERY_RESULT)) / 1e6;
        passes[s.pass] = (passes[s.pass] ?? 0) + ms;
        totalMs += ms;
      }
      this.recycle(frame);
      out({ totalMs, passes });
    }
  }

  dispose(): void {
    this.unwrap();
    const gl = this.gl;
    if (!gl.isContextLost()) {
      if (this.open) gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      for (const frame of this.pending) for (const s of frame) gl.deleteQuery(s.query);
      for (const q of this.free) gl.deleteQuery(q);
    }
    this.pending.length = 0;
    this.free.length = 0;
    this.frame = null;
    this.open = null;
  }
}

/** The WebGL timer, or null where the context has no timer queries (WebGL 1, iOS, Firefox by default) */
export function createWebGLGpuTimer(renderer: THREE.WebGLRenderer): GpuTimer | null {
  const gl = renderer.getContext();
  if (!("createQuery" in gl) || gl.isContextLost()) return null;
  const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2") as TimerQueryExt | null;
  return ext ? new WebGLGpuTimer(renderer, gl, ext) : null;
}

// ---------------------------------------------------------------------------------------------
// Recent frames
// ---------------------------------------------------------------------------------------------

/** The last few seconds of GPU frame times, for the automatic quality's GPU-bound / CPU-bound reading */
export class GpuTimeWindow {
  private readonly at: number[] = [];
  private readonly ms: number[] = [];

  constructor(private readonly keepMs = 4000) {}

  add(nowMs: number, totalMs: number): void {
    this.at.push(nowMs);
    this.ms.push(totalMs);
    this.trim(nowMs);
  }

  private trim(nowMs: number): void {
    let drop = 0;
    while (drop < this.at.length && nowMs - this.at[drop] > this.keepMs) drop++;
    if (drop) {
      this.at.splice(0, drop);
      this.ms.splice(0, drop);
    }
  }

  /** The median GPU ms per drawn frame over the last `windowMs`, or null with fewer than `minFrames` frames */
  median(nowMs: number, windowMs = 3000, minFrames = 10): number | null {
    this.trim(nowMs);
    const recent: number[] = [];
    for (let i = 0; i < this.at.length; i++) if (nowMs - this.at[i] <= windowMs) recent.push(this.ms[i]);
    if (recent.length < minFrames) return null;
    recent.sort((a, b) => a - b);
    return recent[Math.floor((recent.length - 1) / 2)];
  }
}

// ---------------------------------------------------------------------------------------------
// The layer
// ---------------------------------------------------------------------------------------------

export interface GpuLayer {
  /** "webgl" (WebGLRenderer), "webgpu" or "webgpu-gl" (three's WebGPURenderer on its WebGPU / WebGL2 backend) */
  readonly backend: "webgl" | "webgpu" | "webgpu-gl";
  readonly gpuName: string | null;
  /** The GPU timer, or null (not asked for, or none on this device) */
  readonly timer: GpuTimer | null;
  /** The drawing buffer's size in pixels, "1920x1080" */
  drawingBufferSize(): string;
  /** Resolves once the GPU has finished the work handed to it so far (or after `timeoutMs` on WebGL); never rejects */
  finished(timeoutMs?: number): Promise<void>;
  /**
   * The context or the device is gone. WebGL hands the `webglcontextlost` event over (the listener calls
   * preventDefault, as the browser may give a context back only when asked to); a lost WebGPU device comes as an
   * Event named "devicelost".
   */
  onLost(listener: (event: Event) => void): void;
  /** WebGL (or WebGPURenderer's WebGL2 backend) gave a context back; a lost WebGPU device does not return */
  onRestored(listener: () => void): void;
  /** Around each animation frame (no-ops without a timer) */
  beginFrame(): void;
  endFrame(drawn: boolean): void;
  /** Each frame's GPU time as it comes in */
  onGpuFrame(listener: (frame: GpuFrameTime, nowMs: number) => void): void;
  /** The median GPU ms per drawn frame over the last `windowMs`, or null without a timer or enough frames */
  recentGpuMs(nowMs: number, windowMs?: number): number | null;
  dispose(): void;
}

export interface GpuLayerOptions {
  /** Run the GPU timer (it costs a few queries a frame) */
  timing: boolean;
  gpuName: string | null;
}

/** The layer for the session's renderer; `prepared` is the WebGPU renderer's handle (null on WebGL) */
export function createGpuLayer(renderer: THREE.WebGLRenderer, prepared: PreparedRenderer | null, opts: GpuLayerOptions): GpuLayer {
  const canvas = renderer.domElement;
  const gl = prepared ? null : renderer.getContext();
  const timer = prepared ? prepared.kit.createGpuTimer(renderer, opts.timing) : opts.timing ? createWebGLGpuTimer(renderer) : null;
  const recent = new GpuTimeWindow();
  const frameListeners: ((frame: GpuFrameTime, nowMs: number) => void)[] = [];
  const removers: (() => void)[] = [];
  let drainedAtMs = 0;
  const deliver = (frame: GpuFrameTime) => {
    recent.add(drainedAtMs, frame.totalMs);
    for (const l of frameListeners) l(frame, drainedAtMs);
  };
  return {
    backend: prepared ? prepared.backend : "webgl",
    gpuName: opts.gpuName,
    timer,
    drawingBufferSize: () => {
      if (gl) return `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`;
      return `${canvas.width}x${canvas.height}`;
    },
    finished: (timeoutMs) => (prepared ? prepared.queueDone() : gpuFinished(gl!, timeoutMs)),
    // The canvas events on every backend (WebGPURenderer's WebGL2 backend loses its context like WebGL does)
    onLost(listener) {
      canvas.addEventListener("webglcontextlost", listener);
      removers.push(() => canvas.removeEventListener("webglcontextlost", listener));
      prepared?.onDeviceLost(() => listener(new Event("devicelost")));
    },
    onRestored(listener) {
      canvas.addEventListener("webglcontextrestored", listener);
      removers.push(() => canvas.removeEventListener("webglcontextrestored", listener));
    },
    beginFrame() {
      timer?.beginFrame();
    },
    endFrame(drawn) {
      if (!timer) return;
      timer.endFrame(drawn);
      drainedAtMs = performance.now();
      timer.drain(deliver);
    },
    onGpuFrame(listener) {
      frameListeners.push(listener);
    },
    recentGpuMs: (nowMs, windowMs) => (timer ? recent.median(nowMs, windowMs) : null),
    dispose() {
      for (const r of removers.splice(0)) r();
      frameListeners.length = 0;
      timer?.dispose();
    },
  };
}
