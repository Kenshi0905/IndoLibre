/**
 * Fuel use in a race (the race rule `RaceSetup.fuelUse`, issue #441). Off, as every race has been since the sprints'
 * fixed ballast (sim-realism.ts): each car carries its garage load and burns none. On, the race session alone burns
 * fuel: every car, the player's and the AI's, leaves its grid with the fuel its own consumption needs for the race
 * distance at race pace and a lap more in reserve, burns it, and gets lighter. Practice and qualifying keep the fixed
 * ballast, the time trial burns none (time-trial.ts), and an online room is left as it is.
 *
 * No fuel goes in during the race, as in F1 (FIA 2026 F1 Sporting Regulations B5.1.4: "Fuel may not be added to nor
 * removed from an F1 Car after it has left the Pit Lane to start the reconnaissance lap(s) (...) until the
 * end-of-session signal"). The endurance classes refuel at their stops in real racing, but a stop here has no fuel step
 * yet (pit/pit-stop.ts, pit/ai-pit.ts): they too start with the whole distance's fuel. So a race needing more than a
 * car's tank (`FUEL_LOAD.maxKg`) runs on the fixed loads, as with the rule off.
 *
 * A car's consumption is measured on its own physics: one lap of the race's line, driven by a copy of the car on the
 * Tier 3 rail at the fastest AI pace (`SimulatorCar.raceFuelLap`), the kinematic lap far AI cars drive, burning as they
 * do (`railFuelThrottle`). A car whose start load is the race's (every AI car, and the player's unless the garage's
 * starting fuel was lowered) keeps its engine on an empty tank: only a load the driver cut short can run dry.
 *
 * No three.js and no DOM: the worker and the verify scripts import this file.
 */
import type { VehicleModelId } from "@/types/f1";

/** Laps of fuel over the distance every car starts with, the reserve */
export const RACE_FUEL_RESERVE_LAPS = 1;
/**
 * The pace the measured lap is driven at (`SimulatorCar.aiPaceScale`): the most an AI car pushes (ai-opponents.ts lets
 * an attacking car go to 1.03 of its plan), so no car of the field burns more on a lap than measured
 */
export const RACE_FUEL_PACE = 1.03;
/**
 * The measured lap's fuel is scaled by this for the need: the rail lap's burn against a full-physics lap's of the same
 * car (scripts/verify/verify-fuel-use.ts holds every car's rail lap at or over its full-physics lap with it)
 */
export const RACE_FUEL_MEASURE_MARGIN = 1.04;

/** What a race puts in a car at its grid (`SimulatorCar.setRaceFuel`) */
export interface RaceFuelLoad {
  /** The fuel the car needs for the distance and the reserve (kg) */
  needKg: number;
  /**
   * The player's car: the garage's starting fuel moves the load by its change from the car's default
   * (`ChassisSetup.fuelDeltaKg`), a lower one taking the load under the need. False: the need exactly (an AI car)
   */
  ownOffset: boolean;
}

/** A car's lap of the race's line as measured (`SimulatorCar.raceFuelLap`) */
export interface RaceFuelLap {
  /** Fuel burnt over the lap (kg) */
  kgPerLap: number;
  /** The lap's time (s) */
  lapS: number;
  /** The most fuel the car carries (kg, car-setup.ts `FUEL_LOAD`) */
  tankKg: number;
}

/**
 * The laps a car's fuel has to cover: a race's laps, or for a timed race the most a car can run in its time at the
 * measured lap (the laps done when the time is up, plus the one under way then, race-length.ts `finalLapsAt`)
 */
export function raceFuelLaps(laps: number, raceMinutes: number | undefined, lapS: number): number {
  if (raceMinutes === undefined) return Math.max(1, laps);
  if (!(lapS > 0) || !Number.isFinite(lapS)) return Math.max(1, laps);
  return Math.floor((raceMinutes * 60) / lapS) + 1;
}

/**
 * The fuel a car needs (kg): `laps` laps of its measured lap with the measuring margin, the run from its grid spot to
 * the line (`leadInLaps`, a share of a lap), and the reserve
 */
