/**
 * Race control for an AI race: contacts are investigated and judged, yellow flags are shown where a car is stopped
 * or spinning, and the messages the HUD shows are kept here.
 *
 * A contact is judged on the facts the field reports at the moment of contact (`FieldIncident` 'contact'):
 *  - from behind: the cars roughly in line and the car behind still a good part of a car back: the car behind
 *  - side by side: the car that moved across into the other: the gap between the two closing, and that car's
 *    lateral speed toward the other well above the other's toward it. Speeds are from before the contact's push
 *  - anything else is a racing incident
 * and then on what it did over the next few seconds: a fault that spun, damaged or retired the other car is
 * "causing a collision" (a time penalty, longer when the other car is out); a fault with no consequence is a
 * warning, on the feed when the player was in it (the player's own, or the AI driver's named when it hit the player). An
 * AI driver found at fault races with more caution for a while.
 */
import type { DamageReport } from './car-damage';
import type { FieldIncident } from './ai-opponents';
import { PenaltyLedger, type PenaltyReason } from './penalty-ledger';
import type { YellowLevel } from './yellow-passes';

export type RaceControlMessageKind = 'yellow' | 'green' | 'investigation' | 'penalty' | 'warning' | 'nfa' | 'retired' | 'info';

export interface RaceControlMessage {
  id: number;
  kind: RaceControlMessageKind;
  text: string;
  detail?: string;
  /** Race time it was issued (s) */
  atS: number;
  /** About the player's car */
  player: boolean;
}

type ContactIncident = Extract<FieldIncident, { kind: 'contact' }>;

/**
 * Lateral closing speed (m/s) under which a side-by-side touch is nobody's move across: two cars racing wheel to wheel
 * wobble a few tenths either way, and so do their lines through a corner. Each car's own share of the closing must
 * clear it too, and be at least twice the other car's
 */
const MOVE_ACROSS_MS = 0.7;

/**
 * Which car of a contact is at fault (`a` is the car behind), and why. The speeds are the ones from before the
 * contact's push (the field's first touch, the online steward's states 150 ms before it)
 */
export function judgeContact(c: ContactIncident, carLengthM = 5, carWidthM = 1.95): { atFault: 'a' | 'b' | null; reason: string } {
  const latGap = c.bLatM - c.aLatM;
  // Each car's speed toward the other (m/s): + = closing the lateral gap
  const dir = Math.sign(latGap) || 1;
  const aToward = c.aLatSpeedMs * dir;
  const bToward = -c.bLatSpeedMs * dir;
  // From behind: in line (less than ~2/3 of a car's width apart) and the car behind not yet alongside
  if (Math.abs(latGap) < 0.65 * carWidthM && c.dsM > 0.55 * carLengthM) {
    return { atFault: 'a', reason: 'Hit the car ahead' };
  }
  // Alongside: the gap between the two must be closing, and one car doing the closing. Two cars running wide or
  // turning in together move across the road side by side with the gap between them unchanged: no one moved into
  // anyone, however fast both cross the road
  const closing = aToward + bToward;
  if (closing > MOVE_ACROSS_MS) {
    if (aToward > MOVE_ACROSS_MS && aToward > 2 * Math.max(0, bToward)) return { atFault: 'a', reason: 'Moved into a car alongside' };
    if (bToward > MOVE_ACROSS_MS && bToward > 2 * Math.max(0, aToward)) return { atFault: 'b', reason: 'Moved into a car alongside' };
  }
  return { atFault: null, reason: 'Racing incident' };
}

/** An open investigation: what the contact did to the car that was hit */
interface Investigation {
  at: string;
  victim: string | null;
  atIsPlayer: boolean;
  victimIsPlayer: boolean;
  carA: string;
  carB: string;
  playerInvolved: boolean;
  reason: string;
  openedS: number;
  impactMs: number;
  victimSpun: boolean;
  victimDamage: number;
  victimRetired: boolean;
  /** The player's lap when the contact happened */
  playerLap: number;
}

/** A call race control made on the player's driving: its reason, and the player's lap it happened on */
export interface PlayerCall {
  lap: number;
  reason: PenaltyReason | 'contact_warning';
}

