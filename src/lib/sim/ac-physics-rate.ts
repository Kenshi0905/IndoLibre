/**
 * Assetto Corsa's physics step rate, for reading the per-step values in its car data: 333 Hz, a 3 ms step, as the
 * game's modding documentation gives it (ACC documents its own lag filters per 3 ms step too) [spec]. Its lag filters
 * work per step: a turbo's LAG_UP / LAG_DN is the share of the gap to the boost asked for that the boost keeps each
 * step, so it closes (1 − lag) of the gap 333 times a second
 */
export const AC_PHYSICS_HZ = 333;

/**
 * The time constant (s) of an Assetto Corsa per-step lag `lag` (the share of the gap kept each physics step):
 * 1 / ((1 − lag) · 333), rounded to 0.1 ms. A lag of 1 or more would never close the gap, so it is held to 0.9999; a lag
 * of 0 or less (or none in the data) closes it in one step
 */
export function acLagSeconds(lag: number): number {
  const kept = Math.min(0.9999, Math.max(0, lag));
  return Number((1 / ((1 - kept) * AC_PHYSICS_HZ)).toFixed(4));
}
