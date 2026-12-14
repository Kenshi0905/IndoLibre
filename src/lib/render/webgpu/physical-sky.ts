import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  clamp,
  context as tslContext,
  dot,
  exp,
  float,
  fwidth,
  length,
  max,
  min,
  mix,
  positionGeometry,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { NodeSkyLook, NodePhysicalSky, SkyLightning, UltraSky } from "../golden-hour-environment";
import { LIGHTNING } from "../lightning-schedule";
import { cloudSkyFor, describeClouds, pickCloudRecipe, type CloudRecipe, type CloudSkySetup } from "../cloud-recipes";
import {
  cloudBaseAltitude,
  cloudsQualityFor,
  OVERCAST_TINT,
  sceneToECEFMatrix,
  sessionCloudDrift,
  SKY_MAX_RADIANCE,
  SKY_RADIANCE_SCALE,
  skyLookFor,
  type PhysicalSkyConditions,
  type SkyQuality,
} from "../physical-sky-look";
import { clouds as createCloudsPass, type CloudsPassNode } from "./clouds/CloudsPassNode";
import type { CloudsContext } from "./clouds/CloudsContext";
import { CloudLayers } from "./clouds/CloudLayers";
import { CloudShape, CloudShapeDetail, LocalWeather, Turbulence } from "./clouds/textures/generators";
import { AtmosphereContext } from "./clouds/takram/three-atmosphere/webgpu/AtmosphereContext";
import { AtmosphereParameters } from "./clouds/takram/three-atmosphere/webgpu/AtmosphereParameters";
import { MoonNode } from "./clouds/takram/three-atmosphere/webgpu/MoonNode";
import { SunNode } from "./clouds/takram/three-atmosphere/webgpu/SunNode";
import {
  getIndirectLuminance,
  getIndirectLuminanceToPoint,
  getSplitScalarIlluminance,
} from "./clouds/takram/three-atmosphere/webgpu/runtime";
import { inverseProjectionMatrix, inverseViewMatrix, projectionMatrix } from "./clouds/takram/three-geospatial/webgpu/accessors";
import { depthToViewZ, screenToPositionView } from "./clouds/takram/three-geospatial/webgpu/transformations";
import type { HdrStage } from "./post";
import { addNightSky, finiteRgb } from "./sky";

// One cloud graph for every sky: the weather's layer set (which lanes hold clouds, their exponents) stays uniforms
// instead of being compiled into the march, so a weather change builds no pipeline and every visit's WGSL is the same
// text (Dawn's disk cache keys on it). See CloudLayers.specialise
CloudLayers.specialise = false;

/*
 * The physical sky on WebGPU: the twin of physical-sky.ts on the vendored TSL port of the same libraries
 * (./clouds, see its README). The same look at the same settings (physical-sky-look.ts): the takram atmosphere for the
 * visible sky and the environment bake, the volumetric clouds at our presets and seed, aerial perspective on High
 * desktop, the night sky, rain greying and the overcast veil. The clouds and the haze go into the post chain as one HDR
 * stage before bloom and tone mapping (post.ts setHdrStage).
 *
 * What differs from WebGL
 *   - The clouds' ray-march jitter is the port's own generated blue noise (WebGL fetches ours).
 *   - Three screens: each side screen marches its own clouds (a pass and context per camera, sharing the noise
 *     volumes and the atmosphere), set up as the centre's every time the look changes. They cost about what one
 *     full-width screen's clouds do, as the three screens share the canvas.
 *   - The port refuses three's WebGL2 backend: `?renderer=webgpu-gl` keeps the classic sky.
 */

// The library's luminance at this scene's exposure: as WebGL's (both builds output the same luminance)
const LUMA = vec3(0.2126, 0.7152, 0.0722);
/** The library's haze at the camera (its defaults, as WebGL's): bounds the composite's depth test (#245) */
const HAZE_DENSITY_SCALE = 3e-5;
const HAZE_EXPONENT = 1e-3;
/** Ignore a pixel's aerial perspective within this distance (m), fading in to 4x it: float32 ECEF positions (#161) */
const AERIAL_NEAR_M = 10;
/**
 * The cloud cover over which the clouds' shadow on the ground fades out (from, gone): drifting shadows under broken
 * cloud, none once the deck has closed (overcast and rain), as WebGL High shows it
 */
const CLOSED_SKY_SHADOW = [0.65, 0.85] as const;

/**
 * The environment bake's sky radiance on WebGPU against WebGL High's, by the sine of the sun's elevation (linear in
 * between, flat beyond the ends). The port's atmosphere precomputes multiple scattering its own way (an all-orders
 * approximation where the WebGL library sums four orders), and the bake it lights the scene with came out about a
 * quarter too dark with the sun low: at golden hour (14 deg) everything in shade was 11-16 % darker than on WebGL
 * High while the visible sky matched within 3 %, at noon and in the morning 2 % brighter, at dusk 4 % darker.
 * Measured on RISE and Monaco against WebGL High, chase camera, every Ultra extra off. `?bakematch=<k>` multiplies it
 * (for tuning)
 */
