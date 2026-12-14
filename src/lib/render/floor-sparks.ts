import * as THREE from "three";
import type { CarTelemetry, PlankContactTelemetry } from "@/types/f1";
import { drainPlankContact, newPlankContact, PLANK_FAR_M, PLANK_OUTLINE_MAX } from "@/lib/sim/plank-contact";
import { newSpawn, type GpuParticleSink } from "./gpu-particles-gpu";
import { fxTest } from "./fx-test";

/**
 * How near the road a plank point may come before it sparks without touching (m). At 0 only contact sparks; above
 * it, a point within this of the road sparks too, the more the nearer.
 */
export const SPARK_CLEARANCE_M = 0;

/** WebGL's spark pool (High and below; Ultra's are the GPU's) */
const SPARK_COUNT = 96;
/** Friction work (J) the plank slides off the road for each spark it throws (a 12 ms strike at 190 km/h slides off ~500 J) */
const SPARK_WORK_J = 20;
/** Sparks a second off a point at the road, sparking from nearness alone (`SPARK_CLEARANCE_M`) */
const NEAR_SPARKS_PER_S = 160;
/** Below this speed (m/s) a near point throws fewer sparks, in proportion; none at a standstill */
const NEAR_FULL_SPEED_MS = 25;
/** The most time (s) one window's nearness counts for: a window that waited (a hidden page, a reset's settling) is no shower */
const NEAR_SPAN_MAX_S = 0.1;
/** The most sparks one frame throws (Ultra's GPU makes `thicken.sparks` of each) */
const MAX_SPARKS_PER_FRAME = 40;
/** `?fxtest=sparks`: the friction power (W) every plank point is taken to slide off */
const FXTEST_POWER_W = 30_000;
/** The road glow under the contact stays on this long (s) after the last spark, across frames with no new window */
const SCRAPE_HOLD_S = 0.08;
/** How long a WebGL spark's streak shows it travelling (s), as Ultra's trails (webgpu/gpu-particles.ts STREAK_S) */
const STREAK_S = 0.022;
/** The camera's speed past which a frame's step is a cut to another view, not motion (m/s), and its smoothing (s) */
const CAMERA_CUT_MS = 120;
const CAMERA_VEL_TAU_S = 0.05;
/** A WebGL spark's colour at its head, white-hot as it leaves the plank and orange as it cools, and its tail's share */
const HOT = new THREE.Color(1, 0.86, 0.6);
const COOL = new THREE.Color(1, 0.42, 0.08);
const TAIL_SHARE = 0.12;
const _camAt = new THREE.Vector3();
const _camStep = new THREE.Vector3();
const _heat = new THREE.Color();

/** The sparks' speed along the car's heading, as a share of the car's: they trail it */
const TRAIL_SHARE_MIN = 0.3;
const TRAIL_SHARE_MAX = 0.7;

/** The car the sparks come from: its pose, forward speed and its plank's contact */
export interface SparkingCar {
  worldPosition: THREE.Vector3;
  worldQuaternion: THREE.Quaternion;
  vxMs: number;
  telemetry: Pick<CarTelemetry, "plankContact">;
}

/**
 * The drawn body's plank (rig frame, m): where its front and rear ends are along the car, for a body whose plank is
 * not where the vehicle model's probe points sit (`drawnPlankOf`, body-floor.ts)
 */
export interface DrawnPlank {
  frontZ: number;
  rearZ: number;
}

/**
 * Sparks owed to each plank point by a window of its contact (fractional; summed into `out`): the friction work it slid
 * off, or, within `clearanceM` of the road without touching, its nearness for the window's time at `speedMs`
 */
export function plankSparkCounts(c: PlankContactTelemetry, speedMs: number, clearanceM: number, out: number[]): number {
  let total = 0;
  for (let k = 0; k < 4; k++) {
    let n = 0;
    if (k < c.count) {
      if (c.workJ[k] > 0) n = c.workJ[k] / SPARK_WORK_J;
      else if (clearanceM > 0 && c.minClearanceM[k] < clearanceM) {
        const nearness = 1 - Math.max(0, c.minClearanceM[k]) / clearanceM;
        n = NEAR_SPARKS_PER_S * nearness * Math.min(c.spanS, NEAR_SPAN_MAX_S) * Math.min(1, Math.max(0, speedMs) / NEAR_FULL_SPEED_MS);
      }
    }
    out[k] = n;
    total += n;
  }
  return total;
}

