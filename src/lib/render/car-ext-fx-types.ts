/**
 * Shared declarative schema for Assetto Corsa car extension effects carried in a ported car GLB's
 * `CAR.extras.extFx` JSON payload (exported by `scripts/cars/ac_ext_config.py` via `scripts/cars/port_ac_car.py`,
 * consumed at runtime by `src/lib/render/car-ext-*.ts` and `src/lib/ported-car-model.ts`).
 *
 * All coordinates are already transformed into the ported GLB's rig/model space (+X left, +Y up, +Z forward,
 * tyres resting on y = 0) unless explicitly marked otherwise.
 */

export type RGB3 = [number, number, number];
export type Vec3 = [number, number, number];

/** Signal sources that can drive an emissive channel, light, or animation */
export type ExtSignalSource =
  | "headlights"
  | "low_beam"
  | "high_beam"
  | "parking"
  | "brake"
  | "reverse"
  | "turn_left"
  | "turn_right"
  | "hazard"
  | "fog_front"
  | "fog_rear"
  | "interior"
  | "dash"
  | "license_plate"
  | "open_door"
  | "pit_limiter"
  | "abs"
  | "tc"
  | "drs"
  | "ers"
  | "kers"
  | "rpm"
  | "speed"
  | "throttle"
  | "steer"
  | "turbo"
  | "fuel_low"
  | "water_temp"
  | "oil_temp"
  | "engine_stalled"
  | "rain_light"
  | "extra_a"
  | "extra_b"
  | "extra_c"
  | "extra_d"
  | "extra_e"
  | "extra_f"
  | "extra_g"
  | "extra_h"
  | "always";

/** Emissive channel bound to one or more GLB mesh/material targets */
export interface ExtEmissiveEntry {
  id: string;
  /** Signal driving the emissive intensity */
  source: ExtSignalSource;
  /** Target GLB node names (preserved unmerged) */
  nodes: string[];
  /** Target GLB material names (cloned per rig instance) */
  materials: string[];
  /** Peak HDR emissive colour (RGB, may exceed 1.0; clamped/scaled at runtime) */
  color: RGB3;
  /** Optional off-state emissive colour */
  offColor?: RGB3;
  /** Scalar intensity multiplier (default 1) */
  intensity?: number;
  /** Heating/rise time constant (s) */
  lagUpS?: number;
  /** Cooling/decay time constant (s) */
  lagDownS?: number;
  /** Blink frequency in Hz (0 = steady) */
  blinkHz?: number;
  /** Blink duty cycle 0..1 (default 0.5) */
  blinkDuty?: number;
  /** Phase offset in seconds for alternating/sequential lights */
  blinkOffsetS?: number;
  /** Input threshold for analog sources (e.g. RPM, speed km/h, temp °C) */
  inputThreshold?: number;
  /** Upper input bound for smooth analog ramp */
  inputMax?: number;
  /** Invert activation (on when below threshold, e.g. low fuel) */
  invert?: boolean;
  /** Dim with ambient lighting / adaptive emissive */
  adaptive?: boolean;
  /** Only active when headlights are also on */
  requireHeadlights?: boolean;
  /** Role hint for CarHeadlights integration */
  role?: "front" | "rear" | "brake" | "reverse" | "turn_left" | "turn_right" | "interior" | "other";
}

/** Dynamic light / lens flare placement from `[LIGHT_*]` or `lights.ini` */
export interface ExtLightEntry {
  id: string;
  kind:
    | "headlight"
    | "brake"
    | "reverse"
    | "turn_left"
    | "turn_right"
    | "cornering_left"
    | "cornering_right"
    | "license_plate"
    | "interior"
    | "flame"
    | "brakedisc"
    | "extra";
  source: ExtSignalSource;
  /** Position in GLB model space (+X left, +Y up, +Z forward) */
  position: Vec3;
  /** Aim direction unit vector in model space */
  direction?: Vec3;
  /** Mirror symmetrically across X = 0 */
  mirrorX?: boolean;
  color: RGB3;
  intensity: number;
  rangeM: number;
  spotDeg?: number;
  spotSharpness?: number;
  flareSizeM?: number;
  blinkHz?: number;
  blinkOffsetS?: number;
  lagUpS?: number;
  lagDownS?: number;
}

/** LED race position / endurance number panel (`[LIGHT_LED_PANEL_*]`) */
export interface ExtLedPanelEntry {
  id: string;
  nodes: string[];
  materials: string[];
  color: RGB3;
  mode?: "position" | "class" | "flag" | "flash";
  intensity?: number;
}

