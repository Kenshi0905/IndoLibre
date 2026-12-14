/**
 * Dynamic Track Surface Evolution & 3D OBB Car-to-Car Rigid-Body Collision Solver
 * (`src/lib/sim/track-evolution.ts`)
 *
 * Implements:
 * 1. `TrackEvolutionState`: Per-sector dynamic track evolution:
 *    - Racing-line rubber buildup (`racingLineRubber`) from tire shear work, increasing on-line grip.
 *    - Off-line rubber marble shedding (`offLineMarbles`) from tire wear in corners, reducing off-line
 *      grip and feeding `ac-tyre.ts` `stepDirtyLevel` marble pickup when driving off-line.
 *    - Local track surface temperature evolution.
 * 2. `resolveCarToCarObbCollision`: Full 2D/3D Oriented Bounding Box (OBB) Separating Axis Theorem (SAT)
 *    collision detector and rigid-body linear + angular impulse (r × J) solver.
 */

import { text as t } from '@/lib/text';
import { wetGrooveGripEffect } from './wet-tyres';

export const TRACK_EVOLUTION_SECTORS = 256;
/** Sector-area scale relative to the original 64-sector grid so per-lap rubber/marble rates stay resolution-invariant */
const SECTOR_DENSITY_SCALE = TRACK_EVOLUTION_SECTORS / 64;
/** Lateral lanes per sector, centred on the racing line at [-5.0, -2.5, 0.0, +2.5, +5.0] m */
export const TRACK_EVOLUTION_LANES = 5;
export const TRACK_EVOLUTION_LANE_SPACING_M = 2.5;
const CENTER_LANE = 2;
const LANE_GROOVE_WEIGHT: readonly number[] = [
  Math.exp(-(5.0 * 5.0) / (2 * 2.1 * 2.1)),
  Math.exp(-(2.5 * 2.5) / (2 * 2.1 * 2.1)),
  1,
  Math.exp(-(2.5 * 2.5) / (2 * 2.1 * 2.1)),
  Math.exp(-(5.0 * 5.0) / (2 * 2.1 * 2.1)),
];
const BASELINE_RUBBER = 0.65;

export type SurfaceGripPresetId = 'green' | 'light' | 'medium' | 'natural' | 'heavy' | 'saturated';

export const SURFACE_GRIP_PRESETS: readonly SurfaceGripPresetId[] = [
  'green',
  'light',
  'medium',
  'natural',
  'heavy',
  'saturated',
];

export const SURFACE_GRIP_PRESET_RUBBER: Record<SurfaceGripPresetId, number> = {
  green: 0.08,
  light: 0.30,
  medium: 0.50,
  natural: BASELINE_RUBBER,
  heavy: 0.80,
  saturated: 0.95,
};

export const SURFACE_GRIP_PRESET_LABELS: Record<SurfaceGripPresetId, { label: string; detail: string }> = {
  green: { get label() { return t('game.grip.green'); }, get detail() { return t('game.grip.greenDetail'); } },
  light: { get label() { return t('game.grip.light'); }, get detail() { return t('game.grip.lightDetail'); } },
  medium: { get label() { return t('game.grip.medium'); }, get detail() { return t('game.grip.mediumDetail'); } },
  natural: { get label() { return t('game.grip.natural'); }, get detail() { return t('game.grip.naturalDetail'); } },
  heavy: { get label() { return t('game.grip.heavy'); }, get detail() { return t('game.grip.heavyDetail'); } },
  saturated: { get label() { return t('game.grip.saturated'); }, get detail() { return t('game.grip.saturatedDetail'); } },
};

/** Time-scale multipliers for dynamic road evolution (0 = static) */
export const SURFACE_TIME_SCALES: readonly number[] = [0, 0.5, 1, 2, 5];

/** Damping of groove accumulation in areas with loose dust/marbles */
export const GROOVE_DUST_DAMPING = 0.25;

/** Base track surface temperature (°C): the cars' own default (F1Physics2026 / VehiclePhysics), so the field's samples
 * don't cool the track */
export const TRACK_EVOLUTION_BASE_C = 41;
/** Rubber laid per second by a car on the line, before the slip-energy part (the base rate of a 60 Hz caller) */
const RUBBER_BASE_RATE_PER_S = 9.0e-4;
/** Heavy rain rinses the line toward this rubber level with a ~20 min time constant */
const WASHED_RUBBER = 0.35;
const WASH_RATE_PER_S = 1 / 1200;

