/**
 * The time trial (the weekly challenge driven on its own): the same car for everyone on its one tyre, the lightest fuel
 * load it allows, and the road fully rubbered in and held there. Put on the car when the challenge is driven and again
 * at every flying restart, so no lap starts on a heavier tank, other tyres or a greener road than another's.
 *
 * The fuel and the road are not part of a lap's stored conditions: they are the same for every challenge lap.
 */
import type { AeroSetupPreset, LiveTunerPatch, LiveTunerState, TireCompound, VehicleModelId } from "@/types/f1";
import { challengeCompound, isPermanentChallenge, weekTimeOfDayAt, type TimeTrialEvent } from "@/lib/net/weekly-challenge";
import { TIME_OF_DAY_HOURS, type SessionConditions, type TimeOfDayId } from "./weather";
import { CHASSIS_LIMITS, DEFAULT_CHASSIS_SETUP, type ChassisSetup } from "./car-setup";
import type { SimRealismFlags } from "./sim-realism";
import type { SimulatorCar } from "./simulator-car";
import type { TrackEvolutionState } from "./track-evolution";

export interface TimeTrialRules {
  /** The car the challenge is driven in: on any other the conditions are not put on */
  vehicle: VehicleModelId;
  compound: TireCompound;
  /** Active event id (ISO week or permanent id like "middle-gear"), for HUD targets and lap submission */
  eventId?: string;
  /** Lock chassis & tyre setup to factory baseline (with lowest fuel) instead of the player's garage setup */
  fixedSetup?: boolean;
  /**
   * The aero package held at the car's own as well (a weekly challenge from 2026-W50), and the trial starts on the car's
   * own electronics (`factoryTuner`), which the driver may change from the car as they go: the whole fixed setup, which
   * its laps say they ran (`LapConditions.fixedSetup`)
   */
  fixedAero?: boolean;
  /**
   * The week's time of day, the same for everyone (a weekly challenge from 2026-W50, `weeklyTimeOfDay`): put on when the
   * trial starts and held with the clock stood still. Part of the terms a fixed-setup lap ran
   */
  timeOfDay?: TimeOfDayId;
}

/** The time trial rules for a weekly or permanent challenge */
export function timeTrialRules(
  vehicle: VehicleModelId,
  opts: { eventId?: string; fixedSetup?: boolean; fixedAero?: boolean; timeOfDay?: TimeOfDayId } = {}
): TimeTrialRules {
  return {
    vehicle,
    compound: challengeCompound(vehicle),
    ...(opts.eventId ? { eventId: opts.eventId } : {}),
    ...(opts.fixedSetup ? { fixedSetup: true } : {}),
    ...(opts.fixedAero ? { fixedAero: true } : {}),
    ...(opts.timeOfDay ? { timeOfDay: opts.timeOfDay } : {}),
  };
}

/**
 * The time of day a fixed-setup week is driven at, the same for everyone: its circuit's own (`circuitTimeOfDay`, a night
 * race's), else the week's (`WeeklyChallenge.timeOfDay`, midday from 2026-W50)
 */
export function weeklyTimeOfDay(circuitTimeOfDay: TimeOfDayId | undefined, weekTimeOfDay: TimeOfDayId): TimeOfDayId {
  return circuitTimeOfDay ?? weekTimeOfDay;
}

/**
 * The rules a time trial event is driven to: a permanent trial's own (Middle Gear: the chassis and tyre setup fixed,
 * the aero package, the electronics and the time of day the player's), a weekly challenge's from 2026-W50 the whole
 * fixed setup at the week's time of day. `circuitTimeOfDay`: the event circuit's own time of day
 * (`trackDefaultTimeOfDay`), undefined for one without
 */
export function timeTrialRulesFor(event: TimeTrialEvent, circuitTimeOfDay: TimeOfDayId | undefined): TimeTrialRules {
  if (isPermanentChallenge(event)) return timeTrialRules(event.vehicle, { eventId: event.id, fixedSetup: event.fixedSetup });
  const fixed = event.fixedSetup === true;
  return timeTrialRules(event.vehicle, {
    eventId: event.id,
    fixedSetup: fixed,
    fixedAero: fixed,
    ...(fixed ? { timeOfDay: weeklyTimeOfDay(circuitTimeOfDay, event.timeOfDay ?? weekTimeOfDayAt(event.startsMs)) } : {}),
  });
}

