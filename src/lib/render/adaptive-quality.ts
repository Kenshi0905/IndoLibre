/**
 * Automatic quality (Settings > Display > Graphics): when the frames stay slow while driving, the graphics step down,
 * one knob at a time, on top of what the player chose. A phone that heats up after a few minutes (the iPhone 11 report:
 * smooth, then stuttering after 4-5 minutes) slows its chip down; this gives the frames back their time.
 *
 * Nothing here touches the simulation: only the renderer's settings change, so physics timing, lap validity and the
 * online sync are as they were. The saved settings are never written either: the steps are an overlay, gone when the
 * player picks other graphics or the session ends.
 *
 * The ladder, cheapest to see first, each rung chosen from the costs measured on 14 Nov 2026 (Medium on an M4 Max
 * emulating a phone): sun shadows 2.6-5 ms, MSAA 2.3-4.9 ms, the reflection probe's prefilter dropping a frame every
 * few frames; and the CPU's rungs (CPU_RUNGS: 3, 5 and 8) from the draw calls measured on 5 Dec 2026 (see CPU-bound
 * below). None of the rungs recompiles a shader (switching the shadows off would, for every lit material, so the ladder
 * stops short of it): a step costs at most a frame or two.
 *  1-2. Render resolution 85 %, then 70 % of the player's (pixels: -28 %, -51 %), never under the player's Lowest
 *       resolution (see `scaled` below)
 *  3.   Slower mirrors: the live mirrors (the HUD mirror, the wing mirrors) every second drawn frame at any frame rate,
 *       where under about 42 fps they draw every frame (mirror-clock.ts), and a shorter rear view (150 m, not 300; the
 *       wing mirrors 140, not 250; the HUD mirror's picture at three-quarter size): the cars behind stay, the far side
 *       of the circuit goes to sky. Not on the ladder when no live mirror can draw (the HUD mirror off and Graphics >
 *       Mirrors off: PlanOptions.skip)
 *  4.   Live car reflections off (the cars keep the sky's; the probe's spike frames go)
 *  5.   Simpler distant cars: the AI cars onto their one-draw far level from 220 px of a car's length on screen (110
 *       on Low and Medium, 72 on High: half the distance or less), drawn from the instanced pool from 9 m (18 m
 *       before), and half the smoke and debris (visual-fx.ts)
 *  6.   MSAA and bloom off
 *  7.   Sun shadow maps at half resolution per side and half the reach (a quarter of the texels; the shadows stay)
 *  8.   Shorter draw distance: the trees and shrubs nearer and thinner, no crowds (scenery-instances.ts)
 *  9.   Sharp Low off (Low's 1x pixel-ratio cap again), when the Lowest resolution allows it
 * A rung that would change nothing for the chosen preset (Low has no reflections, MSAA or sun shadows), or that the
 * Lowest resolution rules out, is not on its ladder: the governor's "floor" (every rung on) is then reached sooner.
 * Low's ladder: 85 %, 70 %, the mirrors, the distant cars, the draw distance, then Sharp Low when it is on.
 *
 * GPU-bound or CPU-bound (desktops with a GPU timer, gpu-layer.ts): at each step the GPU's median ms per frame over the
 * slow seconds says which side made them slow (frameBound). The rung taken next is then the first not yet taken that
 * helps that side, the rest keep their order (orderForBound; the rungs already taken stay where they are, so a level
 * still names the same plan):
 *   - GPU-bound (the GPU alone near the budget): resolution, then MSAA and bloom: the per-pixel work. (The clouds,
 *     once ported to WebGPU, belong here too: their ray march is per pixel.)
 *   - CPU-bound (the GPU idle half the budget while the frames run late): the CPU's rungs, the car reflections and
 *     the shadows, in the ladder's order (on Low: the mirrors, the distant cars, the draw distance, then the
 *     resolution). Each takes draw calls off the CPU: the mirrors and the probe draw the scene again, the shadow
 *     cascades its casters, a near AI car is ~60 draws, the trees a draw per tile. Resolution and MSAA do nothing for
 *     the CPU.
 *     Measured 5 Dec 2026 (M4 Max, CPU throttled 4x and 6x, an AI race of 15 GT3s from the back on the T-cam, each
 *     change against none in alternating 2 s windows, medians of 12 pairs; _perf-measure/perf-cpu-rungs): the HUD
 *     mirror is the costliest pass after the main view, 4.3-4.8 ms a frame on Medium at 36-38 fps and 7.4-8.7 ms on
 *     Low at 24-29 fps, where it draws every frame. The mirrors at half rate: Medium +3.5 fps, Low +5.3 (2.2-4.2 ms
 *     less in them); their view to 120 m: 0.4-1.2 ms less, a third of their draws; the far level at twice the size:
 *     8-18 fewer draws in the main view at 4x (+0.2 to +1.6 fps), none in Low's 6x runs. All three on top of the old
 *     floor: Medium 39-41 fps to 43-44, Low 26-29 to 32-34. Low over 49 fps draws its mirrors every second frame
 *     already, and gains about 1 fps. #381's case, Low at 50 % with a Lowest resolution of 60 % (no rung at all
 *     before: "lowered: nothing"), 11 AI Sciroccos at Norisring at 1366 x 768, 6x: 23 fps to 30, the HUD mirror
 *     9.8 ms a frame to 3.8. (The rungs as they are reach a little less far in the mirrors, 150/140 m, and go further
 *     with the cars: the pool from 9 m and half the smoke and debris.)
 *     What else would help is not on the ladder: fewer draws in the main view (the circuit's merged meshes are ~105
 *     of Low's 170-270), and the simulation's own share (the sim worker).
 * Without a timer, with an unclear reading, or on a touch device (whose order keeps the image sharp first, and which
 * runs no timer outside `?perf=1`), the order is exactly the one above. Only the order changes: when to step (the
 * percentile, the thresholds, the grace periods) does not.
 *
 * When: once a second the frames drawn in that second are judged against the frame budget (16.7 ms, or 33.3 ms with
 * the 30 fps cap, or the screen's own rate when the system holds it lower). A second is slow when its 90th percentile
 * is over 1.3 x the budget: on a 60 Hz screen, where a late frame waits for the next vsync, that is more than one frame
 * in ten missing its vsync (the stutter players see), while one hitch a second (a garbage collection) is not. Not 1.25:
 * under the 30 fps cap a 120 Hz screen puts a frame that is one of its vsyncs late at 41.7 ms, exactly 1.25 x 33.3. An
 * 8 ms slip barely shows, and in a throttled headless run all five steps for it bought 29 fps against 27.5. Three slow
 * seconds in a row step down once. Nothing is judged in the first 20 s on track (shader and texture warm-up), for 5 s
 * after a step (it may hitch itself) or 3 s after a pause, a menu, a hidden tab or a replay.
 *
 * Hysteresis, going back up (desktop): after STEP_UP.holdMs of judged seconds that are all fine (the 90th percentile
 * within 1.1 x the budget) and, where a reading says so, with room to spare (STEP_UP.headroomShare of the budget on
 * the GPU timer and on the page's own work), the last rung taken comes back, one at a time. Never past the player's
 * own settings: the ladder's top is what they chose. A frame rate at its vsync shows no headroom, so the guard against
 * flipping is memory: a step down within STEP_UP.flapMs (2 min) of a step up doubles the wait before the next one, and after
 * STEP_UP.maxFlaps such returns the session stays where it is. Touch screens never step back up within a session: a
 * phone that cooled while running lighter would heat up again at full quality and stutter again (the iPhone 11 report),
 * and a step back up every few minutes is exactly the oscillation to avoid there.
 * The next session (a new circuit, a reload) starts on the player's own settings again, or one rung better than the
 * last one ended when that was less than 10 minutes ago (a phone is likely still warm). Changing the graphics by hand
 * starts over too.
 *
 * Resolution steps (and Ultra's upscaling steps) wait STEP_DOWN.resolutionGraceMs after driving starts in a session (a
 * renderer swap builds a new session) or after the player changes the graphics: a stall's frames there read as
 * GPU-bound (the owner's "upscaling from 77 %" then "from 100 %" at an Ultra start). Without a GPU timer (desktop
 * WebGL) the page's own work per frame stands in for the CPU's side (workBound): over CPU_WORK_BOUND_SHARE of the
 * budget is a CPU-bound reading, and a resolution step is refused on it as on the timer's.
 *
 * Ultra (beta, desktops with WebGPU): High's plan drawn on the WebGPU renderer, plus Ultra's own extras. Its ladder
 * takes the extras away first (ULTRA_EXTRAS, ahead of every other rung whatever the GPU timer says), then goes on
 * down exactly as High's does. Ultra's TRAA (in place of MSAA) is no extra: it costs about what MSAA does, and the
 * anti-aliasing rung takes it away with MSAA.
 *
 * Ultra's upscaling (WebGPU, PlanOptions.upscale): the scene draws at a share of the canvas (UPSCALE_SCALE) and the
 * TRAA resolve upscales it (three's TAAU). The ladder steps the upscaling down among the extras (ULTRA_LADDER): Native
 * to Quality first, then the lens (it costs more than the next step saves), then Quality to Balanced (UPSCALE_RUNGS),
 * then the other extras. While the resolve upscales, the anti-aliasing rung keeps it (dropping it would draw every
 * canvas pixel again) and takes bloom alone.
 *
 * Compute Pressure (cpu-pressure.ts, Chromium on desktop and Android): the CPU's own word, serious or critical, is an
 * early sign of heat or throttling. It never steps down on its own: a slow second is still a slow second by the same
 * test. It only shortens the run of them that steps down (STEP_DOWN.pressureSlowWindows: two under serious, one under
 * critical, three as ever otherwise). And it never steps up: a session starting soon after the last one stepped down
 * starts one rung better only when the CPU has not been serious or critical for STEP_DOWN.pressureCoolMs (nominal or
 * fair for a while); while it is hot, at the level the last one ended on. Without an observer (Safari, Firefox, iOS)
 * nothing changes.
 *
 * Two steps do compile, once (measured 29 Nov 2026, M4 Max): Native to Quality builds the TAAU chain (about 1.7 s the
 * first time; Quality to Balanced resizes in place, no hitch), and on desktop WebGL the first resolution step from
 * 100 % builds the EASU pass and the terminal pass's off-screen variant (one frame of about 165 ms; later steps none).
 */

