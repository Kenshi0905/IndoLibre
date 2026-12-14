/**
 * The way into the player's pit box (Discussion #270): a path that leaves the racing line before the pit entry, runs
 * down the pit lane on its line (the stored lane's centreline, the one the AI drives) and turns into the player's box,
 * ending on the spot the car stops on. Drawn on the road once the player has called the stop (render/pit-guide-visual.ts).
 *
 * - The fork: the stored lane runs on the road for a stretch before it leaves it (`PitLaneModel.leaveM`), so the path
 *   eases off the racing line onto that stretch over `PIT_GUIDE_BLEND_M` of the lap, joined `JOIN_BEFORE_M` before the leave
 *   point (on the road, clear of the entry gore and its wall). A lane with less road than that before its leave point
 *   (the RISE Motordrome's 20 m, Monaco's 48 m) is met on the road beside where it starts, on its side of the road.
 * - Down the lane on its centreline, then sideways into the box the way the AI turns in (ai-pit.ts `intoBoxOffsetM`),
 *   ending exactly on the box.
 * - Smooth: a lane stored as the porter's ~80-point copy (Okayama's, Qiddiya's) is straight between points with
 *   corners of 20-50° every 15-25 m, and a guide drawn along it zigzags. The guide follows a curve through those points instead
 *   (`smoothLane`): it bends where the lane bends (Monaco's entry turns hard between walls just past the leave point)
 *   with no corners. The fork is smoothed across the road too, along the lap, so it never cuts one of the lap's corners.
 * - No pit lane, no path.
 *
 * Nothing here moves a car: it is a picture of the way in. Pure, no three.js.
 */
import type { BuiltTrackData } from "@/lib/track-data";
import type { PitPhase, PitTelemetry, RacingLineId } from "@/types/f1";
import { aiLineOffsetM } from "../speed-profile";
import { intoBoxOffsetM, intoBoxRunM } from "./ai-pit";
import type { PitBox, PitLaneModel } from "./pit-lane";

/** Lap metres the path eases off the racing line over */
export const PIT_GUIDE_BLEND_M = 120;
/** The path is on the lane this far before the lane leaves the road (lane metres) */
const JOIN_BEFORE_M = 15;
/** Spacing of the path's points (m) */
export const PIT_GUIDE_STEP_M = 2;
/** Where the lane starts off the road (older track data), the path keeps this far inside the road edge until it nears it (m) */
const EDGE_INSET_M = 1;
/** ... and turns out to where the lane starts over the last this many lap metres */
const EDGE_EASE_M = 40;
/** The fork's way across the road is smoothed over this many points either side (12 m), this many times */
const SMOOTH_RADIUS = 6;
const SMOOTH_PASSES = 3;
/** A point of the lane's stored copy: where its resampled line turns by more than this (sine of the angle) */
const CORNER_SIN = 0.005;
/** Down the lane, the jogs a full-resolution lane has in its data (Willow Springs') are smoothed out over this many points
 * either side, this many times: a few metres, too short to cut a bend */
const LANE_SMOOTH_RADIUS = 2;
const LANE_SMOOTH_PASSES = 2;

export interface PitGuidePoint {
  x: number;
  y: number;
  z: number;
}

export interface PitGuidePath {
  readonly points: readonly PitGuidePoint[];
  /** Index of the first point on the lane itself (the end of the fork) */
  readonly joinIndex: number;
  /** Index of the first point of the turn into the box */
  readonly intoBoxIndex: number;
  /** The box the path ends in */
  readonly box: PitBox;
}

const smooth = (t: number) => {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  return u * u * (3 - 2 * u);
};
const wrapHalf = (d: number, L: number) => {
  const w = ((d % L) + L) % L;
  return w > L / 2 ? w - L : w;
};

/**
 * Whether the guide is wanted: the player has called the stop and has not stopped in the box yet. The call stays on
 * through the stop (the crew clears it when done), so the stop itself and the release hide it; a call taken back hides
 * it at once. A pit visit with no stop leaves the call on, and the guide is there again on the next lap.
 */
export function pitGuideWanted(pit: Pick<PitTelemetry, "phase" | "strategy"> | undefined | null): boolean {
  if (!pit || !pit.strategy.boxRequested) return false;
  const shownIn: readonly PitPhase[] = ["track", "approach", "lane", "box"];
  return shownIn.includes(pit.phase);
}

/**
 * The path from the racing line (`line`, the one the player's car draws) to `box`, or null where the circuit has no pit
 * lane or no box
 */
