/**
 * What a career round's race tells scoring version 2 and adaptive AI about the player, read from the race as it runs:
 * nothing here changes the race, the car, its laps or what the lap boards keep.
 *
 * - **Laps led and the running position**: the player's place as each lap ends (at each new lap, and at the flag for
 *   the last one). Laps led are counted as the career always has.
 * - **Clean laps**: a lap completed with no track-limit strike, no off-track excursion, no contact race control charged
 *   to the player (a collision penalty or a warning for contact), no pit-lane speeding, and none of it on the autopilot
 *   (the player's own driving, as a test day's best lap is). A lap not completed is not clean.
 * - **Incidents** (the multiplier's incidents part, and the clean-race bonus at none): each track-limit strike, each
 *   contact charged to the player (a collision penalty or a contact warning), and each other call race control makes on
 *   the player's driving (pit-lane speeding, a pass under yellow, ignoring blue flags, the Virtual Safety Car delta, a
 *   jump start, a formation or overtaking call). Not incidents: an excursion that was no strike (no advantage, or
 *   cleared), a contact judged a racing incident or the other driver's fault, and the stops or tyre rules missed at the
 *   flag (time added for strategy, not driving).
 * - **Realism**: the lowest level in force at any point from the start of the round's qualifying to the flag (the
 *   grid is won in qualifying: a restart of the race keeps it, and the level noted since).
 * - **Pace** (adaptive AI): the medians of the player's clean race laps and of the AI field's laps, each left out on
 *   lap 1 (the start), on a lap in or out of the pits, and on a lap under the Virtual Safety Car; a car out of the race
 *   is left out of the field's. Like with like: the player's laps that were not clean are left out, so are each AI
 *   car's slow laps (over 107 % of that car's own median: a spin, a moment in traffic). Qualifying's laps beside them.
 *
 * Its sources: the race status the page gets a few times a second (positions, laps, lap times, race control's calls on
 * the player by lap: `RaceStatus.playerCalls`), and the page's own track-limits verdicts by lap
 * (`DriveSession.raceLapMarks`). Pure: no React, no DOM.
 */
import type { RaceStatus } from "@/types/f1";
import { SIM_REALISM_LEVELS, type SimRealism } from "@/lib/sim/sim-realism";
import { medianOf } from "./adaptive-ai";
import type { RacePace } from "./career-state";

/** The page's track-limits verdicts on the player by race lap (each strike, and each excursion judged), and the laps the autopilot drove some of */
export interface LapMarks {
  strikes: readonly number[];
  offs: readonly number[];
  autopilot?: readonly number[];
}

/** The laps that are not clean: a strike, an excursion, the autopilot, or a call race control made that spoils one */
const uncleanLaps = (marks: LapMarks, calls: readonly { lap: number; reason: string }[]): Set<number> =>
  new Set<number>([...marks.strikes, ...marks.offs, ...(marks.autopilot ?? []), ...calls.filter((c) => UNCLEAN.has(c.reason)).map((c) => c.lap)]);

/** An AI car's lap over this share of its own median lap is a slow one (a spin, traffic): left out of the field's pace */
export const FIELD_SLOW_LAP = 1.07;

/** A car's laps without its slow ones (over FIELD_SLOW_LAP of its own median) */
function withoutSlowLaps(laps: readonly number[]): number[] {
  const median = medianOf(laps);
  return median === null ? [] : laps.filter((ms) => ms <= median * FIELD_SLOW_LAP);
}

/** Race control's calls that are not incidents: time added at the flag for stops or tyre rules not met (and track limits, counted by the page) */
const NOT_INCIDENTS: ReadonlySet<string> = new Set(["pit_stop_missed", "compound_rule_missed", "track_limits"]);
/** Race control's calls that spoil a lap's clean mark (with a strike and an excursion, judged by the page) */
const UNCLEAN: ReadonlySet<string> = new Set(["collision", "contact_warning", "pit_speeding"]);

interface CarLaps {
  /** The lap the car was last seen on */
  lap: number;
  /** Lap times of the laps completed (lap → ms) */
  times: Map<number, number>;
  /** Laps it was in the pit lane on, or under the Virtual Safety Car */
  spoiled: Set<number>;
  retired: boolean;
  finished: boolean;
}

