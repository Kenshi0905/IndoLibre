/**
 * The loading's stages as page times, for the `?perf=1` report (session-perf.ts): where a long frame while loading fell
 * (the session's build, the environment's bake, the shaders' compile, the warm-up's steps), and how many programs each
 * stage linked. Kept at module level because the session's build starts before the report exists. A few dozen marks a
 * session (an array push each), so it is always on: the report reads it only with `?perf=1`.
 */

export interface LoadMark {
  /** performance.now() at the stage's start (ms) */
  t: number;
  stage: string;
  /** Shader programs the renderer had at the stage's start (renderer.info.programs), where known */
  programs: number | null;
}

/** Marks kept (a session's loading makes ~25; a session rebuilt keeps the last ones) */
const MAX_MARKS = 120;
const marks: LoadMark[] = [];
/**
 * `?perf=1`'s load profiler (load-profiler.ts) hears each mark, and each reset as null. Null without it: one check
 */
let listener: ((mark: LoadMark | null) => void) | null = null;

export function setLoadMarkListener(fn: ((mark: LoadMark | null) => void) | null): void {
  listener = fn;
}

/** A stage starts now; `programs` the renderer's program count at this point, where it has one */
export function markLoad(stage: string, programs: number | null = null): void {
  const mark = { t: performance.now(), stage, programs };
  marks.push(mark);
  if (marks.length > MAX_MARKS) marks.splice(0, marks.length - MAX_MARKS);
  listener?.(mark);
}

/** A new session's loading starts: the marks of the one before go */
export function resetLoadTimeline(): void {
  marks.length = 0;
  listener?.(null);
}

export function loadMarks(): readonly LoadMark[] {
  return marks;
}

/** The stage a page time fell in (the last mark at or before it), or null before the first */
export function stageAt(t: number, from: readonly LoadMark[] = marks): LoadMark | null {
  let found: LoadMark | null = null;
  for (const m of from) {
    if (m.t <= t) found = m;
    else break;
  }
  return found;
}

/**
 * The stages a span of page time touched: "renderer → environment bake", or the one stage. Empty when the span is
 * before the first mark or after the loading's last (its "ready" stage is named once, the drive afterwards is not)
 */
export function stagesDuring(startMs: number, endMs: number, from: readonly LoadMark[] = marks): string {
  const first = stageAt(startMs, from);
  const inside = from.filter((m) => m.t > startMs && m.t <= endMs);
  const all = [...(first ? [first] : []), ...inside];
  if (!all.length) return "";
  if (all.length === 1 && all[0].stage === "ready" && first) return "";
  const names = all.map((m) => m.stage);
  return names.length > 4 ? `${names.slice(0, 2).join(" → ")} → … → ${names[names.length - 1]}` : names.join(" → ");
}

/** The stages as report lines: start (s, relative to `zeroMs`), length, programs linked in it */
export function formatLoadTimeline(zeroMs: number, from: readonly LoadMark[] = marks): string[] {
  const out: string[] = [];
  for (let i = 0; i < from.length; i++) {
    const m = from[i];
    const next = from[i + 1];
    const ms = next ? next.t - m.t : null;
    const linked = next && m.programs !== null && next.programs !== null ? next.programs - m.programs : null;
    const at = ((m.t - zeroMs) / 1000).toFixed(2).padStart(7);
    out.push(`${at} s  ${(ms === null ? "-" : `${Math.round(ms)} ms`).padStart(8)}  ${linked === null ? "" : `${linked} programs  `}${m.stage}`);
  }
  return out;
}
