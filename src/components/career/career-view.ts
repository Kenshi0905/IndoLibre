/**
 * What the career screens show, worked out from the save and the career's own functions (src/lib/career/): the hub's
 * tabs, a discipline's start and top in this build, the path ahead of a series, the promotion fight, the player's
 * season numbers, a round's score as it was stored, the next race's briefing, adaptive AI's state and the multiplier a
 * race would score at. Pure: no React, no DOM, no translations (the components word it).
 *
 * A round's score is never worked out again from the season's settings as they are now: its multiplier and score are
 * the stored ones, and the multiplier's parts are shown only where they add up to the stored multiplier
 * (`roundScoreView`).
 */
import type { CarId } from "@/lib/cars/car-registry";
import {
  AI_LEVELS,
  lapsFor,
  promotionChoices,
  seriesAvailable,
  seriesById,
  seriesOf,
  startingSeries,
  stopsFor,
  type AiLevel,
  type CareerContent,
  type CareerDisciplineId,
  type CareerSeries,
  type RaceLength,
} from "@/lib/career/ladder";
import {
  MAX_ATTEMPTS,
  nextRound,
  promotionPlaces,
  raceMultiplierParts,
  roundConditions,
  seasonScore,
  seasonStandings,
  type CareerRun,
  type RaceSettings,
  type RoundResult,
  type SeasonRecord,
  type SeasonScoreParts,
  type SeasonState,
  type StandingRow,
} from "@/lib/career/career-state";
import {
  roundBreakdown,
  scoringVersionOf,
  type MultPart,
  type MultPartId,
  type RaceScoreBreakdown,
  type ScoringVersion,
} from "@/lib/career/score-v2";
import {
  ADAPTIVE_MULT_CAP,
  adaptiveAiMultiplier,
  calibrationState,
  fieldSkillOf,
  fixedLevelFor,
  startingAdaptiveSkill,
  type CalibrationState,
} from "@/lib/career/adaptive-ai";
import type { TimeOfDayId, WeatherPresetId } from "@/lib/sim/weather";
import type { DamageLevel } from "@/lib/sim/car-damage";

// ---- The hub's tabs

/**
 * The hub's tabs, in order. Data-driven so a tab can be added without touching the screen's layout: its id joins
 * `CareerHubTabId`, its entry goes in `CAREER_HUB_TABS`, and the hub (CareerHub.tsx) must then give it a panel (its
 * `panels` record is typed by this id, so the compiler asks for one).
 */
export type CareerHubTabId = "careers" | "past";

export interface CareerHubTabContext {
  /** Careers complete or over */
  pastCount: number;
}

export interface CareerHubTabDef {
  id: CareerHubTabId;
  /** Its label's key under `menu.career` */
  label: "hubTabCareers" | "hubTabPast";
  shown: (ctx: CareerHubTabContext) => boolean;
}

export const CAREER_HUB_TABS: readonly CareerHubTabDef[] = [
  { id: "careers", label: "hubTabCareers", shown: () => true },
  // EXTENSION POINT: the career leaderboard (SPEC 5.1 and 7), behind NEXT_PUBLIC_CAREER_BOARD. Add "leaderboard" to
  // `CareerHubTabId`, an entry here such as
  //   { id: "leaderboard", label: "hubTabLeaderboard", shown: (ctx) => ctx.careerBoard }
  // (with `careerBoard` added to `CareerHubTabContext` and set by the hub from the flag), its message, and its panel
  // in CareerHub's `panels`. Nothing else in the hub needs to change.
  { id: "past", label: "hubTabPast", shown: () => true },
];

export function careerHubTabs(ctx: CareerHubTabContext): CareerHubTabDef[] {
  return CAREER_HUB_TABS.filter((t) => t.shown(ctx));
}

// ---- Disciplines

export interface DisciplineOutline {
  discipline: CareerDisciplineId;
  /** The series a career starts in with this build (its lowest tier that can be raced) */
  starters: CareerSeries[];
  /** Where it tops out in this build: its final series that can be raced (else its highest that can) */
  top: CareerSeries[];
  /** Series below the start that this build cannot race (their cars are still to come): a career starts there later */
  lowerMissing: CareerSeries[];
  /** Steps from the start to the top (1 when it starts at the top) */
  steps: number;
}

