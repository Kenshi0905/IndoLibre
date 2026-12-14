import { setLoadMarkListener, type LoadMark } from "./load-timeline";

/**
 * `?perf=1`: how long the way onto the track takes and what froze the page on it (docs/PERFORMANCE.md, "Measuring load
 * time"). A run starts with the page (its zero is the navigation's start) or with a circuit picked while one is mounted
 * (its zero is the pick), and ends once the first 30 s on track are in. Over a run:
 *
 * - the page's long frames: Long Animation Frames where the browser reports them (Chromium), each with the scripts that
 *   took the most of it; else long tasks; else (Firefox, Safari: neither exists there) the gaps over 50 ms between
 *   animation frames, which carry no blocking time and no scripts;
 * - the loading's stages (load-timeline.ts `markLoad`), a few steps of the circuit's arrival and the menus' warm-ups
 *   (`noteLoadStep`), and the shell's milestones: the simulator mounted, each loading screen shown and gone, the title,
 *   the setup wizard, Drive pressed, the first frame on track. Each is also a `performance.mark` / `measure`, so the
 *   DevTools Performance panel shows them in its Timings track;
 * - each long frame lands in a bucket (loading: before the simulator mounted or under a loading screen; menus: the
 *   title, showroom and wizard; driving: the first 30 s on track) and is named by the stage or milestone it began in.
 *
 * Merged into `window.__lcStartupReport` with the first-30-s report (startup-monitor.ts) once those 30 s are in, and
 * copied at any point by the perf card's "Copy load report" or `window.__lcCopyLoadReport()` (`complete: false` before
 * the 30 s are in). Without `?perf=1` nothing here runs: every entry point returns after one flag check.
 *
 * Kept free of other imports (but load-timeline.ts) so TrackGate can load it on its own, early, only under `?perf=1`.
 */

/** The window on track the report covers (ms), as startup-monitor.ts's */
const DRIVE_WINDOW_MS = 30_000;
/** A frame or task this long is a long one (ms) */
const LONG_MS = 50;
/** Long frames listed one by one */
const LONGEST_LISTED = 15;
/** Long frames kept per run (a slow load on a weak GPU makes a few hundred) */
const MAX_TASKS = 4000;
/** Scripts named per long frame */
const SCRIPTS_PER_TASK = 3;

/** The parts of a Long Animation Frame entry read here (PerformanceLongAnimationFrameTiming) */
export interface LoafEntry {
  startTime: number;
  duration: number;
  blockingDuration?: number;
  scripts?: readonly {
    duration: number;
    invoker?: string;
    invokerType?: string;
    sourceURL?: string;
    sourceFunctionName?: string;
    sourceCharPosition?: number;
  }[];
}

/** "drive-session.js:1234 animate (FrameRequestCallback)": where a script's time went, short */
export function loafScriptName(s: NonNullable<LoafEntry["scripts"]>[number]): string {
  const file = (s.sourceURL ?? "").split("/").pop()?.split("?")[0] || "?";
  const at = s.sourceCharPosition !== undefined && s.sourceCharPosition >= 0 ? `:${s.sourceCharPosition}` : "";
  const fn = s.sourceFunctionName ? ` ${s.sourceFunctionName}` : "";
  const by = s.invoker || s.invokerType;
  return `${file}${at}${fn}${by ? ` (${by})` : ""}`;
}

/** What the session's renderer says of itself: the first-30-s report's header (startup-monitor.ts) */
export interface RendererHeader {
  preset: string;
  userAgent: string;
  gpu: string;
  renderer: string;
  gpuTimer: string | null;
  parallelShaderCompile: boolean;
}

/** The milestones the shell marks itself (LibreCorsaSimulator.tsx) */
export type ShellMilestone = "driveClicked" | "wizardFinished" | "driveWaitsForCircuit";

type Bucket = "loading" | "menus" | "driving";
type Source = "long-animation-frame" | "longtask" | "frame-gaps" | "none";

interface Task {
  t: number;
  ms: number;
  blockingMs: number | null;
  scripts: string[];
}