const BAKE_MATCH: readonly (readonly [number, number])[] = [
  [-0.1, 1],
  [0.005, 1.06],
  [0.24, 1.4],
  [0.68, 0.97],
  [1, 0.95],
];

function bakeMatch(sunElevationSin: number): number {
  const tuned = typeof location !== "undefined" ? Number(new URLSearchParams(location.search).get("bakematch")) : NaN;
  const t = Number.isFinite(tuned) && tuned > 0 ? tuned : 1;
  const e = Number.isFinite(sunElevationSin) ? sunElevationSin : 0.25;
  let k = BAKE_MATCH[BAKE_MATCH.length - 1][1];
  if (e <= BAKE_MATCH[0][0]) k = BAKE_MATCH[0][1];
  else
    for (let i = 1; i < BAKE_MATCH.length; i++) {
      const [e1, k1] = BAKE_MATCH[i];
      if (e <= e1) {
        const [e0, k0] = BAKE_MATCH[i - 1];
        k = k0 + ((k1 - k0) * (e - e0)) / (e1 - e0);
        break;
      }
    }
  return k * t;
}

/**
 * Ultra's sky extras (adaptive-quality.ts `moonlight`, `lightning`), on the port's experiments:
 *   - moonlight: a full moon opposite the sun lights the clouds once the sun is 6 degrees down (`moonGain` over the
 *     physical 2.5e-6 of the sun, `moonColor`), and its disc shows in the sky (`moonDisc` over its physical radiance)
 */
const ULTRA_SKY = {
  moonGain: 12000,
  moonColor: [0.8, 0.86, 1] as const,
  moonDisc: 4000,
  /** Lightning (`lightning`): a flash's strength in the clouds at level 1 (`?lightninggain=` tunes it), its colour */
  lightningGain: 3e9,
  lightningColor: [0.78, 0.85, 1] as const,
} as const;

type N = THREE.Node<"vec4">;
// The vendored takram nodes come untyped (their files are ts-nocheck): their results are used as plain nodes here
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

type SkyUniforms = {
  skyRadianceScale: THREE.UniformNode<"float", number>;
  showSunDisc: THREE.UniformNode<"float", number>;
  overcast: THREE.UniformNode<"float", number>;
  nightSky: THREE.UniformNode<"float", number>;
  nightStars: THREE.UniformNode<"float", number>;
  rainDeck: THREE.UniformNode<"float", number>;
  rainDeckScale: THREE.UniformNode<"float", number>;
  /** Ultra's moon disc (visible sky only): 0 hides it */
  moon: THREE.UniformNode<"float", number>;
};

/** A side screen's clouds: its pass and its composites, and the depth and camera its composite tests against */
type SideClouds = { pass: CloudsPassNode; composites: Set<{ dispose(): void }>; depth: THREE.TextureNode | null; camera: THREE.Camera | null };

type SkyQuad = THREE.Mesh<THREE.PlaneGeometry, THREE.NodeMaterial & { uniforms: SkyUniforms }>;

/** The world-space direction through this pixel of the camera drawing it (the bake's cube faces, the probe, the mirrors) */
function viewDirectionWorld(): Loose {
  const positionView = (inverseProjectionMatrix(null) as Loose).mul(vec4(positionGeometry, 1)).xyz;
  return (inverseViewMatrix(null) as Loose).mul(vec4(positionView, 0)).xyz;
}

/**
 * The visible sky (sun disc on) or the bake's (off): a clip-space quad on the far plane, drawn after the opaque scene so
 * early-Z skips it. The atmosphere's sky radiance with physical-sky.ts SKY_FRAGMENT_PATCHES' additions
 */
