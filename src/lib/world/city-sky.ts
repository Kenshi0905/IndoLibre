// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { Ellipsoid, Geodetic, radians } from '@takram/three-geospatial';
import { BlendFunction, EffectComposer, EffectPass, FXAAEffect, RenderPass, SelectiveBloomEffect,
  ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { PhysicalSky, type SkyQuality } from '../render/physical-sky';
import { nightSkyGlsl } from '../render/night-sky';
import { classifyRenderer, rendererName } from '../render/gpu-health';
import { CUTTACK_ORIGIN, TILE_SIZE } from './geo-projection';
import { packed } from './bundled';
import { guardBloomInput, guardPmremSource } from '../render/finite-guard';
import { loopPmremGgx } from '../render/pmrem-loops';
import { ScreenAoPass } from '../render/screen-ao';
import { aoDebug } from '../render/lighting-look';
import { hdSurface, webSurfacesAvailable } from './hd-material';
import type { WorldPlan } from './quality';

export type TimeOfDay = 'morning' | 'noon' | 'golden' | 'night';

// Four-sample RGBA16F and depth resolves are bandwidth-heavy when graphics
// and CPU share RAM. Smooth edges in the existing tone-mapping pass.
// Unknown adapters retain their existing path and quality governor.
export function preferPostAA(renderer: string | null) {
  return /Radeon(?:\(TM\))? (?:\d{3}M |Vega \d+ )?Graphics\b|Intel.*(?:Iris|UHD)\b/i.test(renderer ?? '');
}

// Representative sun positions, clockwise from north (X east, Z south).
// Illumination, haze and shadows use one direction for the entire map.
export const sunlight = {
  morning: { elevation: 17, azimuth: 109, sun: 0xffd2a2, energy: 2.1, sky: 0xc5ddff, bounce: 0xe8b994,
    fill: 1.45, ibl: 0.39, fog: 0xe0d6c8, haze: 0.00235, exposure: 1.05, cover: 0.43 },
  noon: { elevation: 53, azimuth: 166, sun: 0xfff2db, energy: 2.55, sky: 0xc2deff, bounce: 0xe3c4a6,
    fill: 1.35, ibl: 0.46, fog: 0xb4cfdd, haze: 0.00156, exposure: 0.98, cover: 0.38 },
  golden: { elevation: 5.8, azimuth: 261, sun: 0xff9d4a, energy: 3.2, sky: 0xbbbee0, bounce: 0xff914f,
    fill: 0.92, ibl: 0.22, fog: 0xffae71, haze: 0.00248, exposure: 1.08, cover: 0.34 },
  night: { elevation: -21, azimuth: 280, sun: 0x8abaff, energy: 0.22, sky: 0x90acdf, bounce: 0x5a627d,
    fill: 0.32, ibl: 0.042, fog: 0x293656, haze: 0.0028, exposure: 1.32, cover: 0.22 },
} as const;

export function sunAt(time: TimeOfDay) {
  const { elevation, azimuth } = sunlight[time];
  const a = radians(azimuth), h = radians(elevation);
  return new T.Vector3(Math.sin(a) * Math.cos(h), Math.sin(h), -Math.cos(a) * Math.cos(h));
}

/** Less than 2% of the surface remains visible at the nearest streaming
 * boundary, with a margin for the chase camera and the tile handoff. */
export function aerialDensity(time: TimeOfDay, radius: WorldPlan['tileRadius']) {
  return Math.max(sunlight[time].haze, Math.sqrt(-Math.log(0.02)) / (radius * TILE_SIZE - 45));
}

/** Use the existing half-resolution LibreCorsa pass only within the
 * desktop HDR budget. The shadow or MSAA rung releases its GPU work. */
export function streetOcclusion(plan: Readonly<WorldPlan>, pixels: number) {
  return !!plan.ao && plan.quality === 'high' && plan.msaa && plan.shadows === 'full' &&
    !plan.lodBias && pixels <= 2_600_000;
}

/** Dropping dynamic reflections must not relight every diffuse surface.
 * The existing PMREM remains resident until Low frees the physical sky.
 * Reuse it at no bake cost. A new time of day never uses stale irradiance. */
export function useSkyLight(full: boolean, reflections: boolean, time: TimeOfDay, cached?: TimeOfDay) {
  return full && (reflections || cached === time);
}

/** The sky changes with the selected hour. Render only the sunless sky and
 * its ground hemisphere, never six additional views of the city. Preserve
 * the same filtered texture across hour changes and floating-origin shifts. */
class SkyEnvironment {
  private readonly scene = new T.Scene();
  private readonly ground = new T.Mesh(new T.CircleGeometry(900, 40), new T.MeshBasicMaterial());
  private readonly capture = new T.WebGLCubeRenderTarget(256, { type: T.HalfFloatType, generateMipmaps: false });
  private readonly camera = new T.CubeCamera(.1, 1000, this.capture);
  private readonly generator: T.PMREMGenerator;
  private filtered?: T.WebGLCubeRenderTarget;
  hour?: TimeOfDay;
  constructor(private renderer: T.WebGLRenderer, sky: PhysicalSky) {
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.position.y = -1.5;
    this.scene.add(sky.bakeMesh, this.ground);
    this.generator = new T.PMREMGenerator(renderer);
    guardPmremSource(this.generator);
    loopPmremGgx(this.generator);
  }

  texture(hour: TimeOfDay) {
    if (hour === this.hour && this.filtered) return this.filtered.texture;
    // Integrate the diffuse irradiance of a level paved surface. This
    // gives doors, chrome and wheels a darker reflected lower hemisphere.
    const { sky, fill, sun, energy, elevation } = sunlight[hour];
    const direct = Math.max(0, Math.sin(radians(elevation))) * energy;
    this.ground.material.color.setHex(sky).multiplyScalar(fill)
      .add(new T.Color(sun).multiplyScalar(direct)).multiplyScalar(.14 / Math.PI);
    const r = this.renderer;
    const autoClear = r.autoClear;
    try {
      r.autoClear = true;
      this.camera.update(r, this.scene);
      this.filtered = this.generator.fromCubemap(this.capture.texture, this.filtered);
      this.filtered.texture.name = 'Cuttack sky ' + hour;
      this.hour = hour;
      return this.filtered.texture;
    } finally {
      r.autoClear = autoClear;
    }
  }

  dispose() {
    this.scene.clear();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
    this.capture.dispose();
    this.filtered?.dispose();
    this.generator.dispose();
  }
}

/** Transform the game tangent frame into ECEF, preserving true east and true north. */
export function cuttackSkyFrame() {
  const { lat, lon, alt } = CUTTACK_ORIGIN;
  const anchor = new Geodetic(radians(lon), radians(lat), alt).toECEF();
  return Ellipsoid.WGS84.getEastNorthUpFrame(anchor, new T.Matrix4()).multiply(
    new T.Matrix4().makeRotationX(Math.PI / 2),
  );
}

// Three's analytic Rayleigh / Mie model while the atmosphere LUTs build and
// on low-power GPUs. Keep the same starfield and sky glow as the race client.
function analyticSky() {
  const dome = new Sky();
  dome.scale.setScalar(3000);
  dome.frustumCulled = false;
  dome.renderOrder = 1000;
  const mat = dome.material;
  mat.uniforms.afterDark = { value: 0 };
  mat.uniforms.hazeTint = { value: new T.Color() };
  mat.uniforms.sunset = { value: 0 };
  mat.fragmentShader = `
    uniform float afterDark;
    uniform float sunset;
    uniform vec3 hazeTint;
    float cloudOcclusion = 0.0;
  ` + mat.fragmentShader
    .replace('texColor = mix( texColor, cloudAerial, alpha );', '$& cloudOcclusion = alpha;')
    .replace('gl_FragColor = vec4( texColor, 1.0 );', `
    float skyHeight = max(0.0, direction.y);
    float sunD = distance(direction, vSunDirection);
    // Atmospheric aureole outside the small solar disc. The wrap along the
    // horizon is strongest in the west, with cooler shadows opposite it.
    float west = pow(max(0.0, dot(direction, vSunDirection)), 4.0);
    float air = 1.0 - smoothstep(0.0, 0.065, skyHeight);
    // Calibrate the analytic sky's radiance against the precomputed sky
    // without changing the vehicle exposure. Preserve the disc separately
    // so a low sun's broad scattering lobe cannot wash out the horizon.
    float day = smoothstep(0.3, 0.75, vSunDirection.y);
    texColor *= mix(vec3(0.65, 0.74, 0.90), vec3(0.09, 0.11, 0.16), day);
    texColor /= 1.0 + texColor * mix(vec3(0.26), vec3(0.94, 2.5, 4.8), sunset);
    texColor = mix(texColor, hazeTint, air * 0.92);
    texColor += sunset * (vec3(0.63,0.17,0.034)*exp(-6.5*skyHeight)*(0.5+west)
      + vec3(1.8,0.68,0.12)*exp(-sunD*12.0));
    texColor += vec3(8.0,4.0,1.7) * (1.0 - smoothstep(0.008, 0.012, sunD));
    texColor *= 1.0 - afterDark;
    float px = length(fwidth(direction)) * 0.75;
    ${nightSkyGlsl('texColor', 'direction', 'vec3(0.,1.,0.)', 'afterDark', 'afterDark', 'px')}
    texColor = mix(texColor, vec3(0.009, 0.013, 0.024), afterDark * cloudOcclusion * 0.84);
    gl_FragColor = vec4(texColor, 1.0);
  `);
  return dome;
}

/** Match the flat, two-sided, position-only GLB primitive used by shopfronts.
 * Keep the program alive across tile evictions without drawing a dummy mesh. */
export function shutterPrototype() {
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute([0,0,0, 1,0,0, 0,1,0], 3));
  const material = new T.MeshStandardMaterial({ side:T.DoubleSide, flatShading:true });
  hdSurface(material, 'shutter', false);
  const sample = new T.Mesh(geometry, material);
  sample.receiveShadow = sample.castShadow = true;
  return sample;
}

