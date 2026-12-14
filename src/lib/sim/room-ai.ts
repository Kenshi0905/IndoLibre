/**
 * A private room's AI drivers (Discussion #275), run on the room's host: up to two AI cars in the race, from the grid
 * to the flag, never in the room's practice or qualifying (laps there go to the lap boards, and an AI car would give
 * a tow).
 *
 * The cars are an AI field (`AiOpponentField`) in room mode on the host's page, beside the host's own car: the field
 * runs on the room race's clock (its lights, its rolling start's green, its flag), races the host's car and the other
 * players' (stand-ins posed where each is drawn) as it races a player's, and touches the host's car only as the room's
 * rules allow. Guests see each AI car as any player's car: the host sends its state under a reserved id its lobby
 * lists (`publishBots`), and each guest predicts, draws and touches it as it does a player's.
 *
 * Contact with another player's car is each side's half, as between two players: the host resolves the AI car's half
 * against where the player is drawn (`resolvePlayerVsRemoteCar`), the player's game its own, both by the same rules
 * (mp-contact.ts). Two AI cars touch each other as two players' cars do under the room's rule: never in Ghost mode,
 * not on the opening lap under its ghost, else always (`aiPairSolid`). Race control weighs contact with an AI car, so
 * the blame lands on the right player, but never calls an AI car (`RaceSteward.setExempt`). The AI cars finish, retire
 * and are classified in the host's result book as any car is; they never prove a driver key and have no safety rating.
 */
import type * as THREE from 'three';
import type { BuiltTrackData } from '@/lib/track-data';
import type { CollisionMode, NetworkVehiclePacket, PeerRaceProgress, RaceStartInfo, RoomAiDriver } from '@/lib/net/wire';
import type { InterpolatedPeerState } from './multiplayer-sync';
import type { MultiplayerRace, MultiplayerRaceFrame } from './race-session';
import type { SimulatorCar } from './simulator-car';
import type { TrackEnvironment } from './track-environment';
import { AiOpponentField, resolvePlayerVsRemoteCar, type RoomCarState, type RoomRemoteInput } from './ai-opponents';
import { aiDriversFor } from './ai-drivers';
import { evaluatePeerContact, type PeerContactVerdict } from './mp-contact';
import { steerAngleOf, wheelRpmOf } from './car-pose';
import { isRoomAiId } from '@/lib/net/wire';
import { roomAiSkillOf } from './room-ai-roster';
import { raceTimeLimitS } from './race-length';
import { stopsRequiredFor } from '@/lib/net/steward/mandatory-stops';

/** The longest step the AI cars take in one frame (s): a host back from a hidden tab doesn't leap its cars */
export const ROOM_AI_MAX_STEP_S = 0.1;
/** One contact report per pair this often at most (ms), as a player's game sends them */
const CONTACT_REPORT_GAP_MS = 1500;

export interface RoomAiSetup {
  track: BuiltTrackData;
  /** The host's car (the field's `player`: it is stepped by the page, never by the field) */
  hostCar: SimulatorCar;
  /** The road the host drives on (the page updates it, the AI cars among its cars) */
  environment: TrackEnvironment;
  start: RaceStartInfo;
  /** The lobby's AI drivers for this race (their ids on the grid) */
  roster: readonly RoomAiDriver[];
  localPeerId: string;
  /** AI skill 0-100 */
  skill: number;
  trackId: string;
  /** Is a world point in the pit lane (the page's test for every car) */
  inPitlane: (x: number, z: number, y: number) => boolean;
  /** An AI car went out of the race (wrecked): its id */
  onRetired?: (id: string) => void;
  /** The race's seed (lap-to-lap errors, mistakes, launches): a headless test replays a race with it; absent: random */
  seed?: number;
}

/** What the page hands the AI cars each frame of the race */
export interface RoomAiFrame {
  /** The frame's step (s; held to ROOM_AI_MAX_STEP_S) */
  dtS: number;
  /** The host's clock (ms) */
  hostMs: number;
  frame: MultiplayerRaceFrame;
  race: MultiplayerRace;
  /** The other players' cars as drawn now on this circuit (no AI car among them) */
  players: readonly InterpolatedPeerState[];
  /** The host's car is not driven this frame (pause menu, seat panel, a replay): a ghost to everyone, off the AI's road */
  hostPaused: boolean;
  /** The host's car passes through other cars now (mp-contact.ts `LocalContactSafety`: paused, spawn, pit lane, idle) */
  hostSafetyGhost: boolean;
}

