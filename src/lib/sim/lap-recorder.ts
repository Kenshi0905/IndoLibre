/**
 * Records the player's laps while driving: samples the car at a fixed rate, produces the lap
 * summary (deltas, sector and corner bests) and plays recorded laps back as ghosts.
 * Also validates untrusted recordings (imported files, downloads) before they are used.
 */
import { foldVehicleModelId, isVehicleModelId, type AssistPreset, type CarTelemetry, type TireCompound, type VehicleModelId } from "@/types/f1";
import { ASSIST_PRESETS, isLapModCarId, LAP_SAMPLE_STRIDE, lapPhysicsVersion, parseLapConditions, type LapInput } from "./lap-types";
import { parseSharedSetup } from "./setup-share";
import { SIM_REALISM_LEVELS, type SimRealism } from "./sim-realism";
import type { CornerStat, LapConditions, LapRecording, LapSample, LapSummaryData } from "./lap-types";

export interface LapRecorderTurn {
  number: number;
  name: string;
  /** Distance from the start/finish line along the lap (m) */
  sApprox: number;
}

export interface LapRecorderInput {
  telemetry: Pick<
    CarTelemetry,
    "lapCount" | "currentLapTimeMs" | "lastLapTimeMs" | "trackDistanceM" | "speedKmh" | "throttle" | "brake" | "steering" | "gear" | "offTrack" | "sectorTimesMs" | "lapInvalid" | "lastLapValid" | "runId"
  >;
  position: { x: number; y: number; z: number };
  quaternion: { x: number; y: number; z: number; w: number };
  /**
   * What the car is driven with right now (`lapConditionsNow`); the lap keeps the most-aided preset, the least
   * realistic level, any wet surface seen and whether the autopilot ever drove
   */
  conditions?: LapConditions & { autopilot: boolean };
  /** What is driving the car this frame; null (or absent) while nothing is pressed. The lap keeps the one used most */
  input?: LapInput | null;
  /**
   * The car's hard barrier hits so far (its `wallHardHits` channel, wall-hit.ts; a placement zeroes it): a rise during a
   * lap marks it `wallHit`, kept off the online boards. Absent: hits are not judged (a car that reports none)
   */
  wallHardHits?: number;
}

export interface CompletedLap {
  recording: LapRecording;
  summary: LapSummaryData;
}

export interface LapRecorderOptions {
  trackLengthM: number;
  /** Fingerprint of the circuit geometry (`trackGeometryKey`), kept with each lap so its ghost fits later versions */
  trackGeometry?: string;
  turns: LapRecorderTurn[];
  trackId: string;
  vehicle: VehicleModelId;
  /** Shown on the leaderboard (up to 16 characters, see cleanDriverName) */
  driverName: string;
  /** Three letters A-Z */
  driverCode: string;
  sampleHz?: number;
  personalBestMs?: number | null;
  /**
   * The mod package's car driven, if any: its laps are marked `mod`, stay off the boards (a mod circuit's id says so
   * itself) and name it (`LapRecording.modCar`). Each mod car is a car of its own for the session's bests and the saved
   * ones, though it shares its vehicle model's id
   */
  modCar?: string | null;
}

export interface QuatLike {
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

const DEFAULT_SAMPLE_HZ = 20;
/** A lap must start within this time of the recorder being armed (ms) */
const START_GRACE_MS = 250;
/** Corner windows reach at most this far either side of the apex (m) */
const CORNER_HALF_WINDOW_M = 150;
const MIN_LAP_MS = 20_000;
const MAX_LAP_MS = 900_000;
/** Values in a lap's samples: the leaderboard's 20 000-sample cap (MAX_SAMPLES in the Worker); 900 s at 20 Hz fits */
const MAX_NUMBERS = 20_000 * LAP_SAMPLE_STRIDE;
const DRIVER_CODE_RE = /^[A-Z]{3}$/;
/** The leaderboard's teleport check: consecutive samples (≥ 20 ms apart) may not imply more than this */
const MAX_IMPLIED_KMH = 420;

/**
 * The lap's damage so far (`LapConditions.damage`) with this moment's folded in: on only while on at every moment it was
 * known; a moment it is not known (`now` undefined) leaves it as it was. `started`: an earlier moment of the lap was seen
 */
function damageFold(sofar: boolean | undefined, now: boolean | undefined, started: boolean): { damage?: boolean } {
  if (now === undefined) return sofar === undefined ? {} : { damage: sofar };
  if (!started || sofar === undefined) return { damage: now };
  return { damage: sofar && now };
}

/** Rounds to `dp` decimals; non-finite input becomes 0 so stored samples are always finite */
function round(v: number, dp: number): number {
  if (!Number.isFinite(v)) return 0;
  const k = 10 ** dp;
  return Math.round(v * k) / k;
}

/** Driver names: no control characters or angle brackets, at most 16 characters */
function cleanDriverName(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f<>]/g, "").trim().slice(0, 16);
}

