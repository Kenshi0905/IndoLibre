import * as THREE from "three";
import { leverOn } from "./shader-levers";
import { tieredAnisotropy } from "./texture-anisotropy";
import { applyNodePatch } from "./node-patches";
import { offroadUniforms } from "./offroad-uniforms";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { chainShaderPatch } from "./venue-night-lighting";

/**
 * Close-up surface detail shared by the road and everything round it: photo-scanned normal and roughness maps of
 * asphalt aggregate, worn kerb paint, gravel, grass and concrete (CC0, Poly Haven; CREDITS.md), laid in world space
 * at their real size and broken up so they never show a repeat ("stochastic" tiling: two taps of the map, each at a
 * random offset and quarter-turn chosen per cell of a low-frequency noise, blended so the grain keeps its contrast).
 *
 * The maps (`public/surface/<kind>-nr.jpg`, from scripts/webgpu/pack_surface_detail.py): red and green are the
 * normal's X and Y (OpenGL convention, +Y along +V), blue is the roughness's deviation from the set's mean (0.5 =
 * mean, 0..1 = -2.5..+2.5 standard deviations), so one 3-channel JPEG holds both. `<kind>-h.jpg` is the height, read
 * only on Ultra (WebGPU), which shifts the detail by parallax occlusion on asphalt, gravel and kerbs.
 *
 * Low draws none of it and downloads nothing. Until a map arrives, a flat 1-texel stand-in keeps the shader's result
 * unchanged, so a missing file only loses the detail. The GLSL here and the TSL twin (webgpu/surface-detail.ts) read
 * the same constants (SURFACE_LOOKS) and the same `{ value }` objects.
 */

export type SurfaceKind = "asphalt" | "kerb" | "gravel" | "grass" | "concrete";

export interface SurfaceLook {
  /** Metres one repeat of the map covers (the scan's real size) */
  tileM: number;
  /** How strongly the map's normal tilts the surface (1 = as scanned) */
  normal: number;
  /** Roughness swing at the map's extremes, as a share of the material's own roughness */
  rough: number;
  /**
   * Albedo swing with the same channel, rougher spots darker: the grain shows in the colour too, which the plain maps
   * under it lack (on the asphalt scan the rough spots are its hollows, correlation about -0.5 with its height; on the
   * kerb and concrete scans it is a wear and stain pattern). 0 where the material's own texture carries its grain
   */
  albedo: number;
  /**
   * Parallax depth on Ultra (m); 0 = none. Only the gravel's (stones a few centimetres high): on the asphalt and the
   * kerbs (6 and 4 mm) the shift and the hollows' darkening made the road within a few metres of the camera a coarse,
   * blotchy grain High doesn't have, smooth again where it faded (the owner's "baklava" roughness near the car)
   */
  depthM: number;
  /** Distance (m) over which the detail fades out: past it the mip chain has averaged it flat anyway */
  fadeNearM: number;
  fadeFarM: number;
}

export const SURFACE_LOOKS: Readonly<Record<SurfaceKind, Readonly<SurfaceLook>>> = {
  // asphalt_track: Dimitrios Savva
  asphalt: { tileM: 2.0, normal: 3.0, rough: 0.12, albedo: 0.22, depthM: 0, fadeNearM: 25, fadeFarM: 80 },
  // painted_concrete: Dario Barresi, Dimitrios Savva
  kerb: { tileM: 2.0, normal: 3.0, rough: 0.22, albedo: 0.14, depthM: 0, fadeNearM: 25, fadeFarM: 80 },
  // gravel: Dimitrios Savva
  gravel: { tileM: 2.0, normal: 0.8, rough: 0.08, albedo: 0, depthM: 0.03, fadeNearM: 30, fadeFarM: 110 },
  // sparse_grass: Amal Kumar
  grass: { tileM: 2.0, normal: 1.0, rough: 0.05, albedo: 0, depthM: 0, fadeNearM: 30, fadeFarM: 110 },
  // brushed_concrete: Dario Barresi, Dimitrios Savva
  concrete: { tileM: 2.5, normal: 2.5, rough: 0.15, albedo: 0.18, depthM: 0, fadeNearM: 25, fadeFarM: 90 },
};