/**
 * Sparks owed to each point of a plank's outline (`PlankContactTelemetry.outline`) by a window (fractional; summed into
 * `out`, one per outline point). Only the metal skids spark, and only where the outline's own probe puts them at the
 * road (or, above a `clearanceM` threshold, near it): the physics' plank pushes where it probes, which is not always
 * where the plank is. Where a skid touches, the friction work the physics slid off at the same end of the plank (front
 * or rear) is shared among that end's touching skids by their time on the road; a skid on the road with no work to
 * share throws `NEAR_SPARKS_PER_S` for its time there. Work at an end with no skid on the road throws nothing
 */
export function outlineSparkCounts(c: PlankContactTelemetry, speedMs: number, clearanceM: number, out: number[]): number {
  const o = c.outline;
  out.fill(0);
  if (!o || o.count === 0) return 0;
  const speedShare = Math.min(1, Math.max(0, speedMs) / NEAR_FULL_SPEED_MS);
  // The plank's middle along the car: points ahead of it are its front end's, the rest its rear's
  let zMin = Infinity;
  let zMax = -Infinity;
  for (let k = 0; k < o.count; k++) {
    zMin = Math.min(zMin, o.points[3 * k + 2]);
    zMax = Math.max(zMax, o.points[3 * k + 2]);
  }
  const midZ = 0.5 * (zMin + zMax);
  // The physics' friction work at each end: its front and rear points (or the skid block's front and rear corners)
  let workFront = 0;
  let workRear = 0;
  for (let k = 0; k < c.count; k++) {
    if (c.points[3 * k + 2] > 0) workFront += c.workJ[k];
    else workRear += c.workJ[k];
  }
  let onRoadFront = 0;
  let onRoadRear = 0;
  for (let k = 0; k < o.count; k++) {
    if (!o.skid[k] || !(o.contactS[k] > 0)) continue;
    if (o.points[3 * k + 2] > midZ) onRoadFront += o.contactS[k];
    else onRoadRear += o.contactS[k];
  }
  let total = 0;
  for (let k = 0; k < o.count; k++) {
    if (!o.skid[k]) continue;
    let n = 0;
    if (o.contactS[k] > 0) {
      const front = o.points[3 * k + 2] > midZ;
      const work = front ? workFront : workRear;
      const onRoad = front ? onRoadFront : onRoadRear;
      n = work > 0 ? (work * o.contactS[k]) / onRoad / SPARK_WORK_J : NEAR_SPARKS_PER_S * Math.min(o.contactS[k], NEAR_SPAN_MAX_S) * speedShare;
    } else if (clearanceM > 0 && o.minClearanceM[k] < clearanceM) {
      const nearness = 1 - Math.max(0, o.minClearanceM[k]) / clearanceM;
      n = NEAR_SPARKS_PER_S * nearness * Math.min(c.spanS, NEAR_SPAN_MAX_S) * speedShare;
    }
    out[k] = n;
    total += n;
  }
  return total;
}

/** Half the width a spark leaves a skid across (m) [est: a skid's part, some 80 mm across] */
const SKID_HALF_WIDTH_M = 0.04;

const _counts = [0, 0, 0, 0];
const _outlineCounts = new Array<number>(PLANK_OUTLINE_MAX).fill(0);
const _fake = newPlankContact();
/** `?fxtest=sparks` on a car with no plank contact of its own: a plank's ends about where an F1 car's are */
const FXTEST_POINTS = [0, 0.05, 1.6, 0, 0.05, -1.4, 0, 0, 0, 0, 0, 0];
const _local = new THREE.Vector3();
const _up = new THREE.Vector3();