function createSkyQuad(atmosphere: AtmosphereContext, look: NodeSkyLook, sun: boolean, name: string): SkyQuad {
  const u: SkyUniforms = {
    skyRadianceScale: uniform(SKY_RADIANCE_SCALE),
    showSunDisc: uniform(sun ? 1 : 0),
    overcast: uniform(0),
    nightSky: uniform(0),
    nightStars: uniform(0),
    rainDeck: uniform(0),
    rainDeckScale: uniform(SKY_RADIANCE_SCALE),
    moon: uniform(0),
  };
  const a = atmosphere as Loose;
  const material = new THREE.NodeMaterial() as THREE.NodeMaterial & { uniforms: SkyUniforms };
  material.vertexNode = Fn((builder: { renderer: { reversedDepthBuffer?: boolean } }) =>
    vec4(positionGeometry.xy, builder.renderer.reversedDepthBuffer === true ? 0 : 1, 1)
  )();
  material.colorNode = Fn(() => {
    const directionWorld = viewDirectionWorld();
    const rayECEF = a.matrixWorldToECEF.mul(vec4(directionWorld, 0)).xyz.toVertexStage().normalize().toConst();
    const eye = a.cameraPositionUnit.add(a.altitudeCorrectionUnit).toConst();
    const transfer = (getIndirectLuminance as Loose)(eye, rayECEF, vec2(0), a.sunDirectionECEF).toConst();
    const out = (transfer.get("luminance") as Loose).toVar();
    if (sun) {
      const disc = new SunNode() as Loose;
      disc.rayDirectionECEF = rayECEF;
      out.addAssign(disc.rgb.mul(disc.a).mul(u.showSunDisc).mul(transfer.get("transmittance")));
      // Ultra's moon: lit by the sun from behind the viewer, so full opposite it (ULTRA_SKY)
      const moon = new MoonNode() as Loose;
      moon.rayDirectionECEF = rayECEF;
      moon.intensity.value = ULTRA_SKY.moonDisc;
      If(u.moon.greaterThan(0), () => {
        out.addAssign(moon.rgb.mul(moon.a).mul(u.moon).mul(transfer.get("transmittance")));
      });
    }
    out.mulAssign(u.skyRadianceScale);
    const luma = dot(out, LUMA);
    out.assign(mix(out, vec3(luma).mul(vec3(OVERCAST_TINT.r, OVERCAST_TINT.g, OVERCAST_TINT.b)), u.overcast));
    If(u.rainDeck.greaterThan(0), () => {
      // Under a rain deck the sky above the horizon goes flat grey at the mean of the sky's light from every direction
      const deckSky = (getSplitScalarIlluminance as Loose)(eye, a.sunDirectionECEF).get("indirect");
      const deckLuma = dot(deckSky, LUMA).mul(0.25 / Math.PI).mul(u.rainDeckScale);
      const deckAbove = smoothstep(-0.02, 0.02, dot(rayECEF, eye.normalize()));
      out.assign(mix(out, vec3(deckLuma).mul(vec3(OVERCAST_TINT.r, OVERCAST_TINT.g, OVERCAST_TINT.b)), u.rainDeck.mul(deckAbove)));
    });
    const dirN = directionWorld.normalize().toVar();
    addNightSky(look, out, dirN as Loose, u.nightSky as Loose, u.nightStars as Loose, length(fwidth(dirN)) as Loose);
    // A non-finite texel would turn the baked environment NaN
    return vec4(finiteRgb(min(out, vec3(SKY_MAX_RADIANCE)) as Loose), 1);
  })();
  material.depthWrite = false;
  material.fog = false;
  material.uniforms = u;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material) as SkyQuad;
  mesh.frustumCulled = false;
  mesh.renderOrder = 1000;
  mesh.name = name;
  mesh.visible = false;
  return mesh;
}

/**
 * The atmosphere at WebGL's parameters: the WebGL library precomputes with a ground albedo of 0.1, the port's default
 * is 0.3, and the light the ground sends back up made the WebGPU sky's horizon and the environment bake ~10 % brighter
 * (the shadowed sides of everything lit by it)
 */
function makeAtmosphere(): AtmosphereContext {
  const parameters = new AtmosphereParameters();
  parameters.groundAlbedo.setScalar(0.1);
  return new AtmosphereContext(parameters);
}

/** physical-sky.ts PhysicalSky's twin (golden-hour-environment.ts drives either through NodePhysicalSky) */
class WebGPUPhysicalSky implements NodePhysicalSky {
  readonly isNodePhysicalSky = true as const;
  readonly mesh: SkyQuad;
  readonly bakeMesh: SkyQuad;
  ready = false;

