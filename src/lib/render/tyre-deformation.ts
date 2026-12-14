/**
 * GPU tyre deformation for the car models' tyre meshes, driven by the physics' per-corner tyre state
 * (`TyreVisualState`) and the road under the tyre (`TyreRoad`, written each frame by the corner rig, `corner-rig.ts`).
 * No texture fetches in the vertex shader; the per-wheel cost is a few dozen ALU ops per vertex.
 *
 * Frames. The tyre spins about its local X (the axle): world = Rx(θ) · local, θ = the spin angle (the spin group's
 * rotation.x). The vertex shader first undoes the spin (carrier = Rx(θ) · local, the wheel node's frame: steered,
 * cambered, not spinning), so the contact patch sits at a fixed place while the tread rolls through it, deforms there,
 * then maps back with Rx(−θ). The spin group re-applies Rx(θ), so the deformed vertices land in the wheel frame and
 * the tread texture still rolls.
 *
 * The shape is `tyre-shape.ts` (`deformTyreVertex`, the same maths in plain numbers, which the suites run on the real
 * meshes; webgpu/car-tyres.ts is the WebGPU copy): the bead stays on the rim, the tread the road reaches is moved in
 * along its ray onto the road (the plane under the hub plus a piecewise-linear profile across and along the tread, with
 * a knot either side of a kerb's edge where the rig found one, `TyreRoadProfile`), the sidewall shortens about the bead
 * once the road reaches the shoulder and bows out along the axle, the lateral carcass deflection leans the section and
 * the fore-aft one winds the tread band up against the rim.
 *
 * The squash is never exaggerated: it is how far the road reaches into the tyre. `gain` (default 1.4) exaggerates the
 * carcass deflections (lean, wind-up) so they read at chase-camera distance.
 */
import * as THREE from 'three';
import { markMovesVertices } from './depth-prepass';
import type { TireCompound } from '@/types/f1';
import type { TyreVisualState } from '../sim/simulator-car';
import { createPirelliSidewall, loadSidewallTexture } from './pirelli-sidewall';
import { createGtTyreSidewall, type GtTyreBrand } from './gt-tyre-sidewall';
import { createTyreWrap, TYRE_WRAP_LAYOUT } from './tyre-wrap';
import { applyNodePatch } from './node-patches';
import { markPerCarCopy } from './car-pool-source';
import { subdivideTyreTread } from './tyre-subdivide';
import { leverOn } from './shader-levers';
import { PATCH_EDGE_SOFTNESS_M, SIDEWALL_BOW_SHARE, SIDEWALL_SOFTNESS_SHARE, SQUASH_CAP_SHARE, tyreProfileRadii } from './tyre-shape';
import {
  createTyreLookUniforms,
  followFieldTyreLook,
  patchTyreLook,
  tyreLookRequested,
  unfollowFieldTyreLook,
  writeTyreLook,
  type TyreLook,
} from './tyre-look';

/** Default visual exaggeration of the carcass deflections (lean and wind-up) */
const DEFAULT_GAIN = 1.4;
/** Carcass deflection limit (m): the drawn one eases into it (tanh), so a sliding tyre does not tear off its rim */
const SHEAR_LIMIT_M = 0.025;
/** Without carcass states (a replayed or remote car): the lateral force (N) that gives the full lean */
const SHEAR_FORCE_SCALE_N = 12000;
/** Arc past the patch edge (m) over which the lean and the sidewall's bow fall off: about the tyres' relaxation length */
const PATCH_FALLOFF_M = 0.12;
/** The drawn squash is eased toward the new one with this time constant (s): a 30 Hz low-pass */
const SQUASH_FILTER_TAU_S = 1 / (2 * Math.PI * 30);
/** A squash this long (s) since the last one, or from an earlier time, is taken as it is */
const SQUASH_FILTER_GAP_S = 0.25;

/** A number as a GLSL float literal */
function glslFloat(x: number): string {
  const s = String(x);
  return /[.e]/.test(s) ? s : `${s}.0`;
}

