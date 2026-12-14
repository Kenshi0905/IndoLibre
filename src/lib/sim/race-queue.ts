/**
 * Entered in a scheduled online race while waiting for it (playtest 4 Dec 2026 #1). The entry follows the player: the
 * title moves to the race's circuit, the car picker holds the race's car, and the race's start takes the player to its
 * grid. That is what practising for it wants (Drive on the race's circuit and car stays entered), but it pulled players
 * out of anything else: a career round loaded and was thrown back to the Multiplayer panel, an AI race in another car
 * could not be started at all.
 *
 * So what leaves the race is asked first ("Leave the race queue?"), and while a race against the AI, its qualifying or
 * a career drive runs, the entry never pulls the player out of it: the queue is left instead, and said so.
 *
 * No three.js, no DOM.
 */
import { RACE_COUNTDOWN_MS } from "@/lib/net/race-schedule";

/** What the player starts that takes them out of a race entered */
export type QueueAction = "career" | "raceAi" | "timeTrial" | "car" | "circuit";

/** What the player is doing that a race entered must never pull them out of */
export interface QueueAway {
  /** A race against the AI runs (the player's own, or a time trial's week race) */
  aiRace: boolean;
  /** An AI race's qualifying runs */
  aiQualifying: boolean;
  /** A career round or test day is driven, or its circuit is loading for it */
  career: boolean;
}

/** Busy with something else: neither the race's lobby nor its start may take the player out of it */
export const awayFromQueue = (s: QueueAway): boolean => s.aiRace || s.aiQualifying || s.career;

/**
 * Whether `action` takes the player out of the race entered, so the game asks first. A career drive, a race against
 * the AI and a time trial always do; a car only when the race refuses it (`carAllowed`); a circuit only when it is not
 * the race's (one not known yet, before the race's lobby says it: it does). Not entered: nothing to leave
 */
export function leavesRaceQueue(
  action: QueueAction,
  entered: boolean,
  opts: { carAllowed?: boolean; trackId?: string; raceTrackId?: string | null } = {}
): boolean {
  if (!entered) return false;
  switch (action) {
    case "career":
    case "raceAi":
    case "timeTrial":
      return true;
    case "car":
      return opts.carAllowed === false;
    case "circuit":
      return opts.trackId !== undefined && opts.trackId !== opts.raceTrackId;
  }
}

/** Said this long before the race puts a practising player on its grid (ms) */
export const GRID_SOON_MS = 30_000;

/**
 * When the "Grid in 30 s" notice is due for a player practising while entered, on this device's clock: 30 s before the
 * race puts the car on its grid slot (that is `RACE_COUNTDOWN_MS` before the lights). Null when the start isn't known,
 * or when the moment has passed by more than `lateMs` (the notice would then say the wrong time)
 */
export function gridSoonAt(startsMs: number | null, nowMs: number, lateMs = 2_000): number | null {
  if (startsMs === null) return null;
  const at = startsMs - RACE_COUNTDOWN_MS - GRID_SOON_MS;
  return nowMs - at > lateMs ? null : at;
}
