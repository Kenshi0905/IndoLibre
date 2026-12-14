/**
 * The career board's payload (SPEC 7): what a career sends to POST /api/careers at a season's end, built from the
 * save as it is. The board only reads the save: nothing here writes to it.
 *
 * What is ranked: a career's score on the board is the sum of its scoring version 2 seasons' scores (each
 * `SeasonRecord.score`, as the History tab's ledger adds them up). Seasons on version 1 count for nothing there: they
 * are sent only as a summary (series, attempt, promoted) so the server can follow the career up its ladder. A career
 * with no version 2 season (every career raced before version 2) builds no payload at all and is never sent.
 *
 * Every version 2 season is sent whole (its rounds, their multiplier parts and every finisher's line), so the server
 * can work each round's score, the season's standings and its score out again with the game's own code
 * (cloudflare/api/career-check.ts). The whole career goes up each time, so a submit that failed is carried by the next
 * one: no queue, no new saved state.
 *
 * A season is sent in full only when it was kept with its archive and every round in it was raced; otherwise it goes
 * as a summary. Its allowed mulligans are not stored on the record: they come back from the season's score parts
 * (`mulliganBonus` is 300 for each one under the most).
 *
 * Pure: no React, no DOM, no network.
 */
import { MAX_MULLIGANS, type CareerRun, type ObjectiveKind, type RoundLine, type RoundResult, type SeasonRecord } from "./career-state";
import type { CareerDisciplineId } from "./ladder";
import type { MultPartId } from "./score-v2";

/** The payload's own version: a server that does not know it refuses the career */
export const CAREER_BOARD_PAYLOAD_VERSION = 1;

/** A round as sent: the stored `RoundResult` with the fields scoring reads */
export type CareerBoardRound = Pick<
  RoundResult,
  "trackId" | "laps" | "position" | "grid" | "points" | "lapsCompleted" | "lapsLed" | "fastestLap" | "penaltyS" | "dnf" | "score" | "mult"
> &
  Partial<Pick<RoundResult, "cleanLaps" | "avgPos" | "incidents" | "realism" | "retries" | "aiSkill">> & {
    multParts: Record<MultPartId, number>;
    lines: RoundLine[];
  };

/** A season scored on version 2, sent whole */
export interface CareerBoardSeasonV2 {
  scoring: 2;
  seriesId: string;
  attempt: number;
  promoted: boolean;
  /** The championship place */
  position: number;
  car: string;
  /** The season's score as the game worked it out (`seasonScore`) */
  score: number;
  /** Cars on the grid, the player's included (fixed once the season starts) */
  gridSize: number;
  /** Mulligans the season allowed */
  mulligans: number;
  mulligansUsed: number;
  /** The circuits raced, in order */
  circuits: string[];
  objectives: { kind: ObjectiveKind; target: number }[];
  rounds: CareerBoardRound[];
}

/** A season on version 1 (or kept without its archive): where it was raced and how it ended, scored nothing here */
export interface CareerBoardSeasonSummary {
  scoring: 1;
  seriesId: string;
  attempt: number;
  promoted: boolean;
}

export type CareerBoardSeason = CareerBoardSeasonV2 | CareerBoardSeasonSummary;

export interface CareerBoardPayload {
  v: typeof CAREER_BOARD_PAYLOAD_VERSION;
  id: string;
  discipline: CareerDisciplineId;
  /** The career's seed: each season's objectives are drawn from it (`drawObjectives`), so the server draws them again */
  seed: number;
  /** Every finished season, oldest first */
  seasons: CareerBoardSeason[];
}

/** The body of POST /api/careers */
export interface CareerBoardSubmitBody {
  driverKey: string;
  name: string;
  code: string;
  career: CareerBoardPayload;
}

const MULT_PART_IDS: readonly MultPartId[] = ["ai", "length", "damage", "incidents", "realism"];

/** A round as sent, or null when it lacks what a version 2 round stores (its multiplier parts) */
function roundOf(r: RoundResult | null): CareerBoardRound | null {
  if (!r || !r.multParts) return null;
  const multParts = {} as Record<MultPartId, number>;
  for (const id of MULT_PART_IDS) multParts[id] = typeof r.multParts[id] === "number" ? r.multParts[id] : 0;
  const out: CareerBoardRound = {
    trackId: r.trackId,
    laps: r.laps,
    position: r.position,
    grid: r.grid,
    points: r.points,
    lapsCompleted: r.lapsCompleted,
    lapsLed: r.lapsLed,
    fastestLap: r.fastestLap,
    penaltyS: r.penaltyS,
    dnf: r.dnf,
    score: r.score,
    mult: r.mult,
    multParts,
    lines: r.lines.map((l) => ({ who: l.who, position: l.position, points: l.points, ...(l.dnf ? { dnf: true } : {}) })),
  };
  // Absent stays absent: the server scores a missing field as the game does (nothing)
  if (r.cleanLaps !== undefined) out.cleanLaps = r.cleanLaps;
  if (r.avgPos !== undefined) out.avgPos = r.avgPos;
  if (r.incidents !== undefined) out.incidents = r.incidents;
  if (r.realism !== undefined) out.realism = r.realism;
  if (r.retries !== undefined) out.retries = r.retries;
  if (r.aiSkill !== undefined) out.aiSkill = r.aiSkill;
  return out;
}

