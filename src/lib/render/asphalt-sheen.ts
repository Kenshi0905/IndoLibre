import * as THREE from "three";
import { evaluateSampleLateralHeightM, type BuiltTrackData } from "@/lib/track-data";
import type { TrackSamplePoint } from "@/types/f1";
import { aiLineOffsetM } from "@/lib/sim/speed-profile";
import { topographicalPuddleFactor } from "@/lib/sim/weather";
import { applyNodePatch } from "./node-patches";
import { leverOn } from "./shader-levers";
import { SURFACE_DETAIL_GLSL, surfaceDetailUniforms, surfaceNodeArgs } from "./surface-detail";
import { patchShader, unrollSlot, type ShaderPatch } from "./shader-patch";
import { WET_BEAM_SLOTS, WET_LAMP_SLOTS, wetBeamUniforms, wetLampUniforms } from "./wet-road-lamps";
import { LOW_BEAM_LITE_GLSL } from "./headlight-profile";
import { CONE_OUTER_RAD } from "./opponent-beams";
import { LOW_BEAM_GAIN } from "./car-headlights";
import { WAKE_LIFE_S, WAKE_SLOTS, wakeUniforms } from "./wet-wakes";

/**
 * Rubbered-in racing line on the asphalt: a top-down world-XZ mask (white = rubber) drives roughness and a slight
 * darkening; the aggregate is the shared scanned asphalt detail (surface-detail.ts: normal and roughness, world space,
 * stochastically tiled). The mask is painted once per track on a 2D canvas, so the per-fragment cost is one texture
 * fetch plus the detail's two taps.
 *
 * Rain (setAsphaltWetness, setAsphaltStandingWater, setWetRoadProbe): water in the asphalt's pores darkens it; a film
 * of water then smooths it towards a gloss; standing water collects where the circuit's own water model pools it
 * (the mask's green channel) and turns to a near mirror with raindrop rings; and the wet road reflects the world round
 * the player's car (the cars' reflection probe) instead of the sky alone, with the lamps near the camera drawn out
 * into streaks on it (wet-road-lamps.ts). Dry, none of it runs.
 */

export interface RacingLineMask {
  /**
   * Red channel = rubber amount 0..1; green = how readily water stands there (puddleReliefAt), 0 off the road.
   * Canvas row 0 is the minimum Z edge (flipY is off).
   */
  texture: THREE.Texture;
  /** World XZ of the mask's minimum corner */
  worldMin: THREE.Vector2;
  /** World XZ extent covered by the mask (square) */
  worldSize: THREE.Vector2;
  /** The canvas it was painted on (none without a document): read back for the puddles' wakes (wet-wakes.ts) */
  canvas?: HTMLCanvasElement;
}

/** Margin around the racing line covered by the mask (m) */
const MASK_MARGIN_M = 40;
/**
 * Dry asphalt roughness off the racing line, a floor under the material's own value. The aggregate detail fades out
 * some tens of metres from the camera, so past that the road is one flat normal and this number alone sets its sheen.
 */
const DRY_ROUGHNESS = 0.86;
/**
 * Roughness on the rubbered-in line. It was 0.32: driving into a low sun, the line's GGX highlight came out tens of
 * times over the bloom threshold, a white streak down the road. 0.6 keeps a bright sheen into the sun.
 */
const RUBBER_ROUGHNESS = 0.6;
/** The rubbered line's albedo against the bare asphalt's */
const RUBBER_ALBEDO = 0.85;

/**
 * Standing water (mm, the weather's `waterMm`) at which the deepest hollows start to hold a puddle, and at which the
 * puddles stand at their fullest. Light rain (about 0.7 mm) leaves a few in the gutters; heavy rain (2.4 mm) floods
 * every hollow the circuit's water model finds; the drying preset (0.9 mm, half of it off the line) keeps some.
 */
export const PUDDLE_START_MM = 0.35;
export const PUDDLE_FULL_MM = 2.4;

/** wet-wakes.ts puddleShore in GLSL */
const PUDDLE_SHORE_GLSL = (level: string) => `max( 1.05 - 0.45 * ${level}, 1.25 - 5.45 * ${level} )`;

/** 0..1: how high standing water stands, from the weather's water depth (mm) */
export function standingWaterLevel(waterMm: number): number {
  if (!(waterMm > PUDDLE_START_MM)) return 0;
  return Math.min(1, (waterMm - PUDDLE_START_MM) / (PUDDLE_FULL_MM - PUDDLE_START_MM));
}

/**
 * How readily water stands at `latM` across the road at sample `s` (0 sheds it .. 1 pools it): the physics' own depth
 * factor (weather.ts topographicalPuddleFactor, which the tyres' aquaplaning reads), rescaled from its 0.55..1.55. So
 * the puddles show where the wheels find deeper water: the low side of a camber, the gutters along the kerbs, the
 * flat basins, and not on steep climbs or the high side of a banking.
 */
export function puddleReliefAt(s: TrackSamplePoint, latM: number): number {
  const f = topographicalPuddleFactor(s.s, latM, (s.bankingRad ?? 0) * (180 / Math.PI), (s.slopeSin ?? 0) * 100, (s.width ?? 15) * 0.5);
  return Math.min(1, Math.max(0, f - 0.55));
}

const maskCache = new WeakMap<BuiltTrackData, Map<string, RacingLineMask>>();

/**
 * How wet the asphalt looks, shared by every sheen material (one uniform object, so a single write reaches them all).
 * Off the line and on the rubbered line separately: the cars dry the line first.
 */
const wetUniforms = {
  uWetness: { value: 0 },
  uLineWetness: { value: 0 },
  uRainIntensity: { value: 0 },
  uWetTime: { value: 0 },
};
/** Standing water off the line and on it (standingWaterLevel), asphalt only */
const waterUniforms = {
  uWaterLevel: { value: 0 },
  uLineWaterLevel: { value: 0 },
};
/**
 * The world round the player's car, filmed by the cars' reflection probe (car-reflection-probe.ts), for the wet road
 * to reflect: its prefiltered cube map, where it was filmed from, its last mip level and its strength. With no probe
 * (Low, or before its first full turn) the wet road keeps the sky's environment map.
 */
const probeUniforms = {
  uWetProbe: { value: null as THREE.Texture | null },
  uWetProbeOn: { value: 0 },
  uWetProbePos: { value: new THREE.Vector3() },
  uWetProbeLod: { value: 5 },
  uWetProbeIntensity: { value: 1 },
};
/**
 * Shared across every patched asphalt material: `uAsphaltDetail` 0 on Low skips the wet fine noise and the raindrop
 * rings; `uPuddleQuality` is 0 on Low (no puddles: the road is wet, darker and glossy, but stands no water), 1 on Medium
 * (puddles with one layer of rings, none on the film) and 2 above (two layers, and faint rings on the film too)
 */
const qualityUniform = {
  uAsphaltDetail: { value: 1 },
  uPuddleQuality: { value: 2 },
};
/**
 * The track's state map (track-state-map.ts): what the cars have done to the road, in tiles of world XZ. `uStateIndex`
 * holds one texel per tile of the grid (red, green: the tile's slot in the atlas; blue: 1 where the tile is kept);
 * the atlas's channels are the rubber the tyres have laid (red), skid marks (green), dirt dragged onto the road (blue),
 * and marbles in the dry or the drying line in the wet (alpha, `uStateDrying`). Off (`uStateOn` 0): the static
 * racing-line mask alone, as before.
 */
