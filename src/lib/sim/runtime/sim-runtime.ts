/**
 * The simulation as the worker runs it: the player's car on the active circuit, driven by commands
 * (`sim-protocol.ts`) and advanced in whole 4 ms ticks, reporting its state after each advance. With an AI race on,
 * the race too: its field round the same car, the track environment every car shares, and the race's standing.
 *
 * A steering wheel's car, and every car online, runs in lockstep with the page instead: each frame's controls come
 * with the frame's own time, and the car is stepped by it at once, as the page would have stepped it: the same steps
 * with the same controls, so the same car to the bit (a wheel's rim move is spread over the frame's steps, which a car
 * stepped by the tick would not do alike; online, the contacts the page works out on each frame's state need it too).
 * Only while the next frame is late does the car run on by the worker's clock (`coast`), its force feedback with it
 * (`worker-ffb.ts`); the late frame then steps what is left of its time.
 *
 * It knows nothing of threads or timers: `sim-worker.ts` feeds it messages and wall-clock time, and the headless
 * checks drive it directly (`scripts/verify/verify-sim-runtime.ts`). Nothing here may touch the page (window, storage, DOM).
 */
import type { CarTelemetry, ControlInputs } from "@/types/f1";
import { setLc26OnRigidBody } from "@/lib/cars/lc26-engine";
import { setLinearRackTrail } from "../f12026-car/steering-torque";
import { createVehicleSim } from "@/lib/cars/vehicle-models";
import { getActiveTrackData, setActiveTrack, type BuiltTrackData } from "@/lib/track-data";
import type * as THREE from "three";
import type { SimulatorCar } from "../simulator-car";
import { trackRootFromColliderData } from "../track-colliders";
import { AiOpponentField, aiDriversFor, type AiDriverDef } from "../ai-opponents";
import type { OvertakingRaceControl } from "../overtaking-rules";
import { TrackEnvironment } from "../track-environment";
import { copyPlankContact, drainPlankContact } from "../plank-contact";
import { blankCarState, captureCarState, PAGE_OWNED_TELEMETRY } from "./car-state";
import { FIELD_POSE_STRIDE, packFieldPoses } from "./field-frame";
import { CAR_CALLABLE, CAR_SETTABLE, SIM_TICK_S, type PageRaceControl, type RaceCommand, type SimCommand, type SimEvent } from "./sim-protocol";
import { attachSharedSimMemory, SHARED_FRAMES, type SharedFieldMeta, type SharedSimMemory } from "./sim-shared";
import { WorkerFfb, type OpenFfbSocket, type WorkerFfbOptions } from "./worker-ffb";

/** A stall longer than this is not caught up (s) */
const MAX_CATCH_UP_S = 0.25;
/**
 * With a race on, no more than this is caught up (s): a machine that cannot keep up with the whole field runs it a
 * little slower than real time, a dozen ticks a wake, rather than a quarter of a second of ticks in one wake with the
 * page hearing nothing meanwhile
 */
const MAX_CATCH_UP_RACE_S = 0.05;
/** The field steps once every this many ticks (8 ms, as the headless races step it at about 1/120 s) */
export const FIELD_TICKS = 2;
/** The race's standing goes to the page every this many field steps (about 20 times a second) */
const STATUS_EVERY = 6;
/** ... and its weather about once a second */
const WEATHER_EVERY = 125;

/** An AI race in this simulation, round its car */
interface WorkerRace {
  id: number;
  epoch: number;
  opponents: number;
  /** The drivers it was built with (their codes, joined): a restart with others builds another field */
  roster: string;
  field: AiOpponentField;
  env: TrackEnvironment;
  /** Ticks since the field last stepped (0 .. FIELD_TICKS - 1) */
  tick: number;
  steps: number;
  /** The field stepped since the last state went out */
  fresh: boolean;
  sentPhase: string;
  sentLights: number;
  sentRolling: boolean;
  sentRollingCue: string;
  rosterSent: boolean;
  /** The car's race control before the race wired its own */
  ownRaceControl: OvertakingRaceControl | null | undefined;
}
/** The whole telemetry goes out with every this-many-th state */
const TELEMETRY_EVERY_STATES = 2;
/** Handed-back pose arrays kept for packing into again; more are dropped */
const POSE_POOL_MAX = 8;
/**
 * Lockstep: the car runs on by the worker's clock once the next frame is this late (the page's usual frame time, as
 * a share of it, plus a margin): one frame dropped at 60 Hz is not yet late, a stall of a few frames is
 */
