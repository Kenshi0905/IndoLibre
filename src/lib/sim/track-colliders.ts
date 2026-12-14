import * as THREE from 'three';
import { getActiveSurfaceTable, getActiveTrackData, getActiveTrackMetadata } from '@/lib/track-data';
import {
  createGroundHit,
  PIT_MARGIN_SOURCE,
  pitLaneWallExcluder,
  TrackColliderQuery,
  TrackWallQuery,
  type PitLaneWallMask,
  type RoadFacing,
  type WallQuery,
  WALL_SEGMENT_STRIDE,
  type TrackColliderBuffers,
  type TrackWallBuffers,
} from './f12026-car/TrackColliderQuery';
import { applyDrawnSurfaceRules } from './drawn-surfaces';

export interface TrackColliders {
  /** Null when the GLB has no `Track_Collider_Road`: the cars stay on the track samples' ground */
  ground: TrackColliderQuery | null;
  walls: TrackWallQuery;
  /** The circuit's surfaces were fitted to its road (`metadata.mesh.conformSurfaces`); the scene fits its road too */
  conformSurfaces: boolean;
}

const cache = new WeakMap<THREE.Object3D, TrackColliders>();

/**
 * A face at (x, z) faces the road when its normal points from it toward the active circuit's centreline, within 60°:
 * a drawn block's end, square to the road, would push a car pressed into it back along the road a metre at a step
 */
export const roadFacing: RoadFacing = (x, z, nx, nz) => {
  const { sample, lateralOffset } = getActiveTrackData(1200).projectWorldToTrack(x, z);
  const b = sample.binormal;
  const bl = Math.hypot(b.x, b.z) || 1;
  return (-Math.sign(lateralOffset) * (nx * b.x + nz * b.z)) / bl > 0.5;
};

/** Pit ground past a box's centre, on the box side: the box strip's far edge (m) */
const PIT_APRON_PAST_BOX_M = 4.0;
/** Pit ground either side of the lane's centre away from the boxes, and along the entry and exit roads (m) */
const PIT_SIDE_REACH_M = 5.7;
/** The box strip's ground is full width this far past the first and last box, then narrows over `PIT_APRON_RAMP_M` (m) */
const PIT_APRON_HOLD_M = 6;
const PIT_APRON_RAMP_M = 15;
/** Widest lateral spacing of the probe columns (m) */
const PIT_BRIDGE_COL_M = 1.5;
/** Ground more than this far under the lane is missing (an underpass, the void) (m) */
const PIT_VOID_DROP_M = 4.0;
/** Past the pit ground's edge: how far out the search for a drop-off runs, its step, and the narrowest void that is one (m) */
const PIT_EDGE_SEARCH_M = 12;
const PIT_EDGE_STEP_M = 0.25;
const PIT_EDGE_MIN_VOID_M = 1.0;
/** The void test probes from this far over the lane, over a ramp up an exit road (m) */
const PIT_EDGE_PROBE_UP_M = 6.0;
/** A drop-off within this far of the lap's road edge is the circuit's, not the pit's: no wall there (m) */
const PIT_EDGE_ROAD_CLEAR_M = 2.0;
/** Edge walls: from under the ground to over a car, and each slice's piece reaches this far along the lane (m) */
const PIT_EDGE_WALL_DOWN_M = 0.5;
const PIT_EDGE_WALL_UP_M = 1.6;
const PIT_EDGE_WALL_HALF_M = 0.6;

type PitGroundLane = PitLaneWallMask & {
  readonly py: ArrayLike<number>;
  readonly boxes: readonly { readonly laneM: number; readonly offsetM: number }[];
};

/**
 * How far the pit ground reaches each side of the lane at `m` along it: `base`, and on a side with boxes, past the boxes
 * there by `PIT_APRON_PAST_BOX_M` (their offsets interpolated along the lane, held past the first and last box, then
 * narrowing back)
 */
function pitReach(
  boxes: readonly { readonly laneM: number; readonly offsetM: number }[],
  sideSign: 1 | -1,
  base = PIT_SIDE_REACH_M
): (m: number) => number {
  const own = boxes
    .filter((b) => Number.isFinite(b.laneM) && Number.isFinite(b.offsetM) && Math.sign(b.offsetM) === sideSign)
    .map((b) => ({ m: b.laneM, off: Math.abs(b.offsetM) }))
    .sort((a, b) => a.m - b.m);
  if (!own.length) return () => base;
  const first = own[0];
  const last = own[own.length - 1];
  return (m) => {
    let off: number;
    if (m <= first.m) off = first.off;
    else if (m >= last.m) off = last.off;
    else {
      let i = 0;
      while (i + 1 < own.length - 1 && own[i + 1].m <= m) i++;
      const a = own[i];
      const b = own[i + 1];
      const t = b.m > a.m ? (m - a.m) / (b.m - a.m) : 0;
      off = a.off + (b.off - a.off) * t;
    }
    const full = Math.max(base, off + PIT_APRON_PAST_BOX_M);
    const outside = Math.max(0, (m < first.m ? first.m - m : m > last.m ? m - last.m : 0) - PIT_APRON_HOLD_M);
    const t = Math.max(0, Math.min(1, 1 - outside / PIT_APRON_RAMP_M));
    return base + (full - base) * t;
  };
}

/**
 * The lane's direction at a point is taken from the lane this far before it to this far after it (m): a lane stored as
 * the porter's coarse copy (Okayama's, a point every 14 m) turns its grid rows gradually through its corners rather than
 * all at once at each point, where neighbouring rows crossed over each other on the inside of the corner and left a gap
 * on the outside (a 1 cm step under the wheels at every point of Okayama's entry road)
 */
const PIT_FRAME_SPAN_M = 5;

/** The lane's centreline every `stepM` from `startM` to `endM`: positions and heights, and right normals (x/z) */
interface LaneFrame {
  readonly count: number;
  readonly ms: Float64Array;
  readonly cx: Float64Array;
  readonly cy: Float64Array;
  readonly cz: Float64Array;
  readonly rx: Float64Array;
  readonly rz: Float64Array;
}

function laneFrame(lane: PitLaneWallMask & { readonly py: ArrayLike<number> }, startM: number, endM: number, stepM: number): LaneFrame {
  const { px, py, pz, cum } = lane;
  const n = px.length;
  const total = cum[n - 1];
  const count = Math.floor((endM - startM) / stepM) + 1;
  const at = (m: number): [number, number, number] => {
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= m) lo = mid;
      else hi = mid;
    }
    const span = cum[hi] - cum[lo];
    const t = span > 1e-6 ? Math.max(0, Math.min(1, (m - cum[lo]) / span)) : 0;
    return [px[lo] + (px[hi] - px[lo]) * t, py[lo] + (py[hi] - py[lo]) * t, pz[lo] + (pz[hi] - pz[lo]) * t];
  };
  const f = {
    count,
    ms: new Float64Array(count),
    cx: new Float64Array(count),
    cy: new Float64Array(count),
    cz: new Float64Array(count),
    rx: new Float64Array(count),
    rz: new Float64Array(count),
  };
  for (let k = 0; k < count; k++) {
    const m = Math.min(endM, startM + k * stepM);
    f.ms[k] = m;
    [f.cx[k], f.cy[k], f.cz[k]] = at(m);
    const a = at(Math.max(0, m - PIT_FRAME_SPAN_M));
    const b = at(Math.min(total, m + PIT_FRAME_SPAN_M));
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    const d = Math.hypot(dx, dz) || 1;
    // Right normal in XZ: (-tz, tx)
    f.rx[k] = -dz / d;
    f.rz[k] = dx / d;
  }
  return f;
}

/**
 * The pit lane's ground and its edges. Many circuits' colliders leave the pit boxes and the apron past them out of the
 * ground (the box strip is scenery only), or end a few metres past them with nothing beyond: a car parked in its box, or
 * pulled in past it, fell through the world.
 *
 * - `bridge`: ground over every hole across the lane and the box strip (`pitReach` each side, probed on a grid of 1 m
 *   slices along the lane by columns at most `PIT_BRIDGE_COL_M` apart), heights carried in from the real ground beside
 *   it and seated 2 cm under it where they meet, so it never stands proud of the asphalt. Null when nothing is missing.
 * - `edges`: walls where that ground ends in a drop-off (no ground within `PIT_VOID_DROP_M` under the lane for at least
 *   `PIT_EDGE_MIN_VOID_M`), searched up to `PIT_EDGE_SEARCH_M` past its edge, never on or beside the lap's road (that edge
 *   is the circuit's). Null when the pit ground has no such edge. The pit road (`buildPitRoad`, as `pitRoad`) is ground
 *   for this too: where the drawn road runs on past the circuit's own ground, it is no drop-off (Monaco's and Okayama's
 *   pit entries had a wall standing on the drawn road 5.7 m either side of the lane, where the converted ground ended).
 */
