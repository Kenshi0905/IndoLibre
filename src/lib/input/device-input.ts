/**
 * Controller and sim-wheel input: reads every connected Gamepad API device through the player's
 * bindings and calibration. Wheel, pedals and a button box may be separate USB devices, so each
 * binding names its device by `Gamepad.id`.
 *
 * Without a wheel calibration the behaviour matches the original input code: a standard-mapping
 * controller sends its stick through the physics' steering assist (each pedal from its own source: a
 * trigger, or half a stick axis), any other device steers the rack from axis 0 with buttons 7 / 6 as
 * throttle / brake.
 */
import { text as t } from "@/lib/text";
import {
  DEFAULT_PAD_PEDAL_SOURCES,
  PAD_ACTIONS,
  PAD_BRAKE_BUTTON,
  PAD_PEDALS,
  PAD_THROTTLE_BUTTON,
  WHEEL_FALLBACK_BUTTONS,
  type PadAction,
  type PadButtonBindings,
  type PadPedal,
  type PadPedalSource,
  type PadPedalSources,
  type PadSteerStick,
} from "./bindings";
import { shapeStick } from "./stick-shape";
import {
  isThrustmasterBridgeOnly,
  isThrustmasterWheel,
  logitechClassicModel,
} from "./wheel-support";
import { knownDevice, type KnownDevice, type PedalLayout } from "./wheel-devices";
import { isDualSensePadId } from "./dualsense-protocol";
import { isDualShock4PadId } from "./dualshock4-protocol";
import { isGyroPadId } from "./gyro-source";
import { dualShock4Hid } from "./webhid-dualshock4";
import { dualSenseHid } from "./webhid-dualsense";
import { gamepadEvents } from "./gamepad-events";
import {
  browserLaysOutPads,
  browserSplitsHats,
  connectedPads,
  decodeHatCardinal,
  decodeHatDirections,
  hasHatSwitch,
  hatAxesOf,
  isHatRestValue,
  isLogitechHidppPad,
  NOT_A_WHEEL_BASE,
  padHatDirections,
  padUsbIds,
  registerPadSourceEnricher,
  registerWheelIdPredicate,
  resetObservedHatAxesForTests,
  setSplitHatsForTests,
  splitHatAxisOf,
  splitHatDirections,
  WHEEL_ID,
  withBrowserLayout,
  type HatDirection,
  type PadLike,
} from "./menu-gamepad";

export {
  browserLaysOutPads,
  browserSplitsHats,
  connectedPads,
  decodeHatCardinal,
  decodeHatDirections,
  hasHatSwitch,
  hatAxesOf,
  isHatRestValue,
  isLogitechHidppPad,
  padHatDirections,
  padUsbIds,
  resetObservedHatAxesForTests,
  setSplitHatsForTests,
  splitHatAxisOf,
  withBrowserLayout,
  type HatDirection,
  type PadLike,
};

export type InputDevice = "keyboard" | "controller" | "wheel";
export type WheelType = "direct_drive" | "belt_gear";

export interface AxisBinding {
  padId: string;
  axis: number;
  /** Raw value with the wheel centred */
  center: number;
  /** True when turning left raises the raw value (steering must be + = right) */
  invert: boolean;
}

export interface PedalBinding {
  padId: string;
  axis: number;
  /** Raw value released / fully pressed (full < idle for inverted pedals) */
  idle: number;
  full: number;
}

export const HAT_DIRECTIONS: readonly HatDirection[] = ["up", "down", "left", "right"];
export const HAT_ARROW: Readonly<Record<HatDirection, string>> = { up: "↑", down: "↓", left: "←", right: "→" };

export interface HatBinding {
  axis: number;
  dir: HatDirection;
  /**
   * A hat the browser reads as two axes (Chrome and Firefox on Linux and ChromeOS): `axis` is its X, the next axis its
   * Y, each −1, 0 or +1. Unset: one axis, as Chrome on Windows and macOS reads it
   */
  split?: boolean;
}

/**
 * A button made of an axis position (button boxes and rims, #11): a D-pad or joystick reported as axes (−1 / 0 / +1), or a
 * hat switch whose positions don't sit on the 8-way grid (a 4-way hat, one in degrees, one whose centre is inside the
 * range). Down while the axis reads `value` ({@link axisPressDown}); `rest` is where it sat before the press.
 */
export interface AxisPressBinding {
  axis: number;
  value: number;
  rest: number;
}

export interface ButtonBinding {
  padId: string;
  button: number;
  /** Optional 8-way POV hat-switch binding (e.g. Logitech G920 / G29 D-pad on Chrome): reads `pad.axes[hat.axis]` */
  hat?: HatBinding;
  /** Optional axis position binding (button < 0): reads `pad.axes[axisPress.axis]` */
  axisPress?: AxisPressBinding;
}

/**
 * The highest button index a binding keeps, one past it: Chromium's cap on `Gamepad.buttons` (`kButtonsLengthCap`).
 * A rim or button box with more buttons than that never shows the rest to a page.
 */
export const MAX_PAD_BUTTONS = 128;

/** An axis must move this far from where it rested to count as a press while binding (a hat's step is 0.25 or more) */
export const AXIS_PRESS_MIN_MOVE = 0.2;
/** How far from its bound position an axis may read and still be down */
const AXIS_PRESS_TOLERANCE = 0.1;

/**
 * True while `v` is at the bound axis position. An axis resting at its centre and bound at its end (a joystick, an axis
 * D-pad) is down past half way, as a stick direction; any other position (a hat's) must be read within a step's third.
 */
export function axisPressDown(v: number | undefined, b: AxisPressBinding): boolean {
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  if (Math.abs(b.rest) < 0.1 && Math.abs(b.value) > 0.9) return Math.sign(b.value) * v > 0.5;
  return Math.abs(v - b.value) <= Math.min(AXIS_PRESS_TOLERANCE, Math.abs(b.value - b.rest) * 0.3);
}

export interface WheelSettings {
  type: WheelType;
  /** Rotation the wheel's driver is set to (degrees lock to lock) */
  rotationDeg: number;
  steer: AxisBinding | null;
  throttle: PedalBinding | null;
  brake: PedalBinding | null;
  /**
   * A clutch pedal, when the wheel's pedal set has one and the player calibrated it, or pressed it on a documented axis
   * (DocumentedPedalBinder); 1 = pressed, the clutch open
   */
  clutch: PedalBinding | null;
  /**
   * An analogue handbrake (a USB handbrake, or any lever or pedal on an axis) the player calibrated; 1 = pulled. Read with
   * any input device, and left out of the unplugged-wheel pause: a handbrake that goes missing reads let go
   */
  handbrake: PedalBinding | null;
  /** Brake response curve: 1 linear, > 1 finer control at light pressure */
  brakeGamma: number;
  /** Steering dead zone around centre (fraction of half the rotation) */
  steerDeadzone: number;
  /** Steering low-pass time constant (s); 0 = raw */
  steerSmoothingS: number;
  /** Force feedback through the local DirectInput bridge (`npm run ffb`); off until the player turns it on */
  ffbEnabled: boolean;
  /** FFB strength 0..2 (1 = the physics' steering torque at full scale) */
  ffbGain: number;
  /** Minimum force 0..0.2: lifts small torques over a belt / gear wheel's static friction */
  ffbMinForce: number;
  /**
   * Force curve exponent 0.5..2 on the physics torque (see applyFfbCurve in wheel-ffb.ts): 1 linear, below 1 lifts
   * light forces, above 1 keeps them light for more detail in the big loads
   */
  ffbCurve: number;
  /** Kerb vibration 0..1 */
  ffbKerb: number;
  /** ABS vibration 0..1 */
  ffbAbs: number;
  /** Tyre slide / wheelspin vibration 0..1, from just before the tyres' peak slip (WebHID wheels) */
  ffbSlip: number;
  /** Shift-warning vibration 0..1 as the revs reach the shift lights (WebHID wheels); 0 = off */
  ffbShift: number;
  /** Reverse the force (for a wheel whose driver pushes the other way) */
  ffbInvert: boolean;
  /** Rim damping 0..1: resists fast rim movement (calms a direct-drive base, adds weight to a belt wheel) */
  ffbDamping: number;
  /** Force low-pass time constant (s, 0..0.05); 0 = unfiltered */
  ffbFilterS: number;
  /** Friction 0..1 the wheel runs itself (HID PID bases that offer it, over WebHID); 0 = off, and not set up */
  ffbFriction: number;
  /** Inertia 0..1 the wheel runs itself (HID PID bases that offer it, over WebHID); 0 = off, and not set up */
  ffbInertia: number;
  /**
   * Downforce compensation 0..1: the exponent k of (static front load / current front load)^k on the physics torque,
   * so the aero load at speed does not make the rim heavier. 0 = off, 1 = the full aero share taken out
   */
  ffbDownforceComp: number;
  /** Collision protection: slew-limits the force through a hit so its spike never reaches the rim */
  ffbCollisionGuard: boolean;
  /** Strength per car (gain, minimum force) set from the FFB panel; a car without one uses ffbGain / ffbMinForce */
  ffbPerCar: Partial<Record<string, { gain: number; minForce: number }>>;
  /**
   * Steering-wheel lock to lock (deg) per vehicle model, for a quicker rack than the real car's: full lock comes this
   * far round the rim. A car without one steers 1:1 with its real lock (`CAR_WHEEL_LOCKS_DEG`)
   */
  steerLockPerCar: Partial<Record<string, number>>;
  /**
   * Experimental: force feedback straight from the browser over WebHID, no bridge. Drives HID PID bases, and the
   * Logitech G25 / G27 / G29 / Driving Force GT / G923 for PlayStation (PC mode) with the classic Logitech commands
   * (webhid-ffb.ts). Other Logitech wheels start on the bridge (see autoConfigureWheel), since WebHID cannot drive them
   */
  hidFfb: boolean;
  /** Rev lights on the rim (Logitech G27 / G29 / G923 for PlayStation over WebHID force feedback), from the car's shift-light range */
  revLeds: boolean;
  /** Stream telemetry over UDP through the bridge (SimHub, bass shakers, dashboards) */
  telemetryOut: boolean;
  /** UDP port the bridge sends telemetry to on this PC */
  telemetryPort: number;
  buttons: Record<PadAction, ButtonBinding | null>;
}

