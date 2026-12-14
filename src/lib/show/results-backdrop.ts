/**
 * What goes on behind the race results while they are up (hud/RaceResults.tsx, over the car's cool-down lap): the
 * sound of the drive fades out and the camera leaves the driver's seat for a slow orbit of the player's car
 * (render/results-orbit.ts). Playtest: the results opened over the live cockpit, with the engine at full volume and the
 * view swaying behind the table. Both come back when the results close (drive on), and with a restart or a replay.
 *
 * No three.js, no DOM and no audio nodes: the verify scripts import this file.
 */

/** The fade to silence once the results are up (s) */
export const RESULTS_FADE_OUT_S = 1.5;
/** ... and back when the player drives on or restarts (s): quick, the car is theirs again */
export const RESULTS_FADE_IN_S = 0.35;
/** One turn of the orbit round the car (s) */
export const RESULTS_ORBIT_TURN_S = 48;

export interface ResultsBackdropState {
  /** The results card is on screen (the HUD says so: F1TelemetryHud `onResultsShown`) */
  shown: boolean;
  /** The session is in the car (not the menus, not loading) */
  driving: boolean;
  /** A replay is on screen: its own sound and cameras */
  replaying: boolean;
  /** The player watches another car (a spectator has no results card of their own to sit behind) */
  watching: boolean;
}

/** The results are up over the live drive: the sound fades and (outside a headset) the orbit films the car */
export function resultsBackdropOn(s: ResultsBackdropState): boolean {
  return s.shown && s.driving && !s.replaying && !s.watching;
}

/** The orbit: with the backdrop, never in a headset (a camera that moves the head for the player makes them sick) */
export function resultsOrbitOn(backdrop: boolean, inVr: boolean): boolean {
  return backdrop && !inVr;
}

/**
 * The drive's level behind the results, 1 (as the player set it) to 0 (silent), stepped by a frame's `dtS`: down over
 * RESULTS_FADE_OUT_S while `quiet`, back up over RESULTS_FADE_IN_S
 */
export function stepResultsMix(mix: number, quiet: boolean, dtS: number): number {
  const dt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
  const next = quiet ? mix - dt / RESULTS_FADE_OUT_S : mix + dt / RESULTS_FADE_IN_S;
  return Math.min(1, Math.max(0, next));
}

/** The gain for a mix level: squared, so the fade sounds even and not all at the end */
export function resultsMixGain(mix: number): number {
  const m = Math.min(1, Math.max(0, mix));
  return m * m;
}

/** The HUD's own rule: the driving HUD is off while the results are up, as under the podium */
export function drivingHudOff(playerHidIt: boolean, hudMode: "live" | "results" | "hidden"): boolean {
  return playerHidIt || hudMode === "results";
}
