/**
 * Race control for a race between people (#251), run by whoever keeps the race's result: the race server for an open
 * race (cloudflare/api/race.ts), the host's game for a private room (race-session.ts). It sees every car's own states
 * (car-history.ts) and the contact reports the cars send (wire.ts `contact`), and makes the calls:
 *
 *  - contacts (contact-judge.ts), decided once their consequence window has passed:
 *      at fault with a consequence for the other car (spun, knocked slow, off the track, out of the race), or a punt:
 *        5 s at the flag (10 s when the other car is out), and the car at fault races as a ghost for 5 s, so it can't
 *        hit the same car again; from the second such call it races as a ghost for the rest of the race, and the third
 *        is a disqualification;
 *      at fault without one, closing at 3 m/s or more: a warning, and every third warning 5 s;
 *      anything else: a racing incident;
 *      none while either car is in the opening lap's ghost (`ghostOpeningLap`: a room's `ghost_lap1`, an open race's
 *        `protected`): the cars pass through each other then, so a report is no contact;
 *      none at all in Ghost mode (`ghostAll`: a room's `off`), where no car touches another;
 *  - auto-moderation (auto-moderation.ts, after AssettoServer): the wrong way, parked on the road;
 *  - driving standards (driving-standards.ts): a car that runs into the back of a car that just brake-tested it is
 *    not at fault (the car ahead is not penalised for it); weaving in front of a close car on a straight is a warning,
 *    and the second such warning 5 s;
 *  - the safety rating's inputs (safety-rating.ts): distance, distance close to another car, incident points;
 *  - blue flags (blue-flag-rule.ts, with `blueFlags`): a lapped car that holds up the car lapping it is warned, then
 *    given 5 s, as the player is in an AI race.
 *
 * With `enforce` off, race control only logs: every verdict is kept with what it would have called, for the owner to
 * review (/admin), and nobody is penalised, ghosted, sent to the pits or taken out. The auto-moderation warnings
 * still go out, without their countdown. The blue-flag rule is the exception: with `blueFlags` on, its warnings and
 * penalties are applied whatever `enforce` says. The rating's points are no-fault while it logs (both cars of a contact
 * score them); with calls applied the car at fault scores more and the car it hit half.
 *
 * No three.js and no DOM: the race server imports this file.
 */
import type { StewardCall, StewardCallKind, StewardReason } from '../wire';
import { POINTS, contactPoints, type RaceSafety } from '../safety-rating';
import { CarModeration, BLOCKING_ROAD_RULE, WRONG_WAY_RULE, type ModerationAction } from './auto-moderation';
import { CarHistory, type CarSample, type StatePacketLike } from './car-history';
import { consequenceOf, judgeOnlineContact, type Consequence, type ContactVerdict } from './contact-judge';
import { BrakeMap, weaving } from './driving-standards';
import { BLUE_FLAG_LAG_MS, BLUE_FLAG_STEP_MS, BlueFlagRule, type BlueFlagCarState } from './blue-flag-rule';
import { inOpeningLapGhost, OPENING_LAP_GHOST_MAX_M } from '../../sim/mp-contact';
import { goingWrongWay } from '../../sim/wrong-way';

export interface StewardConfig {
  /** Race control's calls are applied (penalties, the ghost, disqualification, the pits, removal); false: logged */
  enforce: boolean;
  /** Contacts are judged */
  judgeContact: boolean;
  /** The wrong way and parking on the road are watched */
  autoModeration: boolean;
  /** Blue flags are judged, and their calls applied even while `enforce` is off (blue-flag-rule.ts) */
  blueFlags?: boolean;
  /** The lap's length (m) when it is known (a room's host); the blue-flag rule works it out otherwise */
  lapLengthM?: number;
  /**
   * The race's rule ghosts the opening lap (mp-contact.ts `ghostsOpeningLap`): two cars pass through each other while
   * either is in it, so a contact report then is no contact (a modified game's) and is dropped
   */
  ghostOpeningLap?: boolean;
  /**
   * The race's rule is Ghost mode (a room's `off`): no car ever touches another, a room's AI cars included, so every
   * contact report is no contact (a modified game's) and is dropped
   */
  ghostAll?: boolean;
}

