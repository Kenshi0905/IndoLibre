/**
 * Runtime controller for declarative car extension lighting:
 * - Emissive material channels (`extFx.emissives`) with per-rig material cloning, smooth lag,
 *   blink gating, adaptive ambient/headlight dimming, and tone-mapping-safe HDR emissive scaling
 * - Dynamic lens flare sprites & strictly budgeted extra PointLights (`extFx.lights`) including
 *   mirrorX symmetry and steering-driven cornering lamps
 * - Endurance LED race-position / class / flag / flash panels (`extFx.ledPanels`)
 * - Refracting headlight housing enhancements (`extFx.refractingHeadlights`)
 * - Subtle interior cockpit self-lighting bounce (`extFx.selfLighting`, player car only)
 */
import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import type {
  CarExtFx,
  CarExtFxFrameContext,
  ExtEmissiveEntry,
  ExtLedPanelEntry,
  ExtLightEntry,
  ExtRefractingHeadlightEntry,
  RGB3,
} from "./car-ext-fx-types";
import { evalBlinkGate, evaluateExtSignal, extNodeNameKeys, stepLagValue, type SignalEvalOptions } from "./car-ext-signals";
import { toPhysical } from "./to-physical";
import { cabinBacklightFor } from "./cabin-backlight";

/** Maximum emissive intensity written to MeshStandardMaterial to avoid tone-mapping blowouts */
export const MAX_EXT_EMISSIVE_INTENSITY = 16;
/**
 * The brightest a cockpit lamp (a dash's dial faces, screens, warning and switch lamps) glows in daylight: the level the
 * live screens' pages glow at (steering-display.ts), dimmed at night with them (cabin-backlight.ts). The mods' own levels
 * (3 to 50) are set for their sim's exposure: here they read as white slabs that bloom at night
 */
const CABIN_EMISSIVE_MAX = 1.6;
/**
 * The box round the driver's eye (model metres) whose lamps are the cockpit's: ahead of it to the dash and its screens,
 * behind it to the seat, below to the switch panels, above to the roof and interior mirror, and off the centre line
 */
const CABIN_AHEAD_M = 1.2;
const CABIN_BEHIND_M = 0.7;
const CABIN_BELOW_M = 0.9;
const CABIN_ABOVE_M = 0.45;
const CABIN_HALF_WIDTH_M = 0.8;
/**
 * Strict per-car budget for extra THREE.PointLights (player car only; opponents use 0). Zero for now: three.js counts
 * only visible lights, so a light that comes and goes changes every lit material's program (WebGL) or pipeline (WebGPU)
 * and they are all built again mid-drive. A light kept on at zero intensity would instead cost every lit draw a light.
 * The lamps' own glow (emissives, flares) still shows; the bounce light waits for a fixed-count light slot.
 */
export const MAX_EXT_POINT_LIGHTS = 0;
/** Steering magnitude threshold (|steering| in 0..1) that activates cornering lamps */
export const CORNERING_STEER_THRESHOLD = 0.22;
/** Fallback indicator blink rate (Hz) when a turn-signal light omits blinkHz */
const DEFAULT_TURN_BLINK_HZ = 1.5;

let sharedExtFlareTexture: THREE.CanvasTexture | null = null;

/** Soft radial additive flare texture shared across all CarExtLights instances */
function getExtFlareTexture(): THREE.CanvasTexture | null {
  if (sharedExtFlareTexture) return sharedExtFlareTexture;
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
  sharedExtFlareTexture = tex;
  return tex;
}

