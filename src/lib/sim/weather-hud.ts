/**
 * The water depth the weather readout carries to the HUD (mm).
 *
 * The sim's own depth moves a hundredth of a millimetre at a time and the readout is sampled twice a second, so in
 * rain every sample was a new readout: the root simulator re-rendered, and with it the whole HUD, two times a second
 * for a number no screen ever shows. Nothing reads the depth as a number; every reader sorts it into a band:
 *
 *  - dry / damp / wet / flooded at 0.03, 0.14 and 1.1 mm (the weather badge's `surface`, `trackSurfaceState` for the
 *    third-party layouts, and the Conditions panel's `trackStateLabel`);
 *  - the GT-Like strip's drying icon over 0.03 mm, and the pre-race show's wet track over 0.3 mm;
 *  - the HUD's tyre call, through `recommendedCompound`: intermediates over `LOW_GRIP_DECLARED_MM`, full wets over
 *    `FULL_WETS_MM`.
 *
 * So the readout is rounded to a tenth of a millimetre and then held between the same two of those depths as the
 * sim's own. Every one of those words, icons and calls stays exactly what it was, while the HUD is handed a new
 * number roughly eight times less often. Readers disagree at a depth itself (the surface word counts 0.03 mm as damp,
 * the drying icon counts it as dry), so a depth sitting exactly on one is passed through untouched and the bands
 * between them are open at both ends: a band with no tenth of its own reads as its middle, which is why the readout
 * is sometimes 0.17 or 1.125 mm. The depth the road, the tyres and the spray are drawn from is the sim's own,
 * untouched: this is the badge's figure alone. scripts/verify/verify-hud-commit.ts checks every reader against it.
 */
import { FULL_WETS_MM, LOW_GRIP_DECLARED_MM } from "./wet-tyres";

/** Steps per millimetre the readout moves in */
const STEPS_PER_MM = 10;

/** The step the readout moves in (mm) */
export const HUD_WATER_STEP_MM = 1 / STEPS_PER_MM;

/**
 * Every depth (mm) at which a reader of the readout changes its mind, in order. A quantised depth is either one of
 * these exactly, or strictly between the same two of them as the depth it came from.
 */
export const HUD_WATER_EDGES_MM: readonly number[] = [0.03, 0.14, LOW_GRIP_DECLARED_MM, 0.3, 1.1, FULL_WETS_MM];

/**
 * The band `waterMm` falls in: `[lo, hi]` of {@link HUD_WATER_EDGES_MM}, open at both ends except at the dry end
 * (nothing changes its mind at no water at all). A depth sitting on an edge gets that edge for both.
 */
export function hudWaterBand(waterMm: number): readonly [number, number] {
  let lo = 0;
  for (const edge of HUD_WATER_EDGES_MM) {
    if (waterMm === edge) return [edge, edge];
    if (waterMm < edge) return [lo, edge];
    lo = edge;
  }
  return [lo, Infinity];
}

/** Guards against a tenth landing on a band's own edge through floating point */
const SLACK = 1e-9;

/** The water depth for the HUD readout: `waterMm` to a tenth of a millimetre, held inside its own band */
export function quantizeHudWaterMm(waterMm: number): number {
  if (!Number.isFinite(waterMm)) return 0;
  const mm = Math.max(0, waterMm);
  const [lo, hi] = hudWaterBand(mm);
  if (lo === hi) return lo;
  // The tenths this band may read as: past its floor (the dry end starts at no water), short of its ceiling
  const floor = lo === 0 ? 0 : Math.floor(lo * STEPS_PER_MM + SLACK) + 1;
  const ceiling = hi === Infinity ? Infinity : Math.ceil(hi * STEPS_PER_MM - SLACK) - 1;
  // A band narrower than a tenth has none of its own, and reads as its middle
  if (floor > ceiling) return (lo + hi) / 2;
  return Math.min(ceiling, Math.max(floor, Math.round(mm * STEPS_PER_MM))) / STEPS_PER_MM;
}
