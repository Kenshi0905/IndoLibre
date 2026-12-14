/**
 * Adaptive AI for the career (career v2): the field's skill follows the player's pace, a round at a time, instead of a
 * fixed level picked by the player.
 *
 * - **The skill** (`SeasonState.adaptiveSkill`, 0-100, a whole number) starts at the series' Medium, or where the
 *   pre-season test day puts it when the player set a clean lap there.
 * - **Calibration** compares lap times only: the player's against the field's reference at the skill the field ran at,
 *   turned into the skill at which that reference driver would lap as fast as the player. It never touches the AI's
 *   physics or the player's car. Before round 1 the reference is the test day's target lap (`testTargetMs`: the
 *   field's last promotion place in qualifying trim); after each race it is the field's median lap.
 * - **Limits**: at most +3 and -2 a round after a race, always within `series.skill - 16 .. series.skill + 7` (the Low
 *   and Expert levels' skills). Qualifying pace can only raise it (no sandbagging a qualifying lap to soften the field).
 * - **Deadband**: a lap within 0.3 % of the reference moves nothing (the race's step, or the test day's start stays at
 *   the skill the target was set at). The skill moves about a point per 0.1 % of lap time, so without it every round
 *   would swing the full step on a median's noise.
 * - **Old builds** read `race.aiLevel` only: while adaptive it holds the fixed level nearest below the skill.
 * - **The multiplier** follows the fixed levels' over the skill's offset from the series' own (-16: 8, -8: 14, 0: 20,
 *   +7: 26), capped at 23, so fixed Expert keeps the highest one.
 *
 * Pace and skill: the race gives each AI driver a pace from its rival's rating, spread and scaled by the field's skill
 * (`aiSkillModifiers`: `pace = min(0.999, (1 - (1 - own) x spread) x paceMult)`, as `testTargetMs` and the AI field
 * apply it), and a lap at a pace is `ref x (base + AI_QUALI_SLOPE x (1 - pace))` (`aiQualifyingMs`, the slope measured
 * on AI fields). Both are the game's own relations; `paceMult` and `spread` are piecewise linear in skill between the
 * anchors of ai-tuning.ts, so the pace is non-decreasing in skill and the skill for a pace is found by bisection
 * (`skillForFieldPace`), flat where the 0.999 cap bites.
 *
 * Pure: no React, no DOM.
 */
import { aiSkillModifiers } from "@/lib/sim/ai-tuning";
import { AI_QUALI_SLOPE } from "@/lib/sim/qualifying";
import { AI_LEVELS, aiSkillFor, type AiLevel, type CareerSeries } from "./ladder";

/** The most a race moves the skill up, and down */
export const ADAPTIVE_STEP_UP = 3;
export const ADAPTIVE_STEP_DOWN = 2;
/** The skill's reach around the series' own: Low's and Expert's offsets (`aiSkillFor`) */
export const ADAPTIVE_MIN_OFFSET = -16;
export const ADAPTIVE_MAX_OFFSET = 7;
/** The adaptive multiplier's cap: under fixed Expert's 26 */
export const ADAPTIVE_MULT_CAP = 23;
/** The fixed levels' AI multipliers by skill offset, interpolated between */
const MULT_ANCHORS: readonly (readonly [offset: number, mult: number])[] = [
  [-16, 8],
  [-8, 14],
  [0, 20],
  [7, 26],
];

/** A lap this close to the reference (a share of its time) moves the skill by nothing */
export const ADAPTIVE_DEADBAND = 0.003;

/** The lap is within the deadband of the reference: as quick as the field there, for calibration */
export function withinDeadband(lapMs: number, refMs: number): boolean {
  return Math.abs(lapMs - refMs) <= ADAPTIVE_DEADBAND * refMs;
}

/** Clean laps a calibration is `ready` with (before any race of the season) */
export const ADAPTIVE_READY_LAPS = 3;

export type CalibrationState = "start" | "almost" | "ready";

type SeriesSkill = Pick<CareerSeries, "skill">;

/** The skills adaptive AI may set in a series: from its Low level's to its Expert level's */
export function adaptiveRange(series: SeriesSkill): { min: number; max: number } {
  const s = series as CareerSeries;
  return { min: aiSkillFor(s, "low"), max: aiSkillFor(s, "expert") };
}

/** A skill within the series' range, as a whole number */
export function clampAdaptiveSkill(series: SeriesSkill, skill: number): number {
  const { min, max } = adaptiveRange(series);
  if (!Number.isFinite(skill)) return startingAdaptiveSkill(series);
  return Math.max(min, Math.min(max, Math.round(skill)));
}

/** Where adaptive AI starts before any test day: the series' Medium */
export function startingAdaptiveSkill(series: SeriesSkill): number {
  return aiSkillFor(series as CareerSeries, "medium");
}

