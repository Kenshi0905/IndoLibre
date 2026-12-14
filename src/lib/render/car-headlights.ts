import * as THREE from "three";
import { makeWetLamp, type WetLamp } from "./wet-road-lamps";
import { anyCarById, type CarClassId, type CarId } from "@/lib/cars/car-registry";
import type { GraphicsQuality } from "@/lib/settings/player-settings";
import { SKY_COVER_SPECS, type SessionConditions } from "@/lib/sim/weather";
import { carFxSlotsOf, type CarFxFlares } from "./car-fx-slots";
import { markPerCarCopy } from "./car-pool-source";
import { lampIslandMask, type LampIsland, type LampIslandSource } from "./lamp-island-mask";
import { lensGlowMask } from "./lamp-lens-mask";
import { LOW_BEAM_GLSL } from "./headlight-profile";
import { leverOn } from "./shader-levers";
import type { CarExtFx, ExtEmissiveEntry, ExtLightEntry, RGB3 } from "./car-ext-fx-types";

export type HeadlightMode = "auto" | "on" | "off";
export type HeadlightSpotCount = 0 | 1 | 2;

/** A car's headlight beam in world space, for a lighting pass with no SpotLight for it (opponent-beams.ts) */
export interface HeadlightBeam {
  /** Where the beam starts (between the lamps) and its unit direction */
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  /** Intensity as a SpotLight's with decay 1 (cd-scaled), and its reach (m) */
  intensity: number;
  range: number;
  /** A dipped lamp's own beam (`lampBeam`): the air shows it flat, cut off just above its axis */
  lowBeam?: boolean;
}

/** A headlight spot light's values (three's SpotLight constructor's) */
export interface HeadlightSpotParams {
  color: THREE.ColorRepresentation;
  intensity: number;
  distance: number;
  angle: number;
  penumbra: number;
  decay: number;
}

export interface CarHeadlightsOptions {
  /**
   * Builds the merged spot light (spotCount 1) instead of a plain SpotLight: Ultra's shaped, shadowed beam
   * (webgpu/headlight-beam.ts). Its intensity is set every frame as a plain one's is
   */
  spotFactory?: (params: HeadlightSpotParams) => THREE.SpotLight;
  /**
   * Where the merged spot from `spotFactory` (and its target) lives instead of this set's group: an object that
   * follows the chassis outside the car, so the spot outlives the car (a car switch keeps the scene's lights as they
   * were) and every view of the scene has it. Left there, dark, by `dispose`
   */
  spotHost?: THREE.Object3D;
  /**
   * Every spot (and its target) lives in `spotHost`, not only the factory's: WebGL's plain spots, so the off-screen
   * views that leave the car out (the reflection probe, the mirrors) still count them, dark there
   * (offscreen-lights.ts), and draw with the main view's programs instead of a set with fewer lights. Taken away with
   * the set by `dispose`
   */
  hostAllSpots?: boolean;
  /**
   * Shapes each spot light made here as a low beam on a renderer whose shaders three's chunks don't reach (WebGPU:
   * the kit's TSL profile). WebGL's spots are shaped by the patched spot-light chunk (shapeSpotLightsAsLowBeams)
   */
  shapeSpot?: (spot: THREE.SpotLight) => void;
  /**
   * Number of SpotLights to allocate for forward road beams:
   * - `0`: flares + emissive lenses only (Low quality, daytime-only sessions, or `lightsOnly` opponent rigs)
   * - `1`: single merged centre SpotLight (Medium quality)
   * - `2`: twin left/right SpotLights (High quality; default when not `lightsOnly`)
   */
  spotCount?: HeadlightSpotCount;
  /** Shorthand for `spotCount: 0` (opponent rigs: front/rear flares + cloned emissive lenses, zero SpotLights) */
  lightsOnly?: boolean;
  /**
   * The flares are stand-ins drawn by the AI field's shared pool (`car-fx-pool.ts`) rather than a sprite each: for a
   * rig marked pooled (`car-fx-slots.ts`). Placed, scaled, shown and hidden exactly as the sprites would be.
   */
  pooledFlares?: boolean;
  /** Optional car extension FX payload to position lamps from explicit headlight/brake entries */
  extFx?: CarExtFx | null;
  /** Optional bodyGroup offset in chassisGroup space when `extFx` is passed via constructor options */
  extFxBodyOffset?: THREE.Vector3;
}

/** High beam (a flash) against the low beam: SpotLight intensity and reach, front flare size */
export const HIGH_BEAM_GAIN = 2.2;
export const HIGH_BEAM_REACH = 1.6;
export const HIGH_BEAM_FLARE = 2.4;
/**
 * Brightness of the front flare on high beam against the low beam's (an HDR colour): a flash has to read in full
 * daylight, where a plain white additive sprite vanishes against a sunlit car, and it blooms where there is bloom
 */
export const HIGH_BEAM_FLARE_GAIN = 7;
/** Running tail light and brake light glow of a lamp material (its own emissive map / a plain red one) */
const TAIL_GLOW = { own: 1.1, plain: 0.85 } as const;
const BRAKE_GLOW = { own: 4.2, plain: 3.6 } as const;
/** A rear lamp's light for its reflection in a wet road (as a point light's intensity): running, and braking */
const WET_TAIL_LAMP = 0.35;
const WET_BRAKE_LAMP = 1.3;
const _wetLampSum = new THREE.Vector3();
/** Lens glow of the headlight materials: low beam, high beam */
const LENS_GLOW_LOW = 4.5;
const LENS_GLOW_HIGH = 10;
/**
 * Lens glow with the lamps lit and no beam (`setLensesLit`), and of a lens with its own emissive map (the model's own
 * lit parts, often a thin DRL strip: dim at the low beam's glow behind a cover)
 */
const LENS_GLOW_LIT = 3;
const LENS_GLOW_OWN = 6;
/** Lens glow of a lamp lit through its named parts (`lensIslands`): the full-strength parts are its light guides */
const LENS_GLOW_PARTS = 8;
/**
 * A lamp cover drawn as dark tinted glass (black at 40-55 % opacity in the Sketchfab exports, meant for their
 * renderer's transmission) is cleared to this opacity: it hid the lit lamp behind it
 */
const LAMP_COVER_OPACITY = 0.12;

/** Sun elevation below which automatic headlights switch on (deg; covers dawn, dusk, night) */
export const AUTO_HEADLIGHT_SUN_DEG = 6;
/** Rain intensity above which automatic headlights switch on (0..1; covers light and heavy rain) */
export const AUTO_HEADLIGHT_RAIN = 0.25;
/** Physical SpotLight distance decay exponent: softer than 1.0 to offset grazing N·L collapse on flat asphalt */
export const HEADLIGHT_BEAM_DECAY = 0.8;
/** Virtual beam origin lift above the physical lens (m) so flat asphalt 30..130 m ahead receives useful N·L */
export const HEADLIGHT_SPOT_HEIGHT_LIFT_M = 0.52;
/** Merged single-SpotLight intensity multiplier (Low / Medium) vs one lamp of a twin High rig */
export const MERGED_SPOT_INTENSITY_MULT = 1.85;
/**
 * The spots' brightness against the profiles' intensity, now that the low beam's shape (headlight-profile.ts) takes
 * the light above the cut-off and most of the foreground away: the hot spot and the road 20-80 m on read brighter than
 * the old round cone's, the bonnet's patch dimmer
 */
export const LOW_BEAM_GAIN = 2.6;

/** three's spot term, as WebGL's lights_pars_begin chunk has it */
const SPOT_TERM = "float spotAttenuation = getSpotAttenuation( spotLight.coneCos, spotLight.penumbraCos, angleCos );";
const SPOT_INFO = "\tvoid getSpotLightInfo(";
const SPOT_BODY = "vec3 lVector = spotLight.position - geometryPosition;";
/** ...its cone test, and the spot loop's shading call in lights_fragment_begin (after the spot shadow's lookup) */
const SPOT_IF = "if ( spotAttenuation > 0.0 ) {";
const SPOT_DIRECT = "spotLightShadow.shadowRadius, vSpotLightCoord[ i ] ) : 1.0;\n\t\t#endif\n\t\tRE_Direct(";

/**
 * WebGL: three's spot-light term shaped as a low beam (headlight-profile.ts) instead of a round cone: a cut-off just
 * above the axis, the hot spot under it, the foreground falling away. The headlights are the scene's only spot lights
 * on WebGL. Patched into the shared chunk once, when this module loads, before any program is compiled: the text
 * never changes after, so no program is made again for it. The beam's up is the world's (its roll ignored)
 */
export function shapeSpotLightsAsLowBeams(): boolean {
  const chunk = THREE.ShaderChunk.lights_pars_begin;
  if (chunk.includes("lcLowBeam")) return true;
  if (!chunk.includes(SPOT_TERM) || !chunk.includes(SPOT_INFO)) {
    console.warn("[light] three's spot-light chunk has moved: headlights keep the round cone");
    return false;
  }
  const beam = /* glsl */ `${LOW_BEAM_GLSL}
	// the point's angles off the beam's axis, right and up (view space; tangents in degrees)
	float lcSpotBeam( const in vec3 toLight, const in vec3 axisBack ) {
		vec3 fwd = - axisBack;
		vec3 ray = - toLight;
		vec3 right = normalize( cross( fwd, viewMatrix[ 1 ].xyz ) );
		vec3 up = cross( right, fwd );
		float z = max( dot( ray, fwd ), 1e-3 );
		return lcLowBeam( dot( ray, right ) / z * 57.29578, dot( ray, up ) / z * 57.29578 );
	}
`;
  const beamTerm = "spotAttenuation *= lcSpotBeam( light.direction, spotLight.direction );";
  if (!leverOn("spot") || !chunk.includes(SPOT_IF)) {
    THREE.ShaderChunk.lights_pars_begin = chunk.replace(SPOT_INFO, `${beam}${SPOT_INFO}`).replace(SPOT_TERM, `${SPOT_TERM}\n\t\t${beamTerm}`);
    return true;
  }
  // Early-out immediately on a uniform-dark SpotLight (intensity 0: headlights off, F1 placeholder dark spots, or
  // off-screen probe/mirror views) before normalize/dot/cone/distance math, so keeping the SpotLight slot(s)
  // permanently allocated from load avoids mid-drive NUM_SPOT_LIGHTS shader recompiles (~10 s freeze) at ~0 GPU cost.
  const darkEarlyOut =
    "if ( dot( spotLight.color, spotLight.color ) <= 0.0 ) {\n\t\t\tlight.direction = vec3( 0.0, 1.0, 0.0 );\n\t\t\tlight.color = vec3( 0.0 );\n\t\t\tlight.visible = false;\n\t\t\treturn;\n\t\t}\n\t\t";
  let patched = chunk.replace(SPOT_INFO, `${beam}${SPOT_INFO}`);
  if (patched.includes(SPOT_BODY)) {
    patched = patched.replace(SPOT_BODY, `${darkEarlyOut}${SPOT_BODY}`);
  }
  // The beam's shape only where the light can land: inside the cone, inside its range (the range window is 0 from
  // there on) and with the lamp on. Elsewhere the light is black and invisible, and the lighting loop skips RE_Direct.
  THREE.ShaderChunk.lights_pars_begin = patched.replace(
    SPOT_IF,
    `if ( spotAttenuation > 0.0 && dot( spotLight.color, spotLight.color ) > 0.0 && ( spotLight.distance <= 0.0 || length( lVector ) < spotLight.distance ) ) {\n\t\t\t${beamTerm}`
  );
  if (THREE.ShaderChunk.lights_fragment_begin.includes(SPOT_DIRECT)) {
    THREE.ShaderChunk.lights_fragment_begin = THREE.ShaderChunk.lights_fragment_begin.replace(SPOT_DIRECT, SPOT_DIRECT.replace("RE_Direct(", "if ( directLight.visible ) RE_Direct("));
  }
  return true;
}
shapeSpotLightsAsLowBeams();