/** A contact's consequences are looked at for this long after it (ms), and a report may come this late (ms) */
export const CONSEQUENCE_MS = 3000;
const REPORT_SLACK_MS = 600;
/** One pair's contacts within this long of each other are one incident (ms) */
export const PAIR_DEDUPE_MS = 4000;
/** A contact report older than this when it arrives is ignored (ms) */
const REPORT_MAX_AGE_MS = 5000;
/** Contacts at or above this closing speed are looked at (m/s); under it a touch is let go */
export const LOOK_AT_MS = 3;
export const COLLISION_PENALTY_S = 5;
export const COLLISION_OUT_PENALTY_S = 10;
export const WARNING_PENALTY_S = 5;
export const WARNINGS_PER_PENALTY = 3;
export const PENALTIES_TO_DQ = 3;
export const AT_FAULT_GHOST_S = 5;
/** From this many at-fault collision calls in one race, the car races the rest of it as a ghost */
export const RACE_GHOST_FROM_PENALTIES = 2;
/** The ghost of a car ghosted for the rest of the race (s): longer than any race (wire.ts takes up to 1e6) */
export const RACE_GHOST_S = 86_400;
/** No auto-moderation off the start: everyone is slow and bunched for a while (s) */
export const MODERATION_START_GRACE_S = 20;
/** A pair called for weaving is not called again for this long (ms) */
const WEAVE_COOLDOWN_MS = 10_000;
/** A car silent this long is not judged by auto-moderation (ms) */
const SILENT_MS = 1500;
/** A car's state this close to a contact tells whether it was in the opening lap's ghost then (ms) */
const OPENING_LAP_STATE_GAP_MS = 1000;
/**
 * Without the lap's length, a state is in the opening lap when its race distance is less than this much over its lap
 * position (m): the two differ by a whole number of laps (−1 on the grid, 0 on the first lap, 1 from the second on),
 * and any lap is longer than this
 */
const OPENING_LAP_SLACK_M = 100;
/** Close racing: another car within this much race distance, or this long at the car's speed (m, s) */
const CLOSE_MIN_M = 25;
const CLOSE_S = 1;
/** The states kept with a logged incident: this long either side, one every so often (ms) */
const SAMPLE_SPAN_MS = 3000;
const SAMPLE_STEP_MS = 50;

/**
 * A restored race control numbers its calls and incidents on from this far past its snapshot's: its keeper (the race
 * server) stores its advice and counts lazily, so calls the cars heard and incidents logged after the snapshot may be
 * missing from it, and a number used again would be dropped as already heard (steward-client.ts) or already logged
 */
export const RESTORE_NUMBER_GAP = 1000;

export interface IncidentCall {
  peer: string;
  kind: StewardCallKind;
  reason: StewardReason;
  seconds?: number;
  ghostS?: number;
}

/** One incident race control looked at, with its inputs: what the owner reviews */
export interface StewardIncident {
  n: number;
  kind: 'contact' | 'wrong_way' | 'blocking' | 'weaving' | 'blue_flag';
  /** Race clock (ms) and race time (s) */
  t: number;
  atS: number;
  /** For a contact, `a` is the car further back */
  a: string;
  b?: string;
  reports?: string[];
  verdict?: Omit<ContactVerdict, 'a' | 'b'> & { brakeTest?: boolean };
  consequence?: Record<string, Consequence & { out: boolean }>;
  points: Record<string, number>;
  /** What race control called (applied) or would have called (logged) */
  calls: IncidentCall[];
  applied: boolean;
  /** Each car's states around it: [ms from t, x, z, heading, speed m/s, brake, throttle] */
  samples?: Record<string, number[][]>;
}

interface CarEntry {
  history: CarHistory;
  moderation: CarModeration;
  finished: boolean;
  gone: boolean;
  goneAtMs: number | null;
  km: number;
  closeKm: number;
  points: number;
  lastDist: number | null;
  penaltyS: number;
  collisionPenalties: number;
  warnings: number;
  dq: boolean;
  removed: boolean;
  ghostUntilMs: number;
  weavingWarnings: number;
}

interface Pending {
  key: string;
  p: string;
  q: string;
  t: number;
  closing: number;
  reports: Set<string>;
  decideAtMs: number;
}

