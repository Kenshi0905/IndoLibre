import * as THREE from "three";
import { markDraw, newDrawMark, sameMaterialBound } from "./draw-mark";
import { applyNodePatch, nodePatchesActive } from "./node-patches";
import { leverOn, leverOptIn } from "./shader-levers";
import type { ShaderPatch } from "./shader-patch";
import { looseSurfaceCode } from "@/lib/sim/tyre-slide-fx";

/*
 * What a car's surfaces pick up and how its finishes catch the light, on every car and both renderers:
 *
 * - Dirt: the lower body and the wheels gather dust and grass stains while the car runs off the road, patchy, heaviest
 *   nearest the ground, and rain washes it off over a minute or two. The player's car takes it from the simulated tyre
 *   dirt (telemetry `tireDirtyLevel`); an AI car from the surface under each wheel (field frame: 2 run-off, 3 grass).
 * - Water: in the rain every car gets wet within seconds and dries over minutes once it stops (faster at speed). Wet
 *   bodywork is glossier, with beads standing on the upward panels at low speed (their caps bend the reflections),
 *   rivulets running down the sides, and at speed the air takes the beads and leaves a rippled sheet.
 * - Paint (materials `applyPaintFinish` tagged, paint-finish.ts): metal flake, a fine sparkle of the sun and lamps
 *   off single flakes that changes with the view, and orange peel, a faint ripple in the clear coat's reflection seen
 *   up close. Both fade out where a pixel covers more than they hold, so they do not shimmer.
 * - Glass: reflects more and lets less through toward grazing angles (Fresnel), so a windscreen seen side on reads as
 *   glass rather than a tinted film. (three's `transmission` would render the scene once more per frame on WebGL.)
 * - Lobes three draws itself (`registerFinishLobe`): carbon and brushed-metal anisotropy, visor iridescence, seat sheen.
 *
 * Low graphics keeps today's materials: every patch here is in the program's cache key with the detail switch, and a
 * patched material builds today's shader while it is off; the lobes are set to 0, which three compiles out.
 *
 * Dirt is per car, but car materials are shared (every car of a model, the menus' previews). As in car-lamp-light.ts,
 * each car mesh sets its car's values just before its draw and clears them after, forcing the uniform upload on WebGL
 * (three uploads a built-in material's uniforms only when the material or program changes); on WebGPU the node patch
 * reads the drawn object's values per draw. A clean car sets nothing, so it costs nothing per draw.
 */

export type CarSurfaceQuality = "low" | "medium" | "high";

/** Patches and lobes on (Medium and up) */
let detailOn = true;

/** Dust and grass stain colour (linear) */
const DIRT_COLOR = new THREE.Color(0.16, 0.13, 0.095);

/** Seconds of steady rain to wash about two thirds of the dirt off */
const RAIN_WASH_S = 70;
/** Body dirt gained per second per (tyre dirt x speed / 30 m/s) */
const DIRT_GAIN = 0.09;
/** How much faster wet ground's mud builds up than dry dust (at full wetness) */
const MUD_GAIN = 1.5;
/**
 * Tyre dirt below this is the marbles a tyre picks up on the racing line (the sim holds it up to 0.6 x the marble
 * level): it does not reach the bodywork. Above it the car has been on grass, gravel or run-off.
 */
const TYRE_DIRT_ON_LINE = 0.3;
/** Seconds for heavy rain to wet a car about two thirds through (lighter rain: longer) */
const WET_S = 4;
/** Seconds a wet car standing still takes to dry once the rain stops; the air dries it faster (WET_DRY_AIR_MS) */
const DRY_S = 240;
const WET_DRY_AIR_MS = 15;
/** Speed at which the air has taken the beads and left a sheet (m/s) */
const SPEED_SHEET_MS = 50;
/** How fast an AI car's estimated tyre dirt follows the share of its wheels off the road (1/s) */
const AI_TYRE_DIRT_RISE = 0.8;
/** And how it cleans on the road, per metre rolled (the sim's own tyres: ac-tyre.ts DIRT_CLEAN_PER_M) */
const AI_TYRE_DIRT_CLEAN_PER_M = 1 / 350;

/** Per-car state: what it has gathered, and where its ground is */
interface CarSurfaceState {
  /** x body dirt 0-1, z wetness 0-1, w speed share (speed / SPEED_SHEET_MS, 0-1); y spare (the pool's part scale) */
  grime: THREE.Vector4;
  /** The car's ground plane (world): up xyz, offset w; height above it = dot(up, p) + w */
  plane: THREE.Vector4;
  /** The car's lowest point in its root's frame (the tyres' contact), from its bounding box */
  groundY: number | null;
  aiTyreDirt: number;
  hooked: WeakSet<THREE.Mesh>;
  nextScanMs: number;
  /** Set this frame: a dirty car's draws set their values */
  dirty: boolean;
}

const cars = new WeakMap<THREE.Object3D, CarSurfaceState>();
const meshCars = new WeakMap<THREE.Object3D, CarSurfaceState>();

type Kind = "body" | "paint" | "glass";

interface MaterialUniforms {
  uLcGrime: { value: THREE.Vector4 };
  uLcGrimePlane: { value: THREE.Vector4 };
  /** x flake strength, y orange peel strength */
  uLcPaint: { value: THREE.Vector2 };
}