export interface LampPlacement {
  /** Lateral offset from the car centreline (+X = left, m) */
  x: number;
  /** Height above the chassis floor (m) */
  y: number;
  /** Longitudinal position (+Z = forward, -Z = rear, m) */
  z: number;
  /** Visual lens flare diameter override (m) */
  size?: number;
}

export interface HeadlightProfile {
  /**
   * False for a car with no headlights (an F1 car: only its rear rain light). It then has no beams, no front flares
   * and no flash, and lights nothing ahead; its rear light still runs at night and in rain
   */
  frontLamps?: boolean;
  /** Lateral half-spacing of the left and right beams from the car centreline (m) */
  halfWidthM: number;
  /** Lamp height above the chassis floor (m) */
  heightM: number;
  /** Longitudinal lamp position (+Z = forward, m) */
  frontZM: number;
  /** Rear tail-light longitudinal position (-Z = rear, m) */
  rearZM: number;
  /** Rear tail-light lateral half-spacing (0 = single centre rain/tail lamp) */
  rearHalfWidthM: number;
  /** Rear tail-light height (m) */
  rearHeightM: number;
  /** Beam and lens colour (hex) */
  color: number;
  /** SpotLight peak intensity per lamp (cd-scaled with decay = 1.4; set under the earlier tone mapper, kept under GT7) */
  intensity: number;
  /** Maximum illumination distance (m) */
  distanceM: number;
  /** Cone half-angle (rad) */
  angleRad: number;
  /** Soft edge fraction (0..1) */
  penumbra: number;
  /** Outward toe of each lamp's aim point at 48 m ahead (m) */
  aimSpreadM: number;
  /** Visual front lens flare diameter (m) */
  flareSizeM: number;
  /** Visual rear tail-light flare diameter when running (m; scaled up under braking) */
  rearFlareSizeM?: number;
  /** Optional explicit rear lamp placements (e.g. quad Skyline tails, twin proto pods, LMDh endplates) */
  rearLamps?: readonly LampPlacement[];
  /** True when lamp coordinates are measured from the car's GLB (skip coarse bounding-box Z clamping) */
  measured?: boolean;
  /**
   * The parts of the headlight that glow when it is lit, for a model whose lamp texture does not say: its UV islands
   * by a point inside each, and how strongly each glows (lamp-island-mask.ts). Light guides (the DRL) at full, the
   * reflectors and projector lenses dimmer; the housing stays dark. Without it the lamp glows where its own emissive
   * map says, or where its colour texture is near white
   */
  lensIslands?: readonly LampIsland[];
  /**
   * Materials that are the headlight's lens though no name rule finds them (by the GLB's name or an AC port's original
   * KN5 name): a lens glass over a reflector, a projector behind a dark glass. They glow through their near-white texels
   * (lamp-lens-mask.ts), whole when untextured, and a thin glass is made solid while it glows
   */
  lensMaterials?: readonly string[];
}

/** Helper to build symmetric left/right rear lamp pairs */
const rearPairs = (pairs: readonly (readonly [number, number, number, number?])[]): LampPlacement[] =>
  pairs.flatMap(([x, y, z, size]) =>
    x > 0.01
      ? [
          { x, y, z, size },
          { x: -x, y, z, size },
        ]
      : [{ x: 0, y, z, size }],
  );

/** A closed prototype's lamps, the Hypercars' and the other prototypes' */
const PROTOTYPE_LAMPS: HeadlightProfile = {
  halfWidthM: 0.64,
  heightM: 0.42,
  frontZM: 2.25,
  rearZM: -2.10,
  rearHalfWidthM: 0.64,
  rearHeightM: 0.62,
  color: 0xf4f9ff,
  intensity: 370,
  distanceM: 280,
  angleRad: 0.60,
  penumbra: 0.60,
  aimSpreadM: 3.8,
  flareSizeM: 0.32,
  rearFlareSizeM: 0.20,
};

const CLASS_PROFILES: Readonly<Record<CarClassId, HeadlightProfile>> = {
  // F1 cars carry no headlights, only the rear rain light (the front values only place nothing)
  f1: {
    frontLamps: false,
    halfWidthM: 0.16,
    heightM: 0.6,
    frontZM: 2.25,
    rearZM: -2.31,
    rearHalfWidthM: 0,
    rearHeightM: 0.31,
    color: 0xf4f8ff,
    intensity: 175,
    distanceM: 175,
    angleRad: 0.54,
    penumbra: 0.62,
    aimSpreadM: 2.8,
    flareSizeM: 0.20,
    rearFlareSizeM: 0.18,
  },
  gt3: {
    halfWidthM: 0.72,
    heightM: 0.52,
    frontZM: 2.08,
    rearZM: -2.18,
    rearHalfWidthM: 0.60,
    rearHeightM: 0.72,
    color: 0xf8fbff,
    intensity: 340,
    distanceM: 260,
    angleRad: 0.58,
    penumbra: 0.62,
    aimSpreadM: 3.6,
    flareSizeM: 0.32,
    rearFlareSizeM: 0.22,
  },
  // The Hypercars were prototypes until their class was split off; both keep the one profile
  hypercar: PROTOTYPE_LAMPS,
  proto: PROTOTYPE_LAMPS,
  // A pickup-bodied stock car: halogen lamps in a road car's grille, a long tail [est; each car's own lamps override]
  stock: {
    halfWidthM: 0.66,
    heightM: 0.62,
    frontZM: 2.22,
    rearZM: -2.30,
    rearHalfWidthM: 0.70,
    rearHeightM: 0.80,
    color: 0xfff4dc,
    intensity: 300,
    distanceM: 240,
    angleRad: 0.58,
    penumbra: 0.64,
    aimSpreadM: 3.4,
    flareSizeM: 0.30,
    rearFlareSizeM: 0.22,
  },
  classic: {
    halfWidthM: 0.58,
    heightM: 0.54,
    frontZM: 1.98,
    rearZM: -1.96,
    rearHalfWidthM: 0.54,
    rearHeightM: 0.58,
    color: 0xffe4b0,
    intensity: 280,
    distanceM: 225,
    angleRad: 0.58,
    penumbra: 0.64,
    aimSpreadM: 3.2,
    flareSizeM: 0.28,
    rearFlareSizeM: 0.20,
  },
  road: {
    halfWidthM: 0.54,
    heightM: 0.62,
    frontZM: 1.70,
    rearZM: -2.28,
    rearHalfWidthM: 0.60,
    rearHeightM: 0.74,
    color: 0xfff0d4,
    intensity: 270,
    distanceM: 220,
    angleRad: 0.58,
    penumbra: 0.66,
    aimSpreadM: 3.0,
    flareSizeM: 0.28,
    rearFlareSizeM: 0.22,
  },
  // A Formula Student car has no headlights, only the rain light its rules ask for, low on the rear [est]
  fs: {
    frontLamps: false,
    halfWidthM: 0.14,
    heightM: 0.45,
    frontZM: 1.45,
    rearZM: -1.40,
    rearHalfWidthM: 0,
    rearHeightM: 0.35,
    color: 0xf4f8ff,
    intensity: 175,
    distanceM: 175,
    angleRad: 0.54,
    penumbra: 0.62,
    aimSpreadM: 2.8,
    flareSizeM: 0.14,
    rearFlareSizeM: 0.14,
  },
};

/**
 * Per-car lamp coordinates measured in chassisGroup space (with each car's bodyOffset applied) directly from the
 * GLBs' headlight/taillight meshes so flares sit on the actual lenses rather than behind rear wings or ahead of noses.
 */
