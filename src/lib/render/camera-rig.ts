import * as THREE from "three";
import { SegmentOccluder, type NearestHit } from "./segment-occluder";
import { carJumped, CHASE_CAMERA_PRESETS, type ChaseCameraInput, DynamicChaseCamera } from "./chase-camera";
import { CAMERA_MODES, FALLBACK_COCKPIT_FOV_DEG, isChaseCameraMode } from "./camera-modes";
import { FreeCameraController, type FreeCameraInput } from "./free-camera";
import { clampFov } from "@/lib/settings/player-settings";
import type { CameraMode, CarTelemetry, TrackSamplePoint } from "@/types/f1";
import { type BuiltTrackData, createTrackSampleBuffer, type TrackProjectionResult } from "@/lib/track-data";
import type { SimulatorCar } from "@/lib/sim/simulator-car";
import type { Lc26CameraAnchor } from "@/lib/lc26-car-model";
import { type AerialPose, MenuAerial } from "./menu-aerial";
import { FreeLookHead, HelmetCam } from "./head-motion";
import { CAMERA_FEEL_MICRO_GAIN, cameraBuffet, type CameraBuffetOutput, type CameraFeelFrame } from "./camera-feel";

const TWO_PI = Math.PI * 2;
const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

// ---------------------------------------------------------------------------------------------------------------
// Cockpit micro-shake
// ---------------------------------------------------------------------------------------------------------------

const SHAKE_HPF_HZ = 2;
const SHAKE_HPF_RC = 1 / (TWO_PI * SHAKE_HPF_HZ);
/** Leaky integral of the high-passed suspension velocity, so the displacement estimate cannot drift */
const SHAKE_LEAK_S = 0.5;
/** Body rotation per mm of axle differential, with a little gain for visibility (rad per mm) */
const WHEELBASE_MM = 3400;
const TRACK_MM = 1460;
const PITCH_GAIN = 1.5;
const ROLL_GAIN = 1.5;
const HEAVE_GAIN_M_PER_MM = 0.5e-3;

const SHAKE_FREQ_HZ = 9;
const SHAKE_ZETA = 0.35;

const PITCH_LIMIT_RAD = 0.6 * DEG2RAD;
const ROLL_LIMIT_RAD = 0.6 * DEG2RAD;
const HEAVE_LIMIT_M = 0.004;

/** Kerb-strike velocity kicks at 120 km/h (scaled by speed) */
const KERB_ROLL_KICK_RAD_S = 0.25;
const KERB_PITCH_KICK_RAD_S = 0.1;
const KERB_HEAVE_KICK_M_S = 0.05;
/** Random angular acceleration (rad/s^2) while a kerb is under a wheel, scaled by speed */
const KERB_NOISE_RAD_S2 = 4;

export interface MicroShakeOutput {
  /** Chassis pitch, rad. Positive = nose down (rotation about +X) */
  pitchRad: number;
  /** Chassis roll, rad. Positive = left side up (rotation about +Z) */
  rollRad: number;
  /** Chassis heave, m. Positive = up */
  heaveM: number;
}

/**
 * Small, fast chassis motion from the suspension: the four travel signals are differentiated, high-passed at
 * 2 Hz, leaky-integrated into an axle-differential estimate, and fed to a 9 Hz / zeta 0.35 spring-damper per axis.
 * Kerb strikes add velocity kicks on the rising edge of onKerbLeft/onKerbRight, plus noise while on a kerb.
 * Output is clamped to 0.6 deg pitch/roll and 4 mm heave. The same object is returned on every call.
 */
export class CockpitMicroShake {
  private readonly out: MicroShakeOutput = { pitchRad: 0, rollRad: 0, heaveM: 0 };
  private readonly prevTravel = new Float64Array(4);
  private readonly prevVel = new Float64Array(4);
  private readonly hpfVel = new Float64Array(4);
  private readonly disp = new Float64Array(4);
  private pitch = 0;
  private pitchV = 0;
  private roll = 0;
  private rollV = 0;
  private heave = 0;
  private heaveV = 0;
  private prevKerbL = false;
  private prevKerbR = false;
  private seed = 0x2545f491;
  private initialised = false;

  update(dt: number, t: CarTelemetry): MicroShakeOutput {
    const travel = t.suspensionTravelMm;
    const h = dt > 0 ? Math.min(dt, 0.05) : 0;

    if (!this.initialised) {
      for (let i = 0; i < 4; i++) {
        this.prevTravel[i] = travel[i];
        this.prevVel[i] = 0;
        this.hpfVel[i] = 0;
        this.disp[i] = 0;
      }
      this.prevKerbL = t.onKerbLeft;
      this.prevKerbR = t.onKerbRight;
      this.initialised = true;
      return this.write();
    }
    if (h <= 0) return this.write();

    // Velocity -> one-pole high-pass (2 Hz) -> leaky integral = high-passed axle travel (mm)
    const aHp = SHAKE_HPF_RC / (SHAKE_HPF_RC + h);
    const leak = Math.exp(-h / SHAKE_LEAK_S);
    for (let i = 0; i < 4; i++) {
      const vel = (travel[i] - this.prevTravel[i]) / h;
      const hp = aHp * (this.hpfVel[i] + vel - this.prevVel[i]);
      this.hpfVel[i] = hp;
      this.prevVel[i] = vel;
      this.prevTravel[i] = travel[i];
      this.disp[i] = this.disp[i] * leak + hp * h;
    }

    // Combine corners into pitch / roll / heave targets. Index order is FL, FR, RL, RR.
    const front = (this.disp[0] + this.disp[1]) * 0.5;
    const rear = (this.disp[2] + this.disp[3]) * 0.5;
    const left = (this.disp[0] + this.disp[2]) * 0.5;
    const right = (this.disp[1] + this.disp[3]) * 0.5;
    const mean = (this.disp[0] + this.disp[1] + this.disp[2] + this.disp[3]) * 0.25;
    const pitchTarget = clampAbs(((front - rear) / WHEELBASE_MM) * PITCH_GAIN, PITCH_LIMIT_RAD * 2);
    const rollTarget = clampAbs(((right - left) / TRACK_MM) * ROLL_GAIN, ROLL_LIMIT_RAD * 2);
    const heaveTarget = clampAbs(-mean * HEAVE_GAIN_M_PER_MM, HEAVE_LIMIT_M * 2);

    // Kerb strikes
    const speed = clamp01(t.speedKmh / 120);
    if (t.onKerbLeft && !this.prevKerbL) {
      this.rollV -= KERB_ROLL_KICK_RAD_S * speed;
      this.pitchV += KERB_PITCH_KICK_RAD_S * speed;
      this.heaveV += KERB_HEAVE_KICK_M_S * speed;
    }
    if (t.onKerbRight && !this.prevKerbR) {
      this.rollV += KERB_ROLL_KICK_RAD_S * speed;
      this.pitchV += KERB_PITCH_KICK_RAD_S * speed;
      this.heaveV += KERB_HEAVE_KICK_M_S * speed;
    }
    this.prevKerbL = t.onKerbLeft;
    this.prevKerbR = t.onKerbRight;
    if (t.onKerbLeft || t.onKerbRight) {
      const n = this.noise() * KERB_NOISE_RAD_S2 * speed * h;
      this.rollV += t.onKerbLeft ? -n : n;
      this.pitchV += this.noise() * KERB_NOISE_RAD_S2 * 0.5 * speed * h;
    }

    // Spring-damper per axis, semi-implicit Euler in two substeps
    const omega = TWO_PI * SHAKE_FREQ_HZ;
    const omega2 = omega * omega;
    const damp = 2 * SHAKE_ZETA * omega;
    const hs = h * 0.5;
    for (let s = 0; s < 2; s++) {
      this.pitchV += (omega2 * (pitchTarget - this.pitch) - damp * this.pitchV) * hs;
      this.pitch += this.pitchV * hs;
      this.rollV += (omega2 * (rollTarget - this.roll) - damp * this.rollV) * hs;
      this.roll += this.rollV * hs;
      this.heaveV += (omega2 * (heaveTarget - this.heave) - damp * this.heaveV) * hs;
      this.heave += this.heaveV * hs;
    }

    // Clamp; zero the velocity at the limit so the spring does not wind up
    if (Math.abs(this.pitch) > PITCH_LIMIT_RAD) {
      this.pitch = Math.sign(this.pitch) * PITCH_LIMIT_RAD;
      this.pitchV = 0;
    }
    if (Math.abs(this.roll) > ROLL_LIMIT_RAD) {
      this.roll = Math.sign(this.roll) * ROLL_LIMIT_RAD;
      this.rollV = 0;
    }
    if (Math.abs(this.heave) > HEAVE_LIMIT_M) {
      this.heave = Math.sign(this.heave) * HEAVE_LIMIT_M;
      this.heaveV = 0;
    }
    return this.write();
  }

