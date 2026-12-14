import * as THREE from "three";
import { Ellipsoid, Geodetic, radians } from "@takram/three-geospatial";
import { AZIMUTH_OFFSET_DEG, LATITUDE_DEG } from "@/lib/sim/weather";
import type { CloudSkySetup } from "./cloud-recipes";
import { NIGHT_CLOUD_GLOW, nightShareOfElevation, starShare } from "./night-sky";

/*
 * What the physical sky looks like at our settings, shared by its two builds: WebGL's (physical-sky.ts, the takram
 * packages from npm) and WebGPU's (webgpu/physical-sky.ts, the vendored TSL port). No renderer here: the globe anchor,
 * the clouds' drift, the clouds' quality per preset and every number the weather and the time of day set.
 */

/** Brings the atmosphere's luminance to this scene's exposure (the library's own examples run at exposure ~10) */
export const SKY_RADIANCE_SCALE = 6.5;
/** Linear radiance cap of the visible sky; only the sun disc reaches it (bloom threshold is 1.1) */
export const SKY_MAX_RADIANCE = 30;
/** Longitude of the globe anchor (deg). Only the latitude shapes the sky; this one sits by Kigali */
const ANCHOR_LONGITUDE_DEG = 30.1;
/** Albedo of the ground below the horizon (linear sRGB), the classic bake's stand-in tarmac and grass */
export const GROUND_ALBEDO = new THREE.Color(0x3a3833);
export const OVERCAST_TINT = new THREE.Color(0xd8dde2);
/** Wind at cloud height against the session's near-ground wind */
const WIND_ALOFT_FACTOR = 2;
/** The clouds never stand quite still: the least drift (m/s), along the recipe's own heading in a calm */
const MIN_DRIFT_MS = 2.5;
/** Height (m) the drift speed is matched at: the cumulus and the deck */
const DRIFT_ALTITUDE_M = 1500;
/** Below the lowest layer's altitude (m), what the composite's depth test still counts as inside the clouds */
const CLOUD_BASE_MARGIN_M = 50;

export type SkyQuality = "low" | "medium" | "high";

export interface PhysicalSkyConditions {
  /** Unit vector from the scene towards the sun, scene frame (may point below the horizon) */
  sunDirection: THREE.Vector3;
  /** Cloud cover 0..1 */
  cloud: number;
  /** Rain intensity 0..1 */
  rain: number;
  /** Near-ground wind (m/s) along scene X and Z: the clouds drift with it, as the rain streaks do */
  windVxMs?: number;
  windVzMs?: number;
}

/**
 * The scene's frame on the globe: scene +Y is local up, compass north lies along the three.js Sky azimuth
 * AZIMUTH_OFFSET_DEG (x = sin θ, z = cos θ). Exported for scripts/verify/verify-physical-sky.ts.
 */
export function sceneToECEFMatrix(result = new THREE.Matrix4()): THREE.Matrix4 {
  const anchor = new Geodetic(radians(ANCHOR_LONGITUDE_DEG), radians(LATITUDE_DEG), 0).toECEF();
  const enuToECEF = Ellipsoid.WGS84.getEastNorthUpFrame(anchor, new THREE.Matrix4());
  const theta = THREE.MathUtils.degToRad(AZIMUTH_OFFSET_DEG);
  const north = new THREE.Vector3(Math.sin(theta), 0, Math.cos(theta));
  // Compass east is a quarter turn clockwise from north: azimuth θ - 90°
  const east = new THREE.Vector3(-Math.cos(theta), 0, Math.sin(theta));
  const up = new THREE.Vector3(0, 1, 0);
  // Rows east, north, up take a scene vector to (east, north, up) components
  const sceneToENU = new THREE.Matrix4().makeBasis(east, north, up).transpose();
  return result.multiplyMatrices(enuToECEF, sceneToENU);
}

/**
 * The clouds' weather-texture coordinate for a point on the globe (ECEF), as the clouds shader's getCubeSphereUv
 * computes it: the drift speed in m/s is turned into texture repeats per second through it
 */