const CAR_PROFILE_OVERRIDES: Partial<Record<CarId, Partial<HeadlightProfile>>> = {
  // A sprint kart has no lamps; the one rear light an F1 car runs in the rain sits low on its rear bumper [est]
  ka100: {
    frontLamps: false,
    halfWidthM: 0.16,
    heightM: 0.4,
    frontZM: 0.85,
    rearZM: -0.88,
    rearHalfWidthM: 0,
    rearHeightM: 0.3,
    flareSizeM: 0.12,
    rearFlareSizeM: 0.12,
  },
  // The CAT04's one rain light (GEO_BrakeLight, 9 cm wide), on the centreline under its rear impact structure
  cat04: {
    rearZM: -0.91,
    rearHalfWidthM: 0,
    rearHeightM: 0.23,
    rearFlareSizeM: 0.12,
    measured: true,
  },
  // No front lamps (an F1 car, see the class); the front values sit on the nose top of the Qvist body all the same
  lc26: {
    halfWidthM: 0.16,
    heightM: 0.6,
    frontZM: 2.25,
    rearHalfWidthM: 0,
    rearHeightM: 0.31,
    rearZM: -2.31,
    flareSizeM: 0.20,
    rearFlareSizeM: 0.18,
    measured: true,
  },
  lc25: {
    halfWidthM: 0.16,
    heightM: 0.58,
    frontZM: 2.38,
    rearHalfWidthM: 0,
    rearHeightM: 0.30,
    rearZM: -2.42,
    flareSizeM: 0.20,
    rearFlareSizeM: 0.18,
    measured: true,
  },
  // The Ferrari F2007's rain light, on the crash structure; the other teams' sit within 10 cm of it
  "f1-2007": {
    rearHalfWidthM: 0,
    rearHeightM: 0.42,
    rearZM: -1.92,
    flareSizeM: 0.2,
    rearFlareSizeM: 0.18,
    measured: true,
  },
  "amg-gt3": {
    halfWidthM: 0.74,
    heightM: 0.50,
    frontZM: 1.98,
    rearHalfWidthM: 0.58,
    rearHeightM: 0.695,
    rearZM: -2.18,
    flareSizeM: 0.30,
    rearFlareSizeM: 0.19,
    rearLamps: rearPairs([
      [0.52, 0.695, -2.20, 0.19],
      [0.66, 0.695, -2.14, 0.18],
    ]),
    measured: true,
    // The "eyebrow" light guide over the lamp (its daytime light) and its lip; the three LED reflectors under it and
    // the three small pods below them, dimmer, and the lower lamp's six reflectors faintest
    lensIslands: [
      [0.9481, 0.2062],
      [0.0447, 0.9094],
      [0.2159, 0.8186],
      [0.1321, 0.1097],
      [0.2519, 0.9122, 0.8],
      [0.617, 0.8189, 0.8],
      [0.7857, 0.7456, 0.45],
      [0.97, 0.9092, 0.45],
      [0.2095, 0.6918, 0.45],
      [0.6757, 0.0183, 0.35],
      [0.9616, 0.5852, 0.15],
      [0.965, 0.1071, 0.15],
      [0.3569, 0.9124, 0.15],
      [0.4858, 0.9115, 0.15],
    ],
  },
  "bmw-m4-gt3": {
    halfWidthM: 0.70,
    heightM: 0.50,
    frontZM: 2.18,
    rearHalfWidthM: 0.59,
    rearHeightM: 0.77,
    rearZM: -2.35,
    flareSizeM: 0.30,
    rearFlareSizeM: 0.19,
    rearLamps: rearPairs([
      [0.48, 0.77, -2.36, 0.18],
      [0.66, 0.76, -2.32, 0.19],
    ]),
    measured: true,
    // Its emissive map lights only the tail lamps: the two L-shaped light guides a side (the daytime light), the LED
    // column beside each, and the hexagonal projector lenses, dimmer
    lensIslands: [
      [0.0804, 0.7266],
      [0.0417, 0.0986, 0.8],
      [0.4176, 0.3503, 0.35],
    ],
  },
  "mtr-496r": {
    halfWidthM: 0.58,
    heightM: 0.52,
    frontZM: 2.12,
    rearHalfWidthM: 0.56,
    rearHeightM: 0.65,
    rearZM: -2.04,
    flareSizeM: 0.30,
    rearFlareSizeM: 0.18,
    rearLamps: rearPairs([
      [0.561, 0.65, -2.04, 0.18],
      [0.73, 0.65, -1.94, 0.18],
    ]),
    measured: true,
  },
  // LC-GT3: the slit headlights at the nose's corners (the middle of each one's two LED bars); at the back the tail
  // ring's ends and top, and the rain light on the centre line under it (measured from the body
  // scripts/cars/build_lc_gt3_v2.py builds)
  "lc-gt3": {
    halfWidthM: 0.77,
    heightM: 0.52,
    frontZM: 1.96,
    rearHalfWidthM: 0.8,
    rearHeightM: 0.56,
    rearZM: -1.91,
    flareSizeM: 0.16,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.8, 0.56, -1.91, 0.14],
      [0.45, 0.75, -1.93, 0.12],
      [0, 0.44, -1.94, 0.1],
    ]),
    measured: true,
  },
  // From zonda-c12r.glb: the headlamps (lights.ini LIGHT_0) and the two stacked tail lamps a side (BRAKE_0, BRAKE_1)
  "zonda-c12r": {
    halfWidthM: 0.72,
    heightM: 0.46,
    frontZM: 1.97,
    rearHalfWidthM: 0.69,
    rearHeightM: 0.45,
    rearZM: -2.2,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.687, 0.486, -2.19, 0.14],
      [0.687, 0.411, -2.21, 0.14],
    ]),
    measured: true,
  },
  // From ligier-jsp4.glb: the headlamps (lights.ini LIGHT_1), the tall brake lamps (BRAKE_0) and the tail-light bars
  // inboard of them (LIGHT_0)
  "ligier-jsp4": {
    halfWidthM: 0.73,
    heightM: 0.48,
    frontZM: 1.7,
    rearHalfWidthM: 0.74,
    rearHeightM: 0.37,
    rearZM: -2.26,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.741, 0.37, -2.26, 0.14],
      [0.57, 0.358, -2.18, 0.1],
    ]),
    measured: true,
  },
  // From audi-r8-hit.glb: the main beams (lights.ini LIGHT_2, the low-beam strips LIGHT_1 run 11 cm inboard of them),
  // the tail-light bars, which are also the brake lamps (LIGHT_0, BRAKE_0), and the rain light on the centre line
  // (LIGHT_3)
  "audi-r8-hit": {
    halfWidthM: 0.78,
    heightM: 0.53,
    frontZM: 1.71,
    rearHalfWidthM: 0.6,
    rearHeightM: 0.68,
    rearZM: -1.99,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.6, 0.677, -1.99, 0.14],
      [0, 0.568, -2.19, 0.08],
    ]),
    measured: true,
  },
  // From oreca-07.glb: the twin projectors each side (lights.ini LIGHT_0), the brake lamps up the wing's endplates and
  // low beside the diffuser (BRAKE_0), and the tail-light strips outboard of the diffuser (LIGHT_1)
  "oreca-07": {
    halfWidthM: 0.69,
    heightM: 0.49,
    frontZM: 2.0,
    rearHalfWidthM: 0.89,
    rearHeightM: 0.78,
    rearZM: -2.24,
    flareSizeM: 0.22,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.89, 0.775, -2.24, 0.14],
      [0.77, 0.15, -2.24, 0.1],
      [0.65, 0.14, -2.23, 0.06],
    ]),
    measured: true,
  },
  // From vanwall-680.glb: the headlamps' main beams (lights.ini LIGHT_0, its light strip 0.2 m above them), the tail-light
  // strips down the rear bodywork (LIGHT_1), and the lamps on the rear wing's endplates, brake lamps with the rain light
  // above them (BRAKE_0, LIGHT_10)
  "vanwall-680": {
    halfWidthM: 0.78,
    heightM: 0.3,
    frontZM: 2.15,
    rearHalfWidthM: 0.78,
    rearHeightM: 0.5,
    rearZM: -2.14,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.78, 0.5, -2.14, 0.14],
      [0.956, 0.93, -2.155, 0.1],
    ]),
    measured: true,
  },
  // From aston-vantage-gte.glb: the outer headlamps (lights.ini LIGHT_0, the inner pair LIGHT_1 runs 12 cm inboard of
  // them, the endurance lamps LIGHT_2 low in the grille), the tail lamps, which are also the brake lamps (BRAKE_0 and
  // BRAKE_1, lit dim while running), and the rain light on the centre line under the diffuser (LIGHT_3)
  "aston-vantage-gte": {
    halfWidthM: 0.73,
    heightM: 0.56,
    frontZM: 1.96,
    rearHalfWidthM: 0.59,
    rearHeightM: 0.77,
    rearZM: -1.99,
    flareSizeM: 0.24,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.59, 0.771, -1.99, 0.14],
      [0, 0.463, -2.23, 0.07],
    ]),
    measured: true,
  },
  // From ferrari-488-gte.glb: the main beams (lights.ini LIGHT_1, outboard of the projectors LIGHT_3), the tail lights
  // (BRAKE_0) and the rain light on the centre line (LIGHT_2)
  "ferrari-488-gte": {
    halfWidthM: 0.7,
    heightM: 0.56,
    frontZM: 2.14,
    rearHalfWidthM: 0.78,
    rearHeightM: 0.78,
    rearZM: -1.8,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.78, 0.777, -1.8, 0.14],
      [0, 0.556, -1.98, 0.08],
    ]),
    measured: true,
  },
  // From nissan-gtr-gt1.glb: the outer headlamps (lights.ini LIGHT_0; the inner pair, LIGHT_1, sit 8 cm inboard of them)
  // and the tail-light clusters, which are also the brake lamps (LIGHT_2, BRAKE_0)
  "nissan-gtr-gt1": {
    halfWidthM: 0.69,
    heightM: 0.59,
    frontZM: 1.75,
    rearHalfWidthM: 0.55,
    rearHeightM: 0.75,
    rearZM: -1.99,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.14,
    measured: true,
  },
  "lc-lmdh": {
    halfWidthM: 0.65,
    heightM: 0.365,
    frontZM: 2.61,
    rearHalfWidthM: 0.958,
    rearHeightM: 0.95,
    rearZM: -2.37,
    flareSizeM: 0.30,
    rearFlareSizeM: 0.16,
    rearLamps: rearPairs([
      [0.958, 0.95, -2.37, 0.15],
      [0.78, 0.40, -2.27, 0.17],
    ]),
    measured: true,
  },
  liana: {
    halfWidthM: 0.56,
    heightM: 0.66,
    frontZM: 1.54,
    rearHalfWidthM: 0.66,
    rearHeightM: 0.80,
    rearZM: -2.35,
    flareSizeM: 0.28,
    rearFlareSizeM: 0.22,
    measured: true,
  },
  "nissan-r33-jgtc": {
    halfWidthM: 0.35,
    heightM: 0.50,
    frontZM: 2.45,
    rearHalfWidthM: 0.525,
    rearHeightM: 0.68,
    rearZM: -2.09,
    flareSizeM: 0.24,
    rearFlareSizeM: 0.17,
    rearLamps: rearPairs([
      [0.44, 0.68, -2.09, 0.17],
      [0.61, 0.68, -2.07, 0.17],
    ]),
    measured: true,
    // The GT500 car's one small projector a side, in the duct where the road car's headlamp was, behind a dark glass
    lensMaterials: ["lights_smooth_CH1_FFA96AFF"],
  },
  "nissan-r32-jtcc": {
    halfWidthM: 0.48,
    heightM: 0.56,
    frontZM: 1.95,
    rearHalfWidthM: 0.545,
    rearHeightM: 0.70,
    rearZM: -2.43,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.17,
    rearLamps: rearPairs([
      [0.46, 0.70, -2.43, 0.17],
      [0.63, 0.70, -2.42, 0.17],
    ]),
    measured: true,
  },
  "bmw-m1-procar": {
    halfWidthM: 0.57,
    heightM: 0.40,
    frontZM: 2.30,
    rearHalfWidthM: 0.58,
    rearHeightM: 0.66,
    rearZM: -1.99,
    flareSizeM: 0.24,
    rearFlareSizeM: 0.22,
    measured: true,
  },
  "vw-scirocco-gtx": {
    halfWidthM: 0.47,
    heightM: 0.58,
    frontZM: 1.74,
    rearHalfWidthM: 0.54,
    rearHeightM: 0.70,
    rearZM: -2.21,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.22,
    measured: true,
  },
  "chaparral-2d": {
    halfWidthM: 0.58,
    heightM: 0.50,
    frontZM: 1.84,
    rearHalfWidthM: 0.52,
    rearHeightM: 0.50,
    rearZM: -1.88,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.461, 0.498, -1.88, 0.14],
      [0.585, 0.498, -1.88, 0.14],
    ]),
    measured: true,
    // The twin headlamps in each of the nose's openings
    lensMaterials: ["EXT_Headlight_Bulbs"],
  },
  "chaparral-2d-67": {
    halfWidthM: 0.58,
    heightM: 0.50,
    frontZM: 1.99,
    rearHalfWidthM: 0.55,
    rearHeightM: 0.43,
    rearZM: -1.73,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.547, 0.498, -1.73, 0.14],
      [0.547, 0.364, -1.73, 0.14],
    ]),
    measured: true,
    lensMaterials: ["EXT_Headlight_Bulbs"],
  },
  "bmw-m6-gt3": {
    halfWidthM: 0.64,
    heightM: 0.53,
    frontZM: 2.15,
    rearHalfWidthM: 0.68,
    rearHeightM: 0.72,
    rearZM: -2.31,
    flareSizeM: 0.26,
    rearFlareSizeM: 0.18,
    measured: true,
  },
  // From porsche-911-rsr.glb: the headlamps on the front wings (lights.ini LIGHT_5, the flashing main beam, in the
  // housings of LIGHT_2 and LIGHT_3), the tail-light strips (LIGHT_0), the brake lamps behind them (BRAKE_0) and the
  // rain light on the centre line (LIGHT_1)
  "porsche-911-rsr": {
    halfWidthM: 0.7,
    heightM: 0.63,
    frontZM: 1.63,
    rearHalfWidthM: 0.63,
    rearHeightM: 0.68,
    rearZM: -1.95,
    flareSizeM: 0.24,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.629, 0.679, -1.951, 0.14],
      [0.594, 0.66, -2.048, 0.12],
      [0, 0.747, -2.182, 0.08],
    ]),
    measured: true,
  },
  "porsche-934-rsr": {
    halfWidthM: 0.63,
    heightM: 0.63,
    frontZM: 2.03,
    rearHalfWidthM: 0.54,
    rearHeightM: 0.46,
    rearZM: -1.84,
    flareSizeM: 0.28,
    rearFlareSizeM: 0.16,
    rearLamps: rearPairs([
      [0.48, 0.46, -1.84, 0.16],
      [0.59, 0.46, -1.83, 0.16],
    ]),
    measured: true,
    // The round headlamps' fluted glass (one atlas with the indicators' and tail lamps' lenses) over the chrome bowl
    lensMaterials: ["LIGHTS_GLASS_FRONT"],
  },
  // Its brake and tail lamps measured from the GLB; its headlamps are painted on the livery, so the front keeps the
  // Stock Car class's placement
  "copa-montana": {
    rearHalfWidthM: 0.64,
    rearHeightM: 0.71,
    rearZM: -2.19,
    rearFlareSizeM: 0.14,
    rearLamps: rearPairs([
      [0.64, 0.71, -2.18, 0.14],
      [0.64, 0.52, -2.19, 0.12],
    ]),
  },
};

