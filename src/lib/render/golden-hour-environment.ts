import * as THREE from "three";
import type { DepthPrepass } from "./depth-prepass";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { SunLight } from "three/examples/jsm/lights/SunLight.js";
import { DRIVER_HEAD_LAYER, SHADOW_PROXY_LAYER } from "@/lib/render/layers";
import { setAsphaltQuality } from "@/lib/render/asphalt-sheen";
import { setCarSurfaceQuality } from "@/lib/render/car-surface";
import { setSceneryQuality } from "@/lib/render/scenery-detail";
import { setSceneryDensity } from "@/lib/render/scenery-instances";
import { setAlphaToCoverage } from "@/lib/render/alpha-coverage";
import {
  BloomEffect,
  Effect,
  EffectComposer,
  EffectPass,
  FXAAEffect,
  Pass,
  RenderPass,
} from "postprocessing";
import { patchShader } from "./shader-patch";
import { guardBloomInput, guardPmremSource } from "./finite-guard";
import { loopPmremGgx } from "./pmrem-loops";
import { Gt7ToneMappingEffect, installGt7ThreeToneMapping } from "./gt7-tone-mapping";
import { PhysicalSky } from "./physical-sky";
import { compileDrawn, hasParallelCompile, linkedAhead } from "./compile-slices";
import type { PhysicalSkyConditions, SkyQuality } from "./physical-sky-look";
import type { HdrStage } from "./webgpu/post";
import type { HeadlightBeam } from "./car-headlights";
import type { VenueLampLight } from "./venue-night-lighting";
import { NIGHT_SKY_HORIZON, NIGHT_SKY_ZENITH, nightShareOfElevation, nightSkyGlsl, starShare } from "./night-sky";
import { mobileClassGpu } from "@/lib/vr/headset";
import { renderSizes, type RenderPlan, type Upscaler } from "./adaptive-quality";
import { POINT_SCALE } from "./point-scale";
import { isWebGPURenderer } from "./webgpu-renderer";
import { GRADE_LUT_DELTA_SCALE, GRADE_LUT_SIZE, GRADE_LUT_ZERO, idleGradeLut } from "./grade-lut";
import { ScreenAoPass } from "./screen-ao";
import { easeSunGlare, sunGlareBloomThreshold, sunGlareExposureScale, sunGlareTarget } from "./sun-glare";
import { PCF_SHADOW_RADIUS, SOFT_SHADOW_RADIUS, installSoftSunShadows } from "./soft-sun-shadow";
import { installSpecularAa } from "./specular-aa";
import { SKY_FILL, aoDebug, lightingOn } from "./lighting-look";
import type { AerialPerspectiveEffect } from "@takram/three-atmosphere";
import type { CloudsEffect } from "@takram/three-clouds";

/*
 * Golden-hour lighting, sky/environment and post-processing for LibreCorsa.
 *
 * Units: world metres. Track is ~1.5 km across at y~0.
 *
 * Sun geometry
 *   elevation 14 deg, azimuth 127 deg in the three.js Sky convention
 *   (theta: 0 = +Z, 90 = +X). 127 deg matches the bearing of the old
 *   key light placed at car + (85, 115, -65), so trackside shadows keep the
 *   same side of the circuit as before.
 *
 * Tone mapping (verified against node_modules/postprocessing 6.39.5 and three 0.186.0)
 *   - The composer's RenderPass draws into a HalfFloat render target. three.js
 *     only applies renderer.toneMapping when the current render target is null
 *     (WebGLRenderer.js ~2391), so renderer.toneMapping is NOT applied there.
 *   - The EffectPass fullscreen material is toneMapped:false and contains no
 *     tonemapping chunk, so it does not apply renderer.toneMapping either.
 *     Its ENCODE_OUTPUT path ends in colorspace_fragment, which performs the
 *     single linear -> sRGB encode when the pass renders to screen.
 *   - Therefore GT7 tone mapping is applied by a Gt7ToneMappingEffect placed in
 *     the final EffectPass, after bloom (High only) and before DisplayGradeEffect.
 *     Its update() syncs its exposure uniform from renderer.toneMappingExposure.
 *     Set exposure before the first render.
 *   - configureRenderer installs GT7 into THREE.ShaderChunk.tonemapping_pars_fragment
 *     and sets renderer.toneMapping = THREE.CustomToneMapping, so any direct-to-screen
 *     draw outside postFx (virtual rear-view mirror, WebXR) matches the composer.
 *
 * Deviations from the brief
 *   - PCFSoftShadowMap is removed in three r186 (WebGLShadowMap.js ~99 falls back
 *     to PCF with a warning). PCFShadowMap plus shadow.radius gives the same
 *     Vogel-disk soft edge, so PCFShadowMap is used.
 *   - BloomEffect levels = 5 (default 8) to keep the mip chain cheap at 120 FPS.
 *   - Sky cloudCoverage = 0. The Sky shader skips its cloud fbm entirely when
 *     coverage is 0, which keeps the sky cheap and the sky clear.
 *
 * Time of day and weather (setConditions)
 *   The sun, sky, fill, fog and exposure follow the session's sun position and
 *   cloud / rain (src/lib/sim/weather.ts). Every curve passes exactly through
 *   the values above at 14 deg / 127 deg with a clear sky, so the default
 *   golden-hour look is unchanged. Lights and fog update every call (cheap);
 *   the PMREM environment is re-baked only when the sky has changed visibly
 *   (sun > 1 deg, cloud / rain > 0.05) and at most every 1.5 s, into the same
 *   render target each time (SkyBaker).
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SUN_ELEVATION_DEG = 14;
const SUN_AZIMUTH_DEG = 127;
const SUN_DISTANCE_M = 220;

/** Per cascade: the two cascades share one 2 x 1 atlas (4096 x 2048) */
const SHADOW_MAP_SIZE = 2048;
/**
 * How far from the camera the sun's two shadow cascades reach. They split the range between the camera's
 * near plane and this distance (half uniform, half logarithmic), so 250 m puts the split near 65 m: the near
 * cascade keeps ~6 cm texels around the car, the far one covers grandstands, trees and barriers at ~20 cm.
 */
const SHADOW_DISTANCE_M = 250;
/** Shorter sun-shadow cascade reach when the auto-quality `shadows` ("lighter shadows") rung is active: cuts far-cascade draw calls */
const SHADOW_HALF_DISTANCE_M = 125;
/**
 * Ultra's long shadows (WebGPU, the plan's `cascades`): four cascades reaching 700 m, the splits weighted towards the
 * logarithmic (0.75) so the nearest cascade is tighter than High's (about 0-44 m, 44-94 m, 94-190 m, 190-700 m).
 * Only while the sun is low (up to `maxElevationDeg`), when shadows are long: with a high sun, the moon or a
 * floodlight, High's two cascades show the same, for about a third fewer draws
 */
const ULTRA_CASCADES = { count: 4, reachM: 700, splitLambda: 0.75, maxElevationDeg: 28 } as const;
/**
 * Ultra's sharp near shadows (WebGPU, the plan's `nearShadows`): with the sun high, where Ultra draws High's two
 * cascades, the split weighted to the logarithmic (`splitLambda`: the near cascade covers about 0-29 m in place of
 * 0-65 m) in a `mapSize` map per cascade, so the car's, the fences' and the barriers' shadows near the camera have
 * texels about a third the size; the soft shadow's filter keeps its width in metres (contact hard, far soft). Only
 * the map size and the split change (no shader). With the sun low (four cascades) Ultra's long shadows stay as they are
 */
const ULTRA_NEAR_SHADOWS = { splitLambda: 0.8, mapSize: 3072 } as const;
/** Ultra's cascades: the sun's shadow (WebGPU, webgpu/sun-light-shadow.ts) has room for this many */
export const SUN_CASCADE_CAPACITY = ULTRA_CASCADES.count;

const SKY_SCALE = 4500;
/** The WebGL bloom's luminance threshold (raised facing a low sun: sun-glare.ts) */
const BLOOM_THRESHOLD = 1.1;
/** Linear radiance cap for the visible sun disc (bloom threshold is 1.1) */
const SUN_DISC_MAX_RADIANCE = 30;
/** Brings the Sky shader's radiance to this scene's exposure (applies to the PMREM bake too) */
const SKY_RADIANCE_SCALE = 0.15;
const ENV_SIZE = 256;

// Warm hazy horizon, picked by eye to sit between the Sky's warm horizon glow
// near the sun and its pale blue zenith at 14 deg elevation, turbidity 2.8.
const FOG_COLOR = 0xe8c6a0;
const FOG_DENSITY = 0.00035;

const SUN_COLOR = 0xffebd6;
const SUN_INTENSITY = 5.0;
const FILL_SKY = 0xc4d8ee;
const FILL_GROUND = 0x6b6a3a;
const FILL_INTENSITY = 0.13;
/** Albedo of the stand-in ground in the sky's environment bake, and the sky light it gets at least */
const GROUND_ALBEDO = 0x3a3833;
const GROUND_SKY_LIGHT = 0.6;
const EXPOSURE = 1.15;
/**
 * Post-tonemap contrast & saturation grade (DisplayGradeEffect): zeroed under GT7 tone mapping
 * because GT7's toe and ICtCp chroma preservation already supply crisp contrast and saturation
 * without the grey midtone wash the earlier tone mapper needed a display-referred boost to counteract.
 */
const GRADE_CONTRAST = 0;
const GRADE_CONTRAST_NIGHT = 0;
const GRADE_SATURATION = 0;
const SKY_TURBIDITY = 2.8;
const SKY_RAYLEIGH = 1.8;
/** Minimum time between environment re-bakes (s) */
const REBAKE_MIN_S = 1.5;