export function cubeSphereUv(position: THREE.Vector3, out = new THREE.Vector2()): THREE.Vector2 {
  const len = position.length();
  const nx = position.x / len;
  const ny = position.y / len;
  const nz = position.z / len;
  const fx = Math.abs(nx);
  const fy = Math.abs(ny);
  const fz = Math.abs(nz);
  let mx: number;
  let my: number;
  if (fy > fx && fy > fz) {
    mx = ny > 0 ? -nx : nx;
    my = nz;
  } else if (fx > fy && fx > fz) {
    mx = nx > 0 ? ny : -ny;
    my = nz;
  } else {
    mx = nx;
    my = nz > 0 ? ny : -ny;
  }
  const m2x = mx * mx;
  const m2y = my * my;
  const q = -2 * m2x + 2 * m2y - 3;
  const ux = Math.sqrt(Math.max(0, 1.5 + m2x - m2y - 0.5 * Math.sqrt(Math.max(0, -24 * m2x + q * q)))) * (mx > 0 ? 1 : -1);
  const uy = Math.sqrt(6 / (3 - ux * ux)) * my;
  return out.set(ux * 0.5 + 0.5, uy * 0.5 + 0.5);
}

const _driftBase = new THREE.Vector3();
const _driftDir = new THREE.Vector3();
const _driftUp = new THREE.Vector3();
const _uv0 = new THREE.Vector2();
const _uv1 = new THREE.Vector2();
/**
 * The clouds' localWeatherVelocity (texture repeats per second) that moves them `speedMs` along the scene direction
 * (dirX, dirZ). The shader samples the texture at uv x repeat + offset, so the offset runs against the motion.
 */
export function cloudDriftVelocity(
  dirX: number,
  dirZ: number,
  speedMs: number,
  worldToECEF: THREE.Matrix4,
  repeat: number,
  out = new THREE.Vector2()
): THREE.Vector2 {
  const len = Math.hypot(dirX, dirZ);
  if (!(len > 0) || !(speedMs > 0)) return out.set(0, 0);
  _driftUp.set(0, 1, 0).transformDirection(worldToECEF);
  _driftBase.setFromMatrixPosition(worldToECEF).addScaledVector(_driftUp, DRIFT_ALTITUDE_M);
  _driftDir.set(dirX / len, 0, dirZ / len).transformDirection(worldToECEF);
  // Central difference over 2 km: the texture coordinate's rate along the wind
  const step = 1000;
  cubeSphereUv(_driftBase.addScaledVector(_driftDir, -step), _uv0);
  cubeSphereUv(_driftBase.addScaledVector(_driftDir, 2 * step), _uv1);
  return out.subVectors(_uv1, _uv0).multiplyScalar((-repeat * speedMs) / (2 * step));
}

/** The clouds' drift for the session's wind: with the wind aloft, along the recipe's own heading in a calm */
export function sessionCloudDrift(
  windX: number,
  windZ: number,
  calmDriftRad: number,
  worldToECEF: THREE.Matrix4,
  repeat: number,
  out: THREE.Vector2
): THREE.Vector2 {
  const calm = Math.hypot(windX, windZ) < 0.1;
  return cloudDriftVelocity(
    calm ? Math.sin(calmDriftRad) : windX,
    calm ? Math.cos(calmDriftRad) : windZ,
    Math.max(MIN_DRIFT_MS, WIND_ALOFT_FACTOR * Math.hypot(windX, windZ)),
    worldToECEF,
    repeat,
    out
  );
}

/**
 * The clouds' quality on a graphics preset: High uses the library's "medium" preset, Medium its "low", phones and
 * tablets "low" at half resolution
 */
export function cloudsQualityFor(quality: SkyQuality, touch: boolean): { preset: "low" | "medium"; resolutionScale: number } {
  return {
    preset: quality === "high" && !touch ? "medium" : "low",
    // Desktop Medium keeps crisp 0.75x volumetric clouds; touch devices stay 0.5x for mobile fill-rate budget
    resolutionScale: touch ? 0.5 : quality === "high" ? 1 : 0.75,
  };
}

/** Height (m) of the lowest cloud layer's base less a margin: below it the composite's depth test clips the clouds */
export function cloudBaseAltitude(setup: CloudSkySetup): number {
  const lowest = Math.min(...setup.layers.map((l) => (l.height > 0 ? l.altitude : Infinity)));
  // No layer: nothing in the scene reaches a cloud
  return Number.isFinite(lowest) ? lowest - CLOUD_BASE_MARGIN_M : 1e6;
}

