import * as THREE from "three";

/** What Ultra's off-road map's textures fall back to while it is off */
const placeholder = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
placeholder.needsUpdate = true;
export const offroadPlaceholderTexture: THREE.Texture = placeholder;

/**
 * Ultra's off-road map (offroad-map.ts) as its WebGPU readers sample it: its atlas, index and grid (key names as the
 * track state map's, so one sampler reads both), and the rungs' switches. A leaf module, so the surface detail can
 * hand it to its node patch without importing the map.
 */
export const offroadUniforms = {
  uStateOn: { value: 0 },
  uStateIndex: { value: offroadPlaceholderTexture },
  uStateAtlas: { value: offroadPlaceholderTexture },
  /** Grid's minimum world X, Z; tiles per metre; metres per atlas texel */
  uStateGrid: { value: new THREE.Vector4(0, 0, 1, 1) },
  /** Grid's size in tiles */
  uStateGridSize: { value: new THREE.Vector2(1, 1) },
  /** A tile's size in atlas texels; one over the atlas's size in texels (x, y) */
  uStateAtlasInfo: { value: new THREE.Vector3(1, 1, 1) },
  /** 1: the gravel reads its ruts (the `ruts` rung) */
  uRuts: { value: 0 },
  /** 1: the grass blades and the grass's wear are drawn (the `grass` rung) */
  uGrass: { value: 0 },
};
