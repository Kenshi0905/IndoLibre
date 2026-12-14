/**
 * Runtime controller for declarative car extension animations, extra switches, wipers, active wings,
 * and physics-driven shaking/deforming mesh effects (`CAR.extras.extFx`).
 *
 * Uses a single `THREE.AnimationMixer` with scrubbed paused actions for clip-backed entries,
 * rest-pose-preserving procedural transforms for node fallback entries, and zero per-frame
 * allocations during `update()`.
 */
import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import type {
  CarExtFx,
  CarExtFxFrameContext,
  ExtAnimationEntry,
  ExtExtraSwitchDef,
  ExtPhysicsMeshFxEntry,
  ExtSignalSource,
  Vec3,
} from "./car-ext-fx-types";
import { evaluateExtSignal, extNodeNameKeys, extraSlotOfSource, stepLagValue } from "./car-ext-signals";

type ExtraSlot = ExtExtraSwitchDef["slot"];

const EXTRA_SLOTS: readonly ExtraSlot[] = ["a", "b", "c", "d", "e", "f", "g", "h"];

/** Animations that open the body: a switch driving one of these opens a door, the bonnet or the boot */
const PANEL_KINDS: ReadonlySet<ExtAnimationEntry["kind"]> = new Set(["door", "hood", "boot"]);

const ANALOG_SOURCES: ReadonlySet<ExtSignalSource> = new Set([
  "rpm",
  "speed",
  "throttle",
  "steer",
  "turbo",
  "water_temp",
  "oil_temp",
]);

interface RestTransform {
  node: THREE.Object3D;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

interface ClipAnimationTrack {
  entry: ExtAnimationEntry;
  action: THREE.AnimationAction;
  duration: number;
  progress: number;
  prevProgress: number;
  wiperBend: number;
  prevBendRad: number;
  wiperNodes: THREE.Object3D[];
}

interface ProceduralAnimationTrack {
  entry: ExtAnimationEntry;
  node: THREE.Object3D;
  axis: THREE.Vector3;
  angleRad: number;
  translate: THREE.Vector3 | null;
  progress: number;
  prevProgress: number;
  wiperBend: number;
}

interface PhysicsMeshTrack {
  entry: ExtPhysicsMeshFxEntry;
  nodes: THREE.Object3D[];
  axis: THREE.Vector3;
  perpAxis: THREE.Vector3;
  phase: number;
  state: number;
  secondaryState: number;
}

// Module-level scratch math objects (zero per-frame allocations)
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _quatA = new THREE.Quaternion();
const _quatB = new THREE.Quaternion();
const _upRef = new THREE.Vector3(0, 1, 0);
const _sideRef = new THREE.Vector3(1, 0, 0);

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function remap01(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return 0;
  if (hi <= lo) return value >= lo ? 1 : 0;
  return clamp01((value - lo) / (hi - lo));
}

function safeAxis(axis: Vec3 | undefined, fallbackX = 1, fallbackY = 0, fallbackZ = 0): THREE.Vector3 {
  const v = new THREE.Vector3(
    axis && Number.isFinite(axis[0]) ? axis[0] : fallbackX,
    axis && Number.isFinite(axis[1]) ? axis[1] : fallbackY,
    axis && Number.isFinite(axis[2]) ? axis[2] : fallbackZ,
  );
  if (v.lengthSq() < 1e-8) {
    v.set(fallbackX, fallbackY, fallbackZ).normalize();
  } else {
    v.normalize();
  }
  return v;
}

function makePerpAxis(axis: THREE.Vector3): THREE.Vector3 {
  const ref = Math.abs(axis.dot(_upRef)) > 0.9 ? _sideRef : _upRef;
  return new THREE.Vector3().crossVectors(axis, ref).normalize();
}

function stepLinear(current: number, target: number, dtS: number, durationS: number): number {
  if (!(durationS > 1e-4) || !(dtS > 0)) return target;
  const maxStep = dtS / durationS;
  const diff = target - current;
  if (Math.abs(diff) <= maxStep) return target;
  return current + Math.sign(diff) * maxStep;
}

export class CarExtAnimations {
  readonly found: boolean;
  readonly has3dWipers: boolean;
  /** The extra switches that open a door, the bonnet or the boot here (an animation of this model is bound to them) */
  readonly panelSlots: readonly ExtraSlot[];