const COAST_AFTER_FRAMES = 1.5;
const COAST_MARGIN_MS = 4;
/** The page's usual frame time is followed with this time constant (s), within these bounds (s) */
const FRAME_TIME_TAU_S = 0.5;
const FRAME_TIME_MIN_S = 1 / 240;
const FRAME_TIME_MAX_S = 1 / 15;

const settable: ReadonlySet<string> = new Set(CAR_SETTABLE);
const callable: ReadonlySet<string> = new Set(CAR_CALLABLE);

export class SimRuntime {
  private track: BuiltTrackData | null = null;
  private trackRoot: THREE.Object3D | null = null;
  private car: SimulatorCar | null = null;
  private inputs: Partial<ControlInputs> = {};
  /** One-frame presses (paddles, neutral, the X-mode and Overtake buttons, Reverse/Drive) waiting for the next step */
  private pressed = { shiftUp: false, shiftDown: false, neutral: false, toggleXMode: false, overtake: false, selectGear: 0 as -1 | 0 | 1 };
  private driving = false;
  private accumulatorS = 0;
  private epoch = 0;
  private carNumber = 0;
  private statesSent = 0;
  private readonly state = blankCarState();
  private ffb: number[] = [];
  private race: WorkerRace | null = null;
  /** A steering wheel's force feedback, worked out on this car and sent to the bridge */
  readonly wheelFfb: WorkerFfb;
  /**
   * Lockstep (a steering wheel's car): the wall time the last frame stepped the car to (ms), the page's usual frame
   * time (s), and the time the car has run on by the worker's clock since that frame (s), which the next frame then
   * does not step again
   */
  private lockstep = false;
  private frameWallMs = 0;
  private frameTimeS = 0;
  private coastS = 0;
  private coasting = false;
  /**
   * An online race's race control for the car's overtaking aids, as the page answers it each frame (`inputs.rc`), and
   * the car's own it stands in for while it does (undefined: not standing in)
   */
  private readonly pageRc: PageRaceControl = { racing: false, earned: false, aidsLocked: false };
  private readonly pageRaceControl: OvertakingRaceControl;
  private ownRaceControl: OvertakingRaceControl | null | undefined = undefined;
  /** A field built ahead (in the menus) for the next race, round the car it was built for */
  private spare: { field: AiOpponentField; env: TrackEnvironment; car: SimulatorCar; opponents: number } | null = null;
  /**
   * Pose arrays the page has handed back (`recycle`), packed into before a new one is made. A pose array that goes
   * out with a state is the page's from then on (it is transferred): nothing here keeps or reads it
   */
  private readonly posePool: Float64Array[] = [];
  /**
   * The lockstep frames handled so far, and the states sent: a frame that sends no state of its own still has its
   * count reach the page (`frames`), unless the page reads it from the memory it shares (`sim-shared.ts`)
   */
  private framesHandled = 0;
  private statesReported = 0;
  private shared: Int32Array | null = null;
  private sharedMem: SharedSimMemory | null = null;
  private zeroCopy = false;
  private readonly wallNowMs: () => number;

  /** `openFfbSocket`: how the worker opens the force-feedback bridge (none: never) */
  constructor(
    private readonly emit: (event: SimEvent) => void,
    openFfbSocket: OpenFfbSocket | null = null,
    opts: { wallNowMs?: () => number; ffb?: WorkerFfbOptions } = {}
  ) {
    this.wallNowMs = opts.wallNowMs ?? (() => 0);
    this.wheelFfb = new WorkerFfb(emit, openFfbSocket, opts.ffb);
    const rc = this.pageRc;
    this.pageRaceControl = {
      get racing() {
        return rc.racing;
      },
      earnedAtDetection: () => rc.earned,
      get aidsLocked() {
        return rc.aidsLocked;
      },
    };
  }

  /**
   * The page's race control for the car this frame (an online race's), or none: the car's own again. An AI race here
   * wires its own, which the page's never replaces
   */
  private applyPageRaceControl(rc: PageRaceControl | undefined): void {
    const car = this.car;
    if (!car) return;
    if (rc && car.overtakingRules && !this.race) {
      this.pageRc.racing = rc.racing;
      this.pageRc.earned = rc.earned;
      this.pageRc.aidsLocked = rc.aidsLocked;
      if (this.ownRaceControl === undefined) {
        this.ownRaceControl = car.raceControl;
        car.raceControl = this.pageRaceControl;
      }
    } else if (this.ownRaceControl !== undefined) {
      if (car.raceControl === this.pageRaceControl) car.raceControl = this.ownRaceControl;
      this.ownRaceControl = undefined;
    }
  }

