import * as THREE from "three";
import { carryNodePatches } from "./node-patches";
import { markPerCarCopy } from "./car-pool-source";

/**
 * Brake discs that glow by their temperature, on every car that has a disc to glow.
 *
 * Carbon-ceramic and steel discs start to show a dull red near 520 °C and are a bright orange past 1000 °C. The
 * player's discs take their temperature from the physics' telemetry (`brakeTempsC`, FL FR RL RR); an AI car's from
 * `BrakeHeatEstimate`, which heats a disc while the car brakes (by the speed it is shedding) and cools it with the
 * airflow, since the field frame carries no brake temperature.
 */

/** Emissive colour of a hot disc (linear sRGB from #ff3a0a: the orange of a disc at ~900 °C) */
export const BRAKE_GLOW_COLOR = 0xff3a0a;
/** Temperature where the glow starts, and the span over which it reaches full */
const GLOW_START_C = 520;
const GLOW_SPAN_C = 480;
/** Emissive intensity at full glow */
const GLOW_PEAK = 3.5;

/** Emissive intensity of a disc at `tempC` (0 below a dull red's temperature) */
export function brakeGlowIntensity(tempC: number): number {
  if (!Number.isFinite(tempC)) return 0;
  return THREE.MathUtils.clamp((tempC - GLOW_START_C) / GLOW_SPAN_C, 0, 1) * GLOW_PEAK;
}

/** Physics wheel order (FR, FL, RR, RL: `WHEEL_NODES`) to the telemetry arrays' (FL, FR, RL, RR) */
export const PHYSICS_TO_TELEMETRY = [1, 0, 3, 2] as const;

/** Disc materials in the ported and GT3 models (brake_disc, MI_..._Brake_Disc_Inst, MAT_Tire_Disk1), not callipers */
const DISC_MATERIAL = /brake_?dis[ck]|_dis[ck]\d*$|dis[ck]_inst|\brotor/i;
const NOT_DISC = /calip|callip|drum|pad/i;

export function isDiscMaterialName(name: string): boolean {
  return DISC_MATERIAL.test(name) && !NOT_DISC.test(name);
}

/**
 * Whether installBrakeGlow would find a disc under `roots` (a standard material named as a disc), asked before it runs:
 * a car's extension effects are built ahead of the livery slots installBrakeGlow skips, and leave the discs to it
 */
export function hasBrakeDisc(roots: readonly (THREE.Object3D | null | undefined)[]): boolean {
  let found = false;
  for (const root of roots) {
    root?.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (found || !mesh.isMesh || Array.isArray(mesh.material)) return;
      const m = mesh.material as THREE.MeshStandardMaterial;
      if (m.isMeshStandardMaterial && isDiscMaterialName(m.name ?? "")) found = true;
    });
    if (found) return true;
  }
  return false;
}

/**
 * A copy of `src` for one car's corner, with its shader hooks: `clone()` keeps neither `onBeforeCompile` nor
 * `customProgramCacheKey`, nor the WebGPU node patches
 */
export function cloneWithHooks<M extends THREE.Material>(src: M): M {
  const copy = src.clone() as M;
  if (Object.prototype.hasOwnProperty.call(src, "onBeforeCompile")) copy.onBeforeCompile = src.onBeforeCompile;
  if (Object.prototype.hasOwnProperty.call(src, "customProgramCacheKey")) copy.customProgramCacheKey = src.customProgramCacheKey;
  carryNodePatches(src, copy);
  return copy;
}

export interface BrakeGlow {
  /** Sets each corner's glow from the telemetry's disc temperatures (FL, FR, RL, RR) */
  update(tempsC: readonly number[] | undefined): void;
  dispose(): void;
}

/**
 * Gives each corner (physics order, FR FL RR RL) its own copy of the disc material(s) under it, glowing by its
 * temperature. Discs modelled into the body (`body`: the AMG and BMW GT3s keep theirs there, one mesh for several
 * wheels) get one copy for the car that glows with its hottest disc. Returns null when the car has no disc (none
 * modelled, or it is part of the rim's material). `skip` holds materials not to copy (a livery's slots, tyres).
 */