export interface TrackEvolutionSample {
  /** Surface grip multiplier from rubber buildup vs off-line marbles and wet groove inversion (0.82..1.03) */
  gripMultiplier: number;
  /** Off-line marble density at the queried lateral offset (0..1) */
  marbleLevel: number;
  /** Local rubber saturation on the racing line (0..1) */
  rubberLevel: number;
  /** Local track surface temperature (°C) */
  trackTempC: number;
  /** Optional alias for trackTempC (°C) */
  trackSurfaceTempC?: number;
  /** Signed wet-groove grip penalty on the polished racing line when wet (<= 0) */
  grooveWetPenalty?: number;
  /** Optional per-wheel grip multipliers in SimulatorWheel order [FR, FL, RR, RL] */
  wheelGripMultiplier?: [number, number, number, number];
  /** Optional per-wheel marble densities in SimulatorWheel order [FR, FL, RR, RL] */
  wheelMarbleLevel?: [number, number, number, number];
}

export const DEFAULT_TRACK_EVOLUTION_SAMPLE: TrackEvolutionSample = {
  gripMultiplier: 1,
  marbleLevel: 0,
  rubberLevel: BASELINE_RUBBER,
  trackTempC: TRACK_EVOLUTION_BASE_C,
  trackSurfaceTempC: TRACK_EVOLUTION_BASE_C,
  grooveWetPenalty: 0,
};

/** 4-channel per-sector surface state snapshot (groove, marbles, water depth, temperature delta) */
export interface SurfaceStateSnapshot {
  version: 1;
  sectors: number;
  groove: number[];
  marbles: number[];
  waterDepthMm: number[];
  tempDeltaC: number[];
  /** Optional lateral lane resolution and flattened [sector * lanes + lane] grids */
  lanes?: number;
  laneRubber?: number[];
  laneMarbles?: number[];
}

export class TrackEvolutionState {
  public readonly trackLengthM: number;
  /** Racing-line (centre lane) rubber per sector, mirrored from `laneRubber` */
  public readonly racingLineRubber = new Float64Array(TRACK_EVOLUTION_SECTORS);
  /** Outer off-line marble peak per sector, mirrored from `laneMarbles` */
  public readonly offLineMarbles = new Float64Array(TRACK_EVOLUTION_SECTORS);
  public readonly sectorTempDeltaC = new Float64Array(TRACK_EVOLUTION_SECTORS);
  /** Per-sector × per-lane rubber saturation grid (length = TRACK_EVOLUTION_SECTORS * TRACK_EVOLUTION_LANES) */
  public readonly laneRubber = new Float32Array(TRACK_EVOLUTION_SECTORS * TRACK_EVOLUTION_LANES);
  /** Per-sector × per-lane loose marble density grid (length = TRACK_EVOLUTION_SECTORS * TRACK_EVOLUTION_LANES) */
  public readonly laneMarbles = new Float32Array(TRACK_EVOLUTION_SECTORS * TRACK_EVOLUTION_LANES);
  public baseTrackTempC: number;
  /** Dynamic road evolution rate scale (1 = normal, 0 = static) */
  public timeScale = 1;
  /**
   * The time trial's road: fully rubbered in and held there (no marbles, no wash, no heating), whatever the session's
   * conditions say. A reset keeps it so until it is let go (`holdFullGrip(false)`).
   */
  private fullGripHeld = false;

  constructor(trackLengthM: number, baseTrackTempC = TRACK_EVOLUTION_BASE_C) {
    this.trackLengthM = Math.max(100, trackLengthM);
    this.baseTrackTempC = baseTrackTempC;
    this.reset();
  }

  public reset(initialRubber: number | SurfaceGripPresetId = BASELINE_RUBBER): void {
    const raw = this.fullGripHeld
      ? 1
      : typeof initialRubber === 'string'
        ? (SURFACE_GRIP_PRESET_RUBBER[initialRubber] ?? BASELINE_RUBBER)
        : initialRubber;
    const r = Math.min(1, Math.max(0, raw));
    this.racingLineRubber.fill(r);
    this.offLineMarbles.fill(0);
    this.sectorTempDeltaC.fill(0);
    this.laneMarbles.fill(0);
    for (let l = 0; l < TRACK_EVOLUTION_LANES; l++) {
      // Above baseline (rubbered-in presets & Time Trial), rubber concentrates in the groove and tapers off-line;
      // below baseline (green / light tracks), the entire track width starts equally un-rubbered.
      const laneR = r >= BASELINE_RUBBER ? BASELINE_RUBBER + (r - BASELINE_RUBBER) * LANE_GROOVE_WEIGHT[l] : r;
      for (let s = 0; s < TRACK_EVOLUTION_SECTORS; s++) {
        this.laneRubber[s * TRACK_EVOLUTION_LANES + l] = laneR;
      }
    }
  }

  /**
   * Holds the road at full grip (the time trial: fully rubbered, never green, the same on every lap), or lets it go;
   * let go, it keeps its rubber until the next reset and evolves from there
   */
  public holdFullGrip(on: boolean): void {
    this.fullGripHeld = on;
    if (on) this.reset();
  }

  /** The road is held at full grip (`holdFullGrip`) */
  public get fullGrip(): boolean {
    return this.fullGripHeld;
  }

