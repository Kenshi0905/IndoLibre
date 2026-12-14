import { DURATION_MS, type DurationToken } from "./styles";

/**
 * How much the interface moves (docs/DESIGN.md §10), as the stylesheet decides it:
 * - `full`: every enter and exit runs;
 * - `reduce`: the system asks for less motion; parts fade and nothing slides or scales;
 * - `off`: nothing animates at all. iOS and iPadOS (the engines with -webkit-touch-callout) keep no motion in the menus
 *   (globals.css), as their tabs are closed past a memory limit and an animated part keeps a layer of its own.
 *
 * `<html data-motion="reduce" | "off">` forces either one (the /kit page's switch); globals.css reads the same attribute.
 */
export type MotionMode = "full" | "reduce" | "off";

const IOS = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("-webkit-touch-callout", "none");

export function motionMode(): MotionMode {
  if (typeof document === "undefined") return "full";
  const forced = document.documentElement.dataset.motion;
  if (forced === "off" || forced === "reduce") return forced;
  if (IOS) return "off";
  if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return "reduce";
  return "full";
}

/** One frame past a transition's end, so its last frame is drawn before the part goes */
const LAST_FRAME_MS = 20;

/**
 * How long a leaving part stays mounted: its exit duration and a frame, or nothing when motion is off. A timer, never
 * `transitionend` alone: with no transition (iOS, reduced motion, a hidden tab) that event never comes.
 */
export function exitDelay(token: DurationToken): number {
  return motionMode() === "off" ? 0 : DURATION_MS[token] + LAST_FRAME_MS;
}
