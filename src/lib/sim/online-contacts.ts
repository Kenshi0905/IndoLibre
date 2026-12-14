/**
 * The player's car against the other players' cars online, once a frame after the car's step: whether each pair
 * touches by the room's rules (`mp-contact.ts`), and the car's own half of each contact (`resolvePlayerVsRemoteCar`).
 *
 * The session runs it in the frame, or, online with the car in the simulation worker, at the start of the next frame
 * on the worker's state of the frame's step, with the frame's own data (`drive-session.ts` `onlineTail`): the same
 * contacts on the same car either way. The pushes they give the car wait for its next step (`HeldContacts`). The
 * headless checks run it as both do (`verify-online-sim-worker.ts`).
 */
import type { CollisionMode } from "@/lib/net/wire";
import { resolvePlayerVsRemoteCar } from "./ai-opponents";
import type { ContactGuard, GuardBody } from "./contact-guard";
import { evaluatePeerContact } from "./mp-contact";
import type { InterpolatedPeerState } from "./multiplayer-sync";
import type { MultiplayerRace, MultiplayerRaceFrame } from "./race-session";
import type { SimulatorCar } from "./simulator-car";

/** What a frame's contacts are judged with, besides the cars */
export interface OnlineContactFrame {
  /** The frame's step (s): paces each contact's push apart */
  dtS: number;
  /** The car is driven this frame: contact moves it only then (a parked car is passed through, `localSafetyGhost`) */
  driving: boolean;
  /** The room's rule, or its race's */
  collisionMode: CollisionMode;
  /** The car passes through the others now (`LocalContactSafety`: paused, spawning, in the pit lane, idle) */
  localSafetyGhost: boolean;
  /** The online race on (null: a room's practice or qualifying) and its frame */
  race: MultiplayerRace | null;
  frame: MultiplayerRaceFrame | null;
  /** An open race's fair-play rule, while it races (null: none) */
  guard: ContactGuard | null;
  /** The car as the fair-play rule sees it (where it is, how it moves, its brake) */
  guardSelf: GuardBody;
  /** Is a world point in the pit lane (the page's test for every car) */
  inPitlane: (x: number, z: number, y: number) => boolean;
}

const guardOther: GuardBody = { x: 0, z: 0, vx: 0, vz: 0 };

/**
 * Judges the car against each other player's car in `peers` (a room's AI cars are the host's field's: passed over),
 * marks each one the car passes through (`passThrough`, drawn see-through), and resolves the car's half of each
 * contact by the rules, in order. `onHit`: each contact, with the closing speed against the car's velocity before any of
 * this frame's contacts (`carVelocity`). Returns the number of contacts
 */
export function touchOtherPlayers(
  car: SimulatorCar,
  peers: readonly InterpolatedPeerState[],
  f: OnlineContactFrame,
  carVelocity: { readonly x: number; readonly z: number },
  onHit?: (peer: InterpolatedPeerState, closingMs: number) => void
): number {
  const { race, frame, guard } = f;
  let hits = 0;
  for (const p of peers) {
    if (p.isAiPeer) continue;
    const peerInPitlane = f.inPitlane(p.position.x, p.position.z, p.position.y);
    let raceSnap: Parameters<typeof evaluatePeerContact>[0]["race"] = null;
    if (race && frame) {
      const sameRace = p.race?.id === race.start.id;
      const finished = frame.phase === "racing" && sameRace && (race.lapClock.finishTimeS !== null || p.race?.fin !== null);
      const collisionsActiveWithPeer = sameRace && race.collisionsActiveWith(frame, p.peerId);
      let guardBlocked = false;
      let guardRammed = false;
      if (guard && collisionsActiveWithPeer && !finished) {
        guardOther.x = p.position.x;
        guardOther.z = p.position.z;
        guardOther.vx = p.linearVelocity.x;
        guardOther.vz = p.linearVelocity.z;
        guardOther.brake = p.brake;
        guardBlocked = guard.blocks(p.peerId, f.guardSelf, guardOther, p.hazard === true);
        guardRammed = guard.rammed(p.peerId);
      } else if (race.clearHold && collisionsActiveWithPeer && !finished) {
        guardBlocked = race.clearHold.blocks(p.peerId, f.guardSelf.x, f.guardSelf.z, p.position.x, p.position.z);
      }
      raceSnap = { sameRace, phase: frame.phase, collisionsActiveWithPeer, finished, guardBlocked, guardRammed };
    }
    const verdict = evaluatePeerContact({
      collisionMode: f.collisionMode,
      localSafetyGhost: f.localSafetyGhost,
      peer: {
        isAiPeer: p.isAiPeer,
        contactReady: p.contactReady,
        stale: p.stale,
        desync: p.desync,
        hazard: p.hazard,
        ghost: p.ghost,
        inPitlane: peerInPitlane,
      },
      race: raceSnap,
    });
    p.passThrough = verdict.passThrough;
    if (!f.driving || !verdict.solid) continue;
    if (!resolvePlayerVsRemoteCar(car, p, f.dtS)) continue;
    hits++;
    onHit?.(p, Math.hypot(carVelocity.x - p.linearVelocity.x, carVelocity.z - p.linearVelocity.z));
  }
  return hits;
}

