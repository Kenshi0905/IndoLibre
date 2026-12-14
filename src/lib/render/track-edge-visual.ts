/**
 * The track-edge lines: a thin glowing line along each edge of the road, close ahead of the car, white or in the racing
 * line's braking colour there (an option of the racing line, racing-line-style.ts; off by default).
 *
 * On the road's own edge, the samples' width (the edge race control's layout test measures from), a little inside it:
 * they sit on the asphalt, never on a kerb (no fighting its paint), and show where the road ends rather than where the
 * track limits are (kerbs count as track). Broken where the pit lane's road meets the lap, so the line never crosses the
 * pit entry or exit. Seated on the driving surface like the racing line once the circuit's colliders are in.
 *
 * An unlit additive `MeshBasicMaterial` on the driving-aid layer: the same on WebGL and WebGPU, in both of a headset's
 * eyes, never in the mirrors or the cars' reflections. Built once (again once the ground is in); a frame rewrites the
 * colours of the stretch it draws and nothing else, and allocates nothing. Hidden, it costs nothing.
 */
import * as THREE from "three";
import { inDeadZone, type BuiltTrackData } from "@/lib/track-data";
import type { BrakingGuide } from "@/lib/sim/speed-profile";
import { evaluateDynamicBrakingUrgency } from "@/lib/sim/track-occupancy";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import type { PitLaneModel } from "@/lib/sim/pit/pit-lane";
import type { TrackSamplePoint } from "@/types/f1";
import { OVERLAY_LAYER } from "./layers";
import {
  WARNING_THRESHOLDS,
  edgeWindow,
  lengthFade,
  urgencyColour,
  type EdgeLineColour,
  type RacingLineLength,
  type RacingLineWarning,
  type Rgba,
} from "./racing-line-style";

/** Inside the road's edge (m) */
export const EDGE_INSET_M = 0.32;
/** The bright core's and the glow's half widths (m) and alphas */
const EDGE_CORE_HALF_M = 0.045;
const EDGE_GLOW_HALF_M = 0.24;
const EDGE_CORE_ALPHA = 0.95;
const EDGE_GLOW_ALPHA = 0.2;
/** Over the driving surface (m); along the sample's normal before the ground is in */
const EDGE_SEAT_LIFT_M = 0.04;
const UNSEATED_LIFT_M = 0.048;
/** The edge line is broken where the pit lane's centreline comes this close to it (m): its road meets the lap there */
export const PIT_GAP_M = 5.5;
/** ... on the lane's own road, from where it leaves the lap and this far along it, and as far back from where it rejoins (m) */
export const PIT_JOIN_M = 150;
/** Per slot: left core, left glow, right core, right glow, four vertices each, two triangles each */
const EDGE_VERTS = 16;
const EDGE_INDICES = 24;

export interface TrackEdgeStyle {
  /** The racing line's length: the edges never reach further */
  length: RacingLineLength;
  /** The racing line's warning timing, for the braking colour */
  warning: RacingLineWarning;
  colour: EdgeLineColour;
}

export interface TrackEdgeFrame {
  carS: number;
  carSpeedMs: number;
  /** The braking guide the racing line is coloured by (the braking colour follows it) */
  guide: BrakingGuide | null;
}

export interface TrackEdgeVisual {
  /** Shown while `update` is called with `shown` */
  readonly mesh: THREE.Mesh;
  seat(ground: GroundQuery): void;
  setStyle(style: Partial<TrackEdgeStyle>): void;
  /** `shown`: their setting, the phase, out of the pit lane or with the pit guide on */
  update(frame: TrackEdgeFrame, shown: boolean): void;
  /** What the last frame drew and recoloured (samples) and how many urgencies it worked out */
  readonly stats: { drawn: number; coloured: number; urgencyEvals: number };
  /** Which samples each side's line is drawn at (1) or broken (0), for the verify script */
  readonly drawnAt: readonly [Uint8Array, Uint8Array];
  dispose(): void;
}

/** The point `across` m across the edge line on `side` (-1 left, 1 right) at a sample, before seating */
export function edgeLineOffsetM(sample: TrackSamplePoint, side: -1 | 1, across = 0): number {
  return side * (sample.width / 2 - EDGE_INSET_M) + across;
}

