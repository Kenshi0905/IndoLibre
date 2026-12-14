/**
 * Driving standards race control watches beside contact (#251), from the cars' own states and no circuit data:
 *
 *  - A brake test: the car ahead braking hard where nobody brakes. Each car's hard braking is mapped along the lap
 *    (25 m stretches) as the race goes; braking hard in a stretch where at least two other cars have gone through and
 *    none (nor the car itself on an earlier lap) braked from 150 m before it to 50 m after is unexpected. A car that
 *    runs into the back of a car that just did that is not at fault. Race control never penalises the car ahead for
 *    it: the call only clears the car behind, until the owner has reviewed enough of them.
 *    (Lift-and-coast, a missed braking point and someone braking late are not told apart from a brake test: that
 *    is why it never penalises anyone.)
 *  - Weaving: the car ahead, with a car close behind on a straight, changing direction more than once (three moves
 *    across the road, each at least MOVE_M, in WEAVE_WINDOW_MS). A warning.
 *
 * No three.js and no DOM: the race server imports this file.
 */
import type { CarHistory, CarSample } from './car-history';

/** A stretch of the lap the brake map counts in (m) */
const BUCKET_M = 25;
/** Braking hard: the pedal at least this far down */
export const HARD_BRAKE = 0.6;
/** Expected here when someone braked hard within this many stretches before it (150 m: drivers start braking for a
 *  corner at different points), or two after */
const NEAR_BEFORE = 6;
const NEAR_AFTER = 2;
/** The stretch must have been driven through by this many other cars */
const MIN_OTHERS = 2;
/** A brake test is looked for in this long before a contact (ms) */
const BRAKE_LOOKBACK_MS = 2000;
/** The car's own braking in a stretch counts as "it brakes here" when it was this long before (an earlier lap, ms) */
const OWN_EARLIER_MS = 15_000;

/** Weaving: the car behind within this much road (m) and this far across (m) */
const WEAVE_BEHIND_M = 25;
const WEAVE_ACROSS_M = 3;
/** On a straight: both cars' yaw rate under this, on average (rad/s) */
const STRAIGHT_YAW_RATE = 0.06;
/** A move: this far across the road (m); weaving: this many moves, alternating, within this long (ms) */
export const MOVE_M = 1.5;
export const WEAVE_MOVES = 3;
export const WEAVE_WINDOW_MS = 4000;

export class BrakeMap {
  /** Per stretch: the cars that drove through, and when each first braked hard there (race clock ms) */
  private readonly passed = new Map<number, Set<string>>();
  private readonly braked = new Map<number, Map<string, number>>();

  record(peer: string, s: CarSample): void {
    if (s.pit || s.dist === undefined) return;
    const k = Math.floor(s.trackS / BUCKET_M);
    let p = this.passed.get(k);
    if (!p) this.passed.set(k, (p = new Set()));
    p.add(peer);
    if (s.brake >= HARD_BRAKE) {
      let b = this.braked.get(k);
      if (!b) this.braked.set(k, (b = new Map()));
      if (!b.has(peer)) b.set(peer, s.t);
    }
  }

  /**
   * The car `peer` braked hard in the BRAKE_LOOKBACK_MS before `t` where nobody brakes: true only when the map knows
   * that stretch well (MIN_OTHERS other cars through it) and nobody else, nor the car on an earlier lap, braked near
   */
  unexpectedBrake(peer: string, h: CarHistory, t: number): boolean {
    const hard = h.between(t - BRAKE_LOOKBACK_MS, t).find((s) => s.brake >= HARD_BRAKE && !s.pit);
    if (!hard) return false;
    const k = Math.floor(hard.trackS / BUCKET_M);
    const others = [...(this.passed.get(k) ?? [])].filter((p) => p !== peer);
    if (others.length < MIN_OTHERS) return false;
    for (let j = k - NEAR_BEFORE; j <= k + NEAR_AFTER; j++) {
      for (const [who, at] of this.braked.get(j) ?? []) {
        if (who !== peer) return false;
        if (at < hard.t - OWN_EARLIER_MS) return false;
      }
    }
    return true;
  }
}

/** Moves across the road (each at least MOVE_M, alternating direction) in a run of a car's states */
export function movesAcross(samples: readonly CarSample[], dir: { x: number; z: number }): number {
  if (samples.length < 3) return 0;
  const right = { x: dir.z, z: -dir.x };
  const across = samples.map((s) => (s.x - samples[0].x) * right.x + (s.z - samples[0].z) * right.z);
  // A move: the first once it is MOVE_M from where it started, then each turn back of MOVE_M from the furthest point
  let moves = 0;
  let sign = 0;
  let extreme = across[0];
  for (const a of across) {
    if (sign === 0) {
      if (Math.abs(a - across[0]) >= MOVE_M) {
        sign = Math.sign(a - across[0]);
        moves = 1;
        extreme = a;
      }
      continue;
    }
    if (sign > 0 ? a > extreme : a < extreme) {
      extreme = a;
      continue;
    }
    if (Math.abs(a - extreme) >= MOVE_M) {
      sign = -sign;
      moves++;
      extreme = a;
    }
  }
  return moves;
}

/**
 * `ahead` weaving in front of `behind` over the WEAVE_WINDOW_MS before `t`: the car behind close all the while, both
 * on a straight, and WEAVE_MOVES moves across the road
 */
export function weaving(ahead: CarHistory, behind: CarHistory, t: number): boolean {
  const a = ahead.between(t - WEAVE_WINDOW_MS, t);
  const b = behind.between(t - WEAVE_WINDOW_MS, t);
  if (a.length < 10 || b.length < 10) return false;
  const meanYaw = (xs: readonly CarSample[]) => xs.reduce((sum, s) => sum + Math.abs(s.yawRate), 0) / xs.length;
  if (meanYaw(a) > STRAIGHT_YAW_RATE || meanYaw(b) > STRAIGHT_YAW_RATE) return false;
  // The road's direction: where the two went over the window
  let x = 0;
  let z = 0;
  for (const s of [...a, ...b]) {
    x += s.vx;
    z += s.vz;
  }
  const len = Math.hypot(x, z);
  if (len < 1e-3) return false;
  const dir = { x: x / len, z: z / len };
  // The car behind close behind throughout (every second of the window)
  for (let k = 0; k <= WEAVE_WINDOW_MS; k += 1000) {
    const pa = ahead.at(t - k, 300);
    const pb = behind.at(t - k, 300);
    if (!pa || !pb) return false;
    const along = (pa.x - pb.x) * dir.x + (pa.z - pb.z) * dir.z;
    const across = Math.abs((pa.x - pb.x) * dir.z - (pa.z - pb.z) * dir.x);
    if (along < 0 || along > WEAVE_BEHIND_M || across > WEAVE_ACROSS_M) return false;
  }
  return movesAcross(a, dir) >= WEAVE_MOVES;
}
