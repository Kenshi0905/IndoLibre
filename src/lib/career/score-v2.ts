/**
 * Race scoring, version 2 (career v2), and the one breakdown the UI renders for both versions.
 *
 * Version 2: (performance + bonuses) x multiplier, rounded to a whole number.
 * - **Performance** (shares of the race's laps): laps completed up to 100, clean laps up to 200, laps led up to 300,
 *   the average running position (at the end of each completed lap) up to 40, the qualifying position up to 40 (0
 *   without qualifying), the finishing position up to 60 (0 for a DNF). The places are linear from first (all) to last
 *   (none). Each line is rounded to a whole number, so the lines add up to what is multiplied.
 * - **Bonuses**: a win 50, another podium 25, the fastest lap 20, a clean race (finished without an incident) 30.
 * - **Multiplier**, added up: the AI challenge (fixed levels 8 / 14 / 20 / 26, or adaptive: adaptive-ai.ts), the race
 *   length (0 / 2 / 4 / 6), damage (0 / 1 / 3), incidents (none 3, 1-2: 2, 3-4: 1, more: 0; 0 for a race without a
 *   clean lap) and realism (casual 0,
 *   standard 1, full 2). A career round runs on the player's own realism level (the round's rules overlay sets only its
 *   weather and time of day: session-rules.ts `careerOverlay`), so realism scores. Each mulligan spent on the round
 *   then takes the multiplier x0.85, down to 0.55 of it at most. The multiplier is kept to two decimals.
 * - Rounding: each line, then the multiplier to two decimals (`Math.round` on doubles, an exact .5 settled by its
 *   floating-point value), then the score. A recompute elsewhere (the career board's server) must do the same steps.
 * - A field a build did not record (an older round, a retirement) scores nothing: no clean laps, no running position,
 *   no incidents part and no clean-race bonus without an incident count, no realism part without a level.
 *
 * Version 1 (`raceScore` in career-state.ts) stays for seasons started on it; `raceScoreFor` picks by the season's
 * scoring version and gives either in the same shape. Pure: no React, no DOM.
 */
import type { DamageLevel } from "@/lib/sim/car-damage";
import type { SimRealism } from "@/lib/sim/sim-realism";
import { raceMultiplierParts, raceScore, type RaceScoreParts, type RaceSettings, type RoundResult } from "./career-state";
import type { AiLevel, CareerSeries, RaceLength } from "./ladder";
import { adaptiveAiMultiplier } from "./adaptive-ai";

export type ScoringVersion = 1 | 2;

/** A season's scoring version: 2 once `startSeason` pins it, 1 when absent (every season started before) */
export const scoringVersionOf = (season: { scoring?: number } | null | undefined): ScoringVersion => (season?.scoring === 2 ? 2 : 1);

/** What a version 2 round adds to `RoundResult`: all optional, absent in old saves */
export interface RoundResultV2Fields {
  /** Laps completed clean: no track-limit strike, no contact charged to the player, no off-track, no pit-lane speeding */
  cleanLaps?: number;
  /** The player's mean position at the end of each completed lap */
  avgPos?: number;
  /** Incidents charged to the player in the race */
  incidents?: number;
  /** The realism level the race was driven on (the lowest in effect during it) */
  realism?: SimRealism;
  /** Mulligans spent on this round before the run that counted */
  retries?: number;
}
export type RoundResultV2 = RoundResult & RoundResultV2Fields;

/** Race settings with adaptive AI (SPEC 4): absent, a fixed level */
export type RaceSettingsV2 = RaceSettings & { adaptive?: true };

/** What a version 2 race score reads of a round */
export type ScoredRoundV2 = Pick<RoundResultV2, "position" | "grid" | "laps" | "lapsCompleted" | "lapsLed" | "fastestLap" | "dnf"> &
  Partial<Pick<RoundResultV2, "cleanLaps" | "avgPos" | "incidents" | "realism" | "retries">>;