/**
 * The road's height e above the plane under the hub (m, along its normal) along one carrier axis t (x across the
 * tread, z along it): piecewise linear from e = 0 at t = 0 through knots a and b to the end sample on each side,
 * held beyond it. Distances |t| are measured outward from the hub on both sides.
 */
export interface TyreRoadProfile {
  /** Knots on the t < 0 side and on the t > 0 side: (|t|ₐ, eₐ, |t|_b, e_b), 0 ≤ |t|ₐ ≤ |t|_b ≤ the end's */
  neg: THREE.Vector4;
  pos: THREE.Vector4;
  /** The end samples: (|t|₋, e₋, |t|₊, e₊) */
  ends: THREE.Vector4;
}

/**
 * The road under a tyre in its carrier frame (the non-spinning wheel frame the shader deforms in), written by the rig
 * each frame before `TyreDeformationHandle.update`. The vectors are the shader's uniforms: write into them.
 */
export interface TyreRoad {
  /** Road plane under the hub: unit normal (xyz, from the road toward the hub) and offset (w); n · p = w on it */
  plane: THREE.Vector4;
  /** The road's profile above that plane across the tread (carrier x) and along it (carrier z) */
  across: TyreRoadProfile;
  along: TyreRoadProfile;
  /** The wheel's +left and forward along the road, in the carrier frame (unit): the carcass deflections' axes */
  left: THREE.Vector3;
  forward: THREE.Vector3;
  /** 1 while the tyre stands on the road (it flattens against it), 0 in the air */
  contact: number;
}

export interface TyreDeformationHandle {
  material: THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial;
  /** Undeformed radius and half tread width of the mesh (m) */
  readonly unloadedRadiusM: number;
  readonly halfWidthM: number;
  /** The road under the tyre, in its carrier frame (`corner-rig.ts` writes it each frame before `update`) */
  readonly road: TyreRoad;
  /**
   * The radial deflection (m) the tyre is drawn with under this state when the rig seats it on the road: the
   * physics' own, never exaggerated (a deeper squash than the hub's drop sinks the tyre into the road)
   */
  deflectionOf(state: TyreVisualState): number;
  /**
   * The drawn squash (m) for a tyre reaching `overlapM` into the road under its hub: never below 0, nor past
   * SQUASH_CAP_SHARE of its section's height
   */
  squashOf(overlapM: number): number;
  /**
   * Writes the uniforms for this frame from the tyre state and `road`. Allocation-free.
   * `spinAngleRad` is the spin group's rotation.x (= the physics wheelRotationRad for this corner). The sidewall
   * bow takes its side from the vertex's own x, so the corner's side is not needed. `squashM`: the patch's squash
   * (the geometric overlap of a wheel on its physics hub, `squashOf`); absent, `deflectionOf(state)`. It sizes the
   * patch and the sidewall's bow (the tread itself meets the road wherever the road reaches it), eased by a 30 Hz
   * low-pass over `timeS` (s, the frame's time: a second call at the same time keeps the frame's value); without a
   * time it is taken as it is.
   */
  update(state: TyreVisualState, spinAngleRad: number, squashM?: number, timeS?: number): void;
  /**
   * The tyre's wear and heat as it looks (tyre-look.ts), from its car's own state. Until a car sets one, the tyre
   * shows the field's estimate
   */
  setLook(look: TyreLook): void;
  /** Recolours the Pirelli branding, and with a tyre wrap swaps the rubber too (no-op on a tyre with neither) */
  setCompound(compound: TireCompound): void;
  /** How much closer to the road (m) the hub sits than the unloaded radius: the visual deflection */
  axleDropM: number;
  dispose(): void;
}