function buildPitLaneGround(
  ground: TrackColliderQuery,
  pitLane: PitGroundLane | null | undefined,
  track?: { projectWorldToTrack(x: number, z: number, hintS?: number): { s: number; lateralOffset: number; sample: { width: number } } },
  pitRoad?: TrackColliderQuery | null
): { bridge: THREE.Mesh | null; edges: THREE.Mesh | null } {
  const none = { bridge: null, edges: null };
  if (!pitLane || pitLane.px.length < 2) return none;
  const { cum, leaveM, rejoinM } = pitLane;
  const totalLen = cum[pitLane.px.length - 1];
  const startM = Math.max(0, leaveM - 25);
  const endM = Math.min(totalLen, rejoinM + 25);
  const stepM = 0.5;
  const mCount = Math.floor((endM - startM) / stepM) + 1;
  if (mCount < 2) return none;

  // Centreline positions, heights and right normals every 1 m, and the ground's reach each side there
  const { ms, cx, cy, cz, rx, rz } = laneFrame(pitLane, startM, endM, stepM);
  const reachL = new Float64Array(mCount);
  const reachR = new Float64Array(mCount);
  const reachLeft = pitReach(pitLane.boxes, -1);
  const reachRight = pitReach(pitLane.boxes, 1);
  let maxL = 0;
  let maxR = 0;
  for (let k = 0; k < mCount; k++) {
    const m = ms[k];
    reachL[k] = reachLeft(m);
    reachR[k] = reachRight(m);
    if (reachL[k] > maxL) maxL = reachL[k];
    if (reachR[k] > maxR) maxR = reachR[k];
  }

  // Columns: `nL` left of the centre and `nR` right of it, at fractions of each slice's reach on that side
  const nL = Math.max(1, Math.ceil(maxL / PIT_BRIDGE_COL_M));
  const nR = Math.max(1, Math.ceil(maxR / PIT_BRIDGE_COL_M));
  const cols = nL + 1 + nR;
  const centerCol = nL;
  const offAt = (k: number, j: number): number => (j < nL ? (-reachL[k] * (nL - j)) / nL : (reachR[k] * (j - nL)) / nR);

  // Pass 1: centerline ground reference height at every 1 m slice
  const hit = createGroundHit();
  const centerY = new Float64Array(mCount);
  const centerMiss = new Uint8Array(mCount);
  for (let k = 0; k < mCount; k++) {
    if (ground.query(cx[k], cz[k], cy[k] + 4.0, hit)) {
      centerY[k] = hit.height;
    } else {
      centerMiss[k] = 1;
    }
  }
  for (let k = 0; k < mCount; k++) {
    if (!centerMiss[k]) continue;
    let prev = k - 1;
    while (prev >= 0 && centerMiss[prev]) prev--;
    let next = k + 1;
    while (next < mCount && centerMiss[next]) next++;
    if (prev >= 0 && next < mCount) {
      const u = (ms[k] - ms[prev]) / Math.max(1e-6, ms[next] - ms[prev]);
      centerY[k] = centerY[prev] + (centerY[next] - centerY[prev]) * u;
    } else if (prev >= 0) {
      centerY[k] = centerY[prev] + (cy[k] - cy[prev]);
    } else if (next < mCount) {
      centerY[k] = centerY[next] + (cy[k] - cy[next]);
    } else {
      centerY[k] = cy[k];
    }
  }

  // Pass 2: 2D ground probe across every (k, col). Only genuine holes count (no collider beneath, or a drop of more than
  // `PIT_VOID_DROP_M` into an underpass or the void); sloped pit surfaces (Monaco's downhill pit entry) are never missing.
  const gridH = new Float64Array(mCount * cols);
  const gridMiss = new Uint8Array(mCount * cols);
  let holeCount = 0;
  for (let k = 0; k < mCount; k++) {
    const refY = centerY[k];
    for (let j = 0; j < cols; j++) {
      const idx = k * cols + j;
      const off = offAt(k, j);
      const wx = cx[k] + rx[k] * off;
      const wz = cz[k] + rz[k] * off;
      if (ground.query(wx, wz, refY + 2.5, hit) && hit.height >= refY - PIT_VOID_DROP_M) {
        gridH[idx] = hit.height;
      } else {
        gridMiss[idx] = 1;
        holeCount++;
      }
    }
  }

  // Pass 3: a missing centre takes the slice's smoothed `centerY[k]`; any other missing column is filled walking inward
  // toward the centre (never from outer berms or lower off-track roads), blended toward the ground outside it when the
  // two meet within 25 cm
  for (let k = 0; k < mCount; k++) {
    const cIdx = k * cols + centerCol;
    if (gridMiss[cIdx]) gridH[cIdx] = centerY[k];
  }
  const isCleanSource = (k: number, col: number): boolean =>
    col === centerCol || (!gridMiss[k * cols + col] && Math.abs(gridH[k * cols + col] - centerY[k]) <= 0.4);
  for (let k = 0; k < mCount; k++) {
    const centerGrounded = !gridMiss[k * cols + centerCol];
    for (let j = 0; j < cols; j++) {
      if (j === centerCol) continue;
      const idx = k * cols + j;
      if (!gridMiss[idx]) continue;
      const step = j > centerCol ? -1 : 1;
      let inward = j + step;
      while (inward !== centerCol && !isCleanSource(k, inward)) inward += step;
      const yIn = gridH[k * cols + inward];
      let outward = j - step;
      while (centerGrounded && outward >= 0 && outward < cols && !isCleanSource(k, outward)) outward -= step;
      if (centerGrounded && outward >= 0 && outward < cols) {
        const yOut = gridH[k * cols + outward];
        if (Math.abs(yOut - yIn) <= 0.25) {
          const oj = offAt(k, j);
          const oi = offAt(k, inward);
          const oo = offAt(k, outward);
          const u = Math.abs(oj - oi) / Math.max(1e-6, Math.abs(oo - oi));
          gridH[idx] = yIn + (yOut - yIn) * Math.max(0, Math.min(1, u));
        } else {
          gridH[idx] = yIn;
        }
      } else {
        gridH[idx] = yIn;
      }
    }
  }

  // Pass 4: upward-facing (+Y) triangles only where one of their own corners is a missing sample and the pit road does
  // not lie under their centre (it is the ground there); grounded corners sit 2 cm under the real ground so the bridge
  // never stands proud of the asphalt. A whole cell laid for one missing corner lay over more of the ground beside the
  // hole, and won over it 2 cm under (the Sachsenring short course's pit exit: a dip at the lap's edge)
  const bridgePos: number[] = [];
  const roadHit = createGroundHit();
  /** The pit road under a triangle's centre: it is the ground there */
  const roadOver = (x: number, z: number, y: number) => !!pitRoad && pitRoad.query(x, z, y + 1, roadHit) && roadHit.height >= y - 1;
  if (holeCount > 0) {
    const pos = bridgePos;
    for (let k = 0; k + 1 < mCount; k++) {
      for (let j = 0; j + 1 < cols; j++) {
        const i00 = k * cols + j;
        const i01 = k * cols + j + 1;
        const i10 = (k + 1) * cols + j;
        const i11 = (k + 1) * cols + j + 1;
        if (!gridMiss[i00] && !gridMiss[i01] && !gridMiss[i10] && !gridMiss[i11]) continue;
        const a0 = offAt(k, j);
        const a1 = offAt(k, j + 1);
        const b0 = offAt(k + 1, j);
        const b1 = offAt(k + 1, j + 1);
        const aLx = cx[k] + rx[k] * a0;
        const aLz = cz[k] + rz[k] * a0;
        const aRx = cx[k] + rx[k] * a1;
        const aRz = cz[k] + rz[k] * a1;
        const bLx = cx[k + 1] + rx[k + 1] * b0;
        const bLz = cz[k + 1] + rz[k + 1] * b0;
        const bRx = cx[k + 1] + rx[k + 1] * b1;
        const bRz = cz[k + 1] + rz[k + 1] * b1;
        const y00 = gridH[i00] - (gridMiss[i00] ? 0 : 0.02);
        const y01 = gridH[i01] - (gridMiss[i01] ? 0 : 0.02);
        const y10 = gridH[i10] - (gridMiss[i10] ? 0 : 0.02);
        const y11 = gridH[i11] - (gridMiss[i11] ? 0 : 0.02);
        // Counter-clockwise from above so face normals point +Y (upward)
        if ((gridMiss[i00] || gridMiss[i11] || gridMiss[i10]) && !roadOver((aLx + bRx + bLx) / 3, (aLz + bRz + bLz) / 3, (y00 + y11 + y10) / 3)) {
          pos.push(aLx, y00, aLz, bRx, y11, bRz, bLx, y10, bLz);
        }
        if ((gridMiss[i00] || gridMiss[i01] || gridMiss[i11]) && !roadOver((aLx + aRx + bRx) / 3, (aLz + aRz + bRz) / 3, (y00 + y01 + y11) / 3)) {
          pos.push(aLx, y00, aLz, aRx, y01, aRz, bRx, y11, bRz);
        }
      }
    }
  }

  // Pass 5: the edges. Out from each side's outer column, the first drop-off before `PIT_EDGE_SEARCH_M` closes with a wall
  // on the last ground before it, unless that is the lap's road edge
  const wallOff = [new Float64Array(mCount).fill(NaN), new Float64Array(mCount).fill(NaN)];
  const wallY = [new Float64Array(mCount), new Float64Array(mCount)];
  let hintS: number | undefined;
  const nearRoad = (x: number, z: number): boolean => {
    if (!track) return false;
    const p = track.projectWorldToTrack(x, z, hintS);
    hintS = p.s;
    return Math.abs(p.lateralOffset) - p.sample.width / 2 < PIT_EDGE_ROAD_CLEAR_M;
  };
  let edgeCount = 0;
  // Seams past the pit ground's edge: slice, then the offsets and heights of the ground either side (m)
  const seams: number[] = [];
  for (let k = 0; k < mCount; k++) {
    for (let side = 0; side < 2; side++) {
      const sign = side === 0 ? -1 : 1;
      const reach = side === 0 ? reachL[k] : reachR[k];
      const outerCol = side === 0 ? 0 : cols - 1;
      const refY = Math.min(centerY[k], gridH[k * cols + outerCol]);
      let lastO = reach;
      let lastY = gridH[k * cols + outerCol];
      let voidFrom = NaN;
      let found = false;
      for (let o = reach + PIT_EDGE_STEP_M; o <= reach + PIT_EDGE_SEARCH_M + 1e-6; o += PIT_EDGE_STEP_M) {
        const x = cx[k] + rx[k] * o * sign;
        const z = cz[k] + rz[k] * o * sign;
        const grounded =
          (ground.query(x, z, refY + PIT_EDGE_PROBE_UP_M, hit) && hit.height >= refY - PIT_VOID_DROP_M) ||
          (!!pitRoad && pitRoad.query(x, z, refY + PIT_EDGE_PROBE_UP_M, hit) && hit.height >= refY - PIT_VOID_DROP_M);
        if (grounded) {
          // A seam (a gap narrower than a drop-off, ground again past it) is bridged: a wheel could drop into it
          if (!Number.isNaN(voidFrom)) seams.push(k, sign * lastO, lastY, sign * o, hit.height);
          voidFrom = NaN;
          lastO = o;
          lastY = hit.height;
          continue;
        }
        if (Number.isNaN(voidFrom)) voidFrom = o;
        if (o - voidFrom >= PIT_EDGE_MIN_VOID_M - 1e-6) {
          found = true;
          break;
        }
      }
      if (!found) continue;
      const wx = cx[k] + rx[k] * lastO * sign;
      const wz = cz[k] + rz[k] * lastO * sign;
      if (nearRoad(wx, wz)) continue;
      wallOff[side][k] = lastO * sign;
      wallY[side][k] = lastY;
      edgeCount++;
    }
  }
  // Each seam: a strip across it, `PIT_EDGE_WALL_HALF_M` either way along the lane, from the ground on one side to the
  // other's height, 2 cm under both
  for (let i = 0; i < seams.length; i += 5) {
    const k = seams[i];
    const o0 = seams[i + 1];
    const y0 = seams[i + 2] - 0.02;
    const o1 = seams[i + 3];
    const y1 = seams[i + 4] - 0.02;
    const tx = rz[k];
    const tz = -rx[k];
    const h = PIT_EDGE_WALL_HALF_M;
    const ax = cx[k] + rx[k] * o0;
    const az = cz[k] + rz[k] * o0;
    const bx = cx[k] + rx[k] * o1;
    const bz = cz[k] + rz[k] * o1;
    // Two triangles, wound so their normals point up whichever side of the lane the seam is on
    const quad = [ax - tx * h, y0, az - tz * h, bx - tx * h, y1, bz - tz * h, bx + tx * h, y1, bz + tz * h, ax + tx * h, y0, az + tz * h];
    const up = (quad[3] - quad[0]) * (quad[8] - quad[2]) - (quad[5] - quad[2]) * (quad[6] - quad[0]) < 0;
    const [p0, p1, p2, p3] = up ? [0, 1, 2, 3] : [0, 3, 2, 1];
    const v = (j: number) => [quad[j * 3], quad[j * 3 + 1], quad[j * 3 + 2]];
    bridgePos.push(...v(p0), ...v(p1), ...v(p2), ...v(p0), ...v(p2), ...v(p3));
  }
  let bridge: THREE.Mesh | null = null;
  if (bridgePos.length) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(bridgePos, 3));
    bridge = new THREE.Mesh(geom);
    bridge.name = 'Track_Surface_Pitlane_Bridge';
    bridge.visible = false;
    // Ground only where there is none (`fallbackGround`): over the ground beside a hole it is not driven on
    bridge.userData = { surface: 'pitlane', fallbackGround: true };
  }

  let edges: THREE.Mesh | null = null;
  if (edgeCount > 0) {
    const pos: number[] = [];
    const quad = (ax: number, az: number, ay: number, bx: number, bz: number, by: number) => {
      const lo = Math.min(ay, by) - PIT_EDGE_WALL_DOWN_M;
      const hi = Math.max(ay, by) + PIT_EDGE_WALL_UP_M;
      pos.push(ax, lo, az, bx, lo, bz, bx, hi, bz);
      pos.push(ax, lo, az, bx, hi, bz, ax, hi, az);
    };
    for (let side = 0; side < 2; side++) {
      const offs = wallOff[side];
      const ys = wallY[side];
      for (let k = 0; k < mCount; k++) {
        const o = offs[k];
        if (Number.isNaN(o)) continue;
        const x = cx[k] + rx[k] * o;
        const z = cz[k] + rz[k] * o;
        // Along the lane at this slice (its tangent is the right normal turned back: (rz, -rx))
        const tx = rz[k];
        const tz = -rx[k];
        quad(x - tx * PIT_EDGE_WALL_HALF_M, z - tz * PIT_EDGE_WALL_HALF_M, ys[k], x + tx * PIT_EDGE_WALL_HALF_M, z + tz * PIT_EDGE_WALL_HALF_M, ys[k]);
        // Joined to the next slice's piece, so a step in the edge leaves no gap
        if (k + 1 < mCount && !Number.isNaN(offs[k + 1]) && Math.abs(offs[k + 1] - o) > 0.5) {
          quad(x, z, ys[k], cx[k + 1] + rx[k + 1] * offs[k + 1], cz[k + 1] + rz[k + 1] * offs[k + 1], ys[k + 1]);
        }
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    edges = new THREE.Mesh(geom);
    edges.name = 'Track_Collider_Wall_PitEdge';
    edges.visible = false;
    edges.userData = { collider: 'wall' };
  }
  return { bridge, edges };
}

/**
 * The pit road is pit lane this far either side of the lane's centre away from the boxes and along the entry and exit
 * roads, and on the box side out past the boxes (m)
 */
const PIT_ROAD_SIDE_M = 3.0;
/**
 * Past that, the drawn road is followed out to this far, to its edge (m): Monaco's pit entry plaza is drawn 10-12 m
 * either side of the lane, and where the pit road ended short of it the pit ground's edge walls stood on the drawn road
 */
const PIT_ROAD_EDGE_M = 14.0;
/** The pit road surface's grid: across the lane, and along it (m) */
const PIT_ROAD_COL_M = 0.5;
const PIT_ROAD_ROW_M = 1.0;
/**
 * The pit road stops `PIT_ROAD_LAP_CLEAR_M` short of the lap's road edge. Within `PIT_ROAD_LAP_REACH_M` of it, unless a
 * wall stands between, it is the margin (`Track_Surface_Pitlane_Margin`): laid only over the circuit's run-off and grass,
 * and run-off or grass itself, so a car on the lap two wheels off its edge finds the grip it found there before and what
 * counts as on the track is unchanged; only its height is the drawn road's, where the band floated over the drawn
 * asphalt or sank under it (Grobnik's pit exit: 14 cm over it, a step for a car coming out of the pit road; the
 * Sachsenring's entry: a grass band 4 cm under the drawn ramp, a dip where the climb starts) (m)
 */
const PIT_ROAD_LAP_CLEAR_M = 0.3;
const PIT_ROAD_LAP_REACH_M = 3.0;
/**
 * The drawn road is no driving surface: a circuit's visual mesh is terraced at the scale a tyre feels at speed (Las
 * Vegas's pit asphalt falls 6 mm, runs flat for 0.75 m and falls again, over and over; the lap's own road is its
 * physics mesh, smooth). The pit road's heights are fitted along the lane, a line through the points within
 * `PIT_ROAD_SMOOTH_ROWS` either side (Gaussian weights of `PIT_ROAD_SMOOTH_SIGMA_ROWS`), then across it the same way
 * over `PIT_ROAD_SMOOTH_COLS`; a fit stops at the first step, a change of slope of more than `PIT_ROAD_SMOOTH_STEP_M`
 * between neighbours (a box's base, the end of the drawn road), so it keeps the road's slopes and its real edges and
 * loses the terraces
 */
const PIT_ROAD_SMOOTH_ROWS = 6;
const PIT_ROAD_SMOOTH_SIGMA_ROWS = 3;
const PIT_ROAD_SMOOTH_COLS = 3;
const PIT_ROAD_SMOOTH_SIGMA_COLS = 1.5;
const PIT_ROAD_SMOOTH_STEP_M = 0.08;
/** ... a change of slope of `PIT_ROAD_SMOOTH_STEP_M`; to the first neighbour, a rise of that and this more (m) */
const PIT_ROAD_SMOOTH_GRADE_M = 0.12;
/**
 * Where the pit road hands over to the circuit's own ground (to the lap's road edge, a kerb, a grass verge, past its
 * reach or its ends), its edge takes that ground's height, when the two lie within `PIT_ROAD_ANCHOR_MAX_M` of each
 * other, and the difference fades out over `PIT_ROAD_ANCHOR_BLEND_M` into the pit road: no step under a wheel crossing
 * from one to the other. Its other edges (a curb, a wall's foot, a drop) stay as drawn (m)
 */
const PIT_ROAD_ANCHOR_MAX_M = 0.25;
const PIT_ROAD_ANCHOR_BLEND_M = 5.0;
/** ... spread over the edge with Gaussian weights of this width (m) */
const PIT_ROAD_ANCHOR_SIGMA_M = 1.0;
/** A drawn face is the pit road's when it lies this far under to this far over the ground or the lane's own height (m) */
const PIT_ROAD_BELOW_M = 0.8;
const PIT_ROAD_ABOVE_M = 0.6;
/** Across the lane, a step this tall between neighbouring points is the pit road's edge (a curb, a wall's foot) (m) */
const PIT_ROAD_STEP_M = 0.15;
/** A drawn face more than this over the road being followed, with the road drawn on under it, is something standing on the road (m) */
const PIT_ROAD_UNDER_M = 0.15;
/**
 * Past a step of `PIT_ROAD_STEP_M` the road still goes on where the drawn surface does as an even slope (a bank, a
 * camber): drawn at every quarter of the way, no quarter rising or falling more than `PIT_ROAD_SLOPE_STEP_M`, and the
 * whole column no more than `PIT_ROAD_SLOPE_MAX_M` (m). A curb or a wall's foot is a step inside one quarter
 */
const PIT_ROAD_SLOPE_STEP_M = 0.1;
const PIT_ROAD_SLOPE_MAX_M = 0.5;
/**
 * A gap in the drawing (a seam between two drawn meshes) up to this wide is carried across, not driven into (m), to
 * drawn road no more than `PIT_ROAD_SEAM_RISE_M` higher or lower per column of the way, and no more than
 * `PIT_ROAD_SEAM_RISE_MAX_M` in all: Chang's box apron has a 3 m gap between its pit lane and the garages' floor, at one
 * height, on the way to its furthest boxes
 */
const PIT_ROAD_SEAM_M = 4;
const PIT_ROAD_SEAM_RISE_M = 0.05;
const PIT_ROAD_SEAM_RISE_MAX_M = 0.25;
/** Along the lane, the centre's drawn height is carried over a seam this many rows long */
const PIT_ROAD_SEAM_ROWS = 3;
/**
 * A cell of the grid is not laid when its corners differ by more than this along the lane, or across it by more than
 * the steepest slope a column may have (m)
 */
const PIT_ROAD_CELL_SPAN_M = 0.3;
/** The pit road surface sits this far over the ground it is laid on, so the contact takes its surface (m) */
const PIT_ROAD_LIFT_M = 0.003;
/** The drawn faces' lookup grid (m) */
const PIT_ROAD_DRAWN_CELL_M = 2;

/**
 * The drawn model's up-facing faces near the pit lane (`Track_Model`: the asphalt, the paint, the box strip), as a
 * lookup of the highest one at a point within a height window; with `cap`, the highest no higher than it where there is
 * one (the road drawn on under a sign, a parked car or a board standing on it), else the highest. Decals, grooves and
 * see-through layers are left out: only what the road is drawn as.
 */
function drawnPitFaces(
  root: THREE.Object3D,
  near: (x: number, z: number) => boolean,
  bounds: { x0: number; x1: number; z0: number; z1: number }
): ((x: number, z: number, lo: number, hi: number, cap?: number) => number) | null {
  const models: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (o.name === 'Track_Model') models.push(o);
  });
  if (!models.length) return null;
  root.updateMatrixWorld(true);
  const { x0, x1, z0, z1 } = bounds;
  const C = PIT_ROAD_DRAWN_CELL_M;
  const nx = Math.max(1, Math.ceil((x1 - x0) / C));
  const nz = Math.max(1, Math.ceil((z1 - z0) / C));
  const cells = new Map<number, number[]>();
  const tris: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const box = new THREE.Box3();
  const tagged = (o: THREE.Object3D, key: string): boolean => {
    for (let n: THREE.Object3D | null = o; n && n !== root; n = n.parent) if (n.userData?.[key]) return true;
    return false;
  };
  const seen = new Set<THREE.BufferGeometry>();
  for (const model of models) {
    model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || !mesh.geometry) return;
      if (tagged(mesh, 'decal') || tagged(mesh, 'groove') || tagged(mesh, 'hidden')) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (mats.some((m) => m?.transparent) || mesh.userData?.alphaMode === 'BLEND') return;
      const geom = mesh.geometry as THREE.BufferGeometry;
      const pos = geom.getAttribute('position');
      if (!pos) return;
      if (!geom.boundingBox) geom.computeBoundingBox();
      box.copy(geom.boundingBox!).applyMatrix4(mesh.matrixWorld);
      if (box.max.x < x0 || box.min.x > x1 || box.max.z < z0 || box.min.z > z1) return;
      seen.add(geom);
      const idx = geom.getIndex();
      const n = idx ? idx.count : pos.count;
      const mw = mesh.matrixWorld;
      for (let i = 0; i + 2 < n; i += 3) {
        a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(mw);
        b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(mw);
        c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(mw);
        const minX = Math.min(a.x, b.x, c.x);
        const maxX = Math.max(a.x, b.x, c.x);
        const minZ = Math.min(a.z, b.z, c.z);
        const maxZ = Math.max(a.z, b.z, c.z);
        if (maxX < x0 || minX > x1 || maxZ < z0 || minZ > z1) continue;
        if (!near((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3) && !near(a.x, a.z) && !near(b.x, b.z) && !near(c.x, c.z)) continue;
        const e1x = b.x - a.x;
        const e1y = b.y - a.y;
        const e1z = b.z - a.z;
        const e2x = c.x - a.x;
        const e2y = c.y - a.y;
        const e2z = c.z - a.z;
        const ny = e1z * e2x - e1x * e2z;
        const len = Math.hypot(e1y * e2z - e1z * e2y, ny, e1x * e2y - e1y * e2x);
        // Up-facing either way it is wound (most of a converted circuit's road is drawn double-sided)
        if (!(len > 1e-8) || Math.abs(ny) < 0.8 * len) continue;
        const t = tris.length / 9;
        tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        const cx0 = Math.max(0, Math.floor((minX - x0) / C));
        const cx1 = Math.min(nx - 1, Math.floor((maxX - x0) / C));
        const cz0 = Math.max(0, Math.floor((minZ - z0) / C));
        const cz1 = Math.min(nz - 1, Math.floor((maxZ - z0) / C));
        for (let zz = cz0; zz <= cz1; zz++) {
          for (let xx = cx0; xx <= cx1; xx++) {
            const k = zz * nx + xx;
            const list = cells.get(k);
            if (list) list.push(t);
            else cells.set(k, [t]);
          }
        }
      }
    });
  }
  if (!tris.length) return null;
  const T = Float32Array.from(tris);
  return (x, z, lo, hi, cap = Infinity) => {
    const cxI = Math.floor((x - x0) / C);
    const czI = Math.floor((z - z0) / C);
    if (cxI < 0 || czI < 0 || cxI >= nx || czI >= nz) return NaN;
    const list = cells.get(czI * nx + cxI);
    if (!list) return NaN;
    let best = NaN;
    let capped = NaN;
    for (const t of list) {
      const o = t * 9;
      const ax = T[o];
      const az = T[o + 2];
      const bx = T[o + 3];
      const bz = T[o + 5];
      const qx = T[o + 6];
      const qz = T[o + 8];
      const d = (bz - qz) * (ax - qx) + (qx - bx) * (az - qz);
      if (Math.abs(d) < 1e-12) continue;
      const l1 = ((bz - qz) * (x - qx) + (qx - bx) * (z - qz)) / d;
      const l2 = ((qz - az) * (x - qx) + (ax - qx) * (z - qz)) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
      const y = l1 * T[o + 1] + l2 * T[o + 4] + l3 * T[o + 7];
      if (y >= lo && y <= hi && !(y <= best)) best = y;
      if (y >= lo && y <= hi && y <= cap && !(y <= capped)) capped = y;
    }
    return capped === capped ? capped : best;
  };
}

