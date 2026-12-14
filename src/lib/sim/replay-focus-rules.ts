/**
 * The overtaking aids of the car a replay follows. Both replay telemetries start as a copy of the player's own
 * (`sanitizeReplayTelemetry`), so a followed car of another class used to inherit the player's answer on DRS: a GT3
 * followed from an F1 car showed the flaps' readout, an F1 car followed from a GT3 showed none.
 */
import { carForVehicle, carOvertakingRules } from "@/lib/cars/car-registry";
import type { VehicleModelId } from "@/types/f1";
import type { OvertakingRules } from "./overtaking-rules";

/**
 * The followed car's rules, for `carHasDrs` (which reads the rules alone on replay telemetry): its vehicle model's own
 * (an F1 car's by its year, none for any other class), or the player's when it drives the player's model or its model
 * is not known (a packet without one). The model stands for the car: two cars on one model with rules of different
 * years (a mod) read as the game's own car of that model, since a replay keeps the model and not the car.
 */
export function followedCarOvertakingRules(
  vehicle: VehicleModelId | undefined,
  player: { vehicle: VehicleModelId; rules: OvertakingRules | undefined },
): OvertakingRules | undefined {
  if (vehicle === undefined || vehicle === player.vehicle) return player.rules;
  return carOvertakingRules(carForVehicle(vehicle));
}