const placeholderState = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
placeholderState.needsUpdate = true;
/** What the state map's textures fall back to while it is off */
export const placeholderStateTexture: THREE.Texture = placeholderState;
export const stateMapUniforms = {
  uStateOn: { value: 0 },
  uStateIndex: { value: placeholderState as THREE.Texture },
  uStateAtlas: { value: placeholderState as THREE.Texture },
  /** Grid's minimum world X, Z; tiles per metre; metres per atlas texel */
  uStateGrid: { value: new THREE.Vector4(0, 0, 1, 1) },
  /** Grid's size in tiles */
  uStateGridSize: { value: new THREE.Vector2(1, 1) },
  /** A tile's size in atlas texels; one over the atlas's size in texels (x, y) */
  uStateAtlasInfo: { value: new THREE.Vector3(1, 1, 1) },
  /** How strongly the static racing line shows under the laid rubber (the session's rubber, 0..1) */
  uStateRubber: { value: 1 },
  /** 1: the alpha channel is the drying line (wet); 0: marbles (dry) */
  uStateDrying: { value: 0 },
};

/** The same uniform objects, for other surfaces that get wet with the track (scenery-detail) */
export const sharedWetUniforms: Readonly<typeof wetUniforms> = wetUniforms;

/**
 * Turns the asphalt's fine wet noise and raindrop rings off on Low (saving procedural noise evaluations,
 * screen-space derivatives and normal perturbation per road pixel) while keeping the rubbered racing line
 * and wetness intact. The raindrop rings go with it.
 */
export function setAsphaltQuality(quality: "low" | "medium" | "high"): void {
  qualityUniform.uAsphaltDetail.value = quality === "low" ? 0 : 1;
  qualityUniform.uPuddleQuality.value = quality === "low" ? 0 : quality === "medium" ? 1 : 2;
}

/**
 * Wet look of the track surface (0 dry … 1 soaked): darker, glossier asphalt with grazing-angle reflections, and
 * animated raindrop rings when raining.
 */
export function setAsphaltWetness(offLine: number, onLine: number = offLine, rainIntensity: number = 0): void {
  wetUniforms.uWetness.value = Math.min(1, Math.max(0, offLine));
  wetUniforms.uLineWetness.value = Math.min(1, Math.max(0, onLine));
  wetUniforms.uRainIntensity.value = Math.min(1, Math.max(0, rainIntensity));
}

/** Standing water on the asphalt from the weather's water depth (mm), off the racing line and on it */
export function setAsphaltStandingWater(offLineMm: number, onLineMm: number = offLineMm): void {
  waterUniforms.uWaterLevel.value = standingWaterLevel(offLineMm);
  waterUniforms.uLineWaterLevel.value = standingWaterLevel(onLineMm);
}

/**
 * The reflection probe's map for the wet road (null: none, the sky's environment map is reflected), the point it was
 * filmed from and its strength (the scene's environment intensity, as the cars take it). Cheap: call every frame.
 */
export function setWetRoadProbe(texture: THREE.Texture | null, position: THREE.Vector3, intensity: number): void {
  const u = probeUniforms;
  u.uWetProbe.value = texture;
  u.uWetProbeOn.value = texture ? 1 : 0;
  if (!texture) return;
  u.uWetProbePos.value.copy(position);
  u.uWetProbeIntensity.value = intensity;
  // A prefiltered (PMREM) cube carries its mip levels in `mipmaps`; the last one is the roughest
  u.uWetProbeLod.value = Math.max(0, (texture.mipmaps?.length ?? 1) - 1);
}

/** Runs the raindrop ripples' clock; call every frame with the frame time (s), so they animate at frame rate */
export function advanceAsphaltRain(dt: number): void {
  if (!(Number.isFinite(dt) && dt > 0)) return;
  if (wetUniforms.uRainIntensity.value > 0.001) {
    // Not wrapped while the ripples show: their phase is time × a per-drop rate, so a wrap jumps them all at once
    wetUniforms.uWetTime.value += Math.min(0.1, dt);
    if (wetUniforms.uWetTime.value > 4 * 3600) wetUniforms.uWetTime.value = 0;
  } else {
    // No rain, no ripples drawn: the moment to bring the clock back to zero
    wetUniforms.uWetTime.value = 0;
  }
}

/** Racing line in world XZ, using the same lateral convention as the drawn racing line in scene-builder */
function racingLinePoints(track: BuiltTrackData): Array<{ x: number; z: number }> {
  return track.samples.map((s) => {
    const lat = aiLineOffsetM(s);
    return {
      x: s.position.x + s.binormal.x * lat,
      z: s.position.z + s.binormal.z * lat,
    };
  });
}

/** Strips across the road (and a metre past each edge, the gutters) the puddle relief is painted in */
const RELIEF_STRIPS = 24;
/** Past the asphalt's edge, the gutter along the kerb (m) */
const RELIEF_EDGE_M = 1.2;
/** Along the road, a strip is painted every this many metres (the relief changes over tens of metres) */
const RELIEF_STEP_M = 3;
/**
 * The road's own hollows, from the circuit's surface heights (the samples' cross-section profiles): a sag in the long
 * profile holds water when the road within SAG_WINDOW_M either side of a point stands higher than it, and a dip across
 * the road (the gutter by a raised kerb) when the surface within GUTTER_WINDOW_M either side does. The depths (m) under
 * that rim at which a hollow starts to hold a puddle and at which it holds it fully.
 */
const SAG_WINDOW_M = 9;
const GUTTER_WINDOW_M = 3;
const SAG_DEPTH_M = [0.004, 0.035] as const;
const GUTTER_DEPTH_M = [0.004, 0.03] as const;

const smooth01 = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Where water stands on the road, per circuit (worked out once, cheap): samples about RELIEF_STEP_M apart, and per
 * sample RELIEF_STRIPS values across the road and its gutters, 0 sheds water .. 1 pools it. Each is the physics' own
 * depth factor (puddleReliefAt), raised where the road's surface has a hollow: the visual puddles collect in the real
 * low spots too, while the tyres keep reading the physics' factor alone.
 */
export interface PuddleReliefGrid {
  /** The picked samples, in order */
  samples: TrackSamplePoint[];
  /** Half the width each sample's strips span (m): the asphalt's half width plus the gutter */
  halfWidthM: Float32Array;
  /** samples.length x RELIEF_STRIPS values, strip 0 at the left edge */
  values: Float32Array;
  /** Whether the last sample joins the first (a circuit; a hill climb's road ends) */
  closed: boolean;
}

const reliefCache = new WeakMap<readonly TrackSamplePoint[], PuddleReliefGrid>();

/** The road's puddle relief over the circuit (cached per sample array) */
export function puddleReliefGrid(samples: readonly TrackSamplePoint[]): PuddleReliefGrid {
  const cached = reliefCache.get(samples);
  if (cached) return cached;
  const picked: TrackSamplePoint[] = samples.length ? [samples[0]] : [];
  for (let i = 1; i < samples.length; i++) if (samples[i].s - picked[picked.length - 1].s >= RELIEF_STEP_M) picked.push(samples[i]);
  const n = picked.length;
  const S = RELIEF_STRIPS;
  const halfWidthM = new Float32Array(n);
  const heights = new Float32Array(n * S);
  const lats = new Float32Array(n * S);
  for (let i = 0; i < n; i++) {
    const p = picked[i];
    const ha = (p.width ?? 15) * 0.5 + RELIEF_EDGE_M;
    halfWidthM[i] = ha;
    for (let j = 0; j < S; j++) {
      const lat = (-1 + (2 * j + 1) / S) * ha;
      lats[i * S + j] = lat;
      heights[i * S + j] = evaluateSampleLateralHeightM(p, lat);
    }
  }
  const first = picked[0];
  const last = picked[n - 1];
  const closed = n > 2 && Math.hypot(first.position.x - last.position.x, first.position.z - last.position.z) <= 8 * RELIEF_STEP_M;
  const reach = Math.max(1, Math.round(SAG_WINDOW_M / RELIEF_STEP_M));
  const values = new Float32Array(n * S);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < S; j++) {
      const h = heights[i * S + j];
      const lat = lats[i * S + j];
      // Along the road: the highest point within reach behind and ahead (an open road's end lets the water away)
      let behind = -Infinity;
      let ahead = -Infinity;
      for (let k = 1; k <= reach; k++) {
        const b = i - k;
        const a = i + k;
        if (b >= 0 || closed) behind = Math.max(behind, heights[((b + n) % n) * S + j]);
        if (a < n || closed) ahead = Math.max(ahead, heights[(a % n) * S + j]);
      }
      const sagDepth = Math.max(0, Math.min(behind, ahead) - h);
      // Across it: the highest surface within reach to the left and to the right (past the strips, the profile itself)
      let left = -Infinity;
      let right = -Infinity;
      for (let d = 0.75; d <= GUTTER_WINDOW_M + 1e-6; d += 0.75) {
        left = Math.max(left, evaluateSampleLateralHeightM(picked[i], lat - d));
        right = Math.max(right, evaluateSampleLateralHeightM(picked[i], lat + d));
      }
      const gutterDepth = Math.max(0, Math.min(left, right) - h);
      const hollow = Math.max(smooth01(SAG_DEPTH_M[0], SAG_DEPTH_M[1], sagDepth), smooth01(GUTTER_DEPTH_M[0], GUTTER_DEPTH_M[1], gutterDepth));
      const physics = puddleReliefAt(picked[i], lat);
      const v = Math.max(physics, hollow * (0.7 + 0.3 * physics));
      values[i * S + j] = Number.isFinite(v) ? v : physics;
    }
  }
  const grid: PuddleReliefGrid = { samples: picked, halfWidthM, values, closed };
  reliefCache.set(samples, grid);
  return grid;
}