/**
 * The pit road as drawn, as ground. A converted circuit's physics has no pit lane of its own: its run-off and grass
 * bands, swept out from the lap, run under it, so a car in the pit lane drove on run-off or grass grip, shaking as it
 * does off the track. Where the bands lie under the drawn road (Speedvegas's entry road, Monaco's lane, two metres down)
 * the wheels sank into it, and the drawn road, fitted to the bands where they came within its reach, sloped down into
 * them; where they lie over it (Sachsenring, Oschersleben, Willow Springs, up to 0.7 m) the car rode over the road.
 *
 * A grid along the lane (`laneFrame`), `PIT_ROAD_ROW_M` by `PIT_ROAD_COL_M`, at the drawn road's height (the highest
 * face of the drawn model within `PIT_ROAD_BELOW_M` under to `PIT_ROAD_ABOVE_M` over the ground or the lane's own
 * height; the ground's where nothing is drawn, carried across a seam in the drawing). Out from the centre each side it
 * follows the drawn road to `PIT_ROAD_EDGE_M`, and on the box side past the boxes (`pitReach`), down or up a bank the
 * drawing slopes evenly, ending at the first step of `PIT_ROAD_STEP_M` (a curb, a wall's foot), so the Red Bull Ring's
 * verges have no hole or trench at its edge; it never reaches the lap (`PIT_ROAD_LAP_CLEAR_M` short of its road's edge)
 * or lies over a kerb, gravel or a drawn-surface rule's ground. It is pit lane (`Track_Surface_Pitlane_Road`) out to
 * `PIT_ROAD_SIDE_M` and past the boxes, and past that wherever the bands called it run-off or road; where they called it
 * grass it stays grass (`Track_Surface_Pitlane_Verge`); within `PIT_ROAD_LAP_REACH_M` of the lap's road with no wall
 * between, it is the margin (run-off or grass as the bands had it, `Track_Surface_Pitlane_Margin`). The heights are smoothed
 * (`PIT_ROAD_SMOOTH_ROWS`) and meet the ground the pit road hands over to (`PIT_ROAD_ANCHOR_MAX_M`). All three override
 * the bands (`overrideGround`): the contact is theirs whether the bands lie over or under them.
 */
