/**
 * Scheduled races: one starts every slot (15 minutes by default), for whoever has joined by then. The slots follow from
 * the clock alone; which circuit and car each race is on, the server decides and says (race-rotation.ts). No three.js,
 * no DOM: the Worker imports this file.
 */

export const DEFAULT_RACE_SLOT_S = 15 * 60;
/**
 * The schedule the game follows: the server's pairs, 15-minute slots (race-rotation.ts). The game sends it with its race
 * socket (`sched`); a game without it (one from before, on 20-minute slots that took the week's pair from its own clock)
 * is told to reload, never taken into a race it would show as another
 */
export const RACE_SCHEDULE_VERSION = 2;
/**
 * The grid phase of an online race (ms), as ACC runs it: this long before the lights everyone in the race is put on
 * their grid slot and held there, with the countdown running, so nobody is caught mid-lap by the start (issue #222).
 * Rooms give their standing starts the same
 */
export const START_GRID_MS = 30_000;
/** The race server tells everyone the grid this long before the lights (ms): the grid phase */
export const RACE_COUNTDOWN_MS = START_GRID_MS;
/**
 * Nobody new is taken this close to the lights (ms): a little before the grid forms, as once it has, the race is under
 * way to the server and refuses them. They are in time for the next race instead
 */
export const RACE_JOIN_CUTOFF_MS = RACE_COUNTDOWN_MS + 5_000;

export interface RaceSlot {
  /** Slots since the epoch: the race's number */
  index: number;
  /** When its lights start (epoch ms) */
  startsMs: number;
}

export const raceSlot = (index: number, slotS: number): RaceSlot => ({ index, startsMs: index * slotS * 1000 });

/** The next race that can still be joined at `nowMs` */
export function nextRaceSlot(nowMs: number, slotS: number = DEFAULT_RACE_SLOT_S): RaceSlot {
  return raceSlot(Math.ceil((nowMs + RACE_JOIN_CUTOFF_MS) / (slotS * 1000)), slotS);
}

/** "12:34" until `startsMs` (never negative) */
export function countdownLabel(startsMs: number, nowMs: number): string {
  const s = Math.max(0, Math.ceil((startsMs - nowMs) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