/** A finished season as sent: whole when it is on version 2 with its archive and every round raced, else a summary */
export function boardSeasonOf(rec: SeasonRecord): CareerBoardSeason {
  const summary: CareerBoardSeasonSummary = { scoring: 1, seriesId: rec.seriesId, attempt: rec.attempt, promoted: rec.promoted };
  const a = rec.archive;
  if (rec.scoring !== 2 || !a) return summary;
  const rounds = a.rounds.map(roundOf);
  if (!rounds.length || rounds.some((r) => r === null)) return summary;
  // The allowed mulligans from the season's bonus for them (300 a mulligan under the most)
  const unused = a.parts.mulligans / 300;
  const mulligans = MAX_MULLIGANS - unused;
  if (!Number.isInteger(unused) || mulligans < 0) return summary;
  return {
    scoring: 2,
    seriesId: rec.seriesId,
    attempt: rec.attempt,
    promoted: rec.promoted,
    position: rec.position,
    car: rec.car,
    score: rec.score,
    gridSize: a.race.gridSize,
    mulligans,
    mulligansUsed: rec.mulligansUsed,
    circuits: [...a.circuits],
    objectives: a.objectives.map((o) => ({ kind: o.kind, target: o.target })),
    rounds: rounds as CareerBoardRound[],
  };
}

/** The career's seasons scored on version 2 and their total: what the board ranks */
export function boardScoreOf(payload: Pick<CareerBoardPayload, "seasons">): { seasons: number; score: number } {
  let seasons = 0;
  let score = 0;
  for (const s of payload.seasons) {
    if (s.scoring !== 2) continue;
    seasons++;
    score += s.score;
  }
  return { seasons, score };
}

/**
 * The payload for a career, or null when it has nothing the board ranks: no finished season scored on version 2
 * (every version 1 career), or not a career the board knows how to read
 */
export function careerBoardPayload(run: CareerRun): CareerBoardPayload | null {
  if (!run || typeof run.id !== "string" || !Array.isArray(run.history)) return null;
  if (typeof run.seed !== "number" || !Number.isFinite(run.seed)) return null;
  const seasons = run.history.map(boardSeasonOf);
  if (!seasons.some((s) => s.scoring === 2)) return null;
  return { v: CAREER_BOARD_PAYLOAD_VERSION, id: run.id, discipline: run.discipline, seed: run.seed, seasons };
}

// ---- What the board shows (GET /api/careers and GET /api/careers/<id>), as the server answers it

export type CareerBoardStatus = "active" | "complete" | "over";

/** One career on a discipline's board */
export interface CareerBoardRow {
  /** 1 + the careers with a higher score (a tie shares it) */
  rank: number;
  careerId: string;
  name: string;
  code: string;
  score: number;
  /** Version 2 seasons counted */
  seasons: number;
  /** Seasons raced on version 1, not counted */
  oldSeasons: number;
  /** The highest series the career has raced in (its latest of that tier) */
  topSeries: string;
  status: CareerBoardStatus;
  /** When the score last grew (ms) */
  updatedAt: number;
}

/** A round of a career's season, as its drill-down shows it */
export interface CareerBoardDetailRound {
  trackId: string;
  grid: number;
  position: number;
  dnf: boolean;
  laps: number;
  lapsCompleted: number;
  /** Null where the round did not record it (a retirement) */
  cleanLaps: number | null;
  incidents: number | null;
  mult: number;
  score: number;
}

/** A version 2 season of a career, as its drill-down shows it */
export interface CareerBoardDetailSeason {
  seriesId: string;
  attempt: number;
  position: number;
  gridSize: number;
  promoted: boolean;
  car: string;
  score: number;
  rounds: CareerBoardDetailRound[];
}

/** What the server keeps of a career for its drill-down (no rival lines, no driver key) */
export interface CareerBoardDetail {
  seasons: CareerBoardDetailSeason[];
}

/** What a career last sent stands at: its version 2 seasons and score (the client sends again only when it grew) */
export function boardMarkOf(payload: CareerBoardPayload): string {
  const { seasons, score } = boardScoreOf(payload);
  return `${seasons}:${score}`;
}
