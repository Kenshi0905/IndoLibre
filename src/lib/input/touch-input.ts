/**
 * Shared touch-control state. TouchControls writes it on pointer events and the
 * game loop reads it every frame, so nothing here goes through React.
 */

import { averageTiltDeg, screenTiltDeg, sensorFrameAngle } from "./tilt-steer";

export interface TouchInputState {
  /** True while the TouchControls overlay is mounted */
  active: boolean;
  /** 0..1 (slider pedal) */
  throttle: number;
  /** 0..1 (slider pedal) */
  brake: number;
  /** -1 (full left) .. 1 (full right) (slider or tilt) */
  steer: number;
  /** True while an analogue steering control (slider or ready device tilt) is driving `steer` */
  analogSteerActive: boolean;
  /** Digital touch buttons (Buttons layout; routed through the same smooth ramps / steering assist as keys) */
  steerLeft: boolean;
  steerRight: boolean;
  throttleBtn: boolean;
  brakeBtn: boolean;
  /** set true for one frame by a button tap; the consumer clears them */
  shiftUp: boolean;
  /** Queued rapid upshift taps so fast double-taps within one frame aren't coalesced */
  shiftUpCount: number;
  /** set true for one frame by a button tap; the consumer clears them */
  shiftDown: boolean;
  /** Queued rapid downshift taps so fast double-taps within one frame aren't coalesced */
  shiftDownCount: number;
  /** One-shot: the Reverse button, straight into reverse past neutral */
  reverse: boolean;
  /** One-shot: the Drive button, straight into first out of reverse */
  drive: boolean;
  /** set true for one frame by a button tap; the consumer clears them */
  boost: boolean;
  /** One-shot: use the Overtake earned in a race, or stop using it */
  overtake: boolean;
  /** set true for one frame by a button tap; the consumer clears them */
  aero: boolean;
}

/** Module singleton read by the game loop */
export const touchInput: TouchInputState = {
  active: false,
  throttle: 0,
  brake: 0,
  steer: 0,
  analogSteerActive: false,
  steerLeft: false,
  steerRight: false,
  throttleBtn: false,
  brakeBtn: false,
  shiftUp: false,
  shiftUpCount: 0,
  shiftDown: false,
  shiftDownCount: 0,
  reverse: false,
  drive: false,
  boost: false,
  overtake: false,
  aero: false,
};

/** Queue a shift tap (capped at 4 so rapid double-taps never get dropped on a stalled frame) */
export function queueTouchShift(dir: "up" | "down"): void {
  if (dir === "up") {
    touchInput.shiftUp = true;
    touchInput.shiftUpCount = Math.min(4, touchInput.shiftUpCount + 1);
  } else {
    touchInput.shiftDown = true;
    touchInput.shiftDownCount = Math.min(4, touchInput.shiftDownCount + 1);
  }
}

/** Zero all live axes, holds and one-shot flags without deactivating the overlay */
export function clearTouchInputs(): void {
  touchInput.throttle = 0;
  touchInput.brake = 0;
  touchInput.steer = 0;
  touchInput.steerLeft = false;
  touchInput.steerRight = false;
  touchInput.throttleBtn = false;
  touchInput.brakeBtn = false;
  touchInput.shiftUp = false;
  touchInput.shiftUpCount = 0;
  touchInput.shiftDown = false;
  touchInput.shiftDownCount = 0;
  touchInput.reverse = false;
  touchInput.drive = false;
  touchInput.boost = false;
  touchInput.overtake = false;
  touchInput.aero = false;
}

/** Zero every value and clear the active flag */
export function resetTouchInput(): void {
  touchInput.active = false;
  touchInput.analogSteerActive = false;
  clearTouchInputs();
}

/**
 * Whether a finger still on the screen started on a control. A touch keeps the element it started on as its target
 * until it lifts, so a control still held by a touch when no remaining finger started on it has missed that finger's
 * lift (#287).
 */
export function fingerStillOn(touches: ArrayLike<{ target: EventTarget | null }>, isOn: (target: EventTarget) => boolean): boolean {
  for (let i = 0; i < touches.length; i++) {
    const target = touches[i].target;
    if (target && isOn(target)) return true;
  }
  return false;
}

