/**
 * Messages between the page and the simulation worker (`sim-worker.ts`, `sim-runtime.ts`). Plain data only:
 * everything here crosses `postMessage`, so no class instances, functions or three.js objects.
 */
import type { AiDriverDef } from "../ai-opponents";
import type { QualifyingGridInput } from "../qualifying";
import type { CarTelemetry, ControlInputs, RaceStatus, VehicleModelId } from "@/types/f1";
import type { RawTrackJson } from "@/lib/track-data";
import type { FieldCarRestorePose, RaceDriverLabel } from "../ai-race";
import type { DamageLevel } from "../car-damage";
import type { PenaltyReason } from "../penalty-ledger";
import type { AiGridOrder, PlayerGridSlot } from "../race-setup";
import type { SimRealismFlags } from "../sim-realism";
import type { SessionConditions, WeatherSyncState } from "../weather";
import type { SteeringAssistSettings } from "../steering-assist";
import type { TrackColliderData } from "../track-colliders";
import type { CarSimProfile } from "../f12026-car/F12026CarSim";
import type { CarState } from "./car-state";
import type { FfbShapeSettings } from "@/lib/input/ffb-shaper";

/** The simulation's tick (s): the cars' own control tick, 250 Hz. The worker advances whole ticks of this */
export const SIM_TICK_S = 0.004;

/** Car properties the page sets on its stand-in that the worker's car takes as they are */
export const CAR_SETTABLE = [
  "aiAutopilot",
  "aiPaceScale",
  "aiLineBiasM",
  "aiSpeedCapMs",
  "aiTopSpeedOpen",
  "aiSteerGain",
  "aeroPreset",
  "assistPreset",
  "gamepadAssistEnabled",
  "autoGearbox",
  "autoClutch",
  "restInNeutral",
  "autoXMode",
  "autoOvertake",
  "activeAeroMode",
  "tireCompound",
  "trackLimitsMode",
  "trackLimitsHold",
  "gridHold",
  "inRace",
  "speedLimiterMs",
  "aiSelfRecovery",
  "aiKickdown",
  "vxMs",
  "sMeters",
  "lateralOffsetM",
] as const;
export type CarSettable = (typeof CAR_SETTABLE)[number];

/** Car methods the page calls on its stand-in that the worker's car runs too (their arguments are plain data) */
export const CAR_CALLABLE = [
  "resetToStartGrid",
  "teleportToDistance",
  "teleportToTurn",
  "restorePose",
  "setTyreSetup",
  "fitNewTyres",
  "rechargeInPits",
  "applyChassisSetup",
  "setLiveTuner",
  "setOvertakingRules",
  "invalidateLap",
  "setDamageEffects",
  "setAeroWakeState",
  "setTrackEvolutionSample",
  "setWeatherSample",
  "setSimRealism",
  "setRaceFuel",
  "setEnergySession",
  "activateBoostOverride",
  "applyRigidBodyCollision",
] as const;
export type CarCallable = (typeof CAR_CALLABLE)[number];

/** An AI race's setup, as `startAiRace` gives it to the field */
export interface RaceStartSetup {
  laps: number;
  /** A timed race's time (min, `AiRace.raceMinutes`); absent: a race over `laps` */
  raceMinutes?: number;
  gridOrder: AiGridOrder;
  playerGrid: PlayerGridSlot;
  damage: DamageLevel;
  aggressionAdd: number;
  standing: boolean;
  /** A standing start the player makes on the clutch: the car held on the grid with its engine live */
  manualStart?: boolean;
  /** The player's code and colour (`AiRace.playerDriver`) */
  driver: RaceDriverLabel | null;
  /** The rules close the overtaking aids inside a yellow zone */
  lockAidsInYellow?: boolean;
  /** Open-wheel mandatory two-dry-compound rule (race-rules.ts) */
  twoDryCompounds?: boolean;
  /** The grid from qualifying (`AiRace.qualifying`); absent: none */
  qualifying?: QualifyingGridInput;
  /** Pit stops every car has to make (`AiRace.pitStopsRequired`) */
  pitStops?: number;
  /** Fuel use (`AiRace.fuelUse`); absent: off */
  fuelUse?: boolean;
}

/**
 * An AI race in the worker (`sim-runtime.ts`), around the car it simulates: built ahead in the menus (`prepare`),
 * started (the car is placed on the grid: `epoch` as for `call`), steered, and ended. `race` numbers the races: the
 * events about one carry its number
 */
