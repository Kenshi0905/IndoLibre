/**
 * Keyboard steering. A key is all or nothing, so it is not sent to the rack: its direction goes to the car's steering
 * assist (steering-assist.ts), which ramps it along an S-curve to the angle that holds the front tyres at their grip
 * (on turn-in and on the brakes as well as mid-corner), self-aligns the car when the key is let go and caps a
 * countersteer. A held key used to ramp in a straight line to a fixed angle worked out for steady cornering: on turn-in
 * and under braking that angle was past the fronts' grip, so they scrubbed and overheated (#64), and a tap was a
 * large share of the limit.
 *
 * Each car steers in along its own curve (`KeyboardSteerProfile`): how quickly a held key turns it in at low speed and
 * at high speed, and how quickly the steering lets go. The player's ramp times and steering sensitivity (Keyboard feel)
 * scale that curve, for every car alike.
 */

/** Default time settings for keyboard steering out of centre, and back to centre (s) */
export const KB_STEER_RISE_S = 0.22;
export const KB_STEER_RETURN_S = 0.14;

/**
 * The player's keyboard steering sensitivity: a multiplier on how quickly a held key steers in, through both of the
 * assist's stages (the key's ramp and the smoother after it), so under 1 a key builds the steering up more gradually
 * and a tap asks for less. The return to centre is left alone (it has its own time). 1 = each car's own curve
 */
export const KB_STEER_SENSITIVITY_DEFAULT = 1;
export const KB_STEER_SENSITIVITY_MIN = 0.5;
export const KB_STEER_SENSITIVITY_MAX = 1.5;

/**
 * The assist's keyboard ramp speeds for the player's ramp times (1 = the defaults; a shorter time = quicker) and
 * steering sensitivity (held to its range; anything else is 1)
 */
export function keyboardRampScales(riseS: number, returnS: number, sensitivity: number = KB_STEER_SENSITIVITY_DEFAULT): { riseScale: number; returnScale: number; sensitivity: number } {
  const scale = (def: number, s: number) => (Number.isFinite(s) && s > 0 ? def / s : 1);
  return {
    riseScale: scale(KB_STEER_RISE_S, riseS),
    returnScale: scale(KB_STEER_RETURN_S, returnS),
    sensitivity: Number.isFinite(sensitivity) ? Math.min(KB_STEER_SENSITIVITY_MAX, Math.max(KB_STEER_SENSITIVITY_MIN, sensitivity)) : KB_STEER_SENSITIVITY_DEFAULT,
  };
}

/**
 * A car's own keyboard steering, as speeds relative to the keyboard's base ramp (1 = the base, > 1 quicker). The
 * steer-in speed moves from `lowSpeedRate` to `highSpeedRate` between `KB_LOW_SPEED_MS` and `KB_HIGH_SPEED_MS`.
 */
export interface KeyboardSteerProfile {
  /** Steer-in speed of a held key in slow corners */
  lowSpeedRate: number;
  /** Steer-in speed at high speed */
  highSpeedRate: number;
  /** Return-to-centre speed once the key is let go */
  returnRate: number;
}

/** The base ramp at every speed */
export const NEUTRAL_KEYBOARD_STEER: KeyboardSteerProfile = { lowSpeedRate: 1, highSpeedRate: 1, returnRate: 1 };

/**
 * A car without a curve of its own (the classics, the karts): the GT and touring cars' steer-in (1.18 in slow corners,
 * 0.78 at speed) with the road cars' quicker return (1.1). Such a car had the base ramp at every speed, so at 200 km/h
 * a key steered it in as quickly as at 60: all or nothing at speed, where every car with a curve builds up slower
 */
export const DEFAULT_KEYBOARD_STEER: KeyboardSteerProfile = { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.1 };

/**
 * The 2026 open-wheelers (the Prototype on both engines, the f12026-car): quicker into slow corners (half the grip
 * limit ≈267 ms after the key at 40–70 km/h instead of ≈333, the yaw ≈100 ms sooner) and gentler at speed, where a
 * downforce car answers fastest (a 90 ms tap at 250 km/h ≈0.75 g instead of ≈1.1, the yaw ≈90 ms later). The return
 * is the base one.
 */
export const OPEN_WHEEL_KEYBOARD_STEER: KeyboardSteerProfile = { lowSpeedRate: 1.3, highSpeedRate: 0.8, returnRate: 1 };

/** Speeds the car's curve moves between its slow-corner and its high-speed steer-in (m/s) */
export const KB_LOW_SPEED_MS = 60 / 3.6;
export const KB_HIGH_SPEED_MS = 200 / 3.6;

/** The car's steer-in speed at `speedMs`: eased between its slow-corner and high-speed rates (geometric blend) */
export function keyboardSteerSpeedRate(profile: KeyboardSteerProfile, speedMs: number): number {
  const { lowSpeedRate: lo, highSpeedRate: hi } = profile;
  if (lo === hi) return lo;
  const u = Math.min(1, Math.max(0, (speedMs - KB_LOW_SPEED_MS) / (KB_HIGH_SPEED_MS - KB_LOW_SPEED_MS)));
  const s = u * u * (3 - 2 * u);
  return lo * Math.pow(hi / lo, s);
}
