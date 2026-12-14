/**
 * Per-wheel brake hydraulic pressure lag, 3-phase ABS modulator (dump / hold / build), and active-tyre longitudinal
 * peak slip derivation for ABS and traction control (`src/lib/sim/f12026-car/brake-hydraulics.ts`).
 *
 * Physical basis (Limpert, Brake Design and Safety; Gillespie, Fundamentals of Vehicle Dynamics; Pacejka, Tire and
 * Vehicle Dynamics ch. 3.2.3):
 * - Hydraulic brake lines, caliper seals, and master-cylinder compliance introduce a ~12–18 ms first-order pressure
 *   build and release lag between pedal demand and caliper clamping force (quicker on electro-hydraulic brake-by-wire
 *   systems, ~12 ms; ~15 ms on braided-line motorsport hydraulics; ~18 ms on rubber-hose road circuits).
 * - A 4-channel ABS hydraulic control unit (HCU) regulates each corner independently via three solenoid valve phases:
 *   DUMP (vent caliper pressure to the low-pressure accumulator faster than passive master-cylinder release),
 *   HOLD (inlet and outlet valves closed while the wheel sits in its optimal peak-slip band or is still decelerating
 *   faster than the vehicle), and BUILD (inlet valve pulsed to re-apply pressure once wheel spin recovers).
 * - In the brush tyre model (`sx = κ / (1 + κ)`), pure longitudinal force peaks at `|sx| = tanPeak / longStiffnessMult`,
 *   yielding an asymmetric braking peak `κ_brake = peakX / (1 + peakX)` and traction peak `κ_drive = peakX / (1 − peakX)`
 *   that both shrink as tyre grip drops in rain, cold, wear, or off-track conditions. ABS and TC reference each active
 *   wheel's real longitudinal peak rather than static dry config constants, with a conservative margin in low grip.
 */
import type { BrakesData } from './F12026CarConfig';

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Valve states for the 3-phase ABS hydraulic modulator */
export const ABS_VALVE_BUILD = 0;
export const ABS_VALVE_HOLD = 1;
export const ABS_VALVE_DUMP = 2;
export type AbsValvePhase = typeof ABS_VALVE_BUILD | typeof ABS_VALVE_HOLD | typeof ABS_VALVE_DUMP;

/** First-order hydraulic time constants for one vehicle's brake circuit (seconds) */
export interface BrakeHydraulicParams {
  /** Driver pedal → caliper pressure build lag (s) */
  readonly buildLagS: number;
  /** Driver pedal → caliper pressure release lag (s) */
  readonly releaseLagS: number;
  /** High-speed ABS outlet solenoid dump lag into the HCU accumulator (s) */
  readonly absDumpLagS: number;
  /** ABS inlet solenoid pulsed pressure re-apply lag (s) */
  readonly absBuildLagS: number;
}

/** Electro-hydraulic brake-by-wire race systems (F1, LMDh) */
export const BBW_HYDRAULIC_PARAMS: BrakeHydraulicParams = {
  buildLagS: 0.012,
  releaseLagS: 0.012,
  absDumpLagS: 0.006,
  absBuildLagS: 0.01,
};

/** Braided-line conventional hydraulic race systems (GT3, prototype, touring, classic racers) */
export const RACE_HYDRAULIC_PARAMS: BrakeHydraulicParams = {
  buildLagS: 0.015,
  releaseLagS: 0.014,
  absDumpLagS: 0.007,
  absBuildLagS: 0.012,
};

/** Road-car rubber-hose hydraulic systems */
export const ROAD_HYDRAULIC_PARAMS: BrakeHydraulicParams = {
  buildLagS: 0.018,
  releaseLagS: 0.016,
  absDumpLagS: 0.008,
  absBuildLagS: 0.014,
};

/** Torque threshold (Nm) separating road brake hardware from motorsport calipers */
const RACE_CALIPER_TORQUE_NM = 2400;

