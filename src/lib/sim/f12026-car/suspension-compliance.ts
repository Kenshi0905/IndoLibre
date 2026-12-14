/**
 * Suspension bushing & upright elastokinematic compliance (`src/lib/sim/f12026-car/suspension-compliance.ts`).
 *
 * Models filtered (~15 ms) deflection of suspension links, bushings, and uprights under contact-patch forces
 * (Milliken RCVD §17.8, Gillespie Ch. 6):
 * - Lateral camber compliance (`camberRadPerN`): cornering lateral force `Fy` pushes the bottom of the tyre toward the
 *   inside of the turn, tilting the top of the wheel outward (`-camberRadPerN * fy` in `+left` camber coordinates) so
 *   the loaded outer wheel loses negative camber under cornering load.
 * - Rear lateral toe compliance (`latToeRadPerN`): cornering force `Fy` steers rear wheels slightly into the turn
 *   (`+latToeRadPerN * fy` in `+left` steer coordinates = passive toe-in on the loaded outer rear wheel, compliance
 *   understeer).
 * - Rear longitudinal toe compliance (`longToeRadPerN`): braking (`Fx < 0`) pulls the upright rearward around its
 *   inboard bushings to toe out, while traction (`Fx > 0`) toes in (`(isLeft ? -1 : 1) * longToeRadPerN * fx`).
 */

import type { AxleSuspensionData } from './F12026CarConfig';

const DEG2RAD = Math.PI / 180;

/** First-order filter time constant for bushing compliance (s): keeps the tyre-force feedback loop stable at 2 kHz. */
export const SUSPENSION_COMPLIANCE_TAU_S = 0.015;

export interface AxleComplianceCoefficients {
  /** Camber deflection per newton of lateral force Fy (rad/N, >= 0). */
  readonly camberRadPerN: number;
  /** Rear lateral toe deflection per newton of Fy (rad/N, + = steers into turn / compliance understeer). */
  readonly latToeRadPerN: number;
  /** Rear longitudinal toe-in deflection per newton of Fx (rad/N, + = toes out under braking Fx < 0). */
  readonly longToeRadPerN: number;
  /** True when any compliance term on this axle is non-zero. */
  readonly active: boolean;
}

export interface WheelComplianceState {
  /** Filtered camber deflection in `+left` road-relative camber coordinates (rad). */
  camberComplianceRad: number;
  /** Filtered rear toe deflection in `+left` wheel-steer coordinates (rad; 0 on front wheels). */
  rearToeComplianceRad: number;
}

/** Convert an axle's optional deg/kN compliance parameters to SI (rad/N). */
export function resolveAxleCompliance(spec: AxleSuspensionData, isFront: boolean): AxleComplianceCoefficients {
  const camberRadPerN = ((spec.camberComplianceDegPerKN ?? 0) * DEG2RAD) / 1000;
  const latToeRadPerN = isFront ? 0 : ((spec.latToeComplianceDegPerKN ?? 0) * DEG2RAD) / 1000;
  const longToeRadPerN = isFront ? 0 : ((spec.longToeComplianceDegPerKN ?? 0) * DEG2RAD) / 1000;
  const active = camberRadPerN !== 0 || latToeRadPerN !== 0 || longToeRadPerN !== 0;
  return { camberRadPerN, latToeRadPerN, longToeRadPerN, active };
}

/**
 * Step one wheel's filtered bushing compliance states over substep `h` (s).
 * Allocation-free and fast-exits when the axle has no configured compliance.
 */
export function stepWheelCompliance(
  state: WheelComplianceState,
  coeff: AxleComplianceCoefficients,
  isLeft: boolean,
  fx: number,
  fy: number,
  h: number
): void {
  if (!coeff.active) return;
  const alpha = Math.min(1, h / SUSPENSION_COMPLIANCE_TAU_S);
  if (coeff.camberRadPerN !== 0) {
    const targetCamber = -coeff.camberRadPerN * fy;
    state.camberComplianceRad += (targetCamber - state.camberComplianceRad) * alpha;
  }
  if (coeff.latToeRadPerN !== 0 || coeff.longToeRadPerN !== 0) {
    const toeInLong = coeff.longToeRadPerN * fx;
    const targetSteer = coeff.latToeRadPerN * fy + (isLeft ? -1 : 1) * toeInLong;
    state.rearToeComplianceRad += (targetSteer - state.rearToeComplianceRad) * alpha;
  }
}
