/**
 * Tilt steering's angle math, with no window in it so the verify suite can run every orientation: which way the
 * screen is turned from the motion sensors, how far the screen is tilted as the player sees it, and the steering that
 * gives after the player's straight-ahead (calibration), dead zone, range and invert.
 *
 * Browsers report tilt as beta and gamma (W3C DeviceOrientation: intrinsic Z-X'-Y'' angles) in the device's own frame,
 * its natural orientation (portrait on phones and iPads, landscape on some Android tablets), whichever way the page is
 * shown. The screen's turn from that frame (sensorFrameAngle) picks the tilt that steers.
 */

/**
 * Tilt either way of straight ahead that steers nothing, in degrees (Settings > Controls > Touch > Tilt dead zone). 2° is
 * how tilt always steered; 0 steers from the first fraction of a degree, sensor noise and all.
 */
export const TILT_DEAD_ZONE_DEFAULT_DEG = 2;
export const TILT_DEAD_ZONE_MAX_DEG = 5;
/** The default dead zone, by its older name */
export const TILT_DEAD_ZONE_DEG = TILT_DEAD_ZONE_DEFAULT_DEG;
/** Tilt steering response curve: 1.0 = linear, >1 = progressive (finer micro-adjustments near straight ahead) */
export const TILT_LINEARITY_MIN = 1;
export const TILT_LINEARITY_MAX = 2.5;
export const TILT_LINEARITY_DEFAULT = 1.4;
/** Low-pass time constant for smoothing quantized DeviceOrientation sensor noise (seconds) */
export const TILT_SMOOTH_TAU_S = 0.032;
/** A saved straight-ahead further than this from level is clamped (degrees) */
export const TILT_ZERO_MAX_DEG = 90;