function clamp(v: number, lo: number, hi: number): number {
  return v <= lo ? lo : v >= hi ? hi : v;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(x: number, edge0: number, edge1: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function defaultFlareSizeForKind(kind: ExtLightEntry["kind"]): number {
  switch (kind) {
    case "headlight":
      return 0.26;
    case "cornering_left":
    case "cornering_right":
      return 0.22;
    case "brake":
    case "brakedisc":
    case "extra":
      return 0.18;
    case "reverse":
      return 0.16;
    case "turn_left":
    case "turn_right":
      return 0.15;
    case "flame":
      return 0.24;
    case "license_plate":
      return 0.1;
    case "interior":
      return 0;
  }
}

/**
 * The largest flare a light is drawn with (m). The porter takes a mod's specular multiplier for a flare size where it
 * gives none, and three cars' cabin lights came out 2.2-4 m across (the Vantage GTE, the 488 GTE, the Oreca 07): an
 * additive sheet a few centimetres from the driver's eye that turned the cockpit white with the headlights on
 */
export const MAX_EXT_FLARE_M = 0.5;

/**
 * A light inside the cabin: an interior light, or one the porter filed as an extra whose section names the interior
 * (`light_extra_0_gt3_interior_37`)
 */
export function isCabinLight(entry: Pick<ExtLightEntry, "kind" | "id">): boolean {
  return entry.kind === "interior" || /interior|cabin|cockpit/i.test(entry.id);
}

/**
 * The flare a light is drawn with (m; 0: none): its own size or its kind's, never over `MAX_EXT_FLARE_M`, and none for a
 * cabin light (an interior light never has one) or, where the car's own lamps draw them, a headlight or brake light
 */
export function extFlareSizeM(entry: Pick<ExtLightEntry, "kind" | "id" | "flareSizeM">, skipPrimaryFlares: boolean): number {
  if (skipPrimaryFlares && (entry.kind === "headlight" || entry.kind === "brake")) return 0;
  if (isCabinLight(entry)) return 0;
  return Math.min(MAX_EXT_FLARE_M, Math.max(0, entry.flareSizeM ?? defaultFlareSizeForKind(entry.kind)));
}

function setNormalizedColor(target: THREE.Color, rgb: RGB3, maxGain = 1): void {
  const r = Math.max(0, rgb[0]);
  const g = Math.max(0, rgb[1]);
  const b = Math.max(0, rgb[2]);
  const peak = Math.max(r, g, b);
  if (peak <= 1e-5) {
    target.setRGB(1, 1, 1);
    return;
  }
  const scale = peak > maxGain ? maxGain / peak : 1;
  target.setRGB(r * scale, g * scale, b * scale);
}

interface ScannedSlot {
  mesh: THREE.Mesh;
  index: number | null;
  original: THREE.MeshStandardMaterial;
  nodeNamesLower: Set<string>;
  matNameLower: string;
  bindings: string[];
  needsPhysicalLens: boolean;
  /** In the cockpit round the driver's eye (`CarExtLightsOptions.cabinEye`) */
  cabin: boolean;
}

interface ReplacedMaterialSlot {
  mesh: THREE.Mesh;
  index: number | null;
  original: THREE.MeshStandardMaterial;
  clone: THREE.MeshStandardMaterial;
}

interface ManagedEmissiveMat {
  mat: THREE.MeshStandardMaterial;
  /** False when mutating an existing per-rig clone (e.g. from CarExtMaterials) in place */
  owned: boolean;
  origEmissive: THREE.Color;
  origEmissiveIntensity: number;
  origEmissiveMap: THREE.Texture | null;
  accR: number;
  accG: number;
  accB: number;
  touched: boolean;
  /** A cockpit lamp: lit through its own texture, capped at `CABIN_EMISSIVE_MAX` and dimmed at night */
  cabin: boolean;
}

interface EmissiveChannel {
  entry: ExtEmissiveEntry;
  targets: ManagedEmissiveMat[];
  evalOpts: SignalEvalOptions;
  onR: number;
  onG: number;
  onB: number;
  offR: number;
  offG: number;
  offB: number;
  lagUpS: number;
  lagDownS: number;
  blinkHz: number;
  blinkDuty: number;
  blinkOffsetS: number;
  useAdaptive: boolean;
  current: number;
}

interface LedPanelChannel {
  targets: ManagedEmissiveMat[];
  mode: "position" | "class" | "flag" | "flash";
  baseR: number;
  baseG: number;
  baseB: number;
  intensity: number;
  current: number;
}

interface RefractingHeadlightChannel {
  insideTargets: ManagedEmissiveMat[];
  surfaceTargets: ManagedEmissiveMat[];
  r: number;
  g: number;
  b: number;
  intensity: number;
  currentLow: number;
  currentHigh: number;
}

interface DynamicLightChannel {
  entry: ExtLightEntry;
  mat: THREE.SpriteMaterial | null;
  sprites: THREE.Sprite[];
  pointLight: THREE.PointLight | null;
  basePointIntensity: number;
  baseOpacity: number;
  lagUpS: number;
  lagDownS: number;
  blinkHz: number;
  blinkOffsetS: number;
  current: number;
}

interface SelfLightingState {
  light: THREE.PointLight;
  baseIntensity: number;
  current: number;
}

function collectNodeKeySet(names: readonly string[] | undefined): Set<string> | null {
  if (!names || names.length === 0) return null;
  const set = new Set<string>();
  for (let i = 0; i < names.length; i++) {
    const trimmed = names[i].trim();
    if (!trimmed) continue;
    for (const k of extNodeNameKeys(trimmed)) set.add(k);
  }
  return set.size > 0 ? set : null;
}

function collectLowerSet(names: readonly string[] | undefined): Set<string> | null {
  if (!names || names.length === 0) return null;
  const set = new Set<string>();
  for (let i = 0; i < names.length; i++) {
    const trimmed = names[i].trim();
    if (trimmed) set.add(trimmed.toLowerCase());
  }
  return set.size > 0 ? set : null;
}

function slotMatchesNodes(slot: ScannedSlot, nodeSet: Set<string>): boolean {
  for (const name of nodeSet) {
    if (slot.nodeNamesLower.has(name)) return true;
  }
  return false;
}

/**
 * Matches slots against node and/or material filter lists.
 * When both lists are non-empty, prefers their intersection (e.g. a specific material on a multi-material node),
 * falling back to their union if the intersection is empty.
 */
function matchSlots(
  slots: readonly ScannedSlot[],
  nodes: readonly string[] | undefined,
  materials: readonly string[] | undefined,
): ScannedSlot[] {
  const nodeSet = collectNodeKeySet(nodes);
  const matSet = collectLowerSet(materials);
  if (!nodeSet && !matSet) return [];

  if (nodeSet && matSet) {
    const both: ScannedSlot[] = [];
    const either: ScannedSlot[] = [];
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const nOk = slotMatchesNodes(s, nodeSet);
      const mOk = matSet.has(s.matNameLower);
      if (nOk && mOk) both.push(s);
      if (nOk || mOk) either.push(s);
    }
    return both.length > 0 ? both : either;
  }

  const out: ScannedSlot[] = [];
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (nodeSet ? slotMatchesNodes(s, nodeSet) : matSet!.has(s.matNameLower)) {
      out.push(s);
    }
  }
  return out;
}

