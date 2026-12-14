import * as THREE from "three";
import type { BuiltTrackData } from "@/lib/track-data";
import type { InterpolatedPeerState } from "@/lib/sim/multiplayer-sync";
import type { SimulatorWheel } from "@/lib/sim/simulator-car";
import { looseSurfaceCode, tyreMarkLevel, wheelSurfaceCode } from "@/lib/sim/tyre-slide-fx";
import { placeholderStateTexture, sharedWetUniforms, stateMapUniforms } from "./asphalt-sheen";
import type { OffroadMap } from "./offroad-map";

/**
 * The track's state map: what every car does to the road, kept in a texture the asphalt reads (asphalt-sheen.ts and
 * its WebGPU twin). The road is covered by square tiles of world XZ (only the tiles along the road, packed into one
 * atlas render target; an index texture maps each tile of the grid to its slot), so a circuit gets about 12 cm per texel
 * on Ultra where one map over its bounds would get 25 to 50 cm. Channels:
 *   red    rubber the tyres lay where they run (over the static racing line, which shows at the session's rubber)
 *   green  skid marks, from each tyre's sliding heat (tyre-slide-fx.ts), every car's: the player's, the AI's (their
 *          field frame carries each wheel's mark level and surface) and online players' (from their poses)
 *   blue   dirt dragged onto the road by a wheel coming back from the grass or the gravel
 *   alpha  marbles thrown off line by hard cornering in the dry; in the wet, the drier paths the tyres leave
 *
 * Written on the GPU, on both renderers, with plain materials three converts to node materials on WebGPU: each frame's
 * wheel segments are clipped to their tiles on the CPU and drawn into the atlas as one additive draw; every channel
 * fades on its own clock by a subtractive full-atlas pass (whole 1/255 steps, so 8-bit storage never stalls). No
 * mipmaps: the asphalt fades the thin marks into their average by pixel footprint.
 *
 * Off on Low and on phones (the skid-mark ribbon of visual-fx.ts stays, and draws the player's marks everywhere): then
 * nothing here runs and the asphalt keeps the static mask.
 */

export type TrackStateQuality = "off" | "medium" | "high" | "ultra";

/**
 * TrackStateMap quality used by the Medium WebGL preset (drive-session.ts).
 * Defaults to "high" (today's 2048x2048 atlas) to preserve Medium's look; set to "medium" (1024x1024 atlas, 4x less
 * VRAM/fade fill) or "off" (skips atlas FBO + 2 road texture fetches/px on Medium) for A/B testing.
 */
export const MEDIUM_TRACK_STATE_QUALITY: TrackStateQuality = "high";

/**
 * Render cadence (Hz) of TrackStateMap's fade-only frames on WebGL ("high" / "medium"): frames with no new mark and
 * nothing to clear draw the fade at most this often (whole 1/255 steps over long periods: not visible). Frames with new
 * marks always draw. WebGPU (Ultra) draws every frame
 */
export const TRACK_STATE_WEBGL_HZ = 30;
/**
 * Update cadence (Hz) of TrackStateMap's mark laying on WebGL; 0 lays new segments every frame (today). 30 halves the
 * CPU polygon clipping at 60 fps, but the front of a skid or rubber mark then trails the tyre by 0.5-1 m on alternate
 * frames (a 30 Hz flicker of the gap, steps at 144 Hz): the A/B variant. WebGPU (Ultra) always updates every frame
 */
export const TRACK_STATE_UPDATE_WEBGL_HZ = 0;

/** Texels per tile side, and the largest atlas side, per quality */
const TILE_TEXELS: Record<Exclude<TrackStateQuality, "off">, number> = { medium: 32, high: 64, ultra: 128 };
const MAX_ATLAS_TEXELS: Record<Exclude<TrackStateQuality, "off">, number> = { medium: 1024, high: 2048, ultra: 4096 };
/** A tile's side (m), grown on long circuits until their tiles fit the atlas */
const BASE_TILE_M = 16;
/** Kept past the road's edge (m): the gutters, and wheels a little wide */
const ROAD_MARGIN_M = 4;
/** Vertices one frame's stamps may hold */
const MAX_VERTS = 24576;

/** One pass of a tyre adds this much (in 1/255 steps) to: laid rubber, the darkest skid mark, dirt, the drying line */
const RUBBER_PASS = 10;
const SKID_PASS = 210;
const DIRT_PASS = 150;
const DRYING_PASS = 60;
/** Marbles thrown off line per pass of a car cornering at full lateral acceleration */
const MARBLE_PASS = 14;
/**
 * Rubber a tyre leaves braking at the threshold without sliding past its peak (front, rear): too faint to see from one
 * car, it darkens a braking zone over a race's laps as real ones do
 */