export function installBrakeGlow(
  corners: readonly (THREE.Object3D | null | undefined)[],
  skip?: ReadonlySet<THREE.Material>,
  body?: THREE.Object3D | null
): BrakeGlow | null {
  const perCorner: THREE.MeshStandardMaterial[][] = corners.map(() => []);
  const owned: THREE.Material[] = [];
  const roots: (THREE.Object3D | null | undefined)[] = [...corners, body];
  roots.forEach((corner, i) => {
    if (!corner) return;
    if (i === corners.length) perCorner.push([]);
    const copies = new Map<THREE.Material, THREE.MeshStandardMaterial>();
    corner.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material)) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      if (!src.isMeshStandardMaterial || skip?.has(src) || !isDiscMaterialName(src.name ?? "")) return;
      let copy = copies.get(src);
      if (!copy) {
        copy = cloneWithHooks(src);
        markPerCarCopy(copy, src, "emissive");
        copy.emissive = new THREE.Color(BRAKE_GLOW_COLOR);
        copy.emissiveMap = null;
        copy.emissiveIntensity = 0;
        copies.set(src, copy);
        perCorner[i].push(copy);
        owned.push(copy);
      }
      mesh.material = copy;
    });
  });
  if (owned.length === 0) return null;
  let last = perCorner.map(() => -1);
  return {
    update(tempsC) {
      for (let i = 0; i < perCorner.length; i++) {
        if (perCorner[i].length === 0) continue;
        const temp = i < corners.length ? (tempsC?.[PHYSICS_TO_TELEMETRY[i]] ?? 0) : hottest(tempsC);
        const glow = brakeGlowIntensity(temp);
        if (glow === last[i]) continue;
        last[i] = glow;
        for (const m of perCorner[i]) m.emissiveIntensity = glow;
      }
    },
    dispose() {
      for (const m of owned) m.dispose();
      last = perCorner.map(() => -1);
    },
  };
}

function hottest(tempsC: readonly number[] | undefined): number {
  let t = 0;
  if (tempsC) for (const v of tempsC) if (v > t) t = v;
  return t;
}

/** Ambient disc temperature an AI car's discs cool to (°C): warm from the last stop, never cold on track */
const AI_DISC_AMBIENT_C = 300;
/** °C a disc gains per (m/s of speed x brake share) per second: a 300 km/h stop at full brake reaches ~950 °C */
const AI_HEAT_RATE = 7;
/** Front discs take most of the braking */
const AI_REAR_SHARE = 0.75;
/** Cooling time constant at standstill and how much faster airflow makes it per m/s */
const AI_COOL_TAU_S = 9;
const AI_COOL_PER_MS = 0.03;

/**
 * An AI car's disc temperatures, estimated from its brake pedal and speed (FL, FR, RL, RR). Visual only: the AI's
 * physics has its own brakes and nothing reads this back.
 */
export class BrakeHeatEstimate {
  readonly tempsC: [number, number, number, number] = [AI_DISC_AMBIENT_C, AI_DISC_AMBIENT_C, AI_DISC_AMBIENT_C, AI_DISC_AMBIENT_C];

  step(brake: number, speedMs: number, dt: number): void {
    if (!(dt > 0)) return;
    const b = Number.isFinite(brake) ? THREE.MathUtils.clamp(brake, 0, 1) : 0;
    const v = Number.isFinite(speedMs) ? Math.max(0, speedMs) : 0;
    const heat = AI_HEAT_RATE * b * v * dt;
    const cool = 1 - Math.exp(-dt * (1 + v * AI_COOL_PER_MS) / AI_COOL_TAU_S);
    for (let i = 0; i < 4; i++) {
      const t = this.tempsC[i] + heat * (i < 2 ? 1 : AI_REAR_SHARE);
      this.tempsC[i] = Math.min(1200, t + (AI_DISC_AMBIENT_C - t) * cool);
    }
  }
}
