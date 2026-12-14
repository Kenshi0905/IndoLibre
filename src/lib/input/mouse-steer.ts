/**
 * Mouse steering: the pointer's distance left or right of the middle of the window turns the wheel (drive-session.ts),
 * with a slight curve for finer control near the middle. `travel` is how far from the middle full lock is, as a share
 * of half the window's width: 0.65 (the centre 65 % of the window spans lock to lock, as it always did) unless the
 * player sets it (Controls > Keyboard > Mouse, Steering travel; lower is more sensitive: #376)
 */
export const MOUSE_STEER_TRAVEL_MIN = 0.2;
export const MOUSE_STEER_TRAVEL_MAX = 1;
export const MOUSE_STEER_TRAVEL_DEFAULT = 0.65;
/** Finer near the middle: the steering is the pointer's share of the travel to this power */
const MOUSE_STEER_CURVE = 1.18;

/** The steering (-1 full left .. 1 full right) for a pointer at `clientX` in a window `windowWidth` wide */
export function mouseSteerFromPointer(clientX: number, windowWidth: number, travel: number): number {
  const w = Math.max(1, windowWidth);
  const t = Number.isFinite(travel) ? Math.min(MOUSE_STEER_TRAVEL_MAX, Math.max(MOUSE_STEER_TRAVEL_MIN, travel)) : MOUSE_STEER_TRAVEL_DEFAULT;
  const x = Math.min(1, Math.max(-1, ((clientX / w) * 2 - 1) / t));
  return Math.sign(x) * Math.pow(Math.abs(x), MOUSE_STEER_CURVE);
}
