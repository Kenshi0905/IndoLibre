import { GPU_TIME_TRUSTED_RATIO, percentile } from "./adaptive-quality";
import { cpuPressure, type CpuPressureState } from "./cpu-pressure";
import { GPU_PASSES, type GpuFrameTime, type GpuLayer, type GpuPass } from "./gpu-layer";
import { loafScriptName, type LoafEntry } from "./load-profiler";
import { formatLoadTimeline, loadMarks, stagesDuring } from "./load-timeline";
import { METER_PASSES, diffTotals, emptyTotals, type MeterPass, type PassMeter, type PassTotals } from "./pass-meter";

/**
 * `?perf=1`, the whole session: a line every 10 s for as long as the game is open, next to the first-30-s report of
 * startup-monitor.ts. Made for the stutters that only come after minutes (a phone heating up): the frame times, how
 * much of each frame was the page's own work, the simulation worker's, the memory, and what the automatic quality
 * did and when. The pause menu copies it or saves it as a file, so a player on a phone (no console) can send it.
 *
 * Per line: the frames drawn per second, the 50th / 95th percentile and the longest interval between drawn frames,
 * the drawn frames over 50 ms, the page's work per frame (50th / 95th percentile: low work with long frames is the
 * GPU or the system, high work is the page itself), the page's simulation and the worker's per second, the JS heap
 * where the browser tells it (Chrome), the drawing size and the step-down level. Where the GPU layer has a timer
 * (gpu-layer.ts: WebGL timer queries on desktop Chrome / Edge, WebGPU timestamp queries), the GPU's own ms per drawn
 * frame (50th / 95th percentile) and its median split into the scene, the shadow maps and the post chain: GPU ms near
 * the frame time is a GPU-bound frame, GPU ms far under it with long frames is the CPU (or the system). A GPU figure
 * well over the frame interval is marked `*`: that timer counts more than the GPU's work (seen on a Mac, likely
 * overlapping passes or waiting between submit and finish). Works on both renderers. Kept on
 * `window.__lcPerfReport`.
 *
 * Where the browser reports Long Animation Frames (Chromium 123+), each line also counts the frames it flagged (over
 * 50 ms), their blocking time and the scripts that took the most of them (source, function, what called it), and a
 * frame over LOAF_NOTE_MS gets an event line of its own with its scripts: a hitch says whose work it was. A long frame
 * while loading also names the loading's stage(s) it fell in (load-timeline.ts), and the report lists the stages with
 * their times and the shader programs each linked: a slow load says which stage held it.
 *
 * Where the browser reports the CPU's pressure (cpu-pressure.ts, Compute Pressure: Chromium on desktop and Android),
 * each line says the worst state it saw (nominal, fair, serious, critical; `-` without an observer), next to the
 * step-down level it may hurry.
 *
 * With the pass meter (pass-meter.ts), each line also splits the page's render work per drawn frame: the CPU ms of
 * the view, the shadow maps, the reflection probe, the mirrors and the post chain, the draw calls and renders, and on
 * WebGPU the queue's submits and uploads.
 */

/** Seconds per line */
export const ROW_S = 10;
/** Lines kept: 3 hours (older ones go, the first few stay) */
const MAX_ROWS = 1080;
const KEEP_FIRST_ROWS = 6;
/** A drawn frame this long is a long frame (ms) */
const LONG_FRAME_MS = 50;
/** A Long Animation Frame this long gets an event line with its scripts (ms) */
const LOAF_NOTE_MS = 150;
/** Scripts named per line / per event */
const LOAF_TOP = 3;

export type PerfPhase = "drive" | "pause" | "menu" | "replay" | "load";

export interface PerfRow {
  /** Seconds since the report started, at the end of the line's window */
  t: number;
  /** What the game was doing for most of it */
  phase: PerfPhase;
  fps: number;
  p50: number;
  p95: number;
  max: number;
  long: number;
  /** The page's work per drawn frame (ms) */
  work50: number;
  work95: number;
  /** The page's own simulation (online races, a wheel, an AI race the worker does not run), ms per second */
  simMsPerS: number;
  /** The worker's simulation: share of its time busy (%), and its longest wake (ms); null without one */
  workerPct: number | null;
  workerMaxMs: number | null;
  heapMb: number | null;
  /** The GPU's ms per drawn frame (null without a GPU timer), and its median per pass */
  gpu50: number | null;
  gpu95: number | null;
  gpuPasses: Partial<Record<GpuPass, number>> | null;
  /** The drawing buffer (px) and the step-down level then */
  size: string;
  level: number;
  /** The worst CPU pressure seen in the line's window (null: the browser reports none) */
  pressure: CpuPressureState | null;
  /** The render work per drawn frame from the pass meter (null without one) */
  cpu: CpuSplit | null;
  /** Long Animation Frames (null where the browser has none): their count, blocking ms and top scripts */
  loaf: { n: number; blockMs: number; top: string } | null;
}

