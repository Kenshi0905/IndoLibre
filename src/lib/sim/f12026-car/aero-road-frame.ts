/**
 * Road-frame aerodynamic clearance, road-relative roll, road-normal strut projection,
 * aerodynamic side force / weathercock yaw moment, and convective unsteady flow lag helpers
 * for `VehiclePhysics`.
 *
 * Kept out of `VehiclePhysics.ts` so the core vehicle loop stays thin and modular. All hot-path functions
 * are zero-allocation and reduce bit-identically to flat-ground expressions when the road normal is (0, 1, 0).
 *
 * References:
 * - Milliken & Milliken, *Race Car Vehicle Dynamics* (Ch. 11–12, aerodynamic forces & yaw stability)
 * - Katz, *Race Car Aerodynamics* (ground effect, crosswind side force & fin stability)
 */
import * as THREE from 'three';
import type { AeroData, ChassisData } from './F12026CarConfig';

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface WheelRoadContact {
  readonly grounded: boolean;
  readonly hardpointWorld: Vec3Like;
  readonly ground: { readonly nx: number; readonly ny: number; readonly nz: number };
}

export interface AeroSideForceParams {
  /** d(Cy·A)/dβ at small aerodynamic sideslip (m²/rad) */
  readonly slopeArea: number;
  /** Longitudinal centre of pressure of side force from CG in body frame (m, + forward, − rearward) */
  readonly posZ: number;
  /** Vertical centre of pressure of side force above CG in body frame (m) */
  readonly posY: number;
}

export interface WingAeroLagState {
  /** Whether coefficients have been seeded from the first evaluation after reset */
  initialized: boolean;
  /** First-order lagged downforce area CL·A per wing element (m²) */
  readonly wingClA: Float64Array;
  /** First-order lagged bodywork front-axle lift area CL·A (m²) */
  bodyFrontClA: number;
  /** First-order lagged bodywork rear-axle lift area CL·A (m²) */
  bodyRearClA: number;
  /** First-order lagged total drag area CD·A (m²) */
  dragCdA: number;
  /** First-order lagged drag-area vertical moment Σ(CD·A·y) (m³) */
  dragMomentCdAY: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * Perpendicular floor clearance above an axle's local road plane (m), and that axle's unit road normal.
 *
 * Measures `(pickup - groundMidpoint) · n_axle` where `groundMidpoint` sits on the road plane between the
 * left and right tyre contact locations `(hardpointWorld.x, g, hardpointWorld.z)`.
 *
 * On flat ground (`n_axle = (0, 1, 0)`), this reduces bit-identically to `pickup.y - 0.5 * (gL + gR)`.
 * On banked turns and steep grades, it eliminates the `|floorOffsetY| · sin(θ) · tan(θ)` world-Y inflation.
 */
export function axleRoadClearance(
  pickup: Vec3Like,
  wL: WheelRoadContact,
  wR: WheelRoadContact,
  gL: number,
  gR: number,
  outNormal: THREE.Vector3
): number {
  let nx: number;
  let ny: number;
  let nz: number;
  if (wL.grounded && wR.grounded) {
    nx = wL.ground.nx + wR.ground.nx;
    ny = wL.ground.ny + wR.ground.ny;
    nz = wL.ground.nz + wR.ground.nz;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }
  } else if (wL.grounded) {
    nx = wL.ground.nx;
    ny = wL.ground.ny;
    nz = wL.ground.nz;
  } else if (wR.grounded) {
    nx = wR.ground.nx;
    ny = wR.ground.ny;
    nz = wR.ground.nz;
  } else {
    nx = 0;
    ny = 1;
    nz = 0;
  }
  outNormal.set(nx, ny, nz);

  const gy = 0.5 * (gL + gR);
  // Fast flat-road path: bit-identical to `pickup.y - 0.5 * (gL + gR)`
  if (nx === 0 && nz === 0 && ny === 1) return pickup.y - gy;

  const gx = 0.5 * (wL.hardpointWorld.x + wR.hardpointWorld.x);
  const gz = 0.5 * (wL.hardpointWorld.z + wR.hardpointWorld.z);
  return (pickup.x - gx) * nx + (pickup.y - gy) * ny + (pickup.z - gz) * nz;
}

