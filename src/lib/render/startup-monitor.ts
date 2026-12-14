import type * as THREE from "three";
import type { GpuFrameTime, GpuLayer } from "./gpu-layer";
import { describeLoadSession, noteDrivingFrame, withLoadReport, type RendererHeader } from "./load-profiler";
import { addTotals, diffTotals, emptyTotals, perFrameRow, type PassMeter, type PassTotals } from "./pass-meter";

/**
 * `?perf=1`: a second-by-second report of the first 30 s on track, for stalls that only show on some browsers (the
 * Sketchfab circuits stutter for 10-15 s on Firefox / Windows but not on Chrome). Per second: frames, the worst frame,
 * frames over 50 ms, where the time went (simulation, reflection probe, render, the TV cameras' raycasts) and what the
 * GPU side gained: new shader programs, textures and geometries. A late program or texture next to a long frame is
 * something the loading screen's warm-up missed; long raycasts next to one are the camera placement still running.
 * With a GPU timer (gpu-layer.ts), the GPU's own ms per drawn frame too (mean and worst). Both renderers (on WebGPU
 * "programs" are three's render pipelines). Printed with console.table at the end and kept on
 * `window.__lcStartupReport`.
 *
 * With the pass meter (pass-meter.ts) each row also says what the frames drew: renders, draw calls and triangles per
 * frame, the CPU ms per second of each pass (view, shadows, the probe's renders, mirrors, post) and each pass's draws per
 * frame, and on WebGPU the queue's submits and uploads per frame.
 *
 * The load report (load-profiler.ts) is merged into it: the way onto the track, its stages and its long frames.
 */

/** "idle": the TV cameras' sight-line raycasts on the scan, which run in idle time after the track loads */
type Section = "sim" | "probe" | "render" | "idle";

interface Bucket {
  frames: number;
  maxFrameMs: number;
  over50: number;
  simMs: number;
  probeMs: number;
  renderMs: number;
  maxRenderMs: number;
  idleMs: number;
  maxIdleMs: number;
  programs: number;
  textures: number;
  geometries: number;
  gpuMs: number;
  gpuFrames: number;
  maxGpuMs: number;
  pass: PassTotals;
}

const DURATION_S = 30;

/** three's WebGLProgram as the report reads it */
interface WebGLProgramInfo {
  type?: string;
  name?: string;
  cacheKey?: string;
}

/** three's WebGPU pipeline cache, as far as the report watches it */
interface WatchedPipelines {
  caches: Map<string, unknown>;
  _getRenderPipeline: (ro: RenderObjectInfo, vs: unknown, fs: unknown, key: string, promises: unknown[] | null) => unknown;
}
interface RenderObjectInfo {
  object?: { name?: string; type?: string; parent?: { name?: string } | null };
  material?: { name?: string; type?: string };
  context?: { textures?: unknown[] | null; depthTexture?: unknown };
}

function describeRenderObject(ro: RenderObjectInfo): string {
  const mat = ro.material;
  const obj = ro.object;
  const objName = obj?.name || (obj?.parent?.name ? `${obj.type ?? "?"} in ${obj.parent.name}` : obj?.type ?? "?");
  const outputs = ro.context?.textures?.length ?? 0;
  return `${mat?.type ?? "?"}${mat?.name ? ` "${mat.name}"` : ""} on ${objName} (${outputs} output${outputs === 1 ? "" : "s"})`;
}

/**
 * A WebGL program by its material's type and name, and how its key differs from the nearest program already made for a
 * material of that type and name (fields counted from the key's end: lights, shadows, fog and the patches' own key are
 * there, so "-14: 1→2" next to a light's count is a light added mid-drive)
 */
function describeProgram(p: WebGLProgramInfo, known: readonly WebGLProgramInfo[]): string {
  const label = `${p.type ?? "?"}${p.name ? ` "${p.name}"` : ""}`;
  const key = (p.cacheKey ?? "").split(",");
  let best: string[] | null = null;
  let bestDiff = Infinity;
  for (const k of known) {
    if (k.type !== p.type || k.name !== p.name || !k.cacheKey) continue;
    const other = k.cacheKey.split(",");
    if (other.length !== key.length) continue;
    let diff = 0;
    for (let i = 0; i < key.length; i++) if (key[i] !== other[i]) diff++;
    if (diff < bestDiff) {
      bestDiff = diff;
      best = other;
    }
  }
  const custom = key[key.length - 1];
  const tail = custom && custom.length < 120 ? ` [${custom}]` : "";
  if (!best) return `${label}${tail}, first of its kind`;
  const diffs: string[] = [];
  for (let i = 0; i < key.length && diffs.length < 6; i++) {
    if (key[i] !== best[i]) diffs.push(`${i - key.length}: ${best[i].slice(0, 24)}→${key[i].slice(0, 24)}`);
  }
  return `${label}${tail}, differs from one made already at ${diffs.join(", ")}`;
}

