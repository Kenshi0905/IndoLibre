/**
 * The WebGPU side of the GPU layer (gpu-layer.ts): frame times from three's timestamp queries, and three's Inspector
 * behind `?perf=inspector`.
 *
 * Timing: the renderer is made with `trackTimestamp: true` (webgpu-renderer.ts); three keeps it only when the device
 * has `timestamp-query` (on the WebGL2 backend, when the context has EXT_disjoint_timer_query_webgl2). Each render
 * pass then writes a begin and an end timestamp under a uid ("r:<call>:<context>:f<frame>"). A small InspectorBase in
 * the renderer's inspector slot names each uid's pass as it starts: a shadow map's scene ("Shadow Map [ ... ]") is the
 * shadows, a QuadMesh is a full-screen pass of the post chain, a pass while the reflection probe or a mirror updates is
 * theirs (pass-meter.ts setPassScope), anything else is the scene. Once per frame, after the frame's last pass,
 * `resolveTimestampsAsync` reads the batch back (never two
 * at once: the next starts when the last has landed), and the batch's uids are summed per frame and per pass.
 *
 * The inspector slot holds one thing: with `?perf=inspector` three's Inspector takes it and resolves the timestamps
 * itself, so this timer stays off then (the Inspector's own Performance tab shows the GPU times).
 */
import { InspectorBase, TimestampQuery, type WebGPURenderer } from "three/webgpu";
import type * as THREE from "three";
import type { GpuFrameTime, GpuPass, GpuTimer } from "../gpu-layer";
import { currentPassScope } from "../pass-meter";

interface TimestampBackend {
  trackTimestamp: boolean;
  isWebGPUBackend?: boolean;
  disjoint?: unknown;
  device?: GPUDevice;
  getTimestampFrames(type: string): number[];
  hasTimestampQuery(uid: string): boolean;
  getTimestamp(uid: string): number;
}

const backendOf = (renderer: THREE.WebGLRenderer) => (renderer as unknown as WebGPURenderer).backend as unknown as TimestampBackend;

/** Whether the backend can write timestamps (three cleared `trackTimestamp` in init when the device has none) */
function canTime(backend: TimestampBackend): boolean {
  if (!backend.trackTimestamp) return false;
  return backend.isWebGPUBackend ? Boolean(backend.device?.features.has("timestamp-query")) : Boolean(backend.disjoint);
}

/** The frame a timestamp uid belongs to ("...:f<frame>") */
const frameOf = (uid: string) => Number(uid.slice(uid.lastIndexOf(":f") + 2));

function passOf(scene: THREE.Object3D | null | undefined): GpuPass {
  const scope = currentPassScope();
  if (scope) return scope;
  if (!scene) return "scene";
  if ((scene as { isQuadMesh?: boolean }).isQuadMesh) return "post";
  if (typeof scene.name === "string" && scene.name.startsWith("Shadow Map")) return "shadows";
  return "scene";
}

/** Names each render pass's timestamp uid as the renderer starts it */
class PassNamer extends InspectorBase {
  readonly passes = new Map<string, GpuPass>();

  beginRender(uid: string, scene: THREE.Object3D): void {
    this.passes.set(uid, passOf(scene));
  }
}

class WebGPUGpuTimer implements GpuTimer {
  readonly source = "timestamp query";
  private readonly namer = new PassNamer();
  private resolving = false;
  private readonly ready: GpuFrameTime[] = [];
  private disposed = false;

  constructor(private readonly renderer: WebGPURenderer) {
    renderer.inspector = this.namer;
  }

  beginFrame(): void {}

  endFrame(): void {
    // One read-back in flight at a time; the passes since the last one wait in three's query pool
    if (this.resolving || this.disposed) return;
    this.resolving = true;
    this.renderer
      .resolveTimestampsAsync(TimestampQuery.RENDER)
      .then(() => this.harvest())
      .catch(() => {})
      .finally(() => {
        this.resolving = false;
      });
  }

  private harvest(): void {
    if (this.disposed) return;
    const backend = this.renderer.backend as unknown as TimestampBackend;
    const frames = backend.getTimestampFrames(TimestampQuery.RENDER);
    if (!frames.length) return;
    const newest = Math.max(...frames);
    const byFrame = new Map<number, GpuFrameTime>();
    for (const [uid, pass] of this.namer.passes) {
      const frame = frameOf(uid);
      if (frames.includes(frame) && backend.hasTimestampQuery(uid)) {
        const ms = backend.getTimestamp(uid);
        let f = byFrame.get(frame);
        if (!f) byFrame.set(frame, (f = { totalMs: 0, passes: {} }));
        f.totalMs += ms;
        f.passes[pass] = (f.passes[pass] ?? 0) + ms;
        this.namer.passes.delete(uid);
      } else if (frame <= newest) {
        // Before or in this batch but not in its results (a pass that wrote none): never coming
        this.namer.passes.delete(uid);
      }
    }
    for (const frame of [...byFrame.keys()].sort((a, b) => a - b)) this.ready.push(byFrame.get(frame)!);
    if (this.ready.length > 240) this.ready.splice(0, this.ready.length - 240);
  }

  drain(out: (frame: GpuFrameTime) => void): void {
    for (const f of this.ready.splice(0)) out(f);
  }

  dispose(): void {
    this.disposed = true;
    if (this.renderer.inspector === this.namer) this.renderer.inspector = new InspectorBase();
    this.namer.passes.clear();
    this.ready.length = 0;
  }
}

/** `?perf=inspector` (alongside other `perf` values): three's Inspector panel on this page */
export function inspectorRequested(search: string = typeof window !== "undefined" ? window.location.search : ""): boolean {
  return new URLSearchParams(search).getAll("perf").includes("inspector");
}

/**
 * The WebGPU timer, or null: timing not wanted (timestamps switched off so the passes write none), none on this
 * device, or the Inspector asked for (it holds the inspector slot and resolves the timestamps itself)
 */
export function createGpuTimer(renderer: THREE.WebGLRenderer, wanted: boolean): GpuTimer | null {
  const backend = backendOf(renderer);
  if (inspectorRequested()) return null;
  if (!wanted || !canTime(backend)) {
    backend.trackTimestamp = false;
    return null;
  }
  return new WebGPUGpuTimer(renderer as unknown as WebGPURenderer);
}

/** Opens three's Inspector on the renderer (loaded on demand: its own chunk) */
export async function openInspector(renderer: THREE.WebGLRenderer): Promise<void> {
  const { Inspector } = await import("three/examples/jsm/inspector/Inspector.js");
  const r = renderer as unknown as WebGPURenderer;
  r.inspector = new Inspector();
  console.info("[gpu] three's Inspector open (?perf=inspector)");
}
