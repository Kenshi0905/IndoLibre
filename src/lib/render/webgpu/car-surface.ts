import * as THREE from "three/webgpu";
import {
  abs,
  attribute,
  anisotropyB,
  cameraViewMatrix,
  normalViewGeometry,
  anisotropyT,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  exp2,
  ceil,
  log2,
  faceDirection,
  float,
  floor,
  fract,
  frontFacing,
  fwidth,
  length,
  materialClearcoat,
  materialMetalness,
  materialRoughness,
  max,
  min,
  mix,
  normalize,
  normalView,
  positionGeometry,
  positionLocal,
  positionView,
  positionViewDirection,
  positionWorld,
  pow,
  saturate,
  select,
  sign,
  smoothstep,
  step,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  mod,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep, perBuild, wrapModel, type LightingModelLike } from "./material-hooks";
import type { F, V3, V4 } from "./world-noise";

/*
 * car-surface.ts on WebGPU: the same dirt, water, paint flake, orange peel and glass Fresnel, from the same values. The car's
 * dirt and ground plane are read per draw from the drawn object (`valuesOf`), so the cars of one model share their
 * material and their build.
 */

interface SurfaceArgs {
  kind: "body" | "paint" | "glass";
  valuesOf: (object: THREE.Object3D) => { grime: THREE.Vector4; plane: THREE.Vector4 } | null;
  detailOn: () => boolean;
  /** The drawn material's flake and peel strengths (same-key materials share one build) */
  paint: (material: THREE.Material) => THREE.Vector2;
}

const ZERO4 = new THREE.Vector4(0, 0, 0, 0);
const UP4 = new THREE.Vector4(0, 1, 0, 0);
const _col = new THREE.Vector3();

type UniformFn = (v: unknown, t: string) => THREE.UniformNode<string, unknown>;

function hash13(p0: V3): F {
  const p = fract(p0.mul(0.1031)).toVar();
  p.addAssign(dot(p, p.zyx.add(31.32)));
  return fract(p.x.add(p.y).mul(p.z)) as unknown as F;
}

function hash33(p0: V3): V3 {
  const p = fract(p0.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p.addAssign(dot(p, p.yxz.add(33.33)));
  return fract(p.xxy.add(p.yxx).mul(p.zyx)) as unknown as V3;
}

function valueNoise3(p: V3): F {
  const i = floor(p).toVar() as unknown as V3;
  const f0 = fract(p);
  const f = f0.mul(f0).mul(f0.mul(-2.0).add(3.0)).toVar() as unknown as V3;
  const h = (x: number, y: number, z: number) => hash13(i.add(vec3(x, y, z)) as unknown as V3);
  const x00 = mix(h(0, 0, 0), h(1, 0, 0), f.x);
  const x10 = mix(h(0, 1, 0), h(1, 1, 0), f.x);
  const x01 = mix(h(0, 0, 1), h(1, 0, 1), f.x);
  const x11 = mix(h(0, 1, 1), h(1, 1, 1), f.x);
  return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z) as unknown as F;
}

/** car-surface.ts' lcSurfPerturb */
function perturbNormal(n: V3, height: F): V3 {
  const eye = positionView as unknown as V3;
  const dPdx = dFdx(eye);
  const dPdy = dFdy(eye);
  const r1 = cross(dPdy, n);
  const r2 = cross(n, dPdx);
  const det = dot(dPdx, r1).mul(faceDirection);
  const grad = sign(det).mul(r1.mul(dFdx(height)).add(r2.mul(dFdy(height))));
  const bumped = n.mul(abs(det)).sub(grad);
  return select(dot(bumped, bumped).greaterThan(1e-30), normalize(bumped), n) as unknown as V3;
}

interface BuildState {
  objM: V3;
  dirt: F;
  /** The water: wetness, its film share, and the beads' and rivulets' height (m) */
  wet: F;
  film: F;
  wetH: F;
  flakeN?: V3;
  flakeAmt?: F;
  flakeTint?: V3;
}

const builds = perBuild<BuildState>();