interface BotCar {
  id: string;
  driver: RoomAiDriver;
  state: RoomCarState;
  /** Its finish is in the host's result book */
  filed: boolean;
  retiredSent: boolean;
  /** Passes through every player's car (pit lane, spun or stopped, retired): sent as its hazard bit */
  ghost: boolean;
  /** Last contact report per player (host ms) */
  reportedAt: Map<string, number>;
}

/** The host's AI cars in one room race */
export class RoomAiDrivers {
  readonly field: AiOpponentField;
  /** The AI drivers' ids, in roster order */
  readonly ids: readonly string[];
  private readonly cars: BotCar[];
  private readonly start: RaceStartInfo;
  private readonly collisions: CollisionMode;
  private readonly aiSimList: SimulatorCar[];
  private frameNow: RoomAiFrame | null = null;
  private going = false;
  private formation = false;
  /** Page time the last update took (ms) */
  lastUpdateMs = 0;
  /** Frames each AI car resolved its half of a contact with each player's car ("bot_1>peer_x") */
  readonly playerContacts = new Map<string, number>();

  constructor(private readonly setup: RoomAiSetup) {
    const { start, roster } = setup;
    this.start = start;
    this.collisions = start.collisions;
    const drivers = aiDriversFor(roster.length).slice(0, roster.length);
    this.field = new AiOpponentField(setup.track, setup.hostCar, drivers, setup.environment, {
      skill: setup.skill,
      damage: start.rules?.damage ?? 'off',
      trackId: setup.trackId,
      ...(setup.seed !== undefined ? { seed: setup.seed } : {}),
    });
    // (a timed race's laps are the room's estimate: the stints read it, the room race says when its time is up)
    this.field.raceLaps = start.laps;
    this.field.raceMinutes = start.raceMinutes;
    // The room's mandatory stops: the AI cars plan them (none without a pit lane); the host judges every car's
    this.field.pitStopsRequired = stopsRequiredFor(start.rules?.pitStops, start.laps, true);
    this.field.startRoomRace({
      standing: start.startType !== 'rolling',
      fieldSize: start.grid.length,
      aiSlots: roster.map((a) => Math.max(0, start.grid.indexOf(a.id))),
      hostSlot: Math.max(0, start.grid.indexOf(setup.localPeerId)),
      pairSolid: (ai) => this.hostPairSolid(ai),
      aiPairSolid: (a, b) => this.aiPairSolid(a, b),
      onHostContact: (impactMs, localX, localZ) => this.hostHit(impactMs, localX, localZ),
    });
    const states = this.field.roomCars();
    this.cars = roster.map((driver, i) => {
      const state = states[i];
      const peer = state.peer;
      // The field's own car, shown under the room's id and the lobby's name, code, colour and livery
      peer.peerId = driver.id;
      peer.driverCode = driver.code;
      peer.teamColorHex = driver.color;
      peer.name = driver.name;
      peer.liveryId = driver.liveryId;
      peer.trackId = setup.trackId;
      peer.bot = true;
      return { id: driver.id, driver, state, filed: false, retiredSent: false, ghost: false, reportedAt: new Map() };
    });
    this.ids = this.cars.map((c) => c.id);
    this.aiSimList = this.cars.map((c) => c.state.sim);
  }

  /** The AI cars' physics (the page's road and wake take them among its cars) */
  sims(): readonly SimulatorCar[] {
    return this.aiSimList;
  }