export interface SkyLookInput {
  cloud: number;
  rain: number;
  /** Sine of the sun's elevation */
  sunElevationSin: number;
  /** The volumetric clouds are drawn this frame */
  volumetric: boolean;
  /** Aerial perspective is on (High desktop) */
  aerialActive: boolean;
  /** The clouds' ray-march jitter is loaded (their ground shadows wait for it) */
  jitterReady: boolean;
}

/** Every value the weather and the time of day set on the sky, its bake, the clouds and the haze */
export interface SkyLook {
  /** The clouds' radiance scale: dark and grey in rain */
  cloudsScale: number;
  cloudsGrey: number;
  /** The visible sky's radiance scale */
  skyRadianceScale: number;
  /** The overcast veil on the bake's sky and on the visible one */
  bakeOvercast: number;
  skyOvercast: number;
  /** How far rain flattens both skies to the deck, and the deck's radiance scale */
  rainDeck: number;
  rainDeckScale: number;
  /** The night sky's glow (both skies) and stars (the visible sky only) */
  nightSky: number;
  nightStars: number;
  /** Scene radiance of a night cloud's underside */
  cloudsNightGlow: readonly [number, number, number];
  /** The visible sky's sun-disc switch (a thick overcast hides it) */
  showSunDisc: number;
  aerialRadianceScale: number;
  aerialGrey: number;
  aerialStrength: number;
  cloudShadowStrength: number;
}

export function skyLookFor({ cloud, rain, sunElevationSin, volumetric, aerialActive, jitterReady }: SkyLookInput): SkyLook {
  const { smoothstep } = THREE.MathUtils;
  // Rain clouds dark and grey (the visible sky with them, so the horizon below the deck matches); a dry overcast
  // keeps some of the low sun's colour
  const gloom = rain * (0.75 + 0.25 * cloud);
  const cloudsScale = SKY_RADIANCE_SCALE * (1 - 0.45 * gloom);
  // The bake has no volumetric clouds, so its sky always takes the veil; the visible sky only a little under a full
  // deck and in rain (the deck itself greys it, and broken cloud shows blue sky between)
  const veil = cloud * (0.75 + 0.25 * rain);
  const night = nightShareOfElevation(THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(sunElevationSin, -1, 1))));
  const sunUp = smoothstep(sunElevationSin, 0.02, 0.22);
  return {
    cloudsScale,
    cloudsGrey: Math.min(1, 0.7 * gloom + 0.3 * smoothstep(cloud, 0.8, 1)),
    skyRadianceScale: SKY_RADIANCE_SCALE * (1 - 0.35 * gloom),
    bakeOvercast: veil,
    skyOvercast: volumetric ? 0.3 * smoothstep(cloud, 0.85, 1) + 0.4 * rain : veil,
    // Rain flattens both to the deck: the bake lights the circuit, and the visible one is what the cars' reflection
    // probe and the mirrors film, without the clouds (dry: 0, the shader skips it)
    rainDeck: smoothstep(gloom, 0, 0.35),
    rainDeckScale: cloudsScale,
    nightSky: night * (1 - 0.5 * gloom),
    nightStars: starShare(night, cloud, rain),
    cloudsNightGlow: [NIGHT_CLOUD_GLOW[0] * night, NIGHT_CLOUD_GLOW[1] * night, NIGHT_CLOUD_GLOW[2] * night],
    showSunDisc: 1 - smoothstep(cloud, 0.55, 0.9),
    aerialRadianceScale: SKY_RADIANCE_SCALE * (1 - 0.4 * gloom),
    aerialGrey: Math.min(1, 0.65 * gloom + 0.25 * smoothstep(cloud, 0.8, 1)),
    aerialStrength: aerialActive ? 0.85 * (1 - 0.55 * rain) : 0,
    // Soft drifting cloud ground shadows with the aerial perspective
    cloudShadowStrength:
      aerialActive && volumetric && jitterReady ? 0.34 * sunUp * (1 - 0.85 * gloom) * (1 - 0.65 * smoothstep(cloud, 0.78, 1)) : 0,
  };
}