function buildPitRoad(
  root: THREE.Object3D,
  ground: TrackColliderQuery,
  pitLane: PitGroundLane | null | undefined,
  track?: {
    projectWorldToTrack(
      x: number,
      z: number,
      hintS?: number
    ): {
      s: number;
      lateralOffset: number;
      sample: { width: number; position: { x: number; z: number }; binormal: { x: number; z: number } };
    };
  },
  walls?: WallQuery
): THREE.Mesh[] {
  if (!pitLane || pitLane.px.length < 2) return [];
  const { cum, leaveM, rejoinM } = pitLane;
  const totalLen = cum[pitLane.px.length - 1];
  const startM = Math.max(0, leaveM - 25);
  const endM = Math.min(totalLen, rejoinM + 25);
  const rows = Math.floor((endM - startM) / PIT_ROAD_ROW_M) + 1;
  if (rows < 2) return [];
  const reachLeft = pitReach(pitLane.boxes, -1, PIT_ROAD_EDGE_M);
  const reachRight = pitReach(pitLane.boxes, 1, PIT_ROAD_EDGE_M);
  const coreLeft = pitReach(pitLane.boxes, -1, PIT_ROAD_SIDE_M);
  const coreRight = pitReach(pitLane.boxes, 1, PIT_ROAD_SIDE_M);
  const { ms, cx, cy, cz, rx, rz } = laneFrame(pitLane, startM, endM, PIT_ROAD_ROW_M);
  const reachL = new Float64Array(rows);
  const reachR = new Float64Array(rows);
  const coreL = new Float64Array(rows);
  const coreR = new Float64Array(rows);
  let maxReach = 0;
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (let k = 0; k < rows; k++) {
    const m = ms[k];
    reachL[k] = reachLeft(m);
    reachR[k] = reachRight(m);
    coreL[k] = coreLeft(m);
    coreR[k] = coreRight(m);
    const r = Math.max(reachL[k], reachR[k]);
    if (r > maxReach) maxReach = r;
    x0 = Math.min(x0, cx[k] - r);
    x1 = Math.max(x1, cx[k] + r);
    z0 = Math.min(z0, cz[k] - r);
    z1 = Math.max(z1, cz[k] + r);
  }
  // Near the lane: within its widest reach of a centreline point (a coarse mask, so a long diagonal lane's bounds
  // don't take in the whole circuit's scenery)
  const MASK_M = 8;
  const mnx = Math.max(1, Math.ceil((x1 - x0) / MASK_M) + 1);
  const mnz = Math.max(1, Math.ceil((z1 - z0) / MASK_M) + 1);
  const mask = new Uint8Array(mnx * mnz);
  const pad = Math.ceil((maxReach + 1) / MASK_M);
  for (let k = 0; k < rows; k += 2) {
    const ix = Math.floor((cx[k] - x0) / MASK_M);
    const iz = Math.floor((cz[k] - z0) / MASK_M);
    for (let dz = -pad; dz <= pad; dz++) {
      for (let dx = -pad; dx <= pad; dx++) {
        const xx = ix + dx;
        const zz = iz + dz;
        if (xx >= 0 && zz >= 0 && xx < mnx && zz < mnz) mask[zz * mnx + xx] = 1;
      }
    }
  }
  const near = (x: number, z: number): boolean => {
    const ix = Math.floor((x - x0) / MASK_M);
    const iz = Math.floor((z - z0) / MASK_M);
    return ix >= 0 && iz >= 0 && ix < mnx && iz < mnz && mask[iz * mnx + ix] === 1;
  };
  const drawn = drawnPitFaces(root, near, { x0: x0 - 1, x1: x1 + 1, z0: z0 - 1, z1: z1 + 1 });

  let hintS: number | undefined;
  const nearBuf = new Int32Array(512);
  const cross = (ux: number, uz: number, vx: number, vz: number) => ux * vz - uz * vx;
  /** Whether a wall stands between (x, z) and the lap's road edge at `edgeX`, `edgeZ` */
  const walledOff = (x: number, z: number, edgeX: number, edgeZ: number): boolean => {
    if (!walls) return false;
    const r = Math.hypot(edgeX - x, edgeZ - z) / 2 + 0.5;
    const n = walls.near((x + edgeX) / 2, (z + edgeZ) / 2, r, nearBuf);
    const segs = walls.segments;
    const rx = edgeX - x;
    const rz = edgeZ - z;
    for (let k = 0; k < n; k++) {
      const o = nearBuf[k] * WALL_SEGMENT_STRIDE;
      const sx = segs[o + 2] - segs[o];
      const sz = segs[o + 3] - segs[o + 1];
      const den = cross(rx, rz, sx, sz);
      if (Math.abs(den) <= 1e-9) continue;
      const qx = segs[o] - x;
      const qz = segs[o + 1] - z;
      const t = cross(qx, qz, sx, sz) / den;
      const u = cross(qx, qz, rx, rz) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true;
    }
    return false;
  };
  /**
   * Where (x, z) lies against the lap: on its road or just past its edge (`LAP_ROAD`), near enough to its edge to be
   * reached from it (`LAP_MARGIN`), or clear of it (`LAP_CLEAR`)
   */
  const LAP_CLEAR = 0;
  const LAP_MARGIN = 1;
  const LAP_ROAD = 2;
  /** How far past the lap's road edge the last point `lapZone` looked at is (m) */
  let lapPast = Infinity;
  const lapZone = (x: number, z: number): number => {
    lapPast = Infinity;
    if (!track) return LAP_CLEAR;
    const p = track.projectWorldToTrack(x, z, hintS);
    hintS = p.s;
    const half = p.sample.width / 2;
    const past = Math.abs(p.lateralOffset) - half;
    lapPast = past;
    if (past < PIT_ROAD_LAP_CLEAR_M) return LAP_ROAD;
    if (past >= PIT_ROAD_LAP_REACH_M) return LAP_CLEAR;
    const b = p.sample.binormal;
    const bl = Math.hypot(b.x, b.z) || 1;
    const sgn = Math.sign(p.lateralOffset) || 1;
    return walledOff(x, z, p.sample.position.x + (b.x / bl) * sgn * half, p.sample.position.z + (b.z / bl) * sgn * half) ? LAP_CLEAR : LAP_MARGIN;
  };
  const nL = Math.ceil(Math.max(...reachL) / PIT_ROAD_COL_M);
  const nR = Math.ceil(Math.max(...reachR) / PIT_ROAD_COL_M);
  const cols = nL + 1 + nR;
  const H = new Float64Array(rows * cols).fill(NaN);
  // Each laid point's kind (`KIND_*`) and the circuit's own ground height there (NaN where it has none); each other
  // point's reason (`GAP_*`): the pit road meets the circuit's ground there (the lap, a kerb, past its reach) or ends
  const KIND_PIT = 0;
  const KIND_VERGE = 1;
  const KIND_MARGIN = 2;
  const KIND_MARGIN_GRASS = 3;
  const inMargin = (i: number) => kind[i] === KIND_MARGIN || kind[i] === KIND_MARGIN_GRASS;
  const kind = new Uint8Array(rows * cols);
  const groundY = new Float64Array(rows * cols).fill(NaN);
  const pastAt = new Float64Array(rows * cols).fill(Infinity);
  const GAP_LAID = 0;
  const GAP_END = 1;
  const GAP_LAP = 2;
  const GAP_KIND = 3;
  const GAP_OUT = 4;
  const gap = new Uint8Array(rows * cols).fill(GAP_END);
  const hit = createGroundHit();
  let laid = 0;
  /** The drawn height at (x, z) within `lo`..`hi` (no higher than `cap` where the drawing has a face there), NaN where nothing is drawn */
  const drawnAt = (x: number, z: number, lo: number, hi: number, cap?: number) => (drawn ? drawn(x, z, lo, hi, cap) : NaN);
  // The centre's drawn height down the lane, carried over a seam in the drawing a few rows long
  const centreD = new Float64Array(rows).fill(NaN);
  for (let k = 0; k < rows; k++) {
    const g = ground.query(cx[k], cz[k], cy[k] + 2.5, hit) && hit.height >= cy[k] - PIT_VOID_DROP_M ? hit.height : cy[k];
    centreD[k] = drawnAt(cx[k], cz[k], Math.min(g, cy[k]) - PIT_ROAD_BELOW_M, Math.max(g, cy[k]) + PIT_ROAD_ABOVE_M);
  }
  for (let k = 1; k < rows; k++) {
    if (centreD[k] === centreD[k] || !(centreD[k - 1] === centreD[k - 1])) continue;
    let e = k;
    while (e < rows && !(centreD[e] === centreD[e]) && e - k < PIT_ROAD_SEAM_ROWS) e++;
    if (e >= rows || !(centreD[e] === centreD[e])) continue;
    for (let j = k; j < e; j++) centreD[j] = centreD[k - 1] + ((centreD[e] - centreD[k - 1]) * (j - k + 1)) / (e - k + 1);
  }
  /** Whether the drawn surface runs as an even slope from (ax, az, ah) to (bx, bz, bh): no step in any quarter */
  const drawnSlope = (ax: number, az: number, ah: number, bx: number, bz: number, bh: number): boolean => {
    if (!drawn || Math.abs(bh - ah) > PIT_ROAD_SLOPE_MAX_M) return false;
    let last = ah;
    for (let q = 1; q <= 4; q++) {
      const t = q / 4;
      const want = ah + (bh - ah) * t;
      const h = q === 4 ? bh : drawnAt(ax + (bx - ax) * t, az + (bz - az) * t, want - 0.25, want + 0.25);
      if (!(h === h) || Math.abs(h - last) > PIT_ROAD_SLOPE_STEP_M) return false;
      last = h;
    }
    return true;
  };
  for (let k = 0; k < rows; k++) {
    for (let side = -1; side <= 1; side += 2) {
      const reach = side < 0 ? reachL[k] : reachR[k];
      const core = side < 0 ? coreL[k] : coreR[k];
      const colsOut = side < 0 ? nL : nR;
      let prevH = NaN;
      let ended = false;
      // The centre column belongs to both marches; the right one starts from the centre's height
      for (let i = side < 0 ? 0 : 1; i <= colsOut; i++) {
        const col = nL + side * i;
        const idx = k * cols + col;
        if (i * PIT_ROAD_COL_M > reach + 1e-6) {
          gap[idx] = GAP_OUT;
          continue;
        }
        if (ended) continue;
        if (i === 1 && side > 0) prevH = H[k * cols + nL];
        const off = side * i * PIT_ROAD_COL_M;
        const x = cx[k] + rx[k] * off;
        const z = cz[k] + rz[k] * off;
        let zone = lapZone(x, z);
        const refY = Number.isFinite(prevH) ? prevH : cy[k];
        const grounded = ground.query(x, z, Math.max(refY, cy[k]) + 2.5, hit) && hit.height >= refY - PIT_VOID_DROP_M;
        if (zone === LAP_ROAD) {
          // The lap's own ground; where the circuit has none just past the lap's edge (a hole in it there, the
          // Sachsenring short course's pit exit) the margin goes on over it, at the drawn road's height. Never on the
          // lap's road itself, inside its width
          if (grounded || lapPast < 0) {
            gap[idx] = GAP_LAP;
            prevH = NaN;
            continue;
          }
          zone = LAP_MARGIN;
        }
        // A kerb, gravel, or ground a circuit's drawn-surface rule decided (drawn-surfaces.ts: Norisring's pit entry is
        // the track, the Red Bull Ring's pit exit beside Castrol Edge run-off) stays as it is; and within reach of the
        // lap only paved run-off takes the margin
        const kept =
          grounded &&
          (hit.surface === 'kerb' || hit.surface === 'sausage' || hit.surface === 'gravel' || hit.source.includes('_Drawn_From_'));
        if (kept || (zone === LAP_MARGIN && grounded && !(hit.surface === 'runoff' || hit.surface === 'pitlane' || hit.surface === 'grass'))) {
          if (grounded) gap[idx] = GAP_KIND;
          prevH = NaN;
          continue;
        }
        // The drawn road's height where it is drawn (over the ground, under it, or over a hole in it), else the ground's
        const g = grounded ? hit.height : cy[k];
        // The road under anything standing on it (`PIT_ROAD_UNDER_M`): a sign, a board or a parked car is scenery, and
        // the pit road ending at it left a hole the pit ground's edge walls closed in a box far bigger than it (Las
        // Vegas's past its pit entry line)
        let d = drawnAt(x, z, Math.min(g, cy[k]) - PIT_ROAD_BELOW_M, Math.max(g, cy[k]) + PIT_ROAD_ABOVE_M, refY + PIT_ROAD_UNDER_M);
        if (!(d === d) && i === 0) d = centreD[k];
        // A seam in the drawing (nothing drawn here, the drawn surface again within `PIT_ROAD_SEAM_M` further out): the
        // height runs on across it to there, rather than dropping to the ground under the drawing
        if (!(d === d) && Number.isFinite(prevH)) {
          for (let j = 1; j * PIT_ROAD_COL_M <= PIT_ROAD_SEAM_M && (i + j) * PIT_ROAD_COL_M <= reach + 1e-6; j++) {
            const o2 = side * (i + j) * PIT_ROAD_COL_M;
            const x2 = cx[k] + rx[k] * o2;
            const z2 = cz[k] + rz[k] * o2;
            // Only the drawn road again, near this height (not a box or a sign's base standing on it)
            const reachH = Math.min(PIT_ROAD_SEAM_RISE_MAX_M, PIT_ROAD_SEAM_RISE_M * (j + 1));
            const d2 = drawnAt(x2, z2, prevH - reachH, prevH + reachH);
            if (d2 === d2) {
              d = prevH + (d2 - prevH) / (j + 1);
              break;
            }
          }
        }
        if (!grounded && !(d === d)) {
          prevH = NaN;
          continue;
        }
        const h = d === d ? d : g;
        const groundH = grounded ? hit.height : NaN;
        const pointKind =
          zone === LAP_MARGIN
            ? grounded && hit.surface === 'grass'
              ? KIND_MARGIN_GRASS
              : KIND_MARGIN
            : grounded && hit.surface === 'grass' && i * PIT_ROAD_COL_M > core + 1e-6
              ? KIND_VERGE
              : KIND_PIT;
        if (Number.isFinite(prevH) && Math.abs(h - prevH) > PIT_ROAD_STEP_M) {
          // A bank or camber the drawn surface runs down (or up) evenly is followed; a curb, a wall's foot or the end of
          // the drawn road is the edge
          const back = side * (i - 1) * PIT_ROAD_COL_M;
          if (!drawnSlope(cx[k] + rx[k] * back, cz[k] + rz[k] * back, prevH, x, z, h)) {
            // The road drawn on past half the column (the step lies in the column's outer half): it runs out to this
            // point at that height, so the cells reach the edge rather than stopping a column short of it
            const mid = side * (i - 0.5) * PIT_ROAD_COL_M;
            const dm = drawnAt(cx[k] + rx[k] * mid, cz[k] + rz[k] * mid, prevH - 0.05, prevH + 0.05);
            if (dm === dm) {
              H[idx] = dm;
              kind[idx] = kind[idx - side];
              gap[idx] = GAP_LAID;
              laid++;
            }
            ended = true;
            continue;
          }
        }
        H[idx] = h;
        kind[idx] = pointKind;
        groundY[idx] = groundH;
        pastAt[idx] = lapPast;
        gap[idx] = GAP_LAID;
        prevH = h;
        laid++;
      }
    }
  }
  if (!laid) return [];
  // Smoothed; its edges meet the ground they hand over to; smoothed again (the meetings' corrections vary from row to
  // row). Then the margin runs from the circuit's own ground at the lap's edge to the pit road `PIT_ROAD_LAP_REACH_M`
  // past it, by a smoothstep of the distance from the edge: the lap's ground and the margin meet with no step, and the
  // ramp between has no kink
  const Y0 = smoothPitRoad(H, rows, cols);
  anchorPitRoad(Y0, gap, groundY, rows, cols);
  const Y = smoothPitRoad(Y0, rows, cols);
  for (let i = 0; i < Y.length; i++) {
    if (!inMargin(i) || !Number.isFinite(Y[i]) || !Number.isFinite(groundY[i])) continue;
    if (Math.abs(groundY[i] - Y[i]) > PIT_ROAD_ANCHOR_MAX_M) continue;
    const u = Math.max(0, Math.min(1, (pastAt[i] - PIT_ROAD_LAP_CLEAR_M) / (PIT_ROAD_LAP_REACH_M - PIT_ROAD_LAP_CLEAR_M)));
    Y[i] = groundY[i] + (Y[i] - groundY[i]) * u * u * (3 - 2 * u);
  }
  const pos: number[] = [];
  const verge: number[] = [];
  const margin: number[] = [];
  const marginGrass: number[] = [];
  const offAt = (j: number) => (j - nL) * PIT_ROAD_COL_M;
  for (let k = 0; k + 1 < rows; k++) {
    for (let j = 0; j + 1 < cols; j++) {
      const i00 = k * cols + j;
      const i01 = i00 + 1;
      const i10 = i00 + cols;
      const i11 = i10 + 1;
      const y00 = Y[i00];
      const y01 = Y[i01];
      const y10 = Y[i10];
      const y11 = Y[i11];
      const f00 = Number.isFinite(y00);
      const f01 = Number.isFinite(y01);
      const f10 = Number.isFinite(y10);
      const f11 = Number.isFinite(y11);
      // Three corners laid: the one triangle between them, so an edge running across the grid is a straight edge, not a
      // staircase of 1 m slivers of the ground under it
      const laidCorners = +f00 + +f01 + +f10 + +f11;
      if (laidCorners < 3) continue;
      if (f00 && f10 && Math.abs(y10 - y00) > PIT_ROAD_CELL_SPAN_M) continue;
      if (f01 && f11 && Math.abs(y11 - y01) > PIT_ROAD_CELL_SPAN_M) continue;
      if (f00 && f01 && Math.abs(y01 - y00) > PIT_ROAD_SLOPE_MAX_M) continue;
      if (f10 && f11 && Math.abs(y11 - y10) > PIT_ROAD_SLOPE_MAX_M) continue;
      const a0 = offAt(j);
      const a1 = offAt(j + 1);
      const aLx = cx[k] + rx[k] * a0;
      const aLz = cz[k] + rz[k] * a0;
      const aRx = cx[k] + rx[k] * a1;
      const aRz = cz[k] + rz[k] * a1;
      const bLx = cx[k + 1] + rx[k + 1] * a0;
      const bLz = cz[k + 1] + rz[k + 1] * a0;
      const bRx = cx[k + 1] + rx[k + 1] * a1;
      const bRz = cz[k + 1] + rz[k + 1] * a1;
      const l = PIT_ROAD_LIFT_M;
      // A cell is margin when most of its corners are, else grass when its corners nearer the centre are
      const inner = j + 1 <= nL ? j + 1 : j;
      const marginCorners = +(f00 && inMargin(i00)) + +(f01 && inMargin(i01)) + +(f10 && inMargin(i10)) + +(f11 && inMargin(i11));
      const grassCorners =
        +(f00 && kind[i00] === KIND_MARGIN_GRASS) + +(f01 && kind[i01] === KIND_MARGIN_GRASS) + +(f10 && kind[i10] === KIND_MARGIN_GRASS) + +(f11 && kind[i11] === KIND_MARGIN_GRASS);
      const out =
        marginCorners >= 2
          ? grassCorners * 2 > marginCorners
            ? marginGrass
            : margin
          : kind[k * cols + inner] === KIND_VERGE && kind[(k + 1) * cols + inner] === KIND_VERGE
            ? verge
            : pos;
      // Counter-clockwise from above so face normals point +Y (upward)
      if (laidCorners === 4) {
        out.push(aLx, y00 + l, aLz, bRx, y11 + l, bRz, bLx, y10 + l, bLz);
        out.push(aLx, y00 + l, aLz, aRx, y01 + l, aRz, bRx, y11 + l, bRz);
      } else if (!f00) {
        out.push(aRx, y01 + l, aRz, bRx, y11 + l, bRz, bLx, y10 + l, bLz);
      } else if (!f01) {
        out.push(aLx, y00 + l, aLz, bRx, y11 + l, bRz, bLx, y10 + l, bLz);
      } else if (!f10) {
        out.push(aLx, y00 + l, aLz, aRx, y01 + l, aRz, bRx, y11 + l, bRz);
      } else {
        out.push(aLx, y00 + l, aLz, aRx, y01 + l, aRz, bLx, y10 + l, bLz);
      }
    }
  }
  const meshes: THREE.Mesh[] = [];
  for (const [faces, name, surface] of [
    [pos, 'Track_Surface_Pitlane_Road', 'pitlane'],
    [verge, 'Track_Surface_Pitlane_Verge', 'grass'],
    [margin, PIT_MARGIN_SOURCE, 'runoff'],
    [marginGrass, PIT_MARGIN_SOURCE, 'grass'],
  ] as const) {
    if (!faces.length) continue;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(faces, 3));
    const mesh = new THREE.Mesh(geom);
    mesh.name = name;
    mesh.visible = false;
    // The ground wherever it lies: the bands under the drawn road, or over it, are not driven on there
    mesh.userData = { surface, overrideGround: true };
    meshes.push(mesh);
  }
  return meshes;
}