interface Stage {
  t: number;
  stage: string;
  programs: number | null;
  /** When the next stage began (or the session was built again); null while it is the last */
  end: number | null;
  endPrograms: number | null;
}

interface Run {
  startedBy: "page load" | "circuit pick";
  startMs: number;
  /** Stages, steps and milestones, as they came: a long frame is named by the last one before it */
  points: { t: number; name: string }[];
  milestones: Map<string, number>;
  stages: Stage[];
  loadingScreens: { shown: number; hidden: number | null }[];
  mounted: boolean;
  shellPhase: string | null;
  shellLoading: boolean | null;
  /** Sessions built in this run (load-timeline.ts resetLoadTimeline): more than one is a rebuild (a renderer swap, dev's doubled mount) */
  sessionsBuilt: number;
  track: string | null;
  car: string | null;
  header: (() => RendererHeader) | null;
  /** The first frame on track began / the frame after it began (that one drawn and handed over by then) */
  driveStartMs: number | null;
  driveShownMs: number | null;
  /** The first-30-s report that saw that frame (startup-monitor.ts): only its report ends the run */
  owner: object | null;
  tasks: Task[];
  dropped: number;
  /** The first-30-s report (startup-monitor.ts), once it is in */
  driving: Record<string, unknown> | null;
  /** The 30 s on track are over: nothing more is recorded */
  complete: boolean;
}

let decided = false;
let active = false;
let run: Run | null = null;
let observer: PerformanceObserver | null = null;
let source: Source = "none";
let gapLoop = 0;
let gapLast = -1;
let gapHidden = false;
let endTimer = 0;

function requested(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).getAll("perf").includes("1");
}

/** Whether the profiler runs on this page: decided once, by the first entry point called */
function on(): boolean {
  if (!decided) {
    decided = true;
    if (requested()) begin();
  }
  return active;
}

/** The run being recorded, or null (no `?perf=1`, or its 30 s on track are over) */
function live(): Run | null {
  return on() && run && !run.complete ? run : null;
}

function newRun(startedBy: Run["startedBy"], startMs: number): Run {
  return {
    startedBy,
    startMs,
    points: [],
    milestones: new Map(),
    stages: [],
    loadingScreens: [],
    mounted: false,
    shellPhase: null,
    shellLoading: null,
    sessionsBuilt: 0,
    track: null,
    car: null,
    header: null,
    driveStartMs: null,
    driveShownMs: null,
    owner: null,
    tasks: [],
    dropped: 0,
    driving: null,
    complete: false,
  };
}

function begin(): void {
  active = true;
  run = newRun("page load", 0);
  setLoadMarkListener(onLoadMark);
  (window as unknown as { __lcCopyLoadReport?: () => string }).__lcCopyLoadReport = copyFromConsole;
  observe();
}

// ---- DevTools marks and measures (Performance panel, Timings track)

function mark(name: string, t: number): void {
  try {
    performance.mark(`lc · ${name}`, { startTime: t });
  } catch {
    // An older browser without mark options: the report has the times anyway
  }
}

function measure(name: string, start: number, end: number): void {
  if (!(end >= start)) return;
  try {
    performance.measure(`lc · ${name}`, { start, end });
  } catch {
    // An older browser without measure options
  }
}

// ---- Long frames

function observe(): void {
  if (observer || gapLoop) return;
  let types: readonly string[] = [];
  try {
    types = typeof PerformanceObserver !== "undefined" ? (PerformanceObserver.supportedEntryTypes ?? []) : [];
  } catch {
    types = [];
  }
  const type = types.includes("long-animation-frame") ? "long-animation-frame" : types.includes("longtask") ? "longtask" : null;
  if (type) {
    try {
      observer = new PerformanceObserver((list) => take(list.getEntries() as unknown as readonly LoafEntry[]));
      // buffered: the long frames from before this point too (the page's own boot and hydration)
      observer.observe({ type, buffered: true });
      source = type;
      return;
    } catch {
      observer = null;
    }
  }
  source = "frame-gaps";
  gapLast = -1;
  gapHidden = document.hidden;
  document.addEventListener("visibilitychange", onVisibility);
  gapLoop = requestAnimationFrame(gapTick);
}

function onVisibility(): void {
  gapHidden = true;
}

