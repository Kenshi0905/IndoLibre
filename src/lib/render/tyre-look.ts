import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { patchShader } from "./shader-patch";

/*
 * The tyres' wear and heat, as they look: read from the physics (the telemetry's tyre wear, temperature, graining,
 * blistering and dirt), never written back. Visual only.
 *
 * On the tread (the band of the tyre mesh at its full radius, in the mesh's own frame, so the marks roll with the
 * rubber):
 *  - wear and heat take the new tyre's sheen off: the tread goes matte as it wears and as it runs hot;
 *  - graining past its onset: short torn ridges across the tread, darker and rougher, in rows round the tyre;
 *  - blisters past their onset: round pits, dark at the centre with a lighter lip;
 *  - pickup after running off-line (the physics' dirt: grass, gravel and marbles): small specks of dirt and rubber.
 * The marks fade where a pixel covers more than a centimetre or so of tread (no shimmer at a distance); the matte stays.
 *
 * Each wheel's own state is set by the car it belongs to (the player's, from its telemetry); a tyre whose car gives
 * none (an AI car, drawn in the field's pool or as its own rig) takes the field's estimate (`setFieldTyreLook`).
 * `?tyrelook=off` leaves the tyres as they were.
 */

export interface TyreLook {
  /** 0 new .. 1 worn out */
  wear: number;
  /** 0 at or under its window .. 1 well over it */
  heat: number;
  /** Graining and blistering, 0..1 (the physics' levels) */
  grain: number;
  blister: number;
  /** Dirt and rubber picked up off-line, 0..1 */
  pickup: number;
}

export function tyreLookRequested(): boolean {
  return typeof window === "undefined" || new URLSearchParams(window.location.search).get("tyrelook") !== "off";
}

/** Wear (%) at which the tread looks fully worn */
const WORN_PCT = 70;
/** Tread temperature (°C) the matte begins at, and is full at */
const HOT_C: readonly [number, number] = [105, 135];

/** One wheel's uniforms: (wear, heat, grain, blister), pickup, and the mesh's fit (radius, half tread width) */
export interface TyreLookUniforms {
  uTyreLook: { value: THREE.Vector4 };
  uTyrePickup: { value: number };
  uTyreLookFit: { value: THREE.Vector2 };
}

export function createTyreLookUniforms(radiusM: number, halfWidthM: number): TyreLookUniforms {
  return {
    uTyreLook: { value: new THREE.Vector4() },
    uTyrePickup: { value: 0 },
    uTyreLookFit: { value: new THREE.Vector2(radiusM, halfWidthM) },
  };
}

export function writeTyreLook(u: TyreLookUniforms, look: TyreLook): void {
  u.uTyreLook.value.set(look.wear, look.heat, look.grain, look.blister);
  u.uTyrePickup.value = look.pickup;
}

/** The field's estimate for tyres whose car gives no state of its own */
const field: TyreLook = { wear: 0, heat: 0, grain: 0, blister: 0, pickup: 0 };

export function fieldTyreLook(): Readonly<TyreLook> {
  return field;
}

/** Uniforms that show the field's estimate (the pool's tyres, and every car's until it sets its own) */
const followers = new Set<TyreLookUniforms>();

export function followFieldTyreLook(u: TyreLookUniforms): void {
  followers.add(u);
  writeTyreLook(u, field);
}

export function unfollowFieldTyreLook(u: TyreLookUniforms): void {
  followers.delete(u);
}

/** The field's tyres look like this (the AI cars run stints like the player's: an estimate from them) */
export function setFieldTyreLook(look: TyreLook): void {
  Object.assign(field, look);
  for (const u of followers) writeTyreLook(u, field);
}

/** Telemetry wheel order is FL, FR, RL, RR; the rigs' corners are FR, FL, RR, RL */
const TELEMETRY_INDEX = [1, 0, 3, 2] as const;

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** `?tyrelookdemo=1`: a worn, hot, grained, blistered and dirty set on the player's car, for looking at the marks */
const demo = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tyrelookdemo") === "1";