const RAD = Math.PI / 180;
const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The quarter turn nearest to `deg`, as 0, 90, 180 or 270 (window.orientation's −90 is 270) */
export function quarterTurn(deg: number): 0 | 90 | 180 | 270 {
  if (!Number.isFinite(deg)) return 0;
  const q = (((Math.round(deg / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  return ([0, 90, 180, 270] as const)[q];
}

/** An angle in degrees wrapped to −180..180 */
export function wrapDeg(deg: number): number {
  const w = ((((deg + 180) % 360) + 360) % 360) - 180;
  return w === -180 ? 180 : w;
}

/**
 * How far the screen is turned from the frame the motion sensors report in, in degrees. The legacy window.orientation
 * comes first: wherever it exists (every iOS and iPadOS browser) it is measured from the same frame as beta and gamma,
 * and an iPad's tilt steered with the forward tilt when only screen.orientation.angle was read (#241, #258). Without
 * it, screen.orientation.angle (Android). With neither, a landscape window is taken as the usual landscape, 90.
 */
export function sensorFrameAngle(
  screenAngle: number | undefined,
  legacyAngle: number | undefined,
  landscapeView = false,
): number {
  if (isFiniteNum(legacyAngle)) return legacyAngle;
  if (isFiniteNum(screenAngle)) return screenAngle;
  return landscapeView ? 90 : 0;
}

/**
 * How far the screen is tilted from straight, in degrees as the player sees it, right side down positive (steer
 * right), from one sensor reading; null without one.
 *
 * Read from world up in the device's axes, which is the same whatever alpha is and whichever of the two angle sets a
 * browser picks near gimbal lock. Over the range people drive in it equals the raw angles this replaced, so the feel
 * is unchanged; past it the raw angles went wrong and this does not:
 * - Landscape: the screen's side-to-side tilt against the horizon, asin(sin β) at 90°. Exactly beta while |beta| ≤ 90°;
 *   raw beta jumped by 180° when the screen tipped past upright (held up high, or leaning towards the player), which
 *   steered to full lock.
 * - Portrait: the screen's tilt about its own upright axis. Exactly gamma while the screen faces up; raw gamma swapped
 *   left and right once the screen tipped past upright.
 * Signs follow which way the screen is turned.
 */
export function screenTiltDeg(beta: number | null, gamma: number | null, frameAngleDeg: number): number | null {
  if (!isFiniteNum(beta) || !isFiniteNum(gamma)) return null;
  const b = beta * RAD;
  const g = gamma * RAD;
  // World up in the device's axes: the third row of the Z-X'-Y'' rotation
  const upX = -Math.cos(b) * Math.sin(g);
  const upY = Math.sin(b);
  const upZ = Math.cos(b) * Math.cos(g);
  const turn = quarterTurn(frameAngleDeg);
  // Up's share along the screen's left-to-right axis, negated: the screen's right side down is positive. The screen's
  // right in the device's axes is (1, 0) upright, (0, −1) at 90, (−1, 0) at 180 and (0, 1) at 270
  const side = turn === 0 ? -upX : turn === 90 ? upY : turn === 180 ? upX : -upY;
  if (turn === 90 || turn === 270) return Math.asin(Math.max(-1, Math.min(1, side))) / RAD;
  return Math.atan2(side, Math.abs(upZ)) / RAD;
}

export interface TiltSteerOptions {
  /** The tilt that steers straight (screenTiltDeg), from Recentre; 0 is level */
  zeroDeg?: number;
  /** Left and right swapped */
  invert?: boolean;
  /** Tilt either way of straight ahead that steers nothing (degrees, 0..TILT_DEAD_ZONE_MAX_DEG; default 2) */
  deadZoneDeg?: number;
  /** Response curve exponent (TILT_LINEARITY_MIN..TILT_LINEARITY_MAX; 1 = linear, higher = finer centre) */
  linearity?: number;
}

/**
 * Steering −1..1 from the screen's tilt (screenTiltDeg): measured from the player's straight ahead, nothing inside the
 * dead zone (2° unless set), full lock at ±rangeDeg, shaped by linearity (1 = linear, >1 = progressive fine centre),
 * then inverted if asked. The straight ahead is in the screen's own terms, so a zero taken in one landscape still holds
 * exactly after the screen flips to the other.
 */
export function tiltSteerValue(tiltDeg: number | null, rangeDeg: number, opts: TiltSteerOptions = {}): number {
  const dead = isFiniteNum(opts.deadZoneDeg)
    ? Math.min(TILT_DEAD_ZONE_MAX_DEG, Math.max(0, opts.deadZoneDeg))
    : TILT_DEAD_ZONE_DEFAULT_DEG;
  if (!isFiniteNum(tiltDeg) || !isFiniteNum(rangeDeg) || rangeDeg <= dead) return 0;
  const zero = isFiniteNum(opts.zeroDeg) ? opts.zeroDeg : 0;
  const d = wrapDeg(tiltDeg - zero);
  const magnitude = Math.abs(d) - dead;
  if (magnitude <= 0) return 0;
  const norm = Math.min(1, magnitude / (rangeDeg - dead));
  const lin = isFiniteNum(opts.linearity)
    ? Math.min(TILT_LINEARITY_MAX, Math.max(TILT_LINEARITY_MIN, opts.linearity))
    : 1;
  const shaped = lin === 1 ? norm : Math.pow(norm, lin);
  const steer = Math.sign(d) * shaped;
  return opts.invert ? -steer : steer;
}

/**
 * Frame-rate-independent exponential smoothing of tilt readings across ±180°, cutting quantized DeviceOrientation
 * sensor jitter without lagging real steering inputs (#345).
 */
export function smoothTiltDeg(prevDeg: number | null, nextDeg: number, dtSec: number, tauSec = TILT_SMOOTH_TAU_S): number {
  if (!isFiniteNum(prevDeg) || !isFiniteNum(dtSec) || dtSec <= 0 || !isFiniteNum(tauSec) || tauSec <= 0) return nextDeg;
  const dt = Math.min(0.2, dtSec);
  const alpha = 1 - Math.exp(-dt / tauSec);
  return wrapDeg(prevDeg + wrapDeg(nextDeg - prevDeg) * alpha);
}

/** Steering −1..1 straight from one sensor reading: screenTiltDeg, then tiltSteerValue (0 without a reading) */
export function tiltToSteer(
  e: { alpha: number | null; beta: number | null; gamma: number | null },
  orientationAngleDeg: number,
  rangeDeg: number,
  opts: TiltSteerOptions = {},
): number {
  return tiltSteerValue(screenTiltDeg(e.beta, e.gamma, orientationAngleDeg), rangeDeg, opts);
}

/**
 * The average of several tilt readings (degrees), taken around the first so readings either side of ±180° average to
 * where they are, not to 0; null with none
 */
export function averageTiltDeg(samples: readonly number[]): number | null {
  const ok = samples.filter(isFiniteNum);
  if (ok.length === 0) return null;
  const base = ok[0];
  const mean = ok.reduce((sum, s) => sum + wrapDeg(s - base), 0) / ok.length;
  return wrapDeg(base + mean);
}

/** A saved straight-ahead: a number of degrees within ±TILT_ZERO_MAX_DEG, or null for none */
export function parseTiltZero(v: unknown): number | null {
  if (!isFiniteNum(v)) return null;
  return Math.max(-TILT_ZERO_MAX_DEG, Math.min(TILT_ZERO_MAX_DEG, v));
}

/** Readings straight ahead is averaged over when it is taken from the tilt (about 65 ms of them) */
export const TILT_ZERO_SAMPLES = 4;

/** What a {@link TiltTracker} steers with: the touch tilt's settings */
export interface TiltTrackerTuning extends Omit<TiltSteerOptions, "zeroDeg"> {
  /** Tilt for full lock (degrees) */
  rangeDeg: number;
  /** The straight ahead saved by Recentre; null takes it from the first readings */
  savedZeroDeg: number | null;
}

/**
 * Tilt steering from a stream of sensor readings, without the touch controls: the steps their tilt listener takes on
 * each reading (TouchControls.tsx), held here so the controller's phone tilt runs with the overlay off. Straight ahead
 * is the saved one, else the average of the first {@link TILT_ZERO_SAMPLES} readings after a start (and again after
 * the screen turns between portrait and landscape); the tilt is smoothed between readings ({@link smoothTiltDeg}).
 * Once a reading has come the latest one keeps steering: a browser may send none while the device holds still
 * (Chrome sends only a change), which is no reason to hand the steering elsewhere.
 */
export class TiltTracker {
  private smoothedDeg: number | null = null;
  private lastReadingMs: number | null = null;
  /** Straight ahead taken from the readings, steered from while none is saved */
  private autoZeroDeg: number | null = null;
  private needsZero = true;
  private zeroSamples: number[] = [];
  private lastPortrait: boolean | null = null;

  /** A reading has come since the tracker was made or {@link forget} */
  heard(): boolean {
    return this.smoothedDeg !== null;
  }

  /**
   * A drive starts or resumes: straight ahead is taken again from the next readings, and until they come it is how the
   * device is held now
   */
  restart(): void {
    this.needsZero = true;
    this.zeroSamples.length = 0;
    this.autoZeroDeg = this.smoothedDeg;
  }

  /** Back to before the first reading (the listener let go) */
  forget(): void {
    this.smoothedDeg = null;
    this.lastReadingMs = null;
    this.autoZeroDeg = null;
    this.needsZero = true;
    this.zeroSamples.length = 0;
    this.lastPortrait = null;
  }

  /** One sensor reading (the event's beta and gamma) at `nowMs`, with the screen turned `frameAngleDeg` (sensorFrameAngle) */
  reading(beta: number | null, gamma: number | null, frameAngleDeg: number, nowMs: number): void {
    const deg = screenTiltDeg(beta, gamma, frameAngleDeg);
    if (deg === null) return;
    // Portrait reads its tilt on another axis than landscape: the smoothing and straight ahead start over on a switch
    const portrait = ((Math.round(frameAngleDeg / 90) % 2) + 2) % 2 === 0;
    if (this.lastPortrait !== null && this.lastPortrait !== portrait) {
      this.smoothedDeg = null;
      this.autoZeroDeg = null;
      this.needsZero = true;
      this.zeroSamples.length = 0;
    }
    this.lastPortrait = portrait;
    if (this.needsZero) {
      // Averaged over the first few readings, so the jolt of the tap or button that started the drive isn't kept
      this.zeroSamples.push(deg);
      this.autoZeroDeg = averageTiltDeg(this.zeroSamples) ?? deg;
      if (this.zeroSamples.length >= TILT_ZERO_SAMPLES) {
        this.needsZero = false;
        this.zeroSamples.length = 0;
      }
    }
    const dtSec = this.lastReadingMs === null ? 0 : (nowMs - this.lastReadingMs) / 1000;
    this.lastReadingMs = nowMs;
    this.smoothedDeg = smoothTiltDeg(this.smoothedDeg, deg, dtSec);
  }

  /** Steering −1..1 from the latest tilt (tiltSteerValue), from the saved straight ahead or the one taken; null before any reading */
  steer(t: TiltTrackerTuning): number | null {
    if (this.smoothedDeg === null) return null;
    return tiltSteerValue(this.smoothedDeg, t.rangeDeg, {
      zeroDeg: t.savedZeroDeg ?? this.autoZeroDeg ?? this.smoothedDeg,
      invert: t.invert,
      deadZoneDeg: t.deadZoneDeg,
      linearity: t.linearity,
    });
  }
}