/** Headlight beam and visual placement profile for any car in the registry */
export function headlightProfileFor(carId: CarId): HeadlightProfile {
  const cls = anyCarById(carId)?.classId ?? "gt3";
  const base = CLASS_PROFILES[cls] ?? CLASS_PROFILES.gt3;
  const override = CAR_PROFILE_OVERRIDES[carId];
  return override ? { ...base, ...override } : base;
}

/** Whether a car has headlights at all (an F1 car has only its rear rain light) */
export const carHasHeadlights = (carId: CarId): boolean => headlightProfileFor(carId).frontLamps !== false;

/** Whether headlights should illuminate under the current mode and sky/weather state */
export function shouldHeadlightsBeOn(mode: HeadlightMode, sunElevationDeg: number, rainIntensity: number): boolean {
  if (mode === "on") return true;
  if (mode === "off") return false;
  return sunElevationDeg < AUTO_HEADLIGHT_SUN_DEG || rainIntensity > AUTO_HEADLIGHT_RAIN;
}

export interface HeadlightStates {
  /** Whether the player's car headlights are illuminated (honours manual on/off override) */
  player: boolean;
  /** Whether AI / online opponent headlights are illuminated (always automatic so the player's toggle never darkens them) */
  opponents: boolean;
}

/**
 * Resolves both player and opponent headlight states for a rendered frame.
 * Opponents always follow automatic sky/rain lighting so a manual player toggle never darkens AI / online cars at
 * night or switches them on in clear daylight.
 */
export function resolveHeadlightStates(
  mode: HeadlightMode,
  sunElevationDeg: number,
  rainIntensity: number,
): HeadlightStates {
  const opponents = shouldHeadlightsBeOn("auto", sunElevationDeg, rainIntensity);
  return {
    player: mode === "auto" ? opponents : mode === "on",
    opponents,
  };
}

/** Whether a session's conditions can ever become dark or rainy enough to need real road-beam SpotLights */
export function canSessionGetDark(conditions: SessionConditions): boolean {
  if (conditions.timeScale > 0) return true;
  if (conditions.timeOfDay === "night" || conditions.timeOfDay === "dusk" || conditions.timeOfDay === "dawn") return true;
  return canSessionRain(conditions);
}

/** Whether a session's conditions can bring rain (or a wet road drying) */
export function canSessionRain(conditions: SessionConditions): boolean {
  if (
    conditions.weather === "light_rain" ||
    conditions.weather === "heavy_rain" ||
    conditions.weather === "dynamic" ||
    conditions.weather === "drying"
  ) {
    return true;
  }
  return conditions.weatherNodes?.some((n) => (SKY_COVER_SPECS[n.sky]?.rain ?? 0) > 0) ?? false;
}

/**
 * SpotLight budget for the player's car headlights: always allocated from session load by graphics tier (1 merged
 * centre SpotLight on Low and Medium, 2 twin SpotLights on High/Ultra) and kept dark (`intensity = 0`) when off.
 * `getSpotLightInfo` early-outs immediately on uniform-black SpotLights so dark slots cost ~0 GPU time while ensuring
 * toggling headlights on/off or entering daytime tunnels never changes `NUM_SPOT_LIGHTS` or triggers a multi-second
 * shader recompile freeze.
 * Phones and tablets (`touch`) still skip them in a session that never gets dark, the manual switch included (flares
 * and lenses only): a dark spot costs every lit pixel there, and their GPUs run hot already.
 */
export function headlightSpotCountFor(
  conditions: SessionConditions,
  quality: GraphicsQuality,
  _manualOn = false,
  touch = false
): HeadlightSpotCount {
  if (touch && !canSessionGetDark(conditions)) return 0;
  return quality === "high" || quality === "ultra" ? 2 : 1;
}

let sharedFlareTexture: THREE.CanvasTexture | null = null;

/** Soft radial glow texture shared across headlight and tail-light sprites (created lazily in browser) */
export function getFlareTexture(): THREE.CanvasTexture | null {
  if (sharedFlareTexture) return sharedFlareTexture;
  if (typeof document === "undefined") return null;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, "rgba(255, 255, 255, 1)");
  grad.addColorStop(0.28, "rgba(255, 255, 255, 0.75)");
  grad.addColorStop(0.6, "rgba(255, 255, 255, 0.18)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  sharedFlareTexture = tex;
  return tex;
}

/** The beam's cone against the profile's, and its soft edge: broad usable core with smooth outer falloff */
export const BEAM_ANGLE = 0.95;
export const BEAM_PENUMBRA = 0.72;
/** Where the low beam's middle meets the road, and the high beam's aim (m ahead of the lamps) */
export const LOW_BEAM_AIM_M = 90;
export const LOW_BEAM_AIM_Y_M = 0.18;
export const HIGH_BEAM_AIM_M = 150;

const HEADLIGHT_MAT_RE = /(?:head_?light|front_?light|lamp_?front|hl_glass|light_?front|farol|scheinwerfer)/i;
const TAILLIGHT_MAT_RE = /(?:tail_?light|rear_?light|brake_?light|stop_?light|lamp_?rear)/i;
/** Generic light materials on ported/GT3 GLBs (e.g. `light_004`, `BMWMAT_Lights1`, `MI_..._Lights`) — gated by Z end */
const GENERIC_LIGHT_MAT_RE = /(?:^|_)lights?(?:_?\d+)?$|interactive_lights/i;
const EXCLUDED_FRONT_LIGHT_RE = /(?:tail|brake|reverse|indicator|dash|wheel|steer|interior|clearled|glass|caliper|disc|drum|reflector)/i;
const EXCLUDED_REAR_LIGHT_RE = /(?:head_?light|front_?light|reverse|indicator|amber|dash|wheel|steer|interior|clearled|glass|caliper|disc|drum|reflector)/i;

/** A lamp cover's name, and the glass that is never one (windows) */
const LAMP_COVER_NAME_RE = /(?:head|tail|front|rear)?_?(?:light|lamp)s?_?(?:glass|lens|cover)|lens/i;
const LAMP_COVER_NOT_RE = /wind|screen|door|side_?glass|window|visor|mirror/i;

const _flarePos = new THREE.Vector3();
const _carFwd = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _toCam = new THREE.Vector3();
const _box = new THREE.Box3();
const _invRoot = new THREE.Matrix4();
const _relMat = new THREE.Matrix4();
const _extColor = new THREE.Color();

function rgb3ToHex(rgb: RGB3 | undefined): number | null {
  if (!rgb) return null;
  const r = Math.max(0, rgb[0]);
  const g = Math.max(0, rgb[1]);
  const b = Math.max(0, rgb[2]);
  const peak = Math.max(r, g, b);
  if (peak <= 1e-5) return null;
  const scale = peak > 1 ? 1 / peak : 1;
  return _extColor.setRGB(r * scale, g * scale, b * scale).getHex();
}

function expandExtLightPlacements(
  entries: readonly ExtLightEntry[],
  bodyOffset: THREE.Vector3 | undefined,
  defaultSize: number,
): LampPlacement[] {
  const ox = bodyOffset?.x ?? 0;
  const oy = bodyOffset?.y ?? 0;
  const oz = bodyOffset?.z ?? 0;
  const out: LampPlacement[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const [px, py, pz] = e.position;
    const size = e.flareSizeM && e.flareSizeM > 0 ? e.flareSizeM : defaultSize;
    if (e.mirrorX && Math.abs(px) > 1e-3) {
      const ax = Math.abs(px);
      out.push({ x: ax + ox, y: py + oy, z: pz + oz, size });
      out.push({ x: -ax + ox, y: py + oy, z: pz + oz, size });
    } else {
      out.push({ x: px + ox, y: py + oy, z: pz + oz, size });
    }
  }
  return out;
}

function meshMatchesExtEmissive(
  mesh: THREE.Mesh,
  root: THREE.Object3D,
  mats: readonly THREE.Material[],
  entries: readonly ExtEmissiveEntry[],
): boolean {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.nodes.length > 0) {
      for (let p: THREE.Object3D | null = mesh; p && p !== root; p = p.parent) {
        if (!p.name) continue;
        const pn = p.name.toLowerCase();
        for (let k = 0; k < e.nodes.length; k++) {
          if (e.nodes[k].toLowerCase() === pn) return true;
        }
      }
    }
    if (e.materials.length > 0) {
      for (let mIdx = 0; mIdx < mats.length; mIdx++) {
        const mn = (mats[mIdx]?.name ?? "").toLowerCase();
        if (!mn) continue;
        for (let k = 0; k < e.materials.length; k++) {
          if (e.materials[k].toLowerCase() === mn) return true;
        }
      }
    }
  }
  return false;
}

interface BoostedMaterial {
  mat: THREE.MeshStandardMaterial;
  baseEmissive: THREE.Color;
  baseIntensity: number;
  hasOwnEmissiveMap: boolean;
  /** Glows through the car's named lamp parts (`lensIslands`), dark when off */
  islandMask?: boolean;
  /** A named lens (`lensMaterials`), glowing at a lamp's own emissive map's strength */
  namedLens?: boolean;
  /** A named lens glass (`lensMaterials`): its opacity, and its opacity lit */
  baseOpacity?: number;
  litOpacity?: number;
}

interface ReplacedMaterialSlot {
  mesh: THREE.Mesh;
  index: number | null;
  original: THREE.MeshStandardMaterial;
  clone: THREE.MeshStandardMaterial;
}

/**
 * Forward-facing car headlights (0, 1 or 2 SpotLights + directional lens flares + rear tail/brake-light glow +
 * cloned emissive headlight and taillight lenses) mounted directly to a car's chassisGroup so beams follow body
 * pitch, roll and bumps. No shadow maps are allocated, keeping frame cost low.
 */
/** Each attached set by its group (prepareHeadlightMaterialsUnder) */
const attachedHeadlights = new WeakMap<THREE.Object3D, CarHeadlights>();

/**
 * The lamps' own material copies of every headlight set under `root`, made now: a parked rig the loading compiles
 * swapped its lenses to them only once raced (its first switch on or off), and each copy compiled then
 */
export function prepareHeadlightMaterialsUnder(root: THREE.Object3D): void {
  root.traverse((o) => attachedHeadlights.get(o)?.prepareMaterials());
}

