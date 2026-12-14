/**
 * What drive-session.ts records into the replay (ReplayBuffer), without allocating per frame: the cars of each recorded
 * frame filled into the same objects every time, and the moments seen between recorded frames (a touch the AI field
 * reports for one step only, the player's contact counter, a wall hit, a new best lap) written as the buffer's events.
 */
import type { ReplayCarState } from "./lap-types";
import type { ReplayBuffer } from "./replay-buffer";

/** The cars of one replay frame, filled into the same objects every time (ReplayBuffer.push copies the values) */
export class ReplayFramePool {
  private readonly slots: ReplayCarState[] = [];
  /** Cars filled since `begin`: the first `count` of `cars` */
  count = 0;

  /** The objects filled (only the first `count` belong to this frame) */
  get cars(): readonly ReplayCarState[] {
    return this.slots;
  }

  /** Starts a frame */
  begin(): void {
    this.count = 0;
  }

  /** The next car's object, every optional value cleared (the caller fills the rest) */
  next(id: string): ReplayCarState {
    let c = this.slots[this.count];
    if (!c) {
      // Every key there from the start, so the objects keep one shape
      c = {
        id,
        x: 0,
        y: 0,
        z: 0,
        qx: 0,
        qy: 0,
        qz: 0,
        qw: 1,
        speedKmh: 0,
        steer: 0,
        throttle: 0,
        brake: 0,
        gear: 0,
        rpm: 0,
        s: undefined,
        lap: undefined,
        outLap: undefined,
        distM: undefined,
        pit: undefined,
        gearEstimated: undefined,
        offTrack: undefined,
      };
      this.slots.push(c);
    }
    c.id = id;
    c.s = undefined;
    c.lap = undefined;
    c.outLap = undefined;
    c.distM = undefined;
    c.pit = undefined;
    c.gearEstimated = undefined;
    c.offTrack = undefined;
    this.count++;
    return c;
  }
}

/** A car this close (centre to centre, m) to one the AI field says touched another is the one it touched */
const TOUCH_PAIR_M = 7;
/** A wall hit slower than this (m/s into the wall) is a brush, not a moment */
const WALL_MIN_MS = 3;

/**
 * The moments noticed between recorded frames, written into the buffer at each recorded frame: contacts (paired with
 * the nearest car when the source names only one), wall hits and new best laps. Reset with the run
 */
export class ReplayMomentWatch {
  /** Cars the AI field reported touching another since the last recorded frame */
  private readonly touched = new Set<string>();
  private readonly bestMs = new Map<string, number>();
  private contactSeq: number | null = null;
  private wallAtMs: number | null = null;

  reset(): void {
    this.touched.clear();
    this.bestMs.clear();
    this.contactSeq = null;
    this.wallAtMs = null;
  }

  /** Each frame: a car the AI field says touched another this step (its flag lasts a step, a frame records every few) */
  noteTouch(id: string): void {
    this.touched.add(id);
  }

  /**
   * At a recorded frame: the player's car-to-car contact counter (`CarTelemetry.carContact`) moved on since the last
   * one seen; the first one seen is taken as it is (a contact before the recording began is not a moment of it)
   */
  playerContact(seq: number | undefined): boolean {
    if (seq === undefined) return false;
    const was = this.contactSeq;
    this.contactSeq = seq;
    return was !== null && seq !== was;
  }

  /** At a recorded frame: a new wall hit of the player's car (its time moved on) hard enough to count */
  wallHit(atMs: number | undefined, speedMs: number): boolean {
    if (atMs === undefined) return false;
    const was = this.wallAtMs;
    this.wallAtMs = atMs;
    return was !== null && atMs !== was && speedMs >= WALL_MIN_MS;
  }

  /**
   * At a recorded frame: a car's best lap so far (ms); true when it improved on the last one seen. The first time a
   * car is seen its best is taken as it is (one set before the recording, or before a flashback, is not a moment of it)
   */
  bestLap(id: string, ms: number | null | undefined): boolean {
    const valid = ms !== null && ms !== undefined && ms > 0;
    const was = this.bestMs.get(id);
    if (was === undefined) {
      this.bestMs.set(id, valid ? ms : Number.POSITIVE_INFINITY);
      return false;
    }
    if (!valid || ms >= was) return false;
    this.bestMs.set(id, ms);
    return true;
  }

  /**
   * At a recorded frame: each car latched as touching another becomes a contact with the nearest car of the frame
   * within `TOUCH_PAIR_M` (the AI field's flag doesn't say which; the two cars' flags make one moment), written at `tS`
   */
  flushTouches(cars: readonly ReplayCarState[], count: number, buffer: ReplayBuffer, tS: number): void {
    if (this.touched.size === 0) return;
    for (const id of this.touched) {
      let me: ReplayCarState | null = null;
      for (let i = 0; i < count; i++) {
        if (cars[i].id === id) {
          me = cars[i];
          break;
        }
      }
      if (!me) continue;
      const other = nearestCarId(cars, count, me);
      if (other !== undefined) buffer.pushEvent(tS, "contact", id, other, 0);
    }
    this.touched.clear();
  }
}

/** The car of a recorded frame nearest `me` within `maxM` (m), or undefined: who a contact named by one car was with */
export function nearestCarId(cars: readonly ReplayCarState[], count: number, me: ReplayCarState, maxM = TOUCH_PAIR_M): string | undefined {
  let other: string | undefined;
  let bestD2 = maxM * maxM;
  for (let i = 0; i < count; i++) {
    const c = cars[i];
    if (c === me) continue;
    const dx = c.x - me.x;
    const dz = c.z - me.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      other = c.id;
    }
  }
  return other;
}
