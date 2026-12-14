import type { CameraFeelSettings } from "@/lib/settings/player-settings";
import type { CameraMode } from "@/types/f1";
import { CAMERA_MODES, isChaseCameraMode } from "./camera-modes";

/**
 * The camera effects at speed the player turns up in Settings > Display > Camera (CameraFeelSettings): a wider field
 * of view, darker corners, a radial blur and more shake. Each is extra on top of what a view already does (the chase
 * cameras' own widening, the cockpit's own suspension shake), so at 0 every view is drawn exactly as before, and the
 * post effects skip their work (a uniform at 0, no pass of their own).
 *
 * They apply to the views on the car (the T-cam, the cockpit, the shoulder, the dash and the nose), and to the chase
 * cameras when the player asks for them there too. Never in a headset (the view must move only with the head) or on
 * three screens (the screens set the true field of view, and a vignette or blur centred on each screen would not be
 * centred on the driver).
 */

/** Field of view added at full speed with Speed FOV at 100 % (degrees) */
export const CAMERA_FEEL_FOV_MAX_DEG = 12;
/** Speeds (km/h) over which the speed effects ramp in: none below the first, full from the second */
const RAMP_KMH: readonly [number, number] = [60, 320];
/** The radial blur starts later: town speeds stay sharp */
const BLUR_RAMP_KMH: readonly [number, number] = [120, 330];

export interface CameraFeelFrame {
  /** Degrees added to the view's field of view */
  fovAddDeg: number;
  /** 0..1: the shake slider for this view (0: the view's own shake only) */
  shake: number;
  /** 0..1: the corners' darkening (1: the strongest the shader draws) */
  vignette: number;
  /** 0..1: the radial blur's length (1: the longest the shader draws) */
  radialBlur: number;
}

export const NO_CAMERA_FEEL: Readonly<CameraFeelFrame> = { fovAddDeg: 0, shake: 0, vignette: 0, radialBlur: 0 };

/** The views on the car: the player's FOV moves them (T-cam, cockpit, shoulder, dash), and the nose */
export function onCarView(mode: CameraMode): boolean {
  return CAMERA_MODES[mode].playerFov || mode === "nose";
}

const ramp = (v: number, [lo, hi]: readonly [number, number]) => {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/**
 * This frame's effects for `mode` at `speedKmh`, written into `out`. All zero where they don't apply (another view,
 * a headset, three screens, the menus).
 */
export function cameraFeelFrame(
  s: CameraFeelSettings,
  ctx: { mode: CameraMode; speedKmh: number; inVr: boolean; triple: boolean; menu: boolean },
  out: CameraFeelFrame
): CameraFeelFrame {
  const applies = !ctx.inVr && !ctx.triple && !ctx.menu && (onCarView(ctx.mode) || (s.outside && isChaseCameraMode(ctx.mode)));
  if (!applies || !(s.speedFov > 0 || s.vignette > 0 || s.radialBlur > 0 || s.shake > 0)) {
    out.fovAddDeg = 0;
    out.shake = 0;
    out.vignette = 0;
    out.radialBlur = 0;
    return out;
  }
  const kmh = Number.isFinite(ctx.speedKmh) ? Math.abs(ctx.speedKmh) : 0;
  const u = ramp(kmh, RAMP_KMH);
  out.fovAddDeg = s.speedFov * CAMERA_FEEL_FOV_MAX_DEG * u;
  out.shake = s.shake;
  out.vignette = s.vignette * u;
  out.radialBlur = s.radialBlur * ramp(kmh, BLUR_RAMP_KMH);
  return out;
}

/** Strongest extra pitch / roll from the speed buffet at full speed and Camera shake 100 % (rad) */
const BUFFET_RAD = 0.35 * (Math.PI / 180);
/** Strongest extra heave from the buffet (m) */
const BUFFET_HEAVE_M = 0.003;
/** Extra rattle while a wheel is on a kerb, at 120 km/h and over (rad) */
const KERB_RAD = 0.45 * (Math.PI / 180);
/** How much more of the view's own suspension shake 100 % adds (x the shake it has) */
export const CAMERA_FEEL_MICRO_GAIN = 1.5;

export interface CameraBuffetOutput {
  pitchRad: number;
  rollRad: number;
  heaveM: number;
}

/**
 * The shake the slider adds: a buffet that grows with the square of the speed and a rattle on the kerbs, from a few
 * incommensurate sines (12-24 Hz, so it reads as vibration rather than sway). Visual only, from the frame's time.
 * The same object is returned on every call.
 */
export function cameraBuffet(nowMs: number, speedKmh: number, onKerb: boolean, amount: number, out: CameraBuffetOutput): CameraBuffetOutput {
  if (!(amount > 0)) {
    out.pitchRad = 0;
    out.rollRad = 0;
    out.heaveM = 0;
    return out;
  }
  const t = nowMs * 0.001;
  const v = Math.min(1, Math.max(0, Math.abs(speedKmh) / 340));
  const buffet = v * v * amount;
  const kerb = onKerb ? Math.min(1, Math.abs(speedKmh) / 120) * amount : 0;
  const a = Math.sin(t * 2 * Math.PI * 12.7) * 0.6 + Math.sin(t * 2 * Math.PI * 19.3 + 1.3) * 0.4;
  const b = Math.sin(t * 2 * Math.PI * 15.1 + 2.1) * 0.55 + Math.sin(t * 2 * Math.PI * 23.9 + 0.4) * 0.45;
  const c = Math.sin(t * 2 * Math.PI * 17.7 + 0.9) * 0.6 + Math.sin(t * 2 * Math.PI * 21.1 + 2.6) * 0.4;
  out.pitchRad = a * (buffet * BUFFET_RAD + kerb * KERB_RAD * 0.5);
  out.rollRad = b * (buffet * BUFFET_RAD * 0.7 + kerb * KERB_RAD);
  out.heaveM = c * (buffet + kerb * 0.6) * BUFFET_HEAVE_M;
  return out;
}
