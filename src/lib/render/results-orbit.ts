/**
 * The camera behind the race results (show/results-backdrop.ts): a slow orbit of the player's car on its cool-down lap,
 * in the car's frame so it travels with it, looking at the car all the way. It starts on the front three-quarter view
 * and turns towards the car's right; with reduced motion it holds that first view. Built like the start camera's
 * orbit (start-orbit.ts). A visual only.
 */
import * as THREE from "three";
import { RESULTS_ORBIT_TURN_S } from "@/lib/show/results-backdrop";
import type { StartOrbitCar } from "./start-orbit";

/** The shot's field of view (degrees) */
export const RESULTS_ORBIT_FOV_DEG = 38;
/** Where the orbit starts round the car (degrees from its nose, towards its right) */
const FROM_DEG = 32;
/** Distance from the car's centre (m), breathing a little over a turn */
const RADIUS_M = 6.4;
const RADIUS_SWING_M = 0.6;
/** Height over the car's floor (m), likewise */
const HEIGHT_M = 1.55;
const HEIGHT_SWING_M = 0.35;
/** Where it looks: over the car's centre (m) */
const LOOK_UP_M = 0.5;

const offset = new THREE.Vector3();
const look = new THREE.Vector3();

/**
 * The camera's position and target `elapsedS` into the orbit, in the car's frame (+z its nose, +x its left, +y up);
 * `still` holds the opening view
 */
export function resultsOrbitPose(elapsedS: number, still: boolean, outPos: THREE.Vector3, outLook: THREE.Vector3): void {
  const turn = still ? 0 : (Math.max(0, elapsedS) / RESULTS_ORBIT_TURN_S) * Math.PI * 2;
  const a = THREE.MathUtils.degToRad(FROM_DEG) + turn;
  const r = RADIUS_M + RADIUS_SWING_M * Math.sin(turn * 2);
  const h = HEIGHT_M + HEIGHT_SWING_M * Math.sin(turn);
  // The car's right is −x
  outPos.set(-Math.sin(a) * r, h, Math.cos(a) * r);
  outLook.set(0, LOOK_UP_M, 0);
}

/** Films the orbit: true while it does (the drive's own cameras then wait), false when it is off */
export function placeResultsOrbit(camera: THREE.PerspectiveCamera, on: boolean, elapsedS: number, car: StartOrbitCar, still: boolean): boolean {
  if (!on) return false;
  resultsOrbitPose(elapsedS, still, offset, look);
  offset.applyQuaternion(car.quaternion).add(car.position);
  look.applyQuaternion(car.quaternion).add(car.position);
  camera.position.copy(offset);
  camera.up.set(0, 1, 0);
  camera.lookAt(look);
  if (camera.fov !== RESULTS_ORBIT_FOV_DEG) {
    camera.fov = RESULTS_ORBIT_FOV_DEG;
    camera.updateProjectionMatrix();
  }
  return true;
}