/**
 * The skill the field races at: the adaptive skill while adaptive (and set), else the fixed level's. The one place
 * a race plan and a test day's target should take the field's skill from once adaptive AI is wired in
 */
export function fieldSkillOf(series: SeriesSkill, race: { aiLevel: AiLevel; adaptive?: true }, adaptiveSkill?: number): number {
  if (race.adaptive && typeof adaptiveSkill === "number" && Number.isFinite(adaptiveSkill)) return clampAdaptiveSkill(series, adaptiveSkill);
  return aiSkillFor(series as CareerSeries, race.aiLevel);
}

/**
 * The fixed level kept in `race.aiLevel` while adaptive: the highest whose skill is not above the adaptive skill
 * (Low under Low's). Always one of the four old values, so an old build that reads the save scores sanely
 */
export function fixedLevelFor(series: SeriesSkill, skill: number): AiLevel {
  let level: AiLevel = "low";
  for (const l of AI_LEVELS) if (aiSkillFor(series as CareerSeries, l) <= skill) level = l;
  return level;
}

/**
 * The AI part of the race multiplier while adaptive: the fixed levels' multipliers interpolated over the skill's
 * offset from the series' own, capped at 23, to one decimal
 */
export function adaptiveAiMultiplier(series: SeriesSkill, skill: number): number {
  const off = Math.max(MULT_ANCHORS[0][0], Math.min(MULT_ANCHORS[MULT_ANCHORS.length - 1][0], skill - series.skill));
  let i = 0;
  while (i < MULT_ANCHORS.length - 2 && off > MULT_ANCHORS[i + 1][0]) i++;
  const [o0, m0] = MULT_ANCHORS[i];
  const [o1, m1] = MULT_ANCHORS[i + 1];
  const m = m0 + ((m1 - m0) * (off - o0)) / (o1 - o0);
  return Math.round(Math.min(ADAPTIVE_MULT_CAP, m) * 10) / 10;
}

/** The calibration's state for the UI: no clean lap yet, one or two, or enough (or a race already run this season) */
export function calibrationState(cleanLaps: number, racesRun = 0): CalibrationState {
  if (racesRun > 0 || cleanLaps >= ADAPTIVE_READY_LAPS) return "ready";
  return cleanLaps >= 1 ? "almost" : "start";
}

// ---- Pace and skill

/** An AI driver's pace in a field at `skill`, from its own (`rivalPace`): as `testTargetMs` and the AI field set it */
export function fieldPace(skill: number, ownPace: number): number {
  const mods = aiSkillModifiers(skill);
  return Math.min(0.999, (1 - (1 - ownPace) * mods.spread) * mods.paceMult);
}

/**
 * The lowest skill (0-100) at which a driver of `ownPace` runs at `pace` in the field: 0 below the slowest it can be,
 * 100 above the quickest. Bisection over the non-decreasing `fieldPace`
 */
