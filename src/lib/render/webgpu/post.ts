import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  Loop,
  exp,
  exp2,
  abs,
  cross,
  diffuseColor,
  dFdx,
  dFdy,
  fract,
  floor,
  getNormalFromDepth,
  getViewPosition,
  isBackgroundDepth,
  projectionDepth,
  reference,
  instancedArray,
  normalize,
  sample,
  step,
  log2,
  texture,
  texture3D,
  clamp,
  convertToTexture,
  dot,
  float,
  length,
  max,
  min,
  mix,
  mrt,
  output,
  pass,
  passTexture,
  pow,
  screenSize,
  smoothstep,
  sqrt,
  sRGBTransferOETF,
  textureSize,
  toneMappingExposure,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  velocity,
} from "three/tsl";
import { bloom, type default as BloomNode } from "three/examples/jsm/tsl/display/BloomNode.js";
import { fxaa } from "three/examples/jsm/tsl/display/FXAANode.js";
import { oitPass } from "three/examples/jsm/tsl/display/OITPassNode.js";
import { LcDrawingPipeline } from "./drawing-pipeline";
import { markPlainOpaque } from "./static-bundles";
import { traa, type default as TRAANode } from "three/examples/jsm/tsl/display/TRAANode.js";
import type TAAUNode from "three/examples/jsm/tsl/display/TAAUNode.js";
import { racingTaau } from "./taau";
import { POINT_SCALE } from "../point-scale";
import { lensflare, type default as LensflareNode } from "three/examples/jsm/tsl/display/LensflareNode.js";
import { gaussianBlur, type default as GaussianBlurNode } from "three/examples/jsm/tsl/display/GaussianBlurNode.js";
import { ssr, type default as SSRNode } from "three/examples/jsm/tsl/display/SSRNode.js";
import { dof, type default as DepthOfFieldNode } from "three/examples/jsm/tsl/display/DepthOfFieldNode.js";
import { ao as gtao, type default as GTAONode } from "three/examples/jsm/tsl/display/GTAONode.js";
import SSGINode from "three/examples/jsm/tsl/display/SSGINode.js";
import { AO, aoDebug } from "../lighting-look";
import type { EffectComposer, Pass } from "postprocessing";
// Types only: the values come in through `opts.look`, so this chunk shares no module with the WebGL bundle at run time
import type { NodePhysicalSky, PostAtmosphere, PostCameraFx, PostFx, PostFxView, PostLook, PostVolumeLights } from "../golden-hour-environment";
import { finiteRgb } from "./sky";
import { compileRunning, setTargetMrt } from "../compile-queue";
import { SHEEN_ON, WET_MRT, octDecode } from "./wet-mrt";
import { hash, valueNoise } from "./world-noise";
import { setGhostRim } from "./ghost-rim";
import { setOcclusionDither } from "./occlusion-dither";
import { createAtmosphere } from "./atmosphere";
import { StageSwitch, gateUpdates, sampleAt } from "./stage-switch";
import { LIGHTNING } from "../lightning-schedule";
import { MIP_BIAS_TAA, mipBias } from "./mip-bias";
import { GT7_SDR_CORRECTION_FACTOR, GT7_SDR_DEFAULTS, gt7ShaderConstants } from "../gt7-curve";
import { gt7ToneMapping } from "./gt7-tone-mapping-node";
import { sunGlareBloomThreshold } from "../sun-glare";

/*
 * The post-processing chain on WebGPU: the WebGL chain (golden-hour-environment.ts createPostFx) rebuilt as one three
 * RenderPipeline per screen, feature for feature:
 *   scene pass (half float, 4x MSAA on High, none on Medium, Low and touch screens: FXAA there)
 *   -> [the physical sky's clouds and haze on every screen, setClouds] -> [an HDR stage, setHdrStage]
 *   -> bloom on High (three's BloomNode, its input guarded against non-finite pixels)
 *   -> RCAS sharpening (reading the pre-bloom image, as on WebGL) -> GT7 tone mapping at the renderer's exposure
 *      (gt7-tone-mapping-node.ts: the same operator and numbers as WebGL's Gt7ToneMappingEffect)
 *   -> the display grade (contrast and saturation in display space, the off-track edge glow) -> sRGB
 *   -> FXAA where the scene has no MSAA (Low, touch screens; the rules are WebGL's, `look.postAntiAlias`): three's
 *      FXAA wants the display image, so the graded image goes through a texture of its own first
 * three's own output transform is off: the tone mapping has to come after bloom and before the grade, as on WebGL.
 *
 * Ultra (setUltra; one screen only, the three-screen chains keep High's): TRAA (three's TRAANode) in place of MSAA.
 * The scene pass draws a velocity target beside its colour (MRT), the camera is jittered sub-pixel each frame, and the
 * resolve runs on the HDR image after the clouds and haze, before bloom. A camera cut (a jump the car can't make in a
 * frame) starts the history again. Measured at 4K on an M4 Max: about MSAA 4x's cost, with fences and thin edges
 * resolved where MSAA leaves broken dots. GTAO was tried on top (half resolution, 12 samples, filtered by the TRAA)
 * and left out for now: a barely visible darkening of creases, and its cost unclear (the machine was loaded; the GPU
 * timer read far over the frame time with it).
 *
 * The resolve is three's TAAUNode (taau.ts: its history kept on surfaces moving with the camera), at Native too (the
 * canvas's share, its reconstruction then a plain 1:1 TAA): Native and the upscaling modes are one graph, so a switch
 * between them resizes passes and never rebuilds (a rebuild held one frame ~1.1 s). `?resolve=traa` draws Native with
 * three's TRAANode as before (A/B; a switch to or from Native rebuilds then).
 *
 * Ultra's upscaling (setRenderScale under 1, while the TRAA would run): the scene pass and everything before the
 * resolve (the occlusion, the wet reflections, the splashes, the sky's clouds and haze, the
 * mist and the light in the air) draw at that share of the canvas, each at its own share of it (the half-resolution
 * ones at half of that); the resolve reconstructs the canvas's resolution from the jittered frames (a 9-tap
 * Blackman-Harris filter over the low-resolution samples, reprojected history), and the bloom, lens, depth of field,
 * motion blur, sharpening and grade run at the canvas's. Between two upscaled shares the passes are resized in place
 * (no rebuild: a step down by the automatic quality costs no compile).
 *
 * Ultra's wet reflections (setUltra `ssr`, while setReflective says something on screen mirrors): the wet road and the
 * circuit's water write their normal, mirror share and roughness into an output of the scene pass (wet-mrt.ts); three's
 * SSRNode traces from those pixels only (half resolution, one mirror ray, blurred by roughness), and the hits replace
 * the reflection the material drew (the probe's or the sky's) by the mirror's share. A miss keeps what the material
 * drew. Composited on the scene's image before the clouds, the haze and the TRAA resolve.
 *
 * Ultra's camera effects (each its own rung): contact shadows and a sunlit volumetric mist in one stage after the sky's
 * clouds and haze, before the TRAA resolve (its jitter smooths their steps); after the resolve, depth of field in
 * replays (three's DepthOfFieldNode, focused on the followed car), then motion blur from the TRAA's velocity (outside
 * the onboard views) and a faint lens fringe read from the same texture; the vignette in the grade.
 */

type N = THREE.Node<"vec4">;
type Tex = THREE.TextureNode;

const LUMA = vec3(0.2126, 0.7152, 0.0722);

/**
 * postprocessing's mipmap bloom (threshold 1.1, smoothing 0.1, intensity 0.4, radius 0.7) as BloomNode values: fitted
 * to the WebGL glow's falloff round small red, white and very bright emitters (within a few 8-bit levels out to 80 px
 * at 1080p). BloomNode's radius weights its wider mips, unlike postprocessing's, hence 0 here.
 *
 * `inputCap`: the luminance a pixel brings into the bloom at most. The sun's disk (up to ~360 in the scene, the same
 * on both renderers) spread far wider through BloomNode's mips than through WebGL's: into a low sun the glow and the
 * lens dirt it lights covered the car's halo, wheels and wings in white (the car region's mean 85 on Ultra, 52 on
 * High). Capped at 12 they come to High's, the blown share at or under it. The small lights keep their glow: the rear
 * rain light (~2) and the lit ground under the lamps (5-6) are under the cap, and the brightest points at night (the
 * crowd's camera flashes, ~38) glowed within a level of uncapped round the grandstand lamps.
 *
 * `threshold` rises facing a low sun (setSunGlare, sun-glare.ts).
 */
const BLOOM = { strength: 0.13, radius: 0, threshold: 1.1, smoothWidth: 0.1, inputCap: 12 } as const;

/**
 * A stage on the scene's HDR image before bloom and tone mapping: scene colour and depth in, an image out (the
 * volumetric clouds and the aerial perspective go here once ported). Called once per screen, with its camera, and
 * whether it is the main screen (the centre of three).
 */
export type HdrStage = (color: Tex, depth: Tex, camera: THREE.Camera, main?: boolean) => N;

export interface WebGPUPostFx extends PostFx {
  /** Puts a stage before bloom and tone mapping on every screen (null removes it); rebuilds the chains' graphs */
  setHdrStage(stage: HdrStage | null): void;
  /** Ultra's extras (TRAA in place of MSAA); off is High's chain */
  setUltra(extras: UltraPost): void;
  /**
   * Something on screen mirrors the world (a wet road, the circuit's water): Ultra traces its reflections. Turning it
   * on rebuilds the chain (the scene pass gains an output); off leaves the chain as it is, the trace skipping dry pixels
   */
  setReflective(on: boolean): void;
  /**
   * The rain on the ground (Ultra's splashes): its intensity (0..1) and the sky's light on it (0 night .. about 1 an
   * open midday). The first rain rebuilds the chain once; a dry spell keeps it, drawing nothing
   */
  setRain(intensity: number, light: number): void;
  /** Whether the main chain's scene pass is multisampled now (cut-outs use alpha to coverage then) */
  readonly multisampled: boolean;
  /**
   * Who upscales a scene drawn below the canvas: the TRAA resolve, as TAAU (setRenderScale), while one picture fills
   * the canvas; on three screens (no TRAA) nobody, and the canvas itself is drawn smaller again
   */
  readonly upscaler: "temporal" | null;
  /** The share of the canvas (per axis) the scene draws at while the TRAA resolve runs; 1: Native (TRAA) */
  setRenderScale(scale: number): void;
  /** Starts the TRAA history again (a teleport, a reset): the next frame shows no trail from the last */
  resetHistory(): void;
  /** What the camera is doing (each frame): motion blur, replay depth of field */
  setCameraFx(view: PostCameraFx): void;
  /** The air (sun, sky light, mist) for Ultra's fog and contact shadows */
  setAtmosphere(air: PostAtmosphere): void;
  /** Each drawn frame: the lamps and beams Ultra's volumetric scattering traces; the first lit one builds its stage */
  setVolumeLights(lights: PostVolumeLights): void;
  /** A lightning flash on the open sky (Ultra's `lightning`) */
  setLightningFlash(level: number, toward: THREE.Vector3 | null): void;
  /** The loading warm-up's frame, drawn by `draw`: every stage built draws once (its pipelines made behind the loading screen) */
  warmStages(draw: () => void): void;
  /**
   * Ultra's OIT pass, while it draws: the target its see-through surfaces are drawn into and that pass's outputs, for a
   * precompile of something new (a car switched to); null without one
   */
  oitPass(): { target: THREE.RenderTarget; mrt: unknown } | null;
  /** Whether Ultra's volumetric scattering draws now (the rain's headlight cones step aside for it) */
  readonly volumetricActive: boolean;
  /** How many lights the scattering traces now */
  readonly volumeLightCount: number;
  /** The bloom's values, live (for matching the WebGL look by eye) */
  readonly bloomValues: { strength: { value: number }; radius: { value: number }; threshold: { value: number }; smoothWidth: { value: number } };
}

interface Chain {
  camera: THREE.Camera;
  pipeline: THREE.RenderPipeline;
  scenePass: THREE.PassNode | null;
  /** Structural key of `scenePass` (OIT, MRT outputs, MSAA samples): reused across downstream rebuilds when unchanged */
  scenePassKey: string;
  bloom: BloomNode | null;
  /** The main screen (the sky's clouds draw on it only: one clouds context per renderer) */
  main: boolean;
  /** The HDR stages' own textures */
  staged: Array<{ dispose?: () => void }>;
  /** The graded display image FXAA reads, when it runs */
  aaInput: { dispose?: () => void } | null;
  /** Device-pixel size of a screen of several, or null: the passes follow the canvas */
  sizePx: { w: number; h: number } | null;
  /** Ultra's TRAA resolve (TAAU while it upscales), while this chain runs it */
  traa: TRAANode | TAAUNode | null;
  /** The share of the canvas the passes before the resolve were built at, and how each takes another */
  innerScale: number;
  inner: Array<(scale: number) => void>;
  /** Ultra's lens effects (flare ghosts, their blur, the streaks), while this chain runs them */
  lens: Array<LensflareNode | GaussianBlurNode>;
  /** Ultra's exposure metering (a compute dispatch per frame), while this chain runs it */
  meter: THREE.ComputeNode | null;
  /** Ultra's wet reflections, while this chain traces them */
  ssr: SSRNode | null;
  /** Ultra's replay depth of field, while this chain runs it */
  dof: DepthOfFieldNode | null;
  /** The ambient occlusion (three's GTAO at half resolution), while this chain draws it */
  ao: GTAONode | null;
  /** Ultra's bounce light, while this chain traces it */
  gi: SSGINode | null;
  /** Ultra's switchable stages in this chain's graph (StageKey), and the key of its structure when it was built */
  has: Set<StageKey>;
  key: string;
}

/**
 * Ultra's extras that are stages of the post chain. Built with their rungs (the loading warm-up's frame makes their
 * pipelines: warmStages) and, once in the main chain, kept there: switched off while they have nothing to draw or
 * their rung is taken (stage-switch.ts: no pass runs then, and the image goes round them). Taking a rung, the first
 * lamps at dusk, a low sun, the first rain or storm, a replay's depth of field then build nothing; a rung's step used to
 * rebuild the chain (0.7-0.9 s held), and taking the wet reflections changed the scene pass's outputs, every scene
 * material's pipeline with them (seconds): the wet reflections' stage is built with its rung too now, and the first wet
 * road builds nothing. The chain is still rebuilt when it gains a stage, and for what changes the scene pass (the
 * quality, the TRAA, the occlusion, three screens).
 */
type StageKey = "oit" | "ssr" | "gi" | "hits" | "air" | "vol" | "rays" | "flash" | "dof" | "blur" | "fringe" | "lens" | "exposure" | "speed";