/** Shortest distance between two points on the closed lap (m) */
function lapDistance(a: number, b: number, lengthM: number): number {
  const d = (((a - b) % lengthM) + lengthM) % lengthM;
  return Math.min(d, lengthM - d);
}

/** Normalised lerp of two quaternions, taking the short way round */
export function nlerpQuat(a: QuatLike, b: QuatLike, f: number): QuatLike {
  let bx = b.qx;
  let by = b.qy;
  let bz = b.qz;
  let bw = b.qw;
  if (a.qx * bx + a.qy * by + a.qz * bz + a.qw * bw < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  const x = a.qx + (bx - a.qx) * f;
  const y = a.qy + (by - a.qy) * f;
  const z = a.qz + (bz - a.qz) * f;
  const w = a.qw + (bw - a.qw) * f;
  const len = Math.hypot(x, y, z, w);
  if (!(len > 1e-12)) return { qx: a.qx, qy: a.qy, qz: a.qz, qw: a.qw };
  return { qx: x / len, qy: y / len, qz: z / len, qw: w / len };
}

/** One stored sample row, in LAP_SAMPLE_FIELDS order */
function sampleRow(input: LapRecorderInput, tS: number): number[] {
  const t = input.telemetry;
  const p = input.position;
  const q = input.quaternion;
  return [
    round(tS, 3),
    round(t.trackDistanceM, 1),
    round(p.x, 2),
    round(p.y, 2),
    round(p.z, 2),
    round(q.x, 4),
    round(q.y, 4),
    round(q.z, 4),
    round(q.w, 4),
    round(t.speedKmh, 1),
    round(t.throttle, 2),
    round(t.brake, 2),
    round(t.steering, 3),
    round(t.gear, 0),
  ];
}

interface CornerWindow {
  turn: LapRecorderTurn;
  halfM: number;
}

export class LapRecorder {
  private readonly trackLengthM: number;
  private readonly trackGeometry: string | undefined;
  private readonly trackId: string;
  private readonly sampleHz: number;
  private readonly period: number;
  /** Turns in track order, with the half-width of each corner window */
  private readonly corners: CornerWindow[];
  private vehicle: VehicleModelId;
  /** The mod package's car driven, or null */
  private modCar: string | null;
  /** The revision this car's laps on this circuit are ranked under, read once when the car is set */
  private physicsVersion: number;
  private driverName: string;
  private driverCode: string;
  private pb: number | null;
  /** Session bests from valid laps: sectors, and the best minimum speed per corner */
  private sessionSectorBest: [number | null, number | null, number | null] = [null, null, null];
  private sessionCornerBest: (number | null)[];
  private lastLapCount: number | null = null;
  /** The run the last update belonged to (`CarTelemetry.runId`, absent = 0); null before the first */
  private lastRunId: number | null = null;
  private lastLapTimeSeen: number | null = null;
  private lastLapClockMs = 0;
  /** True while the lap in progress was armed at its start */
  private recording = false;
  private valid = true;
  private lastSampleT = -Infinity;
  private rows: number[][] = [];
  /** Conditions over the lap in progress (null until reported) */
  private lapConditions: LapConditions | null = null;
  /** The autopilot drove at some point of the lap in progress */
  private autopilotUsed = false;
  /** The car hit a barrier hard during the lap in progress, and its hard-hit count last seen */
  private wallHit = false;
  private seenWallHardHits: number | null = null;
  /** Frames of the lap in progress driven with each input */
  private inputFrames = new Map<LapInput, number>();

  constructor(opts: LapRecorderOptions) {
    this.trackLengthM = opts.trackLengthM;
    this.trackGeometry = opts.trackGeometry;
    this.trackId = opts.trackId;
    this.sampleHz = opts.sampleHz ?? DEFAULT_SAMPLE_HZ;
    this.period = 1 / this.sampleHz;
    this.vehicle = opts.vehicle;
    this.modCar = opts.modCar ?? null;
    this.physicsVersion = lapPhysicsVersion(opts.vehicle, opts.trackId);
    this.driverName = cleanDriverName(opts.driverName);
    this.driverCode = opts.driverCode;
    this.pb = opts.personalBestMs ?? null;

    const sorted = [...opts.turns].sort((a, b) => a.sApprox - b.sApprox);
    const n = sorted.length;
    this.corners = sorted.map((turn, k) => {
      if (n < 2) return { turn, halfM: Math.min(CORNER_HALF_WINDOW_M, opts.trackLengthM / 2) };
      const prev = sorted[(k - 1 + n) % n];
      const next = sorted[(k + 1) % n];
      const nearest = Math.min(
        lapDistance(turn.sApprox, prev.sApprox, opts.trackLengthM),
        lapDistance(turn.sApprox, next.sApprox, opts.trackLengthM)
      );
      return { turn, halfM: Math.min(CORNER_HALF_WINDOW_M, nearest / 2) };
    });
    this.sessionCornerBest = this.corners.map(() => null);
  }

  /** Change car / driver / known personal best (a car change also clears session bests) */
  setContext(ctx: Partial<Pick<LapRecorderOptions, "vehicle" | "driverName" | "driverCode" | "personalBestMs" | "modCar">>): void {
    const newVehicle = ctx.vehicle !== undefined && ctx.vehicle !== this.vehicle;
    const newModCar = ctx.modCar !== undefined && ctx.modCar !== this.modCar;
    if (ctx.vehicle !== undefined && newVehicle) {
      this.vehicle = ctx.vehicle;
      this.physicsVersion = lapPhysicsVersion(ctx.vehicle, this.trackId);
    }
    if (ctx.modCar !== undefined) this.modCar = ctx.modCar;
    if (newVehicle || newModCar) {
      this.sessionSectorBest = [null, null, null];
      this.sessionCornerBest = this.corners.map(() => null);
    }
    if (ctx.driverName !== undefined) this.driverName = cleanDriverName(ctx.driverName);
    if (ctx.driverCode !== undefined) this.driverCode = ctx.driverCode;
    if (ctx.personalBestMs !== undefined) this.pb = ctx.personalBestMs;
  }

  /** Discard the lap in progress (restart, teleport): the next lap only counts once the line is crossed */
  reset(): void {
    this.lastLapCount = null;
    this.lastLapTimeSeen = null;
    this.abandon();
  }

  /** Marks the lap in progress invalid (just like an off-track cut): it still finishes, never counts as PB or ranks */
  invalidateCurrentLap(): void {
    this.valid = false;
  }

  /** Call every frame while driving; returns the lap once one is completed, else null */
  update(input: LapRecorderInput): CompletedLap | null {
    const t = input.telemetry;
    // A new run (restart, teleport, new session) since the last update: whatever the lap counter did in
    // between, it is not a line crossing. The recorder may not have been updated for a while (a race in between)
    const runId = t.runId ?? 0;
    if (this.lastRunId !== null && runId !== this.lastRunId) this.reset();
    this.lastRunId = runId;
    // A hard hit since the last update belongs to the lap in progress, the one closing on this update too (a placement
    // drops the count: no hit)
    const hits = input.wallHardHits;
    if (hits !== undefined && this.seenWallHardHits !== null && hits > this.seenWallHardHits && this.recording) this.wallHit = true;
    this.seenWallHardHits = hits ?? null;
    const prevCount = this.lastLapCount;
    const prevLapTimeMs = this.lastLapTimeSeen;
    const prevClockMs = this.lastLapClockMs;
    this.lastLapCount = t.lapCount;
    this.lastLapTimeSeen = t.lastLapTimeMs;
    this.lastLapClockMs = t.currentLapTimeMs;

    // First update since construction or reset: the lap is armed only if it is near its start
    if (prevCount === null) {
      if (t.currentLapTimeMs < START_GRACE_MS) this.beginLap();
      this.collect(input);
      return null;
    }

    const step = t.lapCount - prevCount;
    if (step < 0 || step > 1) {
      // Count went backwards or jumped: treat as a reset and re-arm on the next crossing
      this.abandon();
      return null;
    }
    if (step === 0) {
      // The clock restarted without a lap: the first crossing after a (re)start ends the out-lap and starts timing
      if (t.currentLapTimeMs < prevClockMs) {
        if (t.currentLapTimeMs < START_GRACE_MS) this.beginLap();
        else this.abandon();
      }
      this.collect(input);
      return null;
    }

    // Line crossed: close the lap in progress, then start the next one armed
    let completed: CompletedLap | null = null;
    const lapMs = t.lastLapTimeMs;
    // The physics leaves lastLapTimeMs alone for a lap it does not time (too short to be real), so an unchanged value
    // usually means a stale one. A lap timed to the same millisecond as the previous is still new, though: the lap
    // clock read just before the line then agrees with it
    const fresh = lapMs !== prevLapTimeMs || (lapMs !== null && Math.abs(lapMs - prevClockMs) < 250);
    if (this.recording && lapMs !== null && Number.isFinite(lapMs) && lapMs > 0 && fresh) {
      completed = this.finishLap(input, lapMs, prevCount);
    }
    this.beginLap();
    this.collect(input);
    return completed;
  }

  get personalBestMs(): number | null {
    return this.pb;
  }

  private beginLap(): void {
    this.recording = true;
    this.valid = true;
    this.lastSampleT = -Infinity;
    this.rows = [];
    this.lapConditions = null;
    this.autopilotUsed = false;
    this.wallHit = false;
    this.inputFrames.clear();
  }

  private abandon(): void {
    this.recording = false;
    this.valid = true;
    this.lastSampleT = -Infinity;
    this.rows = [];
    this.lapConditions = null;
    this.autopilotUsed = false;
    this.wallHit = false;
    this.inputFrames.clear();
  }

  /** Folds this moment's assists, realism, tyre and surface into the lap's conditions */
  private noteConditions(input: LapRecorderInput): void {
    const c = input.conditions;
    if (!c) return;
    const prev = this.lapConditions;
    const aid = (a: AssistPreset) => ASSIST_PRESETS.indexOf(a);
    const real = (r: SimRealism) => SIM_REALISM_LEVELS.indexOf(r);
    if (c.autopilot) this.autopilotUsed = true;
    this.lapConditions = {
      assists: prev && aid(prev.assists) > aid(c.assists) ? prev.assists : c.assists,
      compound: c.compound,
      surface: c.surface === "wet" || prev?.surface === "wet" ? "wet" : "dry",
      realism: prev && real(prev.realism) < real(c.realism) ? prev.realism : c.realism,
      physicsVersion: this.physicsVersion,
      // Only a lap that ran the fixed setup from its first moment to its last
      ...(c.fixedSetup === true && (!prev || prev.fixedSetup === true) ? { fixedSetup: true as const } : {}),
      // Damage on only for a lap it was on from its first moment to its last; a moment it is not known leaves it as it was
      ...damageFold(prev?.damage, c.damage, prev !== null),
    };
  }

  /** The input that drove the most frames of the lap in progress; null when none was seen */
  private mostUsedInput(): LapInput | null {
    let best: LapInput | null = null;
    let most = 0;
    for (const [kind, frames] of this.inputFrames) {
      if (frames > most) {
        best = kind;
        most = frames;
      }
    }
    return best;
  }

  /** Adds this update to the lap in progress: validity and a sample when one is due */
  private collect(input: LapRecorderInput): void {
    if (!this.recording) return;
    this.noteConditions(input);
    if (input.input) this.inputFrames.set(input.input, (this.inputFrames.get(input.input) ?? 0) + 1);
    // The physics' own verdict when it judges track limits, else any moment off the track
    if (input.telemetry.lapInvalid ?? input.telemetry.offTrack) this.valid = false;
    const tS = input.telemetry.currentLapTimeMs / 1000;
    if (!Number.isFinite(tS)) return;
    if (tS >= this.lastSampleT + this.period - 1e-9) {
      this.rows.push(sampleRow(input, tS));
      this.lastSampleT = tS;
    }
  }

  private finishLap(input: LapRecorderInput, lapMsRaw: number, lapNumber: number): CompletedLap | null {
    const lapMs = Math.round(lapMsRaw);
    if (lapMs < MIN_LAP_MS || lapMs > MAX_LAP_MS) return null;
    const rawSectors = input.telemetry.sectorTimesMs;
    const sectors: [number, number, number] = [Math.round(rawSectors[0]), Math.round(rawSectors[1]), Math.round(rawSectors[2])];
    if (!sectors.every((v) => Number.isFinite(v) && v > 0)) return null;
    if (this.rows.length < 1) return null;
    this.noteConditions(input);

    // Closing sample at the time of the frame it is taken on: the line was crossed `currentLapTimeMs` before it, and the
    // position is the frame's. Stamped at the lap time, a car past the line seemed to cover a frame's distance in a
    // fraction of it (over 420 km/h, and the leaderboard refused the lap). Never before the last recorded sample
    const lastT = this.rows[this.rows.length - 1][0];
    const intoNextS = Math.max(0, input.telemetry.currentLapTimeMs) / 1000;
    const endT = round(Math.max(lapMs / 1000 + intoNextS, lastT), 3);
    this.rows.push(sampleRow(input, endT));
    const rows = this.rows;
    // The physics rules out a lap that ended while an excursion was still being judged
    const valid = this.valid && input.telemetry.lastLapValid !== false;
    // An autopilot lap is shown but never ranks: no best, no session bests
    const autopilot = this.autopilotUsed;
    const ranks = valid && !autopilot;

    // Personal best and delta, before this lap changes them
    const pbBefore = this.pb;
    const deltaToBestMs = pbBefore === null ? null : lapMs - pbBefore;
    const isPersonalBest = ranks && (pbBefore === null || lapMs < pbBefore);
    if (isPersonalBest) this.pb = lapMs;

    // Sector bests: the session best before this lap, then fold this lap in if valid
    const bestSectorTimesMs: [number | null, number | null, number | null] = [...this.sessionSectorBest];
    if (ranks) {
      for (let i = 0; i < 3; i++) {
        const best = this.sessionSectorBest[i];
        if (best === null || sectors[i] < best) this.sessionSectorBest[i] = sectors[i];
      }
    }
    const [b1, b2, b3] = this.sessionSectorBest;
    const theoreticalBestMs = b1 !== null && b2 !== null && b3 !== null ? b1 + b2 + b3 : null;

    // Lap-wide statistics
    let topSpeedKmh = 0;
    let fullThrottle = 0;
    let braking = 0;
    for (const row of rows) {
      topSpeedKmh = Math.max(topSpeedKmh, row[9]);
      if (row[10] > 0.98) fullThrottle++;
      if (row[11] > 0.05) braking++;
    }
    const n = rows.length;
    const lapS = lapMs / 1000;

    // Corners: lowest speed in each window, and the best of earlier valid laps
    const corners: CornerStat[] = [];
    this.corners.forEach((w, k) => {
      let minSpeed = Infinity;
      for (const row of rows) {
        if (lapDistance(row[1], w.turn.sApprox, this.trackLengthM) <= w.halfM) minSpeed = Math.min(minSpeed, row[9]);
      }
      if (!Number.isFinite(minSpeed)) return;
      const bestBefore = this.sessionCornerBest[k];
      corners.push({
        turnNumber: w.turn.number,
        name: w.turn.name,
        minSpeedKmh: minSpeed,
        bestMinSpeedKmh: bestBefore,
      });
      if (ranks && (bestBefore === null || minSpeed > bestBefore)) this.sessionCornerBest[k] = minSpeed;
    });

    const recording: LapRecording = {
      version: 1,
      trackId: this.trackId,
      vehicle: this.vehicle,
      driverName: this.driverName,
      driverCode: this.driverCode,
      lapTimeMs: lapMs,
      sectorTimesMs: sectors,
      recordedAt: Date.now(),
      sampleHz: this.sampleHz,
      data: rows.reduce<number[]>((acc, row) => {
        for (const v of row) acc.push(v);
        return acc;
      }, []),
    };
    if (this.modCar || this.trackId.startsWith("mod:")) recording.mod = true;
    // Its bests and ghost are this mod car's, not its vehicle model's (ghost-store.ts)
    if (isLapModCarId(this.modCar)) recording.modCar = this.modCar;
    if (this.wallHit) recording.wallHit = true;
    if (this.lapConditions) {
      recording.conditions = { ...this.lapConditions };
      const used = this.mostUsedInput();
      if (used) recording.conditions.input = used;
    }
    if (this.trackGeometry) {
      recording.trackGeometry = this.trackGeometry;
      recording.trackLengthM = this.trackLengthM;
    }

    const summary: LapSummaryData = {
      lapNumber,
      lapTimeMs: lapMs,
      valid,
      autopilot,
      ...(this.wallHit ? { wallHit: true } : {}),
      deltaToBestMs,
      isPersonalBest,
      sectorTimesMs: sectors,
      bestSectorTimesMs,
      theoreticalBestMs,
      topSpeedKmh,
      avgSpeedKmh: (this.trackLengthM / lapS) * 3.6,
      fullThrottlePct: (fullThrottle / n) * 100,
      brakingPct: (braking / n) * 100,
      corners,
    };

    return { recording, summary };
  }
}

/** A ghost's samples are re-timed against the median of this many seconds either side */
const RETIME_HALF_WINDOW_S = 0.5;
/** No sample is moved further in time than this (s): the drawn pose was carried forward by 50 ms at most */
const RETIME_MAX_S = 0.06;
/** Slower than this (m/s), a sample is left where it is */
const RETIME_MIN_SPEED_MS = 5;

/**
 * A recording's samples with each pose moved to its own lap time, for playing it back as a ghost. Laps driven in the
 * simulation worker before the recorder took the telemetry's own pose (`SimulatorCar.telemetryPose`) stamped each
 * sample with the lap time of one state and the pose drawn that frame, carried forward by up to 50 ms: positions sat
 * up to a metre off along the track (45 cm at the 95th percentile on the board's keyboard laps), and the ghost lurched
 * back and forth 20 times a second. Each sample's error in time is read from how far its distance along the path
 * strays from the distance its recorded speed covers (less the moving median of that difference, which takes out the
 * slow drift between the two and any jump), and the poses are re-sampled at the samples' own times. A lap recorded
 * cleanly moves by a millisecond or so. Returns new data; the recording is left as it is.
 */
export function steadyGhostData(recording: LapRecording): number[] {
  const d = recording.data;
  const S = LAP_SAMPLE_STRIDE;
  const out = d.slice();
  const n = Math.floor(d.length / S);
  if (n < 3) return out;
  // Distance along the recorded path, less the distance the recorded speeds cover (rows: t, s, x, y, z, q…, km/h)
  const strayM = new Float64Array(n);
  let pathM = 0;
  let speedM = 0;
  for (let i = 1; i < n; i++) {
    const a = (i - 1) * S;
    const b = i * S;
    pathM += Math.hypot(d[b + 2] - d[a + 2], d[b + 3] - d[a + 3], d[b + 4] - d[a + 4]);
    speedM += ((d[a + 9] + d[b + 9]) / 2 / 3.6) * (d[b] - d[a]);
    strayM[i] = pathM - speedM;
  }
  const half = Math.max(1, Math.round(RETIME_HALF_WINDOW_S * recording.sampleHz));
  const poseT = new Float64Array(n);
  const window: number[] = [];
  for (let i = 0; i < n; i++) {
    poseT[i] = d[i * S];
    const speedMs = d[i * S + 9] / 3.6;
    if (!(speedMs >= RETIME_MIN_SPEED_MS)) continue;
    // Keep the median window symmetric near the ends so a monotone speed-vs-path slope (e.g. sideslip) is not biased
    const span = Math.min(half, i, n - 1 - i);
    window.length = 0;
    for (let j = i - span; j <= i + span; j++) window.push(strayM[j]);
    window.sort((p, q) => p - q);
    const aheadS = (strayM[i] - window[window.length >> 1]) / speedMs;
    if (Math.abs(aheadS) <= RETIME_MAX_S) poseT[i] += aheadS;
  }
  for (let i = 1; i < n; i++) if (!(poseT[i] > poseT[i - 1])) poseT[i] = poseT[i - 1] + 1e-6;
  // Each sample's pose at its own time, between the poses either side of it
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = d[i * S];
    while (j < n - 2 && poseT[j + 1] < t) j++;
    const f = Math.min(1, Math.max(0, (t - poseT[j]) / (poseT[j + 1] - poseT[j])));
    const a = j * S;
    const b = a + S;
    const o = i * S;
    for (let k = 2; k <= 4; k++) out[o + k] = d[a + k] + (d[b + k] - d[a + k]) * f;
    const q = nlerpQuat({ qx: d[a + 5], qy: d[a + 6], qz: d[a + 7], qw: d[a + 8] }, { qx: d[b + 5], qy: d[b + 6], qz: d[b + 7], qw: d[b + 8] }, f);
    out[o + 5] = q.qx;
    out[o + 6] = q.qy;
    out[o + 7] = q.qz;
    out[o + 8] = q.qw;
  }
  return out;
}

