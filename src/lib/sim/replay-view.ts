/**
 * What the replay's HUD shows for the car it follows (#384): its speed, gear and inputs at the replay's time, its race
 * position from the recorded race distances, and its last few seconds of throttle, brake and steering.
 */
import type { ReplayFrame } from "./lap-types";

/** Seconds of throttle, brake and steering the replay HUD draws */
export const REPLAY_TRACE_S = 5;
/** Samples it holds at most: the recording's 20 Hz over REPLAY_TRACE_S */
export const REPLAY_TRACE_MAX = 100;

/** The followed car at the replay's time, for the replay HUD */
export interface ReplayCarView {
  id: string;
  speedKmh: number;
  /** null: guessed from the speed (a remote player's packets carry no gear), so not shown */
  gear: number | null;
  rpm: number | null;
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** Road-wheel angle over the lock, −1..1 */
  steer: number;
  /** Place in the race by distance (1: leading); null outside a race */
  position: number | null;
  /** Cars placed (those with a race distance in the frame) */
  of: number;
  pit: boolean;
  offTrack: boolean;
  /** [age (s before now), throttle, brake, steer] per sample, oldest first: the first `traceCount` of them */
  trace: Float32Array;
  traceCount: number;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/**
 * The car `carId` in a replay frame, with `trace` (filled by `ReplayBuffer.inputTrace`) for its last seconds of inputs.
 * Its position counts the frame's cars with a race distance (an AI or online race's); null when it has none
 */
export function replayCarView(frame: ReplayFrame, carId: string, trace: Float32Array, traceCount: number): ReplayCarView | null {
  const car = frame.cars.find((c) => c.id === carId);
  if (!car) return null;
  let position: number | null = null;
  let of = 0;
  if (car.distM !== undefined) {
    let ahead = 0;
    for (const c of frame.cars) {
      if (c.distM === undefined) continue;
      of++;
      if (c.distM > car.distM) ahead++;
    }
    position = ahead + 1;
  }
  const guessed = car.gearEstimated === true;
  return {
    id: car.id,
    speedKmh: Number.isFinite(car.speedKmh) ? Math.max(0, car.speedKmh) : 0,
    gear: guessed || !Number.isFinite(car.gear) ? null : Math.round(car.gear),
    rpm: guessed || !Number.isFinite(car.rpm) ? null : Math.max(0, car.rpm),
    throttle: clamp01(car.throttle),
    brake: clamp01(car.brake),
    steer: Number.isFinite(car.steer) ? Math.max(-1, Math.min(1, car.steer)) : 0,
    position,
    of,
    pit: car.pit === true,
    offTrack: car.offTrack === true,
    trace,
    traceCount,
  };
}
