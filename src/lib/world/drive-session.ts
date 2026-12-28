// SPDX-License-Identifier: AGPL-3.0-or-later
import { CatmullRomCurve3, Quaternion, Vector3 } from 'three';
import { createTrackSampleBuffer, type BuiltTrackData } from '../track-data';
import { F12026CarSim as Sim } from '../sim/f12026-car/F12026CarSim';
import { keyboardRampScales } from '../input/keyboard-steer';
import { SUZUKI_LIANA_SIM_PROFILE } from '../sim/road/SuzukiLianaSim';
import { LC_GT3_SIM_PROFILE } from '../sim/gt3/LcGt3Sim';
import { VehiclePhysics } from '../sim/f12026-car/VehiclePhysics';
import { createGroundHit } from '../sim/f12026-car/TrackColliderQuery';
import { SpatialChunkColliderRegistry } from '../sim/f12026-car/SpatialChunkColliderRegistry';
import { DriveProfile } from './drive-profile';
import type { Assist, DriveCommand, DriveState, Spawn, WheelPose } from './drive-protocol';

const DT = VehiclePhysics.FIXED_DT;
const DT_MS = DT * 1000;
const MAX_BACKLOG_MS = 100;
const HALF_TURN = new Quaternion(0, 1, 0, 0);
const PRESET = { casual: 'assisted', standard: 'semi_pro', full: 'pro' } as const;
type Controls = Extract<DriveCommand, { type: 'controls' }>;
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

function wheelPose(sim: Sim, corner: number): WheelPose {
  // The adapter and models put the right wheel first on each axle, the rigid body puts the left first.
  const tyre = sim.tyreVisuals[corner];
  return [tyre.spinRad ?? sim.wheelRotationRad, sim.vehicle.wheels[corner ^ 1].steerRad, tyre.contactInCar?.y ?? 0];
}

/** Synchronous worker core, also used in the headless regression tests. */
export class DriveSession {
  constructor(readonly chunks = new SpatialChunkColliderRegistry()) {}
  private readonly ground = createGroundHit();
  private readonly forward = new Vector3();
  private readonly body = new Vector3();
  private readonly rotation = new Quaternion();
  private sim?: Sim;
  private track?: BuiltTrackData;
  private spawn?: Spawn;
  private car: 'road' | 'gt3' = 'road';
  private assist: Assist = 'standard';
  private mode?: 'roam' | 'trial';
  private controls: Controls = RELEASED;
  // The simulator reads the packet synchronously. Reuse the adapter object
  // across fixed steps, including multi-step wakes on busy browsers.
  private readonly input: Parameters<Sim['step']>[1] = {};
  private paused = false;
  private waiting = true;
  private ticks = 0;
  private groundedWheels = 0;
  private lostContactTicks = 0;
  private nonRoadTicks = 0;
  private budgetMs = 0;
  private reverseHold = 0;
  private spawnHold = false;
  private profile?: DriveProfile;

