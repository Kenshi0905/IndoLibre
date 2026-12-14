/*
 * The lighting overhaul's tunables, shared by both renderers (WebGL's GLSL passes and patches, WebGPU's TSL nodes):
 * ambient occlusion, the sun's soft shadows, the sky's share of the fill light, the floodlights' real lights and the
 * baked circuit occlusion. Plain numbers only (no three imports), so the WebGPU chunk and the WebGL bundle read the
 * same values.
 *
 * Every feature has an address switch for A/B shots and cost measurements: `?light-<name>=off` leaves it out
 * (`ao`, `pcss`, `skyfill`, `flood`, `bakedao`, `probes`), and `?light-ao=debug` shows the raw occlusion.
 */

/**
 * Screen-space ambient occlusion (Medium / High on both renderers, never on Low or touch screens). Computed at half
 * resolution from the scene's depth, blurred depth-aware and multiplied into the scene's light before the clouds'
 * haze, bloom and tone mapping. Bright pixels (lamps, the sky in glass, specular glints) keep their light, so the
 * darkening reads as occluded ambient light in creases and under the car rather than a grey film.
 */
export const AO = {
  /** World radius of the occlusion search (m): wheel arches, the car's floor, barrier bases and kerbs against grass */
  radiusM: 1.0,
  /** Strength (SAO-style estimator, 1 = the reference) */
  intensity: 2.0,
  /** Ignores creases shallower than this (m, grows with distance) so flat tarmac stays clean */
  biasM: 0.03,
  /**
   * Ignores what stands less steeply than this above the surface (sine of the angle): a faceted hillside or a camber
   * seen at a grazing angle doesn't band
   */
  angleBias: 0.22,
  /**
   * The largest screen radius (share of the frame's height), so the cockpit's near walls and the car seen from the
   * chase views don't search the whole screen: WebGL's SAO and WebGPU's GTAO (its world radius capped to this) both
   */
  maxRadiusShare: 0.12,
  /** Samples per pixel: High and Medium (WebGL); WebGPU's GTAO takes its own count below */
  samplesHigh: 12,
  samplesMedium: 8,
  /** Turns of the sample spiral */
  spiralTurns: 7,
  /** Fades out between these view distances (m): far scenery is covered by the haze and the AO can't resolve it */
  fadeStartM: 40,
  fadeEndM: 110,
  /**
   * Near-field attenuation inside the cockpit (m): enclosed cabin walls sit 0.3-1.2 m from the driver's eye, where a
   * full outdoor world radius (1.0-2.4 m) crushes the dashboard and wheel to black. Ramps from `nearFloor` up to 1.0
   * outside the cabin so exterior car and track occlusion stays at full strength.
   */
  nearStartM: 0.4,
  nearEndM: 1.8,
  nearFloor: 0.25,
  /** HDR luminance where pixels start and finish keeping their light (lamps, glints, the sky seen in glass) */
  keepLumStart: 2.5,
  keepLumEnd: 8,
  /**
   * WebGPU GTAO (three's GTAONode): its radius (m; its horizon search reads weaker than SAO's estimate at the same
   * radius), the power on its result, thickness (m) and samples. Tuned on the raw view to match WebGL's darkening
   */
  gtaoRadiusM: 1.6,
  gtaoPower: 2.4,
  gtaoSamples: 16,
  gtaoThicknessM: 2,
  gtaoDistanceExponent: 1,
  /**
   * WebGPU GTAO's denoise: a depth-aware box this many half-resolution texels each side, before the composite's 3x3.
   * GTAO rotates its rays by a 5 x 5 noise tile, so a 5 x 5 box (2 each side) averages every rotation once; the 3x3
   * alone left the tile's pattern as a grain on curved car panels
   */
  gtaoBlurTexels: 2,
  /** Depth-aware blur reach at half resolution (taps each side) and how much depth may differ (share of distance) */
  blurTaps: 4,
  blurDepthShare: 0.04,
} as const;

