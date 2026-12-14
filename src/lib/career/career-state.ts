/**
 * A player's careers (iRacing's Career Mode): each a run up one discipline's ladder (ladder.ts), a season at a time.
 *
 * - **A season** starts in pre-season: the series picked, the car, the calendar's length and circuits, and the
 *   mulligans chosen. Starting the season locks those.
 * - **Test days**: optional practice in the season's car on the next round's circuit (the first before the season
 *   starts), at any time: the laps run and the best clean lap against a target, the pace of the promotion places, kept
 *   on the season per circuit and car. Race settings (race length,
 *   AI level, damage, grid size, qualifying) can change before any round.
 * - **Promotion**: finish the season inside the series' promotion places. Miss them and the season is raced again (an
 *   attempt used); three seasons missed in the same series end the career. Promotion at the top of a ladder completes it.
 * - **Mulligans**: a round raced again, its result thrown away (a restart, or a race left early). Fewer allowed is worth
 *   more score.
 * - **Bonus objectives**: three per season, from a pool, their targets fitted to the grid and the calendar.
 * - **Score** (iRacing's scheme, in this game's numbers): each race scores the result, the grid, laps led, laps
 *   completed and a clean race, times a multiplier of the challenge (AI level, damage, race length). A season adds its
 *   championship place, its objectives and a first-time clear, times a multiplier for the attempts it took. The career
 *   score is the seasons' sum.
 *
 * Saved as one localStorage key (`librecorsa.career`), synced in the account's cloud save (account/save-model.ts).
 * A career a later build wrote that this one cannot read is kept as it was and written back with the rest (`unread`).
 * Pure: no React, no DOM besides the save.
 */
import type { CarId } from "@/lib/cars/car-registry";
import type { DamageLevel } from "@/lib/sim/car-damage";
import type { QualifyingMinutes } from "@/lib/sim/qualifying";
import type { RaceSetup } from "@/lib/sim/race-setup";
import type { SimRealism } from "@/lib/sim/sim-realism";
import type { TimeOfDayId, WeatherPresetId } from "@/lib/sim/weather";
import { aiSkillModifiers } from "@/lib/sim/ai-tuning";
import { aiQualifyingMs } from "@/lib/sim/qualifying";
import {
  CAREER_DISCIPLINES,
  CAREER_SERIES,
  aiSkillFor,
  lapsFor,
  pointsFor,
  promotionChoices,
  roundsFor,
  seriesById,
  startingSeries,
  stopsFor,
  type AiLevel,
  type CareerContent,
  type CareerDisciplineId,
  type CareerSeries,
  type CareerSeriesFamily,
  type RaceLength,
  type SeasonLength,
  seriesContent,
} from "./ladder";
import { careerRng, drawGrid, makeRivals, rivalCode, rivalPace, type CareerRival } from "./rivals";
import {
  calibrateFromRace,
  calibrateFromTestDay,
  calibrationState,
  clampAdaptiveSkill,
  fieldSkillOf,
  fixedLevelFor,
  medianOf,
  promotionRivalPace,
  startingAdaptiveSkill,
  type CalibrationState,
} from "./adaptive-ai";
import { raceScoreV2, scoringVersionOf, type MultPartId } from "./score-v2";
import { isReleasedSeries } from "./released";

export const CAREER_STORAGE_KEY = "librecorsa.career";
export const MAX_ATTEMPTS = 3;
export const MAX_MULLIGANS = 6;

export type ObjectiveKind = "poleThreat" | "qualifyPro" | "podiumThreat" | "consistent" | "cleanRacer" | "leadTheCharge" | "putInTheWork" | "fastestLap";

export interface BonusObjective {
  kind: ObjectiveKind;
  /** The target (a place, an average place, a count of races or laps, by kind) */
  target: number;
}

export interface RaceSettings {
  raceLength: RaceLength;
  aiLevel: AiLevel;
  damage: DamageLevel;
  /** Cars on the grid, the player's included */
  gridSize: number;
  qualifying: QualifyingMinutes;
  /**
   * Adaptive AI: the field's skill follows the player's pace (adaptive-ai.ts). Absent: the fixed `aiLevel`. While set,
   * `aiLevel` still holds the fixed level nearest below the field's skill, so an older build reads a level it knows
   */
  adaptive?: true;
}

export interface SeasonSettings {
  length: SeasonLength;
  /** The circuits raced, in order */
  circuits: string[];
  mulligans: number;
  car: CarId;
}

/** A finisher's line in a round: a rival (by id) or the player ("me") */
export interface RoundLine {
  who: string;
  position: number;
  points: number;
  dnf?: boolean;
}

export interface RoundResult {
  trackId: string;
  laps: number;
  position: number;
  grid: number;
  points: number;
  lapsCompleted: number;
  lapsLed: number;
  fastestLap: boolean;
  penaltyS: number;
  dnf: boolean;
  /** The race's score (after its multiplier) */
  score: number;
  /** The race's multiplier */
  mult: number;
  /** The whole field's places */
  lines: RoundLine[];
  // ---- Scoring version 2 (score-v2.ts): absent in rounds raced before it, and in seasons on version 1
  /** Laps completed clean: no track-limit strike, no contact charged to the player, no off-track, no pit-lane speeding */
  cleanLaps?: number;
  /** The player's mean position at the end of each completed lap */
  avgPos?: number;
  /** Incidents charged to the player in the race */
  incidents?: number;
  /** The lowest realism level in force at any point of the race */
  realism?: SimRealism;
  /** Mulligans spent on this round before the run that counted */
  retries?: number;
  /** The field's AI skill the race was run at, while adaptive */
  aiSkill?: number;
  /**
   * The multiplier's parts the score was worked out with (version 2): the race settings may change between rounds and
   * adaptive AI moves after each, so a past round's breakdown is read from here (`roundBreakdown`), never worked out
   * again from the season's settings of today
   */
  multParts?: Record<MultPartId, number>;
}

export interface SeasonState {
  seriesId: string;
  attempt: number;
  /** Started (the season's settings locked) */
  started: boolean;
  settings: SeasonSettings;
  race: RaceSettings;
  /** The rivals on the grid (ids) */
  grid: string[];
  /** One per circuit: null until raced */
  rounds: (RoundResult | null)[];
  mulligansUsed: number;
  objectives: BonusObjective[];
  /** Rivals carried over from the season before (promoted alongside) */
  carried: string[];
  /**
   * The round under way (its index), saved at its start: a round left without a result (the tab closed, a crash) is
   * settled the next time the career opens, a mulligan or a retirement, never a free run again
   */
  racing?: number;
  /** The season's test days, one per circuit and car (absent before the first, and in saves from before they were kept) */
  tests?: TestDayResult[];
  /**
   * The race scoring the season is on, set when it starts: 2 is score-v2.ts; absent is version 1 (`raceScore` here).
   * A season finishes on the version it started with, and a round's stored score is never worked out again
   */
  scoring?: 2;
  /** The field's AI skill (0-100) while the race settings are adaptive (adaptive-ai.ts) */
  adaptiveSkill?: number;
  /** Mulligans spent on the round under way, cleared when the round is recorded */
  roundRetries?: number;
  /**
   * The round (index) `roundRetries` were counted on. An older build records a round without clearing them, so they
   * count only on this round: another round's start or record drops them. Absent beside `roundRetries` only in seasons
   * saved before it was kept (counted on the round under way, as then)
   */
  roundRetriesFor?: number;
}

/** A season's test day on one circuit in one car: its laps, the player's best, the lap aimed at */
export interface TestDayResult {
  trackId: string;
  car: CarId;
  /** Laps completed, on the autopilot too */
  laps: number;
  /** The best clean lap the player drove themselves (ms); null without one */
  bestMs: number | null;
  /** The lap aimed at (ms, `testTargetMs`); null where no reference lap could be had */
  targetMs: number | null;
  /** Clean laps the player drove themselves (absent in test days kept before it was counted) */
  cleanLaps?: number;
}

export interface SeasonRecord {
  seriesId: string;
  attempt: number;
  car: CarId;
  position: number;
  points: number;
  promoted: boolean;
  /** The race scoring the season was on (`SeasonState.scoring`); absent: version 1 */
  scoring?: 2;
  objectivesDone: number;
  objectivesTotal: number;
  mulligansUsed: number;
  rounds: number;
  wins: number;
  podiums: number;
  score: number;
  endedAt: number;
  /** The season kept for its page in the history (absent in saves from before it was kept) */
  archive?: {
    circuits: string[];
    rounds: (RoundResult | null)[];
    standings: StandingRow[];
    objectives: { kind: ObjectiveKind; target: number; done: boolean }[];
    parts: SeasonScoreParts;
    alongside: string[];
    race: RaceSettings;
  };
}