export interface RoundTallyResult {
  lapsLed: number;
  /** Mean place at the end of each lap completed; null without one */
  avgPos: number | null;
  cleanLaps: number;
  incidents: number;
  /** The lowest realism level in force during the race; null when the race was never seen running */
  realism: SimRealism | null;
  /** Laps completed, as the classification has them */
  lapsCompleted: number;
  pace: RacePace;
}

export class RoundTally {
  /** The player's lap last seen (0 before the lights) */
  private lastLap = 0;
  private lapsLedCount = 0;
  /** The player's place at the end of each lap (index = lap - 1) */
  private readonly endPlaces: number[] = [];
  private flagSeen = false;
  private lowest: SimRealism | null = null;
  private readonly cars = new Map<string, CarLaps>();

  /** Laps led so far */
  get lapsLed(): number {
    return this.lapsLedCount;
  }

  /** The player's laps completed so far (as the tally has seen them end) */
  get lapsDone(): number {
    return this.endPlaces.length;
  }

  /** The lowest realism level noted so far (null before any) */
  get realism(): SimRealism | null {
    return this.lowest;
  }

  /**
   * A tally for the round's race started again (a restart, a mulligan): the race's numbers start over, the realism level
   * noted so far stays (the grid it was won at stands)
   */
  static restartedFrom(prev: RoundTally): RoundTally {
    const next = new RoundTally();
    if (prev.lowest !== null) next.lowest = prev.lowest;
    return next;
  }

  /**
   * What the page sees of the round's session at each update, from the start of its qualifying: the realism level in
   * force always, the race status once the round's AI race runs (`status`: a status not seen before, else undefined)
   */
  update(status: RaceStatus | undefined, realism: SimRealism, totalLaps: number): void {
    this.noteRealism(realism);
    if (status) this.observe(status, realism, totalLaps);
  }

  /** One race status as the page has it, and the realism level in force now */
  observe(race: RaceStatus, realism: SimRealism, totalLaps: number): void {
    // At the lights nothing is counted yet: a status of the race before a restart, seen after the tally started over,
    // leaves nothing behind (the realism level noted so far stays, as in `restartedFrom`)
    if (race.phase === "lights") {
      this.lastLap = 0;
      this.lapsLedCount = 0;
      this.endPlaces.length = 0;
      this.flagSeen = false;
      this.cars.clear();
      return;
    }
    if (!this.flagSeen) this.noteRealism(realism);
    // A lap is led when the player is in front as it ends: at each new lap, and at the flag for the last one
    if (race.phase === "racing" && race.lap > this.lastLap) {
      if (this.lastLap > 0) {
        if (race.position === 1) this.lapsLedCount++;
        // Laps passed between two looks (a stall of the page) end at the place seen
        for (let k = this.endPlaces.length; k < race.lap - 1; k++) this.endPlaces.push(race.position);
      }
      this.lastLap = race.lap;
    }
    const total = race.totalLaps ?? totalLaps;
    if (race.phase === "finished" && !this.flagSeen && this.lastLap > 0 && this.lastLap <= total && race.results?.some((r) => r.isPlayer)) {
      this.flagSeen = true;
      if (race.position === 1) this.lapsLedCount++;
      const me = race.results.find((r) => r.isPlayer);
      if (me && !me.dnf && !me.dq) for (let k = this.endPlaces.length; k < Math.max(this.lastLap, me.lapsCompleted ?? 0); k++) this.endPlaces.push(race.position);
      this.lastLap = total + 1;
    }
    this.observeLaps(race);
  }

  /** The realism level in force now (also from outside a status: qualifying, a change of settings); none after the flag */
  noteRealism(level: SimRealism): void {
    if (this.flagSeen) return;
    if (this.lowest === null || SIM_REALISM_LEVELS.indexOf(level) < SIM_REALISM_LEVELS.indexOf(this.lowest)) this.lowest = level;
  }