import type { CpuPressureState } from "./cpu-pressure";
import { lightingOn } from "./lighting-look";

export type GraphicsQuality = "low" | "medium" | "high" | "ultra";

/** The preset the render code draws: Ultra draws High's (its extras ride on the plan's own fields) */
export type RenderQuality = Exclude<GraphicsQuality, "ultra">;

/** The preset the render code draws for a player's choice: High for Ultra, the choice otherwise */
export function renderQuality(quality: GraphicsQuality): RenderQuality {
  return quality === "ultra" ? "high" : quality;
}

/**
 * Ultra's upscaling (WebGPU): the share of the canvas the scene, its occlusion, reflections, clouds and air draw at
 * (per axis) before the temporal resolve upscales it to the canvas; the bloom, lens, grade and HUD stay at the canvas's.
 * Native is TRAA at full size. Quality, Balanced and Performance are the usual 1.3x, 1.5x and 2x upscales
 */
export type UpscaleMode = "native" | "quality" | "balanced" | "performance";
export const UPSCALE_MODES: readonly UpscaleMode[] = ["native", "quality", "balanced", "performance"];
export const UPSCALE_SCALE: Record<UpscaleMode, number> = { native: 1, quality: 0.77, balanced: 0.67, performance: 0.5 };
/**
 * The upscaling Ultra starts on: Native. Ultra's frames are mostly held by the CPU (draw calls), where drawing fewer
 * pixels buys nothing and the upscale only softens the image; the ladder steps to Quality and Balanced on frames the
 * GPU holds (orderForBound)
 */
export const UPSCALE_DEFAULT: UpscaleMode = "native";

/** `?upscale=<mode>` overrides the player's (for A/B measuring) */
function upscaleOverride(): UpscaleMode | null {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("upscale");
  return (UPSCALE_MODES as readonly string[]).includes(v ?? "") ? (v as UpscaleMode) : null;
}

/** How the renderer is set up: the preset, and the knobs the step-down turns down on top of it */
export interface RenderPlan {
  /** The preset drawn (Ultra draws High's) */
  quality: RenderQuality;
  /**
   * Chosen as Ultra: High's plan plus Ultra's extras. Each extra (a Phase 3 effect on the WebGPU renderer) gets its own
   * field here, on in Ultra's preset plan, and a rung in ULTRA_EXTRAS that turns it off
   */
  ultra?: boolean;
  /**
   * Ultra: TRAA in place of MSAA (WebGPU post chain; `?ultra-traa=off` leaves it out). It costs about what MSAA does,
   * so it is no extra on the ladder: the anti-aliasing rung takes it away with MSAA
   */
  traa?: boolean;
  /**
   * Ultra on WebGPU: the upscaling while the TRAA resolve runs (UpscaleMode). Absent where the renderer can't upscale
   * (no upscale rungs then)
   */
  upscale?: UpscaleMode;
  /**
   * Ultra extras (each its own rung in ULTRA_EXTRAS, and `?ultra-<name>=off` leaves it out; ULTRA_EXTRA_NAMES):
   * `cascades`: four sun shadow cascades reaching 700 m instead of two reaching 250 m
   */
  cascades?: boolean;
  /** Ultra: every circuit lamp and every car's headlights as real lights (clustered), in place of the pools and beams */
  lamps?: boolean;
  /** Ultra: auto exposure (tunnels, shade), metered on the GPU (webgpu/post.ts AUTO_EXPOSURE) */
  exposure?: boolean;
  /** Ultra: lens flare ghosts, lens dirt and streaks off the bloom (webgpu/post.ts LENS) */
  lens?: boolean;
  /** Ultra: the player's headlight as one shaped low beam casting a shadow (webgpu/headlight-beam.ts) */
  beams?: boolean;
  /**
   * Ultra: screen-space reflections in the wet road and the circuit's water (webgpu/post.ts WET_SSR), in place of the
   * probe's view
   */
  ssr?: boolean;
  /** Ultra: rain splashing on the ground round the camera (webgpu/post.ts RAIN_HITS) */
  splashes?: boolean;
  /**
   * Ultra: rain on the glass v2 (webgpu/rain-glass.ts): the windscreen's drops simulated on the GPU, focus blur, the
   * lights' streaks at night, edge mist, dirt and bugs, and the visor's tear-offs
   */
  glass?: boolean;
  /**
   * Ultra: particles on the GPU (webgpu/gpu-particles.ts, ultra-particles.ts): thicker smoke lit by the sun, spray,
   * dust and bouncing gravel, sparks lighting the road, exhaust flames, brake steam, the other cars' smoke and dirt
   */
  particles?: boolean;
  /**
   * Ultra: order-independent transparency (webgpu/post.ts, three's OITPassNode): smoke, spray and glass layer
   * correctly whatever order they are drawn in
   */
  oit?: boolean;
  /** Ultra: rings and splashes where the cars' wheels run through standing water (webgpu/wet-wakes.ts) */
  wakes?: boolean;
  /** Ultra: the circuit's harbour, lakes and ponds as moving water (webgpu/water.ts) */
  water?: boolean;
  /** Ultra: the denser, further grandstand crowd (crowds.ts); High's crowd once the rung takes it */
  crowds?: boolean;
  /** Ultra: sunlit volumetric fog (morning mist, rain haze; webgpu/post.ts FOG) */
  fog?: boolean;
  /** Ultra: depth of field in replays, focused on the followed car (webgpu/post.ts DOF) */
  dof?: boolean;
  /** Ultra: motion blur from the TRAA's velocity, outside views and replays only (webgpu/post.ts MOTION_BLUR) */
  blur?: boolean;
  /** Ultra: screen-space contact shadows toward the sun (webgpu/post.ts CONTACT) */
  contact?: boolean;
  /** Ultra: trackside objects between a TV camera and the car fade out in a dither (webgpu/occlusion-dither.ts) */
  dither?: boolean;
  /** Ultra: a glowing rim on the best-lap ghost (webgpu/ghost-rim.ts) */
  outline?: boolean;
  /** Ultra: a faint lens fringe (chromatic aberration) and vignette (webgpu/post.ts LENS_FRINGE) */
  aberration?: boolean;
  /** Ultra: a moon in the night sky, lighting the clouds (webgpu/physical-sky.ts) */
  moonlight?: boolean;
  /** Ultra: Ultra's own warmer, brighter look (webgpu/post.ts ULTRA_GRADE); its rung is the last step to High */
  grade?: boolean;
  /** Ultra: ruts the cars dig in the gravel traps, read by the gravel's surface detail (offroad-map.ts) */
  ruts?: boolean;
  /** Ultra: grass blades along the road's edges that the cars flatten (webgpu/grass-blades.ts) */
  grass?: boolean;
  /** Ultra: the trees and shrubs drawn in detail further out (scenery-instances.ts ULTRA_REACH) */
  reach?: boolean;
  /** Ultra: signs, marker boards and marshals' vests shine back in the headlights (webgpu/retroreflection.ts) */
  retro?: boolean;
  /** Ultra: the lamps' and headlights' beams scattering in the air at night and in rain (webgpu/atmosphere.ts VOLUMETRIC) */
  volumetric?: boolean;
  /** Ultra: the low sun's rays through trees, grandstands and clouds (webgpu/atmosphere.ts SUNRAYS) */
  sunrays?: boolean;
  /** Ultra: lightning flashes in a storm, visual only (lightning-schedule.ts, storm-lightning.ts) */
  lightning?: boolean;
  /**
   * Ultra: covered places look covered (probe-grid.ts): the sky's light dimmed under roofs, in tunnels and garages,
   * their own lamps and the light bounced in off sunlit surfaces. Medium and High draw it too off touch screens (it
   * costs two texture reads per lit pixel; the bake runs on a worker after load), with no rung; on Ultra the rung fades it out
   */
  probes?: boolean;
  /**
   * Ultra: sharper sun shadows near the camera (golden-hour-environment.ts ULTRA_NEAR_SHADOWS): with the sun high (two
   * cascades), a tighter near cascade in a larger map
   */
  nearShadows?: boolean;
  /** Ultra: screen-space bounce light (webgpu/post.ts SSGI, three's SSGINode): sunlit tarmac, kerbs and walls onto the cars */
  ssgi?: boolean;
  /** Ultra: screen-space reflections on dry surfaces (webgpu/wet-mrt.ts SHEEN): car paint and metal, a faint sheen on the road */
  sheen?: boolean;
  /** Ultra: deeper ambient occlusion (webgpu/post.ts ULTRA_AO): a wider GTAO search, a stronger power */
  occlusion?: boolean;
  /** Multiplies the device pixel ratio after the preset's own cap */
  renderScale: number;
  /** The live car reflections (the probe); off on Low */
  reflections: boolean;
  /**
   * Hardware MSAA (High off touch screens). Low, Medium and touch screens anti-alias with FXAA instead whatever this
   * says (golden-hour-environment.ts postAntiAlias), so their ladders have no "anti-aliasing off" rung: it would take
   * the FXAA's fraction of a millisecond and leave every edge bare
   */
  msaa: boolean;
  /** Bloom post-processing (High only; stays on even when MSAA is disabled on touch screens) */
  bloom: boolean;
  /** The sun's cascaded shadow maps: full resolution, half per side, or none (Low) */
  shadows: "full" | "half" | "off";
  /**
   * Screen-space ambient occlusion (lighting-look.ts AO): Medium and High off touch screens. The "lighter shadows"
   * rung takes it away with the soft shadows. `?light-ao=off` leaves it out
   */
  ao?: boolean;
  /** The sun's distance-softened shadow edge (lighting-look.ts SOFT_SHADOW): High off touch screens; `?light-pcss=off` */
  softShadows?: boolean;
  /** Keep the 1.5x pixel-ratio cap on Low instead of dropping to 1x ("Sharp Low") */
  sharpLow?: boolean;
  /** Contrast-adaptive sharpening in the final post-processing pass */
  sharpen?: boolean;
  /**
   * A weak GPU (PlanOptions.weakGpu): a scene drawn below the canvas is stretched by the browser, not upscaled by EASU
   * (spatialUpscaleFor), as on Low and phones: on an Intel UHD the EASU pass would eat much of what the lower
   * resolution saves
   */
  stretch?: boolean;
  /** Slower mirrors: keeps every-second-frame cadence even under ~42.5 fps, shorter rear-view reach and smaller HUD mirror target */
  halfMirrors?: boolean;
  /** Simpler distant opponents: earlier instanced-pool and one-draw far-LOD handover, halved CPU smoke/debris budgets */
  farCars?: boolean;
  /** Shorter trackside scenery draw distance: tighter foliage LOD switch distances and thinner instanced trees */
  shortScenery?: boolean;
}

