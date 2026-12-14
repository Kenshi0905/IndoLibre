/**
 * Everything WebGPU-only (three/webgpu, three/tsl), loaded with one dynamic import when a WebGPU renderer is prepared
 * (webgpu-renderer.ts). Never import this folder statically from code WebGL players load. Each module here registers
 * its node patches (node-patches.ts) or adds what the session builds on WebGPU to the kit below.
 */
import type * as THREE from "three";
import type { NodePhysicalSky, NodeSkyKit, NodeSkyLook, PostLook } from "../golden-hour-environment";
import { createWebGPUPostFx, type WebGPUPostFx } from "./post";
import { nodeSky } from "./sky";
// The physical sky: the vendored atmosphere and volumetric clouds (./clouds)
import { createWebGPUPhysicalSky } from "./physical-sky";
// Registers the reflecting mirror glass's node patch, and builds the HUD mirror's composite
import { virtualMirror } from "./mirrors";
import type { VirtualMirrorGpu } from "../virtual-mirror";
// The raw-GLSL effects' node twins (rain, spray, headlight cones, tyre smoke, the water on the glass)
import { effects } from "./effects";
import type { EffectsGpu } from "../effects-gpu";
// The world materials' node patches register themselves (node-patches.ts)
import "./world-patches";
// Specular anti-aliasing over every standard and physical node material (specular-aa.ts)
import "./specular-aa";
// Wires kept about a pixel wide (wire-aa.ts)
import "./wire-aa";
// Ultra's TAA mip bias over every scene texture (mip-bias.ts; post.ts sets it)
import "./mip-bias";
// `?profile`: names the object and material behind three's "Vertex attribute not found" warning
import "./attribute-probe";
import "./probe-grid";
import "./asphalt";
import "./scenery";
import "./surface-detail";
// The cars' node patches: tyres, paint and liveries, lamp light and the other cars' beams
import "./car-tyres";
import "./car-paint";
import "./mirror-glass";
import "./car-surface";
import "./car-light";
// The grandstand crowd, marshals and camera flashes (crowds.ts)
import "./crowds";
// Ultra's trackside grass blades (grass-edge.ts)
import "./grass-blades";
// Ultra's retroreflective signs, boards and vests (retroreflection.ts)
import "./retroreflection";
// Ultra's ghost outline and the TV cameras' see-through (their patches register; post.ts switches them)
import "./ghost-rim";
import "./occlusion-dither";
// The AI field's instanced pool's shared emissive copies
import "./car-pool";
import { createGpuTimer, inspectorRequested, openInspector } from "./gpu-timing";
import type { GpuTimer } from "../gpu-layer";
// The sun's cascaded shadow with as many cascades as Ultra asks for (three's, vendored)
import { SunLightNodeN, sunShadowStats } from "./sun-shadow-node";
import { useSunCascades } from "./sun-cascades";
import { carPassPrecompiles, type PassPrecompile } from "./pass-precompile";
// Ultra's night: clustered lighting, the circuit's lamps and the other cars' beams as real lights
import { createNightLights, installClusteredLighting } from "./night-lights";
import type { NightLightsGpu } from "../night-lights-gpu";
// Ultra's shaped, shadowed headlight for the player's car
import { makeShapedHeadlight, shapeHeadlightSpot } from "./headlight-beam";
// Ultra's rain on the glass: the windscreen's drops in compute shaders
import { createRainGlass } from "./rain-glass";
import type { RainGlassGpu, RainGlassOptions } from "../rain-glass-gpu";
import type { HeadlightSpotParams } from "../car-headlights";
// Ultra's particles: smoke, spray, dust, gravel, sparks, flames and steam moved in compute shaders
import { createGpuParticles } from "./gpu-particles";
import type { GpuParticlesGpu, GpuParticlesOptions } from "../gpu-particles-gpu";
// Points drawn as sized sprites (WebGPU has no point size)
import { pointsAsSprites } from "./points-sprites";
// Pipelines kept after their last user, for the next switch back (pipeline-retention.ts)
import { retainPipelines, type PipelineRetention } from "./pipeline-retention";
// A pipeline whose creation failed is made again at its next draw (pipeline-retry.ts)
import { retryFailedPipelines } from "./pipeline-retry";
// GT7 tone mapping as the renderer's CustomToneMapping (the post chain and the HUD mirror use it directly)
import { installGt7ToneMapping } from "./gt7-tone-mapping-node";
import { dedupeDynamicUploads, mergeUniformUploads, type DynamicUploadStats } from "./upload-merge";
import { installStaticDraws, type StaticDrawStats } from "./static-draws";
import { installRenderObjectCache, type RenderObjectCacheStats } from "./render-object-cache";
import { installDrawingPipeline } from "./drawing-pipeline";
import { installStaticBundles, type StaticBundleStats } from "./static-bundles";

