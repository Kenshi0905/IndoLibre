/**
 * The page's stand-in for a car that the simulation worker drives.
 *
 * The page keeps its own car (the twin): the garage, the menus and every setting read and write it as before, and each
 * change is sent on to the worker's car, so the two are set up alike. While the worker drives, the twin stands still
 * and everything that moves (pose, speeds, wheels, telemetry) is read from the worker's latest state instead. When the
 * worker does not drive (it is not ready, it failed, or the page keeps the car: a wheel whose force WebHID plays), the
 * stand-in is the twin: it steps it and reads it. An AI race the worker runs places the car itself (`placeTwin`).
 *
 * A call that places the car (the grid, a teleport) is made on the twin at once, and the twin is what
 * is read until the worker's first state from after that placement arrives: the game never sees the car where it was.
 *
 * The worker takes the car over only fresh on the grid (a new car, a session start, a restart), where its car and the
 * twin are alike: a car on the move has tyre heat, wear and fuel the other does not, so once the page has driven the
 * twin it keeps it until the next grid start. The page can take the car back at any time (a race starting), from where
 * the worker had it.
 *
 * In lockstep, a worker that falls behind the frames is not sent more of them: while more than `MAX_UNANSWERED_FRAMES`
 * are unanswered, a frame is held back, and its time goes with the next frame sent, which steps the car by all of it
 * with the newest controls, as one frame at a lower frame rate would. Its one-frame presses go with that frame too, one
 * of each kind a frame, so none is lost or merged into another. The frames the page draws meanwhile carry the worker's
 * last state forward, as they do while any state is on its way.
 */
import * as THREE from "three";
import type { CarTelemetry, ControlInputs } from "@/types/f1";
import type { SimulatorCar } from "../simulator-car";
import { blankCarState, CarStateView } from "./car-state";
import { CAR_CALLABLE, CAR_SETTABLE, type CarCallable, type CarSettable, type InlineFfbFrame, type PageRaceControl, type SimCommand, type SimEvent } from "./sim-protocol";
import { createSharedStateMeta, type SharedSimMemory } from "./sim-shared";

/**
 * How the stand-in treats each member of a car. Typed over every `SimulatorCar` member, so a new one does not compile
 * until it is given a kind here.
 *
 * - `moving`: read from the worker's state while it drives, never written
 * - `movingSet`: read from the worker's state; a write goes to the twin and the worker
 * - `config`: read from the twin; a write goes to the twin and the worker
 * - `local`: the twin's alone (data the worker's own car has for itself, or that cannot cross threads)
 * - `call`: run on the twin and sent to the worker
 * - `liveCall`: run on the twin, sent to the worker only while it drives (per-frame feeds, contact)
 * - `place`: as `call`, and the twin is read until the worker has caught up
 * - `localCall`: run on the twin alone
 * - `own`: handled by name below
 */
type MemberKind = "moving" | "movingSet" | "config" | "local" | "call" | "liveCall" | "place" | "localCall" | "own";