/**
 * Titanium skid-block sparks from under a car's floor, thrown where the plank (or the skid block's corners) actually
 * slides on the road, as the physics reports it (`CarTelemetry.plankContact`): as many as the friction work, at the
 * contact on the road, spread across the plank. A car whose plank has an outline throws them from its metal skids, where
 * the outline's probe puts them on the road (`outlineSparkCounts`). They leave at a share of the car's speed, so they trail it, skip off
 * the road and cool from white to orange. Visual only: reading the contact drains its window.
 */
export class FloorSparks {
  /**
   * WebGL's sparks (High and below): each a short glowing line from where it was STREAK_S ago, as the moving camera
   * saw it, to where it is now
   */
  readonly streaks: THREE.LineSegments;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly positions = new Float32Array(SPARK_COUNT * 3);
  private readonly ends = new Float32Array(SPARK_COUNT * 6);
  private readonly colours = new Float32Array(SPARK_COUNT * 6);
  /** The camera's world position last frame (null: not yet seen), and its velocity (m/s) */
  private cameraLast: THREE.Vector3 | null = null;
  private readonly cameraVel = new THREE.Vector3();
  private readonly velocities = Array.from({ length: SPARK_COUNT }, () => new THREE.Vector3());
  private readonly lives = new Float32Array(SPARK_COUNT);
  private readonly grounds = new Float32Array(SPARK_COUNT);
  private next = 0;
  private readonly fwd = new THREE.Vector3();
  private readonly left = new THREE.Vector3();
  /**
   * Ultra's GPU particles (gpu-particles-gpu.ts), or null: the sparks go there instead (more of them, bouncing off the
   * road, glowing as trails), and this pool runs dry
   */
  gpuSink: GpuParticleSink | null = null;
  private readonly gpuSpawn = newSpawn();
  /** Whether the car scraped lately, and where (the heaviest contact, on the road): Ultra lights the road there */
  scraping = false;
  readonly contact = new THREE.Vector3();
  private scrapeHeldS = 0;
  /** Whether the last frame had a car: the first frame it has one again only drains its window */
  private attached = false;

