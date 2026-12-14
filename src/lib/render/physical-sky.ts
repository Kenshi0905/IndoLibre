import * as THREE from "three";
import { AerialPerspectiveEffect, PrecomputedTexturesGenerator, SkyMaterial } from "@takram/three-atmosphere";
import { CloudShape, CloudShapeDetail, CloudsEffect, LocalWeather, Turbulence } from "@takram/three-clouds";
import { withBasePath } from "@/lib/base-path";
import { mobileClassGpu } from "@/lib/vr/headset";
import { hasParallelCompile, linkedAhead } from "./compile-slices";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { cloudSkyFor, describeClouds, pickCloudRecipe, type CloudRecipe, type CloudSkySetup } from "./cloud-recipes";
import { nightShareOfElevation, nightSkyGlsl } from "./night-sky";
import {
  cloudBaseAltitude,
  cloudsQualityFor,
  GROUND_ALBEDO,
  OVERCAST_TINT,
  sceneToECEFMatrix,
  sessionCloudDrift,
  SKY_MAX_RADIANCE,
  SKY_RADIANCE_SCALE,
  skyLookFor,
  type PhysicalSkyConditions,
  type SkyQuality,
} from "./physical-sky-look";

// The globe anchor and the clouds' drift live with the rest of the look (physical-sky-look.ts), shared with WebGPU's sky
export { cloudDriftVelocity, cubeSphereUv, sceneToECEFMatrix } from "./physical-sky-look";
export type { PhysicalSkyConditions, SkyQuality } from "./physical-sky-look";

/*
 * Physically based sky and volumetric clouds (@takram/three-atmosphere and @takram/three-clouds, MIT): the sky on
 * the Medium and High graphics presets. Low keeps the classic three.js Sky, and so does `?sky=classic`.
 *
 * What it takes from the sim
 *   The sun direction stays the weather model's (src/lib/sim/weather.ts): every circuit shares one near-equatorial
 *   sky, and the lighting curves in golden-hour-environment.ts key off its elevation. The scene is anchored on the
 *   globe at the weather model's latitude, with compass north where weather.ts puts it, so the scene-frame sun
 *   vector maps straight into the Earth-centred frame the atmosphere works in.
 *
 * Fitting it into this renderer
 *   - Reversed depth: the library's WebGL shaders assume a standard depth buffer (far plane at 1). The sky quad is
 *     pinned to the far plane at 0 instead, and the clouds' scene-depth read is converted (sky test and view z).
 *   - Exposure: the library is tuned for exposure ~10; this scene runs at ~1.15. The sky and the clouds are scaled
 *     by the same SKY_RADIANCE_SCALE, and the visible sun disc is capped like the classic sky's.
 *   - Volumetric clouds run wherever this sky shows: High uses the library's "medium" preset, Medium its "low", and
 *     phones and tablets "low" at half resolution. The environment bake and the reflection probe have no clouds, so
 *     an overcast veil greys their sky with the weather's cloud cover, and in rain the sky goes to a flat deck as
 *     bright as the clouds on screen (the clear sky's bright horizon band lit walls and wet roads several times
 *     brighter than the rain clouds above them).
 *   - Which clouds show comes from a seed per session (cloud-recipes.ts): the cloud types, their heights and where
 *     the pattern starts. The caller picks the seed; they drift with the session's wind, faster aloft.
 *   - The clouds' noise volumes are generated on the GPU and their ray-march jitter is our own blue noise
 *     (scripts/site/generate-blue-noise.ts): nothing is fetched from outside the game.
 */

const BLUE_NOISE_URL = "/sky/blue-noise-128.bin";
const BLUE_NOISE_SIZE = 128;
/** Slices of the spatiotemporal noise volume the clouds cycle through, one per frame */
const BLUE_NOISE_DEPTH = 64;

/** The sky material's uniforms this module adds on top of the library's */
interface SkyExtraUniforms {
  skyRadianceScale: THREE.IUniform<number>;
  /** 0..1, read by the car reflection probe as the sky's sun-disc switch (it zeroes it while filming) */
  showSunDisc: THREE.IUniform<number>;
  overcast: THREE.IUniform<number>;
  overcastTint: THREE.IUniform<THREE.Color>;
  /** 0..1: the night sky's glow (night-sky.ts) */
  nightSky: THREE.IUniform<number>;
  /** 0..1: its stars (none in the environment bake) */
  nightStars: THREE.IUniform<number>;
  /**
   * 0..1: how far rain flattens the sky above the horizon to one grey deck. The veil keeps the clear sky's bright
   * horizon band, while the rain clouds on screen are about as bright at the horizon as overhead
   */
  rainDeck: THREE.IUniform<number>;
  /** The deck's radiance scale: the clouds' own (dimmed by rain as they are) */
  rainDeckScale: THREE.IUniform<number>;
}

type PatchedSkyMaterial = SkyMaterial & { uniforms: SkyMaterial["uniforms"] & SkyExtraUniforms };

/** The sky fragment shader's edits: radiance scale, sun-disc switch, overcast veil, the night sky and the radiance cap */
export const SKY_FRAGMENT_PATCHES: readonly ShaderPatch[] = [
  [
    "uniform vec3 groundAlbedo;",
    "uniform vec3 groundAlbedo;\nuniform float skyRadianceScale;\nuniform float showSunDisc;\nuniform float overcast;\nuniform vec3 overcastTint;\nuniform float nightSky;\nuniform float nightStars;\nuniform float rainDeck;\nuniform float rainDeckScale;",
  ],
  ["radiance += transmittance * GetSolarRadiance() * antialias;", "radiance += transmittance * GetSolarRadiance() * antialias * showSunDisc;"],
  [
    "outputColor.a = 1.0;",
    /* glsl */ `outputColor.rgb *= skyRadianceScale;
  float skyLuma = dot(outputColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  outputColor.rgb = mix(outputColor.rgb, vec3(skyLuma) * overcastTint, overcast);
  if (rainDeck > 0.0) {
    // Under a rain deck the sky above the horizon goes flat grey at the mean of the sky's light from every direction
    // (its scalar irradiance over 4 pi, the ambient the clouds themselves are lit with), scaled as the clouds are. The
    // clear sky's bright horizon band, several times the deck on screen, no longer lights walls and grazing reflections
    vec3 deckUp = normalize(cameraPosition);
    vec3 deckSky;
    GetSunAndSkyScalarIrradiance(cameraPosition, sunDirection, deckSky);
    float deckLuma = dot(deckSky, vec3(0.2126, 0.7152, 0.0722)) * 0.25 * RECIPROCAL_PI * rainDeckScale;
    float deckAbove = smoothstep(-0.02, 0.02, dot(rayDirection, deckUp));
    outputColor.rgb = mix(outputColor.rgb, vec3(deckLuma) * overcastTint, rainDeck * deckAbove);
  }
  ${nightSkyGlsl("outputColor.rgb", "rayDirection", "normalize(vCameraPosition)", "nightSky", "nightStars", "fragmentAngle")}
  outputColor.rgb = min(outputColor.rgb, vec3(${SKY_MAX_RADIANCE.toFixed(1)}));
  outputColor.a = 1.0;`,
  ],
];

