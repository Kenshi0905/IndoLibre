/**
 * The wheel's force worked out from the car: the physics' steering torque with the player's gain, curve and minimum
 * force, the smoothing and collision protection over its 500 Hz samples, the soft lock past the car's steering lock,
 * the damper, and the vibration levels (kerbs, ABS, grass, slide, the shift warning).
 *
 * Free of the page: no gamepads, sockets or WebHID. The page's force feedback client (`wheel-ffb.ts`) runs it every
 * frame, and the simulation worker (`sim/runtime/worker-ffb.ts`) runs the same code on the car it drives, so the force
 * a wheel gets is worked out alike wherever the car is simulated. The rim's angle and the car's steering lock come in
 * as numbers: the page reads them from the wheel.
 */
import type { CarTelemetry } from "@/types/f1";
import type { WheelSettings } from "./device-input";
import { CRASH_G } from "@/lib/sim/handling-cues";
import { revRangeFor } from "@/lib/sim/rev-range";
import { axleSlipFromTelemetry, createAxleSlipSample } from "@/lib/sim/tyre-slip";
import { CollisionGuard, DownforceCompensator, ShiftCue, slipCue } from "./ffb-toolbox";

/** The port and address the game looks for the force-feedback bridge on (`npm run ffb`, or the desktop app's relay) */
export const FFB_BRIDGE_PORT = 18500;
export const FFB_BRIDGE_URL = `ws://127.0.0.1:${FFB_BRIDGE_PORT}`;
/** The bridge's force packet when the wheel is to go limp */
export const ZERO_FORCE_PACKET = { t: "f", f: 0, k: 0, a: 0 } as const;

/** Degrees past the car's steering lock over which the soft-lock spring builds to full force */
const SOFT_LOCK_RAMP_DEG = 12;
/** Below this the minimum force eases in, so the rim does not notch across the centre */
const MIN_FORCE_EASE = 0.02;
/** The kerb buzz's rate (Hz) when the physics gives none, and the range it follows the front tyres' hit rate within */
export const KERB_BUZZ_HZ = 40;
const KERB_MIN_HZ = 12;
const KERB_MAX_HZ = 70;
/** A wheel below this load (N) while moving is off the ground: it keeps a running collision protection on */
const COLLISION_AIRBORNE_N = 50;
/** Rim speed (deg/s) at which the damper reaches its full force */
const DAMPING_FULL_DEG_S = 600;
/** Share of full force the damper may add at most */
const DAMPING_MAX_FORCE = 0.35;
const finiteOr0 = (v: number) => (Number.isFinite(v) ? v : 0);

/**
 * Force curve on |force| 0..1 (`ffbCurve`, the exponent g): 1 is linear. Above 1, a^g keeps light forces lighter and
 * saves the wheel's range for the big loads. Below 1, 1 - (1 - a)^(1/g) lifts light forces with a finite slope at the
 * centre (1/g), so the rim does not notch across zero as a^g would. Both end at 1 at full scale, and |force| past 1 is
 * left as it is, so clipping reads the same as on a linear curve. The Settings slider shows −50·log2(g)
 * (`ffbCurveSliderValue`): + lifts light forces, − holds them back.
 */
export function applyFfbCurve(force: number, curve: number | undefined): number {
  const g = curve !== undefined && Number.isFinite(curve) && curve > 0 ? curve : 1;
  const a = Math.abs(force);
  if (g === 1 || a === 0 || a >= 1) return force;
  return Math.sign(force) * (g > 1 ? a ** g : 1 - (1 - a) ** (1 / g));
}

/**
 * The force curve's exponent as the Settings slider shows it, −50…+50 with 0 linear: + lifts light forces (an exponent
 * below 1), − holds them back. The slider once showed the other sign, and a player at "+50" wanting more weight got
 * lighter light forces; the saved exponent is unchanged, so a saved curve keeps its feel and only its number flips
 */
export function ffbCurveSliderValue(curve: number): number {
  const v = Math.round(-50 * Math.log2(curve));
  return Number.isFinite(v) ? v + 0 : 0;
}

/** The exponent for a slider value (`ffbCurveSliderValue`'s inverse) */
export function ffbCurveFromSlider(value: number): number {
  return 2 ** (-value / 50);
}

