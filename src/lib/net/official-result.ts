/**
 * The official result of a multiplayer race. Each car reports its finish once (a `finish` message); the race server
 * (cloudflare/api/race.ts), or a room's host, keeps the reports in a result book, classifies them with the game's own
 * running order (src/lib/sim/race-order.ts) and sends `result`: provisional as the finishes come in, final once every
 * car on the grid has finished or RESULT_CLOSE_MS after the first finish, with the rest DNF.
 *
 * Race control's calls (src/lib/net/steward) are the keeper's, not the car's: its time penalties are added to the
 * car's own, a disqualified car is classified last, and a car taken out of the race counts as in for the close (it
 * never reports a finish).
 *
 * The book is plain data, so the race server can keep it in its storage. No three.js and no DOM: the Worker imports
 * this file.
 */
import { raceOrder, type RacerProgress } from "../sim/race-order";
import { raceTimeLimitS, TIMED_RACE_MAX_LAPS, timedCloseS } from "../sim/race-length";
import type { ControlMessage, OfficialResultRow, RaceStartInfo } from "./wire";

/** The result is final this long after the first finish, as the game's own classification closes (ms) */
export const RESULT_CLOSE_MS = 90_000;
/** A report may claim a finish this much later than the race clock of whoever checks it allows (s): clocks differ */
const FINISH_CLOCK_SLACK_S = 10;

export type FinishMessage = Extract<ControlMessage, { type: "finish" }>;
export type ResultMessage = Extract<ControlMessage, { type: "result" }>;

export interface FinishReport {
  /** Race time at the flag (s), penalties not added */
  timeS: number;
  penaltyS: number;
  laps: number;
  bestLapMs: number | null;
  /** The car's own track-limits judging disqualified it */
  dq?: boolean;
  /** Its track-limit strikes (the safety rating counts them) */
  tl?: number;
}

/** What race control called for a car, as the keeper adds it to the car's own report */
export interface StewardTally {
  /** Time penalties (s) */
  penaltyS: number;
  dq: boolean;
  /** Taken out of the race (auto-moderation): it won't report a finish */
  out: boolean;
}

export interface ResultBook {
  id: string;
  /** Peer ids in grid order */
  grid: string[];
  /** The race's laps: in a timed race the most a finish may claim (its own count is the first finisher's) */
  laps: number;
  /**
   * A timed race's time (s, race-length.ts): nobody takes the flag before it is up, and the first car home sets the
   * race's lap count. Absent: a race over `laps`
   */
  timeS?: number;
  reports: Record<string, FinishReport>;
  /** The keeper's clock (ms) at the first finish accepted; null before one */
  firstFinishMs: number | null;
  /**
   * A timed race: how long after the first finish the result closes (ms), from the winner's best lap
   * (race-length.ts `timedCloseS`), set at the first finish. Absent: RESULT_CLOSE_MS
   */
  closeMs?: number;
  final: boolean;
  /** Race control's calls per car (absent before any, and from keepers without race control) */
  stewards?: Record<string, StewardTally>;
  /**
   * A room's AI cars out of the race (terminal damage): they won't report a finish, so they count as in for the close,
   * and are classified DNF by distance (absent: none)
   */
  retired?: string[];
  /** A private room's race director showed the chequered flag early: the race's laps then (race-flags.ts) */
  flagLaps?: number;
}

export const newResultBook = (start: Pick<RaceStartInfo, "id" | "grid" | "laps" | "raceMinutes">): ResultBook => {
  const timeS = raceTimeLimitS(start);
  return {
    id: start.id,
    grid: [...start.grid],
    laps: timeS === null ? start.laps : TIMED_RACE_MAX_LAPS,
    ...(timeS !== null ? { timeS } : {}),
    reports: {},
    firstFinishMs: null,
    final: false,
  };
};

export interface FinishCheck {
  /** No lap of this race is believable under this (s) */
  minLapS: number;
  /** Race time by the keeper's clock (s since lights out) */
  raceTimeS: number;
  /** The car has sent its state during the race */
  sentState: boolean;
}

/** Null when `peer`'s report may go in the book, else why not */
export function finishProblem(book: ResultBook, peer: string, f: FinishMessage, check: FinishCheck): string | null {
  if (f.id !== book.id) return "another race";
  if (!book.grid.includes(peer)) return "not on the grid";
  if (book.final) return "the result is final";
  if (!check.sentState) return "no state from this car";
  if (f.laps < 1 || f.laps > book.laps) return "laps out of range";
  if (book.flagLaps !== undefined) {
    // The chequered flag came out early: the first car home ran to it, timed race or not
    if (book.firstFinishMs === null && f.laps !== book.flagLaps) return "short of the race distance";
  } else if (book.timeS !== undefined) {
    // A timed race: the flag comes out once the time is up (the leader's first crossing after it), never before
    if (f.timeS < book.timeS - FINISH_CLOCK_SLACK_S) return "before the time was up";
  } else if (book.firstFinishMs === null && f.laps !== book.laps) {
    // The first car home ran the whole race: a lapped car is classified on fewer laps, but only after the winner, so a
    // short first report would start the result's close with nobody at the full distance
    return "short of the race distance";
  }
  if (f.timeS < check.minLapS * f.laps) return "faster than a lap can be";
  if (f.timeS > check.raceTimeS + FINISH_CLOCK_SLACK_S) return "finished in the future";
  return null;
}