  private readonly root: THREE.Object3D;
  private readonly opponent: boolean;
  private readonly mixer: THREE.AnimationMixer | null;
  private readonly clipTracks: ClipAnimationTrack[] = [];
  private readonly proceduralTracks: ProceduralAnimationTrack[] = [];
  private readonly physicsTracks: PhysicsMeshTrack[] = [];
  private readonly restTransforms: RestTransform[] = [];
  private readonly restByNode = new Map<THREE.Object3D, RestTransform>();

  private readonly switches: Record<ExtraSlot, boolean> = {
    a: false,
    b: false,
    c: false,
    d: false,
    e: false,
    f: false,
    g: false,
    h: false,
  };

  // Pre-allocated merged frame context so evaluateExtSignal never allocates
  private readonly mergedSwitches: Record<ExtraSlot, boolean> = {
    a: false,
    b: false,
    c: false,
    d: false,
    e: false,
    f: false,
    g: false,
    h: false,
  };
  private readonly mergedCtx: CarExtFxFrameContext = {
    dtS: 0,
    nowS: 0,
    headlightsOn: false,
    highBeamOn: false,
    sunElevationDeg: 45,
    rainIntensity: 0,
    wiperPhase: 0,
    wiperActive: false,
    turnLeft: false,
    turnRight: false,
    hazard: false,
    extraSwitches: this.mergedSwitches,
    opponent: false,
  };

  private prevThrottle = 0;
  private liftOffJitter = 0;
  private hasPrevTelemetry = false;
  private lastRunId: number | undefined = undefined;