/** Default steering-wheel rotation of Formula cars, lock to lock (1:1 soft lock) */
export const CAR_WHEEL_LOCK_DEG = 360;

/**
 * Per-car real steering-wheel rotation lock-to-lock (degrees): 360° for Formula cars, 540° for the GT3 (270° each way),
 * 1080° for the Liana (540° each way), 480° for the 496R (240° each way), the classic cars and the Scirocco their own
 */
export const CAR_WHEEL_LOCKS_DEG: Readonly<Record<string, number>> = {
  lc26: 360,
  lc25: 360,
  "f12026-car": 360,
  // 12.6 : 1 to its 21.4° at the road wheels, as the simulation's rack (AmgGt3Config.ts)
  "amg-gt3": 540,
  // 283° each way [spec car.ini STEER_LOCK]
  "bmw-m6-gt3": 566,
  // 450° each way [spec car.ini STEER_LOCK]
  "mx5-gt4": 900,
  // 240° of rim lock each way [spec car.ini STEER_LOCK]
  "aston-vantage-gte": 480,
  // 240° each way [spec car.ini STEER_LOCK]
  "porsche-911-rsr": 480,
  // 240° each way [spec car.ini STEER_LOCK]
  "ferrari-488-gte": 480,
  // 320° each way [spec car.ini STEER_LOCK]
  "nissan-gtr-gt1": 640,
  liana: 1080,
  "mtr-496r": 480,
  // 270° each way [spec car.ini STEER_LOCK]
  "zonda-c12r": 540,
  // 180° each way [spec car.ini STEER_LOCK]
  "ligier-jsp4": 360,
  // 180° each way [spec car.ini STEER_LOCK]
  "audi-r8-hit": 360,
  // 180° each way [spec car.ini STEER_LOCK]
  "oreca-07": 360,
  // 180° each way [spec car.ini STEER_LOCK]
  "vanwall-680": 360,
  // 195° each way (390° lock-to-lock, prototype-authentic 360-420° range matching 10.5:1 rack × 18.5° road wheel)
  "lc-lmdh": 390,
  // Twice each car's STEER_LOCK [spec car.ini]
  "nissan-r33-jgtc": 500,
  "nissan-r32-jtcc": 720,
  "bmw-m1-procar": 720,
  "vw-scirocco-gtx": 900,
  "chaparral-2d": 720,
  "chaparral-2d-67": 720,
  "porsche-934-rsr": 1080,
  // 230° each way [spec car.ini STEER_LOCK]
  "copa-montana": 460,
  // 225° of rim lock each way [spec car.ini STEER_LOCK]
  "f1-2007": 450,
  // 100° of rim lock each way [spec car.ini STEER_LOCK]
  cat04: 200,
  // 70° of rim lock each way on a kart's direct steering [spec car.ini STEER_LOCK]
  ka100: 140,
};

/** Range of a player-set steering lock (deg, lock to lock): never slower than the real car's */
export const STEER_LOCK_MIN_DEG = 180;

/**
 * Steering-wheel lock-to-lock rotation (degrees) for a vehicle model: the player's own lock for it when set (and
 * quicker than the real car's), else the real car's
 */
export function carWheelLockDeg(vehicle?: string, playerLocks?: WheelSettings["steerLockPerCar"]): number {
  const real = (vehicle && CAR_WHEEL_LOCKS_DEG[vehicle]) || CAR_WHEEL_LOCK_DEG;
  const own = vehicle ? playerLocks?.[vehicle] : undefined;
  return typeof own === "number" && Number.isFinite(own) && own >= STEER_LOCK_MIN_DEG && own < real ? own : real;
}

/** The rotation choices: the common wheel driver settings (any other is a custom one, to the degree) */
export const WHEEL_ROTATION_PRESETS = [360, 540, 720, 900, 1080] as const;

/** Direct-drive bases are precise and noise-free; belt / gear wheels get a small dead zone and filter */
export const WHEEL_TYPE_DEFAULTS: Record<WheelType, Pick<WheelSettings, "steerDeadzone" | "steerSmoothingS" | "rotationDeg">> = {
  direct_drive: { steerDeadzone: 0, steerSmoothingS: 0, rotationDeg: 1080 },
  belt_gear: { steerDeadzone: 0.01, steerSmoothingS: 0.025, rotationDeg: 900 },
};

/**
 * The minimum force a wheel type starts on. A belt or gear base's own friction eats the smallest torques, so the rim
 * goes dead around the centre: it starts at 5 %. A direct drive base plays them as they are. A minimum force the
 * player set (anything but the current type's own) stays when the type changes (`wheelTypeMinForce`)
 */
export const WHEEL_TYPE_MIN_FORCE: Record<WheelType, number> = { direct_drive: 0, belt_gear: 0.05 };

/** The minimum force for a wheel set to `type`: the type's own, unless the player set one of their own */
export function wheelTypeMinForce(current: Pick<WheelSettings, "type" | "ffbMinForce">, type: WheelType): number {
  const own = Math.abs(current.ffbMinForce - WHEEL_TYPE_MIN_FORCE[current.type]) > 1e-9;
  return own ? current.ffbMinForce : WHEEL_TYPE_MIN_FORCE[type];
}

export const emptyWheelButtons = (): Record<PadAction, ButtonBinding | null> =>
  Object.fromEntries(PAD_ACTIONS.map((a) => [a.id, null])) as Record<PadAction, ButtonBinding | null>;

/** True when two wheel button bindings refer to the same physical button or hat-switch direction on the same device */
export function sameButtonBinding(a: ButtonBinding | null | undefined, b: ButtonBinding | null | undefined): boolean {
  if (!a || !b || a.padId !== b.padId) return false;
  if (a.hat || b.hat) {
    return Boolean(a.hat && b.hat && a.hat.axis === b.hat.axis && a.hat.dir === b.hat.dir && !a.hat.split === !b.hat.split);
  }
  if (a.axisPress || b.axisPress) {
    return Boolean(a.axisPress && b.axisPress && a.axisPress.axis === b.axisPress.axis && Math.abs(a.axisPress.value - b.axisPress.value) < 0.05);
  }
  return a.button === b.button;
}

