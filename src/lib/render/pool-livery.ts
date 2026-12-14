import type * as THREE from "three";

/*
 * The painters' surfaces as the AI field's instanced pool (opponent-instanced-pool.ts) sees them: each car's painted
 * surface registers its livery's atlas, switch and carbon (its car's uniforms), its frame, and how to make the pool's
 * shared material for it. The pool copies the atlas into the livery sheet (livery-sheet.ts) and draws every car's
 * surface of one painter's model, zone and frame with that one material, the tile, switch, carbon and finish per
 * instance. The F1 painter (f1-livery-painter.ts) and the ported cars' (ported-procedural-livery.ts) register here.
 */
export interface PoolLiverySurface {
  atlas: { value: THREE.Texture };
  enabled: { value: number };
  carbon: { value: number };
  frame: { value: THREE.Matrix4 };
  /** The painter and model whose surfaces can share a material (with the frame and the coat) */
  family: string;
  /** The pool's material for surfaces like this one, sampling `sheet` (the pool's `{ value }` of its sheet) */
  make: (sheet: { value: THREE.Texture }) => THREE.Material;
  /**
   * Where the livery's atlas paints a point of the surface (in the frame's space, with its normal): up to three
   * atlas uvs (0-1, y down) and their weights, as the painter's shader blends them. The far level of the AI cars
   * (car-far-lod.ts) bakes its colours from it
   */
  project?: (pos: readonly [number, number, number], nrm: readonly [number, number, number]) => readonly LiveryTap[];
}

/** One atlas lookup of a projected livery: uv (0-1, y down) and its weight */
export type LiveryTap = readonly [number, number, number];

const surfaces = new WeakMap<THREE.Material, PoolLiverySurface>();
const frameKeys = new WeakMap<THREE.Material, string>();

export function registerPoolLivery(material: THREE.Material, surface: PoolLiverySurface): void {
  surfaces.set(material, surface);
}

/** The surface leaves the pool (its own draw) until registered again: a livery the pool can't project */
export function unregisterPoolLivery(material: THREE.Material): void {
  surfaces.delete(material);
}

export function poolLiveryOf(material: THREE.Material): PoolLiverySurface | undefined {
  return surfaces.get(material);
}

/** The surface's frame's values (it never changes): with its family, which surfaces may share a material */
export function poolLiveryFrameKey(material: THREE.Material): string | null {
  let key = frameKeys.get(material);
  if (key !== undefined) return key;
  const s = surfaces.get(material);
  if (!s) return null;
  key = `${s.family}|${s.frame.value.elements.map((v) => v.toFixed(4)).join(",")}`;
  frameKeys.set(material, key);
  return key;
}

/**
 * The pool's vertex additions: the instance's tile and its packed specular and carbon (opponent-instanced-pool.ts has
 * the layout). A zero tile is no livery on (the base colours)
 */
export const POOL_LIVERY_VERTEX: readonly [string, string][] = [
  ["#include <common>", "#include <common>\nattribute vec4 aLcLivTile;\nattribute float aLcPoolSc;\nvarying vec4 vLcLivTile;\nvarying vec2 vLcLiv;"],
  [
    "#include <begin_vertex>",
    "#include <begin_vertex>\nvLcLivTile = aLcLivTile;\nvLcLiv = vec2( aLcLivTile.z != 0.0 ? 1.0 : 0.0, mod( aLcPoolSc, 1024.0 ) / 1023.0 );",
  ],
];

/**
 * A painter's fragment shader (after its own replaces) turned into the pool's: the atlas read through the instance's
 * tile of the sheet, the switch and carbon per instance. `names`: the painter's uniforms and its atlas clamp function
 */
export function poolLiveryFragment(source: string, names: { atlas: string; enabled: string; carbon: string; clamp: string }): string {
  let out = source
    .replace(`uniform float ${names.enabled};\n`, "")
    .replace(`uniform float ${names.carbon};\n`, "")
    .replace(
      `uniform sampler2D ${names.atlas};`,
      `uniform sampler2D ${names.atlas};\nvarying vec4 vLcLivTile;\nvarying vec2 vLcLiv;\nvec4 lcLivSheet( vec2 uv ) {\n\treturn texture2D( ${names.atlas}, vLcLivTile.xy + uv * vLcLivTile.zw );\n}`
    );
  out = out.split(`texture2D( ${names.atlas}, ${names.clamp}`).join(`lcLivSheet( ${names.clamp}`);
  out = out.split(names.enabled).join("vLcLiv.x").split(names.carbon).join("vLcLiv.y");
  return out;
}
