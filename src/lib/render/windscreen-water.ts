import * as THREE from "three";
import { Pass } from "postprocessing";
import { anyCarById, OPEN_CAR_IDS, OPEN_WHEEL_CLASSES, type CarId } from "@/lib/cars/car-registry";
import type { GraphicsQuality } from "@/lib/settings/player-settings";
import { DETAIL_LAYER } from "@/lib/render/layers";
import type { FxUniforms, WindscreenGpu } from "@/lib/render/effects-gpu";
import type { RainGlassGpu, RainGlassOptions } from "@/lib/render/rain-glass-gpu";

/*
 * Rain water on the glass in front of the driver.
 *
 * Closed cars: droplets live on the car's own windscreen. A few thousand drops are simulated on the CPU in the
 * windscreen's plane (metres across and up the glass): rain lands and beads, drops grow as more lands on them, a drop
 * heavy enough for the forces on it (gravity along the glass, the air over it at speed, braking and cornering) breaks
 * loose and runs, leaving a trail of smaller beads and swallowing the drops in its path, and the wiper blade pushes
 * what it crosses to the end of its sweep. Each frame the drops are drawn as height bumps into a small water map, and
 * the car's windscreen meshes are drawn again with a material that reads it: inside a drop the scene behind the glass
 * is refracted through it (a half-size copy of the frame), darker towards the rim, and the blade and arm are drawn on
 * the glass where they are. The glass is depth-tested against the frame, so the wheel, dash and pillars stay in front.
 *
 * The side windows beside the driver get drops of their own, drawn straight from a pattern in the glass (no
 * simulation): beads that gather in the rain, slide back along the glass at speed and draw out into streaks, refracted
 * as the windscreen's are. A model that carries a wiper of its own (the LMDh's, the 496R's) has that one swept, in
 * every view, and no blade is drawn on its glass (ModelWiperRig).
 *
 * Open cars: the same drops on the driver's visor, in screen space, soft and out of focus, blown off by the air.
 *
 * Ultra (WebGPU, `setUltraGlass`): the windscreen's drops are tens of thousands simulated on the GPU
 * (webgpu/rain-glass.ts) into the same water map, with a film between them that the drops' trails and the blade's
 * sheet write; the glass then adds (effects.ts) focus blur through the water, the lights' streaks through it at night,
 * mist creeping in from the glass's edges, and dirt and bugs the wiper clears only where it sweeps. Dirt and bugs gather
 * on the visor too, and a tear-off (its key, or by itself once the visor is dirty) pulls them away with the water.
 *
 * The water meshes are drawn in the scene's own render (view camera only: the mirrors and the reflection probe leave
 * them out), as transparent objects that write the glass's depth where there is water, so the clouds and haze later
 * passes add by depth leave the drops alone. What they refract is a copy of this frame without the water in it:
 * - WebGL: the water is drawn by this composer pass, right after the scene render and its ambient occlusion: a copy of
 *   the frame (half size), then the water over the scene buffer, its depth written for the clouds' depth copy too
 * - WebGPU: the water is the last thing the scene render draws, and reads a viewport texture (effects.ts) that three
 *   copies just before the first water mesh draws
 * The copy used to be taken after the scene render with the water drawn in it, so each drop refracted last frame's
 * drops, darker each frame, until they were black; and drawn in the scene render on WebGL, the ambient occlusion took
 * the water's depth for solid glass and blackened every drop again.
 */
/** WebGPU: drawn after every other transparent thing in the view (the visor's mesh after these) */
const WATER_RENDER_ORDER = 9990;

/** Drops simulated at once, per graphics tier (phones use Low's) */
export const WINDSCREEN_DROP_BUDGET: Readonly<Record<GraphicsQuality, number>> = {
  low: 400,
  medium: 1600,
  high: 2800,
  // Ultra: High's until its own extras
  ultra: 2800,
};
/** Water map size (texels) per tier: about a texel per millimetre of glass on High */
const WATER_MAP_SIZE: Readonly<Record<GraphicsQuality, readonly [number, number]>> = {
  low: [512, 256],
  medium: [1024, 512],
  high: [1536, 768],
  ultra: [1536, 768],
};
/**
 * The drops step at a fixed rate whatever the frame rate (the same water at 30, 60 or 144 fps), and the water map is
 * redrawn only on a frame they stepped or the wiper moved (it wipes every frame, up to the blade as drawn). Low (and
 * every phone): 30 steps a second, the frame copy seen through them is
 * a quarter of the screen's width, and the fine beads' wetness is kept in coarser cells
 */
const STEP_HZ = 60;
const LOW_STEP_HZ = 30;
/** Steps one frame may take at most (a long frame's remainder is let go: the water does not race to catch up) */
const MAX_STEPS_PER_FRAME = 4;
/** Drops running faster than this (m/s) have the water map drawn again every frame, between the steps */
const RUN_DRAWN_MS = 0.02;
/**
 * The car's acceleration as the drops feel it: the real one (world-frame derivative of the smoothed velocity, so
 * cornering counts as well as braking). Before this the estimate's gain grew with the frame rate (about 3.5x the real
 * acceleration at 30 fps, 6x at 60, 13x at 144) and missed cornering.
 */
const FELT_ACC_GAIN = 1;
const FELT_ACC_MAX = 40;
/** Ultra's GPU drops: how many, and the landing multiplier (coalesced into plump liquid beads, not fine static) */
const ULTRA_DROPS = 32768;
const ULTRA_RATE_SCALE = 4.5;
/** Dirt on the glass a second of spray adds, dust a dry second at speed adds; bugs per km driven dry at speed */
const GLASS_DIRT_SPRAY = 0.02;
const GLASS_DIRT_DUST = 0.0004;
const GLASS_BUGS_PER_KM = 0.035;
/** `?glassDirt=` / `?glassBugs=` (0-1): Ultra's glass and visor held that dirty (screenshots and checks) */
const forcedGrime = (name: string): number | null => {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get(name);
  const v = raw === null ? NaN : Number(raw);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
};
const FORCED_DIRT = forcedGrime("glassDirt");
const FORCED_BUGS = forcedGrime("glassBugs");
/** A visor this dirty tears off its own layer (a driver would) */
const VISOR_AUTO_TEAR = 0.65;
const TEAR_S = 0.45;
const SCENE_COPY_SCALE: Readonly<Record<GraphicsQuality, number>> = { low: 0.25, medium: 0.5, high: 0.5, ultra: 0.5 };
const WET_CELL_LOW_M = 0.02;
const VISOR_DROP_BUDGET = 140;
/** Looks at a car model for its windscreen this many times, a second apart, while it may still be loading */
const GLASS_SCAN_TRIES = 8;
const VISOR_MAP_SIZE: readonly [number, number] = [384, 216];
/** The visor's drops are simulated on a 10 cm tall patch of the view (so a 3 mm drop is a few % of the screen) */
const VISOR_HEIGHT = 0.1;
const VISOR_R_MAX = 0.006;

/** Largest drop radius the map encodes (m); merged drops are capped here and the rest runs off */
const R_MAX = 0.0068;
/**
 * Drops are drawn this much larger than they are simulated: at a cockpit's field of view, plump beads need a generous
 * optical diameter so their inverted refraction and meniscus highlights read cleanly instead of aliasing into noise
 */
const DRAW_SCALE = 1.9;
/** The largest drop as drawn: the water map's heights are shares of it */
const R_MAX_DRAWN = R_MAX * DRAW_SCALE;
/** Trail beads smaller than this (m) are not simulated, and simulated drops this small dry off within seconds */
const R_TRAIL_MIN = 0.0006;
/** Smallest drop kept (m); residue below it has dried */
const R_MIN = 0.00012;
/** The finest residue's drying (m/s): beads too small to run, and a drying windscreen's every drop (GLASS_DRY_*) */
const R_DRY_M_S = 0.00006;
/**
 * The windscreen dries once it has seen no rain or spray for GLASS_DRY_AFTER_S, coming in over GLASS_DRY_RAMP_S (a
 * gap in a shower or between the spray of two cars ahead leaves the glass as it was): every drop then dries at
 * R_DRY_M_S (a 3 mm drop in under a minute, the largest in about 90 s), and the fine-bead film by GLASS_FILM_DRY_PER_S
 * on top of its own slow 0.01/s (gone in about 90 s). Without it, drops too big to run stayed on a slow car's glass
 * for good after the rain stopped (#371)
 */
const GLASS_DRY_AFTER_S = 10;
const GLASS_DRY_RAMP_S = 20;
const GLASS_FILM_DRY_PER_S = 0.04;

/**
 * How fast the windscreen dries `drySeconds` after it last saw rain or spray: every drop's radius lost a second (m/s),
 * and the fine-bead film's extra drying rate (1/s). Nothing while it rains, all of it once the glass has been dry a while
 */
export function glassDrying(drySeconds: number): { dropMs: number; filmPerS: number } {
  const k = THREE.MathUtils.smoothstep(drySeconds, GLASS_DRY_AFTER_S, GLASS_DRY_AFTER_S + GLASS_DRY_RAMP_S);
  return { dropMs: R_DRY_M_S * k, filmPerS: GLASS_FILM_DRY_PER_S * k };
}
/**
 * Pinning: a drop of radius r (mm) holds on to the glass against an acceleration up to PIN / r² (m/s²): on a raked
 * windscreen gravity alone moves drops of about 3 mm
 */
const PIN = 40;
/** The air's push on a drop at speed v (m/s), per mm of radius: AIR × v² / r (1.5 mm drops start up the glass at ~100 km/h) */
const AIR = 0.05;
/** Drop speed (m/s) per m/s² of acceleration past the pinning, per mm of radius */
const MOBILITY = 0.04;
const MAX_DROP_SPEED = 1.6;

export type WaterMode = "off" | "windscreen" | "visor";

// ---------------------------------------------------------------------------
// Wipers
// ---------------------------------------------------------------------------

/**
 * A car's wipers in the windscreen's own frame: pivots as shares of its width (from the car's right) and height
 * (from the bottom edge), blade reach as a share of its height, and the sweep. Angles are in the glass plane, 0° along
 * the glass towards the car's left and 90° straight up it; the blade parks at `parkDeg` and turns by `sweepDeg`
 * (negative: clockwise as the driver sees it).
 */
export interface WiperSpec {
  pivots: readonly (readonly [number, number])[];
  /** Blade from this share of the windscreen height out from the pivot to `outer` */
  inner: number;
  outer: number;
  parkDeg: number;
  sweepDeg: number;
  /**
   * The car's model has a wiper of its own parked where this one parks: on the driven car that one is swept as this
   * one would be (ModelWiperRig) and no blade is drawn on the glass. A wiper a clip of the car's own drives
   * (CarExtAnimations) is left to it
   */
  modelWiper?: boolean;
  /**
   * The blade parks in the middle of its sweep and turns `sweepDeg` to each side: a stroke goes out to one side, back
   * through park and out to the other (a blade parked standing up the middle of the screen, as on many prototypes and
   * GT racers). Otherwise it parks at one end and turns `sweepDeg` to the other
   */
  centred?: boolean;
}

/** One blade from the bottom middle, parked towards the passenger, sweeping across the driver's view */
const SINGLE_WIPER: WiperSpec = { pivots: [[0.5, -0.03]], inner: 0.18, outer: 0.98, parkDeg: 8, sweepDeg: 150 };
/** Two blades side by side, parked low, sweeping up together (most road cars) */
const TWIN_WIPERS: WiperSpec = { pivots: [[0.25, -0.02], [0.7, -0.02]], inner: 0.12, outer: 0.92, parkDeg: 4, sweepDeg: 100 };

const WIPER_OVERRIDES: Partial<Record<CarId, WiperSpec>> = {
  // The Mk2 Scirocco's one long blade
  "vw-scirocco-gtx": { pivots: [[0.42, -0.04]], inner: 0.15, outer: 1.02, parkDeg: 6, sweepDeg: 140 },
  "porsche-934-rsr": TWIN_WIPERS,
  // One blade from the foot of the screen's outer edge on the driver's side, parked standing by the pillar and sweeping
  // down across the driver's view to lie along the foot of the screen, as the model's own (its wiper animation, which
  // drives it): its park and far end measured on the model, written for a driver on the right
  "copa-montana": { pivots: [[0.02, 0.1]], inner: 0.15, outer: 0.58, parkDeg: 82.5, sweepDeg: -85, modelWiper: true },
  // The model's own blade stands up the middle of the screen from its foot, its rubber over most of it, and swings
  // 75.8° to each side (the model's wiper data) to the edges of the screen; measured on the model, written for a driver
  // on the right
  "aston-vantage-gte": { pivots: [[0.492, 0.026]], inner: 0.28, outer: 1.13, parkDeg: 89, sweepDeg: 75.8, modelWiper: true, centred: true },
  // The model's own blade stands up the middle of the screen from a pivot on the cowl just below it and swings 45.5° to
  // each side (the model's wiper data); measured on the model, written for a driver on the right
  "oreca-07": { pivots: [[0.482, -0.096]], inner: 0.16, outer: 0.65, parkDeg: 89, sweepDeg: 45.5, modelWiper: true, centred: true },
  // The model's own blade, parked low across the passenger's side (parkLcLmdhWiper), sweeping up over the driver's view;
  // measured on the model, written for a driver on the right
  "lc-lmdh": { pivots: [[0.5, -0.04]], inner: 0.2, outer: 0.83, parkDeg: 25, sweepDeg: 125, modelWiper: true },
  // The model's own blade stands up the middle of the screen from the foot of it, sweeping over to the driver's side as
  // far as its reach stays on the glass; measured on the model, written for a driver on the right
  "mtr-496r": { pivots: [[0.5, -0.015]], inner: 0.17, outer: 0.895, parkDeg: 90, sweepDeg: 62, modelWiper: true },
};

/** The car's wipers (null: none, as an open car has none) */
export function wiperSpecFor(carId: CarId): WiperSpec | null {
  const def = anyCarById(carId);
  if (!def || OPEN_WHEEL_CLASSES.has(def.classId) || OPEN_CAR_IDS.has(carId)) return null;
  return WIPER_OVERRIDES[carId] ?? (def.classId === "road" ? TWIN_WIPERS : SINGLE_WIPER);
}

/** Whether the car's model carries a wiper of its own that the wipers' phase sweeps (WiperSpec.modelWiper) */
export function carHasOwnWiper(carId: CarId): boolean {
  return WIPER_OVERRIDES[carId]?.modelWiper === true;
}

/** The same wipers seen in a mirror: for a car whose driver sits on the other side */
export function mirrorWiper(spec: WiperSpec): WiperSpec {
  return {
    ...spec,
    pivots: spec.pivots.map(([x, y]) => [1 - x, y] as const),
    parkDeg: 180 - spec.parkDeg,
    sweepDeg: -spec.sweepDeg,
  };
}

/**
 * Blade angle (degrees, windscreen frame) at a wiper phase 0..1 (0 parked, 0.5 the far end), eased at both ends. A
 * centred blade reaches one end at 0.25, passes back through park at 0.5 and reaches the other end at 0.75: the same
 * crank's swing between its two ends, a quarter of a turn on
 */
export function wiperBladeDeg(spec: WiperSpec, phase: number): number {
  if (spec.centred) return spec.parkDeg + spec.sweepDeg * Math.sin(2 * Math.PI * phase);
  const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
  const eased = 0.5 - 0.5 * Math.cos(Math.PI * THREE.MathUtils.clamp(tri, 0, 1));
  return spec.parkDeg + spec.sweepDeg * eased;
}

const ONE_SIDED_TURNS = [0.5] as const;
const CENTRED_TURNS = [0.25, 0.75] as const;

/** The phases at which a stroke turns round: the far end for a blade parked at one end, each end for a centred one */
export function wiperTurns(spec: WiperSpec): readonly number[] {
  return spec.centred ? CENTRED_TURNS : ONE_SIDED_TURNS;
}

/** Where the stroke under way at `phase` started (degrees): park, or the end the blade last turned round at */
export function wiperStrokeStartDeg(spec: WiperSpec, phase: number): number {
  if (!spec.centred) return phase < 0.5 ? spec.parkDeg : spec.parkDeg + spec.sweepDeg;
  return phase < 0.25 ? spec.parkDeg : phase < 0.75 ? spec.parkDeg + spec.sweepDeg : spec.parkDeg - spec.sweepDeg;
}

/** The arc the blades sweep over (degrees): its start and its signed span */
export function wiperArcDeg(spec: WiperSpec): readonly [number, number] {
  return spec.centred ? [spec.parkDeg - spec.sweepDeg, 2 * spec.sweepDeg] : [spec.parkDeg, spec.sweepDeg];
}

// ---------------------------------------------------------------------------
// The windscreen glass of a car model
// ---------------------------------------------------------------------------