/** What race control keeps across a restart of its keeper (the race server's storage) */
export interface StewardSnapshot {
  incidentN: number;
  callN: number;
  second: number;
  cars: Record<
    string,
    {
      km: number;
      closeKm: number;
      points: number;
      penaltyS: number;
      collisionPenalties: number;
      warnings: number;
      weavingWarnings?: number;
      dq: boolean;
      removed: boolean;
      finished: boolean;
      ghostUntilMs: number;
      pits: { wrongWay: number; blockingRoad: number };
    }
  >;
}

const pairKey = (p: string, q: string) => (p < q ? `${p}|${q}` : `${q}|${p}`);

export class RaceSteward {
  private readonly cars = new Map<string, CarEntry>();
  private readonly pending: Pending[] = [];
  /** When each pair's last contact was decided (race clock ms) */
  private readonly pairDecidedAt = new Map<string, number>();
  private readonly incidents: StewardIncident[] = [];
  private incidentN = 0;
  private callN = 0;
  /** Calls made outside tick (a contact under investigation), sent with the next tick's */
  private outbox: StewardCall[] = [];
  /** The last whole second of race time auto-moderation and the distances were counted for */
  private second = 0;
  /** The race clock of race control's latest tick (ms) */
  private nowMs = -Infinity;
  /** Where each car brakes hard along the lap, for brake tests */
  private readonly brakeMap = new BrakeMap();
  /** The blue-flag rule (null with `blueFlags` off) and the race clock it last judged at (ms) */
  private readonly blueFlagRule: BlueFlagRule | null;
  private blueFlagAtMs = -Infinity;
  /** When each pair (ahead|behind) was last called for weaving (race clock ms) */
  private readonly weavedAt = new Map<string, number>();
  /**
   * Cars judged but never called (a room's AI cars): a contact is weighed with them so the blame lands on the right
   * car, but no call is made on one, and auto-moderation and weaving leave them alone
   */
  private exempt = new Set<string>();

  /** The cars race control never calls (a room's AI cars, from its host's own roster) */
  setExempt(peers: Iterable<string>): void {
    this.exempt = new Set(peers);
  }

  constructor(
    readonly raceId: string,
    grid: readonly string[],
    readonly config: StewardConfig,
    /** Lights out on the race clock (ms) */
    readonly lightsOutMs: number,
  ) {
    for (const peer of grid) this.cars.set(peer, this.newEntry());
    this.blueFlagRule = config.blueFlags ? new BlueFlagRule(config.lapLengthM) : null;
  }

  private newEntry(): CarEntry {
    return {
      history: new CarHistory(),
      moderation: new CarModeration(),
      finished: false,
      gone: false,
      goneAtMs: null,
      km: 0,
      closeKm: 0,
      points: 0,
      lastDist: null,
      penaltyS: 0,
      collisionPenalties: 0,
      warnings: 0,
      dq: false,
      removed: false,
      ghostUntilMs: -Infinity,
      weavingWarnings: 0,
    };
  }

  /** A car's state as it arrived (`arrivalMs` on the race clock) */
  ingest(peer: string, pkt: StatePacketLike, arrivalMs: number): void {
    const car = this.cars.get(peer);
    if (!car) return;
    const s = car.history.push(pkt, arrivalMs, this.raceId);
    if (s) this.brakeMap.record(peer, s);
    if (s?.dist !== undefined) this.blueFlagRule?.observe(s.dist, s.trackS);
  }

  /** A car's contact report: `from` touched `other` at `t` (race clock), closing at `closingMs` */
  report(from: string, other: string, t: number, closingMs: number, nowMs: number): void {
    // (Ghost mode: no car touches another, so there was no contact)
    if (!this.config.judgeContact || this.config.ghostAll || from === other) return;
    // Two exempt cars: nothing to judge. A report from one is taken as the other car's, so any call is on that one
    if (this.exempt.has(from) && this.exempt.has(other)) return;
    if (this.exempt.has(from)) [from, other] = [other, from];
    const a = this.cars.get(from);
    const b = this.cars.get(other);
    if (!a || !b || this.isOut(from) || this.isOut(other) || a.finished || b.finished) return;
    if (t < this.lightsOutMs || t > nowMs + 1000 || nowMs - t > REPORT_MAX_AGE_MS) return;
    // The opening lap's ghost: neither car can touch the other while either is in it, so there was no contact
    if (this.config.ghostOpeningLap && (this.onOpeningLap(a, t) || this.onOpeningLap(b, t))) return;
    const key = pairKey(from, other);
    const open = this.pending.find((p) => p.key === key && Math.abs(p.t - t) < PAIR_DEDUPE_MS);
    if (open) {
      open.reports.add(from);
      open.closing = Math.max(open.closing, closingMs);
      return;
    }
    const decided = this.pairDecidedAt.get(key);
    if (decided !== undefined && Math.abs(t - decided) < PAIR_DEDUPE_MS) return;
    this.pending.push({ key, p: from, q: other, t, closing: closingMs, reports: new Set([from]), decideAtMs: t + CONSEQUENCE_MS + REPORT_SLACK_MS });
    if (this.config.enforce && closingMs >= LOOK_AT_MS) {
      this.call(this.outbox, { kind: 'investigation', reason: 'contact', peer: from, other, atS: this.raceS(t) });
    }
  }