/** Plays a recorded lap back: interpolated samples at any time within the lap */
export class GhostPlayer {
  readonly recording: LapRecording;
  /** The recording with its poses at their own times (`steadyGhostData`): what is played */
  private readonly played: LapRecording;
  private readonly count: number;

  constructor(recording: LapRecording) {
    this.recording = recording;
    this.played = { ...recording, data: steadyGhostData(recording) };
    this.count = Math.floor(recording.data.length / LAP_SAMPLE_STRIDE);
  }

  get lapTimeS(): number {
    return this.recording.lapTimeMs / 1000;
  }

  /**
   * Interpolated sample at lap time tS (clamped to [0, lapTimeS]); null if the recording has < 2 samples, or
   * before its samples begin (a repaired lap whose first seconds were lost)
   */
  sampleAt(tS: number): LapSample | null {
    const n = this.count;
    if (n < 2 || Number.isNaN(tS)) return null;
    const tc = Math.min(Math.max(tS, 0), this.lapTimeS);
    const played = this.played;
    const timeAt = (i: number) => played.data[i * LAP_SAMPLE_STRIDE];
    if (tc < timeAt(0) - 0.25) return null;
    if (tc <= timeAt(0)) return lapSampleAt(played, 0);
    if (tc >= timeAt(n - 1)) return lapSampleAt(played, n - 1);

    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (timeAt(mid) <= tc) lo = mid;
      else hi = mid;
    }
    const a = lapSampleAt(played, lo);
    const b = lapSampleAt(played, hi);
    const span = b.t - a.t;
    const f = span > 0 ? (tc - a.t) / span : 0;
    const q = nlerpQuat(a, b, f);
    const lerp = (x: number, y: number) => x + (y - x) * f;
    return {
      t: lerp(a.t, b.t),
      s: lerp(a.s, b.s),
      x: lerp(a.x, b.x),
      y: lerp(a.y, b.y),
      z: lerp(a.z, b.z),
      qx: q.qx,
      qy: q.qy,
      qz: q.qz,
      qw: q.qw,
      speedKmh: lerp(a.speedKmh, b.speedKmh),
      throttle: lerp(a.throttle, b.throttle),
      brake: lerp(a.brake, b.brake),
      steer: lerp(a.steer, b.steer),
      gear: a.gear,
    };
  }
}