export type RaceCommand =
  | { type: "race"; op: "prepare"; opponents: number; skill: number }
  | {
      type: "race";
      op: "start";
      race: number;
      opponents: number;
      skill: number;
      setup: RaceStartSetup;
      epoch: number;
      /** The page's weather and realism: the race's road starts from them */
      weather: WeatherSyncState;
      realism: SimRealismFlags;
      /** The field's seed (a headless check replays one); a field built ahead with another is built again */
      seed?: number;
      /** The field's own drivers (a career's rivals); absent: the game's (`aiDriversFor`) */
      drivers?: AiDriverDef[];
    }
  | { type: "race"; op: "skill"; skill: number }
  | { type: "race"; op: "penalty"; seconds: number; dq?: boolean }
  | { type: "race"; op: "rules"; lockAidsInYellow: boolean; twoDryCompounds?: boolean }
  | { type: "race"; op: "penalise"; seconds: number; reason: PenaltyReason; detail: string }
  /** The pit crew repaired the player's car */
  | { type: "race"; op: "repair" }
  | { type: "race"; op: "conditions"; conditions: SessionConditions }
  | { type: "race"; op: "realism"; flags: SimRealismFlags }
  | { type: "race"; op: "restore"; poses: FieldCarRestorePose[]; rewindS: number; epoch?: number }
  | { type: "race"; op: "end" };

/** An AI car of the race, as the page draws it */
export interface RaceRosterEntry {
  peerId: string;
  driverCode: string;
  teamColorHex: string;
  vehicle?: VehicleModelId;
}

/** WebHID-specific wheel options forwarded alongside FFB shape settings when WebHID plays in the worker */
export interface FfbHidOptions {
  rotationDeg?: number;
  ffbFriction?: number;
  ffbInertia?: number;
  revLeds?: boolean;
}

/** Inline FFB frame metadata coalesced onto an `inputs` command (1 message per frame instead of 2) */
export interface InlineFfbFrame {
  active: boolean;
  rimDeg: number | null;
  dtS: number;
}

/**
 * A wheel's force feedback in the worker (`worker-ffb.ts`). The page decides the route and reads the wheel; the worker
 * works the force out on the car it steps and sends it to the bridge on a socket of its own (`connect`) or straight to
 * a paired WebHID wheel (`hidConnect`), so a page stall leaves no gap in it. The page's own messages for the bridge
 * (a zero force in the menus, the direction test, telemetry) go on that socket too (`send`)
 */
export type FfbCommand =
  /** What the force is worked out with: settings changed, another car. `drive`: the force goes to the worker's output */
  | { type: "ffb"; op: "config"; settings: FfbShapeSettings; vehicle?: string; carLockDeg: number; drive: boolean; hidOpts?: FfbHidOptions }
  /**
   * Before a driving frame's controls: the rim as the page read it, and the time since the force feedback's last frame
   * (s, as the page's own client counts it). `active`: the frame drives with the wheel (its force is played)
   */
  | { type: "ffb"; op: "frame"; active: boolean; rimDeg: number | null; dtS: number }
  /** Zero the wheel now and forget the driving state (a pause, a hidden tab, a reset) */
  | { type: "ffb"; op: "stop" }
  /** Page unload / emergency kill: send immediate zero force + Stop All / disable motors on the worker's WebHID wheel */
  | { type: "ffb"; op: "emergencyStop" }
  /** Take the bridge over on the worker's own socket (on), or let go of it */
  | { type: "ffb"; op: "connect"; on: boolean }
  /** A message of the page's for the bridge, on the worker's socket */
  | { type: "ffb"; op: "send"; msg: object }
  /** Take over an already-paired WebHID wheel in the worker via `self.navigator.hid.getDevices()` */
  | {
      type: "ffb";
      op: "hidConnect";
      vendorId?: number;
      productId?: number;
      productName?: string | null;
      rotationDeg?: number;
      wantedConditions?: { friction?: boolean; inertia?: boolean };
    }
  /** Release the worker-side WebHID wheel cleanly (settings off, session end, or handback) */
  | { type: "ffb"; op: "hidDisconnect" }
  /** Play the direction test on the worker-owned WebHID wheel */
  | { type: "ffb"; op: "hidTest"; invert: boolean }
  /** The worker's half of Copy diagnostics (its WebHID event log and driver report), answered by `hidDiagnostics` */
  | { type: "ffb"; op: "hidDiagnose"; id: number };