const materialUniforms = new WeakMap<THREE.Material, MaterialUniforms>();
/** Patched materials, for the quality switch (dropped when disposed) */
const patched = new Set<THREE.Material>();
const PATCHED_FN = Symbol("lcCarSurface");

const ZERO4 = new THREE.Vector4(0, 0, 0, 0);
/** Pixels whose beads or flakes come to nothing skip working them out (shader-levers.ts `carpbr`) */
const LEVER_CARPBR = leverOn("carpbr");

const RESCAN_MS = 1500;

/** Materials a car never gets dirty, nor needs a finish patch on: the cabin, the driver and lit or screen parts */
const SKIP_NAME = /(?:^|[^a-z])int_|interior|cockpit|seat|belt|harness|cintur|^drv_|driver|helmet|visor|suit|glove|lcd|display|screen|dash|(?:^|[^a-z])led|lamp|light|lens|mirror|shadow/i;
/** Meshes of the driver (their materials have no names): never dirty */
const SKIP_MESH = /driver|helmet|^drv_|contactshadow/i;
const GLASS_NAME = /glass|glaaass|glss|window|windscreen|windshield|canopy/i;
const NOT_GLASS = /light|lamp|lens|led|reverse|indicator|black_glass|sticker|decal|banner/i;
const INTERIOR_GLASS =
  /(?:^|[_\s-])(glass_in|glass_int|int_glass\d*|int_windsh\w*|int_windscr\w*|int_windows?|internal_glass|mat_int_glass\w*|windsc\w*_in)(?:$|[_\s-])/i;
const STICKER_NAME = /sticker|decal|banner/i;

function kn5Names(mat: THREE.Material): string[] {
  const raw = mat.userData?.kn5 as unknown;
  return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : [];
}

/** Single-sided interior glass layers (e.g. Glass_IN, INT_GLASS) face the driver with front faces and must stay clear */
export function isInteriorGlassMaterial(mat: THREE.Material): boolean {
  if (!mat.transparent) return false;
  if (INTERIOR_GLASS.test(mat.name ?? "")) return true;
  const kn5 = kn5Names(mat);
  return kn5.length > 0 && kn5.every((n) => INTERIOR_GLASS.test(n));
}

/** Window sticker / banner / decal sheets must not receive exterior glass Fresnel opacity boost */
export function isWindowStickerMaterial(mat: THREE.Material): boolean {
  if (!mat.transparent) return false;
  if (STICKER_NAME.test(mat.name ?? "")) return true;
  const kn5 = kn5Names(mat);
  return kn5.length > 0 && kn5.every((n) => STICKER_NAME.test(n));
}

/** Finish values `applyPaintFinish` tags on a paint (userData survives `clone()`) */
export interface PaintDetail {
  flake: number;
  peel: number;
}

function kindOf(mat: THREE.Material): Kind | null {
  const std = mat as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial || (mat as unknown as { isShaderMaterial?: boolean }).isShaderMaterial) return null;
  const name = mat.name ?? "";
  if (mat.userData?.lcNoSurface) return null;
  if (mat.transparent) {
    return GLASS_NAME.test(name) && !NOT_GLASS.test(name) && !isWindowStickerMaterial(mat) && !isInteriorGlassMaterial(mat) ? "glass" : null;
  }
  if (SKIP_NAME.test(name) && !mat.userData?.lcAniso) return null;
  return mat.userData?.lcPaint ? "paint" : "body";
}

/** Surface classification for tests and diagnostics */
export const carSurfaceKind = kindOf;

function uniformsFor(mat: THREE.Material): MaterialUniforms {
  let u = materialUniforms.get(mat);
  if (!u) {
    const paint = mat.userData?.lcPaint as PaintDetail | undefined;
    u = {
      uLcGrime: { value: new THREE.Vector4() },
      uLcGrimePlane: { value: new THREE.Vector4(0, 1, 0, 0) },
      uLcPaint: { value: new THREE.Vector2(paint?.flake ?? 0, paint?.peel ?? 0) },
    };
    materialUniforms.set(mat, u);
  }
  return u;
}

// --- GLSL ---------------------------------------------------------------------------------------------------------

const NOISE_GLSL = /* glsl */ `
float lcHash13( vec3 p ) {
	p = fract( p * 0.1031 );
	p += dot( p, p.zyx + 31.32 );
	return fract( ( p.x + p.y ) * p.z );
}
vec3 lcHash33( vec3 p ) {
	p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
	p += dot( p, p.yxz + 33.33 );
	return fract( ( p.xxy + p.yxx ) * p.zyx );
}
float lcValueNoise( vec3 p ) {
	vec3 i = floor( p );
	vec3 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix(
		mix( mix( lcHash13( i ), lcHash13( i + vec3( 1, 0, 0 ) ), f.x ), mix( lcHash13( i + vec3( 0, 1, 0 ) ), lcHash13( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
		mix( mix( lcHash13( i + vec3( 0, 0, 1 ) ), lcHash13( i + vec3( 1, 0, 1 ) ), f.x ), mix( lcHash13( i + vec3( 0, 1, 1 ) ), lcHash13( i + vec3( 1, 1, 1 ) ), f.x ), f.y ),
		f.z );
}
`;