/** Unpacks sample i of a recording */
export function lapSampleAt(recording: LapRecording, i: number): LapSample {
  const d = recording.data;
  const o = i * LAP_SAMPLE_STRIDE;
  return {
    t: d[o],
    s: d[o + 1],
    x: d[o + 2],
    y: d[o + 3],
    z: d[o + 4],
    qx: d[o + 5],
    qy: d[o + 6],
    qz: d[o + 7],
    qw: d[o + 8],
    speedKmh: d[o + 9],
    throttle: d[o + 10],
    brake: d[o + 11],
    steer: d[o + 12],
    gear: d[o + 13],
  };
}

/**
 * Laps recorded before the out-lap fix start with the out-lap's samples (up to the line, timed from the
 * (re)start), then jump back to the start of the track once the lap clock passed the out-lap's length.
 * Returns how many leading rows are out-lap, 0 when the recording has no such jump in its first half.
 */
function outLapPrefixRows(data: number[]): number {
  const S = LAP_SAMPLE_STRIDE;
  const n = data.length / S;
  for (let i = 1; i <= n / 2; i++) {
    const o = i * S;
    const dt = data[o] - data[o - S];
    if (dt < 0.02) continue;
    const dist = Math.hypot(data[o + 2] - data[o - S + 2], data[o + 3] - data[o - S + 3], data[o + 4] - data[o - S + 4]);
    // Distance along the lap falling back by over a kilometre: the car went from before the line to well past it
    if ((dist / dt) * 3.6 > MAX_IMPLIED_KMH && data[o - S + 1] - data[o + 1] > 1000) return i;
  }
  return 0;
}

