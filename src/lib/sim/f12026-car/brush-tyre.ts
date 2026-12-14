/**
 * The brush tyre family of `VehiclePhysics` (`TyresModelData.curve: 'brush'`): the force curve, peak slip, combined slip
 * and lag of a tyre whose data states a peak slip angle, a falloff level and speed, a load gain on the peak angle, a
 * combined-slip exponent and a longitudinal stiffness multiplier.
 *
 * The brush model (Fiala; Pacejka, Tire and Vehicle Dynamics ch. 3.2.3) gives the force of a tread of elastic bristles
 * under a parabolic pressure: with each axis's theoretical slip (σx = κ / (1 + κ), σy = tan α / (1 + κ)) normalised to
 * its own peak (ux = σx / peakX, uy = σy / peakY, with peakX = peakY / longStiffnessMult), the adhesion-to-sliding
 * boundary is governed by the normalised combined slip u = (|ux|^p + |uy|^p)^(1/p).
 *
 * For u ≤ 1 the force splits cleanly into the elastic adhesion zone,
 *
 *   F_adh(u) = (1 + fullness) · 3u(1 − u)²   along the anisotropic bristle stress direction (ux, uy) / u,
 *
 * and the sliding zone,
 *
 *   F_slide(u) = u²(3 − 2u)                  along the sliding-velocity direction (σx, σy) / s,
 *
 * summing in pure slip to F(u) = 1 − (1 − u)³ + fullness·3u(1 − u)² and transitioning C¹-smoothly to full sliding at
 * u = 1. Past the peak (u > 1) the whole contact patch slides and the force decays smoothly toward its sliding level in
 * normalised slip excess:
 *
 *   F(u) = level + (1 − level) / (1 + POST_PEAK_FALLOFF_SCALE · speed · (u − 1)²).
 */
import type { TyresModelData } from './F12026CarConfig';

/** Share of a grip change that the peak slip follows: a tyre with less grip (cold, worn, wet) also peaks earlier */
const PEAK_SLIP_GRIP_SHARE = 0.75;
/** The peak slip never falls below this share of its value at the reference load (a negative load gain at high load) */
const MIN_PEAK_SLIP_SHARE = 0.25;
/** Lag at small slip over the data's relaxation length, its growth per `RELAXATION_LOAD_REF_N` of extra load */
const RELAXATION_SMALL_SLIP_FACTOR = 2;
const RELAXATION_LOAD_GAIN = 0.3;
const RELAXATION_LOAD_REF_N = 2000;
/** Floor of 1 + κ in the theoretical slips: a locked wheel's slip is large, not infinite */
const MIN_ROLLING_SHARE = 1e-3;
/**
 * Scale on `falloffSpeed` in the C¹-smooth normalised post-peak decay `1 / (1 + scale · speed · (u − 1)²)`:
 * keeps the crest progressive near peak slip (F'(1) = 0) while dropping racing slicks into ~86–89 % at 2× peak slip
 * (combined with sliding-speed decay) and street / vintage tyres into ~90–94 %.
 */
const POST_PEAK_FALLOFF_SCALE = 0.6;
/**
 * Minimum sliding-speed friction sensitivity (per m/s) applied to excess sliding velocity past peak slip (u > 1), so
 * compounds with near-zero config `speedSensitivity` still lose realistic grip in high-speed slides and lockups without
 * shifting their calibrated peak grip at u ≤ 1 (Pacejka, Tire and Vehicle Dynamics ch. 3.2.2).
 */
const MIN_POST_PEAK_SPEED_SENSITIVITY = 0.0025;

/** A brush tyre's constants, from its compound data (one per axle) */
export interface BrushTyre {
  /** tan(peak slip angle) at the reference load */
  tanPeak0: number;
  /** Change of tan(peak slip angle) per reference load of extra load */
  tanPeakPerRefLoad: number;
  peakLoadRefN: number;
  peakPressureGain: number;
  /** Lateral over longitudinal peak slip */
  longStiffnessMult: number;
  /** Combined-slip exponent */
  exponent: number;
  /** Extra fullness of the rising branch */
  fullness: number;
  /** Sliding level and its decay per unit of slip past the peak (0: the force holds its peak) */
  falloffLevel: number;
  falloffSpeed: number;
  /** Grip lost per m/s of sliding speed */
  speedSensitivity: number;
  /** The data's relaxation length (m) */
  relaxationLength: number;
}

/** The brush constants of a compound's model data; `tanPeakAngle` and `fz0` as the tyre runtime has them */
export function createBrushTyre(model: TyresModelData, tanPeakAngle: number, fz0: number): BrushTyre {
  const peakAngle = Math.atan(tanPeakAngle);
  const gain = model.peakSlipLoadGain ?? 0;
  return {
    tanPeak0: tanPeakAngle,
    tanPeakPerRefLoad: Math.tan((1 + gain) * peakAngle) - tanPeakAngle,
    peakLoadRefN: model.peakSlipLoadRefN ?? fz0,
    peakPressureGain: model.peakSlipPressureGain ?? 0,
    longStiffnessMult: model.longStiffnessMult ?? tanPeakAngle / Math.max(1e-3, model.slip_ratio_limit),
    exponent: model.combinedExponent && model.combinedExponent > 0 ? model.combinedExponent : 2,
    fullness: model.curveFullness ?? 0,
    falloffLevel: model.falloff_level,
    falloffSpeed: model.use_slip_falloff ? Math.max(0, model.falloff_slope) : 0,
    speedSensitivity: model.speedSensitivity ?? 0,
    relaxationLength: model.relaxationLengthY,
  };
}