/**
 * Water on the bodywork: one bead (a shallow cap) per cell of a lattice in the part's own frame, so the beads ride with
 * the car; rivulets on the sides in a lattice drawn out down the car's height; their height bends the normal (and the
 * coat's) and the water is glossy
 */
const WET_COMMON_GLSL = /* glsl */ `
float lcBead( vec3 p, float cell, float cover, float salt ) {
	vec3 id = floor( p / cell );
	vec3 h = lcHash33( id + salt );
	float r = cell * ( 0.18 + 0.2 * h.y );
	vec3 c = ( id + 0.5 + ( lcHash33( id + salt + 7.1 ) - 0.5 ) * ( 1.0 - 2.0 * r / cell ) ) * cell;
	vec3 d = p - c;
	float d2 = dot( d, d ) / ( r * r );
	return h.x < cover && d2 < 1.0 ? r * 0.6 * ( 1.0 - d2 ) : 0.0;
}
// A rivulet down a side: u across it (m), v its height above the car's ground (m)
float lcRivulet( float u, float v, float cover ) {
	float cellU = 0.009;
	float col = floor( u / cellU );
	vec3 h = lcHash33( vec3( col, 3.7, 11.1 ) );
	float cellV = 0.05 + 0.1 * h.z;
	float vv = v / cellV + h.y;
	vec3 k = lcHash33( vec3( col, floor( vv ), 5.3 ) );
	float t = fract( vv );
	// Narrow at its top, a bead at its foot
	float w = cellU * mix( 0.06, 0.22, smoothstep( 0.95, 0.15, t ) ) * ( 0.7 + 0.6 * k.y );
	float x = ( fract( u / cellU ) - 0.5 - ( k.z - 0.5 ) * 0.4 ) * cellU;
	float a = x / w;
	return k.x < cover && abs( a ) < 1.0 ? w * 0.5 * ( 1.0 - a * a ) * smoothstep( 0.98, 0.9, t ) : 0.0;
}
vec3 lcWetPerturb( vec3 eyePos, vec3 n, vec2 dH, float faceDir ) {
	vec3 dPdx = dFdx( eyePos );
	vec3 dPdy = dFdy( eyePos );
	vec3 R1 = cross( dPdy, n );
	vec3 R2 = cross( n, dPdx );
	float det = dot( dPdx, R1 ) * faceDir;
	vec3 grad = sign( det ) * ( dH.x * R1 + dH.y * R2 );
	vec3 bumped = abs( det ) * n - grad;
	return dot( bumped, bumped ) > 1e-30 ? normalize( bumped ) : n;
}
`;

/** The water, on the normals and roughness before the lights read them (vLcGrime: z wetness, w speed share) */
const WET_GLSL = /* glsl */ `
	if ( vLcGrime.z > 0.0 ) {
		float lcWet = vLcGrime.z;
		vec3 lcNw = inverseTransformDirection( normal, viewMatrix );
		float lcUp = dot( lcNw, vLcGrimePlane.xyz );
		float lcFlat = smoothstep( 0.3, 0.75, lcUp );
		float lcSide = 1.0 - smoothstep( 0.2, 0.6, abs( lcUp ) );
		float lcAir = smoothstep( 0.3, 0.8, vLcGrime.w );
		// Beads where a pixel still sees them (a few mm); further off only the gloss
		vec3 lcFw = fwidth( vLcSurfObj );
		float lcNear = 1.0 - smoothstep( 0.0025, 0.007, max( lcFw.x, max( lcFw.y, lcFw.z ) ) );
		float lcH = 0.0;
		${LEVER_CARPBR ? "if ( lcNear > 0.0 ) {" : "{"}
		// (a pixel too far for beads has a height of 0 either way: the derivatives below stay out of the branch)
		float lcCover = smoothstep( 0.15, 0.7, lcWet ) * ( 1.0 - 0.75 * lcAir );
		float lcB = max( lcBead( vLcSurfObj, 0.014, lcCover * 0.75, 0.0 ), lcBead( vLcSurfObj + 0.0031, 0.0065, lcCover * 0.6, 17.0 ) );
		float lcHt = dot( vLcGrimePlane.xyz, vLcSurfWorld ) + vLcGrimePlane.w;
		float lcR = lcRivulet( vLcSurfObj.x + vLcSurfObj.y + vLcSurfObj.z, lcHt, lcCover * 0.7 );
		lcH = ( lcFlat * lcB + lcSide * max( lcR, lcB * 0.5 ) ) * lcNear;
		// At speed: a sheet the air ripples
		lcH += lcAir * lcWet * lcFlat * lcValueNoise( vLcSurfObj * 45.0 ) * 0.00025 * lcNear;
		}
		vec2 lcDH = vec2( dFdx( lcH ), dFdy( lcH ) );
		normal = lcWetPerturb( - vViewPosition, normal, lcDH, faceDirection );
		#ifdef USE_CLEARCOAT
			clearcoatNormal = lcWetPerturb( - vViewPosition, clearcoatNormal, lcDH, faceDirection );
		#endif
		float lcFilm = lcWet * ( lcUp > -0.4 ? 1.0 : 0.5 );
		roughnessFactor = mix( roughnessFactor, 0.05, max( lcFilm * 0.75, step( 1e-6, lcH ) * lcWet ) );
		diffuseColor.rgb *= 1.0 - 0.22 * lcFilm * ( 1.0 - metalnessFactor );
	}
#include <lights_physical_fragment>`;