/**
 * The relief (0..1) at distance `sM` along the road and `latM` across it (nearest sample, strips blended), 0 off the
 * road and its gutters. For the puddles' wakes: where a wheel runs through standing water
 */
export function puddleReliefAtS(grid: PuddleReliefGrid, sM: number, latM: number): number {
  const { samples, values, halfWidthM } = grid;
  const n = samples.length;
  if (!n || !Number.isFinite(sM) || !Number.isFinite(latM)) return 0;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].s <= sM) lo = mid;
    else hi = mid;
  }
  const i = Math.abs(samples[hi].s - sM) < Math.abs(sM - samples[lo].s) ? hi : lo;
  const u = (latM / halfWidthM[i] + 1) * 0.5 * RELIEF_STRIPS - 0.5;
  if (u < -0.5 || u > RELIEF_STRIPS - 0.5) return 0;
  const j0 = Math.max(0, Math.min(RELIEF_STRIPS - 1, Math.floor(u)));
  const j1 = Math.min(RELIEF_STRIPS - 1, j0 + 1);
  const t = Math.min(1, Math.max(0, u - j0));
  return values[i * RELIEF_STRIPS + j0] * (1 - t) + values[i * RELIEF_STRIPS + j1] * t;
}

/**
 * Paints the puddle relief (puddleReliefGrid) over the road into the mask's green channel: green quads blended with
 * "lighten" (the larger value per channel), so the red channel underneath is left as it is and a quad's overlap with
 * the next never leaves a dark seam where anti-aliased edges meet.
 */
function paintPuddleRelief(
  ctx: CanvasRenderingContext2D,
  samples: readonly TrackSamplePoint[],
  originX: number,
  originZ: number,
  scale: number
): void {
  if (samples.length < 2) return;
  const grid = puddleReliefGrid(samples);
  const picked = grid.samples;
  const px = (x: number) => (x - originX) * scale;
  const pz = (z: number) => (z - originZ) * scale;
  // A quad's overlap with the next along the road (m): a pixel or so
  const overlapM = 1.2 / scale;
  ctx.save();
  ctx.globalCompositeOperation = "lighten";
  for (let i = 0; i < picked.length; i++) {
    const a = picked[i];
    const b = picked[(i + 1) % picked.length];
    const ha = grid.halfWidthM[i];
    const hb = grid.halfWidthM[(i + 1) % picked.length];
    const tx = b.position.x - a.position.x;
    const tz = b.position.z - a.position.z;
    const len = Math.hypot(tx, tz);
    // A long jump (the loop's seam on a point-to-point road) is not painted across
    if (!(len > 0) || len > 8 * RELIEF_STEP_M) continue;
    const ox = (tx / len) * overlapM;
    const oz = (tz / len) * overlapM;
    for (let j = 0; j < RELIEF_STRIPS; j++) {
      const u0 = -1 + (2 * j) / RELIEF_STRIPS;
      const u1 = -1 + (2 * (j + 1)) / RELIEF_STRIPS;
      const v = grid.values[i * RELIEF_STRIPS + j];
      if (v <= 0) continue;
      const e = 0.35 * (u1 - u0);
      const la0 = (u0 - e) * ha;
      const la1 = (u1 + e) * ha;
      const lb0 = (u0 - e) * hb;
      const lb1 = (u1 + e) * hb;
      ctx.fillStyle = `rgb(0,${Math.round(Math.min(1, v) * 255)},0)`;
      ctx.beginPath();
      ctx.moveTo(px(a.position.x + a.binormal.x * la0), pz(a.position.z + a.binormal.z * la0));
      ctx.lineTo(px(b.position.x + b.binormal.x * lb0 + ox), pz(b.position.z + b.binormal.z * lb0 + oz));
      ctx.lineTo(px(b.position.x + b.binormal.x * lb1 + ox), pz(b.position.z + b.binormal.z * lb1 + oz));
      ctx.lineTo(px(a.position.x + a.binormal.x * la1), pz(a.position.z + a.binormal.z * la1));
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Paints the rubbered-in line into a square canvas (red) and where water stands (green). Cached per track object and
 * option set. `bandWidthM` is the core width (default 2.2 m); a fainter outer band is drawn at about twice that width.
 */
export function createRacingLineMask(
  track: BuiltTrackData,
  opts: { size?: number; bandWidthM?: number } = {}
): RacingLineMask {
  const size = Math.max(64, Math.round(opts.size ?? 2048));
  const coreWidthM = opts.bandWidthM ?? 2.2;
  const key = `${size}:${coreWidthM}`;

  let perTrack = maskCache.get(track);
  if (!perTrack) {
    perTrack = new Map();
    maskCache.set(track, perTrack);
  }
  const cached = perTrack.get(key);
  if (cached) return cached;

  const pts = racingLinePoints(track);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  if (!pts.length || !Number.isFinite(minX)) {
    minX = minZ = -1;
    maxX = maxZ = 1;
  }

  // Square mask so one scale applies to both axes; centred on the track bounds
  const side = Math.max(maxX - minX, maxZ - minZ) + 2 * MASK_MARGIN_M;
  const originX = (minX + maxX) / 2 - side / 2;
  const originZ = (minZ + maxZ) / 2 - side / 2;
  const worldMin = new THREE.Vector2(originX, originZ);
  const worldSize = new THREE.Vector2(side, side);

  let texture: THREE.Texture;
  let maskCanvas: HTMLCanvasElement | undefined;
  if (typeof document === "undefined") {
    // No canvas (server or headless): an empty mask, so the sheen simply does nothing
    texture = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    texture.needsUpdate = true;
  } else {
    const canvas = document.createElement("canvas");
    maskCanvas = canvas;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const scale = size / side;
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, size, size);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";

      const strokeLine = () => {
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const x = (pts[i].x - originX) * scale;
          const y = (pts[i].z - originZ) * scale;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      };

      // Outer faint band, mid band, bright core: stacked strokes give a soft falloff without ctx.filter
      // (not supported on every browser). Values accumulate towards the core. Red only: green holds the water
      const bands: Array<[widthM: number, alpha: number]> = [
        [coreWidthM * 2.05, 0.28],
        [coreWidthM * 1.4, 0.5],
        [coreWidthM, 0.9],
      ];
      for (const [widthM, alpha] of bands) {
        ctx.strokeStyle = `rgba(255,0,0,${alpha})`;
        ctx.lineWidth = widthM * scale;
        strokeLine();
      }
      paintPuddleRelief(ctx, track.samples, originX, originZ, scale);
    }
    const canvasTex = new THREE.CanvasTexture(canvas);
    canvasTex.flipY = false;
    canvasTex.colorSpace = THREE.NoColorSpace;
    canvasTex.generateMipmaps = true;
    canvasTex.minFilter = THREE.LinearMipmapLinearFilter;
    canvasTex.magFilter = THREE.LinearFilter;
    canvasTex.anisotropy = 4;
    texture = canvasTex;
  }

  const mask: RacingLineMask = { texture, worldMin, worldSize, canvas: maskCanvas };
  perTrack.set(key, mask);
  return mask;
}

/**
 * Patches a MeshStandardMaterial in place: rubber-dependent roughness (at least 0.86 -> 0.6) and darkening (x0.85),
 * plus the scanned aggregate detail (surface-detail.ts) on its normal and roughness, faded with distance.
 * Rain darkens the asphalt, glosses it, stands water in its hollows and reflects the world round the car in it.
 * Idempotent per material: calling it again simply replaces the earlier patch.
 */
export function applyAsphaltSheen(material: THREE.MeshStandardMaterial, mask: RacingLineMask): void {
  const uniforms = {
    uRubberMask: { value: mask.texture },
    uMaskMin: { value: mask.worldMin },
    uMaskSize: { value: mask.worldSize },
    ...surfaceDetailUniforms("asphalt"),
    ...qualityUniform,
    ...wetUniforms,
    ...waterUniforms,
    ...probeUniforms,
    ...wetLampUniforms,
    ...wetBeamUniforms,
    ...stateMapUniforms,
  };

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = patchShader(shader.vertexShader, VERTEX_PATCHES, "asphalt");
    shader.fragmentShader = patchShader(shader.fragmentShader, FRAGMENT_PATCHES, "asphalt");
  };
  material.customProgramCacheKey = () => "asphalt-sheen-v9";
  material.needsUpdate = true;
  applyNodePatch("asphalt-sheen", material, {
    mask,
    quality: qualityUniform,
    wet: wetUniforms,
    water: waterUniforms,
    lamps: wetLampUniforms,
    beams: wetBeamUniforms,
    probe: { ...probeUniforms, radiusM: WET_PROBE_RADIUS_M },
    state: stateMapUniforms,
    wakes: { ...wakeUniforms, slots: WAKE_SLOTS, lifeS: WAKE_LIFE_S },
    surface: surfaceNodeArgs("asphalt"),
    look: {
      dryRoughness: DRY_ROUGHNESS,
      rubberRoughness: RUBBER_ROUGHNESS,
      rubberAlbedo: RUBBER_ALBEDO,
      wetAlbedo: WET_ALBEDO,
      dryingLine: { lighten: DRYING_LINE_LIGHTEN, dull: DRYING_LINE_DULL, gap: DRYING_LINE_GAP },
      dampRoughness: DAMP_ROUGHNESS,
      filmRoughness: FILM_ROUGHNESS,
      puddleRoughness: PUDDLE_ROUGHNESS,
      streakStretch: STREAK_STRETCH,
      lampSlots: WET_LAMP_SLOTS,
      beamSlots: WET_BEAM_SLOTS,
      beamSheen: {
        filmRoughness: BEAM_SHEEN_FILM_ROUGHNESS,
        puddleRoughness: BEAM_SHEEN_PUDDLE_ROUGHNESS,
        rainRoughness: BEAM_SHEEN_RAIN_ROUGHNESS,
        stretch: BEAM_SHEEN_STRETCH,
        share: BEAM_SHEEN_SHARE,
        coneCos: Math.cos(CONE_OUTER_RAD),
        coneInnerCos: Math.cos(CONE_OUTER_RAD * BEAM_SHEEN_CONE_SOFT),
        cover: BEAM_SHEEN_COVER,
        nearM: BEAM_SHEEN_NEAR_M,
        gain: LOW_BEAM_GAIN,
        color: BEAM_SHEEN_COLOR,
      },
      skidAlbedo: SKID_ALBEDO,
      skidRoughness: SKID_ROUGHNESS,
      skidSpecular: SKID_SPECULAR,
      dirtColor: DIRT_COLOR,
      marbleAlbedo: MARBLE_ALBEDO,
    },
  });
}

