/**
 * The GT-Like running order's gap bars and arrows: how long a row's bar is for its gap, and whether that gap shrank or
 * grew over the last lap. Pure, so scripts/verify/verify-gt-like-hud.ts checks it headlessly.
 *
 * The gaps are sampled at fixed points round the player's lap (`GAP_TREND_SLOTS` of them). Passing a point, each car's
 * gap is compared with the one it had at the same point a lap earlier; that comparison stands until the next point,
 * with the live gap in place of the one sampled, so the arrow follows the gap as it moves.
 */

/** Points round the lap where the gaps are sampled */
export const GAP_TREND_SLOTS = 16;
/** A gap that moved less than this over the lap reads as steady (s), as the split gaps do */
export const GAP_STEADY_S = 0.05;
/** The gap that fills a bar (s): the bar grows on a log scale up to it */
export const GAP_BAR_FULL_S = 10;

const LOG_FULL = Math.log1p(GAP_BAR_FULL_S);

/** A row's bar length (0..1) for its gap (s, either sign): a log scale, so tenths read near and tens of seconds still fit */
export function gapBarFraction(gapS: number): number {
  if (!Number.isFinite(gapS)) return 0;
  return Math.min(1, Math.log1p(Math.abs(gapS)) / LOG_FULL);
}

/** "closing": the gap is smaller than a lap ago, "opening": larger, "steady": within `GAP_STEADY_S`; null: no lap yet */
export type GapTrend = "closing" | "opening" | "steady" | null;

interface CarSamples {
  /** The gap at each point (s), and the player's lap it was taken on (−1: none) */
  gap: Float64Array;
  lap: Int32Array;
  /** The gap a lap before at the point last passed (NaN: none) */
  ref: number;
}

/**
 * Follows each car's gap to the player round the lap. One per layout, kept across frames; `sample` is cheap enough to
 * call every frame (it only writes when the player passes a point) and allocates only for a car it has not seen.
 */
export class GapTrendTracker {
  private cars = new Map<string, CarSamples>();
  private slot = -1;
  private run: number | null = null;

  /**
   * One frame: the run (a new one forgets everything), the player's race distance in laps (1.25 = a quarter into the
   * second lap), and each car's gap to the player (s), by its code
   */
  sample(run: number, playerLaps: number, codes: readonly string[], gaps: readonly number[]): void {
    if (run !== this.run) {
      this.run = run;
      this.cars.clear();
      this.slot = -1;
    }
    if (!Number.isFinite(playerLaps) || playerLaps < 0) return;
    const abs = Math.floor(playerLaps * GAP_TREND_SLOTS);
    if (abs === this.slot) return;
    // Backwards (a reset to the grid) starts the samples over
    if (abs < this.slot) this.cars.clear();
    this.slot = abs;
    const lap = Math.floor(abs / GAP_TREND_SLOTS);
    const at = abs % GAP_TREND_SLOTS;
    for (let i = 0; i < codes.length; i++) {
      const g = gaps[i];
      if (!Number.isFinite(g)) continue;
      let c = this.cars.get(codes[i]);
      if (!c) {
        c = { gap: new Float64Array(GAP_TREND_SLOTS), lap: new Int32Array(GAP_TREND_SLOTS).fill(-1), ref: NaN };
        this.cars.set(codes[i], c);
      }
      // The same point exactly a lap ago, or nothing (a point skipped, a car that joined later)
      c.ref = lap > 0 && c.lap[at] === lap - 1 ? c.gap[at] : NaN;
      c.gap[at] = g;
      c.lap[at] = lap;
    }
  }

  /** Whether this car's gap (s, now) shrank or grew against the same point a lap ago */
  trend(code: string, gapNowS: number): GapTrend {
    const c = this.cars.get(code);
    if (!c || !Number.isFinite(c.ref) || !Number.isFinite(gapNowS)) return null;
    const change = Math.abs(gapNowS) - Math.abs(c.ref);
    if (Math.abs(change) < GAP_STEADY_S) return "steady";
    return change < 0 ? "closing" : "opening";
  }
}
