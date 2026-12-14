/**
 * Auto-moderation: a car driving the wrong way, or parked on the road, is warned at half the allowed time, sent back
 * to the pit lane at the full time, and taken out of the race the time after its last trip to the pits.
 *
 * Translated to TypeScript and changed from AssettoServer's AutoModerationPlugin (EntryCarAutoModeration.cs and
 * AutoModerationConfiguration.cs), https://github.com/compujuckel/AssettoServer
 * Copyright (c) compujuckel and the AssettoServer contributors, licensed under the GNU Affero General Public License
 * v3.0, as LibreCorsa is.
 *
 * Changed from the original:
 *  - the conditions are judged from the car's own states in a race (race-steward.ts): the wrong way is the race
 *    distance running backwards above the minimum speed (the original: velocity against the AI spline's direction),
 *    and "on the road" is neither in the pit lane nor with every wheel off the track (the original: within the AI
 *    lane's radius);
 *  - the AFK, high ping and lights rules are left out: an idle or lagging car is already passed through by everyone
 *    (mp-contact.ts, contact-guard.ts), and a car's lights are not on the wire;
 *  - a trip to the pits starts the count again, so a car that has not reached the pit lane yet (an old client, a slow
 *    one) is not sent there a second time the next second;
 *  - the calls are race control calls (wire.ts `steward`), not chat; whether the pits and the removal are applied is
 *    race control's to say (it only warns while it logs, race-steward.ts).
 *
 * No three.js and no DOM: the race server imports this file.
 */
import type { StewardReason } from '../wire';

export interface ModerationRule {
  /** Seconds the condition may last before the car is sent to the pits (the warning comes at half of it) */
  durationS: number;
  /** Trips to the pits before the next one is a removal */
  pitsBeforeKick: number;
}

/** AssettoServer's defaults: 20 s above 20 km/h the wrong way, 30 s under 5 km/h on the road, two trips to the pits */
export const WRONG_WAY_RULE: ModerationRule & { minSpeedKph: number } = { durationS: 20, minSpeedKph: 20, pitsBeforeKick: 2 };
export const BLOCKING_ROAD_RULE: ModerationRule & { maxSpeedKph: number } = { durationS: 30, maxSpeedKph: 5, pitsBeforeKick: 2 };

export type ModerationReason = Extract<StewardReason, 'wrong_way' | 'blocking'>;

export type ModerationAction =
  | { kind: 'warning'; reason: ModerationReason; next: 'pits' | 'removed'; inS: number }
  | { kind: 'pits'; reason: ModerationReason }
  | { kind: 'removed'; reason: ModerationReason };

/** What one second of driving was */
export interface ModerationSecond {
  wrongWay: boolean;
  blockingRoad: boolean;
}

class Counter {
  seconds = 0;
  warned = false;
  pitCount = 0;

  constructor(
    private readonly rule: ModerationRule,
    private readonly reason: ModerationReason,
  ) {}

  update(active: boolean, out: ModerationAction[]): void {
    if (!active) {
      this.seconds = 0;
      this.warned = false;
      return;
    }
    this.seconds++;
    if (this.seconds > this.rule.durationS) {
      if (this.pitCount < this.rule.pitsBeforeKick) {
        out.push({ kind: 'pits', reason: this.reason });
        this.pitCount++;
        this.seconds = 0;
        this.warned = false;
      } else {
        out.push({ kind: 'removed', reason: this.reason });
      }
    } else if (!this.warned && this.seconds > this.rule.durationS / 2) {
      this.warned = true;
      out.push({
        kind: 'warning',
        reason: this.reason,
        next: this.pitCount < this.rule.pitsBeforeKick ? 'pits' : 'removed',
        inS: this.rule.durationS - this.seconds + 1,
      });
    }
  }

  get flagged(): boolean {
    return this.seconds > 0;
  }
}

/** One car's auto-moderation, updated once a second of race time */
export class CarModeration {
  private readonly wrongWay = new Counter(WRONG_WAY_RULE, 'wrong_way');
  private readonly blockingRoad = new Counter(BLOCKING_ROAD_RULE, 'blocking');
  /** Taken out of the race: nothing more is called */
  private done = false;

  update(second: ModerationSecond): ModerationAction[] {
    if (this.done) return [];
    const out: ModerationAction[] = [];
    this.wrongWay.update(second.wrongWay, out);
    this.blockingRoad.update(second.blockingRoad, out);
    if (out.some((a) => a.kind === 'removed')) this.done = true;
    return out;
  }

  /** Trips to the pits so far, per reason (kept with race control's other calls) */
  get pitCounts(): { wrongWay: number; blockingRoad: number } {
    return { wrongWay: this.wrongWay.pitCount, blockingRoad: this.blockingRoad.pitCount };
  }

  restore(counts: { wrongWay: number; blockingRoad: number }): void {
    this.wrongWay.pitCount = counts.wrongWay;
    this.blockingRoad.pitCount = counts.blockingRoad;
  }
}
