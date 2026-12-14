/**
 * GT7 tone mapping's numbers and CPU reference (`gt7-curve.ts`), the one source both renderers' shaders are built
 * from: the GLSL of gt7-tone-mapping.ts (WebGL) and the TSL of webgpu/gt7-tone-mapping-node.ts (WebGPU). No imports,
 * so the WebGPU chunk can share it without pulling in three's WebGL build or postprocessing.
 *
 * Polyphony Digital's SIGGRAPH 2025 Color Volume Mapping operator ("Driving Toward Reality: Physically Based Tone
 * Mapping and Perceptual Fidelity in Gran Turismo 7", Kenichiro Yasutomi, Kentaro Suzuki, Hajime Uchimura; MIT
 * License, CREDITS.md):
 *
 *   1. Linear sRGB (Rec.709) scene radiance into linear Rec.2020 framebuffer units (1.0 = 100 cd/m²).
 *   2. `GTToneMappingCurveV2` (power toe + linear midtone + convergent exponential shoulder) per channel: the
 *      "skewed" highlight response.
 *   3. Both the original and the skewed colour into ITU-R BT.2100 `ICtCp` (SMPTE ST 2084 PQ), which parts intensity
 *      from chroma.
 *   4. A chroma fade by the original's intensity (`fadeStart` 0.98 to `fadeEnd` 1.16 of the target peak's) keeps the
 *      hue of bright paint, kerbs, skies and tail lights and rolls the brightest highlights to white.
 *   5. The skewed RGB and the skewed intensity with the original's chroma blended (`blendRatio` 0.6), held to the
 *      target peak, scaled by the SDR/HDR factor and back to linear sRGB.
 */

// ---------------------------------------------------------------------------
// Reference constants (Polyphony Digital SIGGRAPH 2025 GT7 Tone Mapping v1.0)
// ---------------------------------------------------------------------------

/** Physical luminance (cd/m²) represented by framebuffer value 1.0 */
export const GT7_REFERENCE_LUMINANCE = 100.0;
/** Standard GT7 SDR paper-white target luminance (cd/m²) */
export const GT7_SDR_PAPER_WHITE = 250.0;
/** Target framebuffer luminance for SDR output (`250 / 100 = 2.5`) */
export const GT7_SDR_TARGET_FB = GT7_SDR_PAPER_WHITE / GT7_REFERENCE_LUMINANCE;
/** Maps SDR output back to `[0, 1]` linear sRGB (`100 / 250 = 0.4`) */
export const GT7_SDR_CORRECTION_FACTOR = 1.0 / GT7_SDR_TARGET_FB;

/**
 * Scales LibreCorsa's exposed PBR Linear sRGB scene values into GT7 framebuffer units
 * (`1.0 = 100 cd/m²`). At `1.75`, a `1.0` linear surface maps to `175 cd/m²` (~0.826 sRGB output,
 * matching our existing golden-hour exposure calibration) while preserving highlight roll-off up to
 * ~2.1x linear (direct noon white paint and clouds) before full white convergence.
 */
export const GT7_SDR_INPUT_SCALE = 1.75;

/** Default `GTToneMappingCurveV2` and Color Volume Mapping parameters */
export const GT7_CURVE_ALPHA = 0.25;
export const GT7_CURVE_MID_POINT = 0.538;
export const GT7_CURVE_LINEAR_SECTION = 0.444;
export const GT7_CURVE_TOE_STRENGTH = 1.28;
export const GT7_BLEND_RATIO = 0.6;
export const GT7_FADE_START = 0.98;
export const GT7_FADE_END = 1.16;

/** SMPTE ST 2084 (PQ) constants */
export const GT7_PQ = {
  m1: 2610.0 / 16384.0,
  m2: (2523.0 / 4096.0) * 128.0,
  c1: 3424.0 / 4096.0,
  c2: (2413.0 / 4096.0) * 32.0,
  c3: (2392.0 / 4096.0) * 32.0,
  peakNits: 10000.0,
} as const;

/** A 3x3 matrix, row by row: out[i] = row i . in */
export type Gt7Mat3 = readonly [number, number, number, number, number, number, number, number, number];

