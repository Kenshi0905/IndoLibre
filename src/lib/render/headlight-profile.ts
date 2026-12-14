/**
 * The low beam's shape, shared by every renderer: how bright a headlight is at `h` degrees right and `v` degrees above
 * its beam's axis, against the hot spot's 1.
 *
 * A dipped headlight is not a cone. Its light stops at a sharp cut-off a little above the axis (flat on the side of
 * oncoming traffic, stepping up 15 degrees on the kerb side, so signs and the verge further on get some), it is
 * brightest just under that line, and it falls off fast towards the bumper so the road near the car isn't a white
 * patch: the lit road reads even from about 10 m to the hot spot 40-60 m on, and wide to the sides close in. A little
 * light gets above the cut-off (signs and walls ahead show faintly), none goes up into the sky.
 *
 * The axis is aimed slightly down (car-headlights.ts), so the cut-off lands near the horizon. Angles are tangents of
 * the real angles in degrees (the shaders get them that way, cheaply): close enough for a beam this flat.
 *
 * Used by WebGL's spot lights (`LOW_BEAM_GLSL`, patched into three's spot-light term), Ultra's shaped headlight
 * (webgpu/headlight-beam.ts, the same maths in TSL) and the tests.
 */

/** Where the cut-off sits above the axis on the oncoming side (deg), its step up on the kerb side and how steep */
export const CUTOFF_DEG = 0.5;
export const CUTOFF_STEP_DEG = 1.2;
export const CUTOFF_STEP_SLOPE = 0.27;
export const CUTOFF_STEP_FROM_DEG = 1;
/** The cut-off's soft edge: from fully lit this far under the line to dark this far over it (deg) */
export const CUTOFF_SOFT_UNDER = 0.55;
export const CUTOFF_SOFT_OVER = 0.35;
/** The hot band's depth under the cut-off and the foreground's fall-off (deg, power) */
export const HOT_BAND_DEG = 0.8;
export const FALLOFF_DEG = 3;
export const FALLOFF_POWER = 2.6;
/** The hot spot's width and its lean to the kerb side, the wide spread and how it widens downwards (deg) */
export const HOT_WIDTH_DEG = 9;
export const HOT_LEAN_DEG = 1.5;
export const SPREAD_DEG = 22;
export const SPREAD_WIDEN = 1.2;
/** The hot spot's share against the spread's */
export const HOT_SHARE = 0.6;
/** Light above the cut-off (signs, walls ahead), and how far round it reaches (deg) */
export const STRAY = 0.03;
export const STRAY_V_DEG = 12;
export const STRAY_H_DEG = 30;

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** The low beam's relative brightness at `h` degrees right and `v` degrees above its axis (hot spot 1) */
export function lowBeam(h: number, v: number): number {
  const cut = CUTOFF_DEG + Math.min(Math.max((h - CUTOFF_STEP_FROM_DEG) * CUTOFF_STEP_SLOPE, 0), CUTOFF_STEP_DEG);
  const d = cut - v;
  const edge = smoothstep(-CUTOFF_SOFT_OVER, CUTOFF_SOFT_UNDER, d);
  const vert = 1 / (1 + Math.pow(Math.max(d - HOT_BAND_DEG, 0) / FALLOFF_DEG, FALLOFF_POWER));
  const hot = Math.exp(-(((h - HOT_LEAN_DEG) / HOT_WIDTH_DEG) ** 2));
  const wide = Math.exp(-((h / (SPREAD_DEG + SPREAD_WIDEN * Math.max(d, 0))) ** 2));
  const stray = STRAY * Math.exp(-((v / STRAY_V_DEG) ** 2)) * Math.exp(-((h / STRAY_H_DEG) ** 2));
  return edge * vert * (HOT_SHARE * hot + (1 - HOT_SHARE) * wide) + stray * (1 - edge);
}

/** 1/(1 + x² + x⁴/2): the Gaussian's stand-in in `lowBeamLite` (no exp), within a few % of exp(-x²) out to x = 1.5 */
const bell = (x: number) => 1 / (1 + x * x * (1 + 0.5 * x * x));