/** The inverse of {@link applyFfbCurve}: a curved |force| back to the linear one (for the gain suggestion) */
export function unapplyFfbCurve(force: number, curve: number | undefined): number {
  const g = curve !== undefined && Number.isFinite(curve) && curve > 0 ? curve : 1;
  const a = Math.abs(force);
  if (g === 1 || a === 0 || a >= 1) return force;
  return Math.sign(force) * (g > 1 ? a ** (1 / g) : 1 - (1 - a) ** g);
}

/**
 * Where the soft knee starts at a strength of 150 % and over (`ffbKneeStart`): the share of full force a load keeps as
 * it is before it is eased into the wheel's full torque
 */
export const FFB_KNEE_FLOOR = 0.7;

/**
 * The soft knee's start for a strength (`ffbGain`). Up to 100 % the steering torque (±1 at most) never passes the
 * wheel's full force, so there is no knee (1). Above it the force passes 1 before the biggest loads, and a hard clip
 * there made every load past it the same flat wall (a GT3 at 200 % from about 0.5 g): the knee starts lower as the
 * strength rises, down to `FFB_KNEE_FLOOR` by 150 %, so a bigger load still pulls harder
 */
export function ffbKneeStart(gain: number): number {
  if (!(gain > 1)) return 1;
  return 1 - (1 - FFB_KNEE_FLOOR) * Math.min(1, (gain - 1) / 0.5);
}

/**
 * The soft knee on a force (+ = right): linear up to `ffbKneeStart(gain)`, then eased towards full force (tanh), never
 * past it. Up to 100 % strength the force is returned as it is
 */
export function applyFfbKnee(force: number, gain: number): number {
  const k = ffbKneeStart(gain);
  const a = Math.abs(force);
  if (k >= 1 || a <= k) return force;
  const w = 1 - k;
  return Math.sign(force) * (k + w * Math.tanh((a - k) / w));
}

/** The inverse of {@link applyFfbKnee}: a kneed force back to the one before it (for the meter and its gain suggestion) */
export function unapplyFfbKnee(force: number, gain: number): number {
  const k = ffbKneeStart(gain);
  const a = Math.abs(force);
  if (k >= 1 || a <= k) return force;
  const w = 1 - k;
  return Math.sign(force) * (k + w * Math.atanh(Math.min((a - k) / w, 0.999999)));
}

/**
 * Steering torque → rim force (+ = right): gain, then the force curve, then minimum force, then the soft knee above
 * 100 % strength (`applyFfbKnee`).
 * When `speedKmh` is provided (live driving), minimum force is gated off at standstill (≤ 1 km/h) and ramps in up to
 * 6 km/h (`clamp((speedKmh - 1) * 0.2, 0, 1)`) so a parked direct-drive wheel never jumps or oscillates at rest.
 */
export function shapeFfbForce(
  torque: number,
  wheel: Pick<WheelSettings, "ffbGain" | "ffbMinForce"> & Partial<Pick<WheelSettings, "ffbCurve">>,
  speedKmh?: number
): number {
  const f = applyFfbCurve(torque * wheel.ffbGain, wheel.ffbCurve);
  const a = Math.abs(f);
  const speedGate =
    speedKmh !== undefined && Number.isFinite(speedKmh) ? Math.max(0, Math.min(1, (speedKmh - 1.0) * 0.2)) : 1;
  const minForce = wheel.ffbMinForce * speedGate;
  if (minForce <= 0 || a === 0) return applyFfbKnee(f, wheel.ffbGain);
  const u = Math.min(1, a / MIN_FORCE_EASE);
  return applyFfbKnee(Math.sign(f) * (minForce * u * u * (3 - 2 * u) + (1 - minForce) * a), wheel.ffbGain);
}

/** Soft-lock spring (+ = right) once the rim turns past `lockDeg`, the car's steering lock (> 0): a real rack's end stop */
export function softLockAt(rimDeg: number, lockDeg: number): number {
  const over = Math.abs(rimDeg) - lockDeg / 2;
  return over > 0 ? -Math.sign(rimDeg) * Math.min(1, over / SOFT_LOCK_RAMP_DEG) : 0;
}