export class StartupMonitor {
  private t0 = -1;
  private last = 0;
  private readonly buckets: Bucket[] = [];
  /** When the open section began (begin()); null with none open, so an end() without its begin() adds nothing */
  private sectionStart: number | null = null;
  private prev = { programs: 0, textures: 0, geometries: 0 };
  private done = false;
  private readonly passPrev: PassTotals = emptyTotals();
  private readonly passNow: PassTotals = emptyTotals();
  private readonly passDiff: PassTotals = emptyTotals();

  /** What each second compiled, by name (the late programs / pipelines the warm-up missed) */
  private readonly fresh = new Map<number, string[]>();
  /** WebGL: the programs seen so far */
  private readonly seenPrograms = new Set<object>();

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly gpuLayer: GpuLayer,
    /** The preset picked and the renderer drawing it ("Ultra on WebGPU"), for the report's first line */
    private readonly preset: () => string = () => "",
    private readonly meter: PassMeter | null = null
  ) {
    // WebGPU: three's pipeline cache is watched for pipelines made by a draw (a precompile is the warm-up's own)
    const pipes = (renderer as unknown as { _pipelines?: WatchedPipelines | null })._pipelines;
    if (pipes && typeof pipes._getRenderPipeline === "function" && pipes.caches instanceof Map) {
      const make = pipes._getRenderPipeline.bind(pipes);
      pipes._getRenderPipeline = (ro, vs, fs, key, promises) => {
        const before = pipes.caches.size;
        const out = make(ro, vs, fs, key, promises);
        if (pipes.caches.size > before && promises == null) this.named(performance.now(), describeRenderObject(ro));
        return out;
      };
    }
    // The load report names the renderer before the 30 s are in (a copy taken while loading)
    describeLoadSession(() => this.header());
  }

  /** The report's first fields: the preset, the browser, the GPU and how it is timed */
  private header(): RendererHeader {
    const layer = this.gpuLayer;
    const gl = layer.backend === "webgl" ? this.renderer.getContext() : null;
    return {
      preset: this.preset(),
      userAgent: navigator.userAgent,
      gpu: layer.gpuName ?? "unnamed",
      renderer: layer.backend,
      gpuTimer: layer.timer?.source ?? null,
      // WebGPU compiles its pipelines asynchronously by design
      parallelShaderCompile: gl ? !!gl.getExtension("KHR_parallel_shader_compile") : true,
    };
  }

  /** A late compile, under its second */
  private named(nowMs: number, name: string): void {
    if (this.done || this.t0 < 0) return;
    const s = Math.floor((nowMs - this.t0) / 1000);
    if (s >= DURATION_S) return;
    const list = this.fresh.get(s) ?? [];
    list.push(name);
    this.fresh.set(s, list);
    console.info(`[perf] s${s} new ${this.gpuLayer.backend === "webgl" ? "program" : "pipeline"}: ${name}`);
  }

  /** WebGL: the programs made since the last look, named, each against the nearest one already made for its material */
  private namePrograms(nowMs: number): void {
    const programs = (this.renderer.info as { programs?: WebGLProgramInfo[] | null }).programs;
    if (!programs) return;
    for (const p of programs) {
      if (this.seenPrograms.has(p)) continue;
      const known = [...this.seenPrograms] as WebGLProgramInfo[];
      this.seenPrograms.add(p);
      if (this.t0 < 0) continue;
      this.named(nowMs, describeProgram(p, known));
    }
  }

  /** Whether the page asked for the report (`?perf=1`, also next to `?perf=inspector`) */
  static requested(): boolean {
    return typeof window !== "undefined" && new URLSearchParams(window.location.search).getAll("perf").includes("1");
  }

  /** A drawn frame's GPU time, counted in the second it arrives (a few frames after it was drawn) */
  gpu(frame: GpuFrameTime, nowMs: number): void {
    const b = this.bucket(nowMs);
    if (!b) return;
    b.gpuMs += frame.totalMs;
    b.gpuFrames++;
    b.maxGpuMs = Math.max(b.maxGpuMs, frame.totalMs);
  }

  private bucket(nowMs: number): Bucket | null {
    if (this.done || this.t0 < 0) return null;
    const s = Math.floor((nowMs - this.t0) / 1000);
    if (s >= DURATION_S) {
      this.finish();
      return null;
    }
    while (this.buckets.length <= s) {
      this.buckets.push({ frames: 0, maxFrameMs: 0, over50: 0, simMs: 0, probeMs: 0, renderMs: 0, maxRenderMs: 0, idleMs: 0, maxIdleMs: 0, programs: 0, textures: 0, geometries: 0, gpuMs: 0, gpuFrames: 0, maxGpuMs: 0, pass: emptyTotals() });
    }
    return this.buckets[s];
  }

  /** Start of a frame while driving (the report starts on the first one) */
  frame(nowMs: number): void {
    if (this.done) return;
    if (this.t0 < 0) {
      this.namePrograms(nowMs);
      this.t0 = nowMs;
      this.last = nowMs;
      this.prev = this.counts();
      this.meter?.snapshot(this.passPrev);
      noteDrivingFrame(this);
      return;
    }
    const b = this.bucket(nowMs);
    if (!b) return;
    const dt = nowMs - this.last;
    this.last = nowMs;
    b.frames++;
    b.maxFrameMs = Math.max(b.maxFrameMs, dt);
    if (dt > 50) b.over50++;
    const c = this.counts();
    if (c.programs > this.prev.programs && this.gpuLayer.backend === "webgl") this.namePrograms(nowMs);
    b.programs += c.programs - this.prev.programs;
    b.textures += c.textures - this.prev.textures;
    b.geometries += c.geometries - this.prev.geometries;
    this.prev = c;
    // What the frames since the last drew (the previous frame's renders), into this second
    if (this.meter) {
      this.meter.snapshot(this.passNow);
      addTotals(b.pass, diffTotals(this.passNow, this.passPrev, this.passDiff));
      this.meter.snapshot(this.passPrev);
    }
  }

  begin(): void {
    if (this.t0 >= 0 && !this.done) this.sectionStart = performance.now();
  }

  end(section: Section): void {
    const start = this.sectionStart;
    this.sectionStart = null;
    if (start === null || this.t0 < 0 || this.done) return;
    const now = performance.now();
    const b = this.bucket(now);
    if (!b) return;
    const ms = now - start;
    if (section === "sim") b.simMs += ms;
    else if (section === "probe") b.probeMs += ms;
    else if (section === "idle") {
      b.idleMs += ms;
      b.maxIdleMs = Math.max(b.maxIdleMs, ms);
    } else {
      b.renderMs += ms;
      b.maxRenderMs = Math.max(b.maxRenderMs, ms);
    }
  }

  private counts() {
    const info = this.renderer.info as THREE.WebGLInfo & { memory: { programs?: number } };
    return { programs: info.programs?.length ?? info.memory.programs ?? 0, textures: info.memory.textures, geometries: info.memory.geometries };
  }

  private finish(): void {
    this.done = true;
    const round = (v: number) => Math.round(v);
    const rows = this.buckets.map((b, s) => ({
      second: s,
      fps: b.frames,
      worstFrameMs: round(b.maxFrameMs),
      over50ms: b.over50,
      simMs: round(b.simMs),
      probeMs: round(b.probeMs),
      renderMs: round(b.renderMs),
      worstRenderMs: round(b.maxRenderMs),
      tvRaycastMs: round(b.idleMs),
      worstTvRaycastMs: round(b.maxIdleMs),
      newPrograms: b.programs,
      newTextures: b.textures,
      newGeometries: b.geometries,
      gpuMs: b.gpuFrames ? Math.round((10 * b.gpuMs) / b.gpuFrames) / 10 : null,
      worstGpuMs: b.gpuFrames ? Math.round(10 * b.maxGpuMs) / 10 : null,
      ...(this.meter ? perFrameRow(b.pass, b.frames, 1, this.meter.webgpu) : {}),
    }));
    // The load report's fields follow these (load-profiler.ts; without `?perf=1`'s profiler, this report as it is)
    const report = withLoadReport(
      {
        ...this.header(),
        rows,
        /** Per second, what was compiled while driving (WebGL programs, WebGPU pipelines made by a draw) */
        compiled: Object.fromEntries(this.fresh),
      },
      this
    );
    (window as unknown as { __lcStartupReport: unknown }).__lcStartupReport = report;
    console.info(
      `[perf] first ${DURATION_S} s on track · ${report.preset} · ${report.gpu} · ${report.renderer} · GPU timer: ${report.gpuTimer ?? "none"} · parallel shader compile: ${report.parallelShaderCompile}`
    );
    console.table(rows);
    console.info("[perf] copy this:", JSON.stringify(report));
  }
}

