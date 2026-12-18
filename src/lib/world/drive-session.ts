// SPDX-License-Identifier: AGPL-3.0-or-later
import { CatmullRomCurve3, Quaternion, Vector3 } from 'three';
import { createTrackSampleBuffer, type BuiltTrackData } from '../track-data';
import { F12026CarSim } from '../sim/f12026-car/F12026CarSim';
import { keyboardRampScales } from '../input/keyboard-steer';
import { SUZUKI_LIANA_SIM_PROFILE } from '../sim/road/SuzukiLianaSim';
import { LC_GT3_SIM_PROFILE } from '../sim/gt3/LcGt3Sim';
import { VehiclePhysics } from '../sim/f12026-car/VehiclePhysics';
import { createGroundHit } from '../sim/f12026-car/TrackColliderQuery';
import { SpatialChunkColliderRegistry } from '../sim/f12026-car/SpatialChunkColliderRegistry';
import type { Assist, DriveCommand, DriveState, Spawn } from './drive-protocol';

const DT = VehiclePhysics.FIXED_DT;
const DT_MS = DT * 1000;
const MAX_BACKLOG_MS = 100;
const HALF_TURN = new Quaternion(0, 1, 0, 0);
const PRESET = { casual: 'assisted', standard: 'semi_pro', full: 'pro' } as const;
type Controls = Extract<DriveCommand, { type: 'controls' }>;
type Sim = F12026CarSim;
const RELEASED: Controls = { type: 'controls', steer: 0, throttle: 0, brake: 0 };

/**
 * The shared car adapter requires a reference for its lap bookkeeping and
 * rescue height. Hold lap progress at zero in free roam. Only the initial
 * factory setup sees the flat reference, before setGround and restorePose.
 * No track search, generated reference geometry, or control from a race AI.
 */
function reference(spawn: Spawn): BuiltTrackData {
  const count = 64,
    spacing = 5;
  const fx = Math.sin(spawn.heading),
    fz = -Math.cos(spawn.heading);
  const samples = Array.from({ length: count }, (_, i) => {
    const p = createTrackSampleBuffer();
    p.index = i;
    p.s = i * spacing;
    p.t = i / count;
    p.tangent.set(fx, 0, fz);
    p.binormal.set(-fz, 0, fx);
    p.position.set(spawn.x + fx * p.s, spawn.y, spawn.z + fz * p.s);
    (p.racingLinePos ??= new Vector3()).copy(p.position);
    p.optimalSpeedKmh = p.brakeLimitKmh = 100;
    return p;
  });
  const sample = samples[0];
  const location = { i0: 0, i1: 1, s: 0, t: 0, lateralH: 0 };
  const projection = { sample, s: 0, lateralOffset: 0, distSq: 0 };
  return {
    id: 'cuttack-free-roam',
    baseAltitudeM: 36,
    totalLengthM: count * spacing,
    samples,
    spawnGrid: [
      {
        slot: 0,
        s: 0,
        lateral: 0,
        yawRad: Math.PI - spawn.heading,
        position: [spawn.x, spawn.y, spawn.z],
        forward: [fx, 0, fz],
      },
    ],
    spline: new CatmullRomCurve3(samples.map((s) => s.position)),
    getSampleAtDistance: () => sample,
    locateWorldPoint: () => location,
    projectWorldToTrack: () => projection,
  };
}

function clamp(value: number, min = 0): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(min, value)) : 0;
}

/** Synchronous worker core, also used in the headless regression tests. */
export class DriveSession {
  readonly chunks = new SpatialChunkColliderRegistry();
  private readonly ground = createGroundHit();
  private readonly forward = new Vector3();
  private readonly body = new Vector3();
  private readonly rotation = new Quaternion();
  private sim?: Sim;
  private track?: BuiltTrackData;
  private spawn?: Spawn;
  private car: 'road' | 'gt3' = 'road';
  private assist: Assist = 'standard';
  private quickLaunch = false;
  private controls: Controls = RELEASED;
  private paused = false;
  private waiting = true;
  private ticks = 0;
  private groundedWheels = 0;
  private lostContactTicks = 0;
  private nonRoadTicks = 0;
  private budgetMs = 0;
  private reverseHold = 0;