const MEMBERS: Record<keyof SimulatorCar, MemberKind> = {
  telemetry: "moving",
  worldPosition: "moving",
  worldQuaternion: "moving",
  worldVelocity: "moving",
  telemetryPose: "moving",
  wheels: "moving",
  tyreVisuals: "moving",
  vyMs: "moving",
  yawRateRadS: "moving",
  steerAngleNorm: "moving",
  pitchRad: "moving",
  rollRad: "moving",
  rideHeightOffsetM: "moving",
  wheelRotationRad: "moving",
  ersEnergyJ: "moving",
  sMeters: "movingSet",
  lateralOffsetM: "movingSet",
  vxMs: "movingSet",
  activeAeroMode: "movingSet",

  aiAutopilot: "config",
  aiPaceScale: "config",
  aiLineBiasM: "config",
  aiSpeedCapMs: "config",
  aiTopSpeedOpen: "config",
  aiSteerGain: "config",
  aeroPreset: "config",
  assistPreset: "config",
  gamepadAssistEnabled: "config",
  autoGearbox: "config",
  autoClutch: "config",
  restInNeutral: "config",
  autoXMode: "config",
  autoOvertake: "config",
  tireCompound: "config",
  // The car's data, the same on the twin and the worker's car
  tyreCompounds: "local",
  qualifyingCompound: "local",
  trackLimitsMode: "config",
  trackLimitsHold: "config",
  gridHold: "config",
  inRace: "config",
  speedLimiterMs: "config",
  aiSelfRecovery: "config",
  aiKickdown: "config",

  groundQuery: "local",
  wheelbaseM: "local",
  cgHeightM: "local",
  maxSteerAngleRad: "local",
  contactMassKg: "local",
  contactYawInertiaKgM2: "local",
  contactBox: "local",
  brakingGuide: "local",
  vehicleId: "local",
  racingLineId: "local",
  overtakingRules: "local",
  // Race control's callbacks cannot cross threads: an AI race in the worker wires its own there, and an online race's
  // answers go with each frame's controls (`RemoteCarLink.raceControl`); in practice the aids are free
  raceControl: "local",
  // The AI field's plans for its own cars: never the player's in practice
  aiTargetSpeedMs: "local",
  aiPlan: "local",
  aiAutoTyres: "local",
  aiSkill: "local",
  aiErsIntent: "local",

  setTyreSetup: "call",
  fitNewTyres: "call",
  rechargeInPits: "call",
  applyChassisSetup: "call",
  setLiveTuner: "call",
  setOvertakingRules: "call",
  setDamageEffects: "call",
  setSimRealism: "call",
  setRaceFuel: "call",
  setEnergySession: "call",
  invalidateLap: "liveCall",
  setAeroWakeState: "liveCall",
  setTrackEvolutionSample: "liveCall",
  setWeatherSample: "liveCall",
  activateBoostOverride: "liveCall",
  applyRigidBodyCollision: "liveCall",
  resetToStartGrid: "place",
  teleportToDistance: "place",
  teleportToTurn: "place",
  restorePose: "place",
  // AI cars only (the field drives them in the worker or on the page): never the player's remote twin
  driveInPitLane: "localCall",
  leavePitLane: "localCall",
  endPitDrive: "localCall",

  getTyreSetup: "localCall",
  getChassisSetup: "localCall",
  getLiveTunerState: "localCall",
  aiPlanGrip: "localCall",
  aiTyreGrip: "localCall",
  tyreWearToCliff: "localCall",
  aiPlayerGap: "localCall",
  aiPhysicsLod: "localCall",
  towBrakeLossMs2: "localCall",
  aiBaseSpeedProfile: "localCall",
  createAiPeerCar: "localCall",
  raceFuelLap: "localCall",

  renderLeadS: "own",
  drawLapTimeS: "own",
  steeringAssist: "own",
  step: "own",
  attachTrackRoot: "own",
};

const settable: ReadonlySet<string> = new Set(CAR_SETTABLE);
const callable: ReadonlySet<string> = new Set(CAR_CALLABLE);
const kindOf = (key: string | symbol): MemberKind | undefined =>
  typeof key === "string" && Object.hasOwn(MEMBERS, key) ? MEMBERS[key as keyof SimulatorCar] : undefined;

/** The state is carried forward (or back, when it is from after the frame's time) no further than this (s) */
const MAX_RENDER_LEAD_S = 0.05;
/** Steering-torque samples kept while the game does not take them (a quarter of a second at 500 Hz) */
const MAX_PENDING_FFB = 128;
/**
 * Lockstep: while more than this many frames sent to the worker are unanswered, the next is held back. A worker that
 * keeps up answers each before the next frame, or the one after it at worst (its message on the way as a frame begins)
 */
const MAX_UNANSWERED_FRAMES = 2;
/** Held-back frames go with the next one regardless once their time reaches this (s): the page's longest frame */
const MAX_HELD_S = 0.25;
/** The one-frame presses a frame carries (`ControlInputs`), besides Reverse/Drive (`selectGear`) */
const PRESS_KEYS = ["shiftUp", "shiftDown", "neutral", "toggleXMode", "overtake"] as const;
type PressKey = (typeof PRESS_KEYS)[number];

export interface RemoteCarLink {
  /** Sends a command about this car to the worker (dropped once the worker has been given another car) */
  post(command: SimCommand): void;
  /** Sends the track root's colliders to the worker, once per root */
  sendColliders(root: THREE.Object3D): void;
  /**
   * The car runs in lockstep with the frames (a steering wheel's, and every car online): each frame's controls carry its
   * time (`sim-runtime.ts`)
   */
  lockstep?(): boolean;
  /** The race control the page answers for the car this frame (an online race's), sent with a lockstep frame's controls */
  raceControl?(): PageRaceControl | null;
  /** Inline FFB frame metadata to coalesce onto this frame's `inputs` command (1 message instead of 2) */
  ffbFrame?(): InlineFfbFrame | null;
  /** Lockstep frames sent to the worker that it has not handled yet, as far as the page knows */
  unanswered?(): number;
  /** Zero-copy shared memory when SAB hot path is active */
  readonly sharedMemory?: SharedSimMemory | null;
  /** Adopted car number for matching SAB seqlock snapshots */
  readonly carNumber?: number;
}