/** The windscreen found in a car model: its meshes and a plane frame fitted to it, in the chassis' space */
export interface WindscreenGlass {
  meshes: THREE.Mesh[];
  /** Which faces to draw so each point of the glass is drawn once from inside (glass with inner and outer skins) */
  side: THREE.Side;
  origin: THREE.Vector3;
  /** Across the glass towards the car's left, up the glass, and out of it (forward and up) */
  axisU: THREE.Vector3;
  axisV: THREE.Vector3;
  axisN: THREE.Vector3;
  /** The glass's extent along U and V from `origin` (m) */
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

const GLASS_NAME = /glass|window|windscreen|windshield|glaaass|glss/i;
const NOT_WINDSCREEN = /light|lamp|lens|led|screen|display|mirror|sticker|black_glass|indicator|steer|wheel|dash|gauge/i;
/** Normal of a typical raked windscreen (forward and up), chassis space */
const RAKE = new THREE.Vector3(0, 0.7, 0.714).normalize();

function namesOf(o: THREE.Object3D, stop: THREE.Object3D): string {
  let s = "";
  for (let p: THREE.Object3D | null = o; p && p !== stop; p = p.parent) s += ` ${p.name}`;
  return s;
}

/**
 * Finds a car model's windscreen: the glass meshes under `chassis` whose faces sit ahead of and around the driver's
 * eye (chassis space, +X left, +Y up, +Z forward) and face forward and up, and fits a plane frame to those faces.
 * Lamps, mirrors and screens are left out by name; side and rear windows by the way they face. Null when the model
 * has no such glass (open cars, or a model still loading).
 */
export function findWindscreenGlass(chassis: THREE.Object3D, eye: THREE.Vector3): WindscreenGlass | null {
  chassis.updateWorldMatrix(true, true);
  const toChassis = new THREE.Matrix4().copy(chassis.matrixWorld).invert();
  const m = new THREE.Matrix4();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const n = new THREE.Vector3();
  const centre = new THREE.Vector3();
  const toEye = new THREE.Vector3();
  const normalSum = new THREE.Vector3();
  const centroidSum = new THREE.Vector3();
  let areaSum = 0;
  let frontArea = 0;
  const meshes: THREE.Mesh[] = [];
  /** Windscreen triangles' corners (chassis space), kept to measure the extent once the frame is known */
  const corners: number[] = [];

  chassis.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible || Array.isArray(mesh.material)) return;
    const mat = mesh.material as THREE.Material;
    if (!GLASS_NAME.test(mat.name) || NOT_WINDSCREEN.test(mat.name) || NOT_WINDSCREEN.test(namesOf(mesh, chassis))) return;
    if (!mat.transparent && (mat as THREE.MeshStandardMaterial).opacity >= 1) return;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!pos) return;
    m.multiplyMatrices(toChassis, mesh.matrixWorld);
    const mirrored = m.determinant() < 0;
    const index = mesh.geometry.index;
    const count = index ? index.count : pos.count;
    let used = false;
    for (let i = 0; i + 2 < count; i += 3) {
      a.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(m);
      b.fromBufferAttribute(pos, index ? index.getX(i + 1) : i + 1).applyMatrix4(m);
      c.fromBufferAttribute(pos, index ? index.getX(i + 2) : i + 2).applyMatrix4(m);
      centre.copy(a).add(b).add(c).multiplyScalar(1 / 3);
      const dz = centre.z - eye.z;
      const dy = centre.y - eye.y;
      if (dz < 0.2 || dz > 1.6 || dy < -0.45 || dy > 0.6 || Math.abs(centre.x) > 1.0) continue;
      n.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
      const area2 = n.length();
      if (area2 < 1e-10) continue;
      n.divideScalar(area2);
      const facing = n.dot(RAKE);
      if (Math.abs(facing) < 0.55) continue;
      const area = area2 * 0.5;
      // Front-facing as the eye sees it (three flips the winding of a mirrored mesh)
      const towardEye = n.dot(toEye.subVectors(eye, centre)) > 0;
      if (towardEye !== mirrored) frontArea += area;
      // The plane's normal points out of the car whichever way the model wound its faces
      normalSum.addScaledVector(n, (facing >= 0 ? 1 : -1) * area);
      centroidSum.addScaledVector(centre, area);
      areaSum += area;
      corners.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      used = true;
    }
    if (used) meshes.push(mesh);
  });
  // Less than about 0.15 m² of glass ahead of the driver is not a windscreen (a lamp lens slipped through)
  if (areaSum < 0.15 || meshes.length === 0) return null;
  const axisN = normalSum.normalize();
  const origin = centroidSum.divideScalar(areaSum);
  const axisU = new THREE.Vector3(1, 0, 0).addScaledVector(axisN, -axisN.x).normalize();
  const axisV = new THREE.Vector3().crossVectors(axisN, axisU).normalize();
  if (axisV.y < 0) axisV.negate();
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (let i = 0; i < corners.length; i += 3) {
    a.set(corners[i] - origin.x, corners[i + 1] - origin.y, corners[i + 2] - origin.z);
    // Glass well off the plane (a lamp lens facing the same way) does not stretch the windscreen's frame
    if (Math.abs(a.dot(axisN)) > 0.15) continue;
    const u = a.dot(axisU);
    const v = a.dot(axisV);
    uMin = Math.min(uMin, u);
    uMax = Math.max(uMax, u);
    vMin = Math.min(vMin, v);
    vMax = Math.max(vMax, v);
  }
  return {
    meshes,
    side: frontArea > 0.3 * areaSum ? THREE.FrontSide : THREE.BackSide,
    origin,
    axisU,
    axisV,
    axisN,
    uMin,
    uMax,
    vMin,
    vMax,
  };
}

/**
 * The glass beside the driver: meshes under `chassis` with glass faces turned to the side, within reach of the
 * driver's eye (chassis space). The windscreen's own mesh is one of them when a model glazes the whole cabin in one.
 */
export function findSideGlass(chassis: THREE.Object3D, eye: THREE.Vector3): SideGlass[] {
  chassis.updateWorldMatrix(true, true);
  const toChassis = new THREE.Matrix4().copy(chassis.matrixWorld).invert();
  const m = new THREE.Matrix4();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const toEye = new THREE.Vector3();
  const out: SideGlass[] = [];
  chassis.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible || Array.isArray(mesh.material)) return;
    const mat = mesh.material as THREE.Material;
    if (!GLASS_NAME.test(mat.name) || NOT_WINDSCREEN.test(mat.name) || NOT_WINDSCREEN.test(namesOf(mesh, chassis))) return;
    if (!mat.transparent && (mat as THREE.MeshStandardMaterial).opacity >= 1) return;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!pos) return;
    m.multiplyMatrices(toChassis, mesh.matrixWorld);
    const mirrored = m.determinant() < 0;
    const index = mesh.geometry.index;
    const count = index ? index.count : pos.count;
    let area = 0;
    let frontArea = 0;
    for (let i = 0; i + 2 < count; i += 3) {
      a.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(m);
      b.fromBufferAttribute(pos, index ? index.getX(i + 1) : i + 1).applyMatrix4(m);
      c.fromBufferAttribute(pos, index ? index.getX(i + 2) : i + 2).applyMatrix4(m);
      const cz = (a.z + b.z + c.z) / 3 - eye.z;
      const cy = (a.y + b.y + c.y) / 3 - eye.y;
      if (cz < -1.3 || cz > 0.9 || cy < -0.5 || cy > 0.6 || Math.abs((a.x + b.x + c.x) / 3) > 1.3) continue;
      n.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
      const area2 = n.length();
      if (area2 < 1e-10 || Math.abs(n.x) / area2 < SIDE_FACING) continue;
      area += area2 * 0.5;
      // Front-facing as the eye sees it (three flips the winding of a mirrored mesh)
      toEye.set(eye.x - (a.x + b.x + c.x) / 3, eye.y - (a.y + b.y + c.y) / 3, eye.z - (a.z + b.z + c.z) / 3);
      if (n.dot(toEye) > 0 !== mirrored) frontArea += area2 * 0.5;
    }
    // A few square decimetres at least: not a lamp's edge or a mirror's rim
    if (area > 0.04) out.push({ mesh, side: frontArea > 0.3 * area ? THREE.FrontSide : THREE.BackSide });
  });
  return out;
}

/** A side window's mesh and the faces to draw so the glass is drawn once from inside */
export interface SideGlass {
  mesh: THREE.Mesh;
  side: THREE.Side;
}

/** A side window faces this far sideways (|normal x|) at least; the shader draws drops only on such faces */
const SIDE_FACING = 0.7;

/** A wiper's rod runs within this angle (rad) of the line its blade parks along; a strip lying across it is no wiper */
const MAX_ROD_SKEW = THREE.MathUtils.degToRad(30);

/** A model's own wiper: the mesh it is part of and the triangles that make it */
export interface ModelWiper {
  mesh: THREE.Mesh;
  /** Triangle numbers (index / 3) to leave out */
  triangles: Set<number>;
}

/**
 * Finds the wiper a car model carries on its windscreen, parked about where `spec` parks its blade (already mirrored
 * for the driver's side): rod-like pieces (long and thin, running along the parked blade) lying just over the glass
 * within 16 cm of it and reaching onto the glass. Glass, pieces standing off it (an aerial), trim below its foot (vents)
 * and strips lying across the screen are left alone. "Over the glass" is over its surface where it curves away from its
 * fitted plane (`heights`; its plane when not given). Empty when the model has none.
 */
export function findModelWiper(
  chassis: THREE.Object3D,
  glass: WindscreenGlass,
  spec: WiperSpec,
  heights?: GlassHeights
): ModelWiper[] {
  chassis.updateWorldMatrix(true, true);
  const toChassis = new THREE.Matrix4().copy(chassis.matrixWorld).invert();
  const w = glass.uMax - glass.uMin;
  const h = glass.vMax - glass.vMin;
  const rad = THREE.MathUtils.degToRad(spec.parkDeg);
  const dirU = Math.cos(rad);
  const dirV = Math.sin(rad);
  const reach = spec.outer * h;
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const found: ModelWiper[] = [];
  chassis.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material) || GLASS_NAME.test((mesh.material as THREE.Material).name)) return;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!pos) return;
    m.multiplyMatrices(toChassis, mesh.matrixWorld);
    const index = mesh.geometry.index;
    const triCount = (index ? index.count : pos.count) / 3;
    // Each vertex placed against the parked blade it lies by (the first): along it from the pivot, across it, and up
    // the glass
    const along = new Float32Array(pos.count);
    const across = new Float32Array(pos.count);
    const upGlass = new Float32Array(pos.count);
    const near = new Uint8Array(pos.count);
    for (const [px, py] of spec.pivots) {
      const pu = glass.uMin + px * w;
      const pv = glass.vMin + py * h;
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(m).sub(glass.origin);
        const du = p.dot(glass.axisU) - pu;
        const dv = p.dot(glass.axisV) - pv;
        const t = du * dirU + dv * dirV;
        const s = du * -dirV + dv * dirU;
        const nn = p.dot(glass.axisN) - (heights ? heights.at(du + pu, dv + pv) : 0);
        if (!near[i] && t > -0.08 && t < reach + 0.06 && Math.abs(s) < 0.16 && nn > -0.05 && nn < 0.12) {
          near[i] = 1;
          along[i] = t;
          across[i] = s;
          upGlass[i] = dv + pv;
        }
      }
    }
    // The triangles lying wholly by the blade, joined into pieces by the vertices they share (welded by position: a
    // model splits its vertices along hard edges)
    const parent = new Int32Array(pos.count).map((_, i) => i);
    const find = (x: number): number => {
      while (parent[x] !== x) x = parent[x] = parent[parent[x]];
      return x;
    };
    const weld = new Map<string, number>();
    for (let i = 0; i < pos.count; i++) {
      if (!near[i]) continue;
      const key = `${Math.round(pos.getX(i) * 2000)},${Math.round(pos.getY(i) * 2000)},${Math.round(pos.getZ(i) * 2000)}`;
      const first = weld.get(key);
      if (first === undefined) weld.set(key, i);
      else parent[find(i)] = find(first);
    }
    const tris: number[] = [];
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(3 * t) : 3 * t;
      const i1 = index ? index.getX(3 * t + 1) : 3 * t + 1;
      const i2 = index ? index.getX(3 * t + 2) : 3 * t + 2;
      if (!near[i0] || !near[i1] || !near[i2]) continue;
      tris.push(t);
      parent[find(i0)] = find(i1);
      parent[find(i1)] = find(i2);
    }
    if (tris.length === 0) return;
    // Per piece: its vertices' spread in the glass plane (for its long and short axes) and how far up the glass it goes
    const pieces = new Map<number, { tris: number[]; verts: Set<number>; vMax: number }>();
    for (const t of tris) {
      const root = find(index ? index.getX(3 * t) : 3 * t);
      let piece = pieces.get(root);
      if (!piece) pieces.set(root, (piece = { tris: [], verts: new Set(), vMax: -Infinity }));
      piece.tris.push(t);
      for (let k = 0; k < 3; k++) {
        const i = index ? index.getX(3 * t + k) : 3 * t + k;
        piece.verts.add(i);
        piece.vMax = Math.max(piece.vMax, upGlass[i]);
      }
    }
    const triangles = new Set<number>();
    const rodVerts: number[] = [];
    // Each rod's middle line: its centre, its long axis and how far along it either way it reaches
    const rodLines: { t: number; s: number; dirT: number; dirS: number; reach: number }[] = [];
    const small: { tris: number[]; verts: Set<number>; t: number; s: number }[] = [];
    for (const piece of pieces.values()) {
      let mt = 0;
      let ms = 0;
      for (const i of piece.verts) {
        mt += along[i];
        ms += across[i];
      }
      mt /= piece.verts.size;
      ms /= piece.verts.size;
      let ctt = 0;
      let css = 0;
      let cts = 0;
      for (const i of piece.verts) {
        const dt = along[i] - mt;
        const ds = across[i] - ms;
        ctt += dt * dt;
        css += ds * ds;
        cts += dt * ds;
      }
      ctt /= piece.verts.size;
      css /= piece.verts.size;
      cts /= piece.verts.size;
      // The spread along its long and short axes (the covariance's eigenvalues)
      const mid = (ctt + css) / 2;
      const half = Math.sqrt(Math.max(0, ((ctt - css) / 2) ** 2 + cts * cts));
      const long = Math.sqrt(mid + half);
      const short = Math.sqrt(Math.max(0, mid - half));
      // Its long axis against the parked blade (0: along it)
      const axis = 0.5 * Math.atan2(2 * cts, ctt - css);
      // A rod (an arm and its blade) lying on the glass along where the blade parks, not trim along its foot or a strip
      // across the screen that the parked blade passes over
      if (long > 0.05 && short < 0.015 && Math.abs(axis) < MAX_ROD_SKEW && piece.vMax > glass.vMin + 0.05) {
        for (const t of piece.tris) triangles.add(t);
        rodVerts.push(...piece.verts);
        const dirT = Math.cos(axis);
        const dirS = Math.sin(axis);
        let reachAlong = 0;
        for (const i of piece.verts) reachAlong = Math.max(reachAlong, Math.abs((along[i] - mt) * dirT + (across[i] - ms) * dirS));
        rodLines.push({ t: mt, s: ms, dirT, dirS, reach: reachAlong });
      } else if (long < 0.05) small.push({ tris: piece.tris, verts: piece.verts, t: mt, s: ms });
    }
    // Small parts at the rod go with it: by one of its vertices (a cap over its end, a clip, a sliver of it split off at
    // a hard edge), or lying wholly along it (a cover over the arm in short sections between the rod's few vertices; not
    // a sticker on the glass that it passes over)
    const onRodLine = (i: number): boolean =>
      rodLines.some((r) => {
        const k = THREE.MathUtils.clamp((along[i] - r.t) * r.dirT + (across[i] - r.s) * r.dirS, -r.reach, r.reach);
        return Math.hypot(along[i] - r.t - k * r.dirT, across[i] - r.s - k * r.dirS) < 0.02;
      });
    for (const part of small) {
      const byVertex = rodVerts.some((i) => Math.hypot(along[i] - part.t, across[i] - part.s) < 0.03);
      if (byVertex || [...part.verts].every(onRodLine)) for (const t of part.tris) triangles.add(t);
    }
    if (triangles.size > 0) found.push({ mesh, triangles });
  });
  return found;
}

/**
 * The windscreen's outer surface as a height over its fitted plane (m, along `axisN`), on a grid across and up the glass:
 * what a blade sweeping over a curved windscreen rides on. Read between the cells and held at the edges beyond them
 */
export class GlassHeights {
  readonly cols: number;
  readonly rows: number;
  readonly heights: Float32Array;

  constructor(
    private readonly glass: WindscreenGlass,
    chassis: THREE.Object3D,
    cols = 48,
    rows = 24
  ) {
    this.cols = cols;
    this.rows = rows;
    const h = new Float32Array(cols * rows).fill(-Infinity);
    chassis.updateWorldMatrix(true, true);
    const toChassis = new THREE.Matrix4().copy(chassis.matrixWorld).invert();
    const m = new THREE.Matrix4();
    const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const uvn = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const nrm = new THREE.Vector3();
    const cw = (glass.uMax - glass.uMin) / cols;
    const ch = (glass.vMax - glass.vMin) / rows;
    const put = (i: number, j: number, n: number) => {
      if (i < 0 || j < 0 || i >= cols || j >= rows) return;
      const k = j * cols + i;
      if (n > h[k]) h[k] = n;
    };
    for (const mesh of glass.meshes) {
      const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
      if (!pos) continue;
      m.multiplyMatrices(toChassis, mesh.matrixWorld);
      const index = mesh.geometry.index;
      const count = index ? index.count : pos.count;
      for (let t = 0; t + 2 < count; t += 3) {
        for (let k = 0; k < 3; k++) {
          p[k].fromBufferAttribute(pos, index ? index.getX(t + k) : t + k).applyMatrix4(m);
          const d = p[k].sub(glass.origin);
          uvn[k].set(d.dot(glass.axisU), d.dot(glass.axisV), d.dot(glass.axisN));
        }
        // The windscreen's own faces (as the glass shader takes them), not the side windows of a mesh glazing the cabin
        nrm.crossVectors(ab.subVectors(p[1], p[0]), ac.subVectors(p[2], p[0]));
        const len = nrm.length();
        if (len < 1e-12 || Math.abs(nrm.dot(glass.axisN)) / len < 0.5) continue;
        if (uvn.some((q) => Math.abs(q.z) > 0.16)) continue;
        // Its corners, and the cell middles inside it
        for (const q of uvn) put(Math.floor((q.x - glass.uMin) / cw), Math.floor((q.y - glass.vMin) / ch), q.z);
        const [a, b, c] = uvn;
        const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x, c.x) - glass.uMin) / cw));
        const i1 = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x, c.x) - glass.uMin) / cw));
        const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y, c.y) - glass.vMin) / ch));
        const j1 = Math.min(rows - 1, Math.floor((Math.max(a.y, b.y, c.y) - glass.vMin) / ch));
        const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
        if (Math.abs(det) < 1e-12) continue;
        for (let j = j0; j <= j1; j++) {
          const y = glass.vMin + (j + 0.5) * ch;
          for (let i = i0; i <= i1; i++) {
            const x = glass.uMin + (i + 0.5) * cw;
            const wb = ((x - a.x) * (c.y - a.y) - (c.x - a.x) * (y - a.y)) / det;
            const wc = ((b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y)) / det;
            if (wb < 0 || wc < 0 || wb + wc > 1) continue;
            put(i, j, a.z + wb * (b.z - a.z) + wc * (c.z - a.z));
          }
        }
      }
    }
    // Cells no glass face reached (past a curved edge, a gap) take their neighbours' height
    for (let pass = 0; pass < cols + rows; pass++) {
      let empty = 0;
      const prev = h.slice();
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          if (prev[j * cols + i] !== -Infinity) continue;
          let sum = 0;
          let n = 0;
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const ii = i + di;
            const jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= cols || jj >= rows) continue;
            const v = prev[jj * cols + ii];
            if (v !== -Infinity) {
              sum += v;
              n++;
            }
          }
          if (n > 0) h[j * cols + i] = sum / n;
          else empty++;
        }
      }
      if (empty === 0) break;
    }
    for (let k = 0; k < h.length; k++) if (h[k] === -Infinity) h[k] = 0;
    this.heights = h;
  }

  /** The glass's height over its plane at (u, v) in its frame (m) */
  at(u: number, v: number): number {
    const g = this.glass;
    const x = THREE.MathUtils.clamp(((u - g.uMin) / (g.uMax - g.uMin)) * this.cols - 0.5, 0, this.cols - 1);
    const y = THREE.MathUtils.clamp(((v - g.vMin) / (g.vMax - g.vMin)) * this.rows - 0.5, 0, this.rows - 1);
    const i = Math.min(this.cols - 2, Math.floor(x));
    const j = Math.min(this.rows - 2, Math.floor(y));
    const fx = this.cols > 1 ? x - i : 0;
    const fy = this.rows > 1 ? y - j : 0;
    const h = this.heights;
    const c = this.cols;
    const at = (ii: number, jj: number) => h[Math.max(0, Math.min(this.rows - 1, jj)) * c + Math.max(0, Math.min(c - 1, ii))];
    const top = at(i, j) + (at(i + 1, j) - at(i, j)) * fx;
    const bottom = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * fx;
    return top + (bottom - top) * fy;
  }
}