  command(msg: DriveCommand): void {
    switch (msg.type) {
      case 'init':
        this.car = msg.car;
        this.assist = msg.assist ?? 'standard';
        this.quickLaunch = msg.mode === 'roam' && this.assist === 'casual';
        this.paused = false;
        this.ticks = 0;
        this.reset(msg.spawn);
        break;
      case 'tile':
        this.chunks.install(msg);
        break;
      case 'unload':
        this.chunks.unload(msg.id);
        break;
      case 'reset':
        this.reset(msg.spawn ?? this.spawn);
        break;
      case 'controls':
        this.controls = {
          ...msg,
          steer: clamp(msg.steer, -1),
          throttle: clamp(msg.throttle),
          brake: clamp(msg.brake),
          handbrake: clamp(msg.handbrake ?? 0),
        };
        break;
      case 'pause':
        this.paused = msg.paused;
        this.budgetMs = 0;
        if (msg.paused) {
          this.controls = RELEASED;
          this.reverseHold = 0;
        }
        break;
    }
  }

  private reset(spawn?: Spawn): void {
    if (!spawn || ![spawn.x, spawn.y, spawn.z, spawn.heading].every(Number.isFinite))
      throw new Error('Invalid free roam spawn');
    this.spawn = { ...spawn };
    this.sim = undefined;
    this.track = undefined;
    this.waiting = true;
    this.groundedWheels = this.lostContactTicks = this.nonRoadTicks = 0;
    this.budgetMs = this.reverseHold = 0;
    this.controls = RELEASED;
  }

  private place(spawn: Spawn): void {
    const track = reference(spawn);
    const profile = this.car === 'road' ? SUZUKI_LIANA_SIM_PROFILE : LC_GT3_SIM_PROFILE;
    const { config } = profile;
    // Casual free roam gets more low-end torque. Fade it out before peak power
    // and leave the shared car data and competitive time trials untouched.
    const gain = this.car === 'road' ? 0.42 : 0.16;
    const sim = new F12026CarSim(track, null, this.quickLaunch ? {
      ...profile,
      config: {
        ...config,
        engine: {
          ...config.engine,
          powerCurve: config.engine.powerCurve.map(([rpm, kw]): [number, number] =>
            [rpm, kw * (1 + gain * clamp((5000 - rpm) / 2500))]),
        },
      },
    } : profile);
    const settings = sim.steeringAssist.settings;
    settings.keyboard = { ...settings.keyboard, ...keyboardRampScales(0.17, 0.10, 1.4) };
    sim.assistPreset = PRESET[this.assist];
    sim.vehicle.setGround(this.chunks);
    sim.vehicle.setWalls(this.chunks);
    // An underpass waypoint must stay on its deck even though reset normally
    // casts the first probe from 10 km above the road.
    this.chunks.placementCeiling = spawn.y + 2;
    try {
      if (!this.chunks.query(spawn.x, spawn.z, Infinity, this.ground))
        throw new Error('No ground below free roam spawn');
      sim.restorePose({ x: spawn.x, z: spawn.z, yawRad: Math.PI - spawn.heading, speedMs: 0 });
    } finally {
      this.chunks.placementCeiling = Infinity;
    }
    this.track = track;
    this.sim = sim;
  }

