/**
 * Gran Turismo 7 (GT7) Physically Based Tone Mapping operator (`gt7-tone-mapping.ts`).
 *
 * Implements Polyphony Digital's SIGGRAPH 2025 Color Volume Mapping operator
 * ("Driving Toward Reality: Physically Based Tone Mapping and Perceptual Fidelity in Gran Turismo 7",
 * Kenichiro Yasutomi, Kentaro Suzuki, Hajime Uchimura; MIT License):
 *
 *   1. Converts Linear sRGB (Rec.709) scene radiance into Linear Rec.2020 framebuffer units
 *      (where 1.0 corresponds to 100 cd/m²).
 *   2. Evaluates `GTToneMappingCurveV2` (power toe + linear midtone + convergent exponential shoulder)
 *      per channel to produce the "skewed" highlight response.
 *   3. Transforms both original and skewed colors into the ITU-R BT.2100 `ICtCp` perceptually uniform
 *      color space (using the SMPTE ST 2084 PQ EOTF / inverse EOTF) to decouple intensity from chroma.
 *   4. Applies a luminance-dependent chroma fade (`fadeStart = 0.98`, `fadeEnd = 1.16` relative to
 *      target peak intensity in `ICtCp`) to preserve true hue in bright car paint, kerbs, skies, and
 *      taillights while rolling extreme highlights smoothly toward white.
 *   5. Blends the per-channel skewed RGB and the UCS chroma-scaled RGB (`blendRatio = 0.6`), clamps to
 *      the display target peak luminance, applies the SDR/HDR correction factor, and converts back to
 *      Linear sRGB (Rec.709).
 *
 * Exports:
 *   - `Gt7ToneMappingEffect`: drop-in `postprocessing` Effect merged into the terminal `EffectPass`.
 *   - `installGt7ThreeToneMapping`: registers GT7 as `THREE.CustomToneMapping` so direct-to-screen
 *     draws (virtual rear-view mirror, WebXR) match the composer output identically.
 *   - `gt7ToneMapSdr` / `gt7ToneMap`: CPU reference implementation sharing identical constants for
 *     headless verification and lighting calibration (re-exported from gt7-curve.ts, where the numbers live: the
 *     WebGPU renderer's TSL twin, webgpu/gt7-tone-mapping-node.ts, is built from the same ones).
 */

import * as THREE from "three";
import { Effect } from "postprocessing";
import { GT7_MATRICES, GT7_PQ, GT7_REFERENCE_LUMINANCE, GT7_SDR_SHADER, type Gt7Mat3 } from "./gt7-curve";

export {
  GT7_BLEND_RATIO,
  GT7_CURVE_ALPHA,
  GT7_CURVE_LINEAR_SECTION,
  GT7_CURVE_MID_POINT,
  GT7_CURVE_TOE_STRENGTH,
  GT7_FADE_END,
  GT7_FADE_START,
  GT7_MATRICES,
  GT7_PQ,
  GT7_REFERENCE_LUMINANCE,
  GT7_SDR_CORRECTION_FACTOR,
  GT7_SDR_DEFAULTS,
  GT7_SDR_INPUT_SCALE,
  GT7_SDR_PAPER_WHITE,
  GT7_SDR_SHADER,
  GT7_SDR_TARGET_FB,
  computeGt7Curve,
  evaluateGt7Curve,
  gt7ShaderConstants,
  gt7ToneMap,
  gt7ToneMapSdr,
  ictcpToRec2020,
  rec2020ToICtCp,
  rec2020ToRec709,
  rec709ToRec2020,
} from "./gt7-curve";
export type { Gt7CurveCoefficients, Gt7Mat3, Gt7ShaderConstants, Gt7ToneMappingParams } from "./gt7-curve";

// ---------------------------------------------------------------------------
// GLSL, written from gt7-curve.ts's numbers (the WebGPU TSL reads the same ones)
// ---------------------------------------------------------------------------

/** A GLSL float literal at full single precision */
const f = (x: number): string => {
  const s = x.toPrecision(9);
  return /[.e]/.test(s) ? s : `${s}.0`;
};
/** A row-by-row matrix as a GLSL mat3 (whose constructor takes columns) */
const glslMat3 = (m: Gt7Mat3): string =>
  `mat3(${[m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]].map(f).join(", ")})`;

const SDR = GT7_SDR_SHADER;

/**
 * Self-contained GLSL implementation of Polyphony Digital's GT7 SDR Color Volume Mapping operator.
 * Every helper is prefixed `gt7` so it can be embedded cleanly in both `postprocessing` effects and
 * `THREE.ShaderChunk.tonemapping_pars_fragment` without symbol collisions.
 */