const VERTEX: readonly ShaderPatch[] = [
  [
    "#include <common>",
    /* glsl */ `#include <common>
varying vec3 vLcSurfObj;
varying vec3 vLcSurfWorld;
uniform vec4 uLcGrime;
uniform vec4 uLcGrimePlane;
varying vec4 vLcGrime;
varying vec4 vLcGrimePlane;
#ifdef USE_INSTANCING
attribute vec4 aLcGrime;
attribute vec4 aLcGrimePlane;
#endif`,
  ],
  [
    "#include <project_vertex>",
    /* glsl */ `#include <project_vertex>
	{
		// The surface point in the mesh's frame, in metres (a model node's scale applied), and in the world. The AI
		// field's instanced pool (opponent-instanced-pool.ts) brings each instance's car's dirt and the part's scale
		#ifdef USE_INSTANCING
			vLcSurfObj = transformed * aLcGrime.y;
			vLcGrime = vec4( aLcGrime.x, 0.0, aLcGrime.z, aLcGrime.w );
			vLcGrimePlane = aLcGrimePlane;
		#else
			vLcSurfObj = transformed * length( modelMatrix[ 0 ].xyz );
			vLcGrime = uLcGrime;
			vLcGrimePlane = uLcGrimePlane;
		#endif
		vec4 lcWorld = vec4( transformed, 1.0 );
		#ifdef USE_BATCHING
			lcWorld = batchingMatrix * lcWorld;
		#endif
		#ifdef USE_INSTANCING
			lcWorld = instanceMatrix * lcWorld;
		#endif
		vLcSurfWorld = ( modelMatrix * lcWorld ).xyz;
	}`,
  ],
];

const FRAGMENT_COMMON = /* glsl */ `#include <common>
varying vec4 vLcGrime;
varying vec4 vLcGrimePlane;
uniform vec2 uLcPaint;
varying vec3 vLcSurfObj;
varying vec3 vLcSurfWorld;
float lcDirt = 0.0;
vec3 lcFlakeN = vec3( 0.0, 0.0, 1.0 );
float lcFlakeAmt = 0.0;
vec3 lcFlakeTint = vec3( 1.0 );
${NOISE_GLSL}
${WET_COMMON_GLSL}`;

/** Dirt over the lower body: after the material's own colour, roughness and metalness */
const DIRT_GLSL = /* glsl */ `#include <metalnessmap_fragment>
	if ( vLcGrime.x > 0.0 ) {
		float lcH = dot( vLcGrimePlane.xyz, vLcSurfWorld ) + vLcGrimePlane.w;
		float lcCover = vLcGrime.x * ( 1.0 - smoothstep( 0.06, 0.62, lcH ) );
		float lcN = lcValueNoise( vLcSurfObj * 7.0 ) * 0.65 + lcValueNoise( vLcSurfObj * 23.0 ) * 0.35;
		lcDirt = smoothstep( 0.0, 0.35, lcCover * 1.3 - lcN * 0.6 ) * 0.9;
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( ${DIRT_COLOR.r}, ${DIRT_COLOR.g}, ${DIRT_COLOR.b} ), lcDirt * 0.85 );
		roughnessFactor = mix( roughnessFactor, 0.92, lcDirt );
		metalnessFactor *= 1.0 - lcDirt;
	}`;

const DIRT_COAT_GLSL = /* glsl */ `#include <lights_physical_fragment>
	#ifdef USE_CLEARCOAT
		material.clearcoat *= 1.0 - lcDirt;
	#endif
	#ifdef USE_ANISOTROPY
		// A mesh without UVs has no tangent frame: three's anisotropic light would normalise a zero vector (NaN)
		if ( dot( material.anisotropyB, material.anisotropyB ) < 1e-6 ) {
			vec3 lcT = normalize( cross( normal, abs( normal.y ) < 0.9 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 ) ) );
			material.anisotropyT = lcT;
			material.anisotropyB = cross( normal, lcT );
		}
	#endif`;

/** Unnormalised-sigma bump (car-materials.ts' carbon) */
const PERTURB_GLSL = /* glsl */ `
vec3 lcSurfPerturb( vec3 eyePos, vec3 surfNorm, vec2 dHdxy, float faceDir ) {
	vec3 dPdx = dFdx( eyePos );
	vec3 dPdy = dFdy( eyePos );
	vec3 R1 = cross( dPdy, surfNorm );
	vec3 R2 = cross( surfNorm, dPdx );
	float det = dot( dPdx, R1 ) * faceDir;
	vec3 grad = sign( det ) * ( dHdxy.x * R1 + dHdxy.y * R2 );
	vec3 bumped = abs( det ) * surfNorm - grad;
	return dot( bumped, bumped ) > 1e-30 ? normalize( bumped ) : surfNorm;
}
`;