/** The gain and minimum force for a car: its own (set from the meter) or the global ones */
export function ffbStrengthFor(
  wheel: Pick<WheelSettings, "ffbGain" | "ffbMinForce" | "ffbPerCar">,
  vehicle: string | undefined
): Pick<WheelSettings, "ffbGain" | "ffbMinForce"> {
  const own = vehicle ? wheel.ffbPerCar?.[vehicle] : undefined;
  return own ? { ffbGain: own.gain, ffbMinForce: own.minForce } : { ffbGain: wheel.ffbGain, ffbMinForce: wheel.ffbMinForce };
}

/** The settings the force is worked out with: the car's own gain and minimum force already put in (`ffbStrengthFor`) */
export type FfbShapeSettings = Pick<
  WheelSettings,
  | "ffbGain"
  | "ffbMinForce"
  | "ffbCurve"
  | "ffbFilterS"
  | "ffbInvert"
  | "ffbCollisionGuard"
  | "ffbDownforceComp"
  | "ffbDamping"
  | "ffbKerb"
  | "ffbAbs"
  | "ffbSlip"
  | "ffbShift"
>;

/** The keys of {@link FfbShapeSettings}, for copying them out of the player's settings as plain data */
export const FFB_SHAPE_KEYS = [
  "ffbGain",
  "ffbMinForce",
  "ffbCurve",
  "ffbFilterS",
  "ffbInvert",
  "ffbCollisionGuard",
  "ffbDownforceComp",
  "ffbDamping",
  "ffbKerb",
  "ffbAbs",
  "ffbSlip",
  "ffbShift",
] as const satisfies readonly (keyof FfbShapeSettings)[];

/** One driving frame (or the worker's step) to work the force out for */
export interface FfbShapeInput {
  telemetry: CarTelemetry;
  wheel: FfbShapeSettings;
  /** Time since the last one (s): 0 for the first */
  dtS: number;
  /** The rim's angle (deg, + = right) as the page read it; null with no steering axis bound */
  rimDeg: number | null;
  /** The car's steering lock at the rim (deg, > 0: `carWheelLockDeg`) */
  carLockDeg: number;
  /** The wheel damps itself (a WebHID wheel's own damper): the damper worked out here keeps 30 % */
  hwDamper: boolean;
  vehicle?: string;
}

export interface FfbShaped {
  /** The rim force (+ = right, |v| > 1 clipped by the wheel's output), inverted when the player asked */
  force: number;
  /** The physics' part of it, before the soft lock, the damper and the invert (what the meter keeps) */
  shaped: number;
  /** The 500 Hz samples as the wheel plays them (rounded to 1e-4), when the physics gave any */
  subframes: number[] | undefined;
  /** Vibration levels 0..1 and the kerb buzz's rate (Hz) */
  kerb: number;
  kerbHz: number;
  abs: number;
  rough: number;
  slide: number;
  shift: number;
  /** Downforce compensation multiplier on the physics torque (1 = none) */
  downforceMult: number;
  /** Collision protection strength on the force (0 = off, 1 = full) */
  collisionGuard: number;
  /** 0..1 with the car's speed: the share of the speed-scaled (gyroscopic) damper */
  gyroFactor: number;
}

/**
 * The force feedback's own state between frames: the downforce compensator, the collision guard, the shift cue, the
 * filter and the rim's last angle. {@link reset} out of the car, so the next driving frame starts over
 */
export class FfbShaper {
  /** Takes the front aero load back out of the physics torque (`ffbDownforceComp`) */
  readonly downforceComp = new DownforceCompensator();
  /** Slew-limits the force through a collision (`ffbCollisionGuard`) */
  readonly collisionGuard = new CollisionGuard();
  /** Shift warning from the revs against the car's shift lights (`ffbShift`) */
  private readonly shiftCue = new ShiftCue();
  private readonly slipSample = createAxleSlipSample();
  /** Sim time of the last barrier impact seen; undefined until the first frame after a reset */
  private lastWallImpactAtMs: number | null | undefined = undefined;
  private lastRimDeg: number | null = null;
  private filtered = 0;

