// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { Ellipsoid, Geodetic, radians } from '@takram/three-geospatial';
import { EffectComposer, EffectPass, RenderPass, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { PhysicalSky, type SkyQuality } from '../render/physical-sky';
import { nightSkyGlsl } from '../render/night-sky';
import { classifyRenderer, rendererName } from '../render/gpu-health';
import { CUTTACK_ORIGIN } from './geo-projection';
import { packed } from './bundled';

export type TimeOfDay = 'morning' | 'noon' | 'golden' | 'night';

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

/** Runs LibreCorsa's GPU precomputation once and reuses the cloud history between frames. */
export class CitySky {
  private readonly fallback = analyticSky();
  private readonly hardware: boolean;
  private sky?: PhysicalSky;
  private composer?: EffectComposer;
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
    const gpu = classifyRenderer(rendererName(r.getContext()));
    this.hardware = !packed() && gpu !== 'software' && gpu !== 'weak' && r.extensions.has('EXT_color_buffer_float');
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

  private compose(sky: PhysicalSky) {
    // Like the upstream Medium chain, composite clouds and convert HDR to
    // display colour in one pass. Fog is already in the city materials.
    const composer = new EffectComposer(this.r, { frameBufferType: T.HalfFloatType });
    const render = new RenderPass(this.scene, this.camera);
    // Supply real scene depth for the clouds' reprojection and occlusion.
    render.needsDepthBlit = true;
    composer.addPass(render);
    const pass = new EffectPass(this.camera, sky.clouds, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
    // The constructor sets the fullscreen pass camera only. The clouds
    // receive the driver's matrices through this setter.
    pass.mainCamera = this.camera;
    composer.addPass(pass);
    this.composer = composer;
  }

  get physical() { return !!this.sky?.mesh.visible; }
  get clouds() {
    return this.physical ? !!this.sky?.cloudsActive : this.fallback.visible && this.fallback.material.uniforms.cloudCoverage.value > 0;
  }

  resize(width: number, height: number) { this.composer?.setSize(width, height, false); }

  render(driving: boolean, quality: SkyQuality, seconds: number, dt: number) {
    if (driving && quality !== 'low' && this.hardware && !this.sky) this.init();
    if (this.active !== driving || this.quality !== quality) {
      this.active = driving;
      this.quality = quality;
      this.sky?.setQuality(driving ? quality : 'low', false);
    }
    const sky = this.sky;
    const full = driving && sky?.showing;
    if (sky) sky.mesh.visible = !!full;
    this.fallback.visible = driving && !full;
    this.fallback.position.copy(this.camera.position);
    this.fallback.material.uniforms.time.value = seconds;
    this.fallback.material.uniforms.cloudCoverage.value = quality === 'low' ? 0 : sunlight[this.time].cover + 0.15;
    if (full && sky) {
      if (!this.composer) this.compose(sky);
      this.composer!.render(dt);
    } else {
      this.r.clear();
      this.r.render(this.scene, this.camera);
    }
  }

  dispose() {
    this.composer?.dispose();
    this.sky?.dispose();
  }
}