export type CareerStatus = "active" | "complete" | "over";

export interface CareerRun {
  id: string;
  discipline: CareerDisciplineId;
  status: CareerStatus;
  seed: number;
  startedAt: number;
  updatedAt: number;
  rivals: CareerRival[];
  history: SeasonRecord[];
  /** The season under way (null between a promotion and the next series' choice, or once the career is over) */
  season: SeasonState | null;
  /** After a promotion: the series the player may go on to */
  choices: string[];
  score: number;
  /** Rivals this career has raced with (a new grid takes new faces first) */
  raced: string[];
  /** The season just finished, kept for the next one: its race settings and who moved up with the player */
  lastSeason?: SeasonState | null;
}

export interface CareerSave {
  v: 1;
  runs: CareerRun[];
  /** The career shown when the career screen opens */
  activeId: string | null;
  /** Careers deleted (their ids): another device's copy does not bring them back when the saves combine */
  removed?: string[];
  /**
   * Careers this build cannot read (a discipline or a season's series a later build added), as they were read: never
   * shown, chosen, changed or counted, written back unchanged after `runs` (`careerSaveText`). In memory only: absent
   * when there are none
   */
  unread?: UnreadCareer[];
}

/** A career a later build wrote that this one cannot read: kept as it was read, byte for byte */
export type UnreadCareer = { readonly id: string } & { readonly [key: string]: unknown };

export const EMPTY_SAVE: CareerSave = { v: 1, runs: [], activeId: null };

export const DEFAULT_RACE_SETTINGS: Omit<RaceSettings, "gridSize"> = {
  raceLength: "short",
  aiLevel: "expert",
  damage: "reduced",
  qualifying: 5,
};

// ---- Standings

export interface StandingRow {
  who: string;
  points: number;
  wins: number;
  podiums: number;
  /** Rounds raced (with a place) */
  starts: number;
  best: number;
}

/** The championship after the rounds raced: points, then wins, then podiums, then the best finish */
export function seasonStandings(season: SeasonState): StandingRow[] {
  const rows = new Map<string, StandingRow>();
  const row = (who: string) => {
    let r = rows.get(who);
    if (!r) rows.set(who, (r = { who, points: 0, wins: 0, podiums: 0, starts: 0, best: 99 }));
    return r;
  };
  row("me");
  for (const id of season.grid) row(id);
  for (const round of season.rounds) {
    if (!round) continue;
    for (const l of round.lines) {
      const r = row(l.who);
      r.points += l.points;
      r.starts++;
      if (!l.dnf) {
        if (l.position === 1) r.wins++;
        if (l.position <= 3) r.podiums++;
        r.best = Math.min(r.best, l.position);
      }
    }
  }
  return [...rows.values()].sort(
    (a, b) => b.points - a.points || b.wins - a.wins || b.podiums - a.podiums || a.best - b.best || (a.who === "me" ? -1 : b.who === "me" ? 1 : 0)
  );
}

/** Promotion places with this grid: the series' own, scaled when the grid is smaller */
export function promotionPlaces(series: CareerSeries, gridSize: number): number {
  return Math.max(1, Math.round((series.promoteTop * gridSize) / series.grid));
}

// ---- Objectives

const POOL: readonly ObjectiveKind[] = ["poleThreat", "qualifyPro", "podiumThreat", "consistent", "cleanRacer", "leadTheCharge", "putInTheWork", "fastestLap"];

/** Objectives of one kind of skill: a season draws one from each of three kinds, never two of the same */
const CATEGORIES: readonly (readonly ObjectiveKind[])[] = [
  ["poleThreat", "qualifyPro"],
  ["podiumThreat", "consistent"],
  ["fastestLap", "leadTheCharge"],
  ["cleanRacer", "putInTheWork"],
];

/**
 * Three objectives for a season, drawn by its seed from three kinds of skill, their targets fitted to the grid, the
 * rounds and the laps. Without qualifying the grid is the back of the field, so no grid objective is drawn
 */
export function drawObjectives(
  seed: number,
  gridSize: number,
  rounds: number,
  final: boolean,
  opts: { qualifying?: boolean; seasonLaps?: number } = {}
): BonusObjective[] {
  const rng = careerRng(seed);
  const kinds = CATEGORIES.map((c) => c.filter((k) => opts.qualifying !== false || (k !== "poleThreat" && k !== "qualifyPro"))).filter((c) => c.length);
  const out: BonusObjective[] = [];
  while (out.length < 3 && kinds.length) {
    const cat = kinds.splice(Math.floor(rng() * kinds.length), 1)[0];
    const kind = cat[Math.floor(rng() * cat.length)];
    out.push({ kind, target: objectiveTarget(kind, gridSize, rounds, final, opts.seasonLaps ?? rounds * 5) });
  }
  return out;
}

function objectiveTarget(kind: ObjectiveKind, grid: number, rounds: number, final: boolean, seasonLaps: number): number {
  switch (kind) {
    case "poleThreat":
      return grid >= 10 ? 3 : 2;
    case "qualifyPro":
      return Math.max(2, Math.round(grid * 0.45 * 10) / 10);
    case "podiumThreat":
      return final ? 2 : 3;
    case "consistent":
      return Math.max(2, Math.round(grid * 0.4 * 10) / 10);
    case "cleanRacer":
      return Math.max(1, Math.ceil(rounds * 0.6));
    case "leadTheCharge":
      return Math.max(2, Math.round(seasonLaps * 0.2));
    case "putInTheWork":
      return 90;
    case "fastestLap":
      return 1;
  }
}

export interface ObjectiveProgress {
  done: boolean;
  /** Can no longer be done this season */
  failed: boolean;
  /** Not done yet, but where it stands would do it by the season's end */
  onPace: boolean;
  /** Where it stands (a place, an average, a count), null before any round */
  value: number | null;
}