/**
 * The pit road's heights (`H`, rows × cols, NaN where none is laid) smoothed: a weighted line fitted along each column
 * (`PIT_ROAD_SMOOTH_ROWS`), then across each row (`PIT_ROAD_SMOOTH_COLS`), each fit stopping at a step (a change of
 * slope of more than `PIT_ROAD_SMOOTH_STEP_M` between neighbours)
 */
function smoothPitRoad(H: Float64Array, rows: number, cols: number): Float64Array {
  const along = new Float64Array(H.length);
  fitLines(H, along, rows, cols, cols, 1, PIT_ROAD_SMOOTH_ROWS, PIT_ROAD_SMOOTH_SIGMA_ROWS);
  const out = new Float64Array(H.length);
  fitLines(along, out, cols, 1, rows, cols, PIT_ROAD_SMOOTH_COLS, PIT_ROAD_SMOOTH_SIGMA_COLS);
  return out;
}

/**
 * For each of `lines` lines (starting `lineStride` apart in `src`) of `count` values `stride` apart: each value replaced
 * by the weighted least-squares line's value through it and its neighbours up to `radius` either side (Gaussian
 * weights, `sigma`), out to the first missing one or step (a change of slope of more than `PIT_ROAD_SMOOTH_STEP_M`). A
 * line keeps a straight slope as it is
 */