/** Binds a wheel button (or POV hat direction); any other action already using that input is unbound so inputs never collide */
export function rebindWheelButton(
  buttons: Record<PadAction, ButtonBinding | null>,
  action: PadAction,
  binding: ButtonBinding,
): Record<PadAction, ButtonBinding | null> {
  const next = { ...buttons };
  for (const k of Object.keys(next) as PadAction[]) {
    if (sameButtonBinding(next[k], binding)) next[k] = null;
  }
  next[action] = binding;
  return next;
}

/** Removes the wheel button bound to `action` */
export function clearWheelButton(
  buttons: Record<PadAction, ButtonBinding | null>,
  action: PadAction,
): Record<PadAction, ButtonBinding | null> {
  return buttons[action] === null ? buttons : { ...buttons, [action]: null };
}

/**
 * Default UDP port of telemetry out. Not 20777: that is the F1 games' binary telemetry port, and tools listening there
 * (SimHub's F1 plugin, dashboards) would try to parse our JSON as F1 packets.
 */
export const DEFAULT_TELEMETRY_PORT = 20790;
/** Telemetry-out ports another sim's tools listen on, with what they expect there */
export const CLAIMED_TELEMETRY_PORTS: Readonly<Record<number, string>> = { 20777: "the F1 games' telemetry" };

export const DEFAULT_WHEEL_SETTINGS: WheelSettings = {
  type: "direct_drive",
  ...WHEEL_TYPE_DEFAULTS.direct_drive,
  steer: null,
  throttle: null,
  brake: null,
  clutch: null,
  handbrake: null,
  // Pedal^2.4, the brake curve of Assetto Corsa's stock wheel profile: 45 % of the braking at 72 % of the travel, so the
  // lock-up point sits deep in the pedal (load-cell pedals, which measure force, may want 1.0)
  brakeGamma: 2.4,
  ffbEnabled: false,
  ffbGain: 1,
  ffbMinForce: 0,
  ffbCurve: 1,
  ffbKerb: 0.35,
  ffbAbs: 0.2,
  ffbSlip: 1,
  ffbShift: 0,
  ffbInvert: false,
  ffbDamping: 0.1,
  ffbFilterS: 0,
  ffbFriction: 0,
  ffbInertia: 0,
  ffbDownforceComp: 0,
  ffbCollisionGuard: true,
  ffbPerCar: {},
  steerLockPerCar: {},
  hidFfb: true,
  revLeds: true,
  telemetryOut: false,
  telemetryPort: DEFAULT_TELEMETRY_PORT,
  buttons: emptyWheelButtons(),
};

/** Stick feel presets for the controller steering assist */
export type PadSensitivity = "smooth" | "default" | "sharp";
export const PAD_SENSITIVITY: Record<PadSensitivity, { steeringRate: number; deadzone: number; label: string; detail: string }> = {
  smooth: { steeringRate: 0.35, deadzone: 0.07, get label() { return t("game.padFeel.smooth"); }, get detail() { return t("game.padFeel.smoothDetail"); } },
  default: { steeringRate: 0.5, deadzone: 0.05, get label() { return t("game.padFeel.default"); }, get detail() { return t("game.padFeel.defaultDetail"); } },
  sharp: { steeringRate: 0.75, deadzone: 0.04, get label() { return t("game.padFeel.sharp"); }, get detail() { return t("game.padFeel.sharpDetail"); } },
};

/** A controller's pedals: each one's source (a trigger, or half a stick axis), and the dead zone of the stick ones */
export interface PadPedalTuning {
  pedalSources: PadPedalSources;
  /** Stick travel ignored around centre for a pedal on a stick axis (0..0.3), so a resting stick is no throttle */
  stickPedalDeadzone: number;
  /** The stick that steers a standard-mapping controller (#342); absent: the left */
  steerStick?: PadSteerStick;
}

/** A pedal on a stick: travel past 1 − this reads as a full pedal, so a push a little off straight up still reaches 100 % */
export const STICK_PEDAL_OUTER = 0.05;

/** What the simulator needs from the device layer */
export interface DeviceInputSettings {
  wheel: WheelSettings;
  padButtons: PadButtonBindings;
  /** The controller's pedals; without it the triggers */
  padTuning?: PadPedalTuning;
}

export interface DeviceFrame {
  throttle: number;
  brake: number;
  /** Clutch pedal 0..1 (1 = pressed, the clutch open); 0 when the device has none */
  clutch: number;
  /** True when a calibrated wheel clutch pedal is bound AND its Gamepad device is currently connected */
  wheelClutchConnected?: boolean;
  /** Handbrake 0..1 (1 = pulled): its calibrated axis, or 1 with its controller or wheel button held; 0 when nothing is bound */
  handbrake: number;
  /**
   * Steering straight to the rack, −1..1, + = right: a wheel's, or the phone's tilt while a controller drives with
   * Phone tilt on (padSteer is then unset: the stick doesn't steer)
   */
  analogSteer?: number;
  /** Raw controller stick for the physics' steering assist */
  padSteer?: number;
  /** Gyro steering of the DualSense that steers (−1..1, + = right), added to the shaped stick; unset without it */
  gyroSteer?: number;
  boostHeld: boolean;
  /** Button actions pressed this frame (rising edges) */
  pressed: Set<PadAction>;
  /** Button actions held down this frame (a held camera button opens the seat panel) */
  held?: ReadonlySet<PadAction>;
  source: "wheel" | "controller" | "legacy" | null;
  /**
   * The bound steering wheel, or a separate pedal set bound to it, was there last frame and is gone now (unplugged,
   * asleep): pause, don't hand over
   */
  wheelLost?: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Attach gamepad raw input events and WebHID Bluetooth DualSense / DualShock 4 stand-ins to the shared
// menu-gamepad poller once /play loads device-input.ts.
registerPadSourceEnricher((polled) => {
  // A DualSense or DualShock 4 on Bluetooth that a WebHID driver opened sends its full report, which the Gamepad API
  // may no longer read: the pad parsed from the HID reports takes its place, under the browser's id for it
  const dualSense = dualSenseHid.bluetoothPad();
  const dualShock = dualShock4Hid.bluetoothPad();
  if (polled.length === 0 && !dualSense && !dualShock) return polled;
  const pads: PadLike[] = gamepadEvents.attached ? [] : polled;
  if (gamepadEvents.attached) {
    for (const p of polled) {
      // Controller input events (gamepad-events.ts): each pad's axes and buttons from the newer of the poll and the last
      // event; with the setting off this is the poll itself
      pads.push(gamepadEvents.freshest(p));
    }
  }
  placeHidStandIn(pads, dualSense, isDualSensePadId);
  placeHidStandIn(pads, dualShock, isDualShock4PadId);
  return pads;
});

/** A WebHID-driven pad takes the slot the browser reports it in, or one of its own when the browser has none */
function placeHidStandIn(pads: PadLike[], hidPad: PadLike | null, isIt: (id: string) => boolean): void {
  if (!hidPad) return;
  const i = pads.findIndex((p) => isIt(p.id));
  const native = i >= 0 ? pads[i] : undefined;
  const stand = native ? { ...hidPad, id: native.id, index: native.index } : { ...hidPad, index: pads.length };
  if (i >= 0) pads[i] = stand;
  else pads.push(stand);
}

export function findPad(pads: readonly PadLike[], padId: string): PadLike | undefined {
  // A plain loop: this is called a handful of times a frame, and `find` builds a closure each time
  for (const p of pads) if (p.id === padId) return p;
  return undefined;
}

/** One of the gear-driven Logitech wheels in LOGITECH_CLASSIC_WHEELS (wheel-support.ts), by its USB ids */
function isLogitechClassicPad(id: string): boolean {
  const ids = padUsbIds(id);
  return ids !== null && logitechClassicModel(ids.vendorId, ids.productId) !== null;
}

/** One of the known Thrustmaster belt / gear wheels (wheel-support.ts), by its USB ids (e.g. Windows "B67F" for TMX) */
function isThrustmasterWheelPad(id: string): boolean {
  const ids = padUsbIds(id);
  return ids !== null && isThrustmasterWheel(ids.vendorId, ids.productId);
}

/** A Thrustmaster wheel WebHID refuses and leaves to the native bridge (T500RS, start-up ids) */
function isThrustmasterBridgeOnlyPad(id: string): boolean {
  const ids = padUsbIds(id);
  return ids !== null && isThrustmasterBridgeOnly(ids.vendorId, ids.productId);
}

/**
 * A device listed in KNOWN_DEVICES (wheel-devices.ts), by the USB ids in its Gamepad.id; null for an unlisted id. A
 * base on a console-mode id is left to its name, like an unlisted one: what the browser shows for it there is unconfirmed
 */
export function knownPad(id: string): KnownDevice | null {
  const ids = padUsbIds(id);
  const known = ids === null ? null : knownDevice(ids.vendorId, ids.productId);
  return known?.kind === "base" && known.mode === "console" ? null : known;
}

/**
 * A wheel by its name or USB ids alone (the mapping left out). A listed device counts by its ids whatever its name:
 * all wheel gear does, a flight base or rudder (MOZA AB9, FFBeast) does not, though its brand's name matches WHEEL_ID
 */
export const isWheelId = (id: string) => {
  const known = knownPad(id);
  if (known) return known.kind !== "flight";
  return WHEEL_ID.test(id) || isLogitechClassicPad(id) || isLogitechHidppPad(id) || isThrustmasterWheelPad(id);
};

registerWheelIdPredicate(isWheelId);

/** Sim wheels rarely report the standard mapping; names (or a listed Logitech's USB ids) give the rest away */
export function isLikelyWheel(pad: Pick<PadLike, "id" | "mapping">): boolean {
  return isWheelId(pad.id) || pad.mapping !== "standard";
}

/** The browser's own name for a pad, its vendor/product/mapping tags left out ("Xbox Wireless Controller (STANDARD GAMEPAD …)") */
export function padBrowserName(id: string): string {
  const cleaned = id
    .replace(/\(.*?(vendor|product|standard gamepad).*?\)/gi, "")
    .replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, "")
    .trim();
  return cleaned || id;
}