/**
 * The low beam for the other cars' merged beams (opponent-beams.ts), which every circuit pixel loops over: the same
 * cut-off, hot band and spread as `lowBeam` with the transcendentals swapped out (`bell` for the Gaussians, a square for
 * the fall-off's power) and no stray light above the cut-off. Within ~0.1 of `lowBeam` where the road is lit
 */
export function lowBeamLite(h: number, v: number): number {
  const cut = CUTOFF_DEG + Math.min(Math.max((h - CUTOFF_STEP_FROM_DEG) * CUTOFF_STEP_SLOPE, 0), CUTOFF_STEP_DEG);
  const d = cut - v;
  const edge = smoothstep(-CUTOFF_SOFT_OVER, CUTOFF_SOFT_UNDER, d);
  const q = Math.max(d - HOT_BAND_DEG, 0) / FALLOFF_DEG;
  const vert = 1 / (1 + q * q);
  const hot = bell((h - HOT_LEAN_DEG) / HOT_WIDTH_DEG);
  const wide = bell(h / (SPREAD_DEG + SPREAD_WIDEN * Math.max(d, 0)));
  return edge * vert * (HOT_SHARE * hot + (1 - HOT_SHARE) * wide);
}

const f = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

/** `float lcLowBeam( float h, float v )`: `lowBeam` in GLSL (the same constants, so the same shape) */
export const LOW_BEAM_GLSL = /* glsl */ `
float lcLowBeam( float h, float v ) {
	float cut = ${f(CUTOFF_DEG)} + clamp( ( h - ${f(CUTOFF_STEP_FROM_DEG)} ) * ${f(CUTOFF_STEP_SLOPE)}, 0.0, ${f(CUTOFF_STEP_DEG)} );
	float d = cut - v;
	float edge = smoothstep( -${f(CUTOFF_SOFT_OVER)}, ${f(CUTOFF_SOFT_UNDER)}, d );
	float vert = 1.0 / ( 1.0 + pow( max( d - ${f(HOT_BAND_DEG)}, 0.0 ) / ${f(FALLOFF_DEG)}, ${f(FALLOFF_POWER)} ) );
	float hotX = ( h - ${f(HOT_LEAN_DEG)} ) / ${f(HOT_WIDTH_DEG)};
	float wideX = h / ( ${f(SPREAD_DEG)} + ${f(SPREAD_WIDEN)} * max( d, 0.0 ) );
	float stray = ${f(STRAY)} * exp( - ( v * v ) / ${f(STRAY_V_DEG * STRAY_V_DEG)} ) * exp( - ( h * h ) / ${f(STRAY_H_DEG * STRAY_H_DEG)} );
	return edge * vert * ( ${f(HOT_SHARE)} * exp( - hotX * hotX ) + ${f(1 - HOT_SHARE)} * exp( - wideX * wideX ) ) + stray * ( 1.0 - edge );
}
`;

/** `float lcLowBeamLite( float h, float v )`: `lowBeamLite` in GLSL */
export const LOW_BEAM_LITE_GLSL = /* glsl */ `
float lcBell( float x ) {
	float x2 = x * x;
	return 1.0 / ( 1.0 + x2 * ( 1.0 + 0.5 * x2 ) );
}
float lcLowBeamLite( float h, float v ) {
	float cut = ${f(CUTOFF_DEG)} + clamp( ( h - ${f(CUTOFF_STEP_FROM_DEG)} ) * ${f(CUTOFF_STEP_SLOPE)}, 0.0, ${f(CUTOFF_STEP_DEG)} );
	float d = cut - v;
	float edge = smoothstep( -${f(CUTOFF_SOFT_OVER)}, ${f(CUTOFF_SOFT_UNDER)}, d );
	float q = max( d - ${f(HOT_BAND_DEG)}, 0.0 ) / ${f(FALLOFF_DEG)};
	float hot = lcBell( ( h - ${f(HOT_LEAN_DEG)} ) / ${f(HOT_WIDTH_DEG)} );
	float wide = lcBell( h / ( ${f(SPREAD_DEG)} + ${f(SPREAD_WIDEN)} * max( d, 0.0 ) ) );
	return edge / ( 1.0 + q * q ) * ( ${f(HOT_SHARE)} * hot + ${f(1 - HOT_SHARE)} * wide );
}
`;