  /** The car being simulated (the headless checks read it) */
  get simulatedCar(): SimulatorCar | null {
    return this.car;
  }

  /** The AI race running here, if any (the headless checks read it) */
  get raceField(): AiOpponentField | null {
    return this.race?.field ?? null;
  }

  /** The field built ahead for the next race, if any (the headless checks read it) */
  get preparedField(): AiOpponentField | null {
    return this.spare?.field ?? null;
  }

  handle(command: SimCommand): void {
    switch (command.type) {
      case "ping":
        this.emit({ type: "pong", id: command.id });
        return;
      case "shared":
        this.shared = command.words;
        this.sharedMem = attachSharedSimMemory(command.words.buffer);
        this.zeroCopy = command.zeroCopy === true && this.sharedMem !== null;
        Atomics.store(this.shared, SHARED_FRAMES, this.framesHandled);
        return;
      case "init": {
        setLc26OnRigidBody(command.lc26Rigid);
        setLinearRackTrail(command.linearRackTrail === true);
        if (command.track) {
          setActiveTrack(command.track.id, command.track.raw);
          this.track = getActiveTrackData(1200);
        }
        if (!this.track) throw new Error("The simulation was given a car before its circuit");
        // Another car: a race round the last one ends with it
        this.endRace();
        this.spare = null;
        this.car = createVehicleSim(command.vehicle, this.track, this.trackRoot, command.bodyPlan, command.profile);
        this.carNumber = command.car;
        this.ownRaceControl = undefined;
        this.epoch = 0;
        this.inputs = {};
        this.driving = false;
        this.accumulatorS = 0;
        this.coastS = 0;
        this.coasting = false;
        this.ffb = [];
        this.sharedMem?.discardFfbSamples();
        this.emit({ type: "ready", car: command.car });
        return;
      }
      case "colliders":
        this.trackRoot = trackRootFromColliderData(command.data);
        this.car?.attachTrackRoot?.(this.trackRoot);
        this.race?.field.attachTrackRoot(this.trackRoot);
        this.spare?.field.attachTrackRoot(this.trackRoot);
        return;
      case "set": {
        if (!this.car || !settable.has(command.key)) return;
        (this.car as unknown as Record<string, unknown>)[command.key] = command.value;
        return;
      }
      case "call": {
        if (!this.car || !callable.has(command.name)) return;
        const method = (this.car as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>)[command.name];
        method?.apply(this.car, command.args);
        if (command.epoch !== undefined) {
          this.epoch = command.epoch;
          // The car stands where it was put: drop any pre-reset FFB samples so they cannot blip after Flashback/reset
          this.accumulatorS = 0;
          this.coastS = 0;
          this.coasting = false;
          this.ffb = [];
          this.sharedMem?.discardFfbSamples();
          this.report(true);
        }
        return;
      }
      case "steeringAssist":
        if (this.car) this.car.steeringAssist.settings = command.settings;
        return;
      case "inputs": {
        const i = command.inputs;
        this.inputs = i;
        this.pressed.shiftUp ||= i.shiftUp === true;
        this.pressed.shiftDown ||= i.shiftDown === true;
        this.pressed.neutral ||= i.neutral === true;
        this.pressed.toggleXMode ||= i.toggleXMode === true;
        this.pressed.overtake ||= i.overtake === true;
        if (i.selectGear === -1 || i.selectGear === 1) this.pressed.selectGear = i.selectGear;
        this.driving = true;
        this.applyPageRaceControl(command.rc);
        if (command.ffbFrame) {
          this.wheelFfb.handle({
            type: "ffb",
            op: "frame",
            active: command.ffbFrame.active,
            rimDeg: command.ffbFrame.rimDeg,
            dtS: command.ffbFrame.dtS,
          });
        }
        if (command.frame) {
          // Counted before the step, so the frame's state carries its own count
          this.framesHandled++;
          const states = this.statesReported;
          try {
            // Frames the page held back: the force is worked out over their time too, as the page's would at that rate.
            // When `command.ffbFrame` was coalesced inline, its `dtS` already includes the held frames' times.
            if (command.frame.folded && !command.ffbFrame) this.wheelFfb.foldFrames(command.frame.folded);
            this.stepFrame(command.frame.dtS, command.frame.wallMs);
          } finally {
            if (this.shared) Atomics.store(this.shared, SHARED_FRAMES, this.framesHandled);
            else if (this.statesReported === states) this.emit({ type: "frames", frames: this.framesHandled });
          }
        } else if (this.lockstep) {
          // Back to the worker's own clock (the wheel put away): from now on
          this.lockstep = false;
          this.coasting = false;
          this.coastS = 0;
          this.accumulatorS = 0;
        }
        return;
      }
      case "hold":
        this.hold();
        return;
      case "ffb":
        this.wheelFfb.handle(command);
        return;
      case "perf":
        // Timed by the worker's entry (sim-worker.ts), which owns the clock
        return;
      case "recycle":
        for (const a of command.poses) if (a.length > 0 && this.posePool.length < POSE_POOL_MAX) this.posePool.push(a);
        return;
      case "race":
        this.handleRace(command);
        return;
    }
  }