/** How long after a contact its consequences are looked at (s) */
const INVESTIGATION_S = 3;
/** A pair's contacts within this long are one incident (s) */
const PAIR_DEDUPE_S = 4;
/** Contacts under this closing speed are touches race control lets go (m/s) */
const MIN_IMPACT_MS = 1.5;
export const COLLISION_PENALTY_S = 5;
export const COLLISION_RETIRED_PENALTY_S = 10;
/** An AI driver at fault races with more caution for this long (s) */
export const AT_FAULT_COOLDOWN_S = 20;
/** Messages stay on the feed this long (s) */
const MESSAGE_LIFE_S = 6;
/** Yellow flag onset debounce during frame-by-frame ticking (s): suppresses 1-frame flickers at rolling-start green */
const YELLOW_ON_DEBOUNCE_S = 0.35;
/**
 * The yellow must stay down this long before "Track clear" is called (s), as online (mp-flags.ts): a zone's edge, or
 * the gap between two incidents, flickers the level, and each drop used to flash a green banner
 */
export const YELLOW_HOLD_S = 1;
/** A yellow that stood for less than this (s) ends without a "Track clear": the player only drove through its zone */
export const TRACK_CLEAR_MIN_YELLOW_S = 2;

export class RaceIncidents {
  public readonly messages: RaceControlMessage[] = [];
  /** Every penalty handed out, per car code; the time penalties are served at the flag */
  public readonly ledger = new PenaltyLedger();
  /** Race time until which each AI driver races with extra caution after an at-fault contact */
  public readonly cautionUntilS = new Map<string, number>();
  /** Collisions the player caused (penalised) and warnings for contact */
  public playerCollisions = 0;
  public playerContactWarnings = 0;
  /**
   * Every call on the player in the race, by lap (the career's clean laps and incidents, career/round-tally.ts): the
   * penalties in the ledger under the player's code, and the warnings for contact. Read only; nothing is judged on it
   */
  public readonly playerCalls: PlayerCall[] = [];
  /** The player's lap now (the field sets it each frame): the lap a call is put on */
  public playerLap = 1;
  private readonly open: Investigation[] = [];
  private readonly pairAt = new Map<string, number>();
  private nextId = 1;
  private yellowShown: YellowLevel = 0;
  private yellowPendingS = 0;
  /** Race time the yellow on show was called (s) */
  private yellowSinceS = 0;
  /** Race time the level fell to 0 with a yellow on show (s): "Track clear" waits from here; null while it is up */
  private yellowDownS: number | null = null;
  private lastUpdateS = -Infinity;

  constructor(
    private readonly playerCode = 'YOU',
    /** The code a message shows for a car's code (the race's own codes: the player's driver, a renamed AI driver) */
    private readonly labelOf: (code: string) => string = (code) => code
  ) {}

  public reset(): void {
    this.messages.length = 0;
    this.ledger.clear();
    this.cautionUntilS.clear();
    this.playerCollisions = 0;
    this.playerContactWarnings = 0;
    this.playerCalls.length = 0;
    this.playerLap = 1;
    this.open.length = 0;
    this.pairAt.clear();
    this.yellowShown = 0;
    this.yellowPendingS = 0;
    this.yellowSinceS = 0;
    this.yellowDownS = null;
    this.lastUpdateS = -Infinity;
  }

  /** Time penalties of a car (s) */
  public penaltyOf(code: string): number {
    return this.ledger.secondsOf(code);
  }

  /** A time penalty from a call made outside the contact judging (a pass under yellow), with its message */
  public penalise(atS: number, code: string, seconds: number, reason: PenaltyReason, detail: string, player: boolean): void {
    this.ledger.add(code, { kind: 'time_penalty', reason, seconds, atS, label: detail });
    if (code === this.playerCode) this.playerCalls.push({ lap: this.playerLap, reason });
    this.post(atS, 'penalty', player ? `${seconds} s time penalty` : `${this.labelOf(code)} · ${seconds} s penalty`, detail, player);
  }

