import type { RaceStandingEntry } from "@/types/f1";

/**
 * The GT-Like overtake card: when the player gains a place on track by passing a car, a card names the car passed for
 * a few seconds, several passes in turn. Pure, so scripts/verify/verify-gt-like-hud.ts checks it headlessly.
 *
 * A pass is a car that was ahead of the player in the order and now is behind, on the road beside the player, while
 * both are racing. Nothing else that moves the order is one: a car ahead going into the pits (or already there), a car
 * retiring, the player's own stop, the start's order settling under the lights or a rolling start's formation. A
 * backmarker the player laps is never ahead in the order, so lapping one shows nothing; only a pass that gains a place
 * does.
 */

/** A car passed: what the card shows of it */
export interface OvertakeEvent {
  /** A new one for each pass */
  id: number;
  code: string;
  name?: string;
  color: string;
  /** The car it drives (`RaceStandingEntry.vehicle`), for its picture and its name */
  vehicle?: string;
}

/** How near on the lap (m) the car passed must be: a pass happens beside the player, an order change far away is not one */
export const PASS_NEAR_M = 150;
/** How long each card stays (ms) */
export const OVERTAKE_CARD_MS = 4000;
/** Cards waiting at most: past it the oldest waiting is dropped, so a busy first lap never runs on for a minute */
export const OVERTAKE_QUEUE_MAX = 3;

export interface OvertakeInput {
  /** The run (`CarTelemetry.runId`): a new one starts over */
  run: number;
  /** Racing for real: the race under way (not the lights, not a rolling start's formation, not finished) */
  racing: boolean;
  /** The running order, leader first */
  standings: readonly RaceStandingEntry[];
  /** The lap's length (m), to tell how near two cars are on it */
  lapLengthM: number;
}

const NO_EVENTS: readonly OvertakeEvent[] = Object.freeze([]) as readonly OvertakeEvent[];

/** Distance between two lap positions (m), the short way round */
function lapGapM(a: number, b: number, L: number): number {
  const d = Math.abs(a - b) % L;
  return Math.min(d, L - d);
}

export class OvertakeDetector {
  private run: number | null = null;
  /** The cars ahead of the player last frame, and whether each was in the pits then (reused arrays: no frame allocates) */
  private aheadCodes: string[] = [];
  private aheadInPit: boolean[] = [];
  private nextId = 1;

  /** One frame of the race: the cars passed since the last frame (usually none: a shared empty list) */
  update(input: OvertakeInput): readonly OvertakeEvent[] {
    const { standings } = input;
    const me = standings.findIndex((e) => e.isPlayer);
    const fresh = input.run !== this.run;
    this.run = input.run;
    let events: OvertakeEvent[] | null = null;
    const player = me >= 0 ? standings[me] : null;
    // Only a frame that follows a racing frame of the same run, with the player out on the track, can see a pass
    const watching = !fresh && input.racing && player !== null && !player.inPit && !player.finished && !player.retired && this.aheadCodes.length > 0;
    if (watching && player) {
      const L = input.lapLengthM > 0 ? input.lapLengthM : Infinity;
      for (let k = 0; k < this.aheadCodes.length; k++) {
        const code = this.aheadCodes[k];
        const at = standings.findIndex((e) => e.driverCode === code);
        if (at <= me) continue;
        const car = standings[at];
        if (this.aheadInPit[k] || car.inPit || car.retired || car.finished || car.dq) continue;
        // On the road beside the player; a car without a lap position is judged by its gap instead
        const near =
          car.trackS !== undefined && player.trackS !== undefined && Number.isFinite(L)
            ? lapGapM(car.trackS, player.trackS, L) <= PASS_NEAR_M
            : Math.abs(car.gapToLeaderS - player.gapToLeaderS) <= 2;
        if (!near) continue;
        (events ??= []).push({ id: this.nextId++, code: car.driverCode, name: car.name, color: car.teamColorHex, vehicle: car.vehicle });
      }
    }
    // The cars ahead now, for the next frame
    const ahead = input.racing && me > 0 ? me : 0;
    this.aheadCodes.length = ahead;
    this.aheadInPit.length = ahead;
    for (let i = 0; i < ahead; i++) {
      this.aheadCodes[i] = standings[i].driverCode;
      this.aheadInPit[i] = Boolean(standings[i].inPit);
    }
    // In passing order: the car passed first (the one that was further ahead last) shows last
    return events ? events.reverse() : NO_EVENTS;
  }
}

/** The cards in turn: each for `OVERTAKE_CARD_MS`, the next as it goes */
export class OvertakeQueue {
  private queue: OvertakeEvent[] = [];
  private shownAtMs = 0;

  push(events: readonly OvertakeEvent[], nowMs: number): void {
    for (const e of events) {
      if (this.queue.length === 0) this.shownAtMs = nowMs;
      this.queue.push(e);
      // The card up stays; the oldest waiting goes
      if (this.queue.length > OVERTAKE_QUEUE_MAX + 1) this.queue.splice(1, 1);
    }
  }

  /** The card up now, if any */
  current(nowMs: number): OvertakeEvent | null {
    while (this.queue.length > 0 && nowMs - this.shownAtMs >= OVERTAKE_CARD_MS) {
      this.queue.shift();
      this.shownAtMs += OVERTAKE_CARD_MS;
      // A long gap between frames (a pause) starts the next card from now, not part-way through
      if (nowMs - this.shownAtMs >= OVERTAKE_CARD_MS) this.shownAtMs = nowMs;
    }
    return this.queue[0] ?? null;
  }

  /** When the card up goes (ms on the same clock), for a timer; null with none */
  nextChangeAt(): number | null {
    return this.queue.length > 0 ? this.shownAtMs + OVERTAKE_CARD_MS : null;
  }

  /** Waiting behind the card up */
  get waiting(): number {
    return Math.max(0, this.queue.length - 1);
  }

  clear(): void {
    this.queue.length = 0;
  }
}
