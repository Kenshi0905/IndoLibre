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
  | { type: 'init'; car: 'road' | 'gt3'; spawn: Spawn; assist?: Assist; mode?: 'roam' | 'trial' }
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
  tick: number;
  /** Contact requires both a terrain probe hit and positive tyre load. */
  groundedWheels: number;
  /** Cumulative fixed steps since init/reset, including steps between IPC samples. */
  lostContactTicks: number;
  /** Fixed steps with at least one tyre over a non-road surface, e.g. terrain. */
  nonRoadTicks: number;
  /** The simulation is held until the car's footprint has collider coverage. */
  waiting: boolean;
}

export type DriveEvent = DriveState | { type: 'error'; message: string };
