/**
 * Compact chunked typed-array ring of car poses for instant & full-race replays (up to 20+ min).
 * Frames are allocated lazily in 512-frame chunks (zero GC pressure, ~64 B/car/frame) and played
 * back smoothly interpolated at any session time inside the buffered window.
 */
import * as THREE from "three";
import type { CarTelemetry, PlayerDamageStatus } from "@/types/f1";
import type { ReplayCarState, ReplayFrame } from "./lap-types";
import { nlerpQuat } from "./lap-recorder";
import { carHasDrs } from "./overtaking-rules";

export interface ReplayBufferOptions {
  /** Seconds of history kept (default 1200 = 20 minutes) */
  maxSeconds?: number;
  /** Frames per second stored (default 20) */
  hz?: number;
  /**
   * Most cars recorded side by side (default 32: an online grid of 16 with room for players who leave and come back
   * under a new id). A car whose recording has scrolled out of the window gives its column to the next newcomer; with
   * every column still in the window, a newcomer is not recorded.
   */
  maxCars?: number;
}

export interface ReplayLapMarker {
  lap: number;
  timeS: number;
}

const DEFAULT_MAX_SECONDS = 1200;
const DEFAULT_HZ = 20;
const DEFAULT_MAX_CARS = 32;
/** Tolerance so frames pushed exactly 1/hz apart are not dropped by float error (s) */
const TIME_EPS_S = 1e-6;
/** 512 frames per lazily-allocated chunk (~25.6 s at 20 Hz) */
const CHUNK_SHIFT = 9;
const CHUNK_SIZE = 1 << CHUNK_SHIFT;
const CHUNK_MASK = CHUNK_SIZE - 1;
/** Float32 fields per car: x, y, z, qx, qy, qz, qw, speedKmh, steer, throttle, brake, gear, rpm, s, lap, distM, flags */
const CAR_STRIDE = 17;

/** Where each value sits in a car's recorded fields (`ReplayBuffer.field`) */
export const REPLAY_FIELD = {
  x: 0,
  y: 1,
  z: 2,
  qx: 3,
  qy: 4,
  qz: 5,
  qw: 6,
  speedKmh: 7,
  steer: 8,
  throttle: 9,
  brake: 10,
  gear: 11,
  rpm: 12,
  s: 13,
  lap: 14,
  distM: 15,
  flags: 16,
} as const;

/** The flags field's bits: in the pit lane, gear guessed from the speed, every wheel off the track */
export const REPLAY_FLAG_PIT = 1;
export const REPLAY_FLAG_GEAR_ESTIMATED = 2;
export const REPLAY_FLAG_OFF_TRACK = 4;

/**
 * A moment recorded beside the frames: a car touching another ('contact', `b` the other when known) or a wall
 * ('wall'), with the closing speed (m/s, 0 when not known); or a car's new best lap ('best', `value` its time in ms)
 */
export interface ReplayEvent {
  tS: number;
  kind: "contact" | "wall" | "best";
  a: string;
  b?: string;
  value: number;
}

/** Repeats of one contact (the same two cars, or the same car and the wall) closer than this are one moment (s) */
const EVENT_MERGE_S = 1;
/** Most events kept: older ones go first (a race with this many contacts has had enough of them shown) */
const MAX_EVENTS = 4000;

interface ReplayChunk {
  times: Float64Array;
  carCols: number;
  data: Float32Array;
}

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

/** Interpolates two poses of the same car: scalars linear, orientation nlerp, gear from the earlier */
function blendCar(a: ReplayCarState, b: ReplayCarState, f: number): ReplayCarState {
  const q = nlerpQuat(a, b, f);
  return {
    id: a.id,
    x: lerp(a.x, b.x, f),
    y: lerp(a.y, b.y, f),
    z: lerp(a.z, b.z, f),
    qx: q.qx,
    qy: q.qy,
    qz: q.qz,
    qw: q.qw,
    speedKmh: lerp(a.speedKmh, b.speedKmh, f),
    steer: lerp(a.steer, b.steer, f),
    throttle: lerp(a.throttle, b.throttle, f),
    brake: lerp(a.brake, b.brake, f),
    gear: a.gear,
    rpm: lerp(a.rpm, b.rpm, f),
    // `s` interpolates cleanly within a lap, and snaps to the nearer frame when wrapping across the start/finish line
    ...(a.s !== undefined && b.s !== undefined
      ? { s: Math.abs(b.s - a.s) < 500 ? lerp(a.s, b.s, f) : f < 0.5 ? a.s : b.s }
      : a.s !== undefined
        ? { s: a.s }
        : b.s !== undefined
          ? { s: b.s }
          : {}),
    ...(a.lap !== undefined || b.lap !== undefined ? { lap: f < 0.5 ? (a.lap ?? b.lap) : (b.lap ?? a.lap) } : {}),
    ...((f < 0.5 ? a.outLap : b.outLap) ? { outLap: true } : {}),
    ...((f < 0.5 ? a.pit : b.pit) ? { pit: true } : {}),
    ...((f < 0.5 ? a.gearEstimated : b.gearEstimated) ? { gearEstimated: true } : {}),
    ...((f < 0.5 ? a.offTrack : b.offTrack) ? { offTrack: true } : {}),
    ...(a.distM !== undefined && b.distM !== undefined
      ? { distM: lerp(a.distM, b.distM, f) }
      : a.distM !== undefined
        ? { distM: a.distM }
        : b.distM !== undefined
          ? { distM: b.distM }
          : {}),
  };
}