export interface PlanOptions {
  /** Touch device (phones / tablets): disables MSAA in presets and puts resolution rungs last */
  touch?: boolean;
  /** Keep the 1.5x pixel-ratio cap on Low instead of dropping to 1x ("Sharp Low") */
  sharpLow?: boolean;
  /** Contrast-adaptive sharpening in the final post-processing pass */
  sharpen?: boolean;
  /**
   * A weak GPU on a desktop (gpu-health.ts classifyRenderer: an older Intel HD / UHD chip, a CPU rasteriser): its plans
   * draw below the canvas with the browser's stretch (RenderPlan.stretch), and with automatic quality on its sessions
   * above Low start at the ladder's floor (weakGpuStartLevel)
   */
  weakGpu?: boolean;
  /**
   * The lowest render scale the resolution rungs may take the plan to (the player's "Lowest resolution", 0.6..1);
   * RENDER_SCALE_FLOOR when not given
   */
  minScale?: number;
  /**
   * The order the rungs are taken in, when the GPU timer moved it (orderForBound); the default order (desktop or
   * touch) when not given
   */
  order?: readonly RungId[];
  /**
   * The player's Ultra upscaling, where the renderer can upscale (WebGPU's TAAU). Not given: no upscaling, and no
   * upscale rungs on the ladder
   */
  upscale?: UpscaleMode;
  /**
   * Rungs left off the ladder: WebGPU's rungs whose pipelines nothing builds ahead of the step (WEBGPU_UNBUILT_RUNGS),
   * so taking one would build them on the draw path mid-drive; the mirrors rung when no live mirror can draw (the HUD
   * mirror off and Graphics > Mirrors off), where it would be a step that changes nothing
   */
  skip?: readonly RungId[];
}

/**
 * WebGPU's rungs whose pipelines can't be built ahead of the step, left off its ladder: the anti-aliasing rung
 * rebuilds the post chain (bloom and the TRAA off: new passes, new pipelines), moonlight and lightning rebuild the
 * clouds' march (new ShadowPass and CloudsPass pipelines). A precompile of the scene reaches none of those (they are
 * the post chain's and the clouds' own full-screen passes), and drawing them in the loading took 9.6-12 s. Moonlight
 * and lightning cost ~0 to keep; the anti-aliasing rung was Ultra's next to last (bloom off), deep in the ladder.
 * Ultra's transparency rung (OIT off) is built after Drive instead (drive-session.ts) and waits until then
 */
export const WEBGPU_UNBUILT_RUNGS: readonly RungId[] = ["msaa", "moonlight", "lightning"];

/** The base plan of a preset at the player's render scale */
export function presetPlan(quality: GraphicsQuality, renderScale: number, opts?: PlanOptions): RenderPlan {
  if (quality === "ultra") {
    const plan: RenderPlan = { ...presetPlan("high", renderScale, opts), ultra: true, traa: ultraExtraOn("traa") };
    for (const id of ULTRA_EXTRAS) plan[ULTRA_EXTRA_FIELD[id]] = ultraExtraOn(ULTRA_EXTRA_NAMES[id]);
    if (opts?.upscale) plan.upscale = upscaleOverride() ?? opts.upscale;
    return plan;
  }
  const touch = opts?.touch ?? false;
  return {
    quality,
    renderScale,
    reflections: quality !== "low",
    msaa: !touch && quality === "high",
    bloom: quality === "high",
    shadows: quality === "low" ? "off" : "full",
    ao: !touch && quality !== "low" && lightingOn("ao"),
    softShadows: !touch && quality === "high" && lightingOn("pcss"),
    sharpLow: opts?.sharpLow ?? false,
    sharpen: opts?.sharpen ?? false,
    ...(opts?.weakGpu ? { stretch: true } : {}),
  };
}

/** An Ultra extra is on unless the address says `?ultra-<name>=off` (for A/B measuring) */
function ultraExtraOn(name: string): boolean {
  if (typeof window === "undefined") return true;
  return new URLSearchParams(window.location.search).get(`ultra-${name}`) !== "off";
}

/** The preset's cap on the device pixel ratio, before the render scale multiplies it: 1x on Low, 1.5x otherwise and on Sharp Low */
export function pixelRatioCap(plan: Pick<RenderPlan, "quality" | "sharpLow">): number {
  return plan.quality === "low" && !plan.sharpLow ? 1 : 1.5;
}

/**
 * Who upscales a scene drawn below the canvas: the TRAA resolve (WebGPU Ultra's TAAU), an edge-adaptive spatial filter
 * (WebGL's FSR 1 EASU, golden-hour-environment.ts UpscalePass), or nobody (null: the canvas itself is drawn smaller and
 * the browser stretches it)
 */
export type Upscaler = "temporal" | "spatial" | null;

/** Where a plan draws: the canvas's pixel ratio, the share of it (per axis) the scene draws at, and their product */
export interface RenderSizes {
  canvasRatio: number;
  internalScale: number;
  effectiveRatio: number;
}

/**
 * Where a plan draws on a screen of `nativeDpr`, the canvas held to `maxRatio`. The pixels drawn per CSS pixel are the
 * preset's cap times the render scale, as they always were (at least 0.35); an upscaler draws them into a canvas at the
 * cap (times a render scale over 100 %), and the upscale fills the rest. Ultra's upscaling multiplies on top
 */
export function renderSizes(plan: RenderPlan, nativeDpr: number, maxRatio: number, upscaler: Upscaler, opts?: { touch?: boolean }): RenderSizes {
  const cap = Math.min(Math.max(1, nativeDpr), pixelRatioCap(plan));
  const effective = Math.min(Math.max(0.35, cap * plan.renderScale), maxRatio);
  const canvas = Math.min(Math.max(0.35, cap * Math.max(1, plan.renderScale)), maxRatio);
  const share = (s: number) => (s >= 0.99 ? 1 : Math.max(0.25, s));
  if (upscaler === "temporal" && plan.traa && plan.upscale) {
    const internalScale = share(Math.min(1, (effective * UPSCALE_SCALE[plan.upscale]) / canvas));
    return { canvasRatio: canvas, internalScale, effectiveRatio: canvas * internalScale };
  }
  if (upscaler === "spatial" && spatialUpscaleFor(plan, opts?.touch ?? false)) {
    const internalScale = share(Math.min(1, effective / canvas));
    return { canvasRatio: canvas, internalScale, effectiveRatio: canvas * internalScale };
  }
  return { canvasRatio: effective, internalScale: 1, effectiveRatio: effective };
}

/**
 * Whether WebGL upscales a plan below 100 % with EASU (else the browser's stretch): Medium and High off touch screens.
 * Its pass costs about 0.33 ms at 1080p, 0.5 ms at 1440p and 1.7 ms at 4K on an M4 Max (the stretch: next to nothing),
 * 0.4-2 ms on a phone's GPU by the same pixels: on Low and on phones, where the resolution steps are there to give the
 * GPU its time back, it would eat most of what they save (measured 29 Nov 2026). `?easu=off` / `?easu=on` override it
 * (for A/B measuring)
 */
export function spatialUpscaleFor(plan: Pick<RenderPlan, "quality" | "stretch">, touch: boolean): boolean {
  const forced = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("easu") : null;
  if (forced === "off" || forced === "on") return forced === "on";
  return !touch && !plan.stretch && plan.quality !== "low";
}

/**
 * The lowest render scale the resolution rungs take the plan to by default (the "Lowest resolution" setting's default),
 * or the player's own scale when that is lower.
 *
 * The floor, the default one or the player's, is in the units of Render resolution: it bounds `renderScale`, the
 * multiplier on the preset's pixel-ratio cap (pixelRatioCap), not a share of the screen's native resolution. So the
 * scale the player sees in Settings and in the "Scaled down" hint never goes under it, while the pixels it stands for
 * depend on the cap: on a 3x phone, Medium at a 70% floor is 1.5 x 0.7 = 1.05 pixels per CSS pixel, 35% of native
 * per axis. The floor never touches the cap itself, except through the Sharp Low rung (SHARP_LOW_OFF_SCALE).
 */