  private handleRace(command: RaceCommand): void {
    const car = this.car;
    const track = this.track;
    if (!car || !track) return;
    switch (command.op) {
      case "prepare": {
        // Built while the page shows its menus: the cars' settles and plans happen here, not at the start
        if (this.spare?.car === car && this.spare.opponents === command.opponents) {
          if (this.spare.field.skill !== command.skill) this.spare.field.setSkill(command.skill);
          return;
        }
        this.spare = { ...this.buildField(car, command.opponents, command.skill), car, opponents: command.opponents };
        return;
      }
      case "start": {
        // A restart takes the field of the race running, as a restart on the page does; else the one built ahead
        const running = this.race;
        this.endRace();
        const spare = this.spare;
        const reuse = command.seed === undefined;
        const roster = command.drivers?.map((d) => d.code).join(",") ?? "";
        let built: { field: AiOpponentField; env: TrackEnvironment };
        if (reuse && running?.opponents === command.opponents && running.roster === roster) built = running;
        else if (reuse && !roster && spare?.car === car && spare.opponents === command.opponents) {
          built = spare;
          this.spare = null;
        } else built = this.buildField(car, command.opponents, command.skill, command.seed, command.drivers);
        const { field, env } = built;
        if (field.skill !== command.skill) field.setSkill(command.skill);
        env.setSimRealism(command.realism);
        // The page's weather before the start (the cars plan their first laps on its grip) and again after the start's
        // reset of the road: a change of conditions starts the road over from the page's
        env.applyWeatherSync(command.weather);
        const setup = command.setup;
        field.raceLaps = setup.laps;
        field.raceMinutes = setup.raceMinutes;
        field.pitStopsRequired = setup.pitStops ?? 0;
        field.fuelUse = setup.fuelUse === true;
        field.gridOrder = setup.gridOrder;
        field.playerGrid = setup.playerGrid;
        field.damageLevel = setup.damage;
        field.aggressionAdd = setup.aggressionAdd;
        field.playerDriver = setup.driver;
        field.manualStart = setup.standing && setup.manualStart === true;
        field.lockAidsInYellow = setup.lockAidsInYellow ?? true;
        field.twoDryCompounds = setup.twoDryCompounds ?? false;
        field.qualifying = setup.qualifying;
        field.startRace(setup.standing);
        env.applyWeatherSync(command.weather);
        // (the page's race control for an online race never stands in for this race's own)
        this.applyPageRaceControl(undefined);
        const ownRaceControl = car.raceControl;
        // The player's overtaking aids follow the race rules (the page wires its own car's the same way)
        if (car.overtakingRules) {
          car.raceControl = {
            get racing() {
              return field.raceRulesActive;
            },
            get aidsLocked() {
              return field.aidsLockedFor(car);
            },
            earnedAtDetection: () => field.detectionEarnedFor(car),
          };
        }
        this.race = { id: command.race, epoch: 0, opponents: command.opponents, roster, field, env, tick: 0, steps: 0, fresh: true, sentPhase: "", sentLights: -1, sentRolling: false, sentRollingCue: "", rosterSent: false, ownRaceControl };
        this.epoch = command.epoch;
        this.accumulatorS = 0;
        this.coastS = 0;
        this.coasting = false;
        this.reportRace(true);
        this.report(true);
        return;
      }
      case "skill":
        this.race?.field.setSkill(command.skill);
        return;
      case "penalty":
        if (this.race) {
          this.race.field.playerPenaltyS = command.seconds;
          if (command.dq) this.race.field.playerDisqualified = true;
        }
        return;
      case "rules":
        if (this.race) {
          this.race.field.lockAidsInYellow = command.lockAidsInYellow;
          if (command.twoDryCompounds !== undefined) this.race.field.twoDryCompounds = command.twoDryCompounds;
        }
        return;
      case "penalise":
        this.race?.field.penalisePlayer(command.seconds, command.reason, command.detail);
        return;
      case "repair":
        this.race?.field.repairPlayerDamage();
        return;
      case "conditions":
        this.race?.env.setConditions(command.conditions);
        return;
      case "realism":
        this.race?.env.setSimRealism(command.flags);
        return;
      case "restore":
        if (this.race) {
          this.race.field.restoreField(command.poses, command.rewindS);
          this.race.epoch = command.epoch ?? this.race.epoch;
          this.race.tick = 0;
          this.race.fresh = true;
          this.accumulatorS = 0;
          this.coastS = 0;
          this.coasting = false;
          this.reportRace(true);
          this.report(true);
        }
        return;
      case "end":
        this.endRace();
        return;
    }
  }