/** True on devices whose primary pointer is coarse (phones / tablets) */
export function isTouchDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches;
}

export {
  TILT_DEAD_ZONE_DEFAULT_DEG,
  TILT_DEAD_ZONE_MAX_DEG,
  TILT_LINEARITY_DEFAULT,
  TILT_LINEARITY_MAX,
  TILT_LINEARITY_MIN,
  TILT_SMOOTH_TAU_S,
  averageTiltDeg,
  sensorFrameAngle,
  screenTiltDeg,
  smoothTiltDeg,
  tiltSteerValue,
  tiltToSteer,
} from "./tilt-steer";

/** How far the screen is turned from the motion sensors' frame now, in degrees (tilt-steer.ts sensorFrameAngle) */
export function currentSensorFrameAngle(): number {
  if (typeof window === "undefined") return 0;
  const legacy = (window as unknown as { orientation?: number }).orientation;
  const screenAngle = window.screen?.orientation?.angle;
  // Read on every tilt reading while driving: the window's shape only when neither angle exists
  const landscape =
    legacy === undefined &&
    screenAngle === undefined &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(orientation: landscape)").matches;
  return sensorFrameAngle(screenAngle, legacy, landscape);
}

/** How long Recentre averages the tilt for, from its first reading (ms): the tap's own jolt settles in it */
const TILT_CAPTURE_MS = 250;
/** Recentre gives up when no reading comes in this long (ms): no sensor, or no access */
const TILT_CAPTURE_TIMEOUT_MS = 1500;

/**
 * The screen's tilt now (screenTiltDeg), averaged over a moment of readings: what straight ahead becomes on Recentre.
 * Null when no reading comes (no sensor, no motion access, or a page that is not secure).
 */
export function readScreenTilt(): Promise<number | null> {
  return new Promise((resolve) => {
    if (typeof window === "undefined" || !("DeviceOrientationEvent" in window)) {
      resolve(null);
      return;
    }
    const samples: number[] = [];
    let settle: number | undefined;
    const finish = () => {
      window.clearTimeout(timeout);
      window.clearTimeout(settle);
      window.removeEventListener("deviceorientation", onReading);
      resolve(averageTiltDeg(samples));
    };
    const onReading = (ev: DeviceOrientationEvent) => {
      const deg = screenTiltDeg(ev.beta, ev.gamma, currentSensorFrameAngle());
      if (deg === null) return;
      samples.push(deg);
      if (settle === undefined) settle = window.setTimeout(finish, TILT_CAPTURE_MS);
    };
    const timeout = window.setTimeout(finish, TILT_CAPTURE_TIMEOUT_MS);
    window.addEventListener("deviceorientation", onReading);
  });
}

/**
 * Recentre from a tap: asks for motion access first (iOS shows its prompt only to a request made inside the tap, and
 * this asks before its first await), then reads the screen's tilt. Null when access is refused or no reading comes.
 */
export async function captureTiltZero(): Promise<number | null> {
  if (!(await requestTiltPermission())) return null;
  return readScreenTilt();
}

/** True where the browser asks the player before it sends tilt (iOS); elsewhere tilt simply arrives */
export function tiltNeedsPermission(): boolean {
  return (
    typeof DeviceOrientationEvent !== "undefined" &&
    typeof (DeviceOrientationEvent as unknown as { requestPermission?: unknown }).requestPermission === "function"
  );
}

interface DeviceOrientationEventWithPermission {
  requestPermission?: () => Promise<"granted" | "denied">;
}

/**
 * iOS requires DeviceOrientationEvent.requestPermission() from a user gesture. Resolves true
 * when tilt is usable (granted, or no permission step needed), false otherwise.
 */
export async function requestTiltPermission(): Promise<boolean> {
  if (typeof window === "undefined" || typeof DeviceOrientationEvent === "undefined") return false;
  const DOE = DeviceOrientationEvent as unknown as DeviceOrientationEventWithPermission;
  if (typeof DOE.requestPermission !== "function") return true;
  try {
    return (await DOE.requestPermission()) === "granted";
  } catch {
    return false;
  }
}
