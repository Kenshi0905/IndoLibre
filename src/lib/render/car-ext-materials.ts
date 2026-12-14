/**
 * Runtime car extension materials, shaders, brake disc thermal glow, exhaust pipe heating glow,
 * and tyre visual effects driven by `CAR.extras.extFx` (`car-ext-fx-types.ts`).
 *
 * Every shared GLB template material is cloned (or upgraded to `MeshPhysicalMaterial` via
 * `toPhysical`) before mutation, except tyre materials that already carry per-rig deformation
 * shader hooks (whose baseline values are captured and restored on `dispose()`). All per-frame
 * updates in `update()` are allocation-free.
 */
import * as THREE from "three";
import type { CarTelemetry, TireCompound } from "@/types/f1";
import type {
  CarExtFx,
  CarExtFxFrameContext,
  ExtBrakeDiscAxleConfig,
  ExtMaterialFxEntry,
  ExtSignalSource,
  RGB3,
} from "./car-ext-fx-types";
import { evaluateExtSignal, extNodeNameKeys, stepLagValue } from "./car-ext-signals";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { toPhysical } from "./to-physical";

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  return v <= lo ? lo : v >= hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function isStandardMaterial(m: THREE.Material | null | undefined): m is THREE.MeshStandardMaterial {
  return !!m && (m as THREE.MeshStandardMaterial).isMeshStandardMaterial === true;
}

function isPhysicalMaterial(m: THREE.Material | null | undefined): m is THREE.MeshPhysicalMaterial {
  return !!m && (m as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial === true;
}

function hasTyreDeformationHook(mat: THREE.Material): boolean {
  const ud = mat.userData as Record<string, unknown> | undefined;
  if (ud && (ud.tyreDeformation || ud.tyreDeform || ud.noClone)) return true;
  try {
    const key = mat.customProgramCacheKey?.();
    if (typeof key === "string" && key.includes("tyre-deform")) return true;
  } catch {
    // Ignore customProgramCacheKey errors on foreign materials
  }
  return false;
}

/**
 * Normalizes compound keys authored in car extension configs (e.g. `S`, `SS`, `M`, `H`, `INT`, `WET`)
 * onto LibreCorsa's `TireCompound` union.
 */
function normalizeCompoundKey(raw: string): TireCompound | null {
  const k = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!k) return null;
  if (
    k === "supersoft" ||
    k === "super_soft" ||
    k === "ss" ||
    k === "ultrasoft" ||
    k === "ultra_soft" ||
    k === "us" ||
    k === "hypersoft" ||
    k === "hyper_soft" ||
    k === "hs" ||
    k === "c5" ||
    k === "quali" ||
    k === "qualifying"
  ) {
    return "supersoft";
  }
  if (k === "soft" || k === "s" || k === "c4" || k === "soft_slick") return "soft";
  if (k === "medium" || k === "med" || k === "m" || k === "c3" || k === "slick" || k === "dry") return "medium";
  if (k === "hard" || k === "h" || k === "c1" || k === "c2" || k === "endurance") return "hard";
  if (k === "intermediate" || k === "inter" || k === "int" || k === "i" || k === "damp") return "intermediate";
  if (k === "wet" || k === "w" || k === "full_wet" || k === "heavy_wet" || k === "rain" || k === "monsoon") {
    return "wet";
  }
  return null;
}

const COMPOUND_FALLBACKS: Readonly<Record<TireCompound, readonly TireCompound[]>> = {
  supersoft: ["supersoft", "soft", "medium", "hard"],
  soft: ["soft", "supersoft", "medium", "hard"],
  medium: ["medium", "soft", "hard", "supersoft"],
  hard: ["hard", "medium", "soft", "supersoft"],
  intermediate: ["intermediate", "wet", "soft", "medium"],
  wet: ["wet", "intermediate", "medium", "soft"],
};

// ---------------------------------------------------------------------------
// Blackbody thermal brake colour curve
// ---------------------------------------------------------------------------

interface ColorStop {
  t: number;
  r: number;
  g: number;
  b: number;
}

const IRON_STOPS: readonly ColorStop[] = [
  { t: 0.0, r: 0.45, g: 0.015, b: 0.002 },
  { t: 0.3, r: 0.95, g: 0.06, b: 0.005 },
  { t: 0.65, r: 1.0, g: 0.32, b: 0.025 },
  { t: 1.0, r: 1.0, g: 0.82, b: 0.38 },
];

const CERAMIC_STOPS: readonly ColorStop[] = [
  { t: 0.0, r: 0.42, g: 0.012, b: 0.008 },
  { t: 0.3, r: 0.9, g: 0.055, b: 0.016 },
  { t: 0.65, r: 1.0, g: 0.28, b: 0.055 },
  { t: 1.0, r: 1.0, g: 0.86, b: 0.56 },
];

/**
 * Maps a brake disc temperature (°C) between `minC` and `maxC` onto a physically plausible
 * blackbody glow curve (deep red -> cherry red -> bright orange -> yellow-white).
 * When `ceramic` is true, shifts toward a cooler carbon/ceramic emission tint.
 * Returns normalized glow intensity in `[0..1]` and writes linear RGB into `out` if supplied.
 */
export function blackbodyBrakeColor(
  tempC: number,
  minC = 350,
  maxC = 850,
  ceramic = false,
  out?: THREE.Color,
): number {
  const lo = Number.isFinite(minC) ? minC : 350;
  const hi = Number.isFinite(maxC) && maxC > lo ? maxC : lo + 500;
  if (!Number.isFinite(tempC) || tempC <= lo) {
    out?.setRGB(0, 0, 0);
    return 0;
  }

  const t = clamp01((tempC - lo) / (hi - lo));
  const intensity = Math.pow(t, 1.35);

  if (out) {
    const stops = ceramic ? CERAMIC_STOPS : IRON_STOPS;
    let i = 0;
    while (i < stops.length - 2 && t > stops[i + 1].t) i++;
    const a = stops[i];
    const b = stops[i + 1];
    const f = b.t > a.t ? clamp01((t - a.t) / (b.t - a.t)) : 0;
    out.setRGB(lerp(a.r, b.r, f), lerp(a.g, b.g, f), lerp(a.b, b.b, f));
  }

  return intensity;
}

// ---------------------------------------------------------------------------
// Shader patches (custom paint micro-flakes + shift colour, exhaust heating)
// ---------------------------------------------------------------------------

const PAINT_VERTEX_PATCHES: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nvarying vec3 vExtPaintObjPos;"],
  ["#include <begin_vertex>", "#include <begin_vertex>\n\tvExtPaintObjPos = position;"],
];

const PAINT_FRAGMENT_HELPERS = /* glsl */ `
varying vec3 vExtPaintObjPos;
uniform float uExtFlakeIntensity;
uniform float uExtFlakeScale;
uniform vec3 uExtShiftColor;
uniform float uExtShiftStrength;
uniform float uExtRainbow;

// Sin-free 3D cell hash for stable micro-metallic flake sparkle across GPUs
vec3 extFlakeHash3( vec3 p ) {
	p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
	p += dot( p, p.yxz + 33.33 );
	return fract( ( p.xxy + p.yxx ) * p.zyx );
}
`;