export class ReplayBuffer {
  private readonly capacity: number;
  private readonly minIntervalS: number;
  private readonly maxCars: number;
  private readonly chunks = new Map<number, ReplayChunk>();
  private readonly carIdsList: string[] = [];
  private readonly carIdToCol = new Map<string, number>();
  /** Earliest and latest sequence indices where each car column had a valid sample */
  private readonly carFirstSeq: number[] = [];
  private readonly carLastSeq: number[] = [];
  /** Monotonic sequence index of the oldest stored frame */
  private headSeq = 0;
  /** Monotonic sequence index of the next frame to write (`count = tailSeq - headSeq`) */
  private tailSeq = 0;
  /** Sparse change-only log of the player car's damage state across the recorded window */
  private readonly damageLog: { tS: number; damage: PlayerDamageStatus | undefined }[] = [];
  /** Sparse log of contacts, wall hits and best laps across the recorded window, oldest first */
  private readonly eventLog: ReplayEvent[] = [];

  /** Seconds of history this ring keeps (its constructor's `maxSeconds`) */
  readonly maxSeconds: number;
  /** True once a frame has scrolled out of the window: the replay is the last `maxSeconds`, not the whole run */
  private scrolled = false;

  constructor(opts: ReplayBufferOptions = {}) {
    const maxSeconds = opts.maxSeconds !== undefined && opts.maxSeconds > 0 ? opts.maxSeconds : DEFAULT_MAX_SECONDS;
    const hz = opts.hz !== undefined && opts.hz > 0 ? opts.hz : DEFAULT_HZ;
    this.maxSeconds = maxSeconds;
    this.capacity = Math.ceil(maxSeconds * hz) + 1;
    this.minIntervalS = 1 / hz;
    this.maxCars = opts.maxCars !== undefined && opts.maxCars >= 1 ? Math.floor(opts.maxCars) : DEFAULT_MAX_CARS;
  }

  /**
   * Records a frame (ignored if less than 1/hz after the previous one, or if tS goes backwards — then clear() first):
   * the first `count` cars (all of them by default), so a caller can fill the same array of the same objects each time
   */
  push(tS: number, cars: readonly ReplayCarState[], count = cars.length): void {
    if (!Number.isFinite(tS)) return;
    const n = Math.min(count, cars.length);
    if (this.count > 0) {
      const last = this.endS;
      if (tS < last) return;
      if (tS - last < this.minIntervalS - TIME_EPS_S) return;
    }

    const seq = this.tailSeq;
    // The cars already recorded hold their columns for this frame first, so a newcomer never takes one of theirs
    for (let i = 0; i < n; i++) {
      const col = this.carIdToCol.get(cars[i].id);
      if (col !== undefined) this.claim(col, seq);
    }
    for (let i = 0; i < n; i++) {
      const id = cars[i].id;
      if (!this.carIdToCol.has(id)) this.register(id, seq);
    }

    const key = seq >>> CHUNK_SHIFT;
    const off = seq & CHUNK_MASK;
    const neededCols = Math.max(1, this.carIdsList.length);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      const data = new Float32Array(CHUNK_SIZE * neededCols * CAR_STRIDE);
      data.fill(Number.NaN);
      chunk = { times: new Float64Array(CHUNK_SIZE), carCols: neededCols, data };
      this.chunks.set(key, chunk);
    } else if (chunk.carCols < neededCols) {
      // Grow just the active tail chunk when a new car joins mid-chunk
      const oldCols = chunk.carCols;
      const nextData = new Float32Array(CHUNK_SIZE * neededCols * CAR_STRIDE);
      nextData.fill(Number.NaN);
      const oldStride = oldCols * CAR_STRIDE;
      const newStride = neededCols * CAR_STRIDE;
      for (let f = 0; f < off; f++) {
        nextData.set(chunk.data.subarray(f * oldStride, f * oldStride + oldStride), f * newStride);
      }
      chunk.data = nextData;
      chunk.carCols = neededCols;
    } else {
      // Clear this frame slot in case a previous truncateAfter left stale car entries in it
      const frameStride = chunk.carCols * CAR_STRIDE;
      const start = off * frameStride;
      chunk.data.fill(Number.NaN, start, start + frameStride);
    }

    chunk.times[off] = tS;
    const frameBase = off * chunk.carCols * CAR_STRIDE;
    const data = chunk.data;
    for (let i = 0; i < n; i++) {
      const c = cars[i];
      const col = this.carIdToCol.get(c.id);
      // Over the cap with every column still in the window: this car is not recorded
      if (col === undefined) continue;
      const o = frameBase + col * CAR_STRIDE;
      data[o] = c.x;
      data[o + 1] = c.y;
      data[o + 2] = c.z;
      data[o + 3] = c.qx;
      data[o + 4] = c.qy;
      data[o + 5] = c.qz;
      data[o + 6] = c.qw;
      data[o + 7] = c.speedKmh;
      data[o + 8] = c.steer;
      data[o + 9] = c.throttle;
      data[o + 10] = c.brake;
      data[o + 11] = c.gear;
      data[o + 12] = c.rpm;
      data[o + 13] = c.s ?? Number.NaN;
      data[o + 14] = c.outLap ? -1 : (c.lap ?? Number.NaN);
      data[o + 15] = c.distM ?? Number.NaN;
      data[o + 16] = (c.pit ? REPLAY_FLAG_PIT : 0) | (c.gearEstimated ? REPLAY_FLAG_GEAR_ESTIMATED : 0) | (c.offTrack ? REPLAY_FLAG_OFF_TRACK : 0);
    }

