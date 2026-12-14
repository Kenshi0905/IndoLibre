/**
 * Memory the page and the simulation worker share, where the page is cross-origin isolated (the desktop app serves it
 * so: launcher/server.go `isolate`).
 *
 * A single `SharedArrayBuffer` holds:
 * 1. Atomic control words (`Int32Array` at byte offset 0):
 *    - `SHARED_FRAMES`: lockstep frames handled by the worker (updated the moment each frame finishes).
 *    - `SHARED_WAKE`: messages posted by the page (`wakeWorker`), waking a worker blocked in `Atomics.wait` (`worker-pacer.ts`).
 *    - `SHARED_STATE_SEQ`: seqlock counter (odd while the worker writes `stateBuf`, even when committed).
 *    - `SHARED_FFB_WRITE_IDX` / `SHARED_FFB_READ_IDX`: wait-free SPSC indices for the 500 Hz FFB subframe ring.
 *    - `SHARED_FIELD_SLOT` / `SHARED_FIELD_SEQ` / `SHARED_FIELD_COUNT`: double-buffered AI field pose slot metadata.
 * 2. Seqlock `CarState` + metadata + `ffbMeter` flat buffer (`Float64Array`): zero-allocation, zero-clone hot path.
 * 3. Wait-free SPSC FFB subframe ring buffer (`Float32Array`, 256 samples): 500 Hz torque samples with zero allocation.
 * 4. Double-buffered AI field pose slots (`Float64Array`, 2 × MAX_SAB_AI_CARS × FIELD_POSE_STRIDE): zero Transferable
 *    detach/recycle churn for grids up to 32 AI cars (larger grids fall back transparently to Transferable arrays).
 *
 * Where the page is cross-origin isolated (`/play` on librecorsa.org and the desktop app, including Safari/WebKit),
 * hot-path state rides through shared memory; on non-isolated hosts, the protocol falls back seamlessly to
 * structured-cloned messages (`SimEvent` `state` and `frames`), stepping identically to the bit.
 */
import type { ActiveAeroMode, SurfaceType } from "@/types/f1";
import type { TyreVisualState } from "../simulator-car";
import type { SteeringSource } from "../steering-assist";
import type { TrackSurfaceKind } from "../track-surfaces";
import type { CarState } from "./car-state";
import { FIELD_POSE_STRIDE, packFieldPoses, type FieldSlot } from "./field-frame";
import type { WorkerFfbMeter } from "./sim-protocol";

/** The lockstep frames the worker has handled */
export const SHARED_FRAMES = 0;
/** The page's messages posted to the worker, counted to wake it */
export const SHARED_WAKE = 1;
/** Atomic seqlock counter for the flat CarState + metadata snapshot (odd = writing, even = valid) */
export const SHARED_STATE_SEQ = 2;
/** Wait-free SPSC FFB ring monotonic write index (owned by worker) */
export const SHARED_FFB_WRITE_IDX = 3;
/** Wait-free SPSC FFB ring monotonic read index (owned by page) */
export const SHARED_FFB_READ_IDX = 4;
/** Currently published double-buffer slot index for AI field poses (-1 until written, then 0 or 1) */
export const SHARED_FIELD_SLOT = 5;
/** Monotonic sequence counter incremented on every published AI field pose write */
export const SHARED_FIELD_SEQ = 6;
/** Number of AI cars packed into the active field slot */
export const SHARED_FIELD_COUNT = 7;
/** Control words at byte offset 0 (64 bytes, 8-byte aligned) */
export const SHARED_WORDS = 16;

/** Seqlock CarState + metadata + lap-telemetry flat Float64 count (1344 bytes) */
export const SHARED_STATE_FLOATS = 168;
/** SPSC FFB subframe ring capacity (power of two; 512 ms at 500 Hz) */
export const FFB_RING_SIZE = 256;
const FFB_RING_MASK = FFB_RING_SIZE - 1;
/** Maximum AI opponents packed into SAB double-buffer slots before falling back to Transferable arrays */
export const MAX_SAB_AI_CARS = 32;
const FIELD_SLOT_FLOATS = MAX_SAB_AI_CARS * FIELD_POSE_STRIDE;

const WORDS_BYTE_OFFSET = 0;
const WORDS_BYTE_LENGTH = SHARED_WORDS * Int32Array.BYTES_PER_ELEMENT; // 64
const STATE_BYTE_OFFSET = WORDS_BYTE_OFFSET + WORDS_BYTE_LENGTH; // 64
const STATE_BYTE_LENGTH = SHARED_STATE_FLOATS * Float64Array.BYTES_PER_ELEMENT; // 1280
const FFB_BYTE_OFFSET = STATE_BYTE_OFFSET + STATE_BYTE_LENGTH; // 1344
const FFB_BYTE_LENGTH = FFB_RING_SIZE * Float32Array.BYTES_PER_ELEMENT; // 1024
const FIELD_BYTE_OFFSET = FFB_BYTE_OFFSET + FFB_BYTE_LENGTH; // 2368 (multiple of 8)
const FIELD_BYTE_LENGTH = 2 * FIELD_SLOT_FLOATS * Float64Array.BYTES_PER_ELEMENT;
/** Total bytes in a full `SharedSimMemory` buffer */
export const SHARED_SIM_BYTES = FIELD_BYTE_OFFSET + FIELD_BYTE_LENGTH;