export interface RemoteCar {
  /** The stand-in: hand it to the game as the player's car */
  readonly car: SimulatorCar;
  /** The page's own car behind it */
  readonly twin: SimulatorCar;
  /** The worker has built its car and can drive it */
  readonly ready: boolean;
  /** The worker is driving */
  readonly remote: boolean;
  /** Hands the car to the worker (true: only once it is ready, and the car fresh on the grid) or back to the page */
  setRemote(on: boolean): void;
  /** Once per frame, after the frame's step (if any): stops the worker's clock when the game stopped driving */
  endFrame(): void;
  /** The worker drove the car in the frame just ended (its controls went to the worker) */
  readonly droveLastFrame: boolean;
  /**
   * The time the worker's state the car is read from is of (ms, its `wallMs`: in lockstep the time of the frame that
   * stepped it), before it is carried forward to a frame; null while the twin is read (not the worker's, or a placement
   * not caught up yet)
   */
  readonly stateWallMs: number | null;
  /** The worker's events about this car */
  receive(event: SimEvent): void;
  /** Reads the latest SAB seqlock snapshot directly into the view without waiting for `onmessage`; returns true if updated */
  syncShared(): boolean;
  /** Lockstep frames held back so far while the worker was behind (their time went with the next frame sent) */
  readonly framesHeld: number;
  /** The worker failed: the page drives the car from here on */
  readonly failed: boolean;
  /**
   * For a placement the worker makes itself (an AI race's grid): places the twin with `place`, as near as the page
   * can tell, without sending it, and returns the placement's number for the command that has the worker place its
   * car. The twin is read until the worker's first state from after it arrives, and is fresh on the grid again; a
   * worker not ready yet takes the car once it is, the twin held still meanwhile
   */
  placeTwin(place: (twin: SimulatorCar) => void): number;
}

const _forward = new THREE.Vector3();

/**
 * `wallNowMs`: the time the frame is drawn for, on the clock the simulation stamps its states with
 * (`performance.timeOrigin + performance.now()`)
 */