/**
 * The sun's soft shadows on High and Ultra (Medium keeps the fixed PCF edge): the penumbra widens with the distance
 * from the shadow's caster to where it falls, as under a real sun (0.53 deg wide). The blocker distance is estimated
 * with a few depth-offset comparisons (the shadow atlas is a comparison texture), then the filter radius follows it.
 */
export const SOFT_SHADOW = {
  /** The sun's apparent diameter (deg); `softness` widens it for the screen (a real 0.53 deg reads hard at 1080p) */
  sunDiameterDeg: 0.53,
  softness: 2.2,
  /** Filter radius bounds (shadow-map texels): sharp contact shadows under the car, soft tree and building shadows */
  minTexels: 1.0,
  maxTexels: 9,
  /** Depth offsets (m) for the blocker estimate: under these distances above the receiver a blocker counts as near */
  probeM: [0.6, 3, 12] as readonly number[],
  /** Mean distances (m) assigned to the four bands those offsets make (below 0.6 m, to 3, to 12, beyond) */
  bandM: [0.3, 1.6, 6.5, 22] as readonly number[],
  /** Search radius for blockers (texels at the receiver) */
  searchTexels: 6,
} as const;

/**
 * Sky and sun balance: shaded areas take the sky's own coloured light. The prefiltered environment (baked from the
 * sky) already lights them directionally; the hemisphere fill on top was a fixed pale blue whatever the hour. By day
 * its sky colour now follows the clear sky's colour for the sun's height (deep blue at noon, pale lilac-blue at
 * golden hour), matched to the fill's own luminance so the exposure and the tone target don't move, and fading to the
 * neutral overcast fill under cloud. Night keeps its fill floor.
 */
export const SKY_FILL = {
  /** How far the fill's sky colour moves to the clear sky's (0 = the fixed fill colour) */
  dayShare: 0.85,
  /** Sun elevations (deg) over which it fades in: none below the first (dusk / night), full from the second */
  fadeInDeg: [-2, 6] as readonly number[],
  /** The clear sky's colour seen from the ground (sRGB hex) by sun elevation (deg) */
  colorKeys: [
    [-2, 0x8a8fc4],
    [4, 0x9fb0dc],
    [14, 0x93b4e6],
    [35, 0x7fa8ec],
    [70, 0x6f9ff0],
  ] as ReadonlyArray<readonly [number, number]>,
  /** And how much of the fill moves to the ground's bounce colour (sunlit tarmac and grass, warm) by day */
  groundShare: 0.35,
  groundColor: 0x8a7a5c,
} as const;

/**
 * Floodlights on WebGL: the nearest lamps of a lit circuit light the cars as real (unshadowed) spot lights, in the car
 * materials alone (flood-lights.ts), re-picked as the car moves with a crossfade; the ground keeps the venue map's
 * pools. Glare sprites sit on every lamp head. Ultra (WebGPU) lights every lamp through its clustered lights instead.
 */
export const FLOOD = {
  /** Lamps on the cars on WebGL (High / Medium); Low keeps the map's pools only */
  webglLightsHigh: 4,
  webglLightsMedium: 3,
  /**
   * In the onboard views (cockpit, nose, T-cam ...) the player's own car fills about half the screen, and every lamp
   * on the cars costs the lighting model once more on each of its pixels (four masts over RISE's grid: about a quarter
   * of the frame): there the nearest lamp alone
   */
  onboardLamps: 1,
  /** Re-pick the nearest lamps this often (s), crossfading over `fadeS` */
  repickS: 0.5,
  fadeS: 0.6,
  /** Spot light softness: the cone's penumbra and how much wider than the pool the cone is */
  penumbra: 0.9,
  /**
   * On a floodlit circuit the night's key light lights the cars all round the lap already: the lamps add this share of
   * their light on top (their local shape and highlights), so a car under a mast isn't twice as bright as the road
   */
  carShareFloodlit: 0.5,
  /** Glare sprite on each lamp head: size against the glow point, strength, and how far it shows (m) */
  glareScale: 2.2,
  glareStrength: 0.32,
  glareFarM: 900,
  streakStrength: 0.7,
} as const;