/**
 * Windows hands the browser every Xbox One-era and Series pad on a cable or Microsoft's adapter as an "Xbox One"
 * controller ("Xbox One Controller", "Controller (Xbox One For Windows)"), whatever the model. Microsoft sells all of
 * them as the Xbox Wireless Controller, so that name is right for any of them, and the model can't be told apart
 */
const XBOX_ONE_ERA = /\bxbox one\b/i;

/** Short readable device name for the menus */
export function padDisplayName(id: string): string {
  // The whole id: the tag stripping can take a "(Xbox One For Windows)" with it
  return XBOX_ONE_ERA.test(id) ? "Xbox Wireless Controller" : padBrowserName(id);
}

/** Calibrated pedal 0..1 (inversion falls out of idle / full) */
export function pedalValue(raw: number, binding: Pick<PedalBinding, "idle" | "full">, gamma = 1): number {
  const span = binding.full - binding.idle;
  if (Math.abs(span) < 1e-3) return 0;
  const n = clamp((raw - binding.idle) / span, 0, 1);
  // 2 % slack at the idle end hides sensor noise on a resting pedal
  const v = n < 0.02 ? 0 : (n - 0.02) / 0.98;
  return gamma === 1 ? v : Math.pow(v, gamma);
}

/**
 * Wheel axis → rack command −1..1 (+ = right). The device angle maps 1:1 onto the car's steering
 * wheel (soft lock): a 900° wheel turned 180° gives full lock on a 360° car, or 270° on a 540° GT3 car.
 * When the base is set narrower than the car's lock (e.g. 360° on a 540° GT3), full base travel maps to full lock.
 */
export function wheelSteerValue(
  raw: number,
  binding: Pick<AxisBinding, "center" | "invert">,
  rotationDeg: number,
  deadzone = 0,
  carLockDeg: number = CAR_WHEEL_LOCK_DEG
): number {
  let c = clamp((raw - binding.center) * (binding.invert ? -1 : 1), -1, 1);
  if (deadzone > 0) {
    const a = Math.abs(c);
    c = a <= deadzone ? 0 : (Math.sign(c) * (a - deadzone)) / (1 - deadzone);
  }
  const lock = carLockDeg > 0 ? carLockDeg : CAR_WHEEL_LOCK_DEG;
  const effectiveLock = rotationDeg > 0 ? Math.min(rotationDeg, lock) : lock;
  return clamp((c * rotationDeg) / effectiveLock, -1, 1);
}

/** Rim angle from centre (degrees, + = right) of a calibrated steering axis, before the car's lock clamps it */
export function wheelRimAngleDeg(raw: number, binding: Pick<AxisBinding, "center" | "invert">, rotationDeg: number): number {
  return (clamp((raw - binding.center) * (binding.invert ? -1 : 1), -1, 1) * rotationDeg) / 2;
}

/** One pedal 0..1 from its source on a standard-mapping controller: a button's travel, or its half of a stick axis */
export function padPedalValue(pad: Pick<PadLike, "axes" | "buttons">, source: PadPedalSource | null, stickDeadzone: number): number {
  if (!source) return 0;
  if (source.kind === "button") return pad.buttons[source.button]?.value ?? 0;
  return Math.max(0, source.sign * shapeStick(pad.axes[source.axis] ?? 0, stickDeadzone, STICK_PEDAL_OUTER, 1));
}

/**
 * A standard-mapping controller's pedals 0..1, before the player's curves, each from its own source (the triggers
 * without settings). Two pedals on the two halves of one axis are never both pressed. The game, the input check and
 * the curve preview all read this one.
 */
export function padPedals(pad: Pick<PadLike, "axes" | "buttons">, tuning: PadPedalTuning | undefined): Record<PadPedal, number> {
  const sources = tuning?.pedalSources ?? DEFAULT_PAD_PEDAL_SOURCES;
  const deadzone = tuning?.stickPedalDeadzone ?? 0;
  const out = {} as Record<PadPedal, number>;
  for (const p of PAD_PEDALS) out[p] = padPedalValue(pad, sources[p], deadzone);
  return out;
}

const buttonDown = (pad: PadLike | undefined, button: number) => {
  const b = pad?.buttons[button];
  return Boolean(b && (b.pressed || b.value > 0.5));
};

/** True when a wheel button or POV hat-switch direction binding is currently pressed on `pad` */
export function buttonBindingDown(pad: PadLike | undefined, binding: ButtonBinding): boolean {
  if (!pad) return false;
  if (binding.axisPress) return axisPressDown(pad.axes[binding.axisPress.axis], binding.axisPress);
  if (binding.hat) {
    if (binding.hat.split) return splitHatDirections(pad.axes, binding.hat.axis).includes(binding.hat.dir);
    const v = pad.axes[binding.hat.axis];
    return !isHatRestValue(v) && decodeHatDirections(v).includes(binding.hat.dir);
  }
  return buttonDown(pad, binding.button);
}

/** Travel at which RT / LT, bound as buttons (stick pedals), go down as an action: a DualSense L2 / R2 shift */
export const PAD_TRIGGER_PRESS = 0.22;
/** Travel under which a trigger that is down lets go again (hysteresis: a finger hovering by the press point fires once) */
export const PAD_TRIGGER_RELEASE = 0.12;

/**
 * RT / LT bound as a button: down from {@link PAD_TRIGGER_PRESS} of travel, and once down held until under
 * {@link PAD_TRIGGER_RELEASE}. A browser, or the DualSense's own trigger bit, calls a trigger pressed at a light touch
 * under a finger resting there, so the bit alone counts only for a trigger that reports no travel at all (a digital one).
 */
export function padTriggerDown(b: { pressed: boolean; value: number } | undefined, wasDown: boolean): boolean {
  if (!b) return false;
  if (!(b.value > 0)) return b.pressed;
  // A hair of slack on the press point: a DualSense reports 0.22 as 0.21999… after its 8-bit to float conversion
  return wasDown ? b.value > PAD_TRIGGER_RELEASE : b.value >= PAD_TRIGGER_PRESS - 1e-6;
}

/** A wheel's throttle or brake: its calibrated pedal, or the base's own button where none is bound */
function wheelPedal(pads: readonly PadLike[], wheelPad: PadLike, b: PedalBinding | null, gamma: number, fallbackButton: number): number {
  if (!b) return wheelPad.buttons[fallbackButton]?.value ?? 0;
  const p = findPad(pads, b.padId);
  return p ? pedalValue(p.axes[b.axis] ?? b.idle, b, gamma) : 0;
}

/** A calibrated clutch pedal or handbrake 0..1 (1 = pressed), 0 without one or with its device gone */
function axisPedal(pads: readonly PadLike[], b: PedalBinding | null): number {
  if (!b) return 0;
  const p = findPad(pads, b.padId);
  return p ? pedalValue(p.axes[b.axis] ?? b.idle, b, 1) : 0;
}