  /**
   * One frame of the race, after the other players' cars were drawn for it: the AI cars step on the room race's clock,
   * touch the players' cars, and file their finishes. Returns the AI cars as the host draws them (with their race
   * progress, for the room race's standings)
   */
  update(f: RoomAiFrame): InterpolatedPeerState[] {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    this.frameNow = f;
    const dt = Math.min(ROOM_AI_MAX_STEP_S, Math.max(0, f.dtS));
    const field = this.field;
    if (f.frame.phase === 'racing' && !this.going) {
      this.going = true;
      const pace = this.start.startType === 'rolling' ? (f.race.rollingTargetPaceMs ?? null) : null;
      this.formation = pace !== null;
      field.roomGo(pace);
    }
    // The room race's rolling start went green (its pole car crossed the line, or it waited long enough)
    if (this.formation && f.race.rollingTargetPaceMs === undefined) {
      this.formation = false;
      field.roomGreen();
    }
    // (a timed race's lap count from the room race once its time is up, race-session.ts `lapsToRun`)
    if (f.frame.phase === 'racing') f.race.lapsToRun(f.frame.raceTimeS);
    field.setRoomClock(f.frame.raceTimeS, f.race.flagOut, f.race.endLaps);
    field.setRoomHostOff(f.hostPaused);
    field.setRoomRemotes(this.remotesOf(f.players));
    field.update(dt);
    for (const car of this.cars) car.ghost = this.ghostOf(car);
    if (f.frame.phase === 'racing') {
      for (const car of this.cars) this.touchPlayers(car, f, dt);
      this.reportHostContacts(f);
    }
    for (const car of this.cars) this.file(car, f);
    const out: InterpolatedPeerState[] = [];
    for (const car of this.cars) {
      if (car.state.removed) continue;
      const peer = car.state.peer;
      peer.race = this.progressOf(car);
      peer.hazard = car.ghost;
      // Drawn see-through to the host while it and the host's car pass through each other (the opening lap's ghost, a
      // hazard), as each guest draws it by the same rules
      peer.passThrough = this.hostPairVerdict(car)?.passThrough ?? false;
      peer.yawRateRadS = car.state.sim.yawRateRadS;
      out.push(peer);
    }
    this.lastUpdateMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return out;
  }

  /** The AI cars' state packets, for `MultiplayerSyncManager.publishBots` (none once a car is taken away) */
  packets(): Omit<NetworkVehiclePacket, 'timestampMs' | 'seq' | 'sendDelayMs'>[] {
    return this.cars.flatMap((car) => {
      if (car.state.removed) return [];
      const sim = car.state.sim;
      const v = sim.worldVelocity;
      const p = sim.worldPosition;
      const q = sim.worldQuaternion;
      return [
        {
          peerId: car.id,
          driverCode: car.driver.code,
          teamColorHex: car.driver.color,
          ...(car.driver.liveryId ? { liveryId: car.driver.liveryId } : {}),
          name: car.driver.name,
          vehicle: sim.vehicleId,
          trackId: this.setup.trackId,
          pos: [p.x, p.y, p.z],
          quat: [q.x, q.y, q.z, q.w],
          linVel: v ? [v.x, v.y, v.z] : [0, 0, 0],
          angVel: [0, sim.yawRateRadS, 0],
          steerAngle: steerAngleOf(sim.steerAngleNorm),
          wheelRPMs: [wheelRpmOf(sim.wheels[0].spinVel), wheelRpmOf(sim.wheels[1].spinVel), wheelRpmOf(sim.wheels[2].spinVel), wheelRpmOf(sim.wheels[3].spinVel)],
          throttle: sim.telemetry.throttle,
          brake: sim.telemetry.brake,
          trackS: sim.sMeters,
          speedKmh: sim.telemetry.speedKmh,
          race: this.progressOf(car),
          hz: car.ghost || undefined,
          pit: car.state.inPit || this.inPit(sim) || undefined,
          off: sim.telemetry.offTrack || undefined,
        },
      ];
    });
  }

  /** Each AI car's state for the host's race control (its own car's goes in as the page sends it) */
  stewardStates(hostMs: number): { id: string; pkt: Parameters<MultiplayerRace['stewardIngest']>[1] }[] {
    return this.cars.flatMap((car) => {
      if (car.state.removed) return [];
      const sim = car.state.sim;
      const v = sim.worldVelocity;
      const p = sim.worldPosition;
      const q = sim.worldQuaternion;
      return [
        {
          id: car.id,
          pkt: {
            timestampMs: hostMs,
            pos: [p.x, p.y, p.z],
            quat: [q.x, q.y, q.z, q.w],
            linVel: v ? [v.x, v.y, v.z] : [0, 0, 0],
            angVel: [0, sim.yawRateRadS, 0],
            speedKmh: sim.telemetry.speedKmh,
            brake: sim.telemetry.brake,
            throttle: sim.telemetry.throttle,
            trackS: sim.sMeters,
            race: this.progressOf(car),
            pit: car.state.inPit || this.inPit(sim),
            off: sim.telemetry.offTrack,
          },
        },
      ];
    });
  }

  private progressOf(car: BotCar): PeerRaceProgress {
    const clock = car.state.clock;
    return {
      id: this.start.id,
      dist: Math.round(clock.distM * 10) / 10,
      fin: clock.finishTimeS,
      laps: clock.finishLaps ?? undefined,
      best: clock.bestLapMs,
      last: clock.lastLapMs,
      cmp: car.state.sim.tireCompound,
      // A timed race once its time is up: the laps this car had done then (every screen's lap count reads it)
      ...(this.timeLimitS !== null && (this.frameNow?.frame.raceTimeS ?? 0) >= this.timeLimitS ? { tu: clock.lapsDoneAt(this.timeLimitS) } : {}),
    };
  }