/**
 * Baked AO per circuit (scripts/tracks/bake-ao.mjs + bake_ao.py): the circuit GLB's `_OCCLUSION` vertex attribute,
 * drawn by vertex-occlusion.ts as the ported cars' is. It darkens the sky's and the surroundings' light; the sun's
 * share is this (its shadow map already darkens what the sun doesn't reach)
 */
export const BAKED_AO = {
  directShare: 0.1,
} as const;

/**
 * Covered places (probe-grid.ts): a grid of sky-visibility probes over the circuit's corridor, baked from the model's
 * geometry after load, dims the sky's light (the fill, the environment's diffuse and its reflections) under roofs,
 * in tunnels and in garages, adds the light bounced off sunlit surfaces nearby, and the covered places' own lamps.
 * Out in the open (no roof over the probe) it changes nothing.
 */
export const PROBES = {
  /** Grid cell (m); bigger on a circuit whose corridor box would need more than `maxCells` cells a side */
  cellM: 4,
  maxCells: 640,
  /** How far past the road's edge the corridor reaches (m): walls, the tunnel's sides, run-off */
  marginM: 14,
  /** ...past the pit lane's edge: the garages behind it */
  pitMarginM: 26,
  /** Probe height above the ground (m), about a car's roof */
  heightM: 1.2,
  /** Rays reach this far (m): a roof further up than this is open sky */
  rayM: 40,
  /** The zenith cone (half angle, degrees) whose hit share says how covered a probe is */
  coneDeg: 22,
  /** Rays per covered probe over the upper and the lower hemisphere */
  upperRays: 40,
  lowerRays: 12,
  /** Zenith-cone hit share at which a probe starts and ends counting as covered (a street canyon keeps the sky above) */
  coverage: [0.2, 0.7] as const,
  /** Over the roof a probe found, the open sky again: from this far above it (m) to this */
  roofGateM: [0.3, 1.5] as const,
  /** Share of a probe's level rays meeting faces from behind over which it stands inside a solid (it takes its neighbours') */
  insideShare: 0.55,
  /** The covered places' lamps: irradiance where a probe is enclosed (sky seen under `lampSky`), and their colour */
  lampIrradiance: 0.5,
  lampSky: [0.6, 0.25] as const,
  lampColor: 0xffeedc,
  /** Sunlit surfaces' share of the sun bouncing back (albedo) */
  bounceAlbedo: 0.3,
  /** Idle time per bake slice (ms) while driving, and at most behind the loading screen and the menus */
  sliceMs: 5,
  loadingSliceMs: 8,
  /** Seconds the grid takes to fade in once baked */
  fadeS: 1.5,
  /** The sun's bounce is baked again once the sun moved this far from the bake's (degrees) */
  resunDeg: 10,
  /** Where no worker could start: ms per drawn frame the re-bake takes on this thread */
  resunFrameMs: 1.5,
  /** Seconds the bounce crossfades to the new sun's, in this many texture updates a second */
  resunFadeS: 2,
  resunStepsPerS: 12,
} as const;

export type LightingFeature = "ao" | "pcss" | "skyfill" | "flood" | "bakedao" | "probes";

/**
 * Features that start off until they're cheap enough (`?light-<name>=on` turns one on). None now: WebGL's floodlights
 * light the car materials alone (flood-lights.ts), a few per cent of a night frame on High and Medium
 */
const OFF_BY_DEFAULT: ReadonlySet<LightingFeature> = new Set<LightingFeature>();

/** A feature's address switch: on unless `?light-<name>=off` (or, for an off-by-default feature, unless `=on`) */
export function lightingOn(name: LightingFeature): boolean {
  const value = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get(`light-${name}`);
  return OFF_BY_DEFAULT.has(name) ? value === "on" : value !== "off";
}

/** `?light-ao=debug`: the raw occlusion on screen (tuning) */
export function aoDebug(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("light-ao") === "debug";
}