  /** Extra overtaking caution (0..1) of an AI driver now */
  public cautionOf(code: string, raceTimeS: number): number {
    const until = this.cautionUntilS.get(code);
    return until !== undefined && raceTimeS < until ? 0.35 : 0;
  }

  /** The messages still on the feed, newest first */
  public live(raceTimeS: number): RaceControlMessage[] {
    return this.messages.filter((m) => raceTimeS - m.atS < MESSAGE_LIFE_S).reverse();
  }

  /**
   * One frame: the field's incidents, and whether the player is approaching a yellow flag (a car stopped or
   * spinning on the road ahead, within the yellow zone)
   */
  public update(raceTimeS: number, incidents: readonly FieldIncident[], playerYellow: YellowLevel | boolean): void {
    const level: YellowLevel = playerYellow === true ? 1 : playerYellow === false ? 0 : playerYellow;
    for (const inc of incidents) {
      switch (inc.kind) {
        case 'contact':
          this.onContact(inc, raceTimeS);
          break;
        case 'damage':
          this.onDamage(inc.code, inc.report);
          break;
        case 'spin':
          for (const o of this.open) if (o.victim === inc.code) o.victimSpun = true;
          break;
        case 'retired':
          for (const o of this.open) if (o.victim === inc.code) o.victimRetired = true;
          this.post(raceTimeS, 'retired', inc.isPlayer ? 'You are out of the race' : `${this.labelOf(inc.code)} is out of the race`, inc.isPlayer ? 'Damage' : undefined, inc.isPlayer);
          break;
      }
    }
    // Close the investigations whose window has passed
    for (let i = this.open.length - 1; i >= 0; i--) {
      const o = this.open[i];
      if (raceTimeS - o.openedS < INVESTIGATION_S && !o.victimRetired) continue;
      this.open.splice(i, 1);
      this.decide(o, raceTimeS);
    }
    const dt = this.lastUpdateS > -Infinity ? raceTimeS - this.lastUpdateS : Infinity;
    this.lastUpdateS = raceTimeS;
    const ticking = dt > 0 && dt < 0.25;
    if (level > this.yellowShown) {
      if (this.yellowShown === 0 && ticking) {
        this.yellowPendingS += dt;
        if (this.yellowPendingS < YELLOW_ON_DEBOUNCE_S) return;
      }
      this.yellowPendingS = 0;
      if (level === 2) this.post(raceTimeS, 'yellow', 'Double yellow', 'Car stopped ahead · slow down, no overtaking', true);
      else this.post(raceTimeS, 'yellow', 'Yellow flag', 'Incident ahead · no overtaking', true);
      // A yellow stepping up to a double is the same caution: its time on show runs on
      if (this.yellowShown === 0) this.yellowSinceS = raceTimeS;
      this.yellowDownS = null;
      this.yellowShown = level;
    } else if (level === 0) {
      this.yellowPendingS = 0;
      if (this.yellowShown === 0) return;
      // The race time gone back (a rewind): the hold starts over from here
      if (this.yellowDownS === null || raceTimeS < this.yellowDownS) this.yellowDownS = raceTimeS;
      // Still called as on show through the hold, so the level coming back within it calls nothing again
      if (raceTimeS - this.yellowDownS < YELLOW_HOLD_S) return;
      if (this.yellowDownS - this.yellowSinceS >= TRACK_CLEAR_MIN_YELLOW_S) this.post(raceTimeS, 'green', 'Track clear', undefined, true);
      this.yellowShown = 0;
      this.yellowDownS = null;
    } else {
      this.yellowPendingS = 0;
      this.yellowDownS = null;
      this.yellowShown = level;
    }
  }