  private step(sim: Sim): void {
    const { source, steer, throttle, brake, handbrake } = this.controls;
    const backing = sim.vehicle.gear < 0;
    const stopped = sim.vehicle.speedMs < 0.4;
    this.reverseHold = stopped && !backing && brake > 0.2 && throttle < 0.05 ? this.reverseHold + DT : 0;
    const changeToDrive = backing && stopped && throttle > 0.05;
    const selectGear = changeToDrive ? 1 : this.reverseHold >= 0.20 ? -1 : undefined;
    const reverse = selectGear !== undefined ? selectGear < 0 : backing;

    // Keep the engine's emergency rescue reference on a recent supported pose,
    // including the DEM's local elevation instead of the altitude at session start.
    if (this.track && this.ticks % 50 === 0 && sim.vehicle.wheels.every((w) => w.grounded)) {
      const p = this.track.samples[0];
      p.position.copy(sim.worldPosition);
      p.tangent.set(0, 0, 1).applyQuaternion(sim.worldQuaternion);
    }

    sim.step(DT, {
      throttle: reverse ? brake : throttle,
      brake: reverse ? throttle : brake,
      handbrake,
      selectGear,
      kbSteer: source === 'keyboard' ? steer : undefined,
      padSteer: source === 'pad' || !source ? steer : undefined,
      analogSteer: source === 'wheel' ? steer : undefined,
      steerRim: source === 'wheel',
    });
    // Probe hits alone can include terrain below a deck or an unloaded tyre.
    // Count every 2 ms integration step, even if no pose is published this step.
    let contacts = 0, nonRoad = false;
    for (const wheel of sim.vehicle.wheels) {
      if (wheel.grounded && wheel.fz > 0) contacts++;
      if (wheel.grounded && wheel.ground.surface !== 'road') nonRoad = true;
    }
    this.groundedWheels = contacts;
    if (contacts < 4) this.lostContactTicks++;
    if (nonRoad) this.nonRoadTicks++;
    this.ticks++;
  }

  /** Time comes exclusively from the worker's monotonic clock. */
  advance(elapsedMs: number): void {
    if (!this.spawn || this.paused) return;
    this.budgetMs = Math.min(MAX_BACKLOG_MS, this.budgetMs + Math.max(0, elapsedMs));
    while (this.budgetMs + 1e-8 >= DT_MS) {
      const p = this.sim?.vehicle.position ?? this.spawn;
      this.waiting = !this.chunks.covers(p.x, p.z);
      if (this.waiting) {
        this.budgetMs = 0;
        return;
      }
      if (!this.sim) this.place(this.spawn);
      this.step(this.sim!);
      this.budgetMs -= DT_MS;
    }
  }

  snapshot(): DriveState | undefined {
    const spawn = this.spawn;
    if (!spawn) return;
    const sim = this.sim;
    if (!sim)
      return {
        type: 'state',
        ...spawn,
        tick: this.ticks,
        groundedWheels: this.groundedWheels,
        lostContactTicks: this.lostContactTicks,
        nonRoadTicks: this.nonRoadTicks,
        speedKmh: 0,
        rpm: 0,
        gear: 1,
        quaternion: [0, -Math.sin(spawn.heading / 2), 0, Math.cos(spawn.heading / 2)],
        wheelSpin: 0,
        steer: 0,
        waiting: true,
      };
    const forward = this.forward.set(0, 0, 1).applyQuaternion(sim.worldQuaternion);
    // LibreCorsa places the pose under the centre of gravity, nose along +Z.
    // Both generated meshes are centred halfway between their axles.
    const pos = this.body
      .copy(sim.worldPosition)
      .addScaledVector(forward, (sim.cgToFrontAxleM - sim.cgToRearAxleM) / 2);
    const q = this.rotation.copy(sim.worldQuaternion).multiply(HALF_TURN);
    return {
      type: 'state',
      x: pos.x,
      y: pos.y,
      z: pos.z,
      quaternion: [q.x, q.y, q.z, q.w],
      heading: Math.atan2(forward.x, -forward.z),
      speedKmh: Math.abs(sim.vxMs) * 3.6,
      rpm: sim.telemetry.rpm,
      gear: sim.vehicle.gear,
      steer: sim.steerAngleNorm,
      wheelSpin: sim.wheelRotationRad,
      tick: this.ticks,
      groundedWheels: this.groundedWheels,
      lostContactTicks: this.lostContactTicks,
      nonRoadTicks: this.nonRoadTicks,
      waiting: this.waiting,
    };
  }
}
