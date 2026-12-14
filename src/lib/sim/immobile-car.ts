/**
 * Why the player's car cannot move (playtest, Dec 2026: cars that would not drive after a crash, online, with no word
 * of why and no way out; one sat on the racing line for three races). A pure detector, fed once a frame, that names
 * the cause for the HUD's recovery prompt (RecoveryPrompt.tsx), which offers a tow to the pits (pit/tow.ts) and
 * retiring from the race:
 *
 * - `damage`: the car's damage is terminal (`CarDamage.terminal`, with its reason).
 * - `fuel`: the tank is empty, on a car that burns fuel.
 * - `stalled`: the engine has stalled (a manual clutch). The prompt gives the restart first; the two ways out are
 *   offered once it has stayed stalled for `STALL_OFFER_S`.
 * - `stuck`: under `STOPPED_KMH` for `STUCK_S` with the throttle down, the engine running, in gear, and nothing of the
 *   driver's own holding it (brake, handbrake, clutch) nor the pit limiter. It stands until the car moves again.
 * - `off_road`: stopped off the road for `OFF_ROAD_S`, whatever the driver does: the car may well drive, so nothing
 *   is said to be broken, but the tow is there for a driver who cannot find the way back.
 *
 * Only while the car is the driver's to drive, after the start (`eligible`): never in the pit lane, under the lights,
 * after the flag, on the autopilot, in a replay, watching, paused or held by the crew.
 */
import type { TerminalDamageReason } from "./car-damage";

/** Under this the car counts as stopped (km/h) */
export const STOPPED_KMH = 3;
/** Stopped with the throttle down this long: stuck (s) */
export const STUCK_S = 4;
/** A stall this long: the ways out are offered with the restart (s) */
export const STALL_OFFER_S = 6;
/** Stopped off the road this long: the tow is offered (s) */
export const OFF_ROAD_S = 10;
/** Moving again at this speed: a stuck or off-road car is free (km/h) */
export const FREE_KMH = 5;
/** Throttle that counts as trying to drive off */
const THROTTLE_ON = 0.3;
/** Brake, handbrake or clutch travel that holds the car by the driver's own hand */
const HOLDING = 0.1;
const CLUTCH_HELD = 0.5;
/** The stuck timer forgets an attempt the driver gave up this long ago (s) */
const ATTEMPT_FORGET_S = 2;
/** A broken or empty car is offered its ways out once it has stood still this long (s) */
const STOPPED_OFFER_S = 0.5;

/** The window event the HUD's prompt asks the session with (its buttons, for the pointer and the touch screen) */
export const RECOVERY_EVENT = "lc:recovery";
export type RecoveryAction = "tow" | "retire";

export type ImmobileCause = "damage" | "fuel" | "stalled" | "stuck" | "off_road";

export interface ImmobileFrame {
  dtS: number;
  /** The car is the driver's to drive, in a session under way (see the header) */
  eligible: boolean;
  speedKmh: number;
  /** The driver's own pedals, before any limiter (0..1) */
  throttle: number;
  brake: number;
  handbrake: number;
  /** Clutch pedal travel (0..1, 1 pressed) */
  clutch: number;
  /** -1 reverse, 0 neutral, 1.. forward */
  gear: number;
  engineStalled: boolean;
  /** The car's damage is terminal, and why */
  terminal: boolean;
  terminalReason?: TerminalDamageReason | null;
  /** The tank is empty on a car that burns fuel */
  fuelEmpty: boolean;
  offTrack: boolean;
  /** A speed limiter holds the car at this speed or under (the pit limiter, a rolling start's): its throttle is not the driver's */
  limiterHolds?: boolean;
}

export interface ImmobileState {
  cause: ImmobileCause;
  /** `damage`: what broke */
  reason?: TerminalDamageReason;
  /** The ways out are offered now (a tow, retiring): the car stands still, and a stall has lasted */
  actions: boolean;
}

export class ImmobileCarDetector {
  private stoppedS = 0;
  private stuckS = 0;
  private idleS = 0;
  private stuck = false;
  private stalledS = 0;
  private offRoadS = 0;

  reset(): void {
    this.stoppedS = this.stuckS = this.idleS = this.stalledS = this.offRoadS = 0;
    this.stuck = false;
  }

  update(f: ImmobileFrame): ImmobileState | null {
    if (!f.eligible) {
      this.reset();
      return null;
    }
    const dt = Number.isFinite(f.dtS) && f.dtS > 0 ? f.dtS : 0;
    const speed = Math.abs(f.speedKmh);
    const stopped = speed < STOPPED_KMH;
    this.stoppedS = stopped ? this.stoppedS + dt : 0;
    this.stalledS = f.engineStalled ? this.stalledS + dt : 0;
    this.offRoadS = stopped && f.offTrack ? this.offRoadS + dt : speed >= FREE_KMH || !f.offTrack ? 0 : this.offRoadS;

    // Stuck: the driver is trying, nothing of their own holds the car, and it does not move
    if (speed >= FREE_KMH) {
      this.stuck = false;
      this.stuckS = this.idleS = 0;
    } else if (!this.stuck) {
      const trying =
        stopped &&
        f.throttle >= THROTTLE_ON &&
        f.brake < HOLDING &&
        f.handbrake < HOLDING &&
        f.clutch < CLUTCH_HELD &&
        f.gear !== 0 &&
        !f.engineStalled &&
        !f.limiterHolds;
      if (trying) {
        this.stuckS += dt;
        this.idleS = 0;
        if (this.stuckS >= STUCK_S) this.stuck = true;
      } else {
        // A breath between two tries keeps the count; a driver who gave up starts again
        this.idleS += dt;
        if (!stopped || this.idleS >= ATTEMPT_FORGET_S) this.stuckS = 0;
      }
    }

    const standing = this.stoppedS >= STOPPED_OFFER_S;
    if (f.terminal) return { cause: "damage", reason: f.terminalReason ?? undefined, actions: standing };
    // (a car spared an empty tank keeps firing: only one that has stopped is out of fuel)
    if (f.fuelEmpty && standing) return { cause: "fuel", actions: true };
    if (f.engineStalled) return { cause: "stalled", actions: standing && this.stalledS >= STALL_OFFER_S };
    if (this.stuck) return { cause: "stuck", actions: true };
    if (this.offRoadS >= OFF_ROAD_S) return { cause: "off_road", actions: true };
    return null;
  }
}