/** Pixel footprint (repeats of the map, longer axis) over which the detail fades out, against banding at grazing views */
export const SURFACE_AA_TILES: readonly [number, number] = [0.02, 0.06];

/**
 * Road detail blur (Settings > Display > Graphics): the camera's travel over the last drawn frame along the ground
 * (world X and Z, m), set by the session while the setting is on and zero otherwise. The ground's detail is sampled
 * with its footprint stretched along it, so the filter blurs the grain in the direction of travel by how far it moved
 * on screen in the frame, and at speed the grain no longer seems to slide backwards (the detail blur of Shawn
 * Hargreaves' MotoGP 2). Zero skips it: the detail is drawn exactly as before. Shared with the TSL twins.
 */
export const surfaceMotion = { value: new THREE.Vector2() };
/** A frame's travel (repeats of the map) over which the blurred grain fades out, where the stretch outruns the filter */
export const SURFACE_MOTION_FADE_TILES: readonly [number, number] = [0.25, 1.0];

/** Kinds whose height map exists (parallax on Ultra) */
const HAS_HEIGHT: ReadonlySet<SurfaceKind> = new Set(["gravel"]);

/**
 * The detail's quality, shared by every patched material: 0 off (Low: no samples, no download), 1 normal + roughness
 * (Medium, High, and Ultra on WebGL), 2 adds parallax (Ultra on WebGPU)
 */
export const surfaceQuality = { value: 0 };

