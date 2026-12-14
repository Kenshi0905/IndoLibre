/**
 * Unified runtime controller for imported car extension effects (`CAR.extras.extFx`), composing:
 * - `CarExtLights` (emissives, flares, cornering/extra lights, LED panels, refracting headlights, self-lighting)
 * - `CarExtMaterials` (paint flakes/pearl/chameleon/glass shaders, thermal brake discs, exhaust heating, tyre FX)
 * - `CarExtAnimations` (3D wipers, active wings, pop-ups/doors/hood/boot, extra switches, shaking/deforming meshes)
 * - `CarExtParticles` (exhaust flames/backfires, exhaust smoke, brake dust/sparks)
 * - `CarExtDisplays` (odometers, dashboard warning indicators, analog needles, cockpit navigator/telemetry screens,
 *   mirror overrides, audio tweaks)
 */
import * as THREE from "three";
import type { CarTelemetry, TireCompound } from "@/types/f1";
import type {
  CarExtFx,
  CarExtFxFrameContext,
  ExtAudioConfig,
  ExtExtraSwitchDef,
  ExtMirrorConfigEntry,
  ExtSignalSource,
} from "./car-ext-fx-types";
import { CarExtLights } from "./car-ext-lights";
import { CarExtMaterials } from "./car-ext-materials";
import { CarExtAnimations } from "./car-ext-animations";
import { CarExtParticles } from "./car-ext-particles";
import { CarExtDisplays } from "./car-ext-displays";
import { extNodeNameKeys, extraSlotOfSource } from "./car-ext-signals";

export interface CarExtFxControllerOptions {
  /** Opponent cars skip expensive interior displays, micro-vibrations, and extra point lights */
  opponent?: boolean;
  /** Offset from rig root to `bodyGroup` (used when forwarding positions to `CarHeadlights`) */
  bodyOffset?: THREE.Vector3;
  /** The driver's eye in `bodyGroup`'s frame (the model's cockpit camera): its cockpit's lamps are lit as a dash's */
  cabinEye?: THREE.Vector3;
}

/** Runtime state supplied from the driving session (lighting, weather, wipers, turn signals) */
export interface CarExtFxEnvState {
  headlightsOn?: boolean;
  /** The lamps lit with no beam (the showroom): the lenses glow with the headlights, no flare shows */
  lensesLit?: boolean;
  highBeamOn?: boolean;
  sunElevationDeg?: number;
  rainIntensity?: number;
  wiperPhase?: number;
  wiperActive?: boolean;
  turnLeft?: boolean;
  turnRight?: boolean;
  hazard?: boolean;
}

/** Validates a raw `CAR.userData.extFx` object before constructing runtime controllers */
export function parseCarExtFx(raw: unknown): CarExtFx | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<CarExtFx>;
  if (obj.version !== 1) return null;
  return obj as CarExtFx;
}

/**
 * The extension without its procedural wipers, for a car whose windscreen pass sweeps the model's own wiper
 * (windscreen-water.ts `carHasOwnWiper`): one owner per wiper. A procedural wiper is the porter's guess where the mod
 * brought no clip (a turn about the node's own axis, which `[ANIMATED_WIPER_*]` doesn't give: it turned the Oreca's
 * blade through its screen and swung the Vantage's off the car). A wiper the model's own clip drives is kept
 */
export function withoutProceduralWipers(extFx: CarExtFx): CarExtFx {
  if (!extFx.animations?.some((a) => a.kind === "wiper" && a.procedural)) return extFx;
  return {
    ...extFx,
    animations: extFx.animations.map((a) => (a.kind === "wiper" && a.procedural ? { ...a, procedural: undefined } : a)),
  };
}

/** Collects all GLB node names targeted by `extFx` so template static-mesh merging keeps them unmerged */
export function collectExtFxPreservedNodes(extFx: CarExtFx | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!extFx) return out;
  const add = (name: string | undefined) => {
    if (!name) return;
    out.add(name);
    for (const k of extNodeNameKeys(name)) out.add(k);
  };
  for (const e of extFx.emissives ?? []) for (const n of e.nodes) add(n);
  for (const p of extFx.ledPanels ?? []) for (const n of p.nodes) add(n);
  for (const r of extFx.refractingHeadlights ?? []) {
    for (const n of r.surfaceNodes) add(n);
    for (const n of r.insideNodes) add(n);
  }
  for (const n of extFx.brakeDiscs?.front?.nodes ?? []) add(n);
  for (const n of extFx.brakeDiscs?.rear?.nodes ?? []) add(n);
  for (const n of extFx.tyresFx?.allCompoundMeshes ?? []) add(n);
  for (const n of extFx.tyresFx?.spikeNodes ?? []) add(n);
  for (const a of extFx.animations ?? []) add(a.procedural?.node);
  for (const n of extFx.animatedNodes ?? []) add(n);
  for (const n of extFx.windscreen?.glassNodes ?? []) add(n);
  for (const n of extFx.windscreen?.wiperNodes ?? []) add(n);
  for (const p of extFx.physicsMeshFx ?? []) for (const n of p.nodes) add(n);
  for (const o of extFx.odometers ?? []) add(o.node);
  for (const n of extFx.instruments?.needles ?? []) add(n.node);
  for (const ind of extFx.instruments?.indicators ?? []) add(ind.node);
  for (const d of extFx.displays ?? []) for (const n of d.nodes) add(n);
  for (const m of extFx.mirrors ?? []) add(m.node);
  return out;
}