  private sectorIndex(sMeters: number): number {
    const u = (((sMeters / this.trackLengthM) % 1) + 1) % 1;
    return Math.min(TRACK_EVOLUTION_SECTORS - 1, Math.floor(u * TRACK_EVOLUTION_SECTORS));
  }

  private depositAt(
    sMeters: number,
    lateralOffsetM: number,
    racingLineLatM: number,
    slipPowerW: number,
    dt: number,
    isSingleWheel: boolean
  ): void {
    // A non-finite input (a car mid-reset) must not poison a sector for the rest of the session
    if (!Number.isFinite(sMeters + lateralOffsetM + racingLineLatM + slipPowerW + dt) || dt <= 0) return;
    if (this.timeScale <= 0 || this.fullGripHeld) return;
    const scaledDt = dt * this.timeScale;
    const idx = this.sectorIndex(sMeters);
    const base = idx * TRACK_EVOLUTION_LANES;
    const dLat = lateralOffsetM - racingLineLatM;
    const uLaneRaw = dLat / TRACK_EVOLUTION_LANE_SPACING_M + CENTER_LANE;
    const uLane = uLaneRaw < 0 ? 0 : uLaneRaw > TRACK_EVOLUTION_LANES - 1 ? TRACK_EVOLUTION_LANES - 1 : uLaneRaw;
    const l0 = Math.floor(uLane);
    const l1 = l0 < TRACK_EVOLUTION_LANES - 1 ? l0 + 1 : l0;
    const tl = uLane - l0;
    const energyJ = Math.max(0, slipPowerW) * scaledDt * SECTOR_DENSITY_SCALE;
    const baseRate = (isSingleWheel ? RUBBER_BASE_RATE_PER_S * 0.25 : RUBBER_BASE_RATE_PER_S) * SECTOR_DENSITY_SCALE;
    const sweepRate = (isSingleWheel ? 3.0e-5 : 1.2e-4) * SECTOR_DENSITY_SCALE;
    const baseDelta = baseRate * scaledDt + energyJ * 2.2e-9;
    const sweepDelta = sweepRate * scaledDt;

    // Lay rubber into the lane(s) actually driven over and sweep loose marbles away from the path (allocation-free)
    const w0 = l0 === l1 ? 1 : 1 - tl;
    const cell0 = base + l0;
    const curR0 = this.laneRubber[cell0];
    const nextR0 = curR0 + baseDelta * w0 * (1 - GROOVE_DUST_DAMPING * this.laneMarbles[cell0]) * (1 - curR0);
    this.laneRubber[cell0] = nextR0 < 1 ? nextR0 : 1;
    const nextM0 = this.laneMarbles[cell0] - sweepDelta * w0;
    this.laneMarbles[cell0] = nextM0 > 0 ? nextM0 : 0;
    if (l1 !== l0 && tl > 0) {
      const cell1 = base + l1;
      const curR1 = this.laneRubber[cell1];
      const nextR1 = curR1 + baseDelta * tl * (1 - GROOVE_DUST_DAMPING * this.laneMarbles[cell1]) * (1 - curR1);
      this.laneRubber[cell1] = nextR1 < 1 ? nextR1 : 1;
      const nextM1 = this.laneMarbles[cell1] - sweepDelta * tl;
      this.laneMarbles[cell1] = nextM1 > 0 ? nextM1 : 0;
    }

    // High sliding power sheds rubber marbles outward into neighbouring off-path lanes
    const shedThreshold = isSingleWheel ? 3_000 : 12_000;
    if (slipPowerW > shedThreshold) {
      const marbleShed = (slipPowerW - shedThreshold) * scaledDt * 1.4e-8 * SECTOR_DENSITY_SCALE;
      for (let m = 0; m < TRACK_EVOLUTION_LANES; m++) {
        const distLanes = Math.abs(m - uLane);
        if (distLanes >= 0.75) {
          const share = distLanes >= 1.5 ? 1.0 : 0.45;
          const cell = base + m;
          this.laneMarbles[cell] = Math.min(1, this.laneMarbles[cell] + marbleShed * share);
        }
      }
    }

    // Mirror centre-lane rubber and outer-lane marble peaks onto the 1D sector views
    this.racingLineRubber[idx] = this.laneRubber[base + CENTER_LANE];
    this.offLineMarbles[idx] = Math.max(this.laneMarbles[base], this.laneMarbles[base + TRACK_EVOLUTION_LANES - 1]);

    // Local asphalt frictional heating
    const coolDt = isSingleWheel ? scaledDt * 0.25 : scaledDt;
    this.sectorTempDeltaC[idx] = Math.min(
      4.5,
      Math.max(0, this.sectorTempDeltaC[idx] + energyJ * 4.0e-9 - 0.008 * coolDt * this.sectorTempDeltaC[idx])
    );
  }

