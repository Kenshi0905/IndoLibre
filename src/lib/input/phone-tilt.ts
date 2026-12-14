/**
 * The phone's own tilt steering a controller player's car (#399). A phone clamped in a telescopic controller (Razer
 * Kishi, Backbone, GameSir) tilts with it, and those controllers have no gyro of their own: the phone's motion sensor
 * steers, held the same way as touch tilt in landscape, so the same angle math, orientation handling and settings
 * (tilt-steer.ts, Settings > Controls > Touch > Tilt steering) apply. It runs on its own, not in the touch overlay, as
 * a controller player usually has the overlay off.
 *
 * The frame loop sets it wanted every frame from the setting and asks it for the steering while a controller drives
 * (device-input.ts). iOS sends tilt only after the player allows it, and asks only on a tap: the setting's own switch
 * asks, and while it is wanted with no reading yet the next tap anywhere asks, as the touch overlay's first tap does.
 */
import { TiltTracker, type TiltTrackerTuning } from "./tilt-steer";
import { currentSensorFrameAngle, requestTiltPermission, tiltNeedsPermission } from "./touch-input";

const tracker = new TiltTracker();
let listening = false;
/** iOS: a tap is waited for to ask for motion access (once per page) */
let permissionArmed = false;

function onReading(ev: DeviceOrientationEvent): void {
  tracker.reading(ev.beta, ev.gamma, currentSensorFrameAngle(), performance.now());
}

/** A tap is a gesture iOS shows its prompt to (the lift, not the press): asked then, unless tilt already arrives */
function onTap(): void {
  window.removeEventListener("pointerup", onTap, { capture: true });
  // Switched off before the tap: the next switch on waits for one again
  if (!listening) permissionArmed = false;
  else if (!tracker.heard()) void requestTiltPermission();
}

export const phoneTilt = {
  /** On or off, from the setting (the frame loop sets it every frame): listens for the motion sensor while on */
  setWanted(on: boolean): void {
    if (typeof window === "undefined" || !("DeviceOrientationEvent" in window)) return;
    if (on === listening) return;
    listening = on;
    if (on) {
      window.addEventListener("deviceorientation", onReading);
      if (!permissionArmed && tiltNeedsPermission()) {
        permissionArmed = true;
        window.addEventListener("pointerup", onTap, { capture: true });
      }
    } else {
      window.removeEventListener("deviceorientation", onReading);
      tracker.forget();
    }
  },
  /** A drive starts or resumes: with no straight ahead saved, how the phone is held now becomes it */
  restart(): void {
    tracker.restart();
  },
  /** Steering −1..1 from the phone's tilt with the touch tilt's settings; null until a reading has come */
  steer(tuning: TiltTrackerTuning): number | null {
    return listening ? tracker.steer(tuning) : null;
  },
};