/** Selects class-appropriate hydraulic time constants (12–18 ms) from the car's brake hardware */
export function resolveBrakeHydraulicParams(brakes: BrakesData): BrakeHydraulicParams {
  if (brakes.brakeByWire !== false) return BBW_HYDRAULIC_PARAMS;
  if (brakes.maxTorqueNm < RACE_CALIPER_TORQUE_NM) return ROAD_HYDRAULIC_PARAMS;
  return RACE_HYDRAULIC_PARAMS;
}

/**
 * Advances one wheel's normalized caliper hydraulic pressure (`0..1` of full master-cylinder pressure) over step `h`
 * using exact exponential integration (step-size independent across 500 Hz and 2 kHz).
 */
export function stepWheelHydraulicPressure(
  currentP: number,
  targetP: number,
  absModulating: boolean,
  params: BrakeHydraulicParams,
  h: number
): number {
  const tgt = clamp(targetP, 0, 1);
  if (!(h > 0)) return clamp(currentP, 0, 1);
  const rising = tgt >= currentP;
  const tau = absModulating
    ? rising
      ? params.absBuildLagS
      : params.absDumpLagS
    : rising
      ? params.buildLagS
      : params.releaseLagS;
  const alpha = tau > 1e-6 ? 1 - Math.exp(-h / tau) : 1;
  const next = currentP + (tgt - currentP) * alpha;
  if (tgt <= 0 && next < 1e-4) return 0;
  return clamp(next, 0, 1);
}

/** Floor on theoretical longitudinal peak slip `peakX = tanPeak / longStiffnessMult` */
const MIN_PEAK_X = 0.02;
/** Floor on `1 − peakX` when inverting `sx = κ / (1 + κ)` for drive slip */
const MIN_DRIVE_DENOM = 0.25;

/**
 * Exact pure-braking slip-ratio magnitude (`−κ`) at which the brush tyre reaches peak longitudinal force
 * (`|sx| = |κ / (1 + κ)| = tanPeak / longStiffnessMult`).
 */
export function brushPeakBrakeSlipRatio(tanPeak: number, longStiffnessMult: number): number {
  const peakX = Math.max(MIN_PEAK_X, tanPeak / Math.max(0.1, longStiffnessMult));
  return peakX / (1 + peakX);
}

/**
 * Exact pure-traction slip ratio (`+κ`) at which the brush tyre reaches peak longitudinal force
 * (`sx = κ / (1 + κ) = tanPeak / longStiffnessMult`).
 */
export function brushPeakDriveSlipRatio(tanPeak: number, longStiffnessMult: number): number {
  const peakX = Math.max(MIN_PEAK_X, tanPeak / Math.max(0.1, longStiffnessMult));
  return peakX / Math.max(MIN_DRIVE_DENOM, 1 - peakX);
}

/**
 * Conservative slip-target safety multiplier for low-grip surfaces (rain, standing water, cold rubber, off-track).
 *
 * Returns `1.0` across normal warm dry tarmac (`gripState >= 0.92`) so calibrated dry targets stay intact, and tightens
 * smoothly down to `0.76` under severe low-grip / aquaplaning conditions so ABS and TC stay on the adhesive side of the
 * shrunken brush curve instead of overshooting into lock-up or wheelspin.
 */
export function lowGripSlipScale(gripState: number): number {
  const g = clamp(Number.isFinite(gripState) ? gripState : 1, 0.05, 1);
  if (g >= 0.92) return 1;
  const u = clamp((0.92 - g) / 0.77, 0, 1);
  return 1 - 0.24 * u;
}

export interface AbsTargetInput {
  /** Live longitudinal braking peak slip magnitude of this wheel (`−κ` at peak force) */
  peakBrakeSlip: number;
  /** Nominal warm dry longitudinal braking peak slip magnitude of this wheel's compound */
  nominalPeakBrakeSlip: number;
  /** Live tyre grip multiplier (`base`, ~1.0 warm dry, lower when wet / cold / worn / off-track) */
  gripState: number;
  /** Rear trail-braking slip-angle guard multiplier (`0..1`, `1` on fronts) */
  rearLatGuard: number;
  /** Endurance ABS map peak share (`ENDURANCE_ABS_MAPS[lv][0|1]`), or `null` for table-based ABS */
  mapShare: number | null;
  /** Dry slip-ratio threshold from `elec.absLevels[12 − lv]` (used when `mapShare === null`) */
  tableTarget: number;
}