  /**
   * Deposits tire rubber and sheds marbles as a car drives over a sector.
   */
  public depositCarPass(
    sMeters: number,
    lateralOffsetM: number,
    racingLineLatM: number,
    slipPowerW: number,
    dt: number
  ): void {
    this.depositAt(sMeters, lateralOffsetM, racingLineLatM, slipPowerW, dt, false);
  }

  /**
   * Deposits tire rubber and sheds marbles for a single wheel at its actual `(sMeters, lateralOffsetM)`.
   */
  public depositWheelPass(
    sMeters: number,
    lateralOffsetM: number,
    racingLineLatM: number,
    slipPowerW: number,
    dt: number
  ): void {
    this.depositAt(sMeters, lateralOffsetM, racingLineLatM, slipPowerW, dt, true);
  }

  /**
   * Rain washes the track: the rubber laid on the line is rinsed back toward a green track and the marbles off it are
   * swept away, at a rate set by the rain intensity (0..1). After a shower the line has to rubber in again.
   */
  public weatherWash(rainIntensity: number, dt: number): void {
    if (!(rainIntensity > 0) || !(dt > 0) || !Number.isFinite(rainIntensity + dt)) return;
    if (this.timeScale <= 0 || this.fullGripHeld) return;
    const k = 1 - Math.exp(-WASH_RATE_PER_S * Math.min(1, rainIntensity) * dt * this.timeScale);
    const keepMarbles = Math.max(0, 1 - 3 * k);
    for (let i = 0; i < TRACK_EVOLUTION_SECTORS; i++) {
      const base = i * TRACK_EVOLUTION_LANES;
      for (let l = 0; l < TRACK_EVOLUTION_LANES; l++) {
        const cell = base + l;
        this.laneRubber[cell] += (WASHED_RUBBER - this.laneRubber[cell]) * k;
        this.laneMarbles[cell] *= keepMarbles;
      }
      this.racingLineRubber[i] = this.laneRubber[base + CENTER_LANE];
      this.offLineMarbles[i] = Math.max(this.laneMarbles[base], this.laneMarbles[base + TRACK_EVOLUTION_LANES - 1]);
      this.sectorTempDeltaC[i] *= keepMarbles;
    }
  }

  /**
   * Allocation-free evaluation of surface grip, marble density, rubber level, and track temperature into `out`
   * using bilinear interpolation across the 256-sector × 5-lane grid.
   */
  public sampleInto(
    sMeters: number,
    lateralOffsetM: number,
    racingLineLatM: number,
    wetness: number,
    wetSeverity: number,
    out: TrackEvolutionSample
  ): TrackEvolutionSample {
    if (!Number.isFinite(sMeters) || !Number.isFinite(lateralOffsetM) || !Number.isFinite(racingLineLatM)) {
      out.gripMultiplier = 1;
      out.marbleLevel = 0;
      out.rubberLevel = BASELINE_RUBBER;
      out.trackTempC = this.baseTrackTempC;
      out.trackSurfaceTempC = this.baseTrackTempC;
      out.grooveWetPenalty = 0;
      return out;
    }

    const N = TRACK_EVOLUTION_SECTORS;
    const uNorm = (((sMeters / this.trackLengthM) % 1) + 1) % 1;
    const fS = uNorm * N - 0.5;
    const i0 = Math.floor(fS);
    const s0 = ((i0 % N) + N) % N;
    const s1 = s0 + 1 < N ? s0 + 1 : 0;
    const ts = fS - i0;
    const ws0 = 1 - ts;

    const dLat = lateralOffsetM - racingLineLatM;
    const uLaneRaw = dLat / TRACK_EVOLUTION_LANE_SPACING_M + CENTER_LANE;
    const uLane = uLaneRaw < 0 ? 0 : uLaneRaw > TRACK_EVOLUTION_LANES - 1 ? TRACK_EVOLUTION_LANES - 1 : uLaneRaw;
    const l0 = Math.floor(uLane);
    const l1 = l0 < TRACK_EVOLUTION_LANES - 1 ? l0 + 1 : l0;
    const tl = uLane - l0;
    const wl0 = 1 - tl;

    const b0 = s0 * TRACK_EVOLUTION_LANES;
    const b1 = s1 * TRACK_EVOLUTION_LANES;
    const r0 = this.laneRubber[b0 + l0] * wl0 + this.laneRubber[b0 + l1] * tl;
    const r1 = this.laneRubber[b1 + l0] * wl0 + this.laneRubber[b1 + l1] * tl;
    const rubber = r0 * ws0 + r1 * ts;

    const m0 = this.laneMarbles[b0 + l0] * wl0 + this.laneMarbles[b0 + l1] * tl;
    const m1 = this.laneMarbles[b1 + l0] * wl0 + this.laneMarbles[b1 + l1] * tl;
    const marbleLevel = m0 * ws0 + m1 * ts;

    // Linear + quadratic groove grip curve: zero at BASELINE_RUBBER (0.65), +2.3% at 1.0, -4.3% on green (0.0)
    const dr = rubber - BASELINE_RUBBER;
    const dryGrooveDelta = 0.072 * dr - 0.015 * dr * Math.abs(dr);
    const wet = Number.isFinite(wetness) ? (wetness < 0 ? 0 : wetness > 1 ? 1 : wetness) : 0;
    const dryGrooveContribution = dryGrooveDelta * (1 - 0.75 * wet);
    // Polished rubber laid in a lane seals asphalt pores and turns slicker than un-rubbered asphalt when wet
    const polishRaw = (rubber - 0.5) / 0.45;
    const polishWeight = polishRaw < 0 ? 0 : polishRaw > 1 ? 1 : polishRaw;
    const grooveWetPenalty = wetGrooveGripEffect(rubber, wet, polishWeight, wetSeverity);

    // Loose off-line marble penalty (up to -7.5% grip when marbles accumulate)
    const marblePenalty = marbleLevel * 0.075;
    const rawGrip = 1 + dryGrooveContribution + grooveWetPenalty - marblePenalty;
    const gripMultiplier = rawGrip < 0.82 ? 0.82 : rawGrip > 1.03 ? 1.03 : rawGrip;
    const trackTempC = this.baseTrackTempC + this.sectorTempDeltaC[s0] * ws0 + this.sectorTempDeltaC[s1] * ts;

    out.gripMultiplier = gripMultiplier;
    out.marbleLevel = marbleLevel;
    out.rubberLevel = rubber;
    out.trackTempC = trackTempC;
    out.trackSurfaceTempC = trackTempC;
    out.grooveWetPenalty = grooveWetPenalty;
    return out;
  }