  private readonly renderer: THREE.WebGPURenderer;
  private readonly atmosphere = makeAtmosphere();
  private readonly pass: CloudsPassNode;
  private readonly textures = [new LocalWeather(), new CloudShape(), new CloudShapeDetail(), new Turbulence()] as const;
  private readonly worldToECEF = sceneToECEFMatrix(new THREE.Matrix4() as never) as unknown as THREE.Matrix4;
  private readonly previousContext: Loose;
  private quality: SkyQuality = "high";
  private aerialAllowed = true;
  private touch: boolean;
  private cloud = 0;
  private rain = 0;
  private sunElevationSin = 0.25;
  private windX = 0;
  private windZ = 0;
  private seed = 1;
  private recipe: CloudRecipe | null = null;
  private readonly setup: CloudSkySetup = cloudSkyFor(pickCloudRecipe(1, 0, 0), 0, 0);
  private readonly logRecipes = typeof location !== "undefined" && new URLSearchParams(location.search).has("cloudseed");
  private anyClouds = true;
  private readonly drift = new THREE.Vector2();
  private disposed = false;
  /** The composite's and the haze's uniforms (skyLookFor) */
  private readonly u = {
    cloudsScale: uniform(1),
    cloudsGrey: uniform(0),
    cloudsNightGlow: uniform(new THREE.Vector3()),
    cloudsBase: uniform(1e6),
    coverage: uniform(0.3),
    cameraHeight: uniform(0),
    aerialScale: uniform(1),
    aerialGrey: uniform(0),
    aerialStrength: uniform(0),
    cloudShadowStrength: uniform(0),
  };
  private stageKey = "";
  private stage: HdrStage | null = null;
  private readonly composites = new Set<{ dispose(): void }>();
  /** Ultra's sky extras (setUltraSky) */
  private ultraSky: UltraSky = { moonlight: false };
  /** A storm's rain has come this session (Ultra's lightning term stays in the clouds' march from then on) */
  private stormed = false;
  /** Ultra's lightning flash in the clouds now (setLightning; ECEF), or null */
  private flash: { position: THREE.Vector3; intensity: number; colour: THREE.Vector3 } | null = null;
  private readonly lightningGain = (() => {
    const v = Number(new URLSearchParams(window.location.search).get("lightninggain"));
    return Number.isFinite(v) && v > 0 ? v : ULTRA_SKY.lightningGain;
  })();
  /** Moonlight in the clouds (ULTRA_SKY `moonGain`; `?moongain=` tunes it) */
  private readonly moonGain = (() => {
    const v = Number(new URLSearchParams(window.location.search).get("moongain"));
    return Number.isFinite(v) && v > 0 ? v : ULTRA_SKY.moonGain;
  })();
  /** The sun's direction in the atmosphere's frame (the moon sits opposite it) */
  private readonly sunECEF = new THREE.Vector3(0, 1, 0);
  /** The side screens' clouds, by camera (the main screen's are `pass`) */
  private readonly sides = new Map<THREE.Camera, SideClouds>();

