/**
 * The touch controls' driving help, as the serious mobile racers have it (Settings > Controls > Touch > Driving help):
 * the car accelerates on its own (auto accelerate) and brakes for the corners on its own (auto brake), so a player on
 * a phone can drive with the steering alone and add a brake press where they want one.
 *
 * Auto brake reads the braking guide the racing line is drawn from (speed-profile.ts `brakeEnvelopeMs`: the most speed
 * the car can carry at each point and still make the corners ahead) a moment ahead of the car, and presses the brake
 * by how far over it the car is. Low brakes lightly and late, so the player still brakes themselves and it only saves
 * a corner they misjudged; high brakes all the way down to the guide.
 *
 * Pure and windowless, so the verify suite (scripts/verify/verify-touch-drive-assist.ts) runs it on made-up corners.
 */
import type { TouchAutoBrake } from "@/lib/settings/player-settings";
import { sampleProfile } from "@/lib/sim/speed-profile";

export interface AutoBrakeTuning {
  /** How far ahead of the car the guide is read (s of travel at its speed): the brake's own reaction */
  leadS: number;
  /** The guide's speeds scaled by this before the car is held to them: under 1 keeps a margin for a tyre past its best */
  margin: number;
  /** Speed over the guide (m/s) that gives this level's full press */
  rampMs: number;
  /** The most this level presses (0..1) */
  maxBrake: number;
}

export const AUTO_BRAKE_TUNING: Record<Exclude<TouchAutoBrake, "off">, AutoBrakeTuning> = {
  // A light, late press: only a corner taken well too fast gets it (leaves room for non-factory ABS stopping distance)
  low: { leadS: 0.2, margin: 0.99, rampMs: 4, maxBrake: 0.6 },
  // All the braking the corner needs, a little early so the car turns in on the guide's speed
  high: { leadS: 0.3, margin: 0.97, rampMs: 2.5, maxBrake: 1 },
};

/** Under this speed (m/s) auto brake never presses: pulling away, the pit lane's crawl, a car turned round */
export const AUTO_BRAKE_MIN_SPEED_MS = 8;
/** An auto press at least this firm lifts auto accelerate (a lighter one rides on the throttle, as a left foot would) */
export const AUTO_BRAKE_LIFTS_AT = 0.05;

export interface AutoBrakeInput {
  level: TouchAutoBrake;
  /** The car's speed along the track (m/s) */
  speedMs: number;
  /** Where the car is along the lap (m) */
  sMeters: number;
  /** The guide's braking envelope round the lap (m/s, speed-profile.ts `BrakingGuide.brakeEnvelopeMs`); null without a guide */
  envelope: Float64Array | null;
  /** The lap's length (m) */
  totalLengthM: number;
}

/** How hard auto brake presses now (0..1) */
export function autoBrakeDemand({ level, speedMs, sMeters, envelope, totalLengthM }: AutoBrakeInput): number {
  if (level === "off" || !envelope?.length || !(totalLengthM > 0) || !(speedMs >= AUTO_BRAKE_MIN_SPEED_MS)) return 0;
  const tune = AUTO_BRAKE_TUNING[level];
  const limit = sampleProfile(envelope, sMeters + speedMs * tune.leadS, totalLengthM);
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  const over = speedMs - limit * tune.margin;
  if (over <= 0) return 0;
  return Math.min(tune.maxBrake, (over / tune.rampMs) * tune.maxBrake);
}

export interface AutoThrottleInput {
  on: boolean;
  /** The gear the car is in: auto accelerate leaves reverse to the throttle pedal */
  gear: number;
  /** The player is pressing a touch brake (slider or button) */
  playerBraking: boolean;
  /** Auto brake's press this frame */
  autoBrake: number;
}

/** Whether auto accelerate holds the throttle down this frame */
export function autoThrottleHeld({ on, gear, playerBraking, autoBrake }: AutoThrottleInput): boolean {
  return on && gear >= 0 && !playerBraking && autoBrake < AUTO_BRAKE_LIFTS_AT;
}