/** The quad sits on the far plane; under a reversed depth buffer that is depth 0, not 1 */
export const SKY_VERTEX_REVERSED_DEPTH_PATCHES: readonly ShaderPatch[] = [
  ["gl_Position = vec4(position.xy, 1.0, 1.0);", "gl_Position = vec4(position.xy, 0.0, 1.0);"],
];

/** The clouds' scene-depth read under a reversed depth buffer: the sky test, and view z from three's reversed formula */
export const CLOUDS_REVERSED_DEPTH_PATCHES: readonly ShaderPatch[] = [
  ["if (depth < 1.0 - 1e-7) {", "if (depth > 1e-7) {"],
  [
    "return perspectiveDepthToViewZ(depth, cameraNear, cameraFar);",
    "return (cameraNear * cameraFar) / ((cameraNear - cameraFar) * depth - cameraNear);",
  ],
];

/**
 * The clouds composite, scaled to the scene like the sky, and greyed and dimmed in rain: the library's light inside a
 * thick deck leaves a rain sky pale and tinted by the low sun. Its SKIP_RENDERING switch never worked here: postprocessing
 * renames the effect's define (to e0SKIP_RENDERING) but not this `#ifdef`, so the composite always ran. It is made
 * unconditional, and the clouds are switched off by disabling their pass instead (PhysicalSky.cloudsActive).
 *
 * It also depth-tests the clouds against the scene (issue #245). The clouds are marched at a quarter of the resolution
 * and the other fifteen pixels in sixteen are filled in from earlier frames, reprojected as if every surface stood
 * still. The cockpit moves with the camera, so while the car drives its edges took sky haze and cloud from wherever
 * that reprojection pointed, and the composite drew them over the roll cage, the mirror and the antennas as white
 * fringes. Where the scene has a surface and both it and the camera sit below the clouds' base, no cloud can lie in
 * front of it: the clouds' buffer may then be no more opaque than the library's haze up to that surface, and anything
 * beyond that is clipped away. The sky, and scenery reaching into the clouds, keep the buffer as it is.
 */
export const CLOUDS_COMPOSITE_PATCHES: readonly ShaderPatch[] = [
  ["#ifdef SKIP_RENDERING", "#if 0 // SKIP_RENDERING (the pass is disabled instead)"],
  [
    "uniform sampler2D cloudsBuffer;",
    /* glsl */ `uniform sampler2D cloudsBuffer;
uniform float cloudsRadianceScale;
uniform float cloudsGrey;
uniform vec3 cloudsGreyTint;
uniform vec3 cloudsNightGlow;
uniform mat4 cloudsInverseProjection;
uniform mat4 cloudsInverseView;
uniform float cloudsCameraNear;
uniform float cloudsCameraFar;
uniform float cloudsCameraHeight;
uniform float cloudsCoverage;
uniform float cloudsHazeDensityScale;
uniform float cloudsHazeExponent;
uniform float cloudsBaseAltitude;`,
  ],
  [
    "vec4 clouds = texture(cloudsBuffer, uv);",
    /* glsl */ `vec4 clouds = texture(cloudsBuffer, uv);
  // The scene's own depth at this pixel (the pass's depth buffer, read raw), at full resolution
  float cloudsSceneDepth = texture(depthBuffer, uv).r;
  if (cloudsSceneDepth < 1.0 - 1e-7) {
    float cloudsViewZ = cloudsCameraNear * cloudsCameraFar /
      ((cloudsCameraFar - cloudsCameraNear) * cloudsSceneDepth - cloudsCameraFar);
    vec4 cloudsRay = cloudsInverseProjection * vec4(uv * 2.0 - 1.0, 0.5, 1.0);
    vec3 cloudsView = cloudsRay.xyz / cloudsRay.w;
    cloudsView *= cloudsViewZ / cloudsView.z;
    float cloudsDistance = length(cloudsView);
    // The higher end of the sight line, in metres above the ground at the scene's origin; the Earth's curvature lowers
    // the cloud base by d^2 / 2R under a surface d away
    float cloudsSurfaceY = (cloudsInverseView * vec4(cloudsView, 1.0)).y + cloudsDistance * cloudsDistance * 7.85e-8;
    if (max(cloudsInverseView[3].y, cloudsSurfaceY) < cloudsBaseAltitude) {
      // The library's haze is thickest at the camera's height and thins upwards, so its density there bounds the
      // haze's optical depth up to the surface
      float cloudsHazeDensity = clamp((cloudsCoverage - 0.2) / 0.2, 0.0, 1.0) * cloudsHazeDensityScale *
        exp(-cloudsCameraHeight * cloudsHazeExponent);
      float cloudsMaxAlpha = 1.0 - exp(-cloudsHazeDensity * cloudsDistance);
      // Premultiplied, so colour and alpha scale together
      clouds *= min(1.0, cloudsMaxAlpha / max(clouds.a, 1e-6));
    }
  }`,
  ],
  [
    "outputColor.rgb = inputColor.rgb * (1.0 - clouds.a) + clouds.rgb;",
    // Non-finite by the exponent bits (finite-guard.ts): on Medium this composite shares the screen pass with the tone
    // mapping, and isnan/isinf make ANGLE compile that whole pass without Metal's fast maths
    /* glsl */ `if (any(equal(floatBitsToUint(clouds) & 0x7f800000u, uvec4(0x7f800000u)))) clouds = vec4(0.0);
  vec3 cloudsColor = clouds.rgb * cloudsRadianceScale;
  cloudsColor = mix(cloudsColor, vec3(dot(cloudsColor, vec3(0.2126, 0.7152, 0.0722))) * cloudsGreyTint, cloudsGrey);
  // At night the clouds' undersides take the glow of the ground (towns, the haze), instead of going black
  cloudsColor += cloudsNightGlow * clouds.a;
  outputColor.rgb = inputColor.rgb * (1.0 - clouds.a) + cloudsColor;`,
  ],
];