    this.tailSeq++;
    if (this.count > this.capacity) {
      const oldHeadKey = this.headSeq >>> CHUNK_SHIFT;
      this.headSeq++;
      this.scrolled = true;
      const newHeadKey = this.headSeq >>> CHUNK_SHIFT;
      if (newHeadKey !== oldHeadKey) this.chunks.delete(oldHeadKey);
    }
  }

  /** Marks a car's column as written at `seq` */
  private claim(col: number, seq: number): void {
    if (seq < this.carFirstSeq[col]) this.carFirstSeq[col] = seq;
    this.carLastSeq[col] = seq;
  }

  /**
   * Gives a newly seen car a column, claimed at `seq`: one whose car's recording has scrolled out of the window (or was
   * truncated away), else a new one while under `maxCars`. Returns false when every column is still in use.
   */
  private register(id: string, seq: number): boolean {
    let col = -1;
    for (let i = 0; i < this.carIdsList.length; i++) {
      if (this.carLastSeq[i] < this.headSeq) {
        col = i;
        break;
      }
    }
    if (col >= 0) {
      // The old car's samples all lie before the window (never read again), and its column is empty from there on
      this.carIdToCol.delete(this.carIdsList[col]);
      this.carIdsList[col] = id;
      this.carFirstSeq[col] = Number.POSITIVE_INFINITY;
      this.carLastSeq[col] = -1;
    } else if (this.carIdsList.length < this.maxCars) {
      col = this.carIdsList.length;
      this.carIdsList.push(id);
      this.carFirstSeq.push(Number.POSITIVE_INFINITY);
      this.carLastSeq.push(-1);
    } else {
      return false;
    }
    this.carIdToCol.set(id, col);
    this.claim(col, seq);
    return true;
  }

  clear(): void {
    this.chunks.clear();
    this.carIdsList.length = 0;
    this.carIdToCol.clear();
    this.carFirstSeq.length = 0;
    this.carLastSeq.length = 0;
    this.headSeq = 0;
    this.tailSeq = 0;
    this.scrolled = false;
    this.damageLog.length = 0;
    this.eventLog.length = 0;
  }

  /** True when the oldest frames have scrolled out: the replay holds only the last `maxSeconds` of the run */
  get windowFull(): boolean {
    return this.scrolled && this.count > 0;
  }

  private static sameDamage(a: PlayerDamageStatus | undefined, b: PlayerDamageStatus | undefined): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return (
      a.terminal === b.terminal &&
      a.overall === b.overall &&
      a.front === b.front &&
      a.rear === b.rear &&
      a.left === b.left &&
      a.right === b.right &&
      a.steerPull === b.steerPull &&
      a.suspension[0] === b.suspension[0] &&
      a.suspension[1] === b.suspension[1] &&
      a.suspension[2] === b.suspension[2] &&
      a.suspension[3] === b.suspension[3] &&
      a.punctured[0] === b.punctured[0] &&
      a.punctured[1] === b.punctured[1] &&
      a.punctured[2] === b.punctured[2] &&
      a.punctured[3] === b.punctured[3]
    );
  }

  private static cloneDamage(d: PlayerDamageStatus | undefined): PlayerDamageStatus | undefined {
    if (!d) return undefined;
    return {
      ...d,
      suspension: [d.suspension[0], d.suspension[1], d.suspension[2], d.suspension[3]],
      punctured: [d.punctured[0], d.punctured[1], d.punctured[2], d.punctured[3]],
    };
  }

  /** Records a sparse player damage state transition at session time `tS` (only stores changes) */
  pushPlayerDamage(tS: number, damage: PlayerDamageStatus | undefined): void {
    const last = this.damageLog.length > 0 ? this.damageLog[this.damageLog.length - 1] : undefined;
    if (!last || !ReplayBuffer.sameDamage(last.damage, damage)) {
      this.damageLog.push({ tS, damage: ReplayBuffer.cloneDamage(damage) });
    }
    const oldest = this.startS;
    if (!Number.isNaN(oldest) && this.damageLog.length > 2) {
      let keepFrom = 0;
      while (keepFrom + 1 < this.damageLog.length && this.damageLog[keepFrom + 1].tS <= oldest + TIME_EPS_S) {
        keepFrom++;
      }
      if (keepFrom > 0) this.damageLog.splice(0, keepFrom);
    }
  }

  /** Player car's recorded damage state at replay time `tS` (undefined when undamaged at that instant) */
  playerDamageAt(tS: number): PlayerDamageStatus | undefined {
    for (let i = this.damageLog.length - 1; i >= 0; i--) {
      if (this.damageLog[i].tS <= tS + TIME_EPS_S) return this.damageLog[i].damage;
    }
    return undefined;
  }

  /**
   * Drops every frame newer than tS (a flashback drives on from there: what was recorded after it never happened).
   * The frame at tS itself, or the one just before it, stays, so the replay picks up where the car was put back.
   */
  truncateAfter(tS: number): void {
    if (Number.isNaN(tS)) return;
    while (this.damageLog.length > 0 && this.damageLog[this.damageLog.length - 1].tS > tS + TIME_EPS_S) {
      this.damageLog.pop();
    }
    while (this.eventLog.length > 0 && this.eventLog[this.eventLog.length - 1].tS > tS + TIME_EPS_S) {
      this.eventLog.pop();
    }
    while (this.count > 0 && this.timeAtIndex(this.count - 1) > tS + TIME_EPS_S) {
      this.tailSeq--;
    }
    if (this.count === 0) {
      this.chunks.clear();
      this.headSeq = 0;
      this.tailSeq = 0;
      for (let col = 0; col < this.carIdsList.length; col++) {
        this.carFirstSeq[col] = Number.POSITIVE_INFINITY;
        this.carLastSeq[col] = -1;
      }
    } else {
      const maxKey = (this.tailSeq - 1) >>> CHUNK_SHIFT;
      for (const k of this.chunks.keys()) {
        if (k > maxKey) this.chunks.delete(k);
      }
      // Refresh lastSeq for any car whose last recorded frame was truncated away
      for (let col = 0; col < this.carIdsList.length; col++) {
        if (this.carLastSeq[col] < this.tailSeq) continue;
        let found = -1;
        for (let seq = this.tailSeq - 1; seq >= this.headSeq; seq--) {
          const chunk = this.chunks.get(seq >>> CHUNK_SHIFT);
          if (!chunk || col >= chunk.carCols) continue;
          const off = seq & CHUNK_MASK;
          if (!Number.isNaN(chunk.data[(off * chunk.carCols + col) * CAR_STRIDE])) {
            found = seq;
            break;
          }
        }
        this.carLastSeq[col] = found;
        if (found < 0) this.carFirstSeq[col] = Number.POSITIVE_INFINITY;
      }
    }
  }

  private get count(): number {
    return this.tailSeq - this.headSeq;
  }

  /** Session time of the oldest frame (NaN when empty) */
  get startS(): number {
    return this.count > 0 ? this.timeAtIndex(0) : Number.NaN;
  }

  /** Session time of the newest frame (NaN when empty) */
  get endS(): number {
    return this.count > 0 ? this.timeAtIndex(this.count - 1) : Number.NaN;
  }

  get durationS(): number {
    return this.count > 0 ? this.endS - this.startS : 0;
  }

  get frameCount(): number {
    return this.count;
  }

  /** Car columns allocated (each costs `CAR_STRIDE` floats per frame in every chunk made since it was added) */
  get carColumns(): number {
    return this.carIdsList.length;
  }

  /** Bytes held by the recorded chunks */
  get byteLength(): number {
    let bytes = 0;
    for (const chunk of this.chunks.values()) bytes += chunk.times.byteLength + chunk.data.byteLength;
    return bytes;
  }

  /** Ordered list of car IDs recorded anywhere in the retained window ("player" first when present) */
  carIds(): readonly string[] {
    if (this.count === 0) return [];
    const present: string[] = [];
    for (let col = 0; col < this.carIdsList.length; col++) {
      if (this.carLastSeq[col] >= this.headSeq && this.carFirstSeq[col] < this.tailSeq) {
        present.push(this.carIdsList[col]);
      }
    }
    present.sort((a, b) => (a === "player" ? -1 : b === "player" ? 1 : a.localeCompare(b)));
    return present;
  }

  /** Lap transitions for `"player"` across the buffered window, for timeline markers */
  lapMarkers(): ReplayLapMarker[] {
    const col = this.carIdToCol.get("player");
    if (col === undefined || this.count === 0) return [];
    const out: ReplayLapMarker[] = [];
    let lastLap = -1;
    // Scan in ~0.5 s steps to stay O(duration) and instant even for 20-minute replays
    const step = Math.max(1, Math.round(0.5 / this.minIntervalS));
    for (let i = 0; i < this.count; i += step) {
      const seq = this.headSeq + i;
      const chunk = this.chunks.get(seq >>> CHUNK_SHIFT);
      if (!chunk || col >= chunk.carCols) continue;
      const off = seq & CHUNK_MASK;
      const lap = chunk.data[off * chunk.carCols * CAR_STRIDE + col * CAR_STRIDE + 14];
      if (!Number.isNaN(lap) && lap > 0 && lap !== lastLap) {
        // Refine exact transition frame backwards inside the last step (including the first detected lap when i > 0)
        let exact = i;
        while (exact > Math.max(0, i - step)) {
          const pSeq = this.headSeq + exact - 1;
          const pChunk = this.chunks.get(pSeq >>> CHUNK_SHIFT);
          if (!pChunk || col >= pChunk.carCols) break;
          const pLap = pChunk.data[(pSeq & CHUNK_MASK) * pChunk.carCols * CAR_STRIDE + col * CAR_STRIDE + 14];
          if (pLap !== lap) break;
          exact--;
        }
        out.push({ lap: Math.round(lap), timeS: this.timeAtIndex(exact) });
        lastLap = lap;
      }
    }
    return out;
  }

  /**
   * Records a contact, a wall hit or a best lap at session time `tS` (allocates only for a new moment). A contact of
   * the same two cars (or a wall hit of the same car) within a second of the last one is the same moment: its closing
   * speed is the harder of the two
   */
  pushEvent(tS: number, kind: ReplayEvent["kind"], a: string, b: string | undefined, value: number): void {
    if (!Number.isFinite(tS)) return;
    const log = this.eventLog;
    if (kind !== "best") {
      for (let i = log.length - 1; i >= 0; i--) {
        const e = log[i];
        if (tS - e.tS > EVENT_MERGE_S) break;
        if (e.kind === kind && ((e.a === a && e.b === b) || (e.a === b && e.b === a))) {
          if (value > e.value) e.value = value;
          return;
        }
      }
    }
    log.push(b === undefined ? { tS, kind, a, value } : { tS, kind, a, b, value });
    // Out of the window, or past the cap: the oldest go
    const oldest = this.startS;
    let drop = log.length > MAX_EVENTS ? log.length - MAX_EVENTS : 0;
    if (!Number.isNaN(oldest)) while (drop < log.length && log[drop].tS < oldest - TIME_EPS_S) drop++;
    if (drop > 0) log.splice(0, drop);
  }

  /** The recorded moments inside the window, oldest first */
  events(): readonly ReplayEvent[] {
    const oldest = this.startS;
    if (Number.isNaN(oldest)) return [];
    let i = 0;
    while (i < this.eventLog.length && this.eventLog[i].tS < oldest - TIME_EPS_S) i++;
    return i === 0 ? this.eventLog : this.eventLog.slice(i);
  }

  /** Session time of the i-th stored frame (0: the oldest) */
  timeAt(i: number): number {
    return this.timeAtIndex(i);
  }

  /** The column a car is recorded in (-1: not in the window), for `field` */
  columnOf(carId: string): number {
    const col = this.carIdToCol.get(carId);
    return col === undefined || this.carLastSeq[col] < this.headSeq ? -1 : col;
  }

  /** The car recorded in a column (`columnOf`) */
  columnId(col: number): string {
    return this.carIdsList[col];
  }

  /**
   * One recorded value (`REPLAY_FIELD`) of the car in column `col` at the i-th stored frame, as stored (no blending);
   * NaN where the car was not recorded. For scans over the whole recording: nothing is allocated
   */
  field(i: number, col: number, f: number): number {
    const seq = this.headSeq + i;
    const chunk = this.chunks.get(seq >>> CHUNK_SHIFT);
    if (!chunk || col < 0 || col >= chunk.carCols) return Number.NaN;
    return chunk.data[((seq & CHUNK_MASK) * chunk.carCols + col) * CAR_STRIDE + f];
  }

  /** Index of the newest stored frame at or before tS (0 when tS is before the first) */
  indexAt(tS: number): number {
    if (this.count === 0) return 0;
    if (tS >= this.endS) return this.count - 1;
    if (tS <= this.startS) return 0;
    return this.bracket(tS).lo;
  }

  /**
   * A car's throttle, brake and steering for the `seconds` up to `endS`, oldest first, as stored (one sample per
   * frame): written into `out` as [age (s before endS), throttle, brake, steer] fours, at most `out.length / 4` of
   * them, the newest kept. Returns how many were written; nothing is allocated
   */
  inputTrace(carId: string, endS: number, seconds: number, out: Float32Array): number {
    const col = this.columnOf(carId);
    if (col < 0 || this.count === 0 || Number.isNaN(endS)) return 0;
    const last = this.indexAt(endS);
    const cap = Math.floor(out.length / 4);
    let first = last;
    while (first > 0 && last - first + 1 < cap && this.timeAtIndex(first - 1) > endS - seconds) first--;
    let n = 0;
    for (let i = first; i <= last; i++) {
      const th = this.field(i, col, REPLAY_FIELD.throttle);
      if (Number.isNaN(th)) continue;
      out[n * 4] = Math.max(0, endS - this.timeAtIndex(i));
      out[n * 4 + 1] = th;
      out[n * 4 + 2] = this.field(i, col, REPLAY_FIELD.brake);
      out[n * 4 + 3] = this.field(i, col, REPLAY_FIELD.steer);
      n++;
    }
    return n;
  }

  /**
   * Interpolated frame at tS clamped to [startS, endS]; null when empty.
   * Cars present in both neighbouring frames are interpolated (nlerp quaternions, linear scalars,
   * gear from the earlier frame); a car present in only one of them is taken from that frame as is.
   */
  frameAt(tS: number): ReplayFrame | null {
    if (this.count === 0 || Number.isNaN(tS)) return null;
    const tc = Math.min(Math.max(tS, this.startS), this.endS);

    const { lo, hi } = this.bracket(tc);
    const tA = this.timeAtIndex(lo);
    const tB = this.timeAtIndex(hi);
    const span = tB - tA;
    const f = span > 0 ? Math.min(Math.max((tc - tA) / span, 0), 1) : 0;

    const seqA = this.headSeq + lo;
    const seqB = this.headSeq + hi;
    const chunkA = this.chunks.get(seqA >>> CHUNK_SHIFT)!;
    const chunkB = this.chunks.get(seqB >>> CHUNK_SHIFT)!;
    const offA = seqA & CHUNK_MASK;
    const offB = seqB & CHUNK_MASK;
    const maxCols = Math.min(this.carIdsList.length, Math.max(chunkA.carCols, chunkB.carCols));
    const cars: ReplayCarState[] = [];

    for (let col = 0; col < maxCols; col++) {
      const carA = col < chunkA.carCols ? this.readCar(chunkA, offA, col) : null;
      const carB = col < chunkB.carCols ? this.readCar(chunkB, offB, col) : null;
      if (f <= 0) {
        if (carA) cars.push(carA);
      } else if (f >= 1) {
        if (carB) cars.push(carB);
      } else if (carA && carB) {
        cars.push(blendCar(carA, carB, f));
      } else if (carA) {
        cars.push(carA);
      } else if (carB) {
        cars.push(carB);
      }
    }
    return { t: tc, cars };
  }

  /** Finite-difference world velocity (m/s) of `carId` around `tS`, for chase & broadcast cameras during replay */
  velocityAt(tS: number, carId: string, out = new THREE.Vector3()): THREE.Vector3 {
    out.set(0, 0, 0);
    const col = this.carIdToCol.get(carId);
    if (col === undefined || this.count < 2 || Number.isNaN(tS)) return out;
    const tc = Math.min(Math.max(tS, this.startS), this.endS);
    const { lo, hi } = this.bracket(tc);
    const i0 = lo === hi && lo > 0 ? lo - 1 : lo;
    const i1 = lo === hi ? hi : hi;
    if (i0 === i1) return out;
    const dt = this.timeAtIndex(i1) - this.timeAtIndex(i0);
    if (!(dt > 1e-5)) return out;
    const seq0 = this.headSeq + i0;
    const seq1 = this.headSeq + i1;
    const c0 = this.chunks.get(seq0 >>> CHUNK_SHIFT);
    const c1 = this.chunks.get(seq1 >>> CHUNK_SHIFT);
    if (!c0 || !c1 || col >= c0.carCols || col >= c1.carCols) return out;
    const o0 = (seq0 & CHUNK_MASK) * c0.carCols * CAR_STRIDE + col * CAR_STRIDE;
    const o1 = (seq1 & CHUNK_MASK) * c1.carCols * CAR_STRIDE + col * CAR_STRIDE;
    const x0 = c0.data[o0];
    const x1 = c1.data[o1];
    if (Number.isNaN(x0) || Number.isNaN(x1)) return out;
    out.set(
      (x1 - x0) / dt,
      (c1.data[o1 + 1] - c0.data[o0 + 1]) / dt,
      (c1.data[o1 + 2] - c0.data[o0 + 2]) / dt
    );
    return out;
  }

  private bracket(tc: number): { lo: number; hi: number } {
    let lo = 0;
    let hi = this.count - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.timeAtIndex(mid) <= tc) lo = mid;
      else hi = mid;
    }
    return { lo, hi };
  }

  private timeAtIndex(i: number): number {
    const seq = this.headSeq + i;
    const chunk = this.chunks.get(seq >>> CHUNK_SHIFT);
    if (!chunk) throw new Error("ReplayBuffer: empty chunk inside stored range");
    return chunk.times[seq & CHUNK_MASK];
  }

  private readCar(chunk: ReplayChunk, off: number, col: number): ReplayCarState | null {
    const o = off * chunk.carCols * CAR_STRIDE + col * CAR_STRIDE;
    const d = chunk.data;
    const x = d[o];
    if (Number.isNaN(x)) return null;
    const s = d[o + 13];
    const lap = d[o + 14];
    const distM = d[o + 15];
    return {
      id: this.carIdsList[col],
      x,
      y: d[o + 1],
      z: d[o + 2],
      qx: d[o + 3],
      qy: d[o + 4],
      qz: d[o + 5],
      qw: d[o + 6],
      speedKmh: d[o + 7],
      steer: d[o + 8],
      throttle: d[o + 9],
      brake: d[o + 10],
      gear: Math.round(d[o + 11]),
      rpm: d[o + 12],
      ...(Number.isNaN(s) ? {} : { s }),
      ...(Number.isNaN(lap) ? {} : lap < 0 ? { lap: 0, outLap: true } : { lap: Math.round(lap) }),
      ...(Number.isNaN(distM) ? {} : { distM }),
      ...((d[o + 16] & REPLAY_FLAG_PIT) !== 0 ? { pit: true } : {}),
      ...((d[o + 16] & REPLAY_FLAG_GEAR_ESTIMATED) !== 0 ? { gearEstimated: true } : {}),
      ...((d[o + 16] & REPLAY_FLAG_OFF_TRACK) !== 0 ? { offTrack: true } : {}),
    };
  }
}