export function createRemoteCar(twin: SimulatorCar, link: RemoteCarLink, wallNowMs: () => number): RemoteCar {
  const view = new CarStateView(structuredClone(twin.telemetry) as CarTelemetry);
  let ready = false;
  let failed = false;
  let remote = false;
  /** Placements made so far, and the one the worker's latest state is from */
  let epoch = 0;
  let stateEpoch = -1;
  let stateWallMs = 0;
  let stateLeadS = 0;
  let pendingFfb: number[] = [];
  /** Lockstep frames held back while the worker is behind: their time, how many, and the newest one's controls and time */
  let heldS = 0;
  let heldFrames = 0;
  let framesHeld = 0;
  let heldInputs: Partial<ControlInputs> = {};
  let heldWallMs = 0;
  /** Inline FFB frame state held back alongside held lockstep frames */
  let heldFfbDtS = 0;
  let heldFfbActive = false;
  let heldFfbRimDeg: number | null = null;
  let hasHeldFfb = false;
  /** Preallocated scratch objects for zero-allocation SAB seqlock reads */
  const sabState = blankCarState();
  const sabMeta = createSharedStateMeta();
  const sabSectors: [number, number, number] = [0, 0, 0];
  let lastSabSeq = 0;
  /** Epoch whose SAB seqlock snapshot carried atomic lap/recorder telemetry (matched to `view.telemetryPose`) */
  let sabLapEpoch = -1;
  /**
   * One-frame presses (paddles, neutral, the X-mode and Overtake buttons, Reverse/Drive) not sent yet: those of the frames
   * held back, and any a frame sent could not carry. A frame carries one of each kind, as each frame the page steps
   * itself would (two Overtake presses are on, then off: as one, only on); the rest go with the next frames, in order
   */
  const pressesOwed: Record<PressKey, number> = { shiftUp: 0, shiftDown: 0, neutral: 0, toggleXMode: 0, overtake: 0 };
  const gearsOwed: (-1 | 1)[] = [];
  let owed = 0;
  let stepped = false;
  let wasStepping = false;
  /** The twin is as the last grid start left it: the worker's car, given the same calls, is its like */
  let twinFresh = false;
  /**
   * The worker placed the car itself (`placeTwin`) and drives it from there, but is not ready yet (a car just made):
   * the twin is held where it was placed, fresh, until the worker can take it
   */
  let awaitingWorker = false;
  /** The worker drives and its state is from after the last placement: what moves is read from it */
  const live = () => remote && stateEpoch === epoch;

  const yawOf = (q: THREE.Quaternion) => {
    _forward.set(0, 0, 1).applyQuaternion(q);
    return Math.atan2(_forward.x, _forward.z);
  };
  /** Puts the twin where the worker's car is (the page takes the car back) */
  const syncTwinToWorker = () => {
    if (stateEpoch !== epoch) return;
    const p = view.worldPosition;
    if (twin.restorePose) {
      twin.restorePose({
        x: p.x,
        z: p.z,
        yawRad: yawOf(view.worldQuaternion),
        speedMs: view.vxMs,
        s: view.sMeters,
        lapCount: view.telemetry.lapCount,
        ...(view.telemetry.outLap !== undefined ? { outLap: view.telemetry.outLap } : {}),
        pitLane: Boolean(view.telemetry.pitLane),
      });
    } else twin.teleportToDistance(view.sMeters, view.vxMs, view.lateralOffsetM);
    twinFresh = false;
  };

  /** Applies the atomic lap-timing and lap-recorder channels from the last SAB snapshot (`sabMeta`) onto `view.telemetry` */
  const applySabLapTelemetry = (): void => {
    if (!sabMeta.hasLapTelemetry) return;
    const t = view.telemetry;
    t.lapCount = sabMeta.lapCount;
    t.currentLapTimeMs = sabMeta.currentLapMs;
    t.lastLapTimeMs = sabMeta.lastLapMs;
    t.bestLapTimeMs = sabMeta.bestLapMs;
    t.lapInvalid = sabMeta.lapInvalid;
    t.lastLapValid = sabMeta.lastLapValid;
    t.offTrack = sabMeta.offTrack;
    t.outLap = sabMeta.outLap;
    if (sabMeta.hasRecorderTelemetry) {
      t.trackDistanceM = sabMeta.trackDistanceM;
      t.speedKmh = sabMeta.speedKmh;
      sabSectors[0] = sabMeta.sectorTimesMs[0];
      sabSectors[1] = sabMeta.sectorTimesMs[1];
      sabSectors[2] = sabMeta.sectorTimesMs[2];
      t.sectorTimesMs = sabSectors;
      t.throttle = sabMeta.throttle;
      t.brake = sabMeta.brake;
      t.steering = sabMeta.steering;
      t.gear = sabMeta.gear;
    }
  };

  /** Pulls the newest SAB seqlock snapshot and FFB ring samples directly into `view` without waiting for `onmessage` */
  const syncShared = (): boolean => {
    const mem = link.sharedMemory;
    if (!mem) return false;
    const curSeq = mem.stateSeq();
    if (curSeq === 0 || (curSeq & 1) !== 0) {
      if (!remote) mem.discardFfbSamples();
      return false;
    }
    if (curSeq === lastSabSeq) {
      // Same committed epoch & car: drain any newly pushed FFB subframes while driving
      if (remote && stateEpoch === epoch) {
        mem.drainFfbSamples(pendingFfb);
        if (pendingFfb.length > MAX_PENDING_FFB) pendingFfb.splice(0, pendingFfb.length - MAX_PENDING_FFB);
      } else {
        mem.discardFfbSamples();
      }
      return false;
    }
    if (!mem.readCarState(sabState, sabMeta)) return false;
    if ((link.carNumber !== undefined && sabMeta.car !== link.carNumber) || sabMeta.epoch !== epoch) {
      // Stale car or pre-reset epoch: discard any leftover FFB samples from the old epoch instead of draining them
      mem.discardFfbSamples();
      return false;
    }
    lastSabSeq = sabMeta.seq;
    view.apply(sabState);
    if (sabMeta.hasLapTelemetry) {
      // Keep lap-critical & recorder channels AND `telemetryPose` atomically locked to this exact SAB snapshot
      applySabLapTelemetry();
      view.syncTelemetryPose();
      sabLapEpoch = sabMeta.epoch;
    } else if (sabLapEpoch === sabMeta.epoch) {
      sabLapEpoch = -1;
    }
    stateEpoch = sabMeta.epoch;
    stateWallMs = sabMeta.wallMs;
    stateLeadS = sabMeta.leadS;
    if (remote) {
      mem.drainFfbSamples(pendingFfb);
      if (pendingFfb.length > MAX_PENDING_FFB) pendingFfb.splice(0, pendingFfb.length - MAX_PENDING_FFB);
    } else {
      mem.discardFfbSamples();
    }
    return true;
  };

  const step = (dtSeconds: number, inputs: Partial<ControlInputs>): unknown => {
    if (!remote) {
      if (awaitingWorker && !failed) return twin.telemetry;
      twinFresh = false;
      return twin.step(dtSeconds, inputs);
    }
    stepped = true;
    const ffbFrame = link.ffbFrame?.() ?? null;
    if (link.lockstep?.()) {
      if ((link.unanswered?.() ?? 0) > MAX_UNANSWERED_FRAMES && heldS + dtSeconds <= MAX_HELD_S) {
        // The worker is behind: this frame waits for the next one sent, which steps its time too
        heldS += dtSeconds;
        heldFrames++;
        framesHeld++;
        heldInputs = inputs;
        heldWallMs = wallNowMs();
        if (ffbFrame) {
          heldFfbDtS += ffbFrame.dtS;
          heldFfbActive = ffbFrame.active;
          heldFfbRimDeg = ffbFrame.rimDeg;
          hasHeldFfb = true;
        }
        owePresses(inputs);
      } else if (heldFrames > 0 || owed > 0) {
        owePresses(inputs);
        const mergedFfb: InlineFfbFrame | null =
          ffbFrame || hasHeldFfb
            ? {
                active: ffbFrame ? ffbFrame.active : heldFfbActive,
                rimDeg: ffbFrame ? ffbFrame.rimDeg : heldFfbRimDeg,
                dtS: Math.min(0.1, heldFfbDtS + (ffbFrame ? ffbFrame.dtS : 0)),
              }
            : null;
        postFrame(withOwedPresses(inputs), heldS + dtSeconds, wallNowMs(), heldFrames, mergedFfb);
        heldS = 0;
        heldFrames = 0;
        heldFfbDtS = 0;
        hasHeldFfb = false;
      } else postFrame(inputs, dtSeconds, wallNowMs(), 0, ffbFrame);
    } else {
      sendHeld();
      link.post(ffbFrame ? { type: "inputs", inputs, ffbFrame } : { type: "inputs", inputs });
    }
    // The steering torque of the ticks since the last frame, for the force feedback to play
    view.telemetry.ffbSubframeSamples = pendingFfb;
    pendingFfb = [];
    if (!live()) return twin.telemetry;
    // The worker's state is from a few milliseconds before the time the frame is drawn for, or from just after it when
    // the frame's code runs late: carried to the frame's time either way
    if (wasStepping) {
      view.carryForward(THREE.MathUtils.clamp((wallNowMs() - stateWallMs) / 1000 + stateLeadS, -MAX_RENDER_LEAD_S, MAX_RENDER_LEAD_S));
    }
    return view.telemetry;
  };

  /** A lockstep frame to the worker: `folded` frames held back before it, whose time `dtS` includes */
  const postFrame = (inputs: Partial<ControlInputs>, dtS: number, wallMs: number, folded: number, ffbFrame: InlineFfbFrame | null = null) => {
    const rc = link.raceControl?.() ?? null;
    link.post({
      type: "inputs",
      inputs,
      frame: folded > 0 ? { dtS, wallMs, folded } : { dtS, wallMs },
      ...(rc ? { rc } : {}),
      ...(ffbFrame ? { ffbFrame } : {}),
    });
  };
  /** The page takes the car back: frames held back and presses owed are no part of the car it goes on with */
  const dropHeld = () => {
    heldS = 0;
    heldFrames = 0;
    heldInputs = {};
    heldFfbDtS = 0;
    hasHeldFfb = false;
    for (const k of PRESS_KEYS) pressesOwed[k] = 0;
    gearsOwed.length = 0;
    owed = 0;
  };
  /**
   * Frames still held back go to the worker as one, before anything that would have come after them: a placement, a
   * stop, the end of lockstep. (Their force is worked out with the frame times the page sent last, a frame off at worst)
   */
  const sendHeld = () => {
    if (heldFrames === 0) return;
    const heldFfb: InlineFfbFrame | null = hasHeldFfb
      ? { active: heldFfbActive, rimDeg: heldFfbRimDeg, dtS: Math.min(0.1, heldFfbDtS) }
      : null;
    postFrame(withOwedPresses(heldInputs), heldS, heldWallMs, heldFrames - 1, heldFfb);
    heldS = 0;
    heldFrames = 0;
    heldFfbDtS = 0;
    hasHeldFfb = false;
  };
  const owePresses = (inputs: Partial<ControlInputs>) => {
    for (const k of PRESS_KEYS) {
      if (inputs[k] === true) {
        pressesOwed[k]++;
        owed++;
      }
    }
    if (inputs.selectGear === -1 || inputs.selectGear === 1) {
      gearsOwed.push(inputs.selectGear);
      owed++;
    }
  };
  /** The frame's held controls with the presses owed, one of each kind, the oldest first */
  const withOwedPresses = (inputs: Partial<ControlInputs>): Partial<ControlInputs> => {
    const merged: Partial<ControlInputs> = { ...inputs };
    for (const k of PRESS_KEYS) {
      merged[k] = pressesOwed[k] > 0;
      if (pressesOwed[k] > 0) {
        pressesOwed[k]--;
        owed--;
      }
    }
    const gear = gearsOwed.shift();
    if (gear !== undefined) {
      merged.selectGear = gear;
      owed--;
    } else delete merged.selectGear;
    return merged;
  };

  const steeringAssist: SimulatorCar["steeringAssist"] = {
    get settings() {
      return twin.steeringAssist.settings;
    },
    set settings(value) {
      twin.steeringAssist.settings = value;
      link.post({ type: "steeringAssist", settings: value });
    },
    get source() {
      return live() ? view.steerSource : twin.steeringAssist.source;
    },
  };

  const attachTrackRoot = twin.attachTrackRoot
    ? (root: THREE.Object3D) => {
        twin.attachTrackRoot?.(root);
        link.sendColliders(root);
      }
    : undefined;

  const twinMembers = twin as unknown as Record<string | symbol, unknown>;
  const viewMembers = view as unknown as Record<string | symbol, unknown>;
  const wrappers = new Map<string, (...args: unknown[]) => unknown>();
  /** The twin's method, also sent to the worker when `send` says so; undefined when the twin has no such method */
  const wrapped = (name: string, kind: "call" | "liveCall" | "place") => {
    const method = twinMembers[name];
    if (typeof method !== "function") return undefined;
    let wrapper = wrappers.get(name);
    if (!wrapper) {
      wrapper = (...args: unknown[]) => {
        // Before a Flashback placement bumps `epoch` (making `live()` false until the worker replies), seed the idle
        // twin with the worker's last lap-timing telemetry so interim frames never bounce `lapCount` back to 0.
        if (name === "restorePose" && remote && stateEpoch === epoch) {
          const vt = view.telemetry;
          const tt = twin.telemetry;
          tt.lapCount = vt.lapCount;
          tt.outLap = vt.outLap;
          tt.currentLapTimeMs = vt.currentLapTimeMs;
          tt.lastLapTimeMs = vt.lastLapTimeMs;
          tt.bestLapTimeMs = vt.bestLapTimeMs;
          tt.lastLapValid = vt.lastLapValid;
          tt.lapInvalid = vt.lapInvalid;
          tt.currentSector = vt.currentSector;
          tt.sectorTimesMs = [...vt.sectorTimesMs] as typeof tt.sectorTimesMs;
          tt.bestSectorTimesMs = [...vt.bestSectorTimesMs] as typeof tt.bestSectorTimesMs;
        }
        const result = (method as (...a: unknown[]) => unknown).apply(twin, args);
        if (name === "resetToStartGrid") twinFresh = true;
        if (callable.has(name) && (kind !== "liveCall" || remote)) {
          if (kind === "place") sendHeld();
          link.post(kind === "place" ? { type: "call", name: name as CarCallable, args, epoch: ++epoch } : { type: "call", name: name as CarCallable, args });
        }
        return result;
      };
      wrappers.set(name, wrapper);
    }
    return wrapper;
  };

  const car = new Proxy(twin, {
    get(_target, key) {
      const kind = kindOf(key);
      switch (kind) {
        case "moving":
        case "movingSet":
          return live() ? viewMembers[key] : twinMembers[key];
        case "call":
        case "liveCall":
        case "place":
          return wrapped(key as string, kind);
        case "own":
          if (key === "step") return step;
          if (key === "steeringAssist") return steeringAssist;
          if (key === "attachTrackRoot") return attachTrackRoot;
          // The lap clock of the worker's latest state, carried forward as its pose is
          if (key === "drawLapTimeS") return live() ? view.lapTimeMs / 1000 + view.carriedS : twin.drawLapTimeS;
          // The worker's pose is already carried forward to the frame (`step`)
          return live() ? 0 : twin.renderLeadS;
        default: {
          const value = twinMembers[key];
          return typeof value === "function" ? value.bind(twin) : value;
        }
      }
    },
    set(_target, key, value) {
      const kind = kindOf(key);
      // A setting written again with the value it has (the game sets several every frame) is not sent again; what
      // moves is always sent, the twin's own value of it being stale while the worker drives
      const unchanged = kind === "config" && twinMembers[key] === value;
      twinMembers[key] = value;
      if (!unchanged && (kind === "config" || kind === "movingSet") && settable.has(key as string)) {
        link.post({ type: "set", key: key as CarSettable, value });
      }
      return true;
    },
  });

  return {
    car,
    twin,
    get ready() {
      return ready && !failed;
    },
    get remote() {
      return remote;
    },
    get failed() {
      return failed;
    },
    get droveLastFrame() {
      return remote && wasStepping;
    },
    get stateWallMs() {
      return live() ? stateWallMs : null;
    },
    get framesHeld() {
      return framesHeld;
    },
    placeTwin(place) {
      sendHeld();
      place(twin);
      twinFresh = true;
      awaitingWorker = true;
      pendingFfb = [];
      link.sharedMemory?.discardFfbSamples();
      return ++epoch;
    },
    setRemote(on) {
      // The page keeping the car is the end of any wait for the worker
      if (!on) awaitingWorker = false;
      if (on === remote || (on && (!ready || failed || !twinFresh))) return;
      awaitingWorker = false;
      if (on) {
        remote = true;
      } else {
        syncTwinToWorker();
        remote = false;
        wasStepping = stepped = false;
        pendingFfb = [];
        // (the page goes on from the worker's last state: frames it held back are no part of it)
        dropHeld();
        link.post({ type: "hold" });
      }
    },
    endFrame() {
      if (remote && wasStepping && !stepped) {
        sendHeld();
        link.post({ type: "hold" });
      }
      wasStepping = stepped;
      stepped = false;
    },
    syncShared,
    receive(event) {
      if (event.type === "ready") {
        ready = true;
        // A car the worker placed itself while getting ready: it takes it now
        if (awaitingWorker && !failed) {
          awaitingWorker = false;
          remote = true;
        }
      } else if (event.type === "error") {
        // The page's own car carries on from where the worker's was
        failed = true;
        awaitingWorker = false;
        if (remote) {
          syncTwinToWorker();
          remote = false;
        }
      } else if (event.type === "sabState" && event.epoch === epoch) {
        syncShared();
        if (event.telemetry) {
          // If SAB already holds an atomic lap-telemetry snapshot from a different tick (e.g. a queued `sabState`
          // arriving after a slow main-thread frame while the worker moved ahead), apply non-SAB channels without
          // regressing lap counters or tearing `telemetryPose` away from `currentLapTimeMs`.
          const keepSabLap = stateEpoch === epoch && sabLapEpoch === epoch && (event.seq === undefined || event.seq !== lastSabSeq);
          view.applyTelemetry(event.telemetry, keepSabLap);
          if (keepSabLap) applySabLapTelemetry();
        }
      } else if (event.type === "state" && event.epoch === epoch) {
        view.apply(event.state);
        if (event.telemetry) view.applyTelemetry(event.telemetry);
        stateEpoch = event.epoch;
        stateWallMs = event.wallMs;
        stateLeadS = event.leadS;
        if (remote) {
          for (const sample of event.ffb) pendingFfb.push(sample);
          if (pendingFfb.length > MAX_PENDING_FFB) pendingFfb.splice(0, pendingFfb.length - MAX_PENDING_FFB);
        }
      }
    },
  };
}