  /** A field of `opponents` AI cars round `car`, with a track environment of its own */
  private buildField(
    car: SimulatorCar,
    opponents: number,
    skill: number,
    seed?: number,
    drivers?: AiDriverDef[]
  ): { field: AiOpponentField; env: TrackEnvironment } {
    const track = this.track as BuiltTrackData;
    const env = new TrackEnvironment(track);
    const field = new AiOpponentField(track, car, drivers?.length ? drivers : aiDriversFor(opponents), env, { skill, seed });
    if (this.trackRoot) field.attachTrackRoot(this.trackRoot);
    return { field, env };
  }

  private endRace(): void {
    const race = this.race;
    if (!race) return;
    this.race = null;
    if (this.car) {
      this.car.raceControl = race.ownRaceControl;
      this.car.gridHold = false;
      this.car.inRace = false;
      // The race's fuel goes with it: the garage's load back in, burning none
      this.car.setRaceFuel?.(null);
      this.car.speedLimiterMs = undefined;
      this.car.aiSpeedCapMs = Infinity;
      this.car.aiLineBiasM = 0;
    }
  }

  /** Whether the clock is running (the page is driving the car) */
  get running(): boolean {
    return this.driving && this.car !== null;
  }

  /** Whether an AI race is currently running inside this runtime */
  get inRace(): boolean {
    return this.race !== null;
  }

  /**
   * Stops the clock: the page's `hold` (a pause), or `quiet`: the page has gone quiet (a hidden tab, a stalled frame
   * loop). Quiet in lockstep, the time the car already ran on by the worker's clock is kept, so the late frame steps only
   * what is left of its time when it comes (the page caps a frame's time): a long stall is not stepped twice
   */
  hold(quiet = false): void {
    this.driving = false;
    this.accumulatorS = 0;
    if (!(quiet && this.lockstep)) this.coastS = 0;
    this.coasting = false;
    this.wheelFfb.hold();
  }

  /** The car runs in lockstep with the page's frames (a steering wheel's) */
  get inLockstep(): boolean {
    return this.lockstep;
  }

  /** Lockstep: the next frame is late, and the car runs on by the worker's clock until it comes */
  get coastingNow(): boolean {
    return this.lockstep && this.coasting;
  }

  /**
   * Lockstep: ms from `nowWallMs` until the car would start coasting (one tick when already coasting or unknown).
   * Lets `sim-worker.ts` sleep until coasting would actually start instead of waking every 4 ms while frames arrive.
   */
  nextCoastMs(nowWallMs: number): number {
    if (!this.car || !this.driving || !this.lockstep || this.frameTimeS <= 0 || this.coasting) return SIM_TICK_S * 1000;
    const dueWallMs = this.frameWallMs + this.coastS * 1000 + this.frameTimeS * 1000 * COAST_AFTER_FRAMES + COAST_MARGIN_MS;
    return Math.max(SIM_TICK_S * 1000, dueWallMs - nowWallMs);
  }

