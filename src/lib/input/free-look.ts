/**
 * Looking around from the onboard views with a controller's right stick: where the head should turn for a stick
 * deflection, and whether the stick is free to do it. The camera (render/head-motion.ts) eases the head there and
 * back. Nothing here touches the car: the stick only moves the view.
 *
 * The stick is read as one 2D deflection with a round dead zone, so every direction turns the head (no snapping to
 * the four axes), and the deflection sets the angle: full left looks over the left shoulder, letting go comes back.
 */
import { PAD_PEDALS, type PadPedalSources } from "./bindings";
import { isLikelyWheel, type ButtonBinding, type PadLike, type WheelSettings } from "./device-input";
import { shapeStick } from "./stick-shape";

/** Standard-mapping axes of the right stick: x (+ right), y (+ down) */
export const RIGHT_STICK_X_AXIS = 2;
export const RIGHT_STICK_Y_AXIS = 3;
const onRightStick = (axis: number) => axis === RIGHT_STICK_X_AXIS || axis === RIGHT_STICK_Y_AXIS;

const DEG = Math.PI / 180;

/**
 * The stick's response. A round dead zone big enough for a worn stick's drift (a resting stick must not turn the head),
 * full deflection a little before the stop, and a 1.8 power curve so small movements stay small (a common pad free-look
 * curve). At range 1, full left / right turns the head 110°, full up 30°, full down 40°
 */
export const FREE_LOOK_STICK = {
  deadzone: 0.12,
  outer: 0.03,
  exponent: 1.8,
  yawDeg: 110,
  upDeg: 30,
  downDeg: 40,
} as const;

/** The player's look range (a multiple of the angles above) */
export const FREE_LOOK_RANGE_MIN = 0.5;
export const FREE_LOOK_RANGE_MAX = 1.5;
/** No range turns the head further than this: over the shoulder, not through the headrest */
export const FREE_LOOK_LIMITS_DEG = { yaw: 150, up: 50, down: 55 } as const;

export interface FreeLookTuning {
  /** Multiple of the stick's angles (0.5..1.5) */
  range: number;
  /** Stick up looks down */
  invertY: boolean;
}

/** Where the head turns to, in the car's frame: yaw + = left (about the car's up), pitch + = up */
export interface LookAngles {
  yawRad: number;
  pitchRad: number;
}

/**
 * The head's target for a right-stick deflection (`x` + right, `y` + down, as the Gamepad API reports them), written
 * into `out` and returned. Centred and inside the dead zone it is exactly 0.
 */
export function stickToLook(x: number, y: number, tuning: FreeLookTuning, out: LookAngles): LookAngles {
  out.yawRad = 0;
  out.pitchRad = 0;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return out;
  const m = Math.hypot(x, y);
  const s = FREE_LOOK_STICK;
  // One curve on the deflection's length, the direction kept: a diagonal turns and tilts the head together
  const shaped = shapeStick(m, s.deadzone, s.outer, s.exponent);
  if (!(shaped > 0)) return out;
  const range = Math.min(FREE_LOOK_RANGE_MAX, Math.max(FREE_LOOK_RANGE_MIN, Number.isFinite(tuning.range) ? tuning.range : 1));
  const ux = (x / m) * shaped;
  // + = stick up
  const uy = (-y / m) * shaped * (tuning.invertY ? -1 : 1);
  const L = FREE_LOOK_LIMITS_DEG;
  // (A stick straight along one axis gives exactly 0 on the other, not −0)
  out.yawRad = ux === 0 ? 0 : -Math.min(L.yaw, s.yawDeg * range) * DEG * ux;
  out.pitchRad = uy === 0 ? 0 : (uy > 0 ? Math.min(L.up, s.upDeg * range) : Math.min(L.down, s.downDeg * range)) * DEG * uy;
  return out;
}

/** A wheel binding that reads this pad's right stick (a pedal or the steering calibrated onto it, a hat on its axes) */
function wheelOnRightStick(wheel: Pick<WheelSettings, "steer" | "throttle" | "brake" | "clutch" | "handbrake" | "buttons">, padId: string): boolean {
  for (const b of [wheel.steer, wheel.throttle, wheel.brake, wheel.clutch, wheel.handbrake]) {
    if (b && b.padId === padId && onRightStick(b.axis)) return true;
  }
  for (const b of Object.values(wheel.buttons) as (ButtonBinding | null)[]) {
    if (b?.hat && b.padId === padId && (onRightStick(b.hat.axis) || (b.hat.split && onRightStick(b.hat.axis + 1)))) return true;
  }
  return false;
}

/**
 * Whether the right stick already has a job, so looking around stays off: a pedal on it (the right-stick pedals, a
 * clutch on half of it), or a wheel binding that reads this pad's right-stick axes. The stick's click (R3) is a
 * button, not the stick: a button bound there leaves the stick free, as GT7 has nitro on R3 and the view on the stick.
 */
export function rightStickBusy(
  pedalSources: PadPedalSources,
  wheel?: Pick<WheelSettings, "steer" | "throttle" | "brake" | "clutch" | "handbrake" | "buttons">,
  padId?: string
): boolean {
  for (const p of PAD_PEDALS) {
    const src = pedalSources[p];
    if (src?.kind === "axis" && onRightStick(src.axis)) return true;
  }
  return wheel !== undefined && padId !== undefined && wheelOnRightStick(wheel, padId);
}

/**
 * The controller that can look around (and fly the free camera): a standard-mapping pad that is not a wheel, unless
 * the player drives with a wheel
 */
export function lookPad<P extends PadLike>(pads: readonly P[], device: "keyboard" | "controller" | "wheel"): P | undefined {
  if (device === "wheel") return undefined;
  // A plain loop: this runs every frame
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    if (p.mapping === "standard" && !isLikelyWheel(p)) return p;
  }
  return undefined;
}