/** The composite's depth test under a reversed depth buffer: the sky at depth 0, view z from three's reversed formula */
export const CLOUDS_COMPOSITE_REVERSED_DEPTH_PATCHES: readonly ShaderPatch[] = [
  ["if (cloudsSceneDepth < 1.0 - 1e-7) {", "if (cloudsSceneDepth > 1e-7) {"],
  [
    "((cloudsCameraFar - cloudsCameraNear) * cloudsSceneDepth - cloudsCameraFar);",
    "((cloudsCameraNear - cloudsCameraFar) * cloudsSceneDepth - cloudsCameraNear);",
  ],
];

/**
 * The clouds' temporal upscale, for the sky beside a nearer surface (issue #245). Each pixel is reprojected with the
 * motion of the nearest texel around it, which suits a surface's own edge, but a sky pixel beside the cockpit then took
 * the cockpit's motion, worked out as if it stood still in the world, and its history came from the wrong place: a
 * faint band of brighter sky along the roll cage. A pixel that shows sky (the scene's depth at full resolution) takes
 * the farthest texel's motion instead, the sky's or a cloud's; every other pixel keeps the nearest.
 */
export const CLOUDS_RESOLVE_PATCHES: readonly ShaderPatch[] = [
  ["uniform sampler2D depthVelocityBuffer;", "uniform sampler2D depthVelocityBuffer;\nuniform highp sampler2D sceneDepthBuffer;"],
  [
    "vec4 getClosestFragment(const ivec2 coord) {",
    /* glsl */ `vec4 getNearestFragment(const ivec2 coord);

vec4 getClosestFragment(const ivec2 coord) {
  if (texture(sceneDepthBuffer, vUv).r < 1.0 - 1e-7) {
    return getNearestFragment(coord);
  }
  ivec2 maxCoord = textureSize(depthVelocityBuffer, 0) - 1;
  vec4 result = vec4(-1.0, 0.0, 0.0, 0.0);
  for (int i = 0; i < 9; ++i) {
    vec4 neighbor = texelFetch(depthVelocityBuffer, clamp(coord + neighborOffsets[i], ivec2(0), maxCoord), 0);
    if (neighbor.r > result.r) {
      result = neighbor;
    }
  }
  return result;
}

vec4 getNearestFragment(const ivec2 coord) {`,
  ],
];

/** The resolve's sky test under a reversed depth buffer: the sky at depth 0 */
export const CLOUDS_RESOLVE_REVERSED_DEPTH_PATCHES: readonly ShaderPatch[] = [
  ["if (texture(sceneDepthBuffer, vUv).r < 1.0 - 1e-7) {", "if (texture(sceneDepthBuffer, vUv).r > 1e-7) {"],
];

/**
 * Reversed-depth patches for `@takram/three-atmosphere`'s `AerialPerspectiveEffect`:
 * under three r187 `reversedDepthBuffer` (WebGL2 `ZERO_TO_ONE`), the sky sits at `depth <= 1e-8`,
 * `depth` is already clip-Z in `[0, 1]` (not `[-1, 1]`), and `viewZ` follows the reversed perspective formula.
 */
export const AERIAL_PERSPECTIVE_REVERSED_DEPTH_PATCHES: readonly ShaderPatch[] = [
  ["if (depth >= 1.0 - 1e-8) {", "if (depth <= 1e-8) {"],
  ["vec4 clip = vec4(vec3(uv, depth) * 2.0 - 1.0, 1.0);", "vec4 clip = vec4(uv * 2.0 - 1.0, depth, 1.0);"],
  [
    "getViewZ(depth),",
    "((cameraNear * cameraFar) / ((cameraNear - cameraFar) * depth - cameraNear)),",
  ],
];

/**
 * Radiance scaling, near-camera NaN guards and drifting cloud ground shadows for `AerialPerspectiveEffect`:
 * - Guards `RaySphereIntersections` against negative float32 discriminants and `getShadowRadius` against
 *   near/behind-camera shadow-texel projections (`w <= 0`).
 * - Skips `GetSkyRadianceToPoint` within 10 m of the camera (and fades smoothly over 10..40 m): `positionECEF` sits at
 *   ~6360 km (float32 ULP ~0.5 m), so close car geometry (hood, halo, roof, cockpit in T-cam / onboard views) can
 *   quantize onto `vCameraPosition`, making `point - camera == 0` -> `normalize(0) = NaN`, which bloom spreads into
 *   flashing black squares on and around the car (issue #161). Also rejects any non-finite LUT outputs.
 * - Scales Bruneton inscatter by `SKY_RADIANCE_SCALE` (dimmed/greyed in rain to match sky & clouds), blends
 *   transmittance & inscatter by `aerialStrength`, and attenuates lit terrain/track radiance under volumetric clouds
 *   via `sunTransmittance` when `CloudsEffect.atmosphereShadow` is bound.
 */