  constructor(
    root: THREE.Object3D,
    clips: readonly THREE.AnimationClip[],
    extFx: CarExtFx,
    opts?: { opponent?: boolean },
  ) {
    this.root = root;
    this.opponent = Boolean(opts?.opponent);

    // 1. Initialize extra switch defaults
    if (extFx.extraSwitches) {
      for (const def of extFx.extraSwitches) {
        if (def.slot in this.switches) {
          this.switches[def.slot] = Boolean(def.defaultOn);
        }
      }
    }

    // 2. Index scene graph nodes once for O(1) lookup (exact, sanitized, and rawName)
    const nodesByName = new Map<string, THREE.Object3D>();
    const nodesByLower = new Map<string, THREE.Object3D>();
    root.traverse((obj) => {
      if (obj.name) {
        if (!nodesByName.has(obj.name)) nodesByName.set(obj.name, obj);
        for (const k of extNodeNameKeys(obj.name)) {
          if (!nodesByLower.has(k)) nodesByLower.set(k, obj);
        }
      }
      const rawName = (obj.userData as { rawName?: unknown } | undefined)?.rawName;
      if (typeof rawName === "string" && rawName) {
        if (!nodesByName.has(rawName)) nodesByName.set(rawName, obj);
        for (const k of extNodeNameKeys(rawName)) {
          if (!nodesByLower.has(k)) nodesByLower.set(k, obj);
        }
      }
    });

    const findNode = (name: string | undefined): THREE.Object3D | null => {
      if (!name) return null;
      const exact = nodesByName.get(name);
      if (exact) return exact;
      for (const k of extNodeNameKeys(name)) {
        const hit = nodesByLower.get(k);
        if (hit) return hit;
      }
      return null;
    };

    const resolveNodes = (names: readonly string[] | undefined): THREE.Object3D[] => {
      if (!names || names.length === 0) return [];
      const out: THREE.Object3D[] = [];
      const seen = new Set<THREE.Object3D>();
      for (const n of names) {
        const node = findNode(n);
        if (node && !seen.has(node)) {
          seen.add(node);
          out.push(node);
        }
      }
      return out;
    };

    const findClip = (clipName: string | undefined): THREE.AnimationClip | null => {
      if (!clipName || clips.length === 0) return null;
      for (const c of clips) {
        if (c.name === clipName) return c;
      }
      const lower = clipName.toLowerCase();
      for (const c of clips) {
        if (c.name.toLowerCase() === lower) return c;
      }
      return null;
    };

    // Resolve shared windscreen wiper blade nodes (for bending wiper flex)
    const windscreenWiperNodes = resolveNodes(extFx.windscreen?.wiperNodes);
    const defaultWiperBend = Math.max(0, extFx.windscreen?.bendAmount ?? 0);

    // 3. Bind animation clips and procedural fallback animations
    let mixer: THREE.AnimationMixer | null = null;
    const ensureMixer = (): THREE.AnimationMixer => {
      if (!mixer) mixer = new THREE.AnimationMixer(root);
      return mixer;
    };

    let bound3dWipers = false;
    const animations = extFx.animations ?? [];
    for (const entry of animations) {
      const clip = findClip(entry.clipName);
      if (clip) {
        const m = ensureMixer();
        const action = m.clipAction(clip);
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();
        action.paused = true;
        action.time = 0;
        action.weight = 1;

        const wiperBend =
          entry.kind === "wiper" ? Math.max(0, entry.wiperBend ?? defaultWiperBend) : 0;

        let wiperNodes: THREE.Object3D[] = [];
        if (entry.kind === "wiper" && wiperBend > 0) {
          if (windscreenWiperNodes.length > 0) {
            wiperNodes = windscreenWiperNodes;
          } else if (entry.procedural?.node) {
            const pNode = findNode(entry.procedural.node);
            if (pNode) wiperNodes = [pNode];
          }
        }

        this.clipTracks.push({
          entry,
          action,
          duration: Math.max(0, clip.duration),
          progress: 0,
          prevProgress: 0,
          wiperBend,
          prevBendRad: 0,
          wiperNodes,
        });

        if (entry.kind === "wiper") {
          bound3dWipers = true;
        }
        continue;
      }

      if (entry.procedural) {
        const node = findNode(entry.procedural.node);
        if (node) {
          this.captureRest(node);
          const translate =
            entry.procedural.translate &&
            (entry.procedural.translate[0] !== 0 ||
              entry.procedural.translate[1] !== 0 ||
              entry.procedural.translate[2] !== 0)
              ? new THREE.Vector3(
                  entry.procedural.translate[0],
                  entry.procedural.translate[1],
                  entry.procedural.translate[2],
                )
              : null;

          this.proceduralTracks.push({
            entry,
            node,
            axis: safeAxis(entry.procedural.axis, 1, 0, 0),
            angleRad: THREE.MathUtils.degToRad(entry.procedural.angleDeg || 0),
            translate,
            progress: 0,
            prevProgress: 0,
            wiperBend:
              entry.kind === "wiper" ? Math.max(0, entry.wiperBend ?? defaultWiperBend) : 0,
          });

          if (entry.kind === "wiper") {
            bound3dWipers = true;
          }
        }
      }
    }

    // Fallback: if windscreen declares a 3D wiper clip that was not listed in animations[]
    if (!bound3dWipers && extFx.windscreen?.has3dWiperClip && clips.length > 0) {
      const wiperClip = clips.find((c) => /wiper/i.test(c.name));
      if (wiperClip) {
        const m = ensureMixer();
        const action = m.clipAction(wiperClip);
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();
        action.paused = true;
        action.time = 0;
        action.weight = 1;

        this.clipTracks.push({
          entry: {
            id: "windscreen_wiper_fallback",
            kind: "wiper",
            clipName: wiperClip.name,
            source: "always",
            durationS: 0.6,
            wiperBend: defaultWiperBend,
          },
          action,
          duration: Math.max(0, wiperClip.duration),
          progress: 0,
          prevProgress: 0,
          wiperBend: defaultWiperBend,
          prevBendRad: 0,
          wiperNodes: defaultWiperBend > 0 ? windscreenWiperNodes : [],
        });
        bound3dWipers = true;
      }
    }

    this.mixer = mixer;
    this.has3dWipers = bound3dWipers;
    const panels = new Set<ExtraSlot>();
    for (const { entry } of [...this.clipTracks, ...this.proceduralTracks]) {
      const slot = PANEL_KINDS.has(entry.kind) ? extraSlotOfSource(entry.source) : null;
      if (slot) panels.add(slot);
    }
    this.panelSlots = EXTRA_SLOTS.filter((s) => panels.has(s));

    // 4. Bind physics-driven shaking / deforming mesh effects
    const physicsEntries = extFx.physicsMeshFx ?? [];
    for (let i = 0; i < physicsEntries.length; i++) {
      const entry = physicsEntries[i];
      // Skip micro-vibrations on opponent cars to keep per-frame cost minimal
      if (
        this.opponent &&
        (entry.kind === "shaking_exhaust" ||
          entry.kind === "shaking_bonnet" ||
          entry.kind === "shaking_bumper" ||
          entry.kind === "seatbelt")
      ) {
        continue;
      }
      const nodes = resolveNodes(entry.nodes);
      if (nodes.length === 0) continue;
      for (const n of nodes) this.captureRest(n);

      const axis = safeAxis(entry.axis, 0, 1, 0);
      this.physicsTracks.push({
        entry,
        nodes,
        axis,
        perpAxis: makePerpAxis(axis),
        phase: i * 1.73,
        state: 0,
        secondaryState: 0,
      });
    }

    this.found =
      this.clipTracks.length > 0 ||
      this.proceduralTracks.length > 0 ||
      this.physicsTracks.length > 0 ||
      (extFx.extraSwitches?.length ?? 0) > 0;
  }

