/**
 * The racing line drawn on the road: one mark per track sample along the car's own racing line (the line the AI drives and the braking
 * guide is solved on), seated on the driving surface, coloured by braking: the live urgency close ahead of the car
 * (`evaluateDynamicBrakingUrgency` against the guide's braking envelope), the guide's static braking zones further on.
 * As the player sets it (racing-line-style.ts): the whole line or the braking zones only, the whole lap or a length
 * ahead, dashes, chevrons or a ribbon, green / amber / red or one colour, its opacity and how early the warning comes.
 * The defaults draw it exactly as it always was.
 *
 * An unlit `MeshBasicMaterial` on the driving-aid layer: the same on WebGL and WebGPU, in both of a headset's eyes, never
 * in the mirrors or the cars' reflections. Nothing is allocated per frame: each shape's geometry is built once (and
 * again only for another racing line or once the ground is in), a frame rewrites the colours of what it draws, and a
 * shorter length draws (and colours) fewer samples. Hidden, it costs nothing.
 */
import * as THREE from "three";
import { inDeadZone, type BuiltTrackData } from "@/lib/track-data";
import { aiLineOffsetM, type BrakingGuide } from "@/lib/sim/speed-profile";
import { evaluateDynamicBrakingUrgency } from "@/lib/sim/track-occupancy";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import type { RacingLineId } from "@/types/f1";
import { OVERLAY_LAYER } from "./layers";
import {
  DEFAULT_RACING_LINE_STYLE,
  WARNING_THRESHOLDS,
  lengthFade,
  lineWindow,
  urgencyColour,
  zoneColour,
  zonesOnlyAlpha,
  ZONES_LEAD_IN_M,
  type RacingLineShape,
  type RacingLineStyle,
  type Rgba,
} from "./racing-line-style";

/** Height of a mark over the driving surface: clear of its ripple, low enough to read as paint */
export const LINE_SEAT_LIFT_M = 0.035;
/** Unseated (no ground yet): along the sample's normal */
const UNSEATED_LIFT_M = 0.048;
/** Dashes: half width (m) and the share of each sample step drawn */
const DASH_HALF_W = 0.44;
const DASH_SHARE = 0.72;
/** Ribbon: half width (m), the whole step */
const RIBBON_HALF_W = 0.3;
/** Chevrons: the arms' spread either side (m), how far ahead the tip is and the arms' thickness along the line (m) */
const CHEVRON_SPREAD_M = 0.62;
const CHEVRON_TIP_M = 1.5;
const CHEVRON_THICK_M = 0.55;

const SHAPES: Record<RacingLineShape, { verts: number; tris: number }> = {
  dashes: { verts: 4, tris: 2 },
  ribbon: { verts: 4, tris: 2 },
  chevrons: { verts: 8, tris: 4 },
};

export interface RacingLineFrame {
  carS: number;
  carSpeedMs: number;
  /** The car's braking guide to colour by (the live one while it follows grip); null: the circuit's own zones */
  guide: BrakingGuide | null;
}

export interface RacingLineVisual {
  /** The racing line: its visibility is the caller's (the setting, a room's rule, the phase) */
  readonly mesh: THREE.Mesh;
  /** Sits the marks on the real driving surface, once the circuit's colliders are in */
  seat(ground: GroundQuery): void;
  setStyle(style: Partial<RacingLineStyle>): void;
  update(frame: RacingLineFrame): void;
  /** What the last frame drew and recoloured (samples), for the verify script and the cost check */
  readonly stats: { drawn: number; coloured: number; urgencyEvals: number };
  dispose(): void;
}

interface ShapeGeometry {
  geometry: THREE.BufferGeometry;
  position: THREE.BufferAttribute;
  color: THREE.BufferAttribute;
  /** The racing line and the ground it was built for */
  line: RacingLineId;
  seated: boolean;
}

