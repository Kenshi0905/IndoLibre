/**
 * A low sun ahead washed the picture out (playtest 4 Dec 2026, #12: golden hour at Chang, the sun 14° up and to the right
 * of the nose down the main straight, the road and the sky round the sun one pale haze). An eye, or a camera, stops
 * down facing it: the exposure dips by up to `dipStops` while the view faces a clear sun between ~5° and ~25° up, and
 * the bloom's threshold rises by up to `bloomRise`, so the sunlit haze and the road's sheen don't glow on top of it.
 * Higher, the sun leaves a driving view's frame and the exposure curve has settled; lower, its light is weak and orange
 * (dusk keeps its own look). Back from the sun the exposure opens up again, a little slower than it closed.
 *
 * The environment works the glare out from its camera every frame (golden-hour-environment.ts update) and dips the
 * renderer's exposure, which both renderers' tone mapping read; the post chain raises its bloom's threshold from it
 * (PostFx.setSunGlare).
 */
export const SUN_GLARE = {
  /** The exposure's dip facing the sun, in stops */
  dipStops: 0.4,
  /** How far the bloom's threshold rises facing the sun (from 1.1 on both renderers) */
  bloomRise: 0.4,
  /** The sun's height: the glare grows from `riseDeg[0]` to `riseDeg[1]` and fades from `fadeDeg[0]` to `fadeDeg[1]` */
  riseDeg: [2, 5],
  fadeDeg: [25, 35],
  /**
   * The angle between the view's direction and the sun: all of it within `coneDeg[0]`, none beyond `coneDeg[1]`. The
   * stream's straight had the sun ~30° off the view's axis, at the frame's edge; a chase view's frame reaches ~43° to
   * either side
   */
  coneDeg: [35, 65],
  /** Cloud or rain over `clear[0]` starts to hide the sun, over `clear[1]` it is gone */
  clear: [0.3, 0.8],
  /** The ease's time constants (s): stopping down toward the sun, and opening up away from it */
  closeS: 0.5,
  openS: 1.2,
} as const;

interface Dir {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const clamp01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
const smoothstep = (x: number, a: number, b: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * How much a low sun glares into the view now, 0..1: `view` the camera's forward direction and `sun` the direction to
 * the sun (both unit length), the sun's height in degrees, the cloud cover and the rain 0..1
 */
export function sunGlareTarget(view: Dir, sun: Dir, elevationDeg: number, cloud: number, rain: number): number {
  const { riseDeg, fadeDeg, coneDeg, clear } = SUN_GLARE;
  const height = smoothstep(elevationDeg, riseDeg[0], riseDeg[1]) * (1 - smoothstep(elevationDeg, fadeDeg[0], fadeDeg[1]));
  if (!(height > 0)) return 0;
  const cos = view.x * sun.x + view.y * sun.y + view.z * sun.z;
  if (!Number.isFinite(cos)) return 0;
  const angleDeg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  const facing = 1 - smoothstep(angleDeg, coneDeg[0], coneDeg[1]);
  const seen = 1 - smoothstep(Math.max(cloud, rain), clear[0], clear[1]);
  return height * facing * seen;
}

/** The glare `dtS` seconds on, eased toward `target` (faster toward more glare than back) */
export function easeSunGlare(now: number, target: number, dtS: number): number {
  if (!(dtS > 0)) return now;
  const tau = target > now ? SUN_GLARE.closeS : SUN_GLARE.openS;
  return target + (now - target) * Math.exp(-dtS / tau);
}

/** What the glare multiplies the exposure by: 1 without it, 2^-dipStops (0.76) facing the sun */
export const sunGlareExposureScale = (glare: number): number => 2 ** (-SUN_GLARE.dipStops * clamp01(glare));

/** The bloom's threshold with the glare (the threshold the renderer has without it: `base`) */
export const sunGlareBloomThreshold = (base: number, glare: number): number => base + SUN_GLARE.bloomRise * clamp01(glare);