  /** `camera`: the view the scene is drawn from, whose own motion the streaks are seen against */
  constructor(private readonly camera: THREE.Camera | null = null) {
    this.geometry.setAttribute("position", new THREE.BufferAttribute(this.ends, 3));
    this.geometry.setAttribute("color", new THREE.BufferAttribute(this.colours, 3));
    this.streaks = new THREE.LineSegments(
      this.geometry,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })
    );
    // The sparks fly wherever the car is: the bounds three.js takes once, of the pool at rest, would cull them
    this.streaks.frustumCulled = false;
  }

  /**
   * Emits from `car` where its plank touched since the last call (null: nothing emits) and moves the sparks already in
   * the air. `body`: the drawn body's plank ends, when its plank is not at the vehicle model's probe points
   */
  update(dt: number, car: SparkingCar | null, body: DrawnPlank | null = null): void {
    let emitted = 0;
    const c = car?.telemetry.plankContact;
    // Back from a menu, a replay or a car with no sparks, the window holds whatever the plank did meanwhile: the first
    // frame drains it unread, so an old strike does not burst out at once
    const returning = !!car && !this.attached;
    this.attached = !!car;
    if (car && !returning) {
      let window = c;
      // `?fxtest=sparks`: every plank point slides on the road whatever the car does (fx-test.ts)
      if (fxTest("sparks")) window = this.fxTestWindow(c, dt);
      if (window?.outline && window.outline.count > 0) {
        // The plank's outline: the skids, where they are on the road
        const total = outlineSparkCounts(window, car.vxMs, SPARK_CLEARANCE_M, _outlineCounts);
        if (total > 0) emitted = this.emitOutline(car, window, body);
      } else if (window && window.count > 0) {
        const total = plankSparkCounts(window, car.vxMs, SPARK_CLEARANCE_M, _counts);
        if (total > 0) emitted = this.emit(car, window, body);
      }
    }
    // The window is read: drained, so the next frame sees only what is new
    if (c) drainPlankContact(c);
    this.scrapeHeldS = emitted > 0 ? SCRAPE_HOLD_S : Math.max(0, this.scrapeHeldS - dt);
    this.scraping = !!car && this.scrapeHeldS > 0;

    for (let i = 0; i < SPARK_COUNT; i++) {
      if (this.lives[i] > 0) {
        this.lives[i] -= dt;
        const v = this.velocities[i];
        this.positions[i * 3] += v.x * dt;
        this.positions[i * 3 + 1] += v.y * dt;
        this.positions[i * 3 + 2] += v.z * dt;
        v.y -= 9.81 * dt;
        // Skipping off the road, as the GPU's do
        if (this.positions[i * 3 + 1] < this.grounds[i]) {
          this.positions[i * 3 + 1] = this.grounds[i];
          if (v.y < 0) {
            v.y *= -0.45;
            v.x *= 0.62;
            v.z *= 0.62;
          }
        }
      }
    }
    this.drawStreaks(dt);
  }

  /** Each live spark's streak (from where it was STREAK_S ago, against the camera's own motion) and its heat */
  private drawStreaks(dt: number): void {
    if (this.camera && dt > 0) {
      this.camera.getWorldPosition(_camAt);
      const last = this.cameraLast;
      if (last) {
        _camStep.subVectors(_camAt, last).divideScalar(dt);
        if (_camStep.lengthSq() < CAMERA_CUT_MS * CAMERA_CUT_MS) this.cameraVel.lerp(_camStep, 1 - Math.exp(-dt / CAMERA_VEL_TAU_S));
      }
      (this.cameraLast ??= new THREE.Vector3()).copy(_camAt);
    }
    const e = this.ends;
    const col = this.colours;
    for (let i = 0; i < SPARK_COUNT; i++) {
      const o = i * 6;
      const x = this.positions[i * 3];
      const y = this.positions[i * 3 + 1];
      const z = this.positions[i * 3 + 2];
      e[o] = x;
      e[o + 1] = y;
      e[o + 2] = z;
      if (this.lives[i] > 0) {
        const v = this.velocities[i];
        e[o + 3] = x - (v.x - this.cameraVel.x) * STREAK_S;
        e[o + 4] = y - (v.y - this.cameraVel.y) * STREAK_S;
        e[o + 5] = z - (v.z - this.cameraVel.z) * STREAK_S;
        _heat.lerpColors(COOL, HOT, Math.min(1, this.lives[i] / 0.45));
        col[o] = _heat.r;
        col[o + 1] = _heat.g;
        col[o + 2] = _heat.b;
        col[o + 3] = _heat.r * TAIL_SHARE;
        col[o + 4] = _heat.g * TAIL_SHARE;
        col[o + 5] = _heat.b * TAIL_SHARE;
      } else {
        // Spent: no length and no light (the lines add their colour)
        e[o + 3] = x;
        e[o + 4] = y;
        e[o + 5] = z;
        col.fill(0, o, o + 6);
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
  }

  /** `?fxtest=sparks`: the car's window with every point sliding at FXTEST_POWER_W (its own points, else the body's ends) */
  private fxTestWindow(c: PlankContactTelemetry | undefined, dt: number): PlankContactTelemetry {
    const w = _fake;
    const own = !!c && c.count > 0;
    w.count = own ? c.count : 2;
    w.halfWidthM = own ? c.halfWidthM : 0.15;
    for (let i = 0; i < 12; i++) w.points[i] = own ? c.points[i] : FXTEST_POINTS[i];
    for (let k = 0; k < 4; k++) {
      w.workJ[k] = k < w.count ? FXTEST_POWER_W * dt : 0;
      w.contactS[k] = k < w.count ? dt : 0;
      w.minClearanceM[k] = 0;
    }
    w.spanS = dt;
    return w;
  }

  /** Throws the sparks owed (`_counts`) from each point of `w`, on the road under it; returns how many */
  private emit(car: SparkingCar, w: PlankContactTelemetry, body: DrawnPlank | null): number {
    const q = car.worldQuaternion;
    const forward = this.fwd.set(0, 0, 1).applyQuaternion(q);
    const left = this.left.set(1, 0, 0).applyQuaternion(q);
    const up = _up.set(0, 1, 0).applyQuaternion(q);
    let heaviest = -1;
    let thrown = 0;
    for (let k = 0; k < w.count; k++) {
      // Whole sparks, and the fraction left over as a chance of one more
      const owed = _counts[k];
      let n = Math.floor(owed) + (Math.random() < owed - Math.floor(owed) ? 1 : 0);
      n = Math.min(n, MAX_SPARKS_PER_FRAME - thrown);
      if (n <= 0) continue;
      const px = w.points[3 * k];
      const py = w.points[3 * k + 1];
      const pz = w.points[3 * k + 2];
      const isFront = pz > 0;
      const z = body ? (isFront ? body.frontZ : body.rearZ) : pz;
      // The road under the point: its clearance below it (pressed in: above it), in the car's frame
      const clear = w.minClearanceM[k] < PLANK_FAR_M ? THREE.MathUtils.clamp(w.minClearanceM[k], -0.03, 0.05) : 0;
      const roadY = py - clear;
      if (owed > (heaviest >= 0 ? _counts[heaviest] : 0)) heaviest = k;
      for (let i = 0; i < n; i++) {
        // Across the plank: its whole width from a centre point, the touching side's half from a corner
        const x = w.count === 4 ? px * Math.random() : (Math.random() * 2 - 1) * w.halfWidthM;
        _local.set(x, roadY, z).applyQuaternion(q).add(car.worldPosition);
        const ground = _local.y;
        const share = TRAIL_SHARE_MIN + (TRAIL_SHARE_MAX - TRAIL_SHARE_MIN) * Math.random();
        const along = car.vxMs * share;
        const rise = 0.5 + Math.random() * 2;
        const sideways = (Math.random() - 0.5) * 2.4;
        const vx = forward.x * along + up.x * rise + left.x * sideways;
        const vy = forward.y * along + up.y * rise + left.y * sideways;
        const vz = forward.z * along + up.z * rise + left.z * sideways;
        if (this.gpuSink) this.spawnGpu(this.gpuSink, _local, vx, vy, vz, ground);
        else this.spawnCpu(_local, vx, vy, vz, ground);
      }
      thrown += n;
    }
    if (heaviest >= 0) {
      const k = heaviest;
      const pz = w.points[3 * k + 2];
      const clear = w.minClearanceM[k] < PLANK_FAR_M ? THREE.MathUtils.clamp(w.minClearanceM[k], -0.03, 0.05) : 0;
      this.contact
        .set(w.count === 4 ? w.points[3 * k] : 0, w.points[3 * k + 1] - clear, body ? (pz > 0 ? body.frontZ : body.rearZ) : pz)
        .applyQuaternion(q)
        .add(car.worldPosition);
    }
    return thrown;
  }

  /**
   * Throws the sparks owed (`_outlineCounts`) from each skid of `w`'s outline, on the road under it; returns how many.
   * `body`: the drawn plank's ends, onto which the outline's span is laid end to end
   */
  private emitOutline(car: SparkingCar, w: PlankContactTelemetry, body: DrawnPlank | null): number {
    const o = w.outline!;
    const q = car.worldQuaternion;
    const forward = this.fwd.set(0, 0, 1).applyQuaternion(q);
    const left = this.left.set(1, 0, 0).applyQuaternion(q);
    const up = _up.set(0, 1, 0).applyQuaternion(q);
    let zMin = Infinity;
    let zMax = -Infinity;
    for (let k = 0; k < o.count; k++) {
      zMin = Math.min(zMin, o.points[3 * k + 2]);
      zMax = Math.max(zMax, o.points[3 * k + 2]);
    }
    const toBody = (z: number) => (body && zMax > zMin ? body.rearZ + ((z - zMin) / (zMax - zMin)) * (body.frontZ - body.rearZ) : z);
    let heaviest = -1;
    let thrown = 0;
    for (let k = 0; k < o.count; k++) {
      const owed = _outlineCounts[k];
      let n = Math.floor(owed) + (Math.random() < owed - Math.floor(owed) ? 1 : 0);
      n = Math.min(n, MAX_SPARKS_PER_FRAME - thrown);
      if (n <= 0) continue;
      const px = o.points[3 * k];
      const py = o.points[3 * k + 1];
      const z = toBody(o.points[3 * k + 2]);
      const clear = o.minClearanceM[k] < PLANK_FAR_M ? THREE.MathUtils.clamp(o.minClearanceM[k], -0.03, 0.05) : 0;
      const roadY = py - clear;
      if (owed > (heaviest >= 0 ? _outlineCounts[heaviest] : 0)) heaviest = k;
      for (let i = 0; i < n; i++) {
        _local.set(px + (Math.random() * 2 - 1) * SKID_HALF_WIDTH_M, roadY, z).applyQuaternion(q).add(car.worldPosition);
        const ground = _local.y;
        const share = TRAIL_SHARE_MIN + (TRAIL_SHARE_MAX - TRAIL_SHARE_MIN) * Math.random();
        const along = car.vxMs * share;
        const rise = 0.5 + Math.random() * 2;
        const sideways = (Math.random() - 0.5) * 2.4;
        const vx = forward.x * along + up.x * rise + left.x * sideways;
        const vy = forward.y * along + up.y * rise + left.y * sideways;
        const vz = forward.z * along + up.z * rise + left.z * sideways;
        if (this.gpuSink) this.spawnGpu(this.gpuSink, _local, vx, vy, vz, ground);
        else this.spawnCpu(_local, vx, vy, vz, ground);
      }
      thrown += n;
    }
    if (heaviest >= 0) {
      const k = heaviest;
      const clear = o.minClearanceM[k] < PLANK_FAR_M ? THREE.MathUtils.clamp(o.minClearanceM[k], -0.03, 0.05) : 0;
      this.contact
        .set(o.points[3 * k], o.points[3 * k + 1] - clear, toBody(o.points[3 * k + 2]))
        .applyQuaternion(q)
        .add(car.worldPosition);
    }
    return thrown;
  }

  private spawnCpu(at: THREE.Vector3, vx: number, vy: number, vz: number, ground: number): void {
    const idx = this.next % SPARK_COUNT;
    this.next++;
    this.positions[idx * 3] = at.x;
    this.positions[idx * 3 + 1] = at.y + 0.02;
    this.positions[idx * 3 + 2] = at.z;
    this.velocities[idx].set(vx, vy, vz);
    this.grounds[idx] = ground;
    // As long as Ultra's (spawnGpu), so both show a strike for as long
    this.lives[idx] = 0.3 + Math.random() * 0.35;
  }

  /** Ultra: a titanium spark on the GPU, white-hot and cooling to orange, drawn as its trail, skipping off the road */
  private spawnGpu(sink: GpuParticleSink, at: THREE.Vector3, vx: number, vy: number, vz: number, ground: number): void {
    const g = this.gpuSpawn;
    g.x = at.x;
    g.y = at.y + 0.02;
    g.z = at.z;
    g.vx = vx;
    g.vy = vy;
    g.vz = vz;
    g.ground = ground + 0.01;
    g.life = 0.3 + Math.random() * 0.35;
    g.size0 = 0.022;
    g.size1 = 0.016;
    g.alpha = 1;
    g.spin = 0;
    g.spinRate = 0;
    g.glow = 0;
    g.glowFade = 0;
    // White-hot titanium (linear, past 1: the bloom catches it)
    g.r = 9;
    g.g = 6.2;
    g.b = 3.2;
    g.solidLight = 0;
    g.drag = 0.6;
    g.gravity = 9.81;
    g.rise = 0;
    g.bounce = 0.45;
    g.trail = 1;
    g.count = sink.thicken.sparks;
    g.posJitter = 0.03;
    g.velJitter = 0.8;
    g.sizeJitter = 0.3;
    sink.spawn("glow", g);
  }

  dispose(): void {
    this.geometry.dispose();
    (this.streaks.material as THREE.Material).dispose();
  }
}
