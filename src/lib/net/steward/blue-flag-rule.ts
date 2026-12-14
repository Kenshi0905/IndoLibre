/**
 * Race control's blue flags in a race between people: a lapped car must let the car lapping it through, as it must in
 * an AI race. Every car is judged as the player is offline (blue-flags.ts `BlueFlagJudge`, with its thresholds): the
 * flag is up while a car at least half a lap ahead in race distance is within 1.2 s and 90 m behind it on the road;
 * held up for 6 s, a warning; for 14 s, 5 s added to its race time, and 5 s more every 10 s while it goes on. Letting
 * the car through ends it at once.
 *
 * The cars' own states say where each is (car-history.ts), all taken at one moment a little in the past, by when every
 * car's state for it has come in. The race server doesn't know the lap's length, so it is worked out from those
 * states: a car's race distance is its lap position plus whole laps (race-session.ts `LapClock`), and the smallest
 * difference of the two that isn't zero is one lap (a car behind the line on the grid already shows it, -1 lap).
 *
 * No three.js and no DOM: the race server imports this file.
 */
import { BlueFlagJudge, type BlueFlagCar } from '../../sim/blue-flags';

/** The cars are judged this often (race clock, ms), on their states this long before (ms) */
export const BLUE_FLAG_STEP_MS = 250;
export const BLUE_FLAG_LAG_MS = 250;
/** No circuit's lap is shorter than this (m): a smaller difference of race distance and lap position is not a lap */
const MIN_LAP_M = 200;

/** One car at the moment judged */
export interface BlueFlagCarState {
  peer: string;
  /** Race distance (m) */
  dist: number;
  speedMs: number;
  /** In the pit lane, off the track or a hazard by its own word: it holds nobody up, and laps nobody */
  pit: boolean;
  off: boolean;
  hz: boolean;
  /** Took the flag: judged no more, and laps nobody */
  finished: boolean;
  /** Never called (a room's AI car): it can lap the others, it is never judged itself */
  exempt: boolean;
}

/** A call the rule makes on `peer`, held up by `lapper` */
export interface BlueFlagCall {
  kind: 'warning' | 'penalty';
  peer: string;
  lapper: string;
  /** A penalty's seconds */
  seconds?: number;
}

/** (d mod L) in [0, L) */
const lapMod = (d: number, L: number) => ((d % L) + L) % L;

export class BlueFlagRule {
  private readonly judges = new Map<string, BlueFlagJudge>();
  private lapM: number | null;
  private readonly given: boolean;
  private lastMs: number | null = null;

  /** `lapLengthM`: the lap's length when it is known (a room's host); otherwise it is worked out from the states */
  constructor(lapLengthM?: number) {
    this.given = lapLengthM !== undefined && lapLengthM > 0;
    this.lapM = this.given ? lapLengthM! : null;
  }

  /** The lap's length (m) as known so far; null before any car's state has shown it */
  get lapLengthM(): number | null {
    return this.lapM;
  }

  /** A car's state as it came in: its race distance against its lap position tells the lap's length */
  observe(dist: number, trackS: number): void {
    if (this.given || !Number.isFinite(dist) || !Number.isFinite(trackS)) return;
    const d = Math.abs(dist - trackS);
    if (d >= MIN_LAP_M && (this.lapM === null || d < this.lapM)) this.lapM = d;
  }

  /** The car under the blue flag now, and the car it holds up; null when it is under none */
  flagOf(peer: string): string | null {
    return this.judges.get(peer)?.active?.code ?? null;
  }

  /**
   * Judges the cars as they were at `atMs` (race clock): the calls to make, oldest first. A car missing from `cars`
   * (no state near that moment) keeps its count until it is back
   */
  update(atMs: number, cars: readonly BlueFlagCarState[]): BlueFlagCall[] {
    const dtS = this.lastMs === null ? 0 : Math.max(0, Math.min(1, (atMs - this.lastMs) / 1000));
    this.lastMs = atMs;
    const L = this.lapM;
    if (L === null) return [];
    const calls: BlueFlagCall[] = [];
    for (const me of cars) {
      if (me.exempt) continue;
      let judge = this.judges.get(me.peer);
      if (!judge) {
        judge = new BlueFlagJudge();
        this.judges.set(me.peer, judge);
      }
      const others: BlueFlagCar[] = [];
      for (const c of cars) {
        if (c === me) continue;
        others.push({
          code: c.peer,
          distM: c.dist,
          behindM: lapMod(me.dist - c.dist, L),
          speedMs: Math.max(0, c.speedMs),
          exempt: c.pit || c.off || c.hz || c.finished,
        });
      }
      for (const e of judge.update(dtS, me.dist, L, others, !me.pit && !me.finished)) {
        calls.push({ kind: e.kind, peer: me.peer, lapper: e.code, ...(e.seconds ? { seconds: e.seconds } : {}) });
      }
    }
    return calls;
  }

  /** A car out of the race: its count goes */
  forget(peer: string): void {
    this.judges.delete(peer);
  }
}