/** car-surface.ts' lcBead: one shallow cap per cell of a lattice in the part's frame */
function bead(p: V3, cell: number, cover: F, salt: number): F {
  const id = floor(p.div(cell)).toVar() as unknown as V3;
  const h = hash33(id.add(salt) as unknown as V3);
  const r = float(cell).mul(h.y.mul(0.2).add(0.18)).toVar();
  const c = id.add(0.5).add(hash33(id.add(salt + 7.1) as unknown as V3).sub(0.5).mul(float(1.0).sub(r.mul(2.0 / cell)))).mul(cell);
  const d = p.sub(c);
  const d2 = dot(d, d).div(r.mul(r)).toVar();
  return select(h.x.lessThan(cover).and(d2.lessThan(1.0)), r.mul(0.6).mul(float(1.0).sub(d2)), float(0.0)) as unknown as F;
}

/** car-surface.ts' lcRivulet: u across the side (m), v the height above the car's ground (m) */
function rivulet(u: F, v: F, cover: F): F {
  const cellU = 0.009;
  const col = floor(u.div(cellU)).toVar();
  const h = hash33(vec3(col, 3.7, 11.1) as unknown as V3);
  const cellV = h.z.mul(0.1).add(0.05);
  const vv = v.div(cellV).add(h.y).toVar();
  const k = hash33(vec3(col, floor(vv), 5.3) as unknown as V3).toVar() as unknown as V3;
  const t = fract(vv);
  const w = mix(float(0.06), float(0.22), smoothstep(0.95, 0.15, t)).mul(k.y.mul(0.6).add(0.7)).mul(cellU).toVar();
  const x = fract(u.div(cellU)).sub(0.5).sub(k.z.sub(0.5).mul(0.4)).mul(cellU);
  const a = x.div(w).toVar();
  return select(
    k.x.lessThan(cover).and(abs(a).lessThan(1.0)),
    w.mul(0.5).mul(float(1.0).sub(a.mul(a))).mul(smoothstep(0.98, 0.9, t)),
    float(0.0)
  ) as unknown as F;
}

/** A draw of the AI field's instanced pool: an InstancedMesh carrying the pool's per-instance attributes */
export function isPooled(builder: THREE.NodeBuilder): boolean {
  const b = builder as unknown as { object?: { isInstancedMesh?: boolean }; geometry?: THREE.BufferGeometry };
  return Boolean(b.object?.isInstancedMesh && b.geometry?.getAttribute("aLcGrime"));
}

/**
 * The pool's per-instance values as they reach the fragment stage, packed into few varyings (WebGPU allows 16 in all,
 * and a painted part under Ultra's lights needs most of them; opponent-instanced-pool.ts has the layout):
 * - car: dirt, height above the car's ground plane (from the vertex), packed roughness / metalness and coat / coat
 *   roughness of a painted part
 * - lamp: the lamps' light, and a painted part's packed specular / carbon
 * - tile: a painted part's livery tile (zero: no livery on)
 * One set per build, shared by the patches that read them (dirt, lamp light, livery, finish).
 */
export interface PoolVaryings {
  car: V4;
  lamp: V4;
  tile: V4 | null;
  /** The part's scale (vertex stage) */
  scale: F;
}

const poolVars = new WeakMap<object, PoolVaryings>();

export function poolVaryings(builder: THREE.NodeBuilder): PoolVaryings {
  let v = poolVars.get(builder);
  if (v) return v;
  const g = (builder as unknown as { geometry: THREE.BufferGeometry }).geometry;
  const grime = attribute("aLcGrime", "vec4") as unknown as { x: F; y: F; z: F; w: F };
  const plane = attribute("aLcGrimePlane", "vec4") as unknown as { xyz: V3; w: F };
  const fin = (g.getAttribute("aLcFinish") ? attribute("aLcFinish", "vec2") : vec2(0.0, 0.0)) as unknown as { x: F; y: F };
  const sc = (g.getAttribute("aLcPoolSc") ? attribute("aLcPoolSc", "float") : float(0.0)) as unknown as F;
  const h = dot(plane.xyz, positionWorld as unknown as V3).add(plane.w);
  v = {
    // x: dirt (10 bits), wetness and speed share (5 bits each), packed (car-surface stateFor unpacks it)
    car: varying(vec4(packWet(grime.x, grime.z, grime.w), h, fin.x, fin.y), "vLcPoolCar") as unknown as V4,
    lamp: varying(vec4(attribute("aLcLamp", "vec3") as unknown as V3, sc), "vLcPoolLamp") as unknown as V4,
    tile: g.getAttribute("aLcLivTile") ? (varying(attribute("aLcLivTile", "vec4"), "vLcPoolTile") as unknown as V4) : null,
    scale: grime.y,
  };
  poolVars.set(builder, v);
  return v;
}