export const RENDER_SCALE_FLOOR = 0.6;

/**
 * Sharp Low off moves Low's cap from 1.5x back to 1x: on any screen at 1.5x or more (every phone) the image drops to
 * two thirds per axis, as Render resolution 67% would, with the render scale itself unchanged. That rung is on the
 * ladder only while the Lowest resolution allows a two-thirds drop on its own: at the default 60% it stays the last
 * resort it was before the setting (after 70%, it ends at 47% of the chosen resolution); from 70% up it is left off.
 */
export const SHARP_LOW_OFF_SCALE = 1 / 1.5;

/** The rungs' context: the player's own render scale and the lowest the resolution rungs may go */
interface LadderContext {
  chosenScale: number;
  minScale: number;
}

/** Ultra's extras as rungs: each turns its plan field off (ULTRA_EXTRA_FIELD) */
export type UltraExtraId =
  | "cascades"
  | "lamps"
  | "exposure"
  | "lens"
  | "beams"
  | "ssr"
  | "splashes"
  | "glass"
  | "particles"
  | "oit"
  | "wakes"
  | "water"
  | "crowds"
  | "fog"
  | "dof"
  | "blur"
  | "contact"
  | "dither"
  | "outline"
  | "aberration"
  | "moonlight"
  | "grade"
  | "ruts"
  | "grass"
  | "reach"
  | "retro"
  | "volumetric"
  | "sunrays"
  | "lightning"
  | "probes"
  | "nearShadows"
  | "ssgi"
  | "sheen"
  | "occlusion";
export type RungId = "res85" | "res70" | "reflections" | "msaa" | "shadows" | "sharp" | CpuRungId | UpscaleRungId | UltraExtraId;
/**
 * The rungs that take draw calls off the CPU (see the header): slower mirrors, simpler distant cars, a shorter draw
 * distance. Every preset has them (Low too), as each turns down a field every preset plan has in full
 */
export type CpuRungId = "mirrors" | "farCars" | "scenery";
export const CPU_RUNGS: readonly CpuRungId[] = ["mirrors", "farCars", "scenery"];
/** Ultra's upscaling steps: to Quality, then to Balanced (a choice already at or past one skips it) */
export type UpscaleRungId = "upQuality" | "upBalanced";
export const UPSCALE_RUNGS: readonly UpscaleRungId[] = ["upQuality", "upBalanced"];

/** Each Ultra extra's plan field */
const ULTRA_EXTRA_FIELD: Record<UltraExtraId, UltraExtraId> = {
  cascades: "cascades",
  lamps: "lamps",
  exposure: "exposure",
  lens: "lens",
  beams: "beams",
  ssr: "ssr",
  splashes: "splashes",
  glass: "glass",
  particles: "particles",
  oit: "oit",
  wakes: "wakes",
  water: "water",
  crowds: "crowds",
  fog: "fog",
  dof: "dof",
  blur: "blur",
  contact: "contact",
  dither: "dither",
  outline: "outline",
  aberration: "aberration",
  moonlight: "moonlight",
  grade: "grade",
  ruts: "ruts",
  grass: "grass",
  reach: "reach",
  retro: "retro",
  volumetric: "volumetric",
  sunrays: "sunrays",
  lightning: "lightning",
  probes: "probes",
  nearShadows: "nearShadows",
  ssgi: "ssgi",
  sheen: "sheen",
  occlusion: "occlusion",
};
/** Each Ultra extra's name in the address (`?ultra-<name>=off`) */
export const ULTRA_EXTRA_NAMES: Record<UltraExtraId, string> = {
  cascades: "cascades",
  lamps: "lamps",
  exposure: "exposure",
  lens: "lens",
  beams: "beams",
  ssr: "ssr",
  splashes: "splashes",
  glass: "glass",
  particles: "particles",
  oit: "oit",
  wakes: "wakes",
  water: "water",
  crowds: "crowds",
  fog: "fog",
  dof: "dof",
  blur: "blur",
  contact: "contact",
  dither: "dither",
  outline: "outline",
  aberration: "aberration",
  moonlight: "moonlight",
  grade: "grade",
  ruts: "ruts",
  grass: "grass",
  reach: "reach",
  retro: "retro",
  volumetric: "volumetric",
  sunrays: "sunrays",
  lightning: "lightning",
  probes: "probes",
  nearShadows: "near-shadows",
  ssgi: "ssgi",
  sheen: "sheen",
  occlusion: "occlusion",
};
/** What each Ultra extra's rung did, for the report */
const ULTRA_EXTRA_LABEL: Record<UltraExtraId, string> = {
  cascades: "long shadows off",
  lamps: "real lamp lights off",
  exposure: "auto exposure off",
  lens: "lens effects off",
  beams: "headlight shadow off",
  ssr: "wet reflections off",
  splashes: "rain splashes off",
  glass: "rain on the glass simplified",
  particles: "GPU particles off",
  oit: "transparency layering off",
  wakes: "puddle wakes off",
  water: "moving water off",
  crowds: "denser crowd off",
  fog: "volumetric fog off",
  dof: "replay depth of field off",
  blur: "motion blur off",
  contact: "contact shadows off",
  dither: "camera see-through off",
  outline: "ghost outline off",
  aberration: "lens fringe off",
  moonlight: "moonlight off",
  grade: "Ultra look off",
  ruts: "gravel ruts off",
  grass: "trackside grass off",
  reach: "far foliage detail off",
  retro: "sign reflectors off",
  volumetric: "light beams in the air off",
  sunrays: "sun rays off",
  lightning: "lightning off",
  probes: "covered-place lighting off",
  nearShadows: "sharp near shadows off",
  ssgi: "bounce light off",
  sheen: "dry reflections off",
  occlusion: "deeper occlusion off",
};
const extraRung = (id: UltraExtraId): Rung => ({
  id,
  label: ULTRA_EXTRA_LABEL[id],
  apply: (p) => (p[ULTRA_EXTRA_FIELD[id]] ? { ...p, [ULTRA_EXTRA_FIELD[id]]: false } : p),
});

export interface Rung {
  id: RungId;
  /** What the step did, for the report */
  label: string;
  /**
   * Context-aware label from the plans before and after the step (the resolution the rung ended on, which the floor may
   * have clamped; "bloom off" when MSAA was already off on touch)
   */
  labelFor?: (before: RenderPlan, after: RenderPlan) => string;
  /** The plan with this rung on; the same plan when it changes nothing */
  apply(plan: RenderPlan, ctx: LadderContext): RenderPlan;
}

/** A resolution rung's scale: `f` of the player's, but not under the floor (or the player's own, when that is lower) */
const scaled = (ctx: LadderContext, f: number) => Math.max(ctx.chosenScale * f, Math.min(ctx.chosenScale, ctx.minScale));

const resolutionLabel = (_before: RenderPlan, after: RenderPlan) => `resolution ${Math.round(after.renderScale * 100)}%`;

/** Whether the TRAA resolve upscales in this plan: the scene drawn below the canvas (UpscaleMode under Native) */
export const upscaling = (p: RenderPlan) => Boolean(p.traa && p.upscale && UPSCALE_SCALE[p.upscale] < 1);

const upscaleRung = (id: UpscaleRungId, to: UpscaleMode): Rung => ({
  id,
  label: `upscaling ${to[0].toUpperCase()}${to.slice(1)}`,
  apply: (p) => (p.traa && p.upscale && UPSCALE_SCALE[p.upscale] > UPSCALE_SCALE[to] ? { ...p, upscale: to } : p),
});

const RUNG_BY_ID: Record<RungId, Rung> = {
  res85: {
    id: "res85",
    label: "resolution 85%",
    labelFor: resolutionLabel,
    apply: (p, c) => ({ ...p, renderScale: Math.min(p.renderScale, scaled(c, 0.85)) }),
  },
  res70: {
    id: "res70",
    label: "resolution 70%",
    labelFor: resolutionLabel,
    apply: (p, c) => ({ ...p, renderScale: Math.min(p.renderScale, scaled(c, 0.7)) }),
  },
  reflections: { id: "reflections", label: "car reflections off", apply: (p) => (p.reflections ? { ...p, reflections: false } : p) },
  mirrors: { id: "mirrors", label: "slower mirrors", apply: (p) => (p.halfMirrors ? p : { ...p, halfMirrors: true }) },
  farCars: { id: "farCars", label: "simpler distant cars", apply: (p) => (p.farCars ? p : { ...p, farCars: true }) },
  msaa: {
    id: "msaa",
    label: "anti-aliasing off",
    labelFor: (p, after) => (p.msaa && !after.traa ? "anti-aliasing off" : "bloom off"),
    // Ultra's TRAA goes with MSAA (it stands in for it), unless it upscales: without it every canvas pixel is drawn
    apply: (p) => (p.msaa || p.bloom || p.traa ? { ...p, msaa: false, bloom: false, ...(p.traa ? { traa: upscaling(p) } : {}) } : p),
  },
  // The ambient occlusion and the soft shadow edge go with the shadow map's resolution
  shadows: { id: "shadows", label: "lighter shadows", apply: (p) => (p.shadows === "full" ? { ...p, shadows: "half", ao: false, softShadows: false } : p) },
  scenery: { id: "scenery", label: "shorter draw distance", apply: (p) => (p.shortScenery ? p : { ...p, shortScenery: true }) },
  upQuality: upscaleRung("upQuality", "quality"),
  upBalanced: upscaleRung("upBalanced", "balanced"),
  cascades: extraRung("cascades"),
  fog: extraRung("fog"),
  dof: extraRung("dof"),
  blur: extraRung("blur"),
  contact: extraRung("contact"),
  dither: extraRung("dither"),
  outline: extraRung("outline"),
  aberration: extraRung("aberration"),
  moonlight: extraRung("moonlight"),
  grade: extraRung("grade"),
  ruts: extraRung("ruts"),
  grass: extraRung("grass"),
  reach: extraRung("reach"),
  retro: extraRung("retro"),
  volumetric: extraRung("volumetric"),
  sunrays: extraRung("sunrays"),
  lightning: extraRung("lightning"),
  probes: extraRung("probes"),
  nearShadows: extraRung("nearShadows"),
  ssgi: extraRung("ssgi"),
  sheen: extraRung("sheen"),
  occlusion: extraRung("occlusion"),
  lamps: extraRung("lamps"),
  exposure: extraRung("exposure"),
  lens: extraRung("lens"),
  beams: extraRung("beams"),
  ssr: extraRung("ssr"),
  splashes: extraRung("splashes"),
  glass: extraRung("glass"),
  particles: extraRung("particles"),
  oit: extraRung("oit"),
  wakes: extraRung("wakes"),
  water: extraRung("water"),
  crowds: extraRung("crowds"),
  sharp: {
    id: "sharp",
    label: "Sharp Low off",
    apply: (p, c) => (p.quality === "low" && p.sharpLow && sharpLowStepAllowed(c.minScale) ? { ...p, sharpLow: false } : p),
  },
};