  /** A timed room race's time (s from the lights); null in a race over laps */
  private get timeLimitS(): number | null {
    return raceTimeLimitS(this.start);
  }

  private inPit(sim: SimulatorCar): boolean {
    const p = sim.worldPosition;
    return this.setup.inPitlane(p.x, p.z, p.y);
  }

  /** An AI car no player's car touches now: in the pit lane, spun or stopped, retired */
  private ghostOf(car: BotCar): boolean {
    return car.state.retired || car.state.incident || car.state.inPit || this.inPit(car.state.sim);
  }

  /** The other players in this race, as the field's stand-ins take them */
  private remotesOf(players: readonly InterpolatedPeerState[]): RoomRemoteInput[] {
    const out: RoomRemoteInput[] = [];
    for (const p of players) {
      if (p.bot || p.isAiPeer || isRoomAiId(p.peerId) || p.ghost || p.stale) continue;
      if (p.race?.id !== this.start.id) continue;
      const slot = this.start.grid.indexOf(p.peerId);
      out.push({
        id: p.peerId,
        code: p.driverCode,
        color: p.teamColorHex,
        vehicle: p.vehicle,
        position: p.position,
        quaternion: p.quaternion,
        linearVelocity: p.linearVelocity,
        yawRateRadS: p.yawRateRadS ?? 0,
        speedKmh: p.speedKmh,
        throttle: p.throttle,
        brake: p.brake,
        distM: p.race.dist + (p.race.fin === null ? (p.aheadM ?? 0) : 0),
        pitLane: this.setup.inPitlane(p.position.x, p.position.z, p.position.y),
        slot: slot >= 0 ? slot : this.start.grid.length,
      });
    }
    return out;
  }

  /** The AI car `ai` and the host's car touch this frame: the room's rules, as a player's game judges a pair */
  private hostPairSolid(ai: SimulatorCar): boolean {
    const car = this.cars.find((c) => c.state.sim === ai);
    return car ? (this.hostPairVerdict(car)?.solid ?? false) : false;
  }

  /**
   * Two AI cars touch each other as two players' cars do under the room's rule: never in Ghost mode (`off`); under the
   * opening-lap ghost (`ghost_lap1`, `protected`) not while either is in it (`MultiplayerRace.openingLapDone`, on each
   * car's own lap clock), then only once the pair is first seen clear (`ClearHold`); under full contact (`on`) always,
   * as in an AI race
   */
  private aiPairSolid(a: SimulatorCar, b: SimulatorCar): boolean {
    if (this.collisions === 'off') return false;
    const f = this.frameNow;
    if (!f || !f.race.ghostsOpeningLap) return true;
    const ca = this.cars.find((c) => c.state.sim === a);
    const cb = this.cars.find((c) => c.state.sim === b);
    if (!ca || !cb) return true;
    if (!f.race.openingLapDone(ca.state.clock.distM) || !f.race.openingLapDone(cb.state.clock.distM)) return false;
    return !(f.race.clearHold?.blocks(`${ca.id}>${cb.id}`, a.worldPosition.x, a.worldPosition.z, b.worldPosition.x, b.worldPosition.z) ?? false);
  }

  /** The room's rules for the AI car and the host's car this frame, as a player's game judges a pair (null: no frame) */
  private hostPairVerdict(car: BotCar): PeerContactVerdict | null {
    const f = this.frameNow;
    if (!f) return null;
    const ai = car.state.sim;
    const active = f.race.collisionsActiveWith(f.frame, car.id);
    const host = this.setup.hostCar.worldPosition;
    return evaluatePeerContact({
      collisionMode: this.collisions,
      localSafetyGhost: f.hostSafetyGhost,
      peer: { isAiPeer: false, contactReady: true, hazard: car.ghost, inPitlane: car.state.inPit || this.inPit(ai) },
      race: {
        sameRace: true,
        phase: f.frame.phase,
        collisionsActiveWithPeer: active,
        finished: f.race.lapClock.finishTimeS !== null || car.state.clock.finishTimeS !== null,
        guardBlocked: active && (f.race.clearHold?.blocks(`host>${car.id}`, host.x, host.z, ai.worldPosition.x, ai.worldPosition.z) ?? false),
        guardRammed: false,
      },
    });
  }

