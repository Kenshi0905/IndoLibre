/**
 * A private room's AI drivers in its qualifying (room-ai.ts): they never drive in it (its laps go to the lap boards, and
 * an AI car would give a tow), so their times are made on the host as an AI race's qualifying makes them: a reference
 * lap of the host's car (reference-lap.ts: the circuit's AI line check where it has one, else a lone autopilot lap
 * driven a slice of page time per frame), and each driver's lap at its pace for the session (`aiQualifyingMs`).
 * Without a reference lap the AI drivers have no time and line up at the back.
 */
import type { CarId } from '@/lib/cars/car-registry';
import type { RoomAiDriver } from '@/lib/net/wire';
import { aiDriverPace } from './ai-opponents';
import { aiDriversFor } from './ai-drivers';
import { gaussian, hashString, seededRng } from './ai-tuning';
import { aiQualifyingMs } from './qualifying';
import { ReferenceLap } from './reference-lap';
import { roomAiSkillOf } from './room-ai-roster';
import type { SimulatorCar } from './simulator-car';

/** Page time per frame for the reference lap (ms), as an AI race's qualifying gives its own */
export const ROOM_AI_QUALI_BUDGET_MS = 1.5;
/** A lap's luck on a driver's pace (σ, share), as the AI field's qualifying draws it */
const QUALI_LUCK = 0.012;

export interface RoomAiQualifyingContext {
  mp: {
    readonly isHost: boolean;
    readonly activeQualifying: { id: string } | null;
    readonly lobby: { settings: { aiSkill?: number }; ai?: RoomAiDriver[] } | null;
    setRoomAiQualifying(sessionId: string, times: ReadonlyMap<string, number>): void;
  };
  carId: CarId;
  car: SimulatorCar;
  trackId: string;
  /** The AI cars' pace in the weather now (track-environment.ts `weatherPaceScale`): in the rain they lap slower */
  weatherPaceScale: () => number;
}

/** The AI drivers' qualifying times (ms, by id) from a reference lap of `refLapMs` (its level `refBase`) */
export function roomAiQualifyingTimes(
  roster: readonly RoomAiDriver[],
  refLapMs: number,
  refBase: number,
  pace: (defPace: number) => number,
  seed: string,
): Map<string, number> {
  const rng = seededRng(hashString(seed));
  const drivers = aiDriversFor(roster.length);
  const out = new Map<string, number>();
  roster.forEach((a, i) => out.set(a.id, aiQualifyingMs(refLapMs, refBase, pace(drivers[i]?.pace ?? 0.95) * (1 + gaussian(rng) * QUALI_LUCK))));
  return out;
}

/** The host's AI qualifying from session to session: made at a session's start, its times sent once its lap is in */
export class RoomAiQualifying {
  private session: { id: string; ref: ReferenceLap; done: boolean } | null = null;

  /** Each frame: drives the reference lap on, and gives the AI drivers their times once it is in */
  frame(ctx: RoomAiQualifyingContext, budgetMs = ROOM_AI_QUALI_BUDGET_MS): void {
    const q = ctx.mp.activeQualifying;
    const roster = ctx.mp.lobby?.ai ?? [];
    if (!ctx.mp.isHost || !q || roster.length === 0) {
      this.session = null;
      return;
    }
    if (this.session?.id !== q.id) this.session = { id: q.id, ref: new ReferenceLap(ctx.carId), done: false };
    const s = this.session;
    if (s.done) return;
    if (!s.ref.done) s.ref.step(budgetMs);
    if (!s.ref.done) return;
    s.done = true;
    if (s.ref.lapMs === null) return;
    const skill = roomAiSkillOf(ctx.mp.lobby?.settings ?? {});
    const refLapMs = Math.round(s.ref.lapMs / Math.max(0.5, ctx.weatherPaceScale()));
    const times = roomAiQualifyingTimes(roster, refLapMs, s.ref.base, (defPace) => aiDriverPace(ctx.car, ctx.trackId, defPace, skill), q.id);
    ctx.mp.setRoomAiQualifying(q.id, times);
  }
}