// ---- Flat layout offsets inside `stateBuf` (`Float64Array`) ----
const OFF_CAR = 0;
const OFF_EPOCH = 1;
const OFF_WALL_MS = 2;
const OFF_LEAD_S = 3;
const OFF_FRAMES = 4;
const OFF_HAS_METER = 5;
const OFF_METER_FORCE = 6;
const OFF_METER_SHAPED = 7;
const OFF_METER_DF_MULT = 8;
const OFF_METER_GUARD = 9;
const OFF_HAS_FIELD = 10;
const OFF_FIELD_RACE = 11;
const OFF_FIELD_EPOCH = 12;
const OFF_FIELD_AGE_S = 13;
const OFF_FIELD_SLOT = 14;
const OFF_FIELD_COUNT = 15;

const OFF_PX = 16;
const OFF_PY = 17;
const OFF_PZ = 18;
const OFF_QX = 19;
const OFF_QY = 20;
const OFF_QZ = 21;
const OFF_QW = 22;
const OFF_HAS_V = 23;
const OFF_VX_W = 24;
const OFF_VY_W = 25;
const OFF_VZ_W = 26;
const OFF_S_METERS = 27;
const OFF_LAP_TIME_MS = 28;
const OFF_LATERAL_OFFSET_M = 29;
const OFF_VX_MS = 30;
const OFF_VY_MS = 31;
const OFF_YAW_RATE = 32;
const OFF_STEER_NORM = 33;
const OFF_PITCH = 34;
const OFF_ROLL = 35;
const OFF_RIDE_HEIGHT = 36;
const OFF_WHEEL_ROT = 37;
const OFF_ERS_J = 38;
const OFF_AERO_MODE = 39;
const OFF_STEER_SOURCE = 40;
const OFF_HAS_TYRES = 41;

const WHEEL_STRIDE = 11;
const OFF_WHEELS = 42; // 4 * 11 = 44 floats -> 42..85
const TYRE_STRIDE = 16;
const OFF_TYRES = OFF_WHEELS + 4 * WHEEL_STRIDE; // 4 * 16 = 64 floats -> 86..149
// Lap-critical telemetry counters packed atomically alongside pose so syncShared() never tears lap timing/pose/samples
const OFF_HAS_LAP_TELEM = OFF_TYRES + 4 * TYRE_STRIDE; // 150
const OFF_LAP_COUNT = OFF_HAS_LAP_TELEM + 1;
const OFF_CURRENT_LAP_MS = OFF_HAS_LAP_TELEM + 2;
const OFF_LAST_LAP_MS = OFF_HAS_LAP_TELEM + 3;
const OFF_BEST_LAP_MS = OFF_HAS_LAP_TELEM + 4;
const OFF_LAP_FLAGS = OFF_HAS_LAP_TELEM + 5; // 155
const OFF_TRACK_DIST_M = OFF_HAS_LAP_TELEM + 6; // 156
const OFF_SPEED_KMH = OFF_HAS_LAP_TELEM + 7; // 157
const OFF_SECTOR_0_MS = OFF_HAS_LAP_TELEM + 8; // 158
const OFF_SECTOR_1_MS = OFF_HAS_LAP_TELEM + 9; // 159
const OFF_SECTOR_2_MS = OFF_HAS_LAP_TELEM + 10; // 160
const OFF_THROTTLE = OFF_HAS_LAP_TELEM + 11; // 161
const OFF_BRAKE = OFF_HAS_LAP_TELEM + 12; // 162
const OFF_STEERING = OFF_HAS_LAP_TELEM + 13; // 163
const OFF_GEAR = OFF_HAS_LAP_TELEM + 14; // 164, within SHARED_STATE_FLOATS (168)
const LAP_FLAG_INVALID = 1;
const LAP_FLAG_PIT_LANE = 2;
const LAP_FLAG_HAS_OUT_LAP = 4;
const LAP_FLAG_OUT_LAP = 8;
const LAP_FLAG_HAS_INVALID = 16;
const LAP_FLAG_HAS_LAST_LAP_VALID = 32;
const LAP_FLAG_LAST_LAP_VALID = 64;
const LAP_FLAG_OFF_TRACK = 128;
const LAP_FLAG_HAS_RECORDER = 256;

const TYRE_FLAG_ON_ROAD = 1;
const TYRE_FLAG_CARCASS_X = 2;
const TYRE_FLAG_CARCASS_Y = 4;
const TYRE_FLAG_CONTACT = 8;
/** The physics hub in the car frame (`hubInCar`) and its rate (`hubRateInCarMs`): the drawn wheel rides on them */
const TYRE_FLAG_HUB = 16;
const TYRE_FLAG_HUB_RATE = 32;
/** The wheel's own spin angle (`spinRad`) and rate (`spinVelRadS`): a locked wheel stands still while the rest turn */
const TYRE_FLAG_SPIN = 64;
const TYRE_FLAG_SPIN_VEL = 128;

const SURFACE_TYPES: readonly SurfaceType[] = ["asphalt", "kerb", "runoff", "grass"];
const SURFACE_KINDS: readonly TrackSurfaceKind[] = ["road", "kerb", "sausage", "runoff", "pitlane", "grass", "gravel"];
const STEER_SOURCES: readonly (SteeringSource | null)[] = [null, "keyboard", "controller", "direct"];

function encodeSurfaceType(s: SurfaceType): number {
  switch (s) {
    case "asphalt":
      return 0;
    case "kerb":
      return 1;
    case "runoff":
      return 2;
    case "grass":
      return 3;
  }
}

function encodeSurfaceKind(k: TrackSurfaceKind | undefined): number {
  if (k === undefined) return -1;
  switch (k) {
    case "road":
      return 0;
    case "kerb":
      return 1;
    case "sausage":
      return 2;
    case "runoff":
      return 3;
    case "pitlane":
      return 4;
    case "grass":
      return 5;
    case "gravel":
      return 6;
  }
}