/** A discipline as its start card tells it; null when this build cannot race it */
export function disciplineOutline(discipline: CareerDisciplineId, content: CareerContent): DisciplineOutline | null {
  const starters = startingSeries(discipline, content);
  if (!starters.length) return null;
  const all = seriesOf(discipline);
  const open = all.filter((s) => seriesAvailable(s, content));
  const finals = open.filter((s) => s.final);
  const topTier = Math.max(...open.map((s) => s.tier));
  const top = finals.length ? finals : open.filter((s) => s.tier === topTier);
  const startTier = starters[0].tier;
  const lowerMissing = all.filter((s) => s.tier < startTier);
  const tiers = new Set(open.filter((s) => s.tier >= startTier && s.tier <= top[0].tier).map((s) => s.tier));
  return { discipline, starters, top, lowerMissing, steps: tiers.size };
}

// ---- The path ahead

export interface PathAhead {
  /** Series won through before this one, in order (one per tier) */
  done: CareerSeries[];
  current: CareerSeries;
  /** What a promotion out of the current series opens in this build (empty at the top) */
  next: CareerSeries[];
  /** The top of the ladder in this build, when it is further than `next` */
  top: CareerSeries[];
  /** Tiers between `next` and `top` not shown (0 when `top` follows `next` or there is no `top`) */
  between: number;
}

export function pathAhead(run: Pick<CareerRun, "history" | "discipline">, current: CareerSeries, content: CareerContent): PathAhead {
  const seen = new Set<string>();
  const done: CareerSeries[] = [];
  for (const h of run.history) {
    if (!h.promoted || h.seriesId === current.id || seen.has(h.seriesId)) continue;
    const s = seriesById(h.seriesId);
    if (!s) continue;
    seen.add(s.id);
    done.push(s);
  }
  const next = current.final ? [] : promotionChoices(current, content);
  const outline = disciplineOutline(run.discipline, content);
  const nextTier = next.length ? Math.max(...next.map((s) => s.tier)) : current.tier;
  const top = outline && !next.some((s) => s.final) && outline.top[0].tier > nextTier ? outline.top : [];
  const tiersBetween = top.length
    ? new Set(seriesOf(run.discipline).filter((s) => seriesAvailable(s, content) && s.tier > nextTier && s.tier < top[0].tier).map((s) => s.tier)).size
    : 0;
  return { done, current, next, top, between: tiersBetween };
}

// ---- The promotion fight

export interface PromotionStatus {
  /** The player's championship place, null before any round */
  place: number | null;
  /** Promotion places this season */
  cut: number;
  state: "notStarted" | "onPace" | "behind";
  /**
   * Points: on pace, the lead over the first driver outside the places; behind, what the last driver inside has more.
   * Null before any round or with no one on the other side of the cut
   */
  gap: number | null;
  rounds: number;
  raced: number;
}

export function promotionStatus(season: SeasonState, series: CareerSeries, rows: readonly StandingRow[] = seasonStandings(season)): PromotionStatus {
  const cut = promotionPlaces(series, season.race.gridSize);
  const raced = season.rounds.filter(Boolean).length;
  const rounds = season.started ? season.rounds.length : season.settings.circuits.length;
  if (!raced) return { place: null, cut, state: "notStarted", gap: null, rounds, raced };
  const i = rows.findIndex((r) => r.who === "me");
  const place = i + 1;
  const me = rows[i];
  if (place <= cut) {
    const out = rows[cut];
    return { place, cut, state: "onPace", gap: out ? me.points - out.points : null, rounds, raced };
  }
  const last = rows[cut - 1];
  return { place, cut, state: "behind", gap: last ? last.points - me.points : null, rounds, raced };
}

// ---- The player's season

export interface PlayerSeasonStats {
  raced: number;
  /** Mean grid place, null before any round */
  avgStart: number | null;
  /** Mean finishing place (a DNF counts as last, as the objectives count it), null before any round */
  avgFinish: number | null;
  dnfs: number;
  /** Incidents charged to the player, summed over the rounds that recorded them; null when none did */
  incidents: number | null;
  /** Rounds that recorded incidents (older rounds did not) */
  incidentRounds: number;
  lapsLed: number;
  /** Clean laps out of laps completed, over the rounds that recorded them; null when none did */
  cleanLaps: { clean: number; of: number } | null;
}

const tenth = (v: number) => Math.round(v * 10) / 10;