type Patch = ShaderPatch;

const VERTEX_PATCHES: readonly Patch[] = [
  ["#include <common>", "#include <common>\nvarying vec3 vLc26WorldPos;"],
  [
    "#include <begin_vertex>",
    "#include <begin_vertex>\nvLc26WorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;",
  ],
];

// Unnormalised-sigma bump (three's perturbNormalArb normalises the screen derivatives, which loses the metric
// scale; here dH and dP are both metres per pixel, so the slope is a true world-space gradient).
/** World-space noise helpers shared by the asphalt sheen and the scenery detail (no uniforms or varyings) */
export const WORLD_NOISE_GLSL = /* glsl */ `
float lc26Hash( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}

// Value noise in [-1, 1]
float lc26ValueNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	float a = lc26Hash( i );
	float b = lc26Hash( i + vec2( 1.0, 0.0 ) );
	float c = lc26Hash( i + vec2( 0.0, 1.0 ) );
	float d = lc26Hash( i + vec2( 1.0, 1.0 ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y ) * 2.0 - 1.0;
}

// Animated concentric raindrop splash ripple height in world XZ
float lc26RainSplash( vec2 worldXZ, float time, float intensity ) {
	vec2 cell = floor( worldXZ * 2.8 );
	vec2 local = fract( worldXZ * 2.8 ) - 0.5;
	float h = lc26Hash( cell );
	float phase = fract( time * ( 1.6 + 0.8 * h ) + h * 6.28318 );
	vec2 center = ( vec2( lc26Hash( cell + 7.1 ), lc26Hash( cell + 19.3 ) ) - 0.5 ) * 0.45;
	float dist = length( local - center );
	float radius = phase * 0.42;
	float ring = exp( -90.0 * ( dist - radius ) * ( dist - radius ) ) * sin( ( dist - radius ) * 55.0 );
	float envelope = ( 1.0 - phase ) * smoothstep( 0.0, 0.08, phase );
	return ring * envelope * intensity;
}

vec3 lc26PerturbNormal( vec3 eyePos, vec3 surfNorm, vec2 dHdxy, float faceDir ) {
	vec3 dPdx = dFdx( eyePos );
	vec3 dPdy = dFdy( eyePos );
	vec3 R1 = cross( dPdy, surfNorm );
	vec3 R2 = cross( surfNorm, dPdx );
	float det = dot( dPdx, R1 ) * faceDir;
	vec3 grad = sign( det ) * ( dHdxy.x * R1 + dHdxy.y * R2 );
	vec3 bumped = abs( det ) * surfNorm - grad;
	// Where the screen derivatives give no area (det 0, as the reflection probe's small faces can on Sachsenring's
	// trackside objects) the bump is nothing, and normalize( 0 ) would be NaN: one such texel, prefiltered, turned
	// the cars' whole reflection map NaN and bloom spread it into black blocks over the car. The floor is a normal
	// float, not 0: a GPU may keep a denormal length in the compare yet flush it to 0 in normalize's inversesqrt
	return dot( bumped, bumped ) > 1e-30 ? normalize( bumped ) : surfNorm;
}
`;

/**
 * Raindrop rings on water, as a slope (dh/dx, dh/dz) in world XZ, worked out exactly rather than from screen
 * derivatives (which a 2 x 2 pixel block takes for the whole ring). One layer: a drop per cell per cycle at a new
 * place each cycle, fewer in lighter rain; the ring runs out to RING_R m with a wave WAVE_M m wide and dies away.
 */