function encodeSteerSource(s: SteeringSource | null): number {
  if (s === null) return 0;
  if (s === "keyboard") return 1;
  if (s === "controller") return 2;
  return 3;
}

const blankTyre = (): TyreVisualState => ({
  loadedRadiusM: 0,
  verticalDeflectionM: 0,
  lateralForceN: 0,
  camberRad: 0,
  onRoad: true,
});

export interface SharedLapTelemetry {
  lapCount: number;
  currentLapMs: number;
  lastLapMs: number | null;
  bestLapMs: number | null;
  lapInvalid: boolean | undefined;
  lastLapValid?: boolean;
  offTrack?: boolean;
  pitLane: boolean;
  outLap?: boolean;
  /** Atomic lap-recorder sample channels from the same worker tick as the pose */
  trackDistanceM?: number;
  speedKmh?: number;
  sectorTimesMs?: readonly [number, number, number];
  throttle?: number;
  brake?: number;
  steering?: number;
  gear?: number;
}

/** Metadata captured alongside a `CarState` inside the seqlock snapshot */
export interface SharedStateMeta {
  seq: number;
  car: number;
  epoch: number;
  wallMs: number;
  leadS: number;
  frames: number;
  hasMeter: boolean;
  hasField: boolean;
  fieldRace: number;
  fieldEpoch: number;
  fieldAgeS: number;
  fieldSlot: number;
  fieldCount: number;
  hasLapTelemetry: boolean;
  hasRecorderTelemetry: boolean;
  lapCount: number;
  currentLapMs: number;
  lastLapMs: number | null;
  bestLapMs: number | null;
  lapInvalid: boolean | undefined;
  lastLapValid: boolean | undefined;
  offTrack: boolean;
  pitLane: boolean;
  outLap: boolean | undefined;
  trackDistanceM: number;
  speedKmh: number;
  sectorTimesMs: [number, number, number];
  throttle: number;
  brake: number;
  steering: number;
  gear: number;
}

export function createSharedStateMeta(): SharedStateMeta {
  return {
    seq: 0,
    car: 0,
    epoch: -1,
    wallMs: 0,
    leadS: 0,
    frames: 0,
    hasMeter: false,
    hasField: false,
    fieldRace: 0,
    fieldEpoch: 0,
    fieldAgeS: 0,
    fieldSlot: -1,
    fieldCount: 0,
    hasLapTelemetry: false,
    hasRecorderTelemetry: false,
    lapCount: 0,
    currentLapMs: 0,
    lastLapMs: null,
    bestLapMs: null,
    lapInvalid: undefined,
    lastLapValid: undefined,
    offTrack: false,
    pitLane: false,
    outLap: undefined,
    trackDistanceM: 0,
    speedKmh: 0,
    sectorTimesMs: [0, 0, 0],
    throttle: 0,
    brake: 0,
    steering: 0,
    gear: 0,
  };
}

export interface SharedFieldMeta {
  race: number;
  epoch: number;
  ageS: number;
  slot: number;
  count: number;
}

const SEQLOCK_MAX_ATTEMPTS = 8;

/**
 * Typed views and lock-free primitives over the single `SharedArrayBuffer` shared between the page and `sim-worker.ts`.
 * `words` lives at byte offset 0, so `worker-pacer.ts`, `wakeWorker`, and `SHARED_FRAMES` work directly on it.
 */
export class SharedSimMemory {
  readonly words: Int32Array;
  readonly stateBuf: Float64Array;
  readonly ffbRing: Float32Array;
  readonly fieldBuf: Float64Array;
  /** Cached subarray views for each double-buffer slot to avoid allocating on hot-path pack/read */
  private readonly cachedFieldViews: [Float64Array | null, Float64Array | null] = [null, null];
  private readonly cachedFieldCounts: [number, number] = [-1, -1];

  constructor(readonly buffer: SharedArrayBuffer) {
    if (buffer.byteLength < SHARED_SIM_BYTES) {
      throw new RangeError(`SharedSimMemory buffer too small: ${buffer.byteLength} < ${SHARED_SIM_BYTES}`);
    }
    this.words = new Int32Array(buffer, WORDS_BYTE_OFFSET, SHARED_WORDS);
    this.stateBuf = new Float64Array(buffer, STATE_BYTE_OFFSET, SHARED_STATE_FLOATS);
    this.ffbRing = new Float32Array(buffer, FFB_BYTE_OFFSET, FFB_RING_SIZE);
    this.fieldBuf = new Float64Array(buffer, FIELD_BYTE_OFFSET, 2 * FIELD_SLOT_FLOATS);
  }

  /** Current seqlock sequence counter (even when stable, odd while worker is mid-write) */
  stateSeq(): number {
    return Atomics.load(this.words, SHARED_STATE_SEQ);
  }

