/**
 * Driving the wrong way round the lap.
 *
 * `goingWrongWay` is the test itself, the one the online steward runs each second for its auto-moderation
 * (net/steward/race-steward.ts): the car's distance round the lap went back by more than WRONG_WAY_BACK_M over the last
 * second, on the road (not in the pit lane, not off the track), above a walking pace. A spin, a slide back down a hill
 * or a car rolling back on the grid do not make it.
 *
 * `WrongWayDetector` is the player's own warning outside an online race, where no steward watches: fed the car's
 * telemetry at the HUD's rate, it says "Wrong way" once that test has held for WRONG_WAY_NOTICE_S, and takes it back as
 * soon as the car makes ground the right way.
 *
 * Pure, no three.js or DOM: the caller passes the clock.
 */

/** The lap distance must have gone back by more than this over a second (m) */
export const WRONG_WAY_BACK_M = 2;
/** Slower than this is a car stopped or being turned round, not one driving the wrong way (km/h) */
export const WRONG_WAY_MIN_SPEED_KPH = 20;
/** The test looks this far back (s) */
export const WRONG_WAY_WINDOW_S = 1;
/** Sustained this long before the player's notice shows (s) */
export const WRONG_WAY_NOTICE_S = 2;

/**
 * Whether a car is driving the wrong way, from how its distance round the lap moved over the last second.
 * `distDeltaM`: the distance now less the distance a second ago (− = backwards), undefined without both.
 */
export function goingWrongWay(s: { distDeltaM: number | undefined; onRoad: boolean; speedMs: number }, minSpeedKph = WRONG_WAY_MIN_SPEED_KPH): boolean {
  const backwards = s.distDeltaM !== undefined && s.distDeltaM < -WRONG_WAY_BACK_M;
  return s.onRoad && backwards && s.speedMs > minSpeedKph / 3.6;
}

/**
 * Whether the wrong-way warning is the player's to get: their own car, driven by them. Online the steward's
 * auto-moderation says it (steward-client.ts); under the lights, after the flag, on the autopilot or watching, there
 * is nothing to warn about
 */
export function wrongWayJudged(t: {
  aiAutopilot?: boolean;
  race?: { multiplayer?: boolean; spectating?: boolean; phase: string } | null;
}): boolean {
  if (t.aiAutopilot) return false;
  const race = t.race;
  if (!race) return true;
  return !race.multiplayer && !race.spectating && race.phase === "racing";
}

/** One reading of the player's car */
export interface WrongWayFrame {
  /** The caller's clock (ms) */
  nowMs: number;
  /** Distance round the lap (m), back at 0 over the line */
  lapDistM: number;
  /** The lap's length (m): the distance is compared the short way round it */
  lapLengthM: number;
  speedMs: number;
  /** On the road: not off the track, not in the pit lane */
  onRoad: boolean;
  /**
   * The car is the player's to drive on a lap that has a direction: false under the start lights, on the autopilot,
   * in a replay, watching, on a point-to-point course's return road, or where a steward already judges it (online)
   */
  active: boolean;
  /** The run (a restart, a return to the pits): a new one starts the detector over */
  runId?: number;
}

/** Readings are kept this far apart (ms): a second of them is a handful, whatever the frame rate */
const SAMPLE_MS = 100;
/** Faster than this between two readings the car was placed, not driven (m/s): a reset, a flashback */
const PLACED_MS = 150;
/** Ground made the right way since the last reading that ends the notice at once (m) */
const FORWARD_M = 0.5;

/** `d` the short way round a lap of length L: (−L/2, L/2] */
function shortWay(d: number, lengthM: number): number {
  if (!(lengthM > 0)) return d;
  let w = d % lengthM;
  if (w > lengthM / 2) w -= lengthM;
  if (w <= -lengthM / 2) w += lengthM;
  return w;
}

export class WrongWayDetector {
  /** Readings of the last second and a little more, oldest first */
  private readonly samples: { t: number; dist: number }[] = [];
  private wrongSinceMs: number | null = null;
  private runId: number | undefined;
  private shown = false;

  reset(): void {
    this.samples.length = 0;
    this.wrongSinceMs = null;
    this.shown = false;
  }

  /** One reading: true while the "Wrong way" notice is up. Calling it twice for one moment changes nothing */
  update(f: WrongWayFrame): boolean {
    if (f.runId !== this.runId) {
      this.runId = f.runId;
      this.reset();
    }
    if (!f.active || !Number.isFinite(f.lapDistM) || !Number.isFinite(f.nowMs)) {
      this.reset();
      return false;
    }
    const last = this.samples[this.samples.length - 1];
    if (last) {
      const dtMs = f.nowMs - last.t;
      // The clock gone back, or a long gap (a pause, a hidden tab): nothing to compare across it
      if (dtMs < 0 || dtMs > 1000 * WRONG_WAY_WINDOW_S) {
        this.reset();
      } else if (dtMs < SAMPLE_MS) {
        return this.shown;
      } else {
        const step = shortWay(f.lapDistM - last.dist, f.lapLengthM);
        if (Math.abs(step) > (PLACED_MS * dtMs) / 1000 + 5) {
          // Placed somewhere else on the lap: a fresh start from there
          this.reset();
        } else if (step > FORWARD_M) {
          // Making ground the right way: the notice goes at once, and the two seconds start over
          this.wrongSinceMs = null;
          this.shown = false;
          this.samples.length = 0;
        }
      }
    }
    this.samples.push({ t: f.nowMs, dist: f.lapDistM });
    // The reading a second back: the newest one at least that old
    const windowMs = 1000 * WRONG_WAY_WINDOW_S;
    while (this.samples.length > 1 && f.nowMs - this.samples[1].t >= windowMs) this.samples.shift();
    const back = this.samples[0];
    const distDeltaM = f.nowMs - back.t >= windowMs ? shortWay(f.lapDistM - back.dist, f.lapLengthM) : undefined;
    if (goingWrongWay({ distDeltaM, onRoad: f.onRoad, speedMs: Math.abs(f.speedMs) })) {
      this.wrongSinceMs ??= f.nowMs;
      this.shown = f.nowMs - this.wrongSinceMs >= 1000 * WRONG_WAY_NOTICE_S;
    } else {
      this.wrongSinceMs = null;
      this.shown = false;
    }
    return this.shown;
  }
}
