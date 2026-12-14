import type * as THREE from "three";

/**
 * `?perf=1`: where each frame's render work goes on the main thread, per pass, on both renderers. Every
 * `renderer.render` is timed and given to a pass, with the time its own nested renders took taken out (WebGPU draws
 * the shadow maps and the scene pass inside the post chain's render; WebGL draws the shadow maps inside the scene's):
 *   - shadows: WebGL's shadow map render, a WebGPU render of a "Shadow Map [ ... ]" scene (each cascade is one);
 *   - probe / mirrors: anything drawn while the reflection probe or a mirror is updating (`setPassScope`), its
 *     prefilter and composite included;
 *   - view: the rest of the scene renders through a perspective camera (the main view, the TAA accumulation scene);
 *   - post: everything else (full-screen passes, the lookup tables, the track maps).
 * Per pass: CPU ms and draw calls. Per frame: renders, draws, triangles, and on WebGPU the queue's submits and
 * `writeBuffer` calls with their bytes (three uploads changed uniforms with one call per changed range).
 *
 * Read by startup-monitor.ts (the first 30 s rows) and session-perf.ts (the 10 s lines) as running totals each
 * diffs against its own last snapshot. Installed only when the report is asked for; nothing is wrapped otherwise.
 */

export type MeterPass = "view" | "shadows" | "probe" | "mirrors" | "post";
export const METER_PASSES: readonly MeterPass[] = ["view", "shadows", "probe", "mirrors", "post"];

/** The off-screen views that say so while they draw: their renders (and GPU time) are theirs, not the scene's */
export type PassScope = "probe" | "mirrors";
let scope: PassScope | null = null;

/** Opens (or with null, closes) an off-screen view's scope; cheap, and harmless with no meter installed */
export function setPassScope(next: PassScope | null): void {
  scope = next;
}

export function currentPassScope(): PassScope | null {
  return scope;
}

/** Running totals since the meter was installed */
export interface PassTotals {
  renders: number;
  draws: number;
  triangles: number;
  submits: number;
  uploads: number;
  uploadBytes: number;
  ms: Record<MeterPass, number>;
  passDraws: Record<MeterPass, number>;
  passTriangles: Record<MeterPass, number>;
}

const zeroPasses = (): Record<MeterPass, number> => ({ view: 0, shadows: 0, probe: 0, mirrors: 0, post: 0 });

export const emptyTotals = (): PassTotals => ({
  renders: 0,
  draws: 0,
  triangles: 0,
  submits: 0,
  uploads: 0,
  uploadBytes: 0,
  ms: zeroPasses(),
  passDraws: zeroPasses(),
  passTriangles: zeroPasses(),
});

/** `a - b`, into `out` */
export function diffTotals(a: PassTotals, b: PassTotals, out: PassTotals = emptyTotals()): PassTotals {
  out.renders = a.renders - b.renders;
  out.draws = a.draws - b.draws;
  out.triangles = a.triangles - b.triangles;
  out.submits = a.submits - b.submits;
  out.uploads = a.uploads - b.uploads;
  out.uploadBytes = a.uploadBytes - b.uploadBytes;
  for (const p of METER_PASSES) {
    out.ms[p] = a.ms[p] - b.ms[p];
    out.passDraws[p] = a.passDraws[p] - b.passDraws[p];
    out.passTriangles[p] = a.passTriangles[p] - b.passTriangles[p];
  }
  return out;
}

/** `into += d` */
export function addTotals(into: PassTotals, d: PassTotals): PassTotals {
  into.renders += d.renders;
  into.draws += d.draws;
  into.triangles += d.triangles;
  into.submits += d.submits;
  into.uploads += d.uploads;
  into.uploadBytes += d.uploadBytes;
  for (const p of METER_PASSES) {
    into.ms[p] += d.ms[p];
    into.passDraws[p] += d.passDraws[p];
    into.passTriangles[p] += d.passTriangles[p];
  }
  return into;
}

export function copyTotals(from: PassTotals, out: PassTotals = emptyTotals()): PassTotals {
  return diffTotals(from, emptyTotals(), out);
}

interface Open {
  pass: MeterPass;
  t0: number;
  childMs: number;
  childDraws: number;
  childTris: number;
}

interface InfoLike {
  autoReset: boolean;
  render: { calls?: number; drawCalls?: number; triangles?: number };
}

interface QueueLike {
  submit(buffers: unknown): void;
  writeBuffer(buffer: unknown, offset: number, data: ArrayBufferView | ArrayBuffer, dataOffset?: number, size?: number): void;
}

const isOrtho = (camera: THREE.Camera) => (camera as { isOrthographicCamera?: boolean }).isOrthographicCamera === true;

export class PassMeter {
  readonly totals = emptyTotals();
  readonly webgpu: boolean;
  private readonly stack: Open[] = [];
  private readonly restore: (() => void)[] = [];

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    const r = renderer as THREE.WebGLRenderer & { isWebGPURenderer?: boolean; backend?: { device?: { queue?: QueueLike } } };
    this.webgpu = r.isWebGPURenderer === true;
    const info = renderer.info as unknown as InfoLike;
    // WebGL zeroes its counters at the start of every render() (autoReset); WebGPU's run on
    const resets = !this.webgpu;
    const draws = () => (this.webgpu ? (info.render.drawCalls ?? 0) : (info.render.calls ?? 0));
    const tris = () => info.render.triangles ?? 0;

