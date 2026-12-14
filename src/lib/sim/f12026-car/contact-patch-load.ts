/**
 * Contact-patch lateral load distribution, lateral carcass compliance and overturning moment (`Mx`) for
 * `VehiclePhysics`.
 *
 * Across the three tread strips (inner / middle / outer), vertical load shifts with:
 * - camber leaning toward the car (`camberInRad > 0`, negative camber) onto the inner strip,
 * - lateral force (`fyInOverFz = inward · Fy / Fz > 0` on a cornering outside tyre) rolling the contact patch onto the
 *   outer shoulder so optimal negative static camber flattens the patch during high-g cornering (Milliken, Race Car
 *   Vehicle Dynamics ch. 2; Pacejka, Tire and Vehicle Dynamics ch. 4.3.2),
 * - inflation pressure over the optimum and belt centrifugal growth crowning load onto the middle strip.
 *
 * The overturning moment `Mx` about the wheel's forward axis combines physical lateral carcass deflection
 * (`y_c = Fy / k_lat`, with `k_lat = C_Fα / σ_y0` from stretched-string theory, Pacejka ch. 3 & 7) and the contact-patch
 * vertical pressure centroid from the band load shares. Applying `Mx` to both the kingpin and the chassis roll torque
 * captures effective track narrowing under lateral carcass deflection.
 */

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Shift of contact pressure onto the inner strip per radian of camber leaning toward the car, and its limit */
export const STRIP_CAMBER_SHIFT = 6.5;
export const STRIP_CAMBER_SHIFT_MAX = 0.26;
/** Shift of contact pressure onto the outer strip per unit of inboard lateral force ratio `inward · Fy / Fz` */
export const STRIP_LATERAL_SHIFT = 0.14;
/** Limit on combined camber + lateral shoulder shift (matches `STRIP_CAMBER_SHIFT_MAX`) */
export const STRIP_SHOULDER_SHIFT_MAX = 0.26;
/** Shift onto the middle strip per metre of belt centrifugal growth, and its limits (− unloads the middle) */
const STRIP_CENTRIFUGAL_CROWN_PER_M = 12;
const STRIP_CROWN_MIN = -0.2;
const STRIP_CROWN_MAX = 0.22;

/** Floor on lateral carcass stiffness (N/m) so deflection stays bounded at tiny vertical load */
const MIN_CARCASS_LAT_STIFFNESS_NM = 60_000;
/** Limit on lateral carcass deflection as a share of section width */
const MAX_CARCASS_DEFLECTION_WIDTH_SHARE = 0.25;
/**
 * Pressure-centroid lever arm as a share of section width per unit of `(innerShare − outerShare)`:
 * at full camber shift (`s0 − s2 ≈ 0.52`), yields `≈ 0.031 × width` (≈ 9.5 mm on a 305 mm flat-tread racing slick,
 * consistent with Pacejka overturning camber factor q_sx2 ≈ 0.5).
 */
const PATCH_PRESSURE_CENTROID_WIDTH_SHARE = 0.06;
/** Overall clamp on contact-patch lateral offset as a share of section width */
const MAX_CP_SHIFT_WIDTH_SHARE = 0.45;

/**
 * Compute inner / middle / outer contact-strip load shares (summing to 1) into `out`.
 *
 * `camberInRad > 0` (negative camber, top leaning inboard) loads the inner strip (`out[0]`); `fyInOverFz > 0` (inboard
 * lateral force on the loaded outside tyre) shifts load toward the outer strip (`out[2]`), counteracting negative
 * static camber in corners. Inflation over optimum (`crownGain`) and belt centrifugal growth (`growthM`) crown load onto
 * the middle strip (`out[1]`).
 */