  /**
   * Worker side: writes `state`, metadata, optional `ffbMeter`, and optional AI field metadata under an atomic seqlock
   * (`STATE_SEQ` odd -> write -> even) with zero allocations. Returns the committed even sequence number.
   */
  writeCarState(
    car: number,
    epoch: number,
    wallMs: number,
    leadS: number,
    frames: number,
    state: CarState,
    ffbMeter: WorkerFfbMeter | null = null,
    fieldMeta: SharedFieldMeta | null = null,
    lapTelem: SharedLapTelemetry | null = null
  ): number {
    const w = this.words;
    const b = this.stateBuf;
    // Mark write in progress (odd)
    Atomics.add(w, SHARED_STATE_SEQ, 1);

    b[OFF_CAR] = car;
    b[OFF_EPOCH] = epoch;
    b[OFF_WALL_MS] = wallMs;
    b[OFF_LEAD_S] = leadS;
    b[OFF_FRAMES] = frames;
    if (ffbMeter) {
      b[OFF_HAS_METER] = 1;
      b[OFF_METER_FORCE] = ffbMeter.force;
      b[OFF_METER_SHAPED] = ffbMeter.shaped;
      b[OFF_METER_DF_MULT] = ffbMeter.downforceMult;
      b[OFF_METER_GUARD] = ffbMeter.collisionGuard;
    } else {
      b[OFF_HAS_METER] = 0;
    }
    if (fieldMeta) {
      b[OFF_HAS_FIELD] = 1;
      b[OFF_FIELD_RACE] = fieldMeta.race;
      b[OFF_FIELD_EPOCH] = fieldMeta.epoch;
      b[OFF_FIELD_AGE_S] = fieldMeta.ageS;
      b[OFF_FIELD_SLOT] = fieldMeta.slot;
      b[OFF_FIELD_COUNT] = fieldMeta.count;
    } else {
      b[OFF_HAS_FIELD] = 0;
      b[OFF_FIELD_SLOT] = -1;
      b[OFF_FIELD_COUNT] = 0;
    }

    b[OFF_PX] = state.p[0];
    b[OFF_PY] = state.p[1];
    b[OFF_PZ] = state.p[2];
    b[OFF_QX] = state.q[0];
    b[OFF_QY] = state.q[1];
    b[OFF_QZ] = state.q[2];
    b[OFF_QW] = state.q[3];
    if (state.v) {
      b[OFF_HAS_V] = 1;
      b[OFF_VX_W] = state.v[0];
      b[OFF_VY_W] = state.v[1];
      b[OFF_VZ_W] = state.v[2];
    } else {
      b[OFF_HAS_V] = 0;
      b[OFF_VX_W] = 0;
      b[OFF_VY_W] = 0;
      b[OFF_VZ_W] = 0;
    }
    b[OFF_S_METERS] = state.sMeters;
    b[OFF_LAP_TIME_MS] = state.lapTimeMs;
    b[OFF_LATERAL_OFFSET_M] = state.lateralOffsetM;
    b[OFF_VX_MS] = state.vxMs;
    b[OFF_VY_MS] = state.vyMs;
    b[OFF_YAW_RATE] = state.yawRateRadS;
    b[OFF_STEER_NORM] = state.steerAngleNorm;
    b[OFF_PITCH] = state.pitchRad;
    b[OFF_ROLL] = state.rollRad;
    b[OFF_RIDE_HEIGHT] = state.rideHeightOffsetM;
    b[OFF_WHEEL_ROT] = state.wheelRotationRad;
    b[OFF_ERS_J] = state.ersEnergyJ;
    b[OFF_AERO_MODE] = state.activeAeroMode === "X_MODE" ? 1 : 0;
    b[OFF_STEER_SOURCE] = encodeSteerSource(state.steerSource);

    for (let i = 0; i < 4; i++) {
      const wh = state.wheels[i];
      const o = OFF_WHEELS + i * WHEEL_STRIDE;
      b[o] = wh.x;
      b[o + 1] = wh.y;
      b[o + 2] = wh.z;
      b[o + 3] = wh.zRoad;
      b[o + 4] = wh.fzN;
      b[o + 5] = wh.combinedSlipNorm;
      b[o + 6] = wh.slideSpeedMs;
      b[o + 7] = wh.lockShare;
      b[o + 8] = encodeSurfaceType(wh.surfaceType);
      b[o + 9] = encodeSurfaceKind(wh.surfaceKind);
      b[o + 10] = wh.spinVel;
    }

    const tyres = state.tyres;
    if (tyres) {
      b[OFF_HAS_TYRES] = 1;
      for (let i = 0; i < 4; i++) {
        const t = tyres[i];
        const o = OFF_TYRES + i * TYRE_STRIDE;
        b[o] = t.loadedRadiusM;
        b[o + 1] = t.verticalDeflectionM;
        b[o + 2] = t.lateralForceN;
        b[o + 3] = t.camberRad;
        let flags = t.onRoad ? TYRE_FLAG_ON_ROAD : 0;
        if (t.carcassDeflectionXM !== undefined) {
          flags |= TYRE_FLAG_CARCASS_X;
          b[o + 4] = t.carcassDeflectionXM;
        } else {
          b[o + 4] = 0;
        }
        if (t.carcassDeflectionYM !== undefined) {
          flags |= TYRE_FLAG_CARCASS_Y;
          b[o + 5] = t.carcassDeflectionYM;
        } else {
          b[o + 5] = 0;
        }
        const c = t.contactInCar;
        if (c !== undefined) {
          flags |= TYRE_FLAG_CONTACT;
          b[o + 6] = c.x;
          b[o + 7] = c.y;
          b[o + 8] = c.z;
        } else {
          b[o + 6] = 0;
          b[o + 7] = 0;
          b[o + 8] = 0;
        }
        const hub = t.hubInCar;
        if (hub !== undefined) {
          flags |= TYRE_FLAG_HUB;
          b[o + 10] = hub.x;
          b[o + 11] = hub.y;
          b[o + 12] = hub.z;
        } else {
          b[o + 10] = 0;
          b[o + 11] = 0;
          b[o + 12] = 0;
        }
        if (t.hubRateInCarMs !== undefined) {
          flags |= TYRE_FLAG_HUB_RATE;
          b[o + 13] = t.hubRateInCarMs;
        } else {
          b[o + 13] = 0;
        }
        if (t.spinRad !== undefined) {
          flags |= TYRE_FLAG_SPIN;
          b[o + 14] = t.spinRad;
        } else {
          b[o + 14] = 0;
        }
        if (t.spinVelRadS !== undefined) {
          flags |= TYRE_FLAG_SPIN_VEL;
          b[o + 15] = t.spinVelRadS;
        } else {
          b[o + 15] = 0;
        }
        b[o + 9] = flags;
      }
    } else {
      b[OFF_HAS_TYRES] = 0;
    }

    if (lapTelem) {
      b[OFF_HAS_LAP_TELEM] = 1;
      b[OFF_LAP_COUNT] = lapTelem.lapCount;
      b[OFF_CURRENT_LAP_MS] = lapTelem.currentLapMs;
      b[OFF_LAST_LAP_MS] = lapTelem.lastLapMs ?? -1;
      b[OFF_BEST_LAP_MS] = lapTelem.bestLapMs ?? -1;
      let lf = 0;
      if (lapTelem.lapInvalid !== undefined) {
        lf |= LAP_FLAG_HAS_INVALID;
        if (lapTelem.lapInvalid) lf |= LAP_FLAG_INVALID;
      }
      if (lapTelem.lastLapValid !== undefined) {
        lf |= LAP_FLAG_HAS_LAST_LAP_VALID;
        if (lapTelem.lastLapValid) lf |= LAP_FLAG_LAST_LAP_VALID;
      }
      if (lapTelem.offTrack) lf |= LAP_FLAG_OFF_TRACK;
      if (lapTelem.pitLane) lf |= LAP_FLAG_PIT_LANE;
      if (lapTelem.outLap !== undefined) {
        lf |= LAP_FLAG_HAS_OUT_LAP;
        if (lapTelem.outLap) lf |= LAP_FLAG_OUT_LAP;
      }
      if (lapTelem.trackDistanceM !== undefined && lapTelem.speedKmh !== undefined && lapTelem.sectorTimesMs !== undefined) {
        lf |= LAP_FLAG_HAS_RECORDER;
        b[OFF_TRACK_DIST_M] = lapTelem.trackDistanceM;
        b[OFF_SPEED_KMH] = lapTelem.speedKmh;
        b[OFF_SECTOR_0_MS] = lapTelem.sectorTimesMs[0];
        b[OFF_SECTOR_1_MS] = lapTelem.sectorTimesMs[1];
        b[OFF_SECTOR_2_MS] = lapTelem.sectorTimesMs[2];
        b[OFF_THROTTLE] = lapTelem.throttle ?? 0;
        b[OFF_BRAKE] = lapTelem.brake ?? 0;
        b[OFF_STEERING] = lapTelem.steering ?? 0;
        b[OFF_GEAR] = lapTelem.gear ?? 0;
      }
      b[OFF_LAP_FLAGS] = lf;
    } else {
      b[OFF_HAS_LAP_TELEM] = 0;
    }

    // Commit write (even) — Atomics.add acts as release barrier
    return (Atomics.add(w, SHARED_STATE_SEQ, 1) + 1) | 0;
  }