  /**
   * The car was in the opening lap's ghost at `t` (race clock), by its own state then: its race distance short of the
   * second lap (or of OPENING_LAP_GHOST_MAX_M), as every car judges it (mp-contact.ts `inOpeningLapGhost`). A car with
   * no race distance near `t` has sent none yet: it is at the start, in the ghost
   */
  private onOpeningLap(car: CarEntry, t: number): boolean {
    const s = car.history.at(t, OPENING_LAP_STATE_GAP_MS);
    if (!s || s.dist === undefined) return true;
    const lapM = this.config.lapLengthM;
    if (lapM !== undefined && lapM > 0) return inOpeningLapGhost(s.dist, lapM);
    return s.dist < OPENING_LAP_GHOST_MAX_M && s.dist - s.trackS < OPENING_LAP_SLACK_M;
  }

  /** The car left the race (its socket closed, or it left the lobby) */
  left(peer: string, nowMs: number): void {
    const car = this.cars.get(peer);
    if (!car || car.gone) return;
    car.gone = true;
    car.goneAtMs = nowMs;
  }

  /** The car came back (the same car on a new socket) */
  back(peer: string): void {
    const car = this.cars.get(peer);
    if (car) car.gone = false;
  }

  /** The car took the flag: nothing it does from here is judged */
  finished(peer: string): void {
    const car = this.cars.get(peer);
    if (car) car.finished = true;
  }

  /** Race control's work up to `nowMs` (race clock): the calls to send, oldest first */
  tick(nowMs: number): StewardCall[] {
    this.nowMs = Math.max(this.nowMs, nowMs);
    const calls: StewardCall[] = this.outbox.splice(0);
    for (let i = 0; i < this.pending.length; ) {
      const p = this.pending[i];
      if (nowMs < p.decideAtMs) {
        i++;
        continue;
      }
      this.pending.splice(i, 1);
      this.decideContact(p, calls);
    }
    const second = Math.floor((nowMs - this.lightsOutMs) / 1000);
    if (second > this.second) {
      // One second at a time: a keeper that slept catches up at most a few seconds, and never judges the gap
      this.second = Math.max(this.second + 1, second - 3);
      this.countSecond(nowMs, calls);
    }
    if (this.blueFlagRule && nowMs - this.blueFlagAtMs >= BLUE_FLAG_STEP_MS) {
      this.blueFlagAtMs = nowMs;
      this.judgeBlueFlags(this.blueFlagRule, nowMs - BLUE_FLAG_LAG_MS, calls);
    }
    return calls;
  }

  /** The car lapping `peer` that its blue flag is up for now; null when none is (or blue flags are off) */
  blueFlagOf(peer: string): string | null {
    return this.blueFlagRule?.flagOf(peer) ?? null;
  }

