/**
 * The Compute Pressure API's word on the CPU (`PressureObserver`, "cpu": Chromium 125+ on desktop and Android), an
 * early sign for the automatic quality (adaptive-quality.ts): a phone heating up, or a laptop on battery throttling,
 * reads "serious" or "critical" before its frames have slipped for long. Where the browser has no observer (Safari,
 * Firefox, iOS) or refuses one (a cross-origin frame, a permissions policy), the state stays null and the automatic
 * quality does exactly what it did without it.
 *
 * One observer for the page, kept across sessions (a new circuit remounts the drive, the CPU's state carries on): the
 * next session's start reads what the last one left. Nothing here leaves the page.
 */

export type CpuPressureState = "nominal" | "fair" | "serious" | "critical";

const STATES: readonly CpuPressureState[] = ["nominal", "fair", "serious", "critical"];

/** A state that asks the step-down to act sooner, and the session after to start no higher */
export const hotPressure = (state: CpuPressureState | null): boolean => state === "serious" || state === "critical";

/** Milliseconds between the observer's samples */
const SAMPLE_INTERVAL_MS = 2000;

interface PressureRecordLike {
  state: string;
  time?: number;
}
interface PressureObserverLike {
  observe(source: "cpu", options?: { sampleInterval?: number }): Promise<void>;
  disconnect(): void;
}
type PressureObserverCtor = new (callback: (records: PressureRecordLike[]) => void) => PressureObserverLike;

let state: CpuPressureState | null = null;
/** When the state last became serious or critical (ms, performance.now()); -Infinity: never */
let lastHotMs = -Infinity;
let started = false;

/** The CPU's state as last reported; null where the browser reports none */
export function cpuPressure(): CpuPressureState | null {
  return state;
}

/** Milliseconds since the state was last serious or critical (Infinity: never, or no observer) */
export function msSinceHotPressure(nowMs: number = performance.now()): number {
  return nowMs - lastHotMs;
}

/** A state from the observer (also the tests' way in) */
export function notePressure(next: string, nowMs: number = performance.now()): void {
  if (!(STATES as readonly string[]).includes(next)) return;
  state = next as CpuPressureState;
  if (hotPressure(state)) lastHotMs = nowMs;
}

/** Back to no observer's word (scripts/verify) */
export function resetPressure(): void {
  state = null;
  lastHotMs = -Infinity;
}

/** Starts the page's observer once, where the browser has one; every failure leaves the state null */
export function startCpuPressure(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  const Ctor = (window as unknown as { PressureObserver?: PressureObserverCtor }).PressureObserver;
  if (typeof Ctor !== "function") return;
  try {
    const observer = new Ctor((records) => {
      const last = records[records.length - 1];
      if (last) notePressure(last.state);
    });
    void Promise.resolve(observer.observe("cpu", { sampleInterval: SAMPLE_INTERVAL_MS })).catch(() => {
      // Not allowed here (a permissions policy, a frame) or no CPU source: the automatic quality goes on without it
      resetPressure();
    });
  } catch {
    resetPressure();
  }
}