/** Where an objective stands after the rounds raced */
export function objectiveProgress(o: BonusObjective, season: SeasonState): ObjectiveProgress {
  const raced = season.rounds.filter((r): r is RoundResult => r !== null);
  const n = raced.length;
  const left = season.rounds.length - n;
  const total = season.rounds.length || 1;
  // Averages to one decimal, as shown and as judged: the reach check rounds the same way, or a season P1 in every round
  // left would still complete could read failed first
  const tenth = (v: number) => Math.round(v * 10) / 10;
  const avg = (xs: number[]) => (xs.length ? tenth(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  /** An average out of reach: even P1 in every round left would not bring it to the target */
  const averageOut = (xs: number[]) => n > 0 && tenth((xs.reduce((a, b) => a + b, 0) + left) / total) > o.target;
  const once = (best: number | null) => {
    const done = best !== null && best <= o.target;
    return { value: best, done, failed: left === 0 && !done, onPace: false };
  };
  switch (o.kind) {
    case "poleThreat":
      return once(n ? Math.min(...raced.map((r) => r.grid)) : null);
    case "podiumThreat":
      return once(n ? Math.min(...raced.map((r) => (r.dnf ? 99 : r.position))) : null);
    case "qualifyPro":
    case "consistent": {
      const xs = raced.map((r) => (o.kind === "qualifyPro" ? r.grid : r.dnf ? season.race.gridSize : r.position));
      const v = avg(xs);
      const done = left === 0 && v !== null && v <= o.target;
      const failed = (left === 0 && !done) || averageOut(xs);
      return { value: v, done, failed, onPace: !done && !failed && v !== null && v <= o.target };
    }
    case "cleanRacer": {
      const c = raced.filter((r) => !r.dnf && r.penaltyS <= 0).length;
      const done = c >= o.target;
      return { value: c, done, failed: c + left < o.target, onPace: !done && n > 0 && (c / n) * total >= o.target };
    }
    case "leadTheCharge": {
      const c = raced.reduce((a, r) => a + r.lapsLed, 0);
      const done = c >= o.target;
      return { value: c, done, failed: left === 0 && !done, onPace: !done && n > 0 && (c / n) * total >= o.target };
    }
    case "putInTheWork": {
      const laps = raced.reduce((a, r) => a + r.laps, 0);
      const ran = raced.reduce((a, r) => a + r.lapsCompleted, 0);
      const pct = laps ? Math.round((ran / laps) * 100) : null;
      const done = left === 0 && pct !== null && pct >= o.target;
      return { value: pct, done, failed: left === 0 && !done, onPace: !done && left > 0 && pct !== null && pct >= o.target };
    }
    case "fastestLap": {
      const c = raced.filter((r) => r.fastestLap).length;
      const done = c >= o.target;
      return { value: c, done, failed: left === 0 && !done, onPace: false };
    }
  }
}

// ---- Score

const AI_MULT: Record<AiLevel, number> = { low: 8, medium: 14, high: 20, expert: 26 };
const DAMAGE_MULT: Record<DamageLevel, number> = { off: 0, reduced: 1, full: 3 };
const LENGTH_MULT: Record<RaceLength, number> = { short: 0, medium: 2, long: 4, full: 6 };

/** A race's multiplier and what makes it up: the challenge the player took on */
export function raceMultiplierParts(race: RaceSettings): { ai: number; damage: number; length: number; total: number } {
  const ai = AI_MULT[race.aiLevel];
  const damage = DAMAGE_MULT[race.damage];
  const length = LENGTH_MULT[race.raceLength];
  return { ai, damage, length, total: ai + damage + length };
}

export function raceMultiplier(race: RaceSettings): number {
  return raceMultiplierParts(race).total;
}

/** The season's bonus for allowing fewer mulligans than the most */
export const mulliganBonus = (mulligans: number): number => Math.max(0, MAX_MULLIGANS - mulligans) * 300;

export interface RaceScoreParts {
  finish: number;
  grid: number;
  led: number;
  completed: number;
  clean: number;
  podium: number;
  total: number;
  mult: number;
  score: number;
}

/** A race's score: the result and how it was got, times its multiplier */
export function raceScore(
  r: Pick<RoundResult, "position" | "grid" | "lapsLed" | "lapsCompleted" | "laps" | "penaltyS" | "dnf">,
  gridSize: number,
  race: RaceSettings
): RaceScoreParts {
  const finish = r.dnf ? 0 : Math.max(0, gridSize + 1 - r.position) * 12;
  const grid = Math.max(0, gridSize + 1 - r.grid) * 4;
  const led = r.lapsLed * 5;
  const completed = Math.round((100 * r.lapsCompleted) / Math.max(1, r.laps));
  // A clean race in full; one with a small penalty (up to 3 s) in part
  const clean = r.dnf ? 0 : r.penaltyS <= 0 ? 40 : r.penaltyS <= 3 ? 15 : 0;
  const podium = r.dnf ? 0 : r.position === 1 ? 60 : r.position <= 3 ? 25 : 0;
  const total = finish + grid + led + completed + clean + podium;
  const mult = raceMultiplier(race);
  return { finish, grid, led, completed, clean, podium, total, mult, score: total * mult };
}

export interface SeasonScoreParts {
  races: number;
  championship: number;
  points: number;
  objectives: number;
  firstClear: number;
  mulligans: number;
  mult: number;
  score: number;
}

/** A season's score: its races and its result, times a multiplier for the attempts it took */
export function seasonScore(season: SeasonState, series: CareerSeries, promoted: boolean): SeasonScoreParts {
  const rows = seasonStandings(season);
  const place = rows.findIndex((r) => r.who === "me") + 1;
  const me = rows[place - 1];
  const races = season.rounds.reduce((a, r) => a + (r?.score ?? 0), 0);
  const championship = Math.max(0, season.race.gridSize + 1 - place) * 400;
  const points = (me?.points ?? 0) * 20;
  const objectives = season.objectives.filter((o) => objectiveProgress(o, season).done).length * 2000;
  const firstClear = promoted && season.attempt === 1 ? 10000 : 0;
  const mulligans = mulliganBonus(season.settings.mulligans);
  const mult = Math.max(3, 7 - season.attempt);
  return { races, championship, points, objectives, firstClear, mulligans, mult, score: (races + championship + points + objectives + firstClear + mulligans) * mult };
}

// ---- Careers

const now = () => Date.now();

/** What a season's race settings start from: the series' grid within what this game can run */
function raceSettingsFor(series: CareerSeries, prev?: RaceSettings, prevSeries?: CareerSeries): RaceSettings {
  // The series' own grid; the same series again keeps the player's; a player who ran the last series with fewer cars than
  // its own (for the frame rate) runs this one as many short
  const short = prev && prevSeries ? Math.max(0, prevSeries.grid - prev.gridSize) : 0;
  const grid = prev && prevSeries?.id === series.id ? prev.gridSize : series.grid - short;
  return { ...DEFAULT_RACE_SETTINGS, ...(prev ?? {}), gridSize: Math.max(4, Math.min(series.grid, grid, 12)) };
}

/**
 * A season's race settings on adaptive AI in its series: the field's skill (`skill`, else where adaptive AI starts in
 * the series) and the fixed level an older build reads in `aiLevel`
 */
function withAdaptive(season: SeasonState, series: CareerSeries, skill?: number): SeasonState {
  const adaptiveSkill = clampAdaptiveSkill(series, skill ?? startingAdaptiveSkill(series));
  return { ...season, race: { ...season.race, adaptive: true, aiLevel: fixedLevelFor(series, adaptiveSkill) }, adaptiveSkill };
}

/**
 * A season's adaptive AI as an older build can leave it (it keeps `race.adaptive` but knows nothing else of it),
 * settled before this build plans, starts or changes anything on it:
 * - adaptive without a skill (an older build started the season, copying the race settings of the one before): adaptive
 *   AI starts here, at the series' skill for the fixed level the season holds;
 * - in a series the older build knows, `aiLevel` not the fixed level below the adaptive skill (this build always keeps
 *   them together, so the player picked a level on the older build, which kept `adaptive` beside it): fixed at that
 *   level, the adaptive skill kept for a later turn back on, as picking a level here does.
 * The same run when there is nothing to settle (every season this build wrote)
 */
export function settleAdaptive(run: CareerRun): CareerRun {
  const season = run.season ? settledSeason(run.season) : run.season;
  return season === run.season ? run : { ...run, season };
}

/** One season settled as `settleAdaptive` says (the same season when there is nothing to settle) */
function settledSeason(season: SeasonState): SeasonState {
  if (!season.race?.adaptive) return season;
  const series = seriesById(season.seriesId);
  if (!series) return season;
  const skill = season.adaptiveSkill;
  if (typeof skill !== "number" || !Number.isFinite(skill)) {
    const start = clampAdaptiveSkill(series, aiSkillFor(series, season.race.aiLevel));
    return { ...season, adaptiveSkill: start, race: { ...season.race, aiLevel: fixedLevelFor(series, start) } };
  }
  if (isReleasedSeries(season.seriesId) && season.race.aiLevel !== fixedLevelFor(series, clampAdaptiveSkill(series, skill))) {
    const { adaptive: _on, ...race } = season.race;
    void _on;
    return { ...season, race };
  }
  return season;
}

/**
 * A new season in a series: pre-season, the calendar's first circuits, the series' first car. Race settings come from
 * the season before (adaptive AI too: its skill carried over in the same series, a season raced again; from the start
 * in another)
 */
export function newSeason(run: CareerRun, seriesId: string, content: CareerContent, attempt = 1, before?: SeasonState): SeasonState | null {
  // The season before as this build reads it (one an older build finished may hold a fixed level it kept `adaptive` beside)
  const prev = before ? settledSeason(before) : before;
  const series = seriesById(seriesId);
  if (!series) return null;
  const { calendar, cars } = seriesContent(series, content);
  if (!cars.length || calendar.length < 3) return null;
  const length: SeasonLength = prev?.settings.length ?? "medium";
  const n = roundsFor(length, calendar.length);
  const race = raceSettingsFor(series, prev?.race, prev ? seriesById(prev.seriesId) : undefined);
  const used = new Set(run.raced ?? []);
  const carried = attempt > 1 && prev ? prev.grid : (prev?.carried ?? []);
  const gridSeed = run.seed ^ (run.history.length * 7919) ^ (attempt * 104729);
  const grid = drawGrid(run.rivals, race.gridSize - 1, carried, used, gridSeed);
  const circuits = prev && prev.seriesId === seriesId ? prev.settings.circuits.filter((c) => calendar.includes(c)) : calendar.slice(0, n);
  const season: SeasonState = {
    seriesId,
    attempt,
    started: false,
    settings: {
      length,
      circuits: circuits.length >= 3 ? circuits : calendar.slice(0, n),
      mulligans: prev?.settings.mulligans ?? 3,
      car: prev && cars.includes(prev.settings.car) ? prev.settings.car : cars[0],
    },
    race,
    grid,
    rounds: [],
    mulligansUsed: 0,
    objectives: [],
    carried,
  };
  return race.adaptive ? withAdaptive(season, series, prev?.seriesId === seriesId ? prev.adaptiveSkill : undefined) : season;
}

/**
 * A new career in a discipline, starting in `seriesId`: one of the series it starts in with this build
 * (`startingSeries`, its lowest tier that can be raced); null for any other
 */
export function newCareer(discipline: CareerDisciplineId, seriesId: string, content: CareerContent, seed = Math.floor(Math.random() * 2 ** 31)): CareerRun | null {
  const starters = startingSeries(discipline, content);
  if (!starters.some((s) => s.id === seriesId)) return null;
  const run: CareerRun = {
    id: `c${seed.toString(36)}${now().toString(36)}`,
    discipline,
    status: "active",
    seed,
    startedAt: now(),
    updatedAt: now(),
    rivals: makeRivals(seed),
    history: [],
    season: null,
    choices: [],
    score: 0,
    raced: [],
  };
  const first = newSeason(run, seriesId, content);
  if (!first) return null;
  // A new career's field follows the player's pace (adaptive AI) until they pick a fixed level
  const season = withAdaptive(first, seriesById(seriesId)!);
  run.season = season;
  // The other starting series (regions) stay open until the first season starts
  run.choices = starters.map((s) => s.id);
  return run;
}

/** Pre-season changes: the series (among the choices), the car, the season's length and circuits, the mulligans */
export function updateSeasonSettings(run: CareerRun, patch: Partial<SeasonSettings>, content: CareerContent): CareerRun {
  const season = run.season;
  if (!season || season.started) return run;
  const series = seriesById(season.seriesId)!;
  const { calendar, cars } = seriesContent(series, content);
  const next = { ...season.settings, ...patch };
  if (!cars.includes(next.car)) next.car = cars[0];
  next.mulligans = Math.max(0, Math.min(MAX_MULLIGANS, Math.round(next.mulligans)));
  const n = roundsFor(next.length, calendar.length);
  if (patch.length && !patch.circuits) next.circuits = calendar.slice(0, n);
  next.circuits = [...new Set(next.circuits.filter((c) => calendar.includes(c)))];
  if (next.circuits.length !== n) {
    // Keep the player's picks and fill (or trim) to the season's length in calendar order
    const fill = calendar.filter((c) => !next.circuits.includes(c));
    next.circuits = [...next.circuits, ...fill].slice(0, n);
  }
  return touch({ ...run, season: { ...season, settings: next } });
}

/**
 * A change of race settings. Adaptive AI: `adaptive: true` turns it on (the field starts from the season's adaptive
 * skill if it has one, else from the fixed level's skill; an `aiLevel` beside it is ignored), `adaptive: false` turns it
 * off at the fixed level the patch names (or the one `aiLevel` holds). A fixed `aiLevel` alone is a fixed level: it
 * turns adaptive AI off too, as picking a level in place of "Adaptive" does
 */
export type RaceSettingsPatch = Partial<Omit<RaceSettings, "adaptive">> & { adaptive?: boolean };

/** Race settings: any time between rounds */
export function updateRaceSettings(saved: CareerRun, patch: RaceSettingsPatch): CareerRun {
  const run = settleAdaptive(saved);
  const season = run.season;
  if (!season) return saved;
  const series = seriesById(season.seriesId)!;
  const { adaptive: wantAdaptive, ...rest } = patch;
  const race: RaceSettings = { ...season.race, ...rest };
  let adaptiveSkill = season.adaptiveSkill;
  const on = wantAdaptive === true || (wantAdaptive === undefined && patch.aiLevel === undefined && Boolean(season.race.adaptive));
  if (on) {
    // From where the field is now: the season's adaptive skill, or the fixed level's
    adaptiveSkill = clampAdaptiveSkill(series, adaptiveSkill ?? aiSkillFor(series, season.race.aiLevel));
    race.adaptive = true;
    race.aiLevel = fixedLevelFor(series, adaptiveSkill);
  } else {
    // A fixed level: the key goes (absent is fixed, an old build's meaning); the season's adaptive skill stays for a
    // later turn back on
    delete race.adaptive;
  }
  // The grid's size is part of the season once it is under way (its drivers are drawn)
  race.gridSize = season.started ? season.race.gridSize : Math.max(4, Math.min(12, series.grid, Math.round(race.gridSize)));
  let grid = season.grid;
  if (!season.started && race.gridSize !== season.race.gridSize) {
    grid = drawGrid(run.rivals, race.gridSize - 1, season.carried, new Set(run.raced ?? []), run.seed ^ (run.history.length * 7919) ^ (season.attempt * 104729));
  }
  return touch({ ...run, season: { ...season, race, grid, ...(adaptiveSkill !== undefined ? { adaptiveSkill } : {}) } });
}

/**
 * Start the season: its settings locked, its rounds and objectives set. `lapM` is each circuit's lap in metres, so the
 * objectives' targets fit the laps the season really has; without it each round counts as a mid-length lap
 */
export function startSeason(run: CareerRun, lapM?: (trackId: string) => number): CareerRun {
  const season = run.season;
  if (!season || season.started) return run;
  const series = seriesById(season.seriesId)!;
  // A lap that is not known (or not a length) counts as a mid-length one: a long circuit has far fewer laps than that,
  // and "lead a fifth of the laps" drawn from mid-length laps asked for a third of a season at Le Mans
  const lapOf = (id: string): number => {
    const m = lapM?.(id);
    return typeof m === "number" && Number.isFinite(m) && m > 0 ? m : 4000;
  };
  const seasonLaps = season.settings.circuits.reduce((a, id) => a + lapsFor(series, season.race.raceLength, lapOf(id)), 0);
  const objectives = drawObjectives(
    run.seed ^ (run.history.length * 31) ^ season.attempt,
    season.race.gridSize,
    season.settings.circuits.length,
    Boolean(series.final),
    { qualifying: season.race.qualifying > 0, seasonLaps }
  );
  return touch({
    ...run,
    // The choice of series is made now
    choices: [],
    raced: [...new Set([...(run.raced ?? []), ...season.grid])],
    // Scored on version 2 from its first round to its last (score-v2.ts): a season started before stays on version 1
    season: { ...season, started: true, rounds: season.settings.circuits.map(() => null), objectives, mulligansUsed: 0, scoring: 2 },
  });
}

/**
 * Pick the series to race next: after a promotion, or at the start of a career, among the series open to the player.
 * Until the season starts the player can still change their mind (iRacing: try another path open at this level before
 * the first race), so the choices stay open until `startSeason`
 */
export function chooseSeries(run: CareerRun, seriesId: string, content: CareerContent): CareerRun {
  if (run.season?.started || !run.choices.includes(seriesId) || run.season?.seriesId === seriesId) return run;
  const attempt = 1;
  let season = newSeason(run, seriesId, content, attempt, run.history.length ? lastSeasonAsPrev(run) : undefined);
  if (!season) return run;
  // The first season's other starting series: adaptive AI as the series it replaces had it (from the start in this one)
  if (!run.history.length && run.season?.race.adaptive && !season.race.adaptive) season = withAdaptive(season, seriesById(seriesId)!);
  return touch({ ...run, season });
}

/** The season just finished, as far as the next one keeps from it: race settings and who moves up */
function lastSeasonAsPrev(run: CareerRun): SeasonState | undefined {
  return run.lastSeason ?? undefined;
}

/** The round to race next (index), or null when the season is done */
export function nextRound(season: SeasonState): number | null {
  if (!season.started) return null;
  const i = season.rounds.findIndex((r) => r === null);
  return i < 0 ? null : i;
}

/**
 * The series that race in all weathers: modern racing cars on rain tyres. Road cars on their street tyres and the
 * historic and classic series race dry. Typed per family so a new series family has to be placed. A family's entry
 * never changes once shipped: it decides the weather of rounds already in players' saves.
 *
 * The new families (career v2) by their nearest existing counterpart: Formula Classic, 25 and 26 as the Grand Prix
 * (Formula 1 races in the rain); the GT Challenge (the GT3 cars) and the GT4 Cup as the GT3 series; the Hypercar (the
 * LMDh) and the Prototype Sprint as the Endurance series; the Stock Cup as the Touring Cup (the road ladder's tier 1:
 * a real racing car on racing tyres); the GTE series as the GT3 series and the LMP2 as the Endurance series (both raced
 * at Le Mans on rain tyres). Dry: Formula Student as the Club Cup (the entry tier), GT1 Legends as the classic GT series
 * (GT cars of the 2000s)
 */
const ALL_WEATHER: Readonly<Record<CareerSeriesFamily, boolean>> = {
  clubCup: false,
  coupeCup: false,
  touringCup: true,
  classicGt: false,
  protoCup: false,
  gt3: true,
  endurance: true,
  grandPrix: true,
  procar: false,
  group4: false,
  canAm: false,
  stockCup: true,
  formulaStudent: false,
  formulaClassic: true,
  formula25: true,
  formula26: true,
  gt4Cup: true,
  protoSprint: true,
  gtChallenge: true,
  gte: true,
  lmp2: true,
  gt1Legends: false,
  hypercar: true,
};

/**
 * A round's conditions, the same every time it is raced (from the career's seed): mostly dry, by day, with now and then
 * an overcast or a wet round in the series that race in all weathers (`ALL_WEATHER`); a circuit raced under lights
 * keeps its night
 */
export function roundConditions(
  run: Pick<CareerRun, "seed" | "history">,
  seriesId: string,
  roundIndex: number,
  circuitNight: boolean
): { weather: WeatherPresetId; timeOfDay: TimeOfDayId } {
  const rng = careerRng(run.seed ^ (run.history.length * 7349) ^ ((roundIndex + 1) * 1597) ^ seriesId.length * 31);
  const family = seriesById(seriesId)?.family;
  const allWeather = family !== undefined && ALL_WEATHER[family];
  const w = rng();
  const weather: WeatherPresetId = allWeather && w < 0.12 ? "light_rain" : w < (allWeather ? 0.3 : 0.15) ? "overcast" : "clear";
  const days: readonly TimeOfDayId[] = ["morning", "noon", "afternoon", "afternoon", "golden_hour"];
  const timeOfDay: TimeOfDayId = circuitNight ? "night" : days[Math.floor(rng() * days.length)];
  return { weather, timeOfDay };
}

// ---- Test days

/** Where a test day runs: the next round's circuit (the first before the season starts), and that round */
export function testCircuit(season: SeasonState): { trackId: string; roundIndex: number } | null {
  const roundIndex = season.started ? (nextRound(season) ?? 0) : 0;
  const trackId = season.settings.circuits[roundIndex];
  return trackId ? { trackId, roundIndex } : null;
}

/** The season's test day on a circuit in a car, once one has a lap */
export function seasonTest(season: SeasonState, trackId: string, car: CarId): TestDayResult | null {
  return season.tests?.find((t) => t.trackId === trackId && t.car === car) ?? null;
}

const better = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

/** Laps of a test day added to the season's on that circuit in that car: the laps summed, the better best, the newest target */
export function recordTestDay(run: CareerRun, add: TestDayResult): CareerRun {
  const season = run.season;
  if (!season || add.laps <= 0) return run;
  const tests = season.tests ?? [];
  const had = seasonTest(season, add.trackId, add.car);
  const merged: TestDayResult = had
    ? {
        ...had,
        laps: had.laps + add.laps,
        bestMs: better(had.bestMs, add.bestMs),
        targetMs: add.targetMs ?? had.targetMs,
        // Counted only from the build that counts them: an older test day's laps before it stay uncounted
        ...(add.cleanLaps !== undefined ? { cleanLaps: (typeof had.cleanLaps === "number" ? had.cleanLaps : 0) + add.cleanLaps } : {}),
      }
    : { ...add };
  return touch({ ...run, season: { ...season, tests: had ? tests.map((t) => (t === had ? merged : t)) : [...tests, merged] } });
}

/** The field's adaptive skill set (and `aiLevel` kept at the fixed level below it); the same run when nothing moves */
function setAdaptiveSkill(run: CareerRun, series: CareerSeries, skill: number): CareerRun {
  const season = run.season;
  if (!season) return run;
  const adaptiveSkill = clampAdaptiveSkill(series, skill);
  const aiLevel = fixedLevelFor(series, adaptiveSkill);
  if (season.adaptiveSkill === adaptiveSkill && season.race.aiLevel === aiLevel) return run;
  return touch({ ...run, season: { ...season, adaptiveSkill, race: { ...season.race, aiLevel } } });
}

/** The rivals' own paces (`rivalPace`) of the season's grid */
function gridPaces(run: CareerRun, season: SeasonState): number[] {
  return season.grid
    .map((id) => run.rivals.find((r) => r.id === id))
    .filter((r): r is CareerRival => Boolean(r))
    .map(rivalPace);
}

/** A test day's target lap, as `testTarget` gave it in that drive: the lap, the field's skill and the reference's base */
export interface TestTargetUsed {
  trackId: string;
  car: CarId;
  targetMs: number;
  targetSkill: number;
  refBase: number;
}

/**
 * Adaptive AI from the pre-season test day (before round 1, on round 1's circuit in the season's car): the season's
 * best clean lap there against the target, setting the field's skill outright within the series' range (adaptive-ai.ts).
 * Worked out from the start each time, so another lap only moves it by being quicker. Nothing without a clean lap, off
 * adaptive AI, or once a round is raced
 */
export function calibrateFromTestLaps(saved: CareerRun, used: TestTargetUsed): CareerRun {
  const run = settleAdaptive(saved);
  const season = run.season;
  const series = season ? seriesById(season.seriesId) : undefined;
  if (!season || !series || !season.race.adaptive || season.rounds.some(Boolean)) return saved;
  if (used.trackId !== season.settings.circuits[0] || used.car !== season.settings.car) return saved;
  const bestMs = seasonTest(season, used.trackId, used.car)?.bestMs ?? null;
  const targetOwnPace = promotionRivalPace(gridPaces(run, season), promotionPlaces(series, season.race.gridSize));
  if (bestMs === null || targetOwnPace === null) return saved;
  const cal = calibrateFromTestDay(series, {
    skill: startingAdaptiveSkill(series),
    bestMs,
    targetMs: used.targetMs,
    targetSkill: used.targetSkill,
    targetOwnPace,
    refBase: used.refBase,
  });
  return cal.target === null ? saved : setAdaptiveSkill(run, series, cal.skill);
}

/** A race's pace for adaptive AI (round-tally.ts): medians of clean race laps, and qualifying's laps */
export interface RacePace {
  playerMedianMs: number | null;
  fieldMedianMs: number | null;
  playerQualifyingMs?: number | null;
  fieldQualifyingMedianMs?: number | null;
  /** The base of the reference lap the AI's qualifying laps came from (qualifying.ts) */
  qualifyingRefBase?: number;
}

/**
 * Adaptive AI after a round on it: the field's skill stepped from the one raced at toward the player's race pace (at
 * most +3 / -2, nothing within the deadband; qualifying only raises it), `aiLevel` kept at the fixed level below it
 */
export function calibrateAfterRace(run: CareerRun, plan: CareerRacePlan, pace: RacePace): CareerRun {
  const season = run.season;
  const series = season ? seriesById(season.seriesId) : undefined;
  if (!season || !series || !plan.adaptive || !season.race.adaptive) return run;
  const fieldOwnPace = medianOf(gridPaces(run, season));
  if (fieldOwnPace === null) return run;
  const cal = calibrateFromRace(series, { skill: plan.aiSkill, fieldOwnPace, ...pace });
  return setAdaptiveSkill(run, series, cal.skill);
}

export interface SeasonCalibration {
  adaptive: boolean;
  /** The field's skill (0-100): adaptive AI's, or the fixed level's */
  skill: number;
  /** The fixed level the skill reads as (`aiLevel`) */
  level: AiLevel;
  /** How far adaptive AI has the player's pace: no clean lap yet, one or two, or enough (or a round raced) */
  state: CalibrationState;
}

/** Where a season's adaptive AI stands, for the screens and the test day's chip */
export function seasonCalibration(season: SeasonState): SeasonCalibration | null {
  const series = seriesById(season.seriesId);
  if (!series) return null;
  const first = season.settings.circuits[0];
  const test = first ? seasonTest(season, first, season.settings.car) : null;
  // A test day kept before clean laps were counted: its best is one at least
  const cleanLaps = Math.max(typeof test?.cleanLaps === "number" ? test.cleanLaps : 0, test?.bestMs ? 1 : 0);
  return {
    adaptive: Boolean(season.race.adaptive),
    skill: fieldSkillOf(series, season.race, season.adaptiveSkill),
    level: season.race.aiLevel,
    state: calibrationState(cleanLaps, season.rounds.filter(Boolean).length),
  };
}

/**
 * The lap a test day aims at (ms): the qualifying lap the season's field would do here at the pace of its last
 * promotion place (the AI car the player must beat to finish inside the places), from a reference lap of the car on
 * the circuit (`refLapMs` at `refBase`, as qualifying takes the AI cars' laps from it: qualifying.ts). The field's
 * pace as the race sets it (ai-opponents.ts): each rival's own, spread and scaled by the series' AI level
 */
export function testTargetMs(run: CareerRun, refLapMs: number, refBase: number): number | null {
  return testTarget(run, refLapMs, refBase)?.ms ?? null;
}

/** `testTargetMs` and the field's skill it was worked out at (adaptive AI's, or the fixed level's): a test day's lap against it calibrates adaptive AI */
export function testTarget(run: CareerRun, refLapMs: number, refBase: number): { ms: number; skill: number } | null {
  const season = run.season;
  const series = season ? seriesById(season.seriesId) : undefined;
  if (!season || !series || !(refLapMs > 0) || !(refBase > 0)) return null;
  const skill = fieldSkillOf(series, season.race, season.adaptiveSkill);
  const mods = aiSkillModifiers(skill);
  const paces = season.grid
    .map((id) => run.rivals.find((r) => r.id === id))
    .filter((r): r is CareerRival => Boolean(r))
    .map((r) => Math.min(0.999, (1 - (1 - rivalPace(r)) * mods.spread) * mods.paceMult))
    .sort((a, b) => b - a);
  if (!paces.length) return null;
  const places = promotionPlaces(series, season.race.gridSize);
  return { ms: aiQualifyingMs(refLapMs, refBase, paces[Math.min(paces.length - 1, Math.max(0, places - 1))]), skill };
}

/** Why a career can't be driven on this build (a round or a test day); null when it can */
export type DriveBlock = { reason: "carMissing"; car: string };

/**
 * A season saved by a build with a car this one lacks (a newer build, or one with more cars) is never driven: another car
 * would stand in for it. The screens say why from this
 */
export function driveBlockOf(run: CareerRun, content: CareerContent): DriveBlock | null {
  const car = run.season?.settings.car;
  return car && !content.cars.has(car) ? { reason: "carMissing", car } : null;
}

/** What the race of the next round is: its circuit, laps, stops, the field's skill and drivers */
export interface CareerRacePlan {
  roundIndex: number;
  trackId: string;
  laps: number;
  pitStops: number;
  /** The field's skill (`fieldSkillOf`: adaptive AI's, or the fixed level's) */
  aiSkill: number;
  /** The field is on adaptive AI (its skill then stored with the round) */
  adaptive?: true;
  damage: DamageLevel;
  qualifying: QualifyingMinutes;
  car: CarId;
  /** The rivals in grid order (ids), and the codes they race under */
  drivers: { id: string; code: string }[];
}

export function racePlan(saved: CareerRun, lapLengthM: (trackId: string) => number, playerCode: string): CareerRacePlan | null {
  // The field's skill as this build reads it (an older build's season settled first: `markRoundStarted` stores that)
  const run = settleAdaptive(saved);
  const season = run.season;
  if (!season) return null;
  const i = nextRound(season);
  if (i === null) return null;
  const series = seriesById(season.seriesId)!;
  const trackId = season.settings.circuits[i];
  const laps = lapsFor(series, season.race.raceLength, lapLengthM(trackId));
  return {
    roundIndex: i,
    trackId,
    laps,
    pitStops: stopsFor(series, season.race.raceLength, laps),
    aiSkill: fieldSkillOf(series, season.race, season.adaptiveSkill),
    ...(season.race.adaptive && season.adaptiveSkill !== undefined ? { adaptive: true as const } : {}),
    damage: season.race.damage,
    qualifying: season.race.qualifying,
    car: season.settings.car,
    drivers: season.grid.map((id) => {
      const r = run.rivals.find((x) => x.id === id)!;
      return { id, code: rivalCode(r, playerCode) };
    }),
  };
}

/**
 * The race setup a round runs on: the player's own (`base`) for what the career leaves to them (the launch, the AI
 * grid's look), with the round's distance, field, grid, damage, start, rules, qualifying and stops over it. A round is
 * always run over its laps: a timed race picked for AI races (#316) never reaches it
 */
export function careerRoundSetup(base: RaceSetup, plan: Pick<CareerRacePlan, "laps" | "drivers" | "damage" | "qualifying" | "pitStops">): RaceSetup {
  return {
    ...base,
    laps: plan.laps,
    length: "laps",
    opponents: plan.drivers.length,
    grid: "back",
    aiGrid: "qualifying",
    damage: plan.damage,
    startMode: "standing",
    aggression: "normal",
    rulePreset: "auto",
    trackLimits: "auto",
    qualifying: plan.qualifying,
    pitStops: plan.pitStops,
    // A round's rules are the career's: its cars on their fixed fuel loads (race-fuel.ts)
    fuelUse: false,
  };
}

/** A finished race as the race reports it: places by the code the race showed */
export interface RaceOutcome {
  /** In finishing order */
  results: { code: string; isPlayer: boolean; position: number; dnf?: boolean; dq?: boolean; gridPosition?: number; lapsCompleted?: number; bestLapMs?: number | null; penaltyS?: number }[];
  laps: number;
  lapsLed: number;
  /** What version 2 scores the player on (round-tally.ts collects it in a race); absent: not recorded, scores nothing */
  cleanLaps?: number;
  avgPos?: number;
  incidents?: number;
  realism?: SimRealism;
}

/**
 * Record the next round's result (by the codes of the plan the race was run from), scored on the season's version: a
 * season on version 1 stores the round exactly as before; on version 2 the round keeps what its score came from (the
 * per-lap data, the mulligans spent on it, the field's skill while adaptive, the multiplier's parts). The mulligans
 * counted on the round start over
 */
export function recordRound(run: CareerRun, plan: CareerRacePlan, outcome: RaceOutcome): CareerRun {
  const season = run.season;
  if (!season || nextRound(season) !== plan.roundIndex) return run;
  const byCode = new Map(plan.drivers.map((d) => [d.code, d.id]));
  const lines: RoundLine[] = [];
  let fastest: { who: string; ms: number } | null = null;
  for (const r of outcome.results) {
    const who = r.isPlayer ? "me" : byCode.get(r.code);
    if (!who) continue;
    const out = Boolean(r.dnf || r.dq);
    lines.push({ who, position: r.position, points: out ? 0 : pointsFor(r.position), dnf: out || undefined });
    if (!out && r.bestLapMs && (!fastest || r.bestLapMs < fastest.ms)) fastest = { who, ms: r.bestLapMs };
  }
  const me = outcome.results.find((r) => r.isPlayer);
  const dnf = !me || Boolean(me.dnf || me.dq);
  const base = {
    position: me?.position ?? season.race.gridSize,
    grid: me?.gridPosition ?? season.race.gridSize,
    lapsLed: outcome.lapsLed,
    lapsCompleted: me?.lapsCompleted ?? 0,
    laps: outcome.laps,
    penaltyS: me?.penaltyS ?? 0,
    dnf,
  };
  const points = lines.find((l) => l.who === "me")?.points ?? 0;
  const fastestLap = fastest?.who === "me";
  let result: RoundResult;
  if (scoringVersionOf(season) === 2) {
    const series = seriesById(season.seriesId)!;
    const adaptive = Boolean(plan.adaptive);
    const v2: Pick<RoundResult, "cleanLaps" | "avgPos" | "incidents" | "realism" | "retries" | "aiSkill"> = {};
    if (isCount(outcome.cleanLaps)) v2.cleanLaps = Math.min(outcome.cleanLaps, base.lapsCompleted);
    if (typeof outcome.avgPos === "number" && Number.isFinite(outcome.avgPos) && outcome.avgPos >= 1) v2.avgPos = Math.round(outcome.avgPos * 100) / 100;
    if (isCount(outcome.incidents)) v2.incidents = outcome.incidents;
    if (outcome.realism) v2.realism = outcome.realism;
    v2.retries = retriesOn(season, plan.roundIndex);
    if (adaptive) v2.aiSkill = plan.aiSkill;
    const b = raceScoreV2(
      { ...base, fastestLap, ...v2 },
      { gridSize: season.race.gridSize, race: { ...season.race, qualifying: plan.qualifying, damage: plan.damage, ...(adaptive ? { adaptive: true } : { adaptive: undefined }) }, series, adaptiveSkill: adaptive ? plan.aiSkill : undefined }
    );
    const multParts = Object.fromEntries(b.multParts.map((p) => [p.id, p.value])) as Record<MultPartId, number>;
    result = { trackId: plan.trackId, ...base, points, fastestLap, score: b.score, mult: b.mult, lines, ...v2, multParts };
  } else {
    const sc = raceScore(base, season.race.gridSize, season.race);
    result = { trackId: plan.trackId, ...base, points, fastestLap, score: sc.score, mult: sc.mult, lines };
  }
  const rounds = season.rounds.slice();
  rounds[plan.roundIndex] = result;
  return touch({ ...run, season: { ...withoutRetries(season), rounds, racing: undefined } });
}

const isCount = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;

/** Mulligans counted on round `roundIndex`: none when they were counted on another round (an older build recorded it) */
function retriesOn(season: SeasonState, roundIndex: number): number {
  if (!isCount(season.roundRetries)) return 0;
  return season.roundRetriesFor === undefined || season.roundRetriesFor === roundIndex ? season.roundRetries : 0;
}

/** The season without the mulligans counted on a round */
function withoutRetries(season: SeasonState): SeasonState {
  const { roundRetries: _spent, roundRetriesFor: _on, ...rest } = season;
  void _spent;
  void _on;
  return rest;
}

/**
 * A mulligan: the round raced again (none recorded); null when none are left. On scoring version 2 it is counted on the
 * round too (`roundRetries`: each one takes the round's multiplier down)
 */
export function spendMulligan(run: CareerRun): CareerRun | null {
  const season = run.season;
  if (!season || season.mulligansUsed >= season.settings.mulligans) return null;
  const i = nextRound(season);
  const retries = scoringVersionOf(season) === 2 && i !== null ? { roundRetries: retriesOn(season, i) + 1, roundRetriesFor: i } : {};
  return touch({ ...run, season: { ...season, mulligansUsed: season.mulligansUsed + 1, racing: undefined, ...retries } });
}

/** The season's latest recorded round (index), when the rounds before it are all recorded and none after; else null */
export function latestRecordedRound(season: SeasonState): number | null {
  if (!season.started) return null;
  const next = nextRound(season);
  const last = next === null ? season.rounds.length - 1 : next - 1;
  if (last < 0 || !season.rounds[last] || season.rounds.slice(last + 1).some(Boolean)) return null;
  return last;
}

/**
 * The season's latest recorded round raced again on a mulligan (the race-done card's Retry), scoring version 2 only:
 * the round comes out (its points, places and objectives with it, all worked out from the rounds), a mulligan is spent,
 * the mulligans counted on the round go on from the round's own (each takes its multiplier x0.85 again), and adaptive
 * AI goes back to the skill the round was raced at. What is left is the season as a restart during that race would have
 * left it: under way, the round not recorded, a state every build since mulligans could write. Null when not allowed:
 * a version 1 season (its rounds are never raced again after their flag), no mulligan left, a round under way, no
 * recorded round. `after`: the run's `updatedAt` is made later than it (the saved copy a retry replaces; the cloud save
 * keeps the later copy of a run)
 */
export function retryRound(run: CareerRun, after = run.updatedAt): CareerRun | null {
  const season = run.season;
  if (!season || scoringVersionOf(season) !== 2 || season.racing !== undefined) return null;
  if (season.mulligansUsed >= season.settings.mulligans) return null;
  const last = latestRecordedRound(season);
  if (last === null) return null;
  const round = season.rounds[last]!;
  const series = seriesById(season.seriesId);
  const rounds = season.rounds.slice();
  rounds[last] = null;
  const retries = (isCount(round.retries) ? round.retries : 0) + 1;
  // The field as it was for the round (adaptive AI stepped after it): its skill, and the fixed level an older build reads
  const skill = round.aiSkill;
  const adaptive =
    series && season.race.adaptive && typeof skill === "number" && Number.isFinite(skill)
      ? { adaptiveSkill: skill, race: { ...season.race, aiLevel: fixedLevelFor(series, skill) } }
      : {};
  return {
    ...run,
    season: { ...season, rounds, mulligansUsed: season.mulligansUsed + 1, racing: undefined, roundRetries: retries, roundRetriesFor: last, ...adaptive },
    updatedAt: Math.max(now(), after + 1),
  };
}

/** The next round has started: kept in the save until it has a result or a mulligan */
export function markRoundStarted(saved: CareerRun, roundIndex: number): CareerRun {
  const run = settleAdaptive(saved);
  const season = run.season;
  if (!season || nextRound(season) !== roundIndex) return saved;
  // Mulligans counted on another round (one an older build recorded) are not this round's
  const own = season.roundRetriesFor === undefined || season.roundRetriesFor === roundIndex ? season : withoutRetries(season);
  return touch({ ...run, season: { ...own, racing: roundIndex } });
}

/** A round given up without a mulligan: the player out of it (last, no points), the field as it was not raced */
export function retireFromRound(run: CareerRun, plan: CareerRacePlan): CareerRun {
  const season = run.season;
  if (!season || nextRound(season) !== plan.roundIndex) return run;
  // The field's finish the round would likely have had: the quicker drivers first, with some luck in it
  const rng = careerRng(run.seed ^ (plan.roundIndex * 2654435761) ^ (run.history.length * 97));
  const order = plan.drivers
    .map((d) => ({ d, k: (run.rivals.find((r) => r.id === d.id)?.rating ?? 0.5) + (rng() - 0.5) * 0.5 }))
    .sort((a, b) => b.k - a.k)
    .map((x) => x.d);
  return recordRound(run, plan, {
    results: [
      ...order.map((d, i) => ({ code: d.code, isPlayer: false, position: i + 1, lapsCompleted: plan.laps })),
      { code: "", isPlayer: true, position: order.length + 1, dnf: true, lapsCompleted: 0 },
    ],
    laps: plan.laps,
    lapsLed: 0,
  });
}

export interface SeasonEnd {
  run: CareerRun;
  record: SeasonRecord;
  /** promoted (to `choices`), complete (top of the ladder), retry (another attempt), over (attempts used up) */
  outcome: "promoted" | "complete" | "retry" | "over";
  /** Rivals promoted with the player */
  alongside: string[];
  parts: SeasonScoreParts;
}

/** Close a season whose rounds are all raced */
export function endSeason(run: CareerRun, content: CareerContent): SeasonEnd | null {
  const season = run.season;
  if (!season || !season.started || nextRound(season) !== null) return null;
  const series = seriesById(season.seriesId)!;
  const rows = seasonStandings(season);
  const place = rows.findIndex((r) => r.who === "me") + 1;
  const places = promotionPlaces(series, season.race.gridSize);
  const promoted = place <= places;
  const parts = seasonScore(season, series, promoted);
  const me = rows[place - 1];
  const record: SeasonRecord = {
    seriesId: season.seriesId,
    attempt: season.attempt,
    car: season.settings.car,
    position: place,
    points: me?.points ?? 0,
    promoted,
    // The race scoring it was on (absent: version 1, as every season before it)
    ...(scoringVersionOf(season) === 2 ? { scoring: 2 as const } : {}),
    objectivesDone: season.objectives.filter((o) => objectiveProgress(o, season).done).length,
    objectivesTotal: season.objectives.length,
    mulligansUsed: season.mulligansUsed,
    rounds: season.rounds.length,
    wins: me?.wins ?? 0,
    podiums: me?.podiums ?? 0,
    score: parts.score,
    endedAt: now(),
    archive: {
      circuits: season.settings.circuits,
      rounds: season.rounds,
      standings: rows,
      objectives: season.objectives.map((o) => ({ kind: o.kind, target: o.target, done: objectiveProgress(o, season).done })),
      parts,
      alongside: [],
      race: season.race,
    },
  };
  // The best of the rest move up too (at most three), when the player does and there is a step up
  const alongside = promoted && !series.final ? rows.filter((r) => r.who !== "me").slice(0, Math.min(3, places)).map((r) => r.who) : [];
  record.archive!.alongside = alongside;
  const history = [...run.history, record];
  const score = run.score + parts.score;
  let next: CareerRun;
  let outcome: SeasonEnd["outcome"];
  if (promoted && series.final) {
    outcome = "complete";
    next = { ...run, history, score, season: null, choices: [], status: "complete", lastSeason: { ...season, carried: alongside } };
  } else if (promoted) {
    outcome = "promoted";
    // The next series this build can race (walking on past a step it cannot: promotionChoices)
    const choices = promotionChoices(series, content).map((s) => s.id);
    next = { ...run, history, score, season: null, choices, lastSeason: { ...season, carried: alongside } };
    if (!choices.length) {
      outcome = "complete";
      next.status = "complete";
    }
  } else if (season.attempt < MAX_ATTEMPTS) {
    outcome = "retry";
    const again = newSeason({ ...run, history }, season.seriesId, content, season.attempt + 1, season);
    next = { ...run, history, score, season: again, choices: [] };
  } else {
    outcome = "over";
    next = { ...run, history, score, season: null, choices: [], status: "over" };
  }
  return { run: touch(next), record, outcome, alongside, parts };
}

function touch(run: CareerRun): CareerRun {
  return { ...run, updatedAt: now() };
}

// ---- Save

export function loadCareerSave(): CareerSave {
  if (typeof window === "undefined") return EMPTY_SAVE;
  try {
    const raw = window.localStorage.getItem(CAREER_STORAGE_KEY);
    if (!raw) return EMPTY_SAVE;
    // Read as saved (parseCareerSave keeps its text); a season an older build left adaptive AI half set on is settled
    // in memory, kept with the next change of the save
    const save = parseCareerSave(JSON.parse(raw));
    const runs = save.runs.map(settleAdaptive);
    return runs.some((r, i) => r !== save.runs[i]) ? { ...save, runs } : save;
  } catch {
    return EMPTY_SAVE;
  }
}

/** Writes the save; its text is stable for the same careers (the cloud save hashes it) */
export function storeCareerSave(save: CareerSave): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CAREER_STORAGE_KEY, careerSaveText(save));
  } catch {
    // Storage full or blocked: progress lasts for this session only
  }
}

