/**
 * The driver's head in the onboard views, on top of the neck in camera-rig.ts (which holds the eyes against the
 * chassis' pitch and roll and glances toward the corner):
 *
 * - FreeLookHead: the head turned with the controller's right stick (input/free-look.ts gives the target), eased there
 *   and back like a real head turn.
 * - HelmetCam (off by default): the head carried by the g-forces, the common g-force head-movement approach: a mass on
 *   a springy neck, pushed forward and down under braking, back under power, out and tilted to the outside in
 *   corners and dropped over bumps, with a little overshoot when the load comes on or goes away. In an open cockpit
 *   the helmet is also buffeted by the air, more the faster the car goes, as on a helmet camera's onboard footage.
 *
 * Camera only: both read the car's telemetry and write nothing back, so the physics, timing, ghosts and replays never
 * see them. No allocation per frame; every step is stable at any frame time.
 */

const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;

const finiteOr = (v: number | undefined, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
/** Smooth saturation: about `x` while small, never past `cap` */
const sat = (x: number, cap: number) => cap * Math.tanh(x / cap);

// ---------------------------------------------------------------------------------------------------------------
// Free look
// ---------------------------------------------------------------------------------------------------------------

/** Critically damped follow rate (1/s): a head turn settles in about 0.4 s and a let-go stick comes back as fast */
export const FREE_LOOK_RATE = 12;
/** The fastest the head turns (rad/s), so a stick flicked across does not whip the view */
export const FREE_LOOK_TOP_SPEED_RAD_S = 400 * DEG;
/** Closer than this to its target, at rest, the head is on it */
const LOOK_SNAP_RAD = 1e-5;

/**
 * The head turned by the stick, in the car's frame: yaw + = left about the car's up, pitch + = up. Each axis follows
 * its target critically damped (the exact step for a target held over the frame, so it is the same at any frame time)
 * and turns no faster than {@link FREE_LOOK_TOP_SPEED_RAD_S}. Back on centre it rests at exactly 0.
 */
export class FreeLookHead {
  yawRad = 0;
  pitchRad = 0;
  private yawV = 0;
  private pitchV = 0;

  /** Whether the head is turned at all (the camera is untouched when it is not) */
  get turned(): boolean {
    return this.yawRad !== 0 || this.pitchRad !== 0;
  }

  update(dt: number, targetYawRad: number, targetPitchRad: number): void {
    const h = dt > 0 ? Math.min(dt, 0.1) : 0;
    if (!(h > 0)) return;
    const yaw = followAxis(this.yawRad, this.yawV, finiteOr(targetYawRad, 0), h);
    this.yawRad = yaw[0];
    this.yawV = yaw[1];
    const pitch = followAxis(this.pitchRad, this.pitchV, finiteOr(targetPitchRad, 0), h);
    this.pitchRad = pitch[0];
    this.pitchV = pitch[1];
  }

  reset(): void {
    this.yawRad = 0;
    this.pitchRad = 0;
    this.yawV = 0;
    this.pitchV = 0;
  }
}

/** Scratch pair for followAxis, so the step returns two numbers without allocating */
const followOut: [number, number] = [0, 0];

/** One axis of FreeLookHead: the critically damped step to `target`, then the top speed */
function followAxis(x: number, v: number, target: number, h: number): [number, number] {
  const w = FREE_LOOK_RATE;
  const e0 = x - target;
  if (Math.abs(e0) < LOOK_SNAP_RAD && Math.abs(v) < LOOK_SNAP_RAD) {
    followOut[0] = target;
    followOut[1] = 0;
    return followOut;
  }
  // e(t) = (e0 + (v0 + ω e0) t) e^(−ωt)
  const b = v + w * e0;
  const decay = Math.exp(-w * h);
  let nx = target + (e0 + b * h) * decay;
  let nv = (b - w * (e0 + b * h)) * decay;
  const maxStep = FREE_LOOK_TOP_SPEED_RAD_S * h;
  if (nx - x > maxStep) {
    nx = x + maxStep;
    nv = Math.min(nv, FREE_LOOK_TOP_SPEED_RAD_S);
  } else if (x - nx > maxStep) {
    nx = x - maxStep;
    nv = Math.max(nv, -FREE_LOOK_TOP_SPEED_RAD_S);
  }
  followOut[0] = nx;
  followOut[1] = nv;
  return followOut;
}

// ---------------------------------------------------------------------------------------------------------------
// Helmet cam
// ---------------------------------------------------------------------------------------------------------------

/** The player's strength (a multiple of the amounts below) */
export const HELMET_CAM_STRENGTH_MIN = 0.1;
export const HELMET_CAM_STRENGTH_MAX = 1.5;

/**
 * How the head answers each g-force at strength 1. Per g: an offset of the head (m) and a turn of it (deg), each
 * saturating smoothly at its cap; the neck as a spring of that frequency and damping ratio. Braking at 5 g (a 2026
 * car's peak) puts the head about 4.5 cm forward and 3° down, reached in about 0.15 s with a little overshoot; 4 g of
 * cornering about 2.5 cm and 2.3° to the outside.
 * Kept moderate on purpose: big head motion is what makes players queasy.
 */
export const HELMET_CAM = {
  /** g-force input: clamped (a crash or a reset's spike reads as this at most) and lightly smoothed */
  maxG: 6,
  inputSmoothingS: 0.04,
  longitudinal: { offsetMPerG: 0.012, offsetCapM: 0.06, pitchDegPerG: 0.75, pitchCapDeg: 4.5, hz: 2.2, zeta: 0.55 },
  lateral: { offsetMPerG: 0.007, offsetCapM: 0.045, rollDegPerG: 0.65, rollCapDeg: 4, hz: 1.6, zeta: 0.7 },
  /** Bumps and kerbs: the chassis' vertical g with its steady part filtered out over this time */
  vertical: { highPassS: 0.35, offsetMPerG: 0.008, offsetCapM: 0.02, nodDegPerG: 0.3, nodCapDeg: 1, hz: 4, zeta: 0.35 },
  /**
   * Open-cockpit buffeting: grows with the air's dynamic pressure, (speed / refKmh)², capped at maxQ. Amplitudes at
   * refKmh: a few tenths of a degree, the jitter of an onboard helmet camera at speed
   */
  buffet: { refKmh: 300, maxQ: 1.5, pitchDeg: 0.22, yawDeg: 0.15, rollDeg: 0.12, heaveM: 0.0012 },
} as const;

/** Longest spring substep (s): the neck's springs step at 240 Hz or finer whatever the frame rate */
const SUBSTEP_S = 1 / 240;

/** Three buffeting partials per axis (Hz), unrelated to each other so the shake never repeats; and their weights */
const BUFFET_HZ = [
  [6.1, 11.3, 17.9], // pitch
  [5.3, 9.7, 15.1], // yaw
  [7.7, 13.1, 19.3], // roll
  [8.3, 12.7, 16.1], // heave
] as const;
const BUFFET_WEIGHTS = [0.5, 0.33, 0.17] as const;
/** Each axis' loudness wanders on its own (mean-reverting noise of this time constant), so the buffet breathes */
const BUFFET_ENVELOPE_S = 0.5;

/** Where the head is moved to, in the car's frame */
export interface HeadPose {
  /** Offset along the car's right (m), + = right */
  xM: number;
  /** Offset along the car's up (m), + = up */
  yM: number;
  /** Offset along the car's forward (m), + = forward */
  zM: number;
  /** Turn about the car's right, + = look up */
  pitchRad: number;
  /** Turn about the car's up, + = look left */
  yawRad: number;
  /** Turn about the car's forward, + = the head's top toward the car's right */
  rollRad: number;
}

/** What the helmet cam reads from the car (a CarTelemetry fits) */
export interface HeadMotionSource {
  /** + = speeding up */
  longitudinalG: number;
  /** + = toward the car's right (a right-hand corner) */
  lateralG: number;
  /** The chassis' measured vertical g, 1 at rest; absent on a car that does not measure it */
  chassisVerticalG?: number;
  speedKmh: number;
}

/** A spring-damper state */
class NeckSpring {
  x = 0;
  v = 0;
  step(h: number, target: number, omega: number, zeta: number): void {
    // Semi-implicit Euler: stable and close to exact at the substep's ωh (≤ 0.11)
    this.v += (omega * omega * (target - this.x) - 2 * zeta * omega * this.v) * h;
    this.x += this.v * h;
  }
  reset(): void {
    this.x = 0;
    this.v = 0;
  }
}

/**
 * The g-force head motion and, in an open cockpit, the helmet's buffeting. `update` returns the same pose object every
 * call. Strength 0 gives a pose of exactly 0.
 */
export class HelmetCam {
  private readonly pose: HeadPose = { xM: 0, yM: 0, zM: 0, pitchRad: 0, yawRad: 0, rollRad: 0 };
  private readonly lon = new NeckSpring();
  private readonly lat = new NeckSpring();
  private readonly vert = new NeckSpring();
  private lonIn = 0;
  private latIn = 0;
  private vertHp = 0;
  private prevVertG = 1;
  private primed = false;
  private readonly phases = new Float64Array(12);
  private readonly envelopes = new Float64Array(4);
  /** Smoothed frame time, for keeping the buffet's partials under the frame rate's limit */
  private frameS = 1 / 60;
  private seed = 0x6d2b79f5;

  constructor() {
    this.seedPhases();
  }

  update(dt: number, src: HeadMotionSource, strength: number, openCockpit: boolean): HeadPose {
    const p = this.pose;
    const k = clamp(finiteOr(strength, 0), 0, HELMET_CAM_STRENGTH_MAX);
    const h = dt > 0 ? Math.min(dt, 0.1) : 0;
    const C = HELMET_CAM;
    const vg = clamp(finiteOr(src.chassisVerticalG, 1), -1, 5);
    if (!this.primed) {
      // Starts from a head at rest: switched on mid-corner, the lean eases in rather than jumping
      this.prevVertG = vg;
      this.primed = true;
    }
    if (h > 0) {
      const a = 1 - Math.exp(-h / C.inputSmoothingS);
      this.lonIn += (clamp(finiteOr(src.longitudinalG, 0), -C.maxG, C.maxG) - this.lonIn) * a;
      this.latIn += (clamp(finiteOr(src.lateralG, 0), -C.maxG, C.maxG) - this.latIn) * a;
      const aHp = C.vertical.highPassS / (C.vertical.highPassS + h);
      this.vertHp = aHp * (this.vertHp + vg - this.prevVertG);
      this.prevVertG = vg;

      const n = Math.ceil(h / SUBSTEP_S);
      const hs = h / n;
      const wLon = TWO_PI * C.longitudinal.hz;
      const wLat = TWO_PI * C.lateral.hz;
      const wVert = TWO_PI * C.vertical.hz;
      for (let i = 0; i < n; i++) {
        this.lon.step(hs, this.lonIn, wLon, C.longitudinal.zeta);
        this.lat.step(hs, this.latIn, wLat, C.lateral.zeta);
        this.vert.step(hs, this.vertHp, wVert, C.vertical.zeta);
      }
      this.frameS += (h - this.frameS) * (1 - Math.exp(-h / 0.5));
    }

    // The head lags the car: braking (−g) throws it forward and down, a right-hander (+g) out to the left, a bump
    // (+g) drops it and nods it
    const L = C.longitudinal;
    const S = C.lateral;
    const V = C.vertical;
    const gLon = this.lon.x;
    const gLat = this.lat.x;
    const gVert = this.vert.x;
    p.zM = -sat(gLon * L.offsetMPerG, L.offsetCapM) * k;
    p.pitchRad = (sat(gLon * L.pitchDegPerG, L.pitchCapDeg) - sat(gVert * V.nodDegPerG, V.nodCapDeg)) * DEG * k;
    p.xM = -sat(gLat * S.offsetMPerG, S.offsetCapM) * k;
    p.rollRad = -sat(gLat * S.rollDegPerG, S.rollCapDeg) * DEG * k;
    p.yM = -sat(gVert * V.offsetMPerG, V.offsetCapM) * k;
    p.yawRad = 0;

    if (openCockpit && k > 0) this.addBuffet(h, src, k);
    return p;
  }

  reset(): void {
    this.lon.reset();
    this.lat.reset();
    this.vert.reset();
    this.lonIn = 0;
    this.latIn = 0;
    this.vertHp = 0;
    this.prevVertG = 1;
    this.primed = false;
    this.envelopes.fill(0);
    const p = this.pose;
    p.xM = p.yM = p.zM = p.pitchRad = p.yawRad = p.rollRad = 0;
  }

  private addBuffet(h: number, src: HeadMotionSource, k: number): void {
    const B = HELMET_CAM.buffet;
    const speed = Math.max(0, finiteOr(src.speedKmh, 0));
    const q = Math.min(B.maxQ, (speed / B.refKmh) * (speed / B.refKmh));
    // Partials the frame rate cannot show fade out instead of folding into slow wobbles (a phone at 30 fps)
    const nyquist = 0.5 / Math.max(1e-3, this.frameS);
    for (let axis = 0; axis < 4; axis++) {
      if (h > 0) {
        // Ornstein-Uhlenbeck: unit spread, back to 0 over BUFFET_ENVELOPE_S
        const e = this.envelopes[axis];
        this.envelopes[axis] = e - (e / BUFFET_ENVELOPE_S) * h + Math.sqrt((2 * h) / BUFFET_ENVELOPE_S) * this.noise() * 1.732;
      }
      const loud = clamp(0.65 + 0.35 * this.envelopes[axis], 0.2, 1.2);
      let sum = 0;
      for (let j = 0; j < 3; j++) {
        const idx = axis * 3 + j;
        const hz = BUFFET_HZ[axis][j];
        if (h > 0) this.phases[idx] = (this.phases[idx] + TWO_PI * hz * h) % TWO_PI;
        const shown = clamp((0.8 * nyquist - hz) / (0.2 * nyquist), 0, 1);
        sum += BUFFET_WEIGHTS[j] * shown * Math.sin(this.phases[idx]);
      }
      const v = sum * loud * q * k;
      const p = this.pose;
      if (axis === 0) p.pitchRad += v * B.pitchDeg * DEG;
      else if (axis === 1) p.yawRad += v * B.yawDeg * DEG;
      else if (axis === 2) p.rollRad += v * B.rollDeg * DEG;
      else p.yM += v * B.heaveM;
    }
  }

  private seedPhases(): void {
    for (let i = 0; i < this.phases.length; i++) this.phases[i] = (this.noise() + 1) * Math.PI;
  }

  /** Deterministic LCG in [-1, 1): no allocation, the same sequence every run */
  private noise(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2147483648 - 1;
  }
}