  shape(input: FfbShapeInput): FfbShaped {
    const { telemetry, wheel, dtS, rimDeg, carLockDeg, hwDamper, vehicle } = input;
    // The physics torque only: the soft lock, damper and vibrations keep their strength
    const downforceMult = this.downforceComp.step(telemetry.wheelLoadsN, telemetry.frontDownforceN, dtS, wheel.ffbDownforceComp);
    const baseTorque = Number.isFinite(telemetry.ffbTorqueNorm) ? (telemetry.ffbTorqueNorm as number) : 0;
    const torque = baseTorque * downforceMult;
    const speedKmh = Number.isFinite(telemetry.speedKmh) ? telemetry.speedKmh : 0;
    // Collision protection: a barrier touch, a new barrier impact or a crash arms it; airborne after the hit (a wheel
    // unloaded while still moving) keeps it on until the car lands
    const guard = wheel.ffbCollisionGuard ? this.collisionGuard : null;
    const wallImpactAtMs = telemetry.f12026?.wallImpact?.atMs ?? null;
    const newWallImpact =
      this.lastWallImpactAtMs !== undefined && wallImpactAtMs !== null && wallImpactAtMs !== this.lastWallImpactAtMs;
    this.lastWallImpactAtMs = wallImpactAtMs;
    const crash = Math.hypot(finiteOr0(telemetry.lateralG), finiteOr0(telemetry.longitudinalG)) > CRASH_G;
    if (!guard) {
      this.collisionGuard.reset();
    } else if (crash || telemetry.f12026?.wallContact === true || newWallImpact) {
      guard.trigger();
    } else if (speedKmh > 12 && telemetry.wheelLoadsN?.some((n) => Number.isFinite(n) && n < COLLISION_AIRBORNE_N)) {
      guard.sustain();
    }
    const gyroFactor = Math.max(0, Math.min(1, (speedKmh - 10) / 180));
    const softLock = rimDeg !== null ? softLockAt(rimDeg, carLockDeg) : 0;
    // Damper: static wheel damper + speed-scaled gyroscopic self-aligning damper + cushioned soft-lock stop damper
    let damping = 0;
    if (rimDeg !== null && this.lastRimDeg !== null && dtS > 0) {
      const rimSpeed = (rimDeg - this.lastRimDeg) / dtS;
      const rawBaseDamp =
        wheel.ffbDamping > 0
          ? wheel.ffbDamping * DAMPING_MAX_FORCE + 0.12 * gyroFactor * Math.min(1, wheel.ffbDamping * 1.5)
          : 0;
      // With the wheel's own damper on, the damper worked out here from the frame-rate rim angle keeps 30 %
      const baseDamp = hwDamper ? rawBaseDamp * 0.3 : rawBaseDamp;
      // Inside the soft-lock zone, damp motion pushing deeper into the stop so the rim never bounces off lock
      const inSoftLock = Math.abs(rimDeg) > carLockDeg / 2 && rimSpeed * rimDeg > 0;
      const lockDamp = inSoftLock ? 0.45 : 0;
      damping = -(baseDamp + lockDamp) * Math.max(-1, Math.min(1, rimSpeed / DAMPING_FULL_DEG_S));
    }
    this.lastRimDeg = rimDeg;
    // Optional smoothing of the physics torque (the soft lock and damper stay immediate). It has to run over the
    // 500 Hz subframes too, since those (not `force`) are what the wheel plays whenever the physics supplies them
    const filterS = wheel.ffbFilterS > 0 && dtS > 0 ? wheel.ffbFilterS : 0;
    const smooth = (x: number, h: number): number => {
      if (filterS > 0) this.filtered += (x - this.filtered) * (1 - Math.exp(-h / filterS));
      else this.filtered = x;
      return this.filtered;
    };
    // Collision protection runs on the same samples, after the filter: it limits what the wheel actually plays
    const protect = (x: number, h: number): number => (guard ? guard.step(x, h) : x);
    const rawSub = telemetry.ffbSubframeSamples;
    let shaped: number;
    let subframes: number[] | undefined;
    if (rawSub && rawSub.length > 0) {
      const h = dtS / rawSub.length;
      let last = 0;
      subframes = rawSub.map((sample) => {
        const sampleTorque = (Number.isFinite(sample) ? sample : 0) * downforceMult;
        last = protect(smooth(shapeFfbForce(sampleTorque, wheel, telemetry.speedKmh), h), h);
        let sf = last + softLock + damping;
        if (wheel.ffbInvert) sf = -sf;
        return Math.round(sf * 1e4) / 1e4;
      });
      // The held value once the subframes run out: the (filtered, protected) end of this frame
      shaped = last;
    } else {
      shaped = protect(smooth(shapeFfbForce(torque, wheel, telemetry.speedKmh), dtS), dtS);
    }
    const collisionGuard = guard ? guard.blend : 0;
    let force = shaped + softLock + damping;
    if (wheel.ffbInvert) force = -force;

    let kerb = 0;
    let kerbHz = KERB_BUZZ_HZ;
    let abs = 0;
    let rough = 0;
    let slide = 0;
    let shift = 0;
    const fronts = telemetry.wheelSurfaces;
    const frontHits = telemetry.wheelKerbHit;
    if (frontHits) {
      // From the physics: as hard as the kerb hits the front tyres (none over a flat one), at the rate it does
      // (`kerb-hits.ts`); the rack's own kick at the scrub radius comes with the physics torque
      if (speedKmh > 15) kerb = wheel.ffbKerb * Math.max(frontHits[0], frontHits[1]);
      const hitHz = telemetry.kerbHitHz ? Math.max(telemetry.kerbHitHz[0], telemetry.kerbHitHz[1]) : 0;
      if (hitHz > 0) kerbHz = Math.min(KERB_MAX_HZ, Math.max(KERB_MIN_HZ, hitHz));
    } else if (speedKmh > 15 && fronts && (fronts[0] === "kerb" || fronts[1] === "kerb")) {
      kerb = wheel.ffbKerb;
    }
    if (speedKmh > 5 && telemetry.f12026?.absActive) abs = wheel.ffbAbs;
    // Off the track the grass shakes the rim, as the surface effects level sets for the kerbs
    if (speedKmh > 10 && fronts && (fronts[0] === "grass" || fronts[1] === "grass")) {
      rough = Math.min(1, (speedKmh - 10) / 80) * wheel.ffbKerb;
    }
    // Slide and wheelspin, measured against the tyres' own peak slip (normalised combined slip, 1 = the peak)
    const slip = axleSlipFromTelemetry(telemetry, this.slipSample);
    const throttle = Number.isFinite(telemetry.throttle) ? telemetry.throttle : 0;
    if (speedKmh > 15 && wheel.ffbSlip > 0) {
      slide = slipCue(slip.frontNdSlip, slip.rearNdSlip, throttle, telemetry.f12026?.tcActive === true) * wheel.ffbSlip;
    }
    // Shift warning at the rpm the dash calls SHIFT (all rev lights lit)
    if (wheel.ffbShift > 0 && speedKmh > 5) {
      const shiftRpm = revRangeFor(telemetry.f12026?.carId ?? vehicle)[1];
      if (this.shiftCue.step(telemetry.rpm, telemetry.gear, throttle, slip.rearNdSlip, shiftRpm, dtS)) shift = wheel.ffbShift;
    } else {
      this.shiftCue.reset();
    }
    return { force, shaped, subframes, kerb, kerbHz, abs, rough, slide, shift, downforceMult, collisionGuard, gyroFactor };
  }

  /** Forgets the driving state: the next frame starts over (no rim speed against an old angle, no filter or guard carried over) */
  reset(): void {
    this.downforceComp.reset();
    this.collisionGuard.reset();
    this.lastWallImpactAtMs = undefined;
    this.shiftCue.reset();
    this.lastRimDeg = null;
    this.filtered = 0;
  }
}

/** The bridge's force packet for a frame's shaped force (`scripts/ffb-bridge`: `{ t: "f", f, k, a, s? }`) */
export function bridgeForcePacket(force: number, kerb: number, abs: number, subframes: number[] | undefined): object {
  return subframes && subframes.length > 0
    ? { t: "f", f: Math.round(force * 1e4) / 1e4, k: kerb, a: abs, s: subframes }
    : { t: "f", f: Math.round(force * 1e4) / 1e4, k: kerb, a: abs };
}