/** Orange peel (~3.5 mm cells, ~12 um relief) on the coat's normal, and the flake under it */
const PAINT_GLSL = /* glsl */ `#include <clearcoat_normal_fragment_maps>
	{
		float lcFoot = max( max( fwidth( vLcSurfObj.x ), fwidth( vLcSurfObj.y ) ), fwidth( vLcSurfObj.z ) );
		#ifdef USE_CLEARCOAT
			float lcPeelFade = 1.0 - smoothstep( 0.25, 0.6, lcFoot / 0.0035 );
			if ( uLcPaint.y > 0.0 && lcPeelFade > 0.0 ) {
				float lcPeel = lcValueNoise( vLcSurfObj / 0.0035 ) * 1.2e-5 * uLcPaint.y * lcPeelFade;
				clearcoatNormal = lcSurfPerturb( - vViewPosition, clearcoatNormal, vec2( dFdx( lcPeel ), dFdy( lcPeel ) ), faceDirection );
			}
		#endif
		// Flakes in cells about a pixel across (never under 0.25 mm), fixed to the body; about two cells in five hold
		// a flake that catches the light, each tilted its own way off the surface
		// (past 45 m, or with no flake in the paint, the amount is 0 and the glint reads none of it)
		${LEVER_CARPBR ? "if ( uLcPaint.x > 0.0 && length( vViewPosition ) < 45.0 ) {" : "{"}
		float lcCell = 0.00025 * exp2( ceil( log2( max( lcFoot * 1.5, 0.00025 ) / 0.00025 ) ) );
		vec3 lcR = lcHash33( floor( vLcSurfObj / lcCell ) + 0.5 );
		lcFlakeN = normalize( normal + ( lcHash33( lcR * 91.7 ) - 0.5 ) * 0.5 );
		lcFlakeAmt = uLcPaint.x * ( 0.25 + 0.75 * metalnessFactor ) * step( 0.6, lcR.x ) * ( 1.0 - smoothstep( 12.0, 45.0, length( vViewPosition ) ) ) * ( 1.0 - lcDirt );
		lcFlakeTint = mix( vec3( 1.0 ), diffuseColor.rgb / max( max( diffuseColor.r, max( diffuseColor.g, diffuseColor.b ) ), 1e-3 ), 0.5 );
		}
	}`;

/** The flake's glint, in each direct light's own (shadowed) colour */
// IndoLibre: Three r170 and newer releases use different direct-light sums.
const FLAKE_DIRECT_ANCHOR = [
  "reflectedLight.directSpecular += irradiance * specularBRDF * material.multiScatteringCompensation;",
  "reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );",
].find((anchor) => THREE.ShaderChunk.lights_physical_pars_fragment.includes(anchor));
const FLAKE_DIRECT_GLSL = /* glsl */ `${FLAKE_DIRECT_ANCHOR}
	if ( lcFlakeAmt > 0.0 ) {
		vec3 lcHalf = normalize( directLight.direction + geometryViewDir );
		float lcGlint = pow( saturate( dot( lcFlakeN, lcHalf ) ), 900.0 ) * 5.0 * lcFlakeAmt;
		reflectedLight.directSpecular += directLight.color * saturate( dot( geometryNormal, directLight.direction ) ) * lcGlint * lcFlakeTint;
	}`;

/** Glass: Schlick Fresnel lifts the exterior coverage toward grazing angles; looking out from inside stays clear */
const GLASS_GLSL = /* glsl */ `{
		if ( gl_FrontFacing && diffuseColor.a > 0.02 ) {
			float lcCos = saturate( abs( dot( normalize( vViewPosition ), normal ) ) );
			float lcF = 0.04 + 0.96 * pow( 1.0 - lcCos, 5.0 );
			diffuseColor.a = mix( diffuseColor.a, 1.0, lcF * 0.8 );
		} else if ( diffuseColor.a < 0.85 ) {
			diffuseColor.a = min( diffuseColor.a, 0.14 );
		}
	}
#include <opaque_fragment>`;

/** Every anchor once, or nothing: a partial patch would not compile */
function patchAll(source: string, patches: readonly ShaderPatch[]): string | null {
  let out = source;
  for (const [anchor, replacement] of patches) {
    const parts = out.split(anchor);
    if (parts.length !== 2) return null;
    out = parts[0] + replacement + parts[1];
  }
  return out;
}