export function createRacingLineVisual(track: BuiltTrackData): RacingLineVisual {
  const samples = track.samples;
  const n = samples.length;
  const L = track.totalLengthM;
  const stepM = L / n;
  const p2p = track.pointToPoint;
  let ground: GroundQuery | null = null;
  const hit = createGroundHit();

  let style: RacingLineStyle = { ...DEFAULT_RACING_LINE_STYLE };
  let drawnLine: RacingLineId = "f1";

  // ---- Shapes

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: style.opacity,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  const seatY = (x: number, y: number, z: number) =>
    ground && ground.query(x, z, y + 1.5, hit) ? hit.height + LINE_SEAT_LIFT_M : y;

  const pa = new THREE.Vector3();
  const pb = new THREE.Vector3();
  const na = new THREE.Vector3();
  const nb = new THREE.Vector3();
  const ba = new THREE.Vector3();
  const bb = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  /** A point `f` of the way from sample i's line point to the next's, `x` m across (along the lerped binormal), lifted */
  const along = (f: number, x: number, out: Float32Array, o: number) => {
    tmp.copy(pa).lerp(pb, f);
    const nx = na.x + (nb.x - na.x) * f;
    const ny = na.y + (nb.y - na.y) * f;
    const nz = na.z + (nb.z - na.z) * f;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const bx = ba.x + (bb.x - ba.x) * f;
    const by = ba.y + (bb.y - ba.y) * f;
    const bz = ba.z + (bb.z - ba.z) * f;
    const bl = Math.hypot(bx, by, bz) || 1;
    const x0 = tmp.x + (nx / nl) * UNSEATED_LIFT_M + (bx / bl) * x;
    const y0 = tmp.y + (ny / nl) * UNSEATED_LIFT_M + (by / bl) * x;
    const z0 = tmp.z + (nz / nl) * UNSEATED_LIFT_M + (bz / bl) * x;
    out[o] = x0;
    out[o + 1] = seatY(x0, y0, z0);
    out[o + 2] = z0;
  };

  /** Slot i's vertices for `shape` on `line` into `out` at `o` (floats) */
  const slotVerts = (i: number, shape: RacingLineShape, line: RacingLineId, out: Float32Array, o: number) => {
    const s0 = samples[i];
    const s1 = samples[(i + 1) % n];
    const verts = SHAPES[shape].verts;
    // A point-to-point course's dead stretch has no road: no mark (every corner at one point)
    if (p2p && inDeadZone(p2p, s0.s)) {
      for (let k = 0; k < verts; k++) {
        out[o + 3 * k] = s0.position.x;
        out[o + 3 * k + 1] = s0.position.y;
        out[o + 3 * k + 2] = s0.position.z;
      }
      return;
    }
    pa.copy(s0.position).addScaledVector(s0.binormal, aiLineOffsetM(s0, line));
    pb.copy(s1.position).addScaledVector(s1.binormal, aiLineOffsetM(s1, line));
    na.copy(s0.normal);
    nb.copy(s1.normal);
    ba.copy(s0.binormal);
    bb.copy(s1.binormal);
    if (shape === "dashes") {
      along(0, -DASH_HALF_W, out, o);
      along(0, DASH_HALF_W, out, o + 3);
      along(DASH_SHARE, -DASH_HALF_W, out, o + 6);
      along(DASH_SHARE, DASH_HALF_W, out, o + 9);
    } else if (shape === "ribbon") {
      along(0, -RIBBON_HALF_W, out, o);
      along(0, RIBBON_HALF_W, out, o + 3);
      along(1, -RIBBON_HALF_W, out, o + 6);
      along(1, RIBBON_HALF_W, out, o + 9);
    } else {
      const len = Math.max(0.5, pa.distanceTo(pb));
      const th = Math.min(0.45, CHEVRON_THICK_M / len);
      const tip = Math.min(0.5, CHEVRON_TIP_M / len);
      // Two arms from the back corners to the tip ahead on the line, each a band `th` thick along it
      along(0, -CHEVRON_SPREAD_M, out, o);
      along(th, -CHEVRON_SPREAD_M, out, o + 3);
      along(tip, 0, out, o + 6);
      along(tip + th, 0, out, o + 9);
      along(0, CHEVRON_SPREAD_M, out, o + 12);
      along(th, CHEVRON_SPREAD_M, out, o + 15);
      along(tip, 0, out, o + 18);
      along(tip + th, 0, out, o + 21);
    }
  };

  /** Two copies of each slot's triangles, so a window across the lap's end is one contiguous draw range */
  const indicesFor = (shape: RacingLineShape) => {
    const { verts, tris } = SHAPES[shape];
    const per = tris * 3;
    const idx = new Uint32Array(2 * n * per);
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < n; i++) {
        const o = (c * n + i) * per;
        const b = i * verts;
        for (let q = 0; q < tris / 2; q++) {
          const v = b + q * 4;
          idx.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], o + q * 6);
        }
      }
    }
    return idx;
  };

  const shapes = new Map<RacingLineShape, ShapeGeometry>();
  const buildPositions = (g: ShapeGeometry, shape: RacingLineShape) => {
    const arr = g.position.array as Float32Array;
    const stride = SHAPES[shape].verts * 3;
    for (let i = 0; i < n; i++) slotVerts(i, shape, drawnLine, arr, i * stride);
    g.position.needsUpdate = true;
    g.geometry.computeBoundingSphere();
    g.line = drawnLine;
    g.seated = ground !== null;
  };
  const shapeGeometry = (shape: RacingLineShape): ShapeGeometry => {
    let g = shapes.get(shape);
    if (!g) {
      const verts = SHAPES[shape].verts * n;
      const geometry = new THREE.BufferGeometry();
      const position = new THREE.BufferAttribute(new Float32Array(verts * 3), 3);
      const color = new THREE.BufferAttribute(new Float32Array(verts * 4).fill(1), 4).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute("position", position);
      geometry.setAttribute("color", color);
      geometry.setIndex(new THREE.BufferAttribute(indicesFor(shape), 1));
      // The index holds the lap twice (for a window across its end): the lap once
      geometry.setDrawRange(0, n * SHAPES[shape].tris * 3);
      g = { geometry, position, color, line: drawnLine, seated: false };
      shapes.set(shape, g);
      buildPositions(g, shape);
    } else if (g.line !== drawnLine || g.seated !== (ground !== null)) {
      buildPositions(g, shape);
    }
    return g;
  };

  let active = shapeGeometry(style.shape);
  const mesh = new THREE.Mesh(active.geometry, material);
  mesh.name = "racing-line";
  mesh.renderOrder = 2;
  // A driving aid, not part of the world: only the view camera sees it, not the reflection probe or the mirrors
  mesh.layers.set(OVERLAY_LAYER);

  // ---- Colours

  /** Doubles: the colours come from the urgency exactly as they always did */
  const urgency = new Float64Array(n);
  const alpha = new Float32Array(n);
  const staticLevel = new Float32Array(n);
  /** How far each sample is from the next static braking zone ahead (m; 0 in one): the zones-only lead-in */
  const staticDist = new Float32Array(n);
  const rgba: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  const stats = { drawn: n, coloured: 0, urgencyEvals: 0 };

  let lineGuide: BrakingGuide | null = null;
  let lineRevision: number | undefined;
  /** Set while hidden, or by a new style: the first frame shown repaints every mark */
  let repaint = true;

  const writeSlot = (attr: THREE.BufferAttribute, i: number, verts: number, r: number, g: number, b: number, a: number) => {
    const arr = attr.array as Float32Array;
    const o = i * verts * 4;
    for (let k = 0; k < verts; k++) {
      arr[o + 4 * k] = r;
      arr[o + 4 * k + 1] = g;
      arr[o + 4 * k + 2] = b;
      arr[o + 4 * k + 3] = a;
    }
  };

  const levelAt = (i: number) => (lineGuide ? lineGuide.brakingZone[i] : samples[i].brakingZone);

  /** Every mark from the static zones (the colours beyond the live window), and the zones-only lead-ins */
  const fullRepaint = () => {
    const verts = SHAPES[style.shape].verts;
    const zonesOnly = style.shows === "zones";
    for (let i = 0; i < n; i++) staticLevel[i] = levelAt(i);
    // Distance to the next static zone: walk back from one round the lap (twice, to settle the wrap)
    let dist = Infinity;
    for (let step = 0; step < 2 * n; step++) {
      const i = (2 * n - 1 - step) % n;
      if (staticLevel[i] >= 0.5) dist = 0;
      else dist += stepM;
      staticDist[i] = dist;
    }
    for (let i = 0; i < n; i++) {
      zoneColour(staticLevel[i], style.colour, rgba);
      let a = 1;
      if (zonesOnly) {
        const d = staticDist[i];
        a = d === 0 ? 1 : d <= ZONES_LEAD_IN_M ? 1 - d / (ZONES_LEAD_IN_M + stepM) : 0;
      }
      writeSlot(active.color, i, verts, rgba.r, rgba.g, rgba.b, a);
    }
    active.color.clearUpdateRanges();
    active.color.needsUpdate = true;
  };

  /** How far ahead the whole lap is recoloured live (samples): the most any length is */
  const lapLiveAhead = lineWindow("lap", n, L).ahead;
  const sampleIndexAt = (s: number) => Math.floor((((s % L) + L) % L) / stepM) % n;

  /**
   * Urgency of `count` samples from `start` into `urgency[0..count)`: the live one from just behind the car to `liveAhead`
   * samples ahead of it, the static zones elsewhere
   */
  const fillUrgency = (frame: RacingLineFrame, start: number, count: number, carOffset: number, liveAhead: number) => {
    const th = WARNING_THRESHOLDS[style.warning];
    for (let k = 0; k < count; k++) {
      const idx = (start + k) % n;
      const offset = k - carOffset;
      if (offset >= -2 && offset <= liveAhead) {
        urgency[k] = evaluateDynamicBrakingUrgency(track, frame.carS, frame.carSpeedMs, samples[idx].s, frame.guide, th.leadS);
        stats.urgencyEvals++;
      } else urgency[k] = levelAt(idx);
    }
  };

  const addRange = (attr: THREE.BufferAttribute, start: number, count: number, floatsPerSlot: number) => {
    attr.clearUpdateRanges();
    if (count >= n) return;
    if (start + count <= n) attr.addUpdateRange(start * floatsPerSlot, count * floatsPerSlot);
    else {
      const tail = n - start;
      attr.addUpdateRange(start * floatsPerSlot, tail * floatsPerSlot);
      attr.addUpdateRange(0, (count - tail) * floatsPerSlot);
    }
  };

  const updateLine = (frame: RacingLineFrame) => {
    const verts = SHAPES[style.shape].verts;
    const tris = SHAPES[style.shape].tris;
    const guideChanged = frame.guide !== lineGuide || frame.guide?.revision !== lineRevision;
    const wanted = frame.guide?.line ?? "f1";
    if (wanted !== drawnLine) {
      drawnLine = wanted;
      active = shapeGeometry(style.shape);
      mesh.geometry = active.geometry;
    }
    const full = repaint || guideChanged;
    lineGuide = frame.guide;
    lineRevision = frame.guide?.revision;
    repaint = false;
    if (full) fullRepaint();
    const win = lineWindow(style.length, n, L);
    const carIdx = sampleIndexAt(frame.carS);
    const start = (carIdx - win.behind + n) % n;
    const count = Math.min(n, win.behind + win.ahead + 1);
    // Live as far ahead as the whole lap is, at most: further on, a long line shows the static zones as the lap does
    const liveAhead = Math.min(win.ahead, lapLiveAhead);
    fillUrgency(frame, start, count, win.behind, liveAhead);
    const th = WARNING_THRESHOLDS[style.warning];
    const zonesOnly = style.shows === "zones";
    if (zonesOnly) {
      const after = (start + count) % n;
      zonesOnlyAlpha(urgency, count, stepM, th.amberAt, staticDist[after] + stepM, alpha);
    }
    for (let k = 0; k < count; k++) {
      const idx = (start + k) % n;
      if (k - win.behind > liveAhead) zoneColour(urgency[k], style.colour, rgba);
      else urgencyColour(urgency[k], style.colour, th, rgba);
      let a = zonesOnly ? alpha[k] : 1;
      if (!win.wholeLap) a *= lengthFade(k - win.behind, win.ahead);
      writeSlot(active.color, idx, verts, rgba.r, rgba.g, rgba.b, a);
    }
    if (!full) addRange(active.color, start, count, verts * 4);
    active.color.needsUpdate = true;
    // The whole lap, or only what the length draws
    const per = tris * 3;
    if (win.wholeLap) active.geometry.setDrawRange(0, n * per);
    else active.geometry.setDrawRange(start * per, count * per);
    stats.drawn = win.wholeLap ? n : count;
    stats.coloured = full ? n : count;
  };

  // Painted from the circuit's own braking zones until the first frame (the loading screen's shader warm-up draws it)
  fullRepaint();

  return {
    mesh,
    stats,
    seat(g) {
      ground = g;
      active = shapeGeometry(style.shape);
      mesh.geometry = active.geometry;
    },
    setStyle(next) {
      const prev = style;
      style = { ...style, ...next };
      material.opacity = style.opacity;
      if (style.shape !== prev.shape) {
        active = shapeGeometry(style.shape);
        mesh.geometry = active.geometry;
      }
      if (
        style.shape !== prev.shape ||
        style.shows !== prev.shows ||
        style.colour !== prev.colour ||
        style.length !== prev.length ||
        style.warning !== prev.warning
      ) {
        repaint = true;
      }
    },
    update(frame) {
      stats.urgencyEvals = 0;
      // Hidden: no urgency work and no uploads; the first frame shown again repaints every mark
      if (mesh.visible) updateLine(frame);
      else {
        repaint = true;
        stats.drawn = 0;
        stats.coloured = 0;
      }
    },
    dispose() {
      for (const g of shapes.values()) g.geometry.dispose();
      shapes.clear();
      material.dispose();
      mesh.removeFromParent();
    },
  };
}