/** Firefox, Safari: an animation frame more than 50 ms after the last is a long one (unless the page was hidden meanwhile) */
function gapTick(now: number): void {
  if (gapLast >= 0 && !gapHidden && now - gapLast > LONG_MS) take([{ startTime: gapLast, duration: now - gapLast }]);
  gapHidden = document.hidden;
  gapLast = now;
  gapLoop = requestAnimationFrame(gapTick);
}

function stopObserving(): void {
  if (observer) {
    // What the browser has queued but not delivered yet (the last frames of the window)
    try {
      take(observer.takeRecords() as unknown as readonly LoafEntry[]);
    } catch {
      // nothing queued
    }
    observer.disconnect();
    observer = null;
  }
  if (gapLoop) {
    cancelAnimationFrame(gapLoop);
    gapLoop = 0;
    document.removeEventListener("visibilitychange", onVisibility);
  }
}

function take(entries: readonly LoafEntry[]): void {
  const r = run;
  if (!r || r.complete) return;
  for (const e of entries) {
    const t = e.startTime;
    if (t < r.startMs || e.duration < LONG_MS) continue;
    if (r.driveStartMs !== null && t >= r.driveStartMs + DRIVE_WINDOW_MS) continue;
    if (r.tasks.length >= MAX_TASKS) {
      r.dropped++;
      continue;
    }
    let scripts: string[] = [];
    if (source === "long-animation-frame" && e.scripts?.length) {
      scripts = [...e.scripts]
        .sort((a, b) => b.duration - a.duration)
        .slice(0, SCRIPTS_PER_TASK)
        .map((s) => `${loafScriptName(s)} ${Math.round(s.duration)}ms`);
    }
    r.tasks.push({
      t,
      ms: e.duration,
      blockingMs: source === "long-animation-frame" ? (e.blockingDuration ?? null) : source === "longtask" ? Math.max(0, e.duration - LONG_MS) : null,
      scripts,
    });
  }
}

// ---- Stages, steps and milestones

function point(r: Run, name: string, t: number): void {
  r.points.push({ t, name });
}

/** A milestone: the first time it happens, or (`latest`) the last time before the first frame on track */
function milestone(r: Run, name: string, t: number, latest = false): void {
  if (r.milestones.has(name) && !(latest && r.driveStartMs === null)) return;
  r.milestones.set(name, t);
  point(r, name, t);
  mark(name, t);
}

/** A stage starts (or, with `name` null, the session is built again): the one before ends here */
function stageStarts(r: Run, t: number, name: string | null, programs: number | null): void {
  const open = r.stages[r.stages.length - 1];
  if (open && open.end === null && open.stage !== "ready") {
    open.end = t;
    open.endPrograms = programs;
    measure(`stage: ${open.stage}`, open.t, t);
  }
  if (name === null) return;
  r.stages.push({ t, stage: name, programs, end: null, endPrograms: null });
  point(r, name, t);
  mark(name, t);
}

function onLoadMark(m: LoadMark | null): void {
  const r = live();
  if (!r) return;
  if (m) stageStarts(r, m.t, m.stage, m.programs);
  else {
    r.sessionsBuilt++;
    stageStarts(r, performance.now(), null, null);
  }
}

/**
 * Starts the profiler with the page under `?perf=1` (TrackGate, before anything loads). Any other entry point starts it
 * too; this one only starts it as early as the page allows
 */
export function startLoadProfiler(): void {
  on();
}

/**
 * Another circuit is about to replace the mounted one (TrackGate's select, once the pick's circuit data is in and no
 * later pick replaced it): a new run, timed from the pick at `atMs`. The long frames since the pick come with it: from
 * the run before while it was still recording, else from the browser's buffer as far as it still holds them
 */
export function noteCircuitPick(atMs: number): void {
  if (!on()) return;
  if (endTimer) window.clearTimeout(endTimer);
  endTimer = 0;
  const before = run;
  run = newRun("circuit pick", atMs);
  if (before && !before.complete) run.tasks = before.tasks.filter((task) => task.t >= atMs);
  // Still running if the run before was recording; stopped (and started again here, buffered) if it had ended
  observe();
}