  private captureRest(node: THREE.Object3D): RestTransform {
    let rest = this.restByNode.get(node);
    if (!rest) {
      rest = {
        node,
        position: node.position.clone(),
        quaternion: node.quaternion.clone(),
        scale: node.scale.clone(),
      };
      this.restByNode.set(node, rest);
      this.restTransforms.push(rest);
    }
    return rest;
  }

  getExtraSwitches(): Record<ExtraSlot, boolean> {
    return { ...this.switches };
  }

  /** One switch's state (no copy: for every frame) */
  extraSwitchOn(slot: ExtraSlot): boolean {
    return this.switches[slot] === true;
  }

  setExtraSwitch(slot: ExtraSlot, on: boolean): void {
    if (slot in this.switches) {
      this.switches[slot] = Boolean(on);
    }
  }

  toggleExtraSwitch(slot: ExtraSlot): boolean {
    if (!(slot in this.switches)) return false;
    this.switches[slot] = !this.switches[slot];
    return this.switches[slot];
  }

  private buildMergedContext(ctx: CarExtFxFrameContext): CarExtFxFrameContext {
    const extOverrides = ctx.extraSwitches;
    for (let i = 0; i < EXTRA_SLOTS.length; i++) {
      const slot = EXTRA_SLOTS[i];
      const override = extOverrides[slot];
      this.mergedSwitches[slot] = override !== undefined ? Boolean(override) : this.switches[slot];
    }

    const m = this.mergedCtx;
    m.dtS = ctx.dtS;
    m.nowS = ctx.nowS;
    m.headlightsOn = ctx.headlightsOn;
    m.highBeamOn = ctx.highBeamOn;
    m.sunElevationDeg = ctx.sunElevationDeg;
    m.rainIntensity = ctx.rainIntensity;
    m.wiperPhase = ctx.wiperPhase;
    m.wiperActive = ctx.wiperActive;
    m.turnLeft = ctx.turnLeft;
    m.turnRight = ctx.turnRight;
    m.hazard = ctx.hazard;
    m.opponent = this.opponent || Boolean(ctx.opponent);
    return m;
  }