/**
 * The save's stored text: the careers this build cannot read go back into `runs`, after its own, as they were read (the
 * account sync combines saves by `runs`, and a later build reads them there). Without any, the text is the save's own
 */
export function careerSaveText(save: CareerSave): string {
  const { unread, ...rest } = save;
  return JSON.stringify(unread?.length ? { ...rest, runs: [...rest.runs, ...unread] } : rest);
}

/**
 * A stored career as this build sees it: one it reads; one a later build wrote that it cannot read (a discipline, or a
 * season's series, it does not know), kept unread; or anything else, dropped
 */
function careerKind(c: unknown): "read" | "unread" | null {
  if (!c || typeof c !== "object") return null;
  const x = c as Record<string, unknown>;
  if (typeof x.id !== "string") return null;
  if (!CAREER_DISCIPLINES.includes(x.discipline as CareerDisciplineId)) return typeof x.discipline === "string" ? "unread" : null;
  if (!Array.isArray(x.rivals) || !Array.isArray(x.history)) return null;
  const season = x.season as SeasonState | null;
  if (season === null) return "read";
  if (!season || typeof season !== "object") return null;
  if (seriesById(movedSeriesId(season))) return "read";
  return typeof season.seriesId === "string" ? "unread" : null;
}

/**
 * A save read back: the careers this build understands; those a later build wrote that it cannot read kept aside as
 * they were (`unread`); anything else dropped
 */