export interface TyreDeformationOptions {
  /** Undeformed radius of the mesh (m): half the mesh height, e.g. 0.349 for the LC26 tyre */
  unloadedRadiusM: number;
  /** Half the tread width (m): the sidewall faces sit at |x| ≈ halfWidthM */
  halfWidthM: number;
  /** Visual exaggeration of the carcass deflections (default 1.4); the squash is always drawn as it is */
  gain?: number;
  /** Draw the Pirelli sidewall (pirelli-sidewall.ts) over the model's own, in this compound's colours */
  pirelliSidewall?: TireCompound;
  /** Draw a GT / prototype / classic racing tyre sidewall (gt-tyre-sidewall.ts) over the model's own */
  gtSidewall?: { brand: GtTyreBrand; compound?: TireCompound };
  /**
   * Wrap the whole tyre in the 2025 Pirelli textures (tyre-wrap.ts), for a tyre mesh with no usable UVs: the
   * mesh-local X the car's outside is on. With `pirelliSidewall` too, the sidewall is what shows if the wrap's
   * textures cannot be fetched
   */
  tyreWrapOuterSide?: 1 | -1;
  /** Subdivide coarse tyre treads for smooth contact-patch flattening (default true; false on distant/opponent cars) */
  subdivide?: boolean;
}

type UniformMap = Record<string, THREE.IUniform>;

/**
 * Shared GLSL. `tyreDeform` takes a mesh-local position and normal and returns the deformed mesh-local ones.
 * Normals are transformed with the same rotations, so they stay consistent with the deformed surface.
 */
