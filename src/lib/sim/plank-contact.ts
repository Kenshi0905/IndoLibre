import type { PlankContactTelemetry, PlankOutlineTelemetry } from "@/types/f1";

/**
 * The plank's contact window (`CarTelemetry.plankContact`) as it travels from the physics to the floor sparks. Every
 * hop adds its window into the next one and never overwrites it, and only the hop that hands a window on drains its
 * own: the car adds each step's contact into its telemetry, the worker drains that after it sends it, the page adds
 * each arriving one into its copy, and the sparks drain that when they read it. A 2 ms strike between two sends, or two
 * sends between two frames, is never lost.
 */

/** The clearance a point with no road found under it reads (m) */
export const PLANK_FAR_M = 1;

/** The most points a plank's outline is probed at (`PlankOutlineTelemetry`) */
export const PLANK_OUTLINE_MAX = 10;

export function newPlankContact(): PlankContactTelemetry {
  return {
    count: 0,
    points: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    halfWidthM: 0,
    peakN: [0, 0, 0, 0],
    workJ: [0, 0, 0, 0],
    contactS: [0, 0, 0, 0],
    minClearanceM: [PLANK_FAR_M, PLANK_FAR_M, PLANK_FAR_M, PLANK_FAR_M],
    spanS: 0,
  };
}

export function newPlankOutline(): PlankOutlineTelemetry {
  return {
    count: 0,
    points: new Array<number>(3 * PLANK_OUTLINE_MAX).fill(0),
    skid: new Array<number>(PLANK_OUTLINE_MAX).fill(0),
    minClearanceM: new Array<number>(PLANK_OUTLINE_MAX).fill(PLANK_FAR_M),
    contactS: new Array<number>(PLANK_OUTLINE_MAX).fill(0),
  };
}

/** Adds `from`'s window into `into`'s: the newer points, the highest force, the work and time summed, the least clearance */
export function mergePlankContact(into: PlankContactTelemetry, from: PlankContactTelemetry): void {
  into.count = from.count;
  into.halfWidthM = from.halfWidthM;
  for (let i = 0; i < 12; i++) into.points[i] = from.points[i];
  for (let k = 0; k < 4; k++) {
    into.peakN[k] = Math.max(into.peakN[k], from.peakN[k]);
    into.workJ[k] += from.workJ[k];
    into.contactS[k] += from.contactS[k];
    into.minClearanceM[k] = Math.min(into.minClearanceM[k], from.minClearanceM[k]);
  }
  into.spanS += from.spanS;
  if (from.outline) mergePlankOutline((into.outline ??= newPlankOutline()), from.outline);
}

/** Adds `from`'s outline into `into`'s: the newer points, the contact time summed, the least clearance */
export function mergePlankOutline(into: PlankOutlineTelemetry, from: PlankOutlineTelemetry): void {
  into.count = from.count;
  for (let i = 0; i < 3 * PLANK_OUTLINE_MAX; i++) into.points[i] = from.points[i];
  for (let k = 0; k < PLANK_OUTLINE_MAX; k++) {
    into.skid[k] = from.skid[k];
    into.contactS[k] += from.contactS[k];
    into.minClearanceM[k] = Math.min(into.minClearanceM[k], from.minClearanceM[k]);
  }
}

/** Empties the window (its points stay) */
export function drainPlankContact(w: PlankContactTelemetry): void {
  for (let k = 0; k < 4; k++) {
    w.peakN[k] = 0;
    w.workJ[k] = 0;
    w.contactS[k] = 0;
    w.minClearanceM[k] = PLANK_FAR_M;
  }
  w.spanS = 0;
  const o = w.outline;
  if (o) {
    for (let k = 0; k < PLANK_OUTLINE_MAX; k++) {
      o.contactS[k] = 0;
      o.minClearanceM[k] = PLANK_FAR_M;
    }
  }
}

export function copyPlankContact(w: PlankContactTelemetry): PlankContactTelemetry {
  const out = newPlankContact();
  mergePlankContact(out, w);
  return out;
}