export function createTrackEdgeVisual(track: BuiltTrackData): TrackEdgeVisual {
  const samples = track.samples;
  const n = samples.length;
  const L = track.totalLengthM;
  const stepM = L / n;
  const p2p = track.pointToPoint;
  let ground: GroundQuery | null = null;
  const hit = createGroundHit();
  let style: TrackEdgeStyle = { length: "lap", warning: "normal", colour: "white" };

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(n * EDGE_VERTS * 3), 3);
  const color = new THREE.BufferAttribute(new Float32Array(n * EDGE_VERTS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", position);
  geometry.setAttribute("color", color);
  {
    // The lap twice, so a stretch across its end is one contiguous draw range
    const idx = new Uint32Array(2 * n * EDGE_INDICES);
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < n; i++) {
        for (let q = 0; q < 4; q++) {
          const v = i * EDGE_VERTS + q * 4;
          idx.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], (c * n + i) * EDGE_INDICES + q * 6);
        }
      }
    }
    geometry.setIndex(new THREE.BufferAttribute(idx, 1));
    geometry.setDrawRange(0, 0);
  }
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "track-edge-lines";
  mesh.renderOrder = 2;
  // A driving aid, not part of the world: only the view camera sees it, not the reflection probe or the mirrors
  mesh.layers.set(OVERLAY_LAYER);
  mesh.visible = false;

  const drawnAt: [Uint8Array, Uint8Array] = [new Uint8Array(n).fill(1), new Uint8Array(n).fill(1)];
  let built = false;

  const edgePoint = (sp: TrackSamplePoint, side: -1 | 1, across: number, out: Float32Array, o: number) => {
    const off = edgeLineOffsetM(sp, side, across);
    const x = sp.position.x + sp.binormal.x * off + sp.normal.x * UNSEATED_LIFT_M;
    const y = sp.position.y + sp.binormal.y * off + sp.normal.y * UNSEATED_LIFT_M;
    const z = sp.position.z + sp.binormal.z * off + sp.normal.z * UNSEATED_LIFT_M;
    out[o] = x;
    out[o + 1] = ground && ground.query(x, z, y + 1.5, hit) ? hit.height + EDGE_SEAT_LIFT_M : y;
    out[o + 2] = z;
  };

  const build = () => {
    const arr = position.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const s0 = samples[i];
      const s1 = samples[(i + 1) % n];
      const o = i * EDGE_VERTS * 3;
      // A point-to-point course's dead stretch has no road: no line (every corner at one point)
      if (p2p && inDeadZone(p2p, s0.s)) {
        for (let k = 0; k < EDGE_VERTS; k++) {
          arr[o + 3 * k] = s0.position.x;
          arr[o + 3 * k + 1] = s0.position.y;
          arr[o + 3 * k + 2] = s0.position.z;
        }
        continue;
      }
      let q = 0;
      for (const side of [-1, 1] as const) {
        for (const half of [EDGE_CORE_HALF_M, EDGE_GLOW_HALF_M]) {
          edgePoint(s0, side, -half, arr, o + q);
          edgePoint(s0, side, half, arr, o + q + 3);
          edgePoint(s1, side, -half, arr, o + q + 6);
          edgePoint(s1, side, half, arr, o + q + 9);
          q += 12;
        }
      }
    }
    position.needsUpdate = true;
    geometry.computeBoundingSphere();
    // Broken where the pit lane's road meets the lap: its centreline within `PIT_GAP_M` of the edge line, on the
    // stretches where it leaves the lap and rejoins it (its path runs on the road before and after; alongside the pit
    // straight the line stays, between the lap and the lane)
    let lane: PitLaneModel | null = null;
    try {
      lane = track.pitLane ?? null;
    } catch {
      lane = null;
    }
    drawnAt[0].fill(1);
    drawnAt[1].fill(1);
    if (lane) {
      const lx = lane.px;
      const lz = lane.pz;
      const joins = (k: number) => {
        const m = lane!.cum[k];
        return (m >= lane!.leaveM && m <= lane!.leaveM + PIT_JOIN_M) || (m <= lane!.rejoinM && m >= lane!.rejoinM - PIT_JOIN_M);
      };
      const gap2 = PIT_GAP_M * PIT_GAP_M;
      // The joins' box, grown by the gap: most of the lap is nowhere near them
      let x0 = Infinity;
      let x1 = -Infinity;
      let z0 = Infinity;
      let z1 = -Infinity;
      for (let k = 0; k < lx.length; k++) {
        if (!joins(k)) continue;
        x0 = Math.min(x0, lx[k] - PIT_GAP_M);
        x1 = Math.max(x1, lx[k] + PIT_GAP_M);
        z0 = Math.min(z0, lz[k] - PIT_GAP_M);
        z1 = Math.max(z1, lz[k] + PIT_GAP_M);
      }
      for (let i = 0; i < n; i++) {
        const sp = samples[i];
        for (const side of [-1, 1] as const) {
          const off = edgeLineOffsetM(sp, side);
          const ex = sp.position.x + sp.binormal.x * off;
          const ez = sp.position.z + sp.binormal.z * off;
          if (ex < x0 || ex > x1 || ez < z0 || ez > z1) continue;
          for (let k = 0; k < lx.length; k++) {
            if (!joins(k)) continue;
            const dx = lx[k] - ex;
            const dz = lz[k] - ez;
            if (dx * dx + dz * dz < gap2) {
              const at = drawnAt[side < 0 ? 0 : 1];
              at[i] = 0;
              at[(i - 1 + n) % n] = 0;
              break;
            }
          }
        }
      }
    }
    built = true;
  };

  const stats = { drawn: 0, coloured: 0, urgencyEvals: 0 };
  const rgba: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  const sampleIndexAt = (s: number) => Math.floor((((s % L) + L) % L) / stepM) % n;

  const update = (frame: TrackEdgeFrame) => {
    if (!built) build();
    const win = edgeWindow(style.length, n, L);
    const carIdx = sampleIndexAt(frame.carS);
    const start = (carIdx - win.behind + n) % n;
    const count = Math.min(n, win.behind + win.ahead + 1);
    const braking = style.colour === "braking";
    const th = WARNING_THRESHOLDS[style.warning];
    const arr = color.array as Float32Array;
    stats.urgencyEvals = 0;
    for (let k = 0; k < count; k++) {
      const idx = (start + k) % n;
      let r = 1;
      let g = 1;
      let b = 1;
      if (braking) {
        const u =
          k - win.behind >= -2
            ? evaluateDynamicBrakingUrgency(track, frame.carS, frame.carSpeedMs, samples[idx].s, frame.guide, th.leadS)
            : frame.guide
              ? frame.guide.brakingZone[idx]
              : samples[idx].brakingZone;
        if (k - win.behind >= -2) stats.urgencyEvals++;
        urgencyColour(u, "braking", th, rgba);
        r = rgba.r;
        g = rgba.g;
        b = rgba.b;
      }
      const fade = lengthFade(k - win.behind, win.ahead);
      for (let side = 0; side < 2; side++) {
        const on = drawnAt[side][idx] * fade;
        for (let layer = 0; layer < 2; layer++) {
          // Additive: the colour carries the alpha
          const a = on * (layer === 0 ? EDGE_CORE_ALPHA : EDGE_GLOW_ALPHA);
          const o = (idx * EDGE_VERTS + (side * 2 + layer) * 4) * 4;
          for (let v = 0; v < 4; v++) {
            arr[o + 4 * v] = r * a;
            arr[o + 4 * v + 1] = g * a;
            arr[o + 4 * v + 2] = b * a;
            arr[o + 4 * v + 3] = a;
          }
        }
      }
    }
    color.clearUpdateRanges();
    if (count < n) {
      const floats = EDGE_VERTS * 4;
      if (start + count <= n) color.addUpdateRange(start * floats, count * floats);
      else {
        const tail = n - start;
        color.addUpdateRange(start * floats, tail * floats);
        color.addUpdateRange(0, (count - tail) * floats);
      }
    }
    color.needsUpdate = true;
    geometry.setDrawRange(start * EDGE_INDICES, count * EDGE_INDICES);
    stats.drawn = count;
    stats.coloured = count;
  };

  return {
    mesh,
    stats,
    drawnAt,
    seat(g) {
      ground = g;
      if (built) build();
    },
    setStyle(next) {
      style = { ...style, ...next };
    },
    update(frame, shown) {
      mesh.visible = shown;
      if (shown) update(frame);
      else {
        stats.drawn = 0;
        stats.coloured = 0;
        stats.urgencyEvals = 0;
      }
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      mesh.removeFromParent();
    },
  };
}