/** Session flags checked before allowing a Flashback / rewind */
export interface FlashbackGate {
  raceKind: "practice" | "ai" | "mp";
  /** True when the AI race carries fixed Weekly Challenge rules */
  weeklyChallengeRace?: boolean;
  /** True when the Weekly Challenge Time Trial is active */
  timeTrialActive?: boolean;
  /** True when a Qualifying session is active */
  qualifyingActive?: boolean;
  /** True when connected to or in an online multiplayer room / lobby or other players are on track */
  inOnlineRoom?: boolean;
  /** Phase of an active AI race ("lights" | "racing" | "finished") */
  aiRacePhase?: "lights" | "racing" | "finished";
}

/**
 * Flashback / rewind is allowed ONLY in solo Practice and regular AI races (while racing).
 * Strictly disallowed in online multiplayer rooms/races, Weekly Challenge (Time Trial or AI race),
 * Qualifying, and before/after an AI race's active racing phase.
 */
export function canFlashback(gate: FlashbackGate): boolean {
  if (gate.raceKind === "mp") return false;
  if (gate.inOnlineRoom) return false;
  if (gate.timeTrialActive) return false;
  if (gate.weeklyChallengeRace) return false;
  if (gate.qualifyingActive) return false;
  if (gate.raceKind === "ai" && gate.aiRacePhase && gate.aiRacePhase !== "racing") return false;
  return gate.raceKind === "practice" || gate.raceKind === "ai";
}