  /**
   * Main thread side: reads a consistent seqlock snapshot directly into `outState`, `outMeta`, and optional `outMeter`
   * in-place without structured cloning. Returns false if no snapshot has been written or the writer was continuously busy.
   */
  readCarState(outState: CarState, outMeta: SharedStateMeta, outMeter?: WorkerFfbMeter): boolean {
    const w = this.words;
    const b = this.stateBuf;
    for (let attempt = 0; attempt < SEQLOCK_MAX_ATTEMPTS; attempt++) {
      const seq1 = Atomics.load(w, SHARED_STATE_SEQ);
      if (seq1 === 0 || (seq1 & 1) !== 0) continue;

      outMeta.car = b[OFF_CAR];
      outMeta.epoch = b[OFF_EPOCH];
      outMeta.wallMs = b[OFF_WALL_MS];
      outMeta.leadS = b[OFF_LEAD_S];
      outMeta.frames = b[OFF_FRAMES];
      const hasMeter = b[OFF_HAS_METER] === 1;
      outMeta.hasMeter = hasMeter;
      if (hasMeter && outMeter) {
        outMeter.force = b[OFF_METER_FORCE];
        outMeter.shaped = b[OFF_METER_SHAPED];
        outMeter.downforceMult = b[OFF_METER_DF_MULT];
        outMeter.collisionGuard = b[OFF_METER_GUARD];
      }
      const hasField = b[OFF_HAS_FIELD] === 1;
      outMeta.hasField = hasField;
      outMeta.fieldRace = hasField ? b[OFF_FIELD_RACE] : 0;
      outMeta.fieldEpoch = hasField ? b[OFF_FIELD_EPOCH] : 0;
      outMeta.fieldAgeS = hasField ? b[OFF_FIELD_AGE_S] : 0;
      outMeta.fieldSlot = hasField ? b[OFF_FIELD_SLOT] : -1;
      outMeta.fieldCount = hasField ? b[OFF_FIELD_COUNT] : 0;

      outState.p[0] = b[OFF_PX];
      outState.p[1] = b[OFF_PY];
      outState.p[2] = b[OFF_PZ];
      outState.q[0] = b[OFF_QX];
      outState.q[1] = b[OFF_QY];
      outState.q[2] = b[OFF_QZ];
      outState.q[3] = b[OFF_QW];
      if (b[OFF_HAS_V] === 1) {
        const v = (outState.v ??= [0, 0, 0]);
        v[0] = b[OFF_VX_W];
        v[1] = b[OFF_VY_W];
        v[2] = b[OFF_VZ_W];
      } else {
        outState.v = null;
      }
      outState.sMeters = b[OFF_S_METERS];
      outState.lapTimeMs = b[OFF_LAP_TIME_MS];
      outState.lateralOffsetM = b[OFF_LATERAL_OFFSET_M];
      outState.vxMs = b[OFF_VX_MS];
      outState.vyMs = b[OFF_VY_MS];
      outState.yawRateRadS = b[OFF_YAW_RATE];
      outState.steerAngleNorm = b[OFF_STEER_NORM];
      outState.pitchRad = b[OFF_PITCH];
      outState.rollRad = b[OFF_ROLL];
      outState.rideHeightOffsetM = b[OFF_RIDE_HEIGHT];
      outState.wheelRotationRad = b[OFF_WHEEL_ROT];
      outState.ersEnergyJ = b[OFF_ERS_J];
      outState.activeAeroMode = (b[OFF_AERO_MODE] === 1 ? "X_MODE" : "Z_MODE") as ActiveAeroMode;
      outState.steerSource = STEER_SOURCES[b[OFF_STEER_SOURCE]] ?? null;

      for (let i = 0; i < 4; i++) {
        const wh = outState.wheels[i];
        const o = OFF_WHEELS + i * WHEEL_STRIDE;
        wh.x = b[o];
        wh.y = b[o + 1];
        wh.z = b[o + 2];
        wh.zRoad = b[o + 3];
        wh.fzN = b[o + 4];
        wh.combinedSlipNorm = b[o + 5];
        wh.slideSpeedMs = b[o + 6];
        wh.lockShare = b[o + 7];
        wh.surfaceType = SURFACE_TYPES[b[o + 8]] ?? "asphalt";
        const sk = b[o + 9];
        wh.surfaceKind = sk < 0 ? undefined : SURFACE_KINDS[sk];
        wh.spinVel = b[o + 10];
      }

      if (b[OFF_HAS_TYRES] === 1) {
        const tyres = (outState.tyres ??= [blankTyre(), blankTyre(), blankTyre(), blankTyre()]);
        for (let i = 0; i < 4; i++) {
          const t = tyres[i];
          const o = OFF_TYRES + i * TYRE_STRIDE;
          t.loadedRadiusM = b[o];
          t.verticalDeflectionM = b[o + 1];
          t.lateralForceN = b[o + 2];
          t.camberRad = b[o + 3];
          const flags = b[o + 9] | 0;
          t.onRoad = (flags & TYRE_FLAG_ON_ROAD) !== 0;
          t.carcassDeflectionXM = (flags & TYRE_FLAG_CARCASS_X) !== 0 ? b[o + 4] : undefined;
          t.carcassDeflectionYM = (flags & TYRE_FLAG_CARCASS_Y) !== 0 ? b[o + 5] : undefined;
          if ((flags & TYRE_FLAG_CONTACT) !== 0) {
            if (t.contactInCar) {
              t.contactInCar.x = b[o + 6];
              t.contactInCar.y = b[o + 7];
              t.contactInCar.z = b[o + 8];
            } else {
              t.contactInCar = { x: b[o + 6], y: b[o + 7], z: b[o + 8] };
            }
          } else {
            t.contactInCar = undefined;
          }
          if ((flags & TYRE_FLAG_HUB) !== 0) {
            if (t.hubInCar) {
              t.hubInCar.x = b[o + 10];
              t.hubInCar.y = b[o + 11];
              t.hubInCar.z = b[o + 12];
            } else {
              t.hubInCar = { x: b[o + 10], y: b[o + 11], z: b[o + 12] };
            }
          } else {
            t.hubInCar = undefined;
          }
          t.hubRateInCarMs = (flags & TYRE_FLAG_HUB_RATE) !== 0 ? b[o + 13] : undefined;
          t.spinRad = (flags & TYRE_FLAG_SPIN) !== 0 ? b[o + 14] : undefined;
          t.spinVelRadS = (flags & TYRE_FLAG_SPIN_VEL) !== 0 ? b[o + 15] : undefined;
        }
      } else {
        outState.tyres = null;
      }

      if (b[OFF_HAS_LAP_TELEM] === 1) {
        outMeta.hasLapTelemetry = true;
        outMeta.lapCount = b[OFF_LAP_COUNT];
        outMeta.currentLapMs = b[OFF_CURRENT_LAP_MS];
        const lastMs = b[OFF_LAST_LAP_MS];
        const bestMs = b[OFF_BEST_LAP_MS];
        outMeta.lastLapMs = lastMs >= 0 ? lastMs : null;
        outMeta.bestLapMs = bestMs >= 0 ? bestMs : null;
        const lf = b[OFF_LAP_FLAGS] | 0;
        outMeta.lapInvalid = (lf & LAP_FLAG_HAS_INVALID) !== 0 ? (lf & LAP_FLAG_INVALID) !== 0 : undefined;
        outMeta.lastLapValid = (lf & LAP_FLAG_HAS_LAST_LAP_VALID) !== 0 ? (lf & LAP_FLAG_LAST_LAP_VALID) !== 0 : undefined;
        outMeta.offTrack = (lf & LAP_FLAG_OFF_TRACK) !== 0;
        outMeta.pitLane = (lf & LAP_FLAG_PIT_LANE) !== 0;
        outMeta.outLap = (lf & LAP_FLAG_HAS_OUT_LAP) !== 0 ? (lf & LAP_FLAG_OUT_LAP) !== 0 : undefined;
        if ((lf & LAP_FLAG_HAS_RECORDER) !== 0) {
          outMeta.hasRecorderTelemetry = true;
          outMeta.trackDistanceM = b[OFF_TRACK_DIST_M];
          outMeta.speedKmh = b[OFF_SPEED_KMH];
          outMeta.sectorTimesMs[0] = b[OFF_SECTOR_0_MS];
          outMeta.sectorTimesMs[1] = b[OFF_SECTOR_1_MS];
          outMeta.sectorTimesMs[2] = b[OFF_SECTOR_2_MS];
          outMeta.throttle = b[OFF_THROTTLE];
          outMeta.brake = b[OFF_BRAKE];
          outMeta.steering = b[OFF_STEERING];
          outMeta.gear = b[OFF_GEAR];
        } else {
          outMeta.hasRecorderTelemetry = false;
        }
      } else {
        outMeta.hasLapTelemetry = false;
        outMeta.hasRecorderTelemetry = false;
      }

      const seq2 = Atomics.load(w, SHARED_STATE_SEQ);
      if (seq1 === seq2) {
        outMeta.seq = seq1;
        return true;
      }
    }
    return false;
  }