const PAINT_FRAGMENT_PATCHES: readonly ShaderPatch[] = [
  ["#include <common>", `#include <common>\n${PAINT_FRAGMENT_HELPERS}`],
  [
    "#include <lights_fragment_end>",
    /* glsl */ `#include <lights_fragment_end>
	{
		float extNdotV = clamp( dot( geometryNormal, geometryViewDir ), 0.0, 1.0 );
		float extGrazing = pow( 1.0 - extNdotV, 2.2 );

		if ( uExtRainbow > 0.5 ) {
			vec3 extSpectrum = 0.5 + 0.5 * cos( 6.2831853 * ( extGrazing * 1.15 + vec3( 0.0, 0.33, 0.67 ) ) );
			float extBlend = extGrazing * uExtShiftStrength;
			reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, reflectedLight.indirectSpecular * extSpectrum * 1.45, extBlend );
			reflectedLight.directDiffuse = mix( reflectedLight.directDiffuse, reflectedLight.directDiffuse * extSpectrum * 1.25, extBlend * 0.6 );
		} else if ( uExtShiftStrength > 0.001 ) {
			float extBlend = extGrazing * uExtShiftStrength;
			reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, reflectedLight.indirectSpecular * uExtShiftColor * 1.35, extBlend );
			reflectedLight.directDiffuse = mix( reflectedLight.directDiffuse, reflectedLight.directDiffuse * uExtShiftColor * 1.25, extBlend * 0.65 );
		}

		if ( uExtFlakeIntensity > 0.001 ) {
			float extCamDist = length( vViewPosition );
			float extFlakeFade = 1.0 - smoothstep( 4.5, 18.0, extCamDist );
			if ( extFlakeFade > 0.001 ) {
				vec3 extCell = floor( vExtPaintObjPos * ( 220.0 * max( uExtFlakeScale, 0.05 ) ) );
				vec3 extHash = extFlakeHash3( extCell );
				vec3 extFlakeN = normalize( geometryNormal + ( extHash - 0.5 ) * 0.55 );
				float extGlint = pow( clamp( dot( extFlakeN, geometryViewDir ), 0.0, 1.0 ), 18.0 );
				float extSpark = smoothstep( 0.58, 0.96, extHash.x ) * extGlint * uExtFlakeIntensity * extFlakeFade;
				vec3 extFlakeTint = mix( vec3( 1.0 ), uExtShiftColor, clamp( uExtShiftStrength, 0.0, 0.65 ) );
				reflectedLight.directSpecular += extFlakeTint * extSpark * 0.65;
				reflectedLight.indirectSpecular += extFlakeTint * extSpark * 0.35;
			}
		}
	}`,
  ],
];

const EXHAUST_HEAT_VERTEX_PATCHES: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nvarying vec3 vExtHeatPos;"],
  ["#include <begin_vertex>", "#include <begin_vertex>\n\tvExtHeatPos = position;"],
];

const EXHAUST_HEAT_FRAGMENT_DECL = /* glsl */ `
varying vec3 vExtHeatPos;
uniform float uExtHeat;
uniform vec3 uExtHeatPos;
uniform float uExtHeatRadius;
uniform float uExtHeatInvThick;
uniform float uExtHeatSymX;
uniform float uExtHeatTint;
uniform vec3 uExtHeatAreaScale;
`;

const EXHAUST_HEAT_FRAGMENT_PATCHES: readonly ShaderPatch[] = [
  ["#include <common>", `#include <common>\n${EXHAUST_HEAT_FRAGMENT_DECL}`],
  [
    "#include <emissivemap_fragment>",
    /* glsl */ `#include <emissivemap_fragment>
	if ( uExtHeat > 0.001 ) {
		vec3 extHp = vExtHeatPos;
		vec3 extTarget = uExtHeatPos;
		if ( uExtHeatSymX > 0.5 ) {
			extHp.x = abs( extHp.x );
			extTarget.x = abs( extTarget.x );
		}
		vec3 extDelta = ( extHp - extTarget ) / max( uExtHeatAreaScale, vec3( 0.01 ) );
		float extDist = length( extDelta );
		float extFalloff = clamp( 1.0 - max( extDist - uExtHeatRadius, 0.0 ) * uExtHeatInvThick, 0.0, 1.0 );
		float extHot = uExtHeat * extFalloff * extFalloff;
		if ( extHot > 0.001 ) {
			vec3 extDeepRed = vec3( 0.65, 0.02, 0.003 );
			vec3 extCherry  = vec3( 1.0,  0.12, 0.008 );
			vec3 extOrange  = vec3( 1.0,  0.46, 0.04  );
			vec3 extYellow  = vec3( 1.0,  0.86, 0.34  );
			vec3 extCol = mix( extDeepRed, extCherry, smoothstep( 0.0, 0.35, extHot ) );
			extCol = mix( extCol, extOrange, smoothstep( 0.30, 0.72, extHot ) );
			extCol = mix( extCol, extYellow, smoothstep( 0.68, 1.0, extHot ) );
			float extTint = clamp( uExtHeatTint, 0.0, 1.0 );
			extCol.g *= mix( 0.84, 1.12, extTint );
			extCol.b *= mix( 0.72, 1.24, extTint );
			totalEmissiveRadiance += extCol * ( extHot * extHot * 6.5 );
		}
	}`,
  ],
];

// ---------------------------------------------------------------------------
// Internal runtime binding records
// ---------------------------------------------------------------------------

interface ExhaustHeatBinding {
  uniform: THREE.IUniform<number>;
  tempMinC: number;
  tempMaxC: number;
}

interface DynamicAdjustmentBinding {
  material: THREE.MeshStandardMaterial;
  source: ExtSignalSource;
  property: "emissive" | "opacity" | "roughness" | "metalness" | "color";
  onRgb: RGB3;
  offRgb: RGB3;
  onScalar: number;
  offScalar: number;
  lagS: number;
  current: number;
  initialized: boolean;
}

interface BrakeDiscBinding {
  material: THREE.MeshStandardMaterial;
  /** 0=FL, 1=FR, 2=RL, 3=RR, -1=merged front axle average, -2=merged rear axle average */
  corner: 0 | 1 | 2 | 3 | -1 | -2;
  minC: number;
  maxC: number;
  glowMult: number;
  ceramic: boolean;
  baseEmissiveR: number;
  baseEmissiveG: number;
  baseEmissiveB: number;
  baseEmissiveIntensity: number;
  smoothedTempC: number;
  lastIntensity: number;
}

interface TyreCornerMaterialBinding {
  material: THREE.MeshStandardMaterial;
  /** True when the material already carried a per-rig deformation hook and was mutated in place */
  inPlace: boolean;
  corner: 0 | 1 | 2 | 3;
  baseColorR: number;
  baseColorG: number;
  baseColorB: number;
  baseRoughness: number;
  baseClearcoat: number;
  baseClearcoatRoughness: number;
  baseEnvMapIntensity: number;
  lastDirty: number;
  lastWear: number;
  lastWet: number;
}

/** Corner tyre node names in telemetry order: FL, FR, RL, RR */
const TYRE_CORNER_NODES = ["WHEEL_LF_TYRE", "WHEEL_RF_TYRE", "WHEEL_LR_TYRE", "WHEEL_RR_TYRE"] as const;

// Reusable scratch objects (never allocated in update())
const _scratchColor = new THREE.Color();
const _scratchVec = new THREE.Vector3();
const _scratchMat4 = new THREE.Matrix4();
const _scratchInvMat4 = new THREE.Matrix4();

// ---------------------------------------------------------------------------
// CarExtMaterials
// ---------------------------------------------------------------------------

export class CarExtMaterials {
  readonly found: boolean;

  private readonly opponent: boolean;
  private disposed = false;

  /** Original `mesh.material` (single or array reference) saved before any replacement */
  private readonly origMeshMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  /** Every material cloned or upgraded by this controller, disposed on `dispose()` */
  private readonly ownedClones = new Set<THREE.Material>();
  /** Original -> rig-owned clone mapping for shared `materialFx` upgrades */
  private readonly fxCloneByOrig = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  /** Original visibility for compound-switched and spike objects */
  private readonly origVisibility = new Map<THREE.Object3D, boolean>();

  private readonly exhaustBindings: ExhaustHeatBinding[] = [];
  private exhaustTempC = 65;

  private readonly adjustmentBindings: DynamicAdjustmentBinding[] = [];
  private readonly brakeBindings: BrakeDiscBinding[] = [];

  private readonly tyreBindings: TyreCornerMaterialBinding[] = [];
  private readonly tyreDirtGain: number;
  private readonly tyreWearGain: number;
  private readonly tyreWetSheen: number;

  private readonly compoundObjectsByKey = new Map<TireCompound, THREE.Object3D[]>();
  private readonly allCompoundObjects: THREE.Object3D[] = [];
  private readonly spikeObjects: THREE.Object3D[] = [];
  private readonly spikesForWinterWet: boolean;

