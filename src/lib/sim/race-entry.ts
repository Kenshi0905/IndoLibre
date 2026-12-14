/**
 * Entering a race on rules of its own (a scheduled race runs its week's: assists, realism, a dry track), all at once and
 * before the car is put on its grid slot (playtest 2 Dec 2026, #4 and #7). The settings change alone reached the car and
 * the road a render later, through React: by then the car stood on the grid on the practice tyres, and a car held still
 * on the grid draws no new telemetry, so the HUD showed the practice's tyres and TC/ABS until the lights. Here the
 * road's weather restarts from the race's conditions (water, cloud, sky, track temperature and rubber), the realism and
 * assists reach the car, and the tyre the road calls for goes on, so the placement after it fits that tyre warm and the
 * HUD reads the race's state from the first frame of the grid. The windscreen's water and the wipers follow the weather
 * restart in the frame loop (drive-session.ts, the conditions change).
 *
 * What the race enforces is also said before the grid: the Races card and the banner under the race clock read
 * `scheduledRaceRules`.
 *
 * No three.js, no DOM.
 */
import type { PlayerSettings } from "@/lib/settings/player-settings";
import type { AssistPreset, TireCompound } from "@/types/f1";
import type { ScheduledRaceInfo } from "@/lib/net/race-results";
import { challengeAt, challengeById } from "@/lib/net/weekly-challenge";
import type { SimRealism, SimRealismFlags } from "./sim-realism";
import type { TimeTrialRules } from "./time-trial";
import { timeTrialConditions } from "./time-trial-lock";
import type { SessionConditions, TimeOfDayId } from "./weather";
import type { SurfaceGripPresetId } from "./track-evolution";
import { SCHEDULED_RACE_GRIP, scheduledRaceTimeOfDay } from "./session-rules";

/** The rules a race holds every car to: its assist level and realism; `ownSetup`: each car runs its own garage setup */
export interface RaceRulesSummary {
  assists: AssistPreset;
  realism: SimRealism;
  /** Every car on its own garage setup; false: on the car's own setup (a scheduled race's `fixedSetup`) */
  ownSetup: boolean;
  /** A dry track */
  dry: boolean;
  /**
   * On Pro, the TC and ABS levels the race's car keeps (its own electronics; 0 where it has none), when known
   * (race-aids.ts `withRaceAids`). Absent: said as the car's own, without levels
   */
  aids?: { tc: number; abs: number };
  /**
   * The time of day every car races at, the clock stood still (a scheduled race's midday, 14:00: D5, or a night race's
   * night); absent: each player's own
   */
  timeOfDay?: TimeOfDayId;
  /** The track grip every car starts on, building up as usual (a scheduled race's default, "natural"); absent: each player's own */
  grip?: SurfaceGripPresetId;
}

/**
 * The rules a scheduled race runs: its week's assists and realism (the week its server named, else this one), each car
 * on its own setup unless the server said the race runs the car's own (`fixedSetup`), and for everyone a dry track on
 * the default grip at midday (14:00), or at night on a circuit raced under lights (`circuitTimeOfDay`: its circuit's
 * own time of day, track-registry.ts `trackDefaultTimeOfDay`) (owner decision D5 and the owner's word of 4 Dec 2026).
 * The same rules the game applies at the grid (LibreCorsaSimulator's `applyScheduledRaceRules`, session-rules.ts
 * `scheduledRaceOverlay`)
 */
export function scheduledRaceRules(
  race: Pick<ScheduledRaceInfo, "week" | "fixedSetup"> | null | undefined,
  nowMs: number = Date.now(),
  circuitTimeOfDay?: TimeOfDayId
): RaceRulesSummary {
  const rules = (race?.week ? challengeById(race.week) : null) ?? challengeAt(nowMs);
  return {
    assists: rules.assists,
    realism: rules.realism,
    ownSetup: race?.fixedSetup !== true,
    dry: true,
    timeOfDay: scheduledRaceTimeOfDay(circuitTimeOfDay),
    grip: SCHEDULED_RACE_GRIP,
  };
}

/**
 * The settings a time trial or a race drives on: the player's own, with its assists and realism and a dry track (and,
 * for a fixed-setup week's time trial, its time of day: `trialRules`)
 */
export function withTrialRules(
  own: PlayerSettings,
  trial: { assists: AssistPreset; realism: SimRealism },
  trialRules?: Pick<TimeTrialRules, "timeOfDay"> | null,
): PlayerSettings {
  return { ...own, assistPreset: trial.assists, realism: trial.realism, conditions: timeTrialConditions(own.conditions, trialRules) };
}

/** What a race entry puts its conditions on: the road (TrackEnvironment), the car, and the session's tyre change */
export interface RaceEntryTarget {
  env: {
    setConditions(conditions: SessionConditions): void;
    setSimRealism(flags: Readonly<SimRealismFlags>): void;
    readonly weather: { readonly lineWaterMm: number };
  };
  car: { readonly tireCompound: TireCompound } | null | undefined;
  /** Puts a tyre on the car (the session's own change, which fits a fresh set) */
  setCompound(compound: TireCompound): void;
  /** The tyre the road calls for (drive-session's `autoCompoundFor`) */
  compoundFor(lineWaterMm: number, current: TireCompound | undefined): TireCompound;
}

/**
 * The race's road and tyre, now: the weather restarts from `conditions` (always: a race is a session of its own, so
 * practice's water, cloud and clock never carry into it), the realism reaches every car, and the car takes the tyre
 * that road calls for. Call before the car is placed on its grid slot. Returns the tyre put on, or null for none
 */
export function enterRaceConditions(target: RaceEntryTarget, conditions: SessionConditions, realism: Readonly<SimRealismFlags>): TireCompound | null {
  target.env.setConditions(conditions);
  target.env.setSimRealism(realism);
  const car = target.car;
  if (!car) return null;
  const compound = target.compoundFor(target.env.weather.lineWaterMm, car.tireCompound);
  if (compound === car.tireCompound) return null;
  target.setCompound(compound);
  return compound;
}