  /** Seqlock read of only the latest `ffbMeter` (for the HUD meter without unpacking the whole `CarState`) */
  readFfbMeter(out?: WorkerFfbMeter): WorkerFfbMeter | null {
    const w = this.words;
    const b = this.stateBuf;
    for (let attempt = 0; attempt < SEQLOCK_MAX_ATTEMPTS; attempt++) {
      const seq1 = Atomics.load(w, SHARED_STATE_SEQ);
      if (seq1 === 0 || (seq1 & 1) !== 0) continue;
      if (b[OFF_HAS_METER] !== 1) {
        if (Atomics.load(w, SHARED_STATE_SEQ) === seq1) return null;
        continue;
      }
      const force = b[OFF_METER_FORCE];
      const shaped = b[OFF_METER_SHAPED];
      const downforceMult = b[OFF_METER_DF_MULT];
      const collisionGuard = b[OFF_METER_GUARD];
      if (Atomics.load(w, SHARED_STATE_SEQ) === seq1) {
        if (out) {
          out.force = force;
          out.shaped = shaped;
          out.downforceMult = downforceMult;
          out.collisionGuard = collisionGuard;
          return out;
        }
        return { force, shaped, downforceMult, collisionGuard };
      }
    }
    return null;
  }

  /**
   * Worker side (producer): pushes 500 Hz FFB torque samples into the wait-free SPSC ring buffer with zero allocation.
   * Never overwrites unread samples; returns the number of samples written (if the ring is full, excess samples are
   * dropped and the newest slice that fits from this batch is written).
   */
  pushFfbSamples(samples: readonly number[]): number {
    const n = samples.length;
    if (n === 0) return 0;
    const w = Atomics.load(this.words, SHARED_FFB_WRITE_IDX);
    const r = Atomics.load(this.words, SHARED_FFB_READ_IDX);
    const used = (w - r) | 0;
    const free = FFB_RING_SIZE - (used > 0 ? used : 0);
    if (free <= 0) return 0;
    const take = n <= free ? n : free;
    const start = n - take;
    const ring = this.ffbRing;
    for (let i = 0; i < take; i++) {
      ring[(w + i) & FFB_RING_MASK] = samples[start + i];
    }
    Atomics.store(this.words, SHARED_FFB_WRITE_IDX, (w + take) | 0);
    return take;
  }