/**
 * A car's contact pushes held until just before its next step (`release`): every contact of a frame, with the other
 * players' cars and a room's AI cars, is judged on the car as the frame's step left it, and nothing read of the car
 * before the next step (the road's samples for it, the pit limiter) sees a push yet. So it goes wherever the car is
 * stepped: on the page, which could push the car at once, and in the simulation worker, whose car takes a push only
 * with the next frame's controls (`drive-session.ts` `onlineTail`)
 */
export class HeldContacts {
  private car: SimulatorCar | null = null;
  private view: SimulatorCar | null = null;
  /** Five numbers a push: `applyRigidBodyCollision`'s arguments */
  private readonly pushes: number[] = [];

  /** The car as a frame's contacts see it: the same car, every member its own, but its pushes held */
  of(car: SimulatorCar): SimulatorCar {
    if (this.car !== car || this.view === null) {
      this.car = car;
      this.pushes.length = 0;
      this.view = holdingPushes(car, this.pushes);
    }
    return this.view;
  }

  /** Pushes waiting */
  get held(): number {
    return this.pushes.length / 5;
  }

  /** Gives `car` the pushes held for it, in order, just before its step (another car's are dropped) */
  release(car: SimulatorCar): void {
    const p = this.pushes;
    if (p.length === 0) return;
    if (car === this.car && car.applyRigidBodyCollision) {
      for (let i = 0; i < p.length; i += 5) car.applyRigidBodyCollision(p[i], p[i + 1], p[i + 2], p[i + 3], p[i + 4]);
    }
    p.length = 0;
  }
}

/** `car` with `applyRigidBodyCollision` holding its pushes in `pushes`; every other member the car's own */
function holdingPushes(car: SimulatorCar, pushes: number[]): SimulatorCar {
  const hold = (posDeltaX: number, posDeltaZ: number, velDeltaX: number, velDeltaZ: number, yawRateDeltaRadS: number) => {
    pushes.push(posDeltaX, posDeltaZ, velDeltaX, velDeltaZ, yawRateDeltaRadS);
  };
  type Method = (...args: unknown[]) => unknown;
  const bound = new Map<PropertyKey, { method: Method; bound: Method }>();
  return new Proxy(car, {
    get(target, key) {
      if (key === "applyRigidBodyCollision") return target.applyRigidBodyCollision ? hold : undefined;
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      // (called on the car itself, not through here)
      let b = bound.get(key);
      if (!b || b.method !== value) {
        b = { method: value as Method, bound: (value as Method).bind(target) };
        bound.set(key, b);
      }
      return b.bound;
    },
    set(target, key, value) {
      return Reflect.set(target, key, value);
    },
  });
}