  reset(): void {
    this.out.pitchRad = 0;
    this.out.rollRad = 0;
    this.out.heaveM = 0;
    this.prevTravel.fill(0);
    this.prevVel.fill(0);
    this.hpfVel.fill(0);
    this.disp.fill(0);
    this.pitch = 0;
    this.pitchV = 0;
    this.roll = 0;
    this.rollV = 0;
    this.heave = 0;
    this.heaveV = 0;
    this.initialised = false;
  }

  private write(): MicroShakeOutput {
    this.out.pitchRad = this.pitch;
    this.out.rollRad = this.roll;
    this.out.heaveM = this.heave;
    return this.out;
  }

  /** Deterministic LCG in [-1, 1): no allocation, same sequence every run */
  private noise(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2147483648 - 1;
  }
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function clampAbs(x: number, limit: number): number {
  return x > limit ? limit : x < -limit ? -limit : x;
}

// ---------------------------------------------------------------------------------------------------------------
// Trackside broadcast director
// ---------------------------------------------------------------------------------------------------------------

const STATION_SPACING_M = 280;
const STATION_MIN = 14;
const STATION_MAX = 20;
/** Share of the car's travel through a station's sector that the dolly follows (the car passes a slower camera) */
const DOLLY_RATIO = 0.55;
/** Control points per dolly spline (enough to follow a corner over the longer travel) */
const DOLLY_POINTS = 6;
/** Lateral distance of the camera from the centreline, on the outside of the corner */
const OFFSET_M = 32;
/** Camera heights above the track, cycled per station (3.5..8 m range) */
const HEIGHTS_M = [4.5, 5.5, 6.5] as const;
/** Window used to refine a station onto the strongest curvature, and to decide which side is outside */
const APEX_SEARCH_M = 60;
const SIDE_WINDOW_M = 80;
const SIDE_CURVE_THRESHOLD_RAD = 0.05;
/** Switch to a new station only when it is this much closer (m) than the current one */
const SWITCH_HYSTERESIS_M = 40;

const FRAME_HALF_HEIGHT_M = 7.5;
const FOV_MIN_DEG = 18;
const FOV_MAX_DEG = 24;
const FOV_SMOOTH_S = 0.5;
const KERB_TIGHTEN_DEG = 3;
const KERB_IN_S = 0.12;
const KERB_OUT_S = 0.35;

const LOOK_SMOOTH_S = 0.15;
const LOOK_LEAD_S = 0.15;
const LOOK_HEIGHT_M = 0.6;
/** A hit closer than this to the car's end of the sight line counts as clear (the car's own surroundings) */
const OCCLUSION_MARGIN_M = 6;
/** The car's roof over the road (m): a sight line to the wheels can pass under a girder or a hoarding that hides the car */
const ROOF_HEIGHT_M = 1.2;
/** Where along a station's sector the view is tested: this many places of the car, each with the camera where it is then */
const COVERAGE_SAMPLES = 9;
/** A station seeing less of its sector than this, wherever it is put, is dropped: its neighbours film its stretch */
const MIN_CLEAR_SHARE = 0.6;
/** How far over a camera the ground is looked for (m): a camera under it is inside an embankment */
const BURIED_REACH_M = 60;
/**
 * Fallback placements for a blocked station: [side multiplier, offset from centreline (m), extra height (m)], in order
 * of preference (the first fully clear one is taken, else the one that sees the most): the other side, closer in,
 * higher up, then close to the road and high over it, above fences, hoardings and banks
 */
const OCCLUSION_ALTERNATIVES: readonly (readonly [number, number, number])[] = [
  [-1, OFFSET_M, 0],
  [1, 20, 0],
  [-1, 20, 0],
  [1, 20, 8],
  [-1, 20, 8],
  [1, 14, 14],
  [-1, 14, 14],
  [1, OFFSET_M, 10],
  [-1, OFFSET_M, 10],
  [1, 10, 6],
  [-1, 10, 6],
  [1, 9, 12],
  [-1, 9, 12],
  [1, 7, 20],
  [-1, 7, 20],
];
const UP_DIR = new THREE.Vector3(0, 1, 0);

/** A material a sight line passes: not drawn at all (a collider's), or all but clear */
function seenThrough(m: THREE.Material): boolean {
  return !m.visible || !m.colorWrite || (m.transparent && m.opacity < 0.2);
}

/**
 * What stands between the TV cameras and the track under `trackRoot`: every drawn mesh (road, terrain, walls, fences,
 * bridges, stands, hoardings, trees). Hidden objects are left out, but a level-of-detail group gives its nearest
 * level whichever one happens to be shown: the trees' far tiles are hidden or pooled away by where the camera was
 * last (scenery-instances.ts), and read as they stood, the forest far from the menu's camera blocked nothing. Not the
 * objects drifting high over the circuit (drifting-objects.ts): they move, and block no sight line.
 */
export function sightLineOccluders(trackRoot: THREE.Object3D): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  const visit = (obj: THREE.Object3D, forced: boolean) => {
    if (!obj.visible && !forced) return;
    const lod = obj as THREE.LOD;
    if (lod.isLOD && lod.levels.length > 0) {
      // The nearest level that still has geometry (a pooled level is an empty stand-in)
      const level = lod.levels.find((l) => hasMesh(l.object)) ?? lod.levels[0];
      visit(level.object, true);
      for (const child of lod.children) if (!lod.levels.some((l) => l.object === child)) visit(child, false);
      return;
    }
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && !mesh.geometry.getAttribute("_drift")) out.push(obj);
    for (const child of obj.children) visit(child, false);
  };
  visit(trackRoot, false);
  return out;
}

function hasMesh(obj: THREE.Object3D): boolean {
  let found = false;
  obj.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) found = true;
  });
  return found;
}

export interface BroadcastCameraOutput {
  position: THREE.Vector3;
  lookAt: THREE.Vector3;
  fovDeg: number;
  cameraIndex: number;
  /** True for the one frame in which the station changed; the caller should snap instead of smoothing */
  cut: boolean;
}

/**
 * Automatic trackside TV cameras. Stations sit on the outside of the lap's corners about 32 m from the
 * centreline and 4.5 to 6.5 m high. Each owns a four-point CatmullRom dolly spanning 70 m, parallel to the track,
 * that the camera glides along as the car passes. The active station is the nearest by track distance, with
 * hysteresis. Look-at is critically damped and leads the car by its velocity; FOV holds the car at a roughly
 * constant screen size (clamped to 18..24 deg) and tightens 3 deg on kerbs. The output object is preallocated and
 * returned on every call.
 */
export class TracksideBroadcastDirector {
  private readonly lengthM: number;
  private readonly sampleCount: number;
  private readonly ds: number;
  private readonly samples: BuiltTrackData["samples"];
  private readonly stationCount: number;
  private readonly centreS: Float64Array;
  private readonly curves: THREE.CatmullRomCurve3[];
  private readonly stationSide: number[] = [];
  /** Stations still filming: occlusionSteps drops one that sees too little of its sector from anywhere it tried */
  private readonly active: boolean[] = [];
  /** Half the track distance between stations: the car's travel through one station's sector (m) */
  private readonly sectorHalfM: number;
  /** Half the dolly's own length along the track (m) */
  private readonly dollyHalfM: number;