  private evaluateAnimationTarget(
    entry: ExtAnimationEntry,
    telemetry: CarTelemetry,
    ctx: CarExtFxFrameContext,
    isProcedural = false,
  ): number {
    let value = 0;
    if (entry.kind === "wiper") {
      if (!ctx.wiperActive) {
        value = 0;
      } else {
        const phase = clamp01(ctx.wiperPhase);
        // Procedural wipers sweep smoothly out (0..0.5) and back (0.5..1) via triangle wave instead of snapping
        value = isProcedural ? 1 - Math.abs(2 * phase - 1) : phase;
      }
    } else if (entry.kind === "wing") {
      if (entry.source === "drs") {
        value = telemetry.activeAeroMode === "X_MODE" || telemetry.f12026?.CHANGED_DRS_OPEN ? 1 : 0;
      } else if (entry.source === "brake") {
        // Airbrake deployment: supports either speed-gated threshold (minInput > 1.5 km/h) or direct pedal ramp
        if (entry.minInput !== undefined && entry.minInput > 1.5) {
          const speedFactor = remap01(
            telemetry.speedKmh,
            entry.minInput,
            entry.maxInput ?? Math.max(entry.minInput + 40, 140),
          );
          value = telemetry.brake > 0.2 ? clamp01(telemetry.brake) * speedFactor : 0;
        } else {
          value = remap01(telemetry.brake, entry.minInput ?? 0.1, entry.maxInput ?? 0.85);
        }
      } else if (entry.source === "speed") {
        value = remap01(telemetry.speedKmh, entry.minInput ?? 80, entry.maxInput ?? 220);
      } else {
        value = evaluateExtSignal(entry.source, telemetry, ctx, {
          inputThreshold: entry.minInput,
          inputMax: entry.maxInput,
        });
      }
    } else {
      value = evaluateExtSignal(entry.source, telemetry, ctx, {
        inputThreshold: entry.minInput,
        inputMax: entry.maxInput,
      });
    }
    return entry.invert ? 1 - clamp01(value) : value;
  }

  private advanceTrackProgress(
    entry: ExtAnimationEntry,
    current: number,
    target: number,
    dtS: number,
    ctx: CarExtFxFrameContext,
  ): number {
    if (entry.kind === "wiper") {
      if (ctx.wiperActive) {
        // Sync directly with the windscreen wiper sweep phase
        return target;
      }
      // Return smoothly to parked position when wipers are switched off
      return stepLinear(current, 0, dtS, Math.max(0.25, entry.durationS || 0.6));
    }

    if (entry.loop) {
      const cycleS = Math.max(0.05, entry.durationS || 1.0);
      if (target > 0.05) {
        return (current + (dtS / cycleS) * target) % 1;
      }
      return stepLinear(current, 0, dtS, Math.min(cycleS, 0.5));
    }

    return stepLinear(current, target, dtS, entry.durationS);
  }

  private shapeProgress(entry: ExtAnimationEntry, progress: number): number {
    if (
      entry.kind === "wiper" ||
      entry.loop ||
      ANALOG_SOURCES.has(entry.source) ||
      (entry.kind === "wing" && entry.source === "brake")
    ) {
      return clamp01(progress);
    }
    return smoothstep01(progress);
  }

  private computeWiperBendRad(
    bendAmount: number,
    progress: number,
    prevProgress: number,
    dtS: number,
    speedKmh: number,
    wiperActive: boolean,
  ): number {
    if (!(bendAmount > 0)) return 0;
    const speedFactor = clamp01(speedKmh / 240);
    const vel = dtS > 1e-4 ? THREE.MathUtils.clamp((progress - prevProgress) / dtS, -4, 4) : 0;
    // Aero pressure lifts/bends blades gently at high speed; sweep inertia flexes with blade velocity
    const aeroDeg = speedFactor * speedFactor * 3.0 * bendAmount * (wiperActive || progress > 0.01 ? 1.0 : 0.25);
    const sweepDeg = vel * 0.9 * bendAmount;
    return THREE.MathUtils.degToRad(THREE.MathUtils.clamp(aeroDeg + sweepDeg, -6, 6));
  }

