/**
 * Standing spawns in Neutral (playtest 2 Dec 2026, #6; the owner's call): a player on a manual clutch or a manual
 * launch had the car put down in first, clutch home, and the engine stalled before they touched a pedal (loading into
 * practice, a restart at rest, the grid). Their car now stands in Neutral with the engine running whenever it is put
 * down at rest; a manual start's grid hold, which holds the clutch in for them, puts first in once the lights' sequence
 * arms, so the launch (clutch, or Gear up held as the clutch, and the revs) is the one they know.
 *
 * Assisted players (automatic gearbox, or the automatic clutch with an assisted launch), flying and rolling starts and
 * the AI keep first gear. No three.js, no DOM.
 */
import type { PlayerSettings } from "@/lib/settings/player-settings";

/** Below this speed (m/s) a placement is a standing one */
export const STANDING_SPAWN_MS = 0.1;

/** Whether the player's car stands in Neutral when put down at rest: a manual clutch or a manual launch, gears by hand */
export function restsInNeutral(s: Pick<PlayerSettings, "autoGearbox" | "autoClutch"> & { race: Pick<PlayerSettings["race"], "launch"> }): boolean {
  return !s.autoGearbox && (!s.autoClutch || s.race.launch === "manual");
}

/**
 * Whether a placement leaves the car in Neutral: a standing one, of a car that rests in it (not the AI's). Otherwise the
 * placement's own gear stands (first at rest, the road speed's gear on the move)
 */
export function spawnsInNeutral(restInNeutral: boolean, aiAutopilot: boolean, speedMs: number): boolean {
  return restInNeutral && !aiAutopilot && speedMs <= STANDING_SPAWN_MS;
}

/**
 * On a manual start's grid hold (the clutch held in for the driver), a car still in Neutral takes first: the gear the
 * launch needs, under a clutch that can't stall it. The hold keeps it on its spot until the driver has had the clutch
 * in or lifted (`readyOnGrid`), so revving in Neutral as the lights arm is no jump start. Undefined: no gear to select
 */
export function heldGridGear(held: boolean, restInNeutral: boolean, aiAutopilot: boolean, gear: number): 1 | undefined {
  return held && restInNeutral && !aiAutopilot && gear === 0 ? 1 : undefined;
}