const BRAKE_PASS_FRONT = 14;
const BRAKE_PASS_REAR = 7;
/** Brake pedal and speed (m/s) from which a braking tyre lays that rubber */
const BRAKE_MARK_PEDAL = 0.75;
const BRAKE_MARK_SPEED_MS = 18;
/** Seconds per 1/255 of fade: rubber (faster in the rain), skid marks, dirt, marbles, the drying line (in the rain) */
const RUBBER_FADE_S = 2.0;
const SKID_FADE_S = 1.2;
const DIRT_FADE_S = 0.25;
const MARBLE_FADE_S = 4.0;
const DRYING_FADE_RAIN_S = 0.6;
const DRYING_FADE_DRY_S = 3.0;
/** A wheel's dirt load falls by e over this much road (m) */
const DIRT_CARRY_M = 22;
/** Wheels lay a segment once they have moved this far (m); a longer jump is a reset, not a mark */
const MIN_SEGMENT_M = 0.3;
const MAX_SEGMENT_M = 4;
/** Skid-mark level's rise and fall (s), as the ribbon's: a mark does not break into dashes as the slide wavers */
const MARK_RISE_S = 0.03;
const MARK_FALL_S = 0.08;
/** The road is wet enough for the alpha channel to be the drying line (off-line wetness), and dry again */
const DRYING_ON = 0.08;
const DRYING_OFF = 0.03;
/** Tyre half widths (m), front and rear */
const FRONT_HALF_W = 0.15;
const REAR_HALF_W = 0.18;
/** A car's wheels in its own frame when its tyres are not sent (m; +X left, +Z forward), FR, FL, RR, RL */
const WHEEL_LOCAL: readonly (readonly [number, number])[] = [
  [-0.8, 1.6],
  [0.8, 1.6],
  [-0.8, -1.45],
  [0.8, -1.45],
];

/** A tyre's pass across its width: three strips, fading to nothing at the edges */
const STRIP_EDGES = [-1, -0.4, 0.4, 1] as const;
const STRIP_LEVEL = [0, 1, 1, 0] as const;

interface Layout {
  tileM: number;
  tileTexels: number;
  minX: number;
  minZ: number;
  gridW: number;
  gridH: number;
  /** Slot per grid tile, -1 where the road does not pass */
  slotOf: Int32Array;
  slotsPerRow: number;
  atlasW: number;
  atlasH: number;
  slots: number;
  index: Uint8Array;
}

/** The tiles the road (and its margin) crosses, packed into an atlas of at most `maxAtlas` texels a side */
export function buildTrackStateLayout(track: BuiltTrackData, tileTexels: number, maxAtlas: number): Layout | null {
  const samples = track.samples;
  if (samples.length < 2) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const s of samples) {
    const r = (s.width ?? 15) * 0.5 + ROAD_MARGIN_M;
    minX = Math.min(minX, s.position.x - r);
    maxX = Math.max(maxX, s.position.x + r);
    minZ = Math.min(minZ, s.position.z - r);
    maxZ = Math.max(maxZ, s.position.z + r);
  }
  if (!Number.isFinite(minX)) return null;
  const perSide = Math.floor(maxAtlas / tileTexels);
  const maxSlots = perSide * perSide;
  let tileM = BASE_TILE_M;
  for (let attempt = 0; attempt < 8; attempt++) {
    const gridW = Math.ceil((maxX - minX) / tileM) + 1;
    const gridH = Math.ceil((maxZ - minZ) / tileM) + 1;
    const slotOf = new Int32Array(gridW * gridH).fill(-1);
    let slots = 0;
    const mark = (x: number, z: number) => {
      const gx = Math.floor((x - minX) / tileM);
      const gz = Math.floor((z - minZ) / tileM);
      if (gx < 0 || gz < 0 || gx >= gridW || gz >= gridH) return;
      const k = gz * gridW + gx;
      if (slotOf[k] < 0) slotOf[k] = slots++;
    };
    const step = tileM / 4;
    for (let i = 0; i < samples.length; i++) {
      const a = samples[i];
      const b = samples[i + 1 < samples.length ? i + 1 : i];
      const len = Math.hypot(b.position.x - a.position.x, b.position.z - a.position.z);
      // A long jump (a point-to-point road's seam) is not filled in
      const n = len > 0 && len < 8 * tileM ? Math.ceil(len / step) : 1;
      for (let j = 0; j < n; j++) {
        const t = j / n;
        const px = a.position.x + (b.position.x - a.position.x) * t;
        const pz = a.position.z + (b.position.z - a.position.z) * t;
        const bx = a.binormal.x + (b.binormal.x - a.binormal.x) * t;
        const bz = a.binormal.z + (b.binormal.z - a.binormal.z) * t;
        const r = ((a.width ?? 15) + ((b.width ?? 15) - (a.width ?? 15)) * t) * 0.5 + ROAD_MARGIN_M;
        const m = Math.max(1, Math.ceil((2 * r) / step));
        for (let k = 0; k <= m; k++) {
          const lat = -r + (2 * r * k) / m;
          mark(px + bx * lat, pz + bz * lat);
        }
      }
    }
    if (slots > maxSlots) {
      tileM *= Math.sqrt(slots / maxSlots) * 1.04;
      continue;
    }
    const slotsPerRow = Math.ceil(Math.sqrt(slots));
    const rows = Math.ceil(slots / slotsPerRow);
    const index = new Uint8Array(gridW * gridH * 4);
    for (let k = 0; k < slotOf.length; k++) {
      const slot = slotOf[k];
      if (slot < 0) continue;
      index[k * 4] = slot % slotsPerRow;
      index[k * 4 + 1] = Math.floor(slot / slotsPerRow);
      index[k * 4 + 2] = 255;
      index[k * 4 + 3] = 255;
    }
    return { tileM, tileTexels, minX, minZ, gridW, gridH, slotOf, slotsPerRow, atlasW: slotsPerRow * tileTexels, atlasH: rows * tileTexels, slots, index };
  }
  return null;
}