/** Collects all GLB material names targeted by `extFx` so static-mesh merging keeps distinct channels intact */
export function collectExtFxPreservedMaterials(extFx: CarExtFx | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!extFx) return out;
  const add = (name: string | undefined) => {
    if (name) out.add(name);
  };
  for (const e of extFx.emissives ?? []) for (const m of e.materials) add(m);
  for (const p of extFx.ledPanels ?? []) for (const m of p.materials) add(m);
  for (const r of extFx.refractingHeadlights ?? []) {
    for (const m of r.surfaceMaterials) add(m);
    for (const m of r.insideMaterials) add(m);
  }
  for (const m of extFx.materialFx ?? []) add(m.material);
  for (const m of extFx.brakeDiscs?.front?.materials ?? []) add(m);
  for (const m of extFx.brakeDiscs?.rear?.materials ?? []) add(m);
  for (const m of extFx.windscreen?.glassMaterials ?? []) add(m);
  for (const ind of extFx.instruments?.indicators ?? []) add(ind.material);
  for (const d of extFx.displays ?? []) for (const m of d.materials) add(m);
  return out;
}

/**
 * The extra switches a car's extension effects use: the ones it declares (`extraSwitches`) and any a lamp, material or
 * animation reads (an `extra_*` or `open_door` source anywhere in the manifest)
 */
export function extraSlotsInUse(extFx: CarExtFx | null | undefined): ExtExtraSwitchDef["slot"][] {
  const used = new Set<ExtExtraSwitchDef["slot"]>();
  if (!extFx) return [];
  for (const def of extFx.extraSwitches ?? []) used.add(def.slot);
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== "object" || depth > 6) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const slot = typeof o.source === "string" ? extraSlotOfSource(o.source as ExtSignalSource) : null;
    if (slot) used.add(slot);
    for (const k in o) if (k !== "source") walk(o[k], depth + 1);
  };
  walk(extFx, 0);
  return (["a", "b", "c", "d", "e", "f", "g", "h"] as const).filter((s) => used.has(s));
}

/** Each rig root's controller, for the loading's warm-up (`extFxOfRig`) */
const controllerByRig = new WeakMap<THREE.Object3D, CarExtFxController>();

/** The extension effects controller built on a car rig's root, if any */
export function extFxOfRig(root: THREE.Object3D): CarExtFxController | undefined {
  return controllerByRig.get(root);
}

export class CarExtFxController {
  readonly extFx: CarExtFx;
  readonly bodyOffset: THREE.Vector3;
  readonly found: boolean;
  readonly lights: CarExtLights;
  readonly materials: CarExtMaterials;
  readonly animations: CarExtAnimations;
  readonly particles: CarExtParticles;
  readonly displays: CarExtDisplays;
  /** The extra switches this car uses (`extraSlotsInUse`): the controls' Extra switch A and B work only these */
  readonly extraSlots: readonly ExtExtraSwitchDef["slot"][];

  private readonly opponent: boolean;
  private elapsedS = 0;
  private readonly ctx: CarExtFxFrameContext;

  constructor(
    rigRoot: THREE.Object3D,
    bodyGroup: THREE.Group,
    clips: readonly THREE.AnimationClip[],
    extFx: CarExtFx,
    opts?: CarExtFxControllerOptions,
  ) {
    this.extFx = extFx;
    this.opponent = Boolean(opts?.opponent);
    this.bodyOffset = opts?.bodyOffset ? opts.bodyOffset.clone() : new THREE.Vector3();

    // Order matters: materials first (upgrades paint/glass/brakes/tyres), then lights (emissives/flares),
    // then animations, particles, and cockpit displays.
    this.materials = new CarExtMaterials(rigRoot, extFx, { opponent: this.opponent, bodyRoot: bodyGroup });
    this.lights = new CarExtLights(bodyGroup, extFx, {
      opponent: this.opponent,
      skipPrimaryFlares: true,
      cabinEye: opts?.cabinEye,
    });
    this.animations = new CarExtAnimations(rigRoot, clips, extFx, { opponent: this.opponent });
    this.particles = new CarExtParticles(bodyGroup, extFx, { opponent: this.opponent });
    this.displays = new CarExtDisplays(bodyGroup, extFx, { opponent: this.opponent });
    this.extraSlots = extraSlotsInUse(extFx);

    this.ctx = {
      dtS: 1 / 60,
      nowS: 0,
      headlightsOn: false,
      highBeamOn: false,
      sunElevationDeg: 35,
      rainIntensity: 0,
      wiperPhase: 0,
      wiperActive: false,
      turnLeft: false,
      turnRight: false,
      hazard: false,
      extraSwitches: { ...this.animations.getExtraSwitches() },
      opponent: this.opponent,
    };

    controllerByRig.set(rigRoot, this);

    this.found =
      this.lights.found ||
      this.materials.found ||
      this.animations.found ||
      this.particles.found ||
      this.displays.found ||
      (extFx.mirrors?.length ?? 0) > 0 ||
      Boolean(extFx.audio);
  }