export function skillForFieldPace(pace: number, ownPace: number): number {
  if (!Number.isFinite(pace)) return 0;
  if (fieldPace(0, ownPace) >= pace) return 0;
  if (fieldPace(100, ownPace) < pace) return 100;
  let lo = 0;
  let hi = 100;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (fieldPace(mid, ownPace) >= pace) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * The pace a lap of `lapMs` stands for, beside a reference lap of `refMs` at `refPace`: from a lap at a pace being
 * `ref x (base + AI_QUALI_SLOPE x (1 - pace))` (`aiQualifyingMs`). `base`: the reference lap's (1 for a lap at full
 * pace, as race laps are; the test day's reference base for its target)
 */
export function paceOfLap(lapMs: number, refMs: number, refPace: number, base = 1): number {
  const unit = refMs / (base + AI_QUALI_SLOPE * (1 - refPace));
  return 1 - (lapMs / unit - base) / AI_QUALI_SLOPE;
}

/**
 * The skill at which the reference driver (own pace `refOwnPace`, lapping in `refMs` with the field at `refSkill`)
 * would lap in `lapMs`: the field's skill that matches the player's lap, unrounded
 */
export function skillMatchingLap(lapMs: number, refMs: number, refSkill: number, refOwnPace: number, base = 1): number {
  return skillForFieldPace(paceOfLap(lapMs, refMs, fieldPace(refSkill, refOwnPace), base), refOwnPace);
}

/** The driver whose pace a test day's target is set by: the field's last promotion place (`testTargetMs`'s pick) */
export function promotionRivalPace(ownPaces: readonly number[], promotionPlaces: number): number | null {
  if (!ownPaces.length) return null;
  const sorted = [...ownPaces].sort((a, b) => b - a);
  return sorted[Math.min(sorted.length - 1, Math.max(0, promotionPlaces - 1))];
}

/** The median of some numbers (the mean of the middle two for an even count); null for none */
export function medianOf(xs: readonly number[]): number | null {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// ---- Calibration

export interface Calibration {
  /** The skill after this step (a whole number in the series' range) */
  skill: number;
  /** Where the player's pace alone would put it (in the range, before the step's limit); null without a clean lap */
  target: number | null;
}

/** A step's limit: at most `up` higher and `down` lower than the skill before it */
export interface StepLimit {
  up: number;
  down: number;
}

const RACE_STEP: StepLimit = { up: ADAPTIVE_STEP_UP, down: ADAPTIVE_STEP_DOWN };

function stepTo(series: SeriesSkill, skill: number, target: number | null, limit: StepLimit | null): Calibration {
  const from = clampAdaptiveSkill(series, skill);
  if (target === null) return { skill: from, target: null };
  const t = clampAdaptiveSkill(series, target);
  const moved = limit ? Math.max(from - limit.down, Math.min(from + limit.up, t)) : t;
  return { skill: clampAdaptiveSkill(series, moved), target: t };
}

export interface TestDayCalibrationInput {
  /** The skill before (the series' Medium for a new season: `startingAdaptiveSkill`) */
  skill: number;
  /** The player's best clean lap of the test day (ms); null without one */
  bestMs: number | null;
  /** The test day's target lap (ms, `testTargetMs`) */
  targetMs: number | null;
  /** The field's skill the target was worked out at (today `aiSkillFor(series, race.aiLevel)`) */
  targetSkill: number;
  /** Own pace (`rivalPace`) of the driver the target is set by: `promotionRivalPace` of the season's grid */
  targetOwnPace: number;
  /** The target's reference base (`ReferenceLap.base`); 1 when not known */
  refBase?: number;
}

/**
 * Before round 1: the skill from the pre-season test day, the best clean lap against the target. By default it sets
 * the start outright within the series' range (SPEC 4: "starts ... from the pre-season test day"); `limit` holds it to
 * a race's step instead. Without a clean lap or a target the skill stays
 */
export function calibrateFromTestDay(series: SeriesSkill, t: TestDayCalibrationInput, limit: StepLimit | null = null): Calibration {
  if (!(t.bestMs !== null && t.bestMs > 0) || !(t.targetMs !== null && t.targetMs > 0)) return stepTo(series, t.skill, null, limit);
  // On the target (within the deadband): the field the target was set for
  if (withinDeadband(t.bestMs, t.targetMs)) return stepTo(series, t.skill, t.targetSkill, limit);
  return stepTo(series, t.skill, skillMatchingLap(t.bestMs, t.targetMs, t.targetSkill, t.targetOwnPace, t.refBase ?? 1), limit);
}

export interface RaceCalibrationInput {
  /** The skill the race was run at */
  skill: number;
  /** The player's median clean race lap (ms); null without a clean lap */
  playerMedianMs: number | null;
  /** The AI field's median race lap (ms) */
  fieldMedianMs: number | null;
  /** Own pace (`rivalPace`) of the field's median driver: `medianOf` the grid's */
  fieldOwnPace: number;
  /** The player's qualifying lap and the AI field's median one (ms): they can only raise the skill */
  playerQualifyingMs?: number | null;
  fieldQualifyingMedianMs?: number | null;
  /** The qualifying laps' reference base (the AI's come from `aiQualifyingMs` on a reference lap); 1 when not known */
  qualifyingRefBase?: number;
}

/**
 * After a race: the player's median clean lap against the field's median, at most +3 / -2, nothing within the deadband
 * (0.3 %). A qualifying lap counts
 * only when it would put the skill higher than the race does (or than it is, without a clean race lap)
 */
export function calibrateFromRace(series: SeriesSkill, r: RaceCalibrationInput, limit: StepLimit = RACE_STEP): Calibration {
  const ok = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
  // Within the deadband of the field: the race says the skill is right as it is
  const race =
    ok(r.playerMedianMs) && ok(r.fieldMedianMs)
      ? withinDeadband(r.playerMedianMs, r.fieldMedianMs)
        ? r.skill
        : skillMatchingLap(r.playerMedianMs, r.fieldMedianMs, r.skill, r.fieldOwnPace)
      : null;
  const quali =
    ok(r.playerQualifyingMs) && ok(r.fieldQualifyingMedianMs) && !withinDeadband(r.playerQualifyingMs, r.fieldQualifyingMedianMs)
      ? skillMatchingLap(r.playerQualifyingMs, r.fieldQualifyingMedianMs, r.skill, r.fieldOwnPace, r.qualifyingRefBase ?? 1)
      : null;
  let target = race;
  if (quali !== null) target = Math.max(race ?? clampAdaptiveSkill(series, r.skill), quali);
  return stepTo(series, r.skill, target, limit);
}