/** The lowest resolution the player allows, as the ladder reads it (RENDER_SCALE_FLOOR when not given) */
const minScaleOf = (opts?: PlanOptions) => opts?.minScale ?? RENDER_SCALE_FLOOR;

/** Whether automatic quality may turn Sharp Low off under this Lowest resolution (see SHARP_LOW_OFF_SCALE) */
export function sharpLowStepAllowed(minScale: number): boolean {
  return SHARP_LOW_OFF_SCALE >= minScale - 1e-9;
}

// (the mirrors ahead of the car reflections: the HUD mirror is the costliest pass after the main view, see the header)
const DESKTOP_ORDER: readonly RungId[] = ["res85", "res70", "mirrors", "reflections", "farCars", "msaa", "shadows", "scenery", "sharp"];
/**
 * A weak GPU's (PlanOptions.weakGpu): the anti-aliasing rung first, so that from the floor it starts on
 * (weakGpuStartLevel) it is the last to come back. Its way back up links the cut-out foliage's alpha-to-coverage
 * variants and the bloom's programs mid-drive (High: 7 programs, one 1.3 s frame at 4x CPU throttle; seconds through
 * D3D on Windows), which the gentle start's loading doesn't build ahead; the other rungs come back with at most a
 * frame of ~100 ms. The CPU's rungs come last, below the floor it starts on: they are not what holds a weak GPU's
 * frames, and the governor still takes them if the frames ask for them
 */
const WEAK_GPU_ORDER: readonly RungId[] = ["msaa", "res85", "res70", "reflections", "shadows", "sharp", "mirrors", "farCars", "scenery"];
// On touch screens, cut costly effects before dropping render resolution so the image stays sharp until needed
const TOUCH_ORDER: readonly RungId[] = ["mirrors", "reflections", "farCars", "msaa", "shadows", "scenery", "res85", "res70", "sharp"];

/**
 * Ultra's extras, the first rungs Ultra's ladder takes, before any of High's: the worst cost for what it shows first.
 * Each has its id in UltraExtraId, a plan field (ULTRA_EXTRA_FIELD) and a name in the address. The order follows the
 * cost table of 29 Nov 2026 (_perf-measure/perf-preset-retune/COSTS.md: frame-time deltas on an M4 Max, Monaco and
 * RISE, day, dusk, night and rain); "~0" below is under the measurement's noise (about 0.5 ms at 18.7 MP). The
 * order inside the 0.6-2 ms group is judgement: those costs sit within about twice the noise of each other.
 */
export const ULTRA_EXTRAS: readonly UltraExtraId[] = [
  // 6-8 ms (more than Quality to Balanced saves) for ghosts, dirt and a streak most frames never show
  "lens",
  // reflections on dry paint, metal and road: the wet reflections' trace over more pixels (it rides on it: before it)
  "sheen",
  // ~1 ms dry (the trace runs to find no wet pixel), 5-7 ms wet; the probe's reflection stands in
  "ssr",
  // ~2.5 ms moving at Monaco, outside views only; a taste more than a picture
  "blur",
  // 1-1.3 ms everywhere for a darker line under the cars and kerbs
  "contact",
  // bounce light (SSGINode): its cost is in the ultra-look report
  "ssgi",
  // 0.8-2.2 ms; smoke and spray layer slightly wrong without it
  "oit",
  // 1-4 ms in rain
  "splashes",
  // 0.6-1.8 ms with mist (dusk, rain)
  "fog",
  // 0.6-1.2 ms at night and in rain
  "volumetric",
  // 0.8-1.3 ms with a low sun
  "sunrays",
  // 1-1.4 ms in standing water
  "wakes",
  // 2.4 ms in the Trackside TV view at RISE, ~0 at Monaco (one view, one circuit); it keeps the car in sight there
  "dither",
  // ~0.8 ms at night
  "beams",
  // under the noise on the GPU; their CPU cost unresolved at 1080p moving (frames 13-15 ms, noise 1-2 ms)
  "particles",
  // the onboard views in rain only
  "glass",
  // the trees' reach, the denser crowd, the edge grass, the far cascades: the same (more draws and triangles)
  "reach",
  "crowds",
  "grass",
  "cascades",
  // a larger shadow map with the sun high: fill on the GPU, no extra draws
  "nearShadows",
  // a wider GTAO search (the occlusion pass runs anyway)
  "occlusion",
  // 0.8-1.7 ms at dusk and in rain, but the tunnels and the shade read wrong without it
  "exposure",
  // ~0.8 ms at night: the real lamps and headlights are most of what a night race looks like
  "lamps",
  // ~0 each: kept until here, as they cost nothing worth a step
  "water",
  "ruts",
  "retro",
  "probes",
  "moonlight",
  "lightning",
  "aberration",
  "outline",
  // replays only (about 12 ms there at 18.7 MP); the step-down never judges a replay, so its place costs nothing
  "dof",
  // the last step to High's look
  "grade",
];

/** Extras taken before the step from Quality to Balanced upscaling: each costs more than that step saves (4-5 ms) */
const ULTRA_BEFORE_BALANCED = 1;

/**
 * Ultra's own rungs in the order the ladder takes them: Native to Quality first (12-13 ms, the biggest saving for the
 * least change), then the extras that cost more than the next upscaling step, then that step, then the other extras
 */
export const ULTRA_LADDER: readonly RungId[] = [
  "upQuality",
  ...ULTRA_EXTRAS.slice(0, ULTRA_BEFORE_BALANCED),
  "upBalanced",
  ...ULTRA_EXTRAS.slice(ULTRA_BEFORE_BALANCED),
];

/**
 * The order with no GPU timer reading yet (and the one a level carried from an earlier session is read against):
 * Ultra's upscaling steps after its extras, as on any frame the GPU doesn't hold (orderForBound), and before High's own
 * rungs (the anti-aliasing rung takes the TRAA from Native, and with it any upscaling); a GPU-bound step brings them to
 * the front in ULTRA_LADDER's order
 */
const defaultOrder = (opts?: PlanOptions, quality?: GraphicsQuality): readonly RungId[] => {
  const base = opts?.touch ? TOUCH_ORDER : opts?.weakGpu ? WEAK_GPU_ORDER : DESKTOP_ORDER;
  return quality === "ultra" ? [...ULTRA_EXTRAS, ...UPSCALE_RUNGS, ...base] : base;
};

/** What made the slow seconds slow, from the GPU timer: the GPU, the CPU, or not clear (null: no timer either) */
export type FrameBound = "gpu" | "cpu" | null;

/** GPU ms per frame at or over this share of the budget: the GPU alone fills the frame */
export const GPU_BOUND_SHARE = 0.85;
/** GPU ms at or under this share while the frames run over budget: the GPU waits on the CPU (or the system) */
export const CPU_BOUND_SHARE = 0.5;
/**
 * GPU ms over this multiple of the frame interval is not the GPU's work: a GPU busier than the frames are long would
 * hold the frame rate down to it. Such a timer counts more than work (on a Mac, WebGL over Metal reads 30-40 ms at
 * 120 fps, unchanged at 640x360; likely overlapping passes summed, or waiting between submit and finish)
 */
export const GPU_TIME_TRUSTED_RATIO = 1.25;

/**
 * Which side a slow stretch is on, from the GPU's median ms per drawn frame over it (null without a timer). The
 * shares are wide apart on purpose: between them, or with the GPU's passes summed past the frame (WebGPU may overlap
 * them), the reading is left unclear and the ladder keeps its own order. `frameMs` (the slow seconds' frame interval,
 * the 90th percentile): GPU ms well over it is a timer counting more than work (GPU_TIME_TRUSTED_RATIO), left unclear.
 */
export function frameBound(gpuMs: number | null, budgetMs: number, frameMs?: number): FrameBound {
  if (gpuMs === null || !Number.isFinite(gpuMs) || gpuMs <= 0 || !(budgetMs > 0)) return null;
  if (frameMs !== undefined && frameMs > 0 && gpuMs > frameMs * GPU_TIME_TRUSTED_RATIO) return null;
  if (gpuMs >= budgetMs * GPU_BOUND_SHARE) return "gpu";
  if (gpuMs <= budgetMs * CPU_BOUND_SHARE) return "cpu";
  return null;
}

