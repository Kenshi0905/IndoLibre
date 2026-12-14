import type * as THREE from "three/webgpu";
import { abs, cos, cross, dFdx, dFdy, dot, exp, float, floor, fract, length, max, mix, normalize, select, sign, sin, smoothstep, vec2, vec3 } from "three/tsl";

/*
 * The world-space noise the asphalt sheen and the scenery detail share (asphalt-sheen.ts WORLD_NOISE_GLSL and
 * RIPPLE_GLSL), the same maths in TSL. Adapted from adamikoo's PR #212.
 */

export type F = THREE.Node<"float">;
export type V2 = THREE.Node<"vec2">;
export type V3 = THREE.Node<"vec3">;
export type V4 = THREE.Node<"vec4">;

/** lc26Hash */
export function hash(p: V2): F {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  const s = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33))).toVar();
  return fract(s.x.add(s.y).mul(s.z));
}

/** lc26ValueNoise: value noise in [-1, 1] */
export function valueNoise(p: V2): F {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(f.mul(-2.0).add(3.0));
  const a = hash(i);
  const b = hash(i.add(vec2(1.0, 0.0)));
  const c = hash(i.add(vec2(0.0, 1.0)));
  const d = hash(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y).mul(2.0).sub(1.0);
}

/** lc26RainSplash: an animated raindrop ring's height in world XZ */
export function rainSplash(worldXZ: V2, time: F, intensity: F): F {
  const cell = floor(worldXZ.mul(2.8));
  const local = fract(worldXZ.mul(2.8)).sub(0.5);
  const h = hash(cell);
  const phase = fract(time.mul(h.mul(0.8).add(1.6)).add(h.mul(6.28318)));
  const center = vec2(hash(cell.add(7.1)), hash(cell.add(19.3))).sub(0.5).mul(0.45);
  const dr = length(local.sub(center)).sub(phase.mul(0.42));
  const ring = exp(dr.mul(dr).mul(-90.0)).mul(sin(dr.mul(55.0)));
  const envelope = float(1.0).sub(phase).mul(smoothstep(0.0, 0.08, phase));
  return ring.mul(envelope).mul(intensity);
}

/**
 * lc26PerturbNormal: bumps the view-space normal by a height's screen derivatives, unnormalised (metres per pixel on
 * both sides), falling back to the normal where the derivatives give no area
 */
export function perturbNormal(eyePos: V3, surfNorm: V3, dHdxy: V2, faceDir: F): V3 {
  const dPdx = dFdx(eyePos);
  const dPdy = dFdy(eyePos);
  const r1 = cross(dPdy, surfNorm);
  const r2 = cross(surfNorm, dPdx);
  const det = dot(dPdx, r1).mul(faceDir);
  const grad = sign(det).mul(r1.mul(dHdxy.x).add(r2.mul(dHdxy.y)));
  // No var here: inside a material's setupNormal a var's value is generated outside the normal's own build and reads
  // the finished normal (three reports it as recursion)
  const bumped = surfNorm.mul(abs(det)).sub(grad);
  return select(dot(bumped, bumped).greaterThan(1e-30), normalize(bumped), surfNorm) as unknown as V3;
}

/** lc26RippleLayer: one layer of raindrop rings on water, as a slope (dh/dx, dh/dz) in world XZ */
function rippleLayer(p: V2, cellM: number, rate: number, t: F, intensity: F, seed: number): V2 {
  const q = p.div(cellM).add(seed);
  const cell = floor(q);
  const h = hash(cell.add(seed));
  const cyc = t.mul(rate).add(h);
  const n = floor(cyc);
  const ph = cyc.sub(n);
  const dropped = hash(cell.add(vec2(n.mul(0.731), seed))).lessThanEqual(intensity);
  const c = vec2(hash(cell.add(vec2(n.mul(1.37), 3.1))), hash(cell.add(vec2(7.7, n.mul(2.11))))).mul(0.3).add(0.35);
  const d = fract(q).sub(c).mul(cellM);
  const r = length(d);
  const x = r.sub(ph.mul(0.16)).div(0.024);
  const e = exp(x.mul(x).negate());
  const env = float(1.0).sub(ph).mul(float(1.0).sub(ph)).mul(smoothstep(0.0, 0.06, ph));
  const px = x.mul(Math.PI);
  const dhdr = float(0.06).mul(cos(px).mul(Math.PI).sub(x.mul(2.0).mul(sin(px)))).mul(e).mul(env);
  const on = dropped.and(abs(x).lessThanEqual(2.6));
  return select(on, d.mul(dhdr.div(max(r, 1e-4))), vec2(0.0)) as unknown as V2;
}

/** lc26Ripples: two layers of rings (one where `layers` is under 1.5: Medium) */
export function ripples(p: V2, t: F, intensity: F, layers: F = float(2) as unknown as F): V2 {
  const second = layers.greaterThan(1.5).select(rippleLayer(p, 0.53, 1.6, t, intensity, 17.3), vec2(0.0)) as unknown as V2;
  return rippleLayer(p, 0.7, 1.25, t, intensity, 0.0).add(second);
}