/** Reads one component of a vertex attribute (de-normalised), whichever kind of attribute it is */
function attrComponent(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, c: number): number {
  return c === 0 ? attr.getX(i) : c === 1 ? attr.getY(i) : c === 2 ? attr.getZ(i) : attr.getW(i);
}

/**
 * A car's own wiper, swept by the wipers' phase. The arm and blade the model carries parked on its windscreen (found
 * by findModelWiper) leave the meshes they are part of for meshes of their own beside them (same material, layers and
 * shadows), and each frame their vertices turn about the wiper's pivot in the glass's plane, each kept as high over the
 * glass as it was parked: the blade rides the curve of the windscreen as it sweeps instead of lifting off it or
 * sinking through it. Nothing else is drawn for it: the blade the glass shader draws is for cars that carry no wiper.
 */
export class ModelWiperRig {
  /** The pieces' meshes, beside the meshes they were cut from */
  readonly blades: THREE.Mesh[] = [];
  private readonly parts: {
    source: THREE.Mesh;
    original: THREE.BufferGeometry;
    without: THREE.BufferGeometry;
    blade: THREE.Mesh;
    /** Per vertex: across and up the glass from the pivot (m), height over the glass (m), and its normal (glass frame) */
    du: Float32Array;
    dv: Float32Array;
    lift: Float32Array;
    normal: Float32Array;
    tangent: Float32Array | null;
    /** Chassis space to the blade mesh's own */
    toMesh: THREE.Matrix4;
    toMeshNormal: THREE.Matrix3;
  }[] = [];
  private readonly heights: GlassHeights;
  private readonly pivotU: number;
  private readonly pivotV: number;
  private angleShown = 0;

  constructor(
    chassis: THREE.Object3D,
    private readonly glass: WindscreenGlass,
    private readonly spec: WiperSpec,
    found: readonly ModelWiper[],
    heights?: GlassHeights
  ) {
    this.heights = heights ?? new GlassHeights(glass, chassis);
    const w = glass.uMax - glass.uMin;
    const h = glass.vMax - glass.vMin;
    this.pivotU = glass.uMin + spec.pivots[0][0] * w;
    this.pivotV = glass.vMin + spec.pivots[0][1] * h;
    chassis.updateWorldMatrix(true, true);
    const toChassis = new THREE.Matrix4().copy(chassis.matrixWorld).invert();
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (const { mesh, triangles } of found) {
      const parent = mesh.parent;
      const geometry = mesh.geometry;
      if (!parent || triangles.size === 0) continue;
      // The pieces' vertices, numbered afresh
      const index = geometry.index;
      const remap = new Map<number, number>();
      const tris: number[] = [];
      for (const t of [...triangles].sort((a, b) => a - b)) {
        for (let k = 0; k < 3; k++) {
          const vi = index ? index.getX(3 * t + k) : 3 * t + k;
          let j = remap.get(vi);
          if (j === undefined) remap.set(vi, (j = remap.size));
          tris.push(j);
        }
      }
      const bladeGeometry = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(geometry.attributes)) {
        const size = attr.itemSize;
        const out = new Float32Array(remap.size * size);
        for (const [vi, j] of remap) for (let c = 0; c < size; c++) out[j * size + c] = attrComponent(attr, vi, c);
        bladeGeometry.setAttribute(name, new THREE.BufferAttribute(out, size));
      }
      bladeGeometry.setIndex(tris);
      const blade = new THREE.Mesh(bladeGeometry, mesh.material);
      blade.name = `${mesh.name}-own-wiper`;
      blade.position.copy(mesh.position);
      blade.quaternion.copy(mesh.quaternion);
      blade.scale.copy(mesh.scale);
      blade.matrixAutoUpdate = mesh.matrixAutoUpdate;
      blade.matrix.copy(mesh.matrix);
      blade.layers.mask = mesh.layers.mask;
      blade.castShadow = mesh.castShadow;
      blade.receiveShadow = mesh.receiveShadow;
      blade.renderOrder = mesh.renderOrder;
      blade.visible = mesh.visible;
      // In the glass's frame, from the parked pose
      const meshToChassis = new THREE.Matrix4().multiplyMatrices(toChassis, mesh.matrixWorld);
      const normalToChassis = new THREE.Matrix3().getNormalMatrix(meshToChassis);
      const toMesh = meshToChassis.clone().invert();
      const pos = bladeGeometry.getAttribute("position") as THREE.BufferAttribute;
      const nor = bladeGeometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
      const tan = bladeGeometry.getAttribute("tangent") as THREE.BufferAttribute | undefined;
      const count = pos.count;
      const du = new Float32Array(count);
      const dv = new Float32Array(count);
      const lift = new Float32Array(count);
      const normal = new Float32Array(count * 3);
      const tangent = tan ? new Float32Array(count * 3) : null;
      for (let i = 0; i < count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(meshToChassis).sub(glass.origin);
        const u = p.dot(glass.axisU);
        const v = p.dot(glass.axisV);
        du[i] = u - this.pivotU;
        dv[i] = v - this.pivotV;
        lift[i] = p.dot(glass.axisN) - this.heights.at(u, v);
        if (nor) {
          n.fromBufferAttribute(nor, i).applyMatrix3(normalToChassis).normalize();
          normal[i * 3] = n.dot(glass.axisU);
          normal[i * 3 + 1] = n.dot(glass.axisV);
          normal[i * 3 + 2] = n.dot(glass.axisN);
        }
        if (tan && tangent) {
          n.set(tan.getX(i), tan.getY(i), tan.getZ(i)).transformDirection(meshToChassis);
          tangent[i * 3] = n.dot(glass.axisU);
          tangent[i * 3 + 1] = n.dot(glass.axisV);
          tangent[i * 3 + 2] = n.dot(glass.axisN);
        }
      }
      // Bounds that hold the whole sweep (the reach from the pivot every way)
      let reach = 0;
      for (let i = 0; i < count; i++) reach = Math.max(reach, Math.hypot(du[i], dv[i]));
      const pivotChassis = glass.origin.clone().addScaledVector(glass.axisU, this.pivotU).addScaledVector(glass.axisV, this.pivotV);
      const scale = new THREE.Vector3().setFromMatrixScale(toMesh);
      bladeGeometry.boundingSphere = new THREE.Sphere(pivotChassis.applyMatrix4(toMesh), (reach + 0.2) * Math.max(scale.x, scale.y, scale.z));
      const without = geometryWithout(geometry, triangles);
      mesh.geometry = without;
      parent.add(blade);
      this.blades.push(blade);
      this.parts.push({
        source: mesh,
        original: geometry,
        without,
        blade,
        du,
        dv,
        lift,
        normal,
        tangent,
        toMesh,
        toMeshNormal: new THREE.Matrix3().getNormalMatrix(toMesh),
      });
    }
  }

  /**
   * Whether it holds a wiper and the meshes it was cut from still draw as it left them (a model, a livery or a shadow
   * swapped them since)
   */
  get intact(): boolean {
    return this.parts.length > 0 && this.parts.every((p) => p.source.geometry === p.without && p.blade.parent !== null);
  }

  /** The blade at `deg` (the spec's frame: `parkDeg` is where the model parked it) */
  setAngle(deg: number): void {
    // Drawn as its mesh is: in the same views, shadows and material (a livery or the shadow twin may change them)
    for (const { blade, source } of this.parts) {
      blade.visible = source.visible;
      blade.layers.mask = source.layers.mask;
      blade.castShadow = source.castShadow;
      blade.material = source.material;
    }
    if (Math.abs(deg - this.angleShown) < 1e-4) return;
    this.angleShown = deg;
    const g = this.glass;
    const turn = THREE.MathUtils.degToRad(deg - this.spec.parkDeg);
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const p = _rigP;
    const n = _rigN;
    for (const part of this.parts) {
      const pos = part.blade.geometry.getAttribute("position") as THREE.BufferAttribute;
      const nor = part.blade.geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
      const tan = part.blade.geometry.getAttribute("tangent") as THREE.BufferAttribute | undefined;
      for (let i = 0; i < pos.count; i++) {
        const u = this.pivotU + part.du[i] * c - part.dv[i] * s;
        const v = this.pivotV + part.du[i] * s + part.dv[i] * c;
        const h = this.heights.at(u, v) + part.lift[i];
        p.copy(g.origin).addScaledVector(g.axisU, u).addScaledVector(g.axisV, v).addScaledVector(g.axisN, h).applyMatrix4(part.toMesh);
        pos.setXYZ(i, p.x, p.y, p.z);
        if (nor) {
          const nu = part.normal[i * 3];
          const nv = part.normal[i * 3 + 1];
          n.set(0, 0, 0)
            .addScaledVector(g.axisU, nu * c - nv * s)
            .addScaledVector(g.axisV, nu * s + nv * c)
            .addScaledVector(g.axisN, part.normal[i * 3 + 2])
            .applyMatrix3(part.toMeshNormal)
            .normalize();
          nor.setXYZ(i, n.x, n.y, n.z);
        }
        if (tan && part.tangent) {
          const tu = part.tangent[i * 3];
          const tv = part.tangent[i * 3 + 1];
          n.set(0, 0, 0)
            .addScaledVector(g.axisU, tu * c - tv * s)
            .addScaledVector(g.axisV, tu * s + tv * c)
            .addScaledVector(g.axisN, part.tangent[i * 3 + 2])
            .transformDirection(part.toMesh);
          tan.setXYZ(i, n.x, n.y, n.z);
        }
      }
      pos.needsUpdate = true;
      if (nor) nor.needsUpdate = true;
      if (tan) tan.needsUpdate = true;
    }
  }

  /** Puts the model back as it was: the pieces back in their meshes, their own meshes gone */
  release(): void {
    for (const part of this.parts) {
      if (part.source.geometry === part.without) part.source.geometry = part.original;
      part.without.dispose();
      part.blade.removeFromParent();
      part.blade.geometry.dispose();
    }
    this.parts.length = 0;
    this.blades.length = 0;
  }
}
const _rigP = new THREE.Vector3();
const _rigN = new THREE.Vector3();

/** The mesh's geometry without the given triangles (sharing its vertex data), to swap in while its wiper is swept */
function geometryWithout(geometry: THREE.BufferGeometry, triangles: Set<number>): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geometry.attributes)) out.setAttribute(name, attr);
  const index = geometry.index;
  const pos = geometry.getAttribute("position");
  const triCount = (index ? index.count : pos.count) / 3;
  const kept: number[] = [];
  for (let t = 0; t < triCount; t++) {
    if (triangles.has(t)) continue;
    for (let k = 0; k < 3; k++) kept.push(index ? index.getX(3 * t + k) : 3 * t + k);
  }
  out.setIndex(kept);
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  out.boundingSphere = geometry.boundingSphere!.clone();
  out.boundingBox = geometry.boundingBox!.clone();
  return out;
}

// ---------------------------------------------------------------------------
// The drops
// ---------------------------------------------------------------------------

/** Per-step forces on the glass, in its own frame (m/s² along x and y) */
export interface DropForces {
  /** Gravity and the car's own acceleration felt along the glass */
  ax: number;
  ay: number;
  /** Air speed over the glass (m/s): pushes up the glass and out to the sides (windscreen) or out from the middle (visor) */
  airMs: number;
}

/**
 * Drops on a rectangle of glass `width` × `height` (m), x across and y up it. Struct of arrays, swap-removed, with a
 * uniform grid rebuilt every step for the merges (an impact on a drop, a running drop through others, beads piling up
 * along a wiper blade).
 */
export class DropletField {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly r: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** Per-drop pinning strength (stick-slip: re-drawn as a drop runs, so drops stop and go) */
  readonly pin: Float32Array;
  /** Distance run since the drop last left a bead behind (m) */
  private readonly run: Float32Array;
  count = 0;
  private cellSize = 0.008;
  private cols = 1;
  private rows = 1;
  private cellStart = new Int32Array(2);
  private cellCursor = new Int32Array(1);
  private cellItems: Int32Array;
  private readonly cellOf: Int32Array;
  private readonly dead: Uint8Array;
  private seed = 1234567;

  constructor(
    readonly capacity: number,
    public width: number,
    public height: number,
    /** "visor": out of focus, blown out from the middle, no beads left behind */
    readonly kind: "windscreen" | "visor" = "windscreen"
  ) {
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.r = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vy = new Float32Array(capacity);
    this.pin = new Float32Array(capacity);
    this.run = new Float32Array(capacity);
    this.cellItems = new Int32Array(capacity);
    this.cellOf = new Int32Array(capacity);
    this.dead = new Uint8Array(capacity);
    this.resize(width, height);
  }

  /** Whether any drop runs faster than `minSpeed` (m/s) */
  anyRunning(minSpeed: number): boolean {
    const s2 = minSpeed * minSpeed;
    for (let i = 0; i < this.count; i++) if (this.vx[i] * this.vx[i] + this.vy[i] * this.vy[i] > s2) return true;
    return false;
  }