export function parseCareerSave(raw: unknown): CareerSave {
  if (!raw || typeof raw !== "object") return EMPTY_SAVE;
  const r = raw as Partial<CareerSave>;
  if (r.v !== 1 || !Array.isArray(r.runs)) return EMPTY_SAVE;
  const read: CareerRun[] = [];
  const later: UnreadCareer[] = [];
  for (const c of r.runs as unknown[]) {
    const kind = careerKind(c);
    if (kind === "read") read.push(c as CareerRun);
    else if (kind === "unread") later.push(c as UnreadCareer);
  }
  const runs = read.map(cleanTestDays).map(moveToOwnSeries);
  const removed = Array.isArray(r.removed) ? r.removed.filter((id): id is string => typeof id === "string") : [];
  const unread = later.filter((c) => !removed.includes(c.id));
  return {
    v: 1,
    runs: runs.filter((c) => !removed.includes(c.id)),
    // The career shown may be one this build cannot read (a later build showed it last): kept, the screens open on the
    // careers home, until the player opens another
    activeId:
      typeof r.activeId === "string" && (runs.some((c) => c.id === r.activeId) || unread.some((c) => c.id === r.activeId)) ? r.activeId : (runs[0]?.id ?? null),
    ...(removed.length ? { removed } : {}),
    ...(unread.length ? { unread } : {}),
  };
}