/** Session flags checked before opening the instant / full-race replay */
export interface ReplayOpenGate {
  raceKind: "practice" | "ai" | "mp";
  /** In an online room or lobby, or sharing the circuit with remote players (`isInOnlineRoom`) */
  inOnlineRoom: boolean;
  /** The race's classification is out for the player (the results card's own condition, `race.results`) */
  classified: boolean;
  /** Seconds recorded (`ReplayBuffer.durationS`) */
  recordedS: number;
  /** On track (not in the menus) */
  onTrack: boolean;
}

/**
 * The replay opens offline (practice, an AI race, a career round) with at least a second recorded, and in an online
 * race only once it is over for the player: while it runs the car is driven live on the others' screens. Never in an
 * online room's practice or qualifying, where the car stays live for the others.
 */
export function canOpenReplay(gate: ReplayOpenGate): boolean {
  if (!gate.onTrack || !(gate.recordedS >= 1)) return false;
  if (gate.raceKind === "mp") return gate.classified;
  return !gate.inOnlineRoom;
}

/** How long an online race goes on being recorded after the player's flag, for the others' finishes (s) */
export const ONLINE_REPLAY_TAIL_S = 120;

/** The replay's window everywhere but an online race on a desktop (s): 20 minutes */
export const REPLAY_WINDOW_S = 1200;
/**
 * An online race's window on a desktop (s): the longest race planned (45 minutes, the hourly ones) with its grid, its
 * last lap and the tail after the flag (`ONLINE_REPLAY_TAIL_S`) fit in an hour. A full grid of 24 cars costs about
 * 2 MB a minute at 20 frames a second (1,640 bytes a frame), 118 MB for the hour; with players leaving and coming
 * back under new ids up to the 32 columns (`maxCars`), 2.6 MB a minute and 157 MB
 */