  update(telemetry: CarTelemetry, ctx: CarExtFxFrameContext): void {
    if (!this.found) return;

    const dtS = Number.isFinite(ctx.dtS) && ctx.dtS > 0 ? Math.min(0.1, ctx.dtS) : 0;
    const isOpponent = this.opponent || Boolean(ctx.opponent);

    if (telemetry.runId !== undefined && telemetry.runId !== this.lastRunId) {
      this.lastRunId = telemetry.runId;
      this.liftOffJitter = 0;
      this.hasPrevTelemetry = false;
      for (let i = 0; i < this.physicsTracks.length; i++) {
        this.physicsTracks[i].state = 0;
        this.physicsTracks[i].secondaryState = 0;
      }
    }

    const mergedCtx = this.buildMergedContext(ctx);

    // Track sudden throttle lift-off jitter for shaking exhausts
    const throttle = clamp01(telemetry.throttle || 0);
    if (this.hasPrevTelemetry && dtS > 0) {
      const drop = this.prevThrottle - throttle;
      if (drop > 0.22 && telemetry.rpm > 2400) {
        this.liftOffJitter = Math.min(1, this.liftOffJitter + drop * 1.15);
      }
      this.liftOffJitter = stepLagValue(this.liftOffJitter, 0, dtS, 0, 0.32);
    }
    this.prevThrottle = throttle;
    this.hasPrevTelemetry = true;

    // 1. Scrub clip-backed animations and evaluate AnimationMixer once
    if (this.mixer && this.clipTracks.length > 0) {
      // Remove previous frame's elastic wiper bend before mixer evaluation so bend never accumulates
      for (let i = 0; i < this.clipTracks.length; i++) {
        const track = this.clipTracks[i];
        if (Math.abs(track.prevBendRad) > 1e-6 && track.wiperNodes.length > 0) {
          _quatA.setFromAxisAngle(_sideRef, -track.prevBendRad);
          for (let j = 0; j < track.wiperNodes.length; j++) {
            track.wiperNodes[j].quaternion.multiply(_quatA);
          }
          track.prevBendRad = 0;
        }
      }
      for (let i = 0; i < this.clipTracks.length; i++) {
        const track = this.clipTracks[i];
        track.prevProgress = track.progress;
        const target = this.evaluateAnimationTarget(track.entry, telemetry, mergedCtx, false);
        track.progress = this.advanceTrackProgress(
          track.entry,
          track.progress,
          target,
          dtS,
          mergedCtx,
        );
        const shaped = this.shapeProgress(track.entry, track.progress);
        track.action.time = shaped * track.duration;
      }
      this.mixer.update(0);

      // Apply subtle elastic bend on clip-driven wiper blade nodes (player car only)
      if (!isOpponent) {
        for (let i = 0; i < this.clipTracks.length; i++) {
          const track = this.clipTracks[i];
          if (!(track.wiperBend > 0) || track.wiperNodes.length === 0) continue;
          const bendRad = this.computeWiperBendRad(
            track.wiperBend,
            track.progress,
            track.prevProgress,
            dtS,
            telemetry.speedKmh || 0,
            mergedCtx.wiperActive,
          );
          if (Math.abs(bendRad) < 1e-5) continue;
          _quatA.setFromAxisAngle(_sideRef, bendRad);
          for (let j = 0; j < track.wiperNodes.length; j++) {
            track.wiperNodes[j].quaternion.multiply(_quatA);
          }
          track.prevBendRad = bendRad;
        }
      }
    }

    // 2. Restore captured rest transforms for procedural & physics-FX nodes before composing
    for (let i = 0; i < this.restTransforms.length; i++) {
      const r = this.restTransforms[i];
      r.node.position.copy(r.position);
      r.node.quaternion.copy(r.quaternion);
      r.node.scale.copy(r.scale);
    }

    // 3. Apply procedural fallback animations
    for (let i = 0; i < this.proceduralTracks.length; i++) {
      const track = this.proceduralTracks[i];
      track.prevProgress = track.progress;
      const target = this.evaluateAnimationTarget(track.entry, telemetry, mergedCtx, true);
      track.progress = this.advanceTrackProgress(
        track.entry,
        track.progress,
        target,
        dtS,
        mergedCtx,
      );
      const shaped = this.shapeProgress(track.entry, track.progress);

      let angle = track.angleRad * shaped;
      if (!isOpponent && track.wiperBend > 0) {
        angle += this.computeWiperBendRad(
          track.wiperBend,
          track.progress,
          track.prevProgress,
          dtS,
          telemetry.speedKmh || 0,
          mergedCtx.wiperActive,
        );
      }

      if (Math.abs(angle) > 1e-6) {
        _quatA.setFromAxisAngle(track.axis, angle);
        track.node.quaternion.multiply(_quatA);
      }
      if (track.translate && shaped > 1e-6) {
        track.node.position.addScaledVector(track.translate, shaped);
      }
    }

    // 4. Apply physics-driven shaking / deforming mesh FX
    if (this.physicsTracks.length > 0) {
      this.updatePhysicsMeshFx(telemetry, dtS, isOpponent);
    }
  }