/** True when a bound wheel steering axis and all bound pedal devices (throttle, brake, clutch) are currently connected */
export function areBoundWheelDevicesPresent(pads: readonly PadLike[], wheel: WheelSettings): boolean {
  return (
    wheel.steer !== null &&
    findPad(pads, wheel.steer.padId) !== undefined &&
    (!wheel.throttle || findPad(pads, wheel.throttle.padId) !== undefined) &&
    (!wheel.brake || findPad(pads, wheel.brake.padId) !== undefined) &&
    (!wheel.clutch || findPad(pads, wheel.clutch.padId) !== undefined)
  );
}

/** The devices a wheel binding names (the steering's, then any separate pedals'); null without a steering binding */
function boundWheelDevices(wheel: WheelSettings): string | null {
  return wheel.steer
    ? [wheel.steer.padId, wheel.throttle?.padId ?? "", wheel.brake?.padId ?? "", wheel.clutch?.padId ?? ""].join("\n")
    : null;
}

/** Per-frame reader: holds the button edge state and the steering filter */
export class DeviceInputReader {
  private prevHeld = new Set<PadAction>();
  /** The device the buttons were read from last frame ("wheel", or the source and pad id); null with none */
  private prevSource: string | null = null;
  private smoothedSteer = 0;
  /** The bound wheel devices last frame ({@link boundWheelDevices}) and whether they were all connected */
  private wheelDevices: string | null = null;
  private wheelPresent = false;
  /** RT / LT read as buttons that were down last frame (by button index), for their press / release hysteresis */
  private triggersDown = new Set<number>();
  /** The device without the standard layout that drove last frame with no steering bound ("legacy"); null with none */
  private legacyPadId: string | null = null;
  /**
   * `read` runs every frame and used to build three sets and two closures each time. Two sets of each are filled in
   * turn instead: a frame clears and fills one while the frame before it keeps the other, which is what the edges are
   * measured against and what was handed out last time. The presses are one set, cleared each frame (the drive clears
   * it itself when the headset took the press, and nothing keeps it past the frame)
   */
  private readonly heldSets: [Set<PadAction>, Set<PadAction>] = [new Set(), new Set()];
  private readonly triggerSets: [Set<number>, Set<number>] = [new Set(), new Set()];
  private readonly pressedSet = new Set<PadAction>();
  private turn = 0;

  /**
   * A standard controller's button as an action; RT / LT (bound with stick pedals) through {@link padTriggerDown},
   * noting in `triggersDown` which were down this frame
   */
  private padButtonDown(pad: PadLike, button: number, triggersDown: Set<number>): boolean {
    if (button !== PAD_THROTTLE_BUTTON && button !== PAD_BRAKE_BUTTON) return buttonDown(pad, button);
    const down = padTriggerDown(pad.buttons[button], this.triggersDown.has(button));
    if (down) triggersDown.add(button);
    return down;
  }

  /**
   * `gyroSteer` gives the gyro steering (−1..1) of the DualSense or DualShock 4 with that Gamepad API id, streaming
   * over WebHID, when it is on: it is asked only for the pad that steers, so a pad lying on the desk never steers for
   * an Xbox pad or for the other kind of Sony pad.
   *
   * `phoneTilt` gives the steering (−1..1) of the phone's own tilt (phone-tilt.ts) when Phone tilt is on: a controller
   * with the standard layout then steers with it straight to the rack, as touch tilt does, and its stick steers nothing
   * (a thumb resting on it would fight the tilt). Undefined (no reading yet: no sensor, no motion access) leaves the
   * stick steering. The pedals and buttons are the controller's either way.
   */
  read(
    pads: readonly PadLike[],
    settings: DeviceInputSettings,
    dtSeconds: number,
    vehicle?: string,
    gyroSteer?: (padId: string) => number | undefined,
    phoneTilt?: () => number | undefined
  ): DeviceFrame {
    const held = this.heldSets[this.turn];
    const triggersDown = this.triggerSets[this.turn];
    this.turn ^= 1;
    held.clear();
    triggersDown.clear();
    const pressed = this.pressedSet;
    pressed.clear();
    const frame: DeviceFrame = { throttle: 0, brake: 0, clutch: 0, handbrake: 0, boostHeld: false, pressed, source: null };
    const wheel = settings.wheel;
    const wheelPad = wheel.steer ? findPad(pads, wheel.steer.padId) : undefined;
    // Pedals on their own USB device count too: losing the brake or clutch pedal silently is worse than losing the wheel
    const present = areBoundWheelDevicesPresent(pads, wheel);
    // Lost means the same bound devices were all connected last frame and one is gone now: clearing or rebinding the
    // steering (or the pedals) with everything plugged in is a settings change, not an unplug
    const devices = boundWheelDevices(wheel);
    if (devices !== null && devices === this.wheelDevices && this.wheelPresent && !present) frame.wheelLost = true;
    this.wheelDevices = devices;
    this.wheelPresent = present;
    let source: string | null = null;

    if (wheel.steer && wheelPad) {
      frame.source = "wheel";
      source = "wheel";
      const target = wheelSteerValue(
        wheelPad.axes[wheel.steer.axis] ?? wheel.steer.center,
        wheel.steer,
        wheel.rotationDeg,
        wheel.steerDeadzone,
        carWheelLockDeg(vehicle, wheel.steerLockPerCar)
      );
      if (wheel.steerSmoothingS > 0 && dtSeconds > 0) {
        this.smoothedSteer += (target - this.smoothedSteer) * (1 - Math.exp(-dtSeconds / wheel.steerSmoothingS));
      } else {
        this.smoothedSteer = target;
      }
      frame.analogSteer = this.smoothedSteer;

      frame.throttle = wheelPedal(pads, wheelPad, wheel.throttle, 1, PAD_THROTTLE_BUTTON);
      frame.brake = wheelPedal(pads, wheelPad, wheel.brake, wheel.brakeGamma, PAD_BRAKE_BUTTON);
      frame.clutch = axisPedal(pads, wheel.clutch);
      frame.wheelClutchConnected = Boolean(wheel.clutch && findPad(pads, wheel.clutch.padId));

      for (const { id } of PAD_ACTIONS) {
        const b = wheel.buttons[id];
        if (b && buttonBindingDown(findPad(pads, b.padId), b)) held.add(id);
      }
    } else {
      let controller: PadLike | undefined;
      for (const p of pads) {
        if (p.mapping === "standard") {
          controller = p;
          break;
        }
      }
      // With no steering bound, the device that drove last frame keeps the car while it is plugged in: a button box
      // or a second interface showing up in a lower slot does not take it (#432). A standard controller still does
      const pad = controller ?? (this.legacyPadId !== null ? findPad(pads, this.legacyPadId) : undefined) ?? pads[0];
      this.legacyPadId = pad && pad.mapping !== "standard" ? pad.id : null;
      if (pad) {
        const rawStickX = pad.axes[0] || 0;
        if (pad.mapping === "standard") {
          frame.source = "controller";
          const tilt = phoneTilt?.();
          if (tilt !== undefined) frame.analogSteer = tilt;
          else {
            // The stick the player steers with (#342): the left by default, the right when chosen
            frame.padSteer = settings.padTuning?.steerStick === "right" ? pad.axes[2] || 0 : rawStickX;
            const gyro = gyroSteer && isGyroPadId(pad.id) ? gyroSteer(pad.id) : undefined;
            if (gyro !== undefined) frame.gyroSteer = gyro;
          }
          const pedals = padPedals(pad, settings.padTuning);
          frame.throttle = pedals.throttle;
          frame.brake = pedals.brake;
          frame.clutch = pedals.clutch;
        } else {
          frame.source = "legacy";
          // 4 % dead zone, then a short ramp that rejoins the raw value at 8 %: the output no longer jumps from 0 to
          // 0.04 at the edge, and past the ramp the axis stays 1:1 (this path is often an uncalibrated wheel)
          const a = Math.abs(rawStickX);
          if (a > 0.04) frame.analogSteer = Math.sign(rawStickX) * (a >= 0.08 ? a : (a - 0.04) * 2);
          const tPad = wheel.throttle ? findPad(pads, wheel.throttle.padId) : undefined;
          const bPad = wheel.brake ? findPad(pads, wheel.brake.padId) : undefined;
          frame.throttle =
            wheel.throttle && tPad
              ? pedalValue(tPad.axes[wheel.throttle.axis] ?? wheel.throttle.idle, wheel.throttle, 1)
              : (pad.buttons[PAD_THROTTLE_BUTTON]?.value ?? 0);
          frame.brake =
            wheel.brake && bPad
              ? pedalValue(bPad.axes[wheel.brake.axis] ?? wheel.brake.idle, wheel.brake, wheel.brakeGamma)
              : (pad.buttons[PAD_BRAKE_BUTTON]?.value ?? 0);
          frame.clutch = axisPedal(pads, wheel.clutch);
          frame.wheelClutchConnected = Boolean(wheel.clutch && findPad(pads, wheel.clutch.padId));
        }
        // A wheel not set up yet shifts on bumpers and leaves MFD / TC dials unbound so wheel paddles never adjust TC
        const likelyWheel = isLikelyWheel(pad);
        const map = likelyWheel ? WHEEL_FALLBACK_BUTTONS : settings.padButtons;
        for (const { id } of PAD_ACTIONS) {
          const button = map[id];
          if (button !== null && (pad.mapping === "standard" ? this.padButtonDown(pad, button, triggersDown) : buttonDown(pad, button))) held.add(id);
        }
        // The flying-lap restart has no fallback button: such a wheel honours the button bound to it, on the wheel's
        // own bindings or the controller's
        if (likelyWheel) {
          const own = wheel.buttons.flyingLap;
          const asPad = settings.padButtons.flyingLap;
          const down = own
            ? buttonBindingDown(findPad(pads, own.padId), own)
            : asPad !== null && (pad.mapping === "standard" ? this.padButtonDown(pad, asPad, triggersDown) : buttonDown(pad, asPad));
          if (down) held.add("flyingLap");
        }
        source = `${frame.source}:${pad.id}`;
      }
    }

    // Gear up and gear down held together are neutral, on a pad and on a wheel's paddles alike: it fires once, when the
    // second one goes down (the first may have shifted already; neutral wins in the car)
    if (held.has("shiftUp") && held.has("shiftDown")) held.add("neutral");
    // The input moved to another device (wheel unplugged, a second pad took over): what is already held there is the
    // new baseline, not a press. From no device at all it counts: a browser shows a pad only once a button is pressed
    const switched = this.prevSource !== null && source !== null && source !== this.prevSource;
    if (!switched) for (const a of held) if (!this.prevHeld.has(a)) frame.pressed.add(a);
    this.prevHeld = held;
    this.prevSource = source;
    this.triggersDown = triggersDown;
    frame.held = held;
    frame.boostHeld = held.has("boost");
    frame.handbrake = held.has("handbrake") ? 1 : axisPedal(pads, wheel.handbrake);
    return frame;
  }
}