  constructor(rendererIn: unknown, onReady: () => void, look: NodeSkyLook, touch: boolean) {
    this.renderer = rendererIn as THREE.WebGPURenderer;
    this.touch = touch;
    const atmosphere = this.atmosphere as Loose;
    atmosphere.matrixWorldToECEF.value.copy(this.worldToECEF);
    // The moon's surface frame (its disc's shading): no libration, the identity
    if (!atmosphere.matrixMoonFixedToECEF.value) atmosphere.matrixMoonFixedToECEF.value = new THREE.Matrix4();
    this.mesh = createSkyQuad(this.atmosphere, look, true, "PhysicalSky");
    this.bakeMesh = createSkyQuad(this.atmosphere, look, false, "PhysicalSkyBake");

    this.pass = createCloudsPass({ sceneDepth: null });
    const ctx = this.pass.cloudsContext;
    const [localWeather, shape, shapeDetail, turbulence] = this.textures;
    Object.assign(ctx, { localWeatherTexture: localWeather, shapeTexture: shape, shapeDetailTexture: shapeDetail, turbulenceTexture: turbulence });
    ctx.worldToECEFMatrix.copy(this.worldToECEF);
    ctx.lightShafts = false;
    this.pass.compositeFilter = (c) => this.shapeClouds(c);
    this.u.cameraHeight.onRenderUpdate(() => ctx.cameraHeight);

    // The atmosphere and the clouds reach their nodes through the renderer's context (one sky per renderer)
    this.previousContext = this.renderer.contextNode;
    this.renderer.contextNode = tslContext({
      ...(this.previousContext.value as Record<string, unknown>),
      getAtmosphere: () => this.atmosphere,
      getClouds: () => ctx,
    });

    // The atmosphere's lookup tables compute on idle callbacks once its nodes first render: the sky shows after the
    // fourth (irradiance) is done. Until then the classic sky stays up
    let computed = 0;
    const lut = (this.atmosphere as Loose).lutNode;
    const onUpdate = () => {
      if (this.disposed || this.ready || ++computed < 4) return;
      lut.removeEventListener("update", onUpdate);
      this.ready = true;
      this.applyLook();
      onReady();
    };
    lut.addEventListener("update", onUpdate);
    // Something has to draw the atmosphere's nodes for the tables to start: the bake's sky does, hidden meanwhile
    this.kickOff();
    // The perf harness and parity checks read it under `?profile`
    if (new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcPhysicalSky?: unknown }).__lcPhysicalSky = this;
  }

  /** Renders the bake's sky once off screen so the lookup tables start computing (they compute from a frame's update) */
  private kickOff(): void {
    const scene = new THREE.Scene();
    const quad = this.bakeMesh.clone();
    quad.visible = true;
    scene.add(quad);
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    const target = new THREE.RenderTarget(8, 8, { type: THREE.HalfFloatType });
    const r = this.renderer;
    const previous = r.getRenderTarget();
    try {
      r.setRenderTarget(target);
      r.render(scene, camera);
    } finally {
      r.setRenderTarget(previous);
      target.dispose();
    }
  }

  setConditions(c: PhysicalSkyConditions): void {
    this.sunElevationSin = Number.isFinite(c.sunDirection.y) ? c.sunDirection.y : 0.25;
    const sunECEF = this.sunECEF.copy(c.sunDirection).transformDirection(this.worldToECEF);
    (this.atmosphere as Loose).sunDirectionECEF.value.copy(sunECEF);
    this.pass.cloudsContext.sunDirection.copy(sunECEF);
    this.cloud = THREE.MathUtils.clamp(c.cloud, 0, 1);
    this.rain = THREE.MathUtils.clamp(c.rain, 0, 1);
    this.windX = Number.isFinite(c.windVxMs) ? c.windVxMs! : 0;
    this.windZ = Number.isFinite(c.windVzMs) ? c.windVzMs! : 0;
    this.applyLook();
  }

  setUltraSky(extras: UltraSky): void {
    this.ultraSky = { ...extras };
    this.applyLook();
  }

  /** Ultra's sky extras on a clouds context (ULTRA_SKY): the experiments on or off, and their settings for now */
  private applyUltraSky(ctx: CloudsContext): void {
    const x = this.ultraSky;
    // Lightning's term in the march from the first rain a storm can flash in, kept from then on (its graph is built
    // once: rain wavering round the threshold never rebuilds it, nor resets the clouds' history)
    if (this.rain >= LIGHTNING.fromRain) this.stormed = true;
    const lightning = Boolean(x.lightning) && this.stormed;
    ctx.experimental = { moonlight: x.moonlight, lightning };
    if (!lightning) ctx.lightning = null;
    ctx.moonDirection.copy(this.sunECEF).negate();
    ctx.moonGain = this.moonGain;
    ctx.moonColor.set(...ULTRA_SKY.moonColor);
  }

  setLightning(flash: SkyLightning | null): void {
    const ctx = this.pass.cloudsContext;
    if (!flash || !(flash.level > 0) || !ctx.experimental.lightning) {
      ctx.lightning = null;
      for (const side of this.sides.values()) side.pass.cloudsContext.lightning = null;
      return;
    }
    this.flash ??= { position: new THREE.Vector3(), intensity: 0, colour: new THREE.Vector3(...ULTRA_SKY.lightningColor) };
    this.flash.position.copy(flash.position).applyMatrix4(this.worldToECEF);
    this.flash.intensity = flash.level * this.lightningGain;
    ctx.lightning = this.flash;
    for (const side of this.sides.values()) side.pass.cloudsContext.lightning = this.flash;
  }

  get cloudBaseM(): number | null {
    return this.anyClouds && this.cloudsActive ? cloudBaseAltitude(this.setup) : null;
  }

  setSeed(seed: number): void {
    this.seed = seed;
    this.recipe = null;
  }

  get cloudTypes(): string[] {
    return this.recipe ? describeClouds(this.recipe, this.cloud, this.rain) : [];
  }

  setQuality(quality: SkyQuality, aerialAllowed = quality === "high"): void {
    this.quality = quality;
    this.aerialAllowed = aerialAllowed;
    const { preset, resolutionScale } = cloudsQualityFor(quality, this.touch);
    const ctx = this.pass.cloudsContext;
    if (ctx.qualityPreset !== preset) ctx.qualityPreset = preset;
    ctx.resolutionScale = resolutionScale;
    ctx.lightShafts = false;
    this.applyLook();
  }

  get showing(): boolean {
    return this.ready && this.quality !== "low";
  }

  get cloudsActive(): boolean {
    return this.showing && this.anyClouds;
  }

  get aerialActive(): boolean {
    return this.showing && this.quality === "high" && this.aerialAllowed && !this.touch;
  }

  /** The post chain's stage for what shows now: a new one whenever the clouds or the haze come or go */
  get hdrStage(): HdrStage | null {
    const clouds = this.cloudsActive;
    const aerial = this.aerialActive;
    const key = `${clouds ? "c" : ""}${aerial ? "a" : ""}`;
    if (key !== this.stageKey) {
      this.stageKey = key;
      this.stage = key ? (color, depth, camera, main = true) => this.buildStage(color, depth, camera, clouds, aerial, main) : null;
    }
    return this.stage;
  }

  tick(dtSeconds: number): void {
    const ctx = this.pass.cloudsContext;
    if (Number.isFinite(dtSeconds) && dtSeconds > 0) ctx.time += Math.min(dtSeconds, 0.25);
    ctx.frame += 1;
    for (const side of this.sides.values()) {
      side.pass.cloudsContext.time = ctx.time;
      side.pass.cloudsContext.frame += 1;
    }
  }

  /** A side screen's clouds: its own pass and context (their history follows its camera), the main one's noise volumes */
  private sideClouds(camera: THREE.Camera): SideClouds {
    let side = this.sides.get(camera);
    if (side) return side;
    const pass = createCloudsPass({ sceneDepth: null });
    const ctx = pass.cloudsContext;
    const [localWeather, shape, shapeDetail, turbulence] = this.textures;
    Object.assign(ctx, { localWeatherTexture: localWeather, shapeTexture: shape, shapeDetailTexture: shapeDetail, turbulenceTexture: turbulence });
    ctx.worldToECEFMatrix.copy(this.worldToECEF);
    const made: SideClouds = { pass, composites: new Set(), depth: null, camera };
    pass.compositeFilter = (c) => this.shapeClouds(c, made.depth, made.camera);
    this.sides.set(camera, made);
    this.syncSide(made);
    return made;
  }

  /** A side screen's clouds set up as the main screen's (the look, the quality, the drift, the clock) */
  private syncSide(side: SideClouds): void {
    const from = this.pass.cloudsContext;
    const to = side.pass.cloudsContext;
    if (to.qualityPreset !== from.qualityPreset) to.qualityPreset = from.qualityPreset;
    to.resolutionScale = from.resolutionScale;
    to.lightShafts = false;
    to.acceptedWarnings = from.acceptedWarnings;
    to.coverage = from.coverage;
    for (let i = 0; i < 4; i++) to.cloudLayers[i].copy(from.cloudLayers[i]);
    to.localWeatherRepeat.copy(from.localWeatherRepeat);
    to.localWeatherOffset.copy(from.localWeatherOffset);
    to.localWeatherVelocity.copy(from.localWeatherVelocity);
    to.shapeOffset.copy(from.shapeOffset);
    to.shapeDetailOffset.copy(from.shapeDetailOffset);
    to.sunDirection.copy(from.sunDirection);
    to.time = from.time;
    to.experimental = from.experimental;
    to.lightning = from.lightning;
    to.moonDirection.copy(from.moonDirection);
    to.moonGain = from.moonGain;
    to.moonColor.copy(from.moonColor);
  }

  /** The clouds over the scene's HDR image, with the aerial perspective under them on High (one camera: the main one) */
  private buildStage(color: THREE.TextureNode, depth: THREE.TextureNode, camera: THREE.Camera, clouds: boolean, aerial: boolean, main: boolean): N {
    // The side screens share the main camera's eye, so the atmosphere follows the main one alone
    const side = main ? null : this.sideClouds(camera);
    const pass = side ? side.pass : this.pass;
    const composites = side ? side.composites : this.composites;
    for (const c of composites) c.dispose();
    composites.clear();
    if (main) (this.atmosphere as Loose).camera = camera;
    let hdr: N = color as unknown as N;
    if (clouds) {
      pass.sceneDepth = depth as never;
      pass.camera = camera;
      // Marched at its screen's size (the scene pass's), not the whole canvas's: one of three screens is a third of it
      pass.sizeSource = () => {
        const image = (depth as Loose).value?.image as { width?: number; height?: number } | undefined;
        return image?.width && image.height ? { width: image.width, height: image.height } : null;
      };
    }
    if (aerial) hdr = this.aerialPerspective(color, depth, camera, clouds, pass);
    if (!clouds) return hdr;
    if (side) {
      side.depth = depth;
      side.camera = camera;
    } else {
      this.depth = depth;
      this.camera = camera;
    }
    const composite = pass.composite(hdr as never);
    composites.add(composite as unknown as { dispose(): void });
    return composite as unknown as N;
  }

  private depth: THREE.TextureNode | null = null;
  private camera: THREE.Camera | null = null;

  /** World position of this pixel's surface, its distance (m) from the camera, and whether it has one (not the sky) */
  private surface(depth: THREE.TextureNode, camera: THREE.Camera): { world: Loose; distance: Loose; hasSurface: Loose } {
    const d = (depth as Loose).sample(uv()).r.toConst();
    const reversed = this.renderer.reversedDepthBuffer === true;
    const hasSurface = reversed ? d.greaterThan(1e-7) : d.lessThan(1 - 1e-7);
    const viewZ = (depthToViewZ as Loose)(d, camera);
    const positionView = (screenToPositionView as Loose)(uv(), d, viewZ, projectionMatrix(camera), inverseProjectionMatrix(camera)).toConst();
    const world = (inverseViewMatrix(camera) as Loose).mul(vec4(positionView, 1)).xyz.toConst();
    return { world, distance: length(positionView), hasSurface };
  }

  /** physical-sky.ts AERIAL_PERSPECTIVE_PATCHES on the scene's image: haze to each surface, and the clouds' shadows */
  private aerialPerspective(color: THREE.TextureNode, depth: THREE.TextureNode, camera: THREE.Camera, clouds: boolean, pass: CloudsPassNode): N {
    const a = this.atmosphere as Loose;
    const u = this.u;
    return Fn(() => {
      const out = vec4(color as Loose).toVar();
      const { world, distance, hasSurface } = this.surface(depth, camera);
      if (clouds) {
        // Lit surfaces under the clouds take their shadow, near ones too (as on WebGL): inside the haze's near gate
        // below, the road within 10 m of the camera kept full sun under an overcast sky, a lighter disc round the car
        If(hasSurface, () => {
          const sunT = clamp(pass.cloudShadowAt(world), 0, 1);
          out.rgb.mulAssign(mix(float(1), sunT, u.cloudShadowStrength));
        });
      }
      If(hasSurface.and(u.aerialStrength.greaterThan(0)).and(distance.greaterThan(AERIAL_NEAR_M)), () => {
        const radiance = out.rgb.toVar();
        const worldToUnit = a.parametersNode.worldToUnit;
        const pointUnit = a.matrixWorldToECEF.mul(vec4(world, 1)).xyz.mul(worldToUnit).add(a.altitudeCorrectionUnit);
        const eye = a.cameraPositionUnit.add(a.altitudeCorrectionUnit);
        const transfer = (getIndirectLuminanceToPoint as Loose)(eye, pointUnit, vec2(0), a.sunDirectionECEF).toConst();
        const transmittance = clamp(finiteRgb(transfer.get("transmittance")), 0, 1);
        const inscatter = max(finiteRgb(transfer.get("luminance")), vec3(0)).mul(u.aerialScale).toVar();
        inscatter.assign(mix(inscatter, vec3(dot(inscatter, LUMA)).mul(vec3(OVERCAST_TINT.r, OVERCAST_TINT.g, OVERCAST_TINT.b)), u.aerialGrey));
        const weight = u.aerialStrength.mul(smoothstep(AERIAL_NEAR_M, AERIAL_NEAR_M * 4, distance));
        radiance.assign(mix(radiance, radiance.mul(transmittance), weight).add(inscatter.mul(weight)));
        out.rgb.assign(radiance);
      });
      return out;
    })() as unknown as N;
  }

  /**
   * physical-sky.ts CLOUDS_COMPOSITE_PATCHES on the resolved cloud sample: depth-tested against the scene (#245), scaled
   * to the scene, greyed in rain, lit from below at night
   */
  private shapeClouds(sample: N, depth = this.depth, camera = this.camera): N {
    const u = this.u;
    return Fn(() => {
      const c = vec4(sample as Loose).toVar();
      if (depth && camera) {
        const { world, distance, hasSurface } = this.surface(depth, camera);
        If(hasSurface, () => {
          // The higher end of the sight line above the scene's origin; the Earth's curvature lowers the cloud base by
          // d^2 / 2R under a surface d away
          const surfaceY = world.y.add(distance.mul(distance).mul(7.85e-8));
          const cameraY = (inverseViewMatrix(camera) as Loose).element(3).y;
          If(max(cameraY, surfaceY).lessThan(u.cloudsBase), () => {
            const hazeDensity = clamp(u.coverage.sub(0.2).div(0.2), 0, 1).mul(HAZE_DENSITY_SCALE).mul(exp(u.cameraHeight.negate().mul(HAZE_EXPONENT)));
            const maxAlpha = float(1).sub(exp(hazeDensity.negate().mul(distance)));
            c.mulAssign(min(1, maxAlpha.div(max(c.w, 1e-6))));
          });
        });
      }
      const rgb = c.rgb.mul(u.cloudsScale).toVar();
      rgb.assign(mix(rgb, vec3(dot(rgb, LUMA)).mul(vec3(OVERCAST_TINT.r, OVERCAST_TINT.g, OVERCAST_TINT.b)), u.cloudsGrey));
      rgb.addAssign(u.cloudsNightGlow.mul(c.w));
      return vec4(rgb, c.w);
    })() as unknown as N;
  }

  private ensureRecipe(): CloudRecipe {
    if (this.recipe) return this.recipe;
    const r = pickCloudRecipe(this.seed, this.cloud, this.rain);
    this.recipe = r;
    const ctx = this.pass.cloudsContext;
    ctx.localWeatherRepeat.setScalar(r.repeat);
    // The pattern starts where the seed says now: the port offsets it by velocity x time
    ctx.localWeatherOffset.set(r.offset[0], r.offset[1]).addScaledVector(ctx.localWeatherVelocity, -ctx.time);
    ctx.shapeOffset.set(r.shapeOffset[0], r.shapeOffset[1], r.shapeOffset[2]);
    ctx.shapeDetailOffset.set(r.shapeOffset[1], r.shapeOffset[2], r.shapeOffset[0]);
    if (this.logRecipes) console.info(`[physical-sky] cloud seed ${r.seed}: ${describeClouds(r, this.cloud, this.rain).join(", ") || "clear"}`);
    return r;
  }

  private applyLook(): void {
    if (this.disposed) return;
    const { cloud, rain } = this;
    this.mesh.visible = this.showing;
    this.bakeMesh.visible = this.showing;
    const recipe = this.ensureRecipe();
    cloudSkyFor(recipe, cloud, rain, this.setup);
    this.anyClouds = this.setup.layers.some((l) => l.height > 0);
    const ctx = this.pass.cloudsContext;
    ctx.coverage = this.setup.coverage;
    this.u.coverage.value = this.setup.coverage;
    for (let i = 0; i < 4; i++) ctx.cloudLayers[i].set(this.setup.layers[i]);
    this.applyUltraSky(ctx);
    const a = this.atmosphere as Loose;
    a.moonDirectionECEF.value.copy(ctx.moonDirection);
    this.u.cloudsBase.value = cloudBaseAltitude(this.setup);
    // A new drift keeps the pattern where it is: the port places it at offset + velocity x time
    sessionCloudDrift(this.windX, this.windZ, recipe.calmDriftRad, this.worldToECEF, recipe.repeat, this.drift);
    if (!this.drift.equals(ctx.localWeatherVelocity)) {
      ctx.localWeatherOffset.addScaledVector(ctx.localWeatherVelocity, ctx.time).addScaledVector(this.drift, -ctx.time);
      ctx.localWeatherVelocity.copy(this.drift);
    }
    const look = skyLookFor({
      cloud,
      rain,
      sunElevationSin: this.sunElevationSin,
      volumetric: this.cloudsActive,
      aerialActive: this.aerialActive,
      jitterReady: true,
    });
    this.u.cloudsScale.value = look.cloudsScale;
    this.u.cloudsGrey.value = look.cloudsGrey;
    this.u.cloudsNightGlow.value.set(...look.cloudsNightGlow);
    const sky = this.mesh.material.uniforms;
    const bake = this.bakeMesh.material.uniforms;
    // The visible sky dims with the rain clouds; the bake keeps the full scale (as on WebGL)
    sky.skyRadianceScale.value = look.skyRadianceScale;
    bake.skyRadianceScale.value = SKY_RADIANCE_SCALE * bakeMatch(this.sunElevationSin);
    bake.overcast.value = look.bakeOvercast;
    sky.overcast.value = look.skyOvercast;
    for (const s of [sky, bake]) {
      s.rainDeck.value = look.rainDeck;
      s.rainDeckScale.value = look.rainDeckScale;
      s.nightSky.value = look.nightSky;
    }
    sky.nightStars.value = look.nightStars;
    bake.nightStars.value = 0;
    sky.showSunDisc.value = look.showSunDisc;
    sky.moon.value = this.ultraSky.moonlight ? look.nightSky : 0;
    this.u.aerialScale.value = look.aerialRadianceScale;
    this.u.aerialGrey.value = look.aerialGrey;
    this.u.aerialStrength.value = look.aerialStrength;
    // The closed deck's shadow is the same everywhere: on this image it would only darken the whole frame, the shade
    // under a car most (the tone curve's toe), where WebGL's keeps its light (CLOSED_SKY_SHADOW)
    this.u.cloudShadowStrength.value = look.cloudShadowStrength * (1 - THREE.MathUtils.smoothstep(this.cloud, CLOSED_SKY_SHADOW[0], CLOSED_SKY_SHADOW[1]));
    for (const side of this.sides.values()) this.syncSide(side);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const m of [this.mesh, this.bakeMesh]) {
      m.removeFromParent();
      m.geometry.dispose();
      m.material.dispose();
    }
    for (const c of this.composites) c.dispose();
    this.composites.clear();
    for (const side of this.sides.values()) {
      for (const c of side.composites) c.dispose();
      const sideCtx = side.pass.cloudsContext;
      side.pass.dispose();
      // The noise volumes are the main context's: let go of them before the side's context releases what it holds
      sideCtx.localWeatherTexture = null;
      sideCtx.shapeTexture = null;
      sideCtx.shapeDetailTexture = null;
      sideCtx.turbulenceTexture = null;
      sideCtx.dispose();
    }
    this.sides.clear();
    const ctx = this.pass.cloudsContext;
    this.pass.dispose();
    ctx.localWeatherTexture = null;
    ctx.shapeTexture = null;
    ctx.shapeDetailTexture = null;
    ctx.turbulenceTexture = null;
    ctx.dispose();
    for (const t of this.textures) t.dispose();
    this.atmosphere.dispose();
    this.renderer.contextNode = this.previousContext;
  }
}

/** The physical sky on WebGPU (the kit's `createPhysicalSky`); null on three's WebGL2 backend, which the port refuses */
export function createWebGPUPhysicalSky(renderer: unknown, onReady: () => void, look: NodeSkyLook, touch: boolean): NodePhysicalSky | null {
  const backend = (renderer as { backend?: { isWebGPUBackend?: boolean } }).backend;
  if (backend?.isWebGPUBackend !== true) return null;
  return new WebGPUPhysicalSky(renderer, onReady, look, touch);
}
