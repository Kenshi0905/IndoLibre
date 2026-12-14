import * as THREE from "three/webgpu";
import { clamp, dot, exp, max, min, mix, pow, smoothstep, step, vec2, vec3 } from "three/tsl";
import { GT7_MATRICES, GT7_PQ, GT7_REFERENCE_LUMINANCE, GT7_SDR_SHADER, type Gt7Mat3, type Gt7ShaderConstants } from "../gt7-curve";
import { finiteRgb } from "./sky";

/*
 * GT7 tone mapping on WebGPU: the TSL twin of gt7-tone-mapping.ts's GLSL (WebGL), the same steps written from the same
 * numbers (gt7-curve.ts, the one source of both), so either renderer's picture is the same operator. Used by the post
 * chain's last pass (post.ts), the HUD mirror's composite (mirrors.ts) and, as the renderer's CustomToneMapping, any
 * draw straight to the canvas through three's output transform. scripts/verify/verify-gt7-tonemapping.ts checks it
 * against the CPU reference and the GLSL on the GPU.
 */

type F = THREE.Node<"float">;
type V2 = THREE.Node<"vec2">;
type V3 = THREE.Node<"vec3">;

/** out[i] = row i . v (gt7-curve.ts keeps its matrices row by row) */
const mulRows = (m: Gt7Mat3, v: V3): V3 =>
  vec3(dot(vec3(m[0], m[1], m[2]), v), dot(vec3(m[3], m[4], m[5]), v), dot(vec3(m[6], m[7], m[8]), v)) as unknown as V3;

/** pow that is 0 for zero or negative input (never NaN), as the GLSL's gt7SafePow */
const safePow = (v: V3, p: number): V3 => pow(max(v, vec3(1e-10)), vec3(p)).mul(step(vec3(1e-10), v)) as unknown as V3;

/**
 * SMPTE ST 2084 inverse EOTF: framebuffer units (1 = 100 nits) to PQ, on three or two channels ((c1 + c2 ym) /
 * (1 + c3 ym) is at least c1, so its pow needs no guard)
 */
const pqEncode = <T extends V3 | V2>(fb: T, n: 2 | 3): T => {
  // (typed as vec3 for TSL's overloads; the same nodes build either width)
  const v = (x: number) => (n === 3 ? vec3(x) : vec2(x)) as unknown as V3;
  const y = max(fb as unknown as V3, v(0.0)).mul(GT7_REFERENCE_LUMINANCE / GT7_PQ.peakNits) as unknown as V3;
  const ym = pow(max(y, v(1e-10)), v(GT7_PQ.m1)).mul(step(v(1e-10), y)) as unknown as V3;
  return pow(ym.mul(GT7_PQ.c2).add(GT7_PQ.c1).div(ym.mul(GT7_PQ.c3).add(1.0)), v(GT7_PQ.m2)).mul(step(v(1e-10), y)) as unknown as T;
};

/** SMPTE ST 2084 EOTF: PQ to framebuffer units */
const pqDecode = (n: V3): V3 => {
  const nm = safePow(n, 1.0 / GT7_PQ.m2);
  const num = max(nm.sub(GT7_PQ.c1), vec3(0.0));
  const den = max(nm.mul(-GT7_PQ.c3).add(GT7_PQ.c2), vec3(1e-7));
  return safePow(num.div(den) as unknown as V3, 1.0 / GT7_PQ.m1).mul(GT7_PQ.peakNits / GT7_REFERENCE_LUMINANCE) as unknown as V3;
};


/**
 * GTToneMappingCurveV2 on three channels at once: the toe blended into the linear section, then the shoulder (the
 * GLSL's gt7EvaluateCurve per channel; `x` is never negative here)
 */
const curve = (x: V3, k: Gt7ShaderConstants): V3 => {
  const toe = pow(max(x, vec3(1e-10)).div(k.midPoint), vec3(k.toeStrength)).mul(k.midPoint).mul(step(vec3(1e-10), x));
  const linear = mix(toe, x, smoothstep(0.0, k.midPoint, x));
  const shoulder = exp(x.mul(k.kC)).mul(k.kB).add(k.kA);
  return mix(linear, shoulder, step(vec3(k.linearLimit), x)) as unknown as V3;
};

/**
 * GT7 tone mapping of a linear Rec.709 colour at `exposure`: linear Rec.709 out, 0..1 for SDR (the default), 0..peak
 * (framebuffer units, 1 = 100 nits) for an HDR target's constants (gt7ShaderConstants with isSdr false).
 *
 * The reference's steps with the ICtCp matrices folded away, as the GLSL: ICtCp's intensity is (L' + M') / 2, so the
 * skewed colour needs only L' and M' encoded; the colour with the skewed intensity and the original's chroma times
 * chromaScale is, in L'M'S', the original's L'M'S' about its own intensity, scaled by chromaScale, around the skewed
 * intensity
 */
export function gt7ToneMapping(color: V3, exposure: F | number, k: Readonly<Gt7ShaderConstants> = GT7_SDR_SHADER): V3 {
  const safeIn = max(finiteRgb(color.mul(exposure) as unknown as V3), vec3(0.0)) as unknown as V3;
  const rgb2020 = mulRows(GT7_MATRICES.rec709ToRec2020, safeIn.mul(k.inputScale) as unknown as V3);
  const lmsP = pqEncode(mulRows(GT7_MATRICES.rec2020ToLms, rgb2020), 3);
  const intensity = lmsP.x.add(lmsP.y).mul(0.5);
  const skewed = curve(rgb2020, k);
  const skewedLms = mulRows(GT7_MATRICES.rec2020ToLms, skewed);
  const skewedLmP = pqEncode(vec2(skewedLms.x, skewedLms.y) as unknown as V2, 2);
  const skewedIntensity = skewedLmP.x.add(skewedLmP.y).mul(0.5);
  const chromaScale = smoothstep(k.fadeStart, k.fadeEnd, intensity.div(k.targetUcs)).oneMinus();
  const scaled = mulRows(
    GT7_MATRICES.lmsToRec2020,
    pqDecode(vec3(skewedIntensity).add(lmsP.sub(vec3(intensity)).mul(chromaScale)) as unknown as V3)
  );
  const blended = mix(skewed, scaled, k.blendRatio);
  const out2020 = min(blended, vec3(k.peakFb)).mul(k.correction) as unknown as V3;
  return clamp(mulRows(GT7_MATRICES.rec2020ToRec709, out2020), 0.0, k.outMax) as unknown as V3;
}

/**
 * GT7 as this renderer's THREE.CustomToneMapping (configureRenderer sets renderer.toneMapping to it on both renderers):
 * a draw straight to the canvas through three's output transform is tone mapped as the post chain's image is
 */
export function installGt7ToneMapping(renderer: unknown): void {
  const library = (renderer as { library?: { addToneMapping(fn: unknown, mapping: number): void; getToneMappingFunction(mapping: number): unknown } })
    .library;
  // Once per renderer (a kept renderer serves the next session too)
  if (!library || library.getToneMappingFunction(THREE.CustomToneMapping)) return;
  library.addToneMapping((color: V3, exposure: F) => gt7ToneMapping(color, exposure), THREE.CustomToneMapping);
}