/** Belt / gear-driven bases (the rest are taken as direct drive); the CSL Elite is belt-driven, the CSL DD is not */
const BELT_GEAR_ID = /pxn|v99|g25|g27|g29|g920|g923|t150|t248|t300|t500|tmx|csl elite/i;
/** Logitech devices, by name or by the vendor id Chrome puts in Gamepad.id ("Vendor: 046d") */
const LOGITECH_ID = /logitech|\b046d\b/i;
/** Pedal sets, shifters and handbrakes share the wheel brands' names but never steer */
/** Sim gear that is not a wheel base (pedals, shifters, handbrakes) — uses NOT_A_WHEEL_BASE from menu-gamepad.ts */
/**
 * A wheel base that names itself a wheel, even with its pedals in the name: a base sold with pedals plugged into it
 * shows as one device ("R3 Racing Wheel and Pedals", the MOZA R3 bundle, #206). A listed id settles it either way: a
 * MOZA mBooster, hub, E-Stop or dash has none of the words that rule out a base, and a rim on its own USB (Asetek,
 * Cammus, Simagic GT Neo) names itself a wheel
 */
export const isWheelBaseId = (id: string) => {
  const known = knownPad(id);
  if (known) return known.kind === "base";
  return !NOT_A_WHEEL_BASE.test(id) || /\bwheel\b/i.test(id);
};
/** Virtual joysticks (vJoy / SimHub Control Mapper) mirror physical devices and should yield to real hardware */
export const isVirtualPad = (padId: string): boolean => /vjoy|virtual joystick/i.test(padId);

/**
 * Steering binding for a wheel recognised by name (or a device listed in wheel-devices.ts, by its USB ids) that has none
 * yet: axis 0, centred where it rests, with the base type's rotation / filter defaults. Null when there is nothing to
 * bind (already bound, or no named wheel: an unknown non-standard device may be pedals or a button box, so it is never
 * bound blindly).
 */
/**
 * The input set up once a wheel is bound or its pedals calibrated (#276): the keyboard, the default, gives way to the
 * wheel, as the wheel's forces and the "Calibrate pedals" prompt play with Wheel only. A controller chosen on purpose
 * stays.
 */
export function inputWithWheel(device: InputDevice): InputDevice {
  return device === "keyboard" ? "wheel" : device;
}

export function autoConfigureWheel(pads: readonly PadLike[], current: WheelSettings): Partial<WheelSettings> | null {
  if (current.steer) return null;
  const wheelPad = pads.find((p) => isWheelId(p.id) && isWheelBaseId(p.id) && !isVirtualPad(p.id) && p.axes.length > 0);
  if (!wheelPad) return null;
  const known = knownPad(wheelPad.id);
  const type: WheelType =
    known?.drive ??
    (BELT_GEAR_ID.test(wheelPad.id) ||
    isLogitechClassicPad(wheelPad.id) ||
    isLogitechHidppPad(wheelPad.id) ||
    isThrustmasterWheelPad(wheelPad.id)
      ? "belt_gear"
      : "direct_drive");
  const rest = wheelPad.axes[0] ?? 0;
  // WebHID unless it is a wheel WebHID refuses (unlisted Logitech like the G PRO or a G923 for PlayStation still in its
  // PlayStation mode, c267, or a bridge-only Thrustmaster:
  // the T500RS or a start-up id): those start on the local bridge. The T150 and TMX start on WebHID (#144)
  const bridgeOnlyLogitech = LOGITECH_ID.test(wheelPad.id) && !isLogitechClassicPad(wheelPad.id) && !isLogitechHidppPad(wheelPad.id);
  const bridgeOnlyThrustmaster = isThrustmasterBridgeOnlyPad(wheelPad.id) || /\bt500(?:rs)?\b/i.test(wheelPad.id);
  // A rotation the player set stays (#11): only one still at its type's default takes the new type's
  const ownRotation = current.rotationDeg !== WHEEL_TYPE_DEFAULTS[current.type].rotationDeg;
  const patch: Partial<WheelSettings> = {
    type,
    ...WHEEL_TYPE_DEFAULTS[type],
    ...(ownRotation ? { rotationDeg: current.rotationDeg } : {}),
    // A belt or gear base known by its id starts with a little minimum force, unless the player set their own
    ffbMinForce: wheelTypeMinForce(current, type),
    ffbEnabled: true,
    hidFfb: !bridgeOnlyLogitech && !bridgeOnlyThrustmaster,
    steer: { padId: wheelPad.id, axis: 0, center: Math.abs(rest) < 0.25 ? rest : 0, invert: false },
  };
  // Pre-bind the rim controls its maker or the open-source drivers document (paddles, the D-pad to the MFD, on some the
  // face and menu buttons) when the player has no wheel buttons bound yet, so the wheel works out of the box. Only on
  // a listed id in its own mode, or a G920 known by name alone
  const noButtonsYet = PAD_ACTIONS.every(({ id }) => current.buttons[id] === null);
  const preset = known ?? (/\bg920\b/i.test(wheelPad.id) ? knownDevice(0x046d, 0xc262) : null);
  const buttons = noButtonsYet && wheelPad.mapping !== "standard" && preset ? presetButtons(wheelPad, preset) : null;
  if (buttons) patch.buttons = buttons;
  return patch;
}

/**
 * A listed device's documented buttons and D-pad, bound on this pad; null when its table row has none or it is not on
 * its own id. A D-pad on a hat switch binds once the hat is seen (Chrome on Windows and macOS reports one at rest
 * above 1; on Linux it is the last two axes, resting at 0)
 */