function enhanceRefractingLensMaterial(phys: THREE.MeshPhysicalMaterial): void {
  phys.metalness = 0;
  phys.roughness = Math.min(phys.roughness, 0.08);
  phys.clearcoat = Math.max(phys.clearcoat, 1.0);
  phys.clearcoatRoughness = Math.min(phys.clearcoatRoughness > 0 ? phys.clearcoatRoughness : 0.04, 0.04);
  phys.ior = 1.52;
  phys.reflectivity = 0.95;
  phys.specularIntensity = 1.0;
  phys.envMapIntensity = Math.max(phys.envMapIntensity, 1.5);
  phys.transparent = true;
  phys.opacity = Math.min(phys.opacity > 0.02 ? phys.opacity : 0.36, 0.42);
  phys.depthWrite = false;
  phys.needsUpdate = true;
}

export interface CarExtLightsOptions {
  /** Opponent cars skip extra PointLights to keep scene light counts tight */
  opponent?: boolean;
  /** Skip headlight/brake flare sprites when CarHeadlights already renders them at extFx positions (default true) */
  skipPrimaryFlares?: boolean;
  /**
   * The driver's eye in `root`'s frame (the model's cockpit camera): the lamps round it are the cockpit's, lit as a
   * backlit dash rather than a lamp. Without it every lamp is lit at the mod's own level
   */
  cabinEye?: THREE.Vector3;
}

/** Whether the centre of `mesh` (in `toRoot`'s frame) is in the cockpit round `eye` */
function inCabin(mesh: THREE.Mesh, toRoot: THREE.Matrix4, eye: THREE.Vector3): boolean {
  const c = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()).applyMatrix4(toRoot);
  return (
    Math.abs(c.x) <= CABIN_HALF_WIDTH_M &&
    c.y >= eye.y - CABIN_BELOW_M &&
    c.y <= eye.y + CABIN_ABOVE_M &&
    c.z >= eye.z - CABIN_BEHIND_M &&
    c.z <= eye.z + CABIN_AHEAD_M
  );
}

/**
 * Whether a slot is a mirror's glass: the rear view drawn on the mirrors is the picture a mod lights its camera-monitor
 * glass for, and a lamp on the glass in front of it only veils it (the Audi R8's at night)
 */
function isMirrorGlass(slot: ScannedSlot): boolean {
  if (slot.mesh.userData?.mirror || slot.mesh.parent?.userData?.mirror) return true;
  let mirror = false;
  let glass = slot.matNameLower.includes("glass");
  for (const n of slot.nodeNamesLower) {
    // A mirror housing's turn repeater is a lamp, glass or not
    if (/turn|indic|blink|signal|light|led/.test(n)) return false;
    if (n.includes("mirror")) mirror = true;
    if (n.includes("glass")) glass = true;
  }
  return mirror && glass;
}

/**
 * Runtime extension lighting controller mounted on a ported car GLB root.
 * Zero per-frame allocations inside `update()`; all cloned materials and lights are cleanly restored on `dispose()`.
 */
export class CarExtLights {
  readonly group = new THREE.Group();
  readonly found: boolean;

  private readonly extFx: CarExtFx;
  private readonly opponent: boolean;
  private readonly managedMats: ManagedEmissiveMat[] = [];
  private readonly replacedSlots: ReplacedMaterialSlot[] = [];
  private readonly emissiveChannels: EmissiveChannel[] = [];
  private readonly ledPanelChannels: LedPanelChannel[] = [];
  private readonly refractingChannels: RefractingHeadlightChannel[] = [];
  private readonly dynamicLights: DynamicLightChannel[] = [];
  private readonly selfLighting: SelfLightingState | null = null;
  private readonly allocatedPointLights: THREE.PointLight[] = [];

