import type * as THREE from "three";
import { nodePatchesActive } from "./node-patches";
import { patchShader } from "./shader-patch";
import { chainShaderPatch } from "./venue-night-lighting";

/*
 * Alpha-to-coverage for the alpha-tested cut-outs (leaf cards, fences, wire meshes): with MSAA, the GPU turns each
 * pixel's alpha into a share of its samples, so a cut-out's edge resolves to a soft line instead of a stair of whole
 * pixels that crawls as the camera moves. It works only where the target is multisampled, so it follows the scene
 * buffer's samples (High 4x; off on Medium, Low, touch screens and once the step-down turns MSAA off). On a target
 * without samples (the mirrors, the reflection probe) three's shader still does the same as the alpha test.
 * WebGPU: three's node materials honour the flag and enable it only on multisampled pipelines.
 * Shadows: three draws an alpha-to-coverage material's shadow at a 0.5 cut (the scanned circuits' cut-outs use 0.5,
 * Rwanda's foliage 0.45: its crowns' shadows are a touch thinner on the MSAA tiers).
 *
 * Coverage: three's ramp runs from the cut-off up (smoothstep(cut, cut + fwidth(alpha), alpha)), so a texel exactly at
 * the cut-off, which the alpha test kept whole, gets no samples: crowns and fences came out thinner and see-through.
 * The cut-off is lowered while alpha-to-coverage is on so the ramp straddles the old one and covers about as much.
 */

/** The cut-off under alpha-to-coverage, as a share of the material's own (0.5 -> 0.35) */
const A2C_CUTOFF_SCALE = 0.7;

/*
 * Sparse cut-outs (catch fences, chain-link, nets, wire; scan-materials.ts SPARSE_CUTOUT): strands a texel or two wide.
 * Once a strand is thinner than a pixel the plain alpha test keeps it on some pixels and drops it on others, so a far
 * fence breaks into crawling dots or vanishes. Each tier keeps their coverage its own way:
 *  - MSAA (High): alpha-to-coverage, as every cut-out.
 *  - Temporal AA (Ultra's TAAU on WebGPU): alpha hashing, a stable random cut per pixel that the temporal resolve
 *    averages into the texture's true coverage.
 *  - Neither (Medium, Low, phones): where the texture is minified past FAR_LOD0..FAR_LOD1 (texels per pixel, as a mip
 *    level) the cut fades into blending with the texture's own mip-averaged alpha, so a far fence is the faint veil it
 *    should be; nearer it is the plain alpha test. The material draws with the blended ones then, writing depth.
 * `?fencefar=off`: sparse cut-outs are plain cut-outs, for comparing.
 */
const FAR_LOD0 = 0.75;
const FAR_LOD1 = 2.0;
/** The lowest alpha a far fence keeps (below it the pixel is dropped) */
const FAR_ALPHA_MIN = 0.03;

type SparseMode = "a2c" | "hash" | "blend" | "test";

/** Each cut-out and its own alpha-test cut-off */
const cutouts = new Map<THREE.Material, number>();
/** The sparse ones among them, with what they were before a mode changed them */
const sparse = new Map<THREE.Material, { transparent: boolean; depthWrite: boolean; forceSinglePass: boolean }>();
/** 1 while the far blend is on (one uniform shared by every sparse cut-out's shader) */
const farUniform = { value: 0 };
let enabled = false;
let temporal = false;

const forget = (event: { target: THREE.Material }) => {
  cutouts.delete(event.target);
  sparse.delete(event.target);
};