  /**
   * Lockstep: a frame's controls have come, `dtS` the time the page steps by (its own frame time), `wallMs` the
   * time it is drawn for. The car is stepped by it at once, less what it ran on by the worker's clock since the last
   * frame (while this one was late)
   */
  private stepFrame(dtS: number, wallMs: number): void {
    if (!this.car || !(dtS >= 0)) return;
    if (!this.lockstep) {
      // From the worker's own clock: the frame steps from where the car is
      this.lockstep = true;
      this.accumulatorS = 0;
      this.coastS = 0;
      this.frameTimeS = 0;
    }
    const usual = Math.min(FRAME_TIME_MAX_S, Math.max(FRAME_TIME_MIN_S, dtS));
    this.frameTimeS = this.frameTimeS > 0 ? this.frameTimeS + (usual - this.frameTimeS) * (1 - Math.exp(-usual / FRAME_TIME_TAU_S)) : usual;
    const ahead = Math.min(this.coastS, dtS);
    this.coastS -= ahead;
    // A late frame's controls take over from there; a frame on time steps exactly its own time, as the page would have
    this.coasting = false;
    this.frameWallMs = wallMs;
    let step = ahead > 0 ? dtS - ahead : dtS;
    let pageDt = ahead === 0;
    // Longer than a car steps at once (the page's frames are never; ones it held back while this worker was behind can
    // add up past it, `remote-car.ts`): in parts, as frames of the page's longest, so none of it is lost
    while (step > MAX_CATCH_UP_S) {
      step -= MAX_CATCH_UP_S;
      this.stepBy(MAX_CATCH_UP_S, pageDt, wallMs - step * 1000);
      pageDt = false;
    }
    if (step > 0) this.stepBy(step, pageDt, wallMs);
  }

  /**
   * The controls for one step: the frame's held controls, with each one-frame press (paddles, neutral, the X-mode and
   * Overtake buttons, Reverse/Drive) on this step only. A frame's controls are stepped on every tick the frame spans,
   * and run on through a late frame, so a press left in them would be seen on each step: the 2026 car flips Overtake
   * on every step that sees the press, so a press on an even count of ticks used to cancel itself
   */
  private stepInputs(): Partial<ControlInputs> {
    const p = this.pressed;
    const held = this.inputs;
    const press = p.shiftUp || p.shiftDown || p.neutral || p.toggleXMode || p.overtake || p.selectGear !== 0;
    const heldPress =
      held.shiftUp || held.shiftDown || held.neutral || held.toggleXMode || held.overtake || held.selectGear !== undefined;
    if (!press && !heldPress) return held;
    const inputs: Partial<ControlInputs> = {
      ...held,
      shiftUp: p.shiftUp,
      shiftDown: p.shiftDown,
      neutral: p.neutral,
      toggleXMode: p.toggleXMode,
      overtake: p.overtake,
    };
    if (p.selectGear !== 0) inputs.selectGear = p.selectGear;
    else delete inputs.selectGear;
    p.shiftUp = p.shiftDown = p.neutral = p.toggleXMode = p.overtake = false;
    p.selectGear = 0;
    return inputs;
  }

  /**
   * Lockstep, on the worker's clock (`nowWallMs`, the frame's clock): while the next frame is late, the car runs on in
   * whole ticks with the last frame's controls, to the present, so the force feedback goes on. Returns the ticks run
   */
  coast(nowWallMs: number): number {
    if (!this.car || !this.driving || !this.lockstep || this.frameTimeS <= 0) return 0;
    const behindMs = nowWallMs - this.frameWallMs - this.coastS * 1000;
    if (!this.coasting && behindMs <= this.frameTimeS * 1000 * COAST_AFTER_FRAMES + COAST_MARGIN_MS) return 0;
    this.coasting = true;
    const ticks = Math.min(Math.floor(behindMs / (SIM_TICK_S * 1000)), Math.round(MAX_CATCH_UP_RACE_S / SIM_TICK_S));
    if (ticks <= 0) return 0;
    const dtS = ticks * SIM_TICK_S;
    this.coastS += dtS;
    this.stepBy(dtS, false, this.frameWallMs + this.coastS * 1000);
    return ticks;
  }

  /**
   * Lockstep: one step of the whole simulation by `dtS`, in the order the page steps a frame: the road under every car,
   * the player's car (held on the grid until the lights go out), then the field. `pageDt`: the step is the page's own
   * frame time (its force feedback counts it as the page does)
   */
  private stepBy(dtS: number, pageDt: boolean, wallMs: number): void {
    const car = this.car!;
    const race = this.race;
    const inputs = this.stepInputs();
    if (race) race.env.update(dtS, race.field.sims());
    const frozen = race?.field.playerFrozen === true;
    const onGrid = frozen && race!.field.manualStart && !race!.field.gridStanding;
    if (race) car.gridHold = onGrid;
    if (race) car.inRace = race.field.raceRulesActive;
    const stepped = !frozen || onGrid;
    if (stepped) {
      car.step(dtS, inputs);
      const samples = car.telemetry.ffbSubframeSamples;
      if (samples && samples.length > 0) {
        if (this.zeroCopy && this.sharedMem) this.sharedMem.pushFfbSamples(samples);
        else for (const s of samples) this.ffb.push(s);
      }
    }
    this.wheelFfb.afterStep(car.telemetry, dtS, stepped, pageDt);
    if (race) {
      race.field.update(dtS);
      race.steps++;
      race.tick = 0;
      race.fresh = true;
      this.reportRace(false);
    }
    this.report(true, wallMs, car.renderLeadS ?? 0);
  }

