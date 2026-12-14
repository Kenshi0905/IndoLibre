/**
 * What a time trial holds while it is driven, for the menus: the tyre, assists, realism and weather always (a lap that
 * changed them could only miss the challenge's board), the chassis and tyre setup on a fixed-setup trial, and the aero
 * package and the time of day on a fixed-setup week as well. The menus grey these out and the game refuses the
 * changes, so a lap never fails a challenge's rules unseen. The livery and the electronics (the live tuner's dials)
 * stay the player's.
 *
 * No React, no scene: scripts/verify/verify-leaderboard.ts checks it.
 */
import type { PlayerSettings } from "@/lib/settings/player-settings";
import type { VehicleModelId } from "@/types/f1";
import type { TimeTrialRules } from "./time-trial";
import type { SessionConditions } from "./weather";

export interface TimeTrialLock {
  /** The weekly challenge's (else a permanent trial's): which words say why */
  weekly: boolean;
  /** The chassis setup and tyre pressures are the car's own (`TimeTrialRules.fixedSetup`) */
  setup: boolean;
  /** The aero package is the car's own (`TimeTrialRules.fixedAero`); the electronics stay the player's */
  aero: boolean;
  /** The time of day is the week's, its clock stood still (`TimeTrialRules.timeOfDay`) */
  timeOfDay: boolean;
  /**
   * Held by a race run on the car's own setup rather than by a time trial (race-fixed-setup.ts `raceSetupLock`): the
   * setup and aero package only, the tyre choice free
   */
  race?: true;
}

/**
 * What the time trial on now holds; null with none driven (no trial, another car, a race). `weekly`: its event is the
 * weekly challenge
 */
export function timeTrialLockOf(
  rules: TimeTrialRules | null | undefined,
  vehicle: VehicleModelId,
  raceKind: string,
  weekly: boolean
): TimeTrialLock | null {
  if (!rules || rules.vehicle !== vehicle || raceKind !== "practice") return null;
  return { weekly, setup: rules.fixedSetup === true, aero: rules.fixedAero === true, timeOfDay: rules.timeOfDay !== undefined };
}

/**
 * The conditions a time trial is driven in, from the player's own: a dry track, and on a fixed-setup week its time of
 * day with the clock stood still (`rules.timeOfDay`). The player's own come back when they leave (the simulator keeps
 * them)
 */
export function timeTrialConditions(own: SessionConditions, rules: Pick<TimeTrialRules, "timeOfDay"> | null | undefined): SessionConditions {
  const time = rules?.timeOfDay;
  return { ...own, weather: "clear", weatherNodes: undefined, ...(time ? { timeOfDay: time, timeScale: 0 } : {}) };
}

/**
 * `next` with a time trial's rules as they were in `prev`: its assists, realism, weather and track grip, and with
 * `lock.timeOfDay` (a fixed-setup week) its time of day, clock and the player's time-of-day pick as well
 */
export function holdTimeTrialSettings(prev: PlayerSettings, next: PlayerSettings, lock?: Pick<TimeTrialLock, "timeOfDay"> | null): PlayerSettings {
  const p = prev.conditions;
  const n = next.conditions;
  const holdTime = lock?.timeOfDay === true;
  const sameTime = !holdTime || (n.timeOfDay === p.timeOfDay && n.timeScale === p.timeScale && next.timeOfDayChosen === prev.timeOfDayChosen);
  const sameConditions =
    n.weather === p.weather && n.weatherNodes === p.weatherNodes && n.surfacePreset === p.surfacePreset && n.surfaceTimeScale === p.surfaceTimeScale && sameTime;
  if (next.assistPreset === prev.assistPreset && next.realism === prev.realism && sameConditions) return next;
  return {
    ...next,
    assistPreset: prev.assistPreset,
    realism: prev.realism,
    ...(holdTime ? { timeOfDayChosen: prev.timeOfDayChosen } : {}),
    conditions: sameConditions
      ? n
      : {
          ...n,
          weather: p.weather,
          weatherNodes: p.weatherNodes,
          surfacePreset: p.surfacePreset,
          surfaceTimeScale: p.surfaceTimeScale,
          ...(holdTime ? { timeOfDay: p.timeOfDay, timeScale: p.timeScale } : {}),
        },
  };
}