/** Each corner's look (rig order) from the car's telemetry, written into `out` (four entries, reused) */
export function tyreLooksFromTelemetry(t: CarTelemetry, out: TyreLook[]): TyreLook[] {
  for (let i = 0; i < 4; i++) {
    if (demo) {
      out[i] = { wear: 0.9, heat: 0.8, grain: i < 2 ? 0.9 : 0.2, blister: i < 2 ? 0.1 : 0.8, pickup: 0.7 };
      continue;
    }
    const k = TELEMETRY_INDEX[i];
    const look = out[i] ?? (out[i] = { wear: 0, heat: 0, grain: 0, blister: 0, pickup: 0 });
    look.wear = clamp01((t.tireWearPct?.[k] ?? 0) / WORN_PCT);
    look.heat = clamp01(((t.tireTempsC?.[k] ?? 0) - HOT_C[0]) / (HOT_C[1] - HOT_C[0]));
    look.grain = clamp01(t.tireGrainLevel?.[k] ?? 0);
    look.blister = clamp01(t.tireBlisterLevel?.[k] ?? 0);
    look.pickup = clamp01(t.tireDirtyLevel?.[k] ?? 0);
  }
  return out;
}

/** The mean of four looks, with the pickup left out (it is the car's own trip off the road) */
export function meanTyreLook(looks: readonly TyreLook[], out: TyreLook): TyreLook {
  out.wear = out.heat = out.grain = out.blister = out.pickup = 0;
  const n = Math.max(1, looks.length);
  for (const l of looks) {
    out.wear += l.wear / n;
    out.heat += l.heat / n;
    out.grain += l.grain / n;
    out.blister += l.blister / n;
  }
  return out;
}

/** The marks' shapes; shared with the node twin (webgpu/car-tyres.ts) */
export const TYRE_LOOK = {
  /** Roughness the worn, hot tread goes to */
  matteRoughness: 0.96,
  /** ...and is this much lighter (dusty) */
  dusty: 0.18,
  /** Graining: ridges per metre round the tyre and across it, the share of the tread a full level covers */
  grainFreq: [70, 9] as const,
  grainCover: 0.55,
  grainDark: 0.3,
  /** Blisters: cells per metre, the share of cells with one at a full level, the pit's radius in the cell */
  blisterCells: 30,
  blisterShare: 0.5,
  blisterRadius: 0.32,
  blisterDark: 0.45,
  /** Pickup: specks per metre, the share at a full level, their colour (linear) */
  pickupCells: 220,
  pickupShare: 0.3,
  pickupRadius: 0.32,
  pickupColor: [0.05, 0.043, 0.035] as const,
  /** The marks fade out between these tread footprints per pixel (m) */
  fade: [0.006, 0.016] as const,
};

const f = (n: number) => n.toFixed(4);

const VERTEX: readonly [string, string][] = [
  ["#include <common>", "#include <common>\nvarying vec3 vTyreLookPos;"],
  ["#include <begin_vertex>", "#include <begin_vertex>\n\tvTyreLookPos = position;"],
];

const FRAGMENT_PARS = /* glsl */ `
uniform vec4 uTyreLook;
uniform float uTyrePickup;
uniform vec2 uTyreLookFit;
varying vec3 vTyreLookPos;
float tyreLookHash( vec2 p ) {
	p = fract( p * vec2( 123.34, 456.21 ) );
	p += dot( p, p + 45.32 );
	return fract( p.x * p.y );
}
float tyreLookNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 u = fract( p );
	u = u * u * ( 3.0 - 2.0 * u );
	return mix( mix( tyreLookHash( i ), tyreLookHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( tyreLookHash( i + vec2( 0.0, 1.0 ) ), tyreLookHash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
// The tread band (1 on it), the tread coordinates (m round the tyre, m across), the marks' fade with distance
void tyreLookFrame( out float tread, out vec2 tc, out float near ) {
	vec3 p = vTyreLookPos;
	float R = uTyreLookFit.x;
	float r = length( p.yz );
	tread = smoothstep( 0.86 * R, 0.92 * R, r ) * ( 1.0 - smoothstep( 0.86 * uTyreLookFit.y, 0.98 * uTyreLookFit.y, abs( p.x ) ) );
	tc = vec2( atan( p.z, p.y ) * R, p.x );
	vec3 fw = fwidth( p );
	near = 1.0 - smoothstep( ${f(TYRE_LOOK.fade[0])}, ${f(TYRE_LOOK.fade[1])}, max( fw.x, max( fw.y, fw.z ) ) );
}`;