/** The colour matrices, row by row (the GLSL writes them column by column, the TSL as row dot products) */
export const GT7_MATRICES = {
  /** Linear Rec.709 (sRGB) -> linear Rec.2020 (ITU-R BT.2087, D65) */
  rec709ToRec2020: [0.627404, 0.329282, 0.0433136, 0.069097, 0.91954, 0.0113612, 0.0163916, 0.0880132, 0.895595],
  /** Linear Rec.2020 -> linear Rec.709 (sRGB) (ITU-R BT.2087, D65) */
  rec2020ToRec709: [1.660491, -0.5876411, -0.0728499, -0.1245505, 1.1328999, -0.0083494, -0.0181508, -0.1005789, 1.1187297],
  /** Linear Rec.2020 -> LMS (ITU-R BT.2100 ICtCp) */
  rec2020ToLms: [1688 / 4096, 2146 / 4096, 262 / 4096, 683 / 4096, 2951 / 4096, 462 / 4096, 99 / 4096, 309 / 4096, 3688 / 4096],
  /** LMS -> linear Rec.2020 */
  lmsToRec2020: [
    3.4366066943330793, -2.5064521186562705, 0.0698454243231915, -0.7913295555989289, 1.9836004517922909, -0.192270896193362,
    -0.0259498996905927, -0.0989137147117265, 1.1248636144023192,
  ],
  /** PQ-encoded L'M'S' -> ICtCp */
  lmspToIctcp: [0.5, 0.5, 0.0, 6610 / 4096, -13613 / 4096, 7003 / 4096, 17933 / 4096, -17390 / 4096, -543 / 4096],
  /** ICtCp -> PQ-encoded L'M'S' */
  ictcpToLmsp: [
    1.0, 0.00860903703793281, 0.11102962500302593, 1.0, -0.00860903703793281, -0.11102962500302593, 1.0, 0.56003133571067909,
    -0.3206271749873188,
  ],
} as const satisfies Record<string, Gt7Mat3>;

export interface Gt7ToneMappingParams {
  /** Target peak luminance of the display in cd/m² (`250` for SDR, e.g. `1000` for HDR) */
  targetPeakNits: number;
  /** True for SDR `[0, 1]` output (applies `1 / targetFb` normalization); false for extended HDR */
  isSdr: boolean;
  /** Multiplier from exposed PBR linear values into GT7 framebuffer units (`1.0 = 100 cd/m²`) */
  inputScale: number;
  alpha: number;
  midPoint: number;
  linearSection: number;
  toeStrength: number;
  blendRatio: number;
  fadeStart: number;
  fadeEnd: number;
}

export const GT7_SDR_DEFAULTS: Readonly<Gt7ToneMappingParams> = {
  targetPeakNits: GT7_SDR_PAPER_WHITE,
  isSdr: true,
  inputScale: GT7_SDR_INPUT_SCALE,
  alpha: GT7_CURVE_ALPHA,
  midPoint: GT7_CURVE_MID_POINT,
  linearSection: GT7_CURVE_LINEAR_SECTION,
  toeStrength: GT7_CURVE_TOE_STRENGTH,
  blendRatio: GT7_BLEND_RATIO,
  fadeStart: GT7_FADE_START,
  fadeEnd: GT7_FADE_END,
};

export interface Gt7CurveCoefficients {
  peakIntensity: number;
  alpha: number;
  midPoint: number;
  linearSection: number;
  toeStrength: number;
  kA: number;
  kB: number;
  kC: number;
}

/** Pre-computes `GTToneMappingCurveV2` shoulder coefficients for a target framebuffer peak */
export function computeGt7Curve(
  peakIntensity: number,
  alpha = GT7_CURVE_ALPHA,
  midPoint = GT7_CURVE_MID_POINT,
  linearSection = GT7_CURVE_LINEAR_SECTION,
  toeStrength = GT7_CURVE_TOE_STRENGTH
): Gt7CurveCoefficients {
  const k = (linearSection - 1.0) / (alpha - 1.0);
  const kA = peakIntensity * linearSection + peakIntensity * k;
  const kB = -peakIntensity * k * Math.exp(linearSection / k);
  const kC = -1.0 / (k * peakIntensity);
  return { peakIntensity, alpha, midPoint, linearSection, toeStrength, kA, kB, kC };
}

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
};