const REAR_RAIN_MATERIAL_NAME = "EXT_clearled_security";
const REAR_RAIN_EMISSIVE = 0xff1100;
const REAR_RAIN_EMISSIVE_INTENSITY = 10.0;
const REAR_RAIN_BASE_COLOR = 0x2a0000;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Sun position and sky state the lighting follows (from the session's WeatherState) */
export interface SkyConditions {
  /** Sun elevation above the horizon (deg) */
  elevationDeg: number;
  /** Sun azimuth, three.js Sky convention (deg, 0 = +Z, 90 = +X) */
  azimuthDeg: number;
  /** Cloud cover 0..1 */
  cloud: number;
  /** Rain intensity 0..1 */
  rain: number;
  /** Near-ground wind (m/s) along scene X and Z: the volumetric clouds drift with it */
  windVxMs?: number;
  windVzMs?: number;
}

/** How far into the night a sun elevation is: 0 until the sun is 3 deg under the horizon, 1 from 13 deg under */
export function nightShareOf(elevationDeg: number): number {
  return nightShareOfElevation(elevationDeg);
}

/**
 * The night of a circuit raced under floodlights (venue-night-lighting.ts): what the key light, the fill, the
 * environment and the exposure blend to with the night share, in place of moonlight.
 */
export interface FloodlitNightLook {
  keyColor: number;
  /** As the sun's intensity (5 at golden hour) */
  keyIntensity: number;
  /** How high the light stands (deg): steep, as from masts on both sides */
  keyElevationDeg: number;
  fillIntensity: number;
  environmentIntensity: number;
  exposure: number;
  /** Haze lit by the venue, for the fog */
  fogColor: number;
}

/** The original look: clear sky, sun at 14 deg / 127 deg */
export const GOLDEN_HOUR_SKY: Readonly<SkyConditions> = {
  elevationDeg: SUN_ELEVATION_DEG,
  azimuthDeg: SUN_AZIMUTH_DEG,
  cloud: 0,
  rain: 0,
};

export interface GoldenHourEnvironment {
  sunLight: SunLight;
  /** unit vector from scene towards the sun */
  sunDirection: THREE.Vector3;
  sky: Sky;
  /**
   * The physically based sky and its volumetric clouds, shown on Medium and High. Created the first time either is
   * picked, so a Low session never builds it; null until then, and always with `?sky=classic`.
   */
  readonly physicalSky: PhysicalSky | NodePhysicalSky | null;
  /**
   * The physical sky is made and the preset shows it, but it has not taken over yet (its tables still computing, or
   * its environment bake not run): what shows and what the post chain draws are about to change. False with no
   * physical sky, on Low, once it has taken over, and once its precompute has failed
   */
  readonly physicalSkyArriving: boolean;
  /** The visible sky's sun-disc switch (`showSunDisc`), which the car reflection probe zeroes while it films */
  probeSky: { material: { uniforms: Record<string, { value: unknown }> } };
  /** Graphics preset: the physical sky on Medium and High, the classic sky on Low */
  setQuality(quality: "low" | "medium" | "high", aerialAllowed?: boolean): void;
  /**
   * With `deferPhysicalSky`: the physical sky may be built from now on (on Medium and High), once the loading's own GPU
   * work is done. Its atmosphere precompute then never runs alongside the circuit's uploads and warm-up frame.
   */
  startPhysicalSky(): void;
  /** Weak warm-blue / olive fill; added to the scene by createGoldenHourEnvironment. */
  fillLight: THREE.HemisphereLight;
  /**
   * Call once per frame before rendering: keeps the sky dome centred on the camera (the shadow cascades fit the rendering
   * camera on their own), and stops the exposure down while the camera faces a low sun (sun-glare.ts)
   */
  update(carWorldPos: THREE.Vector3, camera: THREE.Camera): void;
  /** How much a low sun glares into the camera's view, 0..1, eased (sun-glare.ts): for the post chain's bloom */
  readonly sunGlare: number;
  /** The view's own exposure on top of the conditions' (a closed cabin's lift, camera-modes.ts cabinExposureFor); 1 outside */
  setViewExposure(scale: number): void;
  /** Time of day and weather: moves the sun and sets sky, fill, fog and exposure (cheap; re-bakes the environment only on a visible change) */
  setConditions(conditions: SkyConditions): void;
  /** Ultra's long shadows (the plan's `cascades`; WebGPU): four cascades while the sun is low */
  setLongShadows(on: boolean): void;
  /** Ultra's sharp near shadows (the plan's `nearShadows`; WebGPU); `baseSize`: the shadow's map size without them */
  setNearShadows(on: boolean, baseSize: number): void;
  /** Sun shadow cascade reach (m): SHADOW_DISTANCE_M normally, SHADOW_HALF_DISTANCE_M on the `shadows` step-down rung (no recompile) */
  setShadowReach(reachM: number): void;
  /** Ultra's sky extras (the plan's `moonlight`, `lightning`; WebGPU's physical sky) */
  setUltraSky(extras: UltraSky): void;
  /** Ultra's lightning in the clouds (WebGPU's physical sky; nothing elsewhere) */
  setLightning(flash: SkyLightning | null): void;
  /** The physical sky's cloud base (m), or null (no clouds, or the classic sky) */
  readonly cloudBaseM: number | null;
  /**
   * A circuit raced under floodlights: at night the key light is its floodlight (steep, near white, with the shadows)
   * instead of the moon, and fill, environment, fog and exposure follow. null: moonlit nights again. Day is unchanged.
   */
  setFloodlitNight(look: Readonly<FloodlitNightLook> | null): void;
  /**
   * A new session's clouds: the seed picks the cloud types, their heights and where the pattern sits (cloud-recipes.ts),
   * with the conditions of the next setConditions. Call it before that setConditions. Cheap: no shader change
   */
  setCloudSeed(seed: number): void;
  /**
   * In a headset the classic sky dome stands in for the physical sky. The physical sky's material leaves tone mapping
   * and the output colour space to the composer, which a headset frame skips, so it came out as dark linear values
   * there; the classic dome does both itself and follows the same conditions
   */
  setHeadsetSky(on: boolean): void;
  /** The cloud types the physical sky shows now, lowest first (empty with the classic sky) */
  readonly cloudTypes: string[];
  dispose(): void;
}

/** What the camera is doing this frame (PostFx.setCameraFx) */
export interface PostCameraFx {
  /** An onboard view (cockpit, dash, nose, shoulder): no motion blur */
  onboard: boolean;
  /** A replay is playing (depth of field on the followed car) */
  replay: boolean;
  /** Distance from the camera to the car it follows (m) */
  focusM: number;
  /** The player asked for reduced motion: no motion blur */
  reducedMotion: boolean;
  /** A trackside TV camera films the car: what stands between fades out (Ultra's see-through) */
  tv?: boolean;
  /** The camera's world position, and the car it follows (world, its middle) */
  eye?: THREE.Vector3;
  target?: THREE.Vector3;
}

/** The air for Ultra's fog and contact shadows (PostFx.setAtmosphere) */
export interface PostAtmosphere {
  /** Unit vector toward the sun (world) */
  sunDir: THREE.Vector3;
  /** The sun's light reaching the ground (linear RGB, already times its intensity), 0 at night */
  sunColor: THREE.Color;
  /** The sky's ambient light on the fog (linear RGB) */
  skyColor: THREE.Color;
  /** The mist's density at the ground (per metre; 0: no fog) */
  density: number;
  /** How quickly the mist thins with height (m: the density halves about every this many metres above the ground) */
  heightM: number;
  /** The ground's height under the camera (m) */
  groundY: number;
  /**
   * The air's own scattering (per metre) for Ultra's lamp and headlight beams and the sun's rays: thin in clear air,
   * thicker in mist, overcast and rain (independent of `density`, the mist's)
   */
  scatter?: number;
}

/** The lights Ultra's volumetric scattering may trace, each drawn frame (PostFx.setVolumeLights) */
export interface PostVolumeLights {
  /** The circuit's lamps at full night strength (venue-night-lighting.ts lampLights), or null */
  lamps: readonly VenueLampLight[] | null;
  /** 0..1: how far into the night (the lamps' strength) */
  night: number;
  /** Every car's headlight beams this frame (the player's first when lit) */
  beams: readonly HeadlightBeam[];
  beamCount: number;
}

export interface PostFx {
  /** The main chain's composer (the whole canvas, or the centre screen of three) */
  readonly composer: EffectComposer;
  render(dtSeconds: number): void;
  setSize(width: number, height: number): void;
  /**
   * Who upscales the scene when it draws below the canvas (adaptive-quality.ts renderSizes): WebGPU's TRAA resolve
   * (Ultra's TAAU), WebGL's EASU pass; absent: nobody (the canvas itself is drawn smaller)
   */
  readonly upscaler?: Upscaler;
  /**
   * The share of the canvas (per axis, up to 1) the scene draws at before the upscaler fills the canvas (applyGraphicsQuality;
   * the caller resizes after)
   */
  setRenderScale?(scale: number): void;
  /**
   * The loading warm-up: `draw` (a frame through the chain) once more with the scene below the canvas, then the scale as
   * it was, so the upscale's targets and programs exist before the automatic quality's first resolution step
   */
  warmUpscale?(draw: () => void): void;
  /** swap the camera used by the render pass (the sim uses a single camera, but keep it safe) */
  setCamera(camera: THREE.Camera): void;
  /**
   * Three screens (left, centre, right), each drawn by its own chain into its part of the canvas with its own camera;
   * null draws the whole canvas with the main camera again. Call again when the canvas or the views change.
   */
  setViews(views: [PostFxView, PostFxView, PostFxView] | null): void;
  /** Graphics preset: MSAA samples and bloom on / off (`bloom` decouples touch High bloom from disabled touch MSAA) */
  setQuality(quality: "low" | "medium" | "high", msaa?: boolean, bloom?: boolean): void;
  /**
   * Screen-space ambient occlusion (lighting-look.ts AO): on or off, with High's sample count or Medium's. Absent on a
   * chain with no post-processing
   */
  setAo?(on: boolean, high: boolean): void;
  /** Ultra's extras on the WebGPU chain (TRAA in place of MSAA); absent on WebGL */
  setUltra?(extras: {
    traa: boolean;
    exposure: boolean;
    lens: boolean;
    ssr?: boolean;
    splashes?: boolean;
    fog?: boolean;
    dof?: boolean;
    blur?: boolean;
    contact?: boolean;
    aberration?: boolean;
    outline?: boolean;
    dither?: boolean;
    grade?: boolean;
    oit?: boolean;
    volumetric?: boolean;
    sunrays?: boolean;
    lightning?: boolean;
    ssgi?: boolean;
    sheen?: boolean;
    occlusion?: boolean;
  }): void;
  /**
   * WebGPU, each frame: what the camera is doing, for Ultra's camera effects (motion blur outside onboard views, depth
   * of field in replays focused on the followed car)
   */
  setCameraFx?(view: PostCameraFx): void;
  /** WebGPU: the air's state for Ultra's volumetric fog and contact shadows (sun direction, light and the mist) */
  setAtmosphere?(air: PostAtmosphere): void;
  /** WebGPU: the rain's intensity (0..1) and the sky's light on it, for Ultra's splashes on the ground */
  setRain?(intensity: number, light: number): void;
  /** WebGPU, each drawn frame: the lamps and beams Ultra's volumetric scattering traces (the main camera culls them) */
  setVolumeLights?(lights: PostVolumeLights): void;
  /** WebGPU: a lightning flash on the open sky (Ultra's `lightning`): its level (0: none) and the strike's direction */
  setLightningFlash?(level: number, toward: THREE.Vector3 | null): void;
  /** WebGPU, the loading warm-up: `draw` (a frame through the chain) with every switched-off stage drawing once */
  warmStages?(draw: () => void): void;
  /** WebGPU: whether Ultra's volumetric scattering draws now (the rain's headlight cones step aside for it) */
  readonly volumetricActive?: boolean;
  /** WebGPU: something on screen mirrors the world (a wet road, the circuit's water), for Ultra's wet reflections */
  setReflective?(on: boolean): void;
  /** Whether the main chain's scene is multisampled now, where the chain can say (WebGPU: not while TRAA runs) */
  readonly multisampled?: boolean;
  /**
   * A pass that reads the scene's own buffer right after the scene render, ahead of the clouds and haze (the copy of
   * the frame the water on the glass refracts)
   */
  addScenePass(pass: Pass): void;
  /**
   * Puts the physical sky's clouds (and High desktop aerial perspective) into the chain, once; later calls are no-ops.
   * `createView` gives each side screen its own clouds.
   */
  setClouds(sky: (PostFxSky & { createView?: (camera: THREE.Camera) => PostFxSkyView }) | NodePhysicalSky): void;
  /**
   * Zero-pass FidelityFX RCAS sharpening strength (0 = off / skipped, up to 1). Automatically enabled when rendering
   * below native devicePixelRatio (Low on HiDPI, Medium on 2x/3x phones, or adaptive step-down).
   */
  setSharpness(amount: number): void;
  /**
   * The off-track edge glow: a CSS hex colour turns it on (breathing, or steady under reduced motion), null turns it
   * off. A colour it cannot read keeps the last one.
   */
  setEdgeGlow(color: string | null): void;
  /**
   * Blends the display grade's shadow contrast smoothly for night driving (0 = full daytime contrast, 1 = night
   * shadow-preserving contrast so dark asphalt/kerbs are not crushed to pure black).
   */
  setNightShare(share: number): void;
  /** A low sun's glare into the view, 0..1 (GoldenHourEnvironment.sunGlare): the bloom's threshold rises with it */
  setSunGlare(glare: number): void;
  /**
   * The colour grade's LUT (grade-lut.ts: the weather's, the time's and the circuit's look), read in the display grade
   * after the contrast and saturation; mix 0 skips the lookup (today's look)
   */
  setGradeLut(texture: THREE.Data3DTexture, mix: number): void;
  /**
   * The player's camera effects at speed (camera-feel.ts), each 0..1: the corners' darkening and the radial blur's
   * length. Drawn in passes that run anyway; at 0 they skip their work. `armed`: the player has either turned up (the
   * WebGPU chain builds its stage for them only then, so the graph is as before while both are off)
   */
  setSpeedFx?(vignette: number, radialBlur: number, armed: boolean): void;
  dispose(): void;
}

/**
 * Ultra's temporal resolve (WebGPU TAAU) blends jittered frames, which softens the image a native MSAA frame keeps
 * sharp (the boards' lettering, the grid boxes, the fences): RCAS takes at least `floor` there, Native included, and
 * `extra` more on top of the upscaling's own amount. `?taasharp=<floor>,<extra>` overrides it for tuning
 */
const TAA_SHARPEN = { floor: 0.35, extra: 0.2, max: 0.75 } as const;

function taaSharpen(): { floor: number; extra: number } {
  const tuned = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("taasharp")?.split(",").map(Number) : undefined;
  return tuned?.length === 2 && tuned.every(Number.isFinite) ? { floor: tuned[0], extra: tuned[1] } : TAA_SHARPEN;
}

/** Auto-scaled RCAS sharpening strength from `effectivePixelRatio / nativeDpr` (0 at native >= 98%, up to 0.55) */
export function rcasSharpnessForRatio(effectiveRatio: number): number {
  return effectiveRatio >= 0.98 ? 0 : THREE.MathUtils.clamp((1 - effectiveRatio) * 1.15, 0.15, 0.55);
}

/**
 * Applies a graphics plan to the running renderer: resolution (device pixel ratio x the render scale), the sun's
 * shadow, MSAA and bloom, from the preset and what the automatic step-down turned down on top of it
 * (adaptive-quality.ts). Cheap to call again; the caller re-sizes the composer afterwards.
 */
export function applyGraphicsQuality(renderer: THREE.WebGLRenderer, postFx: PostFx, env: GoldenHourEnvironment, plan: RenderPlan): void {
  const { quality } = plan;
  const nativeDpr = typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : 1;
  // The pixels drawn per CSS pixel: the preset's cap (the automatic quality's Lowest resolution bounds `renderScale`,
  // the multiplier on it; adaptive-quality.ts). Below the cap, an upscaler (WebGPU Ultra's TAAU, WebGL's EASU) draws
  // them into a canvas at the cap and fills it in; without one the canvas itself is smaller and the browser stretches
  // it. Three 4K screens at 150 % would ask for a canvas wider than the GPU draws (16384 px on most): held to what it can
  const sizes = renderSizes(plan, nativeDpr, maxCanvasPixelRatio(renderer), postFx.upscaler ?? null, { touch: mobileClassGpu() });
  // A headset fixes the size while it presents (three puts the page's back when it ends, and the drive applies the
  // graphics again then)
  if (!renderer.xr.isPresenting) renderer.setPixelRatio(sizes.canvasRatio);
  // (each post chain sets POINT_SCALE to the share it really draws at: point-scale.ts)
  postFx.setRenderScale?.(sizes.internalScale);
  // Toggling the light's shadow recompiles the lit materials on their own (shadow count is part of the program key)
  env.sunLight.castShadow = quality !== "low" && plan.shadows !== "off";
  // Half the texels per side and half the cascade reach: three resizes/refits the shadow maps in place, with no shader change
  const shadowSize = plan.shadows === "half" ? SHADOW_MAP_SIZE / 2 : SHADOW_MAP_SIZE;
  env.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  env.setShadowReach(plan.shadows === "half" ? SHADOW_HALF_DISTANCE_M : SHADOW_DISTANCE_M);
  // High's distance-softened edge (soft-sun-shadow.ts): the radius carries the mode, no shader change
  env.sunLight.shadow.radius = plan.softShadows ? SOFT_SHADOW_RADIUS : PCF_SHADOW_RADIUS;
  env.setLongShadows(Boolean(plan.cascades));
  // (the shadows' half rung leaves them off)
  env.setNearShadows(Boolean(plan.nearShadows) && plan.shadows !== "half", shadowSize);
  env.setUltraSky({
    moonlight: Boolean(plan.moonlight),
    lightning: Boolean(plan.lightning),
  });
  postFx.setQuality(quality, plan.msaa, plan.bloom);
  postFx.setAo?.(Boolean(plan.ao), quality === "high");
  postFx.setUltra?.({
    traa: Boolean(plan.traa),
    exposure: Boolean(plan.exposure),
    lens: Boolean(plan.lens),
    ssr: Boolean(plan.ssr),
    splashes: Boolean(plan.splashes),
    fog: Boolean(plan.fog),
    dof: Boolean(plan.dof),
    blur: Boolean(plan.blur),
    contact: Boolean(plan.contact),
    aberration: Boolean(plan.aberration),
    outline: Boolean(plan.outline),
    dither: Boolean(plan.dither),
    grade: Boolean(plan.grade),
    oit: Boolean(plan.oit),
    volumetric: Boolean(plan.volumetric),
    sunrays: Boolean(plan.sunrays),
    lightning: Boolean(plan.lightning),
    ssgi: Boolean(plan.ssgi),
    sheen: Boolean(plan.sheen),
    occlusion: Boolean(plan.occlusion),
  });
  // Cut-out edges resolve through the MSAA samples where there are some (TRAA has none)
  // (and the sparse ones, fences and nets, are hashed where Ultra's temporal resolve averages them: alpha-coverage.ts)
  setAlphaToCoverage(
    postFx.multisampled ?? POST_LOOK.postSamples(quality, plan.msaa, mobileClassGpu()) > 0,
    Boolean(plan.traa) && postFx.upscaler === "temporal"
  );
  let autoSharp = rcasSharpnessForRatio(sizes.effectiveRatio / nativeDpr);
  const temporal = Boolean(plan.traa) && postFx.upscaler === "temporal";
  if (temporal) {
    const taa = taaSharpen();
    autoSharp = THREE.MathUtils.clamp(Math.max(taa.floor, autoSharp + taa.extra), 0, TAA_SHARPEN.max);
  }
  // Sharpen off (the desktop default) drops the extra sharpening, not the amount the temporal resolve needs to undo
  // its own softening: at 0 Ultra's image was softer than High's MSAA frame
  const sharpness = plan.sharpen === true ? Math.max(0.4, autoSharp) : plan.sharpen === false ? (temporal ? autoSharp : 0) : autoSharp;
  postFx.setSharpness(sharpness);
  env.setQuality(quality, plan.bloom);
  if (env.physicalSky) postFx.setClouds(env.physicalSky);
  // Scenery & asphalt aggregate noise/bump off on Low (baked shading & rubber line stay); fewer instanced trees below High
  setAsphaltQuality(quality);
  setCarSurfaceQuality(quality);
  setSceneryQuality(quality);
  setSceneryDensity(quality);
}

/**
 * WebGL: the largest drawing buffer and viewport side, read once per context. Each getParameter waits for the GPU
 * process to catch up, and the graphics were applied mid-load with it busy building pipelines (0.45 s in one task on a
 * first visit)
 */
const glMaxDim = new WeakMap<object, number>();

/** The largest pixel ratio at which the canvas still fits the GPU's largest drawing buffer and viewport */
function maxCanvasPixelRatio(renderer: THREE.WebGLRenderer): number {
  let maxDim: number;
  if (isWebGPURenderer(renderer)) {
    // A WebGPU canvas is a texture: the device's largest 2D texture bounds it
    const backend = (renderer as unknown as { backend: { device?: GPUDevice } }).backend;
    maxDim = backend.device?.limits.maxTextureDimension2D ?? 8192;
  } else {
    const gl = renderer.getContext();
    let known = glMaxDim.get(gl);
    if (known === undefined) {
      const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null;
      known = Math.min(Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)) || 16384, dims?.[0] ?? 16384, dims?.[1] ?? 16384);
      glMaxDim.set(gl, known);
    }
    maxDim = known;
  }
  const el = renderer.domElement;
  const w = el.clientWidth || (typeof window !== "undefined" ? window.innerWidth : 0);
  const h = el.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 0);
  const longest = Math.max(1, w, h);
  return Math.max(0.35, maxDim / longest);
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

export function configureRenderer(renderer: THREE.WebGLRenderer): void {
  installGt7ThreeToneMapping();
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  // PCFSoftShadowMap was removed in three r186; PCF + shadow.radius replaces it.
  renderer.shadowMap.type = THREE.PCFShadowMap;
  installSoftSunShadows();
  // Roughness widened by how fast the shading normal turns across a pixel: no sparkle on bumped, rippled surfaces
  installSpecularAa();
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}

// ---------------------------------------------------------------------------
// Sky helpers
// ---------------------------------------------------------------------------