  /** The host's car's side of a contact with an AI car: its damage, as from a player's car */
  private hostHit(impactMs: number, localX: number, localZ: number): void {
    const f = this.frameNow;
    if (!f?.race.damage || f.frame.phase !== 'racing' || impactMs <= 2) return;
    f.race.damage.registerImpact({ localX, localZ, speedMs: impactMs, source: 'car' });
  }

  /** The AI car's half of its contacts with the players' cars, judged as each player's game judges its own */
  private touchPlayers(car: BotCar, f: RoomAiFrame, dt: number): void {
    const sim = car.state.sim;
    if (car.state.removed) return;
    const finished = car.state.clock.finishTimeS !== null;
    for (const p of f.players) {
      if (p.bot || p.isAiPeer || isRoomAiId(p.peerId)) continue;
      const sameRace = p.race?.id === this.start.id;
      const active = sameRace && f.race.collisionsActiveBetween(f.frame, car.id, p.peerId);
      const at = sim.worldPosition;
      const verdict = evaluatePeerContact({
        collisionMode: this.collisions,
        localSafetyGhost: car.ghost,
        peer: {
          isAiPeer: false,
          contactReady: p.contactReady,
          stale: p.stale,
          desync: p.desync,
          hazard: p.hazard,
          ghost: p.ghost,
          inPitlane: this.setup.inPitlane(p.position.x, p.position.z, p.position.y),
        },
        race: {
          sameRace,
          phase: f.frame.phase,
          collisionsActiveWithPeer: active,
          finished: finished || (sameRace && p.race?.fin !== null),
          guardBlocked: active && (f.race.clearHold?.blocks(`${car.id}>${p.peerId}`, at.x, at.z, p.position.x, p.position.z) ?? false),
          guardRammed: false,
        },
      });
      if (!verdict.solid) continue;
      const v = sim.worldVelocity;
      const closingMs = v ? Math.hypot(v.x - p.linearVelocity.x, v.z - p.linearVelocity.z) : 0;
      if (!resolvePlayerVsRemoteCar(sim, p, dt)) continue;
      const key = `${car.id}>${p.peerId}`;
      this.playerContacts.set(key, (this.playerContacts.get(key) ?? 0) + 1);
      this.field.roomCarHit(sim, closingMs, ...localPoint(sim, p.position));
      // Race control hears of it as from the player (the player's own game reports it too): a call can only be theirs
      if (f.race.stewardHost && closingMs > 0) {
        const last = car.reportedAt.get(p.peerId) ?? -Infinity;
        if (f.hostMs - last > CONTACT_REPORT_GAP_MS) {
          car.reportedAt.set(p.peerId, f.hostMs);
          f.race.stewardContact(p.peerId, car.id, f.hostMs, closingMs, f.hostMs);
        }
      }
    }
  }

  /** Contacts the field had between an AI car and the host's car, for race control (from the host's car) */
  private reportHostContacts(f: RoomAiFrame): void {
    if (!f.race.stewardHost) return;
    for (const inc of this.field.incidents) {
      if (inc.kind !== 'contact' || inc.aIsPlayer === inc.bIsPlayer || inc.impactMs <= 0.5) continue;
      const code = inc.aIsPlayer ? inc.b : inc.a;
      const car = this.cars.find((c) => c.state.code === code);
      if (!car) continue;
      const last = car.reportedAt.get(this.setup.localPeerId) ?? -Infinity;
      if (f.hostMs - last <= CONTACT_REPORT_GAP_MS) continue;
      car.reportedAt.set(this.setup.localPeerId, f.hostMs);
      f.race.stewardContact(this.setup.localPeerId, car.id, f.hostMs, inc.impactMs, f.hostMs);
    }
  }

  /** An AI car's finish into the host's result book, or its retirement */
  private file(car: BotCar, f: RoomAiFrame): void {
    const clock = car.state.clock;
    if (!car.filed && clock.finishTimeS !== null) {
      car.filed = true;
      f.race.takeFinish(car.id, {
        type: 'finish',
        id: this.start.id,
        timeS: clock.finishTimeS,
        penaltyS: 0,
        laps: clock.finishLaps ?? f.race.finalLaps ?? this.start.laps,
        bestLapMs: clock.bestLapMs,
      });
    }
    if (!car.retiredSent && car.state.retired && clock.finishTimeS === null) {
      car.retiredSent = true;
      f.race.retireCar(car.id);
      this.setup.onRetired?.(car.id);
    }
  }
}