  /** A deterministic random number in [0, 1) (the field reproduces a run from the same inputs) */
  rand(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  resize(width: number, height: number): void {
    this.width = Math.max(0.05, width);
    this.height = Math.max(0.05, height);
    // Cells as wide as the largest merge reach (two drops' radii), so a 3 × 3 block finds every neighbour
    this.cellSize = this.kind === "visor" ? 0.05 : 0.014;
    this.cols = Math.max(1, Math.ceil(this.width / this.cellSize));
    this.rows = Math.max(1, Math.ceil(this.height / this.cellSize));
    this.cellStart = new Int32Array(this.cols * this.rows + 1);
    this.cellCursor = new Int32Array(this.cols * this.rows);
  }

  clear(): void {
    this.count = 0;
  }

  /** Adds a drop (merging it into a drop it lands on); false when the field is full and nothing was near */
  add(x: number, y: number, r: number): boolean {
    const hit = this.findOverlap(x, y, r, -1);
    if (hit >= 0) {
      this.absorb(hit, x, y, r);
      return true;
    }
    // Full: the impact is lost among the fine beads (the wetness grid's)
    if (this.count >= this.capacity) return false;
    const i = this.count++;
    this.x[i] = x;
    this.y[i] = y;
    this.r[i] = r;
    this.vx[i] = 0;
    this.vy[i] = 0;
    this.pin[i] = 0.6 + 0.8 * this.rand();
    this.run[i] = 0;
    this.dead[i] = 0;
    this.cellOf[i] = -1;
    return true;
  }

  /** Merges a drop of radius `r` at (x, y) into drop `i` (volumes add; the centre moves towards the heavier) */
  private absorb(i: number, x: number, y: number, r: number): void {
    const vi = this.r[i] ** 3;
    const vj = r ** 3;
    const v = vi + vj;
    this.x[i] = (this.x[i] * vi + x * vj) / v;
    this.y[i] = (this.y[i] * vi + y * vj) / v;
    this.r[i] = Math.min(R_MAX, Math.cbrt(v));
  }

  private cellIndex(x: number, y: number): number {
    const cx = Math.min(this.cols - 1, Math.max(0, Math.floor(x / this.cellSize)));
    const cy = Math.min(this.rows - 1, Math.max(0, Math.floor(y / this.cellSize)));
    return cy * this.cols + cx;
  }

  /** Counting sort of the drops into the grid (positions as they are now) */
  private rebuildGrid(): void {
    const start = this.cellStart;
    const cellOf = this.cellOf;
    const xs = this.x;
    const ys = this.y;
    const inv = 1 / this.cellSize;
    const cols = this.cols;
    const colMax = cols - 1;
    const rowMax = this.rows - 1;
    start.fill(0);
    for (let i = 0; i < this.count; i++) {
      let cx = Math.floor(xs[i] * inv);
      let cy = Math.floor(ys[i] * inv);
      cx = cx < 0 ? 0 : cx > colMax ? colMax : cx;
      cy = cy < 0 ? 0 : cy > rowMax ? rowMax : cy;
      const c = cy * cols + cx;
      cellOf[i] = c;
      start[c + 1]++;
    }
    for (let c = 0; c < start.length - 1; c++) start[c + 1] += start[c];
    const fill = this.cellItems;
    const cursor = this.cellCursor;
    cursor.set(start.subarray(0, start.length - 1));
    for (let i = 0; i < this.count; i++) fill[cursor[this.cellOf[i]]++] = i;
  }

  /** A live drop overlapping a circle (x, y, r), other than `self`, or -1 (grid as last rebuilt) */
  private findOverlap(x: number, y: number, r: number, self: number): number {
    const cols = this.cols;
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    const start = this.cellStart;
    const items = this.cellItems;
    const xs = this.x;
    const ys = this.y;
    const rs = this.r;
    const dead = this.dead;
    const count = this.count;
    const gy1 = Math.min(this.rows - 1, cy + 1);
    const gx1 = Math.min(cols - 1, cx + 1);
    for (let gy = Math.max(0, cy - 1); gy <= gy1; gy++) {
      for (let gx = Math.max(0, cx - 1); gx <= gx1; gx++) {
        const c = gy * cols + gx;
        const k1 = start[c + 1];
        for (let k = start[c]; k < k1; k++) {
          const j = items[k];
          if (j === self || j >= count || dead[j]) continue;
          const dx = xs[j] - x;
          const dy = ys[j] - y;
          const rr = (rs[j] + r) * 0.85;
          if (dx * dx + dy * dy < rr * rr) return j;
        }
      }
    }
    return -1;
  }

  /**
   * One step: `newDrops` rain drops land, the forces move the drops heavy enough to break loose, running drops shed
   * beads and swallow what they cross, the wiper (if any) pushes what its blade swept since the last step, and the
   * finest residue dries. `evaporate` (m/s): every drop dries by this much too (a windscreen drying after the rain,
   * glassDrying)
   */
  step(dt: number, newDrops: number, sizeScale: number, f: DropForces, wiper: WiperSweep | null, evaporate = 0): void {
    // A step of no time: only the blades' sweep (a frame between two steps that the blade moved in)
    if (dt <= 0) {
      if (wiper) {
        this.applyWiper(wiper);
        this.compact(0);
      }
      return;
    }
    this.rebuildGrid();
    const W = this.width;
    const H = this.height;
    const visor = this.kind === "visor";
    // Landing rain: mostly fine drops with a few larger ones
    let n = Math.floor(newDrops);
    if (this.rand() < newDrops - n) n++;
    for (let k = 0; k < n; k++) {
      const s = this.rand();
      const r = (visor ? 0.0015 + 0.0035 * s * s : 0.0014 + 0.002 * s * s * s) * sizeScale;
      this.add(this.rand() * W, this.rand() * H, r);
    }

    const end = this.count;
    const xs = this.x;
    const ys = this.y;
    const rs = this.r;
    const pins = this.pin;
    const dead = this.dead;
    const air2 = AIR * f.airMs * f.airMs;
    const windy = f.airMs > 0.5;
    for (let i = 0; i < end; i++) {
      if (dead[i]) continue;
      const r = rs[i];
      const rMm = r * 1000;
      let ax = f.ax;
      let ay = f.ay;
      if (windy) {
        const push = air2 / (rMm > 0.2 ? rMm : 0.2);
        if (visor) {
          // Out from the middle of the view, and up
          const dx = xs[i] - W * 0.5;
          const dy = ys[i] - H * 0.45;
          const d = Math.sqrt(dx * dx + dy * dy) + 0.02;
          ax += push * (dx / d) * 0.8;
          ay += push * ((dy / d) * 0.8 + 0.35);
        } else {
          // Up the glass, fanning radially outward towards the A-pillars at speed
          const side = (xs[i] / W - 0.5) * 2;
          const up = ys[i] / H;
          ax += push * side * (0.22 + 0.65 * up);
          ay += push;
        }
      }
      const a2 = ax * ax + ay * ay;
      const moving = this.vx[i] !== 0 || this.vy[i] !== 0;
      const hold = (PIN * pins[i] * (moving ? 0.76 : 1)) / (rMm * rMm);
      if (a2 > hold * hold) {
        const a = Math.sqrt(a2);
        let speed = Math.min(MAX_DROP_SPEED, MOBILITY * (a - hold) * rMm);
        if (visor) speed = Math.min(MAX_DROP_SPEED * 2, speed * 3);
        const ux = ax / a;
        const uy = ay / a;
        // Fast smooth spatial meander along the drop's track (zero trig overhead in the CPU hot loop)
        const ph = ys[i] * 4.2 + i * 0.17;
        const fph = ph - Math.floor(ph);
        const wander = (Math.abs(fph * 2 - 1) - 0.5) * 0.28;
        const vx = (ux - uy * wander) * speed;
        const vy = (uy + ux * wander) * speed;
        this.vx[i] = vx;
        this.vy[i] = vy;
        const px = this.x[i];
        const py = this.y[i];
        this.x[i] = px + vx * dt;
        this.y[i] = py + vy * dt;
        const moved = speed * dt;
        this.run[i] += moved;
        // A bead left behind every few radii run: the trail; it costs the running drop its volume. Beads too small to
        // see are left to the fine-bead layer
        const rb = r * (0.28 + 0.16 * this.rand());
        if (!visor && this.run[i] > 3.2 * r && rb > R_TRAIL_MIN && this.count < this.capacity) {
          this.run[i] = 0;
          const j = this.count++;
          this.x[j] = px;
          this.y[j] = py;
          this.r[j] = rb;
          this.vx[j] = 0;
          this.vy[j] = 0;
          this.pin[j] = 0.8 + 0.8 * this.rand();
          this.run[j] = 0;
          this.dead[j] = 0;
          this.cellOf[j] = -1;
          this.r[i] = Math.cbrt(Math.max(0, r ** 3 - rb ** 3));
        }
        // Stick-slip: the glass holds harder or softer as the drop meets clean or wet patches
        if (this.rand() < moved * 60) this.pin[i] = 0.6 + 0.8 * this.rand();
        // Swallow what it runs into
        const hit = this.findOverlap(this.x[i], this.y[i], this.r[i], i);
        if (hit >= 0 && hit < end && !this.dead[hit] && hit !== i) {
          this.absorb(i, this.x[hit], this.y[hit], this.r[hit]);
          this.dead[hit] = 1;
        }
      } else if (this.vx[i] !== 0 || this.vy[i] !== 0) {
        this.vx[i] = 0;
        this.vy[i] = 0;
      }
    }

    if (wiper) this.applyWiper(wiper);
    this.compact((visor ? 0.0004 : R_DRY_M_S) * dt, evaporate * dt);
  }

  /**
   * Dries the finest residue by `dry` (m) and every drop by `evaporate` (m), drops what left the glass or merged into
   * another, and compacts
   */
  private compact(dry: number, evaporate = 0): void {
    const visor = this.kind === "visor";
    const W = this.width;
    const H = this.height;
    let w = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.dead[i]) continue;
      let r = this.r[i];
      r -= r < R_TRAIL_MIN || visor ? Math.max(dry, evaporate) : evaporate;
      const x = this.x[i];
      const y = this.y[i];
      if (r < R_MIN || x < -r || x > W + r || y < -r || y > H + r) continue;
      if (w !== i) {
        this.x[w] = x;
        this.y[w] = y;
        this.vx[w] = this.vx[i];
        this.vy[w] = this.vy[i];
        this.pin[w] = this.pin[i];
        this.run[w] = this.run[i];
      }
      this.r[w] = r;
      this.dead[w] = 0;
      w++;
    }
    this.count = w;
  }

  /**
   * The blades swept from `fromDeg` to `toDeg` about each pivot since the last step: every drop in the swept band is
   * carried to just ahead of the blade, and the drops riding the blade merge where they bunch up, so a line of beads
   * builds along it and is left at the end of the stroke. A few fine traces stay behind the rubber.
   */
  private applyWiper(wp: WiperSweep): void {
    const d0 = THREE.MathUtils.degToRad(wp.fromDeg);
    const d1 = THREE.MathUtils.degToRad(wp.toDeg);
    if (Math.abs(d1 - d0) < 1e-5) return;
    const lo = Math.min(d0, d1);
    const hi = Math.max(d0, d1);
    const dir = Math.sign(d1 - d0);
    // A drop riding the blade leaves a fine trace about once a stroke whatever the frame rate: the chance goes with the
    // angle swept (3 % per 4 degrees, a 60 Hz step's sweep at mid-stroke)
    const traceChance = Math.min(0.5, (0.03 * Math.abs(wp.toDeg - wp.fromDeg)) / 4);
    // A bin per 5 mm of blade: drops riding the same stretch of rubber merge into one bead
    const binM = 0.005;
    for (const [px, py] of wp.pivots) {
      const bins = new Map<number, number>();
      // Traces left this stroke are appended past `end` and stay where they were left
      const end = this.count;
      for (let i = 0; i < end; i++) {
        if (this.dead[i]) continue;
        const dx = this.x[i] - px;
        const dy = this.y[i] - py;
        const rho = Math.sqrt(dx * dx + dy * dy);
        if (rho < wp.inner - 0.01 || rho > wp.outer + this.r[i]) continue;
        let ang = Math.atan2(dy, dx);
        if (ang < -Math.PI / 2) ang += Math.PI * 2;
        if (ang < lo - 0.002 || ang > hi + 0.002) continue;
        if (this.rand() < traceChance && this.r[i] > 0.0006 && this.count < this.capacity) {
          // A fine trace left by the rubber where the drop was; the drop rides on
          const rt = Math.min(0.00035, this.r[i] * 0.3);
          const j = this.count++;
          this.x[j] = this.x[i];
          this.y[j] = this.y[i];
          this.r[j] = rt;
          this.vx[j] = 0;
          this.vy[j] = 0;
          this.pin[j] = 1.4;
          this.run[j] = 0;
          this.dead[j] = 0;
          this.r[i] = Math.cbrt(this.r[i] ** 3 - rt ** 3);
        }
        const lead = d1 + dir * (0.01 + this.r[i] / Math.max(0.05, rho));
        const rr = Math.min(rho, wp.outer);
        this.x[i] = px + Math.cos(lead) * rr;
        this.y[i] = py + Math.sin(lead) * rr;
        this.vx[i] = 0;
        this.vy[i] = 0;
        const bin = Math.floor(rho / binM);
        const into = bins.get(bin);
        if (into === undefined) bins.set(bin, i);
        else {
          this.absorb(into, this.x[i], this.y[i], this.r[i]);
          this.dead[i] = 1;
        }
      }
    }
  }
}

/**
 * A car's velocity and acceleration in its own frame (m/s, m/s², smoothed) from its drawn pose frame to frame, as the
 * drops on its glass feel them. The velocity is smoothed in the world's frame and the acceleration is that smoothed
 * velocity's derivative, so cornering (the velocity turning) counts as well as braking, at any frame rate.
 */
export class ChassisMotion {
  readonly velocity = new THREE.Vector3();
  readonly acceleration = new THREE.Vector3();
  private readonly worldVel = new THREE.Vector3();
  private readonly prevPos = new THREE.Vector3();
  private hasPrev = false;
  private primed = false;
  /** The pose jumped this update (a reset, a seek) */
  jumped = false;

  update(matrixWorld: THREE.Matrix4, dt: number): void {
    this.jumped = false;
    const pos = _m1v.setFromMatrixPosition(matrixWorld);
    if (!this.hasPrev || dt <= 0) {
      this.prevPos.copy(pos);
      this.hasPrev = true;
      return;
    }
    const vWorld = _m2v.subVectors(pos, this.prevPos).divideScalar(dt);
    this.prevPos.copy(pos);
    // A teleport (reset, replay seek) is not a speed
    if (vWorld.lengthSq() > 120 * 120) {
      this.primed = false;
      this.jumped = true;
      return;
    }
    // The first speed seen is taken as it is (no acceleration from standing to it)
    if (!this.primed) {
      this.primed = true;
      this.worldVel.copy(vWorld);
    }
    const before = _m3v.copy(this.worldVel);
    this.worldVel.lerp(vWorld, 1 - Math.exp(-dt * 12));
    const aWorld = before.subVectors(this.worldVel, before).divideScalar(dt);
    _mq.setFromRotationMatrix(matrixWorld).invert();
    this.velocity.copy(this.worldVel).applyQuaternion(_mq);
    const aLocal = aWorld.applyQuaternion(_mq).multiplyScalar(FELT_ACC_GAIN).clampLength(0, FELT_ACC_MAX);
    this.acceleration.lerp(aLocal, 1 - Math.exp(-dt * 6));
  }
}
const _m1v = new THREE.Vector3();
const _m2v = new THREE.Vector3();
const _m3v = new THREE.Vector3();
const _mq = new THREE.Quaternion();

/** The blades' sweep over the last step, in the field's own coordinates (m) */
export interface WiperSweep {
  pivots: readonly (readonly [number, number])[];
  inner: number;
  outer: number;
  fromDeg: number;
  toDeg: number;
}

/** Wetness cells of the fine-bead layer (m): about one bead of the finer grid each */
const WET_CELL_M = 0.012;

/**
 * How wet each patch of the glass is (0..1, 12 mm cells), for the fine beads too small and too many to simulate one
 * by one: rain wets it, the air at speed dries it, and the wiper blade wipes it dry and re-seeds its bead pattern (a
 * generation count per cell, so the beads that form again after a stroke are not the ones it wiped). Uploaded each
 * frame as a small RG8 texture (wetness, generation), linearly filtered: the fine beads read the wetness where each bead
 * sits, between cells, so a wiped arc's edge is no 12 mm staircase (the generation is read at a texel's middle).
 */
export class WetnessGrid {
  cols = 1;
  rows = 1;
  wet = new Float32Array(1);
  /** The wettest cell after the last step */
  maxWet = 0;
  private gen = new Uint8Array(1);
  private data = new Uint8Array(2);
  /** Per pivot: each cell's distance from it and angle about it, worked out once per size */
  private polar: { rho: Float32Array; ang: Float32Array; pivot: readonly [number, number] }[] = [];
  texture: THREE.DataTexture;

  constructor(
    public width: number,
    public height: number,
    private cellM = WET_CELL_M
  ) {
    this.texture = this.makeTexture();
    this.resize(width, height);
  }

  /** A coarser or finer grid (takes effect at once; the glass dries) */
  setCellSize(cellM: number): void {
    if (cellM === this.cellM) return;
    this.cellM = cellM;
    this.cols = 0;
    this.resize(this.width, this.height);
  }

  private makeTexture(): THREE.DataTexture {
    const t = new THREE.DataTexture(this.data, this.cols, this.rows, THREE.RGFormat, THREE.UnsignedByteType);
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const cols = Math.max(1, Math.ceil(width / this.cellM));
    const rows = Math.max(1, Math.ceil(height / this.cellM));
    if (cols !== this.cols || rows !== this.rows) {
      this.cols = cols;
      this.rows = rows;
      this.wet = new Float32Array(cols * rows);
      this.gen = new Uint8Array(cols * rows);
      this.data = new Uint8Array(cols * rows * 2);
      this.texture.dispose();
      this.texture = this.makeTexture();
    }
    this.polar = [];
  }

  clear(): void {
    this.wet.fill(0);
    this.maxWet = 0;
  }

  private polarFor(pivot: readonly [number, number]) {
    let p = this.polar.find((q) => q.pivot[0] === pivot[0] && q.pivot[1] === pivot[1]);
    if (p) return p;
    const n = this.cols * this.rows;
    const rho = new Float32Array(n);
    const ang = new Float32Array(n);
    const cw = this.width / this.cols;
    const ch = this.height / this.rows;
    for (let j = 0; j < this.rows; j++) {
      for (let i = 0; i < this.cols; i++) {
        const dx = (i + 0.5) * cw - pivot[0];
        const dy = (j + 0.5) * ch - pivot[1];
        let a = Math.atan2(dy, dx);
        if (a < -Math.PI / 2) a += Math.PI * 2;
        rho[j * this.cols + i] = Math.hypot(dx, dy);
        ang[j * this.cols + i] = a;
      }
    }
    p = { rho, ang, pivot };
    this.polar.push(p);
    return p;
  }

  /** Rain adds `gain` per second, the air takes `airLoss` of it per second, the blades wipe what they swept */
  step(dt: number, gain: number, airLoss: number, wiper: WiperSweep | null): void {
    const wet = this.wet;
    const add = gain * dt;
    const keep = Math.exp(-(airLoss + 0.01) * dt);
    for (let k = 0; k < wet.length; k++) {
      const v = wet[k] * keep + add;
      wet[k] = v < 1 ? v : 1;
    }
    if (wiper) {
      const d0 = THREE.MathUtils.degToRad(wiper.fromDeg);
      const d1 = THREE.MathUtils.degToRad(wiper.toDeg);
      for (const pivot of wiper.pivots) {
        const { rho, ang } = this.polarFor(pivot);
        const margin = this.cellM * 0.7;
        for (let k = 0; k < wet.length; k++) {
          const r = rho[k];
          if (r < wiper.inner - margin || r > wiper.outer + margin) continue;
          const pad = margin / Math.max(0.05, r);
          const a = ang[k];
          if (a < Math.min(d0, d1) - pad || a > Math.max(d0, d1) + pad) continue;
          if (wet[k] > 0.02) this.gen[k] = (this.gen[k] + 1) & 255;
          wet[k] = 0;
        }
      }
    }
  }