export const AERIAL_PERSPECTIVE_PATCHES: readonly ShaderPatch[] = [
  [
    "uniform vec3 sunDirection;",
    "uniform vec3 sunDirection;\nuniform float aerialRadianceScale;\nuniform float aerialStrength;\nuniform float cloudShadowStrength;\nuniform float aerialGrey;\nuniform vec3 aerialGreyTint;",
  ],
  [
    "float discriminant = b * b - 4.0 * c;\n  float Q = sqrt(discriminant);\n  return vec2(-b - Q, -b + Q) * 0.5;",
    "float discriminant = b * b - 4.0 * c;\n  float Q = sqrt(max(discriminant, 0.0));\n  return vec2(-b - Q, -b + Q) * 0.5;",
  ],
  [
    "projected /= projected.w;\n  projectedX /= projectedX.w;\n  projectedY /= projectedY.w;",
    /* glsl */ `if (!(projected.w > 1e-4 && projectedX.w > 1e-4 && projectedY.w > 1e-4)) {
    return shadowRadius;
  }
  projected /= projected.w;
  projectedX /= projectedX.w;
  projectedY /= projectedY.w;`,
  ],
  [
    "void applyTransmittanceInscatter(const vec3 positionECEF, float shadowLength, inout vec3 radiance) {",
    /* glsl */ `void applyTransmittanceInscatter(const vec3 positionECEF, float shadowLength, inout vec3 radiance) {
  vec3 aerialDelta = positionECEF - vCameraPosition;
  float aerialDistSq = dot(aerialDelta, aerialDelta);
  if (aerialStrength <= 0.0 || !(aerialDistSq >= 1e-4)) {
    return;
  }
  float aerialWeight = aerialStrength * smoothstep(0.01, 0.04, sqrt(aerialDistSq));`,
  ],
  [
    "#ifdef TRANSMITTANCE\n  radiance = radiance * transmittance;",
    /* glsl */ `if (any(isnan(transmittance)) || any(isinf(transmittance)) || any(isnan(inscatter)) || any(isinf(inscatter))) {
    return;
  }
  transmittance = clamp(transmittance, vec3(0.0), vec3(1.0));
  inscatter = max(inscatter, vec3(0.0));
  #ifdef TRANSMITTANCE
  radiance = mix(radiance, radiance * transmittance, aerialWeight);`,
  ],
  [
    "radiance = radiance + inscatter;",
    /* glsl */ `vec3 aerialInscatter = inscatter * aerialRadianceScale;
  aerialInscatter = mix(aerialInscatter, vec3(dot(aerialInscatter, vec3(0.2126, 0.7152, 0.0722))) * aerialGreyTint, aerialGrey);
  radiance = radiance + aerialInscatter * aerialWeight;`,
  ],
  [
    "#else // defined(SUN_LIGHT) || defined(SKY_LIGHT)\n  radiance = inputColor.rgb;",
    /* glsl */ `#else // defined(SUN_LIGHT) || defined(SKY_LIGHT)
  float aerialSunT = (isnan(sunTransmittance) || isinf(sunTransmittance)) ? 1.0 : clamp(sunTransmittance, 0.0, 1.0);
  radiance = inputColor.rgb * mix(1.0, aerialSunT, cloudShadowStrength);`,
  ],
];

export function createSkyMaterial(sun: boolean, reversedDepth: boolean): PatchedSkyMaterial {
  const material = new SkyMaterial({ sun, moon: false, ground: true, groundAlbedo: GROUND_ALBEDO.clone() }) as PatchedSkyMaterial;
  Object.assign(material.uniforms, {
    skyRadianceScale: { value: SKY_RADIANCE_SCALE },
    showSunDisc: { value: 1 },
    overcast: { value: 0 },
    overcastTint: { value: OVERCAST_TINT.clone() },
    nightSky: { value: 0 },
    nightStars: { value: 0 },
    rainDeck: { value: 0 },
    rainDeckScale: { value: SKY_RADIANCE_SCALE },
  } satisfies SkyExtraUniforms);
  material.fragmentShader = patchShader(material.fragmentShader, SKY_FRAGMENT_PATCHES, "physical sky");
  if (reversedDepth) {
    material.vertexShader = patchShader(material.vertexShader, SKY_VERTEX_REVERSED_DEPTH_PATCHES, "physical sky (reversed depth)");
  }
  material.needsUpdate = true;
  return material;
}

/** A clip-space quad the sky material projects itself onto, drawn after the opaque scene so early-Z skips it */
function createSkyQuad(material: PatchedSkyMaterial): THREE.Mesh<THREE.PlaneGeometry, PatchedSkyMaterial> {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1000;
  mesh.name = "PhysicalSky";
  return mesh;
}

/** Converts the clouds' scene-depth read (sky test and view z) to a reversed depth buffer */
function patchCloudsForReversedDepth(clouds: CloudsEffect): void {
  const material = clouds.cloudsPass.currentMaterial;
  material.fragmentShader = patchShader(material.fragmentShader, CLOUDS_REVERSED_DEPTH_PATCHES, "clouds (reversed depth)");
  material.needsUpdate = true;
}

/**
 * Lets the clouds' temporal upscale tell sky from a surface (CLOUDS_RESOLVE_PATCHES). Exported for
 * scripts/verify/verify-physical-sky.ts
 */
export function patchCloudsResolve(clouds: CloudsEffect, reversedDepth: boolean): void {
  const material = clouds.cloudsPass.resolveMaterial;
  let fs = patchShader(material.fragmentShader, CLOUDS_RESOLVE_PATCHES, "clouds resolve");
  if (reversedDepth) fs = patchShader(fs, CLOUDS_RESOLVE_REVERSED_DEPTH_PATCHES, "clouds resolve (reversed depth)");
  material.fragmentShader = fs;
  // The clouds pass's own scene-depth uniform, shared, so it follows whichever depth texture the post chain hands it
  const uniforms = material.uniforms as unknown as Record<string, THREE.IUniform>;
  uniforms.sceneDepthBuffer = clouds.cloudsPass.currentMaterial.uniforms.depthBuffer;
  material.needsUpdate = true;
}

/** The composite's own uniforms: radiance scale, and how far toward a neutral grey (0..1) */
export interface CloudsCompositeUniforms {
  cloudsRadianceScale: THREE.Uniform<number>;
  cloudsGrey: THREE.Uniform<number>;
  /** Scene radiance of a night cloud's underside (night-sky.ts) */
  cloudsNightGlow: THREE.Uniform<THREE.Color>;
  /** Height (m) of the lowest cloud layer's base, less a margin: the composite's depth test clips surfaces below it */
  cloudsBaseAltitude: THREE.Uniform<number>;
}

/**
 * Scales the clouds by SKY_RADIANCE_SCALE where the effect composites them over the frame, greyed by the weather, and
 * depth-tests them against the scene (CLOUDS_COMPOSITE_PATCHES). Exported for scripts/verify/verify-physical-sky.ts
 */