function patchShaders(shader: THREE.WebGLProgramParametersWithUniforms, kind: Kind, u: MaterialUniforms, label: string): void {
  // Patched already: a copy whose own hook wraps ours (a livery's), patched again by its car's scan
  if (shader.fragmentShader.includes("lcFlakeAmt") || shader.fragmentShader.includes("lcCos = saturate")) {
    Object.assign(shader.uniforms, u);
    return;
  }
  if (kind === "glass") {
    const frag = patchAll(shader.fragmentShader, [["#include <opaque_fragment>", GLASS_GLSL]]);
    if (frag) shader.fragmentShader = frag;
    else console.warn(`[car-surface] ${label}: glass anchors missing, skipped`);
    return;
  }
  const fragPatches: ShaderPatch[] = [
    ["#include <common>", FRAGMENT_COMMON],
    ["#include <metalnessmap_fragment>", DIRT_GLSL],
    ["#include <lights_physical_fragment>", WET_GLSL],
    ["#include <lights_physical_fragment>", DIRT_COAT_GLSL],
  ];
  if (kind === "paint") {
    // Paint calls lcSurfPerturb even when the optional direct-light hook is absent.
    fragPatches[0] = ["#include <common>", FRAGMENT_COMMON + PERTURB_GLSL];
    fragPatches.push(["#include <clearcoat_normal_fragment_maps>", PAINT_GLSL]);
    // The direct light's sum: inside three's chunk, unless another patch has already spelled the chunk out
    const chunk = THREE.ShaderChunk.lights_physical_pars_fragment;
    if (FLAKE_DIRECT_ANCHOR && shader.fragmentShader.includes("#include <lights_physical_pars_fragment>")) {
      const own = patchAll(chunk, [[FLAKE_DIRECT_ANCHOR, FLAKE_DIRECT_GLSL]]);
      if (own) fragPatches.push(["#include <lights_physical_pars_fragment>", own]);
    } else if (FLAKE_DIRECT_ANCHOR) {
      fragPatches.push([FLAKE_DIRECT_ANCHOR, FLAKE_DIRECT_GLSL]);
    }
  }
  const vert = patchAll(shader.vertexShader, VERTEX);
  const frag = patchAll(shader.fragmentShader, fragPatches);
  if (!vert || !frag) {
    console.warn(`[car-surface] ${label}: shader anchors missing, left as it is`);
    return;
  }
  shader.vertexShader = vert;
  shader.fragmentShader = frag;
  Object.assign(shader.uniforms, u);
}

/** Patches one material (chained onto its own hooks); a copy that carried our hook only needs registering */
function patchMaterial(mat: THREE.Material, kind: Kind): void {
  const own = mat.onBeforeCompile as typeof mat.onBeforeCompile & { [PATCHED_FN]?: boolean };
  // Patched already, with another hook wrapped round it since (the probe grid's, the lamps'), or a copy carrying the
  // patch (cloneWithHooks): not again (wrapped twice, its key changed and the material built again mid-race)
  if (!own[PATCHED_FN] && !patched.has(mat) && !mat.customProgramCacheKey().includes("|lcsurf:")) {
    const prev = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey;
    const fn = function (this: THREE.Material, shader: THREE.WebGLProgramParametersWithUniforms, renderer: THREE.WebGLRenderer) {
      prev.call(this, shader, renderer);
      if (detailOn) patchShaders(shader, kind, uniformsFor(this), this.name);
    } as typeof mat.onBeforeCompile & { [PATCHED_FN]?: boolean };
    fn[PATCHED_FN] = true;
    mat.onBeforeCompile = fn;
    mat.customProgramCacheKey = function (this: THREE.Material) {
      return `${prevKey.call(this)}|lcsurf:${kind}:${detailOn ? 1 : 0}`;
    };
    applyNodePatch("car-surface", mat, { kind, valuesOf: nodeValuesOf, detailOn: () => detailOn, paint: (m: THREE.Material) => uniformsFor(m).uLcPaint.value });
  }
  if (!patched.has(mat)) {
    patched.add(mat);
    mat.addEventListener("dispose", () => patched.delete(mat));
  }
  mat.needsUpdate = true;
}

/**
 * Patches a car material as it is made (car-materials.ts, ported-car-materials.ts), so its shader is built with the
 * patch while the car loads and in the menus' previews. A material that is none of a car's surfaces is left alone.
 */
export function prepareCarSurfaceMaterial(mat: THREE.Material): void {
  const kind = kindOf(mat);
  if (kind) patchMaterial(mat, kind);
}

/** WebGPU: the drawn object's car's values (zero for a mesh of no car, or a clean one) */
function nodeValuesOf(object: THREE.Object3D): { grime: THREE.Vector4; plane: THREE.Vector4 } | null {
  const s = meshCars.get(object);
  return s && s.dirty ? { grime: s.grime, plane: s.plane } : null;
}

/** The next draw uploads every uniform of its program (car-lamp-light.ts) */
function forceUniformUpload(renderer: THREE.WebGLRenderer): void {
  renderer.state?.useProgram(null as unknown as WebGLProgram);
}

/** The last hooked draw's material and the renderer's draw count after it (sameMaterialBound) */
const lastDraw = newDrawMark();

