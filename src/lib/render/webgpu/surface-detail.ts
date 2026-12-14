import type * as THREE from "three/webgpu";
import { Vector2 } from "three/webgpu";
import {
  Break,
  If,
  Loop,
  abs,
  cameraPosition,
  cameraViewMatrix,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  fract,
  diffuseColor,
  inverseSqrt,
  length,
  materialRoughness,
  max,
  min,
  mix,
  normalize,
  positionWorld,
  reference,
  select,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { hookStep, perBuild } from "./material-hooks";
import { trackState, type TileAtlasUniforms } from "./tile-atlas";
import type { F, V2, V3 } from "./world-noise";

/*
 * The scanned surface detail (surface-detail.ts) on WebGPU: the same stochastic tiling (two taps at a random offset
 * and quarter-turn per cell of a low-frequency noise, blended keeping the grain's contrast), the same maps and looks.
 * On Ultra (quality 2) the detail on level ground is shifted by parallax occlusion against the kind's height map: a
 * short linear march with one secant step, faded out by 20 m and at grazing angles, where the shift no longer shows.
 */

type Value<T> = { value: T };

export interface SurfaceNodeArgs {
  kind: string;
  look: { tileM: number; normal: number; rough: number; albedo: number; depthM: number; fadeNearM: number; fadeFarM: number };
  maps: { nr: Value<THREE.Texture>; h: Value<THREE.Texture> };
  quality: Value<number>;
  aaTiles: readonly [number, number];
  /** Ultra's off-road map (offroad-uniforms.ts), on gravel and grass */
  offroad?: (TileAtlasUniforms & { uRuts: Value<number>; uGrass: Value<number> }) | null;
  /** Road detail blur: the camera's travel over the frame (surface-detail.ts surfaceMotion) and its fade */
  motion?: Value<THREE.Vector2>;
  motionFadeTiles?: readonly [number, number];
}

/** A full rut's depth and a full ridge's height (m), and how far out (m) the ruts' light fades */
const RUT_M = 0.075;
const RIDGE_M = 0.03;
const RUT_FADE_M: readonly [number, number] = [70, 140];
/** Step (m) of the finite differences that tilt the light across a rut */
const RUT_STEP_M = 0.1;
/** The darker, damper gravel a rut turns up; the grass's worn colour (multiplier) and flattened blades' sheen */
const RUT_ALBEDO = 0.3;
const WORN_GRASS: readonly [number, number, number] = [0.92, 0.8, 0.55];
const FLAT_SHEEN = 0.1;

const f = (v: Value<number>) => reference("value", "float", v) as unknown as F;

function hash2(p: V2): V2 {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(vec2(p3.x, p3.x).add(vec2(p3.y, p3.z)).mul(vec2(p3.z, p3.y)));
}

function noise(p: V2): F {
  const i = floor(p);
  const fr = fract(p);
  const u = fr.mul(fr).mul(fr.mul(-2.0).add(3.0));
  const a = hash2(i).x;
  const b = hash2(i.add(vec2(1.0, 0.0))).x;
  const c = hash2(i.add(vec2(0.0, 1.0))).x;
  const d = hash2(i.add(vec2(1.0, 1.0))).x;
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

/** LC_SD_AA: fades the detail where a pixel spans more of the map than the filter can average (grazing views) */
export function sdAa(dx: V2, dy: V2, tiles: readonly [number, number]): F {
  return float(1.0).sub(smoothstep(tiles[0], tiles[1], max(length(dx), length(dy))));
}

/**
 * lcSdStreak and LC_SD_MOTION_FADE (surface-detail.ts surfaceMotion): `dx` / `dy` (vars) stretched along the camera's
 * travel over the frame in repeats of the map, on the derivative closer to it, and `fade` (a var) faded for a long
 * stretch. Zero travel (Road detail blur off) changes nothing. Call after taking sdAa from the plain derivatives
 */
export function sdStreak(
  dx: V2,
  dy: V2,
  fade: F,
  motion: Value<THREE.Vector2> | undefined,
  tile: number | F,
  fadeTiles: readonly [number, number] | undefined,
  gate?: THREE.Node<"bool">
): void {
  if (!motion || !fadeTiles) return;
  const mv = reference("value", "vec2", motion) as unknown as V2;
  let on = mv.x.notEqual(0.0).or(mv.y.notEqual(0.0)).and(fade.greaterThan(0.0));
  if (gate) on = on.and(gate);
  If(on, () => {
    const m = mv.div(tile).toVar();
    const ax = dot(dx, m).toVar();
    const ay = dot(dy, m).toVar();
    If(abs(ax).greaterThanEqual(abs(ay)), () => {
      dx.addAssign(select(ax.lessThan(0.0), m.negate(), m));
    }).Else(() => {
      dy.addAssign(select(ay.lessThan(0.0), m.negate(), m));
    });
    fade.mulAssign(float(1.0).sub(smoothstep(fadeTiles[0], fadeTiles[1], length(m))));
  });
}

/** lcSdCell: the pattern cell's index and blend weight at uv */
export function sdCell(uv: V2): V2 {
  const l = noise(uv.mul(0.8)).mul(8.0);
  return vec2(floor(l), smoothstep(0.25, 0.75, fract(l)));
}

/** A cell's quarter-turn as (cos, sin), and its offset */
function cellTransform(k: F): { cs: V2; off: V2 } {
  const q = floor(hash2(vec2(k, 17.0)).x.mul(4.0));
  const cs = select(q.lessThan(0.5), vec2(1.0, 0.0), select(q.lessThan(1.5), vec2(0.0, 1.0), select(q.lessThan(2.5), vec2(-1.0, 0.0), vec2(0.0, -1.0))));
  return { cs: cs as unknown as V2, off: hash2(vec2(k, 3.7)).mul(8.0) };
}

/** r * v for the rotation (c, s) */
const turn = (cs: V2, v: V2): V2 => vec2(cs.x.mul(v.x).sub(cs.y.mul(v.y)), cs.y.mul(v.x).add(cs.x.mul(v.y)));
/** v * r (the inverse rotation) */
const unturn = (cs: V2, v: V2): V2 => vec2(cs.x.mul(v.x).add(cs.y.mul(v.y)), cs.x.mul(v.y).sub(cs.y.mul(v.x)));

/** Each map's size in texels (the stand-in's until the real map arrives), for the smoothing below */
const sizes = new WeakMap<Value<THREE.Texture>, V2>();
function sizeOf(map: Value<THREE.Texture>): V2 {
  let node = sizes.get(map);
  if (!node) {
    const value = new Vector2(1, 1);
    node = uniform(value).onRenderUpdate(() => {
      const img = map.value.image as { width?: number; height?: number } | undefined;
      return value.set(Math.max(1, img?.width ?? 1), Math.max(1, img?.height ?? 1));
    }) as unknown as V2;
    sizes.set(map, node);
  }
  return node;
}

/**
 * The map, read with explicit gradients; the stand-in swaps for the real map when it arrives. Where the map is
 * magnified (a texel over more than a pixel: the road within a few metres of the cockpit), bilinear filtering joins
 * the texels in a grid of creases, which the specular anti-aliasing (specular-aa.ts, from the shading normal's change
 * across the pixel) turned into a lattice of rougher and smoother texels in the sun's highlight. There the uv is
 * eased within each texel (a smoothstep: C1 across texel edges), blended in by how magnified the map is
 */
function tap(map: Value<THREE.Texture>, uv: V2, dx: V2, dy: V2) {
  const size = sizeOf(map);
  const texels = max(length(dx.mul(size)), length(dy.mul(size)));
  const p = uv.mul(size).add(0.5);
  const i = floor(p);
  const f = fract(p);
  const eased = i.add(f.mul(f).mul(f.mul(-2.0).add(3.0))).sub(0.5).div(size);
  const at = mix(eased, uv, smoothstep(0.5, 1.0, texels));
  return texture(map.value, at as unknown as V2).grad(dx, dy).onRenderUpdate(() => map.value);
}

/**
 * A colour map stochastically tiled (ground-detail.ts): two cells' taps as deviations from `mean`, contrast kept.
 * `read` samples the map at a uv with explicit gradients.
 */
export function sdColour(read: (uv: V2, dx: V2, dy: V2) => V3, uv: V2, dx: V2, dy: V2, mean: V3): V3 {
  const cell = sdCell(uv).toVar();
  const one = (k: F): V3 => {
    const { cs, off } = cellTransform(k);
    return read(turn(cs, uv).add(off), turn(cs, dx), turn(cs, dy)).div(mean).sub(1.0);
  };
  const w = cell.y;
  const dev = mix(one(cell.x), one(cell.x.add(1.0)), w).mul(inverseSqrt(float(1.0).sub(w).mul(float(1.0).sub(w)).add(w.mul(w))));
  return mean.mul(dev.add(1.0));
}

/** lcSdSample: normal XY (slopes along +U, +V) and roughness deviation, contrast kept across the blend */
export function sdSample(map: Value<THREE.Texture>, uv: V2, dx: V2, dy: V2, cell: V2): V3 {
  const one = (k: F): V3 => {
    const { cs, off } = cellTransform(k);
    const t = tap(map, turn(cs, uv).add(off), turn(cs, dx), turn(cs, dy)).xyz.sub(0.5);
    return vec3(unturn(cs, t.xy.mul(2.0)), t.z);
  };
  const w = cell.y;
  const a = one(cell.x);
  const b = one(cell.x.add(1.0));
  return mix(a, b, w).mul(inverseSqrt(float(1.0).sub(w).mul(float(1.0).sub(w)).add(w.mul(w))));
}

/** The blended height (0..1) at uv, for the parallax march: the same cell layout as the detail at the pixel */
function sdHeight(map: Value<THREE.Texture>, uv: V2, dx: V2, dy: V2, cell: V2): F {
  const one = (k: F): F => {
    const { cs, off } = cellTransform(k);
    return tap(map, turn(cs, uv).add(off), turn(cs, dx), turn(cs, dy)).x.sub(0.5);
  };
  const w = cell.y;
  const h = mix(one(cell.x), one(cell.x.add(1.0)), w).mul(inverseSqrt(float(1.0).sub(w).mul(float(1.0).sub(w)).add(w.mul(w))));
  return h.add(0.5).clamp(0.0, 1.0);
}

const POM_STEPS = 8;

/**
 * Parallax occlusion on level ground: the uv (in repeats) where the view ray meets the height field under the pixel,
 * and the height there (xy, z). `depthTiles` is the depth in repeats (depthM / tileM), already faded.
 */
export function sdParallax(map: Value<THREE.Texture>, uv: V2, dx: V2, dy: V2, cell: V2, depthTiles: F): V3 {
  const V = normalize(cameraPosition.sub(positionWorld));
  // Tangent frame of level ground: U along +X, V along +Z, up +Y; grazing views are held to a 1:6 slope
  const vt = vec3(V.x, V.z, max(V.y, 0.16));
  const step = vt.xy.div(vt.z).mul(depthTiles).div(POM_STEPS).toVar();
  const cur = uv.toVar();
  const layer = float(0.0).toVar();
  const depth = float(1.0).sub(sdHeight(map, uv, dx, dy, cell)).toVar();
  Loop(POM_STEPS, () => {
    If(layer.greaterThanEqual(depth), () => {
      Break();
    });
    cur.subAssign(step);
    layer.addAssign(1.0 / POM_STEPS);
    depth.assign(float(1.0).sub(sdHeight(map, cur, dx, dy, cell)));
  });
  // One secant step between the last two layers
  const prev = cur.add(step);
  const after = depth.sub(layer);
  const before = float(1.0).sub(sdHeight(map, prev, dx, dy, cell)).sub(layer).add(1.0 / POM_STEPS);
  const t = after.div(min(after.sub(before), -1e-4)).clamp(0.0, 1.0);
  return vec3(mix(cur, prev, t), float(1.0).sub(mix(depth, before.add(layer).sub(1.0 / POM_STEPS), t)));
}

/** Ultra's cavities: the albedo in the grain's hollows against its tops, at the parallax's full depth */
export const CAVITY_ALBEDO = 0.72;

/** How much parallax a pixel gets: Ultra only, near the camera, and not at grazing angles */
export function sdParallaxDepth(args: SurfaceNodeArgs, dist: F): F {
  if (!(args.look.depthM > 0)) return float(0.0);
  const V = normalize(cameraPosition.sub(positionWorld));
  const on = f(args.quality).greaterThan(1.5).select(1.0, 0.0);
  return on
    .mul(float(1.0).sub(smoothstep(8.0, 20.0, dist)))
    .mul(smoothstep(0.08, 0.25, V.y))
    .mul(args.look.depthM / args.look.tileM) as unknown as F;
}

// --- the trackside surfaces (applySurfaceDetail) ----------------------------------------------------------------

interface SdState {
  sd: V3;
  /** The world vector the slopes tilt the normal by */
  tilt: V3;
}

const state = perBuild<SdState>();

registerNodePatch("surface-detail", (material, ...args) => {
  const a = args[0] as SurfaceNodeArgs;
  const { look } = a;
  hookStep(material, "setupDiffuseColor", {
    after: (self) => {
      const P = positionWorld;
      // The face's dominant axis picks the plane the map is laid on (derivatives outside any branch)
      const n = abs(normalize(cross(dFdx(P), dFdy(P)))).toVar();
      const onY = n.y.greaterThanEqual(max(n.x, n.z));
      const onX = n.x.greaterThanEqual(n.z);
      const plane = select(onY, P.xz, select(onX, vec2(P.z, P.y), P.xy)) as unknown as V2;
      const uv = plane.div(look.tileM).toVar();
      const dx = dFdx(uv).toVar();
      const dy = dFdy(uv).toVar();
      const dist = length(P.sub(cameraPosition)).toVar();
      const fade = f(a.quality)
        .greaterThan(0.5)
        .select(float(1.0).sub(smoothstep(look.fadeNearM, look.fadeFarM, dist)).mul(sdAa(dx, dy, a.aaTiles)), float(0.0))
        .toVar();
      // Road detail blur, on the ground
      sdStreak(dx, dy, fade, a.motion, look.tileM, a.motionFadeTiles, onY);
      // Ultra's off-road map: ruts dug in the gravel (depth, and the light tilted across them), worn and flattened grass
      const o = a.offroad;
      const rutTilt = vec3(0.0).toVar();
      const rutDepth = float(0.0).toVar();
      if (o && a.kind === "gravel") {
        const k = f(o.uRuts)
          .greaterThan(0.5)
          .select(float(1.0).sub(smoothstep(RUT_FADE_M[0], RUT_FADE_M[1], dist)), float(0.0))
          .mul(onY.select(1.0, 0.0))
          .toVar();
        If(k.greaterThan(0.0), () => {
          type RB = { r: F; b: F };
          const h = (s: RB): F => s.b.mul(RIDGE_M).sub(s.r.mul(RUT_M));
          const at = (dx: number, dz: number) => trackState(o, P.xz.add(vec2(dx, dz))) as unknown as RB;
          const c = trackState(o, P.xz).toVar();
          const h0 = h(c as unknown as RB);
          const hx = h(at(RUT_STEP_M, 0.0));
          const hz = h(at(0.0, RUT_STEP_M));
          // The slopes as the normal's tilt (-dh/dx, -dh/dz)
          rutTilt.assign(vec3(h0.sub(hx), 0.0, h0.sub(hz)).div(RUT_STEP_M).mul(k));
          rutDepth.assign(c.r.mul(k));
          diffuseColor.assign(vec4(diffuseColor.rgb.mul(float(1.0).sub(c.r.mul(RUT_ALBEDO * 1.0)).add(c.b.mul(0.06)).mul(k).add(float(1.0).sub(k))), diffuseColor.a));
        });
      }
      if (o && a.kind === "grass") {
        If(f(o.uGrass).greaterThan(0.5).and(dist.lessThan(RUT_FADE_M[1])), () => {
          const c = trackState(o, P.xz).toVar();
          const worn = mix(vec3(1.0), vec3(...WORN_GRASS), c.a.mul(0.85));
          diffuseColor.assign(vec4(diffuseColor.rgb.mul(worn).mul(c.g.mul(FLAT_SHEEN).add(1.0)), diffuseColor.a));
        });
      }
      const sd = vec3(0.0).toVar();
      If(fade.greaterThan(0.0), () => {
        const cell = sdCell(uv).toVar();
        const at = uv.toVar();
        if (o && a.kind === "gravel") {
          // The grain at the rut's floor, seen along the view ray (one offset step: the rut is wide against its depth)
          const V = normalize(cameraPosition.sub(P));
          at.subAssign(V.xz.div(max(V.y, 0.2)).mul(rutDepth.mul(RUT_M / look.tileM)));
        }
        if (look.depthM > 0) {
          const depth = sdParallaxDepth(a, dist).mul(onY.select(1.0, 0.0)).toVar();
          If(depth.greaterThan(0.0), () => {
            const hit = sdParallax(a.maps.h, uv, dx, dy, cell, depth).toVar();
            at.assign(hit.xy);
            // The hollows darker than the tops, so the shift shows in the colour too (mean brightness kept)
            const k = depth.div(look.depthM / look.tileM);
            diffuseColor.assign(vec4(diffuseColor.rgb.mul(mix(1.0, mix(CAVITY_ALBEDO, 1.0 + (1.0 - CAVITY_ALBEDO) * 0.5, hit.z).div(1.0 - (1.0 - CAVITY_ALBEDO) * 0.25), k)), diffuseColor.a));
          });
        }
        sd.assign(sdSample(a.maps.nr, at, dx, dy, cell).mul(fade));
        if (look.albedo > 0) diffuseColor.assign(vec4(diffuseColor.rgb.mul(float(1.0).sub(sd.z.clamp(-0.5, 0.5).mul(2.0 * look.albedo))), diffuseColor.a));
      });
      const s = sd.xy.mul(look.normal);
      const tilt = select(onY, vec3(s.x, 0.0, s.y), select(onX, vec3(0.0, s.y, s.x), vec3(s.x, s.y, 0.0))).add(rutTilt).toVar();
      state.set(self, { sd: sd as unknown as V3, tilt: tilt as unknown as V3 });
    },
  });
  hookStep(material, "setupVariants", {
    before: (self) => {
      const s = state.get(self);
      if (!s) return;
      const r = (self.roughnessNode as F | null) ?? (materialRoughness as unknown as F);
      self.roughnessNode = r.mul(s.sd.z.mul(2.0 * look.rough).add(1.0)).clamp(0.03, 1.0);
    },
  });
  hookStep(material, "setupNormal", {
    after: (self, normalIn) => {
      const s = state.get(self);
      if (!s) return normalIn;
      return normalize((normalIn as V3).add(cameraViewMatrix.mul(vec4(s.tilt, 0.0)).xyz));
    },
  });
  // The off-road reads change the node graph: their own build
  return a.offroad ? `${a.kind}+offroad` : a.kind;
});