  /**
   * Blue flags, on every car's state at race clock `t` (by then each car's has come in): a warning or a penalty for a
   * car holding up the car lapping it, applied whatever `enforce` says, and logged as an incident with both cars'
   * states over the time it was held up
   */
  private judgeBlueFlags(rule: BlueFlagRule, t: number, calls: StewardCall[]): void {
    if (t < this.lightsOutMs) return;
    const cars: BlueFlagCarState[] = [];
    for (const [peer, car] of this.cars) {
      if (car.gone || this.isOut(peer)) continue;
      const s = car.history.at(t, 400);
      if (!s || s.dist === undefined) continue;
      cars.push({ peer, dist: s.dist, speedMs: s.speedMs, pit: s.pit, off: s.off, hz: s.hz, finished: car.finished, exempt: this.exempt.has(peer) });
    }
    for (const e of rule.update(t, cars)) {
      const lapped = this.cars.get(e.peer);
      const lapper = this.cars.get(e.lapper);
      if (!lapped || !lapper) continue;
      const call: IncidentCall =
        e.kind === 'warning' ? { peer: e.peer, kind: 'warning', reason: 'blue_flag' } : { peer: e.peer, kind: 'time_penalty', reason: 'blue_flag', seconds: e.seconds };
      this.incidents.push({
        n: ++this.incidentN,
        kind: 'blue_flag',
        t,
        atS: this.raceS(t),
        a: e.peer,
        b: e.lapper,
        points: {},
        calls: [call],
        applied: true,
        samples: { [e.peer]: this.samplesOf(lapped.history, t - 5000, 5000, 250), [e.lapper]: this.samplesOf(lapper.history, t - 5000, 5000, 250) },
      });
      this.apply(call, t, calls, e.lapper, true);
    }
  }

  /** Contacts still being looked at are decided now (the result is about to turn final) */
  flush(): StewardCall[] {
    const calls: StewardCall[] = this.outbox.splice(0);
    for (const p of this.pending.splice(0)) this.decideContact(p, calls);
    return calls;
  }

  private raceS(t: number): number {
    return Math.round((t - this.lightsOutMs) / 100) / 10;
  }

  private call(calls: StewardCall[], c: Omit<StewardCall, 'n'>): void {
    calls.push({ n: ++this.callN, ...c });
  }

  private decideContact(p: Pending, calls: StewardCall[]): void {
    const hp = this.cars.get(p.p);
    const hq = this.cars.get(p.q);
    if (!hp || !hq) return;
    this.pairDecidedAt.set(p.key, p.t);
    const judged = judgeOnlineContact(p.p, hp.history, p.q, hq.history, p.t, p.closing);
    // Into the back of a car that just braked hard where nobody brakes: not the car behind's fault
    const brakeTest =
      judged.confirmed && !judged.doubt && judged.atFault === 'a' && judged.reason === 'Hit the car ahead' && this.brakeMap.unexpectedBrake(judged.b, (p.p === judged.b ? hp : hq).history, p.t);
    const v: ContactVerdict = brakeTest ? { ...judged, atFault: null, punt: false, reason: 'Brake test by the car ahead' } : judged;
    const incident: StewardIncident = {
      n: ++this.incidentN,
      kind: 'contact',
      t: p.t,
      atS: this.raceS(p.t),
      a: v.a,
      b: v.b,
      reports: [...p.reports],
      verdict: {
        confirmed: v.confirmed,
        ...(v.doubt ? { doubt: v.doubt } : {}),
        atFault: v.atFault,
        reason: v.reason,
        punt: v.punt,
        impactMs: round2(v.impactMs),
        dsM: round2(v.dsM),
        latGapM: round2(v.latGapM),
        aLatSpeedMs: round2(v.aLatSpeedMs),
        bLatSpeedMs: round2(v.bLatSpeedMs),
        aBrake: round2(v.aBrake),
        bBrake: round2(v.bBrake),
        ...(brakeTest ? { brakeTest: true } : {}),
      },
      points: {},
      calls: [],
      applied: this.config.enforce,
    };
    if (!v.confirmed) {
      // The cars' own states don't show the two together: nothing to score
      this.incidents.push(incident);
      return;
    }
    const ca = this.cars.get(v.a)!;
    const cb = this.cars.get(v.b)!;
    const outWithin = (c: CarEntry) => c.gone && c.goneAtMs !== null && c.goneAtMs >= p.t && c.goneAtMs <= p.t + CONSEQUENCE_MS + REPORT_SLACK_MS;
    incident.consequence = {
      [v.a]: { ...consequenceOf(ca.history, p.t, CONSEQUENCE_MS), out: outWithin(ca) },
      [v.b]: { ...consequenceOf(cb.history, p.t, CONSEQUENCE_MS), out: outWithin(cb) },
    };
    incident.samples = { [v.a]: this.samplesOf(ca.history, p.t), [v.b]: this.samplesOf(cb.history, p.t) };
    const pts = contactPoints(v.impactMs);
    incident.points[v.a] = pts;
    incident.points[v.b] = pts;

    const at = v.atFault === 'a' ? v.a : v.atFault === 'b' ? v.b : null;
    const victim = at === v.a ? v.b : at === v.b ? v.a : null;
    const atCar = at ? this.cars.get(at)! : null;
    const vc = victim ? incident.consequence[victim] : null;
    const hurt = vc !== null && (vc.spun || vc.slowed || vc.off || vc.out);
    if (at && atCar && (hurt || v.punt)) {
      const seconds = vc?.out ? COLLISION_OUT_PENALTY_S : COLLISION_PENALTY_S;
      const reason: StewardReason = !hurt && v.punt ? 'punt' : 'collision';
      // The second such call ghosts the car for the rest of the race: it has shown it will hit people
      const ghostS = atCar.collisionPenalties + 1 >= RACE_GHOST_FROM_PENALTIES ? RACE_GHOST_S : AT_FAULT_GHOST_S;
      incident.calls.push({ peer: at, kind: 'time_penalty', reason, seconds, ghostS });
      if (atCar.collisionPenalties + 1 >= PENALTIES_TO_DQ) incident.calls.push({ peer: at, kind: 'dq', reason: 'incident_limit' });
    } else if (at && atCar && v.impactMs >= LOOK_AT_MS) {
      incident.calls.push({ peer: at, kind: 'warning', reason: 'contact' });
      if ((atCar.warnings + 1) % WARNINGS_PER_PENALTY === 0) incident.calls.push({ peer: at, kind: 'time_penalty', reason: 'contact', seconds: WARNING_PENALTY_S });
    } else if (v.impactMs >= LOOK_AT_MS) {
      incident.calls.push({ peer: v.a, kind: 'nfa', reason: 'contact' });
    }

    if (this.exempt.size > 0) incident.calls = this.exemptCalls(incident.calls);
    // Fault weighting once calls are applied: the car at fault scores more, the car it hit half
    if (this.config.enforce && at && victim && atCar && incident.calls.some((c) => c.kind === 'time_penalty' || c.kind === 'warning')) {
      incident.points[at] += POINTS.atFault;
      incident.points[victim] = pts / 2;
    }
    ca.points += incident.points[v.a];
    cb.points += incident.points[v.b];
    for (const c of incident.calls) this.apply(c, p.t, calls, victim ?? (c.peer === v.a ? v.b : v.a));
    this.incidents.push(incident);
  }

