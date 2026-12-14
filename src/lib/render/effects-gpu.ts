import type * as THREE from "three";

/**
 * The WebGPU twins of the effects drawn with raw GLSL (rain, tyre spray, headlight cones, tyre smoke, the water on the
 * glass): three's WebGPURenderer cannot draw a `ShaderMaterial` ("not compatible", then a default material), so on a
 * WebGPU session each effect asks the kit (src/lib/render/webgpu/effects.ts, `prepared.kit.effects`) for a node material
 * built from the same `{ value }` uniforms its GLSL reads, and keeps writing those. WebGL never loads the builders.
 *
 * Each builder takes the effect's uniforms and the material settings its ShaderMaterial gets (transparency, blending,
 * depth, side, polygon offset), and returns a material with the same settings and the same maths.
 */
export type FxUniforms = Record<string, THREE.IUniform>;
export type FxMaterialBuilder = (uniforms: FxUniforms, params: THREE.MaterialParameters) => THREE.Material;

export interface EffectsGpu {
  /** Rain streaks around the camera (rain-fx.ts) */
  rain: FxMaterialBuilder;
  /** The cars' spray on a wet road (tyre-spray.ts) */
  spray: FxMaterialBuilder;
  /** Headlight beams caught by the rain (headlight-cones.ts) */
  cones: FxMaterialBuilder;
  /** Tyre smoke, dust and the player's own spray puffs (sim/visual-fx.ts) */
  puff: FxMaterialBuilder;
  /** The water on the windscreen, side windows and visor (windscreen-water.ts) */
  windscreen: WindscreenGpu;
}

export interface WindscreenGpu {
  /** A drop (or a visor drop) into a water map: height and slope, the highest water kept by depth */
  drop: FxMaterialBuilder;
  /** The fine beads over the whole water map */
  micro: FxMaterialBuilder;
  /** Drops on the car's windscreen meshes, with the wiper blade */
  glass: FxMaterialBuilder;
  /** Drops on the side windows, from a pattern in the glass */
  side: FxMaterialBuilder;
  /** Drops on an open car's visor, over the whole view */
  visor: FxMaterialBuilder;
}
