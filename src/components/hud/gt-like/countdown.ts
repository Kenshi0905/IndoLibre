/**
 * The GT-Like start countdown: a ring of ticks, the number in the middle, and the beeps that go with it. Pure, so
 * scripts/verify/verify-gt-like-hud.ts checks the timeline headlessly.
 *
 * - The grid's wait (`startNotice.grid`), its last `WAIT_TICKS` seconds: ten ticks emptying second by second, the
 *   seconds to the first light in the middle.
 * - The lights: five ticks filling as a gantry does, one more red as each light comes on, the middle dark (nobody knows
 *   when they go out).
 * - A rolling start's 3-2-1: three ticks.
 * - The start itself: "go" for `GO_SHOW_MS`.
 *
 * Beeps: a pip at each of the wait's last five seconds and as each light comes on, a higher tone as the lights go out.
 * A rolling start's 3-2-1 and green already sound in every layout (CarAudio's rolling cues): none are added here.
 */
import type { RollingFormationStage } from "@/types/f1";

/** Seconds of the wait the ring counts down */
export const WAIT_TICKS = 10;
/** The wait's seconds that pip */
export const WAIT_PIPS_FROM = 5;
export const LIGHT_TICKS = 5;
export const ROLLING_TICKS = 3;
/** How long "go" stays up after the start (ms) */
export const GO_SHOW_MS = 1200;

export type CountdownKind = "wait" | "lights" | "rolling" | "go";

export interface CountdownView {
  kind: CountdownKind;
  /** Ticks round the ring, and how many are full: the seconds still to come, or the lights on */
  ticks: number;
  full: number;
  /** The number in the middle; null shows none (the lights, or "go") */
  number: number | null;
}

export interface CountdownInput {
  phase: "lights" | "racing" | "finished" | undefined;
  lightsOn: number;
  /** Seconds to the first light while the grid stands; null: not known */
  toLightsS: number | null;
  rollingStage: RollingFormationStage | null;
  rollingCountdown: 3 | 2 | 1 | null;
  /** Ms since the race got under way (lights out or green flag); null: not just started */
  sinceGoMs: number | null;
}

/** What the ring shows now; null: nothing */
export function countdownView(c: CountdownInput): CountdownView | null {
  if (c.phase === "lights") {
    if (c.lightsOn > 0) return { kind: "lights", ticks: LIGHT_TICKS, full: Math.min(LIGHT_TICKS, c.lightsOn), number: null };
    if (c.toLightsS !== null && c.toLightsS > 0 && c.toLightsS <= WAIT_TICKS) {
      const n = Math.ceil(c.toLightsS);
      return { kind: "wait", ticks: WAIT_TICKS, full: n, number: n };
    }
    return null;
  }
  if (c.phase === "racing" && c.rollingStage === "countdown" && c.rollingCountdown !== null) {
    return { kind: "rolling", ticks: ROLLING_TICKS, full: c.rollingCountdown, number: c.rollingCountdown };
  }
  if (c.phase === "racing" && c.rollingStage === null && c.sinceGoMs !== null && c.sinceGoMs >= 0 && c.sinceGoMs < GO_SHOW_MS) {
    return { kind: "go", ticks: 0, full: 0, number: null };
  }
  return null;
}

export type CountdownCue = "pip" | "go" | null;

/** The beep, if any, between the last frame's view and this one's */
export function countdownCue(prev: CountdownView | null, next: CountdownView | null): CountdownCue {
  if (!next) return null;
  if (next.kind === "go") return prev && prev.kind === "lights" ? "go" : null;
  if (next.kind === "wait") {
    const was = prev && prev.kind === "wait" ? prev.full : Infinity;
    return next.full < was && next.full <= WAIT_PIPS_FROM ? "pip" : null;
  }
  if (next.kind === "lights") {
    // A light on: from the wait (the first), or one more than before
    const was = prev && prev.kind === "lights" ? prev.full : 0;
    return next.full > was ? "pip" : null;
  }
  return null;
}
