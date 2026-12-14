import type * as THREE from "three/webgpu";
import { If, clamp, float, floor, fract, reference, texture, vec2, vec4 } from "three/tsl";
import type { F, V2, V3 } from "./world-noise";

type Value<T> = { value: T };
const f = (v: Value<number>) => reference("value", "float", v) as unknown as F;

/** A tiled atlas of world XZ (the track's state map, Ultra's off-road map): its switch, index, atlas and grid */
export interface TileAtlasUniforms {
  uStateOn: Value<number>;
  uStateIndex: Value<THREE.Texture>;
  uStateAtlas: Value<THREE.Texture>;
  uStateGrid: Value<THREE.Vector4>;
  uStateGridSize: Value<THREE.Vector2>;
  uStateAtlasInfo: Value<THREE.Vector3>;
}

/**
 * The track's state map at a world XZ (asphalt-sheen.ts' lc26TrackState): the tile's slot from the index, then the
 * atlas inside it, clamped half a texel in from the tile's edge. Explicit level 0: no mips, and WGSL allows no implicit
 * derivatives in a branch. The textures are shared by every material reading them and swapped when the map is rebuilt.
 * Ultra's off-road map (offroad-map.ts) keeps its atlas the same way and is read with this too.
 */
export function trackState(st: TileAtlasUniforms, xz: V2) {
  const grid = reference("value", "vec4", st.uStateGrid) as unknown as THREE.Node<"vec4">;
  const gridSize = reference("value", "vec2", st.uStateGridSize) as unknown as V2;
  const info = reference("value", "vec3", st.uStateAtlasInfo) as unknown as V3;
  const g = xz.sub(grid.xy).mul(grid.z).toVar();
  const inside = f(st.uStateOn)
    .greaterThan(0.5)
    .and(g.x.greaterThanEqual(0.0))
    .and(g.y.greaterThanEqual(0.0))
    .and(g.x.lessThan(gridSize.x))
    .and(g.y.lessThan(gridSize.y));
  const out = vec4(0.0).toVar();
  If(inside, () => {
    const slot = texture(st.uStateIndex.value, floor(g).add(0.5).div(gridSize))
      .onRenderUpdate(() => st.uStateIndex.value)
      .level(float(0))
      .toVar();
    If(slot.b.greaterThan(0.5), () => {
      const t = info.x;
      const local = clamp(fract(g).mul(t), vec2(0.5), vec2(t.sub(0.5)));
      const uv = floor(slot.xy.mul(255.0).add(0.5)).mul(t).add(local).mul(info.yz);
      out.assign(texture(st.uStateAtlas.value, uv).onRenderUpdate(() => st.uStateAtlas.value).level(float(0)));
    });
  });
  return out;
}

/**
 * The atlas at a world XZ without branches (`trackState` without its `If`s), for vertex stages and node properties
 * built outside a shader function: both taps are always made, and a point outside the grid or off a kept tile reads 0
 */
export function tileAtlasAt(st: TileAtlasUniforms, xz: V2) {
  const grid = reference("value", "vec4", st.uStateGrid) as unknown as THREE.Node<"vec4">;
  const gridSize = reference("value", "vec2", st.uStateGridSize) as unknown as V2;
  const info = reference("value", "vec3", st.uStateAtlasInfo) as unknown as V3;
  const g = xz.sub(grid.xy).mul(grid.z);
  const inside = f(st.uStateOn)
    .greaterThan(0.5)
    .and(g.x.greaterThanEqual(0.0))
    .and(g.y.greaterThanEqual(0.0))
    .and(g.x.lessThan(gridSize.x))
    .and(g.y.lessThan(gridSize.y));
  const cell = clamp(floor(g), vec2(0.0), gridSize.sub(1.0));
  const slot = texture(st.uStateIndex.value, cell.add(0.5).div(gridSize))
    .onRenderUpdate(() => st.uStateIndex.value)
    .level(float(0));
  const t = info.x;
  const local = clamp(fract(g).mul(t), vec2(0.5), vec2(t.sub(0.5)));
  const uv = floor(slot.xy.mul(255.0).add(0.5)).mul(t).add(local).mul(info.yz);
  const read = texture(st.uStateAtlas.value, uv).onRenderUpdate(() => st.uStateAtlas.value).level(float(0));
  return read.mul(inside.and(slot.b.greaterThan(0.5)).select(1.0, 0.0));
}