const ROUGHNESS = /* glsl */ `
#include <roughnessmap_fragment>
if ( dot( uTyreLook, uTyreLook ) + uTyrePickup > 0.0 ) {
	float tlTread; vec2 tlTc; float tlNear;
	tyreLookFrame( tlTread, tlTc, tlNear );
	float tlMatte = clamp( 0.8 * uTyreLook.x + 0.5 * uTyreLook.y, 0.0, 1.0 ) * tlTread;
	roughnessFactor = mix( roughnessFactor, max( roughnessFactor, ${f(TYRE_LOOK.matteRoughness)} ), tlMatte );
}`;

// Before the alpha map: after the printed surfaces (the wrap, the sidewalls) have written their colour
const COLOUR = /* glsl */ `
if ( dot( uTyreLook, uTyreLook ) + uTyrePickup > 0.0 ) {
	float tlTread; vec2 tlTc; float tlNear;
	tyreLookFrame( tlTread, tlTc, tlNear );
	float tlK = tlTread * tlNear;
	// Graining: torn ridges across the tread, in rows round it
	float tlG = tyreLookNoise( tlTc * vec2( ${f(TYRE_LOOK.grainFreq[0])}, ${f(TYRE_LOOK.grainFreq[1])} ) );
	float tlGrain = smoothstep( 1.0 - ${f(TYRE_LOOK.grainCover)} * uTyreLook.z, 1.05 - ${f(TYRE_LOOK.grainCover)} * uTyreLook.z, tlG ) * step( 0.02, uTyreLook.z );
	// Blisters: a pit in some of the cells
	vec2 tlCell = tlTc * ${f(TYRE_LOOK.blisterCells)};
	vec2 tlId = floor( tlCell );
	float tlHas = step( tyreLookHash( tlId + 7.1 ), ${f(TYRE_LOOK.blisterShare)} * uTyreLook.w );
	vec2 tlAt = vec2( tyreLookHash( tlId + 1.3 ), tyreLookHash( tlId + 4.7 ) ) * 0.4 + 0.3;
	float tlD = length( fract( tlCell ) - tlAt ) / ${f(TYRE_LOOK.blisterRadius)};
	float tlPit = tlHas * ( 1.0 - smoothstep( 0.55, 1.0, tlD ) );
	float tlLip = tlHas * smoothstep( 0.7, 1.0, tlD ) * ( 1.0 - smoothstep( 1.0, 1.25, tlD ) );
	// Pickup: specks of dirt and rubber
	vec2 tlSc = tlTc * ${f(TYRE_LOOK.pickupCells)};
	vec2 tlSp = floor( tlSc );
	vec2 tlSAt = vec2( tyreLookHash( tlSp + 2.9 ), tyreLookHash( tlSp + 8.3 ) ) * 0.4 + 0.3;
	float tlSpeck = step( tyreLookHash( tlSp ), ${f(TYRE_LOOK.pickupShare)} * uTyrePickup )
		* ( 1.0 - smoothstep( ${f(TYRE_LOOK.pickupRadius * 0.6)}, ${f(TYRE_LOOK.pickupRadius)}, length( fract( tlSc ) - tlSAt ) ) );
	// A worn, hot tread is dusty (a lighter grey), the marks darker
	float tlMatte = clamp( 0.8 * uTyreLook.x + 0.5 * uTyreLook.y, 0.0, 1.0 ) * tlTread;
	diffuseColor.rgb *= ( 1.0 + ${f(TYRE_LOOK.dusty)} * tlMatte ) * ( 1.0 - tlK * ( ${f(TYRE_LOOK.grainDark)} * tlGrain + ${f(TYRE_LOOK.blisterDark)} * tlPit - 0.25 * tlLip ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( ${TYRE_LOOK.pickupColor.map(f).join(", ")} ), tlK * tlSpeck );
}
#include <alphamap_fragment>`;

/** Patches a tyre material's shader with the look (its own `uniforms`) */
export function patchTyreLook(shader: THREE.WebGLProgramParametersWithUniforms, uniforms: TyreLookUniforms): void {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = patchShader(shader.vertexShader, VERTEX, "tyre look vertex");
  shader.fragmentShader = patchShader(
    shader.fragmentShader,
    [
      ["#include <common>", `#include <common>\n${FRAGMENT_PARS}`],
      ["#include <roughnessmap_fragment>", ROUGHNESS],
      ["#include <alphamap_fragment>", COLOUR],
    ],
    "tyre look fragment"
  );
}
