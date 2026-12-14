/**
 * The GT-Like start camera's shot (show/start-camera.ts times it): while the grid waits, the camera moves round the
 * player's car from ahead of its nose, over its side and round to behind it, rising as it passes the side so it clears
 * the cars on the next grid slots, and looking at the car all the way. With reduced motion it holds one three-quarter
 * view. A visual only.
 */
import * as THREE from "three";
import type { StartCameraShot } from "@/lib/show/start-camera";

export interface StartOrbitCar {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

/** The shot's field of view (degrees) */
export const START_ORBIT_FOV_DEG = 40;
/** Where the move starts and ends round the car (degrees from its nose, towards its right) */
const FROM_DEG = 28;
const TO_DEG = 172;
/** Distance from the car's centre (m): closer at the nose, further out behind */
const RADIUS_FROM_M = 4.6;
const RADIUS_TO_M = 5.6;
/** Height over the car's floor (m): low at both ends, over the neighbours' roofs at the side */
const HEIGHT_LOW_M = 0.95;
const HEIGHT_SIDE_M = 2.3;
/** Where it looks: over the car's centre, a little ahead (m) */
const LOOK_UP_M = 0.45;
const LOOK_AHEAD_M = 0.35;

const offset = new THREE.Vector3();
const look = new THREE.Vector3();

/** Eased: the move starts and settles gently */
const ease = (x: number) => x * x * (3 - 2 * x);

/**
 * The camera's position and target for a shot `progress` (0..1) through, in the car's frame (+z its nose, +x its left,
 * +y up); `still` holds the opening three-quarter view
 */
export function startOrbitPose(progress: number, still: boolean, outPos: THREE.Vector3, outLook: THREE.Vector3): void {
  const p = still ? 0.15 : ease(Math.max(0, Math.min(1, progress)));
  const a = THREE.MathUtils.degToRad(FROM_DEG + (TO_DEG - FROM_DEG) * p);
  const r = RADIUS_FROM_M + (RADIUS_TO_M - RADIUS_FROM_M) * p;
  const h = HEIGHT_LOW_M + (HEIGHT_SIDE_M - HEIGHT_LOW_M) * Math.sin(Math.PI * p);
  // The car's right is −x
  outPos.set(-Math.sin(a) * r, h, Math.cos(a) * r);
  outLook.set(0, LOOK_UP_M, LOOK_AHEAD_M);
}

/** Films the shot: true while it does (the drive's own cameras then wait), false when there is no shot */
export function placeStartOrbit(camera: THREE.PerspectiveCamera, shot: StartCameraShot, car: StartOrbitCar, still: boolean): boolean {
  if (!shot.active) return false;
  startOrbitPose(shot.progress, still, offset, look);
  offset.applyQuaternion(car.quaternion).add(car.position);
  look.applyQuaternion(car.quaternion).add(car.position);
  camera.position.copy(offset);
  camera.up.set(0, 1, 0);
  camera.lookAt(look);
  if (camera.fov !== START_ORBIT_FOV_DEG) {
    camera.fov = START_ORBIT_FOV_DEG;
    camera.updateProjectionMatrix();
  }
  return true;
}
