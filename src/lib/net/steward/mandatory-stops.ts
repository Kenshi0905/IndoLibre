/**
 * A private room's mandatory pit stops (MpRaceRules `pitStops`), judged by the room's host from what every car's packets
 * say, as drive-throughs and stop-gos are (penalty-serving.ts):
 *
 *  - A stop is a visit to the pit lane with the car standing still for MIN_STOP_S at least, then out of the lane again.
 *  - A visit that served a drive-through or a stop-go is no stop: a car serving a penalty isn't worked on.
 *  - A car put in its pit box (sent back to the pits, back in the race after a reload) has to leave the lane first.
 *  - At the flag, each stop not made is MISSED_STOP_S on the car's time (as an AI race's are). A car out of the race
 *    owes nothing.
 *
 * The host keeps this; nothing of it runs on a server. No three.js and no DOM.
 */
import { STANDSTILL_MS, type ServingCar } from './penalty-serving';

/** The longest standstill in the pit lane that counts as a stop (s): shorter than any tyre change */
export const MIN_STOP_S = 2;
/** Each stop not made by the flag (s) */
export const MISSED_STOP_S = 30;
/** The most stops a room asks for */
export const MAX_PIT_STOPS = 2;

/**
 * Stops a race asks of every car: the room's rule, none on a circuit without a pit lane, and never more than fit in its
 * laps (none in the last two, as an AI race plans them)
 */
export function stopsRequiredFor(rule: number | undefined, laps: number, pitLane: boolean): number {
  if (!pitLane || !rule) return 0;
  return Math.max(0, Math.min(Math.floor(rule), MAX_PIT_STOPS, laps - 2));
}

export type StopEvent =
  /** A stop made: the car's count now */
  | { kind: 'stop'; peer: string; made: number }
  /** At the flag, `missing` stops not made: `seconds` on its time */
  | { kind: 'missed'; peer: string; missing: number; seconds: number };

export class MandatoryStops {
  private readonly made = new Map<string, number>();
  private readonly lastIn = new Map<string, boolean>();
  private readonly standingS = new Map<string, number>();
  private readonly stoodS = new Map<string, number>();
  /** Cars whose visit now served a penalty */
  private readonly penaltyVisit = new Set<string>();
  /** Cars put in their pit box, not out of the lane yet */
  private readonly placed = new Set<string>();
  /** Cars judged at the flag (or out) */
  private readonly done = new Set<string>();

  constructor(readonly required: number) {}

  /** Stops the car has made */
  stopsOf(peer: string): number {
    return this.made.get(peer) ?? 0;
  }

  /** A car was put in its pit box: its standstill there is no stop */
  placeInPit(peer: string): void {
    this.placed.add(peer);
  }

  /** The car's visit to the pit lane now served a drive-through or a stop-go: it is no stop */
  servedPenalty(peer: string): void {
    this.penaltyVisit.add(peer);
  }

  /** One frame of the host's view of every car: the stops made, and at the flag the ones missed */
  tick(cars: readonly ServingCar[], dtS: number): StopEvent[] {
    if (this.required <= 0) return [];
    const events: StopEvent[] = [];
    for (const car of cars) {
      if (this.done.has(car.id)) continue;
      if (car.out) {
        this.done.add(car.id);
        continue;
      }
      if (car.finished) {
        this.done.add(car.id);
        const missing = this.required - this.stopsOf(car.id);
        if (missing > 0) events.push({ kind: 'missed', peer: car.id, missing, seconds: missing * MISSED_STOP_S });
        continue;
      }
      const wasIn = this.lastIn.get(car.id) === true;
      this.lastIn.set(car.id, car.inPit);
      if (this.placed.has(car.id)) {
        if (wasIn && !car.inPit) this.placed.delete(car.id);
        continue;
      }
      if (car.inPit && !wasIn) {
        this.standingS.set(car.id, 0);
        this.stoodS.set(car.id, 0);
        this.penaltyVisit.delete(car.id);
      }
      if (car.inPit) {
        const standing = car.speedMs < STANDSTILL_MS ? (this.standingS.get(car.id) ?? 0) + dtS : 0;
        this.standingS.set(car.id, standing);
        this.stoodS.set(car.id, Math.max(this.stoodS.get(car.id) ?? 0, standing));
      } else if (wasIn) {
        const stood = this.stoodS.get(car.id) ?? 0;
        if (stood >= MIN_STOP_S && !this.penaltyVisit.has(car.id)) {
          const made = this.stopsOf(car.id) + 1;
          this.made.set(car.id, made);
          events.push({ kind: 'stop', peer: car.id, made });
        }
        this.penaltyVisit.delete(car.id);
        this.stoodS.set(car.id, 0);
        this.standingS.set(car.id, 0);
      }
    }
    return events;
  }
}