  /** A contact's calls without any on an exempt car (its verdict stays in the incident, for the log) */
  private exemptCalls(calls: IncidentCall[]): IncidentCall[] {
    return calls.filter((c) => !this.exempt.has(c.peer));
  }

  /**
   * A call: counted toward the car's warnings and collisions either way (so a log shows the calls enforcing would
   * have made, the third one included), and applied to the car and sent only while race control enforces, or when
   * `always` (the blue-flag rule's)
   */
  private apply(c: IncidentCall, t: number, calls: StewardCall[], other: string | undefined, always = false): void {
    const car = this.cars.get(c.peer);
    if (!car) return;
    if (c.kind === 'time_penalty' && (c.reason === 'collision' || c.reason === 'punt')) car.collisionPenalties++;
    if (c.kind === 'warning' && c.reason === 'contact') car.warnings++;
    if (c.kind === 'warning' && c.reason === 'weaving') car.weavingWarnings++;
    if (!this.config.enforce && !always) return;
    if (c.kind === 'time_penalty' && c.seconds) car.penaltyS += c.seconds;
    // A ghost runs from when race control decides (a contact is decided seconds after it), never from the moment itself
    if (c.ghostS) car.ghostUntilMs = Math.max(car.ghostUntilMs, Math.max(t, this.nowMs) + c.ghostS * 1000);
    if (c.kind === 'dq') car.dq = true;
    if (c.kind === 'removed') car.removed = true;
    this.call(calls, {
      kind: c.kind,
      reason: c.reason,
      peer: c.peer,
      ...(other && other !== c.peer ? { other } : {}),
      ...(c.seconds ? { seconds: c.seconds } : {}),
      ...(c.ghostS ? { ghostS: c.ghostS, ghostUntilS: this.raceS(car.ghostUntilMs) } : {}),
      atS: this.raceS(t),
    });
  }