const DEFORM_GLSL = /* glsl */ `
uniform float uSpinAngle;
uniform float uDeflection;
uniform vec3 uTyreProfile;
uniform vec4 uRoadPlane;
uniform vec4 uAcrossNeg;
uniform vec4 uAcrossPos;
uniform vec4 uAcrossEnds;
uniform vec4 uAlongNeg;
uniform vec4 uAlongPos;
uniform vec4 uAlongEnds;
uniform vec3 uLean;
uniform float uWindup;
uniform vec3 uPatch;

// Safe unit vector: keeps fallback when v collapses to zero, avoiding NaN normals
vec3 tyreSafeNormalize(vec3 v, vec3 fallback) {
  float l2 = dot(v, v);
  return l2 > 1e-12 ? v * inversesqrt(l2) : fallback;
}

// One side of a road profile at distance u >= 0 from the hub: 0 -> knot a (ab.xy) -> knot b (ab.zw) -> end, held
// beyond; returns the height and its slope de/du (single return avoids D3D11/FXC warning X4000)
vec2 tyreRoadSide(float u, vec4 ab, vec2 end) {
  vec2 res = vec2(end.y, 0.0);
  if (u <= ab.x) {
    float k = ab.y / max(ab.x, 1e-4);
    res = vec2(k * u, k);
  } else if (u <= ab.z) {
    float k = (ab.w - ab.y) / max(ab.z - ab.x, 1e-4);
    res = vec2(ab.y + k * (u - ab.x), k);
  } else if (u <= end.x) {
    float k = (end.y - ab.w) / max(end.x - ab.z, 1e-4);
    res = vec2(ab.w + k * (u - ab.z), k);
  }
  return res;
}

// Road profile above the plane at carrier coordinate t, and its slope de/dt
vec2 tyreRoadProfile(float t, vec4 neg, vec4 pos, vec4 ends) {
  vec2 res = vec2(0.0);
  if (t < 0.0) {
    vec2 e = tyreRoadSide(-t, neg, ends.xy);
    res = vec2(e.x, -e.y);
  } else {
    res = tyreRoadSide(t, pos, ends.zw);
  }
  return res;
}

// softplus with scale k: about max(x, 0), eased over about k
float tyreSoftplus(float x, float k) {
  return max(x, 0.0) + k * log(1.0 + exp(-abs(x) / k));
}

// The maths of tyre-shape.ts deformTyreVertex, step for step
void tyreDeform(in vec3 pos, in vec3 nrm, out vec3 outPos, out vec3 outNrm) {
  float c = cos(uSpinAngle);
  float s = sin(uSpinAngle);
  // Carrier (non-spinning wheel) frame: Rx(theta) * local
  vec3 p = vec3(pos.x, c * pos.y - s * pos.z, s * pos.y + c * pos.z);
  vec3 n = vec3(nrm.x, c * nrm.y - s * nrm.z, s * nrm.y + c * nrm.z);

  float bead = uTyreProfile.x;
  float shoulder = uTyreProfile.y;
  float H = max(uTyreProfile.z - bead, 1e-3);
  float contact = uPatch.z;
  vec3 roadN = uRoadPlane.xyz;
  float r0 = max(length(p.yz), 1e-6);
  // Up the section: 0 at the bead (it never moves), 1 on the crown
  float t = clamp((r0 - bead) / H, 0.0, 1.0);
  float side = pos.x >= 0.0 ? 1.0 : -1.0;

  // Wind-up: the tread band turned about the axle against the rim
  float a = uWindup * t;
  float ca = cos(a);
  float sa = sin(a);
  p.yz = vec2(ca * p.y - sa * p.z, sa * p.y + ca * p.z);
  n.yz = vec2(ca * n.y - sa * n.z, sa * n.y + ca * n.z);

  // Patch weight: 1 across the contact patch (uPatch.x its half-angle), a Gaussian of the angle past its edge
  vec2 down = -roadN.yz / max(length(roadN.yz), 1e-6);
  float ang = acos(clamp(dot(p.yz, down) / r0, -1.0, 1.0));
  float past = max(ang - uPatch.x, 0.0) / uPatch.y;
  float w = exp(-past * past);

  // Lean: the section leans with the lateral carcass deflection around the patch
  p += uLean * (t * w);

  // The road along the vertex's ray from the axle: the plane plus the profile across and along the tread
  float r = max(length(p.yz), 1e-6);
  vec2 dir = p.yz / r;
  float cosRay = max(-dot(roadN.yz, dir), 0.05);
  vec2 across = tyreRoadProfile(p.x, uAcrossNeg, uAcrossPos, uAcrossEnds);
  float hx = roadN.x * p.x - uRoadPlane.w - across.x;
  // (the profile along the tread where the ray meets the plane)
  vec2 along = tyreRoadProfile(hx / cosRay * dir.y, uAlongNeg, uAlongPos, uAlongEnds);
  float reach = (hx - along.x) / cosRay;

  // Radial squash: the tread down to the shoulder onto the road, the sidewall about the bead once the road reaches it
  float top = max(r, shoulder);
  float soft = ${glslFloat(PATCH_EDGE_SOFTNESS_M)} + ${glslFloat(SIDEWALL_SOFTNESS_SHARE)} * max(shoulder - r, 0.0);
  float over = min(tyreSoftplus(top - reach, soft), ${glslFloat(SQUASH_CAP_SHARE)} * H) * contact;
  float scale = 1.0 - over / max(top - bead, 1e-3);
  p.yz = dir * (bead + (r - bead) * scale);
  // How much of it was flattened onto the road: a tread vertex the road reached
  float flatAmt = r >= shoulder
    ? contact / (1.0 + exp(clamp(-(r - reach) / ${glslFloat(PATCH_EDGE_SOFTNESS_M)}, -30.0, 30.0)))
    : 0.0;

  // Sidewall bow along the axle, from the patch's squash (falling off past its edge)
  float chord = H - min(uDeflection * w, ${glslFloat(SQUASH_CAP_SHARE)} * H);
  float bowM = ${glslFloat(SIDEWALL_BOW_SHARE)} * sqrt(max(0.375 * chord * (H - chord), 0.0));
  float keep = 1.0 - flatAmt;
  p.x += side * bowM * 4.0 * t * (1.0 - t) * keep;

  // Anything still under the road is lifted onto it
  float height = dot(roadN, p) - uRoadPlane.w - across.x - along.x;
  p += roadN * (max(-height, 0.0) * contact);

  // Normals: the sidewall's remap shortens it radially and its bow tilts it; the flattened tread faces the road
  float sideScale = r >= shoulder ? 1.0 : max(scale, 0.2);
  float slope = side * bowM * 4.0 * (1.0 - 2.0 * t) * keep / (H * sideScale);
  n.yz += dir * (dot(n.yz, dir) * (1.0 / sideScale - 1.0) - n.x * slope);
  n = tyreSafeNormalize(n, nrm);
  vec3 surfN = tyreSafeNormalize(vec3(across.y, 0.0, along.y) - roadN, -roadN);
  n = tyreSafeNormalize(mix(n, surfN, flatAmt), surfN);

  // Back to mesh-local space: Rx(-theta)
  outPos = vec3(p.x, c * p.y + s * p.z, -s * p.y + c * p.z);
  outNrm = tyreSafeNormalize(vec3(n.x, c * n.y + s * n.z, -s * n.y + c * n.z), nrm);
}
`;