export type { HdrStage, WebGPUPostFx } from "./post";

export interface WebGPUKit {
  readonly ready: true;
  /** The post-processing chain (createPostFx's twin): MSAA, bloom, RCAS, GT7 tone mapping, the display grade, three screens */
  createPostFx(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    opts: { look: PostLook; touch: boolean; multisampling?: number }
  ): WebGPUPostFx;
  /** The classic sky and its environment bake (createGoldenHourEnvironment's `nodeSky`) */
  readonly nodeSky: NodeSkyKit;
  /** The HUD mirror's on-screen composite (virtual-mirror.ts) */
  readonly virtualMirror: VirtualMirrorGpu;
  /** The effects drawn with raw GLSL on WebGL, as node materials (effects-gpu.ts) */
  readonly effects: EffectsGpu;
  /** The GPU layer's timer on timestamp queries (gpu-layer.ts), or null; `wanted` false switches timestamps off */
  createGpuTimer(renderer: THREE.WebGLRenderer, wanted: boolean): GpuTimer | null;
  /** `?perf=inspector`: whether the page asked for three's Inspector */
  inspectorRequested(): boolean;
  /** Opens three's Inspector (its own lazily loaded chunk) */
  openInspector(renderer: THREE.WebGLRenderer): Promise<void>;
  /**
   * The physical sky and its volumetric clouds (physical-sky.ts' twin, createGoldenHourEnvironment's `nodePhysicalSky`);
   * null on three's WebGL2 backend
   */
  createPhysicalSky(renderer: THREE.WebGLRenderer, onReady: () => void, look: NodeSkyLook, touch: boolean): NodePhysicalSky | null;
  /** The sun's light node (registered on SunLight before anything is built): draws the cascades a shadow has active */
  readonly sunLightNode: unknown;
  /**
   * Gives the sun a shadow with room for `capacity` cascades (sun-light-shadow.ts), its settings copied from the one it
   * replaces; it draws two until `setCascades` (golden-hour-environment.ts applyGraphicsQuality) asks for more. Call
   * before anything lit is built
   */
  useSunCascades(sunLight: THREE.Light, capacity: number): void;
  /** The sun's static shadow cache's counters (sun-shadow-node.ts), null before its first cached pass */
  sunShadowStats(): Record<string, unknown> | null;
  /**
   * The passes besides the scene pass that draw `root` with pipelines of their own (Ultra's OIT pass, the sun's shadow,
   * which compileAsync never builds), each as a target and the state to set around a precompile of `root`
   */
  carPassPrecompiles(
    renderer: THREE.WebGLRenderer,
    postFx: WebGPUPostFx,
    scene: THREE.Scene,
    root: THREE.Object3D,
    sunLight: THREE.Light | null,
    viewCamera: THREE.Camera,
    /** Other shadowed lights `root` casts into (the shaped headlight's spot) */
    moreShadowLights?: readonly THREE.Light[]
  ): PassPrecompile[];
  /** Ultra's night: clustered lighting on the renderer (before anything lit is built) */
  installClusteredLighting(renderer: THREE.WebGLRenderer, scene?: THREE.Scene, size?: { width: number; height: number }): void;
  /** Ultra's night: the lamps and the other cars' beams as real lights in `scene` (clustered once installed) */
  createNightLights(scene: THREE.Scene): NightLightsGpu;
  /** Ultra's shaped headlight: a spot light with a low beam's profile, casting a shadow (CarHeadlights spotFactory) */
  makeShapedHeadlight(params: HeadlightSpotParams): THREE.SpotLight;
  /** Any other headlight spot on WebGPU shaped as a low beam (CarHeadlights shapeSpot; WebGL's are by its chunk) */
  shapeHeadlightSpot(spot: THREE.SpotLight): void;
  /** Ultra's rain on the glass: the windscreen's drops on the GPU (null on three's WebGL2 backend) */
  createRainGlass(renderer: THREE.WebGLRenderer, opts: RainGlassOptions): RainGlassGpu | null;
  /** Ultra's particles on the GPU (null on three's WebGL2 backend) */
  createGpuParticles(renderer: THREE.WebGLRenderer, opts: GpuParticlesOptions): GpuParticlesGpu | null;
  /** Every THREE.Points under `root` swapped for an instanced sprite at WebGL's size (WebGPU draws points one pixel wide) */
  pointsAsSprites(root: THREE.Object3D): void;
  /** Keeps the renderer's pipelines after their last user (call once, after init); null when three can't */
  retainPipelines(renderer: unknown): PipelineRetention | null;
  /** A failed render pipeline is made again at its next draw instead of leaving its object undrawn (call once, after init) */
  retryFailedPipelines(renderer: unknown): boolean;
  /** GT7 tone mapping as the renderer's THREE.CustomToneMapping (configureRenderer picks it on both renderers) */
  installGt7ToneMapping(renderer: unknown): void;
  /** One upload per uniform buffer update instead of one per changed range (call once, after init) */
  mergeUniformUploads(renderer: unknown): boolean;
  /** A dynamic-usage vertex buffer goes up once a frame or when its version moves, not on every render (once, after init) */
  dedupeDynamicUploads(renderer: unknown): DynamicUploadStats | null;
  /** Static draws skip three's per-draw uniform refresh while nothing they read changes (call once, after init) */
  installStaticDraws(renderer: unknown): StaticDrawStats | null;
  /** A draw's render object found without three's lookup when the draw is as last time (render-object-cache.ts) */
  installRenderObjectCache(renderer: unknown): RenderObjectCacheStats | null;
  /** The renderer's drawing pipeline that lets a render reuse the scene's list from earlier in the frame (once, after init) */
  installDrawingPipeline(renderer: unknown): { reused: number; enabled: boolean } | null;
  /** A render's fixed opaque draws recorded into a bundle and replayed (static-bundles.ts; after the drawing pipeline) */
  installStaticBundles(renderer: unknown): StaticBundleStats | null;
}

