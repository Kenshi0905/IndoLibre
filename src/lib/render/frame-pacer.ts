/**
 * The frame-rate cap (Settings > Display > Graphics > Frame rate): which animation frames draw the scene.
 *
 * Time-based, so a 120 Hz screen gets 30 or 60 fps as chosen: a frame draws once a cap interval has passed since the
 * last draw was due. The browser's frame timestamps jitter by a millisecond or two, so a frame that comes up to the
 * early tolerance before it is due still draws (a strict `>= interval` skips a slightly early vsync and halves the
 * rate). The next draw is due one interval after this one was due rather than after it happened, so a screen whose rate
 * is not a multiple of the cap (144 or 165 Hz) still averages the cap; a draw that came late by more than the late
 * tolerance (a missed vsync, a stall) restarts the schedule from itself, so no two frames are drawn back to back to
 * catch up.
 *
 * Only the drawing is skipped: input, the simulation, the network and the lap timing still run on every frame.
 */

/** Maximum early-draw tolerance (ms): under half a frame of a 144 Hz screen (6.9 ms), scaled down for higher caps */
export const TOLERANCE_MS = 4;

/** How early a frame may come and still draw (ms) for a given cap interval */
function earlyToleranceMs(intervalMs: number): number {
  return Math.min(TOLERANCE_MS, intervalMs * 0.18);
}

/**
 * How late a frame may come before the schedule restarts from it (ms): wide enough to keep non-multiple screens
 * (144/165 Hz, or 120 Hz under a 90 fps cap) on average with ±1 ms jitter, tight enough to reset on a missed vsync
 */
function lateToleranceMs(intervalMs: number): number {
  return Math.min(7.5, intervalMs * 0.82);
}

export class FramePacer {
  /** When the last drawn frame was due (ms, the frame clock); -Infinity before the first */
  private dueMs = -Infinity;

  /** `capFps`: frames drawn per second at most; 0 = every frame */
  constructor(private capFps = 0) {}

  get cap(): number {
    return this.capFps;
  }

  /** A new cap applies from the next frame (the first frame after it always draws) */
  setCap(capFps: number): void {
    if (capFps === this.capFps) return;
    this.capFps = capFps;
    this.dueMs = -Infinity;
  }

  /** Whether the frame stamped `nowMs` draws */
  shouldDraw(nowMs: number): boolean {
    if (!(this.capFps > 0)) return true;
    const intervalMs = 1000 / this.capFps;
    const earlyTol = earlyToleranceMs(intervalMs);
    const sinceDueMs = nowMs - this.dueMs;
    if (sinceDueMs < intervalMs - earlyTol) return false;
    const nextDueMs = this.dueMs + intervalMs;
    const deltaMs = nowMs - nextDueMs;
    // On time (within the early/late window): keep the schedule; stalled or first frame: start it from here
    this.dueMs = deltaMs >= -earlyTol && deltaMs <= lateToleranceMs(intervalMs) ? nextDueMs : nowMs;
    return true;
  }
}