/**
 * Inserts the deformation into a three.js vertex shader. The physical material needs the normal path too (its
 * `objectNormal` is set in `beginnormal_vertex`, before `begin_vertex`); the depth / distance materials only
 * need the position.
 */
function injectDeform(vertexShader: string, withNormal: boolean): string {
  let out = vertexShader.replace('#include <common>', `#include <common>\n${DEFORM_GLSL}`);
  if (withNormal) {
    // Unlit materials only reach beginnormal_vertex under #ifdef, so the position is deformed on its own below
    out = out.replace(
      '#include <beginnormal_vertex>',
      '#include <beginnormal_vertex>\n\tvec3 tyrePosN;\n\ttyreDeform(position, normal, tyrePosN, objectNormal);'
    );
  }
  // With the normal path the position deformed there is the same: taken, not worked out twice per vertex
  if (withNormal && leverOn("carpbr")) return out.replace('#include <begin_vertex>', '#include <begin_vertex>\n\ttransformed = tyrePosN;');
  return out.replace(
    '#include <begin_vertex>',
    '#include <begin_vertex>\n\tvec3 tyreNrm;\n\ttyreDeform(position, normal, transformed, tyreNrm);'
  );
}

/** A level road profile out to `extentM` either side */
export function levelProfile(extentM: number): TyreRoadProfile {
  const p: TyreRoadProfile = { neg: new THREE.Vector4(), pos: new THREE.Vector4(), ends: new THREE.Vector4() };
  setLevelProfile(p, extentM);
  return p;
}

/** Makes `p` level out to `extentM` either side (allocation-free) */
export function setLevelProfile(p: TyreRoadProfile, extentM: number): void {
  p.neg.set(extentM / 3, 0, (2 * extentM) / 3, 0);
  p.pos.copy(p.neg);
  p.ends.set(extentM, 0, extentM, 0);
}

/** x eased into ±limit (tanh): linear while small, never past the limit */
function softClamp(x: number, limit: number): number {
  return limit * Math.tanh(x / limit);
}

/**
 * Clones the tyre mesh's material (each wheel gets its own uniforms), patches it, and adds matching depth and
 * distance materials so the cast shadow deforms with the tyre. All four tyres share one compiled program
 * through the stable `customProgramCacheKey`. A coarse tread is subdivided first (`tyre-subdivide.ts`).
 */