export function playerSeasonStats(rounds: readonly (RoundResult | null)[], gridSize: number): PlayerSeasonStats {
  const raced = rounds.filter((r): r is RoundResult => r !== null);
  const n = raced.length;
  const mean = (xs: number[]) => (xs.length ? tenth(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const withIncidents = raced.filter((r) => typeof r.incidents === "number" && Number.isFinite(r.incidents));
  const withClean = raced.filter((r) => typeof r.cleanLaps === "number" && Number.isFinite(r.cleanLaps));
  return {
    raced: n,
    avgStart: mean(raced.map((r) => r.grid)),
    avgFinish: mean(raced.map((r) => (r.dnf ? gridSize : r.position))),
    dnfs: raced.filter((r) => r.dnf).length,
    incidents: withIncidents.length ? withIncidents.reduce((a, r) => a + (r.incidents as number), 0) : null,
    incidentRounds: withIncidents.length,
    lapsLed: raced.reduce((a, r) => a + r.lapsLed, 0),
    cleanLaps: withClean.length
      ? { clean: withClean.reduce((a, r) => a + (r.cleanLaps as number), 0), of: withClean.reduce((a, r) => a + r.lapsCompleted, 0) }
      : null,
  };
}

// ---- A round's score, as stored

export interface RoundScoreView {
  /** The breakdown to show: its `mult` and `score` are always the round's stored ones */
  breakdown: RaceScoreBreakdown;
  /** The multiplier's parts add up to the stored multiplier (else only the parts the round itself carries are listed) */
  partsKnown: boolean;
  version: ScoringVersion;
}

const round2 = (x: number) => Math.round(x * 100) / 100;
const MULT_PART_IDS: readonly MultPartId[] = ["ai", "length", "damage", "incidents", "realism"];

/** The multiplier parts a round stored itself (scoring version 2 rounds); null when it stored none or they are malformed */
function storedParts(round: RoundResult): MultPart[] | null {
  const raw: unknown = (round as { multParts?: unknown }).multParts;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const parts: MultPart[] = [];
  for (const id of MULT_PART_IDS) {
    const value = rec[id];
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    parts.push({ id, value });
  }
  return parts;
}

export interface RoundScoreContext {
  /** The season's scoring version (`SeasonState.scoring` / `SeasonRecord.scoring`) */
  scoring?: number;
  gridSize: number;
  /** The season's race settings as they are now (or as archived): the parts of a round that kept none */
  race: RaceSettings;
  series: Pick<CareerSeries, "skill">;
}

/**
 * A raced round's itemized score: score-v2.ts `roundBreakdown` (the one breakdown of a stored round: its lines from the
 * round's own fields, its multiplier and score the stored ones, a version 2 round's parts its own), and what the
 * screens add to it: whether the parts add up to the stored multiplier. Where they don't (a round that kept no parts,
 * whose season's settings changed since), only the parts the round carries itself are listed (its incidents and
 * realism, and the AI part when it was adaptive); a version 1 round lists none then
 */
export function roundScoreView(round: RoundResult, ctx: RoundScoreContext): RoundScoreView {
  const version = scoringVersionOf({ scoring: ctx.scoring });
  const b = roundBreakdown(round, { version, gridSize: ctx.gridSize, series: ctx.series, race: ctx.race });
  const sum = round2(b.multParts.reduce((a, p) => a + p.value, 0));
  if (version === 1) {
    const known = sum === round.mult;
    return { version, partsKnown: known, breakdown: known ? b : { ...b, multParts: [], multBase: round.mult } };
  }
  const own = storedParts(round);
  const known = (own !== null || !round.multParts) && round2(sum * b.retryFactor) === round.mult;
  if (known) return { version, partsKnown: true, breakdown: b };
  const adaptive = typeof round.aiSkill === "number" && Number.isFinite(round.aiSkill);
  // Parts the round stored that don't add up (malformed): none listed
  const carried = round.multParts
    ? []
    : b.multParts.filter(
        (p) => (p.id === "incidents" && typeof round.incidents === "number") || (p.id === "realism" && Boolean(round.realism)) || (p.id === "ai" && adaptive)
      );
  return { version, partsKnown: false, breakdown: { ...b, multParts: carried } };
}

// ---- The multiplier a race would score at

export interface MultiplierPreview {
  version: ScoringVersion;
  adaptive: boolean;
  /** The AI part: the fixed level's, or adaptive AI's at the field's skill now (at most 23) */
  ai: number;
  length: number;
  damage: number;
  /** Version 2: what a race can add on top (no incidents 3, full realism 2) */
  upTo: number;
  /** The settings' own parts added up */
  base: number;
  /** Fixed Expert's AI part, the highest */
  expertAi: number;
  adaptiveCap: number;
}

/**
 * The multiplier the season's settings give a race. A season on version 1 scores by the fixed level whatever the
 * adaptive switch says; pre-season and version 2 seasons score adaptive AI by its skill
 */
export function multiplierPreview(season: SeasonState, series: CareerSeries): MultiplierPreview {
  const version: ScoringVersion = season.started ? scoringVersionOf(season) : 2;
  const fixed = raceMultiplierParts(season.race);
  const adaptive = version === 2 && Boolean(season.race.adaptive);
  const ai = adaptive ? adaptiveAiMultiplier(series, fieldSkillOf(series, season.race, season.adaptiveSkill ?? startingAdaptiveSkill(series))) : fixed.ai;
  const base = round2(ai + fixed.length + fixed.damage);
  return {
    version,
    adaptive,
    ai,
    length: fixed.length,
    damage: fixed.damage,
    upTo: version === 2 ? 5 : 0,
    base,
    expertAi: raceMultiplierParts({ ...season.race, aiLevel: "expert" }).ai,
    adaptiveCap: ADAPTIVE_MULT_CAP,
  };
}

// ---- The next race

export interface RaceBriefing {
  roundIndex: number;
  rounds: number;
  trackId: string;
  laps: number;
  stops: number;
  raceLength: RaceLength;
  /** Qualifying minutes (0: none, the player starts at the back) */
  qualifying: number;
  weather: WeatherPresetId;
  timeOfDay: TimeOfDayId;
  /** Career rounds start from the grid */
  start: "standing";
  damage: DamageLevel;
  /** The field's skill (0-100) */
  skill: number;
  adaptive: boolean;
  /** A required stop not made costs this at the flag */
  missedStopS: number;
}

/**
 * The next round as it will be raced: its circuit, laps and stops (by the circuit's length, as the race plan has
 * them), its weather and time of day (the same every time it is raced), the field's skill. `night`: the circuit is
 * raced under lights by default (track-registry `trackDefaultTimeOfDay`)
 */
export function raceBriefing(season: SeasonState, run: Pick<CareerRun, "seed" | "history">, lapLengthM: (trackId: string) => number, night: (trackId: string) => boolean): RaceBriefing | null {
  const i = nextRound(season);
  const series = seriesById(season.seriesId);
  if (i === null || !series) return null;
  const trackId = season.settings.circuits[i];
  const laps = lapsFor(series, season.race.raceLength, lapLengthM(trackId));
  const c = roundConditions(run, season.seriesId, i, night(trackId));
  return {
    roundIndex: i,
    rounds: season.rounds.length,
    trackId,
    laps,
    stops: stopsFor(series, season.race.raceLength, laps),
    raceLength: season.race.raceLength,
    qualifying: season.race.qualifying,
    weather: c.weather,
    timeOfDay: c.timeOfDay,
    start: "standing",
    damage: season.race.damage,
    skill: fieldSkillOf(series, season.race, season.adaptiveSkill),
    adaptive: Boolean(season.race.adaptive),
    missedStopS: 30,
  };
}

// ---- Season score so far

/** The season's score if it ended now (promoted when inside the places) */
export function seasonScoreSoFar(season: SeasonState, series: CareerSeries): SeasonScoreParts {
  const status = promotionStatus(season, series);
  return seasonScore(season, series, status.state === "onPace");
}

// ---- History

export interface LedgerRow {
  /** 1-based */
  season: number;
  record: SeasonRecord;
  /** The career score after it */
  running: number;
}

export function careerLedger(history: readonly SeasonRecord[]): LedgerRow[] {
  let running = 0;
  return history.map((record, i) => {
    running += record.score;
    return { season: i + 1, record, running };
  });
}

/** How a finished season ended */
export function recordOutcome(record: SeasonRecord): "promoted" | "complete" | "retry" | "over" {
  if (record.promoted) return seriesById(record.seriesId)?.final ? "complete" : "promoted";
  return record.attempt >= MAX_ATTEMPTS ? "over" : "retry";
}

// ---- Keep racing

export interface KeepRacingTarget {
  trackId: string;
  car: CarId;
}

/**
 * The car and circuit to carry on with after a season: the season's car on the last circuit raced in it. Null when
 * this build lacks either (no id it lacks leaves the career)
 */
export function keepRacingTarget(run: CareerRun, content: CareerContent, record?: SeasonRecord): KeepRacingTarget | null {
  const fromSeason = (car: CarId, circuits: readonly string[], rounds: readonly (RoundResult | null)[]) => {
    for (let i = rounds.length - 1; i >= 0; i--) {
      const r = rounds[i];
      if (r) return { car, trackId: r.trackId };
    }
    return circuits.length ? { car, trackId: circuits[circuits.length - 1] } : null;
  };
  const rec = record ?? run.history[run.history.length - 1];
  const t = rec?.archive ? fromSeason(rec.car, rec.archive.circuits, rec.archive.rounds) : run.season?.started ? fromSeason(run.season.settings.car, run.season.settings.circuits, run.season.rounds) : null;
  if (!t || !content.cars.has(t.car) || !content.tracks.has(t.trackId)) return null;
  return t;
}

// ---- Hub cards

export interface RunProgress {
  /** 1-based season number */
  season: number;
  phase: "preseason" | "racing" | "seasonDone" | "choosing" | "finished";
  /** Rounds raced and the season's rounds */
  raced: number;
  rounds: number;
  series: CareerSeries | null;
}

export function runProgress(run: CareerRun): RunProgress {
  const season = run.season;
  const n = run.history.length + 1;
  if (season) {
    const series = seriesById(season.seriesId) ?? null;
    if (!season.started) return { season: n, phase: "preseason", raced: 0, rounds: season.settings.circuits.length, series };
    const raced = season.rounds.filter(Boolean).length;
    return { season: n, phase: nextRound(season) === null ? "seasonDone" : "racing", raced, rounds: season.rounds.length, series };
  }
  const last = run.history[run.history.length - 1];
  const series = last ? (seriesById(last.seriesId) ?? null) : null;
  if (run.status === "active" && run.choices.length) return { season: n, phase: "choosing", raced: 0, rounds: 0, series };
  return { season: run.history.length, phase: "finished", raced: last?.rounds ?? 0, rounds: last?.rounds ?? 0, series };
}

// ---- A raced round's season

/**
 * The season a round was raced in, as far as the save still has it: the season under way when it is the round's
 * series, else the latest archived season of that series (the round that ended a season is reported after the season
 * is filed). Null when neither is there (a save from before seasons were archived)
 */
export function seasonOfRound(run: Pick<CareerRun, "season" | "history"> | undefined, seriesId: string): SeasonState | null {
  if (!run) return null;
  if (run.season && run.season.seriesId === seriesId && run.season.started) return run.season;
  for (let i = run.history.length - 1; i >= 0; i--) {
    const rec = run.history[i];
    if (rec.seriesId !== seriesId || !rec.archive) continue;
    return seasonFromRecord(rec);
  }
  return null;
}

/** An archived season as a season state (for its standings, objectives and rounds); null without an archive */
export function seasonFromRecord(rec: SeasonRecord): SeasonState | null {
  if (!rec.archive) return null;
  return {
    seriesId: rec.seriesId,
    attempt: rec.attempt,
    started: true,
    settings: { length: "medium", circuits: rec.archive.circuits, mulligans: 0, car: rec.car },
    race: rec.archive.race,
    grid: rec.archive.standings.filter((r) => r.who !== "me").map((r) => r.who),
    rounds: rec.archive.rounds,
    mulligansUsed: rec.mulligansUsed,
    objectives: rec.archive.objectives.map((o) => ({ kind: o.kind, target: o.target })),
    carried: [],
    scoring: rec.scoring,
  };
}

/** The season with only its rounds up to `upTo` (inclusive) raced: the championship and objectives at that point */
export function seasonUpTo(season: SeasonState, upTo: number): SeasonState {
  return { ...season, rounds: season.rounds.map((r, i) => (i <= upTo ? r : null)) };
}

/**
 * Who the AI part of a round's multiplier was: adaptive AI's skill when the round carries it, else the fixed level
 * whose multiplier the part is (only when the parts are known). Null when it cannot be told
 */
export function roundAiOf(round: RoundResult, view: RoundScoreView): { skill: number } | { level: AiLevel } | null {
  if (typeof round.aiSkill === "number" && Number.isFinite(round.aiSkill)) return { skill: Math.round(round.aiSkill) };
  if (!view.partsKnown) return null;
  const ai = view.breakdown.multParts.find((p) => p.id === "ai");
  if (!ai) return null;
  const level = AI_LEVELS.find((l) => raceMultiplierParts({ aiLevel: l, damage: "off", raceLength: "short", gridSize: 4, qualifying: 0 }).ai === ai.value);
  return level ? { level } : null;
}