function fitLines(
  src: Float64Array,
  out: Float64Array,
  count: number,
  stride: number,
  lines: number,
  lineStride: number,
  radius: number,
  sigma: number
): void {
  const w = new Float64Array(radius + 1);
  for (let d = 0; d <= radius; d++) w[d] = Math.exp(-(d * d) / (2 * sigma * sigma));
  for (let l = 0; l < lines; l++) {
    const base = l * lineStride;
    for (let i = 0; i < count; i++) {
      const c = src[base + i * stride];
      if (!(c === c)) {
        out[base + i * stride] = NaN;
        continue;
      }
      let s0 = 1;
      let s1 = 0;
      let s2 = 0;
      let sy = c;
      let sty = 0;
      for (let dir = -1; dir <= 1; dir += 2) {
        let prev = c;
        let rise = NaN;
        for (let d = 1; d <= radius; d++) {
          const j = i + dir * d;
          if (j < 0 || j >= count) break;
          const v = src[base + j * stride];
          if (!(v === v)) break;
          // A step is a change of slope: on a steep ramp every neighbour is far over or under the last
          if (rise === rise ? Math.abs(v - prev - rise) > PIT_ROAD_SMOOTH_STEP_M : Math.abs(v - prev) > PIT_ROAD_SMOOTH_STEP_M + PIT_ROAD_SMOOTH_GRADE_M) break;
          rise = v - prev;
          const t = dir * d;
          s0 += w[d];
          s1 += w[d] * t;
          s2 += w[d] * t * t;
          sy += w[d] * v;
          sty += w[d] * t * v;
          prev = v;
        }
      }
      const det = s0 * s2 - s1 * s1;
      out[base + i * stride] = det > 1e-9 ? (s2 * sy - s1 * sty) / det : sy / s0;
    }
  }
}