  /**
   * Evaluates the surface grip multiplier, marble level, and local track temperature at `(sMeters, lateralOffsetM)`.
   * At baseline (`racingLineRubber = 0.65`, `offLineMarbles = 0`, `wetness = 0`), `gripMultiplier` is `1.00`.
   * When `wetness > 0.18`, a rubbered-in lane becomes slicker than un-rubbered off-line tarmac.
   */
  public sample(
    sMeters: number,
    lateralOffsetM: number,
    racingLineLatM: number,
    wetness = 0,
    wetSeverity = 1
  ): TrackEvolutionSample {
    const out: TrackEvolutionSample = {
      gripMultiplier: 1,
      marbleLevel: 0,
      rubberLevel: BASELINE_RUBBER,
      trackTempC: this.baseTrackTempC,
      trackSurfaceTempC: this.baseTrackTempC,
      grooveWetPenalty: 0,
    };
    return this.sampleInto(sMeters, lateralOffsetM, racingLineLatM, wetness, wetSeverity, out);
  }

  /** Rubber on the racing line averaged over the lap (0..1) */
  public meanRacingLineRubber(): number {
    let sum = 0;
    for (let i = 0; i < TRACK_EVOLUTION_SECTORS; i++) sum += this.racingLineRubber[i];
    return sum / TRACK_EVOLUTION_SECTORS;
  }

  /** Exports the 4-property per-sector surface state (plus lateral lane grids) */
  public exportSurfaceState(lineWaterMm?: ArrayLike<number>): SurfaceStateSnapshot {
    const water: number[] = [];
    for (let i = 0; i < TRACK_EVOLUTION_SECTORS; i++) {
      water.push(lineWaterMm && i < lineWaterMm.length ? Number(lineWaterMm[i]) : 0);
    }
    return {
      version: 1,
      sectors: TRACK_EVOLUTION_SECTORS,
      groove: Array.from(this.racingLineRubber),
      marbles: Array.from(this.offLineMarbles),
      waterDepthMm: water,
      tempDeltaC: Array.from(this.sectorTempDeltaC),
      lanes: TRACK_EVOLUTION_LANES,
      laneRubber: Array.from(this.laneRubber),
      laneMarbles: Array.from(this.laneMarbles),
    };
  }