/** A river can enter the HDR view long after the fallback sky was replaced.
 * Near water carries normals, distant water can be a position-only primitive.
 * Both use the same packed wave map, which is shared with real tiles. */
export function warmupSurfaces() {
  const group = new T.Group();
  group.add(shutterPrototype());
  for (const flatShading of [false,true]) {
    const geometry = new T.PlaneGeometry(1,1);
    if (flatShading) geometry.deleteAttribute('normal');
    const material = new T.MeshStandardMaterial({side:T.DoubleSide, flatShading});
    hdSurface(material,'water',flatShading);
    const water = new T.Mesh(geometry,material);
    water.receiveShadow = true;
    group.add(water);
  }
  return group;
}

/** Runs LibreCorsa's GPU precomputation once and reuses the cloud history between frames. */
export class CitySky {
  private readonly fallback = analyticSky();
  private readonly hardware: boolean;
  private sky?: PhysicalSky;
  private composer?: EffectComposer;
  private occlusion?: ScreenAoPass;
  private readonly debugAo = aoDebug();
  private glowPass?: EffectPass;
  private skyLight?: SkyEnvironment;
  private warmup?: T.Group;
  private readonly studioLight: T.Texture | null;
  private readonly maxSamples: number;
  private readonly canvasAntialias: boolean;
  readonly postAA: boolean;
  private fxaa?: FXAAEffect;
  private skyReflection = false;
  private hdr = false;
  private time: TimeOfDay = 'noon';
  private quality?: SkyQuality;
  private sun = sunAt('noon');
  private active = false;
  private readonly conditions = () => ({
    sunDirection: this.sun, cloud: sunlight[this.time].cover, rain: 0, windVxMs: 2.3, windVzMs: -0.9,
  });