  private readonly out: BroadcastCameraOutput = {
    position: new THREE.Vector3(),
    lookAt: new THREE.Vector3(),
    fovDeg: FOV_MAX_DEG,
    cameraIndex: 0,
    cut: false,
  };
  private readonly lookVel = new THREE.Vector3();
  private readonly lead = new THREE.Vector3();
  /** The look-at target of the last update, which followDamped3 takes the target to have moved on from */
  private readonly prevLead = new THREE.Vector3();
  /** Station on air; -1 until the next update primes the director (after construction, reset() or a jump) */
  private current = -1;
  /** occlusionSteps moved the dolly of the station on air: the next update cuts to it instead of gliding */
  private recut = false;
  /** Where the car was at the last update, to notice frames this director missed (another camera was on) */
  private readonly lastCarPos = new THREE.Vector3();
  private fovBase = FOV_MAX_DEG;
  private kerbAmt = 0;

  constructor(track: BuiltTrackData) {
    this.samples = track.samples;
    this.sampleCount = track.samples.length;
    this.lengthM = track.totalLengthM;
    this.ds = this.lengthM / this.sampleCount;

    const n = Math.min(STATION_MAX, Math.max(STATION_MIN, Math.round(this.lengthM / STATION_SPACING_M)));
    this.stationCount = n;
    this.sectorHalfM = this.lengthM / n / 2;
    this.dollyHalfM = this.sectorHalfM * DOLLY_RATIO;
    this.centreS = new Float64Array(n);
    this.curves = [];

    for (let k = 0; k < n; k++) {
      const nominal = ((k + 0.5) * this.lengthM) / n;

      // Refine onto the strongest curvature nearby so the station covers a corner where there is one
      let centre = nominal;
      let bestCurv = -1;
      for (let o = -APEX_SEARCH_M; o <= APEX_SEARCH_M; o += this.ds) {
        const c = Math.abs(this.sampleAt(nominal + o).curvature);
        if (c > bestCurv) {
          bestCurv = c;
          centre = this.wrapS(nominal + o);
        }
      }
      this.centreS[k] = centre;

      // Outside of the dominant bend: right-hand bends (curvature > 0) are watched from the left
      let turnRad = 0;
      for (let o = -SIDE_WINDOW_M; o <= SIDE_WINDOW_M; o += this.ds) {
        turnRad += this.sampleAt(centre + o).curvature * this.ds;
      }
      let side: number;
      if (turnRad > SIDE_CURVE_THRESHOLD_RAD) side = -1;
      else if (turnRad < -SIDE_CURVE_THRESHOLD_RAD) side = 1;
      else side = k % 2 === 0 ? -1 : 1;

      this.stationSide.push(side);
      this.active.push(true);
      this.curves.push(this.buildDolly(centre, side, OFFSET_M, HEIGHTS_M[k % HEIGHTS_M.length]));
    }
  }

  /** Track distance of a dolly control point */
  private dollyS(centre: number, j: number): number {
    return centre - this.dollyHalfM + (j * 2 * this.dollyHalfM) / (DOLLY_POINTS - 1);
  }

  /** A station's dolly: points equally spaced along the track, so the curve parameter maps linearly onto track distance */
  private buildDolly(centre: number, side: number, offsetM: number, heightM: number): THREE.CatmullRomCurve3 {
    const pts: THREE.Vector3[] = [];
    for (let j = 0; j < DOLLY_POINTS; j++) {
      const s = this.dollyS(centre, j);
      const sample = this.sampleAt(s);
      const p = sample.position.clone().addScaledVector(sample.binormal, side * offsetM);
      p.y += heightM;
      pts.push(p);
    }
    return new THREE.CatmullRomCurve3(pts, false, "centripetal");
  }

  /** How many stations the occlusion pass dropped (their neighbours film their stretch) */
  get droppedStations(): number {
    return this.active.filter((a) => !a).length;
  }

  /** Whether station `k` still films (false once the occlusion pass has dropped it) */
  stationActive(k: number): boolean {
    return this.active[k] ?? false;
  }

  /**
   * Moves stations whose view of the track is blocked (grandstands, buildings, trees, fences, bridges, terrain), and
   * drops the ones no placement helps. A station's view is tested over the whole stretch it films: COVERAGE_SAMPLES
   * places of the car through its sector, each seen from where the dolly has the camera then, by a sight line to the
   * car's wheels and one to its roof (the last OCCLUSION_MARGIN_M left out: the car's own surroundings). A dolly with
   * a point under the ground sees nothing. A station that sees all of it stays as built. Otherwise the alternatives
   * are scored the same way (the other side, closer in, higher up) and the first fully clear one is taken, or failing
   * one whichever sees the most, the station as built included; when even that sees less than MIN_CLEAR_SHARE of the
   * stretch the station is dropped, and `update` cuts between its neighbours instead of to a blind camera.
   *
   * Run once, when the circuit has loaded, in steps (each yields the stations moved or dropped so far) that a caller
   * spreads over idle time: the scan is indexed a few thousand triangles at a time (segment-occluder.ts), then one
   * sight line per step. Three's Raycaster tested every triangle of the scan per ray, ~100 ms on Firefox, which
   * stalled the first 15 s of driving on the Sketchfab circuits.
   */
  *occlusionSteps(trackRoot: THREE.Object3D): Generator<number, void, void> {
    const occluders = sightLineOccluders(trackRoot);
    // Indexed once, in slices (a scan is up to 1.4 M triangles); each sight line then tests only what it crosses
    const occluder = new SegmentOccluder();
    const build = occluder.build(occluders, (m) => !seenThrough(m));
    while (!build.next().done) yield 0;
    const from = new THREE.Vector3();
    const target = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const above: NearestHit = { normal: new THREE.Vector3(), back: false, culled: false };
    let changed = 0;
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the nested generator needs the director
    const self = this;
    /**
     * The share of a dolly's sight lines that are clear (0..1), 0 for a dolly with a point under the ground; yields
     * after each raycast. Stops early once it cannot reach `need`.
     */
    function* clearShare(curve: THREE.CatmullRomCurve3, centre: number, need: number): Generator<number, number, void> {
      // Under the ground: straight up, the first thing met is the underside of a one-sided face that looks up (a
      // bank's or a hill's surface, which the renderer culls from below, so the sight lines pass it too). Not a
      // bridge's deck or a roof, which face down at a camera under them, nor a two-sided sheet (leaf cards, an awning)
      for (const p of curve.points) {
        const d = occluder.nearestHit(p, UP_DIR, BURIED_REACH_M, above);
        yield changed;
        if (d < BURIED_REACH_M && above.back && above.culled && above.normal.y > 0.7) return 0;
      }
      const total = COVERAGE_SAMPLES * 2;
      let clear = 0;
      let tested = 0;
      for (let i = 0; i < COVERAGE_SAMPLES; i++) {
        // The car this far through the sector, and the camera where the dolly has it then (`update`)
        const u = i / (COVERAGE_SAMPLES - 1);
        curve.getPoint(u, from);
        const sample = self.sampleAt(centre + (2 * u - 1) * self.sectorHalfM);
        for (const h of [LOOK_HEIGHT_M, ROOF_HEIGHT_M]) {
          target.copy(sample.position);
          target.y += h;
          dir.subVectors(target, from);
          const dist = dir.length();
          if (!occluder.blocked(from, dir.divideScalar(dist), dist - OCCLUSION_MARGIN_M)) clear++;
          tested++;
          yield changed;
          if ((clear + total - tested) / total < need) return clear / total;
        }
      }
      return clear / total;
    }
    for (let k = 0; k < this.stationCount; k++) {
      const centre = this.centreS[k];
      let bestShare = yield* clearShare(this.curves[k], centre, 0);
      if (bestShare >= 1) continue;
      let best: THREE.CatmullRomCurve3 | null = null;
      const side = this.stationSide[k];
      const height = HEIGHTS_M[k % HEIGHTS_M.length];
      for (const [sideMul, offset, extraH] of OCCLUSION_ALTERNATIVES) {
        const curve = this.buildDolly(centre, side * sideMul, offset, height + extraH);
        // Only a placement that sees more than the best so far is of use
        const share = yield* clearShare(curve, centre, bestShare + 1e-9);
        if (share > bestShare) {
          bestShare = share;
          best = curve;
          if (share >= 1) break;
        }
      }
      if (bestShare < MIN_CLEAR_SHARE && this.active.filter(Boolean).length > 1) {
        this.active[k] = false;
      } else if (best) {
        this.curves[k] = best;
      } else continue;
      if (k === this.current) this.recut = true;
      changed++;
    }
    yield changed;
  }