/** Refracting headlight housing metadata (`[REFRACTING_HEADLIGHT_*]`) */
export interface ExtRefractingHeadlightEntry {
  id: string;
  surfaceNodes: string[];
  surfaceMaterials: string[];
  insideNodes: string[];
  insideMaterials: string[];
  position?: Vec3;
  direction?: Vec3;
  mirrorX?: boolean;
  color?: RGB3;
  intensity?: number;
}

/** Adaptive emissive global settings (`[ADAPTIVE_EMISSIVE]`) */
export interface ExtAdaptiveEmissiveConfig {
  intensity: number;
  headlightsDimming: number;
}

/** Self-lighting interior bounce (`[SELF_LIGHTING]`) */
export interface ExtSelfLightingConfig {
  enabled: boolean;
  color: RGB3;
  intensity: number;
  position?: Vec3;
  rangeM?: number;
}

/** Custom shader / paint / glass material enhancement baked as runtime metadata */
export interface ExtMaterialFxEntry {
  /** GLB material name */
  material: string;
  kind:
    | "carpaint_metallic"
    | "carpaint_pearl"
    | "carpaint_chameleon"
    | "carpaint_chrome"
    | "carpaint_matte"
    | "carpaint_solid"
    | "carpaint_rainbow"
    | "glass"
    | "photoelastic_glass"
    | "pbr_interior"
    | "exhaust_heating"
    | "license_plate"
    | "digital_screen"
    | "custom";
  /** Flake intensity 0..1 */
  flakes?: number;
  /** Flake scale (default 1) */
  flakeScale?: number;
  /** Secondary shift colour for pearl/chameleon/iridescence */
  shiftColor?: RGB3;
  /** Iridescence strength 0..1 */
  iridescence?: number;
  /** Clearcoat thickness / intensity 0..1 */
  clearcoat?: number;
  /** Clearcoat roughness 0..1 */
  clearcoatRoughness?: number;
  /** Tinted specular reflection 0..1 */
  coloredSpecular?: number;
  /** Glass tint & opacity */
  tintColor?: RGB3;
  opacity?: number;
  /** Local cubemap / extra reflection boost */
  reflectionBoost?: number;
  /** Exhaust heating parameters (when kind === "exhaust_heating") */
  heating?: {
    position: Vec3;
    innerRadiusM: number;
    thicknessInv: number;
    tint: number;
    mirrorX: boolean;
    tempMinC: number;
    tempMaxC: number;
    areaScale?: Vec3;
  };
  /** Dynamic material adjustment bindings (`[MATERIAL_ADJUSTMENT_*]`) */
  adjustments?: {
    source: ExtSignalSource;
    property: "emissive" | "opacity" | "roughness" | "metalness" | "color";
    value: number | RGB3;
    offValue?: number | RGB3;
    lagS?: number;
  }[];
}

/** Thermal brake disc glow config (`[BRAKEDISC_FX]` / `_FRONT` / `_REAR`) */
export interface ExtBrakeDiscAxleConfig {
  /** Disc mesh node names or material names on this axle */
  nodes: string[];
  materials: string[];
  /** Temperature (°C) where visible red glow begins (default 350) */
  glowMinTempC: number;
  /** Temperature (°C) at peak bright orange/yellow glow (default 850) */
  glowMaxTempC: number;
  /** Peak HDR emissive multiplier (default 5.0) */
  glowMult: number;
  /** Carbon/ceramic vs iron disc tint */
  ceramic?: boolean;
  /** Rim glow light intensity (0 = disabled) */
  lightIntensity?: number;
  /** Surface wear factor 0..1 */
  wearScale?: number;
}

export interface ExtBrakeDiscConfig {
  front?: ExtBrakeDiscAxleConfig;
  rear?: ExtBrakeDiscAxleConfig;
}

/** Tyre visual FX config (`[TYRES_FX*]`) */
export interface ExtTyresFxConfig {
  /** Per-compound mesh visibility map: normalized compound key -> visible node names */
  compoundMeshes?: Record<string, string[]>;
  /** All compound-switched mesh names (hidden unless listed for active compound) */
  allCompoundMeshes?: string[];
  /** Dirt/dust darkening multiplier (0..1, default 0.65) */
  dirtGain?: number;
  /** Wear/grain/blister roughness & colour modulation (0..1, default 0.5) */
  wearGain?: number;
  /** Wet tyre sheen multiplier in rain (0..1, default 0.7) */
  wetSheen?: number;
  /** Ice/snow spike mesh nodes if present */
  spikeNodes?: string[];
  /** Tread pattern hint */
  patternStyle?: string;
}