export class CarHeadlights {
  readonly group = new THREE.Group();
  readonly spotCount: HeadlightSpotCount;
  /** The merged spot came from `spotFactory` (Ultra's shaped beam) */
  readonly shaped: boolean = false;
  private readonly spots: THREE.SpotLight[] = [];
  /** The spot's own host outside the group (options.spotHost), or null */
  private spotHost: THREE.Object3D | null = null;
  /** Every spot is in the host (options.hostAllSpots): `dispose` takes them away */
  private readonly hostsAll: boolean;
  private readonly spotIntensity: number;
  private readonly frontFlares: THREE.Object3D[] = [];
  private readonly frontFlareBaseSizes: number[] = [];
  private readonly rearFlares: THREE.Object3D[] = [];
  /** The flares as the shared pool reads them, when it draws them (it reads these same arrays, so re-placed flares follow) */
  private readonly pooled: CarFxFlares | null;
  private readonly rearFlareBaseSizes: number[] = [];
  private readonly frontMat: THREE.SpriteMaterial;
  private readonly rearMat: THREE.SpriteMaterial;
  private readonly profile: HeadlightProfile;
  private readonly frontBoosted: BoostedMaterial[] = [];
  private readonly rearBoosted: BoostedMaterial[] = [];
  private readonly frontCloneByOriginal = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>();
  private readonly rearCloneByOriginal = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>();
  private readonly replacedSlots: ReplacedMaterialSlot[] = [];
  private extFx: CarExtFx | null = null;
  private extFxFrontFromLights = false;
  private extFxRearFromLights = false;
  private scannedRoot: THREE.Object3D | null = null;
  private scannedChildren: THREE.Object3D[] = [];
  private enabled = false;
  private flashing = false;
  /** The car has headlights (not an F1 car) */
  private readonly hasFront: boolean;
  /** 0 dark, 1 low beam, 2 high beam (a flash): what the front lamps last showed */
  private frontLevel: 0 | 1 | 2 = 0;
  /** What the lenses last showed: the beam's level, or 3 for the lamps lit with no beam (`setLensesLit`) */
  private lensLevel: 0 | 1 | 2 | 3 = 0;
  /** The lamps lit with no beam (the showroom), and whether the rear lenses last glowed */
  private lensesLit = false;
  private rearGlow = false;
  /** Where each SpotLight aims on low beam and on high beam (chassis space) */
  private readonly lowAims: THREE.Vector3[] = [];
  private readonly highAims: THREE.Vector3[] = [];
  private braking = false;
  private rearActive = false;