/** A step of the loading that load-timeline.ts doesn't mark (the circuit's arrival, the menus' warm-ups) */
export function noteLoadStep(name: string): void {
  const r = live();
  if (r) stageStarts(r, performance.now(), name, null);
}

/** The simulator mounted (LibreCorsaSimulator's first effect) */
export function noteSimulatorMounted(): void {
  const r = live();
  if (!r || r.mounted) return;
  r.mounted = true;
  const t = performance.now();
  milestone(r, "simulatorMounted", t);
  measure(r.startedBy === "page load" ? "page start → simulator mounted" : "circuit pick → simulator mounted", r.startMs, t);
}

/** The shell's state after a render: its phase, whether a loading screen is up, the circuit and car */
export function noteShell(phase: string, loadingVisible: boolean, track: string, car: string): void {
  const r = live();
  if (!r || !r.mounted) return;
  r.track = track;
  r.car = car;
  const t = performance.now();
  if (loadingVisible !== r.shellLoading) {
    if (loadingVisible) {
      r.loadingScreens.push({ shown: t, hidden: null });
      milestone(r, `loadingScreen${r.loadingScreens.length}Shown`, t);
    } else if (r.shellLoading) {
      const screen = r.loadingScreens[r.loadingScreens.length - 1];
      screen.hidden = t;
      milestone(r, `loadingScreen${r.loadingScreens.length}Hidden`, t);
      measure(`loading screen ${r.loadingScreens.length}`, screen.shown, t);
    }
    r.shellLoading = loadingVisible;
  }
  if (phase !== r.shellPhase) {
    r.shellPhase = phase;
    const name = phase === "title" ? "titleShown" : phase === "wizard" ? "wizardShown" : phase === "driving" ? "drivingPhase" : null;
    if (name) milestone(r, name, t);
  }
}

/** Drive pressed, the setup wizard's last step done, a drive that waits for the circuit (the last before the drive counts) */
export function noteLoadMilestone(name: ShellMilestone): void {
  const r = live();
  if (r) milestone(r, name, performance.now(), true);
}

/** The session that will report its first 30 s on track: its renderer's header (startup-monitor.ts) */
export function describeLoadSession(header: () => RendererHeader): void {
  const r = live();
  if (r) r.header = header;
}

/**
 * The first frame on track begins (startup-monitor.ts, `owner` the monitor that saw it): its time, the next frame's
 * (this one done by then), and the 30 s window
 */
export function noteDrivingFrame(owner: object): void {
  const r = live();
  if (!r || r.driveStartMs !== null) return;
  const t = performance.now();
  r.driveStartMs = t;
  r.owner = owner;
  milestone(r, "firstDrivingFrame", t);
  requestAnimationFrame(() => {
    if (r.complete || r.driveShownMs !== null) return;
    const shown = performance.now();
    r.driveShownMs = shown;
    milestone(r, "firstDrivingFrameShown", shown);
    const from = drivePress(r);
    if (from !== null) measure("Drive → on track", from, shown);
    measure(r.startedBy === "page load" ? "page start → on track" : "circuit pick → on track", r.startMs, shown);
  });
  // The first-30-s report ends the run (withLoadReport); this ends it if that report never comes (no frame on track after 30 s)
  endTimer = window.setTimeout(() => endRun(r), DRIVE_WINDOW_MS + 2000);
}

/** Where time to drive counts from: the setup wizard's last step when one came between, else the Drive press */
function drivePress(r: Run): number | null {
  const pressed = r.milestones.get("driveClicked");
  const wizard = r.milestones.get("wizardFinished");
  if (wizard !== undefined && (pressed === undefined || wizard >= pressed)) return wizard;
  return pressed ?? null;
}

function endRun(r: Run): void {
  if (r.complete) return;
  if (r === run) stopObserving();
  if (endTimer) window.clearTimeout(endTimer);
  endTimer = 0;
  r.complete = true;
  if (r.driveStartMs !== null) measure("first 30 s on track", r.driveStartMs, r.driveStartMs + DRIVE_WINDOW_MS);
}