  constructor(root: THREE.Object3D, extFx: CarExtFx, opts?: { opponent?: boolean; bodyRoot?: THREE.Object3D }) {
    this.opponent = !!opts?.opponent;
    this.tyreDirtGain = clamp01(extFx.tyresFx?.dirtGain ?? 0.65);
    this.tyreWearGain = clamp01(extFx.tyresFx?.wearGain ?? 0.5);
    this.tyreWetSheen = clamp01(extFx.tyresFx?.wetSheen ?? 0.7);
    this.spikesForWinterWet = /ice|snow|spike|winter/i.test(extFx.tyresFx?.patternStyle ?? "");

    // Single pass index of the hierarchy for fast exact + sanitized/case-insensitive lookups
    const allMeshes: THREE.Mesh[] = [];
    const nodesByName = new Map<string, THREE.Object3D[]>();
    const nodesByLower = new Map<string, THREE.Object3D[]>();
    const meshesByMatName = new Map<string, { mesh: THREE.Mesh; slot: number; mat: THREE.Material }[]>();
    const meshesByMatLower = new Map<string, { mesh: THREE.Mesh; slot: number; mat: THREE.Material }[]>();

    const pushMap = <K, V>(map: Map<K, V[]>, key: K, val: V): void => {
      let arr = map.get(key);
      if (!arr) {
        arr = [];
        map.set(key, arr);
      }
      arr.push(val);
    };

    root.updateMatrixWorld(true);
    const frameRoot = opts?.bodyRoot ?? root;
    frameRoot.updateMatrixWorld(true);
    const rootInvWorld = new THREE.Matrix4().copy(frameRoot.matrixWorld).invert();

    root.traverse((obj) => {
      if (obj.name) {
        pushMap(nodesByName, obj.name, obj);
        for (const k of extNodeNameKeys(obj.name)) pushMap(nodesByLower, k, obj);
      }
      const ud = obj.userData as { rawName?: unknown; extHidden?: unknown } | undefined;
      if (ud?.extHidden === true) {
        if (!this.origVisibility.has(obj)) this.origVisibility.set(obj, obj.visible);
        obj.visible = false;
      }
      if (typeof ud?.rawName === "string" && ud.rawName) {
        pushMap(nodesByName, ud.rawName, obj);
        for (const k of extNodeNameKeys(ud.rawName)) pushMap(nodesByLower, k, obj);
      }
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      allMeshes.push(mesh);
      if (Array.isArray(mesh.material)) {
        for (let i = 0; i < mesh.material.length; i++) {
          const mat = mesh.material[i];
          if (!mat) continue;
          if (mat.name) {
            pushMap(meshesByMatName, mat.name, { mesh, slot: i, mat });
            pushMap(meshesByMatLower, mat.name.toLowerCase(), { mesh, slot: i, mat });
          }
        }
      } else if (mesh.material) {
        const mat = mesh.material;
        if (mat.name) {
          pushMap(meshesByMatName, mat.name, { mesh, slot: -1, mat });
          pushMap(meshesByMatLower, mat.name.toLowerCase(), { mesh, slot: -1, mat });
        }
      }
    });

    const findNodes = (name: string): THREE.Object3D[] => {
      const exact = nodesByName.get(name);
      if (exact && exact.length > 0) return exact;
      for (const k of extNodeNameKeys(name)) {
        const hit = nodesByLower.get(k);
        if (hit && hit.length > 0) return hit;
      }
      return [];
    };

    const findMaterialSlots = (name: string): { mesh: THREE.Mesh; slot: number; mat: THREE.Material }[] => {
      const exact = meshesByMatName.get(name);
      if (exact && exact.length > 0) return exact;
      return meshesByMatLower.get(name.toLowerCase()) ?? [];
    };

    let anyFound = false;

    // 1. Custom paint, glass, exhaust heating, reflection boost & dynamic adjustments
    if (extFx.materialFx && extFx.materialFx.length > 0) {
      // Pre-scan which materials need MeshPhysicalMaterial so multiple entries sharing one material
      // never create a superseded intermediate MeshStandardMaterial clone.
      const physicalMatNames = new Set<string>();
      for (const entry of extFx.materialFx) {
        if (entry.material && this.entryNeedsPhysical(entry)) {
          physicalMatNames.add(entry.material.toLowerCase());
        }
      }
      for (const entry of extFx.materialFx) {
        if (!entry.material) continue;
        const slots = findMaterialSlots(entry.material);
        if (slots.length === 0) continue;
        const upgradePhysical = physicalMatNames.has(entry.material.toLowerCase());
        if (this.setupMaterialFxEntry(entry, slots, upgradePhysical, rootInvWorld)) {
          anyFound = true;
        }
      }
    }

    // 2. Brake disc thermal glow (front & rear, per corner FL/FR/RL/RR)
    if (extFx.brakeDiscs) {
      const axleMidZ = this.estimateAxleMidZ(root, allMeshes, rootInvWorld);
      const hasBothAxles = !!(extFx.brakeDiscs.front && extFx.brakeDiscs.rear);
      const boundDiscKeys = new Set<string>();
      if (extFx.brakeDiscs.front) {
        if (
          this.setupBrakeAxle(
            extFx.brakeDiscs.front,
            true,
            hasBothAxles,
            axleMidZ,
            root,
            rootInvWorld,
            findNodes,
            findMaterialSlots,
            boundDiscKeys,
          )
        ) {
          anyFound = true;
        }
      }
      if (extFx.brakeDiscs.rear) {
        if (
          this.setupBrakeAxle(
            extFx.brakeDiscs.rear,
            false,
            hasBothAxles,
            axleMidZ,
            root,
            rootInvWorld,
            findNodes,
            findMaterialSlots,
            boundDiscKeys,
          )
        ) {
          anyFound = true;
        }
      }
    }

    // 3. Tyre visual FX (compound meshes, dynamic dirt/wear/wet, spikes)
    if (extFx.tyresFx) {
      if (this.setupTyresFx(extFx.tyresFx, findNodes)) {
        anyFound = true;
      }
    }

    this.found = anyFound;
  }

  // -------------------------------------------------------------------------
  // Material cloning & slot assignment helpers
  // -------------------------------------------------------------------------