function configureSkyUniforms(sky: Sky, showSunDisc: boolean): void {
  const u = sky.material.uniforms;
  u.turbidity.value = SKY_TURBIDITY;
  u.rayleigh.value = SKY_RAYLEIGH;
  u.mieCoefficient.value = 0.005;
  u.mieDirectionalG.value = 0.8;
  u.cloudCoverage.value = 0;
  u.showSunDisc.value = showSunDisc ? 1 : 0;
  (u.sunPosition.value as THREE.Vector3).copy(sunDirectionUnit());
  // The WebGPU sky (webgpu/sky.ts) has the additions below built in, as uniforms of its own
  if ((sky as { isNodeSky?: boolean }).isNodeSky) {
    u.skyRadianceScale.value = SKY_RADIANCE_SCALE;
    sky.material.fog = false;
    return;
  }
  u.skyRadianceScale = { value: SKY_RADIANCE_SCALE };
  // The Sky shader writes HDR values directly; it must not also get scene fog.
  sky.material.fog = false;
  // The stock disc reaches ~60000, which the mipmap bloom smears into a full-screen white haze. Capped, it
  // stays well above the 1.1 bloom threshold and blooms into a halo instead.
  // The stock sky is tuned for exposure ~0.5: at 14° its horizon toward the sun reaches ~29 linear, so a
  // quarter of the frame crossed the bloom threshold. Scaled, only the glow around the sun blooms.
  u.nightSky = { value: 0 };
  u.nightStars = { value: 0 };
  u.rainVeil = { value: 0 };
  sky.material.fragmentShader = patchShader(
    "uniform float skyRadianceScale;\nuniform float nightSky;\nuniform float nightStars;\nuniform float rainVeil;\n" + sky.material.fragmentShader,
    [
      [
        "vec3 sundiscColor = ( 760.0 * sundisc ) * min( vSunE * Fex, 80.0 );",
        "vec3 sundiscColor = min( ( 760.0 * sundisc ) * min( vSunE * Fex, 80.0 ), vec3( SUN_DISC_MAX ) );",
      ],
      [
        "gl_FragColor = vec4( texColor, 1.0 );",
        `vec3 lcSkyOut = texColor * skyRadianceScale;
	// Rain clouds close the sky: its blue goes to a cool grey of the same brightness
	lcSkyOut = mix( lcSkyOut, vec3( dot( lcSkyOut, vec3( 0.2126, 0.7152, 0.0722 ) ) ) * vec3( 0.93, 0.96, 1.0 ), rainVeil );
${nightSkyGlsl("lcSkyOut", "direction", "vec3( 0.0, 1.0, 0.0 )", "nightSky", "nightStars", "length( fwidth( direction ) )")}
	gl_FragColor = vec4( lcSkyOut, 1.0 );`,
      ],
    ],
    "sky"
  );
  sky.material.defines = {
    ...sky.material.defines,
    SUN_DISC_MAX: SUN_DISC_MAX_RADIANCE.toFixed(1),
  };
  // The stock vertex shader pins the dome to the far plane with z = w. Under a reversed depth buffer the far
  // plane is depth 0, so z = w would put the sky on the near plane, in front of everything.
  const pinFar = "gl_Position.z = gl_Position.w;";
  if (sky.material.vertexShader.includes(pinFar)) {
    sky.material.vertexShader = sky.material.vertexShader.replace(
      pinFar,
      "\n#ifdef USE_REVERSED_DEPTH_BUFFER\n\tgl_Position.z = 0.0;\n#else\n\tgl_Position.z = gl_Position.w;\n#endif\n"
    );
  } else {
    console.warn("[golden-hour-environment] Sky far-plane anchor not found; the sky may hide the scene with reversed depth");
  }
}

// Returns a fresh unit vector for the sun.
function sunDirectionUnit(elevationDeg = SUN_ELEVATION_DEG, azimuthDeg = SUN_AZIMUTH_DEG): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
  const theta = THREE.MathUtils.degToRad(azimuthDeg);
  return new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
}

// ---------------------------------------------------------------------------
// Time of day / weather look
// ---------------------------------------------------------------------------

type Key = readonly [number, number];

