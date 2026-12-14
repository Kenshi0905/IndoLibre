/**
 * What became of a time trial lap's upload, from the board's own answer to it (no read of the board after): on the
 * trial's board at a place, not eligible for it and why, not faster than the driver's best there, not sent because
 * automatic posting is off, or failed (with Retry). The HUD's time trial panel says it in a line.
 *
 * No React: scripts/verify/verify-leaderboard.ts checks every state.
 */
import type { LapRecording, LapSummaryData } from "@/lib/sim/lap-types";
import { WALL_HIT_OFF_BOARDS } from "@/lib/sim/wall-hit";
import { challengeMissOf, challengeProblem, type TimeTrialEvent } from "./weekly-challenge";
import type { SubmitResult } from "./leaderboard";
import type { ChallengeTarget } from "./challenge-target";

export type TrialUploadState =
  | { state: "sending" }
  /** On the trial's board: the driver's place there (never 0), and how many drivers it has; null when not said */
  | { state: "uploaded"; place: number | null; total: number | null }
  /** Not a lap of the trial: why, as the board says it (weekly-challenge.ts `CHALLENGE_MISS_TEXT`) */
  | { state: "notEligible"; reason: string }
  /** The board holds a faster lap of the driver's already */
  | { state: "notFaster" }
  /** Automatic posting is off: the lap waits for the player to post it */
  | { state: "autoOff" }
  /** Not posted: why (a board sentence), and whether the game keeps trying by itself */
  | { state: "failed"; reason: string | null; waiting: boolean };

/** Why a finished lap of a time trial never goes to its board (board-words.ts says each in the player's language) */
export const TRIAL_LAP_LIMITS = "This lap broke the track limits";
export const TRIAL_LAP_WALL = "This lap was deleted for touching a barrier";
export const TRIAL_LAP_AUTOPILOT = "The autopilot drove part of this lap";
/** The same as leaderboard.ts MOD_LAP (not imported: this file stays free of the upload code) */
const MOD_CONTENT = "Laps with mod cars or mod circuits stay off the online boards";
/** The same as board-words.ts game.board.errors.boardOff */
export const TRIAL_BOARD_OFF = "The online board is not available right now";

/** The time trial a finished lap belongs to: the one being driven, on its circuit in its car; else null */
export function trialOfLap<T extends Pick<TimeTrialEvent, "trackId" | "vehicle">>(trial: T | null, rec: Pick<LapRecording, "trackId" | "vehicle">): T | null {
  return trial !== null && rec.trackId === trial.trackId && rec.vehicle === trial.vehicle ? trial : null;
}

/**
 * A finished time trial lap that is never sent, and why, for the time trial panel (#9: a lap that didn't count left
 * the panel at "no time" without a word). Null when the lap goes on to the upload, which says the rest.
 */
export function trialLapSkipped(summary: Pick<LapSummaryData, "valid" | "wallContact" | "wallHit" | "autopilot">, modContent: boolean): TrialUploadState | null {
  if (summary.autopilot) return { state: "notEligible", reason: TRIAL_LAP_AUTOPILOT };
  if (!summary.valid) return { state: "notEligible", reason: summary.wallContact ? TRIAL_LAP_WALL : TRIAL_LAP_LIMITS };
  // Before the mod check, which a caller may answer with `lapGoesOnBoards` (false for a hard hit too)
  if (summary.wallHit) return { state: "notEligible", reason: WALL_HIT_OFF_BOARDS };
  if (modContent) return { state: "notEligible", reason: MOD_CONTENT };
  return null;
}

/** The trial's rules a lap missed, as the board would say it (the Worker's own check); null when it is a lap of the trial */
export function trialLapMiss(rec: Pick<LapRecording, "trackId" | "vehicle" | "conditions">, trial: TimeTrialEvent, nowMs: number): string | null {
  return challengeProblem(rec, trial.id, nowMs);
}

/** What the board's answer to a lap sent for trial `eventId` means for it */
export function trialUploadOf(res: SubmitResult, eventId: string): TrialUploadState {
  if (res.ok) {
    if (res.eventError) return { state: "notEligible", reason: res.eventError };
    if (res.event === eventId && res.eventRank !== undefined && res.eventRank >= 1) {
      return { state: "uploaded", place: res.eventRank, total: res.eventTotal ?? null };
    }
    // A board that took it without saying the place (an older Worker)
    return { state: "uploaded", place: null, total: null };
  }
  if (res.notFaster) return { state: "notFaster" };
  // Neither board took it, the trial's for a rule it missed
  if (res.error && challengeMissOf(res.error) !== null) return { state: "notEligible", reason: res.error };
  // The queue sends it again by itself when the board was out of reach or turned it away for too many uploads
  // (board-queue.ts postLap)
  return { state: "failed", reason: res.error ?? null, waiting: res.unreachable === true || res.limited === true };
}

/**
 * The time trial target after an upload put the lap on the trial's board at `place`: the player's best and place
 * from the answer, the leader's time when the place is first. The gap to the place above stays only when nothing moved
 */
export function targetAfterUpload(prev: ChallengeTarget | null, lapTimeMs: number, place: number, permanent: boolean): ChallengeTarget {
  const bestMs = prev?.bestMs != null ? Math.min(prev.bestMs, lapTimeMs) : lapTimeMs;
  const leaderMs = place === 1 ? Math.min(bestMs, prev?.leaderMs ?? bestMs) : (prev?.leaderMs ?? null);
  const unmoved = prev !== null && prev.rank === place && prev.bestMs === bestMs;
  return {
    bestMs,
    leaderMs,
    rank: place,
    gapAboveMs: place === 1 ? null : unmoved ? prev.gapAboveMs : null,
    ...(permanent ? { permanent: true as const } : {}),
  };
}