/**
 * The pit road's edges where it hands over to the circuit's ground (`gap`: the lap, a kept surface, past its reach, or
 * the grid's own ends) take that ground's height (`groundY`, at the edge's own points), when within
 * `PIT_ROAD_ANCHOR_MAX_M`. The differences are spread smoothly (a Gaussian-weighted mean of the edge points' within
 * `PIT_ROAD_ANCHOR_SIGMA_M`) and faded out over `PIT_ROAD_ANCHOR_BLEND_M` (a smoothstep of the distance to the nearest
 * edge point), so the correction itself has no dimples or kinks for a wheel to feel. `Y` is changed in place
 */
function anchorPitRoad(Y: Float64Array, gap: Uint8Array, groundY: Float64Array, rows: number, cols: number): void {
  const GAP_LAID = 0;
  const GAP_END = 1;
  const handsOver = (k: number, j: number) => k < 0 || k >= rows || j < 0 || j >= cols || (gap[k * cols + j] !== GAP_LAID && gap[k * cols + j] !== GAP_END);
  const corr = new Float64Array(rows * cols).fill(NaN);
  let anchors = 0;
  for (let k = 0; k < rows; k++) {
    for (let j = 0; j < cols; j++) {
      const idx = k * cols + j;
      if (gap[idx] !== GAP_LAID || !Number.isFinite(Y[idx]) || !Number.isFinite(groundY[idx])) continue;
      if (!handsOver(k - 1, j) && !handsOver(k + 1, j) && !handsOver(k, j - 1) && !handsOver(k, j + 1)) continue;
      const c = groundY[idx] - Y[idx];
      if (Math.abs(c) > PIT_ROAD_ANCHOR_MAX_M) continue;
      corr[idx] = c;
      anchors++;
    }
  }
  if (!anchors) return;
  const rk = Math.ceil(PIT_ROAD_ANCHOR_BLEND_M / PIT_ROAD_ROW_M);
  const rj = Math.ceil(PIT_ROAD_ANCHOR_BLEND_M / PIT_ROAD_COL_M);
  const inv2s2 = 1 / (2 * PIT_ROAD_ANCHOR_SIGMA_M * PIT_ROAD_ANCHOR_SIGMA_M);
  const blend2 = PIT_ROAD_ANCHOR_BLEND_M * PIT_ROAD_ANCHOR_BLEND_M;
  // Each neighbour offset's squared distance and weight, once (NaN past the blend)
  const span = 2 * rj + 1;
  const offD2 = new Float64Array((2 * rk + 1) * span);
  const offW = new Float64Array((2 * rk + 1) * span);
  for (let dk = -rk; dk <= rk; dk++) {
    for (let dj = -rj; dj <= rj; dj++) {
      const d2 = (dk * PIT_ROAD_ROW_M) ** 2 + (dj * PIT_ROAD_COL_M) ** 2;
      offD2[(dk + rk) * span + dj + rj] = d2 > blend2 ? NaN : d2;
      offW[(dk + rk) * span + dj + rj] = Math.exp(-d2 * inv2s2);
    }
  }
  // Rows with an edge point within reach: the rest of the grid is left as it is
  const anchorRow = new Uint8Array(rows);
  for (let k = 0; k < rows; k++) for (let j = 0; j < cols && !anchorRow[k]; j++) if (corr[k * cols + j] === corr[k * cols + j]) anchorRow[k] = 1;
  const add = new Float64Array(rows * cols);
  for (let k = 0; k < rows; k++) {
    let any = false;
    for (let kk = Math.max(0, k - rk); kk <= Math.min(rows - 1, k + rk) && !any; kk++) any = anchorRow[kk] === 1;
    if (!any) continue;
    for (let j = 0; j < cols; j++) {
      const idx = k * cols + j;
      if (!Number.isFinite(Y[idx])) continue;
      let sw = 0;
      let swc = 0;
      let dmin2 = Infinity;
      for (let kk = Math.max(0, k - rk); kk <= Math.min(rows - 1, k + rk); kk++) {
        if (!anchorRow[kk]) continue;
        const ob = (kk - k + rk) * span + rj - j;
        for (let jj = Math.max(0, j - rj); jj <= Math.min(cols - 1, j + rj); jj++) {
          const c = corr[kk * cols + jj];
          if (!(c === c)) continue;
          const d2 = offD2[ob + jj];
          if (!(d2 === d2)) continue;
          const w = offW[ob + jj];
          sw += w;
          swc += w * c;
          if (d2 < dmin2) dmin2 = d2;
        }
      }
      if (!(sw > 0)) continue;
      const u = Math.min(1, Math.sqrt(dmin2) / PIT_ROAD_ANCHOR_BLEND_M);
      add[idx] = (swc / sw) * (1 - u * u * (3 - 2 * u));
    }
  }
  for (let i = 0; i < Y.length; i++) if (add[i] !== 0) Y[i] += add[i];
}

/**
 * A converted wall stands on the pit road when the pit road lies these far either side of it at one height (m): a wall
 * closing a hole in the pit road has none past it
 */
const PIT_WALL_SIDE_M = [0.6, 1.5];
const PIT_WALL_LEVEL_M = 0.15;
/** ... and it is drawn when the drawn model has an upright face this close to it, 0.15-2.5 m over the road (m) */
const PIT_WALL_DRAWN_M = 0.3;

/**
 * The converted physics' walls (`Track_Collider_Wall_*`) standing on the pit road with nothing drawn along them: walls
 * across or along the drawn pit road that no one can see (Oschersleben's 5-6 m off its lane on either side of its pit
 * exit line, over the drawn asphalt). The pit road (`roadGround`, its pit lane and verge layers, not the margin by the
 * lap) lies on both sides of such a wall at one height (`PIT_WALL_SIDE_M`, `PIT_WALL_LEVEL_M`), the wall reaches from
 * under a car to over it, and the drawn model has no upright face within `PIT_WALL_DRAWN_M` of it. A filter for `TrackWallQuery`'s
 * converted segments, or undefined when there are none
 */