function presetButtons(pad: PadLike, device: KnownDevice): Record<PadAction, ButtonBinding | null> | null {
  if (device.mode !== "pc" || (!device.buttons && !device.hatDpad)) return null;
  const padId = pad.id;
  const buttons = emptyWheelButtons();
  for (const { id } of PAD_ACTIONS) {
    const button = device.buttons?.[id];
    if (button !== undefined) buttons[id] = { padId, button };
  }
  const hatAxis = device.hatDpad ? hatAxesOf(pad)[0] : undefined;
  const splitAxis = device.hatDpad && hatAxis === undefined ? splitHatAxisOf(pad) : undefined;
  const axis = hatAxis ?? splitAxis;
  if (axis !== undefined) {
    const split = splitAxis !== undefined ? { split: true } : {};
    buttons.mfdUp = { padId, button: -1, hat: { axis, dir: "up", ...split } };
    buttons.mfdDown = { padId, button: -1, hat: { axis, dir: "down", ...split } };
    buttons.mfdPrev = { padId, button: -1, hat: { axis, dir: "left", ...split } };
    buttons.mfdNext = { padId, button: -1, hat: { axis, dir: "right", ...split } };
  }
  return buttons;
}

export type PedalTarget = "throttle" | "brake" | "clutch";
export const PEDAL_TARGETS: readonly PedalTarget[] = ["throttle", "brake", "clutch"];

/**
 * True where the browser puts a HID axis at index (usage − 0x30), as the pedal layouts in wheel-devices.ts count:
 * Chrome and Edge on Windows and macOS. Linux and ChromeOS number only the axes a device has, and Firefox and Safari
 * have their own order
 */
export function browserAxesByUsage(userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /Chrome\//.test(userAgent) && /Windows NT|Macintosh/.test(userAgent) && !/CrOS|Android/.test(userAgent);
}

/** Chromium's Gamepad.id: "Name (Vendor: 346e Product: 0002)" (Firefox's starts "346e-0002-") */
const CHROMIUM_PAD_ID = /\(.*vendor:\s*[0-9a-f]{4}\b.*?product:\s*[0-9a-f]{4}\b.*\)/i;

/**
 * A pad's pedal axes as its maker or two independent sources document them, where the browser numbers axes as that
 * layout counts (`axesByUsage`, see browserAxesByUsage), on a listed id in its own mode (KNOWN_DEVICES). Null otherwise
 */
export function documentedPedalAxes(pad: Pick<PadLike, "id">, axesByUsage: boolean): PedalLayout | null {
  if (!axesByUsage || !CHROMIUM_PAD_ID.test(pad.id) || isVirtualPad(pad.id)) return null;
  const known = knownPad(pad.id);
  return known?.mode === "pc" ? (known.pedals ?? null) : null;
}

/** A documented pedal axis rests within this of the end its layout gives (−1 or +1) */
const PEDAL_AT_END = 0.9;

/**
 * Binds the pedals of a set-up wheel the first time each one is pressed, on the axes their maker documents
 * (documentedPedalAxes), so they work without Calibrate pedals. The first reading of an axis that is at either end
 * decides it: at the end the layout says a released pedal rests at, the axis binds once it is pressed past half its
 * travel; at the other end it is a pedal reversed in the maker's software, or held down, and is left to Calibrate
 * pedals. An axis with no pedal on it (a base's pedal port left empty) never moves, so it is never bound and the
 * calibration prompt stays. Only unbound pedals, and only axes no other binding uses; calibrating replaces what it binds.
 */
export class DocumentedPedalBinder {
  /** `${padId}\0${axis}`: true once seen at rest, false when first seen at the pressed end */
  private readonly seen = new Map<string, boolean>();

  /** True when a connected pad has documented pedal axes (no need to keep watching otherwise) */
  watches(pads: readonly PadLike[], axesByUsage: boolean): boolean {
    return pads.some((p) => documentedPedalAxes(p, axesByUsage) !== null);
  }

  /** One look at the pads: the pedals to bind now, or null */
  step(
    pads: readonly PadLike[],
    wheel: Pick<WheelSettings, "steer" | PedalTarget | "handbrake">,
    axesByUsage: boolean,
  ): Partial<Pick<WheelSettings, PedalTarget>> | null {
    if (!wheel.steer) return null;
    const taken = [wheel.steer, wheel.throttle, wheel.brake, wheel.clutch, wheel.handbrake].filter((b) => b !== null);
    let patch: Partial<Pick<WheelSettings, PedalTarget>> | null = null;
    for (const pad of pads) {
      const layout = documentedPedalAxes(pad, axesByUsage);
      if (!layout) continue;
      for (const target of PEDAL_TARGETS) {
        if (wheel[target] || patch?.[target]) continue;
        const axis = layout[target];
        if (axis === null || taken.some((b) => b.padId === pad.id && b.axis === axis)) continue;
        const v = pad.axes[axis];
        if (typeof v !== "number" || !Number.isFinite(v)) continue;
        // Measured from the rest end: 0 released, 2 fully pressed
        const travel = (v - layout.rest) * -layout.rest;
        const key = `${pad.id}\0${axis}`;
        const rested = this.seen.get(key);
        if (rested === undefined) {
          if (travel <= 1 - PEDAL_AT_END) this.seen.set(key, true);
          else if (travel >= 1 + PEDAL_AT_END) this.seen.set(key, false);
        } else if (rested && travel >= 1) {
          (patch ??= {})[target] = { padId: pad.id, axis, idle: layout.rest, full: -layout.rest };
        }
      }
    }
    return patch;
  }
}

// ---- Calibration helpers for the setup screens ----

export type AxisSnapshot = Map<string, number[]>;

export function snapshotAxes(pads: readonly PadLike[]): AxisSnapshot {
  const m: AxisSnapshot = new Map();
  for (const p of pads) {
    if (!m.has(p.id) || (m.get(p.id)?.length === 0 && p.axes.length > 0)) {
      m.set(p.id, [...p.axes]);
    }
  }
  return m;
}

export interface AxisChange {
  padId: string;
  axis: number;
  base: number;
  value: number;
  delta: number;
}

/**
 * The axis that moved furthest from `baseline`, skipping `exclude`d axes. A real device wins over a virtual one
 * (vJoy mirrors it) when it moved too; an axis that only exists on the virtual device is still found.
 */
export function strongestAxisChange(
  baseline: AxisSnapshot,
  pads: readonly PadLike[],
  exclude?: (padId: string, axis: number) => boolean
): AxisChange | null {
  let bestPhysical: AxisChange | null = null;
  let bestAny: AxisChange | null = null;
  for (const pad of pads) {
    const base = baseline.get(pad.id);
    if (!base) continue;
    const virtual = isVirtualPad(pad.id);
    const splitHat = splitHatAxisOf(pad);
    for (let axis = 0; axis < pad.axes.length; axis++) {
      if (exclude?.(pad.id, axis)) continue;
      // …and the two axes of a hat on Linux
      if (splitHat !== undefined && (axis === splitHat || axis === splitHat + 1)) continue;
      const baseVal = base[axis] ?? 0;
      const value = pad.axes[axis] ?? 0;
      // Ignore POV hat-switch axes (resting outside [-1.1, 1.1]) so bumping a wheel D-pad never hijacks axis calibration
      if (isHatRestValue(baseVal) || isHatRestValue(value)) continue;
      const cand: AxisChange = { padId: pad.id, axis, base: baseVal, value, delta: value - baseVal };
      if (!bestAny || Math.abs(cand.delta) > Math.abs(bestAny.delta)) bestAny = cand;
      if (!virtual && (!bestPhysical || Math.abs(cand.delta) > Math.abs(bestPhysical.delta))) bestPhysical = cand;
    }
  }
  if (bestPhysical && bestAny) {
    const moved = Math.abs(bestPhysical.delta);
    if (moved >= 0.1 || moved >= Math.abs(bestAny.delta) * 0.8) return bestPhysical;
  }
  return bestAny;
}

/** A pedal axis that moves this far (of the −1..1 axis) during calibration is the pedal at once */
export const PEDAL_LOCK_DELTA = 0.2;
/**
 * The least travel a pedal calibrates with. Some load-cell sets move their axis only about 0.15 at a full press
 * (a Venym Atrax, #290), so a smaller move counts too once it is held for PEDAL_HOLD_MS on one axis: a nudged
 * wheel or a drifting axis does not hold still that long.
 */
