/**
 * Drive-throughs and stop-gos a private room's race director gives (race-session.ts `directorCall`), judged by the
 * room's host from what every car's packets say: its laps, its speed, and whether it is in the pit lane.
 *
 *  - A drive-through is served by going through the pit lane: in, then out again. A car already in the pit lane when
 *    it is called has to come round and go in again, as has one put in its pit box (sent back to the pits, or back in
 *    the race after its page was reloaded).
 *  - A stop-go is served by standing still in the pit lane for its seconds (at once, not added up), then leaving it.
 *  - Either is served within DRIVE_THROUGH_LAPS laps of the call, or the car is disqualified.
 *  - One that can't be served any more, because the car took the flag first, turns into time: UNSERVED_DT_S for a
 *    drive-through, UNSERVED_DT_S plus its seconds for a stop-go (as a series adds them after the race).
 *
 * The host keeps this; nothing of it runs on a server. No three.js and no DOM.
 */

/** Laps a car has to serve a drive-through or a stop-go in */
export const DRIVE_THROUGH_LAPS = 3;
/** A drive-through not served by the flag: this many seconds instead */
export const UNSERVED_DT_S = 20;
/** Under this speed a car in the pit lane stands still (m/s) */
export const STANDSTILL_MS = 0.5;

export type ServedKind = 'drive_through' | 'stop_go';

export interface PendingPenalty {
  /** The call's number */
  n: number;
  kind: ServedKind;
  /** A stop-go's standstill (s) */
  seconds: number;
  /** Laps the car had completed at the call: served before it completes `issuedLaps + withinLaps` */
  issuedLaps: number;
  withinLaps: number;
  /** It came into the pit lane since the call (a car in the pit lane at the call has to leave it and come in again) */
  entered: boolean;
  /** Longest standstill in the pit lane since it came in (s) */
  stoodS: number;
  /** Current standstill (s) */
  standingS: number;
}

/** One car as the host sees it this frame */
export interface ServingCar {
  id: string;
  /** Laps completed */
  laps: number;
  speedMs: number;
  inPit: boolean;
  /** Took the chequered flag */
  finished: boolean;
  /** Out of the race (retired, disqualified, gone) */
  out: boolean;
}

export type ServingEvent =
  | { kind: 'served'; peer: string; n: number }
  /** Not served in its laps: the car is disqualified */
  | { kind: 'missed'; peer: string; n: number }
  /** The car finished before it could serve it: `seconds` go on its time */
  | { kind: 'converted'; peer: string; n: number; seconds: number };

export class PenaltyServing {
  private readonly pending = new Map<string, PendingPenalty[]>();
  private readonly lastIn = new Map<string, boolean>();
  /** Cars put in their pit box: no visit counts until they have left the pit lane */
  private readonly placed = new Set<string>();

  /** A car was put in its pit box: it has to leave the pit lane and come in again to serve anything */
  placeInPit(peer: string): void {
    this.placed.add(peer);
    for (const p of this.pending.get(peer) ?? []) {
      p.entered = false;
      p.stoodS = 0;
      p.standingS = 0;
    }
  }

  /** A car's penalties still to serve */
  of(peer: string): readonly PendingPenalty[] {
    return this.pending.get(peer) ?? [];
  }

  /** Every car's, for a race director's screen */
  all(): Map<string, readonly PendingPenalty[]> {
    return new Map(this.pending);
  }

  issue(peer: string, n: number, kind: ServedKind, seconds: number, lapsDone: number, withinLaps = DRIVE_THROUGH_LAPS): PendingPenalty {
    const p: PendingPenalty = { n, kind, seconds: kind === 'stop_go' ? seconds : 0, issuedLaps: lapsDone, withinLaps, entered: false, stoodS: 0, standingS: 0 };
    const list = this.pending.get(peer) ?? [];
    list.push(p);
    this.pending.set(peer, list);
    return p;
  }

  /** Takes back call `n` of a car, or all of them; the numbers taken back */
  clear(peer: string, n?: number): number[] {
    const list = this.pending.get(peer);
    if (!list) return [];
    const gone = n === undefined ? list : list.filter((p) => p.n === n);
    const left = n === undefined ? [] : list.filter((p) => p.n !== n);
    if (left.length > 0) this.pending.set(peer, left);
    else this.pending.delete(peer);
    return gone.map((p) => p.n);
  }

  /** One frame of the host's view of every car; what was served, missed or turned into time */
  tick(cars: readonly ServingCar[], dtS: number): ServingEvent[] {
    const events: ServingEvent[] = [];
    for (const car of cars) {
      const wasIn = this.lastIn.get(car.id) === true;
      this.lastIn.set(car.id, car.inPit);
      if (this.placed.has(car.id)) {
        // Out of the pit lane it was put in: from the next frame a visit counts
        if (wasIn && !car.inPit) this.placed.delete(car.id);
        // (its laps still run out meanwhile, below)
        const list = this.pending.get(car.id);
        if (list && list.length > 0 && !car.out && !car.finished && car.laps >= list[0].issuedLaps + list[0].withinLaps && !car.inPit) {
          events.push({ kind: 'missed', peer: car.id, n: list[0].n });
          this.pending.delete(car.id);
        }
        continue;
      }
      const list = this.pending.get(car.id);
      if (!list || list.length === 0) continue;
      if (car.out) {
        this.pending.delete(car.id);
        continue;
      }
      // The first one in the list is the one being served: one pit lane visit serves one penalty
      const p = list[0];
      if (car.finished) {
        for (const q of list) events.push({ kind: 'converted', peer: car.id, n: q.n, seconds: UNSERVED_DT_S + q.seconds });
        this.pending.delete(car.id);
        continue;
      }
      if (car.inPit && !wasIn) {
        p.entered = true;
        p.stoodS = 0;
        p.standingS = 0;
      }
      if (car.inPit && p.entered) {
        if (car.speedMs < STANDSTILL_MS) {
          p.standingS += dtS;
          p.stoodS = Math.max(p.stoodS, p.standingS);
        } else p.standingS = 0;
      }
      if (!car.inPit && wasIn && p.entered) {
        const done = p.kind === 'drive_through' || p.stoodS >= p.seconds - 0.05;
        if (done) {
          list.shift();
          events.push({ kind: 'served', peer: car.id, n: p.n });
        } else {
          // Out again without its stop: it has to come in again
          p.entered = false;
          p.stoodS = 0;
        }
      }
      // Out of laps: disqualified (the rest go with it)
      if (list.length > 0 && car.laps >= list[0].issuedLaps + list[0].withinLaps && !car.inPit) {
        events.push({ kind: 'missed', peer: car.id, n: list[0].n });
        this.pending.delete(car.id);
        continue;
      }
      if (list.length === 0) this.pending.delete(car.id);
    }
    return events;
  }
}