/**
 * Computes the effective ABS braking-slip target for one wheel from its active tyre's longitudinal peak.
 *
 * - Endurance ABS maps (`mapShare !== null`) multiply the wheel's live `peakBrakeSlip` directly by the map's peak share
 *   and the low-grip conservative scale.
 * - Table-based ABS (`mapShare === null`) scales the dial's dry target by `peakBrakeSlip / nominalPeakBrakeSlip` and
 *   `lowGripSlipScale`, preserving dry setting meaning and dial ordering while compressing loose dry settings in low
 *   grip so wet/cold tyres do not overshoot their shrunken peak.
 */
export function computeAbsWheelTarget(inp: AbsTargetInput): number {
  const peak = Math.max(0.02, inp.peakBrakeSlip);
  const nom = Math.max(0.02, inp.nominalPeakBrakeSlip);
  const lg = lowGripSlipScale(inp.gripState);
  let base: number;
  if (inp.mapShare !== null) {
    base = peak * inp.mapShare * lg;
  } else {
    const dryOverPeak = inp.tableTarget / nom;
    if (dryOverPeak > 1.05 && inp.gripState < 0.9) {
      const wetBlend = clamp((0.9 - inp.gripState) / 0.35, 0, 1);
      const effOverPeak = 1.05 + (dryOverPeak - 1.05) * (1 - 0.65 * wetBlend);
      base = peak * effOverPeak * lg;
    } else if (peak < nom) {
      // Smooth, strictly monotonic headroom-aware scaling: preserves dial meaning when a road car's
      // dry target already sits far below the tyre's live wet peak (e.g. 8 % on a 14 % wet street tyre),
      // while converging smoothly to `peak` when the target approaches `nom` or under severe aquaplaning.
      const scaled = (inp.tableTarget * peak) / (peak + (1 - peak / nom) * inp.tableTarget);
      base = scaled * lg;
    } else {
      base = inp.tableTarget * (peak / nom) * lg;
    }
  }
  return Math.max(0.015, base * inp.rearLatGuard);
}

/** Excess wheel angular deceleration above vehicle deceleration (rad/s²) that keeps the ABS valve in HOLD */
const ABS_HOLD_EXCESS_DECEL_RADS2 = 18;
/** Excess wheel angular acceleration above vehicle deceleration (rad/s²) that triggers early BUILD on spin-up recovery */
const ABS_RECOVER_EXCESS_ACCEL_RADS2 = 24;
/** Minimum hold deadband below `effTarget` so the HCU holds pressure on the brush crest instead of chattering */
const ABS_HOLD_BAND_MIN = 0.008;
const ABS_HOLD_BAND_SHARE = 0.14;

export interface AbsChannelStepInput {
  /** Current per-wheel ABS pressure share `0..1` */
  currentCut: number;
  /** Current wheel braking slip magnitude `−w.slipRatio` */
  slipLock: number;
  /** Signed wheel angular acceleration `dω/dt` (rad/s²; negative while decelerating, positive on spin-up) */
  wheelAccelRadS2: number;
  /** Vehicle deceleration expressed as wheel angular deceleration `max(0, −a_x) / R` (rad/s²) */
  carDecelRadS2: number;
  /** Wheel rolling radius (m) */
  rollingRadiusM: number;
  /** Vehicle road speed (m/s) */
  speedMs: number;
  /** Target braking slip for this wheel (from `computeAbsWheelTarget`) */
  effTarget: number;
  /** Live tyre grip multiplier (`w.gripState`) */
  gripState: number;
  /** Car's ABS hydraulic modulation rate (Hz) */
  absRateHz: number;
  /** DUMP rate share of `absRateHz` */
  absApplyShare: number;
  /** BUILD rate share of `absRateHz` */
  absReleaseShare: number;
  /** Endurance ABS map reapply scale (1 when no map) */
  reapplyScale: number;
  /** Proportional pressure cut per unit slip over target */
  absGain: number;
  /** Configured minimum ABS pressure share (`ctl.absFloor`) */
  absFloor: number;
  /** Angular-deceleration anticipation horizon (s) */
  absAnticipationS: number;
  /** Controller step (s) */
  h: number;
  /** Fractional hold deadband below `effTarget` (defaults to `ABS_HOLD_BAND_SHARE`) */
  holdBandShare?: number;
}

