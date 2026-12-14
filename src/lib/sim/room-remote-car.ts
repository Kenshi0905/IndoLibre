/**
 * Another player's car as a room's AI field sees it (room-ai.ts): a stand-in whose pose is set each frame from where
 * the player is drawn, with the speeds, track position and pedals the AI's racecraft reads of a car. It is never
 * stepped, placed or touched by the field: contact with it is each side's own (`resolvePlayerVsRemoteCar`).
 */
import * as THREE from 'three';
import type { BuiltTrackData } from '@/lib/track-data';
import type { CarTelemetry, RacingLineId, TireCompound, VehicleModelId } from '@/types/f1';
import { GGV_TABLES } from './ai/ggv';
import { racingLineOfVehicle } from './own-pace';
import type { SimulatorCar } from './simulator-car';
import type { RoomRemoteInput } from './ai-opponents';

const _fwd = new THREE.Vector3();
const _left = new THREE.Vector3();

/** The parts of a car the AI field reads of another car; everything that would move or place it does nothing */
export class RoomRemoteSim {
  readonly telemetry = {
    speedKmh: 0,
    speedMs: 0,
    throttle: 0,
    brake: 0,
    pitLane: false,
    longitudinalG: 0,
    rpm: 0,
    gear: 1,
  } as unknown as CarTelemetry;
  readonly worldPosition = new THREE.Vector3();
  readonly worldQuaternion = new THREE.Quaternion();
  readonly worldVelocity = new THREE.Vector3();
  readonly wheels = [] as unknown as SimulatorCar['wheels'];
  sMeters = 0;
  lateralOffsetM = 0;
  vxMs = 0;
  vyMs = 0;
  yawRateRadS = 0;
  steerAngleNorm = 0;
  aiAutopilot = false;
  tireCompound: TireCompound = 'medium';
  readonly racingLineId: RacingLineId;
  private placed = false;

  constructor(
    private readonly track: BuiltTrackData,
    readonly vehicleId: VehicleModelId | undefined,
  ) {
    // Its model's own line where this game knows the model (its pace and hazards are judged by it), the F1 line otherwise
    this.racingLineId = vehicleId && Object.hasOwn(GGV_TABLES, vehicleId) ? racingLineOfVehicle(vehicleId) : 'f1';
  }

  /** Where the car is drawn now */
  setPose(p: RoomRemoteInput): void {
    this.worldPosition.copy(p.position);
    this.worldQuaternion.copy(p.quaternion);
    this.worldVelocity.copy(p.linearVelocity);
    const proj = this.track.projectWorldToTrack(p.position.x, p.position.z, this.placed ? this.sMeters : undefined);
    this.placed = true;
    this.sMeters = proj.s;
    this.lateralOffsetM = proj.lateralOffset;
    // Model +Z is the nose, +X its left
    _fwd.set(0, 0, 1).applyQuaternion(p.quaternion);
    _left.set(1, 0, 0).applyQuaternion(p.quaternion);
    this.vxMs = p.linearVelocity.dot(_fwd);
    this.vyMs = p.linearVelocity.dot(_left);
    this.yawRateRadS = p.yawRateRadS;
    const t = this.telemetry as unknown as Record<string, number | boolean>;
    t.speedKmh = p.speedKmh;
    t.speedMs = p.speedKmh / 3.6;
    t.throttle = p.throttle;
    t.brake = p.brake;
    t.pitLane = p.pitLane;
  }

  /** The field never moves another player's car */
  step(): void {}
  resetToStartGrid(): void {}
  teleportToDistance(): void {}
  teleportToTurn(): void {}
}

/** The stand-in as the field takes it (it reads only what RoomRemoteSim has) */
export const asFieldCar = (sim: RoomRemoteSim): SimulatorCar => sim as unknown as SimulatorCar;
