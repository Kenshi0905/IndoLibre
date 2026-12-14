/**
 * 3D MacPherson Strut Kinematics LUT Builder (`src/lib/sim/strut-kinematics.ts`)
 *
 * Implements exact telescoping MacPherson strut geometry (Milliken RCVD §17.2, Gillespie Ch. 8):
 * - The lower control arm pivots about the chassis hinge axis (`carBottomFront -> carBottomRear`), swinging the lower
 *   ball joint `B(z)` through vertical bump travel `z`.
 * - The upper strut tower mount `S = tyreTop` remains fixed on the chassis; the strut tube telescopes along the live
 *   kingpin axis `k(z) = S - B(z)`, shortening in bump and lengthening in droop rather than holding a rigid upright
 *   length or swinging on a synthetic upper wishbone.
 * - Because the damper rod slides freely along `k` while reacting bending loads perpendicular to `k`, the upright's
 *   cross-kingpin angular velocity per unit bump is `om0 = (vB x k) / |k|^2`, giving exact camber gain roll-off in
 *   deep bump, exact tie-rod bump steer, and exact virtual-work roll-centre / anti-dive slopes.
 */

import type { DoubleWishboneHardpoints } from './suspension-kinematics';

export interface BumpLutConstants {
  readonly minZ: number;
  readonly maxZ: number;
  readonly intervals: number;
  readonly samples: number;
  readonly stride: number;
}

export interface StrutBumpLut {
  readonly data: Float64Array;
  readonly kpi0: number;
  readonly svicPitchSlope: number;
  readonly uCarX: number;
  readonly uCarY: number;
  readonly lCarX: number;
  readonly lCarY: number;
  readonly invDy0Dz0: number;
  readonly armSq: number;
  readonly tieRodLenSq: number;
}

const TWO_PI = 2 * Math.PI;
const MAX_ARM_ANGLE_RAD = 0.95;

const _rotL: [number, number, number] = [0, 0, 0];
const _dRot: [number, number, number] = [0, 0, 0];
const _dRotL: [number, number, number] = [0, 0, 0];
const _armA: [number, number, number] = [0, 0, 0];
const _axisA: [number, number, number] = [0, 0, 0];
const _hubA: [number, number, number] = [0, 0, 0];
const _armS: [number, number, number] = [0, 0, 0];
const _spin: [number, number, number] = [0, 0, 0];
const _hub: [number, number, number] = [0, 0, 0];

function fastWrapAngle(a: number): number {
  if (a > Math.PI) return a - TWO_PI;
  if (a <= -Math.PI) return a + TWO_PI;
  return a;
}

function rotateAroundAxis(
  vx: number,
  vy: number,
  vz: number,
  kx: number,
  ky: number,
  kz: number,
  angleRad: number,
  out: [number, number, number],
  dOut?: [number, number, number]
): void {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const dot = kx * vx + ky * vy + kz * vz;
  const cx = ky * vz - kz * vy;
  const cy = kz * vx - kx * vz;
  const cz = kx * vy - ky * vx;
  out[0] = vx * c + cx * s + kx * dot * (1 - c);
  out[1] = vy * c + cy * s + ky * dot * (1 - c);
  out[2] = vz * c + cz * s + kz * dot * (1 - c);
  if (dOut) {
    dOut[0] = -vx * s + cx * c + kx * dot * s;
    dOut[1] = -vy * s + cy * c + ky * dot * s;
    dOut[2] = -vz * s + cz * c + kz * dot * s;
  }
}

function rotateCosSin(
  vx: number,
  vy: number,
  vz: number,
  kx: number,
  ky: number,
  kz: number,
  c: number,
  s: number,
  out: [number, number, number]
): void {
  const dot = kx * vx + ky * vy + kz * vz;
  out[0] = vx * c + (ky * vz - kz * vy) * s + kx * dot * (1 - c);
  out[1] = vy * c + (kz * vx - kx * vz) * s + ky * dot * (1 - c);
  out[2] = vz * c + (kx * vy - ky * vx) * s + kz * dot * (1 - c);
}

/**
 * Builds the 1D bump-travel LUT for a MacPherson strut corner using the exact same layout as the double-wishbone LUT
 * so `solveCornerKinematics3D` runs with zero extra runtime branching per substep.
 */