/** One car's wheels between frames */
interface Trail {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly valid: Uint8Array;
  readonly mark: Float32Array;
  readonly dirt: Float32Array;
  /** The marbles' strip, off the car's outside */
  mx: number;
  mz: number;
  mValid: boolean;
  seen: number;
}

const newTrail = (): Trail => ({
  x: new Float64Array(4),
  z: new Float64Array(4),
  valid: new Uint8Array(4),
  mark: new Float32Array(4),
  dirt: new Float32Array(4),
  mx: 0,
  mz: 0,
  mValid: false,
  seen: 0,
});

/** What the map has laid, for `?profile` (the harness reads it) */
export interface TrackStateStats {
  quality: TrackStateQuality;
  metresPerTexel: number;
  tiles: number;
  atlas: string;
  frames: number;
  /** Segments stamped, all and from AI / online cars; segments with a skid mark, all and from AI / online cars */
  segments: number;
  peerSegments: number;
  skidSegments: number;
  peerSkidSegments: number;
  dirtSegments: number;
  marbleSegments: number;
  lastVerts: number;
  /** CPU ms of the last frame's stamping and drawing */
  lastCpuMs: number;
}

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _left = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _clear = new THREE.Color();

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The track's state map for one circuit; `setQuality("off")` keeps it built but idle */
export class TrackStateMap {
  private quality: TrackStateQuality = "off";
  private layout: Layout | null = null;
  private target: THREE.WebGLRenderTarget | null = null;
  private indexTex: THREE.DataTexture | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  private readonly stampGeom = new THREE.BufferGeometry();
  private readonly positions = new Float32Array(MAX_VERTS * 3);
  private readonly colors = new Float32Array(MAX_VERTS * 4);
  private readonly stampMesh: THREE.Mesh;
  private readonly fadeMat: THREE.MeshBasicMaterial;
  private readonly fadeMesh: THREE.Mesh;
  private verts = 0;
  private clearPending = true;
  private readonly fadeClock = [0, 0, 0, 0];
  private readonly fadePeriods = [0, 0, 0, 0];
  private readonly fadeSteps = [0, 0, 0, 0];
  private dryingAlpha = false;
  private clearAlpha = false;
  private frame = 0;
  private updateAccumS = Infinity;
  private renderAccumS = 0;
  private readonly trails = new Map<string, Trail>();
  private readonly stats: TrackStateStats = {
    quality: "off",
    metresPerTexel: 0,
    tiles: 0,
    atlas: "",
    frames: 0,
    segments: 0,
    peerSegments: 0,
    skidSegments: 0,
    peerSkidSegments: 0,
    dirtSegments: 0,
    marbleSegments: 0,
    lastVerts: 0,
    lastCpuMs: 0,
  };
  private cpuMs = 0;

  // Polygon scratch for clipping (up to 12 vertices of x, z, r, g, b, a)
  private readonly polyA = new Float64Array(12 * 6);
  private readonly polyB = new Float64Array(12 * 6);