  private samplesOf(h: CarHistory, t: number, spanMs = SAMPLE_SPAN_MS, stepMs = SAMPLE_STEP_MS): number[][] {
    const out: number[][] = [];
    let lastT = -Infinity;
    for (const s of h.between(t - spanMs, t + spanMs)) {
      if (s.t - lastT < stepMs) continue;
      lastT = s.t;
      out.push([Math.round(s.t - t), round2(s.x), round2(s.z), round3(s.yaw), round2(s.speedMs), round2(s.brake), round2(s.throttle)]);
    }
    return out;
  }

  /** One second of race time: auto-moderation, and the distances for the safety rating */
  private countSecond(nowMs: number, calls: StewardCall[]): void {
    const live: [string, CarEntry, CarSample][] = [];
    for (const [peer, car] of this.cars) {
      const s = car.history.latest;
      if (!s || car.gone || car.finished || this.isOut(peer) || nowMs - s.t > SILENT_MS) continue;
      live.push([peer, car, s]);
    }
    // Distance, and distance close to another car
    for (const [peer, car, s] of live) {
      if (s.dist === undefined || s.pit) {
        car.lastDist = s.dist ?? car.lastDist;
        continue;
      }
      if (car.lastDist !== null) {
        const d = s.dist - car.lastDist;
        if (d > 0 && d < 150) {
          car.km += d / 1000;
          const reach = Math.max(CLOSE_MIN_M, s.speedMs * CLOSE_S);
          const close = live.some(([other, , o]) => other !== peer && o.dist !== undefined && !o.pit && Math.abs(o.dist - s.dist!) < reach);
          if (close) car.closeKm += d / 1000;
        }
      }
      car.lastDist = s.dist;
    }
    if (this.config.judgeContact && this.second >= MODERATION_START_GRACE_S) this.watchWeaving(live, nowMs, calls);
    if (!this.config.autoModeration || this.second < MODERATION_START_GRACE_S) return;
    for (const [peer, car, s] of live) {
      if (this.exempt.has(peer)) continue;
      const prev = car.history.at(s.t - 1000, 400);
      const onRoad = !s.pit && !s.off;
      // The same test as the player's own warning outside an online race (sim/wrong-way.ts)
      const distDeltaM = prev && s.dist !== undefined && prev.dist !== undefined ? s.dist - prev.dist : undefined;
      const wrongWay = goingWrongWay({ distDeltaM, onRoad, speedMs: s.speedMs }, WRONG_WAY_RULE.minSpeedKph);
      const blockingRoad = onRoad && s.speedMs < BLOCKING_ROAD_RULE.maxSpeedKph / 3.6 && (!prev || prev.speedMs < BLOCKING_ROAD_RULE.maxSpeedKph / 3.6);
      for (const action of car.moderation.update({ wrongWay, blockingRoad })) this.moderate(peer, car, action, s.t, calls);
    }
  }

  /** Weaving: a car changing direction more than once in front of a close car on a straight */
  private watchWeaving(live: readonly [string, CarEntry, CarSample][], nowMs: number, calls: StewardCall[]): void {
    for (const [aheadId, ahead, sa] of live) {
      if (sa.dist === undefined || sa.pit || this.exempt.has(aheadId)) continue;
      for (const [behindId, behind, sb] of live) {
        if (behindId === aheadId || sb.dist === undefined || sb.pit) continue;
        const gap = sa.dist - sb.dist;
        if (gap <= 0 || gap > 30) continue;
        const key = `${aheadId}|${behindId}`;
        if (nowMs - (this.weavedAt.get(key) ?? -Infinity) < WEAVE_COOLDOWN_MS) continue;
        if (!weaving(ahead.history, behind.history, sa.t)) continue;
        this.weavedAt.set(key, nowMs);
        const incidentCalls: IncidentCall[] = [{ peer: aheadId, kind: 'warning', reason: 'weaving' }];
        if ((ahead.weavingWarnings + 1) % 2 === 0) incidentCalls.push({ peer: aheadId, kind: 'time_penalty', reason: 'weaving', seconds: WARNING_PENALTY_S });
        const pts = this.config.enforce ? 1 : 0;
        ahead.points += pts;
        this.incidents.push({
          n: ++this.incidentN,
          kind: 'weaving',
          t: sa.t,
          atS: this.raceS(sa.t),
          a: aheadId,
          b: behindId,
          points: { [aheadId]: pts },
          calls: incidentCalls,
          applied: this.config.enforce,
          samples: { [aheadId]: this.samplesOf(ahead.history, sa.t - 2000, 2500, 100), [behindId]: this.samplesOf(behind.history, sa.t - 2000, 2500, 100) },
        });
        for (const c of incidentCalls) this.apply(c, sa.t, calls, behindId);
      }
    }
  }