  update(dt: number, carPos: THREE.Vector3, carS: number, carVel: THREE.Vector3, onKerb: boolean): BroadcastCameraOutput {
    const out = this.out;
    const h = dt > 0 ? Math.min(dt, 0.1) : 0;

    // Updated only while the TV camera is on: a car that has moved further than one frame allows since the last
    // update (another camera was on, a teleport) starts the director over rather than gliding from a stale station
    if (this.current >= 0 && carJumped(this.lastCarPos, carPos, carVel, dt)) this.current = -1;
    this.lastCarPos.copy(carPos);

    // The station on air was dropped by the occlusion pass: start over on a neighbour
    if (this.current >= 0 && !this.active[this.current]) this.current = -1;

    // Station choice: nearest by track distance, with hysteresis
    let best = 0;
    let bestScore = Infinity;
    for (let k = 0; k < this.stationCount; k++) {
      if (!this.active[k]) continue;
      const score = Math.abs(this.wrapDelta(carS - this.centreS[k]));
      if (score < bestScore) {
        bestScore = score;
        best = k;
      }
    }
    let cut = false;
    if (this.current < 0) {
      this.current = best;
      cut = true;
    } else if (best !== this.current) {
      const curScore = Math.abs(this.wrapDelta(carS - this.centreS[this.current]));
      if (curScore > bestScore + SWITCH_HYSTERESIS_M) {
        this.current = best;
        cut = true;
      }
    }
    if (this.recut) {
      cut = true;
      this.recut = false;
    }
    const k = this.current;

    // Dolly: glide along the station's spline as the car passes its section (held at its end while the car is in a
    // dropped neighbour's)
    const d = this.wrapDelta(carS - this.centreS[k]);
    const u = clamp01((d + this.sectorHalfM) / (2 * this.sectorHalfM));
    this.curves[k].getPoint(u, out.position);

    // Look-at: critically damped, leading the car by its velocity
    this.lead.copy(carVel).multiplyScalar(LOOK_LEAD_S).add(carPos);
    this.lead.y += LOOK_HEIGHT_M;
    if (cut) {
      out.lookAt.copy(this.lead);
      this.lookVel.set(0, 0, 0);
    } else {
      // Over the whole frame time, however long: the step is exact, and the target moved over all of it
      followDamped3(out.lookAt, this.lookVel, this.prevLead, this.lead, LOOK_SMOOTH_S, dt);
    }
    this.prevLead.copy(this.lead);

    // Telephoto FOV: keep the car at roughly constant screen size, clamped; tighten on kerbs
    const dist = out.position.distanceTo(carPos);
    const fovTarget = clampRange(
      2 * Math.atan(FRAME_HALF_HEIGHT_M / Math.max(dist, 1)) * RAD2DEG,
      FOV_MIN_DEG + KERB_TIGHTEN_DEG,
      FOV_MAX_DEG
    );
    const kerbTarget = onKerb ? 1 : 0;
    if (cut) {
      this.fovBase = fovTarget;
      this.kerbAmt = kerbTarget;
    } else {
      this.fovBase += (fovTarget - this.fovBase) * (1 - Math.exp(-h / FOV_SMOOTH_S));
      const tau = kerbTarget > this.kerbAmt ? KERB_IN_S : KERB_OUT_S;
      this.kerbAmt += (kerbTarget - this.kerbAmt) * (1 - Math.exp(-h / tau));
    }
    // The base framing leaves KERB_TIGHTEN_DEG of headroom, so the kerb zoom stays inside the 18-24 deg range
    out.fovDeg = clampRange(this.fovBase - KERB_TIGHTEN_DEG * this.kerbAmt, FOV_MIN_DEG, FOV_MAX_DEG);

    out.cameraIndex = k;
    out.cut = cut;
    return out;
  }

  reset(): void {
    this.current = -1;
    this.recut = false;
    this.fovBase = FOV_MAX_DEG;
    this.kerbAmt = 0;
    this.lookVel.set(0, 0, 0);
    this.out.cut = false;
  }

  private wrapS(s: number): number {
    const L = this.lengthM;
    return ((s % L) + L) % L;
  }

  /** Signed track distance from `a` to the station, wrapped to (-L/2, L/2] */
  private wrapDelta(x: number): number {
    const L = this.lengthM;
    let w = ((x % L) + L) % L;
    if (w > L * 0.5) w -= L;
    return w;
  }

  private sampleAt(s: number): TrackSamplePoint {
    const idx = Math.round(this.wrapS(s) / this.ds) % this.sampleCount;
    return this.samples[idx];
  }
}