  /** Main thread side (consumer): drains all buffered FFB samples in exact FIFO order into `out`; returns count read */
  drainFfbSamples(out: number[]): number {
    const r = Atomics.load(this.words, SHARED_FFB_READ_IDX);
    const w = Atomics.load(this.words, SHARED_FFB_WRITE_IDX);
    const avail = (w - r) | 0;
    if (avail <= 0) return 0;
    const count = avail > FFB_RING_SIZE ? FFB_RING_SIZE : avail;
    const ring = this.ffbRing;
    for (let i = 0; i < count; i++) {
      out.push(ring[(r + i) & FFB_RING_MASK]);
    }
    Atomics.store(this.words, SHARED_FFB_READ_IDX, (r + count) | 0);
    return count;
  }

  /** Main thread side (consumer): discards all currently buffered FFB samples without allocating */
  discardFfbSamples(): void {
    const w = Atomics.load(this.words, SHARED_FFB_WRITE_IDX);
    Atomics.store(this.words, SHARED_FFB_READ_IDX, w);
  }

  /** Current unread FFB sample count in the SPSC ring */
  ffbBufferedCount(): number {
    const w = Atomics.load(this.words, SHARED_FFB_WRITE_IDX);
    const r = Atomics.load(this.words, SHARED_FFB_READ_IDX);
    const avail = (w - r) | 0;
    return avail > 0 ? Math.min(avail, FFB_RING_SIZE) : 0;
  }