/** Piecewise-linear curve through (x, y) keys sorted by x; flat outside them */
function curve(keys: readonly Key[], x: number): number {
  if (x <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (x <= keys[i][0]) {
      const [x0, y0] = keys[i - 1];
      const [x1, y1] = keys[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return keys[keys.length - 1][1];
}

const _ca = new THREE.Color();
const _cb = new THREE.Color();
/** Colour curve: (x, hex) keys, blended in linear space */
function colorCurve(keys: readonly Key[], x: number, out: THREE.Color): THREE.Color {
  if (x <= keys[0][0]) return out.setHex(keys[0][1]);
  for (let i = 1; i < keys.length; i++) {
    if (x <= keys[i][0]) {
      const t = (x - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]);
      return out.copy(_ca.setHex(keys[i - 1][1])).lerp(_cb.setHex(keys[i][1]), t);
    }
  }
  return out.setHex(keys[keys.length - 1][1]);
}

// Keys by sun elevation (deg). Each passes through the golden-hour constant at 14 deg, and extends smoothly into
// moonlit night below -3 deg while keeping dawn..noon curves identical.
const SUN_COLOR_KEYS: readonly Key[] = [[-18, 0x7692c8], [-6, 0x8088b2], [-2, 0xff6a2a], [4, 0xffa262], [14, SUN_COLOR], [35, 0xfff4e8], [70, 0xfff8f2]];
const SUN_INTENSITY_KEYS: readonly Key[] = [[-18, 0.72], [-6, 0.35], [-3, 0.18], [1, 0.8], [6, 3.0], [14, SUN_INTENSITY], [35, 5.8], [70, 6.2]];
// The sky's prefiltered environment already lights everything from the sky dome; by day this fill stays a trace,
// while at night a cool moonlit ambient floor keeps unlit track edges, kerbs and barriers readable (never pitch black).
const FILL_INTENSITY_KEYS: readonly Key[] = [[-18, 0.22], [-8, 0.20], [-3, 0.15], [4, 0.1], [14, FILL_INTENSITY], [40, 0.17], [70, 0.19]];
const FOG_COLOR_KEYS: readonly Key[] = [[-18, 0x0b1224], [-8, 0x1a2138], [-3, 0x5e5468], [4, 0xd49c7c], [14, FOG_COLOR], [35, 0xd8dade], [70, 0xc8d4e2]];
const ENV_INTENSITY_KEYS: readonly Key[] = [[-18, 0.36], [-8, 0.36], [-3, 0.42], [4, 0.7], [14, 1], [70, 1.1]];
const EXPOSURE_KEYS: readonly Key[] = [[-18, 1.85], [-8, 1.72], [-3, 1.55], [4, 1.32], [14, EXPOSURE], [35, 1.08], [70, 1.05]];
const SKY_FILL_KEYS: readonly Key[] = SKY_FILL.colorKeys.map(([e, c]) => [e, c] as Key);
/** `c` scaled to `ref`'s luminance (linear), keeping its hue */
function matchLuminance(c: THREE.Color, ref: THREE.Color): THREE.Color {
  const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const target = 0.2126 * ref.r + 0.7152 * ref.g + 0.0722 * ref.b;
  return l > 1e-6 ? c.multiplyScalar(target / l) : c.copy(ref);
}
const NIGHT_FILL_SKY = 0x263a62;
/** Fill added on a fully overcast night */
const NIGHT_OVERCAST_FILL = 0.18;
const NIGHT_FILL_GROUND = 0x121824;
/**
 * Share of the sun's direct light that rain takes away by day, on top of the cloud's: under a rain deck the sky carries
 * the light, and level concrete lit by a sun a full overcast still let through shone twice as bright as the sky
 */
const RAIN_SUN_DIM = 0.75;

/** The sun's (or by night the moon's) intensity before floodlights, for the sun elevation, cloud and rain */
function keyIntensityFor(elevationDeg: number, cloud: number, rain: number, nightShare: number): number {
  return (
    curve(SUN_INTENSITY_KEYS, elevationDeg) *
    (1 - (0.88 - 0.38 * nightShare) * Math.pow(cloud, 1.5)) *
    (1 - RAIN_SUN_DIM * rain * (1 - nightShare))
  );
}

/** Evaluates the core night/day lighting scalars at `(elevationDeg, cloud, rain)` for headless lighting checks */
export function evaluateSkyLighting(
  elevationDeg: number,
  cloud: number,
  rain: number
): {
  nightShare: number;
  keyIntensity: number;
  fillIntensity: number;
  environmentIntensity: number;
  exposure: number;
  gradeContrast: number;
} {
  const cl = THREE.MathUtils.clamp(cloud, 0, 1);
  const rn = THREE.MathUtils.clamp(rain, 0, 1);
  const nightShare = nightShareOf(elevationDeg);
  return {
    nightShare,
    keyIntensity: keyIntensityFor(elevationDeg, cl, rn, nightShare),
    fillIntensity: curve(FILL_INTENSITY_KEYS, elevationDeg) * (1 + 1.1 * cl) + NIGHT_OVERCAST_FILL * nightShare * cl,
    environmentIntensity: curve(ENV_INTENSITY_KEYS, elevationDeg) * (1 - 0.25 * rn),
    exposure: curve(EXPOSURE_KEYS, elevationDeg) * (1 + 0.3 * cl),
    gradeContrast: THREE.MathUtils.lerp(GRADE_CONTRAST, GRADE_CONTRAST_NIGHT, nightShare),
  };
}
const OVERCAST_SUN = 0xe6e8ea;
const OVERCAST_FOG = 0xb2b6ba;
const RAIN_FOG = 0x8c9297;
const OVERCAST_FILL_SKY = 0xc6cad0;
const WET_FILL_GROUND = 0x4c4c40;

interface SkyLook {
  turbidity: number;
  rayleigh: number;
  cloudCoverage: number;
  cloudDensity: number;
  radianceScale: number;
  /** The night sky's glow and its stars, 0..1 (night-sky.ts) */
  nightSky: number;
  nightStars: number;
  /**
   * Rain greys the classic sky (0 dry .. 0.95): its cloud pass leaves blue gaps even at full cover, and a wet road
   * mirrored them as a pale blue sheet on Low (and on Medium / High until the physical sky is ready)
   */
  rainVeil: number;
}

function skyLookFor(c: SkyConditions, out: SkyLook): SkyLook {
  const cloud = THREE.MathUtils.clamp(c.cloud, 0, 1);
  const rain = THREE.MathUtils.clamp(c.rain, 0, 1);
  const nightShare = nightShareOf(c.elevationDeg);
  out.turbidity = SKY_TURBIDITY + 6 * cloud;
  out.rayleigh = SKY_RAYLEIGH * (1 - 0.5 * cloud);
  // 0 keeps the Sky shader's cloud pass off entirely on a clear day
  out.cloudCoverage = cloud < 0.02 ? 0 : cloud;
  out.cloudDensity = 0.4 + 0.45 * cloud + 0.15 * rain;
  out.radianceScale = SKY_RADIANCE_SCALE * (1 - 0.35 * rain) * (1 - 0.94 * nightShare);
  out.nightSky = nightShare * (1 - 0.4 * rain);
  out.nightStars = starShare(nightShare, cloud, rain);
  out.rainVeil = Math.min(0.95, 1.1 * rain);
  return out;
}

function applySkyLook(sky: Sky, sunDir: THREE.Vector3, look: SkyLook): void {
  const u = sky.material.uniforms;
  u.turbidity.value = look.turbidity;
  u.rayleigh.value = look.rayleigh;
  u.cloudCoverage.value = look.cloudCoverage;
  u.cloudDensity.value = look.cloudDensity;
  u.skyRadianceScale.value = look.radianceScale;
  u.nightSky.value = look.nightSky;
  u.nightStars.value = look.nightStars;
  u.rainVeil.value = look.rainVeil;
  (u.sunPosition.value as THREE.Vector3).copy(sunDir);
}

/** Bakes the Sky into a 256 px PMREM cube (three r187+). The sun disc is hidden during the bake
 *  so its ~60000 radiance does not dominate the prefiltered environment. Below the horizon a dark, sunlit ground
 *  stands in for the circuit: the Sky shader carries its horizon colour all the way down, which lit undersides and
 *  sills from below as brightly as the horizon and made reflections of the ground glow. */
interface GroundLight {
  color: THREE.Color;
  intensity: number;
}

/**
 * The classic sky and the environment bake's GPU parts on WebGPU (webgpu/sky.ts, from the session's WebGPU kit): the
 * sky as a node material with the same uniforms (`material.uniforms`), and three/webgpu's PMREM generator and cube target
 */
export interface NodeSkyKit {
  createSky(look: NodeSkyLook): Sky;
  createPmrem(renderer: THREE.WebGLRenderer): THREE.PMREMGenerator;
  createCubeTarget(size: number): THREE.WebGLCubeRenderTarget;
}

/** What the WebGPU sky shares with the GLSL patch, handed over so the WebGPU chunk imports nothing from here */
export interface NodeSkyLook {
  sunDiscMax: number;
  nightHorizon: readonly number[];
  nightZenith: readonly number[];
}
/** Ultra's sky extras (adaptive-quality.ts RenderPlan): all off below Ultra and on WebGL */
export interface UltraSky {
  moonlight: boolean;
  /** Lightning flashes lighting the clouds from inside in a storm (webgpu/physical-sky.ts) */
  lightning?: boolean;
}

/** A lightning flash in the clouds (world position, metres; 0..1 level), or null for none */
export interface SkyLightning {
  position: THREE.Vector3;
  level: number;
}

/** What the environment drives on either renderer's physical sky: PhysicalSky on WebGL, NodePhysicalSky on WebGPU */
export interface PhysicalSkyBase {
  /** The visible sky (its `showSunDisc` uniform is the probe's switch) and the bake's, sun-less */
  readonly mesh: THREE.Object3D & { material: { uniforms: Record<string, { value: unknown }> } };
  readonly bakeMesh: THREE.Object3D;
  /** Its lookup tables are ready */
  readonly ready: boolean;
  /** Its lookup tables are ready and the preset is not Low */
  readonly showing: boolean;
  readonly cloudsActive: boolean;
  readonly aerialActive: boolean;
  /** The cloud types on show now, lowest first */
  readonly cloudTypes: string[];
  setSeed(seed: number): void;
  setConditions(c: PhysicalSkyConditions): void;
  setQuality(quality: SkyQuality, aerialAllowed?: boolean): void;
  /** Ultra's sky extras (WebGPU only) */
  setUltraSky?(extras: UltraSky): void;
  /** Ultra's lightning lighting the clouds (WebGPU only, with UltraSky `lightning`) */
  setLightning?(flash: SkyLightning | null): void;
  /** The clouds' base height (m above the scene's origin), where a bolt leaves them; null without clouds */
  readonly cloudBaseM?: number | null;
  dispose(): void;
}

/** The physical sky on WebGPU (webgpu/physical-sky.ts, from the session's WebGPU kit) */
export interface NodePhysicalSky extends PhysicalSkyBase {
  readonly isNodePhysicalSky: true;
  /** The post chain's stage for its clouds and haze now (null: neither shows); a new one whenever that changes */
  readonly hdrStage: HdrStage | null;
  /** Advances the clouds' clock, once per frame before it renders */
  tick(dtSeconds: number): void;
}

const NODE_SKY_LOOK: NodeSkyLook = { sunDiscMax: SUN_DISC_MAX_RADIANCE, nightHorizon: NIGHT_SKY_HORIZON, nightZenith: NIGHT_SKY_ZENITH };

class SkyBaker {
  private readonly scene = new THREE.Scene();
  private readonly sky: Sky;
  private readonly ground: THREE.Mesh<THREE.CircleGeometry, THREE.MeshLambertMaterial>;
  private readonly groundSun = new THREE.DirectionalLight();
  private readonly groundFill = new THREE.HemisphereLight();
  private pmrem: THREE.PMREMGenerator | null;
  /** The bake scene filmed from the origin, as PMREMGenerator.fromScene would (same size, near and far) */
  private readonly cubeTarget: THREE.WebGLCubeRenderTarget;
  private readonly cubeCamera: THREE.CubeCamera;
  /** The environment map: one target, filtered again in place by every bake */
  private target: THREE.WebGLCubeRenderTarget | null = null;
  private readonly clearColor = new THREE.Color();

  /** The physical sky's sun-less quad, baked in place of the classic sky while it shows */
  private physicalSky: THREE.Object3D | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer, nodeSky?: NodeSkyKit) {
    this.sky = nodeSky?.createSky(NODE_SKY_LOOK) ?? new Sky();
    this.cubeTarget = nodeSky?.createCubeTarget(ENV_SIZE) ?? new THREE.WebGLCubeRenderTarget(ENV_SIZE, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cubeCamera = new THREE.CubeCamera(0.1, 1000, this.cubeTarget);
    this.sky.scale.setScalar(1000);
    configureSkyUniforms(this.sky, false);
    this.scene.add(this.sky);
    // Tarmac, grass and run-off seen from a car: a dark, slightly warm grey
    this.ground = new THREE.Mesh(new THREE.CircleGeometry(900, 48), new THREE.MeshLambertMaterial({ color: GROUND_ALBEDO }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.position.y = -1.5;
    this.scene.add(this.ground, this.groundSun, this.groundFill);
    // A non-finite texel of the filmed sky would turn the whole environment map NaN (finite-guard.ts; the WebGPU sky
    // guards its own output)
    if (nodeSky) this.pmrem = nodeSky.createPmrem(renderer);
    else {
      this.pmrem = new THREE.PMREMGenerator(renderer);
      guardPmremSource(this.pmrem);
      // Its GGX loop kept a loop on Direct3D (pmrem-loops.ts): unrolled, the bake's compile held the session's build
      loopPmremGgx(this.pmrem);
    }
  }

  setPhysicalSky(quad: THREE.Object3D): void {
    this.physicalSky = quad;
    this.scene.add(quad);
  }

  /** Bakes the sky into the environment map and returns its texture: the same texture on every call */
  bake(sunDir: THREE.Vector3, keyDir: THREE.Vector3, look: SkyLook, sun: GroundLight, fill: THREE.HemisphereLight): THREE.Texture {
    applySkyLook(this.sky, sunDir, look);
    // the night sky's glow lights the bake; its stars would only speckle the reflections
    this.sky.material.uniforms.nightStars.value = 0;
    this.sky.visible = !this.physicalSky?.visible;
    // The ground takes the scene's own key (sun, moon or floodlight) and sky fill, so it sits at the real circuit's brightness
    this.groundSun.color.copy(sun.color);
    this.groundSun.intensity = sun.intensity;
    this.groundSun.position.copy(keyDir).multiplyScalar(100);
    this.groundFill.color.copy(fill.color);
    this.groundFill.groundColor.copy(fill.groundColor);
    const dayFloor = THREE.MathUtils.clamp((sunDir.y + 0.08) / 0.22, 0.05, 1);
    this.groundFill.intensity = Math.max(fill.intensity, GROUND_SKY_LIGHT * dayFloor);
    // Filmed here, then prefiltered into the same target every time: fromScene allocated a new one per bake, which
    // handed every lit material a new environment map to look its program up for and churned GPU memory. Every face
    // is cleared whatever the app's clear settings (the composer turns autoClear off), with the clear colour behind
    // the sky, as fromScene does
    const r = this.renderer;
    const { autoClear, autoClearColor, autoClearDepth, autoClearStencil } = r;
    r.autoClear = r.autoClearColor = r.autoClearDepth = r.autoClearStencil = true;
    this.scene.background = r.getClearColor(this.clearColor);
    // In a headset every render() draws with the headset's eyes unless XR is off: the cube camera turns it off for its
    // faces, the prefilter's own draws need it off too
    const xrEnabled = r.xr.enabled;
    try {
      this.cubeCamera.update(r, this.scene);
      r.xr.enabled = false;
      this.target = this.pmrem!.fromCubemap(this.cubeTarget.texture, this.target);
    } finally {
      r.xr.enabled = xrEnabled;
      r.autoClear = autoClear;
      r.autoClearColor = autoClearColor;
      r.autoClearDepth = autoClearDepth;
      r.autoClearStencil = autoClearStencil;
      this.scene.background = null;
    }
    return this.target.texture;
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
    this.cubeTarget.dispose();
    this.pmrem?.dispose();
    this.pmrem = null;
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
    // The physical sky's quad is the PhysicalSky's to dispose
    this.scene.clear();
  }
}

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

export function createGoldenHourEnvironment(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  /**
   * `physicalSky`: allow the physically based sky on Medium and High (default false: the classic sky everywhere).
   * `deferPhysicalSky`: build it only after startPhysicalSky()
   * `bare`: the bare scene (webgpu-renderer.ts): no sky dome and no baked environment map, a plain sky-blue background;
   * the lights, fog and cascaded sun shadows as usual. Runs on WebGPURenderer, whose node materials can't take the
   * dome's shader or the WebGL PMREM bake
   */
  options: {
    physicalSky?: boolean;
    deferPhysicalSky?: boolean;
    bare?: boolean;
    nodeSky?: NodeSkyKit;
    /** Builds the physical sky on WebGPU (null: it can't run on this renderer, the classic sky stays) */
    nodePhysicalSky?: (renderer: THREE.WebGLRenderer, onReady: () => void, look: NodeSkyLook) => NodePhysicalSky | null;
  } = {}
): GoldenHourEnvironment {
  const bare = options.bare === true;
  /** `nodeSky`: the classic sky and its environment bake on WebGPU; `nodePhysicalSky` its physical sky */
  const nodeSky = bare ? undefined : options.nodeSky;
  const sunDirection = sunDirectionUnit();

  // Scratch vector, reused every frame so update() does not allocate.
  const scratch = new THREE.Vector3();
  /**
   * A low sun ahead stops the exposure down (sun-glare.ts): the glare now, eased, when it was last worked out, and the
   * exposure the conditions set without it
   */
  let sunGlare = 0;
  let sunGlareAtMs: number | null = null;
  let baseExposure = renderer.toneMappingExposure;
  /** The view's own exposure (setViewExposure) */
  let viewExposure = 1;
  const viewDir = new THREE.Vector3();
  const applyExposure = () => {
    renderer.toneMappingExposure = baseExposure * sunGlareExposureScale(sunGlare) * viewExposure;
  };

  // --- Sky (visible dome) ---------------------------------------------------
  const sky = nodeSky?.createSky(NODE_SKY_LOOK) ?? new Sky();
  sky.scale.setScalar(SKY_SCALE);
  sky.frustumCulled = false;
  // Drawn after opaque geometry so early-Z rejects sky pixels hidden by the car/track.
  sky.renderOrder = 1000;
  configureSkyUniforms(sky, true);
  if (!bare) scene.add(sky);

  // The physical sky (Medium / High) is built the first time it is needed and takes over from the classic sky once its
  // lookup tables are computed (a fraction of a second); until then, on Low and if that fails, the classic sky shows
  let physicalSky: PhysicalSky | NodePhysicalSky | null = null;
  /** The renderer can't run the physical sky (WebGPU's on three's WebGL2 backend): the classic sky stays */
  let physicalSkyUnavailable = false;
  /** The physical sky's tables were ready when the sky was last chosen (physicalSkyReady's bake has run) */
  let physicalSkyTookOver = false;

  // --- Environment map (PMREM, re-baked only when the sky changes visibly) ---
  const baker = bare ? null : new SkyBaker(renderer, nodeSky);
  const skyLook = skyLookFor(GOLDEN_HOUR_SKY, {} as SkyLook);
  const skySunDir = sunDirection.clone();
  // The first bake, before the scene's lights exist: their starting values. Later bakes refresh this same texture
  const envMap = baker?.bake(
    skySunDir,
    sunDirection,
    skyLook,
    { color: new THREE.Color(SUN_COLOR), intensity: SUN_INTENSITY },
    new THREE.HemisphereLight(FILL_SKY, FILL_GROUND, FILL_INTENSITY)
  );
  let baked: SkyConditions = { ...GOLDEN_HOUR_SKY };
  let lastBakeMs = -Infinity;
  let pendingBake = false;
  scene.environment = envMap ?? null;
  scene.environmentIntensity = 1.0;
  scene.background = bare ? new THREE.Color(0x9db7d3) : null;

  const fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);
  scene.fog = fog;

  // --- Weak fill ------------------------------------------------------------
  const fillLight = new THREE.HemisphereLight(FILL_SKY, FILL_GROUND, FILL_INTENSITY);
  scene.add(fillLight);

  // --- Sun ------------------------------------------------------------------
  // Cascaded shadow maps: each frame the renderer fits two orthographic cascades to slices of the rendering
  // camera's frustum (out to SHADOW_DISTANCE_M) and snaps them to whole texels, so shadows stay sharp near the
  // car, reach the scenery behind it and do not crawl as the camera moves.
  // A SunLight has no target: it shines from its position towards the origin.
  const sunLight = new SunLight(SUN_COLOR, SUN_INTENSITY);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
  // near: margin in front of the casters nearest the sun; far: the cascades' reach from the camera
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = SHADOW_DISTANCE_M;
  // With any layer besides 0 enabled, the shadow pass (three r187+) picks casters by the shadow camera's layers
  // instead of the view camera's: the helmet keeps casting while the cockpit camera leaves it out.
  sunLight.shadow.camera.layers.enable(DRIVER_HEAD_LAYER);
  // Shadow-only stand-ins (the middle-distance trees cast with lighter crowns)
  sunLight.shadow.camera.layers.enable(SHADOW_PROXY_LAYER);
  // WebGPU draws each cascade with its own camera and that camera's layers (WebGL takes the shadow camera's): the same
  // layers on both, or the helmet and the trees' shadow stand-ins cast nothing there
  for (let i = 0; i < sunLight.shadow.getViewportCount(); i++) sunLight.shadow.getCamera(i).layers.mask = sunLight.shadow.camera.layers.mask;

  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.04;
  sunLight.shadow.radius = PCF_SHADOW_RADIUS;

  sunLight.position.copy(sunDirection).multiplyScalar(SUN_DISTANCE_M);
  scene.add(sunLight);

  let disposed = false;
  let current: SkyConditions = { ...GOLDEN_HOUR_SKY };
  let floodlit: Readonly<FloodlitNightLook> | null = null;
  const tint = new THREE.Color();
  const skyTint = new THREE.Color();
  const skyFill = lightingOn("skyfill");
  let cloudSeed = 1;
  /** Where the classic sky's drifting clouds start (s on its cloud clock), from the cloud seed */
  let classicCloudClockS = 0;

  const rebake = () => {
    baker?.bake(skySunDir, sunDirection, skyLook, sunLight, fillLight);
    baked = { ...current };
    lastBakeMs = performance.now();
    pendingBake = false;
  };
  const syncFogDensity = () => {
    // On High desktop with physical aerial perspective active, scale back the clear-sky exponential fog so
    // Bruneton Rayleigh/Mie scattering carries the horizon depth without double-fogging; keep overcast & rain fog intact.
    const baseFog = physicalSky?.aerialActive ? FOG_DENSITY * 0.28 : FOG_DENSITY;
    fog.density = baseFog + FOG_DENSITY * 1.2 * current.cloud + 0.0022 * Math.pow(current.rain, 1.2);
  };
  /** Shows whichever sky the preset and the physical sky's readiness call for, and re-bakes the environment from it */
  const applySkyChoice = () => {
    if (disposed) return;
    if (physicalSky?.ready) physicalSkyTookOver = true;
    sky.visible = !physicalSky?.showing;
    syncFogDensity();
    rebake();
  };

  /**
   * The physical sky's tables are ready: the environment is baked from it. WebGL with parallel compile: its quads'
   * programs (the sun-less one the bake draws, and the view's, which the reflection probe's first turn draws) made by
   * a dry bake and a dry draw first, and linked off the main thread; drawn straight away, each draw waited for its
   * link in its own task
   */
  const physicalSkyReady = () => {
    if (disposed) return;
    const sky = physicalSky;
    if (!baker || !sky || !hasParallelCompile(renderer)) {
      applySkyChoice();
      return;
    }
    // Drawn into a target as the bake, the probe and the composer draw it (no tone mapping, linear output)
    const target = new THREE.WebGLRenderTarget(1, 1);
    const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 1000);
    void linkedAhead(
      renderer,
      () =>
        compileDrawn(renderer, () => {
          baker.bake(skySunDir, sunDirection, skyLook, sunLight, fillLight);
          const prev = renderer.getRenderTarget();
          renderer.setRenderTarget(target);
          try {
            renderer.render(sky.mesh, camera);
          } finally {
            renderer.setRenderTarget(prev);
          }
        }),
      () => disposed
    )
      .then(applySkyChoice)
      .finally(() => target.dispose());
  };

  let physicalSkyHeld = options.deferPhysicalSky === true;
  /** Ultra's sky extras, handed to the physical sky once it is made */
  let ultraSky: UltraSky = { moonlight: false };
  let headsetSky = false;
  let qualityNow: "low" | "medium" | "high" = "high";
  let aerialAllowedNow = true;
  const setQuality = (quality: "low" | "medium" | "high", aerialAllowed = quality === "high") => {
    if (disposed) return;
    qualityNow = quality;
    aerialAllowedNow = aerialAllowed;
    if (!physicalSky && options.physicalSky && !physicalSkyHeld && !physicalSkyUnavailable && quality !== "low") {
      physicalSky = options.nodePhysicalSky ? options.nodePhysicalSky(renderer, applySkyChoice, NODE_SKY_LOOK) : new PhysicalSky(renderer, physicalSkyReady);
      if (!physicalSky) {
        physicalSkyUnavailable = true;
        return;
      }
      scene.add(physicalSky.mesh);
      baker?.setPhysicalSky(physicalSky.bakeMesh);
      physicalSky.setSeed(cloudSeed);
      (physicalSky as PhysicalSkyBase).setUltraSky?.(ultraSky);
      physicalSky.setConditions({
        sunDirection: skySunDir,
        cloud: current.cloud,
        rain: current.rain,
        windVxMs: current.windVxMs,
        windVzMs: current.windVzMs,
      });
    }
    if (!physicalSky) return;
    const wasShowing = physicalSky.showing;
    physicalSky.setQuality(quality, aerialAllowed);
    syncFogDensity();
    if (physicalSky.showing !== wasShowing) applySkyChoice();
  };

  // The probe keeps this switch object; it forwards to the sky on show now
  const sunDiscSwitch = {
    get value(): number {
      return ((physicalSky?.showing ? physicalSky.mesh : sky).material.uniforms.showSunDisc as { value: number }).value;
    },
    set value(v: number) {
      ((physicalSky?.showing ? physicalSky.mesh : sky).material.uniforms.showSunDisc as { value: number }).value = v;
    },
  };

  // Ultra's long shadows: WebGPU's sun shadow has room for four cascades (webgpu/sun-cascades.ts), three's on WebGL two
  let longShadows = false;
  let nearShadows = false;
  let baseShadowSize = SHADOW_MAP_SIZE;
  let baseShadowReachM = SHADOW_DISTANCE_M;
  let cascadesDrawn = "";
  const applyCascades = () => {
    const e = current.elevationDeg;
    const long = longShadows && e > -1 && e < ULTRA_CASCADES.maxElevationDeg;
    const count = long ? ULTRA_CASCADES.count : 2;
    const cascaded = sunLight.shadow as unknown as { setCascades?(count: number, reachM: number, splitLambda: number): void };
    // (WebGPU's cascaded shadow only: three's on WebGL keeps its own)
    const near = nearShadows && !long && Boolean(cascaded.setCascades);
    const key = `${count}${near ? "n" : ""}:${baseShadowReachM}`;
    if (key === cascadesDrawn) return;
    cascadesDrawn = key;
    if (long) cascaded.setCascades?.(ULTRA_CASCADES.count, ULTRA_CASCADES.reachM, ULTRA_CASCADES.splitLambda);
    else cascaded.setCascades?.(2, baseShadowReachM, near ? ULTRA_NEAR_SHADOWS.splitLambda : 0.5);
    // (resized in place: no shader change)
    const size = near ? ULTRA_NEAR_SHADOWS.mapSize : baseShadowSize;
    sunLight.shadow.mapSize.set(size, size);
  };

  const setConditions = (c: SkyConditions) => {
    if (disposed) return;
    const e = c.elevationDeg;
    const cloud = THREE.MathUtils.clamp(c.cloud, 0, 1);
    const rain = THREE.MathUtils.clamp(c.rain, 0, 1);
    current = { elevationDeg: e, azimuthDeg: c.azimuthDeg, cloud, rain, windVxMs: c.windVxMs, windVzMs: c.windVzMs };
    applyCascades();

    const nightShare = nightShareOf(e);
    // Sun: the light never comes from below the horizon (shadows stay sane at dawn / dusk); between -2° and -6° it
    // smoothly arcs over to a high cool moon so shadows never abruptly flip while headlights carry the road lighting
    const moonBlend = THREE.MathUtils.smoothstep(-e, 2, 6);
    if (moonBlend <= 0) {
      sunDirection.copy(sunDirectionUnit(Math.max(1, e), c.azimuthDeg));
    } else if (moonBlend >= 1) {
      sunDirection.copy(sunDirectionUnit(35, (c.azimuthDeg + 180) % 360));
    } else {
      const dayDir = sunDirectionUnit(Math.max(1, e), c.azimuthDeg);
      const moonDir = sunDirectionUnit(35, (c.azimuthDeg + 180) % 360);
      sunDirection.copy(dayDir).lerp(moonDir, moonBlend);
      if (sunDirection.lengthSq() < 1e-4) sunDirection.set(0, 1, 0);
      else sunDirection.normalize();
    }
    // Under floodlights the night's key light stands steep over the circuit instead
    const flood = floodlit && nightShare > 0 ? floodlit : null;
    if (flood) sunDirection.lerp(sunDirectionUnit(flood.keyElevationDeg, (c.azimuthDeg + 180) % 360), nightShare).normalize();
    skySunDir.copy(sunDirectionUnit(e, c.azimuthDeg));
    sunLight.position.copy(sunDirection).multiplyScalar(SUN_DISTANCE_M);
    colorCurve(SUN_COLOR_KEYS, e, sunLight.color).lerp(tint.setHex(OVERCAST_SUN), 0.6 * cloud * (1 - nightShare));
    // Cloud blocks most direct sun by day, rain the most of what is left; at night clouds still scatter moonlight/skyglow
    // rather than extinguishing it
    sunLight.intensity = keyIntensityFor(e, cloud, rain, nightShare);

    // Fill: an overcast sky lights everything from above; at night it deepens to cool indigo
    fillLight.color.setHex(FILL_SKY).lerp(tint.setHex(OVERCAST_FILL_SKY), cloud).lerp(tint.setHex(NIGHT_FILL_SKY), nightShare);
    fillLight.groundColor.setHex(FILL_GROUND).lerp(tint.setHex(WET_FILL_GROUND), rain).lerp(tint.setHex(NIGHT_FILL_GROUND), nightShare);
    // (an overcast night is lit from the whole sky by the glow under the clouds, the moon hidden behind them)
    fillLight.intensity = curve(FILL_INTENSITY_KEYS, e) * (1 + 1.1 * cloud) + NIGHT_OVERCAST_FILL * nightShare * cloud;
    if (skyFill) {
      // The clear sky's colour by day (lighting-look.ts SKY_FILL), at the fill's own luminance
      const share = SKY_FILL.dayShare * THREE.MathUtils.smoothstep(e, SKY_FILL.fadeInDeg[0], SKY_FILL.fadeInDeg[1]) * (1 - cloud) * (1 - nightShare);
      if (share > 0) {
        matchLuminance(colorCurve(SKY_FILL_KEYS, e, skyTint), fillLight.color);
        fillLight.color.lerp(skyTint, share);
        matchLuminance(skyTint.setHex(SKY_FILL.groundColor), fillLight.groundColor);
        fillLight.groundColor.lerp(skyTint, SKY_FILL.groundShare * share * (1 - rain));
      }
    }

    colorCurve(FOG_COLOR_KEYS, e, fog.color)
      .lerp(tint.setHex(OVERCAST_FOG), 0.8 * cloud * (1 - 0.9 * nightShare))
      .lerp(tint.setHex(RAIN_FOG), rain * (1 - 0.9 * nightShare));
    // A low sun dims the overcast / rain haze too (at night the haze keeps the night's own colour: dimmed as well it
    // went black, and an overcast night with it)
    if (cloud > 0 && e < 14) fog.color.multiplyScalar(1 - cloud * (1 - curve(ENV_INTENSITY_KEYS, e)) * (1 - nightShare));
    syncFogDensity();

    scene.environmentIntensity = curve(ENV_INTENSITY_KEYS, e) * (1 - 0.25 * rain);
    baseExposure = curve(EXPOSURE_KEYS, e) * (1 + 0.3 * cloud);
    if (flood) {
      // Cloud does not dim a floodlight; rain and cloud keep their share of the haze
      sunLight.color.lerp(tint.setHex(flood.keyColor), nightShare);
      sunLight.intensity = THREE.MathUtils.lerp(sunLight.intensity, flood.keyIntensity, nightShare);
      fillLight.intensity = THREE.MathUtils.lerp(fillLight.intensity, flood.fillIntensity, nightShare);
      fog.color.lerp(tint.setHex(flood.fogColor), nightShare);
      scene.environmentIntensity = THREE.MathUtils.lerp(scene.environmentIntensity, flood.environmentIntensity, nightShare);
      baseExposure = THREE.MathUtils.lerp(baseExposure, flood.exposure, nightShare);
    }
    applyExposure();

    skyLookFor(current, skyLook);
    applySkyLook(sky, skySunDir, skyLook);
    physicalSky?.setConditions({ sunDirection: skySunDir, cloud, rain, windVxMs: c.windVxMs, windVzMs: c.windVzMs });
    const dElev = Math.abs(e - baked.elevationDeg);
    const dCloud = Math.abs(cloud - baked.cloud);
    const dRain = Math.abs(rain - baked.rain);
    if (dElev > 1 || Math.abs(c.azimuthDeg - baked.azimuthDeg) > 2 || dCloud > 0.05 || dRain > 0.05) pendingBake = true;
    // A big jump (a new session) re-bakes at once; a slow drift waits for the minimum interval
    const big = dElev > 8 || dCloud > 0.3 || dRain > 0.3;
    if (pendingBake && (big || performance.now() - lastBakeMs > REBAKE_MIN_S * 1000)) rebake();
  };

  return {
    sunLight,
    sunDirection,
    sky,
    get physicalSky() {
      return physicalSky;
    },
    get physicalSkyArriving() {
      const failed = (physicalSky as { failed?: boolean } | null)?.failed === true;
      return !disposed && physicalSky !== null && !failed && qualityNow !== "low" && !physicalSkyTookOver;
    },
    probeSky: { material: { uniforms: { showSunDisc: sunDiscSwitch } } },
    fillLight,

    update(_carWorldPos: THREE.Vector3, camera: THREE.Camera): void {
      if (disposed) return;

      camera.getWorldPosition(scratch);
      sky.position.copy(scratch);
      if (physicalSky) {
        const physical = physicalSky.showing && !headsetSky;
        physicalSky.mesh.visible = physical;
        sky.visible = !physical;
      }
      // Drifting clouds (the Sky shader skips them at zero coverage), from where this session's seed starts them
      if (sky.material.uniforms.cloudCoverage.value > 0) sky.material.uniforms.time.value = classicCloudClockS + performance.now() / 1000;
      if (pendingBake && performance.now() - lastBakeMs > REBAKE_MIN_S * 1000) rebake();

      // A low sun ahead: the exposure stops down (the sky's own sun, not the night's key light)
      camera.getWorldDirection(viewDir);
      const target = sunGlareTarget(viewDir, skySunDir, current.elevationDeg, current.cloud, current.rain);
      const nowMs = performance.now();
      sunGlare = sunGlareAtMs === null ? target : easeSunGlare(sunGlare, target, Math.min(0.25, (nowMs - sunGlareAtMs) / 1000));
      sunGlareAtMs = nowMs;
      applyExposure();
    },
    get sunGlare(): number {
      return sunGlare;
    },
    setViewExposure(scale: number): void {
      if (disposed || !Number.isFinite(scale) || scale <= 0 || scale === viewExposure) return;
      viewExposure = scale;
      applyExposure();
    },

    setConditions,
    setUltraSky(extras: UltraSky): void {
      ultraSky = { ...extras };
      (physicalSky as PhysicalSkyBase | null)?.setUltraSky?.(ultraSky);
    },
    setLightning(flash: SkyLightning | null): void {
      (physicalSky as PhysicalSkyBase | null)?.setLightning?.(flash);
    },
    get cloudBaseM(): number | null {
      return (physicalSky as PhysicalSkyBase | null)?.cloudBaseM ?? null;
    },
    setLongShadows(on: boolean): void {
      longShadows = on;
      // the shadow may have been swapped for WebGPU's since the last call (webgpu/sun-cascades.ts)
      cascadesDrawn = "";
      applyCascades();
    },
    setNearShadows(on: boolean, baseSize: number): void {
      nearShadows = on;
      baseShadowSize = baseSize;
      cascadesDrawn = "";
      applyCascades();
    },
    setShadowReach(reachM: number): void {
      if (baseShadowReachM === reachM && sunLight.shadow.camera.far === reachM) return;
      baseShadowReachM = reachM;
      sunLight.shadow.camera.far = reachM;
      cascadesDrawn = "";
      applyCascades();
    },
    setFloodlitNight(look): void {
      if (disposed || look === floodlit) return;
      floodlit = look;
      setConditions(current);
      // the environment's ground is lit by the key light: bake it again if it is night now
      if (nightShareOf(current.elevationDeg) > 0) pendingBake = true;
    },
    setHeadsetSky(on: boolean): void {
      headsetSky = on;
    },
    setCloudSeed(seed: number): void {
      if (disposed) return;
      cloudSeed = seed;
      classicCloudClockS = (Math.abs(Math.floor(seed)) % 10007) * 0.9;
      physicalSky?.setSeed(seed);
    },
    get cloudTypes(): string[] {
      return physicalSky?.showing ? physicalSky.cloudTypes : [];
    },
    setQuality,
    startPhysicalSky(): void {
      if (!physicalSkyHeld) return;
      physicalSkyHeld = false;
      setQuality(qualityNow, aerialAllowedNow);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;

      scene.remove(sky, fillLight, sunLight);
      if (envMap && scene.environment === envMap) scene.environment = null;
      if (bare && scene.background instanceof THREE.Color) scene.background = null;
      if (scene.fog === fog) scene.fog = null;

      sky.geometry.dispose();
      sky.material.dispose();
      sunLight.shadow.dispose();
      // The environment map with it
      baker?.dispose();
      physicalSky?.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Post-processing
// ---------------------------------------------------------------------------

/**
 * Zero-pass HDR-safe AMD FidelityFX RCAS (5-tap contrast-adaptive sharpening) merged directly into the terminal
 * EffectPass before GT7 tone mapping. Compresses linear HDR luma via Reinhard sqrt so sun discs and bright glints
 * never ring, fades out smoothly wherever clouds or bloom modified the pixel vs `inputBuffer`, and skips all 4
 * neighbour taps via a uniform branch when `uSharpness <= 0.001` (native resolution).
 */
class RcasEffect extends Effect {
  constructor(sharpness = 0) {
    super(
      "RcasEffect",
      /* glsl */ `
uniform float uSharpness;
// Non-finite by the exponent bits (finite-guard.ts): isnan/isinf make ANGLE compile the whole merged pass without Metal's
// fast maths
bool lcRcasBad(const in vec3 c) { return any(equal(floatBitsToUint(c) & 0x7f800000u, uvec3(0x7f800000u))); }
float lcRcasLuma(const in vec3 c) {
  vec3 safe = lcRcasBad(c) ? vec3(0.0) : max(c, vec3(0.0));
  float y = max(dot(safe, vec3(0.2126, 0.7152, 0.0722)), 0.0);
  return sqrt(y / (1.0 + y));
}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 curSafe = lcRcasBad(inputColor.rgb) ? vec3(0.0) : max(inputColor.rgb, vec3(0.0));
  if (uSharpness <= 0.001) {
    outputColor = vec4(curSafe, inputColor.a);
    return;
  }
  vec3 rawSample = texture2D(inputBuffer, uv).rgb;
  vec3 rawE = lcRcasBad(rawSample) ? vec3(0.0) : max(rawSample, vec3(0.0));
  vec3 curE = curSafe;
  float rawY = dot(rawE, vec3(0.2126, 0.7152, 0.0722));
  if (rawY <= 1e-4) {
    outputColor = vec4(curSafe, inputColor.a);
    return;
  }
  // Fade sharpening where preceding clouds/bloom significantly altered this pixel vs inputBuffer
  float diff = length(curE - rawE) / max(0.25, length(curE) + length(rawE));
  float strength = uSharpness * (1.0 - smoothstep(0.08, 0.28, diff));
  if (strength <= 0.001) {
    outputColor = inputColor;
    return;
  }
  float lE = sqrt(rawY / (1.0 + rawY));
  float lN = lcRcasLuma(texture2D(inputBuffer, uv + vec2(0.0, -texelSize.y)).rgb);
  float lS = lcRcasLuma(texture2D(inputBuffer, uv + vec2(0.0,  texelSize.y)).rgb);
  float lW = lcRcasLuma(texture2D(inputBuffer, uv + vec2(-texelSize.x, 0.0)).rgb);
  float lR = lcRcasLuma(texture2D(inputBuffer, uv + vec2( texelSize.x, 0.0)).rgb);
  float mnL = min(lE, min(min(lN, lS), min(lW, lR)));
  float mxL = max(lE, max(max(lN, lS), max(lW, lR)));
  float amp = sqrt(clamp(min(mnL, 1.0 - mxL) / max(mxL, 1e-4), 0.0, 1.0));
  float w = amp * mix(0.0, -0.20, strength);
  float sharpL = clamp((lE + w * (lN + lS + lW + lR)) / (1.0 + 4.0 * w), 0.0, 0.995);
  float targetY = (sharpL * sharpL) / max(1.0 - sharpL * sharpL, 1e-4);
  float gain = clamp(targetY / rawY, 0.65, 1.50);
  outputColor = vec4(curE * gain, inputColor.a);
}
`,
      {
        uniforms: new Map<string, THREE.Uniform>([["uSharpness", new THREE.Uniform(sharpness)]]),
      }
    );
  }

  setSharpness(amount: number): void {
    (this.uniforms.get("uSharpness") as THREE.Uniform<number>).value = amount;
  }
}

/**
 * The upscale from the scene's resolution to the canvas's (Render resolution under 100 %, or the automatic quality's
 * resolution steps): AMD FidelityFX Super Resolution 1's EASU (edge-adaptive spatial upsampling, MIT licence; ported
 * from ffx_fsr1.h to GLSL, see CREDITS.md), then RCAS sharpening on its output. Where it runs, the terminal pass draws
 * its graded image into `source` at the scene's resolution (its FXAA anti-aliases first, as EASU wants), and this pass
 * fills the canvas from it: 12 taps round each canvas pixel, a Lanczos-like lobe stretched along the local edge
 * (sharper across, longer along it), clamped to the 2x2 texels nearest so it never rings. In place of the browser's
 * bilinear stretch of a smaller canvas. The RCAS reads the same neighbours as the terminal pass's (four bilinear taps
 * one scene texel out) round the upscaled pixel, in the same gamma-2 space as the EASU.
 */
const EASU_GLSL = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uTexel;
uniform float uSharpness;
uniform float uBilinear;
varying vec2 vUv;
vec3 lcFetch(vec2 base, vec2 o) { return sqrt(max(texture2D(tSource, (base + o + 0.5) * uTexel).rgb, vec3(0.0))); }
float lcLuma2(vec3 c) { return c.g + 0.5 * (c.r + c.b); }
void lcEasuSet(inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE) {
  float lenX = max(abs(lD - lC), abs(lC - lB));
  float dirX = lD - lB;
  dir.x += dirX * w;
  lenX = clamp(abs(dirX) / max(lenX, 1.0 / 32768.0), 0.0, 1.0);
  len += lenX * lenX * w;
  float lenY = max(abs(lE - lC), abs(lC - lA));
  float dirY = lE - lA;
  dir.y += dirY * w;
  lenY = clamp(abs(dirY) / max(lenY, 1.0 / 32768.0), 0.0, 1.0);
  len += lenY * lenY * w;
}
void lcEasuTap(inout vec3 aC, inout float aW, vec2 off, vec2 dir, vec2 len2, float lob, float clp, vec3 c) {
  vec2 v = vec2(dot(off, dir), dot(off, vec2(-dir.y, dir.x))) * len2;
  float d2 = min(dot(v, v), clp);
  float wB = 0.4 * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = 1.5625 * wB - 0.5625;
  float w = wB * wA;
  aC += c * w;
  aW += w;
}
void main() {
  // The scene texel at or before this canvas pixel's centre, and where between texel centres it lies
  vec2 pp = vUv / uTexel - 0.5;
  vec2 fp = floor(pp);
  pp -= fp;
  //    b c
  //  e f g h
  //  i j k l
  //    n o
  vec3 bC = lcFetch(fp, vec2(0.0, -1.0)); vec3 cC = lcFetch(fp, vec2(1.0, -1.0));
  vec3 eC = lcFetch(fp, vec2(-1.0, 0.0)); vec3 fC = lcFetch(fp, vec2(0.0, 0.0));
  vec3 gC = lcFetch(fp, vec2(1.0, 0.0)); vec3 hC = lcFetch(fp, vec2(2.0, 0.0));
  vec3 iC = lcFetch(fp, vec2(-1.0, 1.0)); vec3 jC = lcFetch(fp, vec2(0.0, 1.0));
  vec3 kC = lcFetch(fp, vec2(1.0, 1.0)); vec3 lC = lcFetch(fp, vec2(2.0, 1.0));
  vec3 nC = lcFetch(fp, vec2(0.0, 2.0)); vec3 oC = lcFetch(fp, vec2(1.0, 2.0));
  float bL = lcLuma2(bC), cL = lcLuma2(cC), eL = lcLuma2(eC), fL = lcLuma2(fC), gL = lcLuma2(gC), hL = lcLuma2(hC);
  float iL = lcLuma2(iC), jL = lcLuma2(jC), kL = lcLuma2(kC), lL = lcLuma2(lC), nL = lcLuma2(nC), oL = lcLuma2(oC);
  // The edge's direction and how much of an edge it is, bilinearly from the four nearest texels' gradients
  vec2 dir = vec2(0.0);
  float len = 0.0;
  lcEasuSet(dir, len, (1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);
  lcEasuSet(dir, len, pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);
  lcEasuSet(dir, len, (1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);
  lcEasuSet(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);
  float dirR = dot(dir, dir);
  bool zro = dirR < 1.0 / 32768.0;
  dir = zro ? vec2(1.0, 0.0) : dir * inversesqrt(dirR);
  len = len * 0.5;
  len *= len;
  float stretch = dot(dir, dir) / max(abs(dir.x), abs(dir.y));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lob = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len;
  float clp = 1.0 / lob;
  vec3 mn4 = min(min(fC, gC), min(jC, kC));
  vec3 mx4 = max(max(fC, gC), max(jC, kC));
  vec3 aC = vec3(0.0);
  float aW = 0.0;
  lcEasuTap(aC, aW, vec2(0.0, -1.0) - pp, dir, len2, lob, clp, bC);
  lcEasuTap(aC, aW, vec2(1.0, -1.0) - pp, dir, len2, lob, clp, cC);
  lcEasuTap(aC, aW, vec2(-1.0, 1.0) - pp, dir, len2, lob, clp, iC);
  lcEasuTap(aC, aW, vec2(0.0, 1.0) - pp, dir, len2, lob, clp, jC);
  lcEasuTap(aC, aW, vec2(0.0, 0.0) - pp, dir, len2, lob, clp, fC);
  lcEasuTap(aC, aW, vec2(-1.0, 0.0) - pp, dir, len2, lob, clp, eC);
  lcEasuTap(aC, aW, vec2(1.0, 1.0) - pp, dir, len2, lob, clp, kC);
  lcEasuTap(aC, aW, vec2(2.0, 1.0) - pp, dir, len2, lob, clp, lC);
  lcEasuTap(aC, aW, vec2(2.0, 0.0) - pp, dir, len2, lob, clp, hC);
  lcEasuTap(aC, aW, vec2(1.0, 0.0) - pp, dir, len2, lob, clp, gC);
  lcEasuTap(aC, aW, vec2(1.0, 2.0) - pp, dir, len2, lob, clp, oC);
  lcEasuTap(aC, aW, vec2(0.0, 2.0) - pp, dir, len2, lob, clp, nC);
  vec3 c = min(mx4, max(mn4, aC / max(aW, 1e-5)));
  // \`?easu=bilinear\`: the browser's stretch in its place (same-spot A/B)
  if (uBilinear > 0.5) c = sqrt(max(texture2D(tSource, vUv).rgb, vec3(0.0)));
  if (uSharpness > 0.001) {
    // RCAS on the upscaled pixel: its luma against the scene's four neighbours a texel out, a negative lobe limited
    // so it never clips (the terminal pass's RCAS, in gamma-2 space)
    float lE = lcLuma2(c) * 0.5;
    float lN = lcLuma2(sqrt(max(texture2D(tSource, vUv + vec2(0.0, -uTexel.y)).rgb, vec3(0.0)))) * 0.5;
    float lS = lcLuma2(sqrt(max(texture2D(tSource, vUv + vec2(0.0, uTexel.y)).rgb, vec3(0.0)))) * 0.5;
    float lW = lcLuma2(sqrt(max(texture2D(tSource, vUv + vec2(-uTexel.x, 0.0)).rgb, vec3(0.0)))) * 0.5;
    float lR = lcLuma2(sqrt(max(texture2D(tSource, vUv + vec2(uTexel.x, 0.0)).rgb, vec3(0.0)))) * 0.5;
    float mnL = min(lE, min(min(lN, lS), min(lW, lR)));
    float mxL = max(lE, max(max(lN, lS), max(lW, lR)));
    float amp = sqrt(clamp(min(mnL, 1.0 - mxL) / max(mxL, 1e-4), 0.0, 1.0));
    float w = amp * mix(0.0, -0.20, uSharpness);
    float sharpL = clamp((lE + w * (lN + lS + lW + lR)) / (1.0 + 4.0 * w), 0.0, 1.0);
    c *= clamp(sharpL / max(lE, 1e-4), 0.65, 1.5);
  }
  gl_FragColor = vec4(c * c, 1.0);
  #include <colorspace_fragment>
}
`;

/**
 * 1: the upscale pass samples bilinearly in place of EASU (`?easu=bilinear`, or `window.__lcEasuBilinear.value` under
 * `?profile`): the browser's stretch, for same-spot A/B pictures
 */
const EASU_BILINEAR = new THREE.Uniform(0);
if (typeof window !== "undefined") {
  const q = new URLSearchParams(window.location.search);
  EASU_BILINEAR.value = q.get("easu") === "bilinear" ? 1 : 0;
  if (q.has("profile")) (window as unknown as { __lcEasuBilinear?: unknown }).__lcEasuBilinear = EASU_BILINEAR;
}

/** The scale the loading warm-up draws one frame at (warmUpscale): any share under 1 builds the same programs */
const UPSCALE_WARM_SCALE = 0.85;

class UpscalePass extends Pass {
  /** The terminal pass's graded image, at the scene's resolution (sRGB 8-bit: the hardware decodes it to linear) */
  readonly source = new THREE.WebGLRenderTarget(1, 1, {
    depthBuffer: false,
    type: THREE.UnsignedByteType,
    colorSpace: THREE.SRGBColorSpace,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  private readonly material: THREE.ShaderMaterial;

  constructor() {
    super("UpscalePass");
    this.needsSwap = false;
    this.material = new THREE.ShaderMaterial({
      name: "LcEasuRcas",
      uniforms: {
        tSource: new THREE.Uniform(this.source.texture),
        uTexel: new THREE.Uniform(new THREE.Vector2(1, 1)),
        uSharpness: new THREE.Uniform(0),
        uBilinear: EASU_BILINEAR,
      },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }`,
      fragmentShader: EASU_GLSL,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.fullscreenMaterial = this.material;
  }

  setSharpness(amount: number): void {
    this.material.uniforms.uSharpness.value = amount;
  }

  override setSize(width: number, height: number): void {
    this.source.setSize(width, height);
    (this.material.uniforms.uTexel.value as THREE.Vector2).set(1 / width, 1 / height);
  }

  override render(renderer: THREE.WebGLRenderer, _inputBuffer: THREE.WebGLRenderTarget | null, outputBuffer: THREE.WebGLRenderTarget | null): void {
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  override dispose(): void {
    this.source.dispose();
    super.dispose();
  }
}

/**
 * The radial blur at speed (camera-feel.ts) at 100 %: the streak's length as a share of the way to the middle of the
 * picture, how far out it starts (0 middle, 1 corners) and its taps. Shared with the WebGPU chain (POST_LOOK)
 */
const RADIAL_BLUR = { maxUv: 0.14, inner: 0.3, taps: 10 } as const;
/** The speed vignette at 100 %: where the darkening starts (0 middle, 1 corners) and how dark the corners get */
const SPEED_VIGNETTE = { inner: 0.35, depth: 0.6 } as const;

/**
 * FXAA on the scene's linear HDR image, merged as the first effect into the terminal EffectPass where the scene buffer
 * has no MSAA (Low, touch screens): no pass, buffer or full-screen write of its own. postprocessing's FXAA expects a
 * display-referred image, so two things change: edges are found on a compressed luma (the RCAS one, sqrt(y/(1+y)),
 * close to how bright the tone mapping shows them) so dark edges under trees and in shadow are caught, and the final blend mixes
 * the two texels across the edge in a compressed space (x/(1+y), undone after) rather than one bilinear tap in linear
 * HDR, where a sky texel would outweigh a pole and the edge would stay stepped after tone mapping. A uniform turns it
 * on and off, so a change of quality never recompiles the pass.
 */
class HdrFxaaEffect extends FXAAEffect {
  constructor(on: boolean) {
    super();
    this.uniforms.set("uAaOn", new THREE.Uniform(on ? 1 : 0));
    this.uniforms.set("uRadialBlur", new THREE.Uniform(0));
    const src = this.getFragmentShader();
    const lumaCalls = src.split("luminance(").length - 1;
    if (lumaCalls === 0) console.warn("[fxaa] postprocessing's FXAA shader changed: luma not replaced");
    const helpers = /* glsl */ `
uniform float uAaOn;
uniform float uRadialBlur;
// The radial blur at speed (camera-feel.ts): taps from the pixel toward the middle of the picture, none in the middle
// and longest in the corners. Returns false where the streak is under a pixel (that pixel is anti-aliased as before)
bool lcRadialBlur(const in vec2 uv, out vec4 outColor) {
  vec2 d = uv - 0.5;
  float aspect = texelSize.y / texelSize.x;
  float r = length(d * vec2(aspect, 1.0)) / (0.5 * length(vec2(aspect, 1.0)));
  float len = uRadialBlur * ${RADIAL_BLUR.maxUv.toFixed(4)} * smoothstep(${RADIAL_BLUR.inner.toFixed(2)}, 1.0, r);
  if (len * length(d) / max(texelSize.x, texelSize.y) < 0.75) return false;
  // The taps start at a per-pixel offset (interleaved gradient noise), so a long streak reads as grain, not copies
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 acc = vec3(0.0);
  for (int i = 0; i < ${RADIAL_BLUR.taps}; i++) {
    acc += texture2D(inputBuffer, uv - d * (len * (float(i) + jitter) / ${RADIAL_BLUR.taps.toFixed(1)})).rgb;
  }
  outColor = vec4(acc / ${RADIAL_BLUR.taps.toFixed(1)}, 1.0);
  return true;
}
float lcAaY(const in vec3 c) { return max(dot(max(c, vec3(0.0)), vec3(0.2126, 0.7152, 0.0722)), 0.0); }
float lcAaLuma(const in vec3 c) { float y = lcAaY(c); return sqrt(y / (1.0 + y)); }
vec3 lcAaCompress(const in vec3 c) { vec3 x = max(c, vec3(0.0)); return x / (1.0 + lcAaY(x)); }
vec3 lcAaExpand(const in vec3 m) { return m / max(1.0 - lcAaY(m), 1e-3); }
`;
    this.setFragmentShader(
      helpers +
        patchShader(
          src.split("luminance(").join("lcAaLuma("),
          [
            [
              "return texture2D(inputBuffer,finalUv);",
              "vec2 lcStep=isHorizontal?vec2(0.0,stepLength):vec2(stepLength,0.0);" +
                "vec3 lcA=lcAaCompress(texture2D(inputBuffer,uv).rgb);" +
                "vec3 lcB=lcAaCompress(texture2D(inputBuffer,uv+lcStep).rgb);" +
                "return vec4(lcAaExpand(mix(lcA,lcB,finalOffset)),inputColor.a);",
            ],
            [
              "outputColor=fxaa(inputColor,uv);",
              // In cloudsPlainPass, CloudsEffect (EffectAttribute.DEPTH) sorts ahead of FXAA (attributes = 0), so
              // inputColor already carries volumetric clouds while inputBuffer holds the cloudless scene. Skip FXAA
              // (and preserve clouds through radial blur) wherever clouds altered this pixel vs inputBuffer.
              "if(uAaOn<0.5&&uRadialBlur<=0.0){outputColor=inputColor;return;}" +
                "vec3 lcRaw=max(texture2D(inputBuffer,uv).rgb,vec3(0.0));" +
                "vec3 lcCur=max(inputColor.rgb,vec3(0.0));" +
                "float lcDiff=length(lcCur-lcRaw)/max(0.25,length(lcCur)+length(lcRaw));" +
                "float lcCloudSkip=smoothstep(0.004,0.025,lcDiff);" +
                "if(uRadialBlur>0.0&&lcRadialBlur(uv,outputColor)){outputColor=vec4(mix(outputColor.rgb,inputColor.rgb,lcCloudSkip),inputColor.a);return;}" +
                "if(uAaOn<0.5||lcCloudSkip>=0.999){outputColor=inputColor;return;}" +
                "outputColor=mix(fxaa(inputColor,uv),inputColor,lcCloudSkip);",
            ],
          ],
          "hdr fxaa"
        )
    );
  }

  setOn(on: boolean): void {
    (this.uniforms.get("uAaOn") as THREE.Uniform<number>).value = on ? 1 : 0;
  }

  /** The radial blur at speed, 0..1 (0: none, the pass as before) */
  setRadialBlur(amount: number): void {
    (this.uniforms.get("uRadialBlur") as THREE.Uniform<number>).value = amount;
  }
}

/**
 * Contrast about mid-grey and saturation about luma, on the tone-mapped image; alpha forced opaque. Then the off-track
 * edge glow, when on: the HUD's colour fading in from 62 % of the way to the corners to 32 % at them, on an ellipse
 * the screen's shape. Drawn here, it costs a few instructions in a pass that runs anyway, where a full-screen page
 * layer over the canvas, animated every frame, gave the browser the whole screen to composite again each frame.
 */
class DisplayGradeEffect extends Effect {
  constructor(contrast: number, saturation: number, lut: { texture: THREE.Data3DTexture; mix: number }) {
    super(
      "DisplayGradeEffect",
      /* glsl */ `
uniform float uContrast;
uniform float uSaturation;
uniform float uEdgeGlow;
uniform vec3 uEdgeColor;
uniform highp sampler3D uGradeLut;
uniform float uGradeLutMix;
uniform float uSpeedVignette;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  // Reject non-finite HDR samples before gamma/grade (clamp(NaN) is undefined in GLSL and draws black blocks), by the
  // exponent bits (finite-guard.ts): isnan/isinf make ANGLE compile the whole merged pass without Metal's fast maths
  vec3 safeIn = any(equal(floatBitsToUint(inputColor.rgb) & 0x7f800000u, uvec3(0x7f800000u))) ? vec3(0.0) : clamp(inputColor.rgb, 0.0, 1.0);
  // Nothing to grade (GT7's own contrast and chroma, no weather/circuit look, no speed vignette, no edge glow): skip
  // the gamma round trip
  if (abs(uContrast) < 1e-4 && abs(uSaturation) < 1e-4 && uGradeLutMix <= 0.0 && uSpeedVignette <= 0.0 && uEdgeGlow <= 0.0) {
    outputColor = vec4(safeIn, 1.0);
    return;
  }
  // grade in a perceptual (gamma 2.2) space so the contrast pivots on mid-grey as seen, then back to linear
  vec3 c = pow(safeIn, vec3(1.0 / 2.2));
  c = (c - 0.5) * (1.0 + uContrast) + 0.5;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, 1.0 + uSaturation);
  if (uGradeLutMix > 0.0) {
    // the weather's and the circuit's look (grade-lut.ts): the LUT holds the change, scaled up, about 128/255
    vec3 at = clamp(c, 0.0, 1.0) * ${((GRADE_LUT_SIZE - 1) / GRADE_LUT_SIZE).toFixed(8)} + ${(0.5 / GRADE_LUT_SIZE).toFixed(8)};
    c += (texture(uGradeLut, at).rgb - ${GRADE_LUT_ZERO.toFixed(8)}) * (uGradeLutMix / ${GRADE_LUT_DELTA_SCALE.toFixed(1)});
  }
  if (uSpeedVignette > 0.0) {
    // the corners darken at speed (camera-feel.ts), on an ellipse the screen's shape
    float vr = length((uv - 0.5) * 2.0) * 0.70710678;
    c *= 1.0 - smoothstep(${SPEED_VIGNETTE.inner.toFixed(2)}, 1.0, vr) * ${SPEED_VIGNETTE.depth.toFixed(2)} * uSpeedVignette;
  }
  if (uEdgeGlow > 0.0) {
    // blended in the same display space the page's layer was composited in
    float r = length((uv - 0.5) * 2.0) * 0.70710678;
    c = mix(clamp(c, 0.0, 1.0), uEdgeColor, clamp((r - 0.62) / 0.38, 0.0, 1.0) * 0.32 * uEdgeGlow);
  }
  outputColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(2.2)), 1.0);
}
`,
      {
        uniforms: new Map<string, THREE.Uniform>([
          ["uContrast", new THREE.Uniform(contrast)],
          ["uSaturation", new THREE.Uniform(saturation)],
          ["uEdgeGlow", new THREE.Uniform(0)],
          ["uEdgeColor", new THREE.Uniform(new THREE.Vector3(1, 42 / 255, 60 / 255))],
          ["uGradeLut", new THREE.Uniform<THREE.Data3DTexture | null>(lut.texture)],
          ["uGradeLutMix", new THREE.Uniform(lut.mix)],
          ["uSpeedVignette", new THREE.Uniform(0)],
        ]),
      }
    );
  }

  /** 0 hides the edge glow; `color` is in display (sRGB) components */
  setEdgeGlow(level: number, color?: THREE.Vector3): void {
    (this.uniforms.get("uEdgeGlow") as THREE.Uniform<number>).value = level;
    if (color) (this.uniforms.get("uEdgeColor") as THREE.Uniform<THREE.Vector3>).value.copy(color);
  }

  setContrast(contrast: number): void {
    (this.uniforms.get("uContrast") as THREE.Uniform<number>).value = contrast;
  }

  /** The weather's and the circuit's look (grade-lut.ts); mix 0 skips it */
  setGradeLut(texture: THREE.Data3DTexture, mix: number): void {
    (this.uniforms.get("uGradeLut") as THREE.Uniform<THREE.Data3DTexture>).value = texture;
    (this.uniforms.get("uGradeLutMix") as THREE.Uniform<number>).value = mix;
  }

  /** The corners' darkening at speed, 0..1 (0: none) */
  setSpeedVignette(amount: number): void {
    (this.uniforms.get("uSpeedVignette") as THREE.Uniform<number>).value = amount;
  }
}

/** The page's breathing: 55 % to full and back over 1.8 s, eased at each end like CSS's ease-in-out */
const EDGE_GLOW_PERIOD_MS = 1800;
const edgeGlowLevel = (sinceMs: number): number => {
  const p = (sinceMs % EDGE_GLOW_PERIOD_MS) / EDGE_GLOW_PERIOD_MS;
  const u = p < 0.5 ? p * 2 : 2 - p * 2;
  return 0.55 + 0.45 * u * u * (3 - 2 * u);
};

/** A CSS hex colour (#rgb or #rrggbb) as display components 0..1, else null */
const hexColor = (css: string): THREE.Vector3 | null => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((d) => d + d).join("") : m[1];
  const n = parseInt(hex, 16);
  return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

type PostQuality = "low" | "medium" | "high";

/**
 * The scene buffer's MSAA samples for a preset (both renderers): 4x on High; none on Medium and Low (FXAA instead,
 * postAntiAlias), on touch screens (tile-based GPUs pay heavily to resolve a half-float MSAA buffer) or once the
 * step-down turned it off. Medium had 2x: the half-float MSAA buffer was the biggest single cost of a frame (High's 4x
 * 20.7 ms of 35.6 at 4K on an M4 Max, more than the sun's shadows), so Medium anti-aliases with FXAA as phones do
 * (measured 29 Nov 2026, _perf-measure/perf-preset-retune)
 */
const postSamples = (q: PostQuality, msaa: boolean, touch: boolean): number => (!msaa || touch || q !== "high" ? 0 : highSamples);

/** High's MSAA samples: 4, or 2 with the owner's `?lever-msaa2=on` on an Apple GPU (WebGL: drive-session.ts) */
let highSamples = 4;

/** High's MSAA sample count from now on (the next setQuality re-makes the buffers) */
export function setHighSamples(samples: 2 | 4): void {
  highSamples = samples;
}

/** `?aa=off|fxaa`: the post anti-aliasing forced either way, for measuring and comparing */
const postAaOverride = (): "off" | "fxaa" | null => {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("aa");
  return v === "off" || v === "fxaa" ? v : null;
};

/**
 * Whether the post chain anti-aliases (FXAA in the terminal pass): where the preset has no MSAA (Low, Medium, touch
 * screens), so those edges are no longer bare, always. Not where the step-down turned High's MSAA off: that rung saves
 * GPU time and says "anti-aliasing off"
 */
const postAntiAlias = (q: PostQuality, msaa: boolean, touch: boolean): boolean => {
  const forced = postAaOverride();
  if (forced) return forced !== "off";
  return touch || q !== "high" || (msaa && postSamples(q, msaa, touch) === 0);
};

/**
 * The display grade's values, the edge glow's helpers and the MSAA / anti-aliasing rules, for the WebGPU chain
 * (webgpu/post.ts): handed over by the session, so the WebGPU chunk imports nothing from this module at run time and
 * the two chains follow one set of rules
 */
export const POST_LOOK = {
  contrast: GRADE_CONTRAST,
  contrastNight: GRADE_CONTRAST_NIGHT,
  saturation: GRADE_SATURATION,
  edgeGlowLevel,
  hexColor,
  postSamples,
  postAntiAlias,
  /** The camera effects at speed (setSpeedFx) */
  radialBlur: RADIAL_BLUR,
  speedVignette: SPEED_VIGNETTE,
  /** The colour grade's LUT encoding (grade-lut.ts) and the LUT of no change bound until the session's arrives */
  gradeLut: { size: GRADE_LUT_SIZE, zero: GRADE_LUT_ZERO, deltaScale: GRADE_LUT_DELTA_SCALE, idle: idleGradeLut },
} as const;
export type PostLook = typeof POST_LOOK;

/** The physical sky's clouds and haze, as one chain draws them (setClouds) */
export interface PostFxSky {
  readonly clouds: CloudsEffect;
  readonly cloudsActive: boolean;
  readonly aerialPerspective?: AerialPerspectiveEffect;
  readonly aerialActive?: boolean;
}

/** A second view of the physical sky for another camera: its own clouds (they keep each camera's history) */
export interface PostFxSkyView extends PostFxSky {
  /** Brings this view's clouds level with the main view's (their drift), right before it draws */
  beforeRender(): void;
  dispose(): void;
}

/** One screen of a multi-screen frame: its camera, where it draws on the canvas, and its render resolution */
export interface PostFxView {
  camera: THREE.Camera;
  /** CSS px from the canvas' left and top (screen-layout.ts tripleRects) */
  rect: { x: number; y: number; w: number; h: number };
  /** Share of the canvas' resolution this view renders at (the side screens may render lower) */
  scale: number;
}

/**
 * One scene render and its post-processing to the screen: the composer and its passes. One draws the whole canvas;
 * with three screens each screen has its own, drawn into its part of the canvas. The clouds keep a history of the
 * camera they march for (temporal upscaling), so one composer can't serve three cameras in turn.
 */
interface Chain {
  camera: THREE.Camera;
  composer: EffectComposer;
  renderPass: RenderPass;
  /** Ambient occlusion right after the scene render (screen-ao.ts); its composites are in the terminal passes */
  ao: ScreenAoPass;
  /** The bloom in `bloomPass` (its threshold follows the sun's glare: setSunGlare) */
  bloom: BloomEffect;
  bloomPass: EffectPass;
  plainPass: EffectPass;
  cloudsPass: EffectPass | null;
  aerialPass: EffectPass | null;
  cloudsPlainPass: EffectPass | null;
  sky: PostFxSky | null;
  /** A side screen's own view of the sky (disposed with the chain) */
  ownSky: PostFxSkyView | null;
  /** Passes reading the scene buffer right after the RenderPass (addScenePass; the main chain only) */
  scenePasses: Pass[];
  rcas: RcasEffect[];
  grades: DisplayGradeEffect[];
  /** The FXAA of each terminal pass (on where the scene buffer has no MSAA) */
  aa: HdrFxaaEffect[];
  /** Device-pixel size set by hand (a screen of several), or null: the composer follows the canvas */
  sizePx: { w: number; h: number } | null;
  /** The EASU upscale to the canvas (the last pass), while the scene draws below it (setRenderScale) */
  upscale: UpscalePass;
}

/**
 * The composer's buffers and passes at `w` x `h` device px without touching the renderer's size: EffectComposer.setSize
 * resizes the renderer (and so the canvas) to whatever it is given, and a screen of three is a third of the canvas
 */
function sizeComposer(composer: EffectComposer, w: number, h: number): void {
  composer.inputBuffer.setSize(w, h);
  composer.outputBuffer.setSize(w, h);
  const depth = (composer as unknown as { depthRenderTarget?: THREE.WebGLRenderTarget | null }).depthRenderTarget;
  depth?.setSize(w, h);
  for (const pass of composer.passes) pass.setSize(w, h);
}

/**
 * The scene pass with the circuit's depth pre-pass (depth-prepass.ts) between its clear and its draw, while the scene
 * buffer is multisampled. Otherwise postprocessing's RenderPass.render as it is (this chain uses none of its selection,
 * override material or depth blit)
 */
function withDepthPrepass(renderPass: RenderPass, composer: EffectComposer, scene: THREE.Scene, prepass: DepthPrepass): void {
  const base = renderPass.render.bind(renderPass);
  renderPass.render = (renderer, inputBuffer, outputBuffer, deltaTime, stencilTest) => {
    const pass = renderPass as RenderPass & { selection: unknown; overrideMaterialManager: unknown };
    if (!prepass.enabled || composer.multisampling <= 0 || pass.selection !== null || pass.overrideMaterialManager !== null || renderPass.renderToScreen) {
      base(renderer, inputBuffer, outputBuffer, deltaTime, stencilTest);
      return;
    }
    const camera = (renderPass as unknown as { camera: THREE.Camera }).camera;
    const shadowMapAutoUpdate = renderer.shadowMap.autoUpdate;
    const background = scene.background;
    const clearPass = renderPass.getClearPass();
    if (renderPass.isShadowMapDisabled()) renderer.shadowMap.autoUpdate = false;
    if (renderPass.isBackgroundDisabled() || clearPass.overrideClearColor !== null) scene.background = null;
    if (clearPass.enabled) clearPass.render(renderer, inputBuffer, outputBuffer);
    renderer.setRenderTarget(inputBuffer);
    const autoMatrices = scene.matrixWorldAutoUpdate;
    try {
      // (its render brought the scene's matrices up to date: the scene's own render needn't walk them again)
      if (prepass.draw(renderer, scene, camera)) scene.matrixWorldAutoUpdate = false;
      renderer.render(scene, camera);
    } finally {
      scene.matrixWorldAutoUpdate = autoMatrices;
      scene.background = background;
      renderer.shadowMap.autoUpdate = shadowMapAutoUpdate;
    }
  };
}

export function createPostFx(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  opts?: { multisampling?: number; depthPrepass?: DepthPrepass | null }
): PostFx {
  const prepass = opts?.depthPrepass ?? null;
  // When the caller explicitly disables MSAA (phones, tablets, standalone VR, Xbox Edge), keep MSAA off across preset
  // switches too so switching to High never allocates a 4x MSAA HalfFloat renderbuffer in tight memory containers.
  const noMsaa = opts?.multisampling === 0;
  // Shared by every chain: the sharpening and edge glow follow the settings, the contrast the night
  let sharpnessNow = 0;
  let contrastNow = GRADE_CONTRAST;
  // The grade's LUT until the session hands its own over: no change, skipped
  let gradeLutNow: { texture: THREE.Data3DTexture; mix: number } = { texture: idleGradeLut(), mix: 0 };
  let edgeGlowColor: THREE.Vector3 | null = null;
  // The camera effects at speed (setSpeedFx): every chain's, and new chains start with them
  let speedVignetteNow = 0;
  let radialBlurNow = 0;
  // When the edge glow came on (null: off), and whether it holds still for reduced motion
  let edgeGlowSinceMs: number | null = null;
  let edgeGlowSteady = false;
  let quality: { samples: number; bloom: boolean; aa: boolean } = {
    samples: opts?.multisampling ?? 4,
    bloom: true,
    aa: POST_LOOK.postAntiAlias("high", (opts?.multisampling ?? 4) > 0, mobileClassGpu() || noMsaa),
  };
  /** The bloom's threshold (setSunGlare): BLOOM_THRESHOLD, higher facing a low sun */
  let bloomThresholdNow = BLOOM_THRESHOLD;
  /** Ambient occlusion (setAo): every chain's, and new chains start with it */
  let aoNow = { on: false, high: true, debug: aoDebug() };
  const depthReversed = () => renderer.state.buffers.depth.getReversed();
  /** The sky the main chain composites (setClouds), and how to give another camera its own */
  let skySource: (PostFxSky & { createView?: (camera: THREE.Camera) => PostFxSkyView }) | null = null;

  // One merged pass to the screen: bloom runs on linear HDR, then RCAS, then GT7 Color Volume tone mapping,
  // then DisplayGradeEffect (which forces opaque alpha, clamps non-finite pixels, and draws the off-track edge glow;
  // when grade contrast/saturation are 0 and the grade LUT, speed vignette and edge glow are off it bypasses the gamma
  // round-trip).
  // The RCAS & grade effects of each terminal pass: sharpness and edge glow are synced across all of them
  const toneMapAndGrade = (chain: Pick<Chain, "rcas" | "grades">) => {
    const rcas = new RcasEffect(sharpnessNow);
    chain.rcas.push(rcas);
    const grade = new DisplayGradeEffect(contrastNow, GRADE_SATURATION, gradeLutNow);
    if (speedVignetteNow > 0) grade.setSpeedVignette(speedVignetteNow);
    if (edgeGlowSinceMs !== null) {
      grade.setEdgeGlow(edgeGlowSteady ? 1 : edgeGlowLevel(performance.now() - edgeGlowSinceMs), edgeGlowColor ?? undefined);
    }
    chain.grades.push(grade);
    return [rcas, new Gt7ToneMappingEffect(renderer.toneMappingExposure), grade];
  };
  // The anti-aliasing that leads each terminal pass: it reads the scene buffer itself, so it has to come first
  const antiAlias = (chain: Pick<Chain, "aa">): Effect => {
    const fxaa = new HdrFxaaEffect(quality.aa && quality.samples === 0);
    if (radialBlurNow > 0) fxaa.setRadialBlur(radialBlurNow);
    chain.aa.push(fxaa);
    return fxaa;
  };

  // `outputBuffer` only ever receives fullscreen post passes (cloudsPass on High), never 3D geometry, so keeping its
  // samples at 0 avoids a duplicate MSAA HalfFloat allocation and a redundant second MSAA resolve blit per frame.
  const keepOutputNonMsaa = (composer: EffectComposer) => {
    if (composer.outputBuffer.samples !== 0) {
      composer.outputBuffer.samples = 0;
      composer.outputBuffer.dispose();
    }
  };

  /** The share of the canvas the scene draws at (setRenderScale): under 1, the chains end in their EASU pass */
  let scaleNow = 1;
  const drawSize = new THREE.Vector2();
  /** Whether a chain draws below the canvas and upscales (EASU) */
  const upscaled = () => scaleNow < 1;
  /**
   * The terminal passes draw to the screen, or into the upscale's source at the scene's resolution; the sharpening moves
   * to the upscale with them
   */
  const routeUpscale = (chain: Chain) => {
    const on = upscaled();
    for (const pass of [chain.bloomPass, chain.plainPass, chain.cloudsPlainPass]) if (pass) pass.renderToScreen = !on;
    chain.upscale.enabled = on;
    for (const rcas of chain.rcas) rcas.setSharpness(on ? 0 : sharpnessNow);
    chain.upscale.setSharpness(on ? sharpnessNow : 0);
  };
  /** A terminal pass draws into the upscale's source while the chain upscales */
  const intoUpscale = (pass: EffectPass, chain: Pick<Chain, "upscale">) => {
    const own = pass.render.bind(pass);
    pass.render = (r, input, output, dt, stencil) => own(r, input, upscaled() ? chain.upscale.source : output, dt, stencil);
  };
  /**
   * A chain's size again (after a pass joined it: EffectComposer.addPass sizes a new pass to the whole canvas; after the
   * scale changed): its own screen's, or the canvas's, times the scale
   */
  const resize = (chain: Chain) => {
    if (chain.sizePx) sizeComposer(chain.composer, chain.sizePx.w, chain.sizePx.h);
    else if (upscaled()) {
      renderer.getDrawingBufferSize(drawSize);
      sizeComposer(chain.composer, Math.max(1, Math.round(drawSize.x * scaleNow)), Math.max(1, Math.round(drawSize.y * scaleNow)));
    }
    routeUpscale(chain);
    // Points are sized in canvas pixels: drawn into a smaller scene they keep their size on screen
    if (chain === main) POINT_SCALE.value = scaleNow;
  };

  const buildChain = (cam: THREE.Camera, samples: number): Chain => {
    const composer = new EffectComposer(renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: samples,
    });
    keepOutputNonMsaa(composer);
    const renderPass = new RenderPass(scene, cam);
    renderPass.needsDepthBlit = false;
    if (prepass) withDepthPrepass(renderPass, composer, scene, prepass);
    const parts = { rcas: [] as RcasEffect[], grades: [] as DisplayGradeEffect[], aa: [] as HdrFxaaEffect[] };
    const ao = new ScreenAoPass(cam, depthReversed());
    ao.setMode(aoNow.on, aoNow.high, aoNow.debug);
    const bloom = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: bloomThresholdNow,
      luminanceSmoothing: 0.1,
      intensity: 0.4,
      radius: 0.7,
      levels: 5,
    });
    // A NaN or infinite pixel in the scene gives no bloom: the mip blur spread one into stepped black blocks
    // round the car (issues #161, #244)
    guardBloomInput(bloom);
    const bloomPass = new EffectPass(cam, antiAlias(parts), ao.createComposite(), bloom, ...toneMapAndGrade(parts));
    // Low and cloudless Medium have no bloom and no clouds: the same pass without either.
    const plainPass = new EffectPass(cam, antiAlias(parts), ao.createComposite(), ...toneMapAndGrade(parts));
    plainPass.enabled = false;
    // Terminal passes end the chain and one runs at a time, so each draws to the screen itself. Set before they are
    // added, this also stops the composer moving the screen output to whichever pass is last
    bloomPass.renderToScreen = true;
    plainPass.renderToScreen = true;
    const upscale = new UpscalePass();
    upscale.renderToScreen = true;
    upscale.enabled = false;
    intoUpscale(bloomPass, { upscale });
    intoUpscale(plainPass, { upscale });
    composer.addPass(renderPass);
    composer.addPass(ao);
    composer.addPass(bloomPass);
    composer.addPass(plainPass);
    composer.addPass(upscale);
    return {
      camera: cam,
      composer,
      renderPass,
      ao,
      bloom,
      bloomPass,
      plainPass,
      cloudsPass: null,
      aerialPass: null,
      cloudsPlainPass: null,
      sky: null,
      ownSky: null,
      scenePasses: [],
      ...parts,
      sizePx: null,
      upscale,
    };
  };

  // Volumetric clouds (physical sky only, added by setClouds):
  // - On High (with bloom): `cloudsPass` composites clouds into the non-MSAA `outputBuffer` before `bloomPass`, so
  //   bright cloud edges bloom too.
  // - On Medium / non-bloom: `cloudsPlainPass` merges clouds + RCAS + GT7 tone mapping + display grade into ONE fullscreen pass straight
  //   to screen, eliminating the intermediate HalfFloat write+read round-trip (and when MSAA is off, reading
  //   `inputBuffer.depthTexture` directly with zero depth-copy blits).
  const addClouds = (chain: Chain, next: PostFxSky) => {
    if (chain.cloudsPass) return;
    chain.sky = next;
    const cam = chain.camera;
    const includeAerial = Boolean(next.aerialPerspective && !mobileClassGpu());
    // On High desktop, merge AerialPerspectiveEffect (transmittance + inscatter + drifting cloud ground shadows)
    // directly into the pre-bloom clouds pass with zero extra FBO or fullscreen draw; keep a cloudless fallback pass.
    const cloudsPass = includeAerial ? new EffectPass(cam, next.aerialPerspective!, next.clouds) : new EffectPass(cam, next.clouds);
    // EffectPass gives its camera to its own material only; the clouds/aerial effects read mainCamera directly
    cloudsPass.mainCamera = cam;
    cloudsPass.enabled = false;
    chain.cloudsPass = cloudsPass;
    if (includeAerial) {
      chain.aerialPass = new EffectPass(cam, next.aerialPerspective!);
      chain.aerialPass.mainCamera = cam;
      chain.aerialPass.enabled = false;
    }
    const cloudsPlainPass = new EffectPass(cam, antiAlias(chain), chain.ao.createComposite(), next.clouds, ...toneMapAndGrade(chain));
    cloudsPlainPass.mainCamera = cam;
    cloudsPlainPass.renderToScreen = true;
    cloudsPlainPass.enabled = false;
    intoUpscale(cloudsPlainPass, chain);
    chain.cloudsPlainPass = cloudsPlainPass;
    // After the scene render, its ambient occlusion and the passes reading the scene buffer
    const afterScene = 2 + chain.scenePasses.length;
    chain.composer.addPass(cloudsPass, afterScene);
    if (chain.aerialPass) chain.composer.addPass(chain.aerialPass, afterScene + 1);
    // Ahead of the upscale, which stays last
    chain.composer.addPass(cloudsPlainPass, chain.composer.passes.indexOf(chain.upscale));
    resize(chain);
    syncPassRouting(chain);
  };

  const syncPassRouting = (chain: Chain) => {
    const { sky, cloudsPass, aerialPass, cloudsPlainPass, bloomPass, plainPass, renderPass, composer } = chain;
    const cloudsOn = Boolean(sky?.cloudsActive && cloudsPass && cloudsPlainPass);
    const bloomOn = bloomPass.enabled;
    const aerialOnlyOn = Boolean(bloomOn && !cloudsOn && sky?.aerialActive && aerialPass);
    if (cloudsPass) cloudsPass.enabled = cloudsOn && bloomOn;
    if (aerialPass) aerialPass.enabled = aerialOnlyOn;
    if (cloudsPlainPass) cloudsPlainPass.enabled = cloudsOn && !bloomOn;
    plainPass.enabled = !bloomOn && !cloudsOn;
    if (!cloudsOn && !aerialOnlyOn) {
      renderPass.needsDepthBlit = false;
      return;
    }
    // The clouds and the aerial perspective read the scene buffer's own depth texture, as the ambient occlusion does:
    // three resolves it right after the scene render (MSAA or not) and again after a pass that draws into the buffer
    // (the windscreen water), and nothing else writes it before the terminal pass. The composer's copy of it was a
    // full-screen depth blit every frame on High (two in cockpit rain) that gave the clouds the same values
    const depth = composer.inputBuffer.depthTexture;
    if (depth) {
      for (const pass of [cloudsPlainPass, cloudsPass, aerialPass]) if (pass && pass.getDepthTexture() !== depth) pass.setDepthTexture(depth);
      renderPass.needsDepthBlit = false;
    } else {
      const stable = (composer as unknown as { stableDepthTexture?: THREE.DepthTexture | null }).stableDepthTexture ?? null;
      for (const pass of [cloudsPlainPass, cloudsPass, aerialPass]) if (pass && stable && pass.getDepthTexture() !== stable) pass.setDepthTexture(stable);
      renderPass.needsDepthBlit = true;
    }
  };

  const applyQuality = (chain: Chain) => {
    // Tile-based mobile GPUs suffer heavy DRAM bandwidth penalties resolving HalfFloat MSAA buffers, so touch stays 0×
    chain.composer.multisampling = quality.samples;
    keepOutputNonMsaa(chain.composer);
    chain.bloomPass.enabled = quality.bloom;
    const aaOn = quality.aa && quality.samples === 0;
    for (const fxaa of chain.aa) fxaa.setOn(aaOn);
    syncPassRouting(chain);
  };

  const disposeChain = (chain: Chain) => {
    // EffectPass.dispose() also disposes the bloom, tone-mapping and grade effects, and the clouds (which the
    // PhysicalSky disposes again: three's dispose calls are idempotent)
    chain.composer.removeAllPasses();
    chain.renderPass.dispose();
    chain.ao.dispose();
    chain.cloudsPass?.dispose();
    chain.aerialPass?.dispose();
    chain.cloudsPlainPass?.dispose();
    chain.bloomPass.dispose();
    chain.plainPass.dispose();
    chain.upscale.dispose();
    chain.ownSky?.dispose();
    chain.composer.dispose();
  };

  const main = buildChain(camera, quality.samples);
  /** The camera the main chain draws with on one screen (setCamera); the centre screen's camera replaces it on three */
  let baseCamera = camera;
  /** The other screens' chains (left, right) while there are three, else none */
  let sides: Chain[] = [];
  /** Where each screen draws (left, centre, right) while there are three */
  let views: PostFxView[] | null = null;
  const chains = () => (sides.length > 0 ? [main, ...sides] : [main]);

  const sizeChainToView = (chain: Chain, view: PostFxView) => {
    const pr = renderer.getPixelRatio();
    const w = Math.max(1, Math.round(view.rect.w * pr * view.scale * scaleNow));
    const h = Math.max(1, Math.round(view.rect.h * pr * view.scale * scaleNow));
    chain.sizePx = { w, h };
    resize(chain);
  };

  const fullViewport = new THREE.Vector4();
  const fullScissor = new THREE.Vector4();

  const setRenderScale = (scale: number): void => {
    const next = Number.isFinite(scale) ? Math.min(1, Math.max(0.25, scale)) : 1;
    if (Math.abs(next - scaleNow) < 1e-4) return;
    scaleNow = next;
    if (views) {
      sizeChainToView(main, views[1]);
      sides.forEach((chain, i) => sizeChainToView(chain, views![i === 0 ? 0 : 2]));
      return;
    }
    // The whole canvas again first (from a smaller scene), then the scene's share of it
    const size = renderer.getSize(drawSize);
    main.composer.setSize(size.x, size.y);
    resize(main);
  };

  return {
    get composer() {
      return main.composer;
    },
    upscaler: "spatial" as const,

    warmUpscale(draw: () => void): void {
      // Three screens size their own chains; a scene already below the canvas compiled all this with its first frame
      if (views || upscaled()) return;
      // The first step from 100 % held one frame ~165 ms: the composer's buffers at another size, the terminal pass's
      // program drawing into the upscale's source and the EASU pass's own
      setRenderScale(UPSCALE_WARM_SCALE);
      try {
        draw();
      } finally {
        setRenderScale(1);
      }
    },

    setRenderScale,

    render(dtSeconds: number): void {
      const glowLevel = edgeGlowSinceMs === null ? 0 : edgeGlowSteady ? 1 : edgeGlowLevel(performance.now() - edgeGlowSinceMs);
      if (!views) {
        syncPassRouting(main);
        if (edgeGlowSinceMs !== null) for (const grade of main.grades) grade.setEdgeGlow(glowLevel);
        main.composer.render(dtSeconds);
        return;
      }
      // Each screen draws its own chain into its part of the canvas: a render target's viewport is its own, so only
      // the last pass (to the screen) is placed by the renderer's viewport and scissor
      renderer.getViewport(fullViewport);
      renderer.getScissor(fullScissor);
      const scissorWas = renderer.getScissorTest();
      const height = renderer.domElement.clientHeight || views[1].rect.h;
      // The main chain (centre screen) first: the side screens' clouds catch up with its drift and draw with no time
      // step of their own
      const order: Array<[Chain, PostFxView]> = [
        [main, views[1]],
        ...(sides[0] ? ([[sides[0], views[0]]] as Array<[Chain, PostFxView]>) : []),
        ...(sides[1] ? ([[sides[1], views[2]]] as Array<[Chain, PostFxView]>) : []),
      ];
      for (const [chain, view] of order) {
        const { x, y, w, h } = view.rect;
        // three's viewport is from the bottom left, and floors each value times the pixel ratio: a quarter pixel in
        // keeps neighbouring screens on the same device-pixel seam
        const pr = renderer.getPixelRatio();
        const bottom = height - y - h;
        const vx = (Math.round(x * pr) + 0.25) / pr;
        const vy = (Math.round(bottom * pr) + 0.25) / pr;
        const vw = (Math.round(w * pr) + 0.25) / pr;
        const vh = (Math.round(h * pr) + 0.25) / pr;
        renderer.setViewport(vx, vy, vw, vh);
        renderer.setScissor(vx, vy, vw, vh);
        renderer.setScissorTest(true);
        if (chain !== main) chain.ownSky?.beforeRender();
        syncPassRouting(chain);
        if (edgeGlowSinceMs !== null) for (const grade of chain.grades) grade.setEdgeGlow(glowLevel);
        chain.composer.render(chain === main ? dtSeconds : 0);
      }
      renderer.setViewport(fullViewport);
      renderer.setScissor(fullScissor);
      renderer.setScissorTest(scissorWas);
    },

    setSize(width: number, height: number): void {
      if (!views) {
        main.sizePx = null;
        main.composer.setSize(width, height);
        resize(main);
        return;
      }
      // The canvas stays whole; each screen's chain is sized to its own part (the caller passes the new views)
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== width || size.y !== height) renderer.setSize(width, height);
      sizeChainToView(main, views[1]);
      sides.forEach((chain, i) => sizeChainToView(chain, views![i === 0 ? 0 : 2]));
    },

    setViews(next: [PostFxView, PostFxView, PostFxView] | null): void {
      if (!next) {
        if (!views) return;
        for (const chain of sides) disposeChain(chain);
        sides = [];
        views = null;
        main.sizePx = null;
        setChainCamera(main, baseCamera);
        const size = renderer.getSize(new THREE.Vector2());
        main.composer.setSize(size.x, size.y);
        resize(main);
        return;
      }
      views = next;
      // The centre screen draws with its own camera through the main chain (the water on the glass is there)
      setChainCamera(main, next[1].camera);
      for (const [i, viewIndex] of [[0, 0], [1, 2]] as const) {
        let chain = sides[i];
        if (!chain) {
          chain = buildChain(next[viewIndex].camera, quality.samples);
          sides[i] = chain;
          applyQuality(chain);
          if (skySource?.createView) {
            chain.ownSky = skySource.createView(chain.camera);
            addClouds(chain, chain.ownSky);
          }
        } else if (chain.camera !== next[viewIndex].camera) {
          setChainCamera(chain, next[viewIndex].camera);
        }
        sizeChainToView(chain, next[viewIndex]);
      }
      sizeChainToView(main, next[1]);
    },

    setCamera(next: THREE.Camera): void {
      baseCamera = next;
      if (!views) setChainCamera(main, next);
    },

    setQuality(q: "low" | "medium" | "high", msaa = true, bloom = q === "high" && msaa): void {
      const touch = mobileClassGpu() || noMsaa;
      quality = { samples: POST_LOOK.postSamples(q, msaa, touch), bloom: bloom && q === "high", aa: POST_LOOK.postAntiAlias(q, msaa, touch) };
      for (const chain of chains()) {
        applyQuality(chain);
        // A new sample count re-made the buffers at the composer's own idea of the size
        resize(chain);
      }
    },

    setAo(on: boolean, high: boolean): void {
      aoNow = { ...aoNow, on, high };
      for (const chain of chains()) chain.ao.setMode(on, high, aoNow.debug);
    },

    setClouds(next): void {
      // WebGPU's sky goes into its own chain (webgpu/post.ts)
      if ("isNodePhysicalSky" in next || main.cloudsPass) return;
      skySource = next;
      addClouds(main, next);
      // Side screens already up get their own view of the sky
      for (const chain of sides) {
        if (chain.cloudsPass || !next.createView) continue;
        chain.ownSky = next.createView(chain.camera);
        addClouds(chain, chain.ownSky);
      }
    },

    addScenePass(pass): void {
      if (main.scenePasses.includes(pass)) return;
      main.composer.addPass(pass, 2 + main.scenePasses.length);
      main.scenePasses.push(pass);
      resize(main);
    },

    setSharpness(amount: number): void {
      sharpnessNow = THREE.MathUtils.clamp(amount, 0, 1);
      for (const chain of chains()) routeUpscale(chain);
    },

    setEdgeGlow(color: string | null): void {
      if (color === null) {
        if (edgeGlowSinceMs === null) return;
        edgeGlowSinceMs = null;
        edgeGlowColor = null;
        for (const chain of chains()) for (const grade of chain.grades) grade.setEdgeGlow(0);
        return;
      }
      const rgb = hexColor(color);
      if (rgb) edgeGlowColor = rgb;
      for (const chain of chains()) for (const grade of chain.grades) grade.setEdgeGlow(1, rgb ?? undefined);
      edgeGlowSinceMs = performance.now();
      edgeGlowSteady = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    },

    setGradeLut(texture: THREE.Data3DTexture, mix: number): void {
      if (texture === gradeLutNow.texture && mix === gradeLutNow.mix) return;
      gradeLutNow = { texture, mix };
      for (const chain of chains()) for (const grade of chain.grades) grade.setGradeLut(texture, mix);
    },

    setSpeedFx(vignette: number, radialBlur: number): void {
      const v = Number.isFinite(vignette) ? THREE.MathUtils.clamp(vignette, 0, 1) : 0;
      const b = Number.isFinite(radialBlur) ? THREE.MathUtils.clamp(radialBlur, 0, 1) : 0;
      if (v !== speedVignetteNow) {
        speedVignetteNow = v;
        for (const chain of chains()) for (const grade of chain.grades) grade.setSpeedVignette(v);
      }
      if (b !== radialBlurNow) {
        radialBlurNow = b;
        for (const chain of chains()) for (const fxaa of chain.aa) fxaa.setRadialBlur(b);
      }
    },

    setNightShare(share: number): void {
      const k = THREE.MathUtils.clamp(share, 0, 1);
      const next = THREE.MathUtils.lerp(GRADE_CONTRAST, GRADE_CONTRAST_NIGHT, k);
      if (Math.abs(next - contrastNow) < 1e-4) return;
      contrastNow = next;
      for (const chain of chains()) for (const grade of chain.grades) grade.setContrast(contrastNow);
    },

    setSunGlare(glare: number): void {
      const next = sunGlareBloomThreshold(BLOOM_THRESHOLD, glare);
      if (Math.abs(next - bloomThresholdNow) < 0.002) return;
      bloomThresholdNow = next;
      for (const chain of chains()) chain.bloom.luminanceMaterial.threshold = next;
    },

    dispose(): void {
      for (const chain of chains()) disposeChain(chain);
      sides = [];
      views = null;
    },
  };

  function setChainCamera(chain: Chain, next: THREE.Camera): void {
    chain.camera = next;
    chain.renderPass.mainCamera = next;
    chain.ao.setViewCamera(next);
    if (chain.cloudsPass) chain.cloudsPass.mainCamera = next;
    if (chain.aerialPass) chain.aerialPass.mainCamera = next;
    if (chain.cloudsPlainPass) chain.cloudsPlainPass.mainCamera = next;
    chain.bloomPass.mainCamera = next;
    chain.plainPass.mainCamera = next;
  }
}

// ---------------------------------------------------------------------------
// Car rear rain light
// ---------------------------------------------------------------------------

// Original material -> its emissive clone, so repeated calls share one clone per original.
const rearRainCloneOf = new WeakMap<THREE.Material, THREE.Material>();
// Clones created here; used so a second call does not clone a clone.
const rearRainClones = new WeakSet<THREE.Material>();

/**
 * Clones every material named EXT_clearled_security under carRoot (once per
 * original) and makes it an emissive red light. Returns the clones so the sim
 * can flash them.
 */
export function applyRearRainLight(carRoot: THREE.Object3D): THREE.Material[] {
  const out = new Set<THREE.Material>();

  const resolve = (material: THREE.Material): THREE.Material => {
    if (rearRainClones.has(material)) {
      out.add(material);
      return material;
    }
    if (material.name !== REAR_RAIN_MATERIAL_NAME) return material;

    let clone = rearRainCloneOf.get(material);
    if (!clone) {
      clone = material.clone();
      if (clone instanceof THREE.MeshStandardMaterial) {
        clone.color.set(REAR_RAIN_BASE_COLOR);
        clone.emissive.set(REAR_RAIN_EMISSIVE);
        clone.emissiveIntensity = REAR_RAIN_EMISSIVE_INTENSITY;
      }
      clone.toneMapped = true;
      rearRainCloneOf.set(material, clone);
      rearRainClones.add(clone);
    }
    out.add(clone);
    return clone;
  };

  carRoot.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(resolve);
    } else {
      mesh.material = resolve(mesh.material);
    }
  });

  return Array.from(out);
}
