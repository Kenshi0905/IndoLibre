/**
 * A career round's result, from the race to the save and the screen: the path the game records a round on
 * (useCareerDrive.ts), kept pure so the kit page (/kit/career) and the suites run the very same steps.
 *
 * - `outcomeOf`: the race's classification and what the round's tally saw of it (career/round-tally.ts) as the
 *   career's `RaceOutcome`.
 * - `recordCareerOutcome`: the round recorded on the season's scoring version, adaptive AI stepped after it, the
 *   race-done summary (and after the season's last round, the season filed and its summary). A retirement
 *   (`retireCareerRound`) goes the same way.
 * - Retry (the race-done card's, scoring version 2 only): `retryOfferOf` says whether the round just run can be raced
 *   again and what it costs, `retryCareerRound` does it (career-state.ts `retryRound`). The season's last round files
 *   the season at once, as it always has (an older build must never find a season with every round recorded and no
 *   end), so its retry comes from the run as it was just before the season was filed (`RetryBase`), kept in memory
 *   only until the player advances or leaves the screen. It is used only while the saved run is still the filed copy
 *   that recording made.
 *
 * Pure: no React, no DOM.
 */
import {
  calibrateAfterRace,
  endSeason,
  latestRecordedRound,
  nextRound,
  promotionPlaces,
  recordRound,
  retireFromRound,
  retryRound,
  seasonStandings,
  type CareerRacePlan,
  type CareerRun,
  type RaceOutcome,
  type RacePace,
} from "@/lib/career/career-state";
import { seriesById, type CareerContent } from "@/lib/career/ladder";
import type { RoundTallyResult } from "@/lib/career/round-tally";
import { retryFactor, scoringVersionOf } from "@/lib/career/score-v2";
import type { SimRealism } from "@/lib/sim/sim-realism";
import type { RaceResultEntry, RaceStatus } from "@/types/f1";
import type { CareerSummary } from "./career-screen-types";

/** The run as it was with the season's last round recorded and the season not yet filed: its retry is from here */
export interface RetryBase {
  runId: string;
  roundIndex: number;
  run: CareerRun;
  /** The filed copy's `updatedAt`: the base stands only while the saved run is that copy */
  ended: number;
}

export interface RecordedRound {
  /** The run to save */
  run: CareerRun;
  /** For the screen: the race's, then (after the season's last round) the season's end */
  summaries: CareerSummary[];
  /** After the season's last round on scoring version 2: where its retry starts from (never saved) */
  retryBase: RetryBase | null;
}

/** The race's classification and the round's tally as the career's outcome; `realism`: the level now, when the tally saw none */
export function outcomeOf(plan: CareerRacePlan, race: RaceStatus, tally: RoundTallyResult, realism: SimRealism): RaceOutcome {
  const results: readonly RaceResultEntry[] = race.results ?? [];
  return {
    results: results.map((r) => ({
      code: r.driverCode,
      isPlayer: r.isPlayer,
      position: r.position,
      dnf: r.dnf,
      dq: r.dq,
      gridPosition: r.gridPosition,
      lapsCompleted: r.lapsCompleted,
      bestLapMs: r.bestLapMs,
      penaltyS: r.penaltyS,
    })),
    laps: plan.laps,
    lapsLed: tally.lapsLed,
    cleanLaps: tally.cleanLaps,
    ...(tally.avgPos !== null ? { avgPos: tally.avgPos } : {}),
    incidents: tally.incidents,
    realism: tally.realism ?? realism,
  };
}

/** The race gave adaptive AI a pace to step from: a clean lap of the player's against the field's, or a qualifying lap (an autopilot race gives none) */
function paceMeasured(pace: RacePace | null): boolean {
  const ok = (x: number | null | undefined) => typeof x === "number" && Number.isFinite(x) && x > 0;
  return Boolean(pace && ((ok(pace.playerMedianMs) && ok(pace.fieldMedianMs)) || (ok(pace.playerQualifyingMs) && ok(pace.fieldQualifyingMedianMs))));
}