function clampRange(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Critically damped smoothing (the spring of Unity's SmoothDamp, ω = 2 / smoothTime) of `cur` and its velocity `vel`
 * after a target that went in a straight line from `prev` to `target` over the last `h` seconds: the exact step for
 * that motion, in place, no allocation. Behind a target moving at speed v it settles v × smoothTime back at any frame
 * time. SmoothDamp holds the target still over the step and settled about v × h / 2 closer, a framing that moved with
 * every uneven frame.
 */
function followDamped3(cur: THREE.Vector3, vel: THREE.Vector3, prev: THREE.Vector3, target: THREE.Vector3, smoothTime: number, h: number): void {
  if (!(h > 0)) return;
  const omega = 2 / smoothTime;
  const decay = Math.exp(-omega * h);
  const behind = 2 / omega;
  // Per axis: w is the distance from where the spring settles behind the target moving at u, and it decays as
  // (w0 + (w0' + ω w0) t) e^(−ωt)
  for (let i = 0; i < 3; i++) {
    const p = prev.getComponent(i);
    const t = target.getComponent(i);
    const u = (t - p) / h;
    const w0 = cur.getComponent(i) - p + u * behind;
    const b = vel.getComponent(i) - u + omega * w0;
    const w = w0 + b * h;
    cur.setComponent(i, t - u * behind + w * decay);
    vel.setComponent(i, u + (b - omega * w) * decay);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The view camera: each view's placement, the menus' orbit and the driver's neck
// ---------------------------------------------------------------------------------------------------------------

// Rotates a camera (which looks down -Z) to look along the car's +Z forward axis
const CAM_FORWARD_FLIP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const CAM_X_AXIS = new THREE.Vector3(1, 0, 0);

/** What the view camera reads from the player's car */
export type CameraRigCar = Pick<
  SimulatorCar,
  | "telemetry"
  | "worldPosition"
  | "worldQuaternion"
  | "wheelbaseM"
  | "cgHeightM"
  | "rideHeightOffsetM"
  | "pitchRad"
  | "rollRad"
  | "yawRateRadS"
  | "vxMs"
  | "vyMs"
  | "sMeters"
  | "lateralOffsetM"
>;

/** One frame of the view camera */
export interface CameraRigFrame {
  dt: number;
  nowMs: number;
  /** The view to place (the menus pass "chase", which their orbit then replaces) */
  mode: CameraMode;
  car: CameraRigCar;
  /** Where the car is drawn this frame (its pose carried forward by the physics' unstepped remainder) */
  carPos: THREE.Vector3;
  carVelocity: THREE.Vector3;
  /** The car model's anchor for this view, on its sprung chassis; null places the view from the car's pose instead */
  anchor: Lc26CameraAnchor | null;
  chassis: THREE.Object3D;
  /** Degrees the player's FOV setting moves the onboard views off the car's own */
  onboardFovShift: number;
  headMovement: "natural" | "static";
  /** The car is being driven (not paused, in a menu or in a replay) */
  driving: boolean;
  /** In a VR headset, which is the driver's head */
  inVr: boolean;
  /** In the menus: the attract orbit (closer on the car-select step), framed for a viewport of width × height */
  menu: CameraRigMenu | null;
  /** Optional fly-camera controls when `mode === "free"` */
  freeInput?: FreeCameraInput;
  /** Minimum world Y height for the free camera (optional ground clearance) */
  freeMinY?: number;
  /**
   * Where the player is looking with the controller's right stick (input/free-look.ts stickToLook), in the views that
   * allow it; null or absent: ahead (the head eases back)
   */
  freeLook?: { yawRad: number; pitchRad: number } | null;
  /** The player's camera effects at speed for this view (camera-feel.ts); absent or zero: the view as it always was */
  feel?: CameraFeelFrame;
  /** The helmet cam, when the player turned it on (render/head-motion.ts); null or absent: off */
  helmetCam?: CameraRigHelmetCam | null;
}

export interface CameraRigHelmetCam {
  /** The player's strength (0.1..1.5) */
  strength: number;
  /** The car in shot has an open cockpit: the helmet is in the wind and buffets with speed */
  openCockpit: boolean;
}

export interface CameraRigMenu {
  /** The car-select step: closer on the car */
  close: boolean;
  width: number;
  height: number;
  /** The title screen left alone: the aerial tour of the circuit (menu-aerial.ts) takes over from the orbit */
  aerial?: boolean;
  /** Reduced motion: the aerial holds one frame and cuts to it, with no flight up from the car */
  still?: boolean;
  /** The scene's fog density, which pulls the aerial cameras in when the air thickens */
  fogDensity?: number;
}

/**
 * The helicopter's follow rates for its position and its aim (1/s). It trails a moving car by the car's speed over the
 * rate, set so the framing is the one it always had at 60 Hz (where it lerped 6 and 12 per second of the way each frame)
 */
const HELI_POS_RATE = 6 / (1 - 6 / 60);
const HELI_LOOK_RATE = 12 / (1 - 12 / 60);

/**
 * Moves `cur` after a target that went in a straight line from `prev` to `target` over the last `h` seconds, as a
 * first-order lag with `rate` (1/s) does over that time: the exact step, so the lag behind a target moving at speed v
 * is v / rate at any frame time. A lerp by rate × h each frame trails it by v × (1 / rate − h) instead, a distance that
 * changes with every uneven frame and shook the car in the shot
 */
function followMovingTarget(cur: THREE.Vector3, prev: THREE.Vector3, target: THREE.Vector3, rate: number, h: number): void {
  if (!(h > 0)) return;
  const decay = Math.exp(-rate * h);
  // The target's travel this frame, the part of it the lag still trails, and what was left of the gap from before
  const trail = (1 - decay) / (rate * h);
  cur.set(
    target.x - (target.x - prev.x) * trail - (prev.x - cur.x) * decay,
    target.y - (target.y - prev.y) * trail - (prev.y - cur.y) * decay,
    target.z - (target.z - prev.z) * trail - (prev.z - cur.z) * decay
  );
}

/** How long the camera takes to rise from the car's orbit into the aerial tour (s) */
const AERIAL_RISE_S = 8;
/** The fastest the camera tilts or pans while it climbs (rad/s) */
const AERIAL_TILT_RATE = 0.3;
const smootherstep = (x: number) => {
  const t = THREE.MathUtils.clamp(x, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

/**
 * Places the view camera every frame: on the car model's onboard anchor when it has one for the view, else from the
 * car's pose (the chase camera, the procedural onboard views, the helicopter, the trackside TV cameras); then the
 * menus' orbit, and the driver's neck in the views at the driver's head. The fallback onboard poses are tuned to the
 * procedural LC26 and apply to any car without anchors.
 */
export class CameraRig {
  private readonly cockpitShake = new CockpitMicroShake();
  /** The extra shake the Camera shake slider adds (camera-feel.ts) */
  private readonly buffet: CameraBuffetOutput = { pitchRad: 0, rollRad: 0, heaveM: 0 };
  private readonly shakeQuat = new THREE.Quaternion();
  private readonly shakeEuler = new THREE.Euler();
  private readonly anchorPitch = new THREE.Quaternion();
  private readonly chaseCamera = new DynamicChaseCamera();
  /** Fly-around free camera, usable while driving or watching replays */
  readonly freeCamera = new FreeCameraController();
  private readonly chaseInput: ChaseCameraInput = {
    carPos: new THREE.Vector3(),
    carQuaternion: new THREE.Quaternion(),
    carVelocity: new THREE.Vector3(),
    longitudinalG: 0,
    lateralG: 0,
    verticalG: 1,
    wheelbaseM: 0,
    cgHeightM: 0,
    rideHeightOffsetM: 0,
    kerbShakeM: 0,
    manualOverrideActive: false,
  };
  /** Automatic trackside broadcast cameras on dolly splines (telephoto, zooming in over kerbs) */
  private readonly tvDirector: TracksideBroadcastDirector;
  /** Where the car as drawn is on the lap, for the TV cameras' dollies */
  private readonly drawnOnLap: TrackProjectionResult = { sample: createTrackSampleBuffer(), s: 0, lateralOffset: 0, distSq: 0 };
  private readonly smoothedHeliPos = new THREE.Vector3();
  private readonly smoothedHeliLook = new THREE.Vector3();
  /** The spots the helicopter flew to and looked at last frame (followMovingTarget) */
  private readonly heliPrevTarget = new THREE.Vector3();
  private readonly heliPrevLook = new THREE.Vector3();
  /** Where the helicopter last saw the car, and whether it starts over on its next frame (first use, reset()) */
  private readonly heliLastCarPos = new THREE.Vector3();
  private heliSnap = true;
  private menuOrbitRad = 0.6;
  private menuViewOffset = false;
  /** The title screen's aerial tour, planned on first use; how long it has been up (s, -1 when it is not) */
  private menuAerial: MenuAerial | null = null;
  private aerialS = -1;
  private readonly aerialPose: AerialPose = { position: new THREE.Vector3(), lookAt: new THREE.Vector3(), fovDeg: 40 };
  private readonly orbitLook = new THREE.Vector3();
  /** Where the camera looks while it climbs into the aerial tour, and scratch for turning it */
  private readonly riseDir = new THREE.Vector3();
  private readonly riseWant = new THREE.Vector3();
  private readonly riseAxis = new THREE.Vector3();
  // Neck FX: velocity-aligned slide look, steering look, 25 m track-spline apex lookahead, and horizon roll stabilization
  private neckYaw = 0;
  private neckPitch = 0;
  private neckRoll = 0;
  private neckDriftState = 1;
  private readonly neckQuat = new THREE.Quaternion();
  private readonly neckPitchQuat = new THREE.Quaternion();
  private readonly neckRollQuat = new THREE.Quaternion();
  private readonly neckLookDelta = new THREE.Vector3();
  /** The head's sense of "up": follows the car's up with a 0.4 s lag, so quick body pitch and roll are held off */
  private readonly headUp = new THREE.Vector3(0, 1, 0);
  private readonly headCross = new THREE.Vector3();
  /** The head turned by the right stick, and the head moved by the g-forces (head-motion.ts) */
  private readonly freeLookHead = new FreeLookHead();
  private readonly helmetCam = new HelmetCam();
  private readonly lookQuat = new THREE.Quaternion();
  // Per-frame scratch
  private readonly carRight = new THREE.Vector3();
  private readonly carUp = new THREE.Vector3();
  private readonly carForward = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly track: BuiltTrackData
  ) {
    this.tvDirector = new TracksideBroadcastDirector(track);
  }

  /** Moves broadcast cameras that would film the inside of a grandstand (see TracksideBroadcastDirector) */
  occlusionSteps(trackRoot: THREE.Object3D): Generator<number, void, void> {
    return this.tvDirector.occlusionSteps(trackRoot);
  }

  /** Starts the smoothed cameras over: the run started over, or the replay moved the drawn car */
  reset(): void {
    this.cockpitShake.reset();
    this.freeLookHead.reset();
    this.helmetCam.reset();
    this.chaseCamera.reset();
    this.freeCamera.reset();
    this.tvDirector.reset();
    this.heliSnap = true;
  }

  /** The title screen's aerial tour is up (the car is a speck, or out of shot) */
  get aerialUp(): boolean {
    return this.aerialS >= 0;
  }

  update(f: CameraRigFrame): void {
    const camera = this.camera;
    const physics = f.car;
    const dtSeconds = f.dt;
    const nowMs = f.nowMs;
    const mode = f.mode;
    const view = CAMERA_MODES[mode];
    const renderCarPos = f.carPos;
    const shake = this.cockpitShake.update(dtSeconds, physics.telemetry);

    // Right-handed car basis: +X is carLeft, -X is carRight, +Y is carUp, +Z is carForward
    const carRight = this.carRight.set(-1, 0, 0).applyQuaternion(physics.worldQuaternion);
    const carUp = this.carUp.set(0, 1, 0).applyQuaternion(physics.worldQuaternion);
    const carForward = this.carForward.set(0, 0, 1).applyQuaternion(physics.worldQuaternion);

    const speedNorm = THREE.MathUtils.clamp(physics.telemetry.speedKmh / 350, 0, 1);
    const kerbShake = physics.telemetry.onKerbLeft || physics.telemetry.onKerbRight ? Math.sin(nowMs * 0.095) * 0.018 : 0;
    // The helmet cam moves the head with the g-forces (and buffets it in an open cockpit) in the views at the driver's
    // head, where the natural neck is on; never in a headset, where the player's own head is the head
    const helmet = f.helmetCam && f.headMovement === "natural" && f.driving && !f.inVr && view.driverHead && !f.menu ? f.helmetCam : null;
    // Its own buffet replaces the fallback views' simpler one
    const highSpeedBuffet =
      speedNorm > 0.72 && !(helmet && helmet.openCockpit) ? Math.sin(nowMs * 0.07) * 0.007 * (speedNorm - 0.72) : 0;
    const target = this.target;

    // The player's camera effects at speed (camera-feel.ts): never in a headset; zero leaves every view as it was
    const feel = f.inVr ? null : (f.feel ?? null);
    const fovAdd = feel ? feel.fovAddDeg : 0;
    const extraShake = feel ? feel.shake : 0;
    const buffet =
      extraShake > 0
        ? cameraBuffet(nowMs, physics.telemetry.speedKmh, physics.telemetry.onKerbLeft || physics.telemetry.onKerbRight, extraShake, this.buffet)
        : null;

    const anchor = f.anchor;
    if (anchor) {
      // Onboard camera anchors from the car model: bolted to the sprung chassis at the
      // model's position, pitch and field of view
      f.chassis.updateWorldMatrix(true, false);
      camera.position.copy(anchor.pos).applyMatrix4(f.chassis.matrixWorld);
      f.chassis.getWorldQuaternion(camera.quaternion);
      camera.quaternion.multiply(CAM_FORWARD_FLIP);
      // In a headset the seat is level with the car and still: the player's own head looks down and moves, and a view
      // that tilts or shakes without the head moving makes them sick (sims lock the VR view to the car)
      if (!f.inVr) camera.quaternion.multiply(this.anchorPitch.setFromAxisAngle(CAM_X_AXIS, anchor.pitchRad));
      const headLocked = (view.driverHead && f.headMovement === "static") || f.inVr;
      if (buffet) {
        // Camera shake turned up: more of the suspension's own shake (none of it with the head locked), and the buffet
        const micro = (headLocked ? 0 : 1) + extraShake * CAMERA_FEEL_MICRO_GAIN;
        this.shakeEuler.set(shake.pitchRad * micro + buffet.pitchRad, 0, shake.rollRad * micro + buffet.rollRad);
        camera.quaternion.multiply(this.shakeQuat.setFromEuler(this.shakeEuler));
        camera.position.addScaledVector(carUp, shake.heaveM * micro + buffet.heaveM);
      } else if (!headLocked) {
        // Micro-shake: pitch about the lens' X axis, roll about its view axis, heave along the car's up
        this.shakeEuler.set(shake.pitchRad, 0, shake.rollRad);
        camera.quaternion.multiply(this.shakeQuat.setFromEuler(this.shakeEuler));
        camera.position.addScaledVector(carUp, shake.heaveM);
      }
      camera.up.copy(carUp);
      // The player's FOV shifts the driver's-eye cameras together, keeping the model's framing between them; Speed FOV
      // widens it on top (camera-feel.ts)
      const ownOnboardFov = view.playerFov ? clampFov(anchor.fovDeg + f.onboardFovShift) : anchor.fovDeg;
      const targetOnboardFov = fovAdd > 0 ? ownOnboardFov + fovAdd : ownOnboardFov;
      if (camera.fov !== targetOnboardFov) {
        camera.fov = targetOnboardFov;
        camera.updateProjectionMatrix();
      }
    } else if (isChaseCameraMode(mode)) {
      const chaseInput = this.chaseInput;
      chaseInput.carPos = renderCarPos;
      chaseInput.carQuaternion = physics.worldQuaternion;
      chaseInput.carVelocity = f.carVelocity;
      chaseInput.longitudinalG = physics.telemetry.longitudinalG;
      chaseInput.lateralG = physics.telemetry.lateralG;
      chaseInput.verticalG = physics.telemetry.verticalG;
      chaseInput.wheelbaseM = physics.wheelbaseM;
      chaseInput.cgHeightM = physics.cgHeightM;
      chaseInput.rideHeightOffsetM = physics.rideHeightOffsetM;
      chaseInput.kerbShakeM = kerbShake;
      chaseInput.manualOverrideActive = physics.telemetry.manualOverrideActive;
      const chase = this.chaseCamera.update(dtSeconds, chaseInput, CHASE_CAMERA_PRESETS[mode]);
      camera.position.copy(chase.position);
      camera.up.copy(chase.up);
      camera.lookAt(chase.lookAt);
      camera.fov = chase.fovDeg;
      camera.updateProjectionMatrix();
    } else if (mode === "free") {
      if (!this.freeCamera.initialised) {
        this.freeCamera.spawnNear(renderCarPos, physics.worldQuaternion);
      }
      const free = this.freeCamera.update(dtSeconds, f.freeInput, f.freeMinY);
      camera.position.copy(free.position);
      camera.up.set(0, 1, 0);
      camera.quaternion.copy(free.quaternion);
      if (camera.fov !== free.fovDeg) {
        camera.fov = free.fovDeg;
        camera.updateProjectionMatrix();
      }
    } else if (mode === "tv_pod") {
      // Broadcast Roll-Hoop T-Cam mounted at front lens of T-Cam pod looking down over painted helmet #16, butterfly wheel + gloved hand, Halo arch, mirrors, wheel brows & nose cone
      camera.position
        .copy(renderCarPos)
        .addScaledVector(carForward, -0.06)
        .addScaledVector(carRight, -0.02 - physics.rollRad * 0.3)
        .addScaledVector(carUp, 0.905 + physics.rideHeightOffsetM + kerbShake * 0.4);
      camera.up
        .copy(carUp)
        .addScaledVector(carRight, -physics.rollRad * 0.25)
        .normalize();
      camera.lookAt(
        target
          .copy(renderCarPos)
          .addScaledVector(carForward, 3.6)
          .addScaledVector(carRight, -physics.yawRateRadS * 0.12)
          .addScaledVector(carUp, 0.22 - physics.pitchRad * 2.2 + highSpeedBuffet)
      );
      camera.fov = 60 + speedNorm * 5 + f.onboardFovShift;
      camera.updateProjectionMatrix();
    } else if (mode === "cockpit_shoulder") {
      // Reference Image 2: Left Over-the-Shoulder Cockpit Bolster Camera showing helmet on right, yellow gloved hand on butterfly steering wheel, Halo arch & left mirror/wheel brow
      camera.position
        .copy(renderCarPos)
        .addScaledVector(carForward, 0.06)
        .addScaledVector(carRight, -0.24 - physics.rollRad * 0.22)
        .addScaledVector(carUp, 0.715 + physics.rideHeightOffsetM + kerbShake * 0.35);
      camera.up
        .copy(carUp)
        .addScaledVector(carRight, -physics.rollRad * 0.22)
        .normalize();
      camera.lookAt(
        target
          .copy(renderCarPos)
          .addScaledVector(carForward, 5.5)
          .addScaledVector(carRight, 0.13 - physics.yawRateRadS * 0.25)
          .addScaledVector(carUp, 0.4 - physics.pitchRad * 2.8 + highSpeedBuffet)
      );
      camera.fov = 58 + speedNorm * 5 + f.onboardFovShift;
      camera.updateProjectionMatrix();
    } else if (mode === "cockpit" || mode === "dash") {
      // The dash view has no pose of its own before a model's anchors arrive: it waits at the driver's eye
      // Reference Image 3: Driver Eye-Point Camera inside cockpit framing full Butterfly Steering Wheel OLED, Labeled Buttons, Rotary Dials, 3D Gloved Hands, Wing Mirrors & Wheel Brows under Halo
      camera.position
        .copy(renderCarPos)
        .addScaledVector(carForward, 0.21 - physics.pitchRad * 0.2)
        .addScaledVector(carRight, -physics.rollRad * 0.22)
        .addScaledVector(carUp, 0.675 + physics.rideHeightOffsetM + kerbShake * 0.32);
      camera.up
        .copy(carUp)
        .addScaledVector(carRight, -physics.rollRad * 0.2)
        .normalize();
      camera.lookAt(
        target
          .copy(renderCarPos)
          .addScaledVector(carForward, 8.0)
          .addScaledVector(carUp, 0.5 - physics.pitchRad * 3.5 + highSpeedBuffet)
          .addScaledVector(carRight, -physics.yawRateRadS * 0.3)
      );
      camera.fov = FALLBACK_COCKPIT_FOV_DEG + speedNorm * 4 + f.onboardFovShift;
      camera.updateProjectionMatrix();
    } else if (mode === "nose") {
      // Reference Image 4: Forward Nose-Cone Camera showing narrow Nose Tip, delicate Y-Pitot Probe, curved vertical Front Wing Endplates at bottom corners & 3D Dashed Braking Line
      camera.position
        .copy(renderCarPos)
        .addScaledVector(carForward, 1.66)
        .addScaledVector(carUp, 0.455 + physics.rideHeightOffsetM + kerbShake * 0.32);
      camera.up.copy(carUp);
      camera.lookAt(
        target
          .copy(renderCarPos)
          .addScaledVector(carForward, 18.0)
          .addScaledVector(carUp, 0.25 - physics.pitchRad * 5.0)
      );
      camera.fov = 64 + speedNorm * 4;
      camera.updateProjectionMatrix();
    } else if (mode === "helicopter") {
      const heliTarget = target.copy(renderCarPos).addScaledVector(carForward, -28);
      heliTarget.x += 14;
      heliTarget.y += 24;
      heliTarget.z += 14;
      // Updated only while this view is on, like the chase and TV cameras: a car further than one frame allows from where
      // it last saw it (another view was on, a replay scrub) puts the helicopter straight over it rather than flying across
      const lookTarget = this.lookTarget.copy(renderCarPos).addScaledVector(carForward, 14);
      if (this.heliSnap || carJumped(this.heliLastCarPos, renderCarPos, f.carVelocity, dtSeconds)) {
        this.heliSnap = false;
        this.smoothedHeliPos.copy(heliTarget);
        this.smoothedHeliLook.copy(renderCarPos);
        this.heliPrevTarget.copy(heliTarget);
        this.heliPrevLook.copy(lookTarget);
      } else {
        followMovingTarget(this.smoothedHeliPos, this.heliPrevTarget, heliTarget, HELI_POS_RATE, dtSeconds);
      }
      followMovingTarget(this.smoothedHeliLook, this.heliPrevLook, lookTarget, HELI_LOOK_RATE, dtSeconds);
      this.heliPrevTarget.copy(heliTarget);
      this.heliPrevLook.copy(lookTarget);
      this.heliLastCarPos.copy(renderCarPos);
      camera.position.copy(this.smoothedHeliPos);
      camera.up.set(0, 1, 0);
      camera.lookAt(this.smoothedHeliLook);
      camera.fov = 52;
      camera.updateProjectionMatrix();
    } else if (mode === "tv_side") {
      // Trackside broadcast: telephoto spline cameras that pan with the car and zoom in over kerbs. The dolly follows the
      // car where it is drawn this frame. The physics' lap distance is from its last state, which in a worker race is up
      // to ~15 ms off the drawn car and by a different amount each frame: a dolly placed from it stepped back and forth
      // under the car, and the long lens turned that into the whole shot shaking (#160)
      const track = this.track;
      const drawnS = track.projectWorldToTrackInto
        ? track.projectWorldToTrackInto(renderCarPos.x, renderCarPos.z, this.drawnOnLap, physics.sMeters).s
        : track.projectWorldToTrack(renderCarPos.x, renderCarPos.z, physics.sMeters).s;
      const tv = this.tvDirector.update(
        dtSeconds,
        renderCarPos,
        drawnS,
        f.carVelocity,
        physics.telemetry.onKerbLeft || physics.telemetry.onKerbRight
      );
      camera.position.copy(tv.position);
      camera.up.set(0, 1, 0);
      camera.lookAt(tv.lookAt);
      camera.fov = tv.fovDeg;
      camera.updateProjectionMatrix();
    }

    // The views placed from the car's pose: Speed FOV and Camera shake on top of what each did above (the anchored
    // views took theirs in their own branch)
    if (!anchor && (fovAdd > 0 || buffet) && mode !== "free") {
      if (buffet) {
        this.shakeEuler.set(buffet.pitchRad, 0, buffet.rollRad);
        camera.quaternion.multiply(this.shakeQuat.setFromEuler(this.shakeEuler));
        camera.position.addScaledVector(carUp, buffet.heaveM);
      }
      if (fovAdd > 0) {
        camera.fov += fovAdd;
        camera.updateProjectionMatrix();
      }
    }

    if (f.menu) {
      // Attract camera: a slow telephoto orbit of the car on the grid (closer on the car-select step)
      const close = f.menu.close;
      this.menuOrbitRad += dtSeconds * (close ? 0.2 : 0.08);
      const radius = close ? 6.2 : 9.5;
      const p = renderCarPos;
      camera.position.set(
        p.x + Math.sin(this.menuOrbitRad) * radius,
        p.y + (close ? 1.35 : 2.2),
        p.z + Math.cos(this.menuOrbitRad) * radius
      );
      camera.up.set(0, 1, 0);
      const look = this.orbitLook.set(p.x, p.y + 0.55, p.z);
      camera.fov = close ? 36 : 32;
      if (f.menu.aerial && !close) {
        // Left alone, the title screen tours the circuit from the air: the camera rises from the car into the first
        // shot (height first, so it clears the pit wall and the stands), then the shots cut on their own. Under
        // reduced motion it cuts straight to one held frame. Any input cuts back to the car (aerial goes false).
        const still = Boolean(f.menu.still);
        if (this.aerialS < 0) {
          this.aerialS = 0;
          this.menuAerial ??= new MenuAerial(this.track);
          this.menuAerial.restart(physics.sMeters);
        } else {
          this.aerialS += dtSeconds;
        }
        const aspect = f.menu.width / Math.max(1, f.menu.height);
        const pose = this.menuAerial!.pose(this.aerialS, aspect, f.menu.fogDensity ?? 0.00035, still, this.aerialPose);
        const rise = still ? 1 : this.aerialS / AERIAL_RISE_S;
        const w = smootherstep(rise);
        const wy = smootherstep(rise * 1.35);
        camera.position.set(
          THREE.MathUtils.lerp(camera.position.x, pose.position.x, w),
          THREE.MathUtils.lerp(camera.position.y, pose.position.y, wy),
          THREE.MathUtils.lerp(camera.position.z, pose.position.z, w)
        );
        look.lerp(pose.lookAt, smootherstep(rise * 1.2));
        camera.fov = THREE.MathUtils.lerp(camera.fov, pose.fovDeg, w);
        if (rise < 1) {
          // A camera climbing straight up beside the car would tilt down onto it in a second: the operator's tilt
          // lags behind instead, eased in and turning no faster than AERIAL_TILT_RATE, handing over by the top
          const want = this.riseWant.subVectors(look, camera.position).normalize();
          if (this.aerialS === 0) this.riseDir.copy(want);
          const angle = this.riseDir.angleTo(want);
          if (angle > 1e-6) {
            const step = Math.min(angle * (1 - Math.exp(-3 * dtSeconds)), AERIAL_TILT_RATE * dtSeconds);
            this.riseAxis.crossVectors(this.riseDir, want);
            if (this.riseAxis.lengthSq() > 1e-12) this.riseDir.applyAxisAngle(this.riseAxis.normalize(), step).normalize();
          }
          const handOver = smootherstep((rise - 0.7) / 0.3);
          const dir = this.riseAxis.copy(this.riseDir).lerp(want, handOver).normalize();
          look.copy(camera.position).addScaledVector(dir, 100);
        }
      } else {
        this.aerialS = -1;
      }
      camera.lookAt(look);
      // Push the car right of centre so the menu panel on the left does not cover it
      const w = f.menu.width;
      const h = f.menu.height;
      if (w >= 1024) camera.setViewOffset(w, h, -w * (close ? 0.2 : 0.16), 0, w, h);
      else camera.clearViewOffset();
      camera.updateProjectionMatrix();
      this.menuViewOffset = true;
    } else if (this.menuViewOffset) {
      camera.clearViewOffset();
      camera.updateProjectionMatrix();
      this.menuViewOffset = false;
    }
    if (!f.menu) this.aerialS = -1;

    // Driver's head (not in VR, where the headset is the head). A neck holds the eyes steady against the
    // chassis' suspension pitch and roll and turns them a little toward where the car is going; the road's own
    // camber and gradient stay in view. "Locked" leaves the camera bolted to the chassis.
    const neckOn = f.headMovement === "natural" && f.driving && !f.inVr && view.driverHead;
    let neckYawTarget = 0;
    let neckPitchTarget = 0;
    let neckRollTarget = 0;
    if (neckOn) {
      const speedMs = Math.hypot(physics.vxMs, physics.vyMs);
      // Look toward the direction of travel in a slide (+vyMs is toward carLeft: positive yaw about carUp)
      const sliding = speedMs > 3 ? physics.vyMs / Math.max(3, speedMs) : 0;
      const slidingMult = Math.min(Math.abs(sliding) * 0.8, 1);
      if (slidingMult > 0.2) {
        this.neckDriftState = Math.max(0, this.neckDriftState - 0.5 * dtSeconds);
      } else {
        this.neckDriftState = Math.min(1, this.neckDriftState + 0.25 * dtSeconds);
      }
      const velYaw = THREE.MathUtils.clamp(Math.max(slidingMult - 0.2, 0) * Math.sign(sliding) * 0.35, -0.14, 0.14);

      // Look toward the corner 25 m ahead: a few degrees, faded out off the road and at walking pace
      const aheadSample = this.track.getSampleAtDistance((physics.sMeters + 25) % Math.max(1, this.track.totalLengthM));
      const neckLookDelta = this.neckLookDelta.copy(aheadSample.position).sub(physics.worldPosition);
      const chordLen = neckLookDelta.length();
      let apexYaw = 0;
      if (chordLen > 1) {
        const latDot = neckLookDelta.dot(carRight) / chordLen;
        const fwdDot = neckLookDelta.dot(carForward) / chordLen;
        const trackWeight =
          THREE.MathUtils.clamp((15 - Math.abs(physics.lateralOffsetM)) / 7, 0, 1) *
          THREE.MathUtils.clamp(fwdDot, 0, 1) *
          this.neckDriftState *
          THREE.MathUtils.clamp((speedMs - 4) / 12, 0, 1);
        apexYaw = THREE.MathUtils.clamp(-latDot * 0.22, -0.1, 0.1) * trackWeight;
      }

      neckYawTarget = THREE.MathUtils.clamp(velYaw + apexYaw, -0.17, 0.17);
      // Hold the head against the body's quick pitch and roll. The LC26 reports its suspension pitch (about the
      // car's +X, carLeft) and roll (about carForward) apart from its pose; the rigid-body cars carry theirs in
      // the pose, which the lagging head-up takes out.
      const headUp = this.headUp.lerp(carUp, Math.min(1, dtSeconds * 2.5)).normalize();
      const headCross = this.headCross.crossVectors(carUp, headUp);
      const bodyPitch = Math.atan2(headCross.dot(carRight), carUp.dot(headUp));
      const bodyRoll = Math.atan2(headCross.dot(carForward), carUp.dot(headUp));
      neckPitchTarget = THREE.MathUtils.clamp((physics.pitchRad + bodyPitch) * 0.6, -0.06, 0.06);
      neckRollTarget = THREE.MathUtils.clamp((-physics.rollRad + bodyRoll) * 0.6, -0.08, 0.08);
    } else {
      this.neckDriftState = 1;
      this.headUp.copy(carUp);
    }
    // The yaw eases in like a turn of the head; the stabilisation follows the chassis closely
    this.neckYaw += (neckYawTarget - this.neckYaw) * Math.min(1, dtSeconds * 3);
    this.neckPitch += (neckPitchTarget - this.neckPitch) * Math.min(1, dtSeconds * 14);
    this.neckRoll += (neckRollTarget - this.neckRoll) * Math.min(1, dtSeconds * 14);
    const { neckYaw, neckPitch, neckRoll } = this;
    if ((Math.abs(neckYaw) > 1e-4 || Math.abs(neckPitch) > 1e-4 || Math.abs(neckRoll) > 1e-4) && view.driverHead) {
      if (Math.abs(neckYaw) > 1e-4) {
        camera.quaternion.premultiply(this.neckQuat.setFromAxisAngle(carUp, neckYaw));
      }
      if (Math.abs(neckPitch) > 1e-4) {
        camera.quaternion.premultiply(this.neckPitchQuat.setFromAxisAngle(carRight, neckPitch));
      }
      if (Math.abs(neckRoll) > 1e-4) {
        camera.quaternion.premultiply(this.neckRollQuat.setFromAxisAngle(carForward, neckRoll));
      }
    }

    // The helmet cam: the head carried by the g-forces, and in an open cockpit buffeted by the air. Small turns about
    // the car's axes, as the neck's; the offsets move the eye in the car's frame
    if (helmet) {
      const pose = this.helmetCam.update(dtSeconds, physics.telemetry, helmet.strength, helmet.openCockpit);
      camera.position
        .addScaledVector(carRight, pose.xM)
        .addScaledVector(carUp, pose.yM)
        .addScaledVector(carForward, pose.zM);
      if (pose.yawRad !== 0) camera.quaternion.premultiply(this.lookQuat.setFromAxisAngle(carUp, pose.yawRad));
      if (pose.pitchRad !== 0) camera.quaternion.premultiply(this.lookQuat.setFromAxisAngle(carRight, pose.pitchRad));
      if (pose.rollRad !== 0) camera.quaternion.premultiply(this.lookQuat.setFromAxisAngle(carForward, pose.rollRad));
    } else {
      this.helmetCam.reset();
    }

    // Looking around with the right stick, last, so it carries the neck and the helmet with it: the turn about the
    // car's up, then the tilt about the lens' own sideways axis (about the car's right it would roll the view once
    // the head is turned to the side). Off the views that allow it and in a headset, the head is ahead at once
    if (view.freeLook && !f.inVr && !f.menu) {
      const look = f.freeLook;
      this.freeLookHead.update(dtSeconds, look ? look.yawRad : 0, look ? look.pitchRad : 0);
      const head = this.freeLookHead;
      if (head.turned) {
        if (head.yawRad !== 0) camera.quaternion.premultiply(this.lookQuat.setFromAxisAngle(carUp, head.yawRad));
        if (head.pitchRad !== 0) camera.quaternion.multiply(this.lookQuat.setFromAxisAngle(CAM_X_AXIS, head.pitchRad));
      }
    } else {
      this.freeLookHead.reset();
    }
  }
}
