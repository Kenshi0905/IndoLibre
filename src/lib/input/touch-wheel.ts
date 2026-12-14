/**
 * On-screen touch steering wheel angle math (discussion #330), kept pure with no DOM so the verify suite can test
 * wrapping across ±π, sensitivity scaling, dead-radius protection and lock clamping.
 */

/** Wheel rotation (degrees each way) for full steering lock at 100 % touch steering sensitivity */
export const TOUCH_WHEEL_LOCK_DEG = 135;
/** Visual rotation (degrees each way) shown on the on-screen rim at full lock */
export const TOUCH_WHEEL_VISUAL_MAX_DEG = 135;
/** Minimum distance from the wheel centre (px) before pointer angle changes steer, avoiding hub flip jitter */
export const TOUCH_WHEEL_MIN_RADIUS_PX = 12;

const RAD_TO_DEG = 180 / Math.PI;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Full-lock rotation angle (degrees each way) for a given sensitivity multiplier (0.5..2.0) */
export function wheelLockDeg(sensitivity = 1): number {
  const s = Number.isFinite(sensitivity) ? clamp(sensitivity, 0.5, 2) : 1;
  return TOUCH_WHEEL_LOCK_DEG / s;
}

/** Shortest signed angle delta in degrees between two pointer angles in radians */
export function deltaAngleDeg(prevRad: number, nextRad: number): number {
  let d = nextRad - prevRad;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d * RAD_TO_DEG;
}

/**
 * Advances the accumulated wheel angle (degrees, clockwise positive = steer right) from one pointer move,
 * clamped to ±maxLockDeg so the player never has to unwind past full lock.
 */
export function stepWheelAngleDeg(prevDeg: number, prevRad: number, nextRad: number, maxLockDeg: number): number {
  if (!Number.isFinite(prevDeg) || !Number.isFinite(prevRad) || !Number.isFinite(nextRad) || !Number.isFinite(maxLockDeg) || maxLockDeg <= 0) {
    return 0;
  }
  return clamp(prevDeg + deltaAngleDeg(prevRad, nextRad), -maxLockDeg, maxLockDeg);
}

/** Normalized steering output −1..1 from wheel angle and full-lock angle */
export function wheelAngleToSteer(angleDeg: number, maxLockDeg: number): number {
  if (!Number.isFinite(angleDeg) || !Number.isFinite(maxLockDeg) || maxLockDeg <= 0) return 0;
  return clamp(angleDeg / maxLockDeg, -1, 1);
}
