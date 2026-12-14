/**
 * The player's tyre for the road (playtest 4 Dec 2026, #5): heavy rain picked in practice left the car on slicks, and
 * only the AI ever had a tyre call.
 *
 * - `playerTyreFit`: the tyre the road calls for (the AI's call, wet-tyres.ts `recommendedCompound`), fitted when new
 *   conditions are picked and on every standing start and restart, unless the player picked a tyre themselves since
 *   the conditions were last picked (drive-session.ts keeps that pick).
 * - `stepTyreCall`: the HUD's call while driving, once the road has asked for another tyre for `TYRE_CALL_HOLD_MS` (the
 *   water near a threshold doesn't flicker it), gone at once when answered.
 *
 * No physics here: which tyre is on, never how it grips. No React, no scene: scripts/verify/verify-player-tyre.ts checks it.
 */
import type { TireCompound } from "@/types/f1";
import { isRainCompound, recommendedCompound } from "./wet-tyres";

/** The slick a car goes back onto from rain tyres: its soft where it has one, else its first slick */
export function drySlickFor(available: readonly TireCompound[] | null | undefined): TireCompound {
  if (!available || available.length === 0 || available.includes("soft")) return "soft";
  return available.find((c) => !isRainCompound(c)) ?? "soft";
}

/**
 * The tyre the road calls for, on a car now on `current` (`available`: its compounds, absent for all): intermediates
 * or full wets for the water on the racing line, else slicks (a car on slicks keeps its own). null when `current`
 * already fits, or the car has no such tyre (a car without full wets takes intermediates)
 */
export function playerTyreFit(
  lineWaterMm: number,
  current: TireCompound,
  available?: readonly TireCompound[] | null
): TireCompound | null {
  let want = recommendedCompound(lineWaterMm, isRainCompound(current) ? drySlickFor(available) : current);
  if (available && available.length > 0 && !available.includes(want)) {
    if (want === "wet" && available.includes("intermediate")) want = "intermediate";
    else return null;
  }
  return want === current ? null : want;
}

/** What the HUD calls for: slicks, intermediates or full wets */
export type TyreCallKind = "slick" | "intermediate" | "wet";
export const tyreCallKind = (c: TireCompound): TyreCallKind => (c === "intermediate" || c === "wet" ? c : "slick");

/** How long the road must ask for another tyre before the HUD says so (and stop asking before it stops) */
export const TYRE_CALL_HOLD_MS = 6000;

export interface TyreCallState {
  /** The tyre on the car when last stepped */
  on: TireCompound | null;
  /** What the road asks for now, and since when */
  asked: TyreCallKind | null;
  sinceMs: number;
  /** What the HUD shows */
  shown: TyreCallKind | null;
}

export const NO_TYRE_CALL: TyreCallState = { on: null, asked: null, sinceMs: 0, shown: null };

/**
 * The HUD's tyre call, stepped with the road's water and the tyre on the car. A call shows once the road has asked for
 * the same tyre for `TYRE_CALL_HOLD_MS` and goes the same way; another tyre going on answers it at once. Returns `state`
 * itself when nothing changed
 */
export function stepTyreCall(
  state: TyreCallState,
  lineWaterMm: number,
  current: TireCompound,
  available: readonly TireCompound[] | null | undefined,
  nowMs: number
): TyreCallState {
  const fit = playerTyreFit(lineWaterMm, current, available);
  const asked = fit === null ? null : tyreCallKind(fit);
  if (state.on !== current) return { on: current, asked, sinceMs: nowMs, shown: null };
  if (asked !== state.asked) return { ...state, asked, sinceMs: nowMs };
  if (asked !== state.shown && nowMs - state.sinceMs >= TYRE_CALL_HOLD_MS) return { ...state, shown: asked };
  return state;
}

/** When a step should next look again for the call to change on its own (ms from `nowMs`), or null for no need */
export function tyreCallDueInMs(state: TyreCallState, nowMs: number): number | null {
  if (state.asked === state.shown) return null;
  return Math.max(0, TYRE_CALL_HOLD_MS - (nowMs - state.sinceMs));
}