  private setMeshSlotMaterial(mesh: THREE.Mesh, slot: number, replacement: THREE.Material): void {
    if (!this.origMeshMaterials.has(mesh)) {
      this.origMeshMaterials.set(mesh, mesh.material);
      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.slice();
      }
    }
    if (slot < 0) {
      mesh.material = replacement;
    } else if (Array.isArray(mesh.material)) {
      mesh.material[slot] = replacement;
    }
  }

  private getOrCreateFxMaterial(
    origMat: THREE.MeshStandardMaterial,
    upgradePhysical: boolean,
  ): THREE.MeshStandardMaterial {
    const existing = this.fxCloneByOrig.get(origMat);
    if (existing) return existing;
    const cloned = upgradePhysical ? toPhysical(origMat) : origMat.clone();
    cloned.userData = { ...origMat.userData, __extMaterialsClone: true };
    this.ownedClones.add(cloned);
    this.fxCloneByOrig.set(origMat, cloned);
    return cloned;
  }

  private createUniqueClone(mat: THREE.MeshStandardMaterial, upgradePhysical = false): THREE.MeshStandardMaterial {
    const cloned = upgradePhysical ? toPhysical(mat) : mat.clone();
    cloned.userData = { ...mat.userData, __extMaterialsClone: true };
    this.ownedClones.add(cloned);
    return cloned;
  }

  /** Returns all per-rig cloned/upgraded materials owned by this controller (so skin slots preserve them in place) */
  getOwnedMaterials(): ReadonlySet<THREE.Material> {
    return this.ownedClones;
  }

  // -------------------------------------------------------------------------
  // Subsystem 1: Custom Paint, Glass, Exhaust Heating & Dynamic Adjustments
  // -------------------------------------------------------------------------

  private entryNeedsPhysical(entry: ExtMaterialFxEntry): boolean {
    const kind = entry.kind;
    return (
      kind === "carpaint_metallic" ||
      kind === "carpaint_pearl" ||
      kind === "carpaint_chameleon" ||
      kind === "carpaint_rainbow" ||
      kind === "carpaint_chrome" ||
      kind === "carpaint_matte" ||
      kind === "carpaint_solid" ||
      kind === "glass" ||
      kind === "photoelastic_glass" ||
      entry.clearcoat !== undefined ||
      entry.iridescence !== undefined ||
      entry.coloredSpecular !== undefined
    );
  }

  private setupMaterialFxEntry(
    entry: ExtMaterialFxEntry,
    slots: { mesh: THREE.Mesh; slot: number; mat: THREE.Material }[],
    upgradePhysical: boolean,
    rootInvWorld: THREE.Matrix4,
  ): boolean {
    const kind = entry.kind;
    const processedClones = new Set<THREE.MeshStandardMaterial>();
    const firstMeshByClone = new Map<THREE.MeshStandardMaterial, THREE.Mesh>();

    for (const s of slots) {
      if (!isStandardMaterial(s.mat)) continue;
      const cloned = this.getOrCreateFxMaterial(s.mat, upgradePhysical);
      this.setMeshSlotMaterial(s.mesh, s.slot, cloned);
      processedClones.add(cloned);
      if (!firstMeshByClone.has(cloned)) {
        firstMeshByClone.set(cloned, s.mesh);
      }
    }

    if (processedClones.size === 0) return false;

    for (const mat of processedClones) {
      this.applyMaterialFxProperties(mat, entry);

      // Paint micro-flake & view-angle colour shift hook
      if (
        kind === "carpaint_metallic" ||
        kind === "carpaint_pearl" ||
        kind === "carpaint_chameleon" ||
        kind === "carpaint_rainbow"
      ) {
        this.installPaintShaderHook(mat, entry);
      }

      // Exhaust pipe heating glow hook
      if (kind === "exhaust_heating" && entry.heating) {
        const sampleMesh = firstMeshByClone.get(mat);
        this.installExhaustHeatHook(mat, entry, sampleMesh, rootInvWorld);
      }

      // Dynamic material adjustments
      if (entry.adjustments && entry.adjustments.length > 0) {
        for (const adj of entry.adjustments) {
          this.registerDynamicAdjustment(mat, adj);
        }
      }

      mat.needsUpdate = true;
    }

    return true;
  }

  private applyMaterialFxProperties(mat: THREE.MeshStandardMaterial, entry: ExtMaterialFxEntry): void {
    const phys = isPhysicalMaterial(mat) ? mat : null;
    const kind = entry.kind;

    switch (kind) {
      case "carpaint_metallic":
      case "carpaint_pearl":
      case "carpaint_chameleon":
      case "carpaint_rainbow": {
        if (!mat.metalnessMap) {
          mat.metalness = Math.max(mat.metalness, kind === "carpaint_metallic" ? 0.45 : 0.35);
        }
        if (!mat.roughnessMap) {
          mat.roughness = Math.min(mat.roughness, 0.32);
        }
        if (phys) {
          phys.clearcoat = clamp01(entry.clearcoat ?? (kind === "carpaint_metallic" ? 0.85 : 0.95));
          phys.clearcoatRoughness = clamp01(entry.clearcoatRoughness ?? 0.08);
          if (kind === "carpaint_pearl") {
            phys.iridescence = clamp01(entry.iridescence ?? 0.45);
            phys.iridescenceIOR = 1.35;
            phys.iridescenceThicknessMinimum = 180;
            phys.iridescenceThicknessMaximum = 420;
          } else if (kind === "carpaint_chameleon") {
            phys.iridescence = clamp01(entry.iridescence ?? 0.85);
            phys.iridescenceIOR = 1.5;
            phys.iridescenceThicknessMinimum = 200;
            phys.iridescenceThicknessMaximum = 560;
          } else if (kind === "carpaint_rainbow") {
            phys.iridescence = clamp01(entry.iridescence ?? 1.0);
            phys.iridescenceIOR = 1.65;
            phys.iridescenceThicknessMinimum = 120;
            phys.iridescenceThicknessMaximum = 720;
          } else if (entry.iridescence !== undefined && entry.iridescence > 0) {
            phys.iridescence = clamp01(entry.iridescence);
            phys.iridescenceIOR = 1.3;
          }
          if (entry.coloredSpecular && entry.coloredSpecular > 0 && !phys.specularColorMap) {
            const w = clamp01(entry.coloredSpecular);
            phys.specularColor.setRGB(
              lerp(1, mat.color.r, w),
              lerp(1, mat.color.g, w),
              lerp(1, mat.color.b, w),
            );
          }
        }
        break;
      }

      case "carpaint_chrome": {
        if (!mat.metalnessMap) mat.metalness = 0.96;
        if (!mat.roughnessMap) mat.roughness = Math.min(mat.roughness, 0.06);
        mat.envMapIntensity = Math.max(mat.envMapIntensity || 1, 1.6);
        if (phys) {
          phys.clearcoat = clamp01(entry.clearcoat ?? 0.25);
          phys.clearcoatRoughness = clamp01(entry.clearcoatRoughness ?? 0.04);
        }
        break;
      }

      case "carpaint_matte": {
        if (!mat.roughnessMap) mat.roughness = Math.max(mat.roughness, 0.58);
        if (phys) {
          phys.clearcoat = clamp01(entry.clearcoat ?? 0.08);
          phys.clearcoatRoughness = clamp01(entry.clearcoatRoughness ?? 0.45);
          phys.sheen = 0.18;
          phys.sheenRoughness = 0.65;
          phys.sheenColor.copy(mat.color);
        }
        break;
      }

      case "carpaint_solid": {
        if (phys) {
          phys.clearcoat = clamp01(entry.clearcoat ?? 0.9);
          phys.clearcoatRoughness = clamp01(entry.clearcoatRoughness ?? 0.08);
        }
        break;
      }

      case "glass":
      case "photoelastic_glass": {
        if (entry.tintColor) {
          mat.color.setRGB(entry.tintColor[0], entry.tintColor[1], entry.tintColor[2]);
        }
        mat.transparent = true;
        if (entry.opacity !== undefined) {
          mat.opacity = clamp01(entry.opacity);
        } else if (mat.opacity >= 0.99) {
          mat.opacity = 0.28;
        }
        mat.depthWrite = false;
        if (!mat.metalnessMap) mat.metalness = 0;
        if (!mat.roughnessMap) mat.roughness = Math.min(mat.roughness, 0.06);
        if (phys) {
          phys.clearcoat = clamp01(entry.clearcoat ?? 1.0);
          phys.clearcoatRoughness = clamp01(entry.clearcoatRoughness ?? 0.03);
          phys.reflectivity = 0.9;
          phys.ior = 1.52;
          if (kind === "photoelastic_glass") {
            phys.iridescence = clamp01(entry.iridescence ?? 0.35);
            phys.iridescenceIOR = 1.48;
            phys.iridescenceThicknessMinimum = 260;
            phys.iridescenceThicknessMaximum = 640;
          }
        }
        break;
      }

      default: {
        if (entry.tintColor) {
          mat.color.setRGB(entry.tintColor[0], entry.tintColor[1], entry.tintColor[2]);
        }
        if (entry.opacity !== undefined) {
          mat.opacity = clamp01(entry.opacity);
          if (mat.opacity < 0.995) mat.transparent = true;
        }
        if (phys) {
          if (entry.clearcoat !== undefined) phys.clearcoat = clamp01(entry.clearcoat);
          if (entry.clearcoatRoughness !== undefined) phys.clearcoatRoughness = clamp01(entry.clearcoatRoughness);
          if (entry.iridescence !== undefined) phys.iridescence = clamp01(entry.iridescence);
        }
        break;
      }
    }

    if (entry.reflectionBoost !== undefined && Number.isFinite(entry.reflectionBoost) && entry.reflectionBoost > 0) {
      const baseEnv = mat.envMapIntensity > 0 ? mat.envMapIntensity : 1;
      mat.envMapIntensity = clamp(baseEnv * entry.reflectionBoost, 0.1, 4.0);
    }
  }

  /**
   * WebGL only: a GLSL patch (onBeforeCompile), which WebGPU's node materials never run, so Ultra draws the paint
   * without the flakes / colour shift (no node twin in node-patches.ts yet). The patch is in place before the loading's
   * precompile, so WebGL builds it with the rest.
   */
  private installPaintShaderHook(mat: THREE.MeshStandardMaterial, entry: ExtMaterialFxEntry): void {
    const kind = entry.kind;
    const defaultFlakes = kind === "carpaint_metallic" ? 0.55 : kind === "carpaint_pearl" ? 0.35 : 0.45;
    const flakeIntensity = this.opponent ? 0 : clamp01(entry.flakes ?? defaultFlakes);
    const flakeScale = entry.flakeScale && entry.flakeScale > 0 ? entry.flakeScale : 1.0;
    const isRainbow = kind === "carpaint_rainbow";
    const hasShift = !!entry.shiftColor || isRainbow;
    const shiftColor = entry.shiftColor
      ? new THREE.Vector3(entry.shiftColor[0], entry.shiftColor[1], entry.shiftColor[2])
      : new THREE.Vector3(1, 1, 1);
    const shiftStrength = hasShift
      ? clamp01(entry.iridescence ?? (isRainbow ? 0.8 : kind === "carpaint_chameleon" ? 0.7 : 0.45))
      : 0;

    if (flakeIntensity <= 0.001 && shiftStrength <= 0.001) return;

    const ud = (mat.userData ??= {});
    if (ud._extPaintHooked) return;
    ud._extPaintHooked = true;

    const uniforms: Record<string, THREE.IUniform> = {
      uExtFlakeIntensity: { value: flakeIntensity },
      uExtFlakeScale: { value: flakeScale },
      uExtShiftColor: { value: shiftColor },
      uExtShiftStrength: { value: shiftStrength },
      uExtRainbow: { value: isRainbow ? 1.0 : 0.0 },
    };

    const prevCompile = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey.bind(mat);
    const label = `${mat.name || "carpaint"} ext-paint`;

    mat.onBeforeCompile = (shader, renderer) => {
      prevCompile?.call(mat, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = patchShader(shader.vertexShader, PAINT_VERTEX_PATCHES, label);
      shader.fragmentShader = patchShader(shader.fragmentShader, PAINT_FRAGMENT_PATCHES, label);
    };
    mat.customProgramCacheKey = () => `${prevKey()}|ext-paint-v1`;
  }

  /** WebGL only, as the paint's patch above: Ultra draws the pipes without the heat glow */
  private installExhaustHeatHook(
    mat: THREE.MeshStandardMaterial,
    entry: ExtMaterialFxEntry,
    sampleMesh: THREE.Mesh | undefined,
    rootInvWorld: THREE.Matrix4,
  ): void {
    const h = entry.heating;
    if (!h) return;

    const ud = (mat.userData ??= {});
    if (ud._extHeatHooked) return;
    ud._extHeatHooked = true;

    // Position is authored in CAR/root space; convert into mesh-local space when safe for X symmetry
    const heatPos = new THREE.Vector3(h.position[0], h.position[1], h.position[2]);
    if (sampleMesh) {
      _scratchMat4.multiplyMatrices(rootInvWorld, sampleMesh.matrixWorld);
      const relX = _scratchMat4.elements[12];
      if (!h.mirrorX || Math.abs(relX) < 1e-3) {
        _scratchInvMat4.copy(_scratchMat4).invert();
        heatPos.applyMatrix4(_scratchInvMat4);
      }
    }

    const areaScale = h.areaScale
      ? new THREE.Vector3(
          Math.max(0.01, Math.abs(h.areaScale[0])),
          Math.max(0.01, Math.abs(h.areaScale[1])),
          Math.max(0.01, Math.abs(h.areaScale[2])),
        )
      : new THREE.Vector3(1, 1, 1);

    const heatUniform: THREE.IUniform<number> = { value: 0 };
    const uniforms: Record<string, THREE.IUniform> = {
      uExtHeat: heatUniform,
      uExtHeatPos: { value: heatPos },
      uExtHeatRadius: { value: Math.max(0, h.innerRadiusM) },
      uExtHeatInvThick: { value: Math.max(0, h.thicknessInv) },
      uExtHeatSymX: { value: h.mirrorX ? 1.0 : 0.0 },
      uExtHeatTint: { value: Number.isFinite(h.tint) ? h.tint : 0.5 },
      uExtHeatAreaScale: { value: areaScale },
    };

    const prevCompile = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey.bind(mat);
    const label = `${mat.name || "exhaust"} ext-exhaust-heat`;

    mat.onBeforeCompile = (shader, renderer) => {
      prevCompile?.call(mat, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = patchShader(shader.vertexShader, EXHAUST_HEAT_VERTEX_PATCHES, label);
      shader.fragmentShader = patchShader(shader.fragmentShader, EXHAUST_HEAT_FRAGMENT_PATCHES, label);
    };
    mat.customProgramCacheKey = () => `${prevKey()}|ext-exhaust-heat-v1`;

    this.exhaustBindings.push({
      uniform: heatUniform,
      tempMinC: Number.isFinite(h.tempMinC) ? h.tempMinC : 350,
      tempMaxC: Number.isFinite(h.tempMaxC) && h.tempMaxC > (h.tempMinC ?? 350) ? h.tempMaxC : 850,
    });
  }

  private registerDynamicAdjustment(
    mat: THREE.MeshStandardMaterial,
    adj: NonNullable<ExtMaterialFxEntry["adjustments"]>[number],
  ): void {
    const toRgb = (v: number | RGB3 | undefined, fallback: RGB3): RGB3 => {
      if (Array.isArray(v)) return [v[0], v[1], v[2]];
      if (typeof v === "number" && Number.isFinite(v)) return [v, v, v];
      return fallback;
    };
    const toScalar = (v: number | RGB3 | undefined, fallback: number): number => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (Array.isArray(v)) return (v[0] + v[1] + v[2]) / 3;
      return fallback;
    };

    let baseRgb: RGB3 = [0, 0, 0];
    let baseScalar = 0;

    switch (adj.property) {
      case "emissive": {
        const mult = mat.emissiveIntensity;
        baseRgb = [mat.emissive.r * mult, mat.emissive.g * mult, mat.emissive.b * mult];
        break;
      }
      case "color":
        baseRgb = [mat.color.r, mat.color.g, mat.color.b];
        break;
      case "opacity":
        baseScalar = mat.opacity;
        break;
      case "roughness":
        baseScalar = mat.roughness;
        break;
      case "metalness":
        baseScalar = mat.metalness;
        break;
    }

    const onScalar = toScalar(adj.value, baseScalar);
    const offScalar = toScalar(adj.offValue, baseScalar);
    // A material that may fade is blended from the start: turning `transparent` on mid-drive builds its program again
    if (adj.property === "opacity" && Math.min(onScalar, offScalar) < 0.995 && !mat.transparent) {
      mat.transparent = true;
      mat.depthWrite = false;
      mat.needsUpdate = true;
    }
    this.adjustmentBindings.push({
      material: mat,
      source: adj.source,
      property: adj.property,
      onRgb: toRgb(adj.value, baseRgb),
      offRgb: toRgb(adj.offValue, baseRgb),
      onScalar,
      offScalar,
      lagS: adj.lagS && adj.lagS > 0 ? adj.lagS : 0,
      current: 0,
      initialized: false,
    });
  }

  // -------------------------------------------------------------------------
  // Subsystem 2: Brake Disc Thermal Glow
  // -------------------------------------------------------------------------

  private estimateAxleMidZ(root: THREE.Object3D, allMeshes: THREE.Mesh[], rootInvWorld: THREE.Matrix4): number {
    const wc = (root.userData as { wheelCentres?: Record<string, [number, number, number]> } | undefined)?.wheelCentres;
    if (wc) {
      let sum = 0;
      let count = 0;
      for (const key of ["WHEEL_LF", "WHEEL_RF", "WHEEL_LR", "WHEEL_RR"]) {
        const pt = wc[key];
        if (Array.isArray(pt) && Number.isFinite(pt[2])) {
          sum += pt[2];
          count++;
        }
      }
      if (count >= 2) return sum / count;
    }
    // Fallback: midpoint of wheel node positions if present, else 0
    let zSum = 0;
    let zCount = 0;
    for (const m of allMeshes) {
      if (/^WHEEL_[LR][FR]/i.test(m.name)) {
        _scratchVec.setFromMatrixPosition(m.matrixWorld).applyMatrix4(rootInvWorld);
        zSum += _scratchVec.z;
        zCount++;
      }
    }
    return zCount >= 2 ? zSum / zCount : 0;
  }

  private inferMeshCorner(
    mesh: THREE.Mesh,
    isFrontAxle: boolean,
    root: THREE.Object3D,
    rootInvWorld: THREE.Matrix4,
  ): 0 | 1 | 2 | 3 | -1 | -2 {
    // 1. Check node and ancestor names for explicit corner tags (LF/FL, RF/FR, LR/RL, RR)
    let cur: THREE.Object3D | null = mesh;
    while (cur && cur !== root) {
      const n = cur.name.toUpperCase();
      if (/(?:^|[_-])(?:LF|FL)(?:$|[_-])|WHEEL_LF|HUB_LF|DISC_LF/.test(n)) return 0;
      if (/(?:^|[_-])(?:RF|FR)(?:$|[_-])|WHEEL_RF|HUB_RF|DISC_RF/.test(n)) return 1;
      if (/(?:^|[_-])(?:LR|RL)(?:$|[_-])|WHEEL_LR|HUB_LR|DISC_LR/.test(n)) return 2;
      if (/(?:^|[_-])RR(?:$|[_-])|WHEEL_RR|HUB_RR|DISC_RR/.test(n)) return 3;
      cur = cur.parent;
    }

    // 2. Fall back to mesh geometric centre in root space (+X = left, -X = right)
    const geom = mesh.geometry;
    if (geom) {
      if (!geom.boundingBox) geom.computeBoundingBox();
      if (geom.boundingBox) {
        geom.boundingBox.getCenter(_scratchVec);
        _scratchVec.applyMatrix4(mesh.matrixWorld).applyMatrix4(rootInvWorld);
        if (Math.abs(_scratchVec.x) > 0.08) {
          const isLeft = _scratchVec.x > 0;
          return isFrontAxle ? (isLeft ? 0 : 1) : isLeft ? 2 : 3;
        }
      }
    }
    return isFrontAxle ? -1 : -2;
  }

  private inferMeshIsFront(
    mesh: THREE.Mesh,
    axleMidZ: number,
    root: THREE.Object3D,
    rootInvWorld: THREE.Matrix4,
  ): boolean | null {
    let cur: THREE.Object3D | null = mesh;
    while (cur && cur !== root) {
      const n = cur.name.toUpperCase();
      if (/(?:^|[_-])(?:LF|RF|FL|FR|FRONT)(?:$|[_-])|WHEEL_[LR]F|HUB_[LR]F/.test(n)) return true;
      if (/(?:^|[_-])(?:LR|RR|RL|REAR)(?:$|[_-])|WHEEL_[LR]R|HUB_[LR]R/.test(n)) return false;
      cur = cur.parent;
    }
    const geom = mesh.geometry;
    if (geom) {
      if (!geom.boundingBox) geom.computeBoundingBox();
      if (geom.boundingBox) {
        geom.boundingBox.getCenter(_scratchVec);
        _scratchVec.applyMatrix4(mesh.matrixWorld).applyMatrix4(rootInvWorld);
        if (Math.abs(_scratchVec.z - axleMidZ) > 0.15) {
          return _scratchVec.z >= axleMidZ;
        }
      }
    }
    return null;
  }

  private setupBrakeAxle(
    cfg: ExtBrakeDiscAxleConfig,
    isFront: boolean,
    hasBothAxles: boolean,
    axleMidZ: number,
    root: THREE.Object3D,
    rootInvWorld: THREE.Matrix4,
    findNodes: (name: string) => THREE.Object3D[],
    findMaterialSlots: (name: string) => { mesh: THREE.Mesh; slot: number; mat: THREE.Material }[],
    boundDiscKeys: Set<string>,
  ): boolean {
    const candidateSlots: { mesh: THREE.Mesh; slot: number; mat: THREE.MeshStandardMaterial; explicitNode: boolean }[] =
      [];

    // Match explicit node names (traversing subtrees if a node is a Group)
    for (const nodeName of cfg.nodes) {
      for (const obj of findNodes(nodeName)) {
        obj.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (!mesh.isMesh) return;
          if (Array.isArray(mesh.material)) {
            for (let i = 0; i < mesh.material.length; i++) {
              const m = mesh.material[i];
              if (isStandardMaterial(m)) {
                candidateSlots.push({ mesh, slot: i, mat: m, explicitNode: true });
              }
            }
          } else if (isStandardMaterial(mesh.material)) {
            candidateSlots.push({ mesh, slot: -1, mat: mesh.material, explicitNode: true });
          }
        });
      }
    }

    // Match material names
    for (const matName of cfg.materials) {
      for (const s of findMaterialSlots(matName)) {
        if (!isStandardMaterial(s.mat)) continue;
        // When both axles share a material name, filter material-only matches to this axle
        if (hasBothAxles) {
          const inferredFront = this.inferMeshIsFront(s.mesh, axleMidZ, root, rootInvWorld);
          if (inferredFront !== null && inferredFront !== isFront) continue;
        }
        candidateSlots.push({ mesh: s.mesh, slot: s.slot, mat: s.mat, explicitNode: false });
      }
    }

    if (candidateSlots.length === 0) return false;

    const minC = Number.isFinite(cfg.glowMinTempC) ? cfg.glowMinTempC : 350;
    const maxC = Number.isFinite(cfg.glowMaxTempC) && cfg.glowMaxTempC > minC ? cfg.glowMaxTempC : minC + 500;
    const glowMult = Number.isFinite(cfg.glowMult) && cfg.glowMult >= 0 ? cfg.glowMult : 5.0;
    const ceramic = !!cfg.ceramic;

    // Group by (corner, original material) so each corner gets its own independent disc material clone
    const cloneByCornerAndMat = new Map<string, THREE.MeshStandardMaterial>();
    let boundCount = 0;

    for (const c of candidateSlots) {
      const slotKey = `${c.mesh.uuid}:${c.slot}`;
      if (boundDiscKeys.has(slotKey)) continue;
      boundDiscKeys.add(slotKey);

      const corner = this.inferMeshCorner(c.mesh, isFront, root, rootInvWorld);
      // Read the mesh's current material (may already be an fx clone if materialFx touched it)
      const currentMat = (
        c.slot < 0 ? c.mesh.material : Array.isArray(c.mesh.material) ? c.mesh.material[c.slot] : c.mat
      ) as THREE.MeshStandardMaterial;
      if (!isStandardMaterial(currentMat)) continue;

      const groupKey = `${corner}:${currentMat.uuid}`;
      let discClone = cloneByCornerAndMat.get(groupKey);
      if (!discClone) {
        discClone = this.createUniqueClone(currentMat);
        cloneByCornerAndMat.set(groupKey, discClone);
        const hasBaseEmissive = discClone.emissive.r + discClone.emissive.g + discClone.emissive.b > 1e-5;
        this.brakeBindings.push({
          material: discClone,
          corner,
          minC,
          maxC,
          glowMult,
          ceramic,
          baseEmissiveR: discClone.emissive.r,
          baseEmissiveG: discClone.emissive.g,
          baseEmissiveB: discClone.emissive.b,
          baseEmissiveIntensity: hasBaseEmissive ? discClone.emissiveIntensity : 0,
          smoothedTempC: 25,
          lastIntensity: -1,
        });
      }
      this.setMeshSlotMaterial(c.mesh, c.slot, discClone);
      boundCount++;
    }

    return boundCount > 0;
  }

  // -------------------------------------------------------------------------
  // Subsystem 3: Tyre Visual FX
  // -------------------------------------------------------------------------

  private setupTyresFx(
    cfg: NonNullable<CarExtFx["tyresFx"]>,
    findNodes: (name: string) => THREE.Object3D[],
  ): boolean {
    let anyFound = false;

    // 3a. Per-compound mesh visibility
    const seenCompoundObjs = new Set<THREE.Object3D>();
    if (cfg.allCompoundMeshes) {
      for (const name of cfg.allCompoundMeshes) {
        for (const obj of findNodes(name)) {
          if (!seenCompoundObjs.has(obj)) {
            seenCompoundObjs.add(obj);
            this.allCompoundObjects.push(obj);
            if (!this.origVisibility.has(obj)) this.origVisibility.set(obj, obj.visible);
          }
        }
      }
    }

    if (cfg.compoundMeshes) {
      for (const [rawKey, nodeNames] of Object.entries(cfg.compoundMeshes)) {
        const normKey = normalizeCompoundKey(rawKey);
        if (!normKey || !Array.isArray(nodeNames)) continue;
        let bucket = this.compoundObjectsByKey.get(normKey);
        if (!bucket) {
          bucket = [];
          this.compoundObjectsByKey.set(normKey, bucket);
        }
        for (const name of nodeNames) {
          for (const obj of findNodes(name)) {
            if (!bucket.includes(obj)) bucket.push(obj);
            if (!seenCompoundObjs.has(obj)) {
              seenCompoundObjs.add(obj);
              this.allCompoundObjects.push(obj);
              if (!this.origVisibility.has(obj)) this.origVisibility.set(obj, obj.visible);
            }
          }
        }
      }
    }
    if (this.allCompoundObjects.length > 0) anyFound = true;

    // 3b. Ice/snow spike meshes
    if (cfg.spikeNodes && cfg.spikeNodes.length > 0) {
      const seenSpikes = new Set<THREE.Object3D>();
      for (const name of cfg.spikeNodes) {
        for (const obj of findNodes(name)) {
          if (seenSpikes.has(obj)) continue;
          seenSpikes.add(obj);
          this.spikeObjects.push(obj);
          if (!this.origVisibility.has(obj)) this.origVisibility.set(obj, obj.visible);
          // Default spikes hidden on dry tarmac unless winter/spiked compound is selected
          obj.visible = false;
        }
      }
      if (this.spikeObjects.length > 0) anyFound = true;
    }

    // 3c. Dynamic per-corner tyre dirt, wear, graining/blistering & wet sheen
    for (let corner = 0 as 0 | 1 | 2 | 3; corner < 4; corner = (corner + 1) as 0 | 1 | 2 | 3) {
      const nodeName = TYRE_CORNER_NODES[corner];
      const matches = findNodes(nodeName);
      if (matches.length === 0) continue;

      const cornerCloneByMat = new Map<THREE.Material, THREE.MeshStandardMaterial>();
      const boundInPlace = new Set<THREE.Material>();

      for (const target of matches) {
        target.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (!mesh.isMesh) return;

          const handleSlot = (mat: THREE.Material, slot: number): void => {
            if (!isStandardMaterial(mat)) return;

            if (hasTyreDeformationHook(mat)) {
              // Already cloned per-rig by installTyreDeformation: mutate color/roughness directly
              if (boundInPlace.has(mat)) return;
              boundInPlace.add(mat);
              this.pushTyreBinding(mat, corner, true);
              anyFound = true;
              return;
            }

            // No deformation hook: clone per corner so shared template materials stay untouched
            let clone = cornerCloneByMat.get(mat);
            if (!clone) {
              clone = this.createUniqueClone(mat);
              cornerCloneByMat.set(mat, clone);
              this.pushTyreBinding(clone, corner, false);
              anyFound = true;
            }
            this.setMeshSlotMaterial(mesh, slot, clone);
          };

          if (Array.isArray(mesh.material)) {
            for (let i = 0; i < mesh.material.length; i++) {
              const m = mesh.material[i];
              if (m) handleSlot(m, i);
            }
          } else if (mesh.material) {
            handleSlot(mesh.material, -1);
          }
        });
      }
    }

    return anyFound;
  }

  private pushTyreBinding(mat: THREE.MeshStandardMaterial, corner: 0 | 1 | 2 | 3, inPlace: boolean): void {
    const phys = isPhysicalMaterial(mat) ? mat : null;
    this.tyreBindings.push({
      material: mat,
      inPlace,
      corner,
      baseColorR: mat.color.r,
      baseColorG: mat.color.g,
      baseColorB: mat.color.b,
      baseRoughness: mat.roughness,
      baseClearcoat: phys ? phys.clearcoat : 0,
      baseClearcoatRoughness: phys ? phys.clearcoatRoughness : 0.3,
      baseEnvMapIntensity: mat.envMapIntensity > 0 ? mat.envMapIntensity : 1,
      lastDirty: -1,
      lastWear: -1,
      lastWet: -1,
    });
  }

  // -------------------------------------------------------------------------
  // Public runtime API
  // -------------------------------------------------------------------------

  /** Toggles per-compound tyre meshes and winter spike nodes when configured in `extFx.tyresFx`. */
  setCompound(compound: TireCompound): void {
    if (this.disposed) return;

    if (this.allCompoundObjects.length > 0 && this.compoundObjectsByKey.size > 0) {
      const order = COMPOUND_FALLBACKS[compound] ?? [compound];
      let visibleList: THREE.Object3D[] | undefined;
      for (const candidate of order) {
        const list = this.compoundObjectsByKey.get(candidate);
        if (list && list.length > 0) {
          visibleList = list;
          break;
        }
      }
      if (visibleList && visibleList.length > 0) {
        const visibleSet = new Set(visibleList);
        // Never hide a deformable WHEEL_xx_TYRE mesh unless a replacement tyre mesh is becoming visible
        const hasReplacementMesh = visibleList.some((o) => !/^WHEEL_(LF|RF|LR|RR)_TYRE$/i.test(o.name));
        for (let i = 0; i < this.allCompoundObjects.length; i++) {
          const obj = this.allCompoundObjects[i];
          if (/^WHEEL_(LF|RF|LR|RR)_TYRE$/i.test(obj.name) && !hasReplacementMesh && !visibleSet.has(obj)) {
            continue;
          }
          obj.visible = visibleSet.has(obj);
        }
      }
    }

    if (this.spikeObjects.length > 0) {
      const showSpikes = this.spikesForWinterWet && compound === "wet";
      for (let i = 0; i < this.spikeObjects.length; i++) {
        this.spikeObjects[i].visible = showSpikes;
      }
    }
  }

  /** Explicitly toggles ice/snow spike nodes if present. */
  setSpikesVisible(visible: boolean): void {
    if (this.disposed) return;
    for (let i = 0; i < this.spikeObjects.length; i++) {
      this.spikeObjects[i].visible = visible;
    }
  }

  /** Allocation-free per-frame update for exhaust heat, dynamic material adjustments, brake glow, and tyre FX. */
  update(telemetry: CarTelemetry, ctx: CarExtFxFrameContext): void {
    if (this.disposed || !this.found) return;
    const dtS = Number.isFinite(ctx.dtS) ? clamp(ctx.dtS, 0, 0.25) : 0;

    // 1. Exhaust pipe thermal integration & shader uniform update
    if (this.exhaustBindings.length > 0) {
      this.updateExhaustHeat(telemetry, dtS);
    }

    // 2. Dynamic material adjustments
    if (this.adjustmentBindings.length > 0) {
      this.updateDynamicAdjustments(telemetry, ctx, dtS);
    }

    // 3. Per-corner brake disc thermal blackbody glow
    if (this.brakeBindings.length > 0) {
      this.updateBrakeDiscs(telemetry, dtS);
    }

    // 4. Per-corner tyre dirt, wear/grain/blister & wet sheen
    if (this.tyreBindings.length > 0) {
      this.updateTyreVisuals(telemetry, ctx);
    }
  }

  private updateExhaustHeat(telemetry: CarTelemetry, dtS: number): void {
    const rpm = Number.isFinite(telemetry.rpm) ? Math.max(0, telemetry.rpm) : 0;
    const throttle = Number.isFinite(telemetry.throttle) ? clamp01(telemetry.throttle) : 0;
    const boostBar = Number.isFinite(telemetry.turboBoostBar) ? Math.max(0, telemetry.turboBoostBar) : 0;
    const speedMs = Number.isFinite(telemetry.speedMs) ? Math.max(0, telemetry.speedMs) : 0;

    const rpmNorm = clamp01(rpm / 8500);
    const boostNorm = clamp01(boostBar / 2.2);
    const airflow = clamp01(speedMs / 70);

    const load = clamp01(rpmNorm * (0.25 + 0.75 * throttle) + boostNorm * 0.25 * throttle);
    const baseTempC = rpm > 300 ? 150 : 35;
    const targetTempC = Math.max(35, baseTempC + load * 860 - airflow * 45);

    const tau = targetTempC >= this.exhaustTempC ? 2.8 / (1 + 0.35 * boostNorm) : 7.5 / (1 + 1.8 * airflow);
    if (dtS > 0) {
      const alpha = 1 - Math.exp(-dtS / tau);
      this.exhaustTempC += (targetTempC - this.exhaustTempC) * alpha;
    }

    for (let i = 0; i < this.exhaustBindings.length; i++) {
      const b = this.exhaustBindings[i];
      b.uniform.value = clamp01((this.exhaustTempC - b.tempMinC) / Math.max(1, b.tempMaxC - b.tempMinC));
    }
  }

  private updateDynamicAdjustments(telemetry: CarTelemetry, ctx: CarExtFxFrameContext, dtS: number): void {
    for (let i = 0; i < this.adjustmentBindings.length; i++) {
      const b = this.adjustmentBindings[i];
      const target = evaluateExtSignal(b.source, telemetry, ctx);
      const next = stepLagValue(b.current, target, dtS, b.lagS, b.lagS);
      if (b.initialized && Math.abs(next - b.current) < 1e-4) continue;
      b.current = next;
      b.initialized = true;

      const mat = b.material;
      switch (b.property) {
        case "emissive": {
          const r = lerp(b.offRgb[0], b.onRgb[0], next);
          const g = lerp(b.offRgb[1], b.onRgb[1], next);
          const bl = lerp(b.offRgb[2], b.onRgb[2], next);
          const maxC = Math.max(r, g, bl);
          if (maxC <= 1e-5) {
            mat.emissive.setRGB(0, 0, 0);
            mat.emissiveIntensity = 0;
          } else if (maxC > 1) {
            mat.emissive.setRGB(r / maxC, g / maxC, bl / maxC);
            mat.emissiveIntensity = maxC;
          } else {
            mat.emissive.setRGB(r, g, bl);
            mat.emissiveIntensity = 1;
          }
          break;
        }
        case "color": {
          mat.color.setRGB(
            lerp(b.offRgb[0], b.onRgb[0], next),
            lerp(b.offRgb[1], b.onRgb[1], next),
            lerp(b.offRgb[2], b.onRgb[2], next),
          );
          break;
        }
        case "opacity": {
          const val = clamp01(lerp(b.offScalar, b.onScalar, next));
          mat.opacity = val;
          if (val < 0.995 && !mat.transparent) {
            mat.transparent = true;
            mat.needsUpdate = true;
          }
          break;
        }
        case "roughness": {
          mat.roughness = clamp01(lerp(b.offScalar, b.onScalar, next));
          break;
        }
        case "metalness": {
          mat.metalness = clamp01(lerp(b.offScalar, b.onScalar, next));
          break;
        }
      }
    }
  }

  private updateBrakeDiscs(telemetry: CarTelemetry, dtS: number): void {
    const temps = telemetry.brakeTempsC;
    for (let i = 0; i < this.brakeBindings.length; i++) {
      const b = this.brakeBindings[i];
      let rawTempC = 25;
      if (temps) {
        if (b.corner === -1) {
          const fl = Number.isFinite(temps[0]) ? temps[0] : 25;
          const fr = Number.isFinite(temps[1]) ? temps[1] : 25;
          rawTempC = 0.5 * (fl + fr);
        } else if (b.corner === -2) {
          const rl = Number.isFinite(temps[2]) ? temps[2] : 25;
          const rr = Number.isFinite(temps[3]) ? temps[3] : 25;
          rawTempC = 0.5 * (rl + rr);
        } else {
          const t = temps[b.corner];
          rawTempC = Number.isFinite(t) ? t : 25;
        }
      }

      b.smoothedTempC = stepLagValue(b.smoothedTempC, rawTempC, dtS, 0.06, 0.12);
      const intensity = blackbodyBrakeColor(b.smoothedTempC, b.minC, b.maxC, b.ceramic, _scratchColor);
      if (intensity <= 1e-4) {
        if (b.lastIntensity === 0) continue;
        b.lastIntensity = 0;
        b.material.emissive.setRGB(b.baseEmissiveR, b.baseEmissiveG, b.baseEmissiveB);
        b.material.emissiveIntensity = b.baseEmissiveIntensity;
      } else {
        b.lastIntensity = intensity;
        b.material.emissive.copy(_scratchColor);
        b.material.emissiveIntensity = intensity * b.glowMult;
      }
    }
  }

  private updateTyreVisuals(telemetry: CarTelemetry, ctx: CarExtFxFrameContext): void {
    const rain = Number.isFinite(ctx.rainIntensity) ? clamp01(ctx.rainIntensity) : 0;
    const dirtyArr = telemetry.tireDirtyLevel;
    const wearArr = telemetry.tireWearPct;
    const grainArr = telemetry.tireGrainLevel;
    const blisterArr = telemetry.tireBlisterLevel;

    for (let i = 0; i < this.tyreBindings.length; i++) {
      const b = this.tyreBindings[i];
      const c = b.corner;
      const dirtyRaw = dirtyArr && Number.isFinite(dirtyArr[c]) ? clamp01(dirtyArr[c]) : 0;
      const wearRaw = wearArr && Number.isFinite(wearArr[c]) ? clamp01(wearArr[c] / 100) : 0;
      const grainRaw = grainArr && Number.isFinite(grainArr[c]) ? clamp01(grainArr[c]) : 0;
      const blisterRaw = blisterArr && Number.isFinite(blisterArr[c]) ? clamp01(blisterArr[c]) : 0;

      const dirty = dirtyRaw * this.tyreDirtGain;
      const wear = clamp01(wearRaw * 0.65 + grainRaw * 0.5 + blisterRaw * 0.6) * this.tyreWearGain;
      const wet = rain * this.tyreWetSheen * (1 - dirty * 0.6);

      if (
        Math.abs(dirty - b.lastDirty) < 0.004 &&
        Math.abs(wear - b.lastWear) < 0.004 &&
        Math.abs(wet - b.lastWet) < 0.004
      ) {
        continue;
      }
      b.lastDirty = dirty;
      b.lastWear = wear;
      b.lastWet = wet;

      // Colour modulation: wet darkens rubber, dirt adds dusty brownish darkening, wear adds subtle matte scrub
      const wetDark = 1 - 0.32 * wet;
      let r = b.baseColorR * wetDark;
      let g = b.baseColorG * wetDark;
      let bl = b.baseColorB * wetDark;

      const wearBlend = wear * 0.15 * (1 - 0.6 * wet);
      if (wearBlend > 1e-4) {
        r = lerp(r, 0.25, wearBlend);
        g = lerp(g, 0.25, wearBlend);
        bl = lerp(bl, 0.26, wearBlend);
      }

      const dirtBlend = dirty * 0.55;
      if (dirtBlend > 1e-4) {
        r = lerp(r, 0.38, dirtBlend);
        g = lerp(g, 0.31, dirtBlend);
        bl = lerp(bl, 0.22, dirtBlend);
      }

      const mat = b.material;
      mat.color.setRGB(clamp01(r), clamp01(g), clamp01(bl));

      // Roughness modulation: wear/grain/blister & dirt roughen; wet rain film adds glossy sheen
      let rough = b.baseRoughness + wear * 0.16 + dirty * 0.18;
      rough = lerp(rough, 0.18, wet * 0.85);
      mat.roughness = clamp(rough, 0.14, 0.98);
      mat.envMapIntensity = b.baseEnvMapIntensity * (1 + wet * 0.45);

      if (isPhysicalMaterial(mat)) {
        mat.clearcoat = clamp01(Math.max(b.baseClearcoat, wet * 0.65));
        mat.clearcoatRoughness = lerp(b.baseClearcoatRoughness, 0.12, wet);
      }
    }
  }

  /** Restores all original mesh materials, visibility states, and in-place tyre values, and disposes owned clones. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Restore in-place tyre materials (those owned by tyre deformation hooks)
    for (let i = 0; i < this.tyreBindings.length; i++) {
      const b = this.tyreBindings[i];
      if (!b.inPlace) continue;
      const mat = b.material;
      mat.color.setRGB(b.baseColorR, b.baseColorG, b.baseColorB);
      mat.roughness = b.baseRoughness;
      mat.envMapIntensity = b.baseEnvMapIntensity;
      if (isPhysicalMaterial(mat)) {
        mat.clearcoat = b.baseClearcoat;
        mat.clearcoatRoughness = b.baseClearcoatRoughness;
      }
    }

    // Restore original mesh material slots
    for (const [mesh, orig] of this.origMeshMaterials) {
      mesh.material = orig;
    }
    this.origMeshMaterials.clear();

    // Dispose every cloned / upgraded material created by this instance
    for (const clone of this.ownedClones) {
      clone.dispose();
    }
    this.ownedClones.clear();
    this.fxCloneByOrig.clear();

    // Restore original node visibility
    for (const [obj, vis] of this.origVisibility) {
      obj.visible = vis;
    }
    this.origVisibility.clear();
  }
}