/** Per drawn frame: CPU ms per pass, draws, renders, and WebGPU's submits and uploads (null on WebGL) */
export interface CpuSplit {
  ms: Record<MeterPass, number>;
  draws: number;
  renders: number;
  submits: number | null;
  uploads: number | null;
}

export interface PerfNote {
  t: number;
  text: string;
}

export interface PerfRenderState {
  /** "Medium · render 100% · auto quality on · 60 fps" */
  settings: string;
  level: number;
}

export interface PerfReportData {
  started: string;
  build: string;
  device: string;
  settings: string;
  rows: readonly PerfRow[];
  notes: readonly PerfNote[];
  durationS: number;
  startup: unknown;
  /** The loading's stages, one line each (load-timeline.ts formatLoadTimeline) */
  loadStages?: readonly string[];
}

const r1 = (v: number) => Math.round(v * 10) / 10;
/** "1:05"; before the session's first frame "-0:12" (it printed "-1:-12" for 12 s before) */
const clock = (s: number) => {
  const a = Math.abs(s);
  return `${s < 0 && a >= 0.5 ? "-" : ""}${Math.floor(a / 60)}:${String(Math.floor(a % 60)).padStart(2, "0")}`;
};

/** "scene 4.1 shadows 1.2 post 0.8", the passes the timer told apart */
const gpuSplit = (passes: Partial<Record<GpuPass, number>>) =>
  GPU_PASSES.filter((p) => passes[p] !== undefined)
    .map((p) => `${p} ${r1(passes[p]!)}`)
    .join(" ");

/** "view 9.1 shadows 3.2 probe 3.5 mirrors 0.4 post 1.2 · 915 draws 61 renders (66 submits 1980 uploads)" */
const cpuSplit = (c: CpuSplit) =>
  METER_PASSES.filter((p) => c.ms[p] >= 0.05)
    .map((p) => `${p} ${r1(c.ms[p])}`)
    .join(" ") +
  ` · ${Math.round(c.draws)} draws ${r1(c.renders)} renders` +
  (c.submits !== null ? ` (${r1(c.submits)} submits ${Math.round(c.uploads ?? 0)} uploads)` : "");

/** The GPU's median over the frames' own: its timer measures more than the GPU's work */
const gpuOverFrame = (r: PerfRow) => r.gpu50 !== null && r.p50 > 0 && r.gpu50 > r.p50 * GPU_TIME_TRUSTED_RATIO;

/** The report as plain text: a header, one line per 10 s, the step-down's notes, and the startup report */
export function formatPerfReport(d: PerfReportData): string {
  const lines = [
    `LibreCorsa performance report · ${d.started} · build ${d.build || "local"} · ${clock(d.durationS)} recorded`,
    `device: ${d.device}`,
    `now: ${d.settings}`,
    "",
    "time   state   fps  p50   p95   max   long  work50 work95  sim/s  worker      heap   size        step  cpu-pressure  gpu50 gpu95  gpu split  | cpu split per frame | long animation frames",
  ];
  for (const r of d.rows) {
    const worker = r.workerPct === null ? "-" : `${r1(r.workerPct)}% ${r1(r.workerMaxMs ?? 0)}ms`;
    lines.push(
      [
        clock(r.t).padEnd(6),
        r.phase.padEnd(7),
        String(Math.round(r.fps)).padStart(3),
        String(r1(r.p50)).padStart(5),
        String(r1(r.p95)).padStart(5),
        String(Math.round(r.max)).padStart(5),
        String(r.long).padStart(5),
        String(r1(r.work50)).padStart(6),
        String(r1(r.work95)).padStart(6),
        String(Math.round(r.simMsPerS)).padStart(6),
        worker.padStart(11),
        (r.heapMb === null ? "-" : `${Math.round(r.heapMb)}MB`).padStart(6),
        r.size.padStart(11),
        String(r.level).padStart(5),
        (r.pressure ?? "-").padStart(13),
        (r.gpu50 === null ? "-" : `${gpuOverFrame(r) ? "*" : ""}${r1(r.gpu50)}`).padStart(6),
        (r.gpu95 === null ? "-" : String(r1(r.gpu95))).padStart(5),
        r.gpuPasses ? ` ${gpuSplit(r.gpuPasses)}` : "",
        r.cpu ? ` | cpu ${cpuSplit(r.cpu)}` : "",
        r.loaf && r.loaf.n ? ` | ${r.loaf.n} blocking ${Math.round(r.loaf.blockMs)}ms${r.loaf.top ? `: ${r.loaf.top}` : ""}` : "",
      ].join(" ")
    );
  }
  if (d.rows.some(gpuOverFrame)) lines.push("* GPU ms over the frame time: this GPU timer counts more than the GPU's work");
  if (d.notes.length) {
    lines.push("", "events:");
    for (const n of d.notes) lines.push(`${clock(n.t)}  ${n.text}`);
  }
  if (d.loadStages?.length) {
    lines.push("", "loading stages (s from the first frame, length, programs linked):");
    lines.push(...d.loadStages);
  }
  if (d.startup) lines.push("", "first 30 s on track:", JSON.stringify(d.startup));
  return lines.join("\n");
}