export function patchCloudsComposite(clouds: CloudsEffect, reversedDepth: boolean): CloudsCompositeUniforms {
  // postprocessing's Effect keeps its shader behind a protected setter
  const effect = clouds as unknown as { getFragmentShader(): string; setFragmentShader(source: string): void };
  let fs = patchShader(effect.getFragmentShader(), CLOUDS_COMPOSITE_PATCHES, "clouds composite");
  if (reversedDepth) fs = patchShader(fs, CLOUDS_COMPOSITE_REVERSED_DEPTH_PATCHES, "clouds composite (reversed depth)");
  effect.setFragmentShader(fs);
  const u: CloudsCompositeUniforms = {
    cloudsRadianceScale: new THREE.Uniform(SKY_RADIANCE_SCALE),
    cloudsGrey: new THREE.Uniform(0),
    cloudsNightGlow: new THREE.Uniform(new THREE.Color(0, 0, 0)),
    cloudsBaseAltitude: new THREE.Uniform(0),
  };
  const map = clouds.uniforms as unknown as Map<string, THREE.Uniform>;
  map.set("cloudsRadianceScale", u.cloudsRadianceScale);
  map.set("cloudsGrey", u.cloudsGrey);
  map.set("cloudsNightGlow", u.cloudsNightGlow);
  map.set("cloudsGreyTint", new THREE.Uniform(OVERCAST_TINT.clone()));
  map.set("cloudsBaseAltitude", u.cloudsBaseAltitude);
  // The depth test's camera and haze are the clouds pass's own uniforms, shared: that pass refreshes them from the
  // camera every frame before the composite draws
  const pass = clouds.cloudsPass.currentMaterial.uniforms;
  map.set("cloudsInverseProjection", pass.inverseProjectionMatrix);
  map.set("cloudsInverseView", pass.inverseViewMatrix);
  map.set("cloudsCameraNear", pass.cameraNear);
  map.set("cloudsCameraFar", pass.cameraFar);
  map.set("cloudsCameraHeight", pass.cameraHeight);
  map.set("cloudsCoverage", pass.coverage);
  map.set("cloudsHazeDensityScale", pass.hazeDensityScale);
  map.set("cloudsHazeExponent", pass.hazeExponent);
  return u;
}

/** The aerial-perspective effect's own uniforms: radiance scale, haze strength, cloud ground-shadow depth, rain greying */
interface AerialUniforms {
  aerialRadianceScale: THREE.Uniform<number>;
  aerialStrength: THREE.Uniform<number>;
  cloudShadowStrength: THREE.Uniform<number>;
  aerialGrey: THREE.Uniform<number>;
}

/** Patches `AerialPerspectiveEffect` for scene radiance scaling, cloud ground shadows and (optionally) reversed depth */
function patchAerialPerspective(aerial: AerialPerspectiveEffect, reversedDepth: boolean): AerialUniforms {
  const effect = aerial as unknown as { getFragmentShader(): string; setFragmentShader(source: string): void };
  let fs = patchShader(effect.getFragmentShader(), AERIAL_PERSPECTIVE_PATCHES, "aerial perspective");
  if (reversedDepth) {
    fs = patchShader(fs, AERIAL_PERSPECTIVE_REVERSED_DEPTH_PATCHES, "aerial perspective (reversed depth)");
  }
  effect.setFragmentShader(fs);
  const u: AerialUniforms = {
    aerialRadianceScale: new THREE.Uniform(SKY_RADIANCE_SCALE),
    aerialStrength: new THREE.Uniform(0.85),
    cloudShadowStrength: new THREE.Uniform(0),
    aerialGrey: new THREE.Uniform(0),
  };
  const map = aerial.uniforms as unknown as Map<string, THREE.Uniform>;
  map.set("aerialRadianceScale", u.aerialRadianceScale);
  map.set("aerialStrength", u.aerialStrength);
  map.set("cloudShadowStrength", u.cloudShadowStrength);
  map.set("aerialGrey", u.aerialGrey);
  map.set("aerialGreyTint", new THREE.Uniform(OVERCAST_TINT.clone()));
  return u;
}

/**
 * The 128 x 128 x 64 spatiotemporal noise the clouds jitter their ray marching with: our blue-noise tile, shifted
 * by the golden ratio on every slice so each frame's noise is blue in space and well spread over time
 */
export function createSpatiotemporalNoise(tile: Uint8Array): THREE.Data3DTexture {
  const n = BLUE_NOISE_SIZE * BLUE_NOISE_SIZE;
  const data = new Uint8Array(n * BLUE_NOISE_DEPTH);
  const golden = 0.6180339887498949;
  for (let z = 0; z < BLUE_NOISE_DEPTH; z++) {
    const shift = (z * golden) % 1;
    for (let i = 0; i < n; i++) data[z * n + i] = Math.floor((((tile[i] + 0.5) / 256 + shift) % 1) * 256);
  }
  const texture = new THREE.Data3DTexture(data, BLUE_NOISE_SIZE, BLUE_NOISE_SIZE, BLUE_NOISE_DEPTH);
  texture.format = THREE.RedFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * three r187 re-derives a camera's projection for the reversed depth buffer the first time it renders with it, but
 * the libraries' offscreen passes (the atmosphere precompute, the clouds' noise volumes) draw full-screen quads with a
 * bare Camera, which has no projection to update and threw. Those quads need no projection, so a no-op is right.
 */
function allowReversedDepth(owner: unknown): void {
  const camera = (owner as { camera?: THREE.Camera & { updateProjectionMatrix?: () => void } }).camera;
  if (camera && typeof camera.updateProjectionMatrix !== "function") camera.updateProjectionMatrix = () => {};
}

/**
 * Shadow-map updates the clouds always draw first: the loading's warm-up frames compile their programs, so a night
 * that turns to day later (the time of day running) builds nothing mid-drive
 */
const CLOUD_SHADOW_FIRST_UPDATES = 8;

/**
 * At full night (nightShareOfElevation 1: the sun 13 degrees and more below the horizon, below every cloud's horizon
 * too) the clouds' sun irradiance is zero and their radiance (sun irradiance times the optical depth's scattering) is
 * zero whatever the shadow maps hold; the aerial perspective's cloud shadows are off then too (physical-sky-look.ts
 * cloudShadowStrength) and the light shafts always. The shadow pass (High: three cascades raymarched every frame,
 * Medium two) rests until the sun comes back. Nothing on screen changes.
 */
