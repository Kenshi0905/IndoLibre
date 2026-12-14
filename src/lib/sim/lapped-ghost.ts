/**
 * A lapped car and the car lapping it pass through each other, and see each other see-through, while they are close
 * on the road: from the lapper coming within the blue flag's reach behind (blue-flags.ts, 90 m) until it is clear
 * ahead, or has dropped back out of reach. A lapped car can neither hold the leader up by contact nor be punted off
 * by it, and nobody is judged for a touch between the two.
 *
 * Each car's client resolves its own car's contacts, so both ends must agree. They judge the pair from the same race
 * distances (each car's own, and the other's as drawn), and both margins are tens of metres from where two cars can
 * touch: wherever they could touch, both see the pair ghosted.
 *
 * No three.js, no DOM.
 */
import { BLUE_FLAG_CLEAR_M, BLUE_FLAG_SHOW_M } from './blue-flags';

/** Ghosted from the lapper this far behind the lapped car on the road (m) to this far ahead of it */
export const LAPPED_GHOST_BEHIND_M = BLUE_FLAG_SHOW_M;
export const LAPPED_GHOST_AHEAD_M = 15;
/** …and solid again once it is further behind than this, or further ahead than this (m) */
export const LAPPED_GHOST_CLEAR_BEHIND_M = BLUE_FLAG_CLEAR_M;
export const LAPPED_GHOST_CLEAR_AHEAD_M = 40;

/** (d mod L) in [0, L) */
const lapMod = (d: number, L: number) => ((d % L) + L) % L;

/**
 * How far the car lapping is ahead of the lapped car on the road (m; negative: behind it), for two cars at race
 * distances `distA` and `distB` on a lap of `lapLengthM`; null when neither is half a lap or more ahead of the other
 */
export function lappingGapM(distA: number, distB: number, lapLengthM: number): number | null {
  const L = lapLengthM;
  if (!(L > 0) || !Number.isFinite(distA) || !Number.isFinite(distB)) return null;
  const lead = Math.abs(distA - distB);
  if (lead < 0.5 * L) return null;
  return lapMod(lead + L / 2, L) - L / 2;
}

/** The pairs ghosted now, each with its hysteresis */
export class LappedGhosts {
  private readonly on = new Set<string>();

  reset(): void {
    this.on.clear();
  }

  /** Cars `a` and `b` at race distances `distA` and `distB` pass through each other now */
  ghosted(a: string, distA: number, b: string, distB: number, lapLengthM: number): boolean {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const gap = lappingGapM(distA, distB, lapLengthM);
    const was = this.on.has(key);
    const now =
      gap !== null &&
      ((gap >= -LAPPED_GHOST_BEHIND_M && gap <= LAPPED_GHOST_AHEAD_M) || (was && gap >= -LAPPED_GHOST_CLEAR_BEHIND_M && gap <= LAPPED_GHOST_CLEAR_AHEAD_M));
    if (now) this.on.add(key);
    else if (was) this.on.delete(key);
    return now;
  }
}
