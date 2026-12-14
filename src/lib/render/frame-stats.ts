import type { UsageExtras } from "../net/usage-modes";
import { percentile } from "./adaptive-quality";

/**
 * The frame rate of the last minute of driving, always on, for bug reports: players who report lag (issues #111,
 * #116) were asked to reload with `?perf=1` and drive again; the report now carries the numbers itself.
 *
 * Only frames drawn while driving count, the frames the automatic quality judges: not the pause menu (the scene keeps
 * drawing under it), the title menu, a replay or a hidden tab. "The last minute" is a minute of driving, so a long
 * pause before the report does not water it down; the module keeps it for the page, so a report written from the
 * title menu after a drive still has it. A gap longer than 2 s (a hidden tab, the debugger) is not a frame.
 */

/** Seconds of driving summed up */
const WINDOW_S = 60;
/** Intervals kept: a minute at 240 Hz */
const CAPACITY = 14_400;
/** A longer gap is not a frame (a hidden tab, a debugger stop) */
const MAX_INTERVAL_MS = 2000;
/** A drawn frame this long is a long frame */
const LONG_FRAME_MS = 50;

/**
 * A stutter, for the usage counter: a warm drawn frame over STUTTER_RATIO times the typical frame just before it and
 * over STUTTER_FLOOR_MS. The typical frame is the median of the last TYPICAL_FRAMES drawn driving frames, so a spike
 * does not move it and a frame rate that settles somewhere else is followed within half a second or so.
 *
 * Long frames (over 50 ms) say how slow a stretch was: every frame of a 19 fps stretch is one. Stutters say how uneven
 * it was: a steady 25 fps has none, a 120 fps stretch broken by 60 ms garbage collections has one per spike.
 *
 * 2.4 rather than 2, so the screen's own steps never decide it: on a 60 Hz screen frames come in 16.7 ms steps, and a
 * frame one step late (33.3 ms, under 2.4 x 16.7 = 40) is a dropped frame, not a stutter, while two steps late (50 ms)
 * is; under the 30 fps cap (33.3 ms frames) the line falls at 80 ms, between four and five 60 Hz steps, where 2 or
 * 2.5 would sit on a step and leave it to the jitter. A steady 25 fps on a 60 Hz screen alternates 33.3 and 50 ms:
 * its typical frame is one of them and neither is 2.4 times the other.
 *
 * The 30 ms floor keeps fast screens' small slips out (at 144 Hz, 2.4 x 6.9 ms is 17 ms: two missed refreshes): only a
 * frame that drops the moment's rate under about 33 fps counts there, and it sits between the steps of the common fast
 * screens (90 Hz: 22.2 | 33.3 ms, 120 Hz: 25 | 33.3, 144 Hz: 27.8 | 34.7, 240 Hz: 29.2 | 33.3).
 */
export const STUTTER_RATIO = 2.4;
export const STUTTER_FLOOR_MS = 30;
/** The frames the typical frame is the median of (about half a second at 60 fps) */
const TYPICAL_FRAMES = 31;
/**
 * A gap this much longer than the frame's own interval since the last driving frame: driving stopped in between (the
 * pause menu, a replay), and the typical frame starts again (the graphics may have changed meanwhile)
 */
const TYPICAL_RESTART_GAP_MS = 250;

/** What held the frame rate: usage-modes.ts `hold` (usage-render.ts frameHoldOf) */
export type FrameHold = NonNullable<UsageExtras["hold"]>;

export interface FrameSummary {
  /** Seconds of driving the numbers cover (at most a minute) */
  seconds: number;
  fps: number;
  /** Typical and 95th-percentile time between drawn frames (ms) */
  p50Ms: number;
  p95Ms: number;
  /** Drawn frames over 50 ms */
  longFrames: number;
  /** Seconds since the last frame counted (a report from the menus some time after the drive) */
  agoS: number;
  /** The graphics as the frames were drawn: preset, resolution, frame cap, what the automatic quality lowered */
  graphics: string | null;
}

const intervals = new Float32Array(CAPACITY);
let count = 0;
let next = 0;
let lastAtMs = -1;
let graphics: string | null = null;

/**
 * The same frames summed since the usage counter's stretch began (net/use-usage-counter.ts takes them as each stretch
 * ends): how many, their ms, how many were long, how many were stutters, and the ms driven under the player's own cap
 * and under a hold of the system's
 */
export interface StretchFrames {
  frames: number;
  ms: number;
  long: number;
  stutter: number;
  ownMs: number;
  system30Ms: number;
}
const stretch: StretchFrames = { frames: 0, ms: 0, long: 0, stutter: 0, ownMs: 0, system30Ms: 0 };

/** The last TYPICAL_FRAMES driving frames as they came, and the same sorted (no allocation in the frame loop) */
const typicalRing = new Float64Array(TYPICAL_FRAMES);
const typicalSorted = new Float64Array(TYPICAL_FRAMES);
let typicalCount = 0;
let typicalNext = 0;