  constructor(carId: CarId, options?: CarHeadlightsOptions) {
    this.group.name = "CarHeadlights";
    this.profile = { ...headlightProfileFor(carId) };
    const p = this.profile;
    this.hasFront = p.frontLamps !== false;
    this.spotCount = options?.lightsOnly || !this.hasFront ? 0 : (options?.spotCount ?? 2);
    const hostAll = options?.hostAllSpots ? (options.spotHost ?? null) : null;
    this.hostsAll = hostAll !== null;

    if (this.spotCount === 2) {
      this.spotIntensity = p.intensity * LOW_BEAM_GAIN;
      const makeSpot = (side: 1 | -1): THREE.SpotLight => {
        // Decay 0.80 + raised virtual beam origin avoids grazing-angle Lambertian collapse on flat asphalt past 30 m
        // so corners, kerbs and braking markers stay readable to 100..140 m while near-nose stays balanced after tone mapping.
        const spot = new THREE.SpotLight(
          p.color,
          0,
          p.distanceM,
          p.angleRad * BEAM_ANGLE,
          Math.max(p.penumbra, BEAM_PENUMBRA),
          HEADLIGHT_BEAM_DECAY
        );
        spot.castShadow = false;
        spot.position.set(side * p.halfWidthM, p.heightM + HEADLIGHT_SPOT_HEIGHT_LIFT_M, p.frontZM);
        // Low beam: aimed far down the road, gently outward for corner apexes, so the road is evenly lit 10..120 m ahead.
        // High beam: level, reaching 160+ m ahead.
        this.lowAims.push(new THREE.Vector3(side * (p.halfWidthM + p.aimSpreadM), LOW_BEAM_AIM_Y_M, p.frontZM + LOW_BEAM_AIM_M));
        this.highAims.push(new THREE.Vector3(side * (p.halfWidthM + 0.6 * p.aimSpreadM), p.heightM + 0.75, p.frontZM + HIGH_BEAM_AIM_M));
        spot.target.position.copy(this.lowAims[this.lowAims.length - 1]);
        options?.shapeSpot?.(spot);
        (hostAll ?? this.group).add(spot, spot.target);
        return spot;
      };
      this.spots.push(makeSpot(1), makeSpot(-1));
    } else if (this.spotCount === 1) {
      // Low / Medium quality: single merged centre SpotLight matching twin-lamp road illumination
      this.spotIntensity = p.intensity * MERGED_SPOT_INTENSITY_MULT * LOW_BEAM_GAIN;
      const params: HeadlightSpotParams = {
        color: p.color,
        intensity: 0,
        distance: p.distanceM,
        angle: Math.min(Math.PI * 0.46, p.angleRad * 1.18 * BEAM_ANGLE),
        penumbra: Math.max(p.penumbra, BEAM_PENUMBRA),
        decay: HEADLIGHT_BEAM_DECAY,
      };
      this.shaped = Boolean(options?.spotFactory);
      const spot = options?.spotFactory
        ? options.spotFactory(params)
        : new THREE.SpotLight(params.color, params.intensity, params.distance, params.angle, params.penumbra, params.decay);
      if (!this.shaped) {
        spot.castShadow = false;
        options?.shapeSpot?.(spot);
      }
      spot.position.set(0, p.heightM + HEADLIGHT_SPOT_HEIGHT_LIFT_M, p.frontZM);
      this.lowAims.push(new THREE.Vector3(0, LOW_BEAM_AIM_Y_M, p.frontZM + LOW_BEAM_AIM_M));
      this.highAims.push(new THREE.Vector3(0, p.heightM + 0.75, p.frontZM + HIGH_BEAM_AIM_M));
      spot.target.position.copy(this.lowAims[0]);
      this.spotHost = this.shaped || hostAll ? (options?.spotHost ?? null) : null;
      (this.spotHost ?? this.group).add(spot, spot.target);
      this.spots.push(spot);
    } else {
      this.spotIntensity = 0;
    }

    const tex = getFlareTexture();
    this.frontMat = new THREE.SpriteMaterial({
      color: p.color,
      map: tex,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    this.rearMat = new THREE.SpriteMaterial({
      color: 0xff1e12,
      map: tex,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });

    const pooledFlares = options?.pooledFlares === true;
    const flareOf = (mat: THREE.SpriteMaterial): THREE.Object3D => (pooledFlares ? new THREE.Object3D() : new THREE.Sprite(mat));
    const frontZ = p.measured ? p.frontZM : p.frontZM + 0.04;
    for (const side of this.hasFront ? ([1, -1] as const) : []) {
      const flare = flareOf(this.frontMat);
      flare.position.set(side * p.halfWidthM, p.heightM, frontZ);
      flare.scale.setScalar(p.flareSizeM);
      flare.visible = false;
      this.frontFlares.push(flare);
      this.frontFlareBaseSizes.push(p.flareSizeM);
      this.group.add(flare);
    }

    const defaultRearSize = p.rearFlareSizeM ?? (p.rearHalfWidthM > 0.01 ? 0.22 : 0.18);
    const rearLamps: readonly LampPlacement[] =
      p.rearLamps ??
      (p.rearHalfWidthM > 0.01
        ? [
            { x: p.rearHalfWidthM, y: p.rearHeightM, z: p.rearZM, size: defaultRearSize },
            { x: -p.rearHalfWidthM, y: p.rearHeightM, z: p.rearZM, size: defaultRearSize },
          ]
        : [{ x: 0, y: p.rearHeightM, z: p.rearZM, size: defaultRearSize }]);
    for (const lamp of rearLamps) {
      const size = lamp.size ?? defaultRearSize;
      const rear = flareOf(this.rearMat);
      rear.position.set(lamp.x, lamp.y, lamp.z);
      rear.scale.setScalar(size);
      rear.visible = false;
      this.rearFlares.push(rear);
      this.rearFlareBaseSizes.push(size);
      this.group.add(rear);
    }
    this.pooled = pooledFlares
      ? { front: this.frontFlares, rear: this.rearFlares, frontMat: this.frontMat, rearMat: this.rearMat }
      : null;

    if (options?.extFx) {
      this.applyExtFx(options.extFx, options.extFxBodyOffset);
    }
  }

  /**
   * Applies declarative car extension lighting metadata (`extFx.lights` / `extFx.emissives`) to reposition
   * front SpotLights & flares and rear brake/tail flares to the ported GLB's actual lamp placements.
   * When `extFx` is null or has no headlight/brake entries, existing profile placements remain untouched.
   */
  applyExtFx(extFx: CarExtFx | null, bodyOffset?: THREE.Vector3): void {
    this.extFx = extFx;
    this.extFxFrontFromLights = false;
    this.extFxRearFromLights = false;
    if (!extFx) return;

    const lights = extFx.lights;
    if (lights && lights.length > 0) {
      const frontEntries: ExtLightEntry[] = [];
      const rearEntries: ExtLightEntry[] = [];
      for (let i = 0; i < lights.length; i++) {
        const l = lights[i];
        if (l.kind === "headlight") frontEntries.push(l);
        else if (l.kind === "brake") rearEntries.push(l);
      }

      if (this.hasFront && frontEntries.length > 0) {
        const placements = expandExtLightPlacements(frontEntries, bodyOffset, this.profile.flareSizeM);
        const primary = frontEntries[0];
        this.applyFrontPlacements(placements, {
          colorHex: rgb3ToHex(primary.color),
          rangeM: primary.rangeM,
          spotDeg: primary.spotDeg,
          spotSharpness: primary.spotSharpness,
        });
        this.extFxFrontFromLights = true;
      }

      if (rearEntries.length > 0) {
        const defaultRearSize = this.profile.rearFlareSizeM ?? (this.profile.rearHalfWidthM > 0.01 ? 0.22 : 0.18);
        const placements = expandExtLightPlacements(rearEntries, bodyOffset, defaultRearSize);
        this.applyRearPlacements(placements, rgb3ToHex(rearEntries[0].color));
        this.extFxRearFromLights = true;
      }
    }

    // If emissive roles are present and not already positioned by explicit extFx.lights, trigger a rescan
    // so front/rear lamps can align to the actual emissive meshes in the attached chassisGroup.
    if (
      extFx.emissives &&
      extFx.emissives.some((e) => e.role === "front" || e.role === "rear" || e.role === "brake")
    ) {
      this.scannedChildren = [];
      if (this.scannedRoot) this.scanMaterials();
    }
  }

  private applyFrontPlacements(
    lamps: readonly LampPlacement[],
    opts?: { colorHex?: number | null; rangeM?: number; spotDeg?: number; spotSharpness?: number },
  ): void {
    if (!this.hasFront || lamps.length === 0) return;
    const p = this.profile;

    let sumY = 0;
    let sumZ = 0;
    let sumAbsX = 0;
    let countAbsX = 0;
    let leftLamp: LampPlacement | null = null;
    let rightLamp: LampPlacement | null = null;

    for (let i = 0; i < lamps.length; i++) {
      const l = lamps[i];
      sumY += l.y;
      sumZ += l.z;
      if (Math.abs(l.x) > 0.05) {
        sumAbsX += Math.abs(l.x);
        countAbsX++;
      }
      if (l.x > 0.01 && (!leftLamp || l.x > leftLamp.x)) leftLamp = l;
      if (l.x < -0.01 && (!rightLamp || l.x < rightLamp.x)) rightLamp = l;
    }

    p.heightM = sumY / lamps.length;
    p.frontZM = sumZ / lamps.length;
    if (countAbsX > 0) p.halfWidthM = sumAbsX / countAbsX;
    if (opts?.colorHex != null) p.color = opts.colorHex;
    if (opts?.rangeM && opts.rangeM > 0) {
      p.distanceM = THREE.MathUtils.clamp(opts.rangeM, 40, 500);
    }
    if (opts?.spotDeg && opts.spotDeg > 5) {
      p.angleRad = THREE.MathUtils.clamp(THREE.MathUtils.degToRad(opts.spotDeg * 0.5), 0.2, Math.PI * 0.45);
    }
    if (opts?.spotSharpness !== undefined) {
      p.penumbra = THREE.MathUtils.clamp(1 - opts.spotSharpness, 0.3, 0.85);
    }
    if (lamps[0].size && lamps[0].size > 0) p.flareSizeM = lamps[0].size;
    p.measured = true;

    const high = this.frontLevel === 2;
    if (this.spots.length === 2) {
      const lx = leftLamp ? leftLamp.x : p.halfWidthM;
      const ly = leftLamp ? leftLamp.y : p.heightM;
      const lz = leftLamp ? leftLamp.z : p.frontZM;
      const rx = rightLamp ? rightLamp.x : -p.halfWidthM;
      const ry = rightLamp ? rightLamp.y : p.heightM;
      const rz = rightLamp ? rightLamp.z : p.frontZM;

      const coords: readonly [number, number, number, 1 | -1][] = [
        [lx, ly, lz, 1],
        [rx, ry, rz, -1],
      ];
      for (let i = 0; i < 2; i++) {
        const [x, y, z, side] = coords[i];
        const spot = this.spots[i];
        spot.color.setHex(p.color);
        spot.distance = p.distanceM * (high ? HIGH_BEAM_REACH : 1);
        spot.angle = p.angleRad * BEAM_ANGLE;
        spot.penumbra = Math.max(p.penumbra, BEAM_PENUMBRA);
        spot.position.set(x, y + HEADLIGHT_SPOT_HEIGHT_LIFT_M, z);
        this.lowAims[i].set(x + side * p.aimSpreadM, LOW_BEAM_AIM_Y_M, z + LOW_BEAM_AIM_M);
        this.highAims[i].set(x + side * 0.6 * p.aimSpreadM, y + 0.75, z + HIGH_BEAM_AIM_M);
        spot.target.position.copy(high ? this.highAims[i] : this.lowAims[i]);
      }
    } else if (this.spots.length === 1) {
      const spot = this.spots[0];
      spot.color.setHex(p.color);
      spot.distance = p.distanceM * (high ? HIGH_BEAM_REACH : 1);
      spot.angle = Math.min(Math.PI * 0.46, p.angleRad * 1.18 * BEAM_ANGLE);
      spot.penumbra = Math.max(p.penumbra, BEAM_PENUMBRA);
      spot.position.set(0, p.heightM + HEADLIGHT_SPOT_HEIGHT_LIFT_M, p.frontZM);
      this.lowAims[0].set(0, LOW_BEAM_AIM_Y_M, p.frontZM + LOW_BEAM_AIM_M);
      this.highAims[0].set(0, p.heightM + 0.75, p.frontZM + HIGH_BEAM_AIM_M);
      spot.target.position.copy(high ? this.highAims[0] : this.lowAims[0]);
    }

    this.frontMat.color.setHex(p.color).multiplyScalar(high ? HIGH_BEAM_FLARE_GAIN : 1);

    for (let i = 0; i < this.frontFlares.length; i++) {
      this.group.remove(this.frontFlares[i]);
    }
    this.frontFlares.length = 0;
    this.frontFlareBaseSizes.length = 0;

    const scaleMult = high ? HIGH_BEAM_FLARE : 1;
    for (let i = 0; i < lamps.length; i++) {
      const lamp = lamps[i];
      const size = lamp.size && lamp.size > 0 ? lamp.size : p.flareSizeM;
      const flare = this.pooled ? new THREE.Object3D() : new THREE.Sprite(this.frontMat);
      flare.position.set(lamp.x, lamp.y, lamp.z);
      flare.scale.setScalar(size * scaleMult);
      flare.visible = this.frontLevel > 0;
      this.frontFlares.push(flare);
      this.frontFlareBaseSizes.push(size);
      this.group.add(flare);
    }
  }

  private applyRearPlacements(lamps: readonly LampPlacement[], colorHex?: number | null): void {
    if (lamps.length === 0) return;
    const p = this.profile;

    let sumY = 0;
    let sumZ = 0;
    let sumAbsX = 0;
    let countAbsX = 0;
    for (let i = 0; i < lamps.length; i++) {
      sumY += lamps[i].y;
      sumZ += lamps[i].z;
      if (Math.abs(lamps[i].x) > 0.05) {
        sumAbsX += Math.abs(lamps[i].x);
        countAbsX++;
      }
    }
    p.rearHeightM = sumY / lamps.length;
    p.rearZM = sumZ / lamps.length;
    p.rearHalfWidthM = countAbsX > 0 ? sumAbsX / countAbsX : 0;
    p.measured = true;

    if (colorHex != null) {
      this.rearMat.color.setHex(colorHex);
    }

    for (let i = 0; i < this.rearFlares.length; i++) {
      this.group.remove(this.rearFlares[i]);
    }
    this.rearFlares.length = 0;
    this.rearFlareBaseSizes.length = 0;

    const defaultRearSize = p.rearFlareSizeM ?? (p.rearHalfWidthM > 0.01 ? 0.22 : 0.18);
    const scaleMult = this.braking ? 1.32 : 1.0;
    for (let i = 0; i < lamps.length; i++) {
      const lamp = lamps[i];
      const size = lamp.size && lamp.size > 0 ? lamp.size : defaultRearSize;
      const rear = this.pooled ? new THREE.Object3D() : new THREE.Sprite(this.rearMat);
      rear.position.set(lamp.x, lamp.y, lamp.z);
      rear.scale.setScalar(size * scaleMult);
      rear.visible = this.rearActive;
      this.rearFlares.push(rear);
      this.rearFlareBaseSizes.push(size);
      this.group.add(rear);
    }
  }

  /** The spot lights (none without beams) */
  get spotLights(): readonly THREE.SpotLight[] {
    return this.spots;
  }

  /** Attach to a car's chassisGroup */
  attach(chassisGroup: THREE.Group): void {
    attachedHeadlights.set(this.group, this);
    chassisGroup.add(this.group);
    if (this.pooled) {
      const slots = carFxSlotsOf(chassisGroup);
      if (slots) slots.flares = this.pooled;
    }
    this.scannedRoot = chassisGroup;
    this.scannedChildren = [];
  }

  /** Makes the lamps' own material copies now (they are made by the first switch on or off otherwise) */
  prepareMaterials(): void {
    this.scanMaterials();
  }

  /**
   * Lazily discovers GLB headlight/taillight materials (and body bounds for unmeasured fallback profiles) whenever
   * the chassisGroup's child list changes (including when an async loader replaces its placeholder with the real
   * `bodyGroup` keeping child count equal).
   * Each matched material is cloned separately for front vs rear meshes so shared template materials (other cars,
   * ghosts, previews, and front/rear lamps sharing a generic `light_*` material) are never mutated.
   */
  private scanMaterials(): void {
    const root = this.scannedRoot;
    if (!root) return;
    const kids = root.children;
    if (kids.length === this.scannedChildren.length && kids.every((c, i) => c === this.scannedChildren[i])) return;
    this.scannedChildren = kids.slice();

    root.updateMatrixWorld(true);
    _invRoot.copy(root.matrixWorld).invert();

    const frontBandMinY = this.profile.heightM - 0.16;
    const frontBandMaxY = this.profile.heightM + 0.16;
    const rearBandMinY = this.profile.rearHeightM - 0.16;
    const rearBandMaxY = this.profile.rearHeightM + 0.16;
    let bodyMaxZ = -Infinity;
    let bodyMinZ = Infinity;

    const extEmissives = this.extFx?.emissives;
    const extFrontEmissives =
      !this.extFxFrontFromLights && this.hasFront && extEmissives
        ? extEmissives.filter((e) => e.role === "front")
        : null;
    const extRearEmissives =
      !this.extFxRearFromLights && extEmissives
        ? extEmissives.filter((e) => e.role === "brake" || e.role === "rear")
        : null;
    const derivedFrontLamps: LampPlacement[] = [];
    const derivedRearLamps: LampPlacement[] = [];
    // The lamp meshes' boxes, and the tinted glass that may cover them (cleared below)
    const lampBoxes: THREE.Box3[] = [];
    const covers: { mat: THREE.MeshStandardMaterial; box: THREE.Box3; name: string }[] = [];

    const lensNames = this.profile.lensMaterials?.map((n) => n.toLowerCase()) ?? null;
    const isNamedLens = (m: THREE.MeshStandardMaterial, obj: THREE.Object3D): boolean => {
      if (!lensNames) return false;
      const kn5 = (m.userData.kn5 as unknown[] | undefined) ?? [];
      return [m.name, obj.name, ...kn5].some((n) => typeof n === "string" && lensNames.includes(n.toLowerCase()));
    };
    const acquireClone = (
      m: THREE.MeshStandardMaterial,
      side: "front" | "rear",
      namedLens = false,
    ): THREE.MeshStandardMaterial => {
      const map = side === "front" ? this.frontCloneByOriginal : this.rearCloneByOriginal;
      let clone = map.get(m);
      if (!clone) {
        clone = m.clone();
        markPerCarCopy(clone, m, "emissive");
        const hasOwnEmissiveMap = Boolean(m.emissiveMap);
        // Which lamp it is and its colour lit (applyFrontBoost / applyRearBoost): the AI cars' far level lights its
        // lenses from these (car-far-lod.ts)
        const lit = hasOwnEmissiveMap ? 0xffffff : side === "front" ? this.profile.color : 0xff1e12;
        clone.userData = { ...m.userData, __headlightClone: true, __lampSide: side, __lampLit: lit };
        // A mask from the colour texture once at clone time when the material has no emissiveMap and starts dark (no
        // per-frame shader rebuilds). A headlight's: only its bright, near-white texels (lamp-lens-mask.ts); the whole
        // texture lit the housing too, one flat white shape. A tail lamp keeps the whole texture (its lens is the red)
        if (!hasOwnEmissiveMap && clone.map && (m.emissiveIntensity === 0 || namedLens)) {
          clone.emissiveMap = (side === "front" ? lensGlowMask(clone.map) : null) ?? clone.map;
        }
        map.set(m, clone);
        const list = side === "front" ? this.frontBoosted : this.rearBoosted;
        // A thin lens glass glows too faintly (its light is drawn at its opacity): solid while lit
        const thinGlass = namedLens && clone.transparent && clone.opacity < 0.6;
        list.push({
          mat: clone,
          baseEmissive: m.emissive.clone(),
          baseIntensity: m.emissiveIntensity,
          hasOwnEmissiveMap,
          ...(namedLens ? { namedLens } : {}),
          ...(thinGlass ? { baseOpacity: clone.opacity, litOpacity: 0.9 } : {}),
        });
      }
      return clone;
    };
    const slotsBefore = this.replacedSlots.length;

    for (const child of kids) {
      if (child === this.group) continue;
      child.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        // Never treat interior steering-wheel meshes (e.g. LC-LMDH `light_004` LCD) as exterior headlights
        for (let p: THREE.Object3D | null = obj; p && p !== root; p = p.parent) {
          if (p.name === "STEER" || p.name === "STEER_BASE") return;
        }
        const geo = obj.geometry;
        let hasBox = false;
        if (geo) {
          if (!geo.boundingBox) geo.computeBoundingBox();
          if (geo.boundingBox) {
            // Compose relative to chassisGroup BEFORE transforming the AABB so world-space yaw never inflates Z bounds.
            _relMat.multiplyMatrices(_invRoot, obj.matrixWorld);
            _box.copy(geo.boundingBox).applyMatrix4(_relMat);
            hasBox = Number.isFinite(_box.min.z) && Number.isFinite(_box.max.z);
            if (hasBox && _box.max.z - _box.min.z < 8) {
              if (_box.max.y >= frontBandMinY && _box.min.y <= frontBandMaxY && _box.max.z > bodyMaxZ) {
                bodyMaxZ = _box.max.z;
              }
              if (_box.max.y >= rearBandMinY && _box.min.y <= rearBandMaxY && _box.min.z < bodyMinZ) {
                bodyMinZ = _box.min.z;
              }
            }
          }
        }

        const isStrictlyFront = hasBox && _box.min.z > 0.5;
        const isStrictlyRear = hasBox && _box.max.z < -0.5;

        const isArr = Array.isArray(obj.material);
        const mats = isArr ? obj.material : [obj.material];

        // When extFx provides role-tagged front/rear/brake emissives without explicit extFx.lights coordinates,
        // derive lamp flare & beam placements directly from the matching meshes' chassis-space bounding boxes.
        if (hasBox) {
          if (extFrontEmissives && extFrontEmissives.length > 0 && meshMatchesExtEmissive(obj, root, mats, extFrontEmissives)) {
            const cy = (_box.min.y + _box.max.y) * 0.5;
            const cz = _box.max.z;
            if (_box.min.x < -0.15 && _box.max.x > 0.15 && _box.max.x - _box.min.x > 0.45) {
              const hx = Math.max(Math.abs(_box.min.x), Math.abs(_box.max.x)) * 0.85;
              derivedFrontLamps.push({ x: hx, y: cy, z: cz }, { x: -hx, y: cy, z: cz });
            } else {
              derivedFrontLamps.push({ x: (_box.min.x + _box.max.x) * 0.5, y: cy, z: cz });
            }
          }
          if (extRearEmissives && extRearEmissives.length > 0 && meshMatchesExtEmissive(obj, root, mats, extRearEmissives)) {
            const cy = (_box.min.y + _box.max.y) * 0.5;
            const cz = _box.min.z;
            if (_box.min.x < -0.15 && _box.max.x > 0.15 && _box.max.x - _box.min.x > 0.45) {
              const hx = Math.max(Math.abs(_box.min.x), Math.abs(_box.max.x)) * 0.85;
              derivedRearLamps.push({ x: hx, y: cy, z: cz }, { x: -hx, y: cy, z: cz });
            } else {
              derivedRearLamps.push({ x: (_box.min.x + _box.max.x) * 0.5, y: cy, z: cz });
            }
          }
        }

        let nextArr: THREE.Material[] | null = null;
        let lampMesh = false;
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (!(m instanceof THREE.MeshStandardMaterial) || m.userData.__headlightClone || m.userData.__extLightsClone) {
            continue;
          }

          const namedLens = !isStrictlyRear && isNamedLens(m, obj);
          const explicitFront = namedLens || (!isStrictlyRear && (HEADLIGHT_MAT_RE.test(m.name) || HEADLIGHT_MAT_RE.test(obj.name)));
          const genericFront =
            !explicitFront &&
            isStrictlyFront &&
            !EXCLUDED_FRONT_LIGHT_RE.test(m.name) &&
            !EXCLUDED_FRONT_LIGHT_RE.test(obj.name) &&
            (GENERIC_LIGHT_MAT_RE.test(m.name) || GENERIC_LIGHT_MAT_RE.test(obj.name));

          const explicitRear =
            !explicitFront &&
            !genericFront &&
            isStrictlyRear &&
            !EXCLUDED_REAR_LIGHT_RE.test(m.name) &&
            !EXCLUDED_REAR_LIGHT_RE.test(obj.name) &&
            (TAILLIGHT_MAT_RE.test(m.name) || TAILLIGHT_MAT_RE.test(obj.name));
          const genericRear =
            !explicitFront &&
            !genericFront &&
            !explicitRear &&
            isStrictlyRear &&
            !EXCLUDED_REAR_LIGHT_RE.test(m.name) &&
            !EXCLUDED_REAR_LIGHT_RE.test(obj.name) &&
            (GENERIC_LIGHT_MAT_RE.test(m.name) || GENERIC_LIGHT_MAT_RE.test(obj.name));

          const side: "front" | "rear" | null =
            explicitFront || genericFront ? "front" : explicitRear || genericRear ? "rear" : null;
          if (!side) {
            if (hasBox && m.transparent && m.opacity > LAMP_COVER_OPACITY && !m.userData.__lampCoverCleared) {
              covers.push({ mat: m, box: _box.clone(), name: `${obj.name} ${m.name}` });
            }
            continue;
          }
          lampMesh = true;

          const clone = acquireClone(m, side, namedLens && side === "front");
          if (isArr) {
            const arr = nextArr ?? (nextArr = mats.slice());
            arr[i] = clone;
            this.replacedSlots.push({ mesh: obj, index: i, original: m, clone });
          } else {
            obj.material = clone;
            this.replacedSlots.push({ mesh: obj, index: null, original: m, clone });
          }
        }
        if (nextArr) obj.material = nextArr;
        if (lampMesh && hasBox) lampBoxes.push(_box.clone());
      });
    }