/**
 * Series a car raced in before it had one of its own: until the Scirocco got the Coupé Cup, the Club Cup was raced in
 * the Liana or the Scirocco, the player's pick (the whole grid in the same car)
 */
const MOVED_SERIES: readonly { from: string; car: CarId; to: string }[] = (["americas", "europe", "asiaPacific"] as const).map((r) => ({
  from: `clubCup_${r}`,
  car: "vw-scirocco-gtx",
  to: `coupeCup_${r}`,
}));

/** The series a season (or a season's record) in this car belongs to now */
function movedSeriesId(s: { seriesId: string; car?: CarId; settings?: { car?: CarId } }): string {
  const car = s.settings?.car ?? s.car;
  return MOVED_SERIES.find((m) => m.from === s.seriesId && m.car === car)?.to ?? s.seriesId;
}

/**
 * A career from before a car had its own series, carried over: its seasons in that car (under way, done and kept for
 * the next) move to the car's series of the same region with their rounds, results, attempts and test days; a season
 * still in pre-season takes the new series' calendar (the player's circuits on it kept); a career still choosing its
 * first series has the new ones to choose from too. A career with nothing to move comes back as it was (the same
 * object)
 */
function moveToOwnSeries(run: CareerRun): CareerRun {
  const moveSeason = <T extends SeasonState | null | undefined>(season: T): T => {
    if (!season) return season;
    const to = movedSeriesId(season);
    const series = seriesById(to);
    if (to === season.seriesId || !series) return season;
    if (season.started) return { ...season, seriesId: to };
    // Pre-season: the season's length in rounds of the new calendar, the player's circuits on it first
    const n = roundsFor(season.settings.length, series.calendar.length);
    const kept = season.settings.circuits.filter((c) => series.calendar.includes(c));
    const circuits = [...kept, ...series.calendar.filter((c) => !kept.includes(c))].slice(0, n);
    return { ...season, seriesId: to, settings: { ...season.settings, circuits } };
  };
  const season = moveSeason(run.season);
  const lastSeason = moveSeason(run.lastSeason);
  const history = run.history.some((h) => movedSeriesId(h) !== h.seriesId) ? run.history.map((h) => ({ ...h, seriesId: movedSeriesId(h) })) : run.history;
  // Still choosing where to start (a first season's pre-season): the series that came in since are open too
  const opens = Array.isArray(run.choices) ? MOVED_SERIES.filter((m) => run.choices.includes(m.from) && !run.choices.includes(m.to)).map((m) => m.to) : [];
  const choices = opens.length ? CAREER_SERIES.filter((s) => run.choices.includes(s.id) || opens.includes(s.id)).map((s) => s.id) : run.choices;
  if (season === run.season && lastSeason === run.lastSeason && history === run.history && choices === run.choices) return run;
  return { ...run, season: season ?? null, ...(lastSeason !== undefined ? { lastSeason } : {}), history, choices };
}