/** The race's terms a version 2 score needs besides the round */
export interface ScoreContextV2 {
  /** Cars on the grid, the player's included */
  gridSize: number;
  race: { aiLevel: AiLevel; damage: DamageLevel; raceLength: RaceLength; qualifying: number; adaptive?: true };
  /** The series (its skill, for the adaptive AI part) */
  series: Pick<CareerSeries, "skill">;
  /** The field's skill the race was run at, while adaptive */
  adaptiveSkill?: number;
}

// ---- The shape both versions are shown in

export type ScoreLineId =
  // version 2
  | "completed"
  | "cleanLaps"
  | "led"
  | "avgPos"
  | "grid"
  | "finish"
  | "win"
  | "podium"
  | "fastestLap"
  | "cleanRace"
  // version 1 only (its finish, grid, led, completed and podium use the ids above)
  | "clean";

export interface ScoreLine {
  id: ScoreLineId;
  kind: "performance" | "bonus";
  points: number;
  /** The most the line gives (null where it has no fixed top: version 1's laps led) */
  max: number | null;
}

export type MultPartId = "ai" | "length" | "damage" | "incidents" | "realism";

export interface MultPart {
  id: MultPartId;
  value: number;
}

export interface RaceScoreBreakdown {
  version: ScoringVersion;
  lines: ScoreLine[];
  /** The performance lines' sum */
  performance: number;
  /** The bonuses' sum */
  bonuses: number;
  /** What is multiplied: performance + bonuses */
  total: number;
  multParts: MultPart[];
  /** The parts added up */
  multBase: number;
  /** Mulligans spent on the round (version 2) */
  retries: number;
  /** x0.85 a mulligan, at least 0.55 (1 without; always 1 in version 1) */
  retryFactor: number;
  /** The race multiplier: `multBase x retryFactor`, to two decimals */
  mult: number;
  /** The race's score, a whole number */
  score: number;
  /** The AI part is adaptive AI's (version 2) */
  adaptive: boolean;
  /** Version 1's own parts, unchanged (version 1 only) */
  v1?: RaceScoreParts;
}

// ---- Multiplier

/** The fixed AI level, race length and damage parts: version 1's own (`raceMultiplierParts`), the same in both */
const fixedParts = (race: { aiLevel: AiLevel; damage: DamageLevel; raceLength: RaceLength }) => raceMultiplierParts(race as RaceSettings);
const REALISM_MULT: Record<SimRealism, number> = { casual: 0, standard: 1, full: 2 };

export const RETRY_FACTOR = 0.85;
export const RETRY_FLOOR = 0.55;

/** The multiplier's share kept after `retries` mulligans on the round: x0.85 each, never under 0.55 */
export function retryFactor(retries: number | undefined): number {
  const n = Math.max(0, Math.floor(Number.isFinite(retries) ? (retries as number) : 0));
  return Math.max(RETRY_FLOOR, RETRY_FACTOR ** n);
}