    // The car's named lamp parts glow, and nothing else of the headlight (each front lamp material once)
    const islands = this.profile.lensIslands;
    if (islands && islands.length > 0) {
      const sourcesByClone = new Map<THREE.MeshStandardMaterial, LampIslandSource[]>();
      for (let i = slotsBefore; i < this.replacedSlots.length; i++) {
        const slot = this.replacedSlots[i];
        if (slot.clone.userData.__lampSide !== "front" || slot.clone.userData.__lampIslands) continue;
        const list = sourcesByClone.get(slot.clone) ?? [];
        list.push({ geometry: slot.mesh.geometry, materialIndex: slot.index });
        sourcesByClone.set(slot.clone, list);
      }
      for (const [clone, sources] of sourcesByClone) {
        clone.userData.__lampIslands = true;
        const mask = lampIslandMask(sources, islands, clone.map ?? clone.emissiveMap);
        if (!mask) continue;
        clone.emissiveMap = mask;
        clone.emissive.setHex(0x000000);
        clone.emissiveIntensity = 0;
        clone.userData.__lampLit = this.profile.color;
        const b = this.frontBoosted.find((e) => e.mat === clone);
        if (b) {
          b.islandMask = true;
          b.baseEmissive.setHex(0x000000);
          b.baseIntensity = 0;
        }
      }
    }

    // Dark tinted glass over a lamp (a cover of the lamps alone: short, or named for them; never a window) is cleared
    for (const c of covers) {
      if (!lampBoxes.some((b) => b.intersectsBox(c.box))) continue;
      if (LAMP_COVER_NOT_RE.test(c.name)) continue;
      if (c.box.max.z - c.box.min.z > 1.2 && !LAMP_COVER_NAME_RE.test(c.name)) continue;
      // Dark glass only: a red tail-lamp lens or a clear, patterned headlamp glass keeps its look
      const col = c.mat.color;
      if (Math.max(col.r, col.g, col.b) > 0.25) continue;
      c.mat.opacity = LAMP_COVER_OPACITY;
      c.mat.userData.__lampCoverCleared = true;
    }

    if (derivedFrontLamps.length > 0) {
      const frontColor = extFrontEmissives && extFrontEmissives.length > 0 ? rgb3ToHex(extFrontEmissives[0].color) : null;
      this.applyFrontPlacements(derivedFrontLamps, { colorHex: frontColor });
    }
    if (derivedRearLamps.length > 0) {
      const brakeEntry = extRearEmissives?.find((e) => e.role === "brake") ?? extRearEmissives?.[0];
      this.applyRearPlacements(derivedRearLamps, rgb3ToHex(brakeEntry?.color));
    }