/** Evaluates `GTToneMappingCurveV2` for a single linear framebuffer channel `x` */
export function evaluateGt7Curve(x: number, c: Gt7CurveCoefficients): number {
  if (!Number.isFinite(x) || x <= 0.0) return 0.0;
  if (x < c.linearSection * c.peakIntensity) {
    const wLinear = smoothstep(0.0, c.midPoint, x);
    const toeMapped = c.midPoint * Math.pow(x / c.midPoint, c.toeStrength);
    return (1.0 - wLinear) * toeMapped + wLinear * x;
  }
  return c.kA + c.kB * Math.exp(x * c.kC);
}

/** SMPTE ST 2084 inverse EOTF (linear framebuffer units, `1.0 = 100 nits`, to PQ `[0, 1]`) */
function pqEncodeFb(fb: number): number {
  const y = Math.max(0.0, fb) * (GT7_REFERENCE_LUMINANCE / GT7_PQ.peakNits);
  if (y <= 0.0) return 0.0;
  const ym = Math.pow(y, GT7_PQ.m1);
  return Math.pow((GT7_PQ.c1 + GT7_PQ.c2 * ym) / (1.0 + GT7_PQ.c3 * ym), GT7_PQ.m2);
}

/** SMPTE ST 2084 EOTF (PQ `[0, 1]` to linear framebuffer units, `1.0 = 100 nits`) */
function pqDecodeFb(n: number): number {
  if (n <= 0.0) return 0.0;
  const nm = Math.pow(Math.max(0.0, n), 1.0 / GT7_PQ.m2);
  const num = Math.max(0.0, nm - GT7_PQ.c1);
  const den = Math.max(1e-7, GT7_PQ.c2 - GT7_PQ.c3 * nm);
  return Math.pow(num / den, 1.0 / GT7_PQ.m1) * (GT7_PQ.peakNits / GT7_REFERENCE_LUMINANCE);
}

const mul3 = (m: Gt7Mat3, r: number, g: number, b: number): [number, number, number] => [
  m[0] * r + m[1] * g + m[2] * b,
  m[3] * r + m[4] * g + m[5] * b,
  m[6] * r + m[7] * g + m[8] * b,
];

/** Linear Rec.709 (sRGB) -> Linear Rec.2020 (ITU-R BT.2087, D65) */
export function rec709ToRec2020(r: number, g: number, b: number): [number, number, number] {
  return mul3(GT7_MATRICES.rec709ToRec2020, r, g, b);
}

/** Linear Rec.2020 -> Linear Rec.709 (sRGB) (ITU-R BT.2087, D65) */
export function rec2020ToRec709(r: number, g: number, b: number): [number, number, number] {
  return mul3(GT7_MATRICES.rec2020ToRec709, r, g, b);
}

/** Linear Rec.2020 framebuffer units -> ITU-R BT.2100 `ICtCp` */
export function rec2020ToICtCp(r: number, g: number, b: number): [number, number, number] {
  const [l, m, s] = mul3(GT7_MATRICES.rec2020ToLms, r, g, b);
  return mul3(GT7_MATRICES.lmspToIctcp, pqEncodeFb(l), pqEncodeFb(m), pqEncodeFb(s));
}

/** ITU-R BT.2100 `ICtCp` -> Linear Rec.2020 framebuffer units */
export function ictcpToRec2020(i: number, ct: number, cp: number): [number, number, number] {
  const [lp, mp, sp] = mul3(GT7_MATRICES.ictcpToLmsp, i, ct, cp);
  return mul3(GT7_MATRICES.lmsToRec2020, pqDecodeFb(lp), pqDecodeFb(mp), pqDecodeFb(sp));
}

/**
 * CPU reference GT7 tone mapper: Linear Rec.709 (already multiplied by `exposure`) ->
 * Linear Rec.709 output (`[0, 1]` in SDR mode, or `[0, targetFb]` in HDR mode).
 */