/** The worker's bridge socket, as the page's client keeps its own (`wheel-ffb.ts` FfbStatus) */
export interface WorkerFfbStatus {
  connection: "off" | "connecting" | "connected" | "unreachable" | "replaced";
  device: string | null;
  error: string | null;
  code: string | null;
  host: string | null;
}

/**
 * Race control for the player's overtaking aids as the page answers it (`OvertakingRaceControl`), as of a frame: an
 * online race's, which runs on the page. `earned`: the car earned the aid at a detection point now (asked only while
 * `racing`)
 */
export interface PageRaceControl {
  racing: boolean;
  earned: boolean;
  aidsLocked: boolean;
}

/** The force the worker worked out last, for the page's meter */
export interface WorkerFfbMeter {
  force: number;
  shaped: number;
  downforceMult: number;
  collisionGuard: number;
}

/** Page → worker */
export type SimCommand =
  | { type: "ping"; id: number }
  /**
   * Memory the page shares with the worker (`sim-shared.ts`), where the page is cross-origin isolated: sent first, or
   * never. The worker writes the lockstep frames it has handled there; with `zeroCopy: true`, hot-path `CarState`,
   * 500 Hz FFB samples, and AI field poses also ride through the `SharedArrayBuffer` (`sabState`) without cloning.
   */
  | { type: "shared"; words: Int32Array; zeroCopy?: boolean }
  /**
   * The car to simulate, and with the first one the circuit; answered with `ready`. A later `init` replaces the car
   * (a car change). `car` numbers the cars: the events about one carry its number
   */
  | {
      type: "init";
      car: number;
      track?: { id: string; raw: RawTrackJson };
      vehicle: VehicleModelId;
      /** The plan of another body the car wears (`CarDefinition.bodyPlan`) */
      bodyPlan?: [number, number][];
      /** The car's own physics, when not its model's (`CarDefinition.simProfile`, a mod car's): plain data, as it crosses */
      profile?: CarSimProfile;
      lc26Rigid: boolean;
      /** The page's `?ffbtrail=linear` (steering-torque.ts `linearRackTrailOn`): a worker has no address to read it from */
      linearRackTrail?: boolean;
    }
  /** The circuit's colliders, once its mesh has loaded on the page */
  | { type: "colliders"; data: TrackColliderData }
  | { type: "set"; key: CarSettable; value: unknown }
  /** `epoch` is set on a call that places the car: states sent from then on carry it */
  | { type: "call"; name: CarCallable; args: unknown[]; epoch?: number }
  | { type: "steeringAssist"; settings: SteeringAssistSettings }
  /**
   * This frame's controls; the car is driven with them until the next arrive. With `frame` (lockstep: a steering
   * wheel's car, and every car online), the worker steps the car by the frame's own time at once, as the page would
   * have stepped it (`dtS`, the frame drawn for `wallMs`), and runs on by its own clock only while the next frame is
   * late. `folded`: frames the page held back while the worker was behind (`remote-car.ts`), whose time `dtS` includes
   * and whose presses these controls carry, as one frame at a lower rate would. `rc`: the race control the page
   * answers for the car this frame (an online race's); absent, the car's own
   */
  | {
      type: "inputs";
      inputs: Partial<ControlInputs>;
      frame?: { dtS: number; wallMs: number; folded?: number };
      rc?: PageRaceControl;
      ffbFrame?: InlineFfbFrame;
    }
  /** Stop the clock (pause, a menu, the replay) until the next `inputs` */
  | { type: "hold" }
  /** `?perf=1`: time the simulation's work and send a `perf` event about once a second (or stop) */
  | { type: "perf"; on: boolean }
  /** AI pose arrays (`state.field.poses`) the page has read, handed back (transferred) for the worker to pack into again */
  | { type: "recycle"; poses: Float64Array[] }
  | FfbCommand
  | RaceCommand;

