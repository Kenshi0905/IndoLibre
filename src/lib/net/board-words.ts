/**
 * The online boards' sentences in the player's language. Posting a lap and renaming a driver answer in English (the
 * game's own checks in leaderboard.ts, and the Worker's `{ ok: false, error }`), which the lap card shows as it came;
 * `boardWords` gives the sentences a player meets there in the current language (game.board.errors), passes the
 * account's own on to `accountWords`, and leaves anything else (a technical answer a player shouldn't meet) as it is.
 * scripts/verify/verify-leaderboard.ts holds the English here to the sentences the game and the Worker send.
 */
import type { MessageKey } from "@/i18n/types";
import { accountWords } from "@/lib/account/account-words";
import { inDesktopApp } from "@/lib/mods/launcher-imports";
import { text } from "@/lib/text";

/** Each English sentence as the game or the Worker sends it, and its message */
export const BOARD_SENTENCES: Readonly<Record<string, MessageKey>> = {
  "Couldn't reach the online board, I'll keep trying": "game.board.errors.unreachable",
  "Couldn't reach the online board": "game.board.errors.unreachableGaveUp",
  "This lap is from an older version of the physics or the circuit, and that board is read only": "game.board.errors.olderPhysics",
  "This lap is from an older version of the physics or the circuit. Reload the game to drive on the new one": "game.board.errors.olderPhysicsReload",
  "Laps with mod cars or mod circuits stay off the online boards": "game.board.errors.modLap",
  "Unknown circuit: laps on circuits the game doesn't ship stay off the boards": "game.board.errors.unknownCircuit",
  "The online board is not available right now": "game.board.errors.boardOff",
  "The lap recording is invalid": "game.board.errors.invalidRecording",
  "This lap was recorded by an older version of the game": "game.board.errors.olderGame",
  "Too many uploads, try again later": "game.board.errors.tooManyUploads",
  "Too many changes, try again later": "game.board.errors.tooManyChanges",
  "This name is taken. Sign in to the account that holds it, import your driver key under Lap Times, or race under another name": "game.board.errors.nameTaken",
  "Pick another name": "game.board.errors.pickName",
  "This driver can't post to the online boards": "game.board.errors.banned",
  "That weekly challenge has ended": "game.board.errors.challengeEnded",
  "This lap was not driven to this week's challenge rules": "game.board.errors.challengeRules",
  "This lap was not driven to this challenge's rules": "game.board.errors.permanentChallengeRules",
  // The first rule a lap missed (weekly-challenge.ts CHALLENGE_MISS_TEXT): the time trial panel says it after "Not eligible"
  "This lap was driven on another circuit than the challenge's": "game.board.errors.challengeCircuit",
  "This lap was driven in another car than the challenge's": "game.board.errors.challengeCar",
  "This lap does not say what it was driven with": "game.board.errors.challengeConditions",
  "This lap is from another version of the physics or the circuit than the challenge's": "game.board.errors.challengePhysics",
  "This lap was not driven on a dry track": "game.board.errors.challengeSurface",
  "This lap was not driven on the challenge's tyre": "game.board.errors.challengeCompound",
  "This lap was not driven with the challenge's assists": "game.board.errors.challengeAssists",
  "This lap was not driven at the challenge's realism": "game.board.errors.challengeRealism",
  "This week's challenge is driven on the fixed setup: update the game to put laps on its board": "game.board.errors.challengeFixedSetup",
  // A recording whose samples don't agree with each other (lap-plausibility.ts): the game says so before uploading, and
  // the Worker's lap check refuses it too (cloudflare/api/lap-check.ts)
  "Recording has too few samples": "game.board.errors.tooFewSamples",
  "The lap does not end where it started": "game.board.errors.lapNotClosed",
  "A point-to-point run must begin from a standing start": "game.board.errors.standingStartRun",
  "Recorded speeds do not match the distance driven": "game.board.errors.speedsVsDistance",
  "Distance driven does not match the lap length": "game.board.errors.distanceVsLength",
  "The car gains speed faster than it can": "game.board.errors.gainsTooFast",
  "Positions imply a speed above 420 km/h": "game.board.errors.impliedSpeed",
  // The Worker's own answers on the boards' routes (cloudflare/api/index.ts), met on the lap card and the time trial box
  "The lap board had a problem. Try again in a moment": "game.board.errors.serverProblem",
  "The lap boards are off": "game.board.errors.boardOff",
  "Too many requests, try again later": "game.board.errors.tooManyRequests",
  "Too many requests": "game.board.errors.tooManyRequests",
  "Origin not allowed": "game.board.errors.originRefused",
  "Not faster than your best lap": "game.board.errors.notFaster",
  // A time trial lap that never went to the board (challenge-upload.ts): the time trial panel says why
  "This lap broke the track limits": "game.board.errors.trialLimits",
  "This lap was deleted for touching a barrier": "game.board.errors.trialWall",
  "The autopilot drove part of this lap": "game.board.errors.trialAutopilot",
  // A lap with a hard barrier hit (wall-hit.ts): the lap card, the time trial panel and Your best laps say why it stays
  // off the boards, and the Worker refuses one that says so
  "This lap hit a wall hard, so it stays off the online boards": "game.board.errors.wallHit",
  // Any other refusal of a lap (a check the game's own should have caught): leaderboard.ts LAP_REFUSED
  "The online board refused this lap": "game.board.errors.refused",
};

/** Whether the lap card can say `sentence` in every language */
export function isBoardSentence(sentence: string): boolean {
  return Object.hasOwn(BOARD_SENTENCES, sentence.trim());
}

/** `sentence` in the current language when it is one the boards send, else as it came */
export function boardWords(sentence: string): string;
export function boardWords(sentence: string | null): string | null;
export function boardWords(sentence: string | null): string | null {
  if (!sentence) return sentence;
  const key = Object.hasOwn(BOARD_SENTENCES, sentence.trim()) ? BOARD_SENTENCES[sentence.trim()] : undefined;
  // The desktop app's storage starts empty, so a name the player holds on librecorsa.org reads as taken here until
  // they bring its key over: the app says how
  if (key === "game.board.errors.nameTaken" && inDesktopApp()) return text("game.board.errors.nameTakenApp");
  return key ? text(key) : accountWords(sentence);
}