function hook(mesh: THREE.Mesh, state: CarSurfaceState, clean = false): void {
  meshCars.set(mesh, state);
  if (nodePatchesActive()) return; // WebGPU reads the values per draw itself
  const before = mesh.onBeforeRender;
  const after = mesh.onAfterRender;
  if (leverOptIn("uniforms")) {
    // three uploads a material's uniforms when the draw's material differs from the last draw's (and in each render
    // call's first draw of it): the values only need forcing in when this draw follows a draw of the same material
    // that had other values (another car's, or the driver's clean ones), which the opaque list's sort by material
    // makes one force per car per shared material, not two per draw
    mesh.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
      before.call(this, renderer, scene, camera, geometry, material, group);
      const u = materialUniforms.get(material);
      if (!u) return;
      const g = u.uLcGrime.value;
      if (!clean && state.dirty && detailOn) {
        if (g.equals(state.grime) && u.uLcGrimePlane.value.equals(state.plane)) return;
        g.copy(state.grime);
        u.uLcGrimePlane.value.copy(state.plane);
      } else {
        if (g.equals(ZERO4)) return;
        g.set(0, 0, 0, 0);
      }
      if (sameMaterialBound(lastDraw, renderer, material)) forceUniformUpload(renderer);
    };
    mesh.onAfterRender = function (renderer, scene, camera, geometry, material, group) {
      after.call(this, renderer, scene, camera, geometry, material, group);
      markDraw(lastDraw, renderer, material);
    };
    return;
  }
  mesh.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
    before.call(this, renderer, scene, camera, geometry, material, group);
    if (clean || !state.dirty || !detailOn) return;
    const u = materialUniforms.get(material);
    if (!u) return;
    u.uLcGrime.value.copy(state.grime);
    u.uLcGrimePlane.value.copy(state.plane);
    forceUniformUpload(renderer);
  };
  mesh.onAfterRender = function (renderer, scene, camera, geometry, material, group) {
    after.call(this, renderer, scene, camera, geometry, material, group);
    const u = materialUniforms.get(material);
    if (!u || u.uLcGrime.value.equals(ZERO4)) return;
    u.uLcGrime.value.set(0, 0, 0, 0);
    forceUniformUpload(renderer);
  };
}

function stateOf(root: THREE.Object3D): CarSurfaceState {
  let s = cars.get(root);
  if (!s) {
    s = {
      grime: new THREE.Vector4(),
      plane: new THREE.Vector4(0, 1, 0, 0),
      groundY: null,
      aiTyreDirt: 0,
      hooked: new WeakSet(),
      nextScanMs: 0,
      dirty: false,
    };
    cars.set(root, s);
  }
  return s;
}

const _box = new THREE.Box3();
const _meshBox = new THREE.Box3();
const _inv = new THREE.Matrix4();
const _rel = new THREE.Matrix4();

/** Patches a car's materials (new ones too: a livery or a late model load brings its own) and hooks its meshes */
function scan(root: THREE.Object3D, s: CarSurfaceState): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (SKIP_MESH.test(mesh.name)) {
      // the driver is never dirty: hooked clean where it shares a patched material with the car (uniforms lever),
      // so a draw of it between the body's sets that material's values as the old reset after each draw did
      if (leverOptIn("uniforms") && !s.hooked.has(mesh) && (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).some((m) => materialUniforms.has(m))) {
        s.hooked.add(mesh);
        hook(mesh, s, true);
      }
      return;
    }
    let any = false;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const kind = kindOf(mat);
      if (!kind) continue;
      if (!patched.has(mat) || !(mat.onBeforeCompile as { [PATCHED_FN]?: boolean })[PATCHED_FN]) patchMaterial(mat, kind);
      if (kind !== "glass") any = true;
    }
    if (any && !s.hooked.has(mesh)) {
      s.hooked.add(mesh);
      hook(mesh, s);
    }
  });
  // Its lowest point (the tyres' contact) in the root's frame, once the model is in
  const box = _box.makeEmpty();
  root.updateWorldMatrix(true, true);
  _inv.copy(root.matrixWorld).invert();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry || !mesh.visible) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox;
    if (b && !b.isEmpty()) box.union(_meshBox.copy(b).applyMatrix4(_rel.multiplyMatrices(_inv, mesh.matrixWorld)));
  });
  if (!box.isEmpty()) s.groundY = box.min.y;
}

/** What the car ran over this frame: the player's simulated tyre dirt, or an AI car's surfaces */
export interface CarSurfaceInput {
  /** The physics' tyre dirt per wheel, 0-1 (player telemetry `tireDirtyLevel`) */
  tyreDirt?: readonly number[];
  /** Surface code per wheel (field frame, tyre-slide-fx.ts SURFACE_CODE: grass 3 and gravel 4 dirty the car) */
  surfaces?: readonly number[];
  speedMs: number;
  /** The road's wetness under the car (0-1): wet grass and gravel throw mud, which sticks faster than dust */
  mud?: number;
}

/** `?carDirt=0-1` in the URL: every car held that dirty (screenshots and checks) */
const forcedDirt: number | null = (() => {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("carDirt");
  const v = raw === null ? NaN : Number(raw);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
})();

/** `?carWet=0-1` in the URL: every car held that wet (screenshots and checks) */
const forcedWet: number | null = (() => {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("carWet");
  const v = raw === null ? NaN : Number(raw);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
})();

/** Rain on the cars, 0-1 (the weather's rain intensity): washes the dirt off */
let rain = 0;

export function setCarSurfaceRain(intensity: number): void {
  rain = Number.isFinite(intensity) ? Math.min(1, Math.max(0, intensity)) : 0;
}

const _up = new THREE.Vector3();
const _p = new THREE.Vector3();

/**
 * Steps a car's dirt from what it ran over and sets its values for this frame's draws. Call each frame for every car
 * (`root`: its rig's root). Visual only: reads the telemetry, changes nothing in it.
 */