const RIPPLE_GLSL = /* glsl */ `
vec2 lc26RippleLayer( vec2 p, float cellM, float rate, float t, float intensity, float seed ) {
	vec2 q = p / cellM + seed;
	vec2 cell = floor( q );
	float h = lc26Hash( cell + seed );
	float cyc = t * rate + h;
	float n = floor( cyc );
	float ph = cyc - n;
	if ( lc26Hash( cell + vec2( n * 0.731, seed ) ) > intensity ) return vec2( 0.0 );
	// The drop lands well inside its cell, so its ring never reaches the cell's edge
	vec2 c = 0.35 + 0.3 * vec2( lc26Hash( cell + vec2( n * 1.37, 3.1 ) ), lc26Hash( cell + vec2( 7.7, n * 2.11 ) ) );
	vec2 d = ( fract( q ) - c ) * cellM;
	float r = length( d );
	float x = ( r - ph * 0.16 ) / 0.024;
	if ( abs( x ) > 2.6 ) return vec2( 0.0 );
	float e = exp( -x * x );
	float env = ( 1.0 - ph ) * ( 1.0 - ph ) * smoothstep( 0.0, 0.06, ph );
	// h = A sin( pi x ) e^( -x^2 ): its slope along the radius, A / w = 0.06
	float dhdr = 0.06 * ( 3.14159 * cos( 3.14159 * x ) - 2.0 * x * sin( 3.14159 * x ) ) * e * env;
	return dhdr * d / max( r, 1e-4 );
}

vec2 lc26Ripples( vec2 p, float t, float intensity, float layers ) {
	vec2 r = lc26RippleLayer( p, 0.7, 1.25, t, intensity, 0.0 );
	if ( layers > 1.5 ) r += lc26RippleLayer( p, 0.53, 1.6, t, intensity, 17.3 );
	return r;
}
`;

const FRAGMENT_HELPERS_GLSL = /* glsl */ `
uniform sampler2D uRubberMask;
uniform vec2 uMaskMin;
uniform vec2 uMaskSize;
uniform float uSdQuality;
uniform sampler2D uSdMap;
uniform vec4 uSdLook;
uniform vec2 uSdFade;
uniform float uAsphaltDetail;
uniform float uPuddleQuality;
uniform float uWetness;
uniform float uLineWetness;
uniform float uRainIntensity;
uniform float uWetTime;
uniform float uWaterLevel;
uniform float uLineWaterLevel;
uniform samplerCube uWetProbe;
uniform float uWetProbeOn;
uniform vec3 uWetProbePos;
uniform float uWetProbeLod;
uniform float uWetProbeIntensity;
uniform vec4 uWetLampPos[ ${WET_LAMP_SLOTS} ];
uniform vec3 uWetLampColor[ ${WET_LAMP_SLOTS} ];
uniform vec4 uWetLampDir[ ${WET_LAMP_SLOTS} ];
uniform float uWetLampCount;
uniform vec4 uWetBeamPos[ ${WET_BEAM_SLOTS} ];
uniform vec4 uWetBeamDir[ ${WET_BEAM_SLOTS} ];
uniform float uWetBeamCount;
uniform float uStateOn;
uniform sampler2D uStateIndex;
uniform sampler2D uStateAtlas;
uniform vec4 uStateGrid;
uniform vec2 uStateGridSize;
uniform vec3 uStateAtlasInfo;
uniform float uStateRubber;
uniform float uStateDrying;
varying vec3 vLc26WorldPos;
${WORLD_NOISE_GLSL}
${RIPPLE_GLSL}
${SURFACE_DETAIL_GLSL}
${LOW_BEAM_LITE_GLSL.replace(/lcBell/g, "lc26WbBell").replace(/lcLowBeamLite/g, "lc26WbLowBeam")}
// The track's state map at a world XZ: the tile's slot from the index, then the atlas inside it (clamped half a texel
// in from the tile's edge, so the filter never reads the next slot). Explicit level: no mips, and no derivatives
vec4 lc26TrackState( vec2 xz ) {
	vec2 g = ( xz - uStateGrid.xy ) * uStateGrid.z;
	if ( uStateOn < 0.5 || any( lessThan( g, vec2( 0.0 ) ) ) || any( greaterThanEqual( g, uStateGridSize ) ) ) return vec4( 0.0 );
	vec4 slot = textureLod( uStateIndex, ( floor( g ) + 0.5 ) / uStateGridSize, 0.0 );
	if ( slot.b < 0.5 ) return vec4( 0.0 );
	float t = uStateAtlasInfo.x;
	vec2 local = clamp( fract( g ) * t, vec2( 0.5 ), vec2( t - 0.5 ) );
	return textureLod( uStateAtlas, ( floor( slot.rg * 255.0 + 0.5 ) * t + local ) * uStateAtlasInfo.yz, 0.0 );
}`;

/** Albedo of soaked asphalt against dry: water in the pores takes the light the dry surface scattered back */
const WET_ALBEDO = 0.42;
/**
 * The drying line: where the sim says the racing line holds less water than the road beside it (its water swept off
 * by the cars), the line's pixels take less of the soak's darkening and less of the water's mirror, by as much as the
 * wetness off the line and on it differ (none while the rain keeps them equal). The soak saturates at a wetness of 0.6
 * (pores full), so without it a line at 0.5 mm beside 0.9 mm off it drew exactly like the soaked road round it
 */
const DRYING_LINE_LIGHTEN = 0.4;
const DRYING_LINE_DULL = 0.6;
/** Wetness gap (off the line minus on it) over which the line goes from unmarked to fully marked */
const DRYING_LINE_GAP: readonly [number, number] = [0.03, 0.25];
/** Roughness of damp asphalt (pores full, a thin film), of a water film over it, and of standing water */
const DAMP_ROUGHNESS = 0.36;
const FILM_ROUGHNESS = 0.08;
const PUDDLE_ROUGHNESS = 0.03;
/** Sphere round the probe its view is projected onto for the wet road (m): about where the stands and walls are */
const WET_PROBE_RADIUS_M = 45;
/** A lamp's highlight on the wet road, this many times longer toward the viewer than across */
const STREAK_STRETCH = 5;
/**
 * The beams' sheen on the wet road (wet-road-lamps.ts pickWetRoadBeams): the roughness of the water's rough share on
 * a film and on standing water, how much heavy rain roughens it, how much longer its highlight is toward the viewer
 * than across, that share of the wet road's shine, and the beams' colour (linear)
 */
const BEAM_SHEEN_FILM_ROUGHNESS = 0.42;
const BEAM_SHEEN_PUDDLE_ROUGHNESS = 0.3;
const BEAM_SHEEN_RAIN_ROUGHNESS = 0.08;
const BEAM_SHEEN_STRETCH = 3;
const BEAM_SHEEN_SHARE = 0.12;
const BEAM_SHEEN_COLOR: readonly [number, number, number] = [0.92, 0.95, 1.0];
/** The film's cover for the sheen: base, broad noise's share and size (m), fine noise's share and size (m) */
const BEAM_SHEEN_COVER: readonly [number, number, number, number, number] = [0.85, 0.25, 2.4, 0.15, 0.55];
/** The sheen fades in this far ahead of the lamp (m): under the bumper the view is too steep for it */
const BEAM_SHEEN_NEAR_M: readonly [number, number] = [3, 12];
/** The cone's soft edge: from the cone's outer angle in to this share of it */
const BEAM_SHEEN_CONE_SOFT = 0.7;
/**
 * The state map's looks: the darkest skid mark's albedo and roughness, the marbles' albedo, dirt's colour (linear). A
 * mark much smoother than the road beside it mirrors the sky and reads light, not dark: it stays nearly as rough
 */
const SKID_ALBEDO = 0.2;
const SKID_ROUGHNESS = 0.78;
/** The darkest mark's share of the road's reflection of its surroundings */
const SKID_SPECULAR = 0.4;
const MARBLE_ALBEDO = 0.45;
const DIRT_COLOR: readonly [number, number, number] = [0.15, 0.115, 0.07];