export function raceFuelNeedKg(lap: Pick<RaceFuelLap, "kgPerLap">, laps: number, leadInLaps = 0): number {
  const perLap = Math.max(0, lap.kgPerLap) * RACE_FUEL_MEASURE_MARGIN;
  return perLap * (Math.max(0, laps) + Math.max(0, leadInLaps) + RACE_FUEL_RESERVE_LAPS);
}

/** The share of a lap from a grid spot at `s` to the line ahead (0 for a spot past the line, as a forward grid has) */
export function leadInLaps(s: number, lapM: number): number {
  if (!(lapM > 0)) return 0;
  const w = ((s % lapM) + lapM) % lapM;
  return w > lapM / 2 ? (lapM - w) / lapM : 0;
}

/**
 * The fuel a car leaves its grid with (kg) and whether its engine keeps firing on an empty tank: the need, moved by the
 * player's garage change (`offsetKg`) when it is theirs, within the tank. Spared unless the driver took the load under
 * the need
 */
export function raceStartFuel(
  load: RaceFuelLoad,
  offsetKg: number,
  tank: { minKg: number; maxKg: number }
): { kg: number; spared: boolean } {
  const offset = load.ownOffset && Number.isFinite(offsetKg) ? offsetKg : 0;
  const kg = Math.max(tank.minKg, Math.min(tank.maxKg, load.needKg + offset));
  return { kg, spared: kg >= load.needKg - 1e-9 };
}

/**
 * The throttle a car on the Tier 3 rail burns its fuel at: none on the brakes, full while it gains speed toward its plan
 * (the full-physics driver is flat out whenever it is under its target), and in between the share of its power that
 * holds its speed (`powerShare`, VehiclePhysics `railPowerShare`). The rail's own throttle is shaped for its pose and
 * tyres, and under-reads the time a low-powered car spends flat out (a road car's lap by half)
 */
export function railFuelThrottle(gaining: boolean, braking: boolean, powerShare: number): number {
  if (braking) return 0;
  if (gaining) return 1;
  return Math.max(0, Math.min(1, Number.isFinite(powerShare) ? powerShare : 0));
}

/**
 * Each car's full-physics lap of fuel over its rail lap's (`railFuelThrottle` at `RACE_FUEL_PACE`): the rail's speeds,
 * gear and power are a model of the car's, and each car's differs from its physics in its own way (its engine speed in
 * the gears, its traction off the corners, a hybrid's share of electric power). Measured 2026-12-10 with
 * scripts/ai/measure-rail-fuel.ts, the most over Spielberg, Monaco, Sebring, the Norisring and the SpeedVegas kart
 * track; a car without one burns as its rail does
 */
export const RAIL_FUEL_TRIM: Partial<Record<VehicleModelId, number>> = {
  lc26: 1.14,
  lc25: 0.98,
  "f12026-car": 1.06,
  "amg-gt3": 1.00,
  "lc-gt3": 1.05,
  liana: 1.31,
  "mtr-496r": 0.99,
  "zonda-c12r": 0.99,
  "ligier-jsp4": 0.95,
  "audi-r8-hit": 0.96,
  "oreca-07": 0.98,
  "vanwall-680": 0.92,
  "lc-lmdh": 0.85,
  "nissan-r33-jgtc": 0.97,
  "nissan-r32-jtcc": 1.02,
  "bmw-m1-procar": 0.96,
  "vw-scirocco-gtx": 1.08,
  "chaparral-2d": 1.46,
  "chaparral-2d-67": 1.47,
  "porsche-934-rsr": 1.23,
  "copa-montana": 0.99,
  "bmw-m6-gt3": 1.01,
  "mx5-gt4": 0.97,
  "aston-vantage-gte": 1.01,
  "porsche-911-rsr": 0.98,
  "ferrari-488-gte": 0.96,
  "nissan-gtr-gt1": 0.93,
  "f1-2007": 1.07,
  cat04: 1.02,
  ka100: 1.10,
};

/** The trim on a car's rail burn (`RAIL_FUEL_TRIM`) */
export const railFuelTrim = (vehicle: string | undefined): number => RAIL_FUEL_TRIM[vehicle as VehicleModelId] ?? 1;