  /**
   * `onWebGPU`: the session draws with three's WebGPU renderer, where the map lays and draws every frame; on WebGL the
   * fade-only frames (and, at a non-zero TRACK_STATE_UPDATE_WEBGL_HZ, the laying) are throttled, whatever the quality
   */
  constructor(
    private readonly track: BuiltTrackData,
    private readonly onWebGPU = false
  ) {
    this.stampGeom.setAttribute("position", new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.stampGeom.setAttribute("color", new THREE.BufferAttribute(this.colors, 4).setUsage(THREE.DynamicDrawUsage));
    this.stampGeom.setDrawRange(0, 0);
    const stampMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      toneMapped: false,
      fog: false,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    this.stampMesh = new THREE.Mesh(this.stampGeom, stampMat);
    this.stampMesh.frustumCulled = false;
    this.stampMesh.renderOrder = 1;
    this.fadeMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      toneMapped: false,
      fog: false,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.ReverseSubtractEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.ReverseSubtractEquation,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    const quad = new THREE.PlaneGeometry(1, 1);
    quad.translate(0.5, 0.5, 0);
    this.fadeMesh = new THREE.Mesh(quad, this.fadeMat);
    this.fadeMesh.frustumCulled = false;
    this.fadeMesh.renderOrder = 0;
    this.scene.add(this.fadeMesh, this.stampMesh);
    this.scene.matrixWorldAutoUpdate = true;
  }

  /** Ultra's off-road map (offroad-map.ts), handed each wheel segment off the paved road while it is enabled */
  offroad: OffroadMap | null = null;

  /** `?profile` testing: the player's tyres mark the road as if locked, to see where the marks land */
  debugMarks = false;

  get enabled(): boolean {
    return this.quality !== "off" && this.target !== null;
  }

  /** Builds (or frees) the map for a quality; the marks laid so far go with a change */
  setQuality(quality: TrackStateQuality): void {
    if (quality === this.quality) return;
    this.freeTargets();
    this.quality = quality;
    this.stats.quality = quality;
    if (quality !== "off") {
      const layout = buildTrackStateLayout(this.track, TILE_TEXELS[quality], MAX_ATLAS_TEXELS[quality]);
      if (layout) {
        this.layout = layout;
        const target = new THREE.WebGLRenderTarget(layout.atlasW, layout.atlasH, {
          type: THREE.UnsignedByteType,
          format: THREE.RGBAFormat,
          depthBuffer: false,
          stencilBuffer: false,
          generateMipmaps: false,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          wrapS: THREE.ClampToEdgeWrapping,
          wrapT: THREE.ClampToEdgeWrapping,
        });
        target.texture.colorSpace = THREE.NoColorSpace;
        target.texture.name = "track-state-atlas";
        this.target = target;
        const index = new THREE.DataTexture(layout.index, layout.gridW, layout.gridH, THREE.RGBAFormat, THREE.UnsignedByteType);
        index.minFilter = THREE.NearestFilter;
        index.magFilter = THREE.NearestFilter;
        index.generateMipmaps = false;
        index.flipY = false;
        index.colorSpace = THREE.NoColorSpace;
        index.needsUpdate = true;
        this.indexTex = index;
        const u = stateMapUniforms;
        u.uStateIndex.value = index;
        u.uStateAtlas.value = target.texture;
        u.uStateGrid.value.set(layout.minX, layout.minZ, 1 / layout.tileM, layout.tileM / layout.tileTexels);
        u.uStateGridSize.value.set(layout.gridW, layout.gridH);
        u.uStateAtlasInfo.value.set(layout.tileTexels, 1 / layout.atlasW, 1 / layout.atlasH);
        this.clearPending = true;
        this.fadeClock.fill(0);
        this.updateAccumS = Infinity;
        this.renderAccumS = 0;
        this.stats.metresPerTexel = layout.tileM / layout.tileTexels;
        this.stats.tiles = layout.slots;
        this.stats.atlas = `${layout.atlasW}x${layout.atlasH}`;
      }
    }
    stateMapUniforms.uStateOn.value = this.enabled ? 1 : 0;
    this.trails.clear();
  }

  /** The session's rubber (0..1, `meanRacingLineRubber`): how strongly the static racing line shows under the laid rubber */
  setRubber(rubber: number): void {
    // The baseline rubber (0.65) shows the static line as it always was; a green track barely
    stateMapUniforms.uStateRubber.value = Math.min(1, Math.max(0.12, rubber / 0.65));
  }

  /**
   * Lays this frame's marks: the player's wheels (when `playerActive`: not paused, in menus or replaying) and the other
   * cars' (when `peersActive`)
   */
  update(
    dt: number,
    player: {
      readonly wheels: readonly SimulatorWheel[];
      readonly worldQuaternion: THREE.Quaternion;
      readonly yawRateRadS: number;
      readonly vxMs: number;
      readonly telemetry: { readonly brake: number };
    } | null,
    peers: readonly InterpolatedPeerState[],
    peersActive: boolean
  ): void {
    if (!this.enabled) return;
    const rawDt = Math.min(0.1, Math.max(0, dt));
    let d = rawDt;
    if (!this.onWebGPU && TRACK_STATE_UPDATE_WEBGL_HZ > 0) {
      const intervalS = 1 / TRACK_STATE_UPDATE_WEBGL_HZ;
      this.updateAccumS += rawDt;
      if (this.updateAccumS < intervalS * 0.9) return;
      d = Number.isFinite(this.updateAccumS) ? Math.min(0.1, this.updateAccumS) : rawDt;
      this.updateAccumS = 0;
    }
    const t0 = performance.now();
    this.frame++;
    // In the wet the alpha channel is the drying line; the rain washes the marbles off as it takes over, and back
    const wet = sharedWetUniforms.uWetness.value;
    const drying = this.dryingAlpha ? wet > DRYING_OFF : wet > DRYING_ON;
    if (drying !== this.dryingAlpha) {
      this.dryingAlpha = drying;
      this.clearAlpha = true;
      stateMapUniforms.uStateDrying.value = drying ? 1 : 0;
    }
    if (player) {
      const w = player.wheels;
      const wx = this.wx;
      const wz = this.wz;
      for (let i = 0; i < 4; i++) {
        wx[i] = w[i].worldPos.x;
        wz[i] = w[i].worldPos.z;
        this.wm[i] = this.debugMarks ? 1 : tyreMarkLevel(w[i].fzN, w[i].combinedSlipNorm, w[i].slideSpeedMs, w[i].lockShare);
        this.ws[i] = wheelSurfaceCode(w[i].surfaceType, w[i].fzN, w[i].surfaceKind);
      }
      _left.set(1, 0, 0).applyQuaternion(player.worldQuaternion);
      this.stampCar("player", d, Math.abs(player.vxMs), player.yawRateRadS, player.telemetry.brake, false);
    }
    if (peersActive) {
      // Not the lap ghost: it is a recording, not a car on the road
      for (let k = 0; k < peers.length; k++) if (!peers[k].ghost) this.stampPeer(peers[k], d);
    }
    // Cars no longer drawn lose their trails (a car back on track starts a new mark)
    for (const [id, t] of this.trails) if (t.seen !== this.frame) this.trails.delete(id);
    this.cpuMs = performance.now() - t0;
  }

  private readonly wx = new Float64Array(4);
  private readonly wz = new Float64Array(4);
  private readonly wm = new Float64Array(4);
  private readonly ws = new Int8Array(4);

  private stampPeer(p: InterpolatedPeerState, dt: number): void {
    const q = p.quaternion;
    const tyres = p.wheels?.tyres;
    _left.set(1, 0, 0).applyQuaternion(q);
    _fwd.set(0, 0, 1).applyQuaternion(q);
    for (let i = 0; i < 4; i++) {
      const c = tyres?.[i]?.contactInCar;
      if (c) _v.set(c.x, c.y, c.z);
      else _v.set(WHEEL_LOCAL[i][0], 0, WHEEL_LOCAL[i][1]);
      _v.applyQuaternion(q).add(p.position);
      this.wx[i] = _v.x;
      this.wz[i] = _v.z;
    }
    const speed = Math.hypot(p.linearVelocity.x, p.linearVelocity.z);
    const fx = p.wheelFx;
    if (fx) {
      for (let i = 0; i < 4; i++) {
        this.wm[i] = fx.mark[i];
        this.ws[i] = fx.surface[i];
      }
    } else {
      // From the pose alone (online players, replays): the rear tyres mark as the car slides sideways, the fronts less
      const vf = p.linearVelocity.x * _fwd.x + p.linearVelocity.z * _fwd.z;
      const vl = p.linearVelocity.x * _left.x + p.linearVelocity.z * _left.z;
      const slide = smoothstep(0.12, 0.3, Math.atan2(Math.abs(vl), Math.abs(vf))) * smoothstep(8, 16, speed);
      for (let i = 0; i < 4; i++) {
        this.wm[i] = i < 2 ? 0.4 * slide : slide;
        this.ws[i] = 0;
      }
    }
    this.stampCar(p.peerId, dt, speed, p.yawRateRadS ?? 0, p.brake, true);
  }

  /** Stamps one car's wheels from `wx`/`wz`/`wm`/`ws`; `_left` holds its left axis */
  private stampCar(id: string, dt: number, speed: number, yawRate: number, brake: number, peer: boolean): void {
    let t = this.trails.get(id);
    if (!t) this.trails.set(id, (t = newTrail()));
    t.seen = this.frame;
    const drying = this.dryingAlpha;
    const braking = !drying && brake > BRAKE_MARK_PEDAL && speed > BRAKE_MARK_SPEED_MS;
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < 4; i++) {
      const x = this.wx[i];
      const z = this.wz[i];
      cx += x * 0.25;
      cz += z * 0.25;
      const surface = this.ws[i];
      if (!(surface >= 0)) {
        t.valid[i] = 0;
        continue;
      }
      // The road and its kerbs: the map's own surface (paved run-off, code 2, takes its marks from the ribbon)
      const paved = surface <= 1;
      const loose = looseSurfaceCode(surface);
      const target = paved ? this.wm[i] : 0;
      const prev = t.mark[i];
      t.mark[i] = prev + (target - prev) * (1 - Math.exp(-dt / (target > prev ? MARK_RISE_S : MARK_FALL_S)));
      // Grass and gravel stick to the tyre and come back onto the road with it; paved run-off does not
      if (loose && speed > 2) t.dirt[i] = 1;
      if (!t.valid[i]) {
        t.x[i] = x;
        t.z[i] = z;
        t.valid[i] = 1;
        continue;
      }
      const dx = x - t.x[i];
      const dz = z - t.z[i];
      const len = Math.hypot(dx, dz);
      // A long frame at speed moves a wheel further than the reset distance: allow what the car could cover
      const maxLen = Math.max(MAX_SEGMENT_M, 1.5 * speed * dt);
      if (len > maxLen) {
        t.x[i] = x;
        t.z[i] = z;
        continue;
      }
      if (len < MIN_SEGMENT_M) continue;
      if (paved) {
        const mark = t.mark[i] > 0.04 ? t.mark[i] : 0;
        const dirt = t.dirt[i] > 0.03 ? t.dirt[i] : 0;
        this.stampSegment(
          t.x[i],
          t.z[i],
          x,
          z,
          i < 2 ? FRONT_HALF_W : REAR_HALF_W,
          RUBBER_PASS / 255,
          (mark * SKID_PASS + (braking ? (i < 2 ? BRAKE_PASS_FRONT : BRAKE_PASS_REAR) : 0)) / 255,
          (dirt * DIRT_PASS) / 255,
          drying ? DRYING_PASS / 255 : 0
        );
        this.stats.segments++;
        if (peer) this.stats.peerSegments++;
        if (mark > 0) {
          this.stats.skidSegments++;
          if (peer) this.stats.peerSkidSegments++;
        }
        if (dirt > 0) this.stats.dirtSegments++;
        t.dirt[i] *= Math.exp(-len / DIRT_CARRY_M);
      } else if (loose && this.offroad?.enabled) {
        // Off the paved road: Ultra's ruts in the gravel and flattened grass (offroad-map.ts)
        this.offroad.stampWheel(t.x[i], t.z[i], x, z, surface, i < 2 ? FRONT_HALF_W : REAR_HALF_W, this.wm[i]);
      }
      t.x[i] = x;
      t.z[i] = z;
    }
    // Marbles: rubber worn off by hard cornering is thrown wide, off the line on the corner's outside
    if (drying) {
      t.mValid = false;
      return;
    }
    const lat = Math.abs(yawRate * speed);
    const amount = smoothstep(10, 30, lat) * smoothstep(12, 25, speed);
    if (amount <= 0.02) {
      t.mValid = false;
      return;
    }
    // Yaw rate + turns right: the outside is the car's left; scattered across a band a metre or so wide
    const side = (yawRate > 0 ? 1 : -1) * (1.9 + 1.2 * Math.random());
    const mx = cx + _left.x * side;
    const mz = cz + _left.z * side;
    if (!t.mValid) {
      t.mx = mx;
      t.mz = mz;
      t.mValid = true;
      return;
    }
    const len = Math.hypot(mx - t.mx, mz - t.mz);
    if (len > Math.max(MAX_SEGMENT_M, 1.5 * speed * dt)) {
      t.mx = mx;
      t.mz = mz;
      return;
    }
    if (len < MIN_SEGMENT_M) return;
    this.stampSegment(t.mx, t.mz, mx, mz, 0.9, 0, 0, 0, (amount * MARBLE_PASS) / 255);
    this.stats.marbleSegments++;
    t.mx = mx;
    t.mz = mz;
  }