/** The wet road's per-lamp and per-beam work (a loop's body: `continue` leaves the slot out) */
const WET_LAMP_BODY = /* glsl */ `
			vec3 lc26L = uWetLampPos[ i ].xyz - vLc26WorldPos;
			float lc26D2 = max( dot( lc26L, lc26L ), 0.04 );
			float lc26D = sqrt( lc26D2 );
			lc26L /= lc26D;
			if ( dot( lc26LN, lc26L ) <= 0.0 ) continue;
			// a headlight lights only inside its cone
			vec4 lc26Beam = uWetLampDir[ i ];
			float lc26Cone = lc26Beam.w < -1.5 ? 1.0 : smoothstep( lc26Beam.w, mix( lc26Beam.w, 1.0, 0.5 ), dot( -lc26L, lc26Beam.xyz ) );
			if ( lc26Cone <= 0.0 ) continue;
			float lc26Ax = min( 1.0, lc26A + 0.5 * uWetLampPos[ i ].w / lc26D );
			float lc26Ay = min( 1.0, lc26Ax * ${STREAK_STRETCH.toFixed(1)} );
			vec3 lc26H = normalize( lc26L + lc26LV );
			float lc26Ht = dot( lc26H, lc26T ) / lc26Ay;
			float lc26Hb = dot( lc26H, lc26Bt ) / lc26Ax;
			float lc26Hn = dot( lc26H, lc26LN );
			float lc26Den = lc26Ht * lc26Ht + lc26Hb * lc26Hb + lc26Hn * lc26Hn;
			float lc26Dg = 1.0 / ( PI * lc26Ax * lc26Ay * lc26Den * lc26Den );
			float lc26Fr = 0.02 + 0.98 * pow( 1.0 - clamp( dot( lc26LV, lc26H ), 0.0, 1.0 ), 5.0 );
			lc26Glint += uWetLampColor[ i ] * ( lc26Cone * lc26Dg * lc26Fr / ( 4.0 * lc26NV * lc26D2 ) );
`;
const WET_BEAM_BODY = /* glsl */ `
			vec4 lc26BP = uWetBeamPos[ i ];
			vec4 lc26BD = uWetBeamDir[ i ];
			vec3 lc26BL = lc26BP.xyz - vLc26WorldPos;
			float lc26BDist = length( lc26BL );
			float lc26Br = lc26BDist / lc26BD.w;
			if ( lc26Br >= 1.0 || lc26BP.w <= 0.0 ) continue;
			lc26BL /= max( lc26BDist, 1e-3 );
			float lc26BZ = - dot( lc26BL, lc26BD.xyz );
			float lc26BNL = dot( lc26BN, lc26BL );
			if ( lc26BZ <= ${Math.cos(CONE_OUTER_RAD).toFixed(4)} || lc26BNL <= 0.0 ) continue;
			// the cone's edge, soft (near the car it runs across the road)
			float lc26BCone = smoothstep( ${Math.cos(CONE_OUTER_RAD).toFixed(4)}, ${Math.cos(CONE_OUTER_RAD * BEAM_SHEEN_CONE_SOFT).toFixed(4)}, lc26BZ );
			// the point's angles off the beam's axis, right and up (the world's up: tangents in degrees)
			vec3 lc26BRight = vec3( - lc26BD.z, 0.0, lc26BD.x ) * inversesqrt( max( lc26BD.x * lc26BD.x + lc26BD.z * lc26BD.z, 1e-6 ) );
			vec3 lc26BUp = cross( lc26BRight, lc26BD.xyz );
			float lc26BShape = lc26WbLowBeam( - dot( lc26BL, lc26BRight ) / lc26BZ * 57.29578, - dot( lc26BL, lc26BUp ) / lc26BZ * 57.29578 );
			float lc26BWin = 1.0 - lc26Br * lc26Br * lc26Br * lc26Br;
			float lc26BE = lc26BP.w * ${LOW_BEAM_GAIN.toFixed(2)} * lc26BShape * lc26BCone * lc26BWin * lc26BWin / pow( max( lc26BDist, 0.1 ), 0.8 );
			lc26BE *= smoothstep( ${BEAM_SHEEN_NEAR_M[0].toFixed(1)}, ${BEAM_SHEEN_NEAR_M[1].toFixed(1)}, lc26BDist );
			vec3 lc26BH = normalize( lc26BL + lc26BV );
			float lc26BHt = dot( lc26BH, lc26BT ) / lc26BAy;
			float lc26BHb = dot( lc26BH, lc26BB ) / lc26BAx;
			float lc26BHn = dot( lc26BH, lc26BN );
			float lc26BDen = lc26BHt * lc26BHt + lc26BHb * lc26BHb + lc26BHn * lc26BHn;
			float lc26BDg = 1.0 / ( PI * lc26BAx * lc26BAy * lc26BDen * lc26BDen );
			float lc26BG1L = 2.0 * lc26BNL / ( lc26BNL + sqrt( lc26BGa2 + ( 1.0 - lc26BGa2 ) * lc26BNL * lc26BNL ) );
			lc26Sheen += lc26BE * lc26BDg * lc26BFr * lc26BG1L * lc26BG1V / ( 4.0 * lc26BNV );
`;

/**
 * The slots' loop, or (shader-levers.ts `wetform`) a block per slot behind the count: a loop with a break and
 * continues on uniforms drew slowly under ANGLE over Metal (the cars' floodlights' cost ~27 ms a frame)
 */
function wetSlots(body: string, slots: number, count: string): string {
  if (!leverOn("wetform")) return `\t\tfor ( int i = 0; i < ${slots}; i ++ ) {\n\t\t\tif ( float( i ) >= ${count} ) break;\n${body}\t\t}`;
  return Array.from({ length: slots }, (_, k) => `\t\tif ( ${count} > ${k}.5 ) {${unrollSlot(body, k)}\t\t}`).join("\n");
}