/** Ultra's extras the post chain draws (adaptive-quality.ts RenderPlan `traa`, `exposure`, `lens`) */
export interface UltraPost {
  traa: boolean;
  exposure: boolean;
  lens: boolean;
  /** Screen-space reflections in the wet road and the water (WET_SSR) */
  ssr?: boolean;
  /** Rain splashing on the ground round the camera (RAIN_HITS) */
  splashes?: boolean;
  /** Sunlit volumetric mist (FOG), while the air has any */
  fog?: boolean;
  /** Depth of field in replays (DOF) */
  dof?: boolean;
  /** Motion blur (MOTION_BLUR), needs the TRAA's velocity */
  blur?: boolean;
  /** Contact shadows (CONTACT) */
  contact?: boolean;
  /** Lens fringe and vignette (LENS_FRINGE) */
  aberration?: boolean;
  /** The ghost's rim (ghost-rim.ts; in its materials, switched from here) */
  outline?: boolean;
  /** The TV cameras' see-through (occlusion-dither.ts; in the circuit's materials, switched from here) */
  dither?: boolean;
  /** Ultra's own look (ULTRA_GRADE) */
  grade?: boolean;
  /** Screen-space bounce light (SSGI) */
  ssgi?: boolean;
  /** Deeper occlusion (ULTRA_AO) */
  occlusion?: boolean;
  /** Screen-space reflections on dry paint, metal and road (wet-mrt.ts SHEEN), with `ssr` */
  sheen?: boolean;
  /** The lamps' and headlights' beams in the air (atmosphere.ts VOLUMETRIC), once a light is lit */
  volumetric?: boolean;
  /** The low sun's rays (atmosphere.ts SUNRAYS), once the sun is low in view */
  sunrays?: boolean;
  /** Lightning's flash on the sky (atmosphere.ts FLASH), once it rains hard enough */
  lightning?: boolean;
  /**
   * Order-independent transparency (three's OITPassNode, weighted blended): every see-through surface drawn with normal
   * blending (smoke, spray, glass, rain) is summed in a pass of its own, so they layer the same whatever order they
   * come in. The main chain only
   */
  oit?: boolean;
}

/**
 * Ultra's own look: warmer and brighter than High, the golden look the WebGPU Ultra frames had before its sky and
 * exposure were brought to WebGL High's (the owner chose to keep it). Those frames sat ~15 % over WebGL High by day
 * (linear), level at dusk and ~6 % under at golden hour; one exposure can't follow all of that, so it is set between. Ultra only (the plan's `grade`; its rung is the
 * last step down to High, and `?ultra-grade=off` leaves it out); High on either renderer stays at the shared look.
 *   exposure: a multiplier on the image before tone mapping
 *   white: a white balance, also before tone mapping (red, green, blue; green is the reference)
 *   saturation: added to the display grade's saturation
 * `?ultragrade=<exposure>,<red>,<green>,<blue>,<saturation>` overrides it for tuning.
 *
 * Re-fitted for GT7 tone mapping (2 Dec; set under the previous tone mapper at exposure 1.1, white 1.04/1.0/0.95):
 * GT7's shoulder takes more of a gain before it, and its warm whites read warmer, so Ultra keeps the lead it had over
 * High (measured on the ground in same-frame stills, Ultra/High before and after the switch, RISE day, golden hour and
 * night rain, Monaco, Qiddiya at night) with a little more exposure and a little less blue cut. ULTRA_TONE keeps its
 * values: under GT7, Ultra's contrast and colour lead over High measured the same as before with them.
 */
const ULTRA_GRADE = { exposure: 1.18, white: [1.04, 1.0, 0.97], saturation: 0.03 } as const;

/**
 * Ultra's tone separation, on top of ULTRA_GRADE and after the weather's and circuit's LUT (so each keeps its own
 * look): an S-curve in display space that holds black and white where they are and turns at `pivot` (below it a little
 * deeper, above it lifted: the sunlit faces, the sky and the liveries part from the tarmac and the shade), eased off
 * at night by `nightShare` (the night grade keeps its dark asphalt readable), and a vibrance that saturates the muted
 * colours more than the vivid ones (the liveries and the kerbs stay as they were, the grass, the sky and the stands
 * gain). `?ultracurve=<curve>,<vibrance>,<pivot>` overrides it for tuning
 */
const ULTRA_TONE = { curve: 0.3, vibrance: 0.22, pivot: 0.4, nightShare: 0.65 } as const;

/**
 * Ultra's rain hitting the ground: on every surface facing up within `reachM` of the camera, drops land in world cells
 * (two layers, `cellM` across, `rate` drops a second at most per cell); each splash is a crown and a ring thrown out to
 * `ringM` over `lifeS`, lit by the sky. Sub-pixel splashes keep their share of the pixel, so the far ones fade out
 * rather than flicker
 */
const RAIN_HITS = { reachM: 28, nearM: 1.5, layers: [{ cellM: 0.34, rate: 2.1, seed: 0 }, { cellM: 0.25, rate: 2.7, seed: 11.3 }], lifeS: 0.06, ringM: 0.035, density: 0.6 } as const;

/**
 * Ultra's wet reflections: traced at `scale` of the screen's resolution, `quality` of a step per pixel along the ray,
 * out to `maxDistanceM` from the reflecting plane, a hit counted within `thicknessM` behind a surface
 */
const WET_SSR = { scale: 0.5, quality: 0.4, maxDistanceM: 60, thicknessM: 0.6 } as const;
/** The least the reflections' composite takes the trace's own dimming (1 - (N.I)^2) as: at most 4x back */
const DIM_FLOOR = 0.25;

/**
 * Ultra's auto exposure: the eye adapting to tunnels and shade, never to the time of day. Each frame one GPU thread
 * meters the last frame's scene (the log of its luminance at a jittered 24 x 14 grid, the middle weighted), the
 * adapted level follows it (brighter in about `upS`, darker in about `downS`), and a slow baseline (`baseS`) follows the
 * adapted level down and jumps to it up. The exposure is the hand-tuned one times
 * 2^(strength x (baseline - adapted - band)), at least 1 and at most `max`: in a tunnel or deep shade the image opens up,
 * back in the light it settles again (over-exposed for a moment, as eyes are), and a night or a dusk keeps its own look.
 * Nothing is read back to the CPU.
 *
 * The dead band (stops) keeps ordinary daylight at High's exposure: the chase camera framing less sky, or a street in
 * the shade of its buildings, dims the meter by 0.3-0.7 stops for tens of seconds, and without it Ultra sat ~1.2x
 * brighter than High for most of a Monaco lap. `?exposureband=<stops>` overrides it for tuning
 */
const AUTO_EXPOSURE = { gridX: 24, gridY: 14, upS: 0.45, downS: 1.3, baseS: 25, strength: 0.75, band: 0.75, min: 1, max: 2.4 } as const;

/**
 * Ultra's lens: ghosts of the bright lights mirrored through the middle (three's LensflareNode on the bloom), lens dirt
 * lit by the bloom, and a faint horizontal streak through the brightest lights (the bloom blurred sideways only)
 */
const LENS = { threshold: 0.45, ghosts: 4, spacing: 0.32, attenuation: 18, flare: 0.15, dirt: 0.9, streak: 0.4 } as const;

/**
 * Ultra's motion blur: the frame's own movement (the TRAA's velocity) spread over `shutter` of a 60 fps frame (0.25
 * smeared the kerbs, run-off and barriers in the chase view at speed: the owner's "too blurry" on Ultra),
 * whatever the frame rate, at most `maxUv` of the screen, in `samples` taps; under `minPx` pixels it is skipped.
 * Outside views and replays only (onboard the eye follows the road), never under reduced motion
 */
const MOTION_BLUR = { shutter: 0.12, refDtS: 1 / 60, maxUv: 0.025, samples: 8, minPx: 0.75 } as const;

/**
 * Ultra's depth of field in replays: sharp on the followed car, out of focus from `rangeShare` of its distance (at
 * least `minRangeM`) either side, the bokeh at `bokeh`
 */
const DOF = { rangeShare: 1.2, minRangeM: 10, bokeh: 1 } as const;

/**
 * Ultra's lens fringe: red and blue apart by about `aberration` of the screen at the corners (of a `refWidthPx`-wide
 * frame: the same pixels on a wider one); the vignette's darkening there
 */
const LENS_FRINGE = { aberration: 0.0016, vignette: 0.14, refWidthPx: 1920 } as const;

/**
 * Ultra's mist (PostFx.setAtmosphere): height fog thinning with height, integrated along each ray (out to `skyM` for
 * the sky), lit by the sky and by the sun through a forward-scattering phase (`g`), its density drifting in patches
 * `patchM` across with the wind
 */
const FOG = { skyM: 1500, g: 0.6, sunScale: 2.2, patchM: 90, patchAmount: 0.45 } as const;

/**
 * Ultra's contact shadows: from each pixel within `farM`, `steps` taps toward the sun out to `reachM`; a tap behind
 * something nearer than `thicknessM` shades the pixel by up to `strength` of the sun's share of the light
 */
const CONTACT = { steps: 6, reachM: 0.6, thicknessM: 0.3, strength: 0.45, farM: 40 } as const;

/**
 * Ultra's bounce light (three's SSGINode, a screen-space visibility-bitmask GI): light from what is on screen (sunlit
 * tarmac, kerbs, walls, grass) reaches the surfaces it faces, tinted by them, onto the cars' flanks and floors and the
 * undersides of bridges and roofs. Traced at `scale` of the scene's resolution in `slices` x `steps` x 2 taps within
 * `radiusM` (in metres, so it looks the same at every resolution and upscaling), each surface `thicknessM` deep;
 * three's temporal rotations give the TAA resolve a different pattern each frame, and a depth-aware box `blurTexels`
 * each side settles it before the resolve (whose history carries little at racing speed). The light it finds is
 * capped at `maxLum` (a lamp or a brake light would throw a flood), scaled by `intensity` and by the receiving
 * surface's own colour (the scene pass's albedo output), faded out between `fadeM`, and in from `nearM` (the cockpit
 * and the car's own nose, under a metre or two, span so much of the screen that its taps fall far apart: the light
 * came out in blotches there). `?ssgi=<intensity>,<radiusM>` overrides those two for tuning
 */
const SSGI = { scale: 0.5, slices: 2, steps: 8, radiusM: 4, thicknessM: 0.8, intensity: 2.5, maxLum: 6, fadeM: [60, 140], nearM: [1.2, 3], blurTexels: 2 } as const;
/**
 * Ultra's deeper occlusion (the `occlusion` rung) over WebGPU's GTAO (lighting-look.ts AO): a wider search and a
 * stronger power, so the creases under the cars, the barriers' feet and the grandstands' steps read darker than on
 * High. Uniforms: the rung builds nothing. `?ultraao=<radiusM>,<power>` overrides it for tuning
 */
const ULTRA_AO = { radiusM: 2.4, power: 3.2 } as const;
/** The scene pass's albedo output, for the bounce light */
const ALBEDO_MRT = "lcAlbedo";

/**
 * postprocessing's screen blend (BlendFunction.SCREEN, which WebGL's bloom is composited with): dst + src -
 * min(dst x src, 1), next to nothing added over a pixel already bright. Ultra's bloom and the lens light drawn from it
 * go on the image so; added, they lifted sunlit bodywork and sky over WebGL's
 */
const screenBlend = (dst: THREE.Node<"vec3">, src: THREE.Node<"vec3">): THREE.Node<"vec3"> =>
  dst.add(src).sub(min(dst.mul(src), vec3(1.0))) as unknown as THREE.Node<"vec3">;

/** three's lensDirt (examples/jsm/tsl/display/lensDirt.js) on a light computed in place instead of a texture of it */
const lensDirtAt = (light: N, dirtTexture: Tex, intensity: number): N =>
  Fn(() => {
    const dirtSize = vec2((dirtTexture as unknown as { size(level: number): N }).size(0) as never).toConst();
    const aspect = screenSize.x.div(screenSize.y).div(dirtSize.x.div(dirtSize.y)).toConst();
    const dirtUV = uv().sub(0.5).mul(vec2(min(aspect, 1), min(aspect.reciprocal(), 1))).add(0.5).toConst();
    return vec4((dirtTexture as unknown as { sample(uv: unknown): N }).sample(dirtUV).rgb.mul(light.rgb).mul(intensity), 1);
  })() as unknown as N;

