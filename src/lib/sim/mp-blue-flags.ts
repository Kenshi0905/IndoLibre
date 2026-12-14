/**
 * Blue flags in a race between people, as the player's own client shows them: the player's blue flag, judged from
 * the race distances every car reports with the offline rule and its thresholds (blue-flags.ts `BlueFlagJudge`), and,
 * for the player catching a car a lap or more down, a "lapped car ahead" call.
 *
 * The flag here only shows. Race control (the race server's, or a room host's: steward/blue-flag-rule.ts) counts the
 * same way and makes the warning and the penalties; the warning shown here is the same count's, so it comes up when
 * race control's does. In a room without race control the flag still shows, with no penalty behind it.
 *
 * No three.js, no DOM.
 */
import { BLUE_FLAG_PASSED_M, BlueFlagJudge, type BlueFlagCar } from './blue-flags';

/** "Lapped car ahead": a car a lap or more down this close ahead on the road (m), and this close in time (s) */
export const LAPPED_AHEAD_SHOW_M = 150;
export const LAPPED_AHEAD_SHOW_S = 2.5;
/** …and gone once it is further than this (m, s), or the player has passed it */
export const LAPPED_AHEAD_CLEAR_M = 200;
export const LAPPED_AHEAD_CLEAR_S = 3.5;

/** Another car in the race, as this client sees it */
export interface BlueFlagRival {
  id: string;
  /** Race distance, where it is drawn (m) */
  distM: number;
  speedMs: number;
  /**
   * Flags nobody and is no lapped car to call: finished, retired, silent or stale, in the pit lane, off the track, or a
   * hazard by its own word
   */
  exempt: boolean;
}

/** (d mod L) in [0, L) */
const lapMod = (d: number, L: number) => ((d % L) + L) % L;
/** d wrapped into [-L/2, L/2) */
const wrapHalf = (d: number, L: number) => lapMod(d + L / 2, L) - L / 2;

export class OnlineBlueFlags {
  private readonly judge = new BlueFlagJudge();
  private readonly cars: BlueFlagCar[] = [];
  /** The car lapping the player under its blue flag, and whether race control has warned the player by now */
  blueFlag: string | null = null;
  warned = false;
  /** The lapped car the player is catching */
  lappedAhead: string | null = null;

  reset(): void {
    this.judge.reset();
    this.blueFlag = null;
    this.warned = false;
    this.lappedAhead = null;
  }

  /**
   * One frame. `active`: the player races (lights out, not yet flagged, not in the pit lane, no formation); otherwise
   * nothing is shown
   */
  update(dtS: number, me: { distM: number; speedMs: number }, rivals: readonly BlueFlagRival[], lapLengthM: number, active: boolean): void {
    const L = lapLengthM;
    if (!active || !(L > 0)) {
      this.reset();
      return;
    }
    this.cars.length = 0;
    for (const r of rivals) {
      this.cars.push({ code: r.id, distM: r.distM, behindM: lapMod(me.distM - r.distM, L), speedMs: Math.max(0, r.speedMs), exempt: r.exempt });
    }
    // Its warning and penalty events are race control's to call: only the flag is taken here
    this.judge.update(dtS, me.distM, L, this.cars, true);
    const flag = this.judge.active;
    this.blueFlag = flag?.code ?? null;
    this.warned = flag?.warned ?? false;

    const speed = Math.max(5, me.speedMs);
    let best: { id: string; aheadM: number } | null = null;
    for (const r of rivals) {
      if (r.exempt || me.distM - r.distM < 0.5 * L) continue;
      const aheadM = wrapHalf(r.distM - me.distM, L);
      const show = aheadM > 0 && aheadM <= LAPPED_AHEAD_SHOW_M && aheadM / speed <= LAPPED_AHEAD_SHOW_S;
      // Kept while alongside, until the player is past it
      const keep = r.id === this.lappedAhead && aheadM > -BLUE_FLAG_PASSED_M && aheadM <= LAPPED_AHEAD_CLEAR_M && aheadM / speed <= LAPPED_AHEAD_CLEAR_S;
      if (!show && !keep) continue;
      if (!best || aheadM < best.aheadM) best = { id: r.id, aheadM };
    }
    this.lappedAhead = best?.id ?? null;
  }
}