  /**
   * Zero-copy `Float64Array` view over double-buffer `slot` (0 or 1) sized to `carCount * FIELD_POSE_STRIDE`.
   * Cached per slot so steady-state AI races allocate zero typed-array headers.
   */
  fieldSlotView(slot: number, carCount: number): Float64Array {
    const s = slot === 1 ? 1 : 0;
    const clamped = Math.max(0, Math.min(MAX_SAB_AI_CARS, carCount));
    if (this.cachedFieldViews[s] !== null && this.cachedFieldCounts[s] === clamped) {
      return this.cachedFieldViews[s]!;
    }
    const start = s * FIELD_SLOT_FLOATS;
    const view = this.fieldBuf.subarray(start, start + clamped * FIELD_POSE_STRIDE);
    this.cachedFieldViews[s] = view;
    this.cachedFieldCounts[s] = clamped;
    return view;
  }

  /** Current field seqlock counter (odd while worker packs poses, even when published) */
  fieldSeq(): number {
    return Atomics.load(this.words, SHARED_FIELD_SEQ);
  }

  /**
   * Worker side: packs AI field poses into the inactive double-buffer slot under a seqlock (`SHARED_FIELD_SEQ` odd
   * while packing, even when committed) and flips the atomic slot index.
   * Returns the published slot index (0 or 1), or `-1` if `slots.length > MAX_SAB_AI_CARS` (caller falls back to Transferable).
   */
  writeFieldPoses(slots: readonly FieldSlot[]): number {
    if (slots.length > MAX_SAB_AI_CARS) return -1;
    const cur = Atomics.load(this.words, SHARED_FIELD_SLOT);
    const nextSlot = cur === 0 ? 1 : 0;
    // Mark write in progress (odd): any page reader checking expectedSeq sees seq - expectedSeq >= 3 once this slot is reused
    Atomics.add(this.words, SHARED_FIELD_SEQ, 1);
    const target = this.fieldSlotView(nextSlot, slots.length);
    packFieldPoses(slots, target);
    Atomics.store(this.words, SHARED_FIELD_COUNT, slots.length);
    Atomics.store(this.words, SHARED_FIELD_SLOT, nextSlot);
    // Commit write (even)
    Atomics.add(this.words, SHARED_FIELD_SEQ, 1);
    return nextSlot;
  }

  /**
   * Main thread side: copies `expectedSlot` into reusable scratch `out` if and only if the worker has not yet started
   * overwriting that slot (`seq - expectedSeq < 3` both before and after copying). Prevents torn or timestamp-mismatched
   * poses when a queued `sabState` event is processed after a main-thread stall.
   */
  readFieldPosesChecked(expectedSlot: number, expectedSeq: number, count: number, out: Float64Array): boolean {
    if ((expectedSlot !== 0 && expectedSlot !== 1) || expectedSeq <= 0 || (expectedSeq & 1) !== 0) return false;
    const need = count * FIELD_POSE_STRIDE;
    if (out.length < need) return false;
    const seq1 = Atomics.load(this.words, SHARED_FIELD_SEQ);
    if (seq1 < expectedSeq || seq1 - expectedSeq >= 3) return false;
    out.set(this.fieldSlotView(expectedSlot, count), 0);
    const seq2 = Atomics.load(this.words, SHARED_FIELD_SEQ);
    return seq2 >= expectedSeq && seq2 - expectedSeq < 3;
  }

  /** Main thread side: reads the latest published AI field slot view without copying, or null before the first write */
  readLatestField(): { seq: number; slot: number; count: number; poses: Float64Array } | null {
    const seq = Atomics.load(this.words, SHARED_FIELD_SEQ);
    if (seq === 0) return null;
    const slot = Atomics.load(this.words, SHARED_FIELD_SLOT);
    if (slot !== 0 && slot !== 1) return null;
    const count = Atomics.load(this.words, SHARED_FIELD_COUNT);
    return { seq, slot, count, poses: this.fieldSlotView(slot, count) };
  }
}

/** Whether this context can share memory with a worker (`crossOriginIsolated`, and SharedArrayBuffer there) */
export function canShareMemory(): boolean {
  const g = globalThis as { crossOriginIsolated?: boolean; SharedArrayBuffer?: unknown };
  return g.crossOriginIsolated === true && typeof g.SharedArrayBuffer === "function";
}

/**
 * Creates a full `SharedSimMemory` buffer, or null where memory cannot be shared.
 * `anyway`: wherever `SharedArrayBuffer` exists (headless Node checks have it without `crossOriginIsolated`).
 */
export function createSharedSimMemory(anyway = false): SharedSimMemory | null {
  if (anyway ? typeof SharedArrayBuffer !== "function" : !canShareMemory()) return null;
  const sab = new SharedArrayBuffer(SHARED_SIM_BYTES);
  const mem = new SharedSimMemory(sab);
  Atomics.store(mem.words, SHARED_FIELD_SLOT, -1);
  return mem;
}

/** Attaches a `SharedSimMemory` view to an existing `SharedArrayBuffer` (or returns null if incompatible/too small) */
export function attachSharedSimMemory(buffer: ArrayBufferLike): SharedSimMemory | null {
  if (typeof SharedArrayBuffer !== "function" || !(buffer instanceof SharedArrayBuffer)) return null;
  if (buffer.byteLength < SHARED_SIM_BYTES) return null;
  return new SharedSimMemory(buffer);
}

/**
 * A new shared buffer's control words (`Int32Array` at offset 0), or null where memory cannot be shared.
 * Backwards-compatible entry point backed by a full `SharedSimMemory` buffer.
 */
export function createSharedWords(anyway = false): Int32Array | null {
  return createSharedSimMemory(anyway)?.words ?? null;
}

/** After the page posts the worker a message: a worker waiting for its timer wakes to handle it */
export function wakeWorker(words: Int32Array): void {
  Atomics.add(words, SHARED_WAKE, 1);
  Atomics.notify(words, SHARED_WAKE);
}