function flatTexel(rgb: [number, number, number]): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([...rgb, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}
/** The stand-ins until a map arrives: a flat normal at the mean roughness, and mid height (no parallax shift) */
const FLAT_NR = flatTexel([128, 128, 128]);
const FLAT_H = flatTexel([128, 128, 128]);

export interface SurfaceMaps {
  /** Normal XY + roughness deviation */
  nr: { value: THREE.Texture };
  /** Height (Ultra only) */
  h: { value: THREE.Texture };
}

const maps = new Map<SurfaceKind, SurfaceMaps>();
const requested = new Map<string, boolean>();
const SURFACE_URL = "/surface/";

/** The maps of a kind: shared `{ value }` objects whose textures change once from the stand-in to the real map */
export function surfaceMaps(kind: SurfaceKind): SurfaceMaps {
  let m = maps.get(kind);
  if (!m) maps.set(kind, (m = { nr: { value: FLAT_NR }, h: { value: FLAT_H } }));
  return m;
}

function load(kind: SurfaceKind, part: "nr" | "h"): void {
  const key = `${kind}-${part}`;
  if (requested.has(key) || typeof document === "undefined") return;
  requested.set(key, true);
  new THREE.TextureLoader().load(
    `${SURFACE_URL}${key}.jpg`,
    (tex) => {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.NoColorSpace;
      tieredAnisotropy(tex, 8);
      tex.needsUpdate = true;
      surfaceMaps(kind)[part].value = tex;
    },
    undefined,
    () => console.warn(`[surface-detail] ${key} not loaded; that surface keeps its plain look`)
  );
}

/** Fetches what the current quality draws for every kind in use (nothing on Low; heights only on Ultra) */
function loadForQuality(): void {
  if (surfaceQuality.value < 1) return;
  for (const kind of maps.keys()) {
    load(kind, "nr");
    if (surfaceQuality.value >= 2 && HAS_HEIGHT.has(kind)) load(kind, "h");
  }
}

/**
 * Graphics quality: Low none; Medium and High the normal and roughness; Ultra on WebGPU adds parallax. Touch devices
 * keep their preset's level.
 */
export function setSurfaceDetailQuality(quality: "low" | "medium" | "high" | "ultra", onWebGPU: boolean): void {
  surfaceQuality.value = quality === "low" ? 0 : quality === "ultra" && onWebGPU ? 2 : 1;
  loadForQuality();
}

/**
 * The detail kind for a circuit material by its name (the trackside wet kinds' words, narrowed), or null. Converted
 * scans' unnamed materials get none here (their ground has ground-detail.ts).
 */
export function surfaceKindForName(name: string): SurfaceKind | null {
  if (/glass|glaze|window|water|lake|sea|river|lamp|light|led|screen|display|sky|cloud|collider|shadow|decal|logo|sign|banner|advert|building|roof|facade|house|tent|garage|tower/i.test(name)) return null;
  if (/kerb|curb|cord|runoff|run_off|rumble|sausage/i.test(name)) return "kerb";
  if (/gravel|sand|laterite|hoggin|pebble|shingle/i.test(name)) return "gravel";
  if (/grass|gras|lawn|verge|turf|field|meadow/i.test(name)) return "grass";
  if (/concrete|apron|paving|pavement|cement|pitwall|pit_wall/i.test(name)) return "concrete";
  if (/asph|apsh|tarmac|pitlane|pit_lane|parking|service_road/i.test(name)) return "asphalt";
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// GLSL
// ---------------------------------------------------------------------------------------------------------------

/**
 * The stochastic tiling, shared by every GLSL patch that samples a surface map. `uv` is in repeats of the map, `dx`
 * and `dy` its screen derivatives, taken by the caller outside any branch (textureGrad then needs none, so the taps
 * may sit in branches, and the random offsets leave no mip seams). Returns the normal's XY (slopes along +U and +V)
 * and the roughness deviation (-0.5..0.5 around the mean), as deviations whose contrast the blend keeps.
 */
export const SURFACE_DETAIL_GLSL = /* glsl */ `
#ifndef LC_SURFACE_DETAIL
#define LC_SURFACE_DETAIL
vec2 lcSdHash2( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.xx + p3.yz ) * p3.zy );
}
float lcSdNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( lcSdHash2( i ).x, lcSdHash2( i + vec2( 1.0, 0.0 ) ).x, u.x ),
		mix( lcSdHash2( i + vec2( 0.0, 1.0 ) ).x, lcSdHash2( i + vec2( 1.0, 1.0 ) ).x, u.x ), u.y );
}
// The virtual pattern's cell k: an offset and a quarter-turn (rotation only: a mirror would flip the grain's lighting)
mat2 lcSdTurn( float k ) {
	float q = floor( lcSdHash2( vec2( k, 17.0 ) ).x * 4.0 );
	vec2 cs = q < 0.5 ? vec2( 1.0, 0.0 ) : q < 1.5 ? vec2( 0.0, 1.0 ) : q < 2.5 ? vec2( -1.0, 0.0 ) : vec2( 0.0, -1.0 );
	return mat2( cs.x, cs.y, -cs.y, cs.x );
}
vec3 lcSdTap( sampler2D map, vec2 uv, vec2 dx, vec2 dy, float k ) {
	mat2 r = lcSdTurn( k );
	vec2 off = lcSdHash2( vec2( k, 3.7 ) ) * 8.0;
	vec3 t = textureGrad( map, r * uv + off, r * dx, r * dy ).xyz - 0.5;
	// The tap's slopes are in its turned frame: turn them back (the transpose undoes a rotation)
	return vec3( ( t.xy * 2.0 ) * r, t.z );
}
// Fades the detail where a pixel spans more of the map than the filter can average (grazing views: past 8:1 the
// anisotropic filter undersamples along the view and the grain turns into bands across the road)
#define LC_SD_AA( dx, dy ) ( 1.0 - smoothstep( ${SURFACE_AA_TILES[0]}, ${SURFACE_AA_TILES[1]}, max( length( dx ), length( dy ) ) ) )
// Road detail blur (surfaceMotion): the footprint stretched along the camera's travel m (repeats of the map) on the
// derivative closer to it, and the fade for a long stretch. Callers take LC_SD_AA from the derivatives before this
uniform vec2 uSdMotion;
void lcSdStreak( inout vec2 dx, inout vec2 dy, vec2 m ) {
	float ax = dot( dx, m );
	float ay = dot( dy, m );
	if ( abs( ax ) >= abs( ay ) ) dx += ax < 0.0 ? -m : m;
	else dy += ay < 0.0 ? -m : m;
}
#define LC_SD_MOTION_FADE( m ) ( 1.0 - smoothstep( ${SURFACE_MOTION_FADE_TILES[0].toFixed(3)}, ${SURFACE_MOTION_FADE_TILES[1].toFixed(3)}, length( m ) ) )
// The pattern cell index and blend weight at uv, for callers that sample several maps with the same layout
vec2 lcSdCell( vec2 uv ) {
	float l = lcSdNoise( uv * 0.8 ) * 8.0;
	return vec2( floor( l ), smoothstep( 0.25, 0.75, fract( l ) ) );
}
vec3 lcSdSample( sampler2D map, vec2 uv, vec2 dx, vec2 dy, vec2 cell ) {
	vec3 a = lcSdTap( map, uv, dx, dy, cell.x );
	vec3 b = lcSdTap( map, uv, dx, dy, cell.x + 1.0 );
	float w = cell.y;
	// Blending two independent grains halves their contrast midway; dividing by the weights' length restores it
	return mix( a, b, w ) * inversesqrt( ( 1.0 - w ) * ( 1.0 - w ) + w * w );
}
#endif`;

/** The uniforms one patched material adds (its kind's map and look) */
function detailUniforms(kind: SurfaceKind) {
  const look = SURFACE_LOOKS[kind];
  return {
    uSdQuality: surfaceQuality,
    uSdMap: surfaceMaps(kind).nr,
    // tile (m), normal strength, roughness swing, fade near (m)
    uSdLook: { value: new THREE.Vector4(look.tileM, look.normal, look.rough, look.fadeNearM) },
    // fade far (m), albedo swing
    uSdFade: { value: new THREE.Vector2(look.fadeFarM, look.albedo) },
    uSdMotion: surfaceMotion,
  };
}

/**
 * The patch for the trackside surfaces (kerbs, gravel, grass, concrete, and asphalt the road shader does not cover):
 * projected along the face's dominant world axis (the ground on X-Z, a wall on its own plane), sampled after the
 * material's roughness (so the trackside wet layer smooths the result), and tilting the normal.
 */
const TRACKSIDE_VERTEX_PATCHES: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nvarying vec3 vLcSdWorld;"],
  [
    "#include <worldpos_vertex>",
    /* glsl */ `#include <worldpos_vertex>
	{
		vec4 lcSdW = vec4( transformed, 1.0 );
		#ifdef USE_BATCHING
			lcSdW = batchingMatrix * lcSdW;
		#endif
		#ifdef USE_INSTANCING
			lcSdW = instanceMatrix * lcSdW;
		#endif
		vLcSdWorld = ( modelMatrix * lcSdW ).xyz;
	}`,
  ],
];

const TRACKSIDE_FRAGMENT_PATCHES: readonly ShaderPatch[] = [
  [
    "#include <common>",
    `#include <common>\nvarying vec3 vLcSdWorld;\nuniform float uSdQuality;\nuniform sampler2D uSdMap;\nuniform vec4 uSdLook;\nuniform vec2 uSdFade;\n${SURFACE_DETAIL_GLSL}`,
  ],
  [
    "#include <roughnessmap_fragment>",
    /* glsl */ `#include <roughnessmap_fragment>
// Surface detail: the face's dominant axis picks the plane the map is laid on (derivatives taken here, outside branches
// but the quality's: a uniform branch, so Low skips the derivatives too)
vec3 lcSd = vec3( 0.0 );
float lcSdFade = 0.0;
int lcSdAxis = 1;
${leverOn("asphalt") ? "if ( uSdQuality > 0.5 ) {" : "{"}
vec3 lcSdN = abs( normalize( cross( dFdx( vLcSdWorld ), dFdy( vLcSdWorld ) ) ) );
lcSdAxis = lcSdN.y >= max( lcSdN.x, lcSdN.z ) ? 1 : lcSdN.x >= lcSdN.z ? 0 : 2;
vec2 lcSdUv = ( lcSdAxis == 1 ? vLcSdWorld.xz : lcSdAxis == 0 ? vLcSdWorld.zy : vLcSdWorld.xy ) / uSdLook.x;
vec2 lcSdDx = dFdx( lcSdUv );
vec2 lcSdDy = dFdy( lcSdUv );
lcSdFade = uSdQuality > 0.5 ? ( 1.0 - smoothstep( uSdLook.w, uSdFade.x, length( vViewPosition ) ) ) * LC_SD_AA( lcSdDx, lcSdDy ) : 0.0;
if ( lcSdAxis == 1 && lcSdFade > 0.0 && ( uSdMotion.x != 0.0 || uSdMotion.y != 0.0 ) ) {
	// Road detail blur, on the ground
	vec2 lcSdM = uSdMotion / uSdLook.x;
	lcSdStreak( lcSdDx, lcSdDy, lcSdM );
	lcSdFade *= LC_SD_MOTION_FADE( lcSdM );
}
if ( lcSdFade > 0.0 ) {
	lcSd = lcSdSample( uSdMap, lcSdUv, lcSdDx, lcSdDy, lcSdCell( lcSdUv ) ) * lcSdFade;
	roughnessFactor = clamp( roughnessFactor * ( 1.0 + 2.0 * uSdLook.z * lcSd.z ), 0.03, 1.0 );
	diffuseColor.rgb *= 1.0 - 2.0 * uSdFade.y * clamp( lcSd.z, -0.5, 0.5 );
}
}`,
  ],
  [
    "#include <normal_fragment_maps>",
    /* glsl */ `#include <normal_fragment_maps>
if ( lcSdFade > 0.0 ) {
	// The map's slopes along its U and V, as a world vector on the plane it is laid on
	vec2 lcSdS = lcSd.xy * uSdLook.y;
	vec3 lcSdT = lcSdAxis == 1 ? vec3( lcSdS.x, 0.0, lcSdS.y ) : lcSdAxis == 0 ? vec3( 0.0, lcSdS.y, lcSdS.x ) : vec3( lcSdS.x, lcSdS.y, 0.0 );
	normal = normalize( normal + mat3( viewMatrix ) * lcSdT );
}`,
  ],
];

const patched = new WeakSet<THREE.Material>();

/**
 * Gives a trackside material its kind's surface detail (once per material), chained onto whatever shader edits it
 * already has. Call it after the material's other patches (asphalt-sheen and ground-detail start their WebGPU hooks
 * afresh). Returns whether it was applied.
 */
export function applySurfaceDetail(mat: THREE.Material, kind: SurfaceKind): boolean {
  const std = mat as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial || patched.has(mat) || (std.transparent && std.opacity < 0.6)) return false;
  patched.add(mat);
  const uniforms = detailUniforms(kind);
  chainShaderPatch(mat, "surface-detail-v1", (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = patchShader(shader.vertexShader, TRACKSIDE_VERTEX_PATCHES, "surface detail vertex");
    shader.fragmentShader = patchShader(shader.fragmentShader, TRACKSIDE_FRAGMENT_PATCHES, "surface detail");
  });
  applyNodePatch("surface-detail", mat, surfaceNodeArgs(kind));
  loadForQuality();
  // ?profile: which materials got which kind, for coverage checks
  if (typeof location !== "undefined" && /[?&]profile\b/.test(location.search)) console.info(`[surface-detail] ${kind}: ${mat.name}`);
  return true;
}

/** What the TSL twin reads: the kind's look and maps, and the shared quality */
export function surfaceNodeArgs(kind: SurfaceKind) {
  // Registers the kind, so loadForQuality fetches its maps
  const m = surfaceMaps(kind);
  // Gravel and grass read Ultra's off-road map (ruts, flattened and worn grass) on WebGPU
  const offroad = kind === "gravel" || kind === "grass" ? offroadUniforms : null;
  return {
    kind,
    look: SURFACE_LOOKS[kind],
    maps: m,
    quality: surfaceQuality,
    aaTiles: SURFACE_AA_TILES,
    offroad,
    motion: surfaceMotion,
    motionFadeTiles: SURFACE_MOTION_FADE_TILES,
  };
}

/** For the road and ground shaders: registers the kind's maps for loading and returns its uniforms */
export function surfaceDetailUniforms(kind: SurfaceKind) {
  const u = detailUniforms(kind);
  loadForQuality();
  return u;
}