  private moderate(peer: string, car: CarEntry, action: ModerationAction, t: number, calls: StewardCall[]): void {
    if (action.kind === 'warning') {
      // A warning is advice: it goes out while race control only logs too, without a countdown to something that won't come
      this.call(calls, {
        kind: 'warning',
        reason: action.reason,
        peer,
        ...(this.config.enforce ? { next: action.next, inS: action.inS } : {}),
        atS: this.raceS(t),
      });
      return;
    }
    const pts = action.kind === 'pits' ? POINTS.pits : POINTS.removed;
    car.points += pts;
    const incident: StewardIncident = {
      n: ++this.incidentN,
      kind: action.reason,
      t,
      atS: this.raceS(t),
      a: peer,
      points: { [peer]: pts },
      calls: [{ peer, kind: action.kind, reason: action.reason }],
      applied: this.config.enforce,
      samples: { [peer]: this.samplesOf(car.history, t, 10_000, 500) },
    };
    this.incidents.push(incident);
    this.apply({ peer, kind: action.kind, reason: action.reason }, t, calls, undefined);
  }

  /** Disqualified or taken out: its car is off everyone's road */
  isOut(peer: string): boolean {
    const car = this.cars.get(peer);
    return car !== undefined && (car.dq || car.removed);
  }

  disqualified(peer: string): boolean {
    return this.cars.get(peer)?.dq === true;
  }

  removed(peer: string): boolean {
    return this.cars.get(peer)?.removed === true;
  }

  /** Time penalties race control gave the car (s) */
  penaltyS(peer: string): number {
    return this.cars.get(peer)?.penaltyS ?? 0;
  }

  /** Race clock (ms) until which the car races as a ghost */
  ghostUntilMs(peer: string): number {
    return this.cars.get(peer)?.ghostUntilMs ?? -Infinity;
  }

  /** The car's race for its safety rating; `trackLimitStrikes` from its own finish report */
  safety(peer: string, trackLimitStrikes = 0): RaceSafety | null {
    const car = this.cars.get(peer);
    if (!car) return null;
    return {
      km: round3(car.km),
      closeKm: round3(car.closeKm),
      points: round2(car.points + Math.max(0, trackLimitStrikes) * POINTS.trackLimitStrike),
    };
  }

  /** The incidents decided since the last call (for the log), oldest first */
  drainIncidents(): StewardIncident[] {
    return this.incidents.splice(0);
  }

  snapshot(): StewardSnapshot {
    const cars: StewardSnapshot['cars'] = {};
    for (const [peer, c] of this.cars) {
      cars[peer] = {
        km: c.km,
        closeKm: c.closeKm,
        points: c.points,
        penaltyS: c.penaltyS,
        collisionPenalties: c.collisionPenalties,
        warnings: c.warnings,
        weavingWarnings: c.weavingWarnings,
        dq: c.dq,
        removed: c.removed,
        finished: c.finished,
        ghostUntilMs: Number.isFinite(c.ghostUntilMs) ? c.ghostUntilMs : -1,
        pits: c.moderation.pitCounts,
      };
    }
    return { incidentN: this.incidentN, callN: this.callN, second: this.second, cars };
  }

  restore(s: StewardSnapshot): void {
    this.incidentN = s.incidentN + RESTORE_NUMBER_GAP;
    this.callN = s.callN + RESTORE_NUMBER_GAP;
    this.second = s.second;
    for (const [peer, c] of Object.entries(s.cars)) {
      const car = this.cars.get(peer);
      if (!car) continue;
      Object.assign(car, {
        km: c.km,
        closeKm: c.closeKm,
        points: c.points,
        penaltyS: c.penaltyS,
        collisionPenalties: c.collisionPenalties,
        warnings: c.warnings,
        weavingWarnings: c.weavingWarnings ?? 0,
        dq: c.dq,
        removed: c.removed,
        finished: c.finished,
        ghostUntilMs: c.ghostUntilMs < 0 ? -Infinity : c.ghostUntilMs,
      });
      car.moderation.restore(c.pits);
    }
  }
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