/**
 * A lap under these rules runs the whole fixed setup (`LapConditions.fixedSetup`): the setup and aero package locked,
 * and the week's time of day held when the rules have one (`weekTimeHeld`, with the session's weather `weather`)
 */
export function runsFixedSetup(
  rules: TimeTrialRules | null | undefined,
  weather: { conditions: Pick<SessionConditions, "timeOfDay" | "timeScale">; clockH: number }
): boolean {
  return rules?.fixedSetup === true && rules.fixedAero === true && weekTimeHeld(rules, weather);
}

/**
 * The session's sky is at the rules' time of day with its clock stood still (true for rules without one): the
 * conditions name it, nothing moves the clock, and the clock is where that time puts it
 */
export function weekTimeHeld(
  rules: Pick<TimeTrialRules, "timeOfDay"> | null | undefined,
  weather: { conditions: Pick<SessionConditions, "timeOfDay" | "timeScale">; clockH: number }
): boolean {
  const time = rules?.timeOfDay;
  if (!time) return true;
  return weather.conditions.timeOfDay === time && weather.conditions.timeScale === 0 && weather.clockH === TIME_OF_DAY_HOURS[time];
}

/**
 * The dials a new car came with, which a fixed-setup time trial starts on (the driver may change them from the car
 * after that, on every trial): everything but traction control and ABS,
 * which the assist level sets (assigning the car's assist preset again puts those back)
 */
export function factoryTuner(state: LiveTunerState | null | undefined): LiveTunerPatch | null {
  if (!state) return null;
  return {
    brakeBiasPct: state.brakeBiasPct,
    brakeMigrationPct: state.brakeMigrationPct,
    diffEntry: state.diffEntry,
    diffMid: state.diffMid,
    diffExit: state.diffExit,
    engineMap: state.engineMap,
    ...(state.hasErs ? { ersMode: state.ersMode } : {}),
    ...(state.motorDeployKw != null ? { motorDeployKw: state.motorDeployKw } : {}),
    ...(state.regenKw != null ? { regenKw: state.regenKw } : {}),
    ...(state.driveModes && state.driveModes.length > 1 ? { driveMode: state.driveMode } : {}),
  };
}

/**
 * The fixed setup's aero package on the car (`fixedAero`): put on as a trial starts and at every flying restart
 */
export function putFixedAero(car: SimulatorCar, aero: AeroSetupPreset): void {
  car.aeroPreset = aero;
}

/**
 * The car's own electronics, which a fixed-setup trial starts on (`fixedAero`): the assist level's traction control and
 * ABS, and the other dials as the car came (`factoryTuner`, read when it was made). Only when the trial starts afresh
 * (entered, or after a car change or a new session): a flying restart keeps the dials the driver chose
 */
export function putFactoryTuner(car: SimulatorCar, dials: LiveTunerPatch | null): void {
  // Assigned again, the assist level puts its own traction control and ABS dials back
  const assists = car.assistPreset;
  car.assistPreset = assists;
  if (dials) car.setLiveTuner?.(dials);
}

/**
 * The realism a time trial is driven at: the session's, but no fuel burnt. The lightest loads (4–5 kg) last under two
 * laps of a 5 km circuit in the GT3 or the 496R, so the tank stays as filled for the whole run.
 */
export function timeTrialRealism(flags: Readonly<SimRealismFlags>): SimRealismFlags {
  return { ...flags, fuelUse: false };
}

/** A garage setup with the lightest fuel load: the fuel step's floor, which every car clamps to its own minimum */
export function lowestFuelSetup(setup: ChassisSetup): ChassisSetup {
  return { ...setup, fuelDeltaKg: CHASSIS_LIMITS.fuelDeltaKg.min };
}

/**
 * Puts the time trial's tyre and fuel on the car (`setup`: the player's garage setup, kept but for its fuel unless
 * `rules.fixedSetup` locks the car to its factory baseline) and holds the road at full grip. Call before the car is
 * placed: the placement fits a fresh set of the tyre and fills the tank from the setup. `setCompound` puts the tyre
 * on the car and its model.
 */
export function applyTimeTrial(
  car: SimulatorCar,
  rules: TimeTrialRules,
  setup: ChassisSetup,
  road: TrackEvolutionState,
  setCompound: (compound: TireCompound) => void
): void {
  if (car.tireCompound !== rules.compound) setCompound(rules.compound);
  car.applyChassisSetup?.(lowestFuelSetup(rules.fixedSetup ? DEFAULT_CHASSIS_SETUP : setup));
  if (!road.fullGrip) road.holdFullGrip(true);
}