const FAR_GLSL = /* glsl */ `
#ifdef USE_ALPHATEST
	#ifdef ALPHA_TO_COVERAGE
	diffuseColor.a = smoothstep( alphaTest, alphaTest + fwidth( diffuseColor.a ), diffuseColor.a );
	if ( diffuseColor.a == 0.0 ) discard;
	#else
	float lcFenceFar = 0.0;
	#ifdef USE_MAP
	if ( uLcFenceFar > 0.5 ) {
		vec2 lcFenceTexel = vMapUv * vec2( textureSize( map, 0 ) );
		vec2 lcFenceDx = dFdx( lcFenceTexel );
		vec2 lcFenceDy = dFdy( lcFenceTexel );
		float lcFenceLod = 0.5 * log2( max( max( dot( lcFenceDx, lcFenceDx ), dot( lcFenceDy, lcFenceDy ) ), 1e-8 ) );
		lcFenceFar = smoothstep( ${FAR_LOD0.toFixed(2)}, ${FAR_LOD1.toFixed(2)}, lcFenceLod );
	}
	#endif
	if ( diffuseColor.a < mix( alphaTest, ${FAR_ALPHA_MIN.toFixed(2)}, lcFenceFar ) ) discard;
	diffuseColor.a = mix( 1.0, diffuseColor.a, lcFenceFar );
	#endif
#endif
`;

const fenceFarOff = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("fencefar") === "off";

function sparseMode(): SparseMode {
  if (fenceFarOff) return enabled ? "a2c" : "test";
  // (the far blend is a GLSL patch: a WebGPU session without the temporal resolve keeps the plain test)
  return enabled ? "a2c" : temporal ? "hash" : nodePatchesActive() ? "test" : "blend";
}

/** A cut-out as alpha-to-coverage on or off wants it (the cut-off is a uniform: no recompile for it) */
const apply = (mat: THREE.Material, cutoff: number, on: boolean) => {
  const was = sparse.get(mat);
  if (was) {
    const mode = sparseMode();
    const a2c = mode === "a2c";
    const hash = mode === "hash";
    const blend = mode === "blend";
    mat.alphaTest = a2c ? cutoff * A2C_CUTOFF_SCALE : hash ? 0 : cutoff;
    const transparent = blend || was.transparent;
    if (mat.alphaToCoverage !== a2c || mat.alphaHash !== hash || mat.transparent !== transparent) {
      mat.alphaToCoverage = a2c;
      mat.alphaHash = hash;
      mat.transparent = transparent;
      mat.depthWrite = blend ? true : was.depthWrite;
      mat.forceSinglePass = blend ? true : was.forceSinglePass;
      mat.needsUpdate = true;
    }
    farUniform.value = blend ? 1 : 0;
    return;
  }
  mat.alphaTest = on ? cutoff * A2C_CUTOFF_SCALE : cutoff;
  if (mat.alphaToCoverage !== on) {
    mat.alphaToCoverage = on;
    mat.needsUpdate = true;
  }
};

/**
 * An alpha-tested, opaque material whose edges should get alpha-to-coverage on MSAA tiers; `thin`: a sparse cut-out
 * (a fence, a net, wire), whose coverage each tier keeps its own way (above)
 */
export function registerCutout(mat: THREE.Material, thin = false): void {
  if (!(mat.alphaTest > 0) || mat.transparent || cutouts.has(mat)) return;
  cutouts.set(mat, mat.alphaTest);
  mat.addEventListener("dispose", forget);
  if (thin && (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
    sparse.set(mat, { transparent: mat.transparent, depthWrite: mat.depthWrite, forceSinglePass: mat.forceSinglePass });
    chainShaderPatch(mat, "fence-far-v1", (shader) => {
      shader.uniforms.uLcFenceFar = farUniform;
      shader.fragmentShader = patchShader(
        shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uLcFenceFar;"),
        [["#include <alphatest_fragment>", FAR_GLSL]],
        "fence far"
      );
    });
  }
  apply(mat, mat.alphaTest, enabled);
}

/** `?a2c=off`: plain alpha test on every tier, for comparing */
const forcedOff = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("a2c") === "off";

/**
 * On while the scene buffer is multisampled; flipping it recompiles the cut-outs once (it is in the program key).
 * `temporalAa`: the scene is resolved by a temporal AA (Ultra's TAAU), which the sparse cut-outs' alpha hashing needs
 */
export function setAlphaToCoverage(wanted: boolean, temporalAa = false): void {
  const on = wanted && !forcedOff;
  if (on === enabled && temporalAa === temporal) return;
  enabled = on;
  temporal = temporalAa;
  for (const [mat, cutoff] of cutouts) apply(mat, cutoff, on);
}