/** A run whose next round was just recorded (`recorded`, from `run`): adaptive AI's step, the summaries, the season filed after its last round */
function fileRound(run: CareerRun, recorded: CareerRun, plan: CareerRacePlan, pace: RacePace | null, content: CareerContent): RecordedRound | null {
  const season = recorded.season;
  const result = season?.rounds[plan.roundIndex];
  if (!run.season || !season || !result || recorded === run) return null;
  const series = seriesById(season.seriesId);
  if (!series) return null;
  let next = pace ? calibrateAfterRace(recorded, plan, pace) : recorded;
  const stepped = next.season?.adaptiveSkill;
  const summaries: CareerSummary[] = [
    {
      kind: "race",
      runId: run.id,
      seriesId: season.seriesId,
      roundIndex: plan.roundIndex,
      rounds: season.rounds.length,
      result,
      ...(paceMeasured(pace) && plan.adaptive && stepped !== undefined ? { adaptive: { from: plan.aiSkill, to: stepped } } : {}),
      before: seasonStandings(run.season),
      after: seasonStandings(season),
      promotion: promotionPlaces(series, season.race.gridSize),
    },
  ];
  let retryBase: RetryBase | null = null;
  if (nextRound(season) === null) {
    const end = endSeason(next, content);
    if (end) {
      if (scoringVersionOf(season) === 2) retryBase = { runId: run.id, roundIndex: plan.roundIndex, run: next, ended: end.run.updatedAt };
      next = end.run;
      const { run: _run, ...rest } = end;
      void _run;
      summaries.push({ kind: "season", runId: run.id, end: rest });
    }
  }
  return { run: next, summaries, retryBase };
}

/**
 * The round of `plan` recorded from its outcome, as the game records it: on the season's scoring version, adaptive AI
 * stepped from the race's pace (none: no step), the season filed after its last round. Null when the round is not the
 * season's next
 */
export function recordCareerOutcome(run: CareerRun, plan: CareerRacePlan, outcome: RaceOutcome, pace: RacePace | null, content: CareerContent): RecordedRound | null {
  return fileRound(run, recordRound(run, plan, outcome), plan, pace, content);
}

/** The round of `plan` given up without a mulligan (last, no points), filed the same way */
export function retireCareerRound(run: CareerRun, plan: CareerRacePlan, content: CareerContent): RecordedRound | null {
  return fileRound(run, retireFromRound(run, plan), plan, null, content);
}

/** What racing the round just run again costs, for the race-done card */
export interface RetryOffer {
  runId: string;
  roundIndex: number;
  /** Mulligans the season has left (0: Retry is shown, not allowed) */
  left: number;
  /** Mulligans already counted on the round */
  retries: number;
  /** The round's multiplier share after the retry (x0.85 a mulligan, at least 0.55) */
  factorAfter: number;
}

/** The run a retry of the summary's round starts from: the saved one, or after the season's last round the base kept for it */
function retrySource(summary: CareerSummary | undefined, saved: CareerRun | undefined, base: RetryBase | null): CareerRun | null {
  if (summary?.kind !== "race" || !saved || saved.id !== summary.runId) return null;
  const fromBase = base && base.runId === saved.id && base.roundIndex === summary.roundIndex && base.ended === saved.updatedAt;
  const from = fromBase ? base.run : saved;
  const season = from.season;
  if (!season || season.seriesId !== summary.seriesId || scoringVersionOf(season) !== 2) return null;
  // The round the summary tells of, still the season's latest (the same result, read back from the save or not)
  const round = season.rounds[summary.roundIndex];
  if (latestRecordedRound(season) !== summary.roundIndex || !round || (round !== summary.result && JSON.stringify(round) !== JSON.stringify(summary.result))) return null;
  return from;
}

/**
 * The race-done card's Retry for the summary's round: only while it is the season's latest recorded round, on scoring
 * version 2. Null when not offered (a version 1 season, an older round, the player moved on); `left` 0 when offered
 * without a mulligan to spend
 */
export function retryOfferOf(summary: CareerSummary | undefined, saved: CareerRun | undefined, base: RetryBase | null): RetryOffer | null {
  const from = retrySource(summary, saved, base);
  const season = from?.season;
  if (!from || !season || summary?.kind !== "race") return null;
  const retries = summary.result.retries ?? 0;
  return {
    runId: from.id,
    roundIndex: summary.roundIndex,
    left: Math.max(0, season.settings.mulligans - season.mulligansUsed),
    retries,
    factorAfter: retryFactor(retries + 1),
  };
}

/** The summary's round raced again (`retryOfferOf` with a mulligan left): the run to save, else null */
export function retryCareerRound(summary: CareerSummary | undefined, saved: CareerRun | undefined, base: RetryBase | null): CareerRun | null {
  const from = retrySource(summary, saved, base);
  return from && saved ? retryRound(from, saved.updatedAt) : null;
}