  /**
   * Advances by `dtS` of wall-clock time: whole ticks, the rest carried over. Reports the state if any tick ran.
   * Returns the ticks run
   */
  advance(dtS: number): number {
    const car = this.car;
    // (in lockstep the frames step the car, and `coast` the clock)
    if (!car || !this.driving || this.lockstep || !(dtS > 0)) return 0;
    const race = this.race;
    this.accumulatorS = Math.min(this.accumulatorS + dtS, race ? MAX_CATCH_UP_RACE_S : MAX_CATCH_UP_S);
    let ticks = 0;
    while (this.accumulatorS >= SIM_TICK_S) {
      this.accumulatorS -= SIM_TICK_S;
      // A press is one tick long: the car sees one edge however many ticks the frame that sent it spans
      const inputs = this.stepInputs();
      // A race steps as the page steps one: the road under every car, then the player's car (held on the grid
      // until the lights go out), then the field; the field and the road every FIELD_TICKS ticks
      const fieldDtS = FIELD_TICKS * SIM_TICK_S;
      if (race && race.tick === 0) race.env.update(fieldDtS, race.field.sims());
      // A manual start holds the car on the grid through the lights with its engine live; an assisted one stops it
      const frozen = race?.field.playerFrozen === true;
      const onGrid = frozen && race!.field.manualStart && !race!.field.gridStanding;
      if (race) car.gridHold = onGrid;
      if (race) car.inRace = race.field.raceRulesActive;
      if (!frozen || onGrid) {
        car.step(SIM_TICK_S, inputs);
        const samples = car.telemetry.ffbSubframeSamples;
        if (samples && samples.length > 0) {
          if (this.zeroCopy && this.sharedMem) this.sharedMem.pushFfbSamples(samples);
          else for (const s of samples) this.ffb.push(s);
        }
      }
      if (race && ++race.tick === FIELD_TICKS) {
        race.tick = 0;
        race.field.update(fieldDtS);
        race.steps++;
        race.fresh = true;
        this.reportRace(false);
      }
      ticks++;
    }
    if (ticks > 0) this.report(false);
    return ticks;
  }

  /** The race's standing to the page, a few times a second and whenever the lights change */
  private reportRace(force: boolean): void {
    const race = this.race;
    const car = this.car;
    if (!race || !car) return;
    const field = race.field;
    const lightsChanged =
      field.phase !== race.sentPhase ||
      field.lightsOn !== race.sentLights ||
      field.isRollingFormation !== race.sentRolling ||
      field.rollingCueKey !== race.sentRollingCue;
    const weatherDue = force || race.steps % WEATHER_EVERY === 0;
    if (!force && !lightsChanged && !weatherDue && race.steps % STATUS_EVERY !== 0) return;
    race.sentPhase = field.phase;
    race.sentLights = field.lightsOn;
    race.sentRolling = field.isRollingFormation;
    race.sentRollingCue = field.rollingCueKey;
    const sample = race.env.weatherSampleFor(car);
    const event: Extract<SimEvent, { type: "race" }> = {
      type: "race",
      car: this.carNumber,
      race: race.id,
      epoch: race.epoch,
      status: field.status(),
      frozen: field.playerFrozen,
      rulesActive: field.raceRulesActive,
      road: { wetness: sample ? sample.wetness : null, spray: sample?.sprayIntensity ?? 0, rubber: race.env.trackEvolution.meanRacingLineRubber() },
    };
    if (!race.rosterSent) {
      race.rosterSent = true;
      event.roster = field.aiSlots().map(({ peer }) => ({ peerId: peer.peerId, driverCode: peer.driverCode, teamColorHex: peer.teamColorHex, vehicle: peer.vehicle }));
    }
    if (weatherDue) event.weather = race.env.weather.snapshot();
    this.emit(event);
  }