  /** Imports a previously saved 4-property per-sector surface state */
  public importSurfaceState(snapshot: SurfaceStateSnapshot): void {
    if (!snapshot || snapshot.sectors !== TRACK_EVOLUTION_SECTORS || this.fullGripHeld) return;
    const hasLanes =
      snapshot.lanes === TRACK_EVOLUTION_LANES &&
      Array.isArray(snapshot.laneRubber) &&
      snapshot.laneRubber.length === this.laneRubber.length &&
      Array.isArray(snapshot.laneMarbles) &&
      snapshot.laneMarbles.length === this.laneMarbles.length;

    for (let i = 0; i < TRACK_EVOLUTION_SECTORS; i++) {
      const base = i * TRACK_EVOLUTION_LANES;
      if (hasLanes) {
        for (let l = 0; l < TRACK_EVOLUTION_LANES; l++) {
          const cell = base + l;
          const lr = snapshot.laneRubber![cell];
          const lm = snapshot.laneMarbles![cell];
          if (Number.isFinite(lr)) this.laneRubber[cell] = Math.min(1, Math.max(0, lr));
          if (Number.isFinite(lm)) this.laneMarbles[cell] = Math.min(1, Math.max(0, lm));
        }
        this.racingLineRubber[i] = this.laneRubber[base + CENTER_LANE];
        this.offLineMarbles[i] = Math.max(this.laneMarbles[base], this.laneMarbles[base + TRACK_EVOLUTION_LANES - 1]);
      } else {
        if (Number.isFinite(snapshot.groove[i])) {
          const g = Math.min(1, Math.max(0, snapshot.groove[i]));
          this.racingLineRubber[i] = g;
          for (let l = 0; l < TRACK_EVOLUTION_LANES; l++) {
            this.laneRubber[base + l] = g >= BASELINE_RUBBER ? BASELINE_RUBBER + (g - BASELINE_RUBBER) * LANE_GROOVE_WEIGHT[l] : g;
          }
        }
        if (Number.isFinite(snapshot.marbles[i])) {
          const m = Math.min(1, Math.max(0, snapshot.marbles[i]));
          this.offLineMarbles[i] = m;
          this.laneMarbles[base] = m;
          this.laneMarbles[base + 1] = m * 0.45;
          this.laneMarbles[base + 2] = 0;
          this.laneMarbles[base + 3] = m * 0.45;
          this.laneMarbles[base + 4] = m;
        }
      }
      if (Number.isFinite(snapshot.tempDeltaC[i])) {
        this.sectorTempDeltaC[i] = Math.min(10, Math.max(-10, snapshot.tempDeltaC[i]));
      }
    }
  }
}

/**
 * Projects a car's four wheel world positions (`[FR, FL, RR, RL]`) onto the track's local `(s, lat)` frame around
 * `(carS, carLat)` using the track sample's unit `tangent` and `binormal`. Falls back to the car's `wheelbaseM` and
 * track half-width when a stubbed/unstepped car has no valid world wheel positions. Allocation-free.
 */
export function projectWheelsToTrackSLat(
  carS: number,
  carLat: number,
  trackLengthM: number,
  carPos: { readonly x: number; readonly z: number },
  tangent: { readonly x: number; readonly z: number },
  binormal: { readonly x: number; readonly z: number },
  wheels: readonly { readonly worldPos: { readonly x: number; readonly z: number } }[],
  wheelbaseM: number,
  fallbackHalfTrackM: number,
  outS: [number, number, number, number],
  outLat: [number, number, number, number]
): void {
  const L = trackLengthM > 1 ? trackLengthM : 1000;
  const halfWb = (Number.isFinite(wheelbaseM) && wheelbaseM > 0.5 ? wheelbaseM : 3.3) * 0.5;
  const halfTrk = Number.isFinite(fallbackHalfTrackM) && fallbackHalfTrackM > 0.3 ? fallbackHalfTrackM : 0.78;
  const tx = tangent.x;
  const tz = tangent.z;
  const bx = binormal.x;
  const bz = binormal.z;
  const cx = carPos.x;
  const cz = carPos.z;
  for (let w = 0; w < 4; w++) {
    const wp = wheels[w]?.worldPos;
    let ds: number;
    let dLat: number;
    if (wp && Number.isFinite(wp.x + wp.z) && Number.isFinite(cx + cz)) {
      const dx = wp.x - cx;
      const dz = wp.z - cz;
      const dSq = dx * dx + dz * dz;
      if (dSq > 0.1 && dSq < 25) {
        ds = dx * tx + dz * tz;
        dLat = dx * bx + dz * bz;
      } else {
        ds = w < 2 ? halfWb : -halfWb;
        dLat = w % 2 === 0 ? halfTrk : -halfTrk;
      }
    } else {
      ds = w < 2 ? halfWb : -halfWb;
      dLat = w % 2 === 0 ? halfTrk : -halfTrk;
    }
    const rawS = carS + ds;
    outS[w] = ((rawS % L) + L) % L;
    outLat[w] = carLat + dLat;
  }
}

export interface RigidBodyCollisionCar {
  /** World horizontal position (x, z) in Three.js Y-up coordinates, plus vertical y (m) */
  x: number;
  y: number;
  z: number;
  /** World unit forward vector (fx, fz) in the horizontal (X, Z) plane */
  fwdX: number;
  fwdZ: number;
  /** World horizontal velocity (vx, vz) in (X, Z) plane (m/s) */
  vx: number;
  vz: number;
  /** Yaw angular velocity around vertical Y axis (rad/s, + = CCW from above / turning left) */
  yawRateRadS: number;
  /** Total mass (kg) */
  massKg: number;
  /** Yaw moment of inertia I_yy (kg·m²) */
  yawInertiaKgM2: number;
  /** Half-length of car OBB (m) */
  halfLengthM: number;
  /** Half-width of car OBB (m) */
  halfWidthM: number;
  /**
   * How far the OBB's centre is ahead of (x, z) along the forward vector (m, − behind; absent 0): (x, z) is the
   * centre of mass, which the impulse turns the car about, and a body's outline is not centred on it
   */
  centreAheadM?: number;
}