export const PEDAL_MIN_DELTA = 0.06;
export const PEDAL_HOLD_MS = 300;

/** An axis moving less than PEDAL_LOCK_DELTA, and since when */
export interface PedalHold {
  padId: string;
  axis: number;
  sinceMs: number;
}

/**
 * One frame of a pedal calibration before an axis is chosen: `lock` once the strongest change is a pedal, and the
 * hold to pass to the next frame.
 */
export function pedalLockStep(
  found: AxisChange | null,
  hold: PedalHold | null,
  nowMs: number,
): { lock: boolean; hold: PedalHold | null } {
  const moved = found ? Math.abs(found.delta) : 0;
  if (!found || moved < PEDAL_MIN_DELTA) return { lock: false, hold: null };
  if (moved > PEDAL_LOCK_DELTA) return { lock: true, hold: null };
  if (!hold || hold.padId !== found.padId || hold.axis !== found.axis) {
    return { lock: false, hold: { padId: found.padId, axis: found.axis, sinceMs: nowMs } };
  }
  return { lock: nowMs - hold.sinceMs >= PEDAL_HOLD_MS, hold };
}

/**
 * A locked pedal pressed past this and let go saves by itself. A shorter press (a short-travel pedal, or a full one only
 * brushed) waits for Save: saved on its own, a brushed pedal would reach 100 % a few percent into its travel.
 */
export const PEDAL_AUTO_SAVE_DELTA = 0.25;

/** A locked pedal pressed past PEDAL_AUTO_SAVE_DELTA and let back to under a quarter of its peak: calibrated */
export function pedalReleased(base: number, peak: number, value: number): boolean {
  const peakDelta = Math.abs(peak - base);
  return peakDelta > PEDAL_AUTO_SAVE_DELTA && Math.abs(value - base) < peakDelta * 0.25;
}

export interface PadButtonState {
  buttons: boolean[];
  /** Active cardinal POV hat-switch directions keyed by `${axis}:${dir}` */
  hats: Record<string, boolean>;
  /** Raw axis values, for presses made of an axis position ({@link newlyPressedAxis}) */
  axes: number[];
}

export type ButtonSnapshot = Map<string, PadButtonState>;

export function snapshotButtons(pads: readonly PadLike[]): ButtonSnapshot {
  const snap: ButtonSnapshot = new Map();
  for (const p of pads) {
    const hats: Record<string, boolean> = {};
    for (const axis of hatAxesOf(p)) {
      for (const dir of decodeHatDirections(p.axes[axis])) {
        hats[`${axis}:${dir}`] = true;
      }
    }
    const split = splitHatAxisOf(p);
    if (split !== undefined) for (const dir of splitHatDirections(p.axes, split)) hats[`${split}s:${dir}`] = true;
    snap.set(p.id, {
      buttons: p.buttons.map((b) => b.pressed || b.value > 0.5),
      hats,
      axes: [...p.axes],
    });
  }
  return snap;
}

/** True when any button or POV hat direction is currently pressed across `snap` */
export function anyButtonOrHatDown(snap: ButtonSnapshot): boolean {
  for (const state of snap.values()) {
    if (state.buttons.includes(true) || Object.keys(state.hats).length > 0) return true;
  }
  return false;
}

/** First button or POV hat-switch cardinal direction that is down now but was up in `prev` */
export function newlyPressedButton(prev: ButtonSnapshot, pads: readonly PadLike[]): ButtonBinding | null {
  for (const pad of pads) {
    const before = prev.get(pad.id);
    const prevButtons = before?.buttons ?? [];
    for (let i = 0; i < pad.buttons.length; i++) {
      const b = pad.buttons[i];
      if ((b.pressed || b.value > 0.5) && !prevButtons[i]) return { padId: pad.id, button: i };
    }
    const prevHats = before?.hats ?? {};
    for (const axis of hatAxesOf(pad)) {
      const dir = decodeHatCardinal(pad.axes[axis]);
      if (dir && !prevHats[`${axis}:${dir}`]) {
        return { padId: pad.id, button: -1, hat: { axis, dir } };
      }
    }
    const split = splitHatAxisOf(pad);
    const splitDirs = split === undefined ? [] : splitHatDirections(pad.axes, split);
    if (split !== undefined && splitDirs.length === 1 && !prevHats[`${split}s:${splitDirs[0]}`]) {
      return { padId: pad.id, button: -1, hat: { axis: split, dir: splitDirs[0] as HatDirection, split: true } };
    }
  }
  return null;
}

/**
 * An axis that moved to a new position and held it for two frames since `baseline` (the capture's start): a D-pad,
 * joystick or hat on a rim or button box that the browser reports as an axis (#11). `prev` is the last frame. An 8-way
 * hat's grid positions are left to {@link newlyPressedButton}; `exclude` names the axes that steer or work a pedal, so
 * turning the wheel or pressing a pedal never binds.
 */
export function newlyPressedAxis(
  baseline: ButtonSnapshot,
  prev: ButtonSnapshot,
  pads: readonly PadLike[],
  exclude?: (padId: string, axis: number) => boolean,
): ButtonBinding | null {
  for (const pad of pads) {
    const base = baseline.get(pad.id)?.axes;
    const last = prev.get(pad.id)?.axes;
    if (!base || !last) continue;
    const hats = new Set(hatAxesOf(pad));
    for (let axis = 0; axis < pad.axes.length; axis++) {
      if (exclude?.(pad.id, axis)) continue;
      const v = pad.axes[axis];
      const rest = base[axis];
      const before = last[axis];
      if (!Number.isFinite(v) || typeof rest !== "number" || typeof before !== "number") continue;
      // Released (a hat at its rest sentinel) or not off its rest far enough
      if (Math.abs(v) > 1.05 || Math.abs(v - rest) < AXIS_PRESS_MIN_MOVE || Math.abs(before - rest) < AXIS_PRESS_MIN_MOVE) continue;
      // Still moving: a pedal or a stick on its way, not a position
      if (Math.abs(v - before) > 0.01) continue;
      if (hats.has(axis) && decodeHatDirections(v).length > 0) continue;
      return { padId: pad.id, button: -1, axisPress: { axis, value: Math.round(v * 10000) / 10000, rest: Math.round(rest * 10000) / 10000 } };
    }
  }
  return null;
}

/** Stick deflection required to capture a stick direction as a controller pedal source */
export const PAD_PEDAL_AXIS_CAPTURE = 0.6;
/** Stick deflection below which a stick axis counts as released after pedal capture */
export const PAD_PEDAL_AXIS_RELEASE = 0.3;

/**
 * First button press or stick-direction push (axes 0..3) on a standard-mapping controller since `prev`.
 * Used to map Throttle, Brake, or Clutch individually in controller settings.
 */
export function newlyPressedPadPedal(
  baseline: ButtonSnapshot,
  prev: ButtonSnapshot,
  pads: readonly PadLike[],
): PadPedalSource | null {
  for (const pad of pads) {
    if (pad.mapping !== "standard") continue;
    const before = prev.get(pad.id);
    const prevButtons = before?.buttons ?? [];
    for (let i = 0; i < pad.buttons.length; i++) {
      const b = pad.buttons[i];
      if ((b.pressed || b.value > 0.5) && !prevButtons[i]) return { kind: "button", button: i };
    }
    const baseAxes = baseline.get(pad.id)?.axes ?? [];
    const prevAxes = before?.axes ?? [];
    let bestAxis = -1;
    let bestMag = 0;
    let bestSign: -1 | 1 = 1;
    const stickAxes = Math.min(4, pad.axes.length);
    for (let axis = 0; axis < stickAxes; axis++) {
      const v = pad.axes[axis];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      const mag = Math.abs(v);
      const rest = baseAxes[axis] ?? 0;
      const last = prevAxes[axis] ?? 0;
      if (mag < PAD_PEDAL_AXIS_CAPTURE) continue;
      // Ignore an axis already held past the threshold on the previous frame (or stuck off centre at start)
      if (Math.abs(last) >= PAD_PEDAL_AXIS_CAPTURE || Math.abs(v - rest) < 0.4) continue;
      if (mag > bestMag) {
        bestMag = mag;
        bestAxis = axis;
        bestSign = v < 0 ? -1 : 1;
      }
    }
    if (bestAxis >= 0) return { kind: "axis", axis: bestAxis, sign: bestSign };
  }
  return null;
}
