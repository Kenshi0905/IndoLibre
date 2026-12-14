/**
 * What race control knows of each car: the last few seconds of the states the car sent about itself, on the race's
 * clock (the race server's, or a room host's).
 *
 * A car stamps its packets on its own clock. The keeper puts each stamp on the race clock by the smallest
 * (arrival - stamp) seen lately, which is the clock difference plus the quickest trip; a packet that came slower than
 * that is late, not from later. How late packets come (the spread above the quickest) is the car's jitter, and race
 * control trusts a car's timing only while it stays small: at 50 m/s, 100 ms is a car length.
 *
 * No three.js and no DOM: the race server imports this file.
 */

/** One state of one car, on the race clock */
export interface CarSample {
  /** Race clock (ms) */
  t: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Heading (rad, atan2 of the car's forward x over z) and yaw rate (rad/s) */
  yaw: number;
  yawRate: number;
  speedMs: number;
  brake: number;
  throttle: number;
  /** Lap position (m) and race distance (m; undefined before the car's race progress arrives) */
  trackS: number;
  dist?: number;
  pit: boolean;
  off: boolean;
  /** The car judges itself a hazard (slow, wrong way, off the track) */
  hz: boolean;
}

/** A state as a packet carries it (wire.ts NetworkVehiclePacket, loosely), stamped on the sender's clock */
export interface StatePacketLike {
  timestampMs: number;
  pos: readonly number[];
  quat: readonly number[];
  linVel: readonly number[];
  angVel: readonly number[];
  speedKmh: number;
  brake: number;
  throttle: number;
  trackS: number;
  race?: { id: string; dist: number } | undefined;
  pit?: boolean;
  off?: boolean;
  hz?: boolean;
}

/** Seconds of states kept per car */
export const HISTORY_S = 12;
/** The quickest trip is forgotten this fast (ms per s), so a route that got slower is measured again */
const OFFSET_FORGET_MS_PER_S = 2;
/** Jitter: an average of how late packets come, over about this many packets */
const JITTER_PACKETS = 40;

/** Heading of a quaternion's forward axis (+z) on the ground plane: atan2(x, z) */
export function yawOf(q: readonly number[]): number {
  const [x, y, z, w] = q;
  // Forward (0, 0, 1) rotated by q
  const fx = 2 * (x * z + w * y);
  const fz = 1 - 2 * (x * x + y * y);
  return Math.atan2(fx, fz);
}

export class CarHistory {
  private readonly samples: CarSample[] = [];
  /** Smallest (arrival - stamp) lately (ms) and when it was last improved (arrival clock) */
  private offsetMs = Infinity;
  private offsetAtMs = 0;
  /** Average lateness of the packets over the quickest trip (ms) */
  private lateMs = 0;
  private count = 0;

  /** Puts a packet on the race clock and keeps it; returns the sample (null when it is older than the last) */
  push(pkt: StatePacketLike, arrivalMs: number, raceId?: string): CarSample | null {
    const raw = arrivalMs - pkt.timestampMs;
    // The best is forgotten slowly: a route that got slower would otherwise put every later packet in the past
    const aged = Number.isFinite(this.offsetMs) ? this.offsetMs + ((arrivalMs - this.offsetAtMs) / 1000) * OFFSET_FORGET_MS_PER_S : Infinity;
    if (raw <= aged) {
      this.offsetMs = raw;
      this.offsetAtMs = arrivalMs;
    }
    const offset = Math.min(aged, raw);
    const late = raw - offset;
    this.count++;
    this.lateMs += (late - this.lateMs) / Math.min(this.count, JITTER_PACKETS);

    const t = pkt.timestampMs + offset;
    const last = this.samples[this.samples.length - 1];
    if (last && t <= last.t) return null;
    const s: CarSample = {
      t,
      x: pkt.pos[0],
      z: pkt.pos[2],
      vx: pkt.linVel[0],
      vz: pkt.linVel[2],
      yaw: yawOf(pkt.quat),
      yawRate: pkt.angVel[1],
      speedMs: pkt.speedKmh / 3.6,
      brake: pkt.brake,
      throttle: pkt.throttle,
      trackS: pkt.trackS,
      dist: pkt.race && (raceId === undefined || pkt.race.id === raceId) ? pkt.race.dist : undefined,
      pit: pkt.pit === true,
      off: pkt.off === true,
      hz: pkt.hz === true,
    };
    this.samples.push(s);
    const cutoff = t - HISTORY_S * 1000;
    let drop = 0;
    while (drop < this.samples.length && this.samples[drop].t < cutoff) drop++;
    if (drop > 0) this.samples.splice(0, drop);
    return s;
  }

  /** How late this car's packets come, on average (ms): its timing's uncertainty */
  get jitterMs(): number {
    return this.lateMs;
  }

  get latest(): CarSample | undefined {
    return this.samples[this.samples.length - 1];
  }

  get size(): number {
    return this.samples.length;
  }

  /** The samples from `fromMs` to `toMs` (race clock) */
  between(fromMs: number, toMs: number): CarSample[] {
    return this.samples.filter((s) => s.t >= fromMs && s.t <= toMs);
  }

  /**
   * The state at `t`, interpolated between the samples around it; null when none is within `maxGapMs` on both sides
   * (or on the one side, at the ends)
   */
  at(t: number, maxGapMs = 150): CarSample | null {
    const n = this.samples.length;
    if (n === 0) return null;
    let hi = 0;
    while (hi < n && this.samples[hi].t < t) hi++;
    if (hi === 0) return this.samples[0].t - t <= maxGapMs ? this.samples[0] : null;
    if (hi === n) return t - this.samples[n - 1].t <= maxGapMs ? this.samples[n - 1] : null;
    const a = this.samples[hi - 1];
    const b = this.samples[hi];
    if (t - a.t > maxGapMs || b.t - t > maxGapMs) return null;
    const f = (t - a.t) / Math.max(1e-6, b.t - a.t);
    const lerp = (p: number, q: number) => p + (q - p) * f;
    let dy = b.yaw - a.yaw;
    if (dy > Math.PI) dy -= 2 * Math.PI;
    if (dy < -Math.PI) dy += 2 * Math.PI;
    return {
      t,
      x: lerp(a.x, b.x),
      z: lerp(a.z, b.z),
      vx: lerp(a.vx, b.vx),
      vz: lerp(a.vz, b.vz),
      yaw: a.yaw + dy * f,
      yawRate: lerp(a.yawRate, b.yawRate),
      speedMs: lerp(a.speedMs, b.speedMs),
      brake: lerp(a.brake, b.brake),
      throttle: lerp(a.throttle, b.throttle),
      trackS: Math.abs(b.trackS - a.trackS) < 500 ? lerp(a.trackS, b.trackS) : f < 0.5 ? a.trackS : b.trackS,
      dist: a.dist !== undefined && b.dist !== undefined ? lerp(a.dist, b.dist) : (b.dist ?? a.dist),
      pit: f < 0.5 ? a.pit : b.pit,
      off: f < 0.5 ? a.off : b.off,
      hz: f < 0.5 ? a.hz : b.hz,
    };
  }
}