export function updateCarSurface(root: THREE.Object3D, input: CarSurfaceInput, dt: number, nowMs: number): void {
  const s = stateOf(root);
  if (nowMs >= s.nextScanMs) {
    s.nextScanMs = nowMs + RESCAN_MS;
    if (detailOn) scan(root, s);
  }
  const step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.25) : 0;
  let tyreDirt = 0;
  if (input.tyreDirt) {
    for (let i = 0; i < 4; i++) tyreDirt += Math.min(1, Math.max(0, input.tyreDirt[i] ?? 0));
    tyreDirt = Math.max(0, tyreDirt / 4 - TYRE_DIRT_ON_LINE) / (1 - TYRE_DIRT_ON_LINE);
  } else if (input.surfaces) {
    let off = 0;
    for (let i = 0; i < 4; i++) if (looseSurfaceCode(input.surfaces[i] ?? 0)) off++;
    const share = off / 4;
    const speedNow = Number.isFinite(input.speedMs) ? Math.max(0, input.speedMs) : 0;
    if (share > s.aiTyreDirt) s.aiTyreDirt += (share - s.aiTyreDirt) * (1 - Math.exp(-AI_TYRE_DIRT_RISE * step));
    else s.aiTyreDirt = Math.max(share, s.aiTyreDirt - AI_TYRE_DIRT_CLEAN_PER_M * speedNow * step);
    tyreDirt = s.aiTyreDirt;
  }
  const speed = Number.isFinite(input.speedMs) ? Math.max(0, input.speedMs) : 0;
  const mud = Number.isFinite(input.mud) ? Math.min(1, Math.max(0, input.mud ?? 0)) : 0;
  let dirt = s.grime.x + DIRT_GAIN * (1 + MUD_GAIN * mud) * tyreDirt * Math.min(2, speed / 30) * step;
  if (rain > 0) dirt *= Math.exp((-rain * step) / RAIN_WASH_S);
  // Not snapped to 0 below a threshold: a frame's gain is far smaller than any threshold worth having
  s.grime.x = forcedDirt ?? Math.min(1, Math.max(0, dirt));
  // Wet in the rain within seconds; dry over minutes once it stops, faster in the air at speed
  let wet = s.grime.z;
  if (rain > 0.02) wet += (1 - wet) * (1 - Math.exp((-rain * step) / WET_S));
  else wet = Math.max(0, wet - (step / DRY_S) * (1 + speed / WET_DRY_AIR_MS));
  s.grime.z = forcedWet ?? wet;
  s.grime.w = Math.min(1, speed / SPEED_SHEET_MS);
  s.dirty = s.grime.x > 1e-3 || s.grime.z > 1e-3;
  if (s.dirty) {
    _up.set(0, 1, 0).transformDirection(root.matrixWorld);
    _p.set(0, s.groundY ?? 0, 0).applyMatrix4(root.matrixWorld);
    s.plane.set(_up.x, _up.y, _up.z, -_up.dot(_p));
  }
}

/** Patches a car's materials for the dirt now (the frames' scan does it within a second otherwise) */
export function prepareCarSurfaceNow(root: THREE.Object3D): void {
  if (!detailOn) return;
  const s = stateOf(root);
  scan(root, s);
}

/** Cleans a car (a restarted run starts from a clean car) */
export function resetCarSurface(root: THREE.Object3D): void {
  const s = cars.get(root);
  if (!s) return;
  s.grime.set(0, 0, 0, 0);
  s.aiTyreDirt = 0;
  s.dirty = false;
}

/** A car's dirt and ground plane for this frame's draws (the instanced pool's), or null while it is clean */
export function carSurfaceValuesOf(root: THREE.Object3D): { grime: THREE.Vector4; plane: THREE.Vector4 } | null {
  const s = cars.get(root);
  return s && s.dirty && detailOn ? { grime: s.grime, plane: s.plane } : null;
}

/** A car's wetness now, 0-1 (tests, debugging) */
export function carWetnessOf(root: THREE.Object3D): number {
  return cars.get(root)?.grime.z ?? 0;
}

/** A car's dirt now, 0-1 (tests, debugging) */
export function carDirtOf(root: THREE.Object3D): number {
  return cars.get(root)?.grime.x ?? 0;
}

// --- Lobes three draws itself ---------------------------------------------------------------------------------------

const lobes = new Map<THREE.Material, (on: boolean) => void>();

/**
 * A finish lobe three compiles in only when its value is above 0 (anisotropy, sheen, iridescence): `apply(on)` sets it
 * on or to 0. Applied now for the current quality, and again whenever the quality switches.
 */
export function registerFinishLobe(mat: THREE.Material, apply: (on: boolean) => void): void {
  if (!lobes.has(mat)) mat.addEventListener("dispose", () => lobes.delete(mat));
  lobes.set(mat, apply);
  apply(detailOn);
  mat.needsUpdate = true;
}

/** `?carSurface=off` in the URL: today's car materials on every tier (A/B checks of their cost and look) */
const forcedOff = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("carSurface") === "off";
if (forcedOff) detailOn = false;

/** Low keeps today's car materials; Medium and up get the finishes and the dirt */
export function setCarSurfaceQuality(quality: CarSurfaceQuality): void {
  const on = quality !== "low" && !forcedOff;
  if (on === detailOn) return;
  detailOn = on;
  for (const m of patched) m.needsUpdate = true;
  for (const [m, apply] of lobes) {
    apply(on);
    m.needsUpdate = true;
  }
}

export function carSurfaceDetailOn(): boolean {
  return detailOn;
}
