/**
 * A race on the car's own setup (a scheduled race the server marks `fixedSetup`, race-rotation.ts `fixedSetupSlot`):
 * every entrant races the car's baseline chassis setup, its own tyre pressures and camber and its own aero package,
 * the same pieces a fixed-setup week of the weekly challenge holds (time-trial.ts). Unlike a time trial it keeps the
 * race's fuel, tyre choice and road, and the electronics (brake bias, differential, engine map) stay the driver's, as
 * they can be changed from the car during any race.
 *
 * The rule rides on the session's race (drive-session.ts `SessionRace.fixedSetup`): the setup goes on when a race that
 * holds it starts, again on every car the race puts the player in, and the player's own garage setup comes back on the
 * car when the session leaves the race. Meanwhile the garage shows the car's own setup, refuses changes to it and
 * says why (`raceSetupLock`).
 *
 * No three.js, no DOM: scripts/verify/verify-race-fixed-setup.ts checks it.
 */
import type { AeroSetupPreset, TyreSetup } from "@/types/f1";
import { DEFAULT_CHASSIS_SETUP, type ChassisSetup } from "./car-setup";
import type { SimulatorCar } from "./simulator-car";
import type { TimeTrialLock } from "./time-trial-lock";

/** The race holds every car to the car's own setup: a race (not practice) with the rule on */
export const raceHoldsFixedSetup = (race: { kind: string; fixedSetup?: boolean }): boolean => race.kind !== "practice" && race.fixedSetup === true;

/** What a race's fixed setup changes on a car */
export type FixedSetupCar = Pick<SimulatorCar, "setTyreSetup" | "aeroPreset" | "applyChassisSetup">;

/** The player's own setup, as the garage keeps it, to put back after the race */
export interface OwnSetup {
  chassis: ChassisSetup;
  tyre: TyreSetup;
  /** The aero package the player had on (null: leave the car's as it is) */
  aero: AeroSetupPreset | null;
}

/**
 * Puts the car's own setup on `car`: the baseline chassis setup (`DEFAULT_CHASSIS_SETUP`, the same baseline a
 * fixed-setup time trial runs), `defaultTyre` (the car's own tyre setup, read before the player's saved one went on)
 * and `aero` (the game's default package, drive-session.ts `DEFAULT_AERO_PRESET`). Call before the car is placed on its
 * grid slot: the placement fills the tank from this setup. Returns the aero package it took off, the player's own
 */
export function putRaceFixedSetup(car: FixedSetupCar, defaultTyre: TyreSetup, aero: AeroSetupPreset): AeroSetupPreset {
  const own = car.aeroPreset;
  car.applyChassisSetup?.(DEFAULT_CHASSIS_SETUP);
  car.setTyreSetup(defaultTyre);
  car.aeroPreset = aero;
  return own;
}

/** The player's own setup back on `car` once the race is over */
export function putOwnSetupBack(car: FixedSetupCar, own: OwnSetup): void {
  car.applyChassisSetup?.(own.chassis);
  car.setTyreSetup(own.tyre);
  if (own.aero) car.aeroPreset = own.aero;
}

/**
 * What the garage holds during such a race: the chassis setup, the tyre setup and the aero package (`race`: the tyre
 * choice, the electronics and the livery stay free)
 */
export function raceSetupLock(): TimeTrialLock {
  return { weekly: false, setup: true, aero: true, timeOfDay: false, race: true };
}