export const GT7_TONE_MAPPING_GLSL = /* glsl */ `
#ifndef GT7_TONE_MAPPING_INCLUDED
#define GT7_TONE_MAPPING_INCLUDED
const float GT7_PEAK_FB = ${f(SDR.peakFb)};
const float GT7_SDR_CORRECTION = ${f(SDR.correction)};
const float GT7_INPUT_SCALE = ${f(SDR.inputScale)};
const float GT7_MID_POINT = ${f(SDR.midPoint)};
const float GT7_LINEAR_LIMIT = ${f(SDR.linearLimit)};
const float GT7_TOE_STRENGTH = ${f(SDR.toeStrength)};
const float GT7_KA = ${f(SDR.kA)};
const float GT7_KB = ${f(SDR.kB)};
const float GT7_KC = ${f(SDR.kC)};
const float GT7_TARGET_UCS = ${f(SDR.targetUcs)};
const float GT7_BLEND_RATIO = ${f(SDR.blendRatio)};
const float GT7_FADE_START = ${f(SDR.fadeStart)};
const float GT7_FADE_END = ${f(SDR.fadeEnd)};

const float GT7_PQ_M1 = ${f(GT7_PQ.m1)};
const float GT7_PQ_M2 = ${f(GT7_PQ.m2)};
const float GT7_PQ_INV_M1 = ${f(1.0 / GT7_PQ.m1)};
const float GT7_PQ_INV_M2 = ${f(1.0 / GT7_PQ.m2)};
const float GT7_PQ_C1 = ${f(GT7_PQ.c1)};
const float GT7_PQ_C2 = ${f(GT7_PQ.c2)};
const float GT7_PQ_C3 = ${f(GT7_PQ.c3)};
const float GT7_FB_TO_PQ = ${f(GT7_REFERENCE_LUMINANCE / GT7_PQ.peakNits)};
const float GT7_PQ_TO_FB = ${f(GT7_PQ.peakNits / GT7_REFERENCE_LUMINANCE)};

const mat3 GT7_REC709_TO_REC2020 = ${glslMat3(GT7_MATRICES.rec709ToRec2020)};
const mat3 GT7_REC2020_TO_REC709 = ${glslMat3(GT7_MATRICES.rec2020ToRec709)};
const mat3 GT7_REC2020_TO_LMS = ${glslMat3(GT7_MATRICES.rec2020ToLms)};
const mat3 GT7_LMS_TO_REC2020 = ${glslMat3(GT7_MATRICES.lmsToRec2020)};

// Guarded pow so zero/negative inputs never yield NaN on mobile drivers
vec3 gt7SafePow(vec3 v, float p) {
  return pow(max(v, vec3(1e-10)), vec3(p)) * step(vec3(1e-10), v);
}

vec3 gt7PqEncode(vec3 fb) {
  vec3 y = max(fb, vec3(0.0)) * GT7_FB_TO_PQ;
  vec3 ym = gt7SafePow(y, GT7_PQ_M1);
  // (c1 + c2 ym) / (1 + c3 ym) is at least c1: no guard needed on the second pow
  return pow((GT7_PQ_C1 + GT7_PQ_C2 * ym) / (1.0 + GT7_PQ_C3 * ym), vec3(GT7_PQ_M2)) * step(vec3(1e-10), y);
}

vec3 gt7PqDecode(vec3 n) {
  vec3 nm = gt7SafePow(n, GT7_PQ_INV_M2);
  vec3 num = max(nm - GT7_PQ_C1, vec3(0.0));
  vec3 den = max(GT7_PQ_C2 - GT7_PQ_C3 * nm, vec3(1e-7));
  return gt7SafePow(num / den, GT7_PQ_INV_M1) * GT7_PQ_TO_FB;
}

vec2 gt7PqEncode(vec2 fb) {
  vec2 y = max(fb, vec2(0.0)) * GT7_FB_TO_PQ;
  vec2 ym = pow(max(y, vec2(1e-10)), vec2(GT7_PQ_M1)) * step(vec2(1e-10), y);
  // (c1 + c2 ym) / (1 + c3 ym) is at least c1: no guard needed on the second pow
  return pow((GT7_PQ_C1 + GT7_PQ_C2 * ym) / (1.0 + GT7_PQ_C3 * ym), vec2(GT7_PQ_M2)) * step(vec2(1e-10), y);
}

float gt7EvaluateCurve(float x) {
  if (x <= 0.0) return 0.0;
  // The linear section: past the mid point the toe's weight is 0 (smoothstep is 1), so no pow
  if (x >= GT7_MID_POINT && x < GT7_LINEAR_LIMIT) return x;
  if (x < GT7_LINEAR_LIMIT) {
    float wLinear = smoothstep(0.0, GT7_MID_POINT, x);
    float toeMapped = (x > 1e-10) ? (GT7_MID_POINT * pow(x / GT7_MID_POINT, GT7_TOE_STRENGTH)) : 0.0;
    return mix(toeMapped, x, wLinear);
  }
  return GT7_KA + GT7_KB * exp(x * GT7_KC);
}

/*
 * The reference's steps with the ICtCp matrices folded away (the same result, fewer pows): ICtCp's intensity is
 * (L' + M') / 2, so the skewed colour needs only L' and M' encoded; and the colour with the skewed intensity and the
 * original's chroma times chromaScale is, in L'M'S', the original's L'M'S' about its own intensity, scaled by
 * chromaScale, around the skewed intensity (ICtCp -> L'M'S' adds the intensity to every channel)
 */
vec3 gt7ToneMapSdr(vec3 linearRec709) {
  // Non-finite input to black by its exponent bits (finite-guard.ts): isnan/isinf would make ANGLE compile the whole
  // pass without Metal's fast maths (the terminal pass ~15x dearer on Apple GPUs)
  vec3 safeIn = any(equal(floatBitsToUint(linearRec709) & 0x7f800000u, uvec3(0x7f800000u))) ? vec3(0.0) : max(linearRec709, vec3(0.0));
  vec3 rgb2020 = GT7_REC709_TO_REC2020 * (safeIn * GT7_INPUT_SCALE);
  vec3 lmsP = gt7PqEncode(GT7_REC2020_TO_LMS * rgb2020);
  float intensity = 0.5 * (lmsP.x + lmsP.y);
  vec3 skewed = vec3(
    gt7EvaluateCurve(rgb2020.r),
    gt7EvaluateCurve(rgb2020.g),
    gt7EvaluateCurve(rgb2020.b)
  );
  vec2 skewedLmP = gt7PqEncode((GT7_REC2020_TO_LMS * skewed).xy);
  float skewedIntensity = 0.5 * (skewedLmP.x + skewedLmP.y);
  float chromaScale = 1.0 - smoothstep(GT7_FADE_START, GT7_FADE_END, intensity / GT7_TARGET_UCS);
  vec3 scaled = GT7_LMS_TO_REC2020 * gt7PqDecode(vec3(skewedIntensity) + chromaScale * (lmsP - vec3(intensity)));
  vec3 blended = mix(skewed, scaled, GT7_BLEND_RATIO);
  vec3 out2020 = GT7_SDR_CORRECTION * min(blended, vec3(GT7_PEAK_FB));
  return clamp(GT7_REC2020_TO_REC709 * out2020, 0.0, 1.0);
}
#endif
`;