  constructor(private scene: T.Scene, private camera: T.PerspectiveCamera, private r: T.WebGLRenderer) {
    // The GPU's scattering tables accumulate multiple passes between frames.
    // A global auto-clear during fallback would erase the earlier orders.
    this.r.autoClear = false;
    this.studioLight = scene.environment;
    const device = rendererName(r.getContext());
    const gpu = classifyRenderer(device);
    this.postAA = preferPostAA(device);
    this.hardware = !packed() && gpu !== 'software' && gpu !== 'weak' && r.extensions.has('EXT_color_buffer_float');
    const gl = r.getContext() as WebGL2RenderingContext;
    this.canvasAntialias = !!gl.getContextAttributes()?.antialias;
    const samples: Int32Array | null = this.hardware
      ? gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)
      : null;
    this.maxSamples = samples?.find(n => n > 1 && n <= 4) ?? 0;
    this.fallback.visible = false;
    this.scene.add(this.fallback);
    this.setTime('noon');
  }

  setTime(time: TimeOfDay) {
    this.time = time;
    this.sun.copy(sunAt(time));
    const u = this.fallback.material.uniforms;
    u.sunPosition.value.copy(this.sun).multiplyScalar(400000);
    u.turbidity.value = time === 'golden' ? 7 : 3.8;
    u.rayleigh.value = time === 'golden' ? 2.8 : 1.85;
    u.mieCoefficient.value = time === 'morning' ? 0.008 : 0.005;
    u.mieDirectionalG.value = 0.81;
    u.hazeTint.value.setHex(sunlight[time].fog);
    u.afterDark.value = Number(time === 'night');
    u.sunset.value = time === 'golden' ? 1 : time === 'morning' ? 0.16 : 0;
    this.sky?.setConditions(this.conditions());
  }

  private init() {
    const sky = new PhysicalSky(this.r, () => {}, cuttackSkyFrame());
    sky.setConditions(this.conditions());
    this.scene.add(sky.mesh);
    this.sky = sky;
  }

  /** Overlap atmosphere lookup generation with fetching the starting
   * streets. No cloud passes or reflection capture on the driving clock. */
  async prepare(plan: Readonly<WorldPlan>, signal: AbortSignal) {
    if (!this.hardware || plan.quality === 'low' || plan.lodBias) return;
    if (!this.sky) this.init();
    const sky = this.sky!;
    const deadline = performance.now() + 15000;
    while (!sky.ready && !sky.failed && this.sky === sky && performance.now() < deadline) {
      signal.throwIfAborted();
      await new Promise(resolve => setTimeout(resolve, 16));
    }
  }

  /** Also link materials from the sides and rear of the starting camera.
   * Otherwise the first bend can stall on a new facade or foliage program. */
  compileMaterials(root: T.Group) {
    const prior = this.r.getRenderTarget();
    try {
      if (this.hdr && this.composer) this.r.setRenderTarget(this.composer.inputBuffer);
      return this.r.compileAsync(root, this.camera, this.scene);
    } finally {
      this.r.setRenderTarget(prior);
    }
  }

  private compose(sky: PhysicalSky) {
    // Like the upstream Medium chain, composite clouds and convert HDR to
    // display colour in one pass. Fog is already in the city materials.
    const composer = new EffectComposer(this.r, { frameBufferType: T.HalfFloatType });
    const render = new RenderPass(this.scene, this.camera);
    // Supply real scene depth for the clouds' reprojection and occlusion.
    render.needsDepthBlit = true;
    composer.addPass(render);
    // The portable renderer uses conventional WebGL depth, unlike the
    // reversed-depth circuit path. Gather AO before bloom swaps buffers.
    const ao = this.occlusion = new ScreenAoPass(this.camera, false);
    composer.addPass(ao);
    if (this.postAA) {
      this.fxaa = new FXAAEffect();
      this.fxaa.samples = 6;
    }
    const pass = new EffectPass(this.camera, ...(this.fxaa ? [this.fxaa] : []), ao.createComposite(), sky.clouds,
      new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
    // The constructor sets the fullscreen pass camera only. The clouds
    // receive the driver's matrices through this setter.
    pass.mainCamera = this.camera;
    composer.addPass(pass);
    this.composer = composer;
  }

  private configurePost(plan: Readonly<WorldPlan>) {
    const composer = this.composer!;
    // Keep HDR renderbuffer memory bounded on high-DPI displays. The same
    // governor rung drops the bloom and the multisampled scene together.
    const pixels = this.r.domElement.width * this.r.domElement.height;
    this.occlusion?.setMode(streetOcclusion(plan, pixels), !!plan.ultra, this.debugAo);
    const samples = !this.postAA && plan.msaa && pixels <= 2_600_000
      ? this.maxSamples : 0;
    if (composer.multisampling !== samples) composer.multisampling = samples;
    if (plan.bloom && !this.glowPass) {
      const bloom = new SelectiveBloomEffect(this.scene, this.camera, {
        blendFunction: BlendFunction.ADD, mipmapBlur: true, levels: 4, radius: .54,
        luminanceThreshold: .84, luminanceSmoothing: .32, intensity: .28,
      });
      guardBloomInput(bloom);
      // Light meshes register on this layer as they mount. No retained
      // object references or city-wide traversals when tiles are evicted.
      bloom.selection.layer = 13;
      bloom.ignoreBackground = true;
      this.glowPass = new EffectPass(this.camera, bloom);
      this.glowPass.mainCamera = this.camera;
      composer.addPass(this.glowPass, 2);
    }
    if (this.glowPass) this.glowPass.enabled = plan.bloom;
    if (this.fxaa) {
      const mode = plan.msaa ? BlendFunction.SRC : BlendFunction.SKIP;
      if (this.fxaa.blendMode.blendFunction !== mode) this.fxaa.blendMode.blendFunction = mode;
    }
  }

  report() {
    const msaaSamples = this.hdr ? this.composer?.multisampling ?? 0 : 0;
    const fxaa = this.hdr && this.fxaa?.blendMode.blendFunction === BlendFunction.SRC;
    return {
      environment: this.skyReflection ? 'pmrem' : 'fallback',
      environmentTime: this.skyReflection ? this.skyLight?.hour : null,
      bloom: this.hdr && !!this.glowPass?.enabled, msaaSamples,
      ambientOcclusion: this.hdr && !!this.occlusion?.enabled,
      fxaa, antialias: this.hdr ? msaaSamples > 1 || fxaa : this.canvasAntialias,
      hdr: this.hdr, hdrAvailable: this.hardware, skyQuality: this.quality,
    };
  }

  get physical() { return !!this.sky?.mesh.visible; }
  get clouds() {
    return this.physical ? !!this.sky?.cloudsActive : this.fallback.visible && this.fallback.material.uniforms.cloudCoverage.value > 0;
  }

  resize(width: number, height: number) { this.composer?.setSize(width, height, false); }

  render(driving: boolean, plan: Readonly<WorldPlan>, seconds: number, dt: number) {
    const quality = plan.lodBias ? 'low' : plan.quality === 'high' && plan.shadows === 'half' ? 'medium' : plan.quality;
    if (plan.quality === 'low' && this.sky) this.releasePhysical();
    if (driving && quality !== 'low' && this.hardware && !this.sky) this.init();
    if (this.active !== driving || this.quality !== quality) {
      this.active = driving;
      this.quality = quality;
      this.sky?.setQuality(driving ? quality : 'low', false);
      // Reconstruct the slow-moving cloud layer at the same scale used
      // for mobile GPUs. Keep the road, vehicle and depth buffer sharp.
      if (driving && this.sky && this.postAA && quality === 'medium')
        this.sky.clouds.resolutionScale = .5;
    }
    const sky = this.sky;
    const full = driving && sky?.showing;
    this.hdr = !!full;
    this.skyReflection = useSkyLight(!!full, plan.reflections, this.time, this.skyLight?.hour);
    if (this.skyReflection && sky) {
      this.skyLight ??= new SkyEnvironment(this.r, sky);
      this.scene.environment = this.skyLight.texture(this.time);
    } else {
      this.scene.environment = this.studioLight;
    }
    if (sky) sky.mesh.visible = !!full;
    this.fallback.visible = driving && !full;
    this.fallback.position.copy(this.camera.position);
    this.fallback.material.uniforms.time.value = seconds;
    this.fallback.material.uniforms.cloudCoverage.value = quality === 'low' ? 0 : sunlight[this.time].cover + 0.15;
    if (full && sky) {
      if (!this.composer) this.compose(sky);
      this.configurePost(plan);
      // Compile uncommon programs against the actual HDR target and lights
      // before a visible change of tile could trigger a synchronous link.
      if (!this.warmup && webSurfacesAvailable()) {
        this.warmup = warmupSurfaces();
        const previous = this.r.getRenderTarget();
        try {
          this.r.setRenderTarget(this.composer!.inputBuffer);
          this.r.compile(this.warmup, this.camera, this.scene);
        } finally {
          this.r.setRenderTarget(previous);
        }
      }
      this.composer!.render(dt);
    } else {
      this.r.clear();
      this.r.render(this.scene, this.camera);
    }
  }

  private releasePhysical() {
    this.warmup?.traverse(mesh => {
      if (mesh instanceof T.Mesh) {
        mesh.material.dispose();
        mesh.geometry.dispose();
      }
    });
    this.warmup = undefined;
    this.skyLight?.dispose();
    this.composer?.dispose();
    this.sky?.dispose();
    this.skyLight = this.composer = this.occlusion = this.glowPass = this.fxaa = this.sky = undefined;
  }

  dispose() {
    this.releasePhysical();
    this.fallback.removeFromParent();
    this.fallback.geometry.dispose();
    this.fallback.material.dispose();
  }
}