/** Puts a report in the book at the keeper's clock `nowMs`; false when the car already has one (the first stands) */
export function addFinish(book: ResultBook, peer: string, f: FinishMessage, nowMs: number): boolean {
  if (book.reports[peer]) return false;
  book.reports[peer] = {
    timeS: f.timeS,
    penaltyS: f.penaltyS,
    laps: f.laps,
    bestLapMs: f.bestLapMs,
    ...(f.dq ? { dq: true } : {}),
    ...(f.tl ? { tl: f.tl } : {}),
  };
  if (book.firstFinishMs === null) {
    book.firstFinishMs = nowMs;
    // (every car still out finishes the lap it is on: up to a whole lap after the winner)
    if (book.timeS !== undefined) book.closeMs = Math.round(timedCloseS(f.bestLapMs, f.laps > 0 ? f.timeS / f.laps : 0) * 1000);
  }
  return true;
}

/** When the result turns final unless everyone is in sooner (the keeper's clock, ms); null before a finish or once final */
export const resultCloseMs = (book: ResultBook): number | null =>
  book.final || book.firstFinishMs === null ? null : book.firstFinishMs + (book.closeMs ?? RESULT_CLOSE_MS);

/** True when the result should turn final now: everyone on the grid has finished, or the close time has come */
export function resultDue(book: ResultBook, nowMs: number): boolean {
  const close = resultCloseMs(book);
  if (close === null) return false;
  return (
    nowMs >= close ||
    book.grid.every(
      (p) => book.reports[p] !== undefined || book.stewards?.[p]?.out === true || book.stewards?.[p]?.dq === true || book.retired?.includes(p) === true,
    )
  );
}

/** The race director showed the chequered flag early: the race now ends after `laps` laps (the first such flag stands) */
export function chequerBook(book: ResultBook, laps: number): void {
  if (book.final || book.flagLaps !== undefined) return;
  book.flagLaps = Math.max(1, Math.min(book.laps, Math.floor(laps)));
  book.laps = book.flagLaps;
}

/** A room's AI car is out of the race (its host's call); true when that changed the book */
export function retireCar(book: ResultBook, peer: string): boolean {
  if (!book.grid.includes(peer) || book.reports[peer] || book.retired?.includes(peer)) return false;
  book.retired = [...(book.retired ?? []), peer];
  return true;
}

/** Sets race control's calls for a car; true when that changed the book */
export function setStewardTally(book: ResultBook, peer: string, tally: StewardTally): boolean {
  if (!book.grid.includes(peer)) return false;
  const old = book.stewards?.[peer];
  if (old && old.penaltyS === tally.penaltyS && old.dq === tally.dq && old.out === tally.out) return false;
  if (!old && tally.penaltyS === 0 && !tally.dq && !tally.out) return false;
  book.stewards = { ...(book.stewards ?? {}), [peer]: { ...tally } };
  return true;
}

/** What the keeper knows of a car still out: its race distance (m) and laps done, for the order of the cars still out */
export type CarProgress = (peer: string) => { distM: number; laps?: number } | undefined;

/**
 * The classification: finishers by laps then time (penalties included), then the cars still out by distance (DNF
 * once final), ties on the grid
 */
export function resultRows(book: ResultBook, final: boolean, progress?: CarProgress): OfficialResultRow[] {
  const extraS = (peer: string) => book.stewards?.[peer]?.penaltyS ?? 0;
  const dq = (peer: string) => book.reports[peer]?.dq === true || book.stewards?.[peer]?.dq === true;
  // Taken out of the race by race control (or a room's AI car retired): not a finisher, whatever it reported after
  const removed = (peer: string) => book.stewards?.[peer]?.out === true || book.retired?.includes(peer) === true;
  const field: RacerProgress[] = book.grid.map((peer, i) => {
    const f = removed(peer) ? undefined : book.reports[peer];
    return {
      id: peer,
      code: "",
      name: "",
      color: "",
      isPlayer: false,
      distM: progress?.(peer)?.distM ?? -i,
      speedMs: 0,
      finishTimeS: f ? f.timeS : null,
      penaltyS: f ? f.penaltyS + extraS(peer) : undefined,
      finishLaps: f?.laps,
      bestLapMs: f?.bestLapMs ?? null,
      grid: i,
    };
  });
  // A disqualified car is classified after every other, in the order it ran
  const ordered = raceOrder(field);
  const classified = [...ordered.filter((r) => !dq(r.id)), ...ordered.filter((r) => dq(r.id))];
  return classified.map((r, i) => {
    const f = removed(r.id) ? undefined : book.reports[r.id];
    const out = dq(r.id);
    const penaltyS = (f?.penaltyS ?? 0) + extraS(r.id);
    return {
      peer: r.id,
      position: i + 1,
      timeS: f && !out ? f.timeS + penaltyS : null,
      penaltyS,
      laps: f ? f.laps : Math.max(0, Math.min(book.laps, Math.floor(progress?.(r.id)?.laps ?? 0))),
      bestLapMs: f?.bestLapMs ?? null,
      dnf: out || removed(r.id) || (final && !f),
      ...(out ? { dq: true } : {}),
      grid: (r.grid ?? 0) + 1,
    };
  });
}

/** The `result` message for the book as it stands */
export const resultMessage = (book: ResultBook, progress?: CarProgress): ResultMessage => ({
  type: "result",
  id: book.id,
  final: book.final,
  rows: resultRows(book, book.final, progress),
});