/**
 * The page's own work per drawn frame (the frame loop's main-thread ms: the scene's draw calls, the HUD, the cameras)
 * at or over this share of the budget: the CPU holds the frames. It only ever says "cpu": a page that works little
 * while the frames run late may be waiting on the GPU, the compositor or another process alike
 */
export const CPU_WORK_BOUND_SHARE = 0.75;

/** A CPU-bound reading from the page's own work per frame (median ms), or null (unclear, or no reading) */
export function workBound(workMs: number | null, budgetMs: number): FrameBound {
  if (workMs === null || !Number.isFinite(workMs) || workMs <= 0 || !(budgetMs > 0)) return null;
  return workMs >= budgetMs * CPU_WORK_BOUND_SHARE ? "cpu" : null;
}

/**
 * The reading a step is taken on: the GPU timer's (frameBound), or where it is unclear or missing, the page's own
 * work's (CPU-bound only). `measured`: either had a reading (the resolution rungs then go last on a CPU-bound one)
 */
export function stepBound(gpuMs: number | null, workMs: number | null, budgetMs: number, frameMs?: number): { bound: FrameBound; measured: boolean } {
  const gpu = frameBound(gpuMs, budgetMs, frameMs);
  return { bound: gpu ?? workBound(workMs, budgetMs), measured: gpuMs !== null || workMs !== null };
}

/** The rungs that help each side first (in the default order among themselves: 85 % before 70 %) */
const HELPS: Record<"gpu" | "cpu", readonly RungId[]> = {
  gpu: ["upQuality", "upBalanced", "res85", "res70", "msaa"],
  cpu: ["mirrors", "reflections", "farCars", "shadows", "scenery"],
};

/**
 * The rung order for the next step: the `taken` rungs already on stay first and in place, then the rungs that help
 * `bound`'s side, then the rest in their order. Unchanged (opts.order, or the default) on touch, and with no bound
 * outside Ultra. Ultra's upscaling steps lead only on frames the GPU holds: on any other slow frame (the CPU's, or
 * unclear) they come after Ultra's extras and the CPU's rungs, as drawing fewer pixels would only soften the image.
 */
export function orderForBound(
  quality: GraphicsQuality,
  renderScale: number,
  taken: number,
  bound: FrameBound,
  opts?: PlanOptions,
  /** The GPU timer gave a reading (desktop): the resolution rungs then go last unless the GPU is the bottleneck */
  gpuTimed = false
): readonly RungId[] {
  const current = opts?.order ?? defaultOrder(opts, quality);
  if (opts?.touch) return current;
  if (gpuTimed && bound === "cpu") {
    // Fewer pixels give a CPU-bound frame nothing back and only blur the picture ("Ultra is too blurry"): last, and
    // never taken on such a frame (resolutionStepRefused). An unclear reading (a mid-range one, or a timer that reads
    // more than the frame: Mac WebGL over Metal) keeps the order below
    const base = orderForBound(quality, renderScale, taken, bound, opts, false);
    const done = base.slice(0, Math.max(0, taken));
    const later = base.slice(Math.max(0, taken));
    return [...done, ...later.filter((id) => !isResolutionRung(id)), ...later.filter(isResolutionRung)];
  }
  if (!bound && quality !== "ultra") return current;
  const done = ladderFor(quality, renderScale, opts)
    .slice(0, Math.max(0, taken))
    .map((r) => r.id);
  // Ultra's upscaling steps, off a GPU-bound frame: after Ultra's extras and the rungs that help the CPU, before the
  // rest of High's (the anti-aliasing rung would take the TRAA from Native, and the upscaling with it)
  const upscales = quality === "ultra" && bound !== "gpu" ? current.filter((id) => (UPSCALE_RUNGS as readonly RungId[]).includes(id) && !done.includes(id)) : [];
  // Ultra's upscaling steps and extras not yet taken stay ahead of everything: Ultra steps down to High's look before
  // High's own rungs
  const lead: readonly RungId[] = ULTRA_LADDER;
  // (in ULTRA_LADDER's order: a GPU-bound step brings the upscaling steps forward from the end of the default order)
  const extras = quality === "ultra" ? lead.filter((id) => current.includes(id) && !done.includes(id) && !upscales.includes(id)) : [];
  const rest = current.filter((id) => !done.includes(id) && !extras.includes(id) && !upscales.includes(id));
  const helps = bound ? rest.filter((id) => HELPS[bound].includes(id)) : [];
  return [...done, ...extras, ...helps, ...upscales, ...rest.filter((id) => !helps.includes(id))];
}

/** The rungs that draw fewer pixels: Ultra's upscaling steps and the resolution steps */
export const RESOLUTION_RUNGS: readonly RungId[] = ["upQuality", "upBalanced", "res85", "res70"];
export const isResolutionRung = (id: RungId) => RESOLUTION_RUNGS.includes(id);

/**
 * Whether a step onto `next` must not be taken: a resolution rung on a frame the GPU timer reads as CPU-bound (desktop
 * with a timer). An unclear reading, no timer, or touch: the ladder's order stands as before
 */
/**
 * `order` with the resolution rungs not yet taken moved after the rest: while the start's resolution grace holds them
 * (STEP_DOWN.resolutionGraceMs), a slow start takes the other rungs (anti-aliasing, car reflections, shadows) instead
 * of waiting the grace out on the preset's full cost. The `taken` rungs stay first and in place
 */
export function resolutionLast(order: readonly RungId[], taken: number): readonly RungId[] {
  const done = order.slice(0, Math.max(0, taken));
  const later = order.slice(Math.max(0, taken));
  return [...done, ...later.filter((id) => !isResolutionRung(id)), ...later.filter(isResolutionRung)];
}

export function resolutionStepRefused(next: RungId | undefined, bound: FrameBound, gpuTimed: boolean, touch: boolean): boolean {
  return next !== undefined && !touch && gpuTimed && bound === "cpu" && isResolutionRung(next);
}

/**
 * A level carried in from the last session (carriedLevel) without its resolution rungs, on desktop: the slow frames
 * that took them were the last session's (a renderer swap's or a car switch's compiles among them), and this one
 * starts sharp; the GPU-bound steps take them again if this one needs them. The other rungs keep their places
 */
export function carriedWithoutResolution(
  quality: GraphicsQuality,
  renderScale: number,
  level: number,
  opts?: PlanOptions
): { level: number; order: readonly RungId[] | undefined } {
  if (level <= 0 || opts?.touch) return { level, order: opts?.order };
  const ladder = ladderFor(quality, renderScale, opts).map((r) => r.id);
  const taken = ladder.slice(0, level);
  if (!taken.some(isResolutionRung)) return { level, order: opts?.order };
  const kept = taken.filter((id) => !isResolutionRung(id));
  const all = opts?.order ?? defaultOrder(opts, quality);
  return { level: kept.length, order: [...kept, ...all.filter((id) => !kept.includes(id))] };
}

const samePlan = (a: RenderPlan, b: RenderPlan) =>
  a.quality === b.quality &&
  Boolean(a.ultra) === Boolean(b.ultra) &&
  Boolean(a.traa) === Boolean(b.traa) &&
  a.upscale === b.upscale &&
  ULTRA_EXTRAS.every((id) => Boolean(a[ULTRA_EXTRA_FIELD[id]]) === Boolean(b[ULTRA_EXTRA_FIELD[id]])) &&
  Math.abs(a.renderScale - b.renderScale) < 1e-6 &&
  a.reflections === b.reflections &&
  a.msaa === b.msaa &&
  a.bloom === b.bloom &&
  a.shadows === b.shadows &&
  Boolean(a.ao) === Boolean(b.ao) &&
  Boolean(a.softShadows) === Boolean(b.softShadows) &&
  Boolean(a.sharpLow) === Boolean(b.sharpLow) &&
  Boolean(a.sharpen) === Boolean(b.sharpen) &&
  Boolean(a.halfMirrors) === Boolean(b.halfMirrors) &&
  Boolean(a.farCars) === Boolean(b.farCars) &&
  Boolean(a.shortScenery) === Boolean(b.shortScenery);

/** The rungs that change something for this preset and render scale, in order: level n has the first n on */
export function ladderFor(quality: GraphicsQuality, renderScale: number, opts?: PlanOptions): readonly Rung[] {
  const order = opts?.order ?? defaultOrder(opts, quality);
  const ctx: LadderContext = { chosenScale: renderScale, minScale: minScaleOf(opts) };
  const out: Rung[] = [];
  let plan = presetPlan(quality, renderScale, opts);
  for (const id of order) {
    if (opts?.skip?.includes(id)) continue;
    const rung = RUNG_BY_ID[id];
    const next = rung.apply(plan, ctx);
    if (samePlan(next, plan)) continue;
    out.push(rung);
    plan = next;
  }
  return out;
}

/** The plan at `level` steps down from the player's choice (clamped to the ladder) */
export function planAt(quality: GraphicsQuality, renderScale: number, level: number, opts?: PlanOptions): RenderPlan {
  const ladder = ladderFor(quality, renderScale, opts);
  const ctx: LadderContext = { chosenScale: renderScale, minScale: minScaleOf(opts) };
  let plan = presetPlan(quality, renderScale, opts);
  for (let i = 0; i < Math.min(level, ladder.length); i++) plan = ladder[i].apply(plan, ctx);
  return plan;
}