function invisiblePitWalls(
  root: THREE.Object3D,
  own: TrackWallQuery,
  roadGround: TrackColliderQuery,
  pitLane: PitGroundLane
): ((ax: number, az: number, bx: number, bz: number) => boolean) | undefined {
  const segs = own.segments;
  const hit = createGroundHit();
  const other = createGroundHit();
  const onRoad = (h: typeof hit) => h.source === 'Track_Surface_Pitlane_Road' || h.source === 'Track_Surface_Pitlane_Verge';
  const { cum, leaveM, rejoinM } = pitLane;
  const total = cum[pitLane.px.length - 1];
  const frame = laneFrame(pitLane, Math.max(0, leaveM - 25), Math.min(total, rejoinM + 25), 2);
  const buf = new Int32Array(4096);
  const seen = new Set<number>();
  const cand: number[] = [];
  const candY: number[] = [];
  for (let k = 0; k < frame.count; k++) {
    const n = own.near(frame.cx[k], frame.cz[k], PIT_ROAD_EDGE_M + 6, buf);
    for (let q = 0; q < n; q++) {
      const i = buf[q];
      if (seen.has(i)) continue;
      seen.add(i);
      const o = i * WALL_SEGMENT_STRIDE;
      const ax = segs[o];
      const az = segs[o + 1];
      const bx = segs[o + 2];
      const bz = segs[o + 3];
      const len = Math.hypot(bx - ax, bz - az);
      if (!(len > 1e-3)) continue;
      const nx = -(bz - az) / len;
      const nz = (bx - ax) / len;
      let standing = 0;
      let y = 0;
      for (const t of [0.15, 0.5, 0.85]) {
        const mx = ax + (bx - ax) * t;
        const mz = az + (bz - az) * t;
        const top = segs[o + 5];
        let both = true;
        for (const d of PIT_WALL_SIDE_M) {
          both =
            roadGround.query(mx + nx * d, mz + nz * d, top, hit) &&
            roadGround.query(mx - nx * d, mz - nz * d, top, other) &&
            onRoad(hit) &&
            onRoad(other) &&
            Math.abs(hit.height - other.height) <= PIT_WALL_LEVEL_M;
          if (!both) break;
        }
        if (!both) continue;
        if (segs[o + 4] > hit.height + 0.2 || segs[o + 5] < hit.height + 1) continue;
        standing++;
        y = hit.height;
      }
      if (standing < 2) continue;
      cand.push(i);
      candY.push(y);
    }
  }
  if (!cand.length) return undefined;
  // The drawn model's upright faces near the candidates
  const drawnNear = new Uint8Array(cand.length);
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const i of cand) {
    const o = i * WALL_SEGMENT_STRIDE;
    x0 = Math.min(x0, segs[o], segs[o + 2]);
    x1 = Math.max(x1, segs[o], segs[o + 2]);
    z0 = Math.min(z0, segs[o + 1], segs[o + 3]);
    z1 = Math.max(z1, segs[o + 1], segs[o + 3]);
  }
  x0 -= 1;
  x1 += 1;
  z0 -= 1;
  z1 += 1;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const box = new THREE.Box3();
  const r2 = PIT_WALL_DRAWN_M * PIT_WALL_DRAWN_M;
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if (obj.name !== 'Track_Model') return;
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      const geom = mesh.geometry as THREE.BufferGeometry;
      const pos = geom.getAttribute('position');
      if (!pos) return;
      if (!geom.boundingBox) geom.computeBoundingBox();
      box.copy(geom.boundingBox!).applyMatrix4(mesh.matrixWorld);
      if (box.max.x < x0 || box.min.x > x1 || box.max.z < z0 || box.min.z > z1) return;
      // Only a mesh reaching one of the walls (most of a circuit's scenery is nowhere near them)
      let reaches = false;
      for (let k = 0; k < cand.length && !reaches; k++) {
        const o2 = cand[k] * WALL_SEGMENT_STRIDE;
        reaches =
          box.max.x >= Math.min(segs[o2], segs[o2 + 2]) - PIT_WALL_DRAWN_M &&
          box.min.x <= Math.max(segs[o2], segs[o2 + 2]) + PIT_WALL_DRAWN_M &&
          box.max.z >= Math.min(segs[o2 + 1], segs[o2 + 3]) - PIT_WALL_DRAWN_M &&
          box.min.z <= Math.max(segs[o2 + 1], segs[o2 + 3]) + PIT_WALL_DRAWN_M;
      }
      if (!reaches) return;
      const idx = geom.getIndex();
      const n = idx ? idx.count : pos.count;
      for (let t = 0; t + 2 < n; t += 3) {
        a.fromBufferAttribute(pos, idx ? idx.getX(t) : t).applyMatrix4(mesh.matrixWorld);
        b.fromBufferAttribute(pos, idx ? idx.getX(t + 1) : t + 1).applyMatrix4(mesh.matrixWorld);
        c.fromBufferAttribute(pos, idx ? idx.getX(t + 2) : t + 2).applyMatrix4(mesh.matrixWorld);
        const px = (a.x + b.x + c.x) / 3;
        const pz = (a.z + b.z + c.z) / 3;
        if (px < x0 || px > x1 || pz < z0 || pz > z1) continue;
        const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
        const len = Math.hypot((b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y), ny, (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
        if (!(len > 1e-9) || Math.abs(ny) > 0.7 * len) continue;
        const py = (a.y + b.y + c.y) / 3;
        for (let k = 0; k < cand.length; k++) {
          if (drawnNear[k]) continue;
          if (py < candY[k] + 0.15 || py > candY[k] + 2.5) continue;
          const o2 = cand[k] * WALL_SEGMENT_STRIDE;
          const ax = segs[o2];
          const az = segs[o2 + 1];
          const dx = segs[o2 + 2] - ax;
          const dz = segs[o2 + 3] - az;
          const l2 = dx * dx + dz * dz;
          const u = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
          if ((ax + u * dx - px) ** 2 + (az + u * dz - pz) ** 2 <= r2) drawnNear[k] = 1;
        }
      }
    });
  });
  const key = (ax: number, az: number, bx: number, bz: number) => `${Math.round(ax * 50)},${Math.round(az * 50)},${Math.round(bx * 50)},${Math.round(bz * 50)}`;
  const drop = new Set<string>();
  for (let k = 0; k < cand.length; k++) {
    if (drawnNear[k]) continue;
    const o = cand[k] * WALL_SEGMENT_STRIDE;
    drop.add(key(segs[o], segs[o + 1], segs[o + 2], segs[o + 3]));
  }
  if (!drop.size) return undefined;
  return (ax, az, bx, bz) => drop.has(key(ax, az, bx, bz));
}

/**
 * The active circuit's ground and barrier colliders for its loaded track root, built once and shared by the scene,
 * every car model and the AI field
 */
export function trackColliders(root: THREE.Object3D): TrackColliders {
  let colliders = cache.get(root);
  if (!colliders) {
    const mesh = getActiveTrackMetadata().mesh;
    const conformSurfaces = mesh?.conformSurfaces === true;
    const track = getActiveTrackData(1200);
    // A GLB without a road collider (none of the shipped circuits) leaves the cars on the track samples' ground
    let ground = root.getObjectByName('Track_Collider_Road')
      ? TrackColliderQuery.fromTrackRoot(root, getActiveSurfaceTable(), {
          conformSurfaces,
          scanRunoff: mesh?.scanRunoff === true,
          // Where the circuit's drawn surfaces say what its physics got wrong (drawn-surfaces.ts)
          prepare: (r) => applyDrawnSurfaceRules(r, track, mesh?.roadMaterials, undefined, getActiveSurfaceTable()),
        })
      : null;
    const buildWalls = (edges: THREE.Mesh | null, unseen?: (ax: number, az: number, bx: number, bz: number) => boolean) => {
      if (edges) root.add(edges);
      const lane = pitLaneWallExcluder(track.pitLane);
      const exclude = unseen && lane ? (ax: number, az: number, bx: number, bz: number) => lane(ax, az, bx, bz) || unseen(ax, az, bx, bz) : lane;
      const built = TrackWallQuery.fromTrackRoot(root, mesh?.barrierMeshes, roadFacing, exclude, mesh?.barrierAreas);
      if (edges) root.remove(edges);
      return built;
    };
    let walls: TrackWallQuery;
    if (ground && track.pitLane) {
      // The pit road knows the circuit's walls, to lie near the lap only behind one; the pit ground's edges know the pit
      // road, so none stands where the drawn road runs on past the circuit's own ground
      const own = buildWalls(null);
      const road = buildPitRoad(root, ground, track.pitLane, track, own);
      const roadGround = road.length ? new TrackColliderQuery(road.map((object) => ({ object })), getActiveSurfaceTable()) : null;
      const { bridge, edges } = buildPitLaneGround(ground, track.pitLane, track, roadGround);
      // The converted walls no one can see standing on the pit road are left out
      const unseen = roadGround ? invisiblePitWalls(root, own, roadGround, track.pitLane) : undefined;
      walls = edges || unseen ? buildWalls(edges, unseen) : own;
      const added = [bridge, ...road].filter((m): m is THREE.Mesh => m !== null);
      if (added.length) {
        root.add(...added);
        ground = TrackColliderQuery.fromTrackRoot(root, getActiveSurfaceTable(), {
          // Already conformed and prepared above; rebuild spatial grid with the pit lane's bridge and road included
          conformSurfaces,
          skipConformPass: true,
        });
        root.remove(...added);
      }
    } else {
      walls = buildWalls(null);
    }
    colliders = { ground, walls, conformSurfaces };
    cache.set(root, colliders);
  }
  return colliders;
}

/** A circuit's colliders as plain data, to hand to another thread (`trackRootFromColliderData` rebuilds them there) */
export interface TrackColliderData {
  ground: TrackColliderBuffers | null;
  walls: TrackWallBuffers;
  conformSurfaces: boolean;
}

export function trackColliderData(root: THREE.Object3D): TrackColliderData {
  const { ground, walls, conformSurfaces } = trackColliders(root);
  return { ground: ground ? ground.toBuffers() : null, walls: walls.toBuffers(), conformSurfaces };
}

/**
 * A stand-in for the track's mesh where there is none (the simulation worker): cars attach to it as they do to the
 * loaded track root, and drive on the colliders rebuilt from `data`
 */
export function trackRootFromColliderData(data: TrackColliderData): THREE.Object3D {
  const root = new THREE.Object3D();
  cache.set(root, {
    ground: data.ground ? TrackColliderQuery.fromBuffers(data.ground) : null,
    walls: TrackWallQuery.fromBuffers(data.walls),
    conformSurfaces: data.conformSurfaces,
  });
  return root;
}