export interface ObbCollisionResolution {
  collided: boolean;
  /** Penetration depth (m) */
  penetrationM: number;
  /** Unit collision normal pointing from Car A to Car B in (X, Z) */
  nx: number;
  nz: number;
  /** Normal closing speed at the contact point (m/s) */
  impactSpeedMs: number;
  /** World (X, Z) of the contact point */
  contactX: number;
  contactZ: number;
  /** Position correction for Car A (m) */
  posDeltaA: [number, number];
  /** Position correction for Car B (m) */
  posDeltaB: [number, number];
  /** World (X, Z) linear velocity delta for Car A (m/s) */
  velDeltaA: [number, number];
  /** World (X, Z) linear velocity delta for Car B (m/s) */
  velDeltaB: [number, number];
  /** Yaw angular velocity delta for Car A (rad/s, + = CCW from above) */
  yawDeltaA: number;
  /** Yaw angular velocity delta for Car B (rad/s, + = CCW from above) */
  yawDeltaB: number;
}

/** Largest position correction per car per call (m) */
const OBB_MAX_SEPARATION_M = 0.25;

const NO_COLLISION: ObbCollisionResolution = {
  collided: false,
  penetrationM: 0,
  nx: 0,
  nz: 0,
  impactSpeedMs: 0,
  contactX: 0,
  contactZ: 0,
  posDeltaA: [0, 0],
  posDeltaB: [0, 0],
  velDeltaA: [0, 0],
  velDeltaB: [0, 0],
  yawDeltaA: 0,
  yawDeltaB: 0,
};

/**
 * Resolves a 3D Oriented Bounding Box (OBB) rigid-body collision between two cars using the
 * Separating Axis Theorem (SAT) and impulse-momentum mechanics with rotational lever arms (r × J).
 */