export interface AbsChannelStepOut {
  cut: number;
  phase: AbsValvePhase;
}

/**
 * Advances one wheel channel of the 3-phase (DUMP / HOLD / BUILD) ABS modulator.
 *
 * Uses the classic angular-acceleration + slip state machine:
 * - DUMP when slip + deceleration anticipation exceeds `effTarget` and the wheel is not already spinning back up.
 * - HOLD when slip sits inside the crest deadband `[effTarget − holdBand, effTarget]` or the wheel is decelerating
 *   faster than the vehicle (`excessAccel < −18 rad/s²`).
 * - BUILD once the wheel spins back up (`excessAccel > +24 rad/s²`) or recovers below the hold band, catching spin-up
 *   early so hydraulic build lag does not cause deep force undershoot or steering scrub-radius jerks.
 *
 * Writes into `out` (allocation-free for the 500 Hz controller loop).
 */
export function stepAbsChannelValve(inp: AbsChannelStepInput, out: AbsChannelStepOut): void {
  const wheelDecel = Math.max(0, -inp.wheelAccelRadS2);
  const decelAnticipation = ((wheelDecel * inp.rollingRadiusM) / Math.max(8, inp.speedMs)) * inp.absAnticipationS;
  const lock = inp.slipLock + decelAnticipation;
  // Relative to vehicle deceleration (−carDecelRadS2): negative = locking faster than car, positive = spinning back up
  const excessAccel = inp.wheelAccelRadS2 + inp.carDecelRadS2;
  const holdShare = inp.holdBandShare ?? ABS_HOLD_BAND_SHARE;
  const holdBand = Math.max(ABS_HOLD_BAND_MIN, holdShare * inp.effTarget);

  // Under severe aquaplaning / low grip (< 0.67), allow a normal hydraulic ABS floor (< 0.5) to vent lower so an
  // aquaplaning wheel can spin back up, while leaving high profile overrides (e.g. absFloor = 1) untouched.
  const effFloor =
    inp.absFloor < 0.5 ? inp.absFloor * clamp(inp.gripState * 1.5, 0.12, 1) : inp.absFloor;

  const spinningUp = excessAccel > ABS_RECOVER_EXCESS_ACCEL_RADS2;

  if (lock > inp.effTarget && !spinningUp) {
    const want = Math.max(effFloor, 1 - (lock - inp.effTarget) * inp.absGain);
    if (want < inp.currentCut) {
      const dumpAlpha = 1 - Math.exp(-inp.absRateHz * inp.absApplyShare * inp.h);
      out.cut = clamp(inp.currentCut + (want - inp.currentCut) * dumpAlpha, effFloor, 1);
      out.phase = ABS_VALVE_DUMP;
    } else {
      // Already vented past proportional demand: hold pressure until spin recovers
      out.cut = inp.currentCut;
      out.phase = ABS_VALVE_HOLD;
    }
    return;
  }

  // HOLD checks actual wheel slip (plus excess-deceleration rate) rather than total car deceleration so a smoothly
  // rolling wheel below the crest deadband cleanly exits HOLD into BUILD instead of freezing at low slip.
  if (
    !spinningUp &&
    inp.currentCut < 0.999 &&
    (inp.slipLock > inp.effTarget - holdBand || excessAccel < -ABS_HOLD_EXCESS_DECEL_RADS2)
  ) {
    out.cut = inp.currentCut;
    out.phase = ABS_VALVE_HOLD;
    return;
  }

  // Gentle ramp if still above target slip while spinning back up, full build rate once recovered below target
  const recoveryScale = spinningUp && inp.slipLock > inp.effTarget * 0.85 ? 0.6 : 1;
  const buildRate = inp.absRateHz * inp.absReleaseShare * inp.reapplyScale * recoveryScale;
  const buildAlpha = 1 - Math.exp(-buildRate * inp.h);
  const next = inp.currentCut + (1 - inp.currentCut) * buildAlpha;
  out.cut = next > 0.9995 ? 1 : clamp(next, 0, 1);
  out.phase = ABS_VALVE_BUILD;
}

