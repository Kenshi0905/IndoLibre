/**
 * The TC and ABS levels a car starts a race on under an assist preset, for what the race says of its rules (playtest
 * 4 Dec 2026 #4). Pro takes the driver aids away, not the car's own electronics: the AMG GT3 keeps its TC 3 and ABS 3,
 * the 496R its TC 3 with no ABS, a classic or an F1 car has neither. The Races card and the grid banner read it, so a
 * Pro race no longer says "TC and ABS off" over a car that keeps them.
 *
 * The levels are the car profile's own preset dials (`CarSimProfile.assistDials`), read when asked, so a retuned
 * profile is said as it is. A class without ABS (`absAllowed: false`) holds it at 0 on every preset but Assisted, as
 * the car does. The LC26 runs no `CarSimProfile` of its own: it takes the F1 cars' dials, as its sim does.
 */
import { VEHICLE_MODELS } from "@/lib/cars/vehicle-models";
import { F1_ASSIST_DIALS } from "@/lib/sim/f12026-car/F12026CarSim";
import type { AssistPreset, VehicleModelId } from "@/types/f1";
import type { RaceRulesSummary } from "./race-entry";

/** A car's TC and ABS levels (0: none, or off) */
export interface RaceAids {
  tc: number;
  abs: number;
}

/** The TC and ABS levels `vehicle` starts on under `preset`; null for a vehicle this copy doesn't know */
export function presetAidLevels(vehicle: VehicleModelId, preset: AssistPreset): RaceAids | null {
  const model = VEHICLE_MODELS[vehicle];
  if (!model) return null;
  const profile = model.simProfile;
  const dials = profile ? profile.assistDials[preset] : model.classId === "f1" ? F1_ASSIST_DIALS[preset] : null;
  if (!dials) return null;
  const absHeld = profile?.absAllowed === false && preset !== "assisted";
  return { tc: Math.max(0, Math.round(dials.tcLevel)), abs: absHeld ? 0 : Math.max(0, Math.round(dials.absLevel)) };
}

/**
 * A race's rules with the levels its car keeps on Pro (`RaceRulesSummary.aids`): said instead of a generic line. Other
 * presets, and a car not known, are left as they are
 */
export function withRaceAids(rules: RaceRulesSummary, vehicle: VehicleModelId | null | undefined): RaceRulesSummary {
  if (rules.assists !== "pro" || !vehicle) return rules;
  const aids = presetAidLevels(vehicle, "pro");
  return aids ? { ...rules, aids } : rules;
}