export const ONLINE_REPLAY_WINDOW_S = 3600;

/** Seconds the replay keeps: an online race's whole length on a desktop, 20 minutes on a phone and offline */
export function replayWindowS(opts: { online: boolean; phoneClass: boolean }): number {
  return opts.online && !opts.phoneClass ? ONLINE_REPLAY_WINDOW_S : REPLAY_WINDOW_S;
}

/**
 * The last online race's replay is kept when the run that recorded it ends (back to the lobby, a new session): the
 * recording holds an online race (scheduled or a room's) and at least a second of it
 */
export function keepsOnlineReplay(gate: { onlineRace: boolean; recordedS: number }): boolean {
  return gate.onlineRace && gate.recordedS >= 1;
}

/** What decides whether the kept online race's replay can be opened now */
export interface KeptReplayOpenGate {
  /** On track (not in the menus) */
  onTrack: boolean;
  /** An online race on track: the car is driven live for the others until the next lobby */
  inOnlineRace: boolean;
  /** The car on track is the one it was raced in (the replay draws the player's car as the car on track) */
  sameCar: boolean;
  /** Seconds kept */
  recordedS: number;
}

/**
 * The kept replay opens on track outside an online race (the lobby, a room's practice, the wait for the next race,
 * practice alone), in the car it was raced in. Watching it parks the car as a pause does: the others pass through it
 */