  /**
   * A tyre's pass from (x0, z0) to (x1, z1): three strips across it, full in the middle and fading to nothing at the
   * edges, adding r, g, b, a
   */
  private stampSegment(x0: number, z0: number, x1: number, z1: number, halfW: number, r: number, g: number, b: number, a: number): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (!(len > 0)) return;
    // Across the segment
    const px = -dz / len;
    const pz = dx / len;
    for (let s = 0; s < 3; s++) {
      const la = STRIP_EDGES[s] * halfW;
      const lb = STRIP_EDGES[s + 1] * halfW;
      const ka = STRIP_LEVEL[s];
      const kb = STRIP_LEVEL[s + 1];
      const p = this.polyA;
      // x, z, r, g, b, a per vertex, round the strip
      this.setVert(p, 0, x0 + px * la, z0 + pz * la, ka, r, g, b, a);
      this.setVert(p, 1, x1 + px * la, z1 + pz * la, ka, r, g, b, a);
      this.setVert(p, 2, x1 + px * lb, z1 + pz * lb, kb, r, g, b, a);
      this.setVert(p, 3, x0 + px * lb, z0 + pz * lb, kb, r, g, b, a);
      this.emitPolygon(4);
    }
  }

  private setVert(p: Float64Array, i: number, x: number, z: number, k: number, r: number, g: number, b: number, a: number): void {
    const o = i * 6;
    p[o] = x;
    p[o + 1] = z;
    p[o + 2] = r * k;
    p[o + 3] = g * k;
    p[o + 4] = b * k;
    p[o + 5] = a * k;
  }

  /** Clips the polygon in `polyA` to each tile it crosses and writes it into that tile's slot of the atlas */
  private emitPolygon(n: number): void {
    const L = this.layout!;
    const src = this.polyA;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, src[i * 6]);
      x1 = Math.max(x1, src[i * 6]);
      z0 = Math.min(z0, src[i * 6 + 1]);
      z1 = Math.max(z1, src[i * 6 + 1]);
    }
    const gx0 = Math.max(0, Math.floor((x0 - L.minX) / L.tileM));
    const gx1 = Math.min(L.gridW - 1, Math.floor((x1 - L.minX) / L.tileM));
    const gz0 = Math.max(0, Math.floor((z0 - L.minZ) / L.tileM));
    const gz1 = Math.min(L.gridH - 1, Math.floor((z1 - L.minZ) / L.tileM));
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const slot = L.slotOf[gz * L.gridW + gx];
        if (slot < 0) continue;
        const tx0 = L.minX + gx * L.tileM;
        const tz0 = L.minZ + gz * L.tileM;
        let poly = src;
        let count = n;
        if (x0 < tx0 || x1 > tx0 + L.tileM || z0 < tz0 || z1 > tz0 + L.tileM) {
          // Copy, then clip against the tile's four edges
          const work = this.polyB;
          work.set(src.subarray(0, n * 6));
          count = clipAxis(work, count, 0, tx0, 1, this.clipTmp);
          count = clipAxis(work, count, 0, tx0 + L.tileM, -1, this.clipTmp);
          count = clipAxis(work, count, 1, tz0, 1, this.clipTmp);
          count = clipAxis(work, count, 1, tz0 + L.tileM, -1, this.clipTmp);
          if (count < 3) continue;
          poly = work;
        }
        this.writeFan(poly, count, slot % L.slotsPerRow, Math.floor(slot / L.slotsPerRow), tx0, tz0);
      }
    }
  }

  private readonly clipTmp = new Float64Array(12 * 6);

  /** A convex polygon as a triangle fan, in atlas coordinates (0..1) */
  private writeFan(p: Float64Array, n: number, sx: number, sy: number, tx0: number, tz0: number): void {
    const L = this.layout!;
    const tris = n - 2;
    if (this.verts + tris * 3 > MAX_VERTS) return;
    const texPerM = L.tileTexels / L.tileM;
    const ou = sx * L.tileTexels;
    const ov = sy * L.tileTexels;
    const iu = 1 / L.atlasW;
    const iv = 1 / L.atlasH;
    const pos = this.positions;
    const col = this.colors;
    for (let t = 0; t < tris; t++) {
      for (let j = 0; j < 3; j++) {
        const o = (j === 0 ? 0 : t + j) * 6;
        const v = this.verts++;
        pos[v * 3] = (ou + (p[o] - tx0) * texPerM) * iu;
        pos[v * 3 + 1] = (ov + (p[o + 1] - tz0) * texPerM) * iv;
        pos[v * 3 + 2] = 0;
        col[v * 4] = p[o + 2];
        col[v * 4 + 1] = p[o + 3];
        col[v * 4 + 2] = p[o + 4];
        col[v * 4 + 3] = p[o + 5];
      }
    }
  }

  /**
   * What draws into the map, to build its programs ahead: its scene, camera and target, and a switch that shows every
   * mesh of it (the stamp shows only once marks are laid, and its first draw compiled mid-drive). null while off
   */
  forCompile(): { scene: THREE.Scene; camera: THREE.Camera; target: THREE.WebGLRenderTarget; showAll(): () => void } | null {
    if (!this.target) return null;
    return {
      scene: this.scene,
      camera: this.camera,
      target: this.target,
      showAll: () => {
        const stamp = this.stampMesh.visible;
        const fade = this.fadeMesh.visible;
        this.stampMesh.visible = true;
        this.fadeMesh.visible = true;
        return () => {
          this.stampMesh.visible = stamp;
          this.fadeMesh.visible = fade;
        };
      },
    };
  }

  /**
   * Draws this frame's stamps and the fades due into the atlas. Call once a frame before the scene is drawn; nothing is
   * drawn on a frame with no stamps and no fade due. In a headset too: XR is switched off around the atlas's draw
   */
  render(renderer: THREE.WebGLRenderer, dt: number): void {
    if (!this.enabled || !this.target) return;
    const rawDt = Math.min(0.25, Math.max(0, dt));
    let d = rawDt;
    if (!this.onWebGPU && TRACK_STATE_WEBGL_HZ > 0) {
      const intervalS = 1 / TRACK_STATE_WEBGL_HZ;
      this.renderAccumS += rawDt;
      if (this.verts === 0 && !this.clearPending && !this.clearAlpha && this.renderAccumS < intervalS * 0.9) return;
      d = Math.min(0.25, this.renderAccumS);
      this.renderAccumS = 0;
    }
    const t0 = performance.now();
    // Each channel's fade clock: whole 1/255 steps once their period has passed
    const rain = sharedWetUniforms.uRainIntensity.value;
    const periods = this.fadePeriods;
    periods[0] = RUBBER_FADE_S / (1 + 3 * rain);
    periods[1] = SKID_FADE_S;
    periods[2] = DIRT_FADE_S;
    periods[3] = this.dryingAlpha ? DRYING_FADE_RAIN_S + (1 - rain) * (DRYING_FADE_DRY_S - DRYING_FADE_RAIN_S) : MARBLE_FADE_S;
    const steps = this.fadeSteps;
    steps[0] = 0;
    steps[1] = 0;
    steps[2] = 0;
    steps[3] = 0;
    let fade = false;
    for (let c = 0; c < 4; c++) {
      this.fadeClock[c] += d;
      const n = Math.floor(this.fadeClock[c] / periods[c]);
      if (n > 0) {
        this.fadeClock[c] -= n * periods[c];
        steps[c] = Math.min(255, n);
        fade = true;
      }
    }
    if (this.clearAlpha) {
      steps[3] = 255;
      fade = true;
      this.clearAlpha = false;
    }
    const verts = this.verts;
    this.verts = 0;
    if (!fade && verts === 0 && !this.clearPending) return;
    this.fadeMesh.visible = fade;
    if (fade) {
      this.fadeMat.color.setRGB(steps[0] / 255, steps[1] / 255, steps[2] / 255);
      this.fadeMat.opacity = steps[3] / 255;
    }
    this.stampMesh.visible = verts > 0;
    if (verts > 0) {
      const pa = this.stampGeom.getAttribute("position") as THREE.BufferAttribute;
      const ca = this.stampGeom.getAttribute("color") as THREE.BufferAttribute;
      pa.clearUpdateRanges();
      ca.clearUpdateRanges();
      pa.addUpdateRange(0, verts * 3);
      ca.addUpdateRange(0, verts * 4);
      pa.needsUpdate = true;
      ca.needsUpdate = true;
      this.stampGeom.setDrawRange(0, verts);
    }
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevXr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    renderer.autoClear = false;
    try {
      renderer.setRenderTarget(this.target);
      if (this.clearPending) {
        this.clearPending = false;
        renderer.getClearColor(_clear);
        const alpha = renderer.getClearAlpha();
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, false, false);
        renderer.setClearColor(_clear, alpha);
      }
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.xr.enabled = prevXr;
    }
    this.stats.frames++;
    this.stats.lastVerts = verts;
    this.stats.lastCpuMs = this.cpuMs + (performance.now() - t0);
  }

  /** What the map has laid so far (`?profile`) */
  getStats(): Readonly<TrackStateStats> {
    return this.stats;
  }

  /** The atlas, for inspection (`?profile`) */
  get atlas(): THREE.WebGLRenderTarget | null {
    return this.target;
  }

  private freeTargets(): void {
    this.target?.dispose();
    this.indexTex?.dispose();
    this.target = null;
    this.indexTex = null;
    this.layout = null;
    stateMapUniforms.uStateOn.value = 0;
    stateMapUniforms.uStateIndex.value = placeholderStateTexture;
    stateMapUniforms.uStateAtlas.value = placeholderStateTexture;
  }

  dispose(): void {
    this.freeTargets();
    this.stampGeom.dispose();
    (this.stampMesh.material as THREE.Material).dispose();
    this.fadeMesh.geometry.dispose();
    this.fadeMat.dispose();
    this.trails.clear();
  }
}

/**
 * Sutherland-Hodgman against one axis-aligned edge, in place: keeps the side where `sign * (coord - at) >= 0`
 * (`axis` 0 = x, 1 = z), interpolating the colours along cut edges
 */
export function clipAxis(p: Float64Array, n: number, axis: 0 | 1, at: number, sign: 1 | -1, tmp: Float64Array): number {
  if (n < 3) return 0;
  let m = 0;
  for (let i = 0; i < n; i++) {
    const a = i * 6;
    const b = ((i + 1) % n) * 6;
    const da = sign * (p[a + axis] - at);
    const db = sign * (p[b + axis] - at);
    if (da >= 0 && m < 12) {
      for (let k = 0; k < 6; k++) tmp[m * 6 + k] = p[a + k];
      m++;
    }
    if ((da >= 0) !== (db >= 0) && m < 12) {
      const t = da / (da - db);
      for (let k = 0; k < 6; k++) tmp[m * 6 + k] = p[a + k] + (p[b + k] - p[a + k]) * t;
      m++;
    }
  }
  p.set(tmp.subarray(0, m * 6));
  return m;
}