/**
 * Chassis roll angle relative to the local road plane (rad).
 *
 * Uses the averaged front/rear road normal so a car driving flat on a 15–25° banked corner reads ~0° roll
 * rather than triggering spurious roll downforce loss. On flat ground (`n = (0, 1, 0)`), bit-identical to
 * `Math.asin(clamp(ex.y, -1, 1))`.
 */
export function roadRelativeRollRad(ex: Vec3Like, nFront: Vec3Like, nRear: Vec3Like): number {
  let nx = nFront.x + nRear.x;
  let ny = nFront.y + nRear.y;
  let nz = nFront.z + nRear.z;
  if (nx === 0 && nz === 0) return Math.asin(clamp(ex.y, -1, 1));
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-6) {
    nx /= len;
    ny /= len;
    nz /= len;
  } else {
    return Math.asin(clamp(ex.y, -1, 1));
  }
  return Math.asin(clamp(ex.x * nx + ex.y * ny + ex.z * nz, -1, 1));
}

/**
 * Factor converting world-Y hardpoint-to-hub separation `(hardpointWorld.y - hubY)` into true strut
 * length along body `_ey` on any road grade or bank: `g.ny / max(0.3, ey · g)`.
 *
 * - On flat ground (`g = (0, 1, 0)`), equals `1 / upY` bit-identically at any roll or pitch angle.
 * - On a banked/sloped plane aligned with the road (`ey = g`), equals `g.ny`, matching the tyre
 *   deflection projection `(hubY - g.height) * g.ny` with zero spurious body sink or lift.
 */
export function roadNormalStrutScale(
  grounded: boolean,
  g: { readonly nx: number; readonly ny: number; readonly nz: number },
  ey: Vec3Like,
  upY: number
): number {
  if (!grounded || (g.nx === 0 && g.nz === 0 && g.ny === 1)) return 1 / upY;
  const eyDotG = Math.max(0.3, ey.x * g.nx + ey.y * g.ny + ey.z * g.nz);
  return g.ny / eyDotG;
}

/**
 * Resolves aerodynamic side-force slope area `d(Cy·A)/dβ` and centre-of-pressure position from `AeroData`
 * and `ChassisData`. Explicit config fields win; otherwise derives physically scaled defaults from wheelbase,
 * bodywork drag area, and wing/floor layout so every vehicle responds realistically to crosswinds and yaw.
 */
export function resolveAeroSideForceParams(aero: AeroData, chassis: ChassisData): AeroSideForceParams {
  const L = chassis.wheelbase;
  const hasRearWing = aero.wings.some((w) => w.name === 'REAR_WING');
  const hasFloor = Boolean(aero.rhMap) || aero.wings.some((w) => w.name === 'VENTURI_FLOOR');
  const dragRef = aero.rhMap ? aero.rhMap.cdA : aero.drag > 0 ? aero.drag : 0.85;
  const defaultSlopeArea = clamp(0.75 * L + 0.45 * dragRef, 1.8, 3.6);
  // Cars with a rear wing + underfloor (GT3, open-wheel, prototypes) carry a rear-biased side CoP (weathercock stability);
  // wingless road cars sit closer to the CG.
  const defaultPosZ = hasRearWing && hasFloor ? -0.15 * L : hasRearWing ? -0.11 * L : -0.06 * L;
  const slopeArea = aero.sideForceSlopeArea !== undefined ? Math.max(0, aero.sideForceSlopeArea) : defaultSlopeArea;
  const posZ = aero.sideForcePosZ !== undefined ? aero.sideForcePosZ : defaultPosZ;
  const posY = aero.dragCentreY !== undefined ? Math.min(0.25, Math.max(-0.1, aero.dragCentreY * 0.5)) : 0;
  return { slopeArea, posZ, posY };
}

/**
 * Computes aerodynamic side force along body `_ex` from crosswind / sideslip and local yaw rate at the side
 * centre of pressure `(0, posY, posZ)` (Milliken RCVD Ch. 11–12).
 *
 * Returns the signed side-force magnitude along body `_ex` (N), and writes the world-space force vector into
 * `outForce`. Applying `outForce` at `(0, posY, posZ)` simultaneously produces lateral crosswind/sideslip
 * force and weathercock yaw moment `τ_y = posZ · F_side` (restoring & yaw-damping when `posZ < 0`).
 */