/**
 * The first-30-s report (startup-monitor.ts, `owner` the monitor that made it) with the load report merged in: its own
 * fields as they were, the load's after them. The run ends with it. Without `?perf=1`, or from a monitor whose first
 * frame wasn't this run's (the circuit before a pick), the report as it came
 */
export function withLoadReport<T extends object>(driving: T, owner: object): T & Record<string, unknown> {
  const r = on() ? run : null;
  if (!r || r.owner !== owner) return driving as T & Record<string, unknown>;
  r.driving = driving as Record<string, unknown>;
  endRun(r);
  return buildReport(r) as T & Record<string, unknown>;
}

// ---- The report

interface BucketSum {
  count: number;
  totalMs: number;
  worstMs: number;
  /** null where the browser reports no blocking time (frame gaps) */
  blockingMs: number | null;
}

function bucketOf(r: Run, t: number): Bucket | null {
  if (r.driveStartMs !== null && t >= r.driveStartMs) return t < r.driveStartMs + DRIVE_WINDOW_MS ? "driving" : null;
  const mounted = r.milestones.get("simulatorMounted");
  if (mounted === undefined || t < mounted) return "loading";
  for (const s of r.loadingScreens) if (t >= s.shown && (s.hidden === null || t < s.hidden)) return "loading";
  return "menus";
}

/** The stage or milestone a span began in, and those it ran into: "a → b" */
function stageOf(points: readonly { t: number; name: string }[], start: number, end: number): string {
  let at = "start";
  const inside: string[] = [];
  for (const p of points) {
    if (p.t <= start) at = p.name;
    else if (p.t <= end) inside.push(p.name);
    else break;
  }
  const names = [at, ...inside];
  return names.length > 4 ? `${names.slice(0, 2).join(" → ")} → … → ${names[names.length - 1]}` : names.join(" → ");
}

const round = (v: number) => Math.round(v);
const sumOf = (rows: readonly Record<string, unknown>[], key: string) => rows.reduce((s, row) => s + (typeof row[key] === "number" ? (row[key] as number) : 0), 0);
const maxOf = (rows: readonly Record<string, unknown>[], key: string) => rows.reduce((m, row) => Math.max(m, typeof row[key] === "number" ? (row[key] as number) : 0), 0);

function scenarioOf(r: Run): string {
  const asked = (new URLSearchParams(window.location.search).get("scenario") ?? "").replace(/[^\w .-]/g, "").slice(0, 40);
  if (asked) return asked;
  if (r.startedBy === "circuit pick") return "circuit switch";
  return r.milestones.has("wizardShown") ? "first run, setup wizard" : "title Drive";
}

function headerOf(r: Run): Record<string, unknown> {
  if (r.driving) return r.driving;
  let header: RendererHeader | null = null;
  try {
    header = r.header?.() ?? null;
  } catch {
    header = null;
  }
  return {
    ...(header ?? { preset: "", userAgent: navigator.userAgent, gpu: "unnamed", renderer: "", gpuTimer: null, parallelShaderCompile: null }),
    rows: [],
    compiled: {},
  };
}