export function buildPitGuidePath(
  track: BuiltTrackData,
  lane: PitLaneModel | null | undefined,
  box: PitBox | null | undefined,
  line: RacingLineId = "f1"
): PitGuidePath | null {
  if (!lane || !box) return null;
  const L = track.totalLengthM;
  const points: PitGuidePoint[] = [];
  const pt = { x: 0, y: 0, z: 0, tx: 0, tz: 1 };
  const curve = smoothLane(lane);

  // 1. The fork: lap positions from BLEND_M before the join to the join, relative to the join (negative before it)
  const joinM = Math.max(0, Math.min(lane.leaveM - JOIN_BEFORE_M, box.laneM - intoBoxRunM(box) - PIT_GUIDE_STEP_M));
  const joinS = lane.trackSAt(joinM);
  // The lane's road stretch before the join, by lap position: where it starts (relative), and its points to look up
  const relOf = (m: number) => wrapHalf(lane.trackSAt(m) - joinS, L);
  const laneStartRel = Math.min(0, relOf(0));
  curve(0, pt);
  const startProj = track.projectWorldToTrack(pt.x, pt.z, joinS + laneStartRel);
  const startLat = startProj.lateralOffset;
  /** Lane metre at relative lap position `rel` (within the lane's road stretch): the lap positions only go forward */
  const laneMAt = (rel: number): number => {
    let lo = 0;
    let hi = joinM;
    for (let k = 0; k < 40 && hi - lo > 0.05; k++) {
      const mid = (lo + hi) / 2;
      if (relOf(mid) < rel) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const steps = Math.max(1, Math.round(PIT_GUIDE_BLEND_M / PIT_GUIDE_STEP_M));
  const relAt = (k: number) => -PIT_GUIDE_BLEND_M + (k * PIT_GUIDE_BLEND_M) / steps;
  // Where across the road the fork eases to at each lap position (m, + right of the lap): the lane's own point where the
  // lane is on the road, else its side of the road, as far across as it starts (inside the edge, turning out to a lane
  // that starts off the road over the last metres before it). Smoothed along the lap, not in the world, so the corners of
  // the lane's copy go and the lap's own corners are not cut
  const target = new Float64Array(steps + 1);
  for (let k = 0; k <= steps; k++) {
    const rel = relAt(k);
    const s = joinS + rel;
    if (rel >= laneStartRel) {
      curve(k === steps ? joinM : laneMAt(rel), pt);
      target[k] = track.projectWorldToTrack(pt.x, pt.z, s).lateralOffset;
    } else {
      const edge = Math.max(0, track.getSampleAtDistance(s).width / 2 - EDGE_INSET_M);
      const inside = Math.max(-edge, Math.min(edge, startLat));
      target[k] = inside + (startLat - inside) * smooth(1 - (laneStartRel - rel) / EDGE_EASE_M);
    }
  }
  smoothSeries([target], 0, steps, SMOOTH_RADIUS, SMOOTH_PASSES);
  for (let k = 0; k < steps; k++) {
    const rel = relAt(k);
    const smp = track.getSampleAtDistance(joinS + rel);
    const rl = aiLineOffsetM(smp, line);
    const lat = rl + (target[k] - rl) * smooth((rel + PIT_GUIDE_BLEND_M) / PIT_GUIDE_BLEND_M);
    points.push({
      x: smp.position.x + smp.binormal.x * lat,
      y: smp.position.y + smp.binormal.y * lat,
      z: smp.position.z + smp.binormal.z * lat,
    });
  }

  // 2. Down the lane on its centreline from the join, then sideways into the box
  const joinIndex = points.length;
  let intoBoxIndex = -1;
  const intoFrom = box.laneM - intoBoxRunM(box);
  const laneSteps = Math.max(1, Math.ceil((box.laneM - joinM) / PIT_GUIDE_STEP_M));
  for (let k = 0; k <= laneSteps; k++) {
    const m = joinM + ((box.laneM - joinM) * k) / laneSteps;
    if (intoBoxIndex < 0 && m >= intoFrom) intoBoxIndex = points.length;
    const off = intoBoxOffsetM(box, m);
    curve(m, pt);
    // Right of the lane's direction (tx, tz) is (-tz, tx)
    points.push({ x: pt.x - pt.tz * off, y: pt.y, z: pt.z + pt.tx * off });
  }
  // 3. Ending on the box itself; the lane's jogs smoothed out between the join and the box
  const last = points[points.length - 1];
  last.x = box.x;
  last.z = box.z;
  last.y = box.y;
  const xs = points.map((p) => p.x);
  const zs = points.map((p) => p.z);
  smoothSeries([xs, zs], joinIndex, points.length - 1, LANE_SMOOTH_RADIUS, LANE_SMOOTH_PASSES);
  for (let i = joinIndex; i < points.length; i++) {
    points[i].x = xs[i];
    points[i].z = zs[i];
  }
  return { points, joinIndex, intoBoxIndex: intoBoxIndex < 0 ? points.length - 1 : intoBoxIndex, box };
}

interface LanePoint {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
}

/**
 * The lane's centreline as a smooth curve, by lane metre: through the points of its stored copy (found again where its
 * 2 m resampling turns, pit-lane.ts), a cubic Hermite curve with each point's tangent from its neighbours, so it passes
 * through every one of them and has no corners. A full-resolution lane (export v2) has a point every few metres and the
 * curve is the lane. Height and the lane metres are the lane's own
 */
function smoothLane(lane: PitLaneModel): (m: number, out: LanePoint) => LanePoint {
  const { px, pz, cum } = lane;
  const n = px.length;
  const at: number[] = [0];
  for (let i = 1; i < n - 1; i++) {
    const ax = px[i] - px[i - 1];
    const az = pz[i] - pz[i - 1];
    const bx = px[i + 1] - px[i];
    const bz = pz[i + 1] - pz[i];
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    if (la > 1e-6 && lb > 1e-6 && Math.abs(ax * bz - az * bx) / (la * lb) > CORNER_SIN) at.push(i);
  }
  at.push(n - 1);
  const k = at.length;
  // Tangents (per lane metre) at each point: across its neighbours, or along the end spans
  const tx = new Float64Array(k);
  const tz = new Float64Array(k);
  for (let j = 0; j < k; j++) {
    const a = at[Math.max(0, j - 1)];
    const b = at[Math.min(k - 1, j + 1)];
    const d = cum[b] - cum[a] || 1;
    tx[j] = (px[b] - px[a]) / d;
    tz[j] = (pz[b] - pz[a]) / d;
  }
  const ys = { x: 0, y: 0, z: 0, tx: 0, tz: 1 };
  return (m, out) => {
    const mm = Math.max(0, Math.min(lane.lengthM, m));
    let lo = 0;
    let hi = k - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[at[mid]] <= mm) lo = mid;
      else hi = mid;
    }
    const i0 = at[lo];
    const i1 = at[hi];
    const h = cum[i1] - cum[i0] || 1;
    const t = Math.max(0, Math.min(1, (mm - cum[i0]) / h));
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    out.x = h00 * px[i0] + h10 * h * tx[lo] + h01 * px[i1] + h11 * h * tx[hi];
    out.z = h00 * pz[i0] + h10 * h * tz[lo] + h01 * pz[i1] + h11 * h * tz[hi];
    // Direction: the curve's own
    const d00 = 6 * t2 - 6 * t;
    const d10 = 3 * t2 - 4 * t + 1;
    const d01 = -6 * t2 + 6 * t;
    const d11 = 3 * t2 - 2 * t;
    const dx = d00 * px[i0] + d10 * h * tx[lo] + d01 * px[i1] + d11 * h * tx[hi];
    const dz = d00 * pz[i0] + d10 * h * tz[lo] + d01 * pz[i1] + d11 * h * tz[hi];
    const dl = Math.hypot(dx, dz) || 1;
    out.tx = dx / dl;
    out.tz = dz / dl;
    out.y = lane.pointAt(mm, ys).y;
    return out;
  };
}

/**
 * A moving average over `radius` values either side, `passes` times, in place, of each series between indices `from`
 * and `to`. The values at `from` and `to` stay as they are, and the window shrinks near them so it stays centred
 */
function smoothSeries(series: { [i: number]: number }[], from: number, to: number, radius: number, passes: number): void {
  if (to - from < 4 || radius < 1) return;
  const tmp = new Float64Array(to - from + 1);
  for (const v of series) {
    for (let pass = 0; pass < passes; pass++) {
      for (let i = from; i <= to; i++) tmp[i - from] = v[i];
      for (let i = from + 1; i < to; i++) {
        const r = Math.min(radius, i - from, to - i);
        let sum = 0;
        for (let k = i - r; k <= i + r; k++) sum += tmp[k - from];
        v[i] = sum / (2 * r + 1);
      }
    }
  }
}