/** The incidents part: none 3, one or two 2, three or four 1, more 0; nothing without a count */
export function incidentsMult(incidents: number | undefined): number {
  if (typeof incidents !== "number" || !Number.isFinite(incidents)) return 0;
  return incidents <= 0 ? 3 : incidents <= 2 ? 2 : incidents <= 4 ? 1 : 0;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export interface MultiplierPartsV2 {
  ai: number;
  length: number;
  damage: number;
  incidents: number;
  realism: number;
  /** The parts added up */
  base: number;
  retries: number;
  retryFactor: number;
  /** `base x retryFactor`, to two decimals */
  total: number;
  adaptive: boolean;
}

/** A version 2 race's multiplier and what makes it up */
export function raceMultiplierPartsV2(
  ctx: Pick<ScoreContextV2, "race" | "series" | "adaptiveSkill">,
  round: Partial<Pick<RoundResultV2Fields, "incidents" | "realism" | "retries" | "cleanLaps">> = {}
): MultiplierPartsV2 {
  const adaptive = Boolean(ctx.race.adaptive) && typeof ctx.adaptiveSkill === "number" && Number.isFinite(ctx.adaptiveSkill);
  const fixed = fixedParts(ctx.race);
  const ai = adaptive ? adaptiveAiMultiplier(ctx.series, ctx.adaptiveSkill as number) : fixed.ai;
  const { length, damage } = fixed;
  // A race without a clean lap earns nothing for clean driving, whatever its incident count (laps the autopilot drove
  // are not clean: a race on the autopilot alone has no incidents and no clean lap)
  const noCleanLap = typeof round.cleanLaps === "number" && round.cleanLaps <= 0;
  const incidents = noCleanLap ? 0 : incidentsMult(round.incidents);
  const realism = round.realism ? (REALISM_MULT[round.realism] ?? 0) : 0;
  const base = round2(ai + length + damage + incidents + realism);
  const retries = Math.max(0, Math.floor(Number.isFinite(round.retries) ? (round.retries as number) : 0));
  const factor = retryFactor(retries);
  return { ai, length, damage, incidents, realism, base, retries, retryFactor: factor, total: round2(base * factor), adaptive };
}

// ---- Version 2 score

/** Share of a place from first (1) to last (0) of `n`, for a place or an average place */
function placeShare(pos: number, n: number): number {
  if (!Number.isFinite(pos)) return 0;
  if (n <= 1) return pos <= 1 ? 1 : 0;
  return Math.max(0, Math.min(1, (n - pos) / (n - 1)));
}

const num = (x: unknown, fallback = 0): number => (typeof x === "number" && Number.isFinite(x) ? x : fallback);

/** A version 2 race score, every line and multiplier part itemized */
export function raceScoreV2(r: ScoredRoundV2, ctx: ScoreContextV2): RaceScoreBreakdown {
  const laps = Math.max(1, Math.round(num(r.laps, 1)));
  const n = Math.max(1, Math.round(num(ctx.gridSize, 1)));
  const completed = Math.max(0, Math.min(laps, num(r.lapsCompleted)));
  const clean = Math.max(0, Math.min(completed, num(r.cleanLaps)));
  const led = Math.max(0, Math.min(laps, num(r.lapsLed)));
  const finished = !r.dnf;
  const pos = num(r.position, n);
  const avgPos = completed > 0 && typeof r.avgPos === "number" && Number.isFinite(r.avgPos) ? r.avgPos : null;
  const perf = (id: ScoreLineId, max: number, share: number): ScoreLine => ({ id, kind: "performance", max, points: Math.round(max * share) });
  const bonus = (id: ScoreLineId, max: number, on: boolean): ScoreLine => ({ id, kind: "bonus", max, points: on ? max : 0 });
  const lines: ScoreLine[] = [
    perf("completed", 100, completed / laps),
    perf("cleanLaps", 200, clean / laps),
    perf("led", 300, led / laps),
    perf("avgPos", 40, avgPos === null ? 0 : placeShare(avgPos, n)),
    perf("grid", 40, ctx.race.qualifying > 0 ? placeShare(num(r.grid, n), n) : 0),
    perf("finish", 60, finished ? placeShare(pos, n) : 0),
    bonus("win", 50, finished && pos === 1),
    bonus("podium", 25, finished && pos >= 2 && pos <= 3),
    bonus("fastestLap", 20, finished && Boolean(r.fastestLap)),
    // Not for a race with no clean lap of the player's own (the autopilot commits no incidents)
    bonus("cleanRace", 30, finished && r.incidents === 0 && !(typeof r.cleanLaps === "number" && r.cleanLaps <= 0)),
  ];
  const performance = lines.reduce((a, l) => a + (l.kind === "performance" ? l.points : 0), 0);
  const bonuses = lines.reduce((a, l) => a + (l.kind === "bonus" ? l.points : 0), 0);
  const total = performance + bonuses;
  const m = raceMultiplierPartsV2(ctx, r);
  return {
    version: 2,
    lines,
    performance,
    bonuses,
    total,
    multParts: [
      { id: "ai", value: m.ai },
      { id: "length", value: m.length },
      { id: "damage", value: m.damage },
      { id: "incidents", value: m.incidents },
      { id: "realism", value: m.realism },
    ],
    multBase: m.base,
    retries: m.retries,
    retryFactor: m.retryFactor,
    mult: m.total,
    score: Math.round(total * m.total),
    adaptive: m.adaptive,
  };
}

// ---- Either version

/** Version 1's score in the common shape (its numbers exactly as `raceScore` gives them) */
export function v1Breakdown(p: RaceScoreParts, race: Pick<RaceSettings, "aiLevel" | "damage" | "raceLength">): RaceScoreBreakdown {
  const lines: ScoreLine[] = [
    { id: "finish", kind: "performance", points: p.finish, max: null },
    { id: "grid", kind: "performance", points: p.grid, max: null },
    { id: "led", kind: "performance", points: p.led, max: null },
    { id: "completed", kind: "performance", points: p.completed, max: 100 },
    { id: "clean", kind: "bonus", points: p.clean, max: 40 },
    { id: "podium", kind: "bonus", points: p.podium, max: 60 },
  ];
  const performance = p.finish + p.grid + p.led + p.completed;
  const fixed = fixedParts(race);
  return {
    version: 1,
    lines,
    performance,
    bonuses: p.clean + p.podium,
    total: p.total,
    multParts: [
      { id: "ai", value: fixed.ai },
      { id: "length", value: fixed.length },
      { id: "damage", value: fixed.damage },
    ],
    multBase: p.mult,
    retries: 0,
    retryFactor: 1,
    mult: p.mult,
    score: p.score,
    adaptive: false,
    v1: p,
  };
}

/**
 * A race's score by the season's scoring version (`scoringVersionOf`): version 1 through `raceScore` exactly as it
 * was (absent or 1), version 2 otherwise
 */
export function raceScoreFor(
  version: ScoringVersion | number | undefined,
  r: ScoredRoundV2 & Pick<RoundResult, "penaltyS">,
  ctx: ScoreContextV2 & { race: RaceSettings & { adaptive?: true } }
): RaceScoreBreakdown {
  if (version !== 2) return v1Breakdown(raceScore(r, ctx.gridSize, ctx.race), ctx.race);
  return raceScoreV2(r, ctx);
}

/** One line's points in a breakdown (0 when it has no such line) */
export const linePoints = (b: RaceScoreBreakdown, id: ScoreLineId): number => b.lines.find((l) => l.id === id)?.points ?? 0;

// ---- A round already scored

/**
 * The breakdown of a round already raced, from what it stored, never worked out again from the season's settings of
 * today (they may have changed since, and adaptive AI moves after each round): its `score` and `mult` exactly as
 * stored. A version 2 round reads its multiplier's parts and mulligans from the round; a round from before them (version
 * 1, or none stored) takes its parts from `race`, the season's settings (the archive's for a past season): the best
 * there is for a round that kept only its multiplier
 */
export function roundBreakdown(
  round: RoundResult,
  ctx: { version: ScoringVersion | number | undefined; gridSize: number; series: Pick<CareerSeries, "skill">; race: RaceSettings }
): RaceScoreBreakdown {
  if (ctx.version !== 2) {
    // Version 1's lines read the round alone (none of them depends on the settings); its parts are the settings'
    const b = raceScoreFor(1, round, { gridSize: ctx.gridSize, race: ctx.race, series: ctx.series });
    return { ...b, mult: round.mult, score: round.score };
  }
  const adaptive = typeof round.aiSkill === "number" && Number.isFinite(round.aiSkill);
  // The lines from the round's own fields: the grid line counts its grid place (without qualifying the player starts
  // at the back of the grid, careerRoundSetup's grid "back", which scores 0), so no line reads today's settings
  const b = raceScoreV2(round, {
    gridSize: ctx.gridSize,
    race: { ...ctx.race, qualifying: 1, adaptive: adaptive ? true : undefined },
    series: ctx.series,
    adaptiveSkill: adaptive ? round.aiSkill : undefined,
  });
  const stored = round.multParts;
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    const ids: MultPartId[] = ["ai", "length", "damage", "incidents", "realism"];
    const multParts = ids.map((id) => ({ id, value: num(stored[id]) }));
    return {
      ...b,
      multParts,
      multBase: round2(multParts.reduce((a, p) => a + p.value, 0)),
      mult: round.mult,
      score: round.score,
    };
  }
  // A round that kept no parts (raced before they were stored): the parts from the season's settings, the best there is
  return { ...b, mult: round.mult, score: round.score };
}