/** A career's test days as saved, anything malformed dropped; a career without any comes back as it was (the same object) */
function cleanTestDays(run: CareerRun): CareerRun {
  const season = cleanSeasonTests(run.season);
  const last = cleanSeasonTests(run.lastSeason);
  return season === run.season && last === run.lastSeason ? run : { ...run, season: season ?? null, ...(last !== undefined ? { lastSeason: last } : {}) };
}

function cleanSeasonTests<T extends SeasonState | null | undefined>(season: T): T {
  if (!season || typeof season !== "object" || !("tests" in season)) return season;
  const raw: unknown = season.tests;
  const tests = Array.isArray(raw) ? raw.filter(isTestDayResult) : [];
  if (Array.isArray(raw) && tests.length === raw.length) return season;
  const { tests: _dropped, ...rest } = season;
  void _dropped;
  return (tests.length ? { ...rest, tests } : rest) as T;
}

function isTestDayResult(t: unknown): t is TestDayResult {
  if (!t || typeof t !== "object") return false;
  const x = t as Record<string, unknown>;
  const ms = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v) && v > 0);
  return (
    typeof x.trackId === "string" &&
    typeof x.car === "string" &&
    typeof x.laps === "number" &&
    Number.isInteger(x.laps) &&
    x.laps >= 0 &&
    ms(x.bestMs) &&
    ms(x.targetMs)
  );
}

/** Replace one career in the save (or add it), and make it the one shown */
export function withRun(save: CareerSave, run: CareerRun): CareerSave {
  const runs = save.runs.some((c) => c.id === run.id) ? save.runs.map((c) => (c.id === run.id ? run : c)) : [...save.runs, run];
  return { ...save, runs, activeId: run.id };
}

/** Delete a career: the careers kept unread keep their place (the career shown stays one, unless it was this one) */
export function withoutRun(save: CareerSave, id: string): CareerSave {
  const runs = save.runs.filter((c) => c.id !== id);
  const removed = [...new Set([...(save.removed ?? []), id])];
  const unread = save.unread?.filter((c) => c.id !== id);
  return { ...save, runs, removed, activeId: save.activeId === id ? (runs[0]?.id ?? null) : save.activeId, ...(save.unread ? { unread } : {}) };
}