  /** Packs the grid into its texture (and finds the wettest cell) */
  upload(): void {
    const d = this.data;
    const wet = this.wet;
    const gen = this.gen;
    let most = 0;
    for (let k = 0; k < wet.length; k++) {
      const v = wet[k];
      if (v > most) most = v;
      d[k * 2] = (v * 255 + 0.5) | 0;
      d[k * 2 + 1] = gen[k];
    }
    this.maxWet = most;
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------------------
// GPU side
// ---------------------------------------------------------------------------

/*
 * The water map: per texel the height of the water there (R, a share of the largest drop) and its slope across and up
 * the glass (G, B; -1.8..1.8 mapped to 0..1). Drops and beads are drawn with a depth test that keeps the highest water
 * per texel, so overlapping drops keep the slope of the one on top and the glass reads one texel for its shading.
 */
const SLOPE_RANGE = 3.6;

const DROP_VERT = /* glsl */ `
attribute vec4 aDrop;   // x, y (m), radius (m), wobble seed
attribute vec2 aStretch; // run direction × elongation (0: a resting bead)
uniform vec2 uExtent;   // field width, height (m)
uniform float uRMax;
varying vec2 vLocal;
varying float vHeight;
varying float vTail;
varying vec2 vDir;
varying float vSeed;
void main() {
  vec2 dir = length(aStretch) > 1e-4 ? normalize(aStretch) : vec2(0.0, 1.0);
  float k = length(aStretch);
  // Right of the run direction: keeps the quad's winding (a mirrored quad is culled as a back face)
  vec2 side = vec2(dir.y, -dir.x);
  // The quad covers the bead and, for a running drop, a sleek rivulet tail behind it
  vec2 q = position.xy; // -1..1
  float along = q.y > 0.0 ? q.y : q.y * (1.0 + 1.85 * k);
  vec2 p = aDrop.xy + (side * q.x + dir * along) * aDrop.z * 1.12;
  vLocal = vec2(q.x, along) * 1.12;
  vTail = 1.0 + 1.85 * k;
  vHeight = aDrop.z / uRMax;
  vDir = dir;
  vSeed = aDrop.w * 12.566;
  gl_Position = vec4(p / uExtent * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** Writes one drop: height, slope, and the depth that keeps the highest water */
const WATER_OUT = /* glsl */ `
uniform float uReversed;
void writeWater(float h, vec2 slope) {
  gl_FragDepth = uReversed > 0.5 ? h : 1.0 - h;
  gl_FragColor = vec4(h, clamp(slope / ${SLOPE_RANGE.toFixed(1)} + 0.5, 0.0, 1.0), 1.0);
}
`;

const DROP_FRAG = /* glsl */ `
${WATER_OUT}
uniform float uSoft;
varying vec2 vLocal;
varying float vHeight;
varying float vTail;
varying vec2 vDir;
varying float vSeed;
void main() {
  // A plump organic cap in front, drawn out into a sleek tapering tail behind a running drop
  bool tail = vLocal.y < 0.0;
  float sa = tail ? vTail : 1.0;
  float sb = tail ? 1.0 / (1.0 + 0.72 * (-vLocal.y / vTail)) : 1.0;
  float a = vLocal.y / sa;
  float b = vLocal.x / sb;
  float ang = atan(b, a);
  float wobbleAmt = 1.0 / vTail;
  float lobe = 1.0 + (0.065 * cos(2.0 * ang + vSeed) + 0.045 * sin(3.0 * ang - 1.7 * vSeed)) * wobbleAmt;
  float d2 = (a * a + b * b) / (lobe * lobe);
  if (d2 >= 1.0) discard;
  // Spherical-cap meniscus dome: smooth crown, steep refracting rim, soft edge AA
  float hard = 1.0 - d2;
  float dome = sqrt(max(0.0, hard));
  float edgeAA = smoothstep(1.0, 0.86, d2);
  float h = vHeight * 0.76 * mix(dome * edgeAA, hard * hard, uSoft);
  float invDome = 1.0 / sqrt(max(0.16, hard));
  float slopeGain = mix(-0.78 * invDome, -2.4 * hard, uSoft);
  vec2 local = slopeGain * vec2(b / sb, a / sa);
  vec2 side = vec2(vDir.y, -vDir.x);
  writeWater(h, side * local.x + vDir * local.y);
}
`;

/**
 * Sparse, crisp fine beads (drawn at the drops' scale): two well-spaced pearl grids so clear glass shows between beads
 * instead of sandy static
 */
const MICRO_FRAG = /* glsl */ `
${WATER_OUT}
uniform sampler2D uWet;
uniform vec2 uWetSize;
uniform vec2 uExtent;
uniform float uRMax;
varying vec2 vUv;
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// Height (x) and slope (yz) of the cell's bead at p, or zero
vec3 bead(vec2 p, float cellM, float salt, float share) {
  vec2 cell = floor(p / cellM);
  vec2 at = floor((cell + 0.5) * cellM / uExtent * uWetSize) + 0.5;
  vec2 wg = texture2D(uWet, at / uWetSize).rg;
  float gen = floor(wg.g * 255.0 + 0.5);
  vec2 seed = cell + vec2(gen * 17.13 + salt, gen * 31.71 - salt);
  float r = cellM * (0.16 + 0.22 * hash12(seed + 7.7)) * (0.7 + 0.3 * wg.r);
  vec2 jitter = vec2(hash12(seed + 3.1), hash12(seed + 11.3)) - 0.5;
  vec2 c = (cell + 0.5 + jitter * (1.0 - 2.0 * r / cellM)) * cellM;
  if (hash12(seed) > texture2D(uWet, c / uExtent).r * share) return vec3(0.0);
  vec2 d = (p - c) / r;
  float d2 = dot(d, d);
  if (d2 >= 1.0) return vec3(0.0);
  float dome = sqrt(max(0.0, 1.0 - d2));
  float invDome = 1.0 / sqrt(max(0.18, 1.0 - d2));
  return vec3(r / uRMax * 0.72 * dome * smoothstep(1.0, 0.84, d2), -0.76 * invDome * d);
}
void main() {
  vec2 p = vUv * uExtent;
  vec3 a = bead(p, 0.016, 0.0, 0.36);
  vec3 b = bead(p + 0.0063, 0.028, 51.7, 0.28);
  vec3 w = a.x >= b.x ? a : b;
  if (w.x <= 0.0) discard;
  writeWater(w.x, w.yz);
}
`;

const COPY_FRAG = /* glsl */ `
uniform sampler2D tInput;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(tInput, vUv).rgb, 1.0);
}
`;

const COPY_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Shared by the glass and the visor: refraction through a drop from the water map's height and slope */
const WATER_SHADE = /* glsl */ `
uniform sampler2D uWater;
uniform sampler2D uScene;
uniform vec2 uViewport;
uniform float uRefract;
uniform vec3 uSky;
// The windscreen's water map against the screen (y up): screen per map unit across and up (xy, zw) and back, and
// whether to keep the view through a drop on the glass (the windscreen's: 1)
uniform vec4 uMapToScreen;
uniform vec4 uScreenToMap;
uniform float uKeepOnGlass;
// Height (x), slope across (y) and up (z) the glass at uv
vec3 waterAt(vec2 uv) {
  vec4 t = texture2D(uWater, uv);
  return vec3(t.r, (t.gb - 0.5) * ${SLOPE_RANGE.toFixed(1)});
}
// A screen offset from map place mapAt, shortened to stay on the glass: what a drop shows is the world through the
// windscreen, never the cabin round it (the frame copy has the roof above the glass and the pillars beside it). Not
// above 0.85 of the map's height: the roof's edge hides the top of the glass from the driver
vec2 keepOnGlass(vec2 off, vec2 mapAt) {
  if (uKeepOnGlass < 0.5) return off;
  vec2 m = clamp(mapAt + mat2(uScreenToMap.xy, uScreenToMap.zw) * off, vec2(0.04, 0.0), vec2(0.96, 0.85));
  return mat2(uMapToScreen.xy, uMapToScreen.zw) * (m - mapAt);
}
// The scene through a drop: convex-lens inverted refraction, thin crisp meniscus, luminous lower-rim caustic, and glossy specular catchlight
vec4 shadeDrop(vec3 w, vec2 dirU, vec2 dirV, float edge0, float edge1, float lookDown, vec2 mapAt) {
  vec3 nT = normalize(vec3(-w.y, -w.z, 1.0));
  vec2 screenUv = gl_FragCoord.xy / uViewport;
  vec2 off = (dirU * -nT.x + dirV * -nT.y) * uRefract * clamp(w.x * 2.8, 0.45, 1.0);
  off.y = off.y < 0.0 ? off.y * lookDown : off.y;
  vec3 seen = texture2D(uScene, clamp(screenUv + keepOnGlass(off, mapAt), vec2(0.001), vec2(0.999))).rgb;
  vec3 above = texture2D(uScene, clamp(screenUv + keepOnGlass(dirV * uRefract * 1.6, mapAt), vec2(0.001), vec2(0.999))).rgb;
  float slope = clamp(length(nT.xy), 0.0, 1.0);
  float rimDark = 0.98 - 0.34 * smoothstep(0.62, 0.92, slope);
  vec3 col = seen * rimDark;
  vec3 lit = max(above, uSky * 1.35);
  float caustic = pow(clamp(-nT.y * 1.18 + 0.12, 0.0, 1.0), 2.4) * smoothstep(0.18, 0.65, slope);
  float fresnel = pow(1.0 - clamp(nT.z, 0.0, 1.0), 3.0);
  vec3 L1 = normalize(vec3(0.22, 0.64, 0.74));
  vec3 L2 = normalize(vec3(-0.35, 0.55, 0.76));
  float spec = 1.35 * pow(clamp(dot(nT, L1), 0.0, 1.0), 64.0) + 0.2 * pow(clamp(dot(nT, L2), 0.0, 1.0), 18.0);
  col = mix(col, lit, 0.54 * caustic) + lit * (0.32 * fresnel + spec);
  float cover = smoothstep(edge0, edge1, w.x);
  return vec4(col, cover);
}
`;

const GLASS_VERT = /* glsl */ `
uniform mat4 uMeshToChassis;
uniform vec3 uOrigin;
uniform vec3 uAxisU;
uniform vec3 uAxisV;
uniform vec3 uAxisN;
uniform vec4 uRect; // uMin, vMin, 1/width, 1/height
varying vec2 vMap;
varying float vPlane;
varying float vFacing;
void main() {
  vec3 pc = (uMeshToChassis * vec4(position, 1.0)).xyz;
  vec3 nc = normalize(mat3(uMeshToChassis) * normal);
  vec3 d = pc - uOrigin;
  vMap = vec2((dot(d, uAxisU) - uRect.x) * uRect.z, (dot(d, uAxisV) - uRect.y) * uRect.w);
  vPlane = dot(d, uAxisN);
  vFacing = abs(dot(nc, uAxisN));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const GLASS_FRAG = /* glsl */ `
${WATER_SHADE}
uniform vec2 uDirU;
uniform vec2 uDirV;
uniform vec2 uExtent;
uniform vec4 uBladeA; // pivot x, y (m), angle (rad), on
uniform vec4 uBladeB;
uniform vec4 uBladeShape; // inner, outer reach (m), blade half width, arm half width (m)
uniform vec4 uWipe; // this stroke's start and the blade now (rad), the blade's mean angular speed (rad/s)
// 1: the draw of the blade's film alone (no depth written: the clouds and haze still reach the sky through it); 0: the
// water's and the blade's (their depth written, so those passes leave them alone)
uniform float uFilmPass;
uniform vec3 uBladeColor;
varying vec2 vMap;
varying float vPlane;
varying float vFacing;

float bladeCover(vec4 blade, vec2 p, float aa) {
  if (blade.w < 0.5) return 0.0;
  vec2 dir = vec2(cos(blade.z), sin(blade.z));
  vec2 rel = p - blade.xy;
  float t = dot(rel, dir);
  float s = dir.x * rel.y - dir.y * rel.x;
  // The rubber along the outer reach, and the arm from the pivot, a little behind the blade
  float rubber = (1.0 - smoothstep(uBladeShape.z - aa, uBladeShape.z + aa, abs(s)))
    * step(uBladeShape.x, t) * step(t, uBladeShape.y);
  float armT = clamp(t / max(0.01, 0.6 * uBladeShape.y), 0.0, 1.0);
  float arm = (1.0 - smoothstep(uBladeShape.w - aa, uBladeShape.w + aa, abs(s + uBladeShape.w * 1.6 * armT)))
    * step(0.0, t) * step(t, 0.6 * uBladeShape.y);
  return max(rubber, arm);
}

// The thin film the rubber leaves behind it on this stroke, beading up again within a fraction of a second, in faint
// streaks along the blade (fixed places on the rubber)
float bladeTrail(vec4 blade, vec2 p) {
  if (blade.w < 0.5) return 0.0;
  vec2 rel = p - blade.xy;
  float rho = length(rel);
  if (rho < uBladeShape.x || rho > uBladeShape.y) return 0.0;
  float ang = atan(rel.y, rel.x);
  if (ang < -1.5707963) ang += 6.2831853;
  float stroke = uWipe.y - uWipe.x;
  float behind = (uWipe.y - ang) * sign(stroke);
  if (behind <= 0.0 || behind > abs(stroke)) return 0.0;
  float ageS = behind / max(uWipe.z, 0.05);
  float streak = 0.55 + 0.45 * fract(sin(floor(rho * 160.0) * 91.7) * 43758.5);
  return exp(-ageS / 0.2) * streak;
}

void main() {
  if (vFacing < 0.5 || abs(vPlane) > 0.16) discard;
  if (vMap.x < 0.0 || vMap.y < 0.0 || vMap.x > 1.0 || vMap.y > 1.0) discard;
  vec2 p = vMap * uExtent;
  float aa = max(fwidth(p.x), fwidth(p.y)) * 0.75;
  float blade = max(bladeCover(uBladeA, p, aa), bladeCover(uBladeB, p, aa));
  float trail = max(bladeTrail(uBladeA, p), bladeTrail(uBladeB, p));
  vec3 w = waterAt(vMap);
  if (uFilmPass > 0.5) {
    // The film where there is neither water nor blade: the view through it a touch smeared across the streaks and
    // dimmed, a faint sheen of the sky on it
    if (trail < 0.05 || w.x >= 0.004 || blade >= 0.01) discard;
    vec2 screenUv = gl_FragCoord.xy / uViewport;
    vec3 film = texture2D(uScene, clamp(screenUv + uDirV * 0.004 * trail, vec2(0.001), vec2(0.999))).rgb * 0.96 + uSky * 0.04;
    gl_FragColor = vec4(film, trail * 0.28);
    return;
  }
  if (w.x < 0.004 && blade < 0.01) discard;
  vec4 drop = shadeDrop(w, uDirU, uDirV, 0.008, 0.045, mix(0.25, 1.0, smoothstep(0.3, 0.6, vMap.y)), vMap);
  float a = max(drop.a, blade);
  if (a < 0.12) discard;
  gl_FragColor = vec4(mix(drop.rgb, uBladeColor, blade), a);
}
`;

const VISOR_VERT = /* glsl */ `
uniform float uNearZ;
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, uNearZ, 1.0);
}
`;

const VISOR_FRAG = /* glsl */ `
${WATER_SHADE}
varying vec2 vUv;
void main() {
  vec3 w = waterAt(vUv);
  if (w.x < 0.01) discard;
  vec4 drop = shadeDrop(w, vec2(1.0, 0.0), vec2(0.0, 1.0), 0.02, 0.35, 0.5, vUv);
  // Out of focus this close to the eye: a soft, slightly milky lens rather than a crisp bead
  vec3 col = mix(drop.rgb, drop.rgb * 0.9 + uSky * 0.06, 0.5);
  float a = drop.a * 0.85;
  if (a < 0.02) discard;
  gl_FragColor = vec4(col, a);
}
`;

/** Fullscreen triangle in clip space */
function fullscreenTriangle(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  return g;
}

const SIDE_VERT = /* glsl */ `
uniform mat4 uMeshToChassis;
varying vec3 vPc;
varying vec3 vNc;
void main() {
  vPc = (uMeshToChassis * vec4(position, 1.0)).xyz;
  vNc = mat3(uMeshToChassis) * normal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/**
 * Drops on a side window, from a pattern in the glass (chassis metres back along the car and up): jittered cells with
 * a bead in some, the share growing with the glass's wetness; every row slides back at its own pace as the air pushes
 * the water along at speed, each bead drawn out into a streak ahead of it, where it came from
 */
const SIDE_FRAG = /* glsl */ `
${WATER_SHADE}
uniform vec2 uDirU;
uniform vec2 uDirV;
uniform float uSideWet;
uniform float uSideSlide;
uniform float uSideStretch;
uniform float uSideDetail;
varying vec3 vPc;
varying vec3 vNc;
float sideHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 sideDrops(vec2 pIn, float cell, float salt, float cover, float slideGain, float stretchGain, float heightScale) {
  float row = floor(pIn.y / cell);
  float speedVar = 0.55 + 0.9 * sideHash(vec2(row, salt));
  float sag = 0.12 / (1.0 + 0.9 * uSideStretch);
  float adv = uSideSlide * slideGain * speedVar;
  vec2 p = vec2(pIn.x - adv, pIn.y + adv * sag);
  vec2 id = floor(p / cell);
  if (sideHash(id + salt) > cover) return vec3(0.0);
  vec2 jitter = vec2(sideHash(id + salt + 3.1), sideHash(id + salt + 11.3)) - 0.5;
  float r = mix(0.14, 0.32, sideHash(id + salt + 7.7));
  vec2 d0 = (p / cell - id - 0.5 - jitter * (0.92 - 2.0 * r)) / r;
  float stretch = 1.0 + uSideStretch * stretchGain;
  bool tail = d0.x < 0.0;
  float dx = d0.x / (tail ? stretch : 1.0);
  float taper = tail ? 1.0 / (1.0 + 0.65 * (-d0.x / stretch)) : 1.0;
  float dy = d0.y / taper;
  float ang = atan(dy, dx);
  float seed = sideHash(id + salt + 19.7) * 6.283;
  float lobe = 1.0 + 0.07 * cos(2.0 * ang + seed) / stretch;
  float d2 = (dx * dx + dy * dy) / (lobe * lobe);
  if (d2 >= 1.0) return vec3(0.0);
  float dome = sqrt(max(0.0, 1.0 - d2));
  float invDome = 1.0 / sqrt(max(0.16, 1.0 - d2));
  float edgeAA = smoothstep(1.0, 0.84, d2);
  return vec3(dome * edgeAA * r * heightScale, -0.82 * invDome * vec2(dx, dy));
}
void main() {
  if (uSideWet <= 0.0 || abs(normalize(vNc).x) < ${SIDE_FACING.toFixed(2)}) discard;
  vec2 p = vec2(-vPc.z, vPc.y);
  vec3 w1 = sideDrops(p, 0.044, 0.0, 0.38 * uSideWet, 1.25, 1.35, 1.4);
  vec3 w2 = sideDrops(p + vec2(0.017, 0.011), 0.025, 37.3, 0.32 * uSideWet, 0.72, 0.9, 1.0);
  vec3 w = w1.x >= w2.x ? w1 : w2;
  if (uSideDetail > 0.5) {
    vec3 w3 = sideDrops(p + vec2(0.007, 0.005), 0.014, 83.1, 0.18 * uSideWet, 0.35, 0.45, 0.65);
    if (w3.x > w.x) w = w3;
  }
  if (w.x <= 0.0) discard;
  vec4 drop = shadeDrop(vec3(w.x * 2.4, w.yz), uDirU, uDirV, 0.01, 0.1, 1.0, vec2(0.5));
  if (drop.a < 0.1) discard;
  gl_FragColor = drop;
}
`;

export interface WindscreenWaterFrame {
  dt: number;
  /** Rain falling (0..1) and spray thrown up by the cars ahead (0..1) */
  rain: number;
  spray: number;
  mode: WaterMode;
  carId: CarId;
  /** The sprung body of the car whose glass it is, and its driver's eye in that body's space */
  chassis: THREE.Object3D;
  eye: THREE.Vector3 | null;
  camera: THREE.Camera;
  /** Wiper phase 0..1 (0 parked) and whether they run */
  wiperPhase: number;
  /** Sky brightness 0..1 */
  light: number;
  /** True when the car carries its own 3D animated wiper clip (no blade is drawn on the glass for it) */
  has3dWiper?: boolean;
}

interface GlassProxy {
  source: THREE.Mesh;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
}

/**
 * The composer pass for water on the glass (see the header). Disabled (skipped by the composer) whenever there is
 * nothing to draw: dry glass, a chase view, VR.
 */
export class WindscreenWaterPass extends Pass {
  private quality: GraphicsQuality = "high";
  /** The water meshes, in the main scene */
  private readonly group = new THREE.Group();
  private readonly dropScene = new THREE.Scene();
  private readonly dropCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  /** WebGL: the water meshes' own scene (drawn by render(), not the scene render), and the frame copy's */
  private readonly waterScene = new THREE.Scene();
  private readonly copyScene = new THREE.Scene();
  private readonly copyMaterial = new THREE.ShaderMaterial({
    vertexShader: COPY_VERT,
    fragmentShader: COPY_FRAG,
    uniforms: { tInput: { value: null } },
    depthTest: false,
    depthWrite: false,
  });
  /** The view the water was last updated for (render() draws it with this camera) */
  private viewCamera: THREE.Camera | null = null;
  private readonly dropMaterial: THREE.Material;
  private dropGeometry: THREE.InstancedBufferGeometry;
  private dropAttr: THREE.InstancedBufferAttribute;
  private stretchAttr: THREE.InstancedBufferAttribute;
  private waterTarget: THREE.RenderTarget;
  private visorTarget: THREE.RenderTarget;
  private sceneTarget: THREE.RenderTarget;
  private readonly visorMesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  private readonly visorDropMaterial: THREE.Material;
  private field: DropletField;
  private readonly visorField = new DropletField(VISOR_DROP_BUDGET, VISOR_HEIGHT * 1.78, VISOR_HEIGHT, "visor");
  private readonly wetGrid = new WetnessGrid(1.4, 0.7);
  private readonly microMaterial: THREE.Material;
  /** Each material's uniforms: the GLSL's, which a WebGPU node material reads too */
  private readonly uniformsOf = new WeakMap<THREE.Material, FxUniforms>();
  private readonly microMesh: THREE.Mesh;
  private glass: WindscreenGlass | null = null;
  private sideGlass: SideGlass[] = [];
  private glassFor: THREE.Object3D | null = null;
  private glassCar: CarId | null = null;
  private glassScanMs = -Infinity;
  private glassScans = 0;
  private proxies: GlassProxy[] = [];
  /** The side windows' drops, drawn on their own glass */
  private sideProxies: GlassProxy[] = [];
  /** How wet the side windows are (0..1), how far their beads have slid back (m), how drawn out they are */
  private sideWet = 0;
  private sideSlide = 0;
  private sideStretch = 0;
  /** The driven car's own wiper, swept by the phase in every view (null: none, the glass shader draws a blade) */
  private modelWiper: ModelWiperRig | null = null;
  private modeNow: WaterMode = "off";
  private wiper: WiperSpec | null = null;
  /** The blade angle and phase the water was last swept to (null: not yet: the next frame starts from there) */
  private wiperDeg = 0;
  private sweptPhase: number | null = null;
  /** For the blade's trail: this stroke's start and the blade now (rad), its mean angular speed (rad/s) */
  private readonly wipe = new THREE.Vector4();
  private wiperPhaseRate = 0;
  private wiperPhaseShown = 0;
  private readonly motion = new ChassisMotion();
  private readonly chassisVel = this.motion.velocity;
  private readonly chassisAcc = this.motion.acceleration;
  private viewport = new THREE.Vector2(1, 1);
  private readonly bladeColor = new THREE.Color(0.012, 0.012, 0.013);
  private readonly sky = new THREE.Color();
  private activeSince = -1;
  private pendingDt = 0;
  /** Whether the drops stepped this frame (the water map is redrawn only then) */
  private mapDirty = true;
  /** The blade where it is drawn this frame (the drops' sweep follows it at their own step rate) */
  private wiperDegNow = 0;
  private chassis: THREE.Object3D | null = null;
  /** Whether the renderer's depth runs reversed (the water maps' highest-water test writes depth to match) */
  private reversedDepth: THREE.IUniform<number>;
  /** The CPU drops' mesh in the water map's scene */
  private readonly cpuDrops: THREE.Mesh;
  /** Ultra's GPU drops: the kit's builder (null: off), the drops once built, and seconds of water left to show */
  private rainGlassFactory: ((opts: RainGlassOptions) => RainGlassGpu | null) | null = null;
  private rainGlass: RainGlassGpu | null = null;
  private rainGlassTried = false;
  private ultraWaterS = 0;
  /** Seconds since the windscreen last saw rain or spray (glassDrying) */
  private glassDryS = 0;
  /** Ultra's glass extras' values, shared by every glass proxy's material (effects.ts glass) */
  private readonly ultra = {
    uUltra: { value: 0 },
    uNight: { value: 0 },
    uMist: { value: 0 },
    uDirt: { value: 0 },
    uBugs: { value: 0 },
    uWipeArc: { value: new THREE.Vector2() },
    uVisorDirt: { value: 0 },
    uVisorBugs: { value: 0 },
    uTear: { value: 0 },
  };
  /** Dirt and bugs gathered on the windscreen and the visor (0-1), and the tear-off running (s left) */
  private glassDirt = 0;
  private glassBugs = 0;
  private visorDirt = 0;
  private visorBugs = 0;
  private tearS = 0;
  private tearAsked = false;
  private forcedGrimeSet = false;

  constructor(
    private readonly host: THREE.Scene,
    /** On a WebGPU session: the kit's node materials (effects-gpu.ts) */
    private readonly gpu?: WindscreenGpu
  ) {
    super("WindscreenWaterPass");
    this.needsSwap = false;
    this.enabled = false;
    this.group.name = "windscreen-water";
    this.group.matrixAutoUpdate = false;
    // WebGPU: in the scene's own render; WebGL: drawn by this pass after the frame's copy
    if (gpu) host.add(this.group);
    else {
      this.waterScene.add(this.group);
      this.copyScene.matrixWorldAutoUpdate = false;
      const copy = new THREE.Mesh(fullscreenTriangle(), this.copyMaterial);
      copy.frustumCulled = false;
      this.copyScene.add(copy);
      // The water's depth is in the scene buffer after this pass (three resolves it again), and the clouds read that
      // buffer's own depth texture (golden-hour-environment.ts syncPassRouting): no composer depth copy after it
      this.needsDepthBlit = false;
    }
    this.dropScene.matrixWorldAutoUpdate = false;
    this.field = new DropletField(WINDSCREEN_DROP_BUDGET.high, 1.4, 0.7);

    const quad = new THREE.PlaneGeometry(2, 2);
    this.dropGeometry = new THREE.InstancedBufferGeometry();
    this.dropGeometry.index = quad.index;
    this.dropGeometry.setAttribute("position", quad.getAttribute("position"));
    this.dropAttr = new THREE.InstancedBufferAttribute(new Float32Array(WINDSCREEN_DROP_BUDGET.high * 4), 4);
    this.stretchAttr = new THREE.InstancedBufferAttribute(new Float32Array(WINDSCREEN_DROP_BUDGET.high * 2), 2);
    this.dropAttr.setUsage(THREE.DynamicDrawUsage);
    this.stretchAttr.setUsage(THREE.DynamicDrawUsage);
    this.dropGeometry.setAttribute("aDrop", this.dropAttr);
    this.dropGeometry.setAttribute("aStretch", this.stretchAttr);
    this.dropGeometry.instanceCount = 0;
    // The highest water wins each texel (WATER_OUT's depth): no blending
    const topWater = {
      blending: THREE.NoBlending,
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.LessEqualDepth,
    } as const;
    const reversed = { value: 1 };
    this.reversedDepth = reversed;
    // Constants the GLSL bakes in, for the WebGPU twins (an unused uniform is left out of the GLSL program)
    const slopeRange = { value: SLOPE_RANGE };
    this.dropMaterial = this.makeMaterial(
      "drop",
      DROP_VERT,
      DROP_FRAG,
      { uExtent: { value: new THREE.Vector2(1, 1) }, uRMax: { value: R_MAX_DRAWN }, uSoft: { value: 0 }, uReversed: reversed, uSlopeRange: slopeRange },
      topWater
    );
    this.visorDropMaterial = this.makeMaterial(
      "drop",
      DROP_VERT,
      DROP_FRAG,
      {
        uExtent: { value: new THREE.Vector2(VISOR_HEIGHT * 1.78, VISOR_HEIGHT) },
        uRMax: { value: VISOR_R_MAX },
        uSoft: { value: 1 },
        uReversed: reversed,
        uSlopeRange: slopeRange,
      },
      topWater
    );
    const drops = new THREE.Mesh(this.dropGeometry, this.dropMaterial);
    drops.frustumCulled = false;
    this.dropScene.add(drops);
    this.cpuDrops = drops;

    const tri = fullscreenTriangle();
    this.microMaterial = this.makeMaterial(
      "micro",
      COPY_VERT,
      MICRO_FRAG,
      {
        uWet: { value: this.wetGrid.texture },
        uWetSize: { value: new THREE.Vector2(this.wetGrid.cols, this.wetGrid.rows) },
        uExtent: { value: new THREE.Vector2(1.4, 0.7) },
        uRMax: { value: R_MAX_DRAWN },
        uReversed: reversed,
        uSlopeRange: slopeRange,
      },
      topWater
    );
    this.microMesh = new THREE.Mesh(tri, this.microMaterial);
    this.microMesh.frustumCulled = false;
    this.microMesh.visible = false;
    this.dropScene.add(this.microMesh);

    // The water maps: RGBA8 (height, slope) with a depth buffer for the highest-water test; the scene copy keeps the
    // frame's linear HDR
    const rt = (w: number, h: number, hdr: boolean) => {
      const options = {
        type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
        depthBuffer: !hdr,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      };
      // The WebGPU renderer takes plain render targets (WebGLRenderTarget is WebGL's own)
      return this.gpu ? new THREE.RenderTarget(w, h, options) : new THREE.WebGLRenderTarget(w, h, options);
    };
    const [mw, mh] = WATER_MAP_SIZE.high;
    this.waterTarget = rt(mw, mh, false);
    this.visorTarget = rt(VISOR_MAP_SIZE[0], VISOR_MAP_SIZE[1], false);
    this.sceneTarget = rt(2, 2, true);

    this.visorMesh = new THREE.Mesh(
      tri,
      this.makeMaterial("visor", VISOR_VERT, VISOR_FRAG, this.waterUniforms(this.visorTarget, 0.05, { uNearZ: { value: 1 }, ...(gpu ? this.ultra : {}) }), {
        transparent: true,
        // Depth writes need the test on: always passes, and the drops then keep the clouds and haze off them
        depthTest: true,
        depthFunc: THREE.AlwaysDepth,
        depthWrite: true,
      })
    );
    this.visorMesh.frustumCulled = false;
    // View camera only, drawn after everything else in the scene (it is in front of everything)
    this.visorMesh.layers.set(DETAIL_LAYER);
    this.visorMesh.renderOrder = 10000;
    this.visorMesh.visible = false;
    this.group.add(this.visorMesh);
  }

  /** A water material: the GLSL on WebGL, the kit's node twin on WebGPU, both over the same uniforms */
  private makeMaterial(
    kind: keyof WindscreenGpu,
    vertexShader: string,
    fragmentShader: string,
    uniforms: FxUniforms,
    params: THREE.MaterialParameters
  ): THREE.Material {
    const material = this.gpu ? this.gpu[kind](uniforms, params) : new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, ...params });
    this.uniformsOf.set(material, uniforms);
    return material;
  }

  private u(material: THREE.Material): FxUniforms {
    return this.uniformsOf.get(material)!;
  }

  /** The uniforms both water materials share */
  private waterUniforms(
    target: THREE.RenderTarget,
    refract: number,
    extra: Record<string, THREE.IUniform> = {}
  ): Record<string, THREE.IUniform> {
    return {
      uWater: { value: target.texture },
      uScene: { value: this.sceneTarget?.texture ?? null },
      uViewport: { value: this.viewport },
      uRefract: { value: refract },
      uSky: { value: this.sky },
      uSlopeRange: { value: SLOPE_RANGE },
      uMapToScreen: { value: new THREE.Vector4(1, 0, 0, 1) },
      uScreenToMap: { value: new THREE.Vector4(1, 0, 0, 1) },
      uKeepOnGlass: { value: 0 },
      ...extra,
    };
  }

  setQuality(quality: GraphicsQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    const [mw, mh] = WATER_MAP_SIZE[quality];
    this.waterTarget.setSize(mw, mh);
    this.field = new DropletField(WINDSCREEN_DROP_BUDGET[quality], this.field.width, this.field.height);
    this.wetGrid.setCellSize(quality === "low" ? WET_CELL_LOW_M : WET_CELL_M);
    for (const p of this.proxies) this.syncGlassUniforms(this.u(p.mesh.material));
    this.activeSince = -1;
    this.setSize(this.viewport.x, this.viewport.y);
  }

  /**
   * Ultra's glass on or off (`factory`: the WebGPU kit's builder, null for off). The proxies are rebuilt so their
   * material reads the extras' switch; the GPU drops are built the first time the windscreen is wet
   */
  setUltraGlass(factory: ((opts: RainGlassOptions) => RainGlassGpu | null) | null): void {
    if (factory === this.rainGlassFactory) return;
    const wasOn = this.rainGlassFactory !== null;
    this.rainGlassFactory = factory;
    if (!factory) this.ultra.uUltra.value = 0;
    this.activeSince = -1;
    // The glass's material is built with the extras or without them
    if (wasOn !== (factory !== null) && this.glass) this.buildProxies();
  }

  /** Whether Ultra's GPU drops draw the windscreen now */
  get ultraGlassOn(): boolean {
    return this.rainGlass !== null && this.rainGlassFactory !== null;
  }

  /** Pulls a tear-off from the visor (its key): the water, dirt and bugs on it go with the layer */
  tearOff(): void {
    this.tearAsked = true;
  }

  private ensureRainGlass(): RainGlassGpu | null {
    if (!this.rainGlassFactory || !this.renderer) return null;
    if (!this.rainGlass && !this.rainGlassTried) {
      this.rainGlassTried = true;
      this.rainGlass = this.rainGlassFactory({ capacity: ULTRA_DROPS, reversed: this.reversedDepth, slopeRange: SLOPE_RANGE, rMax: R_MAX_DRAWN });
      if (this.rainGlass) {
        for (const m of this.rainGlass.meshes) {
          m.visible = false;
          this.dropScene.add(m);
        }
        if (this.glass) this.rainGlass.resize(this.glass.uMax - this.glass.uMin, this.glass.vMax - this.glass.vMin);
      }
    }
    return this.rainGlass;
  }

  override setSize(width: number, height: number): void {
    this.viewport.set(width, height);
  }

  /** Whether drops are on the glass now (for tests and the HUD) */
  get dropCount(): number {
    return this.modeNow === "visor" ? this.visorField.count : this.modeNow === "windscreen" ? this.field.count : 0;
  }

  private dropProxies(): void {
    for (const p of [...this.proxies, ...this.sideProxies]) {
      this.group.remove(p.mesh);
      p.mesh.material.dispose();
    }
    this.proxies = [];
    this.sideProxies = [];
    this.releaseModelWiper();
  }

  /** Takes the car's own wiper over from its model (spec.modelWiper), when the model carries one where the spec says */
  private rigModelWiper(chassis: THREE.Object3D): void {
    this.releaseModelWiper();
    if (!this.glass || !this.wiper?.modelWiper) return;
    const heights = new GlassHeights(this.glass, chassis);
    const found = findModelWiper(chassis, this.glass, this.wiper, heights);
    if (found.length === 0) return;
    const rig = new ModelWiperRig(chassis, this.glass, this.wiper, found, heights);
    if (rig.intact) this.modelWiper = rig;
    else rig.release();
  }

  private releaseModelWiper(): void {
    this.modelWiper?.release();
    this.modelWiper = null;
  }

  private syncGlassUniforms(u: FxUniforms): void {
    const g = this.glass;
    if (!g) return;
    const w = g.uMax - g.uMin;
    const h = g.vMax - g.vMin;
    u.uOrigin.value.copy(g.origin);
    u.uAxisU.value.copy(g.axisU);
    u.uAxisV.value.copy(g.axisV);
    u.uAxisN.value.copy(g.axisN);
    u.uRect.value.set(g.uMin, g.vMin, 1 / w, 1 / h);
    u.uExtent.value.set(w, h);
  }

  private buildProxies(): void {
    this.dropProxies();
    const g = this.glass;
    if (!g) return;
    for (const source of g.meshes) {
      const glassUniforms: FxUniforms = {
          ...this.waterUniforms(this.waterTarget, 0.2),
          uMeshToChassis: { value: new THREE.Matrix4() },
          uOrigin: { value: new THREE.Vector3() },
          uAxisU: { value: new THREE.Vector3() },
          uAxisV: { value: new THREE.Vector3() },
          uAxisN: { value: new THREE.Vector3() },
          uRect: { value: new THREE.Vector4() },
          uExtent: { value: new THREE.Vector2() },
          uDirU: { value: new THREE.Vector2(1, 0) },
          uDirV: { value: new THREE.Vector2(0, 1) },
          uBladeA: { value: new THREE.Vector4() },
          uBladeB: { value: new THREE.Vector4() },
          uBladeShape: { value: new THREE.Vector4() },
          uWipe: { value: new THREE.Vector4() },
          uFilmPass: { value: 0 },
          uBladeColor: { value: this.bladeColor },
          // Ultra's extras (the WebGPU glass builds them only when handed these; WebGL's GLSL has none)
          ...(this.gpu && this.rainGlassFactory ? this.ultra : {}),
      };
      const mat = this.makeMaterial("glass", GLASS_VERT, GLASS_FRAG, glassUniforms, {
        transparent: true,
        depthTest: true,
        depthWrite: true,
        side: g.side,
        // Just in front of the glass it lies on
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
      });
      // Depth-writing drops and blade must also write the windscreen's own velocity so TAAU does not reproject them with the rushing road behind the glass
      mat.userData.writeVelocity = true;
      this.syncGlassUniforms(glassUniforms);
      const mesh = new THREE.Mesh(source.geometry, mat);
      mesh.name = "windscreen-water-glass";
      mesh.matrixAutoUpdate = false;
      mesh.matrixWorldAutoUpdate = false;
      // It takes the glass's pose as it is drawn (the scene has just brought the car's matrices up to this frame)
      mesh.frustumCulled = false;
      mesh.onBeforeRender = () => mesh.matrixWorld.copy(source.matrixWorld);
      mesh.renderOrder = WATER_RENDER_ORDER;
      mesh.layers.set(DETAIL_LAYER);
      this.group.add(mesh);
      this.proxies.push({ source, mesh });
      // The blade's film, drawn again over the same glass without depth (the same shader: the uniforms shared but the
      // pass's switch), just after it
      const filmUniforms: FxUniforms = { ...glassUniforms, uFilmPass: { value: 1 } };
      const filmMat = this.makeMaterial("glass", GLASS_VERT, GLASS_FRAG, filmUniforms, {
        transparent: true,
        depthTest: true,
        depthWrite: false,
        side: g.side,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
      });
      const film = new THREE.Mesh(source.geometry, filmMat);
      film.name = "windscreen-water-film";
      film.matrixAutoUpdate = false;
      film.matrixWorldAutoUpdate = false;
      film.frustumCulled = false;
      film.onBeforeRender = () => film.matrixWorld.copy(source.matrixWorld);
      film.renderOrder = WATER_RENDER_ORDER + 1;
      film.layers.set(DETAIL_LAYER);
      this.group.add(film);
      this.proxies.push({ source, mesh: film });
    }
    for (const { mesh: source, side } of this.sideGlass) {
      const sideUniforms: FxUniforms = {
          ...this.waterUniforms(this.waterTarget, 0.15),
          uMeshToChassis: { value: new THREE.Matrix4() },
          uDirU: { value: new THREE.Vector2(1, 0) },
          uDirV: { value: new THREE.Vector2(0, 1) },
          uSideWet: { value: 0 },
          uSideSlide: { value: 0 },
          uSideStretch: { value: 0 },
          uSideDetail: { value: 1 },
          uSideFacing: { value: SIDE_FACING },
      };
      const mat = this.makeMaterial("side", SIDE_VERT, SIDE_FRAG, sideUniforms, {
        transparent: true,
        depthTest: true,
        depthWrite: true,
        side,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
      });
      mat.userData.writeVelocity = true;
      const mesh = new THREE.Mesh(source.geometry, mat);
      mesh.name = "windscreen-water-side";
      mesh.matrixAutoUpdate = false;
      mesh.matrixWorldAutoUpdate = false;
      mesh.frustumCulled = false;
      mesh.onBeforeRender = () => mesh.matrixWorld.copy(source.matrixWorld);
      mesh.renderOrder = WATER_RENDER_ORDER;
      mesh.layers.set(DETAIL_LAYER);
      this.group.add(mesh);
      this.sideProxies.push({ source, mesh });
    }
  }

  /** Finds (or re-finds after a car change or a late model load) the windscreen of the car being driven */
  private ensureGlass(f: WindscreenWaterFrame, nowMs: number): boolean {
    const same = this.glassFor === f.chassis && this.glassCar === f.carId;
    if (same && this.glass) return true;
    // A model still loading is looked at again each second, for a few seconds; one with no windscreen is left alone
    if (same && (nowMs - this.glassScanMs < 1000 || this.glassScans >= GLASS_SCAN_TRIES)) return false;
    this.glassScans = same ? this.glassScans + 1 : 1;
    this.glassFor = f.chassis;
    this.glassCar = f.carId;
    this.glassScanMs = nowMs;
    this.glass = f.eye ? findWindscreenGlass(f.chassis, f.eye) : null;
    this.sideGlass = this.glass && f.eye ? findSideGlass(f.chassis, f.eye) : [];
    this.wiper = wiperSpecFor(f.carId);
    // Specs park the blade towards the car's left; a driver sitting on the left has it park towards the passenger
    if (this.wiper && f.eye && f.eye.x > 0.05) this.wiper = mirrorWiper(this.wiper);
    this.buildProxies();
    if (!f.has3dWiper) this.rigModelWiper(f.chassis);
    if (this.glass) {
      const w = this.glass.uMax - this.glass.uMin;
      const h = this.glass.vMax - this.glass.vMin;
      this.field.resize(w, h);
      this.field.clear();
      this.wetGrid.resize(w, h);
      this.wetGrid.clear();
      this.rainGlass?.resize(w, h);
      (this.u(this.microMaterial).uExtent.value as THREE.Vector2).set(w, h);
      this.activeSince = -1;
    }
    return this.glass !== null;
  }

  /** No water on the glass: the drops, the wet film and the side windows (a session whose weather starts over) */
  clearWater(): void {
    this.field.clear();
    this.visorField.clear();
    this.wetGrid.clear();
    this.sideWet = 0;
  }

  /** Per drawn frame, before the composer renders */
  update(f: WindscreenWaterFrame): void {
    const nowMs = performance.now();
    const dt = Math.min(0.1, Math.max(0, f.dt));
    // Bring the car and camera world matrices up to the current frame before measuring motion or syncing proxies,
    // otherwise proxy uniforms and VelocityNode see last frame's car pose against this frame's camera
    f.chassis.updateWorldMatrix(true, true);
    f.camera.updateMatrixWorld();
    this.trackChassis(f.chassis, dt);
    const wet = f.rain > 0.01 || f.spray > 0.02;
    let mode = f.mode;
    // A car whose model's own wiper is swept here (not by a clip of its own) has its glass found in every view once
    // the wipers first move: the wiper is seen from outside too
    const sweepsOwn = carHasOwnWiper(f.carId) && !f.has3dWiper && (this.modelWiper !== null || f.wiperPhase > 0);
    const glassFound = mode === "windscreen" || sweepsOwn ? this.ensureGlass(f, nowMs) : false;
    if (mode === "windscreen" && !glassFound) mode = "off";
    if (this.modelWiper && f.has3dWiper) this.releaseModelWiper();
    if (glassFound && this.modelWiper && this.wiper) {
      // Something gave its meshes new geometry since (a shadow's lighter copy): taken over again
      if (!this.modelWiper.intact) this.rigModelWiper(f.chassis);
      this.modelWiper?.setAngle(wiperBladeDeg(this.wiper, f.wiperPhase));
    }
    const field = mode === "visor" ? this.visorField : this.field;
    // Ultra: the GPU's drops on the windscreen, and the glass's and visor's extras
    const extras = this.rainGlassFactory !== null;
    this.ultra.uUltra.value = extras ? 1 : 0;
    const gpuDrops = mode === "windscreen" && extras ? this.ensureRainGlass() : null;
    if (extras) this.stepGrime(f, mode, dt);
    else if (this.tearAsked) {
      // Below Ultra a tear-off takes the visor's water with it at once
      if (mode === "visor") this.visorField.clear();
      this.tearAsked = false;
    }
    if (mode !== this.modeNow) {
      this.modeNow = mode;
      this.activeSince = -1;
    }
    // Another car now (a swap, a replay's focus): let go of the last one's glass
    if (this.glassFor && this.glassFor !== f.chassis && mode !== "windscreen") {
      this.glassDirt = this.glassBugs = 0;
      this.dropProxies();
      this.glass = null;
      this.sideGlass = [];
      this.glassFor = null;
      this.glassCar = null;
    }
    // The side windows: wet within a few seconds of rain, dry over a quarter of a minute; at speed the air slides the
    // beads back along the glass and draws them out
    const air = Math.max(0, this.chassisVel.z);
    // (fewer beads hold on at speed: the air takes them)
    const sideTarget =
      mode === "windscreen" ? THREE.MathUtils.clamp(1.3 * f.rain + 0.8 * f.spray, 0, 1) * (1 - 0.4 * THREE.MathUtils.smoothstep(air, 20, 60)) : 0;
    this.sideWet += (sideTarget - this.sideWet) * (1 - Math.exp(-dt / (sideTarget > this.sideWet ? 3 : 15)));
    if (this.sideWet < 0.005) this.sideWet = sideTarget > 0 ? this.sideWet : 0;
    this.sideSlide = (this.sideSlide + dt * 0.9 * THREE.MathUtils.smoothstep(air, 8, 45)) % 10000;
    this.sideStretch = 2.5 * THREE.MathUtils.smoothstep(air, 12, 50);
    this.ultraWaterS = wet ? 180 : Math.max(0, this.ultraWaterS - dt);
    this.glassDryS = wet ? 0 : this.glassDryS + dt;
    const grime =
      extras && (mode === "windscreen" ? this.glassDirt + this.glassBugs > 0.01 : this.visorDirt + this.visorBugs > 0.01 || this.tearS > 0);
    const water =
      field.count > 0 ||
      grime ||
      (mode === "windscreen" && (this.wetGrid.maxWet > 0.01 || this.sideWet > 0.01 || (gpuDrops !== null && this.ultraWaterS > 0)));
    if (mode === "off" || (!wet && !water)) {
      this.enabled = false;
      this.visorMesh.visible = false;
      for (const p of this.proxies) p.mesh.visible = false;
      for (const p of this.sideProxies) p.mesh.visible = false;
      return;
    }
    // A floor for the drops' gathered light where the view above them is dark (the cabin roof)
    this.sky.setRGB(0.55, 0.6, 0.68).multiplyScalar(0.05 + 0.3 * THREE.MathUtils.clamp(f.light, 0, 1));
    // Coming into the view in the rain: the glass is already as wet as it would be by now
    const prime = this.activeSince < 0 && wet;
    this.activeSince = nowMs;
    // Fixed steps (the blade is still drawn where it is every frame)
    const stepS = 1 / (this.quality === "low" ? LOW_STEP_HZ : STEP_HZ);
    this.pendingDt += dt;
    let steps = prime ? 24 : Math.floor(this.pendingDt / stepS + 1e-6);
    // Primed glass is swept from where the blade is now
    if (prime) this.sweptPhase = null;
    if (prime) this.pendingDt = 0;
    else {
      this.pendingDt -= steps * stepS;
      if (steps > MAX_STEPS_PER_FRAME) {
        steps = MAX_STEPS_PER_FRAME;
        this.pendingDt = 0;
      }
    }
    // The blades' sweep since the last frame, every frame (not only on a step): the water is wiped up to where the
    // blade is drawn, at any frame rate
    const sweeps = mode === "windscreen" ? this.frameSweeps(f.wiperPhase) : [];
    if (mode === "windscreen" && this.wiper) {
      const spec = this.wiper;
      // The phase's rate, smoothed (a stroke wrapping to park is not a jump back)
      if (dt > 0 && this.sweptPhase !== null) {
        const dPhase = (((f.wiperPhase - this.wiperPhaseShown) % 1) + 1) % 1;
        this.wiperPhaseRate += (dPhase / dt - this.wiperPhaseRate) * Math.min(1, dt * 8);
      }
      this.wiperPhaseShown = f.wiperPhase;
      this.wiperDegNow = wiperBladeDeg(spec, f.wiperPhase);
      this.wipe.set(
        THREE.MathUtils.degToRad(wiperStrokeStartDeg(spec, f.wiperPhase)),
        THREE.MathUtils.degToRad(this.wiperDegNow),
        // The blade's mean angular speed: twice its sweep a turn (out and back), four times for a centred one
        THREE.MathUtils.degToRad(Math.abs(spec.sweepDeg) * 2 * wiperTurns(spec).length * this.wiperPhaseRate),
        0
      );
    }
    const stepped = steps > 0 || sweeps.length > 0;
    // A running drop is drawn where it has run to by this frame, every frame it runs: drawn only where the last step
    // left it, it stands still between steps and jumps on (by a frame's 0, 1 or 2 steps, unevenly, at a frame rate the
    // steps don't divide), which at speed, with the air driving drops up the glass, reads as a flicker
    const running = !gpuDrops && field.anyRunning(RUN_DRAWN_MS);
    this.mapDirty = stepped || running;
    if (stepped) {
      const stepDt = prime ? 0.1 : stepS;
      if (prime && gpuDrops) gpuDrops.clear();
      for (let s = 0; s < steps; s++) {
        if (mode === "visor") this.stepVisor(stepDt, f);
        else this.stepWindscreen(stepDt, f, gpuDrops, s === steps - 1 && sweeps.length === 1 ? sweeps[0] : null);
      }
      // The sweep rides on the frame's last step; with none this frame, or a stroke turning round in it (two sweeps,
      // one each way), each sweep is a step of no time
      if (!(steps > 0 && sweeps.length === 1)) for (const sweep of sweeps) this.stepWindscreen(0, f, gpuDrops, sweep);
      if (gpuDrops) this.dropGeometry.instanceCount = 0;
      if (mode === "windscreen" && !gpuDrops) {
        this.wetGrid.upload();
        const mu = this.u(this.microMaterial);
        mu.uWet.value = this.wetGrid.texture;
        (mu.uWetSize.value as THREE.Vector2).set(this.wetGrid.cols, this.wetGrid.rows);
      }
    }
    if (this.mapDirty && !gpuDrops) {
      const ahead = Math.min(this.pendingDt, stepS);
      this.uploadDrops(field, mode === "visor" ? VISOR_R_MAX : R_MAX_DRAWN, mode === "visor" ? 1 : DRAW_SCALE, ahead);
    }
    this.microMesh.visible = mode === "windscreen" && !gpuDrops;
    for (const m of this.rainGlass?.meshes ?? []) m.visible = gpuDrops !== null;
    if (mode === "visor") {
      this.visorMesh.visible = true;
      for (const p of this.proxies) p.mesh.visible = false;
      for (const p of this.sideProxies) p.mesh.visible = false;
    } else {
      this.visorMesh.visible = false;
      for (const p of this.proxies) p.mesh.visible = p.source.visible !== false;
      for (const p of this.sideProxies) p.mesh.visible = p.source.visible !== false && this.sideWet > 0.01;
    }
    this.chassis = f.chassis;
    this.viewCamera = f.camera;
    // A blade is drawn on the glass only for a car with no wiper of its own (a 3D clip's, or its model's taken over)
    if (mode === "windscreen" && this.glass) this.syncProxies(f.camera, f.chassis, Boolean(f.has3dWiper) || this.modelWiper !== null);
    if (this.mapDirty) this.renderMap();
    this.enabled = true;
  }

  /**
   * WebGPU: the windscreen in the rain for one frame, for the loading's warm-up (the returned function dries it and
   * hides it again): the glass found, its water proxies made and shown (the scene's see-through pass), Ultra's GPU
   * drops stepped, the drops drawn into the water map, and the frame's copy for them drawn by the warm-up's frame. Run
   * the way a cockpit frame in the rain runs it, so the pipelines are the ones that frame wants: three builds them for
   * what draws only, and each was built by the first cockpit frame in the rain (seven at once). `eye`: the cockpit's
   * eye point on `chassis` (null: no cockpit, nothing to do)
   */
  showForWarmUp(chassis: THREE.Object3D, carId: CarId, eye: THREE.Vector3 | null, camera: THREE.Camera, mode: WaterMode = "windscreen"): () => void {
    if ((mode === "windscreen" && !eye) || mode === "off" || !this.renderer) return () => {};
    const frame: WindscreenWaterFrame = { dt: 1 / 60, rain: 1, spray: 0, mode, carId, chassis, eye, camera, wiperPhase: 0, light: 0.5 };
    // What the frame in the rain leaves behind, put back after (a dry session's first cockpit view stays dry)
    const kept = { side: this.sideWet, ultraS: this.ultraWaterS, dryS: this.glassDryS, dirt: this.glassDirt, bugs: this.glassBugs, vDirt: this.visorDirt, vBugs: this.visorBugs };
    this.update(frame);
    const dry = () => {
      this.field.clear();
      this.visorField.clear();
      this.wetGrid.clear();
      this.rainGlass?.clear();
      this.sideWet = kept.side;
      this.ultraWaterS = kept.ultraS;
      this.glassDryS = kept.dryS;
      this.glassDirt = kept.dirt;
      this.glassBugs = kept.bugs;
      this.visorDirt = kept.vDirt;
      this.visorBugs = kept.vBugs;
      this.modeNow = "off";
      this.activeSince = -1;
    };
    if (this.modeNow !== mode) {
      dry();
      return () => {};
    }
    // The side windows' beads show once they have gathered (seconds): shown now
    for (const p of this.sideProxies) p.mesh.visible = p.source.visible !== false;
    return () => {
      this.update({ ...frame, dt: 0, rain: 0, mode: "off" });
      dry();
    };
  }

  /** Draws the drops (and fine beads) into the water map, before the frame's scene render reads it */
  private renderMap(): void {
    const renderer = this.renderer;
    if (!renderer) return;
    const prevTarget = renderer.getRenderTarget();
    const clear = renderer.getClearColor(_color);
    const clearAlpha = renderer.getClearAlpha();
    // Dry glass is no height and a level slope
    this.reversedDepth.value = depthReversed(renderer) ? 1 : 0;
    // Alpha 1: WebGL premultiplies the clear colour by its alpha, and dry glass at (0, 0, 0) read as a steep slope that
    // the linear filter bled into every drop's rim (nothing reads the map's alpha)
    renderer.setClearColor(_dryGlass, 1);
    renderer.setRenderTarget((this.modeNow === "visor" ? this.visorTarget : this.waterTarget) as THREE.WebGLRenderTarget);
    renderer.clear(true, true, false);
    const gpuDrops = this.modeNow === "windscreen" && this.ultraGlassOn;
    if (this.dropGeometry.instanceCount > 0 || this.microMesh.visible || gpuDrops) renderer.render(this.dropScene, this.dropCamera);
    renderer.setClearColor(clear, clearAlpha);
    renderer.setRenderTarget(prevTarget);
    this.u(this.visorMesh.material).uNearZ.value = this.reversedDepth.value > 0.5 ? 1 : -1;
  }

  private trackChassis(chassis: THREE.Object3D, dt: number): void {
    this.motion.update(chassis.matrixWorld, dt);
  }

  /**
   * The blades' sweeps from the phase last swept to `phase`, split where the stroke turns round (wiperTurns, and at
   * park), so a blade turning between two frames still wipes to the end of its stroke and leaves the water it pushed
   * there. Empty when the blades did not move (or there are none)
   */
  private frameSweeps(phase: number): WiperSweep[] {
    const spec = this.wiper;
    const prev = this.sweptPhase;
    this.sweptPhase = phase;
    if (!spec || prev === null || phase === prev) return [];
    const field = this.field;
    const h = field.height;
    const out: WiperSweep[] = [];
    const add = (a: number, b: number) => {
      const fromDeg = wiperBladeDeg(spec, a);
      const toDeg = wiperBladeDeg(spec, b);
      if (Math.abs(toDeg - fromDeg) < 1e-3) return;
      out.push({ pivots: spec.pivots.map(([px, py]) => [px * field.width, py * h] as const), inner: spec.inner * h, outer: spec.outer * h, fromDeg, toDeg });
      this.wiperDeg = toDeg;
    };
    const turns = wiperTurns(spec);
    const span = (a: number, b: number) => {
      let from = a;
      for (const t of turns) {
        if (from < t && b > t) {
          add(from, t);
          from = t;
        }
      }
      add(from, b);
    };
    // The phase runs up and wraps to 0 at park at the end of a stroke
    if (phase > prev) span(prev, phase);
    else {
      span(prev, 1);
      span(0, phase);
    }
    return out;
  }

  private stepWindscreen(dt: number, f: WindscreenWaterFrame, gpuDrops: RainGlassGpu | null, sweep: WiperSweep | null): void {
    const g = this.glass!;
    const field = this.field;
    const area = field.width * field.height;
    const fwd = Math.max(0, this.chassisVel.z);
    // Felt along the glass: gravity (world down in the chassis' frame) and the car's acceleration, reversed
    // Slightly amplified lateral G response so cornering noticeably sloshes running droplets across the windscreen
    _q.setFromRotationMatrix(f.chassis.matrixWorld).invert();
    const felt = _v1.set(0, -9.81, 0).applyQuaternion(_q).sub(this.chassisAcc);
    const forces: DropForces = { ax: felt.dot(g.axisU) * 1.65, ay: felt.dot(g.axisV), airMs: fwd };
    // The glass sweeps through the rain as the car drives: more lands at speed. The simulated drops are the larger
    // ones; the fine beads between them are the wetness grid's
    const rate = area * (f.rain * 60 * (1 + fwd / 14) + f.spray * 120);
    // Drops from the spray are finer than rain
    const sizeScale = f.spray > f.rain ? 0.7 : 1;
    // Fine beads: full in a couple of seconds of heavy rain standing still; the air thins them past ~150 km/h
    const airLoss = (fwd / 40) ** 2;
    const wetGain = f.rain * 0.45 * (1 + fwd / 14) + f.spray * 0.9;
    if (gpuDrops && this.renderer) {
      const wear = 0.35;
      gpuDrops.step(this.renderer, { dt, rate: rate * ULTRA_RATE_SCALE, sizeScale, ax: forces.ax, ay: forces.ay, airMs: fwd, wetGain, airLoss, sweep, wear });
      return;
    }
    const drying = glassDrying(this.glassDryS);
    field.step(dt, rate * dt, sizeScale, forces, sweep, drying.dropMs);
    this.wetGrid.step(dt, wetGain, airLoss + drying.filmPerS, sweep);
  }

  /**
   * Ultra: dirt and bugs on the glass in view (spray and dust gather, steady rain slowly washes; bugs splat at speed in
   * the dry), the night's share for the lights' streaks, the mist, and the visor's tear-offs
   */
  private stepGrime(f: WindscreenWaterFrame, mode: WaterMode, dt: number): void {
    const fwd = Math.max(0, this.chassisVel.z);
    const dry = f.rain < 0.02 && f.spray < 0.02;
    const dust = dry ? GLASS_DIRT_DUST * THREE.MathUtils.smoothstep(fwd, 10, 60) : 0;
    const gain = (f.spray * GLASS_DIRT_SPRAY + dust) * dt;
    const wash = Math.exp((-f.rain * dt) / 90);
    const bugs = dry ? ((GLASS_BUGS_PER_KM * fwd * dt) / 1000) * THREE.MathUtils.smoothstep(fwd, 15, 40) : 0;
    // A reset or a seek (the car jumped) starts from clean glass
    // Forced values (`?glassDirt=` / `?glassBugs=`) are where it starts, and again after a jump (a tear-off or the
    // wiper can still clear them)
    if (!this.forcedGrimeSet || this.motion.jumped) {
      this.forcedGrimeSet = true;
      this.glassDirt = this.visorDirt = FORCED_DIRT ?? 0;
      this.glassBugs = this.visorBugs = FORCED_BUGS ?? 0;
    }
    this.glassDirt = THREE.MathUtils.clamp(this.glassDirt * wash + gain, 0, 1);
    // Rain loosens bugs only slowly (the blade's sweep clears them, in the glass's shading)
    this.glassBugs = Math.min(1, this.glassBugs * Math.exp((-f.rain * dt) / 600) + bugs);
    if (mode === "visor") {
      this.visorDirt = THREE.MathUtils.clamp(this.visorDirt * Math.exp((-f.rain * dt) / 30) + gain * 1.5, 0, 1);
      this.visorBugs = Math.min(1, this.visorBugs + bugs * 0.6);
      // A tear-off: asked for, or by itself once the visor is this dirty (none while one is still coming off)
      const due = this.tearAsked || this.visorDirt + this.visorBugs * 0.5 > VISOR_AUTO_TEAR;
      if (due && this.tearS <= 0) this.tearS = TEAR_S;
    }
    this.tearAsked = false;
    if (this.tearS > 0) {
      this.tearS -= dt;
      if (this.tearS <= 0) {
        // The layer is off: a clean visor under it
        this.tearS = 0;
        this.visorDirt = 0;
        this.visorBugs = 0;
        this.visorField.clear();
      }
    }
    const u = this.ultra;
    u.uTear.value = this.tearS > 0 ? 1 - this.tearS / TEAR_S : 0;
    u.uDirt.value = this.glassDirt;
    u.uBugs.value = this.glassBugs;
    u.uVisorDirt.value = this.visorDirt;
    u.uVisorBugs.value = this.visorBugs;
    u.uNight.value = 1 - THREE.MathUtils.smoothstep(f.light, 0.03, 0.2);
    // Mist creeps in from the glass's edges in the rain, more standing still (less air through the cabin)
    u.uMist.value = THREE.MathUtils.clamp(f.rain * 1.2 + f.spray * 0.5, 0, 1) * (0.55 + 0.45 * (1 - THREE.MathUtils.smoothstep(fwd, 5, 40)));
    const spec = this.wiper;
    if (spec) {
      const [arcFrom, arcSpan] = wiperArcDeg(spec);
      u.uWipeArc.value.set(THREE.MathUtils.degToRad(arcFrom), THREE.MathUtils.degToRad(arcSpan));
    }
  }

  private stepVisor(dt: number, f: WindscreenWaterFrame): void {
    const field = this.visorField;
    const aspect = this.viewport.x / Math.max(1, this.viewport.y);
    if (Math.abs(field.width - aspect * VISOR_HEIGHT) > 0.001) {
      field.resize(aspect * VISOR_HEIGHT, VISOR_HEIGHT);
    }
    const fwd = Math.max(0, this.chassisVel.z);
    // A helmet visor faces forward: rain reaches it mostly as the car drives into it, and at speed the air sends the
    // drops across it in about half a second (the visor sits in the cockpit's slower air: a third of the car's speed)
    const rate = f.rain * (2 + fwd * 0.8) + f.spray * 20;
    field.step(dt, rate * dt, 1, { ax: 0, ay: -0.6, airMs: fwd * 0.33 }, null);
  }

  /** The drops for the water map, each where it has run to `ahead` seconds past the field's last step */
  private uploadDrops(field: DropletField, rMax: number, scale: number, ahead = 0): void {
    const n = Math.min(field.count, this.dropAttr.count);
    const d = this.dropAttr.array as Float32Array;
    const s = this.stretchAttr.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const vx = field.vx[i];
      const vy = field.vy[i];
      d[i * 4] = field.x[i] + vx * ahead;
      d[i * 4 + 1] = field.y[i] + vy * ahead;
      d[i * 4 + 2] = Math.min(field.r[i] * scale, rMax);
      d[i * 4 + 3] = field.pin[i];
      const sp = Math.sqrt(vx * vx + vy * vy);
      const k = Math.min(2.5, sp * 5);
      s[i * 2] = sp > 1e-4 ? (vx / sp) * k : 0;
      s[i * 2 + 1] = sp > 1e-4 ? (vy / sp) * k : 0;
    }
    this.dropAttr.clearUpdateRanges();
    this.dropAttr.addUpdateRange(0, n * 4);
    this.dropAttr.needsUpdate = true;
    this.stretchAttr.clearUpdateRanges();
    this.stretchAttr.addUpdateRange(0, n * 2);
    this.stretchAttr.needsUpdate = true;
    this.dropGeometry.instanceCount = n;
    const mat = field === this.visorField ? this.visorDropMaterial : this.dropMaterial;
    (this.u(mat).uExtent.value as THREE.Vector2).set(field.width, field.height);
    (this.dropScene.children[0] as THREE.Mesh).material = mat;
  }

  /**
   * The proxies' poses and the view-dependent uniforms. Runs in render(), after the scene pass has brought the world
   * matrices up to this frame: in update() they are last frame's, a car's length behind at racing speed
   */
  private syncProxies(camera: THREE.Camera, chassis: THREE.Object3D, ownWiper = false): void {
    const g = this.glass!;
    const chassisInv = _m1.copy(chassis.matrixWorld).invert();
    // Screen directions of the glass's own axes (for the refraction's offset)
    const toView = _m2.multiplyMatrices(camera.matrixWorldInverse, chassis.matrixWorld);
    const du = _v1.copy(g.axisU).transformDirection(toView);
    const dv = _v2.copy(g.axisV).transformDirection(toView);
    const duLen = Math.hypot(du.x, du.y) || 1;
    const dvLen = Math.hypot(dv.x, dv.y) || 1;
    const field = this.field;
    const blades = this.wiper?.pivots ?? [];
    const rad = THREE.MathUtils.degToRad(this.wiperDegNow);
    // The water map on screen (uv, y up), as an affine map fitted at its middle: screen per map unit across and up
    const viewProj = _m3.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(chassis.matrixWorld);
    const onScreen = (mx: number, my: number, out: THREE.Vector3) =>
      out
        .copy(g.origin)
        .addScaledVector(g.axisU, g.uMin + mx * (g.uMax - g.uMin))
        .addScaledVector(g.axisV, g.vMin + my * (g.vMax - g.vMin))
        .applyMatrix4(viewProj);
    const mid = onScreen(0.5, 0.5, _v3);
    const across = onScreen(0.6, 0.5, _v4).sub(mid).multiplyScalar(5);
    const upGlass = onScreen(0.5, 0.6, _v5).sub(mid).multiplyScalar(5);
    // NDC to uv halves them; the inverse of the 2 x 2 [across up]
    const a = across.x * 0.5;
    const b = across.y * 0.5;
    const c = upGlass.x * 0.5;
    const d = upGlass.y * 0.5;
    const det = a * d - b * c;
    const keep = Math.abs(det) > 1e-6 && mid.z < 1;
    for (const p of this.proxies) {
      const mesh = p.mesh;
      mesh.matrixWorld.copy(p.source.matrixWorld);
      const u = this.u(mesh.material);
      (u.uMeshToChassis.value as THREE.Matrix4).multiplyMatrices(chassisInv, p.source.matrixWorld);
      (u.uDirU.value as THREE.Vector2).set(du.x / duLen, du.y / duLen);
      (u.uDirV.value as THREE.Vector2).set(dv.x / dvLen, dv.y / dvLen);
      u.uScene.value = this.sceneTarget.texture;
      u.uKeepOnGlass.value = keep ? 1 : 0;
      if (keep) {
        (u.uMapToScreen.value as THREE.Vector4).set(a, b, c, d);
        (u.uScreenToMap.value as THREE.Vector4).set(d / det, -b / det, -c / det, a / det);
      }
      const spec = this.wiper;
      const setBlade = (v: THREE.Vector4, i: number) => {
        if (ownWiper || !spec || i >= blades.length) return v.set(0, 0, 0, 0);
        return v.set(blades[i][0] * field.width, blades[i][1] * field.height, rad, 1);
      };
      setBlade(u.uBladeA.value as THREE.Vector4, 0);
      setBlade(u.uBladeB.value as THREE.Vector4, 1);
      if (spec) (u.uBladeShape.value as THREE.Vector4).set(spec.inner * field.height, spec.outer * field.height, 0.011, 0.008);
      (u.uWipe.value as THREE.Vector4).copy(this.wipe);
    }
    if (this.sideProxies.length === 0) return;
    // The side glass's own axes on screen: back along the car (the way its beads slide) and up
    const back = _v1.set(0, 0, -1).transformDirection(toView);
    const up = _v2.set(0, 1, 0).transformDirection(toView);
    const backLen = Math.hypot(back.x, back.y) || 1;
    const upLen = Math.hypot(up.x, up.y) || 1;
    for (const p of this.sideProxies) {
      const mesh = p.mesh;
      mesh.matrixWorld.copy(p.source.matrixWorld);
      const u = this.u(mesh.material);
      (u.uMeshToChassis.value as THREE.Matrix4).multiplyMatrices(chassisInv, p.source.matrixWorld);
      (u.uDirU.value as THREE.Vector2).set(back.x / backLen, back.y / backLen);
      (u.uDirV.value as THREE.Vector2).set(up.x / upLen, up.y / upLen);
      u.uScene.value = this.sceneTarget.texture;
      u.uSideWet.value = this.sideWet;
      u.uSideSlide.value = this.sideSlide;
      u.uSideStretch.value = this.sideStretch;
      u.uSideDetail.value = this.quality === "low" ? 0 : 1;
    }
  }

  /**
   * WebGL, right after the scene render (and its ambient occlusion): a smaller copy of the frame for the water to
   * refract, then the water over the scene buffer with its depth. WebGPU draws the water in the scene render instead
   */
  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget | null): void {
    if (this.gpu || !inputBuffer || this.modeNow === "off" || !this.viewCamera) return;
    const w = Math.max(1, Math.round(inputBuffer.width * SCENE_COPY_SCALE[this.quality]));
    const h = Math.max(1, Math.round(inputBuffer.height * SCENE_COPY_SCALE[this.quality]));
    if (this.sceneTarget.width !== w || this.sceneTarget.height !== h) this.sceneTarget.setSize(w, h);
    this.copyMaterial.uniforms.tInput.value = inputBuffer.texture;
    renderer.setRenderTarget(this.sceneTarget as THREE.WebGLRenderTarget);
    renderer.render(this.copyScene, this.dropCamera);
    renderer.setRenderTarget(inputBuffer);
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.waterScene, this.viewCamera);
    renderer.autoClear = autoClear;
  }

  override dispose(): void {
    this.dropProxies();
    this.copyMaterial.dispose();
    this.waterTarget.dispose();
    this.visorTarget.dispose();
    this.sceneTarget.dispose();
    this.dropGeometry.dispose();
    this.dropMaterial.dispose();
    this.visorDropMaterial.dispose();
    this.microMaterial.dispose();
    this.wetGrid.dispose();
    this.visorMesh.material.dispose();
    this.visorMesh.geometry.dispose();
    this.group.removeFromParent();
    super.dispose();
  }
}

/** Whether the renderer's depth runs reversed: WebGL's depth state, or the WebGPU renderer's own flag */
function depthReversed(renderer: THREE.WebGLRenderer): boolean {
  const r = renderer as THREE.WebGLRenderer & { reversedDepthBuffer?: boolean };
  return r.state ? r.state.buffers.depth.getReversed() : r.reversedDepthBuffer === true;
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _m3 = new THREE.Matrix4();
const _color = new THREE.Color();
const _dryGlass = new THREE.Color(0, 0.5, 0.5);