  private onContact(c: ContactIncident, raceTimeS: number): void {
    if (c.impactMs < MIN_IMPACT_MS) return;
    const key = c.a < c.b ? `${c.a}|${c.b}` : `${c.b}|${c.a}`;
    const last = this.pairAt.get(key);
    this.pairAt.set(key, raceTimeS);
    if (last !== undefined && raceTimeS - last < PAIR_DEDUPE_S) {
      const o = this.open.find((x) => (x.carA === c.a && x.carB === c.b) || (x.carA === c.b && x.carB === c.a));
      if (o) o.impactMs = Math.max(o.impactMs, c.impactMs);
      return;
    }
    const verdict = judgeContact(c);
    const at = verdict.atFault === 'a' ? c.a : verdict.atFault === 'b' ? c.b : '';
    const victim = verdict.atFault === 'a' ? c.b : verdict.atFault === 'b' ? c.a : null;
    const playerInvolved = c.aIsPlayer || c.bIsPlayer;
    this.open.push({
      at,
      victim,
      atIsPlayer: at === this.playerCode,
      victimIsPlayer: victim === this.playerCode,
      carA: c.a,
      carB: c.b,
      playerInvolved,
      reason: verdict.reason,
      openedS: raceTimeS,
      impactMs: c.impactMs,
      victimSpun: false,
      victimDamage: 0,
      victimRetired: false,
      playerLap: this.playerLap,
    });
    if (playerInvolved && c.impactMs > 3) {
      const other = c.aIsPlayer ? c.b : c.a;
      this.post(raceTimeS, 'investigation', `Contact with ${this.labelOf(other)}`, 'Under investigation', true);
    }
  }

  private onDamage(code: string, report: DamageReport): void {
    for (const o of this.open) if (o.victim === code) o.victimDamage = Math.max(o.victimDamage, report.severity);
  }

  private decide(o: Investigation, raceTimeS: number): void {
    const consequence = o.victimSpun || o.victimRetired || o.victimDamage >= 0.15;
    if (o.at && consequence) {
      const penalty = o.victimRetired ? COLLISION_RETIRED_PENALTY_S : COLLISION_PENALTY_S;
      this.ledger.add(o.at, { kind: 'time_penalty', reason: 'collision', seconds: penalty, atS: raceTimeS, label: 'Causing a collision' });
      if (o.atIsPlayer) {
        this.playerCollisions++;
        this.playerCalls.push({ lap: o.playerLap, reason: 'collision' });
      } else this.cautionUntilS.set(o.at, raceTimeS + AT_FAULT_COOLDOWN_S);
      this.post(
        raceTimeS,
        'penalty',
        o.atIsPlayer ? `${penalty} s time penalty` : `${this.labelOf(o.at)} · ${penalty} s penalty`,
        `Causing a collision${o.victim ? ` with ${this.labelOf(o.victim)}` : ''}`,
        o.atIsPlayer || o.victimIsPlayer
      );
      return;
    }
    if (o.at) {
      if (!o.atIsPlayer) this.cautionUntilS.set(o.at, raceTimeS + AT_FAULT_COOLDOWN_S / 2);
      if (o.atIsPlayer && o.impactMs > 3) {
        this.playerContactWarnings++;
        this.playerCalls.push({ lap: o.playerLap, reason: 'contact_warning' });
        this.post(raceTimeS, 'warning', 'Warning', `Contact with ${this.labelOf(o.victim ?? '')} · ${o.reason.toLowerCase()}`, true);
      } else if (o.victimIsPlayer && o.impactMs > 3) {
        // An AI driver's fault against the player is named on the player's feed (contacts between AI cars are not)
        this.post(raceTimeS, 'warning', `${this.labelOf(o.at)} · Warning`, `Contact with ${this.labelOf(o.victim ?? '')} · ${o.reason.toLowerCase()}`, true);
      }
      return;
    }
    if (o.playerInvolved && (consequence || o.impactMs > 3)) this.post(raceTimeS, 'nfa', 'Racing incident', 'No further action', true);
  }

  /** A call race control makes outside its own judging (the player's track-limits disqualification) */
  public announce(atS: number, kind: RaceControlMessageKind, text: string, detail?: string, player = true): void {
    this.post(atS, kind, text, detail, player);
  }

  private post(atS: number, kind: RaceControlMessageKind, text: string, detail: string | undefined, player: boolean): void {
    this.messages.push({ id: this.nextId++, kind, text, detail, atS, player });
    if (this.messages.length > 40) this.messages.splice(0, this.messages.length - 40);
  }
}