    const render = renderer.render;
    const meter = this;
    const wrapped = function (this: unknown, scene: THREE.Object3D, camera: THREE.Camera) {
      const name = (scene as { name?: unknown }).name;
      const pass: MeterPass =
        typeof name === "string" && name.startsWith("Shadow Map")
          ? "shadows"
          : (scope ??
            ((scene as { isScene?: boolean }).isScene && !isOrtho(camera) ? "view" : "post"));
      const d0 = draws();
      const t0 = tris();
      meter.open(pass);
      try {
        return render.call(renderer, scene, camera);
      } finally {
        const autoReset = resets && info.autoReset;
        meter.close(autoReset ? draws() : draws() - d0, autoReset ? tris() : tris() - t0);
      }
    };
    renderer.render = wrapped as typeof renderer.render;
    this.restore.push(() => {
      if (renderer.render === (wrapped as unknown)) renderer.render = render;
    });

    if (!this.webgpu) {
      const shadowMap = renderer.shadowMap as THREE.WebGLShadowMap & {
        render: (lights: unknown[], scene: THREE.Object3D, camera: THREE.Camera) => void;
      };
      const shadowRender = shadowMap.render;
      const wrappedShadow = (lights: unknown[], scene: THREE.Object3D, camera: THREE.Camera) => {
        // As WebGLShadowMap.render's own early outs: no pass when nothing would draw
        if (!shadowMap.enabled || !(shadowMap.autoUpdate || shadowMap.needsUpdate) || lights.length === 0) {
          shadowRender.call(shadowMap, lights, scene, camera);
          return;
        }
        const d0 = draws();
        const t0 = tris();
        this.open("shadows");
        try {
          shadowRender.call(shadowMap, lights, scene, camera);
        } finally {
          // Inside a render(): its counters run on, so the difference is the shadow maps' own
          this.close(draws() - d0, tris() - t0, false);
        }
      };
      shadowMap.render = wrappedShadow;
      this.restore.push(() => {
        if (shadowMap.render === wrappedShadow) shadowMap.render = shadowRender;
      });
    }

    const queue = r.backend?.device?.queue;
    if (queue) {
      const submit = queue.submit;
      const writeBuffer = queue.writeBuffer;
      const totals = this.totals;
      const wrappedSubmit = function (this: QueueLike, buffers: unknown) {
        totals.submits++;
        return submit.call(this, buffers);
      };
      const wrappedWrite = function (this: QueueLike, buffer: unknown, offset: number, data: ArrayBufferView | ArrayBuffer, dataOffset?: number, size?: number) {
        totals.uploads++;
        // Size is in elements for typed arrays; bytes is close enough for a report
        const bpe = (data as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
        totals.uploadBytes += size !== undefined ? size * bpe : data.byteLength - (dataOffset ?? 0) * bpe;
        return writeBuffer.call(this, buffer, offset, data, dataOffset, size);
      };
      queue.submit = wrappedSubmit;
      queue.writeBuffer = wrappedWrite;
      this.restore.push(() => {
        if (queue.submit === wrappedSubmit) queue.submit = submit;
        if (queue.writeBuffer === wrappedWrite) queue.writeBuffer = writeBuffer;
      });
    }
  }

  private open(pass: MeterPass): void {
    this.stack.push({ pass, t0: performance.now(), childMs: 0, childDraws: 0, childTris: 0 });
  }

  /**
   * `drawsIncl` / `trisIncl`: the draws and triangles of this call and its nested ones; `countRender`: a
   * renderer.render (not a shadow pass)
   */
  private close(drawsIncl: number, trisIncl: number, countRender = true): void {
    const o = this.stack.pop();
    if (!o) return;
    const ms = performance.now() - o.t0;
    const t = this.totals;
    t.ms[o.pass] += ms - o.childMs;
    const own = Math.max(0, drawsIncl - o.childDraws);
    t.passDraws[o.pass] += own;
    t.passTriangles[o.pass] += Math.max(0, trisIncl - o.childTris);
    if (countRender) t.renders++;
    const parent = this.stack[this.stack.length - 1];
    if (parent) {
      parent.childMs += ms;
      parent.childDraws += drawsIncl;
      parent.childTris += trisIncl;
    } else {
      t.draws += drawsIncl;
      t.triangles += trisIncl;
    }
  }

  /** A copy of the running totals (for a reader to diff against later) */
  snapshot(out?: PassTotals): PassTotals {
    return copyTotals(this.totals, out);
  }

  dispose(): void {
    for (const r of this.restore.splice(0).reverse()) r();
    this.stack.length = 0;
  }
}

/** The per-frame summary of `d` (totals over `frames` drawn frames) for a report row; the queue's counts on WebGPU */
export function perFrameRow(d: PassTotals, frames: number, seconds: number, webgpu: boolean) {
  const f = Math.max(frames, 1);
  const s = Math.max(seconds, 1e-3);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return {
    rendersPerFrame: r1(d.renders / f),
    drawsPerFrame: Math.round(d.draws / f),
    ktrisPerFrame: Math.round(d.triangles / f / 1000),
    // CPU ms per second, as the report's other time columns
    viewMs: Math.round(d.ms.view / s),
    shadowMs: Math.round(d.ms.shadows / s),
    probeRenderMs: Math.round(d.ms.probe / s),
    mirrorMs: Math.round(d.ms.mirrors / s),
    postMs: Math.round(d.ms.post / s),
    viewDraws: Math.round(d.passDraws.view / f),
    shadowDraws: Math.round(d.passDraws.shadows / f),
    probeDraws: Math.round(d.passDraws.probe / f),
    mirrorDraws: Math.round(d.passDraws.mirrors / f),
    postDraws: Math.round(d.passDraws.post / f),
    ...(webgpu
      ? {
          submitsPerFrame: r1(d.submits / f),
          uploadsPerFrame: Math.round(d.uploads / f),
          uploadKBPerFrame: Math.round(d.uploadBytes / f / 1024),
        }
      : {}),
  };
}
