/**
 * One ABS scale for every car: an ABS level asks for the same braking slip on each car, as a share of its own tyre's
 * peak brake slip as the tyre is then (warm or cold, dry or wet), so ABS 3 on a GT3 and ABS 3 on a road car or an F1
 * car intervene alike. As on a GT3's switch:
 *
 * - ABS 1 (1.6 × the peak): barely there, it catches a locking wheel only
 * - ABS 2–4 (1.2–0.93 ×): dry race settings, ABS 3 (0.98 ×) the AMG GT3's map that holds the fronts at the reference
 *   telemetry's slip (`AMG_GT3_ELECTRONICS`)
 * - ABS 5–7 (0.88–0.8 ×): a damp or bumpy track, worn tyres
 * - ABS 8–12 (0.76–0.6 ×): rain, where the wheel runs past its target before the valve catches it
 *
 * Measured on a flat pad (`scripts/cars/abs-levels-report.ts`), every car stops shortest at 0.9–1.1 × its peak in the
 * dry and at 0.6–0.8 × in heavy rain. The presets: TC + ABS takes ABS 3, Full ABS 6 (0.84 ×, within about 2 % of the
 * shortest stop dry and wet, with more steering left), unless the car's own ABS works earlier; Pro keeps a car's own.
 *
 * Pure, no DOM and no three.js: the setup codes and the lap checks read it.
 */
import type { VehicleModelId } from "@/types/f1";

/** Each level's slip target as a share of the tyre's peak brake slip, levels 1 to 12 */
export const ABS_LEVEL_PEAK_SHARE: readonly number[] = [1.6, 1.2, 0.98, 0.93, 0.88, 0.84, 0.8, 0.76, 0.72, 0.68, 0.64, 0.6];

/**
 * Dry slip-target peak shares for non-factory driver-aid ABS (cars whose `pro` preset has `absLevel === 0`).
 * Capped well below peak (`0.84 ×` at ABS 1 down to `0.42 ×` at ABS 12) and strictly falling across levels 1–12 so
 * holding 100% brake into a driver aid stays lock-free and monotonic without ever matching skilled threshold braking
 * at the brush tyre crest.
 */
export const NON_FACTORY_ABS_PEAK_SHARE: readonly number[] = [
  0.84, 0.79, 0.74, 0.7, 0.66, 0.62, 0.58, 0.55, 0.52, 0.48, 0.45, 0.42,
];

/**
 * The ABS scale a saved level is on. 2: this one. A level saved without it (a garage preset, a setup code or a lap's
 * setup from before the scale) is on its car's own old switch positions, which `absLevelOnScale` converts
 */
export const ABS_SCALE = 2;

/**
 * Each car's old ABS level (0–12) as a level on this scale: the level whose share of the front tyre's peak is nearest
 * the old one's (a tie goes to the more intrusive), so a saved setup keeps the braking it had. 0 stays off.
 * `verify-abs-levels` checks it against the cars' old tables (`CarElectronicsProfile.absLevels`, and the AMG's maps)
 */
export const OLD_ABS_LEVEL_ON_SCALE: Readonly<Record<VehicleModelId, readonly number[]>> = {
  lc26: [0, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 3, 5],
  lc25: [0, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 3, 5],
  "f12026-car": [0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 3, 4],
  "amg-gt3": [0, 3, 3, 3, 3, 4, 4, 4, 5, 5, 2, 3, 3],
  "lc-gt3": [0, 3, 3, 3, 3, 4, 4, 4, 5, 5, 2, 3, 3],
  liana: [0, 6, 7, 9, 10, 11, 12, 12, 12, 12, 12, 12, 12],
  "mtr-496r": [0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 3, 5, 8],
  "zonda-c12r": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "ligier-jsp4": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "lc-lmdh": [0, 1, 1, 1, 1, 1, 2, 2, 2, 3, 5, 7, 10],
  "nissan-r33-jgtc": [0, 1, 1, 1, 2, 2, 2, 3, 4, 6, 8, 11, 12],
  "nissan-r32-jtcc": [0, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3],
  "bmw-m1-procar": [0, 2, 2, 2, 2, 3, 3, 3, 4, 4, 5, 6, 8],
  "vw-scirocco-gtx": [0, 2, 3, 3, 3, 4, 4, 5, 6, 7, 8, 9, 10],
  "chaparral-2d": [0, 3, 3, 3, 4, 5, 5, 6, 7, 8, 9, 9, 10],
  "chaparral-2d-67": [0, 3, 3, 3, 4, 5, 5, 6, 7, 8, 9, 9, 10],
  "porsche-934-rsr": [0, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3],
  "copa-montana": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "f1-2007": [0, 2, 2, 2, 2, 2, 2, 3, 3, 4, 5, 6, 8],
  // Built on this scale: no old levels to convert
  cat04: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "bmw-m6-gt3": [0, 1, 1, 1, 1, 1, 1, 1, 2, 2, 3, 4, 6],
  "mx5-gt4": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "aston-vantage-gte": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "porsche-911-rsr": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "ferrari-488-gte": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "nissan-gtr-gt1": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "audi-r8-hit": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "oreca-07": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "vanwall-680": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  ka100: [0, 1, 1, 2, 2, 2, 2, 3, 4, 6, 9, 11, 12],
};

/** A saved ABS level on this scale: as it is when saved on it (`scale` = `ABS_SCALE`), else converted from the car's old */
export function absLevelOnScale(vehicle: VehicleModelId, level: number, scale: unknown): number {
  if (scale === ABS_SCALE) return level;
  const map = OLD_ABS_LEVEL_ON_SCALE[vehicle];
  const old = Math.max(0, Math.min(12, Math.round(level)));
  return map ? map[old] : old;
}