/**
 * tan(peak slip angle) at load `fz` (N): linear in load about the reference load, scaled by the grip state `grip` (the
 * tyre's grip multipliers of temperature, wear, surface and water: 1 = full grip) and by the pressure over the optimum
 */
export function brushPeakSlipTan(t: BrushTyre, fz: number, grip: number, pressureRatio: number): number {
  const loaded = t.tanPeak0 + ((fz - t.peakLoadRefN) / t.peakLoadRefN) * t.tanPeakPerRefLoad;
  const peak = (loaded * (1 + PEAK_SLIP_GRIP_SHARE * (grip - 1))) / (1 + t.peakPressureGain * (pressureRatio - 1));
  return Math.max(MIN_PEAK_SLIP_SHARE * t.tanPeak0, peak);
}

/** Post-peak force share at normalised slip `u` (> 1): C¹-smooth rational decay toward `falloffLevel` */
function brushPostPeak(t: BrushTyre, u: number): number {
  if (t.falloffSpeed <= 0) return 1;
  const excess = u - 1;
  return t.falloffLevel + (1 - t.falloffLevel) / (1 + POST_PEAK_FALLOFF_SCALE * t.falloffSpeed * excess * excess);
}

/** Force share (1 at the peak) at slip `slip` for a peak slip `peak`, both in the tyre's slip units */
export function brushCurve(t: BrushTyre, slip: number, peak: number): number {
  const u = slip / peak;
  if (u <= 1) {
    const free = 1 - u;
    return 1 - free * free * free + t.fullness * 3 * u * free * free;
  }
  return brushPostPeak(t, u);
}

/** Slip stiffness at the origin of the curve, as force share per unit of slip, for a peak slip `peak` */
export function brushSlipStiffness(t: BrushTyre, peak: number): number {
  return (3 * (1 + t.fullness)) / peak;
}

export interface BrushForces {
  /** Longitudinal and lateral force as shares of μx·Fz and μy·Fz (the lateral one along the slip, + = toward +σy) */
  fx: number;
  fy: number;
  /** Normalised combined slip (1 = on the anisotropic combined-slip peak envelope) */
  slipNorm: number;
}

function pNorm(ax: number, ay: number, exp: number): number {
  return exp === 2 ? Math.hypot(ax, ay) : Math.pow(Math.pow(ax, exp) + Math.pow(ay, exp), 1 / exp);
}

/**
 * Combined-slip forces from the slip ratio `kappa` and tan(slip angle) `tanAlpha` (camber shift included) at a lateral
 * peak slip `peak`. Each axis is normalised by its own peak (`peak / longStiffnessMult` longitudinally, `peak`
 * laterally) so adhesion-to-sliding breakaway lies cleanly on the friction envelope; inside adhesion the elastic bristle
 * share acts along the anisotropic stress direction while the sliding share acts along the sliding-velocity direction.
 */
export function brushForces(t: BrushTyre, kappa: number, tanAlpha: number, peak: number, out: BrushForces): void {
  const rolling = Math.max(MIN_ROLLING_SHARE, 1 + kappa);
  const sx = kappa / rolling;
  const sy = tanAlpha / rolling;
  const peakX = peak / t.longStiffnessMult;
  const ux = sx / peakX;
  const uy = sy / peak;
  const u = pNorm(Math.abs(ux), Math.abs(uy), t.exponent);
  out.slipNorm = u;
  if (u < 1e-9) {
    out.fx = 0;
    out.fy = 0;
    return;
  }
  const s = pNorm(Math.abs(sx), Math.abs(sy), t.exponent);
  const dirSx = sx / s;
  const dirSy = sy / s;
  if (u <= 1) {
    const free = 1 - u;
    const fAdh = (1 + t.fullness) * 3 * u * free * free;
    const fSlide = u * u * (3 - 2 * u);
    out.fx = fAdh * (ux / u) + fSlide * dirSx;
    out.fy = fAdh * (uy / u) + fSlide * dirSy;
  } else {
    const fPost = brushPostPeak(t, u);
    out.fx = fPost * dirSx;
    out.fy = fPost * dirSy;
  }
}

/**
 * The tyre's lag (m) at load `fz` and normalised slip `slipNorm`: twice the relaxation length at small slip, longer
 * under load, coming down to the relaxation length itself as the patch starts to slide (a sliding tread follows at once)
 */
export function brushRelaxationLength(t: BrushTyre, fz: number, slipNorm: number): number {
  const small = RELAXATION_SMALL_SLIP_FACTOR * t.relaxationLength * (1 + RELAXATION_LOAD_GAIN * (fz / RELAXATION_LOAD_REF_N - 1));
  const k = Math.min(1, Math.max(0, slipNorm));
  return Math.max(0.25 * t.relaxationLength, small + (t.relaxationLength - small) * k);
}

/**
 * Grip multiplier for a sliding speed `slideMs` (m/s) at normalised combined slip `slipNorm` (default 1).
 * At or below peak slip (`slipNorm ≤ 1`) uses the compound's `speedSensitivity`; past peak slip, applies at least
 * `MIN_POST_PEAK_SPEED_SENSITIVITY` to the excess sliding speed above the peak-slip velocity so sliding rubber drops
 * grip realistically even on compounds with near-zero baseline speed sensitivity.
 */
export function brushSpeedGrip(t: BrushTyre, slideMs: number, slipNorm = 1): number {
  const base = t.speedSensitivity * slideMs;
  if (slipNorm <= 1 || t.speedSensitivity >= MIN_POST_PEAK_SPEED_SENSITIVITY) {
    return 1 / (1 + base);
  }
  const excessSlideMs = slideMs * (1 - 1 / slipNorm);
  return 1 / (1 + base + (MIN_POST_PEAK_SPEED_SENSITIVITY - t.speedSensitivity) * excessSlideMs);
}