/** Where on the AI car (its own frame: +x left, +z ahead) a car at `other` touched it, on the edge of its box */
function localPoint(sim: SimulatorCar, other: THREE.Vector3): [number, number] {
  const q = sim.worldQuaternion;
  const fx = 2 * (q.x * q.z + q.w * q.y);
  const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  const dx = other.x - sim.worldPosition.x;
  const dz = other.z - sim.worldPosition.z;
  const ahead = dx * fx + dz * fz;
  const left = dx * fz - dz * fx;
  const scale = Math.max(Math.abs(ahead) / 2.5, Math.abs(left) / 1, 1e-6);
  return [left / scale, ahead / scale];
}

/** What the host's page lends its room AI: the manager's lobby and send, the road and the host's car */
export interface RoomAiHostContext {
  mp: {
    readonly isHost: boolean;
    readonly inScheduledRace: boolean;
    readonly lobby: { settings: { aiSkill?: number }; ai?: RoomAiDriver[] } | null;
    readonly localPeerId: string;
    setRoomAiOut(id: string): void;
    publishBots(nowMs: number, packets: ReturnType<RoomAiDrivers['packets']>): void;
  };
  track: BuiltTrackData;
  car: SimulatorCar;
  environment: TrackEnvironment;
  trackRoot: THREE.Object3D | null;
  trackId: string;
  inPitlane: (x: number, z: number, y: number) => boolean;
}

/**
 * The host page's room AI from race to race: made when a room race with AI drivers starts on the host (its car on the
 * grid), dropped when that race is over. Nothing else ever makes AI cars in a room: not its practice, not its
 * qualifying
 */
export class RoomAiHost {
  /** A headless test's race seed (`RoomAiSetup.seed`); unset in the game */
  seed?: number;
  private drivers: RoomAiDrivers | null = null;
  private key: { raceId: string; car: SimulatorCar } | null = null;
  /** Page time the last making of the AI cars took (ms): a hitch on the host's first frame of the race */
  lastBuildMs = 0;

  /** The AI cars of the room race on track, made for it on its first frame (null: none, or not the host) */
  sync(race: MultiplayerRace | null, frame: MultiplayerRaceFrame | null, ctx: RoomAiHostContext): RoomAiDrivers | null {
    const mp = ctx.mp;
    const want = race && mp.isHost && !mp.inScheduledRace && race.start.grid.some(isRoomAiId) ? race : null;
    if (!want) {
      this.drivers = null;
      this.key = null;
      return null;
    }
    if (this.key?.raceId === want.start.id && (this.key.car === ctx.car || frame?.phase === 'racing')) return this.drivers;
    // A new race, or the host's car changed before the start (the room's class swapped it): the AI cars made in it
    const roster = (mp.lobby?.ai ?? []).filter((a) => want.start.grid.includes(a.id));
    this.key = { raceId: want.start.id, car: ctx.car };
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    this.drivers =
      roster.length === 0
        ? null
        : new RoomAiDrivers({
            track: ctx.track,
            hostCar: ctx.car,
            environment: ctx.environment,
            start: want.start,
            roster,
            localPeerId: mp.localPeerId,
            skill: roomAiSkillOf(mp.lobby?.settings ?? {}),
            trackId: ctx.trackId,
            inPitlane: ctx.inPitlane,
            onRetired: (id) => mp.setRoomAiOut(id),
            ...(this.seed !== undefined ? { seed: this.seed } : {}),
          });
    if (this.drivers && ctx.trackRoot) this.drivers.field.attachTrackRoot(ctx.trackRoot);
    this.lastBuildMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return this.drivers;
  }

  /**
   * A frame of the race on the host, after the other players' cars were drawn for it: the AI cars step and touch,
   * their states go to every guest and to race control. Returns them as the host draws them
   */
  frame(f: RoomAiFrame, nowMs: number, mp: RoomAiHostContext['mp']): InterpolatedPeerState[] {
    const drivers = this.drivers;
    if (!drivers) return [];
    const peers = drivers.update(f);
    mp.publishBots(nowMs, drivers.packets());
    if (f.race.stewardHost && f.frame.phase === 'racing') {
      for (const s of drivers.stewardStates(f.hostMs)) f.race.stewardIngest(s.id, s.pkt, f.hostMs);
    }
    return peers;
  }

  /** Page time the AI cars took this frame (ms) */
  get lastUpdateMs(): number {
    return this.drivers?.lastUpdateMs ?? 0;
  }

  /** The AI cars of the race on track (null: none) */
  get current(): RoomAiDrivers | null {
    return this.drivers;
  }
}