function buildReport(r: Run): Record<string, unknown> {
  const rel = (t: number | null | undefined) => (t === null || t === undefined ? null : round(t - r.startMs));
  const points = [...r.points].sort((a, b) => a.t - b.t);
  const sums: Record<Bucket, BucketSum> = {
    loading: { count: 0, totalMs: 0, worstMs: 0, blockingMs: 0 },
    menus: { count: 0, totalMs: 0, worstMs: 0, blockingMs: 0 },
    driving: { count: 0, totalMs: 0, worstMs: 0, blockingMs: 0 },
  };
  const counted: (Task & { bucket: Bucket })[] = [];
  for (const task of r.tasks) {
    const bucket = bucketOf(r, task.t);
    if (!bucket) continue;
    const s = sums[bucket];
    s.count++;
    s.totalMs += task.ms;
    s.worstMs = Math.max(s.worstMs, task.ms);
    s.blockingMs = s.blockingMs === null || task.blockingMs === null ? null : s.blockingMs + task.blockingMs;
    counted.push({ ...task, bucket });
  }
  for (const s of Object.values(sums)) {
    s.totalMs = round(s.totalMs);
    s.worstMs = round(s.worstMs);
    if (s.blockingMs !== null) s.blockingMs = round(s.blockingMs);
  }
  const longest = counted
    .sort((a, b) => b.ms - a.ms)
    .slice(0, LONGEST_LISTED)
    .map((task) => ({
      atMs: rel(task.t),
      ms: round(task.ms),
      blockingMs: task.blockingMs === null ? null : round(task.blockingMs),
      phase: task.bucket,
      stage: stageOf(points, task.t, task.t + task.ms),
      scripts: task.scripts,
    }));
  const stages = r.stages.map((s) => ({
    stage: s.stage,
    atMs: rel(s.t),
    /** Until the next stage began (idle time in the menus included); null for "ready" and the last one */
    ms: s.stage === "ready" || s.end === null ? null : round(s.end - s.t),
    programsLinked: s.programs !== null && s.endPrograms !== null ? s.endPrograms - s.programs : null,
  }));
  const shown = r.driveShownMs ?? r.driveStartMs;
  const from = drivePress(r);
  const pressed = r.milestones.get("driveClicked");
  const rows = Array.isArray(r.driving?.rows) ? (r.driving.rows as Record<string, unknown>[]) : null;
  return {
    ...headerOf(r),
    loadReport: 1,
    complete: r.complete,
    scenario: scenarioOf(r),
    startedBy: r.startedBy,
    build: document.querySelector('meta[name="lc-build"]')?.getAttribute("content") ?? "",
    track: r.track,
    car: r.car,
    /** Drive pressed (or the setup wizard's last step, when it came between) → the first frame on track drawn */
    timeToDriveMs: shown !== null && from !== null ? round(shown - from) : null,
    /** Drive pressed → the first frame on track drawn, the time in the setup wizard included */
    drivePressToDriveMs: shown !== null && pressed !== undefined ? round(shown - pressed) : null,
    /** The page's start (or the circuit's pick) → the first frame on track drawn */
    bootToDriveMs: shown !== null ? round(shown - r.startMs) : null,
    milestones: Object.fromEntries([...r.milestones.entries()].sort((a, b) => a[1] - b[1]).map(([name, t]) => [name, rel(t)])),
    loadingScreens: r.loadingScreens.map((s) => ({ shownAtMs: rel(s.shown), ms: s.hidden === null ? null : round(s.hidden - s.shown) })),
    stages,
    sessionsBuilt: r.sessionsBuilt,
    longTaskSource: source,
    tasksOver50ms: sums,
    ...(r.dropped ? { tasksNotKept: r.dropped } : {}),
    longestTasks: longest,
    driving: rows
      ? {
          framesOver50ms: sumOf(rows, "over50ms"),
          worstFrameMs: maxOf(rows, "worstFrameMs"),
          /** Programs (WebGPU: pipelines) compiled while driving: the warm-up missed them */
          lateCompiledPrograms: sumOf(rows, "newPrograms"),
        }
      : null,
  };
}

/**
 * Whether there is a load report to copy (the profiler runs: `?perf=1`). Read in a render, so it never starts the
 * profiler itself: by the time the perf card shows, the session's own report has (startup-monitor.ts)
 */
export function loadReportAvailable(): boolean {
  return active && run !== null;
}

/** The load report so far as compact JSON, or null without `?perf=1` (the perf card's "Copy load report") */
export function loadReportJson(): string | null {
  const r = on() ? run : null;
  return r ? JSON.stringify(buildReport(r)) : null;
}

/**
 * `window.__lcCopyLoadReport()`: copies the report and returns it. A copy from the DevTools console is usually refused (the
 * page isn't focused there): `copy(__lcCopyLoadReport())` copies it with the console's own helper
 */
function copyFromConsole(): string {
  const text = loadReportJson() ?? "";
  try {
    void navigator.clipboard
      ?.writeText(text)
      .then(
        () => console.info("[perf] load report copied"),
        () => console.info("[perf] the browser refused the clipboard here: copy(__lcCopyLoadReport()) copies it from DevTools")
      );
  } catch {
    // No clipboard: the text is returned
  }
  return text;
}
