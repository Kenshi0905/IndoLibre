/**
 * One traction-control scale for every car: a TC level asks for the same wheelspin on each car, as a share of its own
 * tyre's peak drive slip, so TC 3 on a GT3 and TC 3 on a road car or an F1 car intervene alike. As on a GT3's switch:
 *
 * - TC 1: barely there, it catches big wheelspin only. As each real car's switch does: on a car that races on TC, its
 *   data's loosest position (the AMG GT3's 19 %, 1.67 × its peak; the M6's 20 %, 2 ×; the 2007 F1 car's 17 %, 1.7 ×),
 *   but never under 1.4 ×, so it stays looser than TC 2 (the LMDh's and the 496R's loosest are 1.17 × and 1.25 ×). A
 *   car whose real car had no TC takes 2 × (`tcOneShare`, `CarElectronicsProfile.tc1PeakShare`)
 * - TC 2–4 (1.3–0.81 ×): dry race settings, TC 3 (0.88 ×) the AMG GT3's 10 % that holds the rears at the reference
 *   telemetry's slip (`AMG_GT3_ELECTRONICS`)
 * - TC 5–7 (0.75–0.63 ×): a damp or a greasy track
 * - TC 8–12 (0.58–0.42 ×): rain, working on every exit and through slow corners
 *
 * On a wet road a level is a share of the tyre's peak as the tyre is then, not as it was dry: of its live peak drive
 * slip, less the slip angle it already runs (`tcCombinedShare`), so each level asks for less wheelspin in the rain too
 * and TC 8–10 hold a GT3 floored out of a wet corner.
 *
 * Pure, no DOM and no three.js: the setup codes and the lap checks read it.
 */
import type { VehicleModelId } from "@/types/f1";

/** Each level's slip target as a share of the tyre's peak drive slip, levels 1 to 12 (TC 1: a car without its own) */
export const TC_LEVEL_PEAK_SHARE: readonly number[] = [2.0, 1.3, 0.88, 0.81, 0.75, 0.69, 0.63, 0.58, 0.53, 0.49, 0.45, 0.42];

/** TC 1 asks for at least this share of the peak, a step looser than TC 2 */
export const TC1_MIN_PEAK_SHARE = 1.4;

/**
 * TC 1 on a car whose real switch's loosest position is `loosestSlip`: that position as a share of the tyre's peak
 * drive slip, but never under `TC1_MIN_PEAK_SHARE`, so TC 1 stays the loosest level
 */
export function tcOneShare(loosestSlip: number, peakDriveSlip: number): number {
  return Math.max(TC1_MIN_PEAK_SHARE, loosestSlip / peakDriveSlip);
}

/**
 * A car's twelve TC1 slip targets from its dry tyre's peak drive slip (`WheelState.nominalPeakDriveSlip` on the tyre
 * the car starts on), in `CarElectronicsProfile.tcLevels` order: the most intrusive first (level 12), to 0.001. TC 1 is
 * `tc1Share` of the peak (`tcOneShare`; the scale's 2 × on a car without its own)
 */
export function tcLevelsForPeak(peakDriveSlip: number, tc1Share = TC_LEVEL_PEAK_SHARE[0]): readonly number[] {
  return TC_LEVEL_PEAK_SHARE.map((share, i) => Math.round((i === 0 ? tc1Share : share) * peakDriveSlip * 1000) / 1000).reverse();
}

/**
 * The share of a level's slip target a driven tyre has left at the slip angle it runs, `slipAngleShare` (its slip angle
 * over its peak slip angle, 0–1). The tyre's force peaks at one combined slip, √(drive slip² + slip angle²) with each
 * over its own peak, so a level that lets the tyre use `share` of it leaves √(share² − slipAngleShare²) of the peak
 * drive slip for wheelspin, and none once the tyre's sideways slip alone takes that share. The driver's TC reads it on
 * a wet road (`F12026CarSim.electronicAids`)
 */
export function tcCombinedShare(share: number, slipAngleShare: number): number {
  const lateral = Math.min(1, Math.max(0, slipAngleShare));
  return Math.sqrt(Math.max(0, share * share - lateral * lateral)) / share;
}