interface Window10 {
  startMs: number;
  intervals: number[];
  work: number[];
  activeMs: number;
  simMs: number;
  phases: Record<PerfPhase, number>;
  workerSpanMs: number;
  workerBusyMs: number;
  workerMaxMs: number;
  gpu: number[];
  gpuPass: Record<GpuPass, number[]>;
  loafN: number;
  loafBlockMs: number;
  /** Script ms by "source function (invoker)" */
  loafScripts: Map<string, number>;
  /** The worst CPU pressure seen (index in PRESSURE_ORDER; -1: none reported) */
  pressure: number;
}

const PRESSURE_ORDER: readonly CpuPressureState[] = ["nominal", "fair", "serious", "critical"];

const freshWindow = (startMs: number): Window10 => ({
  startMs,
  intervals: [],
  work: [],
  activeMs: 0,
  simMs: 0,
  phases: { drive: 0, pause: 0, menu: 0, replay: 0, load: 0 },
  workerSpanMs: 0,
  workerBusyMs: 0,
  workerMaxMs: 0,
  gpu: [],
  gpuPass: Object.fromEntries(GPU_PASSES.map((p) => [p, []])) as unknown as Record<GpuPass, number[]>,
  loafN: 0,
  loafBlockMs: 0,
  loafScripts: new Map(),
  pressure: -1,
});

function topScripts(scripts: Map<string, number>, n: number): string {
  return [...scripts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, ms]) => `${name} ${Math.round(ms)}ms`)
    .join(", ");
}

export class SessionPerfMonitor {
  private readonly startedAt = new Date();
  private t0 = -1;
  private lastFrameMs = -1;
  private lastDrawnMs = -1;
  private win: Window10 = freshWindow(0);
  private readonly rows: PerfRow[] = [];
  /** The notes with their page times (ms): one made before the first frame is timed from it once there is one */
  private readonly notes: { ms: number; text: string }[] = [];
  private state: PerfRenderState = { settings: "", level: 0 };
  private hasWorker = false;
  private device = "";

  private loafObserver: PerformanceObserver | null = null;
  private loafSeen = false;

  private readonly passPrev: PassTotals = emptyTotals();
  private readonly passNow: PassTotals = emptyTotals();