/** A procedural lens dirt (soft smudges and specks, denser at the edges), created per post-processing instance */
function createLensDirtTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 288;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, c.width, c.height);
  // a fixed seed: the same smudges every session
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < 140; i++) {
    const x = rnd() * c.width;
    const y = rnd() * c.height;
    const edge = Math.hypot(x / c.width - 0.5, y / c.height - 0.5) * 1.4;
    const r = (i < 30 ? 18 + rnd() * 40 : 2 + rnd() * 9) * (0.6 + 0.4 * rnd());
    const a = (i < 30 ? 0.05 + 0.08 * rnd() : 0.12 + 0.25 * rnd()) * (0.45 + edge);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(255,248,236,${a.toFixed(3)})`);
    g.addColorStop(1, "rgba(255,248,236,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/**
 * HDR canvas (webgpu-renderer.ts wantsHdrOutput): GT7's own HDR mode, its curve and chroma fade worked out for a
 * display peak of `peakNits`, with GT7's SDR paper white (250 nits) at the canvas's SDR white (1.0). The midtones are
 * the SDR image's (both curves share the toe and the linear section up to SDR's shoulder); what SDR rolls off into
 * white keeps going, to peakNits / 250 times SDR white. The display grade works on the part up to SDR white and what
 * is past it is added back after
 */
const HDR = { peakNits: 1000 } as const;
const GT7_HDR = gt7ShaderConstants({ ...GT7_SDR_DEFAULTS, targetPeakNits: HDR.peakNits, isSdr: false });

/** A camera that moves further than this in one drawn frame (metres) or turns more than this (radians) has cut */
/**
 * The scene pass's motion vectors. A blended surface (an additive glow, a light's halo, a see-through surface OIT
 * doesn't take) writes none of its own: an MRT output other than the colour draws unblended by default, so a glow
 * quad stamped its own movement over everything under its halo (the glow behind the car wrote the car's "still"
 * over the road rushing past, and the resolve and the motion blur smeared the road there). Here such a surface writes
 * zero, alpha too, and the output follows each material's blending (`VELOCITY_BLEND`): every blend mode then keeps
 * the vector of what is under it, while opaque surfaces (no blending) write theirs as before. The condition is the
 * one three's pipeline uses to blend a material at all.
 */
/**
 * The scene pass's MRT outputs, one node per layout for the page: three keys every material's node build on the MRT
 * node's identity (RenderContexts' state key), so a new one with each chain build (the sky stage coming in, a quality
 * change) built every material of the scene again on the draw path
 */
const sceneMrts = new Map<string, ReturnType<typeof mrt>>();
/**
 * The OIT pass's own MRT outputs (accumulation and revealage), one node for the page for the same reason: three's
 * OITPassNode makes one per pass, so each chain build re-keyed the see-through surfaces (22 node builds on a swap)
 */
let oitMrt: unknown = null;
let wetZero: THREE.Node | null = null;
function sceneMrt(useTraa: boolean, useSsr: boolean, useGi: boolean): ReturnType<typeof mrt> {
  const key = `${useTraa ? 1 : 0}${useSsr ? 1 : 0}${useGi ? 1 : 0}`;
  let outs = sceneMrts.get(key);
  if (outs) return outs;
  const outputs: Record<string, THREE.Node> = { output };
  if (useTraa) outputs.velocity = sceneVelocity;
  if (useSsr) outputs[WET_MRT] = wetZero ??= vec4(0);
  if (useGi) outputs[ALBEDO_MRT] = sceneAlbedo;
  outs = mrt(outputs);
  if (useTraa) outs.setBlendMode("velocity", VELOCITY_BLEND);
  if (useGi) outs.setBlendMode(ALBEDO_MRT, VELOCITY_BLEND);
  sceneMrts.set(key, outs);
  return outs;
}

const sceneVelocity = Fn((builder: THREE.NodeBuilder) => {
  const m = builder.material as THREE.Material | null;
  const blended = m !== null && m.blending !== THREE.NoBlending && (m.blending !== THREE.NormalBlending || m.transparent);
  const writeVel = m !== null && m.userData?.writeVelocity === true;
  if (writeVel) return vec4(velocity as unknown as THREE.Node<"vec2">, 0, (output as unknown as N).a);
  return blended ? vec4(0) : vec4(velocity as unknown as THREE.Node<"vec2">, 0, 1);
})();
const VELOCITY_BLEND = new THREE.BlendMode(THREE.MaterialBlending);
/**
 * The scene pass's albedo for the bounce light (SSGI): the surface's own colour, as the lighting took it. A blended
 * surface writes none (zero, alpha too, through `VELOCITY_BLEND`): the colour of what is under it stays
 */
const sceneAlbedo = Fn((builder: THREE.NodeBuilder) => {
  const m = builder.material as THREE.Material | null;
  const blended = m !== null && m.blending !== THREE.NoBlending && (m.blending !== THREE.NormalBlending || m.transparent);
  return blended ? vec4(0) : vec4(clamp((diffuseColor as unknown as N).rgb, 0.0, 1.0), 1);
})();

const CUT_JUMP_M = 6;
const CUT_TURN_RAD = 0.45;

/** Makes a node that sizes itself to the canvas every frame (PassNode, BloomNode) take a screen's own size instead */
function pinSize(node: { setSize(w: number, h: number): void }, chain: Chain): void {
  const own = node.setSize.bind(node);
  node.setSize = (w: number, h: number) => (chain.sizePx ? own(chain.sizePx.w, chain.sizePx.h) : own(w, h));
}

export function createWebGPUPostFx(
  rendererIn: unknown,
  scene: THREE.Scene,
  camera: THREE.Camera,
  opts: { look: PostLook; touch: boolean; multisampling?: number }
): WebGPUPostFx {
  const renderer = rendererIn as THREE.WebGPURenderer;
  const { look, touch } = opts;
  const { edgeGlowLevel, hexColor } = look;
  // Shared by every chain's graph: the sharpening and edge glow follow the settings, the contrast the night
  const sharpness = uniform(0);
  const contrast = uniform(look.contrast);
  const saturation = uniform(look.saturation);
  // Ultra's look (ULTRA_GRADE): a gain before tone mapping and extra saturation, 1 and 0 while it is off
  const ultraLook = (() => {
    const tuned = new URLSearchParams(window.location.search).get("ultragrade")?.split(",").map(Number);
    const ok = tuned?.length === 5 && tuned.every(Number.isFinite);
    const e = ok ? tuned![0] : ULTRA_GRADE.exposure;
    const w = ok ? tuned!.slice(1, 4) : ULTRA_GRADE.white;
    return { gain: new THREE.Vector3(e * w[0], e * w[1], e * w[2]), saturation: ok ? tuned![4] : ULTRA_GRADE.saturation };
  })();
  const ultraGain = uniform(new THREE.Vector3(1, 1, 1));
  const ultraSaturation = uniform(0);
  const ultraTone = (() => {
    const tuned = new URLSearchParams(window.location.search).get("ultracurve")?.split(",").map(Number);
    return tuned?.length === 3 && tuned.every(Number.isFinite)
      ? { curve: tuned[0], vibrance: tuned[1], pivot: tuned[2] }
      : { curve: ULTRA_TONE.curve, vibrance: ULTRA_TONE.vibrance, pivot: ULTRA_TONE.pivot };
  })();
  const ultraPivot = uniform(ultraTone.pivot);
  // Ultra's S-curve and vibrance (0 while its look is off); the curve eases off with the night (setNightShare)
  const ultraCurve = uniform(0);
  const ultraVibrance = uniform(0);
  let nightShareNow = 0;
  const syncUltraTone = () => {
    ultraCurve.value = ultra.grade ? ultraTone.curve * (1 - ULTRA_TONE.nightShare * nightShareNow) : 0;
    ultraVibrance.value = ultra.grade ? ultraTone.vibrance : 0;
  };
  const edgeGlow = uniform(0);
  const edgeColor = uniform(new THREE.Vector3(1, 42 / 255, 60 / 255));
  // The weather's and the circuit's look (grade-lut.ts), shared by every chain's grade: the texture is swapped in place
  const lutSpec = look.gradeLut;
  const gradeLutTex = texture3D(lutSpec.idle() as unknown as THREE.Data3DTexture);
  const gradeLutMix = uniform(0);
  const bloomValues = {
    strength: uniform(BLOOM.strength),
    radius: uniform(BLOOM.radius),
    threshold: uniform(BLOOM.threshold),
    smoothWidth: uniform(BLOOM.smoothWidth),
  };
  // The perf harness reads (and the look is matched through) these under `?profile`
  if (new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcBloom?: unknown }).__lcBloom = bloomValues;
  let edgeGlowSinceMs: number | null = null;
  let edgeGlowSteady = false;
  let quality = { samples: opts.multisampling ?? 4, bloom: true, aa: look.postAntiAlias("high", (opts.multisampling ?? 4) > 0, touch) };
  let ultra: UltraPost = { traa: false, exposure: false, lens: false, ssr: false };
  // Ultra's camera effects: the blur's scale (0: none), the replay's focus, the fringe and vignette (0: off)
  const blurScale = uniform(0);
  const focusM = uniform(10);
  const focusRangeM = uniform(DOF.minRangeM);
  const fringe = uniform(0);
  // The player's camera effects at speed (setSpeedFx, camera-feel.ts): the corners' darkening and the radial blur, 0..1;
  // their stage is built only while the player has either turned up
  const speedVignette = uniform(0);
  const radialBlur = uniform(0);
  let speedArmed = false;
  let replayNow = false;
  let onboardNow = true;
  let stillNow = false;
  let cutNow = false;
  let lastDt = MOTION_BLUR.refDtS;
  // The air for the mist and the contact shadows (setAtmosphere)
  const sunDir = uniform(new THREE.Vector3(0, 1, 0));
  const sunColor = uniform(new THREE.Color(0, 0, 0));
  const skyColor = uniform(new THREE.Color(0, 0, 0));
  const fogDensity = uniform(0);
  const fogHeightM = uniform(30);
  const fogGroundY = uniform(0);
  const fogTime = uniform(0);
  /** The sun's share of the light on a surface it reaches (the contact shadows take it away) */
  const sunShare = uniform(0);
  // Ultra's light in the air (atmosphere.ts): built with its rungs, each part switched on while it has something to
  // draw (a lit lamp or beam, a low sun in view, a storm's flash)
  const atmo = createAtmosphere({ sunDir, sunColor, fogDensity, fogHeightM, fogGroundY }, { reversedDepth: renderer.reversedDepthBuffer === true });
  let dirtTexture: THREE.CanvasTexture | null = null;
  const lensDirtTexture = (): THREE.CanvasTexture => (dirtTexture ??= createLensDirtTexture());
  let lamplit = false;
  let lowSun = false;
  let stormy = false;
  let misty = false;
  let reflective = false;
  let rained = false;
  const rainAmount = uniform(0);
  const rainLight = uniform(0);
  const rainTime = uniform(0);
  // Auto exposure's state (adapted log2 luminance, the baseline, set yet) and its per-frame values
  const giTuned = new URLSearchParams(window.location.search).get("ssgi")?.split(",").map(Number);
  const giTune = giTuned?.length === 2 && giTuned.every(Number.isFinite) ? { intensity: giTuned[0], radiusM: giTuned[1] } : { intensity: SSGI.intensity, radiusM: SSGI.radiusM };
  const meterState = instancedArray(3, "float");
  const meterDt = uniform(0);
  const meterSnap = uniform(1);
  const meterFrame = uniform(0);
  const bandParam = new URLSearchParams(window.location.search).get("exposureband");
  const exposureBand = uniform(bandParam !== null && Number.isFinite(Number(bandParam)) ? Number(bandParam) : AUTO_EXPOSURE.band);
  /** The exposure's multiplier from the metered state (1 until the first metering) */
  const meterScale = (): N =>
    clamp(
      exp2(max(meterState.element(1).sub(meterState.element(0)).sub(exposureBand), 0).mul(AUTO_EXPOSURE.strength))
        .mul(meterState.element(2))
        .add(float(1).sub(meterState.element(2))),
      AUTO_EXPOSURE.min,
      AUTO_EXPOSURE.max
    ) as unknown as N;
  const makeMeter = (source: THREE.Texture): THREE.ComputeNode =>
    Fn(() => {
      const { gridX, gridY } = AUTO_EXPOSURE;
      const sum = float(0).toVar();
      const weights = float(0).toVar();
      // a different spot in each cell every frame (the sum averages over time too)
      const jitter = fract(vec2(meterFrame.mul(0.618034), meterFrame.mul(0.754878))).toVar();
      Loop(gridX * gridY, ({ i }) => {
        const fi = float(i);
        const cell = vec2(fi.mod(gridX), fi.div(gridX).floor());
        const at = cell.add(jitter).div(vec2(gridX, gridY));
        const rgb = texture(source, at).level(float(0)).rgb;
        const lum = max(dot(max(rgb, vec3(0)), LUMA), 1e-4);
        const w = float(1.2).sub(length(at.sub(0.5)).mul(1.4));
        sum.addAssign(log2(lum).mul(w));
        weights.addAssign(w);
      });
      const level = sum.div(max(weights, 1e-3)).toVar();
      const adapted = meterState.element(0);
      const base = meterState.element(1);
      const set = meterState.element(2);
      If(set.lessThan(0.5).or(meterSnap.greaterThan(0.5)), () => {
        adapted.assign(level);
        base.assign(level);
        set.assign(1);
      }).Else(() => {
        const tau = level.greaterThan(adapted).select(float(AUTO_EXPOSURE.upS), float(AUTO_EXPOSURE.downS));
        adapted.assign(mix(adapted, level, float(1).sub(exp(meterDt.negate().div(tau)))));
        // the baseline drifts down slowly and jumps up at once: a darker stretch opens the image up, a brighter one
        // never closes it below the hand-tuned exposure (nor do the dark loading frames the metering may start on)
        base.assign(max(adapted, mix(base, adapted, float(1).sub(exp(meterDt.negate().div(AUTO_EXPOSURE.baseS))))));
      });
    })().compute(1) as unknown as THREE.ComputeNode;
  /** The canvas is half float in extended range (an HDR screen): see HDR */
  const hdrOut = (renderer.backend as unknown as { parameters?: { outputType?: number } }).parameters?.outputType === THREE.HalfFloatType;
  const velocityDebug = new URLSearchParams(window.location.search).has("velocity-debug");
  const nanDebug = new URLSearchParams(window.location.search).has("nan-debug");
  const logBuilds = new URLSearchParams(window.location.search).has("profile");
  /** `?mipbias=<stops>` overrides MIP_BIAS_TAA (the bias on top of the TAA's resolution share) for tuning */
  const mipParam = Number(new URLSearchParams(window.location.search).get("mipbias") ?? NaN);
  const mipBiasTaa = Number.isFinite(mipParam) ? mipParam : MIP_BIAS_TAA;
  /** Three screens (setViews), or null while one picture fills the canvas */
  let views: PostFxView[] | null = null;
  /** Ultra's TRAA on a chain: the main one, while one picture fills the canvas (the side screens' cameras are their own) */
  const traaOn = (chain: Chain) => ultra.traa && chain.main && views === null;
  /** The share of the canvas the scene draws at while the resolve runs (setRenderScale) */
  let upscaleNow = 1;
  /** Ultra's TAAU on a chain: its TRAA, drawn below the canvas */
  const upscaleOn = (chain: Chain) => traaOn(chain) && upscaleNow < 1;
  /** `?resolve=traa`: three's TRAANode at Native (A/B against the TAAU resolve) */
  const stockTraa = new URLSearchParams(window.location.search).get("resolve") === "traa";
  /** Ultra's dry reflections (SHEEN, wet-mrt.ts): on with the wet ones' trace */
  const sheenOn = () => Boolean(ultra.sheen) && Boolean(ultra.ssr) && views === null;
  /** Ultra's wet reflections on a chain: the main one, one picture, and something on screen mirrors (or the dry ones) */
  const ssrOn = (chain: Chain) => Boolean(ultra.ssr) && (reflective || sheenOn()) && chain.main && views === null;
  /** Ultra's rain splashes on a chain: the main one, one picture, once it has rained */
  const hitsOn = (chain: Chain) => Boolean(ultra.splashes) && rained && chain.main && views === null;
  /** Ultra's extras that only the main chain draws, one picture filling the canvas */
  const oneMain = (chain: Chain) => chain.main && views === null;
  const fogOn = (chain: Chain) => Boolean(ultra.fog) && misty && oneMain(chain);
  const contactOn = (chain: Chain) => Boolean(ultra.contact) && oneMain(chain);
  const oitOn = (chain: Chain) => Boolean(ultra.oit) && oneMain(chain);
  const dofOn = (chain: Chain) => Boolean(ultra.dof) && replayNow && oneMain(chain);
  const blurOn = (chain: Chain) => Boolean(ultra.blur) && traaOn(chain);
  /** Ambient occlusion (setAo; lighting-look.ts AO) on every screen */
  let aoState = { on: false, high: true };
  const aoShow = aoDebug();
  const fringeOn = (chain: Chain) => Boolean(ultra.aberration) && oneMain(chain);
  /** The bounce light needs an RG11B10 target it can draw into (three's SSGINode) */
  const giSupported = (renderer as unknown as { hasFeature(name: string): boolean }).hasFeature("rg11b10ufloat-renderable");
  if (!giSupported) console.info("[gpu] no rg11b10ufloat-renderable: Ultra's bounce light is left out");
  const giOn = (chain: Chain) => Boolean(ultra.ssgi) && giSupported && oneMain(chain);
  const volOn = (chain: Chain) => Boolean(ultra.volumetric) && lamplit && oneMain(chain);
  const raysOn = (chain: Chain) => Boolean(ultra.sunrays) && lowSun && oneMain(chain);
  const flashOn = (chain: Chain) => Boolean(ultra.lightning) && stormy && oneMain(chain);
  /** The stages the main chain keeps once built: an extra switched off stays in its graph, drawing nothing */
  const kept = new Set<StageKey>();
  /** The loading warm-up's frame (warmStages): every stage built draws once, so its pipelines are made then */
  let priming = false;
  // The switched parts of the mist stage, the lens and the exposure (1 drawing, 0 off; set each frame, syncGates)
  const contactGate = uniform(0);
  const fogGate = uniform(0);
  const lensGate = uniform(0);
  const meterGate = uniform(0);
  /** Ultra's stages a chain builds for what it draws now or may draw without another rung (StageKey) */
  const wantedStages = (chain: Chain): Set<StageKey> => {
    const out = new Set<StageKey>();
    if (!oneMain(chain)) return out;
    if (ultra.oit) out.add("oit");
    // The wet reflections: built with their rung, drawn once the road is wet (ssrOn). The scene pass writes the
    // mirroring surfaces' output from the start, so the first wet road changes no scene material's pipeline (it used
    // to rebuild the chain and every scene pipeline with it: ~50 pipelines, a held second on a Mac)
    if (ultra.ssr) out.add("ssr");
    // The bounce light: built with its rung (the scene pass's albedo output with it, so every scene pipeline is made
    // once, at loading), switched off when its rung is taken
    if (ultra.ssgi && giSupported) out.add("gi");
    if (ultra.splashes) out.add("hits");
    if (ultra.contact || ultra.fog) out.add("air");
    // The lamps' beams and the sun's rays: built with their rungs (the loading warm-up makes their pipelines), drawn
    // once a lit lamp or beam is in view (the player's headlights can come on at any time) or the sun is low in view
    if (ultra.volumetric) out.add("vol");
    if (ultra.sunrays) out.add("rays");
    if (ultra.lightning) out.add("flash");
    if (ultra.dof) out.add("dof");
    if (blurOn(chain)) out.add("blur");
    if (ultra.aberration) out.add("fringe");
    if (ultra.lens && quality.bloom) out.add("lens");
    if (ultra.exposure) out.add("exposure");
    if (speedArmed) out.add("speed");
    return out;
  };
  /** The stages a build puts in a chain: the wanted ones, and on the main chain the ones it keeps */
  const stagesFor = (chain: Chain): Set<StageKey> => {
    const out = wantedStages(chain);
    if (!chain.main || !oneMain(chain)) return out;
    for (const k of kept) {
      // the motion blur reads the TRAA's velocity, the lens the bloom
      if ((k === "blur" && !traaOn(chain)) || (k === "lens" && !quality.bloom)) continue;
      out.add(k);
    }
    return out;
  };
  /** What a chain's graph is made of, beyond what every build reads (the quality, the stages before and after) */
  const structureOf = (chain: Chain) => `${traaOn(chain) ? "traa" : ""}${stockTraa && upscaleOn(chain) ? "+up" : ""}:${[...stagesFor(chain)].sort().join(",")}`;
  /** Rebuilds a chain only when its structure changed (a stage switched off or on again changes none) */
  const refresh = (chain: Chain, why: string) => {
    if (structureOf(chain) !== chain.key) build(chain, why);
  };

  /**
   * CONTACT and FOG on the HDR image (after the sky's clouds and haze), from the scene's depth: the contact shadows
   * first (on the surfaces), then the mist between the camera and them
   */
  const airStage = (color: Tex, depth: Tex, cam: THREE.Camera, parts: { contact: boolean; fog: boolean }): N =>
    Fn(() => {
      const out = vec4(color).toVar();
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const projInv = uniform(cam.projectionMatrixInverse);
      const proj = uniform(cam.projectionMatrix);
      const camWorld = uniform(cam.matrixWorld);
      const view = uniform(cam.matrixWorldInverse);
      const pd = projectionDepth(depth.r, near, far).toVar();
      const sky = isBackgroundDepth(pd).toVar();
      const vp = getViewPosition(uv(), pd, projInv).toVar();
      if (parts.contact) {
        If(contactGate.greaterThan(0.5).and(sky.not()).and(sunShare.greaterThan(0.01)).and(vp.z.negate().lessThan(CONTACT.farM)), () => {
          const sv = normalize(view.mul(vec4(sunDir, 0)).xyz).toVar();
          // a different start along the ray each pixel and frame (the TRAA averages it)
          const jitter = hash(uv().mul(1733.1).add(fogTime.mul(61.7).fract())).toVar();
          const shade = float(0).toVar();
          const bias = vp.z.negate().mul(0.004).add(0.01);
          Loop(CONTACT.steps, ({ i }) => {
            const t = float(i).add(jitter).div(CONTACT.steps).mul(CONTACT.reachM);
            const p = vp.add(sv.mul(t)).toVar();
            const clip = proj.mul(vec4(p, 1)).toVar();
            const at = clip.xy.div(clip.w).mul(vec2(0.5, -0.5)).add(0.5);
            If(at.x.greaterThan(0).and(at.x.lessThan(1)).and(at.y.greaterThan(0)).and(at.y.lessThan(1)), () => {
              const d = depth.sample(at).level(float(0)).r;
              const sz = getViewPosition(at, projectionDepth(d, near, far), projInv).z;
              // something in front of the ray's point, but not far in front (a thin thing, not a wall behind)
              const gap = sz.sub(p.z);
              const hit = step(bias, gap).mul(float(1).sub(step(CONTACT.thicknessM, gap)));
              shade.assign(max(shade, hit.mul(float(1).sub(float(i).div(CONTACT.steps)))));
            });
          });
          const fade = float(1).sub(smoothstep(CONTACT.farM * 0.6, CONTACT.farM, vp.z.negate()));
          out.assign(vec4(out.rgb.mul(float(1).sub(shade.mul(fade).mul(sunShare).mul(CONTACT.strength))), out.a));
        });
      }
      if (parts.fog) {
        If(fogGate.greaterThan(0.5).and(fogDensity.greaterThan(1e-6)), () => {
          const cp = camWorld.mul(vec4(0, 0, 0, 1)).xyz.toVar();
          const toPx = camWorld.mul(vec4(vp, 0)).xyz.toVar();
          const rd = normalize(toPx).toVar();
          const len = sky.select(float(FOG.skyM), min(length(toPx), float(FOG.skyM))).toVar();
          // optical depth of density d0 exp(-(y - ground) / H) along the ray, in closed form (straight on when level)
          const h = max(fogHeightM, 1.0);
          const d0 = fogDensity.mul(exp(cp.y.sub(fogGroundY).negate().div(h)));
          const ry = rd.y.mul(len).div(h).toVar();
          const along = abs(ry).greaterThan(1e-3).select(float(1).sub(exp(ry.negate())).div(ry), float(1).sub(ry.mul(0.5)));
          // patches drifting with the wind: the density 30 m along the ray (or at the surface)
          const probe = cp.add(rd.mul(min(len, 30))).xz.div(FOG.patchM).add(vec2(fogTime.mul(0.011), fogTime.mul(0.007)));
          const patch = float(1).add(valueNoise(probe).sub(0.5).mul(2 * FOG.patchAmount));
          const tau = d0.mul(len).mul(along).mul(patch);
          const trans = exp(tau.negate()).toVar();
          // Henyey-Greenstein toward the sun (the glow round it through the mist), plus the sky's light
          const mu = dot(rd, sunDir);
          const g2 = FOG.g * FOG.g;
          const phase = float((1 - g2) / (4 * Math.PI)).div(pow(max(float(1 + g2).sub(mu.mul(2 * FOG.g)), 1e-3), 1.5));
          const light = (skyColor as unknown as THREE.Node<"vec3">).add((sunColor as unknown as THREE.Node<"vec3">).mul(phase.mul(FOG.sunScale)));
          out.assign(vec4(out.rgb.mul(trans).add(light.mul(float(1).sub(trans))), out.a));
        });
      }
      return out;
    })();

  /**
   * After the TRAA resolve: MOTION_BLUR along the velocity (when `vel`), the lens fringe (when `useFringe`), from one
   * texture; the image as it was when neither applies
   */
  const cameraLook = (src: Tex, vel: Tex | null, useFringe: boolean, useSpeed = false): N =>
    Fn(() => {
      const at = uv().toVar();
      const out = vec4(sampleAt(src, at)).toVar();
      if (useFringe) {
        If(fringe.greaterThan(0.0), () => {
          const d = at.sub(0.5);
          // Its share of the screen as on a 1920-wide frame, and no more pixels on a wider one: on a 5120-wide canvas
          // the same share split red from blue by 11 pixels in the corners, a blur over the scenery at the sides
          const wide = min(float(1), float(LENS_FRINGE.refWidthPx).div(float((textureSize(src) as unknown as THREE.Node<"ivec2">).x)));
          const off = d.mul(dot(d, d)).mul(fringe.mul(LENS_FRINGE.aberration * 2.8)).mul(wide);
          out.assign(vec4(sampleAt(src, at.add(off)).r, out.g, sampleAt(src, at.sub(off)).b, out.a));
        });
      }
      if (vel) {
        If(blurScale.greaterThan(0.0), () => {
          const v = sampleAt(vel, at).xy.mul(vec2(0.5, -0.5)).mul(blurScale).toVar();
          const len = length(v).toVar();
          v.assign(v.mul(min(float(1), float(MOTION_BLUR.maxUv).div(max(len, 1e-6)))));
          const px = length(v.mul(vec2(textureSize(src) as unknown as THREE.Node<"ivec2">)));
          If(px.greaterThan(MOTION_BLUR.minPx), () => {
            const acc = vec3(0).toVar();
            Loop(MOTION_BLUR.samples, ({ i }) => {
              const t = float(i).div(MOTION_BLUR.samples - 1).sub(0.5);
              acc.addAssign(sampleAt(src, at.add(v.mul(t))).rgb);
            });
            // the middle keeps the fringe's colour split (the blur's own taps are plain)
            out.assign(vec4(acc.div(MOTION_BLUR.samples), out.a));
          });
        });
      }
      if (useSpeed) {
        // The radial blur at speed (as WebGL's HdrFxaaEffect): taps toward the middle, none there, longest in the corners
        const rb = look.radialBlur;
        If(radialBlur.greaterThan(0.0), () => {
          const size = vec2(textureSize(src) as unknown as THREE.Node<"ivec2">);
          const d = at.sub(0.5).toVar();
          const aspect = size.x.div(size.y);
          const r = length(d.mul(vec2(aspect, 1.0))).div(length(vec2(aspect, 1.0)).mul(0.5));
          const len = radialBlur.mul(rb.maxUv).mul(smoothstep(rb.inner, 1.0, r)).toVar();
          If(len.mul(length(d)).mul(max(size.x, size.y)).greaterThan(0.75), () => {
            // The taps start at a per-pixel offset (interleaved gradient noise): a long streak reads as grain, not copies
            const px = at.mul(size);
            const jitter = fract(fract(dot(px, vec2(0.06711056, 0.00583715))).mul(52.9829189));
            const acc = vec3(0).toVar();
            Loop(rb.taps, ({ i }) => {
              acc.addAssign(sampleAt(src, at.sub(d.mul(len.mul(float(i).add(jitter).div(rb.taps))))).rgb);
            });
            out.assign(vec4(acc.div(rb.taps), out.a));
          });
        });
      }
      return out;
    })();

  /**
   * The occlusion multiplied into the scene's light (lighting-look.ts AO, as WebGL's screen-ao.ts composite): skipped
   * on the sky, faded with distance, bright pixels keep their light. `filter`: a depth-aware 3x3 over the half
   * resolution occlusion (no TRAA to smooth its noise)
   */
  const aoComposite = (color: Tex, depth: Tex, occ: Tex, cam: THREE.Camera, filter: boolean): N =>
    Fn(() => {
      const out = vec4(color).toVar();
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const projInv = uniform(cam.projectionMatrixInverse);
      const pd = projectionDepth(depth.r, near, far).toVar();
      If(isBackgroundDepth(pd).not(), () => {
        const z = getViewPosition(uv(), pd, projInv).z.negate().toVar();
        const a = float(0).toVar();
        if (filter) {
          const texel = vec2(1).div(vec2(textureSize(occ) as unknown as THREE.Node<"ivec2">)).toVar();
          const tol = z.mul(AO.blurDepthShare).add(0.05).toVar();
          const sum = float(0).toVar();
          const wsum = float(0).toVar();
          for (const j of [-1, 0, 1]) {
            for (const i of [-1, 0, 1]) {
              const at = uv().add(vec2(i, j).mul(texel)).toVar();
              const sz = getViewPosition(at, projectionDepth(depth.sample(at).r, near, far), projInv).z.negate();
              const w = max(float(1).sub(abs(sz.sub(z)).div(tol)), 0.0).mul(i === 0 && j === 0 ? 1 : i === 0 || j === 0 ? 0.6 : 0.36);
              sum.addAssign((occ.sample(at) as unknown as N).r.mul(w));
              wsum.addAssign(w);
            }
          }
          a.assign(wsum.greaterThan(1e-4).select(sum.div(wsum), float(1)));
        } else a.assign((occ as unknown as N).r);
        const nearFade = mix(float(AO.nearFloor), float(1), smoothstep(AO.nearStartM, AO.nearEndM, z));
        const fade = float(1).sub(smoothstep(AO.fadeStartM, AO.fadeEndM, z)).mul(nearFade);
        const keep = smoothstep(AO.keepLumStart, AO.keepLumEnd, dot(out.rgb, LUMA));
        if (aoShow) out.assign(vec4(vec3(mix(float(1), a, fade)).mul(0.6), 1.0));
        else out.assign(vec4(out.rgb.mul(mix(float(1), a, fade.mul(float(1).sub(keep)))), out.a));
      });
      return out;
    })();

  /**
   * GTAO's denoise at its own half resolution (AO.gtaoBlurTexels): a depth-aware box as wide as the AO's noise tile,
   * so each pixel averages every ray rotation once and the tile's pattern can't show as a grain
   */
  const aoBlur = (occ: Tex, depth: Tex, cam: THREE.Camera): N =>
    Fn(() => {
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const projInv = uniform(cam.projectionMatrixInverse);
      const a = float(1).toVar();
      const pd = projectionDepth(depth.sample(uv()).r, near, far).toVar();
      If(isBackgroundDepth(pd).not(), () => {
        const z = getViewPosition(uv(), pd, projInv).z.negate().toVar();
        const texel = vec2(1).div(vec2(textureSize(occ) as unknown as THREE.Node<"ivec2">)).toVar();
        const tol = z.mul(AO.blurDepthShare).add(0.05).toVar();
        const sum = float(0).toVar();
        const wsum = float(0).toVar();
        const r = AO.gtaoBlurTexels;
        for (let j = -r; j <= r; j++) {
          for (let i = -r; i <= r; i++) {
            const at = uv().add(vec2(i, j).mul(texel)).toVar();
            const sz = getViewPosition(at, projectionDepth(depth.sample(at).r, near, far), projInv).z.negate();
            const w = max(float(1).sub(abs(sz.sub(z)).div(tol)), 0.0);
            sum.addAssign((occ.sample(at) as unknown as N).r.mul(w));
            wsum.addAssign(w);
          }
        }
        a.assign(wsum.greaterThan(1e-4).select(sum.div(wsum), float(1)));
      });
      return vec4(a, a, a, 1);
    })();

  /** SSGI's denoise at its own half resolution: a depth-aware box `blurTexels` each side over the light it found */
  const giBlur = (gi: Tex, depth: Tex, cam: THREE.Camera): N =>
    Fn(() => {
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const projInv = uniform(cam.projectionMatrixInverse);
      const out = vec3(0).toVar();
      const pd = projectionDepth(depth.sample(uv()).r, near, far).toVar();
      If(isBackgroundDepth(pd).not(), () => {
        const z = getViewPosition(uv(), pd, projInv).z.negate().toVar();
        const texel = vec2(1).div(vec2(textureSize(gi) as unknown as THREE.Node<"ivec2">)).toVar();
        const tol = z.mul(AO.blurDepthShare).add(0.05).toVar();
        const sum = vec3(0).toVar();
        const wsum = float(0).toVar();
        const r = SSGI.blurTexels;
        for (let j = -r; j <= r; j++) {
          for (let i = -r; i <= r; i++) {
            const at = uv().add(vec2(i, j).mul(texel)).toVar();
            const sz = getViewPosition(at, projectionDepth(depth.sample(at).r, near, far), projInv).z.negate();
            const w = max(float(1).sub(abs(sz.sub(z)).div(tol)), 0.0);
            sum.addAssign((gi.sample(at) as unknown as N).rgb.mul(w));
            wsum.addAssign(w);
          }
        }
        out.assign(wsum.greaterThan(1e-4).select(sum.div(wsum), vec3(0)));
      });
      return vec4(out, 1);
    })();

  /**
   * The bounce light on the HDR image: the receiving surface's colour (the albedo output) times the light SSGI found
   * (up from half resolution by a depth-aware 3x3), times its intensity, faded with distance; the sky untouched
   */
  const giStrength = uniform(giTune.intensity);
  const aoTuned = new URLSearchParams(window.location.search).get("ultraao")?.split(",").map(Number);
  const ultraAo = aoTuned?.length === 2 && aoTuned.every(Number.isFinite) ? { radiusM: aoTuned[0], power: aoTuned[1] } : ULTRA_AO;
  /** GTAO's world radius and power now (Ultra's deeper occlusion or the shared look) */
  const aoRadius = uniform(AO.gtaoRadiusM);
  const aoPower = () => (ultra.occlusion ? ultraAo.power : AO.gtaoPower);
  /** `?ssgi-debug`: the bounce light alone in place of the image */
  const giDebug = new URLSearchParams(window.location.search).has("ssgi-debug");
  const giComposite = (color: Tex, depth: Tex, gi: Tex, albedo: Tex, cam: THREE.Camera): N =>
    Fn(() => {
      const out = vec4(color).toVar();
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const projInv = uniform(cam.projectionMatrixInverse);
      const pd = projectionDepth(depth.r, near, far).toVar();
      If(isBackgroundDepth(pd).not(), () => {
        const z = getViewPosition(uv(), pd, projInv).z.negate().toVar();
        const texel = vec2(1).div(vec2(textureSize(gi) as unknown as THREE.Node<"ivec2">)).toVar();
        const tol = z.mul(AO.blurDepthShare).add(0.05).toVar();
        const sum = vec3(0).toVar();
        const wsum = float(0).toVar();
        for (const j of [-1, 0, 1]) {
          for (const i of [-1, 0, 1]) {
            const at = uv().add(vec2(i, j).mul(texel)).toVar();
            const sz = getViewPosition(at, projectionDepth(depth.sample(at).r, near, far), projInv).z.negate();
            const w = max(float(1).sub(abs(sz.sub(z)).div(tol)), 0.0).mul(i === 0 && j === 0 ? 1 : i === 0 || j === 0 ? 0.6 : 0.36);
            sum.addAssign((gi.sample(at) as unknown as N).rgb.mul(w));
            wsum.addAssign(w);
          }
        }
        const light = wsum.greaterThan(1e-4).select(sum.div(wsum), vec3(0));
        const fade = float(1).sub(smoothstep(SSGI.fadeM[0], SSGI.fadeM[1], z)).mul(smoothstep(SSGI.nearM[0], SSGI.nearM[1], z));
        if (giDebug) out.assign(vec4(light.mul(giStrength), 1));
        else out.assign(vec4(out.rgb.add((albedo as unknown as N).rgb.mul(light).mul(giStrength.mul(fade))), out.a));
      });
      return out;
    })();

  /** RAIN_HITS on the HDR image, from the scene's depth (world position, and whether the surface faces up) */
  const rainHits = (color: Tex, depth: Tex, cam: THREE.Camera): N =>
    Fn(() => {
      const out = vec4(color).toVar();
      const near = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const pd = projectionDepth(depth.r, near, far).toVar();
      const vp = getViewPosition(uv(), pd, uniform(cam.projectionMatrixInverse)).toVar();
      const wp = uniform(cam.matrixWorld).mul(vec4(vp, 1)).xyz.toVar();
      // Derivatives before any branch: the surface's slope and a pixel's footprint on it
      const dx = dFdx(wp).toVar();
      const dy = dFdy(wp).toVar();
      const up = abs(normalize(cross(dx, dy)).y).toVar();
      const fw = max(length(dx.xz), length(dy.xz)).toVar();
      const dist = length(vp).toVar();
      // Not within arm's reach (a cockpit's own dashboard and cowl, the visor's view)
      If(rainAmount.greaterThan(0.02).and(dist.lessThan(RAIN_HITS.reachM)).and(dist.greaterThan(RAIN_HITS.nearM)).and(up.greaterThan(0.8)).and(isBackgroundDepth(pd).not()), () => {
        const total = float(0).toVar();
        for (const layer of RAIN_HITS.layers) {
          const q = wp.xz.div(layer.cellM).add(layer.seed).toVar();
          const cell = floor(q).toVar();
          const cyc = rainTime.mul(layer.rate).add(hash(cell.add(layer.seed))).toVar();
          const n = floor(cyc);
          const t = cyc.sub(n).mul(1 / (layer.rate * RAIN_HITS.lifeS)).toVar();
          const active = step(hash(cell.add(vec2(n.mul(0.731), layer.seed))), rainAmount.mul(RAIN_HITS.density));
          If(t.lessThan(1.0).and(active.greaterThan(0.5)), () => {
            const ctr = vec2(hash(cell.add(vec2(n.mul(1.37), 3.1))), hash(cell.add(vec2(7.7, n.mul(2.11))))).mul(0.5).add(0.25);
            const r = length(fract(q).sub(ctr)).mul(layer.cellM);
            const ringW = max(fw.mul(0.6), 0.004);
            const ring = float(1).sub(smoothstep(0.0, ringW, abs(r.sub(t.mul(RAIN_HITS.ringM).add(0.008)))));
            const crown = float(1).sub(smoothstep(0.0, max(fw, 0.012), r)).mul(float(1).sub(smoothstep(0.0, 0.4, t)));
            const cover = min(float(1), float(0.025).div(max(fw, 0.025)));
            total.addAssign(ring.mul(0.3).add(crown).mul(float(1).sub(t)).mul(cover));
          });
        }
        const fade = float(1).sub(smoothstep(RAIN_HITS.reachM * 0.6, RAIN_HITS.reachM, dist));
        out.assign(vec4(out.rgb.add(vec3(0.85, 0.9, 1.0).mul(rainLight).mul(total).mul(fade).mul(0.6)), out.a));
      });
      return out;
    })();
  let hdrStage: HdrStage | null = null;
  /** The physical sky (setClouds) and the stage it hands the main chain now */
  let sky: NodePhysicalSky | null = null;
  let skyStage: HdrStage | null = null;

  /** FidelityFX RCAS on the HDR image, as RcasEffect (golden-hour-environment.ts): `raw` is the image before bloom */
  const rcas = (raw: Tex, current: N): N =>
    Fn(() => {
      const out = vec4(current).toVar();
      If(sharpness.greaterThan(0.001), () => {
        const rawE = max(raw.rgb, vec3(0.0)).toVar();
        const curE = max(out.rgb, vec3(0.0)).toVar();
        const rawY = dot(rawE, LUMA).toVar();
        If(rawY.greaterThan(1e-4), () => {
          // Fade the sharpening where an earlier stage (clouds, bloom) changed the pixel a lot
          const diff = length(curE.sub(rawE)).div(max(0.25, length(curE).add(length(rawE))));
          const strength = sharpness.mul(float(1.0).sub(smoothstep(0.08, 0.28, diff))).toVar();
          If(strength.greaterThan(0.001), () => {
            const texel = vec2(1.0).div(vec2(textureSize(raw) as unknown as THREE.Node<"ivec2">));
            // Explicit level: the taps sit in non-uniform control flow, which WGSL allows only for sampling at a level
            const luma = (offset: THREE.Node<"vec2">) => {
              const y = max(dot(max(sampleAt(raw, uv().add(offset)).rgb, vec3(0.0)), LUMA), 0.0);
              return sqrt(y.div(y.add(1.0)));
            };
            const lE = sqrt(rawY.div(rawY.add(1.0)));
            const lN = luma(vec2(0.0, texel.y.negate()));
            const lS = luma(vec2(0.0, texel.y));
            const lW = luma(vec2(texel.x.negate(), 0.0));
            const lR = luma(vec2(texel.x, 0.0));
            const mnL = min(lE, min(min(lN, lS), min(lW, lR)));
            const mxL = max(lE, max(max(lN, lS), max(lW, lR)));
            const amp = sqrt(clamp(min(mnL, float(1.0).sub(mxL)).div(max(mxL, 1e-4)), 0.0, 1.0));
            const w = amp.mul(mix(float(0.0), float(-0.2), strength));
            const sharpL = clamp(lE.add(w.mul(lN.add(lS).add(lW).add(lR))).div(w.mul(4.0).add(1.0)), 0.0, 0.995);
            const targetY = sharpL.mul(sharpL).div(max(float(1.0).sub(sharpL.mul(sharpL)), 1e-4));
            const gain = clamp(targetY.div(rawY), 0.65, 1.5);
            out.assign(vec4(curE.mul(gain), out.a));
          });
        });
      });
      return out;
    })();

  /** DisplayGradeEffect: contrast about mid-grey and saturation in display space, then the edge glow; linear out */
  const grade = (color: N, vignette = false, speed = false): N =>
    Fn(() => {
      const c = pow(clamp(color.rgb, 0.0, 1.0), vec3(1.0 / 2.2)).toVar();
      c.assign(c.sub(0.5).mul(contrast.add(1.0)).add(0.5));
      c.assign(mix(vec3(dot(c, LUMA)), c, saturation.add(ultraSaturation).add(1.0)));
      If(gradeLutMix.greaterThan(0.0), () => {
        // The LUT holds the change, scaled up, about 128/255 (grade-lut.ts); one lookup, at a fixed level
        const at = clamp(c, 0.0, 1.0).mul((lutSpec.size - 1) / lutSpec.size).add(0.5 / lutSpec.size);
        const lutRgb = gradeLutTex.sample(at).level(float(0)).rgb;
        c.addAssign(lutRgb.sub(lutSpec.zero).mul(gradeLutMix.div(lutSpec.deltaScale)));
      });
      If(ultraCurve.greaterThan(0.0).or(ultraVibrance.greaterThan(0.0)), () => {
        // ULTRA_TONE: an S-curve holding 0 and 1 (4c(1-c)(c-pivot) bends the middle, nothing at either end), then vibrance
        const k = clamp(c, 0.0, 1.0).toVar();
        k.assign(clamp(k.add(k.mul(float(1).sub(k)).mul(k.sub(ultraPivot)).mul(ultraCurve.mul(4.0))), 0.0, 1.0));
        const grey = dot(k, LUMA);
        const chroma = max(max(k.r, k.g), k.b).sub(min(min(k.r, k.g), k.b));
        c.assign(mix(vec3(grey), k, float(1).add(ultraVibrance.mul(float(1).sub(clamp(chroma.mul(1.6), 0.0, 1.0))))));
      });
      const r = length(uv().sub(0.5).mul(2.0)).mul(0.70710678);
      if (vignette) c.assign(c.mul(float(1).sub(smoothstep(0.45, 1.0, r).mul(fringe.mul(LENS_FRINGE.vignette)))));
      if (speed) {
        // The corners darken at speed (camera-feel.ts), as WebGL's display grade
        If(speedVignette.greaterThan(0.0), () => {
          c.assign(c.mul(float(1).sub(smoothstep(look.speedVignette.inner, 1.0, r).mul(look.speedVignette.depth).mul(speedVignette))));
        });
      }
      c.assign(mix(clamp(c, 0.0, 1.0), edgeColor, clamp(r.sub(0.62).div(0.38), 0.0, 1.0).mul(0.32).mul(edgeGlow)));
      return vec4(pow(clamp(c, 0.0, 1.0), vec3(2.2)), 1.0);
    })();

  const disposeParts = (chain: Chain, keepScenePass = false) => {
    if (!keepScenePass) {
      chain.scenePass?.dispose();
      chain.scenePass = null;
      chain.scenePassKey = "";
    }
    chain.bloom?.dispose();
    for (const staged of chain.staged) staged.dispose?.();
    chain.aaInput?.dispose?.();
    chain.traa?.dispose();
    chain.traa = null;
    chain.inner = [];
    for (const n of chain.lens) n.dispose();
    chain.lens = [];
    chain.meter?.dispose();
    chain.meter = null;
    chain.ssr?.dispose();
    chain.ssr = null;
    chain.dof?.dispose();
    chain.dof = null;
    chain.ao?.dispose();
    chain.ao = null;
    chain.gi?.dispose();
    chain.gi = null;
    chain.bloom = null;
    chain.staged = [];
    chain.aaInput = null;
  };

  /**
   * (Re)builds a chain's graph for the quality, camera and HDR stage now; a new sample count needs a new scene target.
   * `why` goes to the console under `?profile` (a rebuild costs the next frame its node builds and pipelines)
   */
  /**
   * Rebuilds asked for while a pipeline precompile runs, done once it has finished. A rebuild disposes the chain's
   * scene target and its depth texture, which the precompile's queued pipelines still read their depth format from
   * (Firefox: "Missing required 'format' member of GPUDepthStencilState", each such pipeline failed)
   */
  const deferredBuilds = new Map<Chain, string>();
  const build = (chain: Chain, why: string) => {
    if (chain.key !== "" && compileRunning(renderer)) {
      if (logBuilds && !deferredBuilds.has(chain)) console.info(`[gpu] post chain rebuild waits for a precompile: ${why}`);
      deferredBuilds.set(chain, why);
      return;
    }
    deferredBuilds.delete(chain);
    buildNow(chain, why);
  };
  const flushDeferredBuilds = () => {
    if (deferredBuilds.size === 0 || compileRunning(renderer)) return;
    const pending = [...deferredBuilds];
    deferredBuilds.clear();
    for (const [chain, why] of pending) buildNow(chain, `${why} (after a precompile)`);
  };
  const buildNow = (chain: Chain, why: string) => {
    if (logBuilds) console.info(`[gpu] post chain built: ${why}${chain.main ? "" : " (side screen)"}`);
    const has = stagesFor(chain);
    const useTraa = traaOn(chain);
    const useSsr = has.has("ssr");
    const useGi = has.has("gi");
    const useHits = has.has("hits");
    // TRAA replaces MSAA: the jittered frames are the samples
    // Ultra's OIT draws the scene's see-through surfaces in a second pass sharing this one's depth
    const useOit = has.has("oit");
    const samples = useTraa ? 0 : quality.samples;
    const nextScenePassKey = `${useOit ? 1 : 0}:${useTraa ? 1 : 0}:${useSsr ? 1 : 0}:${useGi ? 1 : 0}:${samples}`;
    // Keep `scenePass` when only downstream post stages (sky clouds/haze, HDR stage, camera, bloom) changed:
    // disposing `scenePass` disposes its render targets, which releases every precompiled scene/OIT pipeline and
    // forces all of them to recompile synchronously on the next draw (19+ s on Las Vegas when skyStage arrived)
    const reuseScenePass = chain.scenePass !== null && chain.scenePassKey === nextScenePassKey;
    disposeParts(chain, reuseScenePass);
    chain.has = has;
    chain.key = structureOf(chain);
    if (chain.main && oneMain(chain)) for (const k of has) kept.add(k);
    /** A stage's switch: whether it draws now (always in the loading warm-up's frame) */
    const drawsNow = (now: (c: Chain) => boolean) => () => priming || now(chain);
    /** A stage's image, read through its switch: off, whoever reads it reads `input` and the stage runs no pass */
    const switched = (stage: Tex, input: Tex, now: (c: Chain) => boolean): Tex =>
      new StageSwitch(stage, input, drawsNow(now)) as unknown as Tex;
    let scenePass: THREE.PassNode;
    if (reuseScenePass) {
      scenePass = chain.scenePass!;
      scenePass.camera = chain.camera;
    } else {
      scenePass = (useOit ? oitPass : pass)(scene, chain.camera, { samples }) as THREE.PassNode;
      pinSize(scenePass, chain);
      if (useOit) {
        const oitOwn = scenePass as unknown as { _oitMRTNode: unknown; _getMRTNode(): unknown; weightNode: unknown };
        if (oitOwn.weightNode === null) {
          if (oitMrt) oitOwn._oitMRTNode = oitMrt;
          else oitMrt = oitOwn._getMRTNode();
        }
        // The see-through render draws from the opaque render's list of the scene (drawing-pipeline.ts)
        const oitFn = (scenePass as unknown as { _oitRenderObjectFunction?: object })._oitRenderObjectFunction;
        const drawing = (renderer as unknown as { drawingPipeline?: unknown }).drawingPipeline;
        if (oitFn && drawing instanceof LcDrawingPipeline) drawing.reuseListFor(oitFn, scene as unknown as THREE.Object3D);
        // Its opaque render draws every opaque draw as three's renderObject does: fixed ones can go in a bundle
        const defaultFn = (scenePass as unknown as { _defaultRenderObjectFunction?: object })._defaultRenderObjectFunction;
        if (defaultFn) markPlainOpaque(defaultFn);
        // OIT switched off: one plain scene pass, every see-through surface blended in it as on High, no second pass
        const own = scenePass.updateBefore.bind(scenePass);
        const plain = THREE.PassNode.prototype.updateBefore;
        const oitNow = drawsNow(oitOn);
        scenePass.updateBefore = (frame: THREE.NodeFrame) => (oitNow() ? own(frame) : plain.call(scenePass, frame));
      }
      if (useTraa || useSsr || useGi) {
        // The resolve reprojects by the velocity; the wet reflections trace from what the mirroring surfaces wrote; the
        // bounce light tints by the surfaces' own colour
        scenePass.setMRT(sceneMrt(useTraa, useSsr, useGi));
        // 8 bits a channel: four half-float outputs would pass WebGPU's 32 bytes per sample
        if (useGi) scenePass.getTexture(ALBEDO_MRT).type = THREE.UnsignedByteType;
        setTargetMrt(scenePass.renderTarget, scenePass.getMRT());
      }
      // PassNode gives its depth the reversed buffer's float format only once the chain first draws: set now, the
      // precompiles that bind this target (the scene's, the mirrors') build the pipelines the frames use
      const depthTexture = scenePass.renderTarget.depthTexture;
      if (renderer.reversedDepthBuffer && depthTexture) depthTexture.type = THREE.FloatType;
      chain.scenePass = scenePass;
      chain.scenePassKey = nextScenePassKey;
    }
    // Ultra's upscaling: the scene and every pass before the resolve at the scene's share of the canvas, each at its
    // own share of that (`base`)
    chain.innerScale = upscaleOn(chain) ? upscaleNow : 1;
    // Points are sized in canvas pixels: drawn into a smaller scene they keep their size on screen
    if (chain.main) POINT_SCALE.value = chain.innerScale;
    const inner = (apply: (scale: number) => void) => {
      chain.inner.push(apply);
      apply(chain.innerScale);
    };
    const innerRtt = (node: unknown) => {
      const rtt = node as { setResolutionScale?: (s: number) => void; getResolutionScale?: () => number };
      if (!rtt.setResolutionScale) return;
      const base = rtt.getResolutionScale?.() ?? 1;
      inner((k) => rtt.setResolutionScale!(base * k));
    };
    inner((k) => scenePass.setResolutionScale(k));
    let sceneColor: Tex = scenePass.getTextureNode("output");
    if (useOit) {
      // The OIT pass's value is its composite (the see-through surfaces summed over the rest); its "output" texture holds
      // the rest alone. The chain samples a texture (round a pixel too), so the composite is drawn into one
      // (from its accumulation targets: drawing the pass node itself would run the scene's draw inside the copy's own)
      const oit = (scenePass as unknown as { _oitRenderTarget: THREE.RenderTarget })._oitRenderTarget;
      const accum = texture(oit.textures[0]) as N;
      const reveal = (texture(oit.textures[1]) as N).r;
      const beauty = sceneColor as N;
      const composite = vec4(mix(accum.rgb.div(max(accum.a, 1e-5)), beauty.rgb, reveal), beauty.a);
      const staged = convertToTexture(composite) as unknown as Tex & { dispose?: () => void; setSize?: (w: number, h: number) => void };
      if (staged.setSize) pinSize(staged as { setSize(w: number, h: number): void }, chain);
      innerRtt(staged);
      chain.staged.push(staged);
      sceneColor = switched(staged, sceneColor, oitOn);
    }
    const sceneDepth = scenePass.getTextureNode("depth");
    let hdr: Tex = sceneColor;
    if (useSsr) {
      const wetTex = scenePass.getTextureNode(WET_MRT);
      const view = uniform(chain.camera.matrixWorldInverse);
      const projInv = uniform(chain.camera.projectionMatrixInverse);
      // The surface's normal in view space, from its world normal (octahedral: wet-mrt.ts). A pixel nothing mirroring
      // wrote (roughness 0: the pass's default) faces the camera: the trace takes a hit only on a surface turned to the
      // ray, and the walls and buildings it finds there wrote no normal
      const viewNormal = (t: THREE.Node<"vec4">) =>
        t.a.greaterThan(0.0).select(normalize(view.mul(vec4(octDecode(t.rg as unknown as THREE.Node<"vec2">), 0)).xyz), vec3(0, 0, 1)) as unknown as THREE.Node<"vec3">;
      const normalNode = sample((at: THREE.Node<"vec2">) => viewNormal(wetTex.sample(at) as unknown as THREE.Node<"vec4">));
      const trace = ssr(sceneColor, sceneDepth, normalNode, {
        metalnessNode: wetTex.b,
        roughnessNode: wetTex.a,
        camera: chain.camera,
      } as never) as unknown as SSRNode;
      inner((k) => (trace.resolutionScale = WET_SSR.scale * k));
      trace.quality.value = WET_SSR.quality;
      trace.maxDistance.value = WET_SSR.maxDistanceM;
      trace.thickness.value = WET_SSR.thicknessM;
      chain.ssr = trace;
      console.info(`[gpu] wet reflections traced at ${Math.round(WET_SSR.scale * 100)}% resolution`);
      const hits = texture(trace.getRenderTarget().texture);
      const reflection = trace.getTextureNode() as unknown as N;
      const near = reference("near", "float", chain.camera) as unknown as THREE.Node<"float">;
      const far = reference("far", "float", chain.camera) as unknown as THREE.Node<"float">;
      const composite = Fn(() => {
        const wet = vec4(wetTex).toVar();
        const out = vec4(sceneColor).toVar();
        If(wet.b.greaterThan(0.0), () => {
          // The trace dims what it finds by (1 + I.R) / 2 = 1 - (N.I)^2: taken back out, the mirror's own share applied.
          // Never by more than 4x: a surface facing the camera (dim under 0.25) mirrors what is behind the camera,
          // which the trace can't find on screen, so a hit there is a neighbour's and must not be blown up
          const nPix = viewNormal(wet).toVar();
          const eye = normalize(getViewPosition(uv(), float(0.5), projInv));
          const ni = dot(nPix, eye);
          const dim = max(float(1).sub(ni.mul(ni)), DIM_FLOOR);
          // Up from the trace's half resolution (WET_SSR.scale): the four texels round the pixel, each weighted by
          // how near it lies, how close its depth is to the pixel's and how alike its surface's facing is, and by
          // whether its ray hit (alpha is the hit's distance, 0 on a miss; a miss's colour is 0). A soft share of hits
          // and the hits' own colour, where a nearest hit-or-miss step drew the reflection's edges in half-resolution
          // stairs. A texel of another surface counts for nothing (no floor): on a part thinner than a texel (a
          // suspension arm) all four are the road's, whose bright hits (lamps) took the arm's whole share
          const z = getViewPosition(uv(), projectionDepth(sceneDepth.sample(uv()).r, near, far), projInv).z.negate().toVar();
          const size = vec2(textureSize(hits) as unknown as THREE.Node<"ivec2">).toVar();
          const f = uv().mul(size).sub(0.5).toVar();
          const base = floor(f).toVar();
          const fr = fract(f).toVar();
          const tol = z.mul(0.03).add(0.05).toVar();
          const wsum = float(0).toVar();
          const hsum = float(0).toVar();
          const csum = vec3(0).toVar();
          for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
            const at = base.add(vec2(i, j)).add(0.5).div(size).toVar();
            const bw = (i === 0 ? float(1).sub(fr.x) : fr.x).mul(j === 0 ? float(1).sub(fr.y) : fr.y);
            const vp = getViewPosition(at, projectionDepth(sceneDepth.sample(at).r, near, far), projInv).toVar();
            // The facing the trace used at this texel (the same bilinear read of the normals), and its own dimming:
            // the hit is divided by what dimmed it, not by the pixel's
            const nTex = viewNormal(wetTex.sample(at) as unknown as THREE.Node<"vec4">).toVar();
            const nt = dot(nTex, normalize(vp));
            const dimTex = max(float(1).sub(nt.mul(nt)), DIM_FLOOR);
            const alike = smoothstep(0.6, 0.9, dot(nTex, nPix));
            const w = bw.mul(max(float(1).sub(abs(vp.z.negate().sub(z)).div(tol)), 0.0)).mul(alike).toVar();
            const t = hits.sample(at) as unknown as N;
            const h = step(1e-4, t.a);
            wsum.addAssign(w);
            hsum.addAssign(w.mul(h));
            csum.addAssign(t.rgb.div(dimTex).mul(w.mul(h)));
          }
          const share = hsum.div(max(wsum, 1e-5));
          // Rough water takes the trace's roughness-blurred copy, as before
          const sharp = csum.div(max(hsum, 1e-5));
          const col = mix(sharp, reflection.rgb.div(dim), smoothstep(0.12, 0.3, wet.a));
          out.assign(vec4(mix(out.rgb, col, share.mul(wet.b)), out.a));
        });
        return out;
      })();
      const staged = convertToTexture(composite) as unknown as Tex & { dispose?: () => void; setSize?: (w: number, h: number) => void };
      if (staged.setSize) pinSize(staged as { setSize(w: number, h: number): void }, chain);
      innerRtt(staged);
      chain.staged.push(staged);
      hdr = switched(staged, hdr, ssrOn);
    }
    if (aoState.on) {
      // Ambient occlusion on the scene's light, before the splashes, the haze and the clouds: three's GTAO at half
      // resolution (it reads the reversed depth through projectionDepth), its noise filtered by a depth-aware box as
      // wide as its noise tile at half resolution, then a depth-aware 3x3 in the composite (the TRAA alone can't
      // settle it at racing speed)
      const node = gtao(sceneDepth, null as never, chain.camera) as unknown as GTAONode;
      inner((k) => (node.resolutionScale = 0.5 * k));
      // The search radius capped on screen as WebGL's is (AO.maxRadiusShare of the frame's height): close to the
      // camera (the car from the chase and cockpit views) a full radius spans most of the screen, too few samples
      // for so wide a search, and the occlusion came out dark and blotchy. Read when the node builds its shader
      const cam = chain.camera as THREE.PerspectiveCamera;
      const focal = uniform(1).onRenderUpdate(() => cam.projectionMatrix.elements[5]);
      const camNear = reference("near", "float", cam) as unknown as THREE.Node<"float">;
      const camFar = reference("far", "float", cam) as unknown as THREE.Node<"float">;
      const viewZ = getViewPosition(uv(), projectionDepth(sceneDepth.sample(uv()).r, camNear, camFar), uniform(cam.projectionMatrixInverse)).z.negate();
      (node as unknown as { radius: unknown }).radius = min(aoRadius, viewZ.mul(2 * AO.maxRadiusShare).div(focal));
      node.scale.value = aoPower();
      node.thickness.value = AO.gtaoThicknessM;
      node.distanceExponent.value = AO.gtaoDistanceExponent;
      node.samples.value = aoState.high ? AO.gtaoSamples : AO.samplesMedium;
      pinSize(node as unknown as { setSize(w: number, h: number): void }, chain);
      chain.ao = node;
      const blurred = convertToTexture(aoBlur((node as unknown as { getTextureNode(): Tex }).getTextureNode(), sceneDepth, chain.camera), null, null, {
        resolutionScale: 0.5,
      } as never) as unknown as Tex & { dispose?: () => void; setSize?: (w: number, h: number) => void };
      if (blurred.setSize) pinSize(blurred as { setSize(w: number, h: number): void }, chain);
      innerRtt(blurred);
      chain.staged.push(blurred);
      const staged = convertToTexture(aoComposite(hdr, sceneDepth, blurred, chain.camera, true)) as unknown as Tex & {
        dispose?: () => void;
        setSize?: (w: number, h: number) => void;
      };
      if (staged.setSize) pinSize(staged as { setSize(w: number, h: number): void }, chain);
      innerRtt(staged);
      chain.staged.push(staged);
      hdr = staged;
    }
    if (useGi) {
      // Ultra's bounce light (SSGI) on the occluded image, before the splashes, the haze and the clouds: traced at half
      // resolution from a half-resolution copy of the image (its brightest lights capped) and normals rebuilt from the
      // depth once (in place of SSGINode's own, rebuilt at every tap), settled by a depth-aware box, then added as
      // the receiving surface's colour times the light it finds
      const cam = chain.camera;
      const projInv = uniform(cam.projectionMatrixInverse);
      const half = { resolutionScale: SSGI.scale } as never;
      const own = <T>(node: T): T => {
        const t = node as unknown as Tex & { dispose?: () => void; setSize?: (w: number, h: number) => void };
        if (t.setSize) pinSize(t as { setSize(w: number, h: number): void }, chain);
        innerRtt(t);
        chain.staged.push(t);
        return node;
      };
      const giNow = drawsNow(giOn);
      const light = own(convertToTexture(vec4(min(finiteRgb((hdr as unknown as N).rgb as unknown as THREE.Node<"vec3">), vec3(SSGI.maxLum)), 1), null, null, half)) as unknown as Tex;
      const normals = own(
        convertToTexture(vec4(getNormalFromDepth(uv(), (sceneDepth as unknown as { value: THREE.Texture }).value as never, projInv) as unknown as THREE.Node<"vec3">, 1), null, null, half)
      ) as unknown as Tex;
      const node = new SSGINode(light, sceneDepth, normals, cam as THREE.PerspectiveCamera);
      inner((k) => (node.resolutionScale = SSGI.scale * k));
      node.sliceCount.value = SSGI.slices;
      node.stepCount.value = SSGI.steps;
      node.radius.value = giTune.radiusM;
      node.thickness.value = SSGI.thicknessM;
      // (three's own scale: its light is a share of the taps that see it)
      node.giIntensity.value = 10;
      (node.useScreenSpaceSampling as unknown as { value: boolean }).value = false;
      pinSize(node as unknown as { setSize(w: number, h: number): void }, chain);
      chain.gi = node;
      const blurred = own(convertToTexture(giBlur(node.getGINode() as unknown as Tex, sceneDepth, cam), null, null, half)) as unknown as Tex;
      // Switched off, none of its passes run (each takes its input into a texture of its own)
      for (const n of [node, light, normals, blurred]) gateUpdates(n as unknown as THREE.Node, giNow);
      const staged = own(convertToTexture(giComposite(hdr, sceneDepth, blurred, scenePass.getTextureNode(ALBEDO_MRT), cam)));
      hdr = switched(staged as unknown as Tex, hdr, giOn);
    }
    if (useHits) {
      // On the ground, before the haze that greys them out with distance; drawn while it rains
      const staged = convertToTexture(rainHits(hdr, sceneDepth, chain.camera)) as unknown as Tex & { dispose?: () => void; setSize?: (w: number, h: number) => void };
      if (staged.setSize) pinSize(staged as { setSize(w: number, h: number): void }, chain);
      innerRtt(staged);
      chain.staged.push(staged);
      hdr = switched(staged, hdr, (c) => hitsOn(c) && rainAmount.value > 0.02);
    }
    // The contact shadows and the mist: one stage, each part switched in its shader, the stage drawn while either draws
    const air: HdrStage | null = has.has("air") ? (c, d, cam) => airStage(c, d, cam, { contact: true, fog: true }) : null;
    const airNow = (c: Chain) => contactOn(c) || (fogOn(c) && fogDensity.value > 1e-6);
    // Ultra's light in the air after the mist (the sun's rays shadow its glow), before the TRAA resolve: the lamps'
    // scattering and the sun's rays are each their own pass, built when the session may need them; the flash is in
    // the stage's last pass. Each switched by what it has to draw now (atmosphere.ts)
    const parts = { volumetric: has.has("vol"), sunrays: has.has("rays"), flash: has.has("flash"), mist: has.has("air") };
    const lit: HdrStage | null =
      parts.volumetric || parts.sunrays || parts.flash
        ? (c, d, cam) =>
            atmo.stage(c, d, cam, parts, chain.staged, (n) => {
              pinSize(n as { setSize(w: number, h: number): void }, chain);
              innerRtt(n);
            })
        : null;
    // The physical sky's clouds and haze on every screen (each side screen marches its own)
    for (const [stage, now] of [
      [skyStage, null],
      [air, airNow],
      [lit, () => atmo.draws],
      [hdrStage, null],
    ] as Array<[HdrStage | null, ((c: Chain) => boolean) | null]>) {
      if (!stage) continue;
      const staged = convertToTexture(stage(hdr, sceneDepth, chain.camera, chain.main)) as unknown as Tex & {
        dispose?: () => void;
        setSize?: (w: number, h: number) => void;
      };
      if (staged.setSize) pinSize(staged as { setSize(w: number, h: number): void }, chain);
      innerRtt(staged);
      chain.staged.push(staged);
      hdr = now ? switched(staged, hdr, now) : staged;
    }
    const beforeResolve = hdr;
    if (useTraa) {
      // On the HDR image before bloom, the clouds and haze included (their edges against the cars resolve with it);
      // TAAU reconstructs the canvas's resolution from a scene drawn below it
      const make = stockTraa && !upscaleOn(chain) ? traa : racingTaau;
      const resolve = make(hdr, sceneDepth, scenePass.getTextureNode("velocity"), chain.camera) as unknown as TRAANode | TAAUNode;
      chain.traa = resolve;
      if (make === racingTaau) console.info(`[gpu] TAAU resolve from ${Math.round(chain.innerScale * 100)}% of the canvas`);
      hdr = (resolve as unknown as { getTextureNode(): Tex }).getTextureNode();
    }
    if (has.has("dof")) {
      const focus = dof(hdr, scenePass.getViewZNode(), focusM, focusRangeM, float(DOF.bokeh)) as unknown as DepthOfFieldNode;
      chain.dof = focus;
      // A texture of the node itself, so the graph runs its passes (its own texture node is a plain texture); in
      // replays filmed from outside
      const focused = passTexture(focus as never, (focus as unknown as { _compositeRT: THREE.RenderTarget })._compositeRT.texture) as unknown as Tex;
      hdr = switched(focused, hdr, dofOn);
    }
    const useBlur = has.has("blur");
    const useFringe = has.has("fringe");
    const useSpeed = has.has("speed");
    // The camera's look on the resolved image; bloom and the sharpening read the image before it
    const seen: N =
      useBlur || useFringe || useSpeed
        ? cameraLook(hdr, useBlur ? scenePass.getTextureNode("velocity") : null, useFringe, useSpeed)
        : (hdr as unknown as N);
    let color: N = seen;
    if (quality.bloom) {
      // A NaN or infinite pixel gives no bloom: the blur spread one into black blocks round the car (#161, #244)
      // The sun's disk held to BLOOM.inputCap: its glow no wider than WebGL's
      const bloomIn = finiteRgb(hdr.rgb as unknown as THREE.Node<"vec3">).toVar();
      const capped = bloomIn.mul(min(float(BLOOM.inputCap).div(max(dot(bloomIn, LUMA), 1e-4)), 1.0));
      const b = bloom(vec4(capped, 1.0), bloomValues.strength, bloomValues.radius, bloomValues.threshold);
      b.smoothWidth = bloomValues.smoothWidth;
      pinSize(b, chain);
      chain.bloom = b;
      color = vec4(screenBlend(seen.rgb as unknown as THREE.Node<"vec3">, b.rgb as unknown as THREE.Node<"vec3">), 1.0);
      if (has.has("lens")) {
        // Ghosts of the lights through the middle, softened; dirt on the lens lit by the bloom; a sideways streak. Each
        // reads the texture its input already draws (the bloom's, the ghosts'): handed the node, three took a full-size
        // copy of it first (a pass each, three a frame)
        const bloomTex = (b as unknown as { getTextureNode(): Tex }).getTextureNode();
        const ghosts = lensflare(bloomTex, {
          threshold: float(LENS.threshold),
          ghostSamples: float(LENS.ghosts),
          ghostSpacing: float(LENS.spacing),
          ghostAttenuationFactor: float(LENS.attenuation),
          ghostTint: vec3(0.8, 0.9, 1.0),
        } as never) as unknown as LensflareNode;
        const ghostsTex = (ghosts as unknown as { getTextureNode(): Tex }).getTextureNode();
        const soft = gaussianBlur(ghostsTex, float(1), 4, { resolutionScale: 0.5 }) as unknown as GaussianBlurNode;
        const streak = gaussianBlur(bloomTex, vec2(2.5, 0), 24, { resolutionScale: 0.25 }) as unknown as GaussianBlurNode;
        for (const n of [ghosts, soft, streak]) pinSize(n as unknown as { setSize(w: number, h: number): void }, chain);
        chain.lens.push(ghosts, soft, streak);
        // Switched off, their passes don't run and what they last drew is left out
        const lensNow = drawsNow(() => Boolean(ultra.lens) && oneMain(chain));
        for (const n of [ghosts, soft, streak]) {
          gateUpdates(n as unknown as THREE.Node, lensNow);
          const input = (n as unknown as { textureNode?: { isRTTNode?: boolean } }).textureNode;
          if (input?.isRTTNode) gateUpdates(input as unknown as THREE.Node, lensNow);
        }
        const softRgb = (soft as unknown as N).rgb;
        // The dirt lit by the bloom and the ghosts, read where it is drawn (three's lensDirt, which takes its light into
        // a full-size texture first and reads it back at the same place: a pass a frame)
        const dirt = lensDirtAt(b.rgb.add(softRgb) as unknown as N, texture(lensDirtTexture()) as unknown as Tex, LENS.dirt);
        const flare = softRgb
          .mul(LENS.flare)
          .add(dirt.rgb)
          .add((streak as unknown as N).rgb.mul(vec3(0.75, 0.85, 1.0)).mul(LENS.streak));
        const lensLight = lensGate.greaterThan(0.5).select(flare, vec3(0)) as unknown as THREE.Node<"vec3">;
        color = vec4(screenBlend(color.rgb as unknown as THREE.Node<"vec3">, lensLight), 1.0);
      }
    }
    let exposure = toneMappingExposure as unknown as N;
    if (has.has("exposure")) {
      chain.meter = makeMeter(scenePass.getTexture("output"));
      // Switched off, the metering isn't dispatched and the exposure is the hand-tuned one
      exposure = (toneMappingExposure as unknown as N).mul(mix(float(1), meterScale() as unknown as THREE.Node<"float">, meterGate)) as unknown as N;
    }
    const toneIn = vec4(rcas(hdr, color)).rgb.mul(ultraGain) as unknown as THREE.Node<"vec3">;
    const toneExposure = exposure as unknown as THREE.Node<"float">;
    chain.pipeline.outputColorTransform = false;
    let display: N;
    if (hdrOut) {
      // GT7's HDR mode in canvas units (SDR white 1): the grade takes the part up to white, the rest is added after
      const canvas = gt7ToneMapping(toneIn, toneExposure, GT7_HDR).mul(GT7_SDR_CORRECTION_FACTOR);
      const graded = grade(vec4(min(canvas, vec3(1.0)), 1.0) as unknown as N, useFringe, useSpeed);
      display = vec4((sRGBTransferOETF(vec4(graded.rgb.add(max(canvas.sub(1.0), vec3(0.0))), 1.0)) as unknown as N).rgb, 1.0) as unknown as N;
    } else {
      const graded = grade(vec4(gt7ToneMapping(toneIn, toneExposure), 1.0) as unknown as N, useFringe, useSpeed);
      display = vec4((sRGBTransferOETF(graded) as unknown as N).rgb, 1.0) as unknown as N;
    }
    // `?velocity-debug` (with the TRAA): the scene's motion vectors in place of the image (red/green: screen x/y,
    // 0.5 still; brighter: faster), to check that everything moving writes its movement
    if (useTraa && velocityDebug) {
      const v = (scenePass.getTextureNode("velocity") as unknown as N).xy.mul(vec2(40, 40));
      chain.pipeline.outputNode = vec4(clamp(v.add(0.5), 0, 1), 0.0, 1.0);
      chain.pipeline.needsUpdate = true;
      return;
    }
    // `?nan-debug`: over the image, the scene pass's non-finite pixels in magenta and those past what half floats hold
    // (60000) in cyan; the same in the image the resolve reads (after the stages before it) in yellow and orange
    if (nanDebug) {
      const flags = (t: Tex) => {
        const rgb = (t as unknown as N).rgb as unknown as THREE.Node<"vec3">;
        return { bad: finiteRgb(rgb).equal(rgb).all().not(), over: max(max(rgb.x, rgb.y), rgb.z).greaterThan(60000) };
      };
      const scene = flags(scenePass.getTextureNode("output"));
      const staged = flags(beforeResolve);
      const mark = scene.bad.select(
        vec3(1, 0, 1),
        scene.over.select(vec3(0, 1, 1), staged.bad.select(vec3(1, 1, 0), staged.over.select(vec3(1, 0.5, 0), display.rgb)))
      );
      chain.pipeline.outputNode = vec4(mark, 1.0);
      chain.pipeline.needsUpdate = true;
      return;
    }
    if (quality.aa && quality.samples === 0 && !useTraa) {
      const aaInput = convertToTexture(display) as unknown as Tex & { dispose?: () => void; setSize?: (w: number, h: number) => void };
      if (aaInput.setSize) pinSize(aaInput as { setSize(w: number, h: number): void }, chain);
      chain.aaInput = aaInput;
      chain.pipeline.outputNode = vec4((fxaa(aaInput) as unknown as N).rgb, 1.0);
    } else {
      chain.pipeline.outputNode = display;
    }
    chain.pipeline.needsUpdate = true;
  };

  const makeChain = (cam: THREE.Camera, isMain = false): Chain => {
    const chain: Chain = {
      camera: cam,
      pipeline: new THREE.RenderPipeline(renderer),
      scenePass: null,
      scenePassKey: "",
      bloom: null,
      main: isMain,
      staged: [],
      aaInput: null,
      sizePx: null,
      traa: null,
      innerScale: 1,
      inner: [],
      ssr: null,
      dof: null,
      ao: null,
      gi: null,
      lens: [],
      meter: null,
      has: new Set(),
      key: "",
    };
    build(chain, "new chain");
    return chain;
  };

  const disposeChain = (chain: Chain) => {
    deferredBuilds.delete(chain);
    disposeParts(chain);
    chain.pipeline.dispose();
  };

  const main = makeChain(camera, true);
  let baseCamera = camera;
  let sides: Chain[] = [];
  const chains = () => (sides.length > 0 ? [main, ...sides] : [main]);

  const setChainCamera = (chain: Chain, next: THREE.Camera) => {
    chain.camera = next;
    if (chain.scenePass) chain.scenePass.camera = next;
    // An HDR stage (the sky's too, on every screen) was made for its camera
    if (hdrStage || skyStage || chain.ssr || chain.dof || chain.ao || chain.gi || chain.has.size > 0)
      build(chain, "camera");
  };

  const sizeChainToView = (chain: Chain, view: PostFxView) => {
    const pr = renderer.getPixelRatio();
    chain.sizePx = { w: Math.max(1, Math.round(view.rect.w * pr * view.scale)), h: Math.max(1, Math.round(view.rect.h * pr * view.scale)) };
  };

  /** Where the main chain's camera was last drawn from, to see a cut (a jump or a turn no car makes in a frame) */
  const lastCamPos = new THREE.Vector3();
  const lastCamQuat = new THREE.Quaternion();
  let lastCam: THREE.Camera | null = null;
  const camPos = new THREE.Vector3();
  const camQuat = new THREE.Quaternion();
  let historyStale = false;
  /** The exposure snaps again on the frame after a cut (watchCut) */
  let meterSnapNext = false;
  /** TRAANode keeps no reset: a history target of another size makes its next frame start from the current image */
  const restartHistory = (chain: Chain) => {
    const history = (chain.traa as unknown as { _historyRenderTarget?: THREE.RenderTarget } | null)?._historyRenderTarget;
    if (history && history.width > 1) history.setSize(1, 1);
  };
  const watchCut = () => {
    if (!main.traa && !main.meter) {
      lastCam = null;
      return;
    }
    const cam = main.camera;
    cam.updateMatrixWorld();
    const pos = camPos.setFromMatrixPosition(cam.matrixWorld);
    const quat = camQuat.setFromRotationMatrix(cam.matrixWorld);
    const cut = lastCam !== cam || pos.distanceTo(lastCamPos) > CUT_JUMP_M || quat.angleTo(lastCamQuat) > CUT_TURN_RAD;
    cutNow = (cut && lastCam !== null) || historyStale;
    if ((cut && lastCam !== null) || historyStale) {
      restartHistory(main);
      // the exposure starts from the new picture too: the meter reads the frame before, so it snaps again on the next
      // frame, the first to read the new camera's picture (snapping on the old one kept a brighter view's baseline
      // and over-exposed the new view while the baseline drifted down)
      meterSnap.value = 1;
      meterSnapNext = true;
    }
    historyStale = false;
    lastCam = cam;
    lastCamPos.copy(pos);
    lastCamQuat.copy(quat);
  };

  /**
   * Each drawn frame: the parts switched inside a stage's shader follow what draws now (the stages' own switches read
   * it as they draw). The loading warm-up's frame switches every part on
   */
  const syncGates = () => {
    contactGate.value = priming || contactOn(main) ? 1 : 0;
    fogGate.value = priming || fogOn(main) ? 1 : 0;
    lensGate.value = !priming && Boolean(ultra.lens) && oneMain(main) ? 1 : 0;
    meterGate.value = priming || (Boolean(ultra.exposure) && oneMain(main)) ? 1 : 0;
    atmo.setGates({ volumetric: priming || volOn(main), sunrays: priming || raysOn(main), flash: priming || flashOn(main) }, priming);
  };

  const fullViewport = new THREE.Vector4();
  const fullScissor = new THREE.Vector4();

  /**
   * Passes that read the scene's image right after it is drawn (addScenePass: the windscreen water's frame copy). Run
   * after the main screen's chain, from its scene pass's target (resolved), as the WebGL composer runs them after its
   * RenderPass; the main chain only, as on WebGL
   */
  const scenePasses: Pass[] = [];
  const drawingSize = new THREE.Vector2();
  const sizeScenePasses = () => {
    renderer.getDrawingBufferSize(drawingSize);
    // A screen of three gets its own share of the canvas
    const w = main.sizePx ? main.sizePx.w : drawingSize.x;
    const h = main.sizePx ? main.sizePx.h : drawingSize.y;
    for (const p of scenePasses) p.setSize(w, h);
  };
  const runScenePasses = () => {
    const target = main.scenePass?.renderTarget;
    if (!target || scenePasses.length === 0) return;
    const prevTarget = renderer.getRenderTarget();
    try {
      for (const p of scenePasses) {
        if (p.enabled) p.render(renderer as unknown as Parameters<Pass["render"]>[0], target as unknown as Parameters<Pass["render"]>[1], null);
      }
    } finally {
      renderer.setRenderTarget(prevTarget);
    }
  };

  return {
    get multisampled() {
      return quality.samples > 0 && !traaOn(main);
    },
    get upscaler() {
      return views === null ? ("temporal" as const) : null;
    },
    setRenderScale(scale: number): void {
      const next = Number.isFinite(scale) && scale < 0.99 ? Math.max(0.25, scale) : 1;
      if (Math.abs(next - upscaleNow) < 1e-4) return;
      const was = upscaleOn(main);
      upscaleNow = next;
      if (!traaOn(main)) return;
      if (stockTraa && upscaleOn(main) !== was) {
        // `?resolve=traa`: Native and upscaled are different resolves
        build(main, "upscale on/off");
        return;
      }
      // Another share, Native included: the passes resized in place, the history kept (it is the canvas's size)
      main.innerScale = upscaleOn(main) ? next : 1;
      POINT_SCALE.value = main.innerScale;
      for (const apply of main.inner) apply(main.innerScale);
      console.info(`[gpu] upscaling from ${Math.round(main.innerScale * 100)}% of the canvas`);
    },
    resetHistory(): void {
      historyStale = true;
      // A cut: the exposure starts from the new picture
      meterSnap.value = 1;
    },
    setUltra(extras: UltraPost): void {
      const keys = new Set([...Object.keys(extras), ...Object.keys(ultra)]) as Set<keyof UltraPost>;
      if ([...keys].every((k) => Boolean(extras[k]) === Boolean(ultra[k]))) return;
      // Metering starts from the image it first sees
      if (extras.exposure && !ultra.exposure) meterSnap.value = 1;
      ultra = { ...extras };
      fringe.value = ultra.aberration ? 1 : 0;
      SHEEN_ON.value = sheenOn() ? 1 : 0;
      aoRadius.value = ultra.occlusion ? ultraAo.radiusM : AO.gtaoRadiusM;
      for (const chain of chains()) if (chain.ao) chain.ao.scale.value = aoPower();
      if (ultra.grade) ultraGain.value.copy(ultraLook.gain);
      else ultraGain.value.set(1, 1, 1);
      ultraSaturation.value = ultra.grade ? ultraLook.saturation : 0;
      syncUltraTone();
      setGhostRim(Boolean(ultra.outline));
      if (!ultra.dither) setOcclusionDither(null);
      // Out of Ultra: the stages it kept go with the next build
      if (!Object.values(ultra).some(Boolean)) kept.clear();
      // Only the main chain runs them (one screen). A rung taken switches its stage off: no rebuild
      refresh(main, "ultra extras");
    },
    setSpeedFx(vignette: number, blur: number, armed: boolean): void {
      speedVignette.value = Number.isFinite(vignette) ? Math.min(1, Math.max(0, vignette)) : 0;
      radialBlur.value = Number.isFinite(blur) ? Math.min(1, Math.max(0, blur)) : 0;
      if (armed !== speedArmed) {
        speedArmed = armed;
        refresh(main, "speed effects");
      }
    },
    setCameraFx(view: PostCameraFx): void {
      setOcclusionDither(ultra.dither && view.tv && view.target && views === null ? { eye: view.eye ?? view.target, target: view.target } : null);
      onboardNow = view.onboard;
      stillNow = view.reducedMotion;
      if (Number.isFinite(view.focusM) && view.focusM > 0) {
        focusM.value = view.focusM;
        focusRangeM.value = Math.max(DOF.minRangeM, view.focusM * DOF.rangeShare);
      }
      // Depth of field in replays filmed from outside: onboard the car is at the lens (no focus to pull)
      const dofWanted = view.replay && !view.onboard;
      if (dofWanted !== replayNow) {
        replayNow = dofWanted;
        refresh(main, "replay focus");
      }
    },
    setAtmosphere(next: PostAtmosphere): void {
      sunDir.value.copy(next.sunDir);
      sunColor.value.copy(next.sunColor);
      skyColor.value.copy(next.skyColor);
      fogDensity.value = Number.isFinite(next.density) ? Math.max(0, next.density) : 0;
      fogHeightM.value = next.heightM;
      fogGroundY.value = next.groundY;
      atmo.setScatter(next.scatter ?? 0);
      const sunL = next.sunColor.r * 0.2126 + next.sunColor.g * 0.7152 + next.sunColor.b * 0.0722;
      const skyL = next.skyColor.r * 0.2126 + next.skyColor.g * 0.7152 + next.skyColor.b * 0.0722;
      sunShare.value = sunL > 1e-4 ? sunL / (sunL + skyL * 3) : 0;
      // The mist's stage is built with Ultra's fog, its part switched on while the air has any
      if (fogDensity.value > 1e-6) misty = true;
    },
    setVolumeLights(lights: PostVolumeLights): void {
      if (!ultra.volumetric || views !== null) return;
      atmo.setLights(lights, main.camera);
      if (lamplit || atmo.lightCount === 0) return;
      lamplit = true;
      // (its stage is built with the rung: nothing to rebuild)
      refresh(main, "first lamps in the air");
    },
    setLightningFlash(level: number, toward: THREE.Vector3 | null): void {
      atmo.setFlash(level, toward);
    },
    warmStages(draw: () => void): void {
      priming = true;
      try {
        draw();
      } finally {
        priming = false;
        syncGates();
      }
    },
    oitPass() {
      const pass = main.scenePass as unknown as { _oitRenderTarget?: THREE.RenderTarget; _getMRTNode?: () => unknown } | null;
      if (!pass?._oitRenderTarget || !pass._getMRTNode || !oitOn(main)) return null;
      return { target: pass._oitRenderTarget, mrt: pass._getMRTNode() };
    },
    get volumetricActive() {
      return volOn(main);
    },
    /** How many lights the scattering traces now (`?profile`: window.__lcPostFx) */
    get volumeLightCount() {
      return atmo.lightCount;
    },
    setReflective(on: boolean): void {
      // Once on, kept for the session. Its stage is in the chain already (wantedStages): it starts drawing, nothing
      // is built
      if (!on || reflective) return;
      reflective = true;
    },
    setRain(intensity: number, light: number): void {
      rainAmount.value = Number.isFinite(intensity) ? Math.min(1, Math.max(0, intensity)) : 0;
      rainLight.value = Number.isFinite(light) ? Math.max(0, light) : 0;
      // A storm's rain builds the lightning's flash on the sky once (before the first flash: no hitch on it)
      // (their stages are built with Ultra's lightning and splashes, switched on by the rain)
      if (!stormy && rainAmount.value >= LIGHTNING.fromRain) stormy = true;
      if (!rained && rainAmount.value > 0.02) rained = true;
    },
    get composer() {
      // The loading warm-up draws the scene into this target to build its pipelines (a gentle start only)
      return { inputBuffer: main.scenePass?.renderTarget ?? null } as unknown as EffectComposer;
    },
    bloomValues,

    render(dtSeconds: number): void {
      if (Number.isFinite(dtSeconds) && dtSeconds > 0) {
        lastDt = Math.min(0.1, Math.max(1 / 360, dtSeconds));
        fogTime.value = (fogTime.value + lastDt) % 3600;
      }
      if (rained && Number.isFinite(dtSeconds) && dtSeconds > 0) rainTime.value = (rainTime.value + Math.min(0.1, dtSeconds)) % 3600;
      flushDeferredBuilds();
      if (sky) {
        sky.tick(dtSeconds);
        // The clouds and the haze come and go with the preset and the weather: the main chain is rebuilt then
        const next = sky.hdrStage;
        if (next !== skyStage) {
          skyStage = next;
          for (const chain of chains()) build(chain, "sky stage");
        }
      }
      if (edgeGlowSinceMs !== null) edgeGlow.value = edgeGlowSteady ? 1 : edgeGlowLevel(performance.now() - edgeGlowSinceMs);
      // The chains draw to the canvas: a target left bound (a precompile's, the warm-up's) would have the output read
      // and write the scene pass's own texture, and MRT outputs left bound don't match the canvas
      if (renderer.getRenderTarget() !== null) renderer.setRenderTarget(null);
      if (renderer.getMRT() !== null) renderer.setMRT(null);
      // The scene's textures a little sharper while the TAA resolve gathers them (mip-bias.ts), none without it
      mipBias.value = !views && main.traa ? Math.log2(Math.max(0.25, main.innerScale)) + mipBiasTaa : 0;
      SHEEN_ON.value = sheenOn() ? 1 : 0;
      if (!views) {
        watchCut();
        // The sun's rays: where the sun is on screen now. The first low sun builds their stage, wherever the camera
        // looks (a sun low from the start: the loading warm-up's frame; turning toward it held a frame ~0.7-0.9 s)
        atmo.update(main.camera, Boolean(main.traa));
        if (!lowSun && (atmo.raysWanted || atmo.raysPossible)) {
          lowSun = true;
          // (its stage is built with the rung: nothing to rebuild)
          refresh(main, "first low sun");
        }
        syncGates();
        // No blur onboard, under reduced motion, or across a cut; the same smear at any frame rate
        blurScale.value = main.traa && blurOn(main) && !onboardNow && !stillNow && !cutNow ? (MOTION_BLUR.shutter * MOTION_BLUR.refDtS) / lastDt : 0;
        if (main.meter && meterGate.value > 0.5) {
          meterDt.value = Math.min(0.25, Math.max(0, dtSeconds));
          meterFrame.value = (meterFrame.value + 1) % 4096;
          renderer.compute(main.meter);
          meterSnap.value = meterSnapNext ? 1 : 0;
          meterSnapNext = false;
        }
        main.pipeline.render();
        runScenePasses();
        return;
      }
      renderer.getViewport(fullViewport);
      renderer.getScissor(fullScissor);
      const scissorWas = renderer.getScissorTest();
      const autoClearWas = renderer.autoClear;
      const pr = renderer.getPixelRatio();
      const order: Array<[Chain, PostFxView]> = [[main, views[1]]];
      if (sides[0]) order.push([sides[0], views[0]]);
      if (sides[1]) order.push([sides[1], views[2]]);
      try {
        order.forEach(([chain, view], i) => {
          const { x, y, w, h } = view.rect;
          // The WebGPU renderer's viewport is from the top left on both its backends (its WebGL2 backend turns it over)
          const top = y;
          // A quarter pixel in keeps neighbouring screens on the same device-pixel seam (three floors x pixel ratio)
          const vx = (Math.round(x * pr) + 0.25) / pr;
          const vy = (Math.round(top * pr) + 0.25) / pr;
          const vw = (Math.round(w * pr) + 0.25) / pr;
          const vh = (Math.round(h * pr) + 0.25) / pr;
          renderer.setViewport(vx, vy, vw, vh);
          renderer.setScissor(vx, vy, vw, vh);
          renderer.setScissorTest(true);
          // A WebGPU clear takes the whole canvas whatever the scissor: only the first screen clears it
          renderer.autoClear = i === 0;
          chain.pipeline.render();
        });
      } finally {
        renderer.autoClear = autoClearWas;
        renderer.setViewport(fullViewport);
        renderer.setScissor(fullScissor);
        renderer.setScissorTest(scissorWas);
      }
      runScenePasses();
    },

    setSize(width: number, height: number): void {
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== width || size.y !== height) renderer.setSize(width, height);
      if (!views) {
        main.sizePx = null;
        sizeScenePasses();
        return;
      }
      sizeChainToView(main, views[1]);
      sides.forEach((chain, i) => sizeChainToView(chain, views![i === 0 ? 0 : 2]));
      sizeScenePasses();
    },

    setViews(next: [PostFxView, PostFxView, PostFxView] | null): void {
      if (!next) {
        if (!views) return;
        for (const chain of sides) disposeChain(chain);
        sides = [];
        views = null;
        main.sizePx = null;
        setChainCamera(main, baseCamera);
        // One picture again: the main chain takes Ultra's TRAA back
        if (Object.values(ultra).some(Boolean)) build(main, "one screen");
        sizeScenePasses();
        return;
      }
      const wasOne = views === null;
      views = next;
      // Three screens: the main chain gives up Ultra's TRAA (the side screens' cameras are their own)
      if (wasOne && Object.values(ultra).some(Boolean)) build(main, "three screens");
      if (main.camera !== next[1].camera) setChainCamera(main, next[1].camera);
      for (const [i, viewIndex] of [[0, 0], [1, 2]] as const) {
        let chain = sides[i];
        if (!chain) {
          chain = makeChain(next[viewIndex].camera);
          sides[i] = chain;
        } else if (chain.camera !== next[viewIndex].camera) {
          setChainCamera(chain, next[viewIndex].camera);
        }
        sizeChainToView(chain, next[viewIndex]);
      }
      sizeChainToView(main, next[1]);
      sizeScenePasses();
    },

    setCamera(next: THREE.Camera): void {
      baseCamera = next;
      if (!views && main.camera !== next) setChainCamera(main, next);
    },

    setAo(on: boolean, high: boolean): void {
      if (on === aoState.on && high === aoState.high) return;
      aoState = { on, high };
      for (const chain of chains()) build(chain, "occlusion");
    },

    setQuality(q: "low" | "medium" | "high", msaa = true, bloomOn = q === "high" && msaa): void {
      const next = { samples: look.postSamples(q, msaa, touch), bloom: bloomOn && q === "high", aa: look.postAntiAlias(q, msaa, touch) };
      if (next.samples === quality.samples && next.bloom === quality.bloom && next.aa === quality.aa) return;
      quality = next;
      for (const chain of chains()) build(chain, "quality");
    },

    setHdrStage(stage: HdrStage | null): void {
      if (stage === hdrStage) return;
      hdrStage = stage;
      for (const chain of chains()) build(chain, "hdr stage");
    },

    addScenePass(pass: Pass): void {
      if (scenePasses.includes(pass)) return;
      pass.setRenderer(renderer as unknown as Parameters<Pass["setRenderer"]>[0]);
      scenePasses.push(pass);
      sizeScenePasses();
    },
    // WebGPU's physical sky (webgpu/physical-sky.ts): its stage goes in front of the main chain's bloom
    setClouds(next): void {
      if ("isNodePhysicalSky" in next) sky = next;
    },

    setSharpness(amount: number): void {
      sharpness.value = Math.min(1, Math.max(0, amount));
    },

    setEdgeGlow(color: string | null): void {
      if (color === null) {
        edgeGlowSinceMs = null;
        edgeGlow.value = 0;
        return;
      }
      const rgb = hexColor(color);
      if (rgb) edgeColor.value.copy(rgb);
      edgeGlow.value = 1;
      edgeGlowSinceMs = performance.now();
      edgeGlowSteady = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    },

    setGradeLut(lut: THREE.Data3DTexture, mixNow: number): void {
      if (gradeLutTex.value !== lut) gradeLutTex.value = lut as unknown as THREE.Texture;
      gradeLutMix.value = Number.isFinite(mixNow) ? Math.min(1, Math.max(0, mixNow)) : 0;
    },

    setNightShare(share: number): void {
      const k = Math.min(1, Math.max(0, share));
      contrast.value = look.contrast + (look.contrastNight - look.contrast) * k;
      nightShareNow = k;
      syncUltraTone();
    },

    setSunGlare(glare: number): void {
      bloomValues.threshold.value = sunGlareBloomThreshold(BLOOM.threshold, glare);
    },

    dispose(): void {
      // The passes are their owners' to dispose (as the WebGL composer's scene passes are the session's)
      scenePasses.length = 0;
      for (const chain of chains()) disposeChain(chain);
      atmo.dispose();
      dirtTexture?.dispose();
      dirtTexture = null;
      sides = [];
      views = null;
    },
  };
}