export function canOpenKeptReplay(gate: KeptReplayOpenGate): boolean {
  return gate.onTrack && !gate.inOnlineRace && gate.sameCar && gate.recordedS >= 1;
}

/** The kept replay goes once the next online race starts (or the page reloads, or the circuit changes) */
export function dropsKeptReplay(nextRaceKind: "practice" | "ai" | "mp"): boolean {
  return nextRaceKind === "mp";
}

/**
 * Leaving a kept replay watched from the lobby (the title's Multiplayer panel put the car on track for it) goes back
 * to the lobby, but only from the practice it was opened in: a race that started meanwhile closed the replay itself
 * and must not be left
 */
export function backToLobbyAfterKeptReplay(gate: { openedFromLobby: boolean; raceKind: "practice" | "ai" | "mp" }): boolean {
  return gate.openedFromLobby && gate.raceKind === "practice";
}

/** What decides whether this frame goes into the replay */
export interface ReplayRecordGate {
  /** The player drives (not paused, in the menus or in a replay) */
  driving: boolean;
  /** On track and not in a replay (paused, the seat panel and a lost wheel included) */
  onTrack: boolean;
  /** The podium shot plays (its cars are posed, not racing) */
  podium: boolean;
  /** The cool-down lap after the player's flag */
  coolDown: boolean;
  /** An online race (absent offline) */
  online?: {
    /** Recorded seconds since the player's flag (null before it) */
    sinceFlagS: number | null;
    /** Everyone is classified */
    resultsFinal: boolean;
    /** The replay was opened since the flag: what happened while it played was not recorded */
    replayOpened: boolean;
  };
}

/**
 * Offline, every driving frame up to the player's flag (the field waits with a paused player, and the replay ends at
 * the flag). An online race goes on around the player: every frame on track is recorded, paused or under the podium
 * shot too (the player's car standing where it waits), so the others never jump across a gap; and after the flag it
 * is recorded on until they are all classified, for at most `ONLINE_REPLAY_TAIL_S`, and not again once a replay has
 * been watched (the cars would jump across what went unrecorded while it played).
 */
export function recordsReplayFrame(gate: ReplayRecordGate): boolean {
  const o = gate.online;
  if (o) {
    if (!gate.onTrack) return false;
    return !gate.coolDown || (!o.resultsFinal && !o.replayOpened && (o.sinceFlagS ?? 0) < ONLINE_REPLAY_TAIL_S);
  }
  if (!gate.driving || gate.podium) return false;
  return !gate.coolDown;
}