  constructor(
    private readonly gpuLayer: GpuLayer,
    private readonly meter: PassMeter | null = null
  ) {
    // Long Animation Frames: Chromium 123+ (feature-detected; elsewhere the column stays empty)
    try {
      if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
        this.loafObserver = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) this.loaf(e as unknown as LoafEntry);
        });
        this.loafObserver.observe({ type: "long-animation-frame", buffered: false });
        this.loafSeen = true;
      }
    } catch {
      this.loafObserver = null;
    }
  }

  private loaf(e: LoafEntry): void {
    const w = this.win;
    w.loafN++;
    w.loafBlockMs += e.blockingDuration ?? 0;
    const own = new Map<string, number>();
    for (const s of e.scripts ?? []) {
      const name = loafScriptName(s);
      w.loafScripts.set(name, (w.loafScripts.get(name) ?? 0) + s.duration);
      own.set(name, (own.get(name) ?? 0) + s.duration);
    }
    if (e.duration >= LOAF_NOTE_MS) {
      const scripts = topScripts(own, LOAF_TOP);
      const stage = stagesDuring(e.startTime, e.startTime + e.duration);
      this.note(
        e.startTime,
        `long frame ${Math.round(e.duration)} ms, blocking ${Math.round(e.blockingDuration ?? 0)} ms${scripts ? `: ${scripts}` : " (no script: rendering, style or layout)"}${stage ? ` [loading: ${stage}]` : ""}`
      );
    }
  }

  /** Stops watching for long frames (the session's end) */
  dispose(): void {
    this.loafObserver?.disconnect();
    this.loafObserver = null;
  }

  /** Whether the page asked for it (`?perf=1`, also next to `?perf=inspector`) */
  static requested(): boolean {
    return typeof window !== "undefined" && new URLSearchParams(window.location.search).getAll("perf").includes("1");
  }

  /** A drawn frame's GPU time from the GPU layer (it arrives a few frames late; counted in the window it lands in) */
  gpu(frame: GpuFrameTime): void {
    const w = this.win;
    w.gpu.push(frame.totalMs);
    for (const p of GPU_PASSES) {
      const ms = frame.passes[p];
      if (ms !== undefined) w.gpuPass[p].push(ms);
    }
  }

  private nowS(nowMs: number): number {
    return this.t0 < 0 ? 0 : (nowMs - this.t0) / 1000;
  }

  /**
   * Every animation frame, after its work: `drawn` whether it drew the scene, `workMs` the page's time on it, `simMs`
   * the page's own simulation in it
   */
  frame(nowMs: number, drawn: boolean, phase: PerfPhase, workMs: number, simMs: number): void {
    if (this.t0 < 0) {
      // The page's clock, as the long frames and the loading's stages have it (a frame's own time can be from before
      // the long task that held it back)
      this.t0 = performance.now();
      this.win = freshWindow(nowMs);
      this.meter?.snapshot(this.passPrev);
      this.lastFrameMs = nowMs;
      this.lastDrawnMs = nowMs;
      return;
    }
    const pressure = cpuPressure();
    if (pressure) this.win.pressure = Math.max(this.win.pressure, PRESSURE_ORDER.indexOf(pressure));
    const w = this.win;
    const dt = nowMs - this.lastFrameMs;
    this.lastFrameMs = nowMs;
    // A hidden tab or a debugger: not a frame time
    if (dt > 0 && dt < 1000) {
      w.activeMs += dt;
      w.phases[phase] += dt;
    }
    w.simMs += simMs;
    if (drawn) {
      const interval = nowMs - this.lastDrawnMs;
      this.lastDrawnMs = nowMs;
      if (interval > 0 && interval < 1000) w.intervals.push(interval);
      w.work.push(workMs);
    }
    if (nowMs - w.startMs >= ROW_S * 1000) this.closeRow(nowMs);
  }

  /** The worker's timing report (sim-protocol `perf`) */
  worker(spanMs: number, busyMs: number, maxWakeMs: number): void {
    this.hasWorker = true;
    this.win.workerSpanMs += spanMs;
    this.win.workerBusyMs += busyMs;
    this.win.workerMaxMs = Math.max(this.win.workerMaxMs, maxWakeMs);
  }

  /** What the renderer is set to now (the settings line and the step-down level) */
  setRenderState(state: PerfRenderState): void {
    this.state = state;
  }

  /** Something worth a line of its own: a step down, the cap switched */
  note(nowMs: number, text: string): void {
    this.notes.push({ ms: nowMs, text });
    if (this.notes.length > 200) this.notes.splice(0, this.notes.length - 200);
  }

  private closeRow(nowMs: number): void {
    const w = this.win;
    const intervals = w.intervals.sort((a, b) => a - b);
    const work = w.work.sort((a, b) => a - b);
    const activeS = Math.max(w.activeMs, 1) / 1000;
    let phase: PerfPhase = "drive";
    for (const p of Object.keys(w.phases) as PerfPhase[]) if (w.phases[p] > w.phases[phase]) phase = p;
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    const gpu = w.gpu.sort((a, b) => a - b);
    let gpuPasses: Partial<Record<GpuPass, number>> | null = null;
    for (const p of GPU_PASSES) {
      const v = w.gpuPass[p].sort((a, b) => a - b);
      if (v.length) (gpuPasses ??= {})[p] = percentile(v, 0.5);
    }
    this.rows.push({
      t: this.nowS(nowMs),
      phase,
      fps: intervals.length / activeS,
      p50: percentile(intervals, 0.5),
      p95: percentile(intervals, 0.95),
      max: intervals.length ? intervals[intervals.length - 1] : 0,
      long: intervals.filter((v) => v > LONG_FRAME_MS).length,
      work50: percentile(work, 0.5),
      work95: percentile(work, 0.95),
      simMsPerS: w.simMs / activeS,
      workerPct: this.hasWorker && w.workerSpanMs > 0 ? (100 * w.workerBusyMs) / w.workerSpanMs : null,
      workerMaxMs: this.hasWorker && w.workerSpanMs > 0 ? w.workerMaxMs : null,
      heapMb: memory ? memory.usedJSHeapSize / 1048576 : null,
      gpu50: gpu.length ? percentile(gpu, 0.5) : null,
      gpu95: gpu.length ? percentile(gpu, 0.95) : null,
      gpuPasses,
      size: this.gpuLayer.drawingBufferSize(),
      level: this.state.level,
      pressure: w.pressure >= 0 ? PRESSURE_ORDER[w.pressure] : null,
      cpu: this.cpuSplit(work.length),
      loaf: this.loafSeen ? { n: w.loafN, blockMs: w.loafBlockMs, top: topScripts(w.loafScripts, LOAF_TOP) } : null,
    });
    if (this.rows.length > MAX_ROWS) this.rows.splice(KEEP_FIRST_ROWS, 1);
    this.win = freshWindow(nowMs);
  }

  /** The meter's totals since the last line, per drawn frame */
  private cpuSplit(drawn: number): CpuSplit | null {
    const meter = this.meter;
    if (!meter) return null;
    meter.snapshot(this.passNow);
    const d = diffTotals(this.passNow, this.passPrev);
    meter.snapshot(this.passPrev);
    const f = Math.max(drawn, 1);
    const ms = {} as Record<MeterPass, number>;
    for (const p of METER_PASSES) ms[p] = d.ms[p] / f;
    return {
      ms,
      draws: d.draws / f,
      renders: d.renders / f,
      submits: meter.webgpu ? d.submits / f : null,
      uploads: meter.webgpu ? d.uploads / f : null,
    };
  }

  private deviceLine(): string {
    if (this.device) return this.device;
    const layer = this.gpuLayer;
    const renderer = layer.backend === "webgl" ? "WebGL" : layer.backend === "webgpu" ? "WebGPU" : "WebGPURenderer on WebGL2";
    const timer = layer.timer ? `GPU timer: ${layer.timer.source}` : "no GPU timer";
    const gpu = `${layer.gpuName ?? "unnamed"} (${renderer}, ${timer})`;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const parts = [
      navigator.userAgent,
      `GPU ${gpu}`,
      `screen ${window.screen.width}x${window.screen.height} @${window.devicePixelRatio}`,
      `${nav.hardwareConcurrency ?? "?"} cores`,
      ...(nav.deviceMemory ? [`${nav.deviceMemory} GB`] : []),
      window.matchMedia("(pointer: coarse)").matches ? "touch" : "mouse",
    ];
    this.device = parts.join(" · ");
    return this.device;
  }

  /** The rows so far (the headless checks read them) */
  get lines(): readonly PerfRow[] {
    return this.rows;
  }

  get events(): readonly PerfNote[] {
    return this.notes.map((n) => ({ t: this.nowS(n.ms), text: n.text }));
  }

  /** The loading's stages, timed from the session's first frame (from the first stage before it has one) */
  private loadStages(): string[] {
    const marks = loadMarks();
    if (!marks.length) return [];
    return formatLoadTimeline(this.t0 >= 0 ? this.t0 : marks[0].t, marks);
  }

  /** The report as text, up to now; `build` the page's build id */
  report(build: string): string {
    const started = this.startedAt;
    const pad = (n: number) => String(n).padStart(2, "0");
    return formatPerfReport({
      started: `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())} ${pad(started.getHours())}:${pad(started.getMinutes())}`,
      build,
      device: this.deviceLine(),
      settings: this.state.settings,
      rows: this.rows,
      notes: this.events,
      durationS: this.lastFrameMs < 0 ? 0 : this.nowS(this.lastFrameMs),
      startup: (window as unknown as { __lcStartupReport?: unknown }).__lcStartupReport ?? null,
      loadStages: this.loadStages(),
    });
  }
}