/** Named animation clip or procedural transform animation (`[ANIMATION_*]`, wipers, wings) */
export interface ExtAnimationEntry {
  id: string;
  kind: "wiper" | "wing" | "headlight_popup" | "door" | "hood" | "boot" | "extra" | "generic";
  /** GLB AnimationClip name if exported from a `.ksanim` file */
  clipName?: string;
  /** Signal driving target progress 0..1 */
  source: ExtSignalSource;
  /** Transition duration in seconds (0 = instant) */
  durationS: number;
  /** Loop continuously while active */
  loop?: boolean;
  /** Thresholds for analog signals (e.g. speed km/h for active wing) */
  minInput?: number;
  maxInput?: number;
  /** Procedural fallback axis rotation if no `.ksanim` clip exists */
  procedural?: {
    node: string;
    axis: Vec3;
    angleDeg: number;
    translate?: Vec3;
  };
  /** Invert animation progress (1 - progress) */
  invert?: boolean;
  /** Bending wiper flex factor (0..1) */
  wiperBend?: number;
}

/** Wiper & windscreen metadata (`[ANIMATED_WIPER_*]`, `[BENDING_WIPER]`, `[WINDSCREEN_FX]`) */
export interface ExtWindscreenConfig {
  /** Windscreen mesh/material names */
  glassNodes: string[];
  glassMaterials: string[];
  /** Wiper mesh nodes (hidden or animated with 3D clips) */
  wiperNodes: string[];
  /** Number of wiper blades (1 or 2) */
  bladeCount?: number;
  /** Whether a 3D wiper animation clip exists in the GLB */
  has3dWiperClip?: boolean;
  /** Bending wiper flex stiffness */
  bendAmount?: number;
  /** Reflection / dirt multipliers */
  reflectionMult?: number;
  dirtMult?: number;
}

/** Physics-driven vibrating/shaking/deforming parts (`[SHAKING_*]`, `[DEFORMING_*]`, `[CAR_BEND_SEATBELTS]`) */
export interface ExtPhysicsMeshFxEntry {
  id: string;
  kind: "shaking_exhaust" | "shaking_bonnet" | "shaking_bumper" | "deforming_hood" | "deforming_rear" | "seatbelt";
  nodes: string[];
  /** Vibration amplitude in metres (default 0.004) */
  amplitudeM: number;
  /** Dominant frequency in Hz (default 28 for exhaust, 14 for bonnet) */
  frequencyHz: number;
  /** Primary oscillation axis in model space */
  axis: Vec3;
  /** Speed or RPM scaling */
  speedScale?: number;
  rpmScale?: number;
}

/** Exhaust flame / backfire emitter (`[EXHAUST_FLAMES]`, `[PARTICLES_FX_EXHAUST_FLAMES]`, `data/flames.ini`) */
export interface ExtExhaustFlameEntry {
  position: Vec3;
  direction: Vec3;
  sizeM: number;
  color: RGB3;
  /** Min RPM for backfire trigger */
  minRpm?: number;
  /** Flash light intensity */
  lightIntensity?: number;
}

/** Exhaust smoke / brake particle emitter (`[PARTICLES_FX_EXHAUST]`, `[PARTICLES_FX_BRAKES]`) */
export interface ExtParticleEmitterEntry {
  kind: "exhaust_smoke" | "brake_dust" | "brake_sparks" | "engine_smoke";
  position: Vec3;
  direction: Vec3;
  color?: RGB3;
  intensity?: number;
  sizeM?: number;
  /** Corner index (0=FL, 1=FR, 2=RL, 3=RR) for wheel-mounted brake emitters */
  corner?: 0 | 1 | 2 | 3;
}

/** Odometer display entry (`[ODOMETER_MAIN]`, `[ODOMETER_TRIP]`) */
export interface ExtOdometerEntry {
  kind: "main" | "trip";
  attach: "BODY" | "STEER";
  /** Target mesh/node name or 4x4 frame */
  node?: string;
  position?: Vec3;
  sizeM?: number;
  color?: RGB3;
  digits?: number;
  units?: "km" | "mi";
  /** Initial starting mileage in km */
  initialKm?: number;
}

/** Dashboard warning indicator / analog instrument override (`[DASHBOARD_INDICATORS]`, `[CAR_INSTRUMENTS]`) */
export interface ExtDashboardIndicatorEntry {
  id: string;
  source: ExtSignalSource;
  node?: string;
  material?: string;
  color: RGB3;
  intensity?: number;
  invert?: boolean;
  blinkHz?: number;
}