export function evaluateAeroSideForce(
  air: Vec3Like,
  omega: Vec3Like,
  ex: Vec3Like,
  ey: Vec3Like,
  ez: Vec3Like,
  airDensity: number,
  params: AeroSideForceParams,
  outForce: THREE.Vector3
): number {
  if (params.slopeArea <= 0) {
    outForce.set(0, 0, 0);
    return 0;
  }
  const vF = air.x * ez.x + air.y * ez.y + air.z * ez.z;
  const vSideBody = air.x * ex.x + air.y * ex.y + air.z * ex.z;
  // Kinematic air velocity at the side CoP (0, 0, posZ): ω × (posZ · ez) has +ex component rYaw · posZ
  const rYaw = omega.x * ey.x + omega.y * ey.y + omega.z * ey.z;
  const vSideLocal = vSideBody + rYaw * params.posZ;
  const vPlaneSq = vF * vF + vSideLocal * vSideLocal;
  if (vPlaneSq < 1) {
    outForce.set(0, 0, 0);
    return 0;
  }
  const vPlane = Math.sqrt(vPlaneSq);
  const sinBeta = vSideLocal / vPlane;
  const q = 0.5 * airDensity * vPlaneSq;
  const sideN = -q * params.slopeArea * sinBeta;
  outForce.set(ex.x * sideN, ex.y * sideN, ex.z * sideN);
  return sideN;
}

/** Allocates fixed-size lag state for the wing-element aero path (compatible with `settle-memo.ts`) */
export function createWingAeroLagState(wingCount: number): WingAeroLagState {
  return {
    initialized: false,
    wingClA: new Float64Array(wingCount),
    bodyFrontClA: 0,
    bodyRearClA: 0,
    dragCdA: 0,
    dragMomentCdAY: 0,
  };
}

/** Resets wing-element lag state so the next evaluation seeds coefficients cleanly (called in `VehiclePhysics.reset`) */
export function resetWingAeroLagState(state: WingAeroLagState): void {
  state.initialized = false;
  state.wingClA.fill(0);
  state.bodyFrontClA = 0;
  state.bodyRearClA = 0;
  state.dragCdA = 0;
  state.dragMomentCdAY = 0;
}

/**
 * Immediate attached-flow / potential-flow fraction of unsteady wing & ground-effect response (Wagner indicial
 * response, Katz & Plotkin *Low-Speed Aerodynamics* §13.7; Moryossef & Levy 2004). Only the remaining circulatory
 * wake / vortex-shedding share `(1 − WING_AERO_ATTACHED_SHARE)` lags convectively, keeping phase lag inside the
 * physical Theodorsen envelope instead of the −90° limit of a pure first-order lag that induces spurious porpoising
 * on stiff ground-effect floors.
 */
export const WING_AERO_ATTACHED_SHARE = 0.22;

/**
 * First-order convective aero lag blend factor `1 − exp(−h / τ)` for the wing-element path.
 * Uses a chord-scale convective time constant `τ = min(0.035, 0.20 · wheelbase / max(20, airspeed))`
 * (~8.5–12 ms at 215–300 km/h, up to 35 ms at low speed) applied to aerodynamic coefficients CL·A / CD·A
 * rather than dynamic pressure q. Exact exponential integration keeps behaviour step-size independent.
 */
export function convectiveAeroLagAlpha(h: number, wheelbaseM: number, airspeedMs: number): number {
  if (!(h > 0)) return 0;
  const tau = Math.min(0.035, (0.20 * wheelbaseM) / Math.max(20, airspeedMs));
  return tau > 1e-6 ? 1 - Math.exp(-h / tau) : 1;
}

/**
 * Combines instantaneous attached-flow response with convectively lagged circulatory wake state
 * (`β · target + (1 − β) · lagged`). Equals `target` bit-identically whenever `lagged === target` (steady state).
 */
export function wagnerAeroBlend(target: number, lagged: number): number {
  return target === lagged ? target : WING_AERO_ATTACHED_SHARE * target + (1 - WING_AERO_ATTACHED_SHARE) * lagged;
}
