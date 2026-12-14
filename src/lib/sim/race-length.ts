/**
 * A race's length: a number of laps, or a time (#316). A timed race runs until its time is up; then the leader
 * finishes the lap they are on, and every other car finishes the lap it is on, as after any chequered flag. Its lap
 * count is fixed at that moment: one more than the most laps any car still running had done when the time ran out
 * (`finalLapsAt`). From there it ends exactly as a race of that many laps would (the lap clocks, the flag for the cars
 * behind, the classification). Until then the race's `laps` is an estimate only (for a build from before timed races,
 * the AI's pit plans, the Races card), never a finish line: `lapsToRun` says what a lap clock runs to.
 *
 * No three.js, no DOM: the Worker imports this file.
 */

/** The times a race can be run for (min): the AI race's setup and a private room's settings offer these */
export const RACE_MINUTE_OPTIONS = [10, 15, 20, 30, 45, 60] as const;
/** Shortest and longest timed race (min) the wire takes: the options above, and the scheduled long races (30-45) */
export const MIN_RACE_MINUTES = 5;
export const MAX_RACE_MINUTES = 90;
/**
 * The most laps a timed race runs: the wire's bound on a lap count (wire.ts takes laps up to 99). A timed race that
 * long (an hour on a lap under 37 s) ends there, as a race of 99 laps
 */
export const TIMED_RACE_MAX_LAPS = 99;

/** A race's length as the setup, the room and the race start carry it */
export interface RaceLength {
  /** The laps: the race's distance, or in a timed race an estimate of it */
  laps: number;
  /** A timed race's time (min); absent: a race over `laps` */
  raceMinutes?: number;
}

/** A whole number of minutes a timed race may run */
export const isRaceMinutes = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= MIN_RACE_MINUTES && v <= MAX_RACE_MINUTES;

/** A timed race's time (s) from the lights; null for a race over laps */
export const raceTimeLimitS = (len: Pick<RaceLength, "raceMinutes">): number | null =>
  isRaceMinutes(len.raceMinutes) ? len.raceMinutes * 60 : null;

/**
 * The laps a timed race of `minutes` takes at a lap of `lapS` (s): the laps done when the time runs out, plus the one
 * under way then. An estimate, for the AI's strategy and a build that knows laps only
 */
export function timedRaceLapEstimate(minutes: number, lapS: number): number {
  if (!(lapS > 0) || !Number.isFinite(lapS)) return 1;
  return Math.max(1, Math.min(TIMED_RACE_MAX_LAPS, Math.floor((minutes * 60) / lapS) + 1));
}

/**
 * A timed race's lap count, fixed when the time is up: one more than the most laps any car still running had done
 * then (the leader finishes the lap it was on). Never more than TIMED_RACE_MAX_LAPS
 */
export function finalLapsAt(lapsAtTimeUp: Iterable<number>): number {
  let most = 0;
  for (const n of lapsAtTimeUp) if (Number.isFinite(n) && n > most) most = n;
  return Math.max(1, Math.min(TIMED_RACE_MAX_LAPS, Math.floor(most) + 1));
}

/**
 * The laps a car's lap clock runs to now: a lap race's laps; in a timed race its final count once the time is up
 * (`finalLaps`), and until then no count a car could reach before the time (the cap)
 */
export function lapsToRun(len: RaceLength, finalLaps: number | null): number {
  if (raceTimeLimitS(len) === null) return len.laps;
  return finalLaps ?? TIMED_RACE_MAX_LAPS;
}

/** The shortest close of a race's classification after the winner (s): a race over laps closes this long after */
export const MIN_CLOSE_S = 90;

/**
 * How long after the winner a timed race's classification stays open (s): every car still out finishes the lap it is
 * on, so a car that crossed the line just before the winner has a whole lap to run at its own pace. One and a half of
 * the winner's best laps (a slow driver's lap is 1.3, race-rotation.ts SLOW_PACE, plus a margin), or MIN_CLOSE_S,
 * whichever is longer. `fallbackLapS`: a lap to go by when the winner has no best lap
 */
export const timedCloseS = (winnerBestLapMs: number | null | undefined, fallbackLapS = 0): number =>
  Math.max(MIN_CLOSE_S, 1.5 * (winnerBestLapMs ? winnerBestLapMs / 1000 : fallbackLapS));

/** "45:00", "9:59", "0:00": a timed race's time left (s), rounded up to the second */
export function raceClockLabel(timeLeftS: number): string {
  const s = Math.max(0, Math.ceil(timeLeftS));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
