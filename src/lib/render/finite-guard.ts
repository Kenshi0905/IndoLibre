import * as THREE from "three";
import type { BloomEffect } from "postprocessing";
import { patchShader, type ShaderPatch } from "./shader-patch";

/**
 * Guards against NaN and infinite colours where one bad texel spreads over the whole screen (issues #161, #244).
 *
 * - The reflection probe's prefilter (and the sky's environment bake). three's PMREMGenerator first copies the filmed
 *   cube into a mipmapped one, and the mipmaps average a NaN into every level above it, down to one texel per face; the
 *   rough levels and the cars' ambient light are built from those, so a single NaN texel turned every car's whole
 *   lighting NaN, drawn black, until the probe's next turn (about 7 frames). The copy now writes black for a
 *   non-finite texel, which the prefilter blurs away unseen.
 * - The bloom's input. Its luminance pass is the first to read the scene, at half size; the mip blur after it spread a
 *   NaN pixel into the stepped black blocks around the car. A non-finite pixel now gives no bloom, so a bad pixel stays
 *   one pixel.
 *
 * Both are folded into a full-screen draw that runs anyway (a few integer instructions per texel), not a pass of their
 * own. They replace only non-finite values (NaN and +-Inf, which a half-float target writes for anything over 65504),
 * so the picture is unchanged everywhere else.
 */

/**
 * GLSL: true where any component is NaN or infinite, and that colour with such a texel made black. It tests the
 * exponent bits (all set for NaN and +-Inf), which integer maths keeps exact: `isnan` may be compiled away under a
 * driver's fast maths, and `x != x` was (ANGLE on Apple's desktop GL folded it to false; this test held on ANGLE's
 * Metal, desktop GL and SwiftShader). The pick is a select, not a multiply: NaN times 0 is still NaN.
 */
export const FINITE_GUARD_GLSL = /* glsl */ `
vec3 lcFinite( vec3 c ) {
	return any( equal( floatBitsToUint( c ) & 0x7f800000u, uvec3( 0x7f800000u ) ) ) ? vec3( 0.0 ) : c;
}
vec4 lcFinite( vec4 c ) {
	return any( equal( floatBitsToUint( c ) & 0x7f800000u, uvec4( 0x7f800000u ) ) ) ? vec4( 0.0 ) : c;
}
`;

/** The copy of the filmed cube into PMREMGenerator's mipmapped source cube (three r187 `PMREMCubemapToCubemap`) */
export const PMREM_COPY_PATCHES: readonly ShaderPatch[] = [
  ["uniform float flipEnvMap;", `uniform float flipEnvMap;\n${FINITE_GUARD_GLSL}`],
  [
    "gl_FragColor = vec4( textureCube( envMap, vec3( flipEnvMap * vWorldDirection.x, vWorldDirection.yz ) ).rgb, 1.0 );",
    "gl_FragColor = vec4( lcFinite( textureCube( envMap, vec3( flipEnvMap * vWorldDirection.x, vWorldDirection.yz ) ).rgb ), 1.0 );",
  ],
];

/** The bloom's luminance pass (postprocessing's LuminanceMaterial), where it reads the scene */
export const BLOOM_INPUT_PATCHES: readonly ShaderPatch[] = [
  [
    "varying vec2 vUv;void main(){vec4 texel=texture2D(inputBuffer,vUv);",
    `varying vec2 vUv;\n${FINITE_GUARD_GLSL}\nvoid main(){vec4 texel=lcFinite(texture2D(inputBuffer,vUv));`,
  ],
];

/**
 * Makes `pmrem` write black for a non-finite texel of the cube it prefilters (fromCubemap). Its copy material is
 * private and made on first use, so it is made here (compileCubemapShader) and patched before any cube goes through it.
 */
export function guardPmremSource(pmrem: THREE.PMREMGenerator): void {
  pmrem.compileCubemapShader();
  const material = (pmrem as unknown as { _cubemapMaterial?: THREE.ShaderMaterial | null })._cubemapMaterial;
  if (!material) {
    console.warn("[finite-guard] PMREMGenerator has no cube copy material to guard (three changed)");
    return;
  }
  material.fragmentShader = patchShader(material.fragmentShader, PMREM_COPY_PATCHES, "PMREM cube copy");
  material.needsUpdate = true;
}

/** Makes `bloom` take no light from a non-finite pixel of the scene (its luminance pass reads it first) */
export function guardBloomInput(bloom: BloomEffect): void {
  const material = bloom.luminanceMaterial;
  material.fragmentShader = patchShader(material.fragmentShader, BLOOM_INPUT_PATCHES, "bloom luminance");
  material.needsUpdate = true;
}