  command(msg: DriveCommand): void {
    switch (msg.type) {
      case 'init':
        this.car = msg.car;
        this.assist = msg.assist ?? 'standard';
        this.mode = msg.mode;
        this.paused = false;
        this.ticks = 0;
        this.reset(msg.spawn);
        this.profile = msg.diagnostics ? new DriveProfile() : undefined;
        break;
      case 'tile': {
        const start = this.profile ? performance.now() : 0;
        this.chunks.install(msg);
        if (this.profile) this.profile.tile(performance.now() - start);
        break;
      }
      case 'unload':
        this.chunks.unload(msg.id);
        break;
      case 'reset':
        this.reset(msg.spawn ?? this.spawn);
        if (this.profile) this.profile = new DriveProfile();
        break;
      case 'controls':
        if (this.paused) break;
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
        if (this.profile) this.profile.pauseRemainderMs += Math.max(0, this.budgetMs);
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
    this.spawnHold = this.mode === 'roam';
    this.controls = RELEASED;
  }

  private place(spawn: Spawn): void {
    const start = this.profile ? performance.now() : 0;
    const track = reference(spawn);
    const profile = this.car === 'road' ? SUZUKI_LIANA_SIM_PROFILE : LC_GT3_SIM_PROFILE;
    const { config } = profile;
    // Only casual free roam gets extra launch torque. Fade it out before peak
    // power and leave the shared engine tables and trial sessions untouched.
    const gain = this.car === 'road' ? 0.42 : 0.16;
    const sim = new Sim(track, null, this.mode === 'roam' && this.assist === 'casual' ? {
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
    if (this.mode === 'roam') {
      const settings = sim.steeringAssist.settings;
      settings.keyboard = { ...settings.keyboard, ...keyboardRampScales(0.17, 0.10, 1.4) };
    }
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
    if (this.profile) this.profile.placementMs = performance.now() - start;
  }

  /** The real-time worker starts its clock after this one-off cold construction.
   * Headless replays may still place lazily from their explicit time budget. */
  prepare(prime = false): boolean {
    if (this.sim || !this.spawn || this.paused || !this.chunks.covers(this.spawn.x, this.spawn.z))
      return false;
    // Moving tyres and the drivetrain exercise different paths from a
    // stationary car. Compile them before the first real-time wake. Only
    // the read-only collider index is shared with the disposable car.
    if (prime) {
      const cold = new DriveSession(this.chunks);
      cold.command({type:'init', car:this.car, mode:this.mode, assist:this.assist, spawn:this.spawn});
      cold.command({type:'controls', source:'pad', throttle:.58, steer:.025, brake:0});
      for (let j=0; j<16; ++j) cold.advance(100);
    }
    this.place(this.spawn);
    if (this.profile) this.profile.waitingMs += this.budgetMs;
    this.budgetMs = 0;
    return true;
  }

  private step(sim: Sim): void {
    const { source, steer, throttle, brake, handbrake } = this.controls;
    const backing = sim.vehicle.gear < 0;
    const stopped = sim.vehicle.speedMs < 0.4;
    // On a graded spawn, keep the service brakes applied until the first
    // pedal input. Space alone cannot hold a GT3 without a handbrake.
    // Keep automatic braking out of the driver's reverse request.
    if (throttle > 0.01 || brake > 0.01) this.spawnHold = false;
    this.reverseHold = stopped && !backing && brake > 0.2 && throttle < 0.05 ? this.reverseHold + DT : 0;
    const changeToDrive = backing && stopped && throttle > 0.05;
    const selectGear = changeToDrive ? 1 : this.reverseHold >= (this.mode === 'trial' ? 0.35 : 0.20) ? -1 : undefined;
    const reverse = selectGear !== undefined ? selectGear < 0 : backing;
    // A pedal and Space may overlap during a hill start. Release only the
    // extra service brake on throttle demand, preserving the native handbrake.
    const drivePedal = reverse ? brake : throttle;
    const parked = this.spawnHold ||
      (this.mode === 'roam' && stopped && drivePedal <= 0.01 && (handbrake ?? 0) > 0.5);

    // Keep the engine's emergency rescue reference on a recent supported pose,
    // including the DEM's local elevation instead of the altitude at session start.
    if (this.track && this.ticks % 50 === 0 && sim.vehicle.wheels.every((w) => w.grounded)) {
      const p = this.track.samples[0];
      p.position.copy(sim.worldPosition);
      p.tangent.set(0, 0, 1).applyQuaternion(sim.worldQuaternion);
    }

    const input = this.input;
    input.throttle = drivePedal;
    input.brake = parked ? 1 : reverse ? throttle : brake;
    input.handbrake = handbrake;
    input.selectGear = selectGear;
    input.kbSteer = source === 'keyboard' ? steer : undefined;
    input.padSteer = source === 'pad' || !source ? steer : undefined;
    input.analogSteer = source === 'wheel' ? steer : undefined;
    input.steerRim = source === 'wheel';
    sim.step(DT, input);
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
    const profile = this.profile;
    const requested = this.budgetMs + Math.max(0, elapsedMs);
    this.budgetMs = Math.min(MAX_BACKLOG_MS, requested);
    if (profile) profile.wake(Math.max(0, elapsedMs), requested - this.budgetMs);
    while (this.budgetMs + 1e-8 >= DT_MS) {
      const p = this.sim?.vehicle.position ?? this.spawn;
      this.waiting = !this.chunks.covers(p.x, p.z);
      if (this.waiting) {
        if (profile) profile.waitingMs += this.budgetMs;
        this.budgetMs = 0;
        return;
      }
      if (!this.sim) this.place(this.spawn);
      const start = profile ? performance.now() : 0;
      this.step(this.sim!);
      if (profile) profile.tick(performance.now() - start, DT_MS);
      this.budgetMs -= DT_MS;
    }
  }

  snapshot(): DriveState | undefined {
    const state = this.pose();
    if (state && this.profile) state.timing = this.profile.snapshot();
    return state;
  }

  private pose(): DriveState | undefined {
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
      wheels: [wheelPose(sim, 0), wheelPose(sim, 1), wheelPose(sim, 2), wheelPose(sim, 3)],
      tick: this.ticks,
      groundedWheels: this.groundedWheels,
      lostContactTicks: this.lostContactTicks,
      nonRoadTicks: this.nonRoadTicks,
      waiting: this.waiting,
    };
  }
}