export interface ExtInstrumentsConfig {
  /** Realistic driveshaft-synced speedometer */
  useDriveshaftSpeedo?: boolean;
  /** Stepped / impulse tachometer smoothing */
  useImpulseTacho?: boolean;
  /** Analog needle nodes with calibration */
  needles?: {
    kind: "speed" | "rpm" | "fuel" | "water_temp" | "oil_temp" | "turbo" | "gear";
    node: string;
    axis: Vec3;
    minValue: number;
    maxValue: number;
    minAngleDeg: number;
    maxAngleDeg: number;
  }[];
  indicators?: ExtDashboardIndicatorEntry[];
}

/** Scriptable / navigator cockpit display (`[SCRIPTABLE_DISPLAY_*]`, `[Navigator_*]`, `[DisplayShape]`) */
export interface ExtScriptableDisplayEntry {
  id: string;
  kind: "navigator" | "android_auto" | "telemetry" | "race_dash" | "clock" | "mirror_camera" | "custom";
  /** Target GLB mesh/node names or material names */
  nodes: string[];
  materials: string[];
  /** Canvas resolution */
  resolution: [number, number];
  /** Visual theme hint */
  theme?: "dark" | "light" | "modern" | "racing" | "classic";
  /** Optional title or app name from script/config */
  title?: string;
  /** Declarative widgets extracted from config or script */
  widgets?: {
    type: "map" | "speed" | "rpm" | "gear" | "time" | "lap" | "fuel" | "tyres" | "temps" | "radar" | "text";
    label?: string;
    x: number;
    y: number;
    w: number;
    h: number;
    color?: string;
  }[];
}

/** Real/Smart mirror override (`[REAL_MIRROR_*]`, `[SMART_MIRROR]`) */
export interface ExtMirrorConfigEntry {
  index: number;
  node?: string;
  fovDeg?: number;
  aspect?: number;
  flipX?: boolean;
  flipY?: boolean;
  isMonitor?: boolean;
  tiltDeg?: [number, number];
}

/** Extra switch definition (`[EXTRA_SWITCHES]`) */
export interface ExtExtraSwitchDef {
  /** Slot letter "a" .. "h" */
  slot: "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h";
  name: string;
  defaultOn: boolean;
  holdMode?: boolean;
}

/** Audio extension tweaks (`[AUDIO_EVENT_*]`, `[AUDIO_TWEAKS]`) */
export interface ExtAudioConfig {
  exteriorGain?: number;
  interiorGain?: number;
  pitchMult?: number;
  backfireGain?: number;
  turboFlutterGain?: number;
  gearWhineGain?: number;
}

/** Complete car extension FX manifest stored on GLB `CAR.extras.extFx` */
export interface CarExtFx {
  version: 1;
  emissives?: ExtEmissiveEntry[];
  lights?: ExtLightEntry[];
  ledPanels?: ExtLedPanelEntry[];
  refractingHeadlights?: ExtRefractingHeadlightEntry[];
  adaptiveEmissive?: ExtAdaptiveEmissiveConfig;
  selfLighting?: ExtSelfLightingConfig;
  materialFx?: ExtMaterialFxEntry[];
  brakeDiscs?: ExtBrakeDiscConfig;
  tyresFx?: ExtTyresFxConfig;
  animations?: ExtAnimationEntry[];
  /** All GLB node names targeted by exported `.ksanim` animation clips (kept unmerged) */
  animatedNodes?: string[];
  windscreen?: ExtWindscreenConfig;
  physicsMeshFx?: ExtPhysicsMeshFxEntry[];
  exhaustFlames?: ExtExhaustFlameEntry[];
  particles?: ExtParticleEmitterEntry[];
  odometers?: ExtOdometerEntry[];
  instruments?: ExtInstrumentsConfig;
  displays?: ExtScriptableDisplayEntry[];
  mirrors?: ExtMirrorConfigEntry[];
  extraSwitches?: ExtExtraSwitchDef[];
  audio?: ExtAudioConfig;
}

/** Per-frame environmental & control context passed into CarExtFx controllers */
export interface CarExtFxFrameContext {
  dtS: number;
  nowS: number;
  headlightsOn: boolean;
  /** The lamps lit with no beam (the showroom): lenses glow as with `headlightsOn`, but no flare sprite shows */
  lensesLit?: boolean;
  highBeamOn: boolean;
  sunElevationDeg: number;
  rainIntensity: number;
  wiperPhase: number;
  wiperActive: boolean;
  turnLeft: boolean;
  turnRight: boolean;
  hazard: boolean;
  extraSwitches: Partial<Record<ExtExtraSwitchDef["slot"], boolean>>;
  /** True on opponent cars to skip expensive interior displays/micro-animations */
  opponent?: boolean;
}