  /** `wallMs`, `leadS`: the time the state is of (0: the worker's clock stamps it), and how far it lags it (s) */
  private report(withTelemetry: boolean, wallMs = 0, leadS = this.accumulatorS): void {
    const car = this.car;
    if (!car) return;
    const stampMs = wallMs !== 0 ? wallMs : this.wallNowMs();
    const captured = captureCarState(car, this.state);
    const meter = this.wheelFfb.takeMeter();
    const race = this.race;
    let telemetry: Partial<CarTelemetry> | undefined;
    if (withTelemetry || this.statesSent++ % TELEMETRY_EVERY_STATES === 0) {
      const copy: Record<string, unknown> = { ...car.telemetry };
      for (const key of PAGE_OWNED_TELEMETRY) delete copy[key];
      // The plank's contact goes as a copy and the car's window starts over: every step since the last send is in it
      const plank = car.telemetry.plankContact;
      if (plank) {
        copy.plankContact = copyPlankContact(plank);
        drainPlankContact(plank);
      }
      telemetry = copy;
    }

    if (this.zeroCopy && this.sharedMem) {
      let fieldEvent: Extract<SimEvent, { type: "sabState" }>["field"] | undefined;
      let fieldMeta: SharedFieldMeta | null = null;
      if (race?.fresh) {
        race.fresh = false;
        const slots = race.field.aiSlots();
        const ageS = race.tick * SIM_TICK_S;
        const sabSlot = this.sharedMem.writeFieldPoses(slots);
        if (sabSlot >= 0) {
          const fieldSeq = this.sharedMem.fieldSeq();
          fieldMeta = { race: race.id, epoch: race.epoch, ageS, slot: sabSlot, count: slots.length };
          fieldEvent = { race: race.id, epoch: race.epoch, ageS, slot: sabSlot, seq: fieldSeq, count: slots.length };
        } else {
          // Fallback for > MAX_SAB_AI_CARS: Transferable Float64Array
          const need = slots.length * FIELD_POSE_STRIDE;
          let into: Float64Array | null = null;
          while (into === null && this.posePool.length > 0) {
            const a = this.posePool.pop()!;
            if (a.length === need) into = a;
          }
          fieldEvent = { race: race.id, epoch: race.epoch, ageS, slot: -1, seq: 0, count: slots.length, poses: packFieldPoses(slots, into) };
        }
      }
      const ct = car.telemetry;
      const seq = this.sharedMem.writeCarState(this.carNumber, this.epoch, stampMs, leadS, this.framesHandled, captured, meter, fieldMeta, {
        lapCount: ct.lapCount,
        currentLapMs: ct.currentLapTimeMs,
        lastLapMs: ct.lastLapTimeMs,
        bestLapMs: ct.bestLapTimeMs,
        lapInvalid: ct.lapInvalid,
        lastLapValid: ct.lastLapValid,
        offTrack: ct.offTrack,
        pitLane: Boolean(ct.pitLane),
        outLap: ct.outLap,
        trackDistanceM: ct.trackDistanceM,
        speedKmh: ct.speedKmh,
        sectorTimesMs: ct.sectorTimesMs,
        throttle: ct.throttle,
        brake: ct.brake,
        steering: ct.steering,
        gear: ct.gear,
      });
      const event: Extract<SimEvent, { type: "sabState" }> = {
        type: "sabState",
        car: this.carNumber,
        epoch: this.epoch,
        seq,
        wallMs: stampMs,
        leadS,
        frames: this.framesHandled,
      };
      if (telemetry) event.telemetry = telemetry;
      if (fieldEvent) event.field = fieldEvent;
      if (meter) event.hasMeter = true;
      this.statesReported++;
      this.emit(event);
      return;
    }

    const event: Extract<SimEvent, { type: "state" }> = {
      type: "state",
      car: this.carNumber,
      epoch: this.epoch,
      wallMs: stampMs,
      leadS,
      state: captured,
      ffb: this.ffb,
      frames: this.framesHandled,
    };
    if (meter) event.ffbMeter = meter;
    if (race?.fresh) {
      race.fresh = false;
      const slots = race.field.aiSlots();
      const need = slots.length * FIELD_POSE_STRIDE;
      // A handed-back array of the field's size, else a new one (packFieldPoses makes it): a wrong size is dropped
      let into: Float64Array | null = null;
      while (into === null && this.posePool.length > 0) {
        const a = this.posePool.pop()!;
        if (a.length === need) into = a;
      }
      event.field = { race: race.id, epoch: race.epoch, ageS: race.tick * SIM_TICK_S, poses: packFieldPoses(slots, into) };
    }
    if (telemetry) event.telemetry = telemetry;
    this.statesReported++;
    this.emit(event);
    this.ffb = [];
  }
}
