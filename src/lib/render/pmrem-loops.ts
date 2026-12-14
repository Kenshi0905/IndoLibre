import type * as THREE from "three";
import { patchShader, type ShaderPatch } from "./shader-patch";

/**
 * three r187's PMREMGenerator prefilters its sharp levels with a GGX convolution of 256 samples in a loop whose bound is
 * a constant (`GGX_SAMPLES`). On Windows, Chrome and Edge draw WebGL through ANGLE's Direct3D 11 backend, where each
 * program is compiled to HLSL by Microsoft's shader compiler, and that compiler unrolls a loop with a constant bound:
 * 256 copies of the sample (a cube texture read, a branch, the bit-reversal maths). three's own integration shader
 * beside it already takes its bound as a uniform "so the loops aren't unrolled"; the GGX one doesn't. Both the sky's
 * environment bake (in the session's build, one task) and the reflection probe use it.
 *
 * Here the GGX material gets the same treatment: the loop runs to a uniform holding the same count, so the compiler
 * keeps it a loop. The samples, their order and the result are the same. The material is private and made on the
 * PMREM's first prefilter, so it is patched as three stores it, before its program is compiled. Not for WebGPU (its
 * PMREM is node-based).
 */

/** The GGX loop, as three r187 writes it, and its uniform-bound replacement */
const GGX_LOOP = "for ( uint i = 0u; i < GGX_SAMPLES; i ++ ) {";
export const PMREM_GGX_LOOP_PATCHES: readonly ShaderPatch[] = [
  ["uniform float lodBias;", "uniform float lodBias;\nuniform int lcGgxSamples;"],
  [GGX_LOOP, "for ( uint i = 0u; i < uint( lcGgxSamples ); i ++ ) {"],
];

/** The material's own sample count (its `GGX_SAMPLES` define), so the uniform loop runs as many */
export function ggxSampleCount(fragmentShader: string): number | null {
  const m = /#define GGX_SAMPLES (\d+)u/.exec(fragmentShader);
  return m ? Number(m[1]) : null;
}

/** Patches one GGX convolution material in place (false: three changed and it was left as it is) */
export function loopGgxMaterial(material: THREE.ShaderMaterial): boolean {
  const samples = ggxSampleCount(material.fragmentShader);
  if (samples === null || !material.fragmentShader.includes(GGX_LOOP)) return false;
  material.fragmentShader = patchShader(material.fragmentShader, PMREM_GGX_LOOP_PATCHES, "PMREM GGX loop");
  material.uniforms.lcGgxSamples = { value: samples };
  material.needsUpdate = true;
  return true;
}

/** Makes `pmrem`'s GGX convolution loop to a uniform bound (see above); call before its first prefilter */
export function loopPmremGgx(pmrem: THREE.PMREMGenerator): void {
  const host = pmrem as unknown as { _ggxMaterial?: THREE.ShaderMaterial | null };
  if (!("_ggxMaterial" in host)) {
    console.warn("[pmrem-loops] PMREMGenerator has no GGX material slot (three changed): its loop is left as it is");
    return;
  }
  let material: THREE.ShaderMaterial | null = host._ggxMaterial ?? null;
  if (material) loopGgxMaterial(material);
  Object.defineProperty(host, "_ggxMaterial", {
    configurable: true,
    enumerable: true,
    get: () => material,
    set: (next: THREE.ShaderMaterial | null) => {
      material = next;
      if (next && !loopGgxMaterial(next)) console.warn("[pmrem-loops] the GGX shader's loop was not found (three changed): left as it is");
    },
  });
}