function typicalAdd(ms: number): void {
  if (typicalCount === TYPICAL_FRAMES) {
    // The oldest leaves the sorted window
    const old = typicalRing[typicalNext];
    let i = 0;
    while (i < typicalCount - 1 && typicalSorted[i] !== old) i++;
    typicalSorted.copyWithin(i, i + 1, typicalCount);
    typicalCount--;
  }
  let j = typicalCount;
  while (j > 0 && typicalSorted[j - 1] > ms) {
    typicalSorted[j] = typicalSorted[j - 1];
    j--;
  }
  typicalSorted[j] = ms;
  typicalCount++;
  typicalRing[typicalNext] = ms;
  typicalNext = (typicalNext + 1) % TYPICAL_FRAMES;
}

function typicalClear(): void {
  typicalCount = 0;
  typicalNext = 0;
}

/** Whether a frame of `intervalMs` is a stutter against the typical frame before it (none until the window is full) */
function isStutter(intervalMs: number): boolean {
  if (typicalCount < TYPICAL_FRAMES) return false;
  const typical = typicalSorted[(TYPICAL_FRAMES - 1) >> 1];
  return intervalMs > STUTTER_FLOOR_MS && intervalMs > STUTTER_RATIO * typical;
}

/**
 * A frame drawn while driving, `intervalMs` after the one before it. `warm`: past the session's warm-up (shaders and
 * textures still arriving in its first seconds on track), the frames the usage counter's bands count. `hold`: what
 * held the frame rate as it was drawn (usage-render.ts frameHoldOf)
 */
export function noteDrivingFrame(intervalMs: number, nowMs: number = performance.now(), warm = true, hold: FrameHold = "none"): void {
  if (!(intervalMs > 0) || intervalMs > MAX_INTERVAL_MS) return;
  // Driving stopped since the last one: the typical frame is learned again
  if (lastAtMs >= 0 && nowMs - lastAtMs > intervalMs + TYPICAL_RESTART_GAP_MS) typicalClear();
  if (warm) {
    stretch.frames++;
    stretch.ms += intervalMs;
    if (intervalMs > LONG_FRAME_MS) stretch.long++;
    if (isStutter(intervalMs)) stretch.stutter++;
    if (hold === "own") stretch.ownMs += intervalMs;
    else if (hold === "system30") stretch.system30Ms += intervalMs;
  }
  typicalAdd(intervalMs);
  intervals[next] = intervalMs;
  next = (next + 1) % CAPACITY;
  count = Math.min(count + 1, CAPACITY);
  lastAtMs = nowMs;
}

/** The driving frames since the last call (the usage counter's stretch), and starts the next count */
export function takeStretchFrames(): StretchFrames {
  const out = { ...stretch };
  stretch.frames = 0;
  stretch.ms = 0;
  stretch.long = 0;
  stretch.stutter = 0;
  stretch.ownMs = 0;
  stretch.system30Ms = 0;
  return out;
}

/** The graphics the frames are drawn with, kept beside them */
export function noteFrameGraphics(line: string): void {
  graphics = line;
}

/** The last minute of driving, or null before any */
export function drivingFrameSummary(nowMs: number = performance.now()): FrameSummary | null {
  if (count === 0) return null;
  const window: number[] = [];
  let totalMs = 0;
  for (let i = 1; i <= count && totalMs < WINDOW_S * 1000; i++) {
    const ms = intervals[(next - i + CAPACITY) % CAPACITY];
    window.push(ms);
    totalMs += ms;
  }
  const sorted = [...window].sort((a, b) => a - b);
  return {
    seconds: totalMs / 1000,
    fps: (window.length * 1000) / totalMs,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    longFrames: window.filter((ms) => ms > LONG_FRAME_MS).length,
    agoS: Math.max(0, (nowMs - lastAtMs) / 1000),
    graphics,
  };
}

/** What drove the car, a sample a simulated frame while driving: about the last minute of them */
const INPUT_SAMPLES = 3600;
const inputCodes = new Uint8Array(INPUT_SAMPLES);
const inputNames: string[] = [];
let inputCount = 0;
let inputNext = 0;

/**
 * What drove the car this frame ("keyboard", "controller", "wheel", "touch"), for the report's input line: the lap
 * card that also says it is often gone by the time a report is written, and the setting can be wrong (#124: set to a
 * controller, driven on the keyboard)
 */
export function noteDrivingInput(input: string): void {
  let code = inputNames.indexOf(input);
  if (code < 0) code = inputNames.push(input) - 1;
  inputCodes[inputNext] = code;
  inputNext = (inputNext + 1) % INPUT_SAMPLES;
  inputCount = Math.min(inputCount + 1, INPUT_SAMPLES);
}

/** The input that drove most of the last minute of driving, or null before any */
export function drivingInputUsed(): string | null {
  if (inputCount === 0) return null;
  const tally = new Array<number>(inputNames.length).fill(0);
  for (let i = 0; i < inputCount; i++) tally[inputCodes[i]]++;
  return inputNames[tally.indexOf(Math.max(...tally))] ?? null;
}

/** Forgets the frames (scripts/verify/verify-report-details.ts) */
export function resetFrameStats(): void {
  count = 0;
  next = 0;
  lastAtMs = -1;
  graphics = null;
  inputCount = 0;
  inputNext = 0;
  typicalClear();
  takeStretchFrames();
}