/**
 * The level a session on a weak GPU starts at with automatic quality on (PlanOptions.weakGpu; 0 otherwise): the
 * ladder's floor, every rung taken but the CPU's (CPU_RUNGS, last in WEAK_GPU_ORDER: the floor as it was before
 * they were added; the governor takes them after it if the frames ask). #278's Intel UHD 620 drove High at 16 fps;
 * the governor would take those rungs one slow stretch at a time, the resolution ones only after
 * STEP_DOWN.resolutionGraceMs, so the first minute ran at a slide-show's rate. Started there instead, it steps back up as any desktop does once the frames have room
 * (STEP_UP). Measured 1 Dec 2026 on an M4 Max drawing 18.7 MP (9x 1080p, so the per-pixel work holds the frame, as on
 * an Intel UHD at 1080p), Medium with automatic quality and a UHD 620's renderer string: 34 ms frames for the first
 * 45 s before, 14.7 ms from the start at the floor (70 %, car reflections off, lighter shadows).
 *
 * Not on Low (#379): there every rung lowers the resolution the player chose (85 %, 70 %, Sharp Low off) and nothing
 * else, so the start drew 70 % of the Render resolution set, and any change of it by hand came back at 70 % of the new
 * one (120 % drew 84 %). Low is already the cheap look a weak GPU's first start picks (gpu-health.ts
 * weakGpuStartPreset); the resolution steps stay for the governor, if the frames ask for them after the start's grace.
 */
export function weakGpuStartLevel(quality: GraphicsQuality, renderScale: number, opts?: PlanOptions): number {
  if (!opts?.weakGpu || quality === "low") return 0;
  const ladder = ladderFor(quality, renderScale, opts);
  const cpuFrom = ladder.findIndex((r) => (CPU_RUNGS as readonly RungId[]).includes(r.id));
  return cpuFrom < 0 ? ladder.length : cpuFrom;
}

/**
 * What is lowered at `level`, for the Settings hint and the report ("resolution 70%, car reflections off"). The
 * resolution is the Render resolution the steps ended on, in the same units as the setting and the Lowest resolution.
 */
export function loweredSummary(quality: GraphicsQuality, renderScale: number, level: number, opts?: PlanOptions): string {
  const ladder = ladderFor(quality, renderScale, opts).slice(0, level);
  const ctx: LadderContext = { chosenScale: renderScale, minScale: minScaleOf(opts) };
  let plan = presetPlan(quality, renderScale, opts);
  const labels: string[] = [];
  ladder.forEach((r, i) => {
    const next = r.apply(plan, ctx);
    // The second scale (or upscaling) rung replaces the first in the summary (Ultra takes the lens between the two
    // upscaling steps)
    const later = ladder.slice(i + 1).map((l) => l.id);
    const replaced = (r.id === "res85" && ladder[i + 1]?.id === "res70") || (r.id === "upQuality" && later.includes("upBalanced"));
    if (!replaced) labels.push(r.labelFor?.(plan, next) ?? r.label);
    plan = next;
  });
  return labels.join(", ");
}

// ---------------------------------------------------------------------------
// When to step
// ---------------------------------------------------------------------------

export const STEP_DOWN = {
  /** One judgement per this much time (ms) */
  windowMs: 1000,
  /** A window is slow when this percentile of its drawn frames' intervals... */
  percentile: 0.9,
  /** ...is over the budget times this */
  overBudget: 1.3,
  /** Slow windows in a row that step down once */
  slowWindows: 3,
  /**
   * A window with fewer drawn frames is not judged: none or one is a stall (a hidden tab, a debugger; an interval over a
   * second is dropped). Two to four are the frame rate itself, a GPU drawing under 5 fps, and are judged (it was 5:
   * the slowest machines then never stepped down at all; perf/webgl-perf-10)
   */
  minFrames: 2,
  /** Nothing is judged this long after driving first starts in a session (ms): shaders and textures still warming */
  startGraceMs: 20_000,
  /** ...after a step (ms): the step's own hitch, and time for the frames to settle */
  stepGraceMs: 5_000,
  /** ...after a pause, a menu, a replay or a hidden tab (ms) */
  resumeGraceMs: 3_000,
  /** A session starting this soon after the last one stepped down (ms) starts one rung better than it ended */
  carryMs: 10 * 60_000,
  /** Slow windows in a row that step down once while the CPU's pressure (cpu-pressure.ts) is serious or critical */
  pressureSlowWindows: { serious: 2, critical: 1 },
  /** The CPU's pressure must have been below serious this long (ms) before a new session starts one rung better */
  pressureCoolMs: 60_000,
  /**
   * No resolution or upscaling step this long (ms) after driving first starts in a session, or after the player changes
   * the graphics (desktop): the warm-up's stalls read as GPU-bound
   */
  resolutionGraceMs: 45_000,
} as const;

/** Going back up a rung (desktop; QualityGovernor `recover`) */
export const STEP_UP = {
  /** A judged second is fine when its 90th percentile is within the budget times this */
  fineOverBudget: 1.1,
  /** Fine seconds in a row, in ms of driving, before the first step back up (doubled after each flip back down) */
  holdMs: 30_000,
  /** The longest wait between steps up (ms) */
  maxHoldMs: 8 * 60_000,
  /**
   * A step down this soon after a step up (ms) means the rung was needed: the wait doubles. Longer than the hold, so a
   * slow stretch that comes back once a lap (fine 45 s, slow 10 s) counts too, and the flipping stops after maxFlaps
   */
  flapMs: 120_000,
  /** After this many such returns the session stays where it is */
  maxFlaps: 3,
  /**
   * With a reading (the GPU timer, the page's own work), each must be at or under this share of the budget: the frames
   * have room for the rung coming back
   */
  headroomShare: 0.6,
} as const;

/** Whether a reading leaves room for a rung to come back (null: no reading, the frames alone decide) */
export function hasHeadroom(gpuMs: number | null, workMs: number | null, budgetMs: number): boolean {
  const room = (ms: number | null) => ms === null || !Number.isFinite(ms) || ms <= budgetMs * STEP_UP.headroomShare;
  return room(gpuMs) && room(workMs);
}

/** Slow windows in a row that step down once under the CPU's pressure (null: no observer, as ever) */
export function slowWindowsFor(pressure: CpuPressureState | null): number {
  if (pressure === "critical") return STEP_DOWN.pressureSlowWindows.critical;
  if (pressure === "serious") return STEP_DOWN.pressureSlowWindows.serious;
  return STEP_DOWN.slowWindows;
}

/**
 * The frame budget (ms): 60 fps, or a lower cap (30 fps), or the screen's own rate when the system holds the frames
 * lower. A cap above 60 fps (90, 120) keeps the 60 fps budget, the same as No limit, so raising the cap never makes
 * automatic quality stricter than No limit.
 */
export function frameBudgetMs(capFps: number, displayIntervalMs: number): number {
  const capMs = capFps > 0 ? 1000 / capFps : 0;
  return Math.max(1000 / 60, capMs, displayIntervalMs);
}

/** The value at fraction `q` of the sorted samples (nearest rank) */
export function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
}

/**
 * The fastest the screen and the system have let the page run this session (ms): the lowest 10th percentile of two
 * seconds' animation frame intervals seen so far, fed from the loading screen on (which draws nothing, so it runs at
 * the screen's own rate). A 60 Hz screen reads 16.7, 120 Hz 8.3. iOS in Low Power Mode holds every page at 30 fps from
 * the start and reads 33.3, so its steady 30 is not taken for a hot phone (and stepped down to the floor for nothing).
 * A phone that slows down later keeps the 16.7 it showed before: its steady 30 is the heat, and is stepped down.
 * Low Power Mode switched on mid-session reads as heat too (the graphics step down; it saves battery as well).
 */
export class DisplayRate {
  private readonly samples: number[];
  private next = 0;
  private count = 0;
  private lowestMs = Infinity;
  private sinceSort = 0;

  constructor(private readonly size = 120) {
    this.samples = new Array<number>(size).fill(0);
  }

  /** An animation frame's interval (ms); stalls over 250 ms are not the screen's rate and are left out */
  add(intervalMs: number): void {
    if (!(intervalMs > 0) || intervalMs > 250) return;
    this.samples[this.next] = intervalMs;
    this.next = (this.next + 1) % this.size;
    this.count = Math.min(this.count + 1, this.size);
    if (++this.sinceSort >= 30 && this.count === this.size) this.refresh();
  }

  private refresh(): void {
    this.sinceSort = 0;
    const sorted = this.samples.slice().sort((a, b) => a - b);
    this.lowestMs = Math.min(this.lowestMs, percentile(sorted, 0.1));
  }

  /** 16.7 until two seconds of frames have been seen */
  get intervalMs(): number {
    return Number.isFinite(this.lowestMs) ? this.lowestMs : 1000 / 60;
  }

  /** Whether intervalMs is measured yet, not the 16.7 it reads before (the usage counter's hold, usage-render.ts) */
  get measured(): boolean {
    return Number.isFinite(this.lowestMs);
  }
}

/**
 * The page's own work per drawn frame (main-thread ms, the frame loop's), for workBound and hasHeadroom where no GPU
 * timer runs: a fixed ring of the last frames with when they came, and their median over a recent window
 */
export class FrameWorkWindow {
  private readonly ms: Float64Array;
  private readonly at: Float64Array;
  private next = 0;
  private count = 0;

  constructor(private readonly size = 240) {
    this.ms = new Float64Array(size);
    this.at = new Float64Array(size);
  }

  add(nowMs: number, workMs: number): void {
    if (!(workMs >= 0) || !Number.isFinite(workMs)) return;
    this.ms[this.next] = workMs;
    this.at[this.next] = nowMs;
    this.next = (this.next + 1) % this.size;
    this.count = Math.min(this.count + 1, this.size);
  }

  /** The median over the last `windowMs`, or null with fewer than `minFrames` in it */
  median(nowMs: number, windowMs = 3000, minFrames = 10): number | null {
    const recent: number[] = [];
    for (let i = 0; i < this.count; i++) if (nowMs - this.at[i] <= windowMs) recent.push(this.ms[i]);
    if (recent.length < minFrames) return null;
    recent.sort((a, b) => a - b);
    return recent[Math.floor((recent.length - 1) / 2)];
  }