/**
 * On a fully wet road the driver's TC gives the torque back at this share of its dry rate: the wet tyre's grip comes
 * back more slowly than the cut takes it away, and torque returned at the dry rate spun the wheels up again before the
 * rear had settled
 */
export const TC_WET_RELEASE_SHARE = 1 / 3;

/**
 * The TC scale a saved level is on. 2: this one. A level saved without it (a garage preset, a setup code or a lap's
 * setup from before the scale) is on its car's own old switch positions, which `tcLevelOnScale` converts
 */
export const TC_SCALE = 2;

/**
 * Each car's old TC level (0–12) as a level on this scale: the level whose slip target is nearest the old one (a tie
 * goes to the more intrusive), so a saved setup keeps the wheelspin it had. 0 stays off. `verify-tc-levels` checks it
 * against the cars' tables (`CarElectronicsProfile.autopilotTcLevels`, the old ones, and `tcLevels`)
 */
export const OLD_TC_LEVEL_ON_SCALE: Readonly<Record<VehicleModelId, readonly number[]>> = {
  lc26: [0, 2, 2, 3, 3, 3, 3, 4, 5, 6, 6, 7, 8],
  lc25: [0, 2, 2, 3, 3, 3, 3, 4, 5, 6, 6, 7, 8],
  "f12026-car": [0, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 5, 5],
  "amg-gt3": [0, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 6],
  "lc-gt3": [0, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 6],
  liana: [0, 7, 7, 8, 9, 9, 10, 11, 12, 12, 12, 12, 12],
  "mtr-496r": [0, 2, 2, 3, 3, 3, 3, 3, 4, 5, 5, 6, 7],
  "zonda-c12r": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "ligier-jsp4": [0, 1, 1, 2, 2, 2, 2, 3, 3, 5, 8, 12, 12],
  "lc-lmdh": [0, 2, 3, 3, 3, 4, 5, 5, 6, 7, 8, 9, 10],
  "nissan-r33-jgtc": [0, 2, 2, 2, 2, 2, 3, 3, 3, 4, 5, 6, 8],
  "nissan-r32-jtcc": [0, 2, 3, 3, 3, 3, 3, 3, 4, 5, 5, 6, 7],
  "bmw-m1-procar": [0, 2, 2, 3, 3, 3, 4, 6, 7, 9, 10, 12, 12],
  "vw-scirocco-gtx": [0, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 10],
  "chaparral-2d": [0, 3, 3, 4, 5, 6, 7, 8, 9, 10, 12, 12, 12],
  "chaparral-2d-67": [0, 3, 3, 4, 5, 6, 7, 8, 9, 10, 12, 12, 12],
  "porsche-934-rsr": [0, 2, 2, 3, 3, 3, 3, 4, 7, 8, 11, 12, 12],
  "copa-montana": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "f1-2007": [0, 1, 1, 2, 3, 3, 4, 5, 6, 7, 8, 9, 10],
  // Built on this scale: no old levels to convert
  cat04: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "bmw-m6-gt3": [0, 1, 1, 2, 2, 2, 3, 3, 3, 3, 4, 6, 8],
  "mx5-gt4": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "aston-vantage-gte": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "porsche-911-rsr": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "ferrari-488-gte": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "nissan-gtr-gt1": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "audi-r8-hit": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "oreca-07": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "vanwall-680": [0, 1, 1, 2, 2, 2, 3, 3, 3, 5, 6, 8, 10],
  ka100: [0, 2, 2, 2, 2, 3, 3, 3, 5, 6, 8, 10, 12],
};

/** A saved TC level on this scale: as it is when saved on it (`scale` = `TC_SCALE`), else converted from the car's old */
export function tcLevelOnScale(vehicle: VehicleModelId, level: number, scale: unknown): number {
  if (scale === TC_SCALE) return level;
  const map = OLD_TC_LEVEL_ON_SCALE[vehicle];
  const old = Math.max(0, Math.min(12, Math.round(level)));
  return map ? map[old] : old;
}
