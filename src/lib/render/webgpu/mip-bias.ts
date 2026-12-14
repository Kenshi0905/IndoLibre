import * as THREE from "three/webgpu";
import { uniform } from "three/tsl";

/*
 * A texture mip bias for Ultra's temporal resolve (post.ts sets it from the TAA mode). The resolve gathers detail from
 * jittered frames, but each frame still picks its mip for the pixel it draws: at Quality's 77 % that is a mip sized for
 * a 77 % image, and the boards' lettering, the kerbs' paint and the asphalt's grain came out of the resolve softer
 * than High's native frame. Sampling a little sharper (`log2(scale) + MIP_BIAS_TAA`) lets the jittered frames carry
 * the detail the canvas has room for; the resolve averages the extra shimmer away.
 *
 * Every texture a scene material samples with an implicit level (its maps, the patches' own textures) takes the bias, in
 * the fragment stage only. The bias is a uniform (0 without the TAA: WebGPU's High, three screens), so the shaders are
 * the same in every mode and a switch between modes builds nothing. Left alone: an explicit level, gradient or bias,
 * a depth comparison, a texture without mipmaps, and the post chain's own passes (its full-screen quads).
 */

/** The bias on top of the TAA's resolution share (log2 of it): a touch sharper at Native too */
export const MIP_BIAS_TAA = -0.5;

/** The bias every scene texture samples with now (post.ts) */
export const mipBias = uniform(0);

type Snippet = string | null | undefined;
type Builder = { shaderStage: string; object?: { isQuadMesh?: boolean } | null; isUnfilterable?(t: THREE.Texture): boolean };

const proto = THREE.TextureNode.prototype as unknown as {
  generateSnippet(this: THREE.TextureNode, builder: Builder, ...rest: Snippet[]): string;
};
const ownSnippet = proto.generateSnippet;

const mipmapped = (t: THREE.Texture): boolean =>
  !(t as THREE.Texture & { isDepthTexture?: boolean }).isDepthTexture &&
  (t.minFilter === THREE.LinearMipmapLinearFilter ||
    t.minFilter === THREE.LinearMipmapNearestFilter ||
    t.minFilter === THREE.NearestMipmapLinearFilter ||
    t.minFilter === THREE.NearestMipmapNearestFilter) &&
  (t.generateMipmaps || (t.mipmaps?.length ?? 0) > 1);

// At the snippet, per shader stage (a node's properties are shared by its stages: a bias set there would reach a
// vertex stage's read too, where WGSL has no bias)
proto.generateSnippet = function (builder, textureProperty, uvSnippet, levelSnippet, biasSnippet, depthSnippet, compareSnippet, gradSnippet, gatherSnippet, ...rest) {
  const node = this as unknown as { sampler: boolean; value: THREE.Texture | null };
  const tex = node.value;
  if (
    !levelSnippet &&
    !biasSnippet &&
    !gradSnippet &&
    !compareSnippet &&
    !gatherSnippet &&
    builder.shaderStage === "fragment" &&
    !builder.object?.isQuadMesh &&
    node.sampler &&
    tex &&
    mipmapped(tex) &&
    builder.isUnfilterable?.(tex) !== true
  ) {
    biasSnippet = (mipBias as unknown as { build(b: unknown, type: string): string }).build(builder, "float");
  }
  return ownSnippet.call(this, builder, textureProperty, uvSnippet, levelSnippet, biasSnippet, depthSnippet, compareSnippet, gradSnippet, gatherSnippet, ...rest);
};