export function gt7ToneMap(
  r: number,
  g: number,
  b: number,
  params: Readonly<Gt7ToneMappingParams> = GT7_SDR_DEFAULTS
): [number, number, number] {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return [0.0, 0.0, 0.0];
  const targetFb = params.targetPeakNits / GT7_REFERENCE_LUMINANCE;
  const curve = computeGt7Curve(targetFb, params.alpha, params.midPoint, params.linearSection, params.toeStrength);
  const targetUcs = rec2020ToICtCp(targetFb, targetFb, targetFb)[0];
  const correction = params.isSdr ? 1.0 / targetFb : 1.0;

  const [r20, g20, b20] = rec709ToRec2020(
    Math.max(0.0, r) * params.inputScale,
    Math.max(0.0, g) * params.inputScale,
    Math.max(0.0, b) * params.inputScale
  );

  const ucs = rec2020ToICtCp(r20, g20, b20);
  const skR = evaluateGt7Curve(r20, curve);
  const skG = evaluateGt7Curve(g20, curve);
  const skB = evaluateGt7Curve(b20, curve);
  const skUcs = rec2020ToICtCp(skR, skG, skB);

  const chromaScale = 1.0 - smoothstep(params.fadeStart, params.fadeEnd, ucs[0] / targetUcs);
  const [scR, scG, scB] = ictcpToRec2020(skUcs[0], ucs[1] * chromaScale, ucs[2] * chromaScale);

  const w = params.blendRatio;
  const outR20 = correction * Math.min(targetFb, (1.0 - w) * skR + w * scR);
  const outG20 = correction * Math.min(targetFb, (1.0 - w) * skG + w * scG);
  const outB20 = correction * Math.min(targetFb, (1.0 - w) * skB + w * scB);

  const [oR, oG, oB] = rec2020ToRec709(outR20, outG20, outB20);
  const hi = params.isSdr ? 1.0 : targetFb;
  return [clamp(oR, 0.0, hi), clamp(oG, 0.0, hi), clamp(oB, 0.0, hi)];
}

/** Convenience SDR GT7 tone mapper with LibreCorsa's calibrated defaults */
export function gt7ToneMapSdr(r: number, g: number, b: number): [number, number, number] {
  return gt7ToneMap(r, g, b, GT7_SDR_DEFAULTS);
}

/** What a shader needs for one display target: the curve and the target's numbers worked out once */
export interface Gt7ShaderConstants {
  /** Target peak in framebuffer units (2.5 for SDR) */
  peakFb: number;
  /** Output scale: 1 / peakFb for SDR (white at 1), 1 for HDR */
  correction: number;
  inputScale: number;
  midPoint: number;
  /** Where the linear section ends and the shoulder starts (linearSection x peakFb) */
  linearLimit: number;
  toeStrength: number;
  kA: number;
  kB: number;
  kC: number;
  /** The target peak's ICtCp intensity (the chroma fade's reference) */
  targetUcs: number;
  blendRatio: number;
  fadeStart: number;
  fadeEnd: number;
  /** The output's top: 1 for SDR, peakFb for HDR */
  outMax: number;
}

/** The shader constants for a display target (SDR: GT7_SDR_DEFAULTS) */
export function gt7ShaderConstants(params: Readonly<Gt7ToneMappingParams> = GT7_SDR_DEFAULTS): Gt7ShaderConstants {
  const peakFb = params.targetPeakNits / GT7_REFERENCE_LUMINANCE;
  const curve = computeGt7Curve(peakFb, params.alpha, params.midPoint, params.linearSection, params.toeStrength);
  return {
    peakFb,
    correction: params.isSdr ? 1.0 / peakFb : 1.0,
    inputScale: params.inputScale,
    midPoint: params.midPoint,
    linearLimit: params.linearSection * peakFb,
    toeStrength: params.toeStrength,
    kA: curve.kA,
    kB: curve.kB,
    kC: curve.kC,
    targetUcs: rec2020ToICtCp(peakFb, peakFb, peakFb)[0],
    blendRatio: params.blendRatio,
    fadeStart: params.fadeStart,
    fadeEnd: params.fadeEnd,
    outMax: params.isSdr ? 1.0 : peakFb,
  };
}

/** The SDR target's shader constants (both renderers' default) */
export const GT7_SDR_SHADER: Readonly<Gt7ShaderConstants> = gt7ShaderConstants();