export function installTyreDeformation(
  mesh: THREE.Mesh,
  opts: TyreDeformationOptions
): TyreDeformationHandle {
  const original = mesh.material as THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial;
  const originalGeometry = mesh.geometry;
  const material = original.clone();
  const gain = opts.gain ?? DEFAULT_GAIN;
  const unloaded = opts.unloadedRadiusM;
  const halfWidth = opts.halfWidthM;
  // The section the shape works on, from the model's own tyre (the subdivided tread keeps its radii)
  const radii = tyreProfileRadii(originalGeometry, unloaded);
  const outer = radii.outerM;
  const profile = new THREE.Vector3(radii.beadM, radii.shoulderM, outer);

  const road: TyreRoad = {
    plane: new THREE.Vector4(0, 1, 0, -unloaded),
    across: levelProfile(halfWidth),
    along: levelProfile(0.5 * unloaded),
    left: new THREE.Vector3(1, 0, 0),
    forward: new THREE.Vector3(0, 0, 1),
    contact: 0,
  };
  const lean = new THREE.Vector3();
  const patch = new THREE.Vector3(0, PATCH_FALLOFF_M / outer, 0);
  const uniforms: UniformMap = {
    uSpinAngle: { value: 0 },
    uDeflection: { value: 0 },
    uTyreProfile: { value: profile },
    uRoadPlane: { value: road.plane },
    uAcrossNeg: { value: road.across.neg },
    uAcrossPos: { value: road.across.pos },
    uAcrossEnds: { value: road.across.ends },
    uAlongNeg: { value: road.along.neg },
    uAlongPos: { value: road.along.pos },
    uAlongEnds: { value: road.along.ends },
    uLean: { value: lean },
    uWindup: { value: 0 },
    uPatch: { value: patch },
  };

  // The sidewall fits itself to the model's own tyre; the subdivided tread keeps its bead and shoulder radii
  const wrapped = opts.tyreWrapOuterSide !== undefined;
  const sidewall = opts.pirelliSidewall ? createPirelliSidewall(originalGeometry, opts.pirelliSidewall, wrapped) : null;
  const gtSidewall =
    !sidewall && opts.gtSidewall
      ? createGtTyreSidewall(originalGeometry, opts.gtSidewall.brand, opts.gtSidewall.compound ?? 'medium')
      : null;
  mesh.geometry = opts.subdivide === false ? originalGeometry : subdivideTyreTread(originalGeometry);
  // The wrap reads the cross-section off the geometry the tyre is drawn with
  const wrap = wrapped
    ? createTyreWrap(mesh.geometry, opts.tyreWrapOuterSide!, opts.pirelliSidewall, sidewall ? loadSidewallTexture : undefined)
    : null;
  // The wear and heat (tyre-look.ts): this wheel's own, and the pool's copy shows the field's estimate
  const look = tyreLookRequested() ? createTyreLookUniforms(unloaded, halfWidth) : null;
  const poolLook = look ? createTyreLookUniforms(unloaded, halfWidth) : null;
  if (look) followFieldTyreLook(look);
  if (poolLook) followFieldTyreLook(poolLook);
  // (its vertex stage deforms the tyre: the depth pre-pass leaves it out)
  markMovesVertices(material);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = injectDeform(shader.vertexShader, true);
    // The wrap first: the sidewall's colour is then written before it, so the wrap covers it once it is in
    wrap?.patch(shader);
    sidewall?.patch(shader);
    gtSidewall?.patch(shader);
    if (look) patchTyreLook(shader, look);
  };
  // Tyres with and without the sidewall and the wrap compile to different programs
  const programKey = `lc26-tyre-deform${sidewall ? '-sidewall' : ''}${gtSidewall ? '-gt-sidewall' : ''}${wrap ? '-wrap' : ''}${look ? '-look' : ''}`;
  material.customProgramCacheKey = () => programKey;
  // The AI field's instanced pool draws this tyre undeformed, with its printed surfaces (tyrePoolMaterial)
  markPerCarCopy(material, original, 'tyre');
  const spec: TyrePoolSpec = {
    original,
    key: `${programKey}|${opts.tyreWrapOuterSide ?? 0}|${unloaded.toFixed(4)}|${halfWidth.toFixed(4)}`,
    compound: opts.pirelliSidewall ?? opts.gtSidewall?.compound ?? 'medium',
    patch: (shader) => {
      wrap?.patch(shader);
      sidewall?.patch(shader);
      gtSidewall?.patch(shader);
      if (poolLook) patchTyreLook(shader, poolLook);
    },
    nodePatches: (m) => {
      if (gtSidewall) applyNodePatch('gt-tyre-sidewall', m, gtSidewall.uniforms);
      if (sidewall) applyNodePatch('pirelli-sidewall', m, sidewall.uniforms);
      if (wrap) applyNodePatch('tyre-wrap', m, wrap.uniforms, TYRE_WRAP_LAYOUT);
      if (poolLook) applyNodePatch('tyre-look', m, poolLook);
    },
  };
  poolSpecs.set(material, spec);
  // WebGPU (node-patches.ts): the same, in the order the GLSL above runs them (the sidewall's colour before the wrap's).
  // The deformation is the material's position, which three's shadow pass takes too (no depth / distance materials)
  applyNodePatch('tyre-deform', material, uniforms);
  if (gtSidewall) applyNodePatch('gt-tyre-sidewall', material, gtSidewall.uniforms);
  if (sidewall) applyNodePatch('pirelli-sidewall', material, sidewall.uniforms);
  if (wrap) applyNodePatch('tyre-wrap', material, wrap.uniforms, TYRE_WRAP_LAYOUT);
  if (look) applyNodePatch('tyre-look', material, look);
  mesh.material = material;

  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = injectDeform(shader.vertexShader, false);
  };
  depth.customProgramCacheKey = () => 'lc26-tyre-deform-depth';
  mesh.customDepthMaterial = depth;

  const distance = new THREE.MeshDistanceMaterial();
  distance.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = injectDeform(shader.vertexShader, false);
  };
  distance.customProgramCacheKey = () => 'lc26-tyre-deform-distance';
  mesh.customDistanceMaterial = distance;

  // Never past SQUASH_CAP_SHARE of the section (a wild load spike would fold the tyre)
  const squashCap = SQUASH_CAP_SHARE * (profile.z - profile.x);
  const squashOf = (overlapM: number) => Math.min(Math.max(0, overlapM), squashCap);
  const deflectionOf = (state: TyreVisualState) => squashOf(state.verticalDeflectionM);
  // The drawn squash and its time (the 30 Hz low-pass)
  let heldSquash = 0;
  let heldAtS = Number.NaN;
  const filtered = (squash: number, timeS: number | undefined) => {
    const dt = timeS === undefined ? Number.NaN : timeS - heldAtS;
    if (dt === 0) return heldSquash;
    if (!(dt > 0 && dt <= SQUASH_FILTER_GAP_S)) heldSquash = squash;
    else heldSquash += (squash - heldSquash) * (1 - Math.exp(-dt / SQUASH_FILTER_TAU_S));
    heldAtS = timeS ?? Number.NaN;
    return heldSquash;
  };

  const handle: TyreDeformationHandle = {
    material,
    unloadedRadiusM: unloaded,
    halfWidthM: halfWidth,
    road,
    axleDropM: 0,
    deflectionOf,
    squashOf,
    update(state, spinAngleRad, squashM, timeS) {
      const visual = filtered(squashM ?? deflectionOf(state), timeS);
      uniforms.uSpinAngle.value = spinAngleRad;
      uniforms.uDeflection.value = visual;
      // Contact-patch half-angle acos((R − d) / R): its half-length is √(2Rd − d²)
      patch.x = Math.acos(THREE.MathUtils.clamp((outer - visual) / outer, -1, 1));
      patch.z = road.contact;
      // Carcass deflections in the wheel frame: the tread follows the force on the tyre, opposite the slip states'
      // sign for the lateral one (deflection y + while the contact slides left, Fy −), with it for the longitudinal
      // one (x + while driving, Fx +: the patch winds up ahead of the hub; under braking it trails behind)
      let leftM: number;
      let forwardM: number;
      if (state.carcassDeflectionYM !== undefined) {
        leftM = softClamp(-state.carcassDeflectionYM * gain, SHEAR_LIMIT_M);
        forwardM = softClamp((state.carcassDeflectionXM ?? 0) * gain, SHEAR_LIMIT_M);
      } else {
        leftM = THREE.MathUtils.clamp(state.lateralForceN / SHEAR_FORCE_SCALE_N, -SHEAR_LIMIT_M, SHEAR_LIMIT_M);
        forwardM = 0;
      }
      // The section leans along the road's left; the tread band turns about the axle so its bottom moves forward
      // along the road by forwardM (the tangent of a turn about +x at the contact direction d is (0, −d.z, d.y))
      lean.copy(road.left).multiplyScalar(leftM);
      const nyz = Math.hypot(road.plane.y, road.plane.z) || 1;
      uniforms.uWindup.value = (forwardM * (road.forward.y * (road.plane.z / nyz) - road.forward.z * (road.plane.y / nyz))) / outer;
      handle.axleDropM = visual;
    },
    setLook(l) {
      if (!look) return;
      unfollowFieldTyreLook(look);
      writeTyreLook(look, l);
    },
    setCompound(compound) {
      spec.compound = compound;
      sidewall?.setCompound(compound);
      gtSidewall?.setCompound(compound);
      wrap?.setCompound(compound);
    },
    dispose() {
      // The mesh keeps the (shared, cached) subdivided tread: it draws the same undeformed
      gtSidewall?.dispose();
      if (look) unfollowFieldTyreLook(look);
      if (poolLook) unfollowFieldTyreLook(poolLook);
      mesh.material = original;
      mesh.customDepthMaterial = undefined;
      mesh.customDistanceMaterial = undefined;
      material.dispose();
      depth.dispose();
      distance.dispose();
    },
  };
  return handle;
}