/** Dirt, wetness and speed share (0-1 each) as one float: 10, 5 and 5 bits */
function packWet(dirt: F, wet: F, speed: F): F {
  const q = (v: F, n: number) => floor(saturate(v).mul(n).add(0.5));
  return q(dirt, 1023).mul(1024.0).add(q(wet, 31).mul(32.0)).add(q(speed, 31)) as unknown as F;
}

/** A packed pair's halves (opponent-instanced-pool.ts packPair): x the high, y the low, each 0-1 */
export function unpackPair(p: F): { x: F; y: F } {
  return { x: floor(p.div(1024.0)).div(1023.0) as unknown as F, y: mod(p, 1024.0).div(1023.0) as unknown as F };
}
const done = new WeakSet<THREE.Material>();

registerNodePatch("car-surface", (material, ...args) => {
  const a = args[0] as SurfaceArgs;
  // A copy carries the patch (carryNodePatches) and the next scan of its car offers it again
  if (done.has(material)) return a.kind;
  done.add(material);
  const on = () => a.detailOn();

  if (a.kind === "glass") {
    hookStep(material, "setupDiffuseColor", {
      after: () => {
        if (!on()) return;
        const cosT = saturate(abs(dot(positionViewDirection, normalView)));
        const fres = pow(float(1.0).sub(cosT), 5.0).mul(0.96).add(0.04);
        const outer = select(diffuseColor.a.greaterThan(0.02), mix(diffuseColor.a, 1.0, fres.mul(0.8)), diffuseColor.a);
        const inner = select(diffuseColor.a.lessThan(0.85), min(diffuseColor.a, 0.14), diffuseColor.a);
        diffuseColor.a.assign(select(frontFacing, outer, inner));
      },
    });
    return a.kind;
  }

  const grimeU = (uniform as unknown as UniformFn)(new THREE.Vector4(), "vec4").onObjectUpdate(({ object }) => ((object && a.valuesOf(object)?.grime) ?? ZERO4) as never);
  const planeU = (uniform as unknown as UniformFn)(new THREE.Vector4(0, 1, 0, 0), "vec4").onObjectUpdate(({ object }) => ((object && a.valuesOf(object)?.plane) ?? UP4) as never);
  const scaleU = (uniform as unknown as UniformFn)(1, "float").onObjectUpdate(({ object }) => (object ? _col.setFromMatrixColumn(object.matrixWorld, 0).length() : 1) as never);
  const paintU = (uniform as unknown as UniformFn)(new THREE.Vector2(), "vec2").onObjectUpdate(({ material }) => a.paint(material as THREE.Material) as never);

  const stateFor = (self: object, builder: THREE.NodeBuilder): BuildState => {
    let s = builds.get(self);
    if (!s) {
      // The AI field's instanced pool (opponent-instanced-pool.ts): each instance brings its car's dirt and ground plane
      // and the part's scale (aLcGrime.y), and positionLocal is already in the pool's frame there
      const pv = isPooled(builder) ? poolVaryings(builder) : null;
      const grime = grimeU as unknown as THREE.Node<"vec4"> & { x: F; y: F; xyz: V3; w: F };
      const plane = planeU as unknown as { xyz: V3; w: F };
      const objM = (pv
        ? varying((positionGeometry as unknown as V3).mul(pv.scale), "vLcSurfObj")
        : varying(positionLocal.mul(scaleU as unknown as F), "vLcSurfObj")) as unknown as V3;
      // The pool packs dirt (10 bits) with wetness and speed share (5 bits each) in one varying (poolVaryings)
      const packed = pv ? floor(pv.car.x.add(0.5)).toVar() : null;
      const low = packed ? packed.sub(floor(packed.div(1024.0)).mul(1024.0)).toVar() : null;
      const amount = packed ? floor(packed.div(1024.0)).div(1023.0) : grime.x;
      const wet = (low ? floor(low.div(32.0)).div(31.0) : (grimeU as unknown as { z: F }).z).toVar() as unknown as F;
      const speed = (low ? low.sub(floor(low.div(32.0)).mul(32.0)).div(31.0) : grime.w) as unknown as F;
      const h = pv ? pv.car.y : dot(plane.xyz, positionWorld as unknown as V3).add(plane.w);
      const cover = amount.mul(float(1.0).sub(smoothstep(0.06, 0.62, h)));
      const n = valueNoise3(objM.mul(7.0) as unknown as V3).mul(0.65).add(valueNoise3(objM.mul(23.0) as unknown as V3).mul(0.35));
      const dirt = select(amount.greaterThan(0.0), smoothstep(0.0, 0.35, cover.mul(1.3).sub(n.mul(0.6))).mul(0.9), float(0.0)).toVar() as unknown as F;
      // The water (car-surface.ts WET_GLSL): beads on the upward panels, rivulets down the sides, a rippled sheet at speed
      const up = pv ? vec3(0.0, 1.0, 0.0) : plane.xyz;
      const nW = normalize(vec4(normalViewGeometry as unknown as V3, 0.0).mul(cameraViewMatrix).xyz);
      const upness = dot(nW, up as unknown as V3).toVar();
      const flat = smoothstep(0.3, 0.75, upness);
      const sideOn = float(1.0).sub(smoothstep(0.2, 0.6, abs(upness)));
      const air = smoothstep(0.3, 0.8, speed);
      const fw = fwidth(objM);
      const near = float(1.0).sub(smoothstep(0.0025, 0.007, max(fw.x, max(fw.y, fw.z)))).toVar();
      const wetCover = smoothstep(0.15, 0.7, wet).mul(float(1.0).sub(air.mul(0.75))).toVar() as unknown as F;
      const b = max(bead(objM, 0.014, wetCover.mul(0.75) as unknown as F, 0.0), bead(objM.add(0.0031) as unknown as V3, 0.0065, wetCover.mul(0.6) as unknown as F, 17.0));
      const riv = rivulet(objM.x.add(objM.y).add(objM.z) as unknown as F, h as unknown as F, wetCover.mul(0.7) as unknown as F);
      const sheet = air.mul(wet).mul(flat).mul(valueNoise3(objM.mul(45.0) as unknown as V3)).mul(0.00025);
      const wetH = select(
        wet.greaterThan(0.0),
        flat.mul(b).add(sideOn.mul(max(riv, b.mul(0.5)))).add(sheet).mul(near),
        float(0.0)
      ).toVar() as unknown as F;
      const film = wet.mul(select(upness.greaterThan(-0.4), float(1.0), float(0.5))).toVar() as unknown as F;
      s = { objM, dirt, wet, film, wetH };
      builds.set(self, s);
    }
    return s;
  };

  hookStep(material, "setupDiffuseColor", {
    after: (self, _result, builder) => {
      if (!on()) return;
      const s = stateFor(self, builder);
      diffuseColor.assign(vec4(mix(diffuseColor.rgb, vec3(0.16, 0.13, 0.095), s.dirt.mul(0.85)), diffuseColor.a));
      // Wet: darker where the surface is not metal (the metalness is set in the next step: the material's own here)
      const metal = (self.metalnessNode ? float(self.metalnessNode as F) : materialMetalness) as F;
      diffuseColor.rgb.mulAssign(float(1.0).sub(s.film.mul(0.22).mul(float(1.0).sub(metal))));
      if (a.kind === "paint") {
        // Flakes in cells about a pixel across (never under 0.25 mm), fixed to the body
        const foot = max(max(fwidth(s.objM.x), fwidth(s.objM.y)), fwidth(s.objM.z));
        const cell = exp2(ceil(log2(max(foot.mul(1.5), 0.00025).div(0.00025)))).mul(0.00025);
        const r = hash33(floor(s.objM.div(cell)).add(0.5) as unknown as V3).toVar() as unknown as V3;
        const tilt = hash33(r.mul(91.7) as unknown as V3).sub(0.5).mul(0.5);
        const paint = paintU as unknown as { x: F; y: F };
        s.flakeN = normalize(normalView.add(tilt)).toVar() as unknown as V3;
        s.flakeAmt = paint.x
          .mul((materialMetalness as unknown as F).mul(0.75).add(0.25))
          .mul(step(0.6, r.x))
          .mul(float(1.0).sub(smoothstep(12.0, 45.0, length(positionView))))
          .mul(float(1.0).sub(s.dirt))
          .toVar() as unknown as F;
        const c = diffuseColor.rgb;
        s.flakeTint = mix(vec3(1.0), c.div(max(max(c.r, max(c.g, c.b)), 1e-3)), 0.5).toVar() as unknown as V3;
      }
    },
  });
  hookStep(material, "setupVariants", {
    before: (self, builder) => {
      if (!on()) return;
      const s = stateFor(self, builder);
      const rough = (self.roughnessNode ? float(self.roughnessNode as F) : materialRoughness) as F;
      const metal = (self.metalnessNode ? float(self.metalnessNode as F) : materialMetalness) as F;
      const dirtRough = mix(rough, 0.92, s.dirt);
      // Water is glossy: the film over everything, the beads glossier still
      self.roughnessNode = mix(dirtRough, 0.05, max(s.film.mul(0.75), step(1e-6, s.wetH).mul(s.wet)));
      self.metalnessNode = metal.mul(float(1.0).sub(s.dirt));
      const phys = self as unknown as { isMeshPhysicalNodeMaterial?: boolean; clearcoat: number; clearcoatNode: unknown; clearcoatNormalNode: unknown };
      if (phys.isMeshPhysicalNodeMaterial && phys.clearcoat > 0) {
        const coat = (phys.clearcoatNode ? float(phys.clearcoatNode as F) : materialClearcoat) as F;
        phys.clearcoatNode = coat.mul(float(1.0).sub(s.dirt));
        if (a.kind === "paint") {
          // Orange peel: ~3.5 mm cells, ~12 um relief, gone where a pixel covers more than a cell
          const foot = max(max(fwidth(s.objM.x), fwidth(s.objM.y)), fwidth(s.objM.z));
          const fade = float(1.0).sub(smoothstep(0.25, 0.6, foot.div(0.0035)));
          const paint = paintU as unknown as { y: F };
          const peel = valueNoise3(s.objM.div(0.0035) as unknown as V3).mul(1.2e-5).mul(paint.y).mul(fade) as unknown as F;
          phys.clearcoatNormalNode = perturbNormal(normalView as unknown as V3, peel);
        }
      }
    },
  });
  // The beads' and rivulets' height bends the normal (and through it the coat's, which reads the normal)
  hookStep(material, "setupNormal", {
    after: (self, result, builder) => {
      if (!on()) return result;
      const s = stateFor(self, builder);
      return perturbNormal(result as V3, s.wetH);
    },
  });
  hookStep(material, "setupVariants", {
    after: (self) => {
      if (!on() || !((self as unknown as { anisotropy?: number }).anisotropy! > 0)) return;
      // A mesh without UVs has no tangent frame: the anisotropic light would normalise a zero vector (NaN)
      const n = normalView as unknown as V3;
      const t = normalize(cross(n, select(abs(n.y).lessThan(0.9), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0)))).toVar() as unknown as V3;
      const bad = dot(anisotropyB, anisotropyB).lessThan(1e-6);
      anisotropyT.assign(select(bad, t, anisotropyT));
      anisotropyB.assign(select(bad, cross(n, t), anisotropyB));
    },
  });
  if (a.kind === "paint") {
    hookStep(material, "setupLightingModel", {
      after: (self, model) => {
        const lm = model as LightingModelLike | null;
        if (!lm || !on()) return model;
        wrapModel(lm, "direct", (base, input, builder) => {
          base(input, builder);
          const s = builds.get(self);
          if (!s?.flakeN || !s.flakeAmt || !s.flakeTint) return;
          const l = input.lightDirection as V3;
          const hv = normalize(l.add(positionViewDirection));
          const glint = pow(saturate(dot(s.flakeN, hv)), 900.0).mul(5.0).mul(s.flakeAmt);
          const noL = saturate(dot(normalView, l));
          (input.reflectedLight.directSpecular as unknown as V3).addAssign((input.lightColor as V3).mul(noL).mul(glint).mul(s.flakeTint));
        });
        return lm;
      },
    });
  }
  return a.kind;
});