function restAtNight(clouds: CloudsEffect, sunless: () => boolean): void {
  const shadowPass = (clouds as unknown as { shadowPass: { update(...args: unknown[]): void } }).shadowPass;
  const update = shadowPass.update.bind(shadowPass);
  let updates = 0;
  shadowPass.update = (...args: unknown[]) => {
    if (updates >= CLOUD_SHADOW_FIRST_UPDATES && sunless()) return;
    updates++;
    update(...args);
  };
}

/** One camera's clouds and haze: the main view's, or another screen's (createView) */
interface SkyView {
  readonly clouds: CloudsEffect;
  readonly aerialPerspective: AerialPerspectiveEffect;
  readonly composite: CloudsCompositeUniforms;
  readonly aerialUniforms: AerialUniforms;
}

export class PhysicalSky {
  /** The visible sky, sun disc on; added to the scene by the caller */
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, PatchedSkyMaterial>;
  /** The same sky without the sun disc, for the environment bake's scene */
  readonly bakeMesh: THREE.Mesh<THREE.PlaneGeometry, PatchedSkyMaterial>;
  /** Volumetric clouds for the post-processing chain; the caller places it right after the scene render */
  readonly clouds: CloudsEffect;
  /** Physical aerial perspective + drifting cloud ground shadows (High desktop only, merged into the clouds pass) */
  readonly aerialPerspective: AerialPerspectiveEffect;
  /** The atmosphere's lookup tables are ready (until then the sky renders black: keep the classic sky up) */
  ready = false;
  /** Its precompute failed (a lost context): it never becomes ready, the classic sky stays */
  failed = false;

  private readonly generator: PrecomputedTexturesGenerator;
  private readonly worldToECEF: THREE.Matrix4;
  private readonly sunECEF = new THREE.Vector3(0, 0, 1);
  private readonly procedural: Array<{ dispose(): void }> = [];
  private stbn: THREE.Data3DTexture | null = null;
  /** The main view first, then one per other screen (createView) */
  private readonly views: SkyView[] = [];
  private readonly reversedDepth: boolean;
  private quality: SkyQuality = "high";
  private aerialAllowed = true;
  private cloud = 0;
  private rain = 0;
  private sunElevationSin = 0.25;
  /** Full night: the sun so far below the horizon that it lights no cloud (makeView's shadow pass rests) */
  private sunlessNight = false;
  private windX = 0;
  private windZ = 0;
  /** The session's cloud seed and the recipe picked from it (null: pick on the next look, with the weather then) */
  private seed = 1;
  private recipe: CloudRecipe | null = null;
  private readonly setup: CloudSkySetup = cloudSkyFor(pickCloudRecipe(1, 0, 0), 0, 0);
  private readonly logRecipes = typeof location !== "undefined" && new URLSearchParams(location.search).has("cloudseed");
  /** The recipe has a layer on now (a cloudless sky skips the clouds' pass: the library has no heights to march then) */
  private anyClouds = true;
  private disposed = false;

  constructor(renderer: THREE.WebGLRenderer, onReady: () => void, worldToECEF = sceneToECEFMatrix()) {
    this.worldToECEF = worldToECEF.clone();
    const reversedDepth = renderer.state.buffers.depth.getReversed();
    this.mesh = createSkyQuad(createSkyMaterial(true, reversedDepth));
    this.bakeMesh = createSkyQuad(createSkyMaterial(false, reversedDepth));
    this.mesh.visible = false;
    this.bakeMesh.visible = false;
    for (const m of [this.mesh.material, this.bakeMesh.material]) m.worldToECEFMatrix.copy(this.worldToECEF);

    this.reversedDepth = reversedDepth;
    // Procedural noise volumes, rendered on the GPU the first time the clouds draw (shared by every view)
    const localWeather = new LocalWeather();
    const shape = new CloudShape();
    const shapeDetail = new CloudShapeDetail();
    const turbulence = new Turbulence();
    this.procedural.push(localWeather, shape, shapeDetail, turbulence);
    for (const p of this.procedural) allowReversedDepth(p);
    this.noise = { localWeather, shape, shapeDetail, turbulence };

    this.generator = new PrecomputedTexturesGenerator(renderer);
    allowReversedDepth(this.generator);
    const textures = this.generator.textures;
    Object.assign(this.mesh.material, textures);
    Object.assign(this.bakeMesh.material, textures);
    const main = this.makeView();
    this.clouds = main.clouds;
    this.aerialPerspective = main.aerialPerspective;
    // The parity checks read it under `?profile`, as the WebGPU twin's
    if (new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcPhysicalSky?: unknown }).__lcPhysicalSky = this;
    this.precompute(renderer)
      .then(() => {
        if (this.disposed) return;
        this.ready = true;
        this.applyLook();
        onReady();
      })
      .catch((error: unknown) => {
        if (this.disposed) return;
        this.failed = true;
        // three's readback rejects with nothing when its fence fails, which is what a lost GPU context does
        console.error("[physical-sky] atmosphere precompute failed; keeping the classic sky", error ?? "(no reason: the GPU context was lost)");
      });