    // For unmeasured fallback profiles only, keep flares outside lamp-height body geometry (ignoring wings/splitters).
    if (!this.profile.measured) {
      if (bodyMaxZ > 1.2 && bodyMaxZ < 4.0) {
        const frontZ = Math.max(this.profile.frontZM, bodyMaxZ - 0.04);
        for (const f of this.frontFlares) f.position.z = frontZ + 0.06;
      }
      if (bodyMinZ < -1.2 && bodyMinZ > -4.0) {
        const rearZ = Math.min(this.profile.rearZM, bodyMinZ + 0.04);
        for (const r of this.rearFlares) r.position.z = rearZ - 0.06;
      }
    }
    if (this.lensLevel > 0) this.applyFrontBoost(this.lensLevel === 3 ? 1 : this.lensLevel, this.lensLevel === 3);
    if (this.rearGlow) this.applyRearBoost(true, this.braking);
  }

  private applyFrontBoost(level: 0 | 1 | 2, lensOnly = false): void {
    for (const b of this.frontBoosted) {
      if (level > 0) {
        b.mat.emissive.setHex(b.hasOwnEmissiveMap && !b.islandMask ? 0xffffff : this.profile.color);
        const glow =
          level === 2
            ? LENS_GLOW_HIGH
            : b.islandMask
              ? LENS_GLOW_PARTS
              : b.hasOwnEmissiveMap || b.namedLens
                ? LENS_GLOW_OWN
                : lensOnly
                  ? LENS_GLOW_LIT
                  : LENS_GLOW_LOW;
        b.mat.emissiveIntensity = Math.max(b.baseIntensity, glow);
        if (b.litOpacity !== undefined) b.mat.opacity = b.litOpacity;
      } else {
        b.mat.emissive.copy(b.baseEmissive);
        b.mat.emissiveIntensity = b.baseIntensity;
        if (b.baseOpacity !== undefined) b.mat.opacity = b.baseOpacity;
      }
    }
  }

  private applyRearBoost(active: boolean, braking: boolean): void {
    for (const b of this.rearBoosted) {
      if (active) {
        b.mat.emissive.setHex(b.hasOwnEmissiveMap ? 0xffffff : 0xff1e12);
        const glow = braking ? BRAKE_GLOW : TAIL_GLOW;
        const target = b.hasOwnEmissiveMap ? glow.own : glow.plain;
        b.mat.emissiveIntensity = Math.max(b.baseIntensity, target);
      } else {
        b.mat.emissive.copy(b.baseEmissive);
        b.mat.emissiveIntensity = b.baseIntensity;
      }
    }
  }

  /**
   * Toggle headlights on/off, update rear brake-light brightening (including daytime braking when headlights are off),
   * and gate each front/rear flare sprite against the camera position so front headlight flares never leak into
   * onboard (cockpit / dash / nose) or behind-car views.
   */
  setEnabled(on: boolean, braking = false, camera?: THREE.Camera, hideFrontFlares = false): void {
    this.scanMaterials();
    this.enabled = on;
    // The front lamps: dark, low beam, or the high beam while flashing (day or night, lights on or off)
    const level: 0 | 1 | 2 = !this.hasFront ? 0 : this.flashing ? 2 : on ? 1 : 0;
    if (level !== this.frontLevel) {
      this.frontLevel = level;
      const high = level === 2;
      for (let i = 0; i < this.spots.length; i++) {
        const s = this.spots[i];
        s.intensity = level === 0 ? 0 : this.spotIntensity * (high ? HIGH_BEAM_GAIN : 1);
        s.distance = this.profile.distanceM * (high ? HIGH_BEAM_REACH : 1);
        s.target.position.copy(high ? this.highAims[i] : this.lowAims[i]);
      }
      const flareScale = high ? HIGH_BEAM_FLARE : 1;
      this.frontMat.color.setHex(this.profile.color).multiplyScalar(high ? HIGH_BEAM_FLARE_GAIN : 1);
      for (let i = 0; i < this.frontFlares.length; i++) {
        const f = this.frontFlares[i];
        f.scale.setScalar((this.frontFlareBaseSizes[i] ?? this.profile.flareSizeM) * flareScale);
        f.visible = level > 0 && !hideFrontFlares;
      }
    }
    // (3: lit with no beam)
    const lensLevel: 0 | 1 | 2 | 3 = level > 0 ? level : this.lensesLit && this.hasFront ? 3 : 0;
    if (lensLevel !== this.lensLevel) {
      this.lensLevel = lensLevel;
      this.applyFrontBoost(lensLevel === 3 ? 1 : lensLevel, lensLevel === 3);
    }
    const lit = level > 0;
    const frontOpacity = level === 2 ? 1 : 0.9;
    const rearActive = on || braking;
    const rearGlow = rearActive || (this.lensesLit && this.hasFront);
    const baseRearOpacity = braking ? 0.92 : 0.36;
    if (rearActive !== this.rearActive || braking !== this.braking || rearGlow !== this.rearGlow) {
      this.rearActive = rearActive;
      this.braking = braking;
      this.rearGlow = rearGlow;
      const scaleMult = braking ? 1.32 : 1.0;
      for (let i = 0; i < this.rearFlares.length; i++) {
        this.rearFlares[i].scale.setScalar(this.rearFlareBaseSizes[i] * scaleMult);
      }
      this.applyRearBoost(rearGlow, braking);
    }
    if (!lit) {
      this.frontMat.opacity = 0;
      for (const f of this.frontFlares) f.visible = false;
    }
    if (!rearActive) {
      this.rearMat.opacity = 0;
      for (const r of this.rearFlares) r.visible = false;
    }
    if (!lit && !rearActive) return;
    if (camera) {
      this.group.updateWorldMatrix(true, true);
      // Local +Z is forward in every car rig's chassisGroup
      _carFwd.set(0, 0, 1).transformDirection(this.group.matrixWorld);
      camera.getWorldPosition(_camPos);

      if (lit) {
        let maxFrontVis = 0;
        for (const f of this.frontFlares) {
          if (hideFrontFlares) {
            f.visible = false;
            continue;
          }
          _flarePos.setFromMatrixPosition(f.matrixWorld);
          _toCam.subVectors(_camPos, _flarePos);
          const lenSq = _toCam.lengthSq();
          if (lenSq <= 1e-6) {
            f.visible = false;
            continue;
          }
          const alongFwd = _toCam.dot(_carFwd);
          const vis = alongFwd > 0.1 ? THREE.MathUtils.smoothstep(alongFwd / Math.sqrt(lenSq), 0.12, 0.55) : 0;
          f.visible = vis > 0.01;
          if (vis > maxFrontVis) maxFrontVis = vis;
        }
        this.frontMat.opacity = frontOpacity * maxFrontVis;
      }

      if (rearActive) {
        let maxRearVis = 0;
        for (const r of this.rearFlares) {
          _flarePos.setFromMatrixPosition(r.matrixWorld);
          _toCam.subVectors(_camPos, _flarePos);
          const lenSq = _toCam.lengthSq();
          if (lenSq <= 1e-6) {
            r.visible = false;
            continue;
          }
          const alongBack = -_toCam.dot(_carFwd);
          const vis = alongBack > 0.1 ? THREE.MathUtils.smoothstep(alongBack / Math.sqrt(lenSq), 0.05, 0.45) : 0;
          r.visible = vis > 0.01;
          if (vis > maxRearVis) maxRearVis = vis;
        }
        this.rearMat.opacity = baseRearOpacity * maxRearVis;
      }
    } else {
      if (lit) {
        this.frontMat.opacity = hideFrontFlares ? 0 : frontOpacity;
        for (const f of this.frontFlares) f.visible = !hideFrontFlares;
      }
      if (rearActive) {
        this.rearMat.opacity = baseRearOpacity;
        for (const r of this.rearFlares) r.visible = true;
      }
    }
  }

  /**
   * The beam as one merged light between the lamps (as Medium's single SpotLight), in world space at the car's last
   * drawn pose: low or high beam, false while the front lamps are dark. For the opponents, whose rigs carry no
   * SpotLight: opponent-beams.ts lights the road with it
   */
  beam(out: HeadlightBeam): boolean {
    if (this.frontLevel === 0) return false;
    const p = this.profile;
    const high = this.frontLevel === 2;
    const m = this.group.matrixWorld;
    out.pos.set(0, p.heightM + HEADLIGHT_SPOT_HEIGHT_LIFT_M, p.frontZM).applyMatrix4(m);
    out.dir
      .set(0, high ? p.heightM + 0.75 : LOW_BEAM_AIM_Y_M, p.frontZM + (high ? HIGH_BEAM_AIM_M : LOW_BEAM_AIM_M))
      .applyMatrix4(m)
      .sub(out.pos)
      .normalize();
    out.intensity = p.intensity * MERGED_SPOT_INTENSITY_MULT * (high ? HIGH_BEAM_GAIN : 1);
    out.range = p.distanceM * (high ? HIGH_BEAM_REACH : 1);
    return true;
  }

  /**
   * One lamp's beam as the air shows it (the beams' scattering, webgpu/atmosphere.ts): from the lens itself (`side` 1
   * left, -1 right), not the merged light's raised stand-in between the lamps (`beam`: that one is placed for the light
   * it puts on the road, half a metre above the lenses, and from the front its shaft came out of the bonnet's middle),
   * aimed as the lamp is, at half the pair's strength. False while the front lamps are dark
   */
  lampBeam(out: HeadlightBeam, side: 1 | -1): boolean {
    if (this.frontLevel === 0) return false;
    const p = this.profile;
    const high = this.frontLevel === 2;
    const m = this.group.matrixWorld;
    out.pos.set(side * p.halfWidthM, p.heightM, p.frontZM).applyMatrix4(m);
    // the low beam's axis from the lens: level less the dip that puts its cut-off on the road at the aim's distance
    out.dir
      .set(side * p.halfWidthM, high ? p.heightM + 0.4 : p.heightM - (p.heightM - LOW_BEAM_AIM_Y_M) * 0.5, p.frontZM + (high ? HIGH_BEAM_AIM_M : LOW_BEAM_AIM_M))
      .applyMatrix4(m)
      .sub(out.pos)
      .normalize();
    out.intensity = p.intensity * MERGED_SPOT_INTENSITY_MULT * (high ? HIGH_BEAM_GAIN : 1) * 0.5;
    out.range = p.distanceM * (high ? HIGH_BEAM_REACH : 1);
    out.lowBeam = !high;
    return true;
  }

  /**
   * The lamps lit with no beam: the front and rear lenses glow as with the lights on, but no light reaches the road and
   * no flare shows (the showroom's car, standing with its lights on). A car with no headlights (an F1 car) stays dark.
   * Takes effect at the next `setEnabled`
   */
  setLensesLit(on: boolean): void {
    this.lensesLit = on;
  }

  /**
   * The high beam on (a flash) or off; it shows from the next `setEnabled`. A flash lights the front lamps whether
   * the headlights are on or not, and never changes the headlight mode.
   */
  setFlash(on: boolean): void {
    this.flashing = on;
  }

  /**
   * The lit rear lamps (tail, rain or brake light) as lamps for the wet road to mirror (wet-road-lamps.ts): each at its
   * place at the last drawn pose, into `out` from `start`; returns how many were written. None while they are dark.
   */
  wetRoadLamps(out: WetLamp[], start: number): number {
    if (!this.rearActive) return 0;
    const strength = this.braking ? WET_BRAKE_LAMP : WET_TAIL_LAMP;
    // One lamp per side (a quad or twin cluster merged at its middle), and a middle one (an F1 rain light)
    let n = 0;
    for (const side of [-1, 0, 1]) {
      let count = 0;
      let size = 0;
      _wetLampSum.set(0, 0, 0);
      for (let i = 0; i < this.rearFlares.length; i++) {
        const x = this.rearFlares[i].position.x;
        if ((side === 0 && Math.abs(x) > 0.05) || (side !== 0 && x * side <= 0.05)) continue;
        _wetLampSum.add(_flarePos.setFromMatrixPosition(this.rearFlares[i].matrixWorld));
        size = Math.max(size, this.rearFlareBaseSizes[i]);
        count++;
      }
      if (count === 0) continue;
      const lamp = (out[start + n] ??= makeWetLamp());
      lamp.pos.copy(_wetLampSum).divideScalar(count);
      lamp.color.setRGB(1, 0.07, 0.035).multiplyScalar(strength * Math.min(2, count));
      lamp.radiusM = size * 0.5;
      lamp.dir = null;
      lamp.coneCos = -2;
      n++;
    }
    return n;
  }

  get isOn(): boolean {
    return this.enabled;
  }

  get isFlashing(): boolean {
    return this.hasFront && this.flashing;
  }

  get isBraking(): boolean {
    return this.braking;
  }

  dispose(): void {
    this.applyFrontBoost(0);
    this.applyRearBoost(false, false);
    for (const slot of this.replacedSlots) {
      if (slot.index === null) {
        if (slot.mesh.material === slot.clone) slot.mesh.material = slot.original;
      } else if (Array.isArray(slot.mesh.material) && slot.mesh.material[slot.index] === slot.clone) {
        const restored = slot.mesh.material.slice();
        restored[slot.index] = slot.original;
        slot.mesh.material = restored;
      }
    }
    this.replacedSlots.length = 0;
    for (const b of this.frontBoosted) b.mat.dispose();
    for (const b of this.rearBoosted) b.mat.dispose();
    this.frontBoosted.length = 0;
    this.rearBoosted.length = 0;
    this.frontCloneByOriginal.clear();
    this.rearCloneByOriginal.clear();
    if (this.pooled) {
      const slots = carFxSlotsOf(this.group);
      if (slots?.flares === this.pooled) slots.flares = null;
    }
    this.group.removeFromParent();
    // A hosted spot stays where it is for the next car, dark and its shadow not drawn (the factory's); plain hosted
    // ones go with the set
    if (this.hostsAll && !this.shaped) {
      for (const spot of this.spots) {
        spot.removeFromParent();
        spot.target.removeFromParent();
        spot.dispose();
      }
    } else if (this.spotHost) {
      for (const spot of this.spots) {
        spot.intensity = 0;
        spot.shadow.autoUpdate = false;
      }
    }
    this.frontMat.dispose();
    this.rearMat.dispose();
  }
}