  /**
   * For the loading's precompile and warm-up frame: shows what is hidden until it is used (exhaust flames, the
   * particle pools with one zero-sized instance, flare sprites), so WebGPU builds their pipelines then rather than on a
   * first backfire mid-drive (WebGL's compile takes hidden meshes, but not those under a hidden group). Returns the
   * function that hides them again.
   */
  showForWarmUp(): () => void {
    const shown: THREE.Object3D[] = [];
    const counts: [THREE.InstancedMesh, number][] = [];
    for (const group of [this.lights.group, this.particles.root]) {
      group.traverse((o) => {
        if (!o.visible) {
          o.visible = true;
          shown.push(o);
        }
        const inst = o as THREE.InstancedMesh;
        if (inst.isInstancedMesh && inst.count === 0) {
          counts.push([inst, inst.count]);
          inst.count = 1;
        }
      });
    }
    return () => {
      for (const o of shown) o.visible = false;
      for (const [inst, n] of counts) inst.count = n;
    };
  }

  setEnvironment(env: CarExtFxEnvState): void {
    if (env.headlightsOn !== undefined) this.ctx.headlightsOn = env.headlightsOn;
    if (env.lensesLit !== undefined) this.ctx.lensesLit = env.lensesLit;
    if (env.highBeamOn !== undefined) this.ctx.highBeamOn = env.highBeamOn;
    if (env.sunElevationDeg !== undefined) this.ctx.sunElevationDeg = env.sunElevationDeg;
    if (env.rainIntensity !== undefined) this.ctx.rainIntensity = env.rainIntensity;
    if (env.wiperPhase !== undefined) this.ctx.wiperPhase = env.wiperPhase;
    if (env.wiperActive !== undefined) this.ctx.wiperActive = env.wiperActive;
    if (env.turnLeft !== undefined) this.ctx.turnLeft = env.turnLeft;
    if (env.turnRight !== undefined) this.ctx.turnRight = env.turnRight;
    if (env.hazard !== undefined) this.ctx.hazard = env.hazard;
  }

  setCompound(compound: TireCompound): void {
    this.materials.setCompound(compound);
  }

  setExtraSwitch(slot: ExtExtraSwitchDef["slot"], on: boolean): void {
    this.animations.setExtraSwitch(slot, on);
    this.ctx.extraSwitches[slot] = on;
  }

  toggleExtraSwitch(slot: ExtExtraSwitchDef["slot"]): boolean {
    const next = this.animations.toggleExtraSwitch(slot);
    this.ctx.extraSwitches[slot] = next;
    return next;
  }

  getExtraSwitches(): Record<ExtExtraSwitchDef["slot"], boolean> {
    return this.animations.getExtraSwitches();
  }

  extraSwitchOn(slot: ExtExtraSwitchDef["slot"]): boolean {
    return this.animations.extraSwitchOn(slot);
  }

  /** The extra switches that open a door, the bonnet or the boot (`CarExtAnimations.panelSlots`) */
  get panelSlots(): readonly ExtExtraSwitchDef["slot"][] {
    return this.animations.panelSlots;
  }

  /** Returns every per-rig cloned/upgraded material owned by the controller so skin slots preserve them in place */
  getOwnedMaterials(): Set<THREE.Material> {
    const out = new Set<THREE.Material>();
    for (const m of this.materials.getOwnedMaterials()) out.add(m);
    for (const m of this.lights.getOwnedMaterials()) out.add(m);
    for (const m of this.displays.getOwnedMaterials()) out.add(m);
    return out;
  }

  get has3dWipers(): boolean {
    return this.animations.has3dWipers;
  }

  getMirrorOverrides(): readonly ExtMirrorConfigEntry[] {
    return this.displays.getMirrorOverrides();
  }

  getAudioTweaks(): ExtAudioConfig | null {
    return this.displays.getAudioTweaks();
  }

  getOdometerKm(): { mainKm: number; tripKm: number } {
    return this.displays.getOdometerKm();
  }

  resetTripOdometer(): void {
    this.displays.resetTripOdometer();
  }

  update(telemetry: CarTelemetry, dtSeconds: number): void {
    const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? Math.min(dtSeconds, 0.25) : 1 / 60;
    this.elapsedS += dt;
    this.ctx.dtS = dt;
    this.ctx.nowS = this.elapsedS;

    this.materials.update(telemetry, this.ctx);
    this.lights.update(telemetry, this.ctx);
    this.animations.update(telemetry, this.ctx);
    this.particles.update(telemetry, this.ctx);
    this.displays.update(telemetry, this.ctx);
  }

  dispose(): void {
    this.displays.dispose();
    this.particles.dispose();
    this.animations.dispose();
    this.lights.dispose();
    this.materials.dispose();
  }
}