// ---------------------------------------------------------------------------
// Postprocessing Effect & Three.js CustomToneMapping registration
// ---------------------------------------------------------------------------

/**
 * `postprocessing` Effect applying GT7 tone mapping inside the merged terminal `EffectPass`.
 * Syncs its exposure uniform from `renderer.toneMappingExposure` every frame.
 */
export class Gt7ToneMappingEffect extends Effect {
  constructor(initialExposure = 1.0) {
    super(
      "Gt7ToneMappingEffect",
      /* glsl */ `
uniform float uGt7Exposure;
${GT7_TONE_MAPPING_GLSL}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  outputColor = vec4(gt7ToneMapSdr(inputColor.rgb * uGt7Exposure), inputColor.a);
}
`,
      {
        uniforms: new Map<string, THREE.Uniform>([["uGt7Exposure", new THREE.Uniform(initialExposure)]]),
      }
    );
  }

  override update(renderer: THREE.WebGLRenderer): void {
    (this.uniforms.get("uGt7Exposure") as THREE.Uniform<number>).value = renderer.toneMappingExposure;
  }
}

const CUSTOM_TONEMAPPING_STUB = "vec3 CustomToneMapping( vec3 color ) { return color; }";
let threeCustomInstalled = false;

/**
 * Installs GT7 SDR tone mapping into `THREE.ShaderChunk.tonemapping_pars_fragment` so any material
 * rendered directly to screen with `renderer.toneMapping = THREE.CustomToneMapping` (such as the
 * virtual rear-view mirror or WebXR) matches the composer's `Gt7ToneMappingEffect`. Idempotent.
 */
export function installGt7ThreeToneMapping(): void {
  if (threeCustomInstalled) return;
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  if (chunk.includes("gt7ToneMapSdr")) {
    threeCustomInstalled = true;
    return;
  }
  if (!chunk.includes(CUSTOM_TONEMAPPING_STUB)) {
    throw new Error("THREE.ShaderChunk.tonemapping_pars_fragment does not contain the expected CustomToneMapping stub");
  }
  THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(
    CUSTOM_TONEMAPPING_STUB,
    `${GT7_TONE_MAPPING_GLSL}\nvec3 CustomToneMapping( vec3 color ) { return gt7ToneMapSdr( color * toneMappingExposure ); }`
  );
  threeCustomInstalled = true;
}