export function buildStrutBumpLut(hp: DoubleWishboneHardpoints, cfg: BumpLutConstants): StrutBumpLut {
  // Lower control arm hinge axis on the chassis: C_LF -> C_LR
  const lAxX = hp.carBottomRear[0] - hp.carBottomFront[0];
  const lAxY = hp.carBottomRear[1] - hp.carBottomFront[1];
  const lAxZ = hp.carBottomRear[2] - hp.carBottomFront[2];
  const lAxLen = Math.hypot(lAxX, lAxY, lAxZ) || 1;
  const klX = lAxX / lAxLen;
  const klY = lAxY / lAxLen;
  const klZ = lAxZ / lAxLen;

  const rL0x = hp.tyreBottom[0] - hp.carBottomFront[0];
  const rL0y = hp.tyreBottom[1] - hp.carBottomFront[1];
  const rL0z = hp.tyreBottom[2] - hp.carBottomFront[2];
  const liftL = klZ * rL0x - klX * rL0z;
  const armLenL = Math.max(0.2, Math.abs(liftL));
  const liftLSign = Math.sign(liftL || 1);

  // Fixed upper strut tower mount S = hp.tyreTop
  const topX = hp.tyreTop[0];
  const topY = hp.tyreTop[1];
  const topZ = hp.tyreTop[2];

  // Static strut / kingpin vector S - B0
  const strutDx0 = topX - hp.tyreBottom[0];
  const strutDy0 = topY - hp.tyreBottom[1];
  const strutDz0 = topZ - hp.tyreBottom[2];
  const k0Len = Math.hypot(strutDx0, strutDy0, strutDz0) || 1;
  const k0x = strutDx0 / k0Len;
  const k0y = strutDy0 / k0Len;
  const k0z = strutDz0 / k0Len;
  const kpi0 = Math.atan2(strutDx0, Math.max(0.05, strutDy0));

  const arm0x = hp.tyreSteer[0] - hp.tyreBottom[0];
  const arm0y = hp.tyreSteer[1] - hp.tyreBottom[1];
  const arm0z = hp.tyreSteer[2] - hp.tyreBottom[2];
  const armSq = arm0x * arm0x + arm0y * arm0y + arm0z * arm0z;
  const tieRodLenSq = hp.tieRodLengthM * hp.tieRodLengthM;

  const lCarX = 0.5 * (hp.carBottomFront[0] + hp.carBottomRear[0]);
  const lCarY = 0.5 * (hp.carBottomFront[1] + hp.carBottomRear[1]);
  const uCarX = topX + strutDy0 / k0Len;
  const uCarY = topY - strutDx0 / k0Len;

  // Side-view anti-dive pitch slope: lower control arm axis pitch + strut caster angle contribution
  const svSlopeL = lAxY / Math.max(0.1, Math.abs(lAxZ));
  const svSlopeStrut = Math.abs(strutDz0) / Math.max(0.1, strutDy0);
  const svicPitchSlope = 0.5 * (Math.abs(svSlopeL) + svSlopeStrut);
  const invDy0Dz0 = strutDz0 / Math.max(0.05, strutDy0);

  const csX0 = hp.carSteer[0];
  const csY0 = hp.carSteer[1];
  const csZ0 = hp.carSteer[2];

  const data = new Float64Array(cfg.samples * cfg.stride);

  for (let i = 0; i < cfg.samples; i++) {
    const z = cfg.minZ + (i / cfg.intervals) * (cfg.maxZ - cfg.minZ);

    // 1. Lower ball joint B(z) swinging on the lower control arm hinge
    let thetaL = liftLSign * Math.asin(Math.max(-0.85, Math.min(0.85, z / armLenL)));
    for (let it = 0; it < 5; it++) {
      rotateAroundAxis(rL0x, rL0y, rL0z, klX, klY, klZ, thetaL, _rotL, _dRot);
      const errY = _rotL[1] - rL0y - z;
      if (Math.abs(_dRot[1]) < 1e-4) break;
      thetaL = Math.max(-MAX_ARM_ANGLE_RAD, Math.min(MAX_ARM_ANGLE_RAD, thetaL - errY / _dRot[1]));
    }
    rotateAroundAxis(rL0x, rL0y, rL0z, klX, klY, klZ, thetaL, _rotL, _dRotL);
    const botX = hp.carBottomFront[0] + _rotL[0];
    const botY = hp.carBottomFront[1] + _rotL[1];
    const botZ = hp.carBottomFront[2] + _rotL[2];

    // 2. Live telescoping strut / kingpin axis k(z) = S - B(z)
    const kx = topX - botX;
    const ky = topY - botY;
    const kz = topZ - botZ;
    const kpiRad = Math.atan2(kx, Math.max(0.05, ky));
    const casterRad = Math.atan2(-kz, Math.max(0.05, ky));

    const kSq = Math.max(1e-4, kx * kx + ky * ky + kz * kz);
    const kLen = Math.sqrt(kSq);
    const k1x = kx / kLen;
    const k1y = ky / kLen;
    const k1z = kz / kLen;

    // 3. Upright alignment k0 -> k1
    let alX = k0y * k1z - k0z * k1y;
    let alY = k0z * k1x - k0x * k1z;
    let alZ = k0x * k1y - k0y * k1x;
    const alSin = Math.hypot(alX, alY, alZ);
    const alCos = k0x * k1x + k0y * k1y + k0z * k1z;
    if (alSin > 1e-12) {
      alX /= alSin;
      alY /= alSin;
      alZ /= alSin;
    } else {
      alX = 1;
      alY = 0;
      alZ = 0;
    }

    rotateCosSin(arm0x, arm0y, arm0z, alX, alY, alZ, alCos, alSin, _armA);
    rotateCosSin(1, 0, 0, alX, alY, alZ, alCos, alSin, _axisA);
    rotateCosSin(-hp.tyreBottom[0], -hp.tyreBottom[1], -hp.tyreBottom[2], alX, alY, alZ, alCos, alSin, _hubA);

    // 4. Lower ball-joint velocity & exact sliding-strut angular velocity om0 = (vB x k) / |k|^2
    const dBy = Math.abs(_dRotL[1]) > 1e-6 ? _dRotL[1] : 1e-6;
    const vBx = _dRotL[0] / dBy;
    const vBy = _dRotL[1] / dBy;
    const vBz = _dRotL[2] / dBy;
    const om0x = (vBy * kz - vBz * ky) / kSq;
    const om0y = (vBz * kx - vBx * kz) / kSq;
    const om0z = (vBx * ky - vBy * kx) / kSq;

    // 5. Zero-steer (rackM = 0) tie-rod closure
    const bcX = botX - csX0;
    const bcY = botY - csY0;
    const bcZ = botZ - csZ0;
    const kArm = k1x * _armA[0] + k1y * _armA[1] + k1z * _armA[2];
    const kBc = k1x * bcX + k1y * bcY + k1z * bcZ;
    const pCos = bcX * _armA[0] + bcY * _armA[1] + bcZ * _armA[2] - kBc * kArm;
    const qSin =
      bcX * (k1y * _armA[2] - k1z * _armA[1]) +
      bcY * (k1z * _armA[0] - k1x * _armA[2]) +
      bcZ * (k1x * _armA[1] - k1y * _armA[0]);
    const rhs = 0.5 * (tieRodLenSq - (bcX * bcX + bcY * bcY + bcZ * bcZ) - armSq) - kBc * kArm;
    const pq = Math.hypot(pCos, qSin);
    let psi0 = 0;
    if (pq > 1e-9) {
      const phase = Math.atan2(qSin, pCos);
      const spread = Math.acos(Math.max(-1, Math.min(1, rhs / pq)));
      const psiA = fastWrapAngle(phase + spread);
      const psiB = fastWrapAngle(phase - spread);
      psi0 = Math.abs(psiA) < Math.abs(psiB) ? psiA : psiB;
    }
    const psiCos0 = Math.cos(psi0);
    const psiSin0 = Math.sin(psi0);
    rotateCosSin(_armA[0], _armA[1], _armA[2], k1x, k1y, k1z, psiCos0, psiSin0, _armS);
    rotateCosSin(_axisA[0], _axisA[1], _axisA[2], k1x, k1y, k1z, psiCos0, psiSin0, _spin);
    rotateCosSin(_hubA[0], _hubA[1], _hubA[2], k1x, k1y, k1z, psiCos0, psiSin0, _hub);

    const wX0 = botX + _hub[0];
    const wY0 = botY + _hub[1];
    const wZ0 = botZ + _hub[2];
    const aX0 = _spin[0];
    const aY0 = _spin[1];
    const aZ0 = _spin[2];
    const uprightCamber0 = Math.asin(Math.max(-1, Math.min(1, aY0)));
    const toeIn0 = Math.atan2(-aZ0, aX0);
    const invGLen0 = 1 / Math.sqrt(Math.max(1e-9, 1 - aY0 * aY0));
    const gUnitX0 = aY0 * aX0 * invGLen0;
    const gUnitY0 = (aY0 * aY0 - 1) * invGLen0;
    const gUnitZ0 = aY0 * aZ0 * invGLen0;

    const rsX = _armS[0];
    const rsY = _armS[1];
    const rsZ = _armS[2];
    const tcX = botX + rsX - csX0;
    const tcY = botY + rsY - csY0;
    const tcZ = botZ + rsZ - csZ0;
    const vsX = vBx + om0y * rsZ - om0z * rsY;
    const vsY = vBy + om0z * rsX - om0x * rsZ;
    const vsZ = vBz + om0x * rsY - om0y * rsX;
    const turnDen =
      tcX * (k1y * rsZ - k1z * rsY) + tcY * (k1z * rsX - k1x * rsZ) + tcZ * (k1x * rsY - k1y * rsX);
    const turnRate0 = Math.abs(turnDen) > 1e-9 ? -(tcX * vsX + tcY * vsY + tcZ * vsZ) / turnDen : 0;
    const absDPsiDRack0 = Math.abs(turnDen) > 1e-9 ? Math.abs(tcX / turnDen) : 0;
    const omX0 = om0x + turnRate0 * k1x;
    const omY0 = om0y + turnRate0 * k1y;
    const omZ0 = om0z + turnRate0 * k1z;
    const vWx0 = vBx + omY0 * _hub[2] - omZ0 * _hub[1];
    const vWy0 = vBy + omZ0 * _hub[0] - omX0 * _hub[2];
    const vWz0 = vBz + omX0 * _hub[1] - omY0 * _hub[0];
    const perHub0 = 1 / (Math.abs(vWy0) > 0.2 ? vWy0 : 1);

    const o = i * cfg.stride;
    data[o] = topX;
    data[o + 1] = topY;
    data[o + 2] = topZ;
    data[o + 3] = botX;
    data[o + 4] = botY;
    data[o + 5] = botZ;
    data[o + 6] = kpiRad;
    data[o + 7] = casterRad;
    data[o + 8] = k1x;
    data[o + 9] = k1y;
    data[o + 10] = k1z;
    data[o + 11] = _armA[0];
    data[o + 12] = _armA[1];
    data[o + 13] = _armA[2];
    data[o + 14] = _axisA[0];
    data[o + 15] = _axisA[1];
    data[o + 16] = _axisA[2];
    data[o + 17] = _hubA[0];
    data[o + 18] = _hubA[1];
    data[o + 19] = _hubA[2];
    data[o + 20] = vBx;
    data[o + 21] = vBy;
    data[o + 22] = vBz;
    data[o + 23] = om0x;
    data[o + 24] = om0y;
    data[o + 25] = om0z;
    data[o + 26] = uprightCamber0;
    data[o + 27] = toeIn0;
    data[o + 28] = wX0;
    data[o + 29] = wY0;
    data[o + 30] = wZ0;
    data[o + 31] = gUnitX0;
    data[o + 32] = gUnitY0;
    data[o + 33] = gUnitZ0;
    data[o + 34] = vWx0 * perHub0;
    data[o + 35] = vWz0 * perHub0;
    data[o + 36] = (omY0 * gUnitZ0 - omZ0 * gUnitY0) * perHub0;
    data[o + 37] = (omX0 * gUnitY0 - omY0 * gUnitX0) * perHub0;
    data[o + 38] = absDPsiDRack0;
  }

  return {
    data,
    kpi0,
    svicPitchSlope,
    uCarX,
    uCarY,
    lCarX,
    lCarY,
    invDy0Dz0,
    armSq,
    tieRodLenSq,
  };
}