  constructor(root: THREE.Object3D, extFx: CarExtFx, opts?: CarExtLightsOptions) {
    this.group.name = "CarExtLights";
    this.extFx = extFx;
    this.opponent = Boolean(opts?.opponent);

    // Pass 1: discover all MeshStandardMaterial slots under root along with ancestor node names.
    const slots: ScannedSlot[] = [];
    const cabinEye = opts?.cabinEye ?? null;
    root.updateWorldMatrix(true, true);
    const toRoot = root.matrixWorld.clone().invert();
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const cabin = cabinEye !== null && inCabin(obj, toRoot, cabinEye);
      const nodeNamesLower = new Set<string>();
      for (let p: THREE.Object3D | null = obj; p; p = p.parent) {
        if (p.name) {
          for (const k of extNodeNameKeys(p.name)) nodeNamesLower.add(k);
        }
        const rawName = (p.userData as { rawName?: unknown } | undefined)?.rawName;
        if (typeof rawName === "string" && rawName) {
          for (const k of extNodeNameKeys(rawName)) nodeNamesLower.add(k);
        }
        if (p === root) break;
      }
      const isArr = Array.isArray(obj.material);
      const mats = isArr ? obj.material : [obj.material];
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (!(m instanceof THREE.MeshStandardMaterial)) continue;
        slots.push({
          mesh: obj,
          index: isArr ? i : null,
          original: m,
          nodeNamesLower,
          matNameLower: (m.name ?? "").toLowerCase(),
          bindings: [],
          needsPhysicalLens: false,
          cabin,
        });
      }
    });

    // Pass 2: match declarative channels to slots and tag each slot with its controlling channel IDs.
    const emissiveMatches: ScannedSlot[][] = [];
    if (extFx.emissives && extFx.emissives.length > 0) {
      for (let i = 0; i < extFx.emissives.length; i++) {
        const entry = extFx.emissives[i];
        const matched = matchSlots(slots, entry.nodes, entry.materials);
        emissiveMatches.push(matched);
        const tag = `E${i}`;
        for (let k = 0; k < matched.length; k++) matched[k].bindings.push(tag);
      }
    }

    const ledPanelMatches: ScannedSlot[][] = [];
    if (extFx.ledPanels && extFx.ledPanels.length > 0) {
      for (let i = 0; i < extFx.ledPanels.length; i++) {
        const entry = extFx.ledPanels[i];
        const matched = matchSlots(slots, entry.nodes, entry.materials);
        ledPanelMatches.push(matched);
        const tag = `P${i}`;
        for (let k = 0; k < matched.length; k++) matched[k].bindings.push(tag);
      }
    }

    const refractingSurfaceMatches: ScannedSlot[][] = [];
    const refractingInsideMatches: ScannedSlot[][] = [];
    if (extFx.refractingHeadlights && extFx.refractingHeadlights.length > 0) {
      for (let i = 0; i < extFx.refractingHeadlights.length; i++) {
        const entry = extFx.refractingHeadlights[i];
        const surface = matchSlots(slots, entry.surfaceNodes, entry.surfaceMaterials);
        const inside = matchSlots(slots, entry.insideNodes, entry.insideMaterials);
        refractingSurfaceMatches.push(surface);
        refractingInsideMatches.push(inside);
        const sTag = `RS${i}`;
        const iTag = `RI${i}`;
        for (let k = 0; k < surface.length; k++) {
          surface[k].bindings.push(sTag);
          surface[k].needsPhysicalLens = true;
        }
        for (let k = 0; k < inside.length; k++) {
          inside[k].bindings.push(iTag);
        }
      }
    }

    // Pass 3: clone materials grouped by (originalMaterial, bindingSignature, needsPhysicalLens).
    // Shared materials controlled by different nodes receive separate clones; meshes sharing the same
    // original material and binding set reuse one clone.
    const clonePool = new Map<THREE.MeshStandardMaterial, Map<string, ManagedEmissiveMat>>();
    const slotManaged = new Map<ScannedSlot, ManagedEmissiveMat>();
    const pendingArrayReplacements = new Map<THREE.Mesh, THREE.Material[]>();

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot.bindings.length === 0) continue;
      // A mirror's glass keeps its own material: the live rear view is drawn on the mirror
      if (isMirrorGlass(slot)) continue;
      // A lit dash shows its markings, not its whole mesh: the mod's emissive multiplies its own texture
      const cabin = slot.cabin && !slot.needsPhysicalLens;

      const sig = `${slot.needsPhysicalLens ? "P:" : "S:"}${cabin ? "C:" : ""}${slot.bindings.join(",")}`;
      let bySig = clonePool.get(slot.original);
      if (!bySig) {
        bySig = new Map<string, ManagedEmissiveMat>();
        clonePool.set(slot.original, bySig);
      }
      let managed = bySig.get(sig);
      const alreadyOwnedRigClone = Boolean(
        (slot.original.userData as { __extMaterialsClone?: unknown } | undefined)?.__extMaterialsClone,
      );
      if (!managed) {
        const origEmissive = slot.original.emissive.clone();
        const origEmissiveIntensity = slot.original.emissiveIntensity;
        const origEmissiveMap = slot.original.emissiveMap;
        let clone: THREE.MeshStandardMaterial;
        let owned = true;
        if (alreadyOwnedRigClone && !slot.needsPhysicalLens) {
          // Mutate CarExtMaterials' per-rig clone in place so shader hooks (flakes/iridescence/exhaust heat) stay intact
          clone = slot.original;
          owned = false;
        } else if (slot.needsPhysicalLens) {
          const phys = toPhysical(slot.original);
          enhanceRefractingLensMaterial(phys);
          clone = phys;
        } else {
          clone = slot.original.clone();
        }
        // Preserve dark bezels on textured lamp housings when starting unlit with no explicit emissiveMap. A cockpit
        // lamp's material is never self-lit before (its emissiveIntensity is the loader's 1 with a black emissive), so
        // only its colour is checked: a dash's faces, screens and labels glow through their texture, as in the mod's sim
        if (
          !slot.needsPhysicalLens &&
          !clone.emissiveMap &&
          clone.map &&
          (cabin || clone.emissiveIntensity === 0) &&
          clone.emissive.r === 0 &&
          clone.emissive.g === 0 &&
          clone.emissive.b === 0
        ) {
          clone.emissiveMap = clone.map;
        }
        clone.userData = { ...clone.userData, __extLightsClone: true, ...(cabin ? { __extLightsCabin: true } : {}) };
        managed = {
          mat: clone,
          owned,
          origEmissive,
          origEmissiveIntensity,
          origEmissiveMap,
          accR: 0,
          accG: 0,
          accB: 0,
          touched: false,
          cabin,
        };
        bySig.set(sig, managed);
        this.managedMats.push(managed);
      }

      slotManaged.set(slot, managed);
      if (managed.owned) {
        if (slot.index === null) {
          slot.mesh.material = managed.mat;
        } else {
          let arr = pendingArrayReplacements.get(slot.mesh);
          if (!arr) {
            arr = (slot.mesh.material as THREE.Material[]).slice();
            pendingArrayReplacements.set(slot.mesh, arr);
          }
          arr[slot.index] = managed.mat;
        }
        this.replacedSlots.push({
          mesh: slot.mesh,
          index: slot.index,
          original: slot.original,
          clone: managed.mat,
        });
      }
    }
    for (const [mesh, arr] of pendingArrayReplacements) {
      mesh.material = arr;
    }

    const collectManaged = (matched: readonly ScannedSlot[]): ManagedEmissiveMat[] => {
      const seen = new Set<ManagedEmissiveMat>();
      const out: ManagedEmissiveMat[] = [];
      for (let i = 0; i < matched.length; i++) {
        const m = slotManaged.get(matched[i]);
        if (m && !seen.has(m)) {
          seen.add(m);
          out.push(m);
        }
      }
      return out;
    };

    // Build emissive channels
    if (extFx.emissives) {
      for (let i = 0; i < extFx.emissives.length; i++) {
        const entry = extFx.emissives[i];
        const targets = collectManaged(emissiveMatches[i]);
        if (targets.length === 0) continue;
        const mult = entry.intensity ?? 1;
        const off = entry.offColor;
        // The cockpit's lamps dim with the cabin's backlight instead, once
        const useAdaptive =
          !targets.every((t) => t.cabin) &&
          (entry.adaptive === true ||
            (entry.adaptive !== false &&
              Boolean(extFx.adaptiveEmissive) &&
              (entry.role === "interior" || entry.source === "dash" || entry.source === "interior")));
        this.emissiveChannels.push({
          entry,
          targets,
          evalOpts: {
            inputThreshold: entry.inputThreshold,
            inputMax: entry.inputMax,
            invert: entry.invert,
            requireHeadlights: entry.requireHeadlights,
          },
          onR: Math.max(0, entry.color[0]) * mult,
          onG: Math.max(0, entry.color[1]) * mult,
          onB: Math.max(0, entry.color[2]) * mult,
          offR: off ? Math.max(0, off[0]) : 0,
          offG: off ? Math.max(0, off[1]) : 0,
          offB: off ? Math.max(0, off[2]) : 0,
          lagUpS: entry.lagUpS ?? 0,
          lagDownS: entry.lagDownS ?? 0,
          blinkHz: entry.blinkHz ?? 0,
          blinkDuty: entry.blinkDuty ?? 0.5,
          blinkOffsetS: entry.blinkOffsetS ?? 0,
          useAdaptive,
          current: 0,
        });
      }
    }

    // Build LED panel channels
    if (extFx.ledPanels) {
      for (let i = 0; i < extFx.ledPanels.length; i++) {
        const entry = extFx.ledPanels[i];
        const targets = collectManaged(ledPanelMatches[i]);
        if (targets.length === 0) continue;
        this.ledPanelChannels.push({
          targets,
          mode: entry.mode ?? "position",
          baseR: Math.max(0, entry.color[0]),
          baseG: Math.max(0, entry.color[1]),
          baseB: Math.max(0, entry.color[2]),
          intensity: entry.intensity ?? 2.2,
          current: 1,
        });
      }
    }

    // Build refracting headlight channels
    if (extFx.refractingHeadlights) {
      for (let i = 0; i < extFx.refractingHeadlights.length; i++) {
        const entry: ExtRefractingHeadlightEntry = extFx.refractingHeadlights[i];
        const surfaceTargets = collectManaged(refractingSurfaceMatches[i]);
        const insideTargets = collectManaged(refractingInsideMatches[i]);
        if (surfaceTargets.length === 0 && insideTargets.length === 0) continue;
        const color = entry.color ?? [1.0, 0.97, 0.92];
        this.refractingChannels.push({
          insideTargets,
          surfaceTargets,
          r: Math.max(0, color[0]),
          g: Math.max(0, color[1]),
          b: Math.max(0, color[2]),
          intensity: entry.intensity ?? 4.5,
          currentLow: 0,
          currentHigh: 0,
        });
      }
    }

    // Build self-lighting interior bounce PointLight (player car only, counts toward MAX_EXT_POINT_LIGHTS)
    if (!this.opponent && extFx.selfLighting?.enabled && this.allocatedPointLights.length < MAX_EXT_POINT_LIGHTS) {
      const cfg = extFx.selfLighting;
      const light = new THREE.PointLight(0xffffff, 0, clamp(cfg.rangeM ?? 2.2, 0.5, 5.0), 2);
      setNormalizedColor(light.color, cfg.color, 1);
      const pos = cfg.position ?? [0, 0.85, 0.1];
      light.position.set(pos[0], pos[1], pos[2]);
      light.castShadow = false;
      // Keep PointLight permanently visible and modulate intensity to 0 so Three.js never recompiles shaders
      light.visible = true;
      this.group.add(light);
      this.allocatedPointLights.push(light);
      this.selfLighting = {
        light,
        baseIntensity: clamp(cfg.intensity ?? 0.6, 0.05, 3.0) * 0.65,
        current: 0,
      };
    }

    // Build dynamic lights & additive radial flare sprites
    const skipPrimaryFlares = opts?.skipPrimaryFlares !== false;
    if (extFx.lights && extFx.lights.length > 0) {
      const flareTex = getExtFlareTexture();
      for (let i = 0; i < extFx.lights.length; i++) {
        const entry = extFx.lights[i];
        const flareSize = extFlareSizeM(entry, skipPrimaryFlares);
        const sprites: THREE.Sprite[] = [];
        let mat: THREE.SpriteMaterial | null = null;

        if (flareSize > 1e-3) {
          mat = new THREE.SpriteMaterial({
            color: 0xffffff,
            map: flareTex,
            transparent: true,
            opacity: 0,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
          });
          setNormalizedColor(mat.color, entry.color, 2.5);

          const [px, py, pz] = entry.position;
          const mirror = Boolean(entry.mirrorX && Math.abs(px) > 1e-3);
          const s0 = new THREE.Sprite(mat);
          s0.position.set(px, py, pz);
          s0.scale.setScalar(flareSize);
          s0.visible = false;
          this.group.add(s0);
          sprites.push(s0);

          if (mirror) {
            const s1 = new THREE.Sprite(mat);
            s1.position.set(-px, py, pz);
            s1.scale.setScalar(flareSize);
            s1.visible = false;
            this.group.add(s1);
            sprites.push(s1);
          }
        }

        // Strictly budgeted extra PointLights for interior / extra lights on the player car only
        let pointLight: THREE.PointLight | null = null;
        let basePointIntensity = 0;
        const eligibleForPointLight =
          !this.opponent &&
          this.allocatedPointLights.length < MAX_EXT_POINT_LIGHTS &&
          (entry.kind === "interior" || entry.kind === "extra");
        if (eligibleForPointLight) {
          const range = clamp(entry.rangeM > 0 ? entry.rangeM : 2.5, 0.5, 8.0);
          pointLight = new THREE.PointLight(0xffffff, 0, range, 2);
          setNormalizedColor(pointLight.color, entry.color, 1);
          const [px, py, pz] = entry.position;
          // For a mirrored interior/extra light, place the single shared bounce light on the centreline
          pointLight.position.set(entry.mirrorX ? 0 : px, py, pz);
          pointLight.castShadow = false;
          // Keep PointLight permanently visible (intensity 0 when off) to avoid shader recompile hitches
          pointLight.visible = true;
          this.group.add(pointLight);
          this.allocatedPointLights.push(pointLight);
          basePointIntensity = clamp(entry.intensity > 0 ? entry.intensity : 1.0, 0.1, 6.0) * 0.75;
        }

        if (sprites.length === 0 && !pointLight) continue;

        const isTurn = entry.kind === "turn_left" || entry.kind === "turn_right";
        const isCornering = entry.kind === "cornering_left" || entry.kind === "cornering_right";
        const blinkHz = entry.blinkHz ?? (isTurn ? DEFAULT_TURN_BLINK_HZ : 0);
        const lagUpS = entry.lagUpS ?? (isCornering ? 0.12 : 0);
        const lagDownS = entry.lagDownS ?? (isCornering ? 0.25 : 0);
        const baseOpacity = entry.kind === "headlight" ? 0.85 : entry.kind === "brake" ? 0.82 : 0.78;

        this.dynamicLights.push({
          entry,
          mat,
          sprites,
          pointLight,
          basePointIntensity,
          baseOpacity,
          lagUpS,
          lagDownS,
          blinkHz,
          blinkOffsetS: entry.blinkOffsetS ?? 0,
          current: 0,
        });
      }
    }

    if (this.group.children.length > 0) {
      root.add(this.group);
    }

    this.found =
      this.emissiveChannels.length > 0 ||
      this.ledPanelChannels.length > 0 ||
      this.refractingChannels.length > 0 ||
      this.dynamicLights.length > 0 ||
      this.selfLighting !== null;
  }

  /** Number of extra PointLights allocated by this instance (always <= MAX_EXT_POINT_LIGHTS, 0 on opponents) */
  get pointLightCount(): number {
    return this.allocatedPointLights.length;
  }

  /** Per-frame update driven by live telemetry and lighting context (zero allocations) */
  update(telemetry: CarTelemetry, ctx: CarExtFxFrameContext): void {
    if (!this.found) return;

    const dtS = ctx.dtS > 0 && Number.isFinite(ctx.dtS) ? ctx.dtS : 0;

    // Adaptive ambient & headlight dimming factor
    const dayFactor = smoothstep(ctx.sunElevationDeg, -6, 15);
    const adaptiveCfg = this.extFx.adaptiveEmissive;
    const dimStrength = adaptiveCfg ? clamp(adaptiveCfg.intensity, 0, 1.5) : 1.0;
    const hlDim = adaptiveCfg ? clamp(adaptiveCfg.headlightsDimming, 0, 0.8) : 0.35;
    const effStrength = dimStrength > 1 ? 1 : dimStrength;
    const nightScale = 1 - (1 - dayFactor) * 0.45 * effStrength;
    const hlScale = ctx.headlightsOn ? 1 - hlDim * effStrength : 1;
    const adaptiveScale = clamp(nightScale * hlScale, 0.18, 1.0);

    // 1. Reset material emissive accumulators
    for (let i = 0; i < this.managedMats.length; i++) {
      const m = this.managedMats[i];
      m.accR = 0;
      m.accG = 0;
      m.accB = 0;
      m.touched = false;
    }

    // 2. Emissive channels
    for (let i = 0; i < this.emissiveChannels.length; i++) {
      const ch = this.emissiveChannels[i];
      const raw = evaluateExtSignal(ch.entry.source, telemetry, ctx, ch.evalOpts);
      ch.current = stepLagValue(ch.current, raw, dtS, ch.lagUpS, ch.lagDownS);
      const gate = evalBlinkGate(ctx.nowS, ch.blinkHz, ch.blinkDuty, ch.blinkOffsetS);
      const level = ch.current * gate;
      const scale = ch.useAdaptive ? adaptiveScale : 1;
      const r = (ch.offR + (ch.onR - ch.offR) * level) * scale;
      const g = (ch.offG + (ch.onG - ch.offG) * level) * scale;
      const b = (ch.offB + (ch.onB - ch.offB) * level) * scale;

      for (let k = 0; k < ch.targets.length; k++) {
        const t = ch.targets[k];
        t.accR += r > 0 ? r : 0;
        t.accG += g > 0 ? g : 0;
        t.accB += b > 0 ? b : 0;
        t.touched = true;
      }
    }

    // 3. LED race panels (position / class / flag / flash)
    const ledAmbient = 0.55 + 0.45 * dayFactor;
    for (let i = 0; i < this.ledPanelChannels.length; i++) {
      const ch = this.ledPanelChannels[i];
      let r = ch.baseR;
      let g = ch.baseG;
      let b = ch.baseB;
      let mult = ch.intensity * ledAmbient;

      if (ch.mode === "flag") {
        const race = telemetry.race;
        if (race?.doubleYellow) {
          r = 1.0;
          g = 0.85;
          b = 0.0;
          mult *= evalBlinkGate(ctx.nowS, 4.0, 0.5, 0) * 1.4;
        } else if (race?.yellow || race?.vsc) {
          r = 1.0;
          g = 0.82;
          b = 0.0;
          mult *= evalBlinkGate(ctx.nowS, 2.2, 0.5, 0) * 1.25;
        } else if (race?.blueFlag) {
          r = 0.1;
          g = 0.48;
          b = 1.0;
          mult *= evalBlinkGate(ctx.nowS, 3.0, 0.5, 0) * 1.3;
        } else if (telemetry.pit?.limiterOn || telemetry.pitLane?.inLimitZone) {
          r = 1.0;
          g = 0.52;
          b = 0.05;
          mult *= evalBlinkGate(ctx.nowS, 2.0, 0.5, 0) * 1.1;
        } else {
          mult *= ctx.headlightsOn ? 0.55 : 0.3;
        }
      } else if (ch.mode === "flash") {
        const hz = ctx.highBeamOn ? 6.0 : 2.5;
        mult *= evalBlinkGate(ctx.nowS, hz, 0.5, 0) * (ctx.highBeamOn ? 1.5 : 1.0);
      } else if (ch.mode === "position") {
        if (telemetry.pit?.limiterOn || telemetry.pitLane?.inLimitZone) {
          mult *= 0.35 + 0.65 * evalBlinkGate(ctx.nowS, 2.0, 0.5, 0);
        } else if (telemetry.race && telemetry.race.position <= 3) {
          mult *= 1.15;
        }
      }
      // "class" uses steady base colour * intensity * ledAmbient

      const fr = r * mult;
      const fg = g * mult;
      const fb = b * mult;
      for (let k = 0; k < ch.targets.length; k++) {
        const t = ch.targets[k];
        t.accR += fr;
        t.accG += fg;
        t.accB += fb;
        t.touched = true;
      }
    }

    // 4. Refracting headlights (inner bulb/reflector + subtle outer lens scatter)
    for (let i = 0; i < this.refractingChannels.length; i++) {
      const ch = this.refractingChannels[i];
      const lowTarget = ctx.headlightsOn ? 1 : 0;
      const highTarget = ctx.highBeamOn ? 1 : 0;
      ch.currentLow = stepLagValue(ch.currentLow, lowTarget, dtS, 0.04, 0.08);
      ch.currentHigh = stepLagValue(ch.currentHigh, highTarget, dtS, 0.03, 0.06);

      const level = Math.max(ch.currentLow, ch.currentHigh * 2.2);
      const insideGain = ch.intensity * level;
      const ir = ch.r * insideGain;
      const ig = ch.g * insideGain;
      const ib = ch.b * insideGain;
      for (let k = 0; k < ch.insideTargets.length; k++) {
        const t = ch.insideTargets[k];
        t.accR += ir;
        t.accG += ig;
        t.accB += ib;
        t.touched = true;
      }

      if (ch.surfaceTargets.length > 0) {
        const scatter = 0.14 * level;
        const sr = ch.r * scatter;
        const sg = ch.g * scatter;
        const sb = ch.b * scatter;
        for (let k = 0; k < ch.surfaceTargets.length; k++) {
          const t = ch.surfaceTargets[k];
          t.accR += sr;
          t.accG += sg;
          t.accB += sb;
          t.touched = true;
        }
      }
    }

    // 5. Commit accumulated HDR emissive RGB to cloned MeshStandardMaterials (a cockpit lamp at a backlit dash's level)
    const backlight = cabinBacklightFor(ctx.sunElevationDeg);
    for (let i = 0; i < this.managedMats.length; i++) {
      const m = this.managedMats[i];
      if (!m.touched) continue;
      const peak = Math.max(m.accR, m.accG, m.accB);
      if (peak <= 1e-5) {
        m.mat.emissive.setRGB(0, 0, 0);
        m.mat.emissiveIntensity = 0;
      } else {
        const inv = 1 / peak;
        m.mat.emissive.setRGB(m.accR * inv, m.accG * inv, m.accB * inv);
        if (m.cabin) m.mat.emissiveIntensity = (peak > CABIN_EMISSIVE_MAX ? CABIN_EMISSIVE_MAX : peak) * backlight;
        else m.mat.emissiveIntensity = peak > MAX_EXT_EMISSIVE_INTENSITY ? MAX_EXT_EMISSIVE_INTENSITY : peak;
      }
    }

    // 6. Dynamic lens flares & budgeted extra PointLights
    for (let i = 0; i < this.dynamicLights.length; i++) {
      const dl = this.dynamicLights[i];
      const kind = dl.entry.kind;
      let raw = 0;

      if (kind === "cornering_left") {
        // CarTelemetry.steering: -1..1 (+ = right, so < -threshold is turning left)
        raw = ctx.headlightsOn && (telemetry.steering < -CORNERING_STEER_THRESHOLD || ctx.turnLeft) ? 1 : 0;
      } else if (kind === "cornering_right") {
        raw = ctx.headlightsOn && (telemetry.steering > CORNERING_STEER_THRESHOLD || ctx.turnRight) ? 1 : 0;
      } else if (kind === "brakedisc") {
        const temps = telemetry.brakeTempsC;
        const maxTemp = Math.max(temps[0], temps[1], temps[2], temps[3]);
        const thermal = clamp01((maxTemp - 350) / 500);
        raw = thermal > 0 ? thermal : evaluateExtSignal(dl.entry.source, telemetry, ctx);
      } else if (kind === "headlight") {
        const base = evaluateExtSignal(dl.entry.source, telemetry, ctx);
        raw = ctx.highBeamOn ? Math.max(base, 1) : base;
      } else {
        raw = evaluateExtSignal(dl.entry.source, telemetry, ctx);
      }

      dl.current = stepLagValue(dl.current, raw, dtS, dl.lagUpS, dl.lagDownS);
      const gate = evalBlinkGate(ctx.nowS, dl.blinkHz, 0.5, dl.blinkOffsetS);
      const level = dl.current * gate;
      const visible = level > 0.01;

      if (dl.mat) {
        const boost = kind === "headlight" && ctx.highBeamOn ? 1.25 : 1;
        dl.mat.opacity = clamp01(dl.baseOpacity * level * boost);
      }
      for (let k = 0; k < dl.sprites.length; k++) {
        dl.sprites[k].visible = visible && !ctx.lensesLit;
      }
      if (dl.pointLight) {
        dl.pointLight.intensity = visible ? dl.basePointIntensity * level : 0;
      }
    }

    // 7. Interior self-lighting bounce (player car only)
    if (this.selfLighting) {
      const target = ctx.headlightsOn ? 1 : 0;
      this.selfLighting.current = stepLagValue(this.selfLighting.current, target, dtS, 0.12, 0.18);
      const lvl = this.selfLighting.current;
      this.selfLighting.light.intensity = lvl > 0.01 ? this.selfLighting.baseIntensity * lvl * adaptiveScale : 0;
    }
  }

  /** Returns all per-rig cloned materials owned by this controller (so skin slots preserve them in place) */
  getOwnedMaterials(): ReadonlySet<THREE.Material> {
    const out = new Set<THREE.Material>();
    for (let i = 0; i < this.managedMats.length; i++) {
      if (this.managedMats[i].owned) out.add(this.managedMats[i].mat);
    }
    return out;
  }

  /** Restore all original template materials and dispose cloned materials, sprites, and lights */
  dispose(): void {
    for (let i = 0; i < this.replacedSlots.length; i++) {
      const slot = this.replacedSlots[i];
      if (slot.index === null) {
        if (slot.mesh.material === slot.clone) slot.mesh.material = slot.original;
      } else if (Array.isArray(slot.mesh.material) && slot.mesh.material[slot.index] === slot.clone) {
        const restored = slot.mesh.material.slice();
        restored[slot.index] = slot.original;
        slot.mesh.material = restored;
      }
    }
    this.replacedSlots.length = 0;

    for (let i = 0; i < this.managedMats.length; i++) {
      const m = this.managedMats[i];
      if (m.owned) {
        m.mat.dispose();
      } else {
        m.mat.emissive.copy(m.origEmissive);
        m.mat.emissiveIntensity = m.origEmissiveIntensity;
        m.mat.emissiveMap = m.origEmissiveMap;
      }
    }
    this.managedMats.length = 0;

    for (let i = 0; i < this.dynamicLights.length; i++) {
      this.dynamicLights[i].mat?.dispose();
    }
    this.dynamicLights.length = 0;
    this.emissiveChannels.length = 0;
    this.ledPanelChannels.length = 0;
    this.refractingChannels.length = 0;
    this.allocatedPointLights.length = 0;

    this.group.clear();
    this.group.removeFromParent();
  }
}