export function resolveCarToCarObbCollision(
  A: RigidBodyCollisionCar,
  B: RigidBodyCollisionCar,
  restitution = 0.22,
  friction = 0.28
): ObbCollisionResolution {
  // Quick vertical & bounding-sphere rejection
  if (!(Math.abs(A.y - B.y) <= 1.4)) return NO_COLLISION;
  // The boxes' centres; the lever arms below are from the centres of mass
  const aOff = A.centreAheadM ?? 0;
  const bOff = B.centreAheadM ?? 0;
  const aX = A.x + A.fwdX * aOff;
  const aZ = A.z + A.fwdZ * aOff;
  const dx = B.x + B.fwdX * bOff - aX;
  const dz = B.z + B.fwdZ * bOff - aZ;
  // The boxes' corners are their half-diagonals from their centres: no overlap beyond the sum
  const maxRad = Math.hypot(A.halfLengthM, A.halfWidthM) + Math.hypot(B.halfLengthM, B.halfWidthM);
  // (written so a NaN position is no contact)
  if (!(dx * dx + dz * dz <= maxRad * maxRad)) return NO_COLLISION;

  // Orthonormal 2D axes for Car A and Car B in (X, Z):
  // Forward = (fwdX, fwdZ), Left = (fwdZ, -fwdX)
  const aFx = A.fwdX;
  const aFz = A.fwdZ;
  const aLx = A.fwdZ;
  const aLz = -A.fwdX;

  const bFx = B.fwdX;
  const bFz = B.fwdZ;
  const bLx = B.fwdZ;
  const bLz = -B.fwdX;

  let minOverlap = Infinity;
  let bestNx = 0;
  let bestNz = 0;

  // The four candidate separating axes: A forward, A left, B forward, B left
  for (let i = 0; i < 4; i++) {
    let ux = i === 0 ? aFx : i === 1 ? aLx : i === 2 ? bFx : bLx;
    let uz = i === 0 ? aFz : i === 1 ? aLz : i === 2 ? bFz : bLz;
    const len = Math.hypot(ux, uz);
    if (len < 1e-6) continue;
    ux /= len;
    uz /= len;

    const projA =
      A.halfLengthM * Math.abs(ux * aFx + uz * aFz) +
      A.halfWidthM * Math.abs(ux * aLx + uz * aLz);
    const projB =
      B.halfLengthM * Math.abs(ux * bFx + uz * bFz) +
      B.halfWidthM * Math.abs(ux * bLx + uz * bLz);
    const centerDist = dx * ux + dz * uz;
    const overlap = projA + projB - Math.abs(centerDist);
    if (overlap <= 0) {
      return NO_COLLISION;
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = centerDist >= 0 ? 1 : -1;
      bestNx = ux * sign;
      bestNz = uz * sign;
    }
  }

  // Approximate contact point midway across both the normal overlap and tangent overlap region
  const contactDistA =
    A.halfLengthM * Math.abs(bestNx * aFx + bestNz * aFz) +
    A.halfWidthM * Math.abs(bestNx * aLx + bestNz * aLz) -
    0.5 * minOverlap;
  const perpX = -bestNz;
  const perpZ = bestNx;
  const extAt =
    A.halfLengthM * Math.abs(perpX * aFx + perpZ * aFz) +
    A.halfWidthM * Math.abs(perpX * aLx + perpZ * aLz);
  const extBt =
    B.halfLengthM * Math.abs(perpX * bFx + perpZ * bFz) +
    B.halfWidthM * Math.abs(perpX * bLx + perpZ * bLz);
  const dtCenter = dx * perpX + dz * perpZ;
  const tMin = Math.max(-extAt, dtCenter - extBt);
  const tMax = Math.min(extAt, dtCenter + extBt);
  const contactTangentA = 0.5 * (tMin + tMax);

  const cx = aX + bestNx * contactDistA + perpX * contactTangentA;
  const cz = aZ + bestNz * contactDistA + perpZ * contactTangentA;

  const rAx = cx - A.x;
  const rAz = cz - A.z;
  const rBx = cx - B.x;
  const rBz = cz - B.z;

  // In Y-up (X, Y, Z), ω = (0, yawRate, 0), so ω × r = (yawRate * r_z, 0, -yawRate * r_x)
  const vpAx = A.vx + A.yawRateRadS * rAz;
  const vpAz = A.vz - A.yawRateRadS * rAx;
  const vpBx = B.vx + B.yawRateRadS * rBz;
  const vpBz = B.vz - B.yawRateRadS * rBx;

  const rvx = vpBx - vpAx;
  const rvz = vpBz - vpAz;
  const vn = rvx * bestNx + rvz * bestNz;

  // Position separation so cars never stay interpenetrating (at most OBB_MAX_SEPARATION_M per car per call, so a
  // deep overlap, e.g. after a teleport, is worked out over a few frames instead of launching the cars)
  const sep = Math.min(OBB_MAX_SEPARATION_M, 0.5 * minOverlap + 0.012);
  const posDeltaA: [number, number] = [-bestNx * sep, -bestNz * sep];
  const posDeltaB: [number, number] = [bestNx * sep, bestNz * sep];

  if (vn >= 0) {
    // Already separating, apply position resolution only
    return {
      collided: true,
      penetrationM: minOverlap,
      nx: bestNx,
      nz: bestNz,
      impactSpeedMs: 0,
      contactX: cx,
      contactZ: cz,
      posDeltaA,
      posDeltaB,
      velDeltaA: [0, 0],
      velDeltaB: [0, 0],
      yawDeltaA: 0,
      yawDeltaB: 0,
    };
  }

  // Cross product (r × n)_y in Y-up = r_z * n_x - r_x * n_z
  const rnA = rAz * bestNx - rAx * bestNz;
  const rnB = rBz * bestNx - rBx * bestNz;
  const invMassA = 1 / Math.max(100, A.massKg);
  const invMassB = 1 / Math.max(100, B.massKg);
  const invIa = 1 / Math.max(100, A.yawInertiaKgM2);
  const invIb = 1 / Math.max(100, B.yawInertiaKgM2);

  const invEffMassN = invMassA + invMassB + rnA * rnA * invIa + rnB * rnB * invIb;
  const jn = (-(1 + restitution) * vn) / invEffMassN;

  // Tangential friction impulse
  let tx = rvx - vn * bestNx;
  let tz = rvz - vn * bestNz;
  const vt = Math.hypot(tx, tz);
  let jt = 0;
  if (vt > 1e-4) {
    tx /= vt;
    tz /= vt;
    const rtA = rAz * tx - rAx * tz;
    const rtB = rBz * tx - rBx * tz;
    const invEffMassT = invMassA + invMassB + rtA * rtA * invIa + rtB * rtB * invIb;
    jt = Math.max(-friction * jn, Math.min(friction * jn, -vt / invEffMassT));
  }

  const jx = jn * bestNx + jt * tx;
  const jz = jn * bestNz + jt * tz;

  // Torque around +Y axis: (r × J)_y = r_z * J_x - r_x * J_z
  const torqueYa = -(rAz * jx - rAx * jz);
  const torqueYb = rBz * jx - rBx * jz;

  return {
    collided: true,
    penetrationM: minOverlap,
    nx: bestNx,
    nz: bestNz,
    impactSpeedMs: -vn,
    contactX: cx,
    contactZ: cz,
    posDeltaA,
    posDeltaB,
    velDeltaA: [-jx * invMassA, -jz * invMassA],
    velDeltaB: [jx * invMassB, jz * invMassB],
    yawDeltaA: torqueYa * invIa,
    yawDeltaB: torqueYb * invIb,
  };
}
