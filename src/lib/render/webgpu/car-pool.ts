import type * as THREE from "three";
import { attribute, float, floor, int, interleavedGradientNoise, ivec2, materialEmissive, max, mod, screenCoordinate, select, textureLoad, uniformArray, varying, vec3, vec4 } from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { isPooled, poolVaryings, unpackPair } from "./car-surface";
import { hookStep } from "./material-hooks";
import type { F, V3 } from "./world-noise";

/*
 * The AI field's instanced pool (opponent-instanced-pool.ts) on WebGPU: a shared copy of the cars' glowing discs and
 * lit lamp lenses takes each instance's emissive (its car's own copy's colour x intensity) from `aLcEmissive`, the
 * material's own emissive set to white x 1 (GLSL: totalEmissiveRadiance *= vLcEmissive after emissivemap_fragment).
 */
registerNodePatch("car-pool-emissive", (material) => {
  (material as unknown as { emissiveNode: unknown }).emissiveNode = (materialEmissive as unknown as V3).mul(
    attribute("aLcEmissive", "vec3") as unknown as V3
  );
  return undefined;
});


/**
 * A pooled paint's finish per instance (GLSL: opponent-instanced-pool.ts patchPoolFinish), packed in the pool's
 * varyings. Installed before the livery's carbon and the dirt, which then adjust it
 */
registerNodePatch("car-pool-finish", (material) => {
  const coat = Boolean((material as unknown as { clearcoat?: number }).clearcoat);
  hookStep(material, "setupVariants", {
    before: (self, builder) => {
      if (!isPooled(builder)) return;
      const pv = poolVaryings(builder);
      const rm = unpackPair(pv.car.z);
      const cc = unpackPair(pv.car.w);
      const m = self as unknown as Record<string, unknown>;
      m.roughnessNode = rm.x;
      m.metalnessNode = rm.y;
      if (coat) {
        m.clearcoatNode = cc.x;
        m.clearcoatRoughnessNode = cc.y;
      }
      m.specularIntensityNode = unpackPair(pv.lamp.w).x;
    },
  });
  return undefined;
});

/**
 * The AI cars' one-material far level (car-far-lod.ts): the vertex's colour from its car's row of the model's colour
 * texture (by the vertex's index), roughness and metalness per vertex, and the handover's screen-door dither by the
 * instance's fade. The texture is the model's own, so each model builds apart (the variant)
 */
registerNodePatch("car-pool-far", (material, ...args) => {
  const [colors, layout, modelId] = args as [THREE.Texture, { width: number; rowsPerCar: number; glow: THREE.Vector4[] }, number];
  const far = attribute("aLcFar", "vec3") as unknown as { x: F; y: F; z: F };
  const inst = attribute("aLcFarInst", "vec4") as unknown as { x: F; y: F; z: F; w: F };
  const col = mod(far.x, float(layout.width));
  const row = inst.x.mul(layout.rowsPerCar).add(floor(far.x.div(layout.width)));
  const texel = textureLoad(colors, ivec2(int(col), int(row))) as unknown as { rgb: V3; a: F };
  const rgb = varying(texel.rgb, "vLcFarCol") as unknown as V3;
  // A lamp lens (the GLSL's): its slot's colour lit (uLcFarGlow) x the emissive map's brightness x the car's level for
  // that lamp (z rear, w front); the row's alpha is 1 + slot + 8 x brightness (30 steps)
  type G = { element(i: unknown): { rgb: V3; w: F } };
  const lamp = floor(texel.a.mul(255.0).add(0.5)) as unknown as F;
  const packed = max(lamp.sub(1.0), float(0.0)) as unknown as F;
  const slot = (uniformArray(layout.glow, "vec4") as unknown as G).element(int(mod(packed, float(8.0)) as unknown as F));
  const bright = floor(packed.div(8.0)).div(30.0) as unknown as F;
  const level = select(slot.w.greaterThan(1.5), inst.z, inst.w) as unknown as F;
  const glow = varying(select(lamp.greaterThan(0.5), slot.rgb.mul(bright).mul(level), vec3(0.0)) as unknown as V3, "vLcFarGlow") as unknown as V3;
  const pbr = varying(vec3(far.y, far.z, inst.y), "vLcFarPbr") as unknown as { x: F; y: F; z: F };
  const m = material as unknown as Record<string, unknown>;
  m.colorNode = vec4(rgb, 1.0);
  m.roughnessNode = pbr.x;
  m.metalnessNode = pbr.y;
  m.maskNode = (interleavedGradientNoise(screenCoordinate.xy) as unknown as F).lessThan(pbr.z);
  m.emissiveNode = glow;
  return `m${modelId}g`;
});