  private updatePhysicsMeshFx(telemetry: CarTelemetry, dtS: number, isOpponent: boolean): void {
    const speedKmh = Math.max(0, telemetry.speedKmh || 0);
    const rpm = Math.max(0, telemetry.rpm || 0);
    const engineRunning = rpm > 200 && !telemetry.engineStalled && !telemetry.iceOff;
    const damage = telemetry.practiceDamage ?? telemetry.race?.damage;

    for (let i = 0; i < this.physicsTracks.length; i++) {
      const track = this.physicsTracks[i];
      const { entry } = track;
      const kind = entry.kind;

      if (isOpponent && kind !== "deforming_hood" && kind !== "deforming_rear") {
        continue;
      }

      if (kind === "shaking_exhaust") {
        if (!engineRunning) continue;
        const rpmScale = entry.rpmScale ?? 1;
        const idleRumble = remap01(2200 - rpm, 0, 1400) * 0.75;
        const highRpmVib = clamp01((rpm - 2000) / 7000) * 0.65 * rpmScale;
        const throttleLoad = 0.25 + 0.75 * clamp01(telemetry.throttle || 0);
        const liftOffBoost = this.liftOffJitter * 0.85;
        const ampFactor = Math.min(1.6, (idleRumble + highRpmVib) * throttleLoad + liftOffBoost);

        const baseFreq = entry.frequencyHz > 0 ? entry.frequencyHz : 28;
        const freq = baseFreq * (0.65 + clamp01(rpm / 8000) * 0.9);
        track.phase = (track.phase + dtS * freq * Math.PI * 2) % (Math.PI * 200);

        const wave =
          Math.sin(track.phase) * 0.68 +
          Math.sin(track.phase * 1.93 + 1.1) * 0.32;
        const disp = (entry.amplitudeM || 0.004) * ampFactor * wave;
        const rotRad = disp * 0.45;

        _vecA.copy(track.axis).multiplyScalar(disp);
        _quatA.setFromAxisAngle(track.perpAxis, rotRad);

        for (let j = 0; j < track.nodes.length; j++) {
          const n = track.nodes[j];
          n.position.add(_vecA);
          n.quaternion.multiply(_quatA);
        }
        continue;
      }

      if (kind === "shaking_bonnet" || kind === "shaking_bumper") {
        const speedScale = entry.speedScale ?? 1;
        const speedNorm = clamp01(speedKmh / 220);
        const aeroBuffet = speedNorm * speedNorm * 0.8 * speedScale;

        const vertG = telemetry.chassisVerticalG ?? telemetry.verticalG ?? 1;
        const bumpDelta = Math.abs(vertG - 1);
        const kerbBoost = telemetry.onKerbLeft || telemetry.onKerbRight ? 0.55 : 0;
        const bumpTarget = clamp01(bumpDelta * 0.8 + kerbBoost * clamp01(speedKmh / 50));
        track.state = stepLagValue(track.state, bumpTarget, dtS, 0.02, 0.2);

        const totalAmp = aeroBuffet + track.state * 0.9;
        if (totalAmp < 1e-4) continue;

        const baseFreq = entry.frequencyHz > 0 ? entry.frequencyHz : 14;
        const freq = baseFreq * (0.8 + speedNorm * 0.7);
        track.phase = (track.phase + dtS * freq * Math.PI * 2) % (Math.PI * 200);

        const wave =
          Math.sin(track.phase) * 0.72 +
          Math.sin(track.phase * 2.17 + 0.7) * 0.28;
        const disp = (entry.amplitudeM || 0.004) * totalAmp * wave;
        const tiltRad = disp * 0.35;

        _vecA.copy(track.axis).multiplyScalar(disp);
        _quatA.setFromAxisAngle(track.perpAxis, tiltRad);

        for (let j = 0; j < track.nodes.length; j++) {
          const n = track.nodes[j];
          n.position.add(_vecA);
          n.quaternion.multiply(_quatA);
        }
        continue;
      }

      if (kind === "deforming_hood" || kind === "deforming_rear") {
        const targetDmg = clamp01(
          kind === "deforming_hood" ? (damage?.front ?? 0) : (damage?.rear ?? 0),
        );
        // Smooth rise on impact; fast snap back on repair/reset
        track.state =
          targetDmg < track.state - 0.1
            ? targetDmg
            : stepLagValue(track.state, targetDmg, dtS, 0.08, 0.15);

        if (track.state < 0.004) continue;

        const amp = Math.max(entry.amplitudeM || 0.005, 0.005);
        // Progressive bend/buckle displacement plus subtle aero rattle at speed when damaged
        const speedNorm = clamp01(speedKmh / 200);
        const freq = entry.frequencyHz > 0 ? entry.frequencyHz : 12;
        track.phase = (track.phase + dtS * freq * Math.PI * 2) % (Math.PI * 200);
        const rattle =
          !isOpponent && speedNorm > 0.05
            ? Math.sin(track.phase) * amp * 0.6 * track.state * speedNorm
            : 0;

        const staticShift = amp * 5.0 * track.state + rattle;
        const tiltSign = kind === "deforming_hood" ? -1 : 1;
        const tiltRad = THREE.MathUtils.degToRad(5.5 * track.state * tiltSign) + rattle * 0.5;

        _vecA.copy(track.axis).multiplyScalar(staticShift);
        _quatA.setFromAxisAngle(track.perpAxis, tiltRad);

        for (let j = 0; j < track.nodes.length; j++) {
          const n = track.nodes[j];
          n.position.add(_vecA);
          n.quaternion.multiply(_quatA);
        }
        continue;
      }

      if (kind === "seatbelt") {
        // Braking (negative longitudinalG) pulls the driver/belt forward under tension
        const brakingG = Math.max(0, -(telemetry.longitudinalG || 0));
        const targetTension = clamp01(brakingG / 2.2);
        const targetLat = THREE.MathUtils.clamp((telemetry.lateralG || 0) / 2.5, -1, 1);

        track.state = stepLagValue(track.state, targetTension, dtS, 0.06, 0.12);
        track.secondaryState = stepLagValue(track.secondaryState, targetLat, dtS, 0.08, 0.12);

        if (track.state < 1e-4 && Math.abs(track.secondaryState) < 1e-4) continue;

        const amp = entry.amplitudeM || 0.008;
        _vecA.copy(track.axis).multiplyScalar(amp * track.state);
        _vecB.copy(track.perpAxis).multiplyScalar(amp * 0.45 * track.secondaryState);
        _vecA.add(_vecB);
        _quatB.setFromAxisAngle(track.perpAxis, THREE.MathUtils.degToRad(2.2 * track.state));

        for (let j = 0; j < track.nodes.length; j++) {
          const n = track.nodes[j];
          n.position.add(_vecA);
          n.quaternion.multiply(_quatB);
        }
      }
    }
  }

  dispose(): void {
    for (let i = 0; i < this.clipTracks.length; i++) {
      const track = this.clipTracks[i];
      if (Math.abs(track.prevBendRad) > 1e-6 && track.wiperNodes.length > 0) {
        _quatA.setFromAxisAngle(_sideRef, -track.prevBendRad);
        for (let j = 0; j < track.wiperNodes.length; j++) {
          track.wiperNodes[j].quaternion.multiply(_quatA);
        }
        track.prevBendRad = 0;
      }
    }
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.root);
    }
    for (let i = 0; i < this.restTransforms.length; i++) {
      const r = this.restTransforms[i];
      r.node.position.copy(r.position);
      r.node.quaternion.copy(r.quaternion);
      r.node.scale.copy(r.scale);
    }
    this.clipTracks.length = 0;
    this.proceduralTracks.length = 0;
    this.physicsTracks.length = 0;
    this.restTransforms.length = 0;
    this.restByNode.clear();
  }
}