/**
 * Solenoid pressure-vent pulse multiplier (`<= 1`) during active ABS cycling.
 *
 * Real hydraulic ABS modulators cycle caliper pressure in discrete vent/rebuild pulses (~15–18 Hz on motorsport
 * Bosch M5 units, ~10–13 Hz on street / driver-aid modulators). Rather than hovering silently at 100% of the brush
 * tyre crest when the driver stomps the brake pedal, each cycle briefly vents caliper pressure into the accumulator
 * during `[0, duty)` of the pulse period, creating realistic cyclic modulation loss (~2–4% on factory GT3 ABS,
 * ~6–10% on non-factory driver-aid ABS) while incurring zero penalty when threshold braking below ABS engagement.
 */
export function absSolenoidPulseFactor(phase01: number, duty: number, depth: number): number {
  if (!(depth > 0) || !(duty > 0) || phase01 < 0 || phase01 >= duty) return 1;
  const u = phase01 / duty;
  return clamp(1 - depth * Math.sin(Math.PI * u), 0.15, 1);
}

export interface TcDynamicPeakOut {
  /** Multiplier applied to the dial's dry TC slip target (tracks live peak shrink + low-grip safety margin) */
  targetScale: number;
  /** Active driven-axle longitudinal drive peak slip ratio (replaces static `slip_ratio_limit` in Stage B) */
  peakDriveSlip: number;
  /** Active driven-axle lateral peak slip angle (rad) */
  peakSlipAngleRad: number;
}

/**
 * Derives the driven axle's active longitudinal and lateral peak slip reference for traction control.
 * Allocation-free: writes into `out`.
 */
export function computeTcDynamicPeak(
  tcBaseTarget: number,
  liveDriveL: number,
  liveDriveR: number,
  nomDriveL: number,
  nomDriveR: number,
  gripL: number,
  gripR: number,
  peakSaL: number,
  peakSaR: number,
  fallbackSaRad: number,
  out: TcDynamicPeakOut
): void {
  // Use the lower-grip / tighter-peak driven wheel conservatively so split-mu puddles trigger TC before spin
  const nom = Math.max(0.03, 0.5 * (nomDriveL + nomDriveR));
  const liveMin = Math.min(liveDriveL, liveDriveR);
  const liveMean = 0.5 * (liveDriveL + liveDriveR);
  const live = Math.max(0.025, 0.65 * liveMin + 0.35 * liveMean);
  const minGrip = Math.min(gripL, gripR);
  const lg = lowGripSlipScale(minGrip);
  const peakRatio = clamp(live / nom, 0.3, 1.15);
  // On high-peak-slip street tyres where the dry TC setting is already well below the live wet peak, keep the
  // setting from being over-choked far below peak traction while still applying the conservative low-grip margin
  const headroomScale = Math.min(1, (0.85 * live) / Math.max(0.03, tcBaseTarget));
  out.targetScale = Math.max(peakRatio, headroomScale) * lg;
  out.peakDriveSlip = live;
  const sa = peakSaL > 0 && peakSaR > 0 ? Math.min(peakSaL, peakSaR) : fallbackSaRad;
  out.peakSlipAngleRad = Math.max(0.05, sa);
}