/** What the instanced pool needs to draw one corner's tyre undeformed (installTyreDeformation) */
interface TyrePoolSpec {
  original: THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial;
  /** The corner's kind of tyre: its patches, the side its wrap faces, its size */
  key: string;
  /** The compound its printed surfaces show now */
  compound: string;
  /** The printed surfaces' GLSL (the corner's own uniforms) and their WebGPU node patches */
  patch: (shader: THREE.WebGLProgramParametersWithUniforms) => void;
  nodePatches: (material: THREE.Material) => void;
}

const poolSpecs = new WeakMap<THREE.Material, TyrePoolSpec>();
const poolMaterials = new Map<string, { material: THREE.Material; owner: TyrePoolSpec; compound: string }>();

/**
 * The material the AI field's instanced pool draws a deforming tyre (`material`, a corner's) with: the tyre at rest
 * with its compound's printed surfaces, one for every car's tyres of a kind, compound and side. Its surfaces read the
 * uniforms of the first corner that asked; once that corner's car changes compound, the next ask makes a new one.
 * Null for a material that is no deforming tyre.
 */
export function tyrePoolMaterial(material: THREE.Material): THREE.Material | null {
  const spec = poolSpecs.get(material);
  if (!spec) return null;
  const map = (material as THREE.MeshStandardMaterial).map;
  // Asked every frame for every pooled tyre: the last answer while nothing it depends on changed
  const last = lastAnswer.get(material);
  if (last && last.compound === spec.compound && last.map === map && last.entry.owner.compound === last.entry.compound) {
    return last.entry.material;
  }
  const key = `${spec.key}|${spec.compound}|${map?.id ?? -1}`;
  let entry = poolMaterials.get(key);
  if (entry && entry.owner.compound !== entry.compound) entry = undefined;
  if (!entry) {
    const m = spec.original.clone();
    m.map = map;
    m.onBeforeCompile = spec.patch;
    markMovesVertices(m);
    const programKey = `${spec.key.split('|')[0]}-pool`;
    m.customProgramCacheKey = () => programKey;
    spec.nodePatches(m);
    entry = { material: m, owner: spec, compound: spec.compound };
    poolMaterials.set(key, entry);
  }
  lastAnswer.set(material, { compound: spec.compound, map, entry });
  return entry.material;
}

const lastAnswer = new WeakMap<
  THREE.Material,
  { compound: string; map: THREE.Texture | null; entry: { material: THREE.Material; owner: TyrePoolSpec; compound: string } }
>();

/** Frees the pool's tyre materials (a session's teardown) */
export function disposeTyrePoolMaterials(): void {
  for (const e of poolMaterials.values()) e.material.dispose();
  poolMaterials.clear();
}

/**
 * Swaps the tread / sidewall map on every tyre clone (the replacement for the shared-material compound swap).
 * Only the map changes, so the compiled program is reused.
 */
export function setTyreDeformationMap(handles: TyreDeformationHandle[], map: THREE.Texture): void {
  for (const h of handles) {
    if (h.material.map === map) continue;
    h.material.map = map;
    h.material.needsUpdate = true;
  }
}