export function loadWebGPUKit(): WebGPUKit {
  return {
    ready: true,
    createPostFx: (renderer, scene, camera, opts) =>
      createWebGPUPostFx(renderer, scene as unknown as Parameters<typeof createWebGPUPostFx>[1], camera as unknown as Parameters<typeof createWebGPUPostFx>[2], opts),
    nodeSky,
    virtualMirror,
    effects,
    createGpuTimer,
    inspectorRequested: () => inspectorRequested(),
    openInspector,
    createPhysicalSky: createWebGPUPhysicalSky,
    sunLightNode: SunLightNodeN,
    useSunCascades,
    sunShadowStats,
    carPassPrecompiles: (renderer, postFx, scene, root, sunLight, viewCamera, moreShadowLights) =>
      // (three's classic types for the session, three/webgpu's here: the same objects)
      carPassPrecompiles(renderer as never, postFx, scene as never, root as never, sunLight as never, viewCamera as never, moreShadowLights as never) as unknown as PassPrecompile[],
    installClusteredLighting,
    makeShapedHeadlight: (params) => makeShapedHeadlight(params) as unknown as THREE.SpotLight,
    shapeHeadlightSpot: (spot) => shapeHeadlightSpot(spot as unknown as Parameters<typeof shapeHeadlightSpot>[0]),
    createRainGlass: (renderer, opts) => createRainGlass(renderer as unknown as Parameters<typeof createRainGlass>[0], opts),
    createGpuParticles: (renderer, opts) =>
      (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend
        ? createGpuParticles(opts, (renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer === true)
        : null,
    createNightLights: (scene) => createNightLights(scene as unknown as Parameters<typeof createNightLights>[0]),
    pointsAsSprites: (root) => pointsAsSprites(root as unknown as Parameters<typeof pointsAsSprites>[0]),
    retainPipelines: (renderer) => retainPipelines(renderer),
    retryFailedPipelines,
    installGt7ToneMapping,
    mergeUniformUploads: (renderer) => mergeUniformUploads(renderer),
    dedupeDynamicUploads: (renderer) => dedupeDynamicUploads(renderer),
    installStaticDraws: (renderer) => installStaticDraws(renderer),
    installRenderObjectCache: (renderer) => installRenderObjectCache(renderer),
    installDrawingPipeline: (renderer) => installDrawingPipeline(renderer),
    installStaticBundles: (renderer) => {
      const drawing = installDrawingPipeline(renderer);
      const bundler = drawing ? installStaticBundles(renderer) : null;
      if (!drawing || !bundler) return null;
      drawing.bundler = bundler;
      return bundler.stats;
    },
  };
}