const FRAGMENT_PATCHES: readonly Patch[] = [
	["#include <common>", "#include <common>\n" + FRAGMENT_HELPERS_GLSL],
	[
		"#include <roughnessmap_fragment>",
		/* glsl */ `
vec4 lc26Mask = texture2D( uRubberMask, ( vLc26WorldPos.xz - uMaskMin ) / uMaskSize );
float lc26Rubber = lc26Mask.r;
// Where the cars have been (the track's state map): the rubber they laid over the static line, skid marks, dirt off
// the grass and gravel, and marbles off the line in the dry or the drier tyre paths in the wet
vec2 lc26StateFoot2 = fwidth( vLc26WorldPos.xz );
float lc26StateFoot = max( lc26StateFoot2.x, lc26StateFoot2.y );
vec4 lc26State = lc26TrackState( vLc26WorldPos.xz );
float lc26LineW = lc26Rubber;
float lc26Skid = 0.0;
float lc26Dirt = 0.0;
float lc26Marble = 0.0;
if ( uStateOn > 0.5 ) {
	lc26Rubber = max( lc26Rubber * uStateRubber, lc26State.r );
	// In the wet the line's water follows the tyres' recent paths, never fainter than the static line
	lc26LineW = uStateDrying > 0.5 ? max( lc26State.a, lc26Mask.r * 0.8 ) : lc26Rubber;
	// Thin marks past a few texels per pixel give way to their average shade
	float lc26Far = smoothstep( 1.5, 6.0, lc26StateFoot / uStateGrid.w );
	lc26Skid = lc26State.g * mix( 1.0, 0.6, lc26Far );
	lc26Dirt = lc26State.b;
	if ( uStateDrying < 0.5 && lc26State.a > 0.004 ) {
		// Marbles: loose rubber pellets, a speckle of dark dots a few centimetres across, thicker where more were shed
		float lc26Dots = step( 1.0 - 0.7 * min( 1.0, lc26State.a * 1.6 ), lc26Hash( floor( vLc26WorldPos.xz / 0.045 ) ) );
		lc26Marble = mix( lc26Dots, 0.7 * min( 1.0, lc26State.a * 1.6 ), smoothstep( 0.02, 0.07, lc26StateFoot ) );
	}
}
float roughnessFactor = mix( max( roughness, ${DRY_ROUGHNESS.toFixed(2)} ), ${RUBBER_ROUGHNESS.toFixed(2)}, lc26Rubber );
#ifdef USE_ROUGHNESSMAP
	// The map's variation only nudges the result
	roughnessFactor *= mix( 1.0, texture2D( roughnessMap, vRoughnessMapUv ).g, 0.35 );
#endif
// The aggregate (surface-detail.ts): its roughness here, its normal below. Never smoother than the rubbered line, so a
// low sun ahead finds no brighter streak than before
vec2 lc26SdUv = vLc26WorldPos.xz / uSdLook.x;
vec2 lc26SdDx = dFdx( lc26SdUv );
vec2 lc26SdDy = dFdy( lc26SdUv );
vec3 lc26Sd = vec3( 0.0 );
float lc26SdFade = uSdQuality > 0.5 ? ( 1.0 - smoothstep( uSdLook.w, uSdFade.x, length( vViewPosition ) ) ) * LC_SD_AA( lc26SdDx, lc26SdDy ) : 0.0;
if ( lc26SdFade > 0.0 && ( uSdMotion.x != 0.0 || uSdMotion.y != 0.0 ) ) {
	// Road detail blur (surface-detail.ts surfaceMotion): the grain blurred along the camera's travel
	vec2 lc26SdM = uSdMotion / uSdLook.x;
	lcSdStreak( lc26SdDx, lc26SdDy, lc26SdM );
	lc26SdFade *= LC_SD_MOTION_FADE( lc26SdM );
}
if ( lc26SdFade > 0.0 ) {
	lc26Sd = lcSdSample( uSdMap, lc26SdUv, lc26SdDx, lc26SdDy, lcSdCell( lc26SdUv ) ) * lc26SdFade;
	float lc26SdSwing = 2.0 * uSdLook.z * ( 1.0 - 0.7 * lc26Rubber );
	roughnessFactor = clamp( roughnessFactor * ( 1.0 + lc26SdSwing * lc26Sd.z ), ${RUBBER_ROUGHNESS.toFixed(2)}, 1.0 );
	// The aggregate's grain in the colour (rough hollows darker), fainter where rubber fills it
	diffuseColor.rgb *= 1.0 - 2.0 * uSdFade.y * ( 1.0 - 0.6 * lc26Rubber ) * clamp( lc26Sd.z, -0.5, 0.5 );
}
diffuseColor.rgb *= mix( 1.0, ${RUBBER_ALBEDO.toFixed(2)}, lc26Rubber );
if ( uStateOn > 0.5 ) {
	diffuseColor.rgb *= mix( 1.0, ${SKID_ALBEDO.toFixed(2)}, lc26Skid ) * mix( 1.0, ${MARBLE_ALBEDO.toFixed(2)}, lc26Marble );
	roughnessFactor = mix( roughnessFactor, ${SKID_ROUGHNESS.toFixed(2)}, lc26Skid );
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( ${DIRT_COLOR.map((c) => c.toFixed(3)).join(", ")} ), 0.85 * lc26Dirt );
	roughnessFactor = mix( roughnessFactor, 0.95, max( lc26Dirt, 0.6 * lc26Marble ) );
}
// Rain, in three stages of water: in the pores (darker, still rough), a film over the stones (smoother), and standing
// water where the level tops the road's hollows (a near mirror). The line, swept by the cars, has its own water.
float lc26WetRaw = mix( uWetness, uLineWetness, lc26LineW );
float lc26Wet = 0.0;
float lc26Mirror = 0.0;
float lc26Film = 0.0;
float lc26PuddleMask = 0.0;
if ( lc26WetRaw > 0.0 ) {
	float lc26Broad = lc26ValueNoise( vLc26WorldPos.xz / 9.0 );
	float lc26Fine = uAsphaltDetail > 0.5 ? lc26ValueNoise( vLc26WorldPos.xz / 2.3 ) : 0.0;
	// A damp road dries unevenly; a soaked one is evenly wet
	lc26Wet = clamp( lc26WetRaw * ( 1.0 + ( 0.22 * lc26Broad + 0.08 * lc26Fine ) * ( 1.0 - lc26WetRaw ) ), 0.0, 1.0 );
	float lc26Level = mix( uWaterLevel, uLineWaterLevel, lc26LineW );
	lc26Film = smoothstep( 0.0, 0.55, lc26Level );
	// Where the water model pools it (green), broken into shorelines by the road's own unevenness
	float lc26Relief = lc26Mask.g + 0.16 * lc26Broad + 0.07 * lc26Fine;
	float lc26Shore = ${PUDDLE_SHORE_GLSL("lc26Level")};
	lc26PuddleMask = lc26Level > 0.0 && uPuddleQuality > 0.5 ? smoothstep( lc26Shore, lc26Shore + 0.035, lc26Relief ) : 0.0;
	// the cars' drier line, as far as the sim's water on the line falls short of the road's beside it
	float lc26Swept = lc26LineW * smoothstep( ${DRYING_LINE_GAP[0].toFixed(2)}, ${DRYING_LINE_GAP[1].toFixed(2)}, uWetness - uLineWetness );
	float lc26Soak = smoothstep( 0.0, 0.6, lc26Wet ) * ( 1.0 - ${DRYING_LINE_LIGHTEN.toFixed(2)} * lc26Swept );
	// Water in the pores: much darker, and a little more saturated (less light scattered back out white)
	float lc26Luma = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
	diffuseColor.rgb = max( mix( vec3( lc26Luma ), diffuseColor.rgb, 1.0 + 0.3 * lc26Soak ), 0.0 );
	diffuseColor.rgb *= mix( 1.0, ${WET_ALBEDO.toFixed(2)}, lc26Soak ) * mix( 1.0, 0.8, lc26PuddleMask );
	// Rough when damp, smoother under a film, a mirror where water stands; rain impacts too small to draw roughen it
	float lc26Rain = uRainIntensity;
	float lc26WetRough = mix( roughnessFactor, ${DAMP_ROUGHNESS.toFixed(2)}, lc26Soak );
	lc26WetRough = mix( lc26WetRough, ${FILM_ROUGHNESS.toFixed(2)} + 0.05 * lc26Rain, lc26Film * lc26Soak );
	roughnessFactor = mix( lc26WetRough, ${PUDDLE_ROUGHNESS.toFixed(3)} + 0.035 * lc26Rain, lc26PuddleMask );
	// How much of the road's shine is the water's mirror (the probe's view, the lamps' streaks)
	lc26Mirror = smoothstep( 0.05, 0.6, lc26Wet ) * ( 1.0 - ${DRYING_LINE_DULL.toFixed(2)} * lc26Swept );
}
`,
	],
	[
		"#include <normal_fragment_maps>",
		/* glsl */ `
#include <normal_fragment_maps>
// World metres per pixel, taken here for everything below (derivatives in a branch are undefined)
vec2 lc26Foot2 = fwidth( vLc26WorldPos.xz );
float lc26Foot = max( lc26Foot2.x, lc26Foot2.y );
if ( lc26WetRaw > 0.0 ) {
	// Water fills the texture: the normal map's detail drowns under a film and goes under standing water
	normal = normalize( mix( normal, nonPerturbedNormal, clamp( 0.9 * lc26PuddleMask + 0.45 * lc26Film * lc26Wet, 0.0, 1.0 ) ) );
}
if ( uAsphaltDetail > 0.5 ) {
	if ( lc26SdFade > 0.0 ) {
		// The aggregate's slopes as a world vector on the road (U along +X, V along +Z). Water levels the grain: a film
		// leaves a faint trace of it (more and the wet mirror breaks into glitter), standing water none
		vec2 lc26SdS = lc26Sd.xy * uSdLook.y * mix( 1.0, 0.04, lc26PuddleMask ) * mix( 1.0, 0.15, lc26Film * lc26Wet );
		normal = normalize( normal + mat3( viewMatrix ) * vec3( lc26SdS.x, 0.0, lc26SdS.y ) );
	}
	// Raindrop rings: on standing water above all, faintly on the film. Each ring's wave is about 5 cm, so they show
	// where a pixel is under about 2 cm of road and give way to the rain roughness further off
	float lc26RippleW = uRainIntensity * ( lc26PuddleMask + ( uPuddleQuality > 1.5 ? 0.4 * lc26Film * lc26Wet * ( 1.0 - lc26PuddleMask ) : 0.0 ) );
	float lc26RippleFade = 1.0 - smoothstep( 0.012, 0.03, lc26Foot );
	if ( lc26RippleW * lc26RippleFade > 0.01 ) {
		vec2 lc26Slope = lc26Ripples( vLc26WorldPos.xz, uWetTime, uRainIntensity, uPuddleQuality ) * ( lc26RippleW * lc26RippleFade );
		normal = normalize( normal - mat3( viewMatrix ) * vec3( lc26Slope.x, 0.0, lc26Slope.y ) );
	}
}
`,
	],
	[
		"#include <lights_fragment_maps>",
		/* glsl */ `
#include <lights_fragment_maps>
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
	// The wet road reflects the world round the car (the probe's view) instead of the sky alone. A sphere round the
	// probe stands in for the stands and walls, so what this point reflects is looked up where its ray would meet them;
	// past it, the probe's view of the distance and the sky is everyone's. With no probe, the sky's map
	if ( lc26Mirror > 0.0 && uWetProbeOn > 0.5 ) {
		vec3 lc26V = normalize( cameraPosition - vLc26WorldPos );
		vec3 lc26N = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
		vec3 lc26R = reflect( -lc26V, lc26N );
		lc26R.y = max( lc26R.y, 0.0 );
		vec3 lc26P = vLc26WorldPos - uWetProbePos;
		float lc26B = dot( lc26P, lc26R );
		float lc26C = dot( lc26P, lc26P ) - ${(WET_PROBE_RADIUS_M * WET_PROBE_RADIUS_M).toFixed(1)};
		vec3 lc26Dir = lc26C < 0.0 ? lc26P + ( sqrt( lc26B * lc26B - lc26C ) - lc26B ) * lc26R : lc26R;
		float lc26Rgh = material.roughness;
		lc26Dir = mix( normalize( lc26Dir ), lc26N, lc26Rgh * lc26Rgh * lc26Rgh * lc26Rgh );
		vec3 lc26Probe = textureLod( uWetProbe, lc26Dir, uWetProbeLod * lc26Rgh * ( 2.0 - lc26Rgh ) ).rgb * uWetProbeIntensity;
		radiance = mix( radiance, lc26Probe, lc26Mirror );
	}
#endif
`,
	],
	[
		"#include <lights_fragment_end>",
		/* glsl */ `
#if defined( RE_IndirectSpecular )
	// Lamps in the wet road: a glossy highlight per lamp, stretched along the view (a grazing wet road draws a lamp out
	// into a streak toward the viewer), widened and dimmed by the lamp's size as a sphere light's is, with water's
	// Fresnel. Dry pixels, or no lamps, skip it all
	if ( lc26Mirror > 0.0 && uWetLampCount > 0.5 ) {
		vec3 lc26LV = normalize( cameraPosition - vLc26WorldPos );
		vec3 lc26LN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
		float lc26NV = max( dot( lc26LN, lc26LV ), 0.08 );
		vec3 lc26T = lc26LV - lc26LN * dot( lc26LV, lc26LN );
		lc26T = dot( lc26T, lc26T ) > 1e-8 ? normalize( lc26T ) : vec3( 1.0, 0.0, 0.0 );
		vec3 lc26Bt = cross( lc26LN, lc26T );
		float lc26A = max( material.roughness * material.roughness, 0.002 );
		vec3 lc26Glint = vec3( 0.0 );
${wetSlots(WET_LAMP_BODY, WET_LAMP_SLOTS, "uWetLampCount")}
		reflectedLight.directSpecular += lc26Glint * lc26Mirror;
	}
	// The beams' pools on the wet road: the broad, rough share of the water's microfacets (ripples, the aggregate's tops
	// through the film) sends some of a headlight's light back toward a camera behind the lamp, which the film's own
	// narrow highlight never does. GGX stretched along the view with Smith's shadowing, lit as the beams light the road
	// (the low beam's shape and fall-off). Its Fresnel is the view's (as a rough lobe's integral is: the sheen grows toward
	// the grazing pool far ahead, not under the bumper), and the film's cover varies across the road, so the pool reads
	// as water in patches rather than as a lit floor
	if ( lc26Mirror > 0.0 && uWetBeamCount > 0.5 ) {
		vec3 lc26BV = normalize( cameraPosition - vLc26WorldPos );
		vec3 lc26BN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
		float lc26BNV = max( dot( lc26BN, lc26BV ), 0.02 );
		vec3 lc26BT = lc26BV - lc26BN * dot( lc26BV, lc26BN );
		lc26BT = dot( lc26BT, lc26BT ) > 1e-8 ? normalize( lc26BT ) : vec3( 1.0, 0.0, 0.0 );
		vec3 lc26BB = cross( lc26BN, lc26BT );
		float lc26BR = mix( ${BEAM_SHEEN_FILM_ROUGHNESS.toFixed(2)}, ${BEAM_SHEEN_PUDDLE_ROUGHNESS.toFixed(2)}, lc26PuddleMask ) + ${BEAM_SHEEN_RAIN_ROUGHNESS.toFixed(2)} * uRainIntensity;
		float lc26BAx = lc26BR * lc26BR;
		float lc26BAy = min( 1.0, lc26BAx * ${BEAM_SHEEN_STRETCH.toFixed(1)} );
		float lc26BGa2 = lc26BAx * lc26BAy;
		float lc26BG1V = 2.0 * lc26BNV / ( lc26BNV + sqrt( lc26BGa2 + ( 1.0 - lc26BGa2 ) * lc26BNV * lc26BNV ) );
		float lc26BFr = 0.02 + 0.98 * pow( 1.0 - lc26BNV, 5.0 );
		float lc26BCover = clamp( ${BEAM_SHEEN_COVER[0].toFixed(2)} + ${BEAM_SHEEN_COVER[1].toFixed(2)} * lc26ValueNoise( vLc26WorldPos.xz / ${BEAM_SHEEN_COVER[2].toFixed(2)} ) + ${BEAM_SHEEN_COVER[3].toFixed(2)} * lc26ValueNoise( vLc26WorldPos.xz / ${BEAM_SHEEN_COVER[4].toFixed(2)} + 7.3 ), 0.1, 1.4 );
		float lc26Sheen = 0.0;
${wetSlots(WET_BEAM_BODY, WET_BEAM_SLOTS, "uWetBeamCount")}
		reflectedLight.directSpecular += vec3( ${BEAM_SHEEN_COLOR.map((c) => c.toFixed(2)).join(", ")} ) * ( lc26Sheen * lc26BCover * lc26Mirror * ${BEAM_SHEEN_SHARE.toFixed(2)} );
	}
#endif
#include <lights_fragment_end>
// Rubber on the road takes the sky's reflection away too: from the grazing views a mark is mostly a duller road
reflectedLight.indirectSpecular *= mix( 1.0, ${SKID_SPECULAR.toFixed(2)}, lc26Skid );
`,
	],
];
