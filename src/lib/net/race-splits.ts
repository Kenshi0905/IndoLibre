/**
 * Splits of a scheduled race: when a race's room is full, the next entrant goes into Split 2 of the same race (same
 * slot, circuit, car and lights), then Split 3, and so on, in the order they entered. Each split is a race server of
 * its own (cloudflare/api/race.ts): its own grid, race control and result.
 *
 * The Worker routes a socket (cloudflare/api/index.ts): it asks Split 1 first; a full split answers SPILL_STATUS
 * instead of taking the socket, and the Worker asks the next. A car getting back into a race under way is found the
 * same way: a split that has spilled and doesn't know the car sends it on. So a game that knows nothing of splits
 * still lands in its own, and the welcome and the lobby say which one it is in (`split`, `seats`).
 *
 * No three.js, no DOM: the Worker imports this file.
 */

/** Splits a race opens at most; the last one refuses a car as full */
export const MAX_RACE_SPLITS = 12;

/** A race server's answer to the Worker for "not here: try the next split" (it took no socket) */
export const SPILL_STATUS = 409;
/** Marks that answer as the race server's (a 409 from anywhere else is not one) */
export const SPILL_HEADER = "X-Race-Spill";
/** The race's circuit, car and laps as Split 1 has them, handed on to the next split (JSON) */
export const PAIR_HEADER = "X-Race-Pair";

/** A split number from a query value: 1 (the race's first room) unless a whole number 2..MAX_RACE_SPLITS */
export function splitOf(raw: string | null | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 2 && n <= MAX_RACE_SPLITS ? n : 1;
}

/** The Durable Object a split runs in: Split 1 keeps the name races always had */
export const raceObjectName = (slotS: number, index: number, split: number): string =>
  split > 1 ? `race-${slotS}-${index}-s${split}` : `race-${slotS}-${index}`;

/** The race's id on the grid (RaceStartInfo.id): Split 1 keeps the one races always had */
export const splitRaceId = (index: number, split: number): string => (split > 1 ? `race${index}s${split}` : `race${index}`);

/** The race's id on D1 (results, race control's incidents, safety ratings): Split 1 keeps the one races always had */
export const storedSplitRaceId = (startsMs: number, index: number, split: number): string =>
  split > 1 ? `open-${startsMs}-${index}-s${split}` : `open-${startsMs}-${index}`;