export function computeContactBandLoadShares(
  out: [number, number, number],
  camberInRad: number,
  pressurePsi: number,
  optimalPsi: number,
  crownGain: number,
  growthM: number,
  camberShift = STRIP_CAMBER_SHIFT,
  fyInOverFz = 0
): void {
  const dCam = clamp(camberInRad * camberShift, -STRIP_CAMBER_SHIFT_MAX, STRIP_CAMBER_SHIFT_MAX);
  // Scale lateral strip shift proportionally when a compound specifies a gentler `stripCamberShift`
  const latGain = STRIP_LATERAL_SHIFT * Math.min(1, Math.max(0, camberShift) / STRIP_CAMBER_SHIFT);
  const dShoulder = clamp(dCam - fyInOverFz * latGain, -STRIP_SHOULDER_SHIFT_MAX, STRIP_SHOULDER_SHIFT_MAX);
  const pRel = optimalPsi > 0 ? (pressurePsi - optimalPsi) / optimalPsi : 0;
  const dCrown = clamp(crownGain * pRel + STRIP_CENTRIFUGAL_CROWN_PER_M * growthM, STRIP_CROWN_MIN, STRIP_CROWN_MAX);
  const s1 = clamp(1 / 3 + dCrown, 0.14, 0.62);
  const s0 = clamp((1 - s1) / 2 + dShoulder, 0.06, 0.8);
  const s2 = Math.max(0.06, 1 - s0 - s1);
  const sum = s0 + s1 + s2;
  out[0] = s0 / sum;
  out[1] = s1 / sum;
  out[2] = s2 / sum;
}

/**
 * Physical lateral carcass stiffness `k_lat = C_Fα / σ_y0` (N/m) from cornering stiffness `cfa` (N/rad) and small-slip
 * lateral relaxation length `sigmaYSmallSlip` (m).
 */
export function computeLateralCarcassStiffness(cfa: number, sigmaYSmallSlip: number): number {
  if (!(cfa > 0) || !(sigmaYSmallSlip > 1e-4)) return MIN_CARCASS_LAT_STIFFNESS_NM;
  return Math.max(MIN_CARCASS_LAT_STIFFNESS_NM, cfa / sigmaYSmallSlip);
}

/**
 * Lateral carcass deflection `y_c = Fy / k_lat` (m, + = along wheel left `_lw`) bounded to `±25 %` of section width.
 */
export function computeLateralCarcassDeflectionM(
  fy: number,
  widthM: number,
  cfa: number,
  sigmaYSmallSlip: number
): number {
  const kLat = computeLateralCarcassStiffness(cfa, sigmaYSmallSlip);
  const maxDefl = MAX_CARCASS_DEFLECTION_WIDTH_SHARE * widthM;
  return clamp(fy / kLat, -maxDefl, maxDefl);
}

/**
 * Overturning moment `Mx` (Nm, right-hand rule about wheel forward `_fw`: + rolls top right / outward in a left turn).
 *
 * Combines:
 * 1. Lateral carcass deflection `y_c` in the direction of `Fy` (inboard on the outside tyre, reducing effective track
 *    arm and adding outward roll moment), and
 * 2. Contact-patch vertical pressure centroid from `(innerShare − outerShare)` along the inboard direction (`inwardSign`:
 *    −1 for left wheel, +1 for right wheel along `_lw`).
 */
export function computeOverturningMomentNm(
  fz: number,
  fy: number,
  widthM: number,
  inwardSign: number,
  bandShares: ArrayLike<number>,
  cfa: number,
  sigmaYSmallSlip: number
): number {
  if (!(fz > 0)) return 0;
  const yCarcassLeft = computeLateralCarcassDeflectionM(fy, widthM, cfa, sigmaYSmallSlip);
  const yPressureLeft = inwardSign * (bandShares[0] - bandShares[2]) * PATCH_PRESSURE_CENTROID_WIDTH_SHARE * widthM;
  const maxShift = MAX_CP_SHIFT_WIDTH_SHARE * widthM;
  const yCpShift = clamp(yCarcassLeft + yPressureLeft, -maxShift, maxShift);
  return fz * yCpShift;
}