    void fetch(withBasePath(BLUE_NOISE_URL))
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${r.status} ${BLUE_NOISE_URL}`))))
      .then((buffer) => {
        if (this.disposed) return;
        this.stbn = createSpatiotemporalNoise(new Uint8Array(buffer));
        for (const v of this.views) {
          v.clouds.stbnTexture = this.stbn;
          v.aerialPerspective.stbnTexture = this.stbn;
        }
        this.applyLook();
      })
      .catch((error: unknown) => console.warn("[physical-sky] blue noise missing; the clouds will look grainier", error));
  }

  private readonly noise: { localWeather: LocalWeather; shape: CloudShape; shapeDetail: CloudShapeDetail; turbulence: Turbulence };

  /**
   * The atmosphere's lookup tables (the library's generator, its passes in idle callbacks). With parallel compile its
   * ~10 programs (six materials and their defines' variants) are made first by a dry run of the same passes, every
   * draw turned into a compile, and their links waited for a frame at a time: drawn straight away, each first draw
   * waited for its link in its idle callback (261 ms in one on an RTX 4080 under Direct3D 11). Without parallel compile
   * (Firefox) a link is on the main thread either way: the passes run as they did.
   */
  private async precompute(renderer: THREE.WebGLRenderer): Promise<unknown> {
    if (hasParallelCompile(renderer)) {
      const gen = this.generator as unknown as { renderer: THREE.WebGLRenderer };
      // The renderer as the passes use it, but compiling where they draw and reading nothing back (the dry run's
      // tables are never used: the real run draws them again)
      const dry = Object.create(renderer) as THREE.WebGLRenderer;
      dry.render = (scene: THREE.Object3D, camera: THREE.Camera) => {
        renderer.compile(scene, camera);
      };
      dry.readRenderTargetPixelsAsync = () => Promise.resolve(new Uint8Array(0));
      // ...and all its passes in one go: the library steps them through idle callbacks, which a loading main thread
      // starves (the dry run doubled the wait for the sky at a 4x CPU throttle); compiling, they cost little at once
      const stepped = this.generator as unknown as { precompute: (...args: unknown[]) => Iterable<unknown> };
      const ownPrecompute = Object.prototype.hasOwnProperty.call(stepped, "precompute");
      const precompute = stepped.precompute;
      await linkedAhead(
        renderer,
        async () => {
          gen.renderer = dry;
          stepped.precompute = function (this: unknown, ...args: unknown[]) {
            for (const _ of precompute.apply(this, args)) void _;
            return [];
          };
          try {
            await this.generator.update();
          } finally {
            gen.renderer = renderer;
            if (ownPrecompute) stepped.precompute = precompute;
            else delete (stepped as { precompute?: unknown }).precompute;
          }
        },
        () => this.disposed
      );
      if (this.disposed) return;
    }
    return this.generator.update();
  }

  /** A camera's clouds and haze, sharing the noise volumes, the atmosphere's tables and the weather with the others */
  private makeView(): SkyView {
    const clouds = new CloudsEffect();
    clouds.worldToECEFMatrix.copy(this.worldToECEF);
    clouds.localWeatherTexture = this.noise.localWeather;
    clouds.shapeTexture = this.noise.shape;
    clouds.shapeDetailTexture = this.noise.shapeDetail;
    clouds.turbulenceTexture = this.noise.turbulence;
    // Light shafts need the atmosphere's aerial-perspective pass, which this renderer does not run
    clouds.lightShafts = false;
    if (this.reversedDepth) patchCloudsForReversedDepth(clouds);
    patchCloudsResolve(clouds, this.reversedDepth);
    restAtNight(clouds, () => this.sunlessNight);
    const composite = patchCloudsComposite(clouds, this.reversedDepth);
    clouds.skipRendering = false;

    const aerialPerspective = new AerialPerspectiveEffect(undefined, {
      sunLight: false,
      skyLight: false,
      sky: false,
      transmittance: true,
      inscatter: true,
    });
    aerialPerspective.worldToECEFMatrix.copy(this.worldToECEF);
    aerialPerspective.shadowSampleCount = 4;
    aerialPerspective.shadowRadius = 4;
    const aerialUniforms = patchAerialPerspective(aerialPerspective, this.reversedDepth);
    const view: SkyView = { clouds, aerialPerspective, composite, aerialUniforms };
    clouds.events.addEventListener("change", (event) => {
      if (event.property === "atmosphereShadow") this.syncAerialShadow(view);
    });
    const textures = this.generator.textures;
    Object.assign(clouds, textures);
    Object.assign(aerialPerspective, textures);
    if (this.stbn) {
      clouds.stbnTexture = this.stbn;
      aerialPerspective.stbnTexture = this.stbn;
    }
    clouds.sunDirection.copy(this.sunECEF);
    aerialPerspective.sunDirection.copy(this.sunECEF);
    this.views.push(view);
    return view;
  }

  /**
   * The sky for another screen's camera (the side screens of three): its own clouds, whose temporal upscaling keeps
   * each camera's history, and its own haze. It follows this sky's weather and quality; `beforeRender` puts its
   * clouds where the main view's have drifted to, and it draws with no time step of its own.
   */
  createView(): {
    readonly clouds: CloudsEffect;
    readonly cloudsActive: boolean;
    readonly aerialPerspective: AerialPerspectiveEffect;
    readonly aerialActive: boolean;
    beforeRender(): void;
    dispose(): void;
  } {
    const view = this.makeView();
    this.applyQualityTo(view);
    this.copyDrift(view);
    this.applyLook();
    const sky = this;
    return {
      clouds: view.clouds,
      aerialPerspective: view.aerialPerspective,
      get cloudsActive() {
        return sky.cloudsActive;
      },
      get aerialActive() {
        return sky.aerialActive;
      },
      beforeRender: () => this.copyDrift(view),
      dispose: () => {
        const i = this.views.indexOf(view);
        if (i > 0) this.views.splice(i, 1);
        // Their passes only: the noise volumes and the atmosphere's tables are the main view's
        view.clouds.dispose();
        view.aerialPerspective.dispose();
      },
    };
  }

  /** A view's cloud pattern where the main view's has drifted to (the main view advances it with time) */
  private copyDrift(view: SkyView): void {
    const main = this.views[0];
    if (!main || view === main) return;
    view.clouds.localWeatherRepeat.copy(main.clouds.localWeatherRepeat);
    view.clouds.localWeatherOffset.copy(main.clouds.localWeatherOffset);
    view.clouds.shapeOffset.copy(main.clouds.shapeOffset);
    view.clouds.shapeDetailOffset.copy(main.clouds.shapeDetailOffset);
    view.clouds.localWeatherVelocity.copy(main.clouds.localWeatherVelocity);
  }

  /** Sun, cloud cover and rain (cheap: uniforms only) */
  setConditions(c: PhysicalSkyConditions): void {
    this.sunElevationSin = Number.isFinite(c.sunDirection.y) ? c.sunDirection.y : 0.25;
    this.sunlessNight = nightShareOfElevation(THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(this.sunElevationSin, -1, 1)))) >= 1;
    this.sunECEF.copy(c.sunDirection).transformDirection(this.worldToECEF);
    this.mesh.material.sunDirection.copy(this.sunECEF);
    this.bakeMesh.material.sunDirection.copy(this.sunECEF);
    for (const v of this.views) {
      v.clouds.sunDirection.copy(this.sunECEF);
      v.aerialPerspective.sunDirection.copy(this.sunECEF);
    }
    this.cloud = THREE.MathUtils.clamp(c.cloud, 0, 1);
    this.rain = THREE.MathUtils.clamp(c.rain, 0, 1);
    this.windX = Number.isFinite(c.windVxMs) ? c.windVxMs! : 0;
    this.windZ = Number.isFinite(c.windVzMs) ? c.windVzMs! : 0;
    this.applyLook();
  }

  /**
   * A new session's sky: the cloud types, heights and pattern are picked from `seed` with the next conditions (cheap:
   * uniforms only, no shader change)
   */
  setSeed(seed: number): void {
    this.seed = seed;
    this.recipe = null;
  }

  /** The cloud types on show now, lowest first (empty until the first conditions) */
  get cloudTypes(): string[] {
    return this.recipe ? describeClouds(this.recipe, this.cloud, this.rain) : [];
  }

  /** The graphics preset: this sky and its clouds on Medium and High, hidden on Low (the classic sky shows there) */
  setQuality(quality: SkyQuality, aerialAllowed = quality === "high"): void {
    this.quality = quality;
    this.aerialAllowed = aerialAllowed;
    for (const v of this.views) this.applyQualityTo(v);
    this.applyLook();
  }

  private applyQualityTo(view: SkyView): void {
    const { preset, resolutionScale } = cloudsQualityFor(this.quality, mobileClassGpu());
    view.clouds.qualityPreset = preset;
    view.clouds.resolutionScale = resolutionScale;
    view.clouds.lightShafts = false;
  }

  /** This sky is up: its lookup tables are ready and the preset is not Low */
  get showing(): boolean {
    return this.ready && this.quality !== "low";
  }

  /** Whether the clouds' pass should run this frame (they come and go with the sky, and sit out a cloudless one) */
  get cloudsActive(): boolean {
    return this.showing && this.anyClouds;
  }

  /** Whether physical aerial perspective + cloud ground shadows should run (High desktop with post-chain aerial enabled) */
  get aerialActive(): boolean {
    return this.showing && this.quality === "high" && this.aerialAllowed && !mobileClassGpu();
  }

  private syncAerialShadow(view?: SkyView): void {
    const wantShadow = this.aerialActive && this.cloudsActive && this.stbn !== null;
    for (const v of view ? [view] : this.views) v.aerialPerspective.shadow = wantShadow ? v.clouds.atmosphereShadow : null;
  }

  /** Picks the session's recipe (once per seed) and puts its pattern where the seed says */
  private ensureRecipe(): CloudRecipe {
    if (this.recipe) return this.recipe;
    const r = pickCloudRecipe(this.seed, this.cloud, this.rain);
    this.recipe = r;
    for (const { clouds: c } of this.views) {
      c.localWeatherRepeat.setScalar(r.repeat);
      c.localWeatherOffset.set(r.offset[0], r.offset[1]);
      c.shapeOffset.set(r.shapeOffset[0], r.shapeOffset[1], r.shapeOffset[2]);
      c.shapeDetailOffset.set(r.shapeOffset[1], r.shapeOffset[2], r.shapeOffset[0]);
    }
    if (this.logRecipes) console.info(`[physical-sky] cloud seed ${r.seed}: ${describeClouds(r, this.cloud, this.rain).join(", ") || "clear"}`);
    return r;
  }

  private applyLook(): void {
    const { cloud, rain } = this;
    this.mesh.visible = this.showing;
    this.bakeMesh.visible = this.showing;
    const recipe = this.ensureRecipe();
    cloudSkyFor(recipe, cloud, rain, this.setup);
    this.anyClouds = this.setup.layers.some((l) => l.height > 0);
    // The lowest layer's base, for the composite's depth test
    const baseAltitude = cloudBaseAltitude(this.setup);
    for (const { composite } of this.views) composite.cloudsBaseAltitude.value = baseAltitude;
    const volumetric = this.cloudsActive;
    for (const { clouds } of this.views) {
      clouds.coverage = this.setup.coverage;
      for (let i = 0; i < 4; i++) clouds.cloudLayers[i].set(this.setup.layers[i]);
      sessionCloudDrift(this.windX, this.windZ, recipe.calmDriftRad, this.worldToECEF, recipe.repeat, clouds.localWeatherVelocity);
    }
    const look = skyLookFor({
      cloud,
      rain,
      sunElevationSin: this.sunElevationSin,
      volumetric,
      aerialActive: this.aerialActive,
      jitterReady: this.stbn !== null,
    });
    for (const { composite } of this.views) {
      composite.cloudsRadianceScale.value = look.cloudsScale;
      composite.cloudsGrey.value = look.cloudsGrey;
      composite.cloudsNightGlow.value.setRGB(...look.cloudsNightGlow);
    }
    const sky = this.mesh.material.uniforms;
    const bake = this.bakeMesh.material.uniforms;
    sky.skyRadianceScale.value = look.skyRadianceScale;
    bake.overcast.value = look.bakeOvercast;
    sky.overcast.value = look.skyOvercast;
    for (const u of [sky, bake]) {
      u.rainDeck.value = look.rainDeck;
      u.rainDeckScale.value = look.rainDeckScale;
      u.nightSky.value = look.nightSky;
    }
    // The stars only on the visible sky, and only on a clear night
    sky.nightStars.value = look.nightStars;
    bake.nightStars.value = 0;
    // (the probe zeroes this while it films and puts the value back)
    sky.showSunDisc.value = look.showSunDisc;
    for (const { aerialUniforms } of this.views) {
      aerialUniforms.aerialRadianceScale.value = look.aerialRadianceScale;
      aerialUniforms.aerialGrey.value = look.aerialGrey;
      aerialUniforms.aerialStrength.value = look.aerialStrength;
      aerialUniforms.cloudShadowStrength.value = look.cloudShadowStrength;
    }
    this.syncAerialShadow();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const m of [this.mesh, this.bakeMesh]) {
      m.removeFromParent();
      m.geometry.dispose();
      m.material.dispose();
    }
    for (const v of this.views) {
      v.clouds.dispose();
      v.aerialPerspective.dispose();
    }
    this.views.length = 0;
    for (const p of this.procedural) p.dispose();
    this.stbn?.dispose();
    this.generator.dispose();
  }
}
