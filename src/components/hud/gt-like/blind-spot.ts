import type { RadarBlip } from "@/types/f1";
import { RADAR_CAR_L, RADAR_CAR_W } from "../third-party-data";

/**
 * The GT-Like blind-spot arcs: on each side, how far a car alongside overlaps the player's, in three steps, from the
 * same blips the proximity radar draws (`CarTelemetry.radar`: x metres to the right, z metres ahead). Pure, so
 * scripts/verify/verify-gt-like-hud.ts checks it headlessly.
 */

export type BlindSpotStep = 0 | 1 | 2 | 3;

export interface BlindSpot {
  left: BlindSpotStep;
  right: BlindSpotStep;
}

/** Nearer the middle than this (m, centre to centre) a car is ahead or behind in the same lane, not alongside */
export const ALONGSIDE_MIN_X = RADAR_CAR_W * 0.75;
/** Further out than this (m) it is a lane over or more: not in the blind spot */
export const ALONGSIDE_MAX_X = RADAR_CAR_W * 2.4;
/** Overlap (share of a car's length) where each step starts: a nose at the rear wheels, half a car, side by side */
export const BLIND_SPOT_STEPS: readonly [number, number, number] = [0.02, 1 / 3, 2 / 3];

/** How far a car `z` metres ahead (− behind) overlaps the player's along its length (0..1) */
export function overlapShare(z: number, carL = RADAR_CAR_L): number {
  if (!Number.isFinite(z)) return 0;
  return Math.max(0, Math.min(1, (carL - Math.abs(z)) / carL));
}

/** The step for an overlap share */
export function overlapStep(share: number): BlindSpotStep {
  if (share >= BLIND_SPOT_STEPS[2]) return 3;
  if (share >= BLIND_SPOT_STEPS[1]) return 2;
  if (share >= BLIND_SPOT_STEPS[0]) return 1;
  return 0;
}

const NONE: BlindSpot = Object.freeze({ left: 0, right: 0 }) as BlindSpot;

/**
 * Each side's step: the car overlapping most on that side. `out` is filled and returned when given (a frame makes no
 * object then); nothing alongside returns the shared empty reading
 */
export function blindSpotSteps(blips: readonly RadarBlip[] | undefined, out?: BlindSpot): BlindSpot {
  let left: BlindSpotStep = 0;
  let right: BlindSpotStep = 0;
  if (blips) {
    for (const b of blips) {
      const ax = Math.abs(b.x);
      if (!(ax >= ALONGSIDE_MIN_X && ax <= ALONGSIDE_MAX_X)) continue;
      const step = overlapStep(overlapShare(b.z));
      if (b.x > 0) {
        if (step > right) right = step;
      } else if (step > left) left = step;
    }
  }
  if (left === 0 && right === 0) return NONE;
  if (!out) return { left, right };
  out.left = left;
  out.right = right;
  return out;
}

/** A box on the screen (px): a HUD panel the arcs keep clear of */
export interface ScreenBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Where one side's arcs are drawn (px from the HUD's top): a band of the screen's side free of the panels */
export interface ArcBand {
  top: number;
  height: number;
}

/** Room kept between the arcs and a panel over or under them (px) */
export const ARC_MARGIN = 12;
/** The arcs shrink to fit a narrow band, never below this share of their own height: under it they are not drawn */
export const ARC_MIN_SHARE = 0.4;

/**
 * One side's arcs: `want` px tall, in the free stretch of the screen's side nearest its middle (the panels reaching
 * across the arcs' column, `x0`..`x1`, each kept `ARC_MARGIN` clear; the MFD open in its corner is one of them). Where
 * no stretch is tall enough they shrink to fill the tallest, down to `ARC_MIN_SHARE` of their height. Null where even
 * that does not fit (a short screen with the MFD open under the lap list): no arcs rather than arcs over a panel.
 */
export function arcBand(boxes: readonly ScreenBox[], x0: number, x1: number, screenH: number, want: number): ArcBand | null {
  // The column's taken stretches, sorted and merged
  const taken: [number, number][] = [];
  for (const b of boxes) {
    if (b.right <= x0 || b.left >= x1 || b.bottom <= b.top) continue;
    taken.push([b.top - ARC_MARGIN, b.bottom + ARC_MARGIN]);
  }
  taken.sort((a, b) => a[0] - b[0]);
  const mid = screenH / 2;
  let best: ArcBand | null = null;
  let bestOff = Infinity;
  let tallest: [number, number] = [mid, mid];
  let from = ARC_MARGIN;
  const consider = (a: number, b: number) => {
    if (b - a > tallest[1] - tallest[0]) tallest = [a, b];
    if (b - a < want) return;
    const top = Math.min(b - want, Math.max(a, mid - want / 2));
    const off = Math.abs(top + want / 2 - mid);
    if (off < bestOff) {
      bestOff = off;
      best = { top, height: want };
    }
  };
  for (const [a, b] of taken) {
    if (a > from) consider(from, a);
    from = Math.max(from, b);
  }
  if (screenH - ARC_MARGIN > from) consider(from, screenH - ARC_MARGIN);
  if (best) return best;
  const [a, b] = tallest;
  if (b - a < want * ARC_MIN_SHARE) return null;
  return { top: a, height: b - a };
}