  clear(): void {
    this.count = 0;
    this.next = 0;
  }
}

/**
 * A decision: "step" takes the next rung (`level` is the level now, 1 = the first rung on); "floor" says the frames
 * stayed slow with every rung already on (once per ladder). `p90Ms` and `budgetMs`: the last slow second's 90th
 * percentile and the budget it was judged against.
 */
export type GovernorEvent =
  | { kind: "step"; level: number; p90Ms: number; budgetMs: number }
  | { kind: "floor"; p90Ms: number; budgetMs: number }
  /** A rung came back (`level` is the level now); `recover` governors only */
  | { kind: "up"; level: number; p90Ms: number; budgetMs: number };

export interface GovernorOptions {
  /** Step back up when the frames are fine for long enough (desktop; STEP_UP). Off: down only within a session */
  recover?: boolean;
}

/** The step-down's decisions: fed the frames drawn while driving, it says when to take the next rung */
export class QualityGovernor {
  private levelNow: number;
  private maxLevel: number;
  private windowStartMs = -1;
  private intervals: number[] = [];
  private slowRun = 0;
  /** Nothing is judged before this time (ms); -1: the next frame sets it */
  private graceUntilMs = -1;
  private started = false;
  private floorSaid = false;
  /** The ladder's length before capAt, or null */
  private cappedFrom: number | null = null;
  private readonly recover: boolean;
  /** Fine judged seconds in a row, as ms of driving (STEP_UP) */
  private fineMs = 0;
  /** The wait before the next step up (ms): STEP_UP.holdMs, doubled after each flip back down */
  private holdMs: number = STEP_UP.holdMs;
  /** When the last step up came (ms), or -Infinity */
  private upAtMs = -Infinity;
  /** Steps down that came within STEP_UP.flapMs of a step up */
  private flaps = 0;

  constructor(maxLevel: number, startLevel = 0, opts?: GovernorOptions) {
    this.maxLevel = maxLevel;
    this.levelNow = Math.min(startLevel, maxLevel);
    this.recover = opts?.recover ?? false;
  }

  /** Whether a step back up may still come in this session (recovering, and not given up after flips) */
  get recovering(): boolean {
    return this.recover && this.flaps < STEP_UP.maxFlaps;
  }

  get level(): number {
    return this.levelNow;
  }

  /** The level with every rung on */
  get floor(): number {
    return this.maxLevel;
  }

  /** The player chose other graphics: their ladder, from `level` (their own settings at 0) */
  reset(maxLevel: number, level = 0): void {
    this.maxLevel = maxLevel;
    this.cappedFrom = null;
    this.levelNow = Math.min(level, maxLevel);
    this.floorSaid = false;
    this.clearWindow();
    // The player's own choice: the flips of the last ladder say nothing about this one
    this.holdMs = STEP_UP.holdMs;
    this.flaps = 0;
    this.upAtMs = -Infinity;
    // A change of graphics may hitch: judged again a grace period after the next frame
    if (this.started) this.graceUntilMs = -1;
  }

  /**
   * Takes back the step just taken and makes `level` the floor for now (a step that must not be taken on these
   * frames: resolutionStepRefused); `uncap` gives the ladder its full length again
   */
  capAt(level: number): void {
    this.levelNow = Math.min(this.levelNow, level);
    this.cappedFrom ??= this.maxLevel;
    this.maxLevel = level;
  }

  /** The ladder's full length again after capAt (when the frames are no longer CPU-bound) */
  uncap(): void {
    if (this.cappedFrom === null) return;
    this.maxLevel = this.cappedFrom;
    this.cappedFrom = null;
    this.floorSaid = false;
  }

  /** Capped short of the ladder's end by capAt */
  get capped(): boolean {
    return this.cappedFrom !== null;
  }

  /** Capped and still CPU-bound at the cap: the next slow windows are judged again (their floor event asks again) */
  rearm(): void {
    this.floorSaid = false;
  }

  /** Driving stopped (pause, the menus, a replay, a hidden tab): judging resumes a grace period after the next frame */
  interrupt(): void {
    this.clearWindow();
    this.graceUntilMs = -1;
  }

  private clearWindow(): void {
    this.windowStartMs = -1;
    this.intervals = [];
    this.slowRun = 0;
    this.fineMs = 0;
  }

  /**
   * A frame drawn while driving, `intervalMs` after the previous drawn one, against `budgetMs`: what to do now. The
   * CPU's `pressure` (null where the browser has none) only shortens the run of slow seconds that steps down.
   * `headroom` (hasHeadroom): the readings leave room for a rung to come back; false holds the steps up
   */
  frame(nowMs: number, intervalMs: number, budgetMs: number, pressure: CpuPressureState | null = null, headroom = true): GovernorEvent | null {
    if (this.graceUntilMs < 0) {
      this.graceUntilMs = nowMs + (this.started ? STEP_DOWN.resumeGraceMs : STEP_DOWN.startGraceMs);
      this.started = true;
      return null;
    }
    if (nowMs < this.graceUntilMs) return null;
    if (this.windowStartMs < 0) {
      this.windowStartMs = nowMs;
      return null;
    }
    // A stall (a hidden tab, a debugger) is not the frame rate
    if (intervalMs > 0 && intervalMs < 1000) this.intervals.push(intervalMs);
    if (nowMs - this.windowStartMs < STEP_DOWN.windowMs) return null;
    this.windowStartMs = nowMs;
    const frames = this.intervals;
    this.intervals = [];
    if (frames.length < STEP_DOWN.minFrames) {
      this.slowRun = 0;
      return null;
    }
    const p90Ms = percentile(frames.sort((a, b) => a - b), STEP_DOWN.percentile);
    if (p90Ms <= budgetMs * STEP_DOWN.overBudget) {
      this.slowRun = 0;
      // Fine, with room to spare where a reading says so: a run of these brings the last rung back
      if (p90Ms <= budgetMs * STEP_UP.fineOverBudget && headroom) this.fineMs += STEP_DOWN.windowMs;
      else this.fineMs = 0;
      if (this.recovering && this.levelNow > 0 && this.fineMs >= this.holdMs) {
        this.levelNow--;
        this.upAtMs = nowMs;
        this.floorSaid = false;
        this.graceUntilMs = nowMs + STEP_DOWN.stepGraceMs;
        this.clearWindow();
        return { kind: "up", level: this.levelNow, p90Ms, budgetMs };
      }
      return null;
    }
    this.fineMs = 0;
    if (++this.slowRun < slowWindowsFor(pressure)) return null;
    this.slowRun = 0;
    if (this.levelNow >= this.maxLevel) {
      if (this.floorSaid) return null;
      this.floorSaid = true;
      return { kind: "floor", p90Ms, budgetMs };
    }
    // The rung that came back was needed: wait longer before the next try, and after a few, stay down
    if (nowMs - this.upAtMs <= STEP_UP.flapMs) {
      this.flaps++;
      this.holdMs = Math.min(STEP_UP.maxHoldMs, this.holdMs * 2);
    }
    this.upAtMs = -Infinity;
    this.levelNow++;
    this.graceUntilMs = nowMs + STEP_DOWN.stepGraceMs;
    this.windowStartMs = -1;
    return { kind: "step", level: this.levelNow, p90Ms, budgetMs };
  }
}

/**
 * What the last session ended on, for the next one in this page (a circuit switch remounts the drive): the player's
 * graphics it was for, the level, and when it last stepped down (ms, performance.now())
 */
let lastSession: { key: string; level: number; atMs: number; order?: readonly RungId[] } | null = null;

// The Lowest resolution is part of it: a level from another floor's ladder would name another rung
const choiceKey = (quality: GraphicsQuality, renderScale: number, opts?: PlanOptions) =>
  `${quality}@${renderScale.toFixed(2)}${opts?.touch ? ":t" : ""}${opts?.sharpLow ? ":s" : ""}${opts?.upscale ? `:u${opts.upscale}` : ""}${opts?.skip?.length ? `:k${opts.skip.join("+")}` : ""}>${minScaleOf(opts).toFixed(2)}`;

/**
 * Where a new session starts: one rung better than the last ended, when that was recent and on the same graphics.
 * `hotPressure`: the CPU's pressure was serious or critical within STEP_DOWN.pressureCoolMs (cpu-pressure.ts), and the
 * session starts where the last one ended instead (never better than without it)
 */
export function carriedLevel(quality: GraphicsQuality, renderScale: number, nowMs: number, opts?: PlanOptions, hotPressure = false): number {
  const last = lastSession;
  if (!last || last.key !== choiceKey(quality, renderScale, opts) || nowMs - last.atMs > STEP_DOWN.carryMs) return 0;
  return hotPressure ? last.level : Math.max(0, last.level - 1);
}

/** The rung order the carried level was taken in (orderForBound), so the carried level names the same rungs */
export function carriedOrder(quality: GraphicsQuality, renderScale: number, nowMs: number, opts?: PlanOptions, hotPressure = false): readonly RungId[] | undefined {
  return carriedLevel(quality, renderScale, nowMs, opts, hotPressure) > 0 ? lastSession?.order : undefined;
}

/** Remembers a session's level for the next (on every step, so a session that ends any way is remembered) */
export function rememberLevel(quality: GraphicsQuality, renderScale: number, level: number, nowMs: number, opts?: PlanOptions): void {
  lastSession = level > 0 ? { key: choiceKey(quality, renderScale, opts), level, atMs: nowMs, order: opts?.order } : null;
}
