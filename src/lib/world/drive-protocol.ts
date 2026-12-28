// SPDX-License-Identifier: AGPL-3.0-or-later
/** Positions are absolute metres. Heading is clockwise in radians, north along -Z. */
export interface Spawn {
  x: number;
  y: number;
  z: number;
  heading: number;
}

/** Non-indexed, tile-local XYZ triangles. Transfer the typed array buffers only once. */
export interface RoadLayer {
  triangles: Float32Array;
  surface: string;
  grip?: number;
  /** Circuit base collider (true) or overlaid surface classification mesh (false). */
  structural?: boolean;
}

export interface ColliderTile {
  id: string;
  /** Absolute world metres at the tile corner, not integer tile indices. */
  x: number;
  z: number;
  roads: RoadLayer[];
  walls: Float32Array;
}

export type Assist = 'casual' | 'standard' | 'full';
export type DriveCommand =
  | { type: 'init'; car: 'road' | 'gt3'; spawn: Spawn; assist?: Assist; mode?: 'roam' | 'trial'; diagnostics?: boolean }
  | ({ type: 'tile' } & ColliderTile)
  | { type: 'unload'; id: string }
  | {
      type: 'controls';
      steer: number;
      throttle: number;
      brake: number;
      source?: 'keyboard' | 'pad' | 'wheel';
      handbrake?: number;
    }
  | { type: 'pause'; paused: boolean }
  | { type: 'reset'; spawn?: Spawn };

/** Cumulative worker counters since init/reset. Wall time excludes pauses. */
export interface DriveTiming {
  ticks: number;
  elapsedMs: number;
  /** Budget discarded while waiting for missing colliders, at the backlog cap or on pause. */
  waitingMs: number;
  droppedMs: number;
  pauseRemainderMs: number;
  /** Monotonic wall cost of a single fixed tick including all four substeps. */
  tickMeanMs: number;
  tickP95Ms: number;
  tickP99Ms: number;
  tickMaxMs: number;
  /** Ticks costing more than their 2 ms simulation budget. */
  missedDeadlines: number;
  wakes: number;
  /** Absolute deviation of each unpaused wake interval from the worker timer. */
  jitterMeanMs: number;
  jitterP95Ms: number;
  jitterMaxMs: number;
  /** Whole extra timer periods in long intervals. This is distinct from dropped time. */
  missedWakes: number;
  /** Collider installs performed during this drive, excluding preloaded tiles. */
  tileInstalls: number;
  tileMaxMs: number;
  /** One-time construction and grounding, independent of control tick costs. */
  placementMs: number;
}

/** Per-corner wheel spin and toe/steer in radians, tyre bottom in body-local metres. */
export type WheelPose = [spinRad: number, steerRad: number, bottomM: number];
export type WheelPoses = [rf: WheelPose, lf: WheelPose, rr: WheelPose, lr: WheelPose];

/** Wheelbase midpoint, ground-relative model origin. Quaternion rotates local -Z to forward. */
export interface DriveState extends Spawn {
  type: 'state';
  quaternion: [number, number, number, number];
  speedKmh: number;
  rpm: number;
  gear: number;
  /** Normalized rack command, positive to the right. */
  steer: number;
  wheelSpin: number;
  /** Available once the worker has placed the vehicle. Older replays use wheelSpin. */
  wheels?: WheelPoses;
  tick: number;
  /** Contact requires both a terrain probe hit and positive tyre load. */
  groundedWheels: number;
  /** Cumulative fixed steps since init/reset, including steps between IPC samples. */
  lostContactTicks: number;
  /** Fixed steps with at least one tyre over a non-road surface, e.g. terrain. */
  nonRoadTicks: number;
  /** The simulation is held until the car's footprint has collider coverage. */
  waiting: boolean;
  /** Only present when diagnostics were explicitly requested at initialization. */
  timing?: DriveTiming;
}

export type DriveEvent = DriveState | { type: 'error'; message: string };