/** True when the player is in any multiplayer room/lobby or sharing the circuit with remote peers */
export function isInOnlineRoom(
  status: { mode: string; roomCode: string; state: string; connectedWebRtcPeers: number } | null | undefined,
  peersOnTrack: number
): boolean {
  if (peersOnTrack > 0) return true;
  if (!status) return false;
  if (status.connectedWebRtcPeers > 0) return true;
  if (status.roomCode.length > 0) return true;
  if (status.state === "signaling" || status.state === "connected") return true;
  return false;
}

/** Extracts a `restorePose` target (x, z, yawRad, speedMs, s, lapCount) from a recorded replay car state */
export function poseFromReplayCar(car: ReplayCarState): {
  x: number;
  z: number;
  yawRad: number;
  speedMs: number;
  s?: number;
  lapCount?: number;
  outLap?: boolean;
  pitLane?: boolean;
} {
  const len = Math.hypot(car.qx, car.qy, car.qz, car.qw) || 1;
  const qx = car.qx / len;
  const qy = car.qy / len;
  const qz = car.qz / len;
  const qw = car.qw / len;
  const fx = 2 * (qx * qz + qw * qy);
  const fz = 1 - 2 * (qx * qx + qy * qy);
  return {
    x: car.x,
    z: car.z,
    yawRad: Math.atan2(fx, fz),
    speedMs: Math.max(0, car.speedKmh / 3.6),
    ...(car.s !== undefined ? { s: car.s } : {}),
    ...(car.lap !== undefined ? { lapCount: car.lap, outLap: Boolean(car.outLap) } : {}),
    pitLane: car.pit === true,
  };
}

/** Input flags that decide whether replay car and opponent audio should play on this frame */
export interface ReplayAudioGate {
  replaying: boolean;
  playing: boolean;
  frozen: boolean;
  speed: number;
  focusedCarId: string;
  hasFocusedFrame: boolean;
}

/**
 * Resolves replay audio playback gating: engine & opponent audio play only during forward active playback
 * (`speed > 0`, unpaused, unfrozen). Pausing, scrubbing at 0x, or reversing mutes cleanly; when focusing an AI car
 * that is absent in the current frame (e.g. retired), the focused engine voice stays muted while nearby cars remain audible.
 */
export function replayAudioState(gate: ReplayAudioGate): { active: boolean; focusEngine: boolean } {
  const active = gate.replaying && gate.playing && !gate.frozen && Number.isFinite(gate.speed) && gate.speed > 0;
  const focusEngine = active && (gate.focusedCarId === "player" || gate.hasFocusedFrame);
  return { active, focusEngine };
}

/**
 * Produces a clean baseline `CarTelemetry` snapshot for replay playback so stale live surface/slip/kerb/stall flags
 * from the instant replay opened never produce stuck tyre squeal, kerb roar, or a silent stalled engine.
 */
export function sanitizeReplayTelemetry(base: CarTelemetry): CarTelemetry {
  return {
    ...base,
    longitudinalG: 0,
    lateralG: 0,
    verticalG: 1,
    manualOverrideActive: false,
    surface: "asphalt",
    wheelSurfaces: ["asphalt", "asphalt", "asphalt", "asphalt"],
    onKerbLeft: false,
    onKerbRight: false,
    offTrack: false,
    wheelSlipRatios: [0, 0, 0, 0],
    wheelSlipAnglesDeg: [0, 0, 0, 0],
    tireSlipRatio: [0, 0, 0, 0],
    suspensionVelocityMs: [0, 0, 0, 0],
    wheelLoadsN: [3200, 3200, 3800, 3800],
    turboBoostBar: 1,
    mgukPowerKw: 0,
    engineStalled: false,
    iceOff: false,
    driveshaftRadS: undefined,
    driveshaftTorqueNm: undefined,
    mguRpm: undefined,
    liveTuner: undefined,
    f12026: undefined,
    // The channels go, and with them the car's own word on its flaps (`hasDrs`): the rules stand for it from here
    // (`carHasDrs`), kept for a car that has them and cleared for one that does not
    overtakingRules: carHasDrs(base) ? base.overtakingRules : undefined,
    practiceDamage: undefined,
    trackLimits: undefined,
    pit: undefined,
    start: undefined,
    startReactionMs: undefined,
    race: base.race
      ? {
          ...base.race,
          damage: undefined,
          yellow: false,
          doubleYellow: false,
          vsc: undefined,
          blueFlag: undefined,
          blueFlagWarn: false,
          lappedAhead: undefined,
          giveBack: undefined,
          raceControl: undefined,
          rollingFormation: undefined,
        }
      : undefined,
  };
}

/** Writes one recorded replay car's audio/visual channels into a sanitized `CarTelemetry` buffer in place */
export function applyReplayCarTelemetry(target: CarTelemetry, car: ReplayCarState): void {
  const throttle = Number.isFinite(car.throttle) ? Math.max(0, Math.min(1, car.throttle)) : 0;
  const speedKmh = Number.isFinite(car.speedKmh) ? Math.max(0, car.speedKmh) : 0;
  target.speedKmh = speedKmh;
  target.speedMs = speedKmh / 3.6;
  target.steering = Number.isFinite(car.steer) ? car.steer : 0;
  target.throttle = throttle;
  target.brake = Number.isFinite(car.brake) ? Math.max(0, Math.min(1, car.brake)) : 0;
  target.gear = Number.isFinite(car.gear) ? car.gear : 0;
  target.rpm = Number.isFinite(car.rpm) ? Math.max(0, car.rpm) : 0;
  target.turboBoostBar = 1 + throttle * 2;
  target.onKerbLeft = false;
  target.onKerbRight = false;
  target.engineStalled = false;
  target.iceOff = false;
}