/** Worker → page */
export type SimEvent =
  | { type: "pong"; id: number }
  | { type: "ready"; car: number }
  | {
      type: "state";
      car: number;
      /** The last placement (`call.epoch`) the car has taken */
      epoch: number;
      /** Wall clock of the tick that produced it (ms, `performance.timeOrigin + performance.now()`) */
      wallMs: number;
      /** Time the tick had not yet simulated then (s, under one tick): the state is that much older than `wallMs` */
      leadS: number;
      state: CarState;
      /** Steering-torque samples of the ticks since the last state (500 Hz, oldest first) */
      ffb: number[];
      /** Every few states: the whole telemetry */
      telemetry?: Partial<CarTelemetry>;
      /**
       * With an AI race on, after each step of its field: every AI car's pose (`field-frame.ts`), as of `ageS` before
       * this state's own time (the field steps every other tick). `poses` is transferred, not copied
       * (`eventTransfer`): the worker never reads it again, and the page's listeners copy out what they keep before
       * it goes back (`recycle`)
       */
      field?: { race: number; epoch?: number; ageS: number; poses: Float64Array };
      /** A wheel's force the worker worked out since the last state (the latest), for the page's meter */
      ffbMeter?: WorkerFfbMeter;
      /** The lockstep frames (`inputs` with `frame`) the worker has handled, this state's own included */
      frames: number;
    }
  /**
   * Zero-copy SAB notification (`shared.zeroCopy: true`): `CarState`, `ffbMeter`, and 500 Hz `ffb` samples were written
   * into `SharedSimMemory` without structured cloning. Carries only lightweight metadata plus occasional `telemetry` or
   * AI `field` slot notification (`slot >= 0` lives in SAB; `poses` is only present as a Transferable fallback when
   * `count > MAX_SAB_AI_CARS`).
   */
  | {
      type: "sabState";
      car: number;
      epoch: number;
      /** Seqlock sequence number committed by `writeCarState` for this notification (used to ignore stale telemetry) */
      seq?: number;
      wallMs: number;
      leadS: number;
      frames: number;
      telemetry?: Partial<CarTelemetry>;
      field?: { race: number; epoch?: number; ageS: number; slot: number; seq: number; count: number; poses?: Float64Array };
      hasMeter?: boolean;
    }
  /**
   * A lockstep frame was handled and sent no state of its own (the car ran on through all of its time while it was
   * late): the count of frames handled, as a state carries it. Not sent where memory is shared (`sim-shared.ts`)
   */
  | { type: "frames"; frames: number }
  /**
   * An AI race's standing, a few times a second and whenever the start lights change: the race status for the HUD,
   * and what the page draws the road from. `roster` with the first after the start, `weather` about once a second
   */
  | {
      type: "race";
      car: number;
      race: number;
      epoch?: number;
      status: RaceStatus;
      frozen: boolean;
      rulesActive: boolean;
      roster?: RaceRosterEntry[];
      road: { wetness: number | null; spray: number; rubber: number };
      weather?: WeatherSyncState;
    }
  /**
   * The simulation's own timing since the last one (with `perf` on): `ticks` simulated in `spanMs` of wall time,
   * `busyMs` spent simulating and sending them, `maxWakeMs` the longest single wake. Not about any one car
   */
  | { type: "perf"; spanMs: number; ticks: number; busyMs: number; maxWakeMs: number }
  /**
   * The worker's bridge socket: its state whenever it changes (`opened`: the socket has opened since `connect`), or a
   * message for the bridge the worker cannot send itself (its socket is not open: the page's is)
   */
  | { type: "ffb"; status: WorkerFfbStatus; opened: boolean }
  | { type: "ffb"; out: object }
  /** Worker WebHID wheel ready (or released/disconnected) */
  | { type: "ffb"; hidReady: boolean; device?: string | null; hasDamper?: boolean; hasRevLeds?: boolean }
  /** Worker cannot open WebHID (missing `navigator.hid`, no matching device, or `open()` failed): page reopens it */
  | { type: "ffb"; hidFallback: true; reason?: string }
  /** The answer to `hidDiagnose` */
  | { type: "ffb"; hidDiagnostics: string; id: number }
  | { type: "error"; message: string };

/** What an event moves to the page rather than copies (`postMessage`'s transfer list): an AI race's pose array */
export function eventTransfer(event: SimEvent): ArrayBuffer[] | null {
  if (event.type === "state" && event.field) return [event.field.poses.buffer as ArrayBuffer];
  if (event.type === "sabState" && event.field?.poses) return [event.field.poses.buffer as ArrayBuffer];
  return null;
}

/** What a command moves to the worker rather than copies: the pose arrays it hands back */
export function commandTransfer(command: SimCommand): ArrayBuffer[] | null {
  return command.type === "recycle" ? command.poses.map((a) => a.buffer as ArrayBuffer) : null;
}