  private observeLaps(race: RaceStatus): void {
    const vsc = Boolean(race.vsc);
    for (const row of race.standings) {
      const key = row.isPlayer ? "" : row.driverCode;
      let car = this.cars.get(key);
      if (!car) this.cars.set(key, (car = { lap: row.lap, times: new Map(), spoiled: new Set(), retired: false, finished: false }));
      if (row.retired || row.dq) car.retired = true;
      if (car.finished) continue;
      if (row.lap > car.lap) {
        // The lap just ended (the time the race gives it is its last lap's)
        if (row.lastLapMs && row.lastLapMs > 0 && row.lap === car.lap + 1) car.times.set(car.lap, row.lastLapMs);
        car.lap = row.lap;
      } else if (row.finished) {
        // The flag: the last lap ends without a new one starting
        if (row.lastLapMs && row.lastLapMs > 0) car.times.set(car.lap, row.lastLapMs);
        car.finished = true;
      }
      if (row.inPit || vsc) car.spoiled.add(row.lap);
    }
  }

  /** The race's numbers, with the page's verdicts and qualifying's reference base (absent: 1) */
  result(race: RaceStatus | undefined, marks: LapMarks, qualifyingRefBase?: number): RoundTallyResult {
    const me = race?.results?.find((r) => r.isPlayer);
    const lapsCompleted = Math.max(0, me?.lapsCompleted ?? this.endPlaces.length);
    const calls = race?.playerCalls ?? [];
    const unclean = uncleanLaps(marks, calls);
    let cleanLaps = 0;
    for (let lap = 1; lap <= lapsCompleted; lap++) if (!unclean.has(lap)) cleanLaps++;
    const incidents = marks.strikes.length + calls.filter((c) => !NOT_INCIDENTS.has(c.reason)).length;
    const places = this.endPlaces.slice(0, lapsCompleted);
    const avgPos = places.length ? places.reduce((a, b) => a + b, 0) / places.length : null;
    // Pace: from lap 2, laps in or out of the pits and under the Virtual Safety Car left out; the player's clean ones only.
    // No lap past the laps the classification gives the car: a lapped car's flag can show it on the next lap, whose
    // time is the last one's again (and the player's carries no mark: the cool-down has the car)
    const classified = new Map((race?.results ?? []).map((r) => [r.isPlayer ? "" : r.driverCode, r.lapsCompleted]));
    const lapsOf = (key: string, car: CarLaps | undefined, keep: (lap: number) => boolean) => {
      const cap = classified.get(key) ?? Infinity;
      return car ? [...car.times].filter(([lap]) => lap >= 2 && lap <= cap && !car.spoiled.has(lap) && keep(lap)).map(([, ms]) => ms) : [];
    };
    const playerLaps = lapsOf("", this.cars.get(""), (lap) => !unclean.has(lap));
    const fieldLaps = [...this.cars].filter(([k, car]) => k !== "" && !car.retired).flatMap(([k, car]) => withoutSlowLaps(lapsOf(k, car, () => true)));
    const quali = race?.qualifying;
    const playerQ = quali?.find((q) => q.isPlayer)?.lapMs ?? null;
    const fieldQ = medianOf((quali ?? []).filter((q) => !q.isPlayer && q.lapMs !== null && q.lapMs > 0).map((q) => q.lapMs as number));
    return {
      lapsLed: this.lapsLedCount,
      avgPos,
      cleanLaps,
      incidents,
      realism: this.lowest,
      lapsCompleted,
      pace: {
        playerMedianMs: medianOf(playerLaps),
        fieldMedianMs: medianOf(fieldLaps),
        playerQualifyingMs: playerQ,
        fieldQualifyingMedianMs: fieldQ,
        ...(qualifyingRefBase !== undefined ? { qualifyingRefBase } : {}),
      },
    };
  }

  /**
   * The race so far, for the pause menu: clean laps among the laps completed (the lap under way is not judged yet),
   * incidents so far (as `result` counts them, the lap under way's too), laps led
   */
  live(race: RaceStatus, marks: LapMarks): { lapsDone: number; cleanLaps: number; incidents: number; lapsLed: number } {
    const lapsDone = this.endPlaces.length;
    const calls = race.playerCalls ?? [];
    const unclean = uncleanLaps(marks, calls);
    let cleanLaps = 0;
    for (let lap = 1; lap <= lapsDone; lap++) if (!unclean.has(lap)) cleanLaps++;
    const incidents = marks.strikes.length + calls.filter((c) => !NOT_INCIDENTS.has(c.reason)).length;
    return { lapsDone, cleanLaps, incidents, lapsLed: this.lapsLedCount };
  }
}