/** Strict validation of untrusted JSON (imported files, downloads): returns a clean copy or null */
export function validateLapRecording(raw: unknown): LapRecording | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

  if (r.version !== 1) return null;
  const { trackId, driverName, driverCode, lapTimeMs, recordedAt, sampleHz } = r;
  const vehicle = foldVehicleModelId(r.vehicle);
  if (typeof trackId !== "string" || trackId.length > 64) return null;
  if (!isVehicleModelId(vehicle)) return null;
  if (typeof driverName !== "string") return null;
  if (typeof driverCode !== "string") return null;
  const code = driverCode.toUpperCase();
  if (!DRIVER_CODE_RE.test(code)) return null;
  if (!finite(lapTimeMs) || lapTimeMs < MIN_LAP_MS || lapTimeMs > MAX_LAP_MS) return null;
  if (!finite(recordedAt)) return null;
  if (!finite(sampleHz) || sampleHz < 1 || sampleHz > 120) return null;

  const sectorsRaw: unknown[] = Array.isArray(r.sectorTimesMs) ? r.sectorTimesMs : [];
  if (sectorsRaw.length !== 3) return null;
  const sectors: number[] = [];
  for (const v of sectorsRaw) {
    if (!finite(v) || v <= 0) return null;
    sectors.push(v);
  }

  const src: unknown[] = Array.isArray(r.data) ? r.data : [];
  if (src.length === 0 || src.length > MAX_NUMBERS) return null;
  if (src.length % LAP_SAMPLE_STRIDE !== 0 || src.length / LAP_SAMPLE_STRIDE < 2) return null;
  const data: number[] = [];
  for (const v of src) {
    if (!finite(v)) return null;
    data.push(v);
  }

  for (let i = 1; i < data.length / LAP_SAMPLE_STRIDE; i++) {
    if (data[i * LAP_SAMPLE_STRIDE] < data[(i - 1) * LAP_SAMPLE_STRIDE]) return null;
  }
  data.splice(0, outLapPrefixRows(data) * LAP_SAMPLE_STRIDE);
  const samples = data.length / LAP_SAMPLE_STRIDE;
  if (samples < 2) return null;
  if (Math.abs(data[(samples - 1) * LAP_SAMPLE_STRIDE] - lapTimeMs / 1000) > 1.5) return null;

  // Conditions are optional (older laps lack them), but when present they must be well-formed
  const conditions = r.conditions === undefined ? null : parseLapConditions(r.conditions);
  if (r.conditions !== undefined && !conditions) return null;

  const [sector1, sector2, sector3] = sectors;
  const out: LapRecording = {
    version: 1,
    trackId,
    vehicle: vehicle as VehicleModelId,
    driverName: cleanDriverName(driverName),
    driverCode: code,
    lapTimeMs,
    sectorTimesMs: [sector1, sector2, sector3],
    recordedAt,
    sampleHz,
    data,
  };
  if (conditions) out.conditions = conditions;
  if (r.mod === true) out.mod = true;
  // The mod car it was driven in: a lap that names one is a mod lap whatever else it says, so it never reaches a board
  if (isLapModCarId(r.modCar)) {
    out.mod = true;
    out.modCar = r.modCar;
  }
  // A hard barrier hit keeps the lap off the boards wherever it goes (a saved best, an exported file)
  if (r.wallHit === true) out.wallHit = true;
  // The circuit version the lap was driven on (optional: older laps and downloaded ghosts lack it)
  if (typeof r.trackGeometry === "string" && /^[0-9a-f]{8}$/.test(r.trackGeometry)) out.trackGeometry = r.trackGeometry;
  if (finite(r.trackLengthM) && r.trackLengthM > 100 && r.trackLengthM < 100_000) out.trackLengthM = r.trackLengthM;
  // Optional car setup attached to the lap (silently dropped if corrupted on an older local save, preserved when valid)
  if (r.setup !== undefined) {
    const setup = parseSharedSetup(r.setup);
    if (setup && setup.vehicle === out.vehicle) out.setup = setup;
  }
  return out;
}
