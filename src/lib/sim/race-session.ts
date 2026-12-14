/**
 * Race timing shared by the AI field and multiplayer races: distance-bucket gaps, lap times, the chequered flag and
 * the final classification. A multiplayer race also runs its start procedure here, on the host's clock, so every
 * client shows the same lights and has the same lights-out instant.
 */
import type { DnfReason, RaceControlFeedMessage, RaceResultEntry, RaceSplits, RaceStandingEntry, RaceStatus, TireCompound } from "@/types/f1";
import { text as tx } from "@/lib/text";
import type { InterpolatedPeerState, PeerRaceProgress, RaceStartInfo } from "@/lib/sim/multiplayer-sync";
import { dedupeDriverCodes, isRoomAiId, normalizeDriverCode } from "@/lib/net/wire";
import { ROLLING_SLOT_SPACING_M, type SimulatorCar } from "@/lib/sim/simulator-car";
import { rollingFormationStep, rollingStartLimitMs } from "@/lib/sim/race-start";
import { carAheadOnRoad, earnedAtDetection } from "@/lib/sim/overtaking-rules";
import { CarDamage } from "@/lib/sim/car-damage";
import { damageStatusOf, PLAYER_HALF_LENGTH_M, PLAYER_HALF_WIDTH_M } from "@/lib/sim/player-damage";
import { ClearHold, ContactGuard } from "@/lib/sim/contact-guard";
import { ghostsOpeningLap, inOpeningLapGhost, OPENING_LAP_GHOST_MAX_M, openingLapGhostCountdown } from "@/lib/sim/mp-contact";
import { OnlineBlueFlags, type BlueFlagRival } from "@/lib/sim/mp-blue-flags";
import { LappedGhosts } from "@/lib/sim/lapped-ghost";
import { classifiedTimeS, raceOrder, type RacerProgress } from "@/lib/sim/race-order";
import {
  addFinish,
  chequerBook,
  finishProblem,
  newResultBook,
  retireCar,
  resultDue,
  resultMessage,
  setStewardTally,
  type FinishMessage,
  type ResultBook,
  type ResultMessage,
} from "@/lib/net/official-result";
import { StewardClient } from "@/lib/net/steward/steward-client";
import { RaceSteward } from "@/lib/net/steward/race-steward";
import type { StatePacketLike } from "@/lib/net/steward/car-history";
import type { DirectorAction, FlagPenaltyWhy, RaceFlagKind, RaceFlagRequest, RaceFlagState, RejoinRecord, StewardCall } from "@/lib/net/wire";
import { PenaltyServing, DRIVE_THROUGH_LAPS, type ServingCar } from "@/lib/net/steward/penalty-serving";
import { MandatoryStops, stopsRequiredFor } from "@/lib/net/steward/mandatory-stops";
import { FLAG_PENALTY_S, FlagJudge, FlagPassJudge, flagNow, GIVE_BACK_S, nextFlag, RED_LIMIT_KMH, type FlagJudgeView, type PassCar } from "@/lib/net/steward/race-flags";
import { LapLog, type LoggedLap } from "@/lib/net/lap-log";
import type { IncidentRecord } from "@/lib/net/results-export";
import { finalLapsAt, lapsToRun, raceTimeLimitS, TIMED_RACE_MAX_LAPS, timedCloseS } from "@/lib/sim/race-length";

// The running order lives in a module of its own (the race server classifies with it too)
export { classifiedTimeS, raceOrder, type RacerProgress };

/** Gap timing resolution: the race time at which the first car reached each bucket of race distance */
const GAP_BUCKET_M = 25;
const LIGHT_INTERVAL_MS = 1000;
/** After the winner finishes, the classification closes once everyone is in or after this long */
const CLASSIFICATION_CLOSE_S = 90;
/** A multiplayer car that has sent nothing for this race for this long is no car ahead for the overtaking aids */
const NO_SHOW_DNF_S = 30;
/** Race director calls are numbered from here, clear of race control's own (race-steward.ts numbers from 1) */
export const DIRECTOR_CALL_BASE = 100_000;
/** The longest time penalty the race director gives in one call (s) */
export const DIRECTOR_MAX_PENALTY_S = 300;
/** Flag penalties the room's host makes for one car in a race at most (each car reports its own) */
const MAX_FLAG_CALLS = 20;
/** "Lap 1: no contact" is on the race control feed this long from the start (s), under this id (steward-client.ts's own notice is 99_999) */
export const OPENING_LAP_NOTICE_S = 8;
const OPENING_LAP_NOTICE_ID = 99_998;
/** "Contact on" stays on the race control feed this long after the player's car left the opening lap's ghost (s) */
export const OPENING_LAP_END_NOTICE_S = 4;
/** The count to the ghost's end and "Contact on" are one notice, its words changing */
const OPENING_LAP_END_NOTICE_ID = 99_997;

export type { DirectorAction };

/** Calls that are a penalty the race director can take back */
const PENALTY_KINDS: ReadonlySet<StewardCall["kind"]> = new Set(["time_penalty", "drive_through", "stop_go"]);

/** The player's finish is sent again this often (race s) until the official result has it, this many times at most */
const FINISH_RESEND_S = 5;
const FINISH_SENDS = 6;

/** Each entry's place on the grid (1 = pole), from the field it was classified from (same order) */
const withGridPositions = (entries: RaceResultEntry[], ordered: readonly RacerProgress[]): RaceResultEntry[] =>
  entries.map((e, i) => {
    const grid = ordered[i]?.grid;
    return grid !== undefined && grid >= 0 ? { ...e, gridPosition: grid + 1 } : e;
  });

/** A distance difference wrapped into [−L/2, L/2) on a lap of length L */
export const wrapHalf = (d: number, L: number) => ((((d + L / 2) % L) + L) % L) - L / 2;

/** Lap distance (m) of a race distance */
export const lapPositionM = (distM: number, lapLengthM: number) => ((distM % lapLengthM) + lapLengthM) % lapLengthM;

/** Interval timing from race distances: the time since the leader passed the same point */
export class GapTimer {
  private bucketTimes = new Map<number, number>();

  /** `bucketM`: distance resolution of the recorded crossing times (m) */
  constructor(private readonly bucketM = GAP_BUCKET_M) {}

  reset(): void {
    this.bucketTimes.clear();
  }

  /** Call every frame with every car's distance */
  record(raceTimeS: number, distances: Iterable<number>): void {
    for (const d of distances) this.recordOne(raceTimeS, d);
  }

  /** One car's distance this frame; the first car to reach each bucket sets its time */
  recordOne(raceTimeS: number, distM: number): void {
    const bucket = Math.floor(distM / this.bucketM);
    if (!this.bucketTimes.has(bucket)) this.bucketTimes.set(bucket, raceTimeS);
    // Over the cap, drop the oldest bucket: the first inserted (Map order), which is the field's earliest, lowest
    // distance; no scan of all 4000 keys every frame
    while (this.bucketTimes.size > 4000) {
      const oldest = this.bucketTimes.keys().next().value;
      if (oldest === undefined) break;
      this.bucketTimes.delete(oldest);
    }
  }

  /** Time since the first car reached `distM` (bucket entry time, minus the time spent inside the bucket) */
  gapS(raceTimeS: number, distM: number, speedMs: number): number {
    const bucket = Math.floor(distM / this.bucketM);
    const t = this.bucketTimes.get(bucket);
    if (t === undefined) return 0;
    const inBucketS = (distM - bucket * this.bucketM) / Math.max(5, speedMs);
    return Math.max(0, raceTimeS - t - inBucketS);
  }
}

/**
 * Split timing (Speed Dreams' "split differences to nearby opponents"): every car's race time at fixed points of race
 * distance, so a gap is a time measured at the same point of the track (when the car ahead was where I am now, when I
 * was where the car behind is now), not a distance divided by a speed.
 */
export class SplitTimer {
  /** maxT: when the car reached maxD (lastT, the latest call, keeps counting while it sits there) */
  private readonly cars = new Map<string, { times: Map<number, number>; maxD: number; maxT: number; lastT: number }>();

  constructor(
    private readonly stepM = 10,
    /** History kept behind each car (m) */
    private readonly keepM = 15_000
  ) {}

  reset(): void {
    this.cars.clear();
  }

  /** Call every frame (racing) with a car's race distance; crossing times are interpolated between frames */
  record(id: string, raceTimeS: number, distM: number): void {
    const step = this.stepM;
    let c = this.cars.get(id);
    if (!c) {
      c = { times: new Map(), maxD: distM, maxT: raceTimeS, lastT: raceTimeS };
      this.cars.set(id, c);
      return;
    }
    if (distM > c.maxD) {
      const k0 = Math.floor(c.maxD / step) + 1;
      const k1 = Math.floor(distM / step);
      for (let k = k0; k <= k1; k++) {
        const u = (k * step - c.maxD) / (distM - c.maxD);
        c.times.set(k, c.lastT + (raceTimeS - c.lastT) * u);
      }
      c.maxD = distM;
      c.maxT = raceTimeS;
      if (c.times.size * step > this.keepM * 1.2) {
        const floor = Math.floor((distM - this.keepM) / step);
        for (const k of c.times.keys()) if (k < floor) c.times.delete(k);
      }
    }
    c.lastT = raceTimeS;
  }

  /** Race time at which a car passed a race distance; null when it has not (or it is no longer kept) */
  timeAt(id: string, distM: number): number | null {
    const c = this.cars.get(id);
    if (!c || distM > c.maxD) return null;
    const step = this.stepM;
    const k = Math.floor(distM / step);
    const t0 = c.times.get(k);
    const t1 = c.times.get(k + 1);
    if (t0 === undefined) return t1 ?? null;
    if (t1 === undefined) {
      // Between the last checkpoint and the furthest the car has got (reached at maxT, not now: a stopped car
      // would otherwise drag the interpolated time along with the clock)
      const u = (distM - k * step) / Math.max(1e-6, c.maxD - k * step);
      return t0 + (c.maxT - t0) * Math.min(1, u);
    }
    return t0 + (t1 - t0) * ((distM - k * step) / step);
  }

  /** Time (s) since car `aheadId` passed the point where car `behindId` is now; null without timing there */
  gapS(raceTimeS: number, aheadId: string, behindDistM: number): number | null {
    const t = this.timeAt(aheadId, behindDistM);
    return t === null ? null : Math.max(0, raceTimeS - t);
  }
}

/**
 * The split gaps from the player to the cars directly ahead and behind in the running order, with how each gap moved
 * over the last few seconds
 */
export class PlayerSplits {
  private history: { t: number; ahead: string | null; aheadS: number | null; behind: string | null; behindS: number | null }[] = [];

  reset(): void {
    this.history = [];
  }

  compute(
    timer: SplitTimer,
    raceTimeS: number,
    ordered: readonly Pick<RacerProgress, "id" | "code" | "color" | "isPlayer" | "distM" | "speedMs" | "finishTimeS">[]
  ): RaceSplits | undefined {
    const i = ordered.findIndex((r) => r.isPlayer);
    if (i < 0) return undefined;
    const me = ordered[i];
    if (me.finishTimeS !== null) return undefined;
    const a = i > 0 ? ordered[i - 1] : null;
    const b = i + 1 < ordered.length ? ordered[i + 1] : null;
    // The fallbacks (no timing at that point yet, e.g. off the grid) use the distance over the chasing car's speed
    const aheadS = a ? (timer.gapS(raceTimeS, a.id, me.distM) ?? (a.distM - me.distM) / Math.max(5, me.speedMs)) : null;
    const behindS = b && b.finishTimeS === null ? (timer.gapS(raceTimeS, me.id, b.distM) ?? (me.distM - b.distM) / Math.max(5, b.speedMs)) : null;
    this.history.push({ t: raceTimeS, ahead: a?.id ?? null, aheadS, behind: b?.id ?? null, behindS });
    while (this.history.length > 2 && this.history[1].t < raceTimeS - SPLIT_TREND_S) this.history.shift();
    const old = this.history[0];
    const trend = (now: number | null, then: number | null, same: boolean) =>
      now !== null && then !== null && same && raceTimeS - old.t > 1 ? now - then : undefined;
    return {
      ahead:
        a && aheadS !== null
          ? { driverCode: a.code, teamColorHex: a.color, gapS: aheadS, changeS: trend(aheadS, old.aheadS, old.ahead === a.id) }
          : undefined,
      behind:
        b && behindS !== null
          ? { driverCode: b.code, teamColorHex: b.color, gapS: behindS, changeS: trend(behindS, old.behindS, old.behind === b.id) }
          : undefined,
    };
  }
}

/** How far back the split trend looks (s) */
const SPLIT_TREND_S = 4;

/** Laps a finisher is classified on */
const lapsAtFlag = (r: RacerProgress, totalLaps: number) => r.finishLaps ?? totalLaps;

/** Final classification of an ordered field (`raceOrder`) */
export function classify(
  ordered: readonly RacerProgress[],
  lapLengthM: number,
  totalLaps: number,
  final: boolean
): RaceResultEntry[] {
  const winner = ordered[0];
  const winnerTime = winner ? classifiedTimeS(winner) : null;
  const winnerLaps = winner && winner.finishTimeS !== null && !winner.dnf ? lapsAtFlag(winner, totalLaps) : null;
  return ordered.map((r, i) => {
    const time = classifiedTimeS(r);
    const finished = r.finishTimeS !== null && !r.dnf;
    const lapsCompleted = finished
      ? Math.min(totalLaps, lapsAtFlag(r, totalLaps))
      : Math.max(0, Math.min(totalLaps, Math.floor(r.distM / lapLengthM)));
    // Laps behind the winner: a finisher by laps completed; a car still running by the line it has yet to reach
    const lapsDown =
      winnerLaps === null || i === 0
        ? 0
        : finished
          ? Math.max(0, winnerLaps - lapsCompleted)
          : Math.max(0, Math.floor((winnerLaps * lapLengthM - r.distM) / lapLengthM));
    const dnf = !!r.dnf || !!r.dq || (final && !finished);
    const dnfReason: DnfReason | undefined = !dnf
      ? undefined
      : r.dnfReason ?? (r.dq ? "track_limits" : final && !finished ? "time_limit" : undefined);
    return {
      position: i + 1,
      id: r.id,
      driverCode: r.code,
      name: r.name,
      teamColorHex: r.color,
      isPlayer: r.isPlayer,
      finishTimeS: finished ? time : null,
      gapS: i > 0 && finished && lapsDown === 0 && time !== null && winnerTime !== null ? time - winnerTime : null,
      lapsDown,
      lapsCompleted,
      bestLapMs: r.bestLapMs,
      dnf,
      dq: r.dq || undefined,
      dnfReason,
      penaltyS: r.penaltyS ? r.penaltyS : undefined,
    };
  });
}

/**
 * True once everyone has finished or retired, or the winner finished long enough ago (`closeS`: CLASSIFICATION_CLOSE_S,
 * or a timed race's `timedCloseS`)
 */
export function classificationClosed(ordered: readonly RacerProgress[], raceTimeS: number, closeS = CLASSIFICATION_CLOSE_S): boolean {
  const winner = ordered[0];
  if (!winner || winner.finishTimeS === null || winner.dnf) return false;
  return ordered.every((r) => r.finishTimeS !== null || r.dnf) || raceTimeS - winner.finishTimeS > closeS;
}

/** A timed race's classification close (race-length.ts `timedCloseS`), here for the AI field's import */
export { timedCloseS };

/** Lap counting from the race distance of one car (the player's own) */
export class LapClock {
  distM = 0;
  /** Race distance on the grid, at the last reset (m) */
  startDistM = 0;
  finishTimeS: number | null = null;
  /** Laps completed when the car took the flag; null while running */
  finishLaps: number | null = null;
  bestLapMs: number | null = null;
  lastLapMs: number | null = null;
  /** Laps completed so far (line crossings counted from the grid) */
  lapsDone = 0;
  /** Time of the lap just completed, also when too short to count as a lap time (ms); null before the first */
  lastCrossingLapMs: number | null = null;
  private prevS = 0;
  private lapStartS = 0;
  private currentLapInvalid = false;
  /** Completed laps recorded so Flashback can truncate laps completed inside the rewound window and restore true `lapStartS` */
  private readonly completedLaps: Array<{ lap: number; startS: number; endS: number; lapMs: number; valid: boolean }> = [];

  constructor(private readonly lapLengthM: number) {}

  /** Starts from the grid: a car behind the line has a negative distance */
  reset(sMeters: number): void {
    const L = this.lapLengthM;
    this.prevS = sMeters;
    this.distM = sMeters > L / 2 ? sMeters - L : sMeters;
    this.startDistM = this.distM;
    this.finishTimeS = null;
    this.finishLaps = null;
    this.bestLapMs = null;
    this.lastLapMs = null;
    this.lastCrossingLapMs = null;
    this.lapsDone = 0;
    this.lapStartS = 0;
    this.currentLapInvalid = false;
    this.completedLaps.length = 0;
  }

  /** The laps completed so far, first lap first: number, time (ms; null for one from before a rejoin the host missed), valid for the lap boards */
  completed(): { lap: number; ms: number | null; valid: boolean }[] {
    return this.completedLaps.map((l) => ({ lap: l.lap, ms: Number.isFinite(l.lapMs) ? Math.round(l.lapMs) : null, valid: l.valid }));
  }

  /**
   * Back in a race after the page was reloaded (`MultiplayerRace.resumeAt`): at track position `sMeters` and race
   * distance `distM`, at race time `raceTimeS`, with the laps the host has of this car (ms; null where one never
   * reached it). The lap under way counts from now, and never as a best lap
   */
  resume(sMeters: number, distM: number, raceTimeS: number, laps: readonly (number | null)[], bestLapMs: number | null): void {
    const L = this.lapLengthM;
    this.prevS = sMeters;
    this.distM = distM;
    this.finishTimeS = null;
    this.finishLaps = null;
    this.lapsDone = Math.max(0, Math.floor(distM / L));
    this.completedLaps.length = 0;
    this.lastLapMs = null;
    this.lastCrossingLapMs = null;
    // Where each lap ended, from the times (a lap the host missed counts as the average): a timed race's count at its
    // time is read off these
    const known = laps.filter((ms): ms is number => typeof ms === "number" && ms > 0);
    const avgMs = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 0;
    let endS = 0;
    for (let i = 0; i < this.lapsDone; i++) {
      const ms = laps[i] ?? null;
      const startS = endS;
      endS = Math.min(raceTimeS, endS + (ms ?? avgMs) / 1000);
      this.completedLaps.push({ lap: i + 1, startS, endS, lapMs: ms ?? NaN, valid: ms !== null });
      if (ms !== null) {
        this.lastCrossingLapMs = ms;
        if (ms > 1000) this.lastLapMs = ms;
      }
    }
    this.bestLapMs = bestLapMs;
    this.lapStartS = raceTimeS;
    this.currentLapInvalid = true;
  }

  /** Marks the lap under way invalid (e.g. Flashback) so it never counts as this race's best lap */
  invalidateCurrentLap(): void {
    this.currentLapInvalid = true;
  }

  /** Rewinds the clock cleanly to a restored track distance `sMeters` (and optional recorded cumulative `distM`) */
  rewindTo(sMeters: number, raceTimeS: number, distM?: number): void {
    const L = this.lapLengthM;
    if (distM !== undefined && Number.isFinite(distM)) {
      this.distM = Math.round((distM - sMeters) / L) * L + sMeters;
    } else {
      this.distM += wrapHalf(sMeters - this.prevS, L);
    }
    this.prevS = sMeters;
    this.lapsDone = Math.max(0, Math.floor(this.distM / L));
    if (this.finishTimeS !== null && raceTimeS < this.finishTimeS) {
      this.finishTimeS = null;
      this.finishLaps = null;
    }
    // Truncate laps completed inside the rewound window strictly by `lapsDone` (immune to small worker/page clock skew)
    let keptCount = this.completedLaps.length;
    while (keptCount > 0 && this.completedLaps[keptCount - 1].lap > this.lapsDone) {
      keptCount--;
    }
    const dropped = keptCount < this.completedLaps.length;
    if (dropped) {
      this.completedLaps.length = keptCount;
      this.bestLapMs = null;
      this.lastLapMs = null;
      this.lastCrossingLapMs = null;
      for (const entry of this.completedLaps) {
        this.lastCrossingLapMs = entry.lapMs;
        if (entry.lapMs > 1000) this.lastLapMs = Math.round(entry.lapMs);
        if (entry.valid && entry.lapMs > 1000 && (this.bestLapMs === null || entry.lapMs < this.bestLapMs)) {
          this.bestLapMs = Math.round(entry.lapMs);
        }
      }
      this.lapStartS = keptCount > 0 ? this.completedLaps[keptCount - 1].endS : 0;
    }
    if (this.lapStartS > raceTimeS) this.lapStartS = raceTimeS;
  }

  /** Laps completed by race time `raceTimeS` (s): a timed race's count when its time ran out (race-length.ts) */
  lapsDoneAt(raceTimeS: number): number {
    let n = 0;
    for (const lap of this.completedLaps) if (lap.endS <= raceTimeS && lap.lap > n) n = lap.lap;
    return n;
  }

  /**
   * A timed race's lap count turned out lower than the one this car ran on (another car's own count of its laps came
   * in after this car had crossed the line): it took the flag at the crossing that completed `laps`, then. True when
   * that finished it
   */
  finishAtLap(laps: number): boolean {
    if (this.finishTimeS !== null || this.lapsDone < laps) return false;
    const crossing = this.completedLaps.find((l) => l.lap === laps);
    if (!crossing) return false;
    this.finishTimeS = crossing.endS;
    this.finishLaps = laps;
    return true;
  }

  /**
   * Call every frame once the race runs; returns true on the frame the car takes the flag: at the race distance, or
   * on its first line crossing once the chequered flag is out (`flagOut`: someone has finished), as a lapped car does
   */
  update(sMeters: number, raceTimeS: number, totalLaps: number, flagOut = false): boolean {
    const L = this.lapLengthM;
    this.distM += wrapHalf(sMeters - this.prevS, L);
    this.prevS = sMeters;
    const laps = Math.floor(this.distM / L);
    if (laps > this.lapsDone && this.finishTimeS === null) {
      const lapMs = (raceTimeS - this.lapStartS) * 1000;
      this.lastCrossingLapMs = lapMs;
      const valid = !this.currentLapInvalid;
      this.currentLapInvalid = false;
      this.completedLaps.push({ lap: laps, startS: this.lapStartS, endS: raceTimeS, lapMs, valid });
      // The first lap starts from the grid: still a lap, as on a timing screen
      if (valid && lapMs > 1000 && (this.bestLapMs === null || lapMs < this.bestLapMs)) this.bestLapMs = Math.round(lapMs);
      if (lapMs > 1000) this.lastLapMs = Math.round(lapMs);
      this.lapsDone = laps;
      this.lapStartS = raceTimeS;
      if (laps >= totalLaps || flagOut) {
        this.finishTimeS = raceTimeS;
        this.finishLaps = Math.min(laps, totalLaps);
        return true;
      }
    }
    return false;
  }
}

/** A car drawn further than this from its newest packet's lap position (m) is left there: the projection jumped */
const DRAWN_AHEAD_MAX_M = 50;

/**
 * Puts the other players on the lap where they are drawn. Each is drawn where it is now (`predictPeer`: its newest
 * packet carried forward by the packet's age and half the round trip), but the lap position and race distance it
 * reports are that packet's: at racing speed several metres back, enough to show a car a length behind as ahead.
 * Sets each one's `trackS` to the lap position it is drawn at and `aheadM` to how far that is ahead of the packet's.
 */
export function placePeersWhereDrawn(
  peers: readonly InterpolatedPeerState[],
  project: (x: number, z: number, hintS: number) => { s: number },
  lapLengthM: number
): void {
  for (const p of peers) {
    const s = project(p.position.x, p.position.z, p.trackS).s;
    const ahead = wrapHalf(s - p.trackS, lapLengthM);
    if (!Number.isFinite(ahead) || Math.abs(ahead) > DRAWN_AHEAD_MAX_M) {
      p.aheadM = 0;
      continue;
    }
    p.trackS = s;
    p.aheadM = ahead;
  }
}

export interface MultiplayerRaceFrame {
  phase: "countdown" | "lights" | "racing";
  lightsOn: number;
  /** Seconds until the first light (countdown only) */
  countdownS: number;
  raceTimeS: number;
}

const FRAME_PHASE_ORDER: Record<MultiplayerRaceFrame["phase"], number> = { countdown: 0, lights: 1, racing: 2 };


/**
 * This player watches the race rather than drives it: taken up as a race its car can't come back into (`watch`), or
 * its grid leaves the player out (a room's spectator or late comer; in a scheduled race, a car the server made its grid
 * without). A car the grid has no slot for is never put on the road: `gridSlot` would be the slot after the last,
 * among cars already racing
 */
export function watchesMpRace(start: Pick<RaceStartInfo, "grid">, localPeerId: string, watch = false): boolean {
  return watch || !start.grid.includes(localPeerId);
}

/** A multiplayer race as this client sees it: the shared start, its own lap clock and everyone's reported progress */
export class MultiplayerRace {
  readonly lapClock: LapClock;
  private readonly gaps = new GapTimer();
  private readonly splitTimer = new SplitTimer();
  private readonly playerSplits = new PlayerSplits();
  private readonly lightsOutHostMs: number;
  /** Last known progress of every remote racer (kept when they disconnect) */
  private remote = new Map<string, RacerProgress>();
  /** Race time each remote racer last reported progress for this race (s) */
  private lastSeenS = new Map<string, number>();
  /**
   * The players still in the race by the race server's (or the room host's) lobby, which every screen shares. A car
   * that left it is out; one that is in it keeps its last reported distance, however long this screen has not heard
   * from it (judging that per screen had each screen retire the other car and show its own leading)
   */
  private present: Set<string>;
  /**
   * The furthest the start procedure has got on this client. The host clock it comes from can step back (the offset
   * is re-measured on every ping, and starts over on a host change), so the phase never goes back and the race time
   * never runs backwards
   */
  private latestFrame: MultiplayerRaceFrame | null = null;
  /** The player's speed at the last status() (m/s), for the gap ahead at a detection point */
  private playerSpeedMs = 0;
  /** The classification once it closed: from then on it no longer changes, whatever packets still arrive */
  private finalResults: RaceResultEntry[] | null = null;
  /** The player's blue flag and the lapped car it is catching (mp-blue-flags.ts), and the race time they were judged at */
  private readonly blueFlags = new OnlineBlueFlags();
  private blueFlagsAtS: number | null = null;
  /** What each other car's packets say of it for the flags: a hazard, in the pit lane, off the track, gone stale */
  private readonly flagState = new Map<string, { hazard: boolean; pit: boolean; off: boolean; stale: boolean }>();
  /** The player's car is in the pit lane (set each frame): no blue flag there */
  playerInPit = false;
  /** A lapped car and the car lapping it, close on the road, pass through each other (lapped-ghost.ts) */
  private readonly lappedGhosts = new LappedGhosts();
  /** The player's own time penalties (s) and tyres, reported to everyone */
  penaltyS = 0;
  compound: TireCompound = "soft";
  /** The player's own track-limits judging disqualified it, and its strikes: both go with its finish */
  selfDisqualified = false;
  trackLimitStrikes = 0;
  /** The driver retired the car (`retire`): when (race time, s) and why. It watches the race from then on */
  private localRetired: { atS: number; reason: DnfReason } | null = null;
  /** Race control's calls as this car takes them: ghosts, cars out, the player's messages (steward-client.ts) */
  readonly stewards: StewardClient;
  /** A private room's host with race control on runs it (race-steward.ts), and sends its calls with `sendCall` */
  private steward: RaceSteward | null = null;
  private sendCall: ((call: StewardCall) => void) | null = null;
  /** The cars race control was last told are in the race (the host's steward) */
  private stewardPresent = new Set<string>();
  /** Sends the player's finish to the race server or the room's host (not set on a room's host, which keeps the book) */
  onFinish?: (finish: FinishMessage) => void;
  /** The official result as last received (or, on a room's host, as last made); null before one */
  private official: ResultMessage | null = null;
  /** Every other car's laps, from its progress (lap-log.ts), for the results file */
  private readonly lapLog = new LapLog();
  /** Race control's calls in this race by number, the latest of each (for the results file) */
  private readonly callLog = new Map<number, StewardCall>();
  /** A room's host running race control: everything it looked at (for the results file) */
  private readonly incidentLog: IncidentRecord[] = [];
  /** A private room's host as race director: its calls go to everyone with this (runDirector) */
  private sendDirector: ((call: StewardCall) => void) | null = null;
  private directorCount = 0;
  /** The race director's disqualifications (its own, and a drive-through or stop-go not served in time) */
  private readonly directorDq = new Set<string>();
  /** Time the race director added, by the call that added it (taken back by `clear`) */
  private readonly directorTime = new Map<number, { peer: string; seconds: number }>();
  /** Race control's own time penalties the race director took back, by call */
  private readonly rescindedS = new Map<number, { peer: string; seconds: number }>();
  /** Calls the race director took back */
  private readonly clearedCalls = new Set<number>();
  /** Drive-throughs and stop-gos still to serve (the room's host judges them, penalty-serving.ts) */
  private readonly serving = new PenaltyServing();
  private servingAtS: number | null = null;
  /** The room's mandatory pit stops (the host judges them, mandatory-stops.ts) */
  private readonly stops: MandatoryStops;
  /** The race's flag as the host's lobby has it (race-flags.ts), and this car's own judging under it */
  private readonly flagJudge = new FlagJudge();
  /** The player's places taken under a yellow or safety car, to give back (race-flags.ts) */
  private readonly passJudge = new FlagPassJudge();
  /**
   * The car's own judging found a penalty under the flag numbered `n` (race-flags.ts): it goes to the room's host,
   * which makes it race control's call (multiplayer-sync.ts `sendFlagPenalty`). The host's own car calls it itself
   */
  onFlagPenalty?: (penalty: { n: number; why: FlagPenaltyWhy }) => void;
  /** The host: every flag this race showed, by number, so a car's report names one that was out */
  private readonly flagKinds = new Map<number, RaceFlagKind>();
  /** The host: flag penalties made per car this race */
  private readonly flagCallsBy = new Map<string, number>();
  /** The chequered flag came out early: the race's laps */
  private flagLaps: number | null = null;
  /** The player's own drive-throughs and stop-gos still to serve: their call, and the laps it has to be done by */
  private readonly ownToServe = new Map<number, { kind: "drive_through" | "stop_go"; seconds: number; byLaps: number }>();
  /** The running order as last shown (peer ids) */
  private lastOrder: string[] = [];
  /**
   * Back in the race after a reload (`beginRejoin`): waiting for the host's record of the car, holding it to be put in
   * its pit box (`takeRejoin`), then racing again
   */
  private rejoin: { state: "waiting" } | { state: "ready"; car: RejoinRecord } | { state: "done"; serve: RejoinRecord["serve"] } | null = null;
  /** The player's own time penalties from before a reload (the host's record of them) */
  private carriedPenaltyS = 0;
  /**
   * Watching, not driving: a spectator, or a room's host running the race from outside it. The field is the other
   * cars only, and race control's calls are shown for every car
   */
  readonly spectating: boolean;
  /** The classification as last shown, for the results file; null before the player's flag */
  private lastResults: { results: RaceResultEntry[]; final: boolean; official: boolean; totalLaps: number | null } | null = null;
  /** The player's finish report, and the race time it was last sent: sent again until the result has it */
  private finishReport: FinishMessage | null = null;
  private finishSentS = -Infinity;
  private finishSends = 0;
  /** A room's host keeps the result book and sends the result (collectResults) */
  private book: ResultBook | null = null;
  private sendResult: ((result: ResultMessage) => void) | null = null;
  /** A timed race's time (s from lights out, race-length.ts); null in a race over laps */
  readonly timeLimitS: number | null;
  /**
   * A timed race once its time is up: each other car's laps then, as its distance said on this screen's first frame
   * after it (each car's own count, `tu` in its progress, takes over when it comes)
   */
  private lapsAtTimeUpSeen: Map<string, number> | null = null;
  private lapsAtTimeUpSaid = new Map<string, number>();
  /** A timed race's lap count once its time is up (race-length.ts `finalLapsAt`); null before */
  finalLaps: number | null = null;

  /** The player's damage model for this multiplayer race (null when damage is 'off') */
  readonly damage: CarDamage | null;
  /** The qualifying classification the race started from, formatted for the HUD */
  private readonly qualifyingRows?: { code: string; isPlayer: boolean; lapMs: number | null }[];
  /** Rolling-start formation state (multiplayer rolling starts only; standing starts leave this false) */
  private rollingFormation = false;
  private rollingPaceMs = 0;
  private rollingStageOrder = 0;
  private rollingDistanceToLineM = 0;
  private rollingMaxWaitS = 0;

  constructor(
    readonly start: RaceStartInfo,
    private readonly lapLengthM: number,
    readonly localPeerId: string,
    private readonly identity: { name: string; code: string; color: string },
    roster: readonly { peerId: string; name: string; code: string; color: string }[],
    /** `pitLane`: the circuit has one (without, no stop is asked for) */
    options: { spectating?: boolean; pitLane?: boolean } = {}
  ) {
    this.spectating = options.spectating === true;
    this.stops = new MandatoryStops(stopsRequiredFor(start.rules?.pitStops, start.laps, options.pitLane === true));
    this.lapClock = new LapClock(lapLengthM);
    this.timeLimitS = raceTimeLimitS(start);
    this.lightsOutHostMs =
      start.startType === "rolling"
        ? start.lightsStartHostMs
        : start.lightsStartHostMs + 5 * LIGHT_INTERVAL_MS + start.holdMs;
    this.guard = start.collisions === "protected" ? new ContactGuard() : null;
    this.clearHold = ghostsOpeningLap(start.collisions) ? new ClearHold() : null;
    this.stewards = new StewardClient(localPeerId, start.ghostedPeers, start.probationPeers, this.spectating);
    const damageLevel = start.rules?.damage ?? "off";
    this.damage = damageLevel !== "off" ? new CarDamage(damageLevel, PLAYER_HALF_LENGTH_M, PLAYER_HALF_WIDTH_M) : null;
    this.present = new Set(roster.map((p) => p.peerId));
    this.identity = {
      ...identity,
      code: normalizeDriverCode(identity.code, identity.name, localPeerId),
    };
    const rosterById = new Map(roster.map((p) => [p.peerId, p]));
    const initialPeers: { id: string; code?: string; name?: string }[] = [];
    const seenInit = new Set<string>();
    const addInit = (id: string, code?: string, name?: string) => {
      if (seenInit.has(id)) return;
      seenInit.add(id);
      initialPeers.push({ id, code, name });
    };
    for (const id of start.grid) {
      if (id === localPeerId) addInit(id, this.identity.code, this.identity.name);
      else {
        const rp = rosterById.get(id);
        addInit(id, rp?.code, rp?.name);
      }
    }
    addInit(localPeerId, this.identity.code, this.identity.name);
    for (const p of roster) addInit(p.peerId, p.code, p.name);
    const codeById = dedupeDriverCodes(initialPeers);
    if (start.qualifying && start.qualifying.length > 0) {
      this.qualifyingRows = start.qualifying.map((q) => ({
        code: codeById.get(q.peer) ?? normalizeDriverCode(undefined, rosterById.get(q.peer)?.name, q.peer),
        isPlayer: q.peer === localPeerId,
        lapMs: q.ms,
      }));
    }
    for (const p of roster) {
      if (p.peerId === localPeerId || !start.grid.includes(p.peerId)) continue;
      this.remote.set(p.peerId, {
        id: p.peerId,
        code: normalizeDriverCode(p.code, p.name, p.peerId),
        name: p.name,
        color: p.color,
        isPlayer: false,
        distM: -start.grid.indexOf(p.peerId) * 8,
        speedMs: 0,
        finishTimeS: null,
        bestLapMs: null,
        grid: start.grid.indexOf(p.peerId),
      });
    }
  }

  /** Every rival on the grid is a room's AI driver (a host alone with them) */
  private get aiRivalsOnly(): boolean {
    const grid = this.start.grid;
    return grid.some(isRoomAiId) && grid.every((id) => id === this.localPeerId || isRoomAiId(id));
  }

  /**
   * Who is in the race now: the peer ids of the latest lobby (a room's AI drivers among them). `retired`: a room's AI
   * cars out of it (wrecked), shown retired rather than disconnected
   */
  setPresent(peerIds: Iterable<string>, retired: Iterable<string> = []): void {
    this.present = new Set(peerIds);
    this.retired = new Set(retired);
  }
  private retired = new Set<string>();

  /** True while holding on the grid in the pre-lights countdown buffer (before Light 1) */
  get gridStanding(): boolean {
    return this.latestFrame?.phase === "countdown";
  }

  /**
   * Resolves non-blank, session-unique 3-character driver codes in stable grid order so overtaking never swaps
   * deduplicated codes mid-race.
   */
  private resolveFieldCodes(field: readonly RacerProgress[]): RacerProgress[] {
    const byId = new Map(field.map((r) => [r.id, r]));
    const orderedIds: string[] = [];
    const seen = new Set<string>();
    for (const id of this.start.grid) {
      if (byId.has(id) && !seen.has(id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    }
    const extras = field
      .map((r) => r.id)
      .filter((id) => !seen.has(id))
      .sort();
    for (const id of extras) {
      seen.add(id);
      orderedIds.push(id);
    }
    const codes = dedupeDriverCodes(
      orderedIds.map((id) => {
        const r = byId.get(id)!;
        return { id, code: r.code, name: r.name };
      }),
    );
    return field.map((r) => {
      const code = codes.get(r.id) ?? normalizeDriverCode(r.code, r.name, r.id);
      return code === r.code ? r : { ...r, code };
    });
  }

  /** The player's grid slot (0 = pole); a player missing from the grid starts at the back, not on pole */
  get gridSlot(): number {
    const slot = this.start.grid.indexOf(this.localPeerId);
    return slot >= 0 ? slot : this.start.grid.length;
  }

  /** Arms the rolling-start formation target speed and 3-2-1 countdown after placing the car on its rolling slot */
  startRollingFormation(paceMs: number, pitLimitKmh?: number | null): void {
    const capMs = pitLimitKmh !== undefined && pitLimitKmh !== null ? rollingStartLimitMs(pitLimitKmh) : 120 / 3.6;
    const clamped = Math.min(capMs, Math.max(0, paceMs));
    if (this.start.startType !== "rolling" || clamped <= 5) {
      this.rollingFormation = false;
      this.rollingPaceMs = 0;
      this.rollingStageOrder = 0;
      this.rollingDistanceToLineM = 0;
      return;
    }
    const poleDistM =
      this.gridSlot === 0
        ? this.lapClock.distM
        : Math.min(-5, this.lapClock.distM + this.gridSlot * ROLLING_SLOT_SPACING_M);
    if (poleDistM >= -5) {
      this.rollingFormation = false;
      this.rollingPaceMs = 0;
      return;
    }
    this.rollingFormation = true;
    this.rollingPaceMs = clamped;
    this.rollingDistanceToLineM = Math.max(0, -poleDistM);
    this.rollingStageOrder = rollingFormationStep(this.rollingDistanceToLineM, clamped, clamped, 0).stageOrder;
    this.rollingMaxWaitS = Math.max(12, this.rollingDistanceToLineM / Math.max(5, clamped) + 8);
  }

  /** Target formation pace (m/s) while rolling to Start/Finish; undefined once green */
  get rollingTargetPaceMs(): number | undefined {
    return this.rollingFormation && this.latestFrame?.phase === "racing" ? this.rollingPaceMs : undefined;
  }

  /**
   * Forced speed limiter (m/s): always undefined, the race itself forces none. An assisted launch's limiter through the
   * formation is the page's, by the player's launch (race-start.ts `rollingAutoLimiterMs`); a manual launch has the
   * Pit limiter key
   */
  get rollingLimiterMs(): number | undefined {
    return undefined;
  }

  /**
   * The laps the player's clock runs to at race time `raceTimeS` (call before its update): the race's laps, or in a
   * timed race none it could reach before the time is up, then one more than the most laps any car still running had
   * done when it ran out. Each car's own count of that comes with its progress (`tu`); until it does, this screen's
   * look at its distance on the first frame after the time stands for it. A count that comes in lower than the one the
   * player's car ran on finishes it where it should have finished (`LapClock.finishAtLap`)
   */
  lapsToRun(raceTimeS: number): number {
    const flagLaps = this.flagLaps;
    if (flagLaps !== null) {
      // The chequered flag came out early: a car past its lap took the flag at that crossing
      this.lapClock.finishAtLap(flagLaps);
      return Math.min(flagLaps, this.lapsToRunUnflagged(raceTimeS));
    }
    return this.lapsToRunUnflagged(raceTimeS);
  }

  private lapsToRunUnflagged(raceTimeS: number): number {
    const limitS = this.timeLimitS;
    if (limitS === null || raceTimeS < limitS) return lapsToRun(this.start, null);
    const L = this.lapLengthM;
    if (!this.lapsAtTimeUpSeen) {
      this.lapsAtTimeUpSeen = new Map();
      for (const r of this.remote.values()) {
        if (r.dnf || !this.lastSeenS.has(r.id)) continue;
        this.lapsAtTimeUpSeen.set(r.id, Math.max(0, Math.floor(r.distM / L)));
      }
    }
    const counts = [this.lapClock.lapsDoneAt(limitS)];
    for (const id of new Set([...this.lapsAtTimeUpSeen.keys(), ...this.lapsAtTimeUpSaid.keys()])) {
      if (this.remote.get(id)?.dnf) continue;
      const n = this.lapsAtTimeUpSaid.get(id) ?? this.lapsAtTimeUpSeen.get(id);
      if (n !== undefined) counts.push(n);
    }
    const laps = finalLapsAt(counts);
    this.finalLaps = laps;
    this.lapClock.finishAtLap(laps);
    return laps;
  }

  /** The most laps a car of this race runs: the race's, a timed race's own count once fixed, the cap before */
  private get lapCap(): number {
    const laps = this.timeLimitS === null ? this.start.laps : (this.finalLaps ?? TIMED_RACE_MAX_LAPS);
    return this.flagLaps !== null ? Math.min(laps, this.flagLaps) : laps;
  }

  /**
   * The laps the race ends at once that is fixed short of its own: an early chequered flag's, a timed race's count once
   * its time is up; null while neither (the room's AI cars run to it, room-ai.ts)
   */
  get endLaps(): number | null {
    const flag = this.flagLaps;
    const timed = this.finalLaps;
    return flag !== null && timed !== null ? Math.min(flag, timed) : (flag ?? timed);
  }

  /** Someone has taken the chequered flag: every car still running finishes on its next line crossing */
  get flagOut(): boolean {
    if (this.lapClock.finishTimeS !== null) return true;
    for (const r of this.remote.values()) if (r.finishTimeS !== null && !r.dnf) return true;
    return false;
  }

  /** The start procedure at host time `hostNowMs`; call once per frame with the current host clock */
  frame(hostNowMs: number): MultiplayerRaceFrame {
    const now = this.frameAt(hostNowMs);
    const prev = this.latestFrame;
    let f = now;
    if (prev) {
      const order = FRAME_PHASE_ORDER[now.phase] - FRAME_PHASE_ORDER[prev.phase];
      // The clock stepped back past a phase change: stay where the start had got to (racing stays racing)
      if (order < 0) f = { ...prev };
      else if (order === 0) {
        // Same phase: hold the lights, the countdown and the race time until the clock catches up again
        f = {
          phase: now.phase,
          lightsOn: Math.max(now.lightsOn, prev.lightsOn),
          countdownS: Math.min(now.countdownS, prev.countdownS),
          raceTimeS: Math.max(now.raceTimeS, prev.raceTimeS),
        };
      }
    }
    this.latestFrame = f;
    return f;
  }

  private frameAt(hostNowMs: number): MultiplayerRaceFrame {
    const sinceLights = hostNowMs - this.start.lightsStartHostMs;
    if (sinceLights < 0) return { phase: "countdown", lightsOn: 0, countdownS: -sinceLights / 1000, raceTimeS: 0 };
    if (hostNowMs < this.lightsOutHostMs) {
      return {
        phase: "lights",
        lightsOn: Math.min(5, 1 + Math.floor(sinceLights / LIGHT_INTERVAL_MS)),
        countdownS: 0,
        raceTimeS: 0,
      };
    }
    return { phase: "racing", lightsOn: 0, countdownS: 0, raceTimeS: (hostNowMs - this.lightsOutHostMs) / 1000 };
  }

  /** Contact with other players this frame: never on the grid, and not on the opening lap with `ghost_lap1` or `protected` */
  collisionsActive(frame: MultiplayerRaceFrame): boolean {
    if (frame.phase !== "racing" || this.start.collisions === "off") return false;
    if (this.start.collisions === "on") return true;
    return this.openingLapDone(this.lapClock.distM);
  }

  /**
   * A car at race distance `distM` is past the opening lap's ghost: over the line once, or OPENING_LAP_GHOST_MAX_M into
   * a lap longer than that (Le Mans), where a whole ghosted lap would be most of a short race (`inOpeningLapGhost`)
   */
  openingLapDone(distM: number): boolean {
    return !inOpeningLapGhost(distM, this.lapLengthM);
  }

  /** The race's rule ghosts the opening lap (`ghost_lap1`, `protected`): no car touches another until both are past it */
  get ghostsOpeningLap(): boolean {
    return ghostsOpeningLap(this.start.collisions);
  }

  /** The fair-play rule of an open race (collision rule 'protected'), applied on top of `collisionsActiveWith` */
  readonly guard: ContactGuard | null;
  /** Pairs still overlapping when the opening lap's ghost ends stay apart until clear (`ClearHold`); null with `on`/`off` */
  readonly clearHold: ClearHold | null;

  /**
   * Contact with one other player this frame. With `ghost_lap1` and `protected` (open races) both cars must be past the
   * opening lap (`openingLapDone`); after it `protected` keeps `ContactGuard` on parked/wrong-way hazards and rams.
   */
  collisionsActiveWith(frame: MultiplayerRaceFrame, peerId: string): boolean {
    if (frame.phase !== "racing" || this.start.collisions === "off") return false;
    // Race control's ghosts (and cars it put out of the race) touch nobody, and nobody touches them
    if (this.stewards.ghosted(peerId, frame.raceTimeS) || this.stewards.ghosted(this.localPeerId, frame.raceTimeS)) return false;
    // polish:B a car that has taken the flag neither takes nor gives contact
    if (this.lapClock.finishTimeS !== null || (this.remote.get(peerId)?.finishTimeS ?? null) !== null) return false;
    if (this.lappedPair(this.localPeerId, this.lapClock.distM, peerId)) return false;
    if (this.start.collisions === "on") return true;
    const other = this.remote.get(peerId);
    return other !== undefined && this.openingLapDone(this.lapClock.distM) && this.openingLapDone(other.distM);
  }

  /**
   * Contact between two other cars this frame, as `collisionsActiveWith` judges it between the player and one: a room's
   * host for its AI car `a` and a player `b` (each guest judges its own car and the AI car the same way)
   */
  collisionsActiveBetween(frame: MultiplayerRaceFrame, a: string, b: string): boolean {
    if (frame.phase !== "racing" || this.start.collisions === "off") return false;
    if (this.stewards.ghosted(a, frame.raceTimeS) || this.stewards.ghosted(b, frame.raceTimeS)) return false;
    const ra = this.remote.get(a);
    const rb = this.remote.get(b);
    if ((ra?.finishTimeS ?? null) !== null || (rb?.finishTimeS ?? null) !== null) return false;
    if (ra && this.lastSeenS.has(a) && this.lappedPair(a, ra.distM, b)) return false;
    if (this.start.collisions === "on") return true;
    if (!ra || !rb) return false;
    return this.openingLapDone(ra.distM) && this.openingLapDone(rb.distM);
  }

  /**
   * Car `a` (at race distance `distA`) and the other player `b` are a lapped car and the car lapping it, close on the
   * road: they pass through each other until they are apart (lapped-ghost.ts). Never for a car not heard from yet
   */
  private lappedPair(a: string, distA: number, b: string): boolean {
    const other = this.remote.get(b);
    if (!other || !this.lastSeenS.has(b)) return false;
    return this.lappedGhosts.ghosted(a, distA, b, other.distM, this.lapLengthM);
  }

  /**
   * The race rules for the player's overtaking aids apply: through the lights and the race, not in the countdown and
   * not after the player's flag (as an AI race's `raceRulesActive`). From the latest frame().
   */
  get raceRulesActive(): boolean {
    const phase = this.latestFrame?.phase;
    return (phase === "lights" || phase === "racing") && this.lapClock.finishTimeS === null;
  }

  /** Race control's call at a detection point for the player's car: within 1 s of the car ahead, and for DRS once the leader has done two laps */
  detectionEarnedFor(sim: Pick<SimulatorCar, "overtakingRules">): boolean {
    const rules = sim.overtakingRules;
    if (!rules) return false;
    return earnedAtDetection({ rules, gapAheadS: this.gapAheadOnRoadS(), leaderLapsCompleted: this.leaderLapsCompleted() });
  }

  /** A remote car that is out of the running for the gaps: finished, retired, or silent for this race too long */
  private outOfRunning(r: RacerProgress, raceTimeS: number): boolean {
    return r.finishTimeS !== null || !!r.dnf || raceTimeS - (this.lastSeenS.get(r.id) ?? 0) > NO_SHOW_DNF_S;
  }

  /**
   * Time to the car directly ahead of the player on the road (s), a lapped car or one a lap up included: the time
   * since it passed this point. Null when there is none.
   */
  private gapAheadOnRoadS(): number | null {
    const raceTimeS = this.latestFrame?.raceTimeS ?? 0;
    const others = [...this.remote.values()].filter((r) => !this.outOfRunning(r, raceTimeS));
    const ahead = carAheadOnRoad(this.lapClock.distM, others, this.lapLengthM);
    if (!ahead) return null;
    return this.splitTimer.gapS(raceTimeS, ahead.car.id, ahead.passedHereAtDistM) ?? ahead.roadGapM / Math.max(5, this.playerSpeedMs);
  }

  /** Race laps the leader has completed (retired cars left out) */
  private leaderLapsCompleted(): number {
    let lead = this.lapClock.distM;
    for (const r of this.remote.values()) if (!r.dnf && r.distM > lead) lead = r.distM;
    return Math.max(0, Math.floor(lead / this.lapLengthM));
  }

  /**
   * The player's finish, once at the flag and again every few seconds until the official result has it (a socket
   * that was down at the flag loses the first), a few times at most. A room's host files it in its own book.
   */
  private reportFinish(raceTimeS: number): void {
    const clock = this.lapClock;
    if (clock.finishTimeS === null) return;
    this.finishReport ??= {
      type: "finish",
      id: this.start.id,
      timeS: clock.finishTimeS,
      penaltyS: this.totalPenaltyS,
      laps: clock.finishLaps ?? this.lapCap,
      bestLapMs: clock.bestLapMs,
      ...(this.selfDisqualified ? { dq: true } : {}),
      ...(this.trackLimitStrikes > 0 ? { tl: Math.min(99, this.trackLimitStrikes) } : {}),
    };
    if (this.book) {
      // Not once the result is final: the host is then home after the close, and filing it would only resend the result
      if (!this.book.reports[this.localPeerId] && !this.book.final) this.takeFinish(this.localPeerId, this.finishReport);
      return;
    }
    const heard = this.official?.rows.some((r) => r.peer === this.localPeerId && r.timeS !== null) ?? false;
    if (heard || this.finishSends >= FINISH_SENDS || raceTimeS - this.finishSentS < FINISH_RESEND_S) return;
    this.finishSends++;
    this.finishSentS = raceTimeS;
    this.onFinish?.(this.finishReport);
  }

  /** A room's host: keeps the finishes in a result book and sends the official result with `send` */
  collectResults(send: (result: ResultMessage) => void): void {
    this.book = newResultBook(this.start);
    this.sendResult = send;
  }

  /** A room's host: a car's finish report (the player's own as well); refused when implausible, the first stands */
  takeFinish(peerId: string, finish: FinishMessage): void {
    const book = this.book;
    if (!book) return;
    const raceTimeS = this.latestFrame?.raceTimeS ?? 0;
    if (book.reports[peerId] || book.final) {
      // Its report is in already: the result again, as an answer
      if (this.official) this.sendResult?.(this.official);
      return;
    }
    const sentState = peerId === this.localPeerId || this.lastSeenS.has(peerId);
    // No lap is driven at more than 360 km/h on average
    if (finishProblem(book, peerId, finish, { minLapS: this.lapLengthM / 100, raceTimeS, sentState }) !== null) return;
    addFinish(book, peerId, finish, raceTimeS * 1000);
    this.steward?.finished(peerId);
    // What the car still owes is judged now, before its result: the last car home makes the result final at once
    if (this.sendDirector) this.directorJudge(raceTimeS, 0);
    this.publishResult(raceTimeS);
  }

  /** A room's host: one of its AI cars is out of the race (wrecked): DNF, and in for the close */
  retireCar(peerId: string): void {
    const book = this.book;
    if (!book || book.final || !retireCar(book, peerId)) return;
    this.steward?.finished(peerId);
    if (book.firstFinishMs !== null) this.publishResult(this.latestFrame?.raceTimeS ?? 0);
  }

  /** A race control call from the race server or the room's host (or this host's own steward) */
  applyStewardCall(call: StewardCall, replay = false): void {
    this.callLog.set(call.n, call);
    // (one sent again to a player who came in late is from when it was made: never news, and never sends a car anywhere)
    this.stewards.apply(call, replay ? call.atS : (this.latestFrame?.raceTimeS ?? 0), replay);
    // Sent back to the pits: the host's count of a pit lane visit starts once the car has left the one it is put in
    if (call.kind === "pits" && !replay && this.book) {
      this.serving.placeInPit(call.peer);
      this.stops.placeInPit(call.peer);
    }
    if (call.peer !== this.localPeerId) return;
    if (call.kind === "drive_through" || call.kind === "stop_go") {
      const laps = Math.max(0, Math.floor(this.lapClock.distM / this.lapLengthM));
      this.ownToServe.set(call.n, { kind: call.kind, seconds: call.seconds ?? 0, byLaps: laps + (call.withinLaps ?? DRIVE_THROUGH_LAPS) });
      this.fixServeLaps();
    } else if (call.kind === "served" || call.kind === "cleared") {
      if (call.clears === undefined) this.ownToServe.clear();
      else this.ownToServe.delete(call.clears);
    } else if (call.kind === "dq" || (call.kind === "time_penalty" && call.reason === "unserved" && call.clears !== undefined)) {
      if (call.kind === "dq") this.ownToServe.clear();
      else this.ownToServe.delete(call.clears!);
    }
  }

  /**
   * A private room's host with race control on (the room's `stewards` rule): runs it on the host's clock, applying
   * its calls here and sending them to every guest with `send`. Its penalties go into this host's result book
   */
  runStewards(send: (call: StewardCall) => void, exempt: Iterable<string> = []): void {
    if (!this.book) return;
    this.steward = new RaceSteward(
      this.start.id,
      this.start.grid,
      {
        enforce: true,
        judgeContact: true,
        autoModeration: true,
        blueFlags: true,
        lapLengthM: this.lapLengthM,
        ghostOpeningLap: this.ghostsOpeningLap,
        ghostAll: this.start.collisions === "off",
      },
      this.lightsOutHostMs,
    );
    // A room's AI cars: judged, so the blame for a contact lands right, but never called
    this.steward.setExempt(exempt);
    this.sendCall = send;
    this.stewardPresent = new Set(this.start.grid);
  }

  /** The host runs race control */
  get stewardHost(): boolean {
    return this.steward !== null;
  }

  /** The host's race control: a car's state as it arrived (`hostMs` on the host's clock) */
  stewardIngest(peerId: string, pkt: StatePacketLike, hostMs: number): void {
    this.steward?.ingest(peerId, pkt, hostMs);
  }

  /** The host's race control: a contact report (a guest's, or the host's own car's) */
  stewardContact(from: string, other: string, t: number, closingMs: number, hostMs: number): void {
    this.steward?.report(from, other, t, closingMs, hostMs);
  }

  /** The host's race control, once a frame: its calls applied and sent, its penalties into the book */
  stewardTick(hostMs: number): void {
    const steward = this.steward;
    if (!steward) return;
    for (const peer of this.stewardPresent) {
      if (!this.present.has(peer) && peer !== this.localPeerId) steward.left(peer, hostMs);
    }
    for (const peer of this.present) if (!this.stewardPresent.has(peer) && this.start.grid.includes(peer)) steward.back(peer);
    this.stewardPresent = new Set([...this.present, this.localPeerId]);
    const calls = steward.tick(hostMs);
    // Kept for the results file, without the cars' samples around each one
    for (const inc of steward.drainIncidents()) {
      this.incidentLog.push({
        n: inc.n,
        atS: inc.atS,
        kind: inc.kind,
        a: inc.a,
        ...(inc.b ? { b: inc.b } : {}),
        points: { ...inc.points },
        calls: inc.calls.map((c) => ({ peer: c.peer, kind: c.kind, reason: c.reason, ...(c.seconds !== undefined ? { seconds: c.seconds } : {}) })),
        applied: inc.applied,
      });
    }
    if (calls.length === 0) return;
    for (const call of calls) {
      this.applyStewardCall(call);
      this.sendCall?.(call);
    }
    this.updateTally();
  }

  /** Race control's and the race director's calls for each car into the result book, the result sent again if it changed */
  private updateTally(): void {
    const book = this.book;
    if (!book || book.final) return;
    const steward = this.steward;
    let changed = false;
    const added = new Map<string, number>();
    for (const { peer, seconds } of this.directorTime.values()) added.set(peer, (added.get(peer) ?? 0) + seconds);
    for (const { peer, seconds } of this.rescindedS.values()) added.set(peer, (added.get(peer) ?? 0) - seconds);
    for (const peer of book.grid) {
      changed =
        setStewardTally(book, peer, {
          penaltyS: Math.max(0, (steward?.penaltyS(peer) ?? 0) + (added.get(peer) ?? 0)),
          dq: (steward?.disqualified(peer) ?? false) || this.directorDq.has(peer),
          out: steward?.removed(peer) ?? false,
        }) || changed;
    }
    if (changed && book.firstFinishMs !== null) this.publishResult(this.latestFrame?.raceTimeS ?? 0);
  }

  /**
   * A private room's host as race director, race control on or off: its calls (directorCall) are applied here and
   * sent to everyone with `send`; its penalties go into this host's result book
   */
  runDirector(send: (call: StewardCall) => void): void {
    if (!this.book) return;
    this.sendDirector = send;
  }

  /** This client is the race director (a private room's host keeping the book) */
  get directorHost(): boolean {
    return this.sendDirector !== null;
  }

  /**
   * The race director calls a car by hand: a warning, a time penalty (added at the flag), a drive-through or a
   * stop-go (served in the pit lane within DRIVE_THROUGH_LAPS laps), back to the pits, a disqualification, a penalty
   * taken back, or a message (with `all`, to everyone: `peer` is then this host's own id). Null when this client isn't
   * the race director, the car isn't on the grid, there is nothing to take back, or the result is final
   */
  directorCall(peer: string, action: DirectorAction): StewardCall | null {
    const book = this.book;
    if (!book || !this.sendDirector || book.final) return null;
    const toAll = action.kind === "message" && action.all === true;
    if (!toAll && !book.grid.includes(peer)) return null;
    const atS = this.latestFrame?.raceTimeS ?? 0;
    const base = { reason: "race_director" as const, peer: toAll ? this.localPeerId : peer, atS };
    let call: StewardCall;
    switch (action.kind) {
      case "time_penalty": {
        const seconds = Math.round(Math.min(DIRECTOR_MAX_PENALTY_S, Math.max(0, action.seconds)));
        if (seconds === 0) return null;
        call = { n: this.nextDirectorN(), kind: "time_penalty", ...base, seconds };
        this.directorTime.set(call.n, { peer, seconds });
        break;
      }
      case "drive_through":
      case "stop_go": {
        if (this.directorDq.has(peer) || book.reports[peer]) return null;
        const seconds = action.kind === "stop_go" ? Math.round(Math.min(60, Math.max(1, action.seconds))) : 0;
        call = { n: this.nextDirectorN(), kind: action.kind, ...base, ...(seconds ? { seconds } : {}), withinLaps: DRIVE_THROUGH_LAPS };
        this.serving.issue(peer, call.n, action.kind, seconds, this.lapsDoneOf(peer));
        break;
      }
      case "clear": {
        const cleared = this.clearable(peer).filter((c) => action.n === undefined || c.n === action.n);
        if (cleared.length === 0) return null;
        for (const c of cleared) {
          this.clearedCalls.add(c.n);
          if (c.kind === "drive_through" || c.kind === "stop_go") this.serving.clear(peer, c.n);
          else if (this.directorTime.has(c.n)) this.directorTime.delete(c.n);
          else this.rescindedS.set(c.n, { peer, seconds: c.seconds ?? 0 });
        }
        call = { n: this.nextDirectorN(), kind: "cleared", ...base, ...(action.n !== undefined ? { clears: action.n } : {}) };
        break;
      }
      case "message":
        call = { n: this.nextDirectorN(), kind: "message", ...base, text: action.text, ...(toAll ? { all: true as const } : {}) };
        break;
      case "dq":
        call = { n: this.nextDirectorN(), kind: "dq", ...base };
        this.directorDq.add(peer);
        this.serving.clear(peer);
        break;
      default:
        call = { n: this.nextDirectorN(), kind: action.kind, ...base };
    }
    this.applyStewardCall(call);
    this.sendDirector(call);
    if (call.kind === "time_penalty" || call.kind === "dq" || call.kind === "cleared") this.updateTally();
    return call;
  }

  private nextDirectorN(): number {
    return DIRECTOR_CALL_BASE + ++this.directorCount;
  }

  /** Laps a car has completed, as this client sees it */
  private lapsDoneOf(peer: string): number {
    const distM = peer === this.localPeerId ? this.lapClock.distM : (this.remote.get(peer)?.distM ?? 0);
    return Math.max(0, Math.floor(distM / this.lapLengthM));
  }

  /**
   * The calls settled since: served, taken back, or turned into time or a disqualification when not served. From the
   * calls alone, so every screen (a race director's who is not the host too) works them out the same
   */
  private settledCalls(): Set<number> {
    const settled = new Set<number>(this.clearedCalls);
    const calls = [...this.callLog.values()];
    for (const c of calls) {
      if (c.kind === "served" || (c.reason === "unserved" && c.clears !== undefined)) settled.add(c.clears!);
      else if (c.kind === "cleared") {
        if (c.clears !== undefined) settled.add(c.clears);
        else for (const d of calls) if (d.peer === c.peer && d.atS <= c.atS && d.n !== c.n && PENALTY_KINDS.has(d.kind)) settled.add(d.n);
      }
    }
    return settled;
  }

  /** A car's penalties the race director can still take back: time penalties, drive-throughs and stop-gos not served */
  clearable(peer: string): StewardCall[] {
    const settled = this.settledCalls();
    return [...this.callLog.values()].filter((c) => c.peer === peer && !settled.has(c.n) && PENALTY_KINDS.has(c.kind)).sort((a, b) => a.atS - b.atS || a.n - b.n);
  }

  /** Drive-throughs and stop-gos still to serve, by car (laps left: the host's count; elsewhere from the call) */
  toServe(): Map<string, { n: number; kind: "drive_through" | "stop_go"; seconds: number; lapsLeft: number | null }[]> {
    const settled = this.settledCalls();
    const hostView = new Map<number, number>();
    for (const [peer, list] of this.serving.all()) {
      const laps = this.lapsDoneOf(peer);
      for (const p of list) hostView.set(p.n, Math.max(0, p.issuedLaps + p.withinLaps - laps));
    }
    const out = new Map<string, { n: number; kind: "drive_through" | "stop_go"; seconds: number; lapsLeft: number | null }[]>();
    for (const c of this.callLog.values()) {
      if ((c.kind !== "drive_through" && c.kind !== "stop_go") || settled.has(c.n) || this.stewards.isOut(c.peer)) continue;
      const list = out.get(c.peer) ?? [];
      list.push({ n: c.n, kind: c.kind, seconds: c.seconds ?? 0, lapsLeft: hostView.get(c.n) ?? null });
      out.set(c.peer, list);
    }
    return out;
  }

  /** Every race control call this race (race control's own and the race director's), in the order they came */
  allCalls(): StewardCall[] {
    return [...this.callLog.values()].sort((a, b) => a.atS - b.atS || a.n - b.n);
  }

  /** The cars in running order as last shown (peer ids; this client's own car among them when it races) */
  runningOrder(): string[] {
    return [...this.lastOrder];
  }

  /**
   * The race director's work for the frame, on the room's host: drive-throughs and stop-gos served, missed (a
   * disqualification) or turned into time at the flag
   */
  directorTick(hostMs: number): void {
    const book = this.book;
    if (!book || !this.sendDirector || book.final) return;
    const frame = this.frame(hostMs);
    if (frame.phase !== "racing") return;
    const t = frame.raceTimeS;
    const dtS = this.servingAtS === null ? 0 : Math.max(0, Math.min(0.25, t - this.servingAtS));
    this.servingAtS = t;
    this.directorJudge(t, dtS);
  }

  /** The director's judging of every car at race time `t`, `dtS` on from the last: penalties served, stops made, and at the flag what is still owed */
  private directorJudge(t: number, dtS: number): void {
    const book = this.book;
    if (!book || !this.sendDirector) return;
    const L = this.lapLengthM;
    const cars: ServingCar[] = [];
    if (!this.spectating && book.grid.includes(this.localPeerId)) {
      cars.push({
        id: this.localPeerId,
        laps: Math.max(0, Math.floor(this.lapClock.distM / L)),
        speedMs: this.playerSpeedMs,
        inPit: this.playerInPit,
        finished: this.lapClock.finishTimeS !== null,
        out: this.stewards.isOut(this.localPeerId),
      });
    }
    for (const r of this.remote.values()) {
      // A car gone from the room (its page reloaded, its connection down) keeps what it has to serve until it is back
      if (!this.present.has(r.id)) continue;
      const f = this.flagState.get(r.id);
      cars.push({
        id: r.id,
        laps: Math.max(0, Math.floor(r.distM / L)),
        speedMs: r.speedMs,
        inPit: f?.pit === true,
        finished: r.finishTimeS !== null || book.reports[r.id] !== undefined,
        out: !!r.dnf || this.stewards.isOut(r.id),
      });
    }
    let tally = false;
    for (const e of this.serving.tick(cars, dtS)) {
      const base = { reason: "race_director" as const, peer: e.peer, atS: t, clears: e.n };
      let call: StewardCall;
      if (e.kind === "served") {
        call = { n: this.nextDirectorN(), kind: "served", ...base };
        // That visit to the pit lane was the penalty's: no mandatory stop
        this.stops.servedPenalty(e.peer);
      }
      else if (e.kind === "missed") {
        call = { n: this.nextDirectorN(), kind: "dq", ...base, reason: "unserved" };
        this.directorDq.add(e.peer);
        tally = true;
      } else {
        call = { n: this.nextDirectorN(), kind: "time_penalty", ...base, reason: "unserved", seconds: e.seconds };
        this.directorTime.set(call.n, { peer: e.peer, seconds: e.seconds });
        tally = true;
      }
      this.applyStewardCall(call);
      this.sendDirector(call);
    }
    // Mandatory pit stops not made by the flag: time on the car (a warning when the room's penalties are off)
    for (const e of this.stops.tick(cars, dtS)) {
      if (e.kind !== "missed") continue;
      const penalties = this.start.rules?.penalties !== false;
      const call: StewardCall = penalties
        ? { n: this.nextDirectorN(), kind: "time_penalty", reason: "mandatory_stop", peer: e.peer, atS: t, seconds: e.seconds }
        : { n: this.nextDirectorN(), kind: "warning", reason: "mandatory_stop", peer: e.peer, atS: t };
      if (penalties) {
        this.directorTime.set(call.n, { peer: e.peer, seconds: e.seconds });
        tally = true;
      }
      this.applyStewardCall(call);
      this.sendDirector(call);
    }
    if (tally) this.updateTally();
  }

  /** Pit stops every car has to make in this race (the room's rule, as the circuit and the race's laps allow) */
  get pitStopsRequired(): number {
    return this.stops.required;
  }

  /**
   * The race director asks for a flag over the race (on the room's host): the new flag for the lobby, or null when it
   * changes nothing. An early chequered flag ends the race at the end of the leader's lap
   */
  showFlag(request: RaceFlagRequest): RaceFlagState | null {
    if (!this.book || !this.sendDirector || this.book.final) return null;
    const frame = this.latestFrame;
    if (!frame || frame.phase !== "racing") return null;
    const next = nextFlag(this.flagJudge.current, request, this.start.id, frame.raceTimeS, this.leaderLapsCompleted());
    if (!next) return null;
    this.setRaceFlag(next);
    return next;
  }

  /** The race's flag, from the host's lobby (or this host's own director) */
  setRaceFlag(flag: RaceFlagState | null | undefined): void {
    const f = flag && flag.id === this.start.id ? flag : null;
    const was = this.flagJudge.current;
    this.flagJudge.set(f);
    if (f) this.flagKinds.set(f.n, f.kind);
    if (f?.kind === "chequered" && f.laps !== undefined && this.flagLaps === null) {
      this.flagLaps = f.laps;
      if (this.book) chequerBook(this.book, f.laps);
    }
    if (f && f.n !== was?.n) this.announceFlag(f);
  }

  /** Race time as of the last frame (s from lights out; 0 before) */
  get raceTimeS(): number {
    return this.latestFrame?.raceTimeS ?? 0;
  }

  /** The race's flag as it stands now */
  get raceFlag(): RaceFlagState | null {
    return this.flagJudge.current;
  }

  /**
   * One frame of the player's own judging under the race's flag: too fast under a full-course yellow, a virtual
   * safety car or a red flag for long enough is a time penalty (`FLAG_PENALTY_S`), with its finish
   */
  flagTick(dtS: number, speedMs: number, ownKmh: number, judged: boolean): void {
    const frame = this.latestFrame;
    if (!frame || frame.phase !== "racing") return;
    const judging = judged && !this.watchingOnly && this.lapClock.finishTimeS === null && this.stewards.selfOut === null;
    const added = this.flagJudge.tick({ dtS, raceTimeS: frame.raceTimeS, speedMs, ownKmh, inPit: this.playerInPit, judged: judging });
    const view = this.flagJudge.view();
    const now = view.now;
    if (added > 0 && (now.kind === "fcy" || now.kind === "vsc" || now.kind === "red")) {
      this.flagPenalty(now.kind, tx(now.kind === "vsc" ? "game.raceFlags.vscDelta" : now.kind === "red" ? "game.raceFlags.redSpeeding" : "game.raceFlags.fcySpeeding"));
    }
    const paceMs = now.kind === "vsc" ? (view.targetKmh ?? 0) / 3.6 : (now.limitKmh ?? RED_LIMIT_KMH) / 3.6;
    const due = this.passJudge.tick({
      raceTimeS: frame.raceTimeS,
      now,
      paceMs,
      ownDistM: this.lapClock.distM,
      ownInPit: this.playerInPit,
      judged: judging,
      cars: this.passCars(),
    });
    for (const o of due) this.flagPenalty("pass", tx("game.raceFlags.passNotGivenBack", { car: o.code }));
  }

  /**
   * A penalty the car's own judging found under the flag: race control's call, made by the host (this host's own car
   * makes it here). With the room's penalties off, a warning
   */
  private flagPenalty(why: FlagPenaltyWhy, detail: string): void {
    const n = this.flagJudge.current?.n;
    if (this.start.rules?.penalties === false || n === undefined) {
      this.announceLocal("warning", tx("game.raceControl.warning"), detail);
      return;
    }
    if (this.directorHost) this.flagCall(this.localPeerId, why, n);
    else this.onFlagPenalty?.({ n, why });
  }

  /** The other cars as the player's pass judging sees them */
  private passCars(): PassCar[] {
    const out: PassCar[] = [];
    for (const r of this.remote.values()) {
      const f = this.flagState.get(r.id);
      out.push({
        id: r.id,
        code: r.code,
        distM: r.distM,
        speedMs: r.speedMs,
        inPit: f?.pit === true,
        out: r.finishTimeS !== null || r.dnf === true || f?.stale === true || this.stewards.isOut(r.id),
      });
    }
    return out;
  }

  /**
   * The room's host: a car's penalty under flag number `n` from its own judging (or the host's own car's), made race
   * control's call: a time penalty the race director can take back. Null when the race has no such flag (or not of
   * that kind), the car isn't racing, penalties are off, or the car has reported too many
   */
  flagCall(peer: string, why: FlagPenaltyWhy, n: number): StewardCall | null {
    const book = this.book;
    const frame = this.latestFrame;
    if (!book || book.final || !this.sendDirector || !frame || frame.phase !== "racing") return null;
    if (this.start.rules?.penalties === false || !book.grid.includes(peer) || book.reports[peer] || this.directorDq.has(peer)) return null;
    const kind = this.flagKinds.get(n);
    if (!kind || (why === "pass" ? kind !== "fcy" && kind !== "vsc" : kind !== why)) return null;
    const count = this.flagCallsBy.get(peer) ?? 0;
    if (count >= MAX_FLAG_CALLS) return null;
    this.flagCallsBy.set(peer, count + 1);
    const reason = why === "vsc" ? "vsc" : why === "red" ? "red_flag" : why === "pass" ? "neutral_pass" : "fcy";
    const call: StewardCall = { n: this.nextDirectorN(), kind: "time_penalty", reason, peer, atS: frame.raceTimeS, seconds: FLAG_PENALTY_S };
    this.directorTime.set(call.n, { peer, seconds: FLAG_PENALTY_S });
    this.applyStewardCall(call);
    this.sendDirector(call);
    this.updateTally();
    return call;
  }

  /** The player's own penalties so far (s), its own judging's (race control's are the host's, in its book) */
  get totalPenaltyS(): number {
    return this.penaltyS + this.carriedPenaltyS;
  }

  /** The race is past its lights out (or its rolling start's formation) at host time `hostMs` */
  underWay(hostMs: number): boolean {
    return hostMs >= this.lightsOutHostMs;
  }

  /**
   * This client took the race up after it started, with a car on its grid (its page was reloaded): the car waits off
   * the road, unseen, for the host's record of it (`takeRejoinRecord`)
   */
  beginRejoin(): void {
    if (!this.spectating) this.rejoin = { state: "waiting" };
  }

  /** Waiting to be back in the race: the car is held off the road and sends nothing */
  get rejoinWaiting(): boolean {
    return this.rejoin !== null && this.rejoin.state !== "done";
  }

  /** The host's record of the car, for a rejoin (multiplayer-sync.ts `resume`) */
  takeRejoinRecord(car: RejoinRecord): void {
    if (this.rejoin?.state === "waiting") this.rejoin = { state: "ready", car };
  }

  /** Once, when the host's record is in: the car goes to its pit box (drive-session.ts), then `resumeAt` */
  takeRejoin(): RejoinRecord | null {
    return this.rejoin?.state === "ready" ? this.rejoin.car : null;
  }

  /**
   * Puts the car back in the race at track position `sMeters` (its pit box) at race time `raceTimeS`, from the host's
   * record: the race distance there that is no further on than where it had got to (a pit box on the lap still ahead
   * is a lap back; before the line on the opening lap it starts from the pit lane), its laps, best lap and own time
   * penalties, and the laps left for its drive-throughs and stop-gos
   */
  resumeAt(sMeters: number, raceTimeS: number, car: RejoinRecord): void {
    const L = this.lapLengthM;
    const fromLine = sMeters > L / 2 ? sMeters - L : sMeters;
    const distM = car.dist <= fromLine ? fromLine : car.dist - ((((car.dist - sMeters) % L) + L) % L);
    this.lapClock.resume(sMeters, distM, raceTimeS, car.laps, car.best);
    this.passJudge.reset();
    this.carriedPenaltyS = car.pen;
    this.rejoin = { state: "done", serve: car.serve };
    this.fixServeLaps();
    this.announceLocal("info", tx("game.raceControl.rejoined"), tx("game.raceControl.rejoinedDetail", { lap: this.lapClock.lapsDone + 1 }));
  }

  /** The player's drive-throughs and stop-gos as the host counts their laps left (after a rejoin) */
  private fixServeLaps(): void {
    if (this.rejoin?.state !== "done") return;
    const laps = Math.max(0, Math.floor(this.lapClock.distM / this.lapLengthM));
    for (const { n, laps: left } of this.rejoin.serve) {
      const own = this.ownToServe.get(n);
      if (own) own.byLaps = laps + left;
    }
  }

  /**
   * The host: its record of a car whose player took the race up again (`rejoin`), or null when it can't come back:
   * not on the grid, finished, out of the race, or the result final. From then on the car has to leave the pit lane
   * before a pit lane visit serves anything
   */
  rejoinRecord(peer: string): RejoinRecord | null {
    const book = this.book;
    if (!book || book.final || peer === this.localPeerId || !this.start.grid.includes(peer)) return null;
    const r = this.remote.get(peer);
    if (!r || r.finishTimeS !== null || book.reports[peer] || r.dnf || this.stewards.isOut(peer) || this.directorDq.has(peer)) return null;
    const lapsDone = this.lapsDoneOf(peer);
    const logged = this.lapLog.laps(peer);
    const laps: (number | null)[] = [];
    for (let n = 1; n <= lapsDone; n++) laps.push(logged.find((l) => l.lap === n)?.ms ?? null);
    this.serving.placeInPit(peer);
    this.stops.placeInPit(peer);
    const stops = this.stops.stopsOf(peer);
    return {
      dist: this.lastSeenS.has(peer) ? Math.round(r.distM * 10) / 10 : 0,
      laps,
      best: r.bestLapMs,
      pen: r.penaltyS ?? 0,
      serve: this.serving.of(peer).map((p) => ({ n: p.n, laps: Math.max(0, p.issuedLaps + p.withinLaps - lapsDone) })),
      ...(stops > 0 ? { stops } : {}),
    };
  }

  private announceFlag(f: RaceFlagState): void {
    const raceTimeS = this.latestFrame?.raceTimeS ?? 0;
    const now = flagNow(f, raceTimeS);
    if (now.ending) {
      const ending = f.kind === "vsc" ? "game.raceFlags.vscEnding" : f.kind === "red" ? "game.raceFlags.redEnding" : "game.raceFlags.fcyEnding";
      this.announceLocal("green", tx(ending), tx("game.raceFlags.greenIn", { seconds: Math.round(now.greenInS ?? 0) }));
      return;
    }
    switch (f.kind) {
      case "fcy":
        this.announceLocal("yellow", tx("game.raceFlags.fcy"), tx("game.raceFlags.fcyDetail", { kmh: f.limitKmh ?? 80 }));
        break;
      case "vsc":
        this.announceLocal("yellow", tx("game.raceFlags.vsc"), tx("game.raceFlags.vscDetail"));
        break;
      case "red":
        this.announceLocal("penalty", tx("game.raceFlags.red"), tx("game.raceFlags.redDetail"));
        break;
      case "chequered":
        this.announceLocal("info", tx("game.raceFlags.chequered"), tx("game.raceFlags.chequeredDetail", { laps: f.laps ?? 0 }));
        break;
      case "green":
        this.announceLocal("green", tx("game.raceFlags.green"));
        break;
    }
  }

  /** What the player's car is under now, for the HUD */
  private flagStatus(raceTimeS: number): RaceStatus["raceFlag"] {
    const flag = this.flagJudge.current;
    if (!flag) return undefined;
    const now = flagNow(flag, raceTimeS);
    const view: FlagJudgeView = this.flagJudge.view();
    if (now.kind === "green" && now.sinceS > 4) return undefined;
    return {
      kind: now.kind,
      ending: now.ending || undefined,
      greenInS: now.greenInS,
      limitKmh: now.limitKmh,
      laps: flag.kind === "chequered" ? flag.laps : undefined,
      deltaS: now.kind === "vsc" ? view.deltaS : undefined,
      targetKmh: view.targetKmh,
      graceS: view.graceS > 0 ? view.graceS : undefined,
      speeding: view.speeding || undefined,
    };
  }

  /**
   * The race director's flag on the status: its own field, a virtual safety car as an AI race's (every HUD layout
   * shows its delta), a full-course yellow and a red flag as a yellow, and the player's penalties to serve
   */
  private flagFields(raceTimeS: number): Partial<RaceStatus> {
    const raceFlag = this.flagStatus(raceTimeS);
    const out: Partial<RaceStatus> = {};
    if (raceFlag) out.raceFlag = raceFlag;
    if (raceFlag?.kind === "vsc") {
      out.vsc = { phase: raceFlag.ending ? "ending" : "deployed", deltaS: raceFlag.deltaS ?? 0, graceS: raceFlag.graceS ?? 0, speedKmh: raceFlag.targetKmh ?? 0 };
    }
    if (raceFlag?.kind === "fcy" || raceFlag?.kind === "red") out.yellow = true;
    const toServe = this.spectating ? undefined : this.toServeStatus();
    if (toServe) out.toServe = toServe;
    // A place taken under the yellow or safety car, to give back
    const owed = this.spectating ? null : this.passJudge.first();
    if (owed) {
      const remainingS = Math.max(0, owed.dueS - raceTimeS);
      out.giveBack = { code: owed.code, double: false, remainingS, progress: Math.min(1, Math.max(0, 1 - remainingS / GIVE_BACK_S)) };
    }
    return out;
  }

  /** The player's drive-throughs and stop-gos to serve, for the HUD */
  private toServeStatus(): RaceStatus["toServe"] {
    if (this.ownToServe.size === 0) return undefined;
    const laps = Math.max(0, Math.floor(this.lapClock.distM / this.lapLengthM));
    const [first] = [...this.ownToServe.entries()].sort((a, b) => a[0] - b[0]);
    const [, p] = first;
    return { kind: p.kind, seconds: p.seconds || undefined, lapsLeft: Math.max(0, p.byLaps - laps), more: this.ownToServe.size - 1 || undefined };
  }

  /** The race director's calls this race, first first */
  directorCalls(): StewardCall[] {
    return [...this.callLog.values()].filter((c) => c.n > DIRECTOR_CALL_BASE).sort((a, b) => a.n - b.n);
  }


  /**
   * A room's host who stepped out after its own flag while others still race (endMpRace): the book, race control and
   * the result go on without the host's car, from the frame loop with the race's cars as they arrive. False once the
   * result is final, or when this client keeps no book
   */
  keepBook(hostMs: number, peers: readonly InterpolatedPeerState[]): boolean {
    const book = this.book;
    if (!book || book.final) return false;
    const frame = this.frame(hostMs);
    if (frame.phase !== "racing") return true;
    this.ingestPeers(peers, frame.raceTimeS);
    this.stewardTick(hostMs);
    this.directorTick(hostMs);
    if (resultDue(book, frame.raceTimeS * 1000)) this.publishResult(frame.raceTimeS);
    return !book.final;
  }

  /** A room's host: makes the result final when it is due, and sends it */
  private publishResult(raceTimeS: number): void {
    const book = this.book;
    if (!book) return;
    if (resultDue(book, raceTimeS * 1000)) book.final = true;
    const L = this.lapLengthM;
    const result = resultMessage(book, (peer) => {
      const distM = peer === this.localPeerId ? this.lapClock.distM : this.remote.get(peer)?.distM;
      // A car still behind the line on the grid has done no lap, not -1
      return distM === undefined ? undefined : { distM, laps: Math.max(0, Math.floor(distM / L)) };
    });
    this.official = result;
    this.sendResult?.(result);
  }

  /** What the results file needs besides the classification: every car's laps, race control's calls and incidents */
  exportLog(): {
    results: { results: RaceResultEntry[]; final: boolean; official: boolean; totalLaps: number | null } | null;
    laps: Map<string, LoggedLap[]>;
    calls: StewardCall[];
    incidents: IncidentRecord[];
  } {
    const laps = new Map<string, LoggedLap[]>();
    for (const peer of this.lapLog.peers()) laps.set(peer, this.lapLog.laps(peer));
    laps.set(this.localPeerId, this.lapClock.completed().map((l) => ({ lap: l.lap, ms: l.ms, valid: l.valid })));
    return { results: this.lastResults, laps, calls: [...this.callLog.values()], incidents: [...this.incidentLog] };
  }

  /** The official result from the race server or the room's host; a final one is never replaced by a provisional one */
  applyResult(result: ResultMessage): void {
    if (result.id !== this.start.id || (this.official?.final && !result.final)) return;
    this.official = result;
  }

  /** The official classification, in this game's terms: names and colours from the field, gaps from the times */
  private officialResults(field: readonly RacerProgress[], official: ResultMessage): RaceResultEntry[] {
    const byId = new Map(field.map((r) => [r.id, r]));
    const ordered = official.rows.map((row): RacerProgress => {
      const known = byId.get(row.peer);
      return {
        id: row.peer,
        code: known?.code ?? "DRV",
        name: known?.name ?? "Driver",
        color: known?.color ?? "#8E96AA",
        isPlayer: row.peer === this.localPeerId,
        distM: known?.distM ?? row.laps * this.lapLengthM,
        speedMs: 0,
        // The row's time has the penalties in
        finishTimeS: row.timeS === null ? null : row.timeS - row.penaltyS,
        penaltyS: row.penaltyS,
        finishLaps: row.timeS === null ? undefined : row.laps,
        bestLapMs: row.bestLapMs ?? known?.bestLapMs ?? null,
        dnf: row.dnf,
        dq: row.dq,
        dnfReason: row.dnf
          ? row.dq && !row.timeS && this.stewards.isOut(row.peer)
            ? "race_control"
            : (known?.dnfReason ?? (row.dq ? undefined : official.final ? "time_limit" : undefined))
          : undefined,
        grid: row.grid - 1,
      };
    });
    return withGridPositions(classify(ordered, this.lapLengthM, this.lapCap, official.final), ordered);
  }

  /** Local Race Control penalty notices (rolling-start speeding, jump starts) surfaced immediately in MP HUD */
  private localFeed: { expiresAtS: number; msg: RaceControlFeedMessage }[] = [];
  private localFeedSeq = 0;

  /** Records a local Race Control penalty banner shown immediately in the multiplayer HUD feed */
  announceLocalPenalty(seconds: number, detail: string): void {
    this.announceLocal("penalty", tx("game.raceControl.yourPenalty", { seconds }), detail);
  }

  /** A note of this client's own on the race control feed */
  announceInfo(text: string, detail?: string): void {
    this.announceLocal("info", text, detail);
  }

  /** A race control message of this client's own on the feed (a flag, a penalty it judged itself) */
  private announceLocal(kind: RaceControlFeedMessage["kind"], text: string, detail?: string): void {
    const nowS = this.latestFrame?.raceTimeS ?? 0;
    this.localFeedSeq++;
    this.localFeed.unshift({
      expiresAtS: nowS + 8,
      msg: { id: 200_000 + this.localFeedSeq, kind, text, ...(detail ? { detail } : {}) },
    });
    if (this.localFeed.length > 4) this.localFeed.length = 4;
  }

  /** Race control's messages for the player now, naming cars by their codes in this race */
  private raceControlFeed(raceTimeS: number, field: readonly RacerProgress[]): RaceStatus["raceControl"] {
    const codes = new Map(field.map((r) => [r.id, r.code]));
    const local = this.localFeed.filter((e) => raceTimeS <= e.expiresAtS).map((e) => e.msg);
    const lap1 = this.openingLapNotice(raceTimeS) ?? this.openingLapEndNotice(raceTimeS);
    const feed = [...local, ...(lap1 ? [lap1] : []), ...this.stewards.feed(raceTimeS, (peer) => codes.get(peer) ?? normalizeDriverCode(undefined, undefined, peer))];
    return feed.length > 0 ? feed.slice(0, 2) : undefined;
  }

  /**
   * "Lap 1: no contact", for the first OPENING_LAP_NOTICE_S of a race whose rule ghosts the opening lap (from lights
   * out, or from the start of a rolling start's formation, which the ghost covers too). Not for a spectator, and not
   * for a player race control ghosts anyway (its own notice says so)
   */
  private openingLapNotice(raceTimeS: number): RaceControlFeedMessage | null {
    if (!this.ghostsOpeningLap || this.spectating || raceTimeS > OPENING_LAP_NOTICE_S) return null;
    if (this.stewards.ghosted(this.localPeerId, raceTimeS)) return null;
    const capped = this.lapLengthM > OPENING_LAP_GHOST_MAX_M;
    return {
      id: OPENING_LAP_NOTICE_ID,
      kind: "info",
      text: tx("game.raceControl.openingLapGhost"),
      detail: capped
        ? tx("game.raceControl.openingLapGhostDetailKm", { km: OPENING_LAP_GHOST_MAX_M / 1000 })
        : tx("game.raceControl.openingLapGhostDetail"),
    };
  }

  /** The player's car was last seen inside the opening lap's ghost (only then is leaving it news) */
  private inOpeningGhost = false;
  /** Race time the player's car left the opening lap's ghost (s); null before, and for a car never seen inside it */
  private openingGhostEndedS: number | null = null;

  /**
   * The end of the opening lap's ghost, for the player's own car: "Contact on in 3" (2, 1) over its last seconds at
   * the car's speed (`openingLapGhostCountdown`), then "Contact on" for OPENING_LAP_END_NOTICE_S. Two cars touch once
   * both are past it, so a car is told when its own ghost ends. Not for a spectator, a car waiting to come back, one
   * that has finished, or one race control ghosts anyway; a car first seen past the ghost (back after a reload) is
   * told nothing
   */
  private openingLapEndNotice(raceTimeS: number): RaceControlFeedMessage | null {
    if (!this.ghostsOpeningLap || this.spectating || this.rejoinWaiting || this.lapClock.finishTimeS !== null) return null;
    const distM = this.lapClock.distM;
    if (inOpeningLapGhost(distM, this.lapLengthM)) {
      this.inOpeningGhost = true;
      this.openingGhostEndedS = null;
    } else if (this.inOpeningGhost) {
      this.inOpeningGhost = false;
      this.openingGhostEndedS = raceTimeS;
    }
    if (this.stewards.ghosted(this.localPeerId, raceTimeS)) return null;
    if (this.inOpeningGhost) {
      const seconds = openingLapGhostCountdown(distM, this.playerSpeedMs, this.lapLengthM);
      if (seconds === null) return null;
      return {
        id: OPENING_LAP_END_NOTICE_ID,
        kind: "info",
        text: tx("game.raceControl.openingLapGhostEnding", { seconds }),
        detail: tx("game.raceControl.openingLapGhostEndingDetail"),
      };
    }
    if (this.openingGhostEndedS === null || raceTimeS - this.openingGhostEndedS > OPENING_LAP_END_NOTICE_S) return null;
    return {
      id: OPENING_LAP_END_NOTICE_ID,
      kind: "info",
      text: tx("game.raceControl.openingLapGhostEnded"),
      detail: tx("game.raceControl.openingLapGhostEndedDetail"),
    };
  }

  /**
   * The driver retires the car (the recovery prompt's Retire and watch): out of the race, not finished, for `reason`
   * (what broke, or `damage`). It says so with its next state packets (`progress().ret`), a room's host books it as it
   * books a wrecked AI car, and this player watches the rest. Nothing once the car has finished or is out already
   */
  retire(reason: DnfReason = "damage"): boolean {
    if (this.spectating || this.localRetired || this.lapClock.finishTimeS !== null) return false;
    this.localRetired = { atS: this.latestFrame?.raceTimeS ?? 0, reason };
    this.retireCar(this.localPeerId);
    return true;
  }

  /** The driver retired the car: it is no longer driven, and the player watches */
  get selfRetired(): boolean {
    return this.localRetired !== null;
  }

  /** Race time the car was retired at (s); null while it races */
  get retiredAtS(): number | null {
    return this.localRetired?.atS ?? null;
  }

  /** No car of this player's is racing: a spectator, or a driver who retired */
  private get watchingOnly(): boolean {
    return this.spectating || this.localRetired !== null;
  }

  /** What this client reports with its state packets */
  progress(): PeerRaceProgress {
    return {
      id: this.start.id,
      dist: Math.round(this.lapClock.distM * 10) / 10,
      fin: this.lapClock.finishTimeS,
      laps: this.lapClock.finishLaps ?? undefined,
      best: this.lapClock.bestLapMs,
      last: this.lapClock.lastLapMs,
      pen: this.totalPenaltyS || undefined,
      cmp: this.compound,
      ...(this.timeLimitS !== null && (this.latestFrame?.raceTimeS ?? 0) >= this.timeLimitS ? { tu: this.lapClock.lapsDoneAt(this.timeLimitS) } : {}),
      ...(this.localRetired ? { ret: 1 as const } : {}),
    };
  }

  /** Takes the remote racers' latest reported progress (only for this race) at race time `raceTimeS` */
  ingestPeers(peers: readonly InterpolatedPeerState[], raceTimeS = 0): void {
    for (const p of peers) {
      if (!p.race || p.race.id !== this.start.id) continue;
      const existing = this.remote.get(p.peerId);
      this.lastSeenS.set(p.peerId, raceTimeS);
      // Its laps: at the flag no more than its laps then, so the cool-down lap is not booked
      const lapsRun = Math.floor(p.race.dist / this.lapLengthM);
      this.lapLog.note(p.peerId, p.race.fin !== null && p.race.laps !== undefined ? Math.min(lapsRun, p.race.laps) : lapsRun, p.race.last, raceTimeS);
      const name = p.name ?? existing?.name ?? normalizeDriverCode(p.driverCode, undefined, p.peerId);
      const code = normalizeDriverCode(p.driverCode, name, p.peerId);
      this.remote.set(p.peerId, {
        id: p.peerId,
        code,
        name,
        color: p.teamColorHex,
        isPlayer: false,
        // Where it is drawn: its race distance as reported, moved on as far as it is drawn ahead of that packet
        distM: p.race.dist + (p.race.fin === null ? (p.aheadM ?? 0) : 0),
        speedMs: p.speedKmh / 3.6,
        finishTimeS: p.race.fin,
        finishLaps: p.race.fin !== null ? p.race.laps : undefined,
        grid: existing?.grid ?? this.start.grid.indexOf(p.peerId),
        bestLapMs: p.race.best,
        lastLapMs: p.race.last ?? null,
        penaltyS: p.race.pen ?? 0,
        compound: p.race.cmp,
        // Retired when the classification closed, or by its driver's own word: that stands even if its packets come back
        dnf: existing?.dnf || (p.race.ret === 1 && p.race.fin === null) || undefined,
        dnfReason: existing?.dnfReason ?? (p.race.ret === 1 && p.race.fin === null ? "damage" : undefined),
      });
      // A room's host books a car its driver retired, as it books a wrecked AI car
      if (p.race.ret === 1 && p.race.fin === null) this.retireCar(p.peerId);
      if (p.race.tu !== undefined) this.lapsAtTimeUpSaid.set(p.peerId, p.race.tu);
      this.flagState.set(p.peerId, {
        hazard: p.hazard === true,
        pit: p.inPit === true,
        off: p.offTrack === true,
        stale: p.stale === true || p.desync === true,
      });
    }
  }

  /**
   * The player's blue flag and the lapped car it is catching, once a frame, from every car's race distance as drawn:
   * nothing in the formation, in the pit lane, after the flag or out of the race. Cars not heard from, finished or out,
   * stale, in the pit lane, off the track or hazards by their own word flag nobody
   */
  private judgeBlueFlags(frame: MultiplayerRaceFrame, field: readonly RacerProgress[], playerFinished: boolean): void {
    const t = frame.raceTimeS;
    const dtS = this.blueFlagsAtS === null ? 0 : Math.max(0, Math.min(0.25, t - this.blueFlagsAtS));
    this.blueFlagsAtS = t;
    const active = frame.phase === "racing" && !playerFinished && !this.playerInPit && !this.rollingFormation && this.stewards.selfOut === null;
    const rivals: BlueFlagRival[] = [];
    for (const r of field) {
      if (r.isPlayer) continue;
      const f = this.flagState.get(r.id);
      const exempt = !f || f.stale || f.pit || f.off || f.hazard || r.finishTimeS !== null || !!r.dnf || this.stewards.isOut(r.id);
      rivals.push({ id: r.id, distM: r.distM, speedMs: r.speedMs, exempt });
    }
    this.blueFlags.update(dtS, { distM: this.lapClock.distM, speedMs: this.playerSpeedMs }, rivals, this.lapLengthM, active);
  }

  status(frame: MultiplayerRaceFrame, playerSpeedMs: number): RaceStatus {
    this.playerSpeedMs = playerSpeedMs;
    // A timed race's lap count once its time is up, also while the player's car stands (paused, frozen, or out)
    if (this.timeLimitS !== null && frame.phase === "racing") this.lapsToRun(frame.raceTimeS);
    const me: RacerProgress = {
      id: this.localPeerId,
      code: this.identity.code,
      name: this.identity.name,
      color: this.identity.color,
      isPlayer: true,
      distM: this.lapClock.distM,
      speedMs: playerSpeedMs,
      finishTimeS: this.lapClock.finishTimeS,
      bestLapMs: this.lapClock.bestLapMs,
      lastLapMs: this.lapClock.lastLapMs,
      penaltyS: this.totalPenaltyS,
      compound: this.compound,
      finishLaps: this.lapClock.finishLaps ?? undefined,
      grid: this.gridSlot,
      ...(this.localRetired ? { dnf: true, dnfReason: this.localRetired.reason } : {}),
    };
    // A remote car gone from the lobby (its player left or dropped) is out unless it already finished; it comes back
    // if it is in the lobby again, until the classification closes
    const remote = [...this.remote.values()].map((r) => {
      // Not heard from yet: on the grid, placed against this car's own grid spot by grid order (a guess at a fixed
      // distance would put a car ahead of the one in front of it on another screen)
      const placed = this.lastSeenS.has(r.id) ? r : { ...r, distM: this.lapClock.startDistM + (this.gridSlot - (r.grid ?? this.start.grid.length)) * 8 };
      if (!r.dnf && frame.phase === "racing" && r.finishTimeS === null && this.retired.has(r.id)) return { ...placed, dnf: true, dnfReason: "damage" as const };
      return !r.dnf && frame.phase === "racing" && r.finishTimeS === null && !this.present.has(r.id)
        ? { ...placed, dnf: true, dnfReason: "disconnected" as const }
        : placed;
    });
    // Watching: the field is the other cars, without this client's own (it has none on the road)
    const field = this.resolveFieldCodes(this.spectating ? remote : [me, ...remote]);
    const meResolved = this.spectating ? null : field[0];
    const L = this.lapLengthM;
    if (frame.phase === "racing") {
      this.gaps.record(frame.raceTimeS, field.map((r) => r.distM));
      for (const r of field) this.splitTimer.record(r.id, frame.raceTimeS, r.distM);
    }
    const ordered = raceOrder(field, L);
    this.lastOrder = ordered.map((r) => r.id);
    const winner = ordered[0];
    let gapFloor = 0;
    let prevGap = 0;
    const standings: RaceStandingEntry[] = ordered.map((r, i) => {
      let gap = 0;
      if (frame.phase === "racing" && i > 0) {
        const rt = classifiedTimeS(r);
        const wt = classifiedTimeS(winner);
        if (rt !== null && wt !== null) {
          gap = Math.max(0, rt - wt);
        } else {
          const splitGap = this.splitTimer.gapS(frame.raceTimeS, winner.id, r.distM);
          const distBehindM = Math.max(0, winner.distM - r.distM);
          if (splitGap !== null && (splitGap > 0 || distBehindM < 0.5)) {
            gap = splitGap;
          } else if (distBehindM > 0) {
            // Leader has no checkpoint yet behind this car (e.g. grid launch): derive from distance over pace
            // so separated cars don't collapse to simultaneous +0.0 gaps
            const refSpeedMs = Math.max(8, r.speedMs, winner.speedMs * 0.5);
            gap = distBehindM / refSpeedMs;
          }
        }
        gapFloor = Math.max(gapFloor, gap);
      }
      const intervalS = i > 0 ? Math.max(0, gapFloor - prevGap) : undefined;
      prevGap = gapFloor;
      return {
        driverCode: r.code,
        teamColorHex: r.color,
        isPlayer: r.isPlayer,
        lap: Math.max(1, Math.min(this.lapCap, Math.floor(r.distM / L) + 1)),
        gapToLeaderS: gapFloor,
        intervalS,
        name: r.name,
        finished: r.finishTimeS !== null,
        retired: r.dnf || undefined,
        dnfReason: r.dnfReason,
        bestLapMs: r.bestLapMs,
        lastLapMs: r.lastLapMs ?? null,
        trackS: lapPositionM(r.distM, L),
        raceDistM: r.distM,
        compound: r.compound,
        penaltyS: r.penaltyS || undefined,
        ...(isRoomAiId(r.id) ? { ai: true } : {}),
        ...((r.isPlayer ? this.playerInPit : this.flagState.get(r.id)?.pit) && r.finishTimeS === null && !r.dnf ? { inPit: true } : {}),
        ...(this.stewards.isOut(r.id) && !r.dnf ? { retired: true } : {}),
        peerId: r.id,
      };
    });
    const playerFinished = !this.spectating && me.finishTimeS !== null;
    if (!this.watchingOnly) this.judgeBlueFlags(frame, field, playerFinished);
    const codeOf = (id: string | null) => (id === null ? undefined : field.find((r) => r.id === id)?.code);
    const closeS = this.timeLimitS !== null ? timedCloseS(winner?.bestLapMs) : undefined;
    if (!this.finalResults && playerFinished && classificationClosed(ordered, frame.raceTimeS, closeS)) {
      // The classification closes: the cars out now stay out, and the result is kept as it stands
      for (const r of remote) {
        const kept = this.remote.get(r.id);
        if (r.dnf && kept) {
          kept.dnf = true;
          kept.dnfReason ??= r.dnfReason;
        }
      }
      this.finalResults = withGridPositions(classify(ordered, L, this.lapCap, true), ordered);
    }
    if (playerFinished) this.reportFinish(frame.raceTimeS);
    // A room's host: the result turns final when everyone is in, or 90 s after the first finish
    if (this.book && !this.book.final && frame.phase === "racing" && resultDue(this.book, frame.raceTimeS * 1000)) this.publishResult(frame.raceTimeS);
    // The official result once there is one (the player's own classification until then, and if none ever comes)
    const official = this.official;
    const officialResults = official && (playerFinished || official.final || this.watchingOnly) ? this.officialResults(field, official) : null;
    const officialPlace = officialResults?.findIndex((r) => r.isPlayer) ?? -1;
    const damageStatus = damageStatusOf(this.damage);
    let rollingStatus: RaceStatus["rollingFormation"] = undefined;
    if (frame.phase === "racing" && this.rollingFormation) {
      const poleId = this.start.grid[0];
      const pole = poleId === this.localPeerId ? me : (remote.find((r) => r.id === poleId) ?? ordered[0]);
      if (!pole || pole.dnf || pole.distM >= 0 || frame.raceTimeS >= this.rollingMaxWaitS) {
        this.rollingFormation = false;
        this.rollingStageOrder = 0;
        this.rollingDistanceToLineM = 0;
      } else {
        this.rollingDistanceToLineM = Math.max(0, -pole.distM);
        const step = rollingFormationStep(this.rollingDistanceToLineM, pole.speedMs, this.rollingPaceMs, this.rollingStageOrder);
        this.rollingStageOrder = step.stageOrder;
        rollingStatus = {
          paceMs: this.rollingPaceMs,
          stage: step.stage,
          countdown: step.countdown,
          limiterActive: false,
          distanceToLineM: Math.round(this.rollingDistanceToLineM),
        };
      }
    }
    // A room's AI drivers carry their tag in the results, by the codes they race under here
    const aiCodes = new Set(field.filter((r) => isRoomAiId(r.id)).map((r) => r.code));
    const tagAi = (rows: RaceResultEntry[] | undefined) => (rows && aiCodes.size > 0 ? rows.map((r) => (aiCodes.has(r.driverCode) ? { ...r, ai: true } : r)) : rows);
    const results = tagAi(
      officialResults ?? this.finalResults ?? (playerFinished ? withGridPositions(classify(ordered, L, this.lapCap, false), ordered) : undefined),
    );
    const resultsFinal = officialResults ? official?.final === true : this.finalResults !== null;
    const totalLaps = this.timeLimitS === null ? this.start.laps : (this.finalLaps ?? undefined);
    this.lastResults = results ? { results, final: resultsFinal, official: officialResults !== null, totalLaps: totalLaps ?? null } : null;
    return {
      phase: frame.phase === "racing" ? (playerFinished ? "finished" : "racing") : "lights",
      lightsOn: frame.lightsOn,
      countdownS: frame.phase === "countdown" ? frame.countdownS : undefined,
      rollingFormation: rollingStatus,
      qualifying: this.qualifyingRows,
      position: officialPlace >= 0 && playerFinished ? officialPlace + 1 : meResolved ? ordered.indexOf(meResolved) + 1 : 0,
      fieldSize: ordered.length,
      lap: Math.max(1, Math.min(this.lapCap, Math.floor(me.distM / L) + 1)),
      // A timed race: its lap count once the time is up, and the time left until then
      totalLaps,
      ...(this.timeLimitS !== null
        ? { timeLimitS: this.timeLimitS, timeLeftS: frame.phase === "racing" ? Math.max(0, this.timeLimitS - frame.raceTimeS) : this.timeLimitS }
        : {}),
      standings,
      results,
      resultsFinal,
      resultsOfficial: officialResults !== null,
      multiplayer: true,
      ...(this.aiRivalsOnly ? { aiRivalsOnly: true } : {}),
      damage: damageStatus,
      raceControl: frame.phase === "racing" ? this.raceControlFeed(frame.raceTimeS, field) : undefined,
      blueFlag: codeOf(this.blueFlags.blueFlag),
      blueFlagWarn: (this.blueFlags.blueFlag !== null && this.blueFlags.warned) || undefined,
      lappedAhead: codeOf(this.blueFlags.lappedAhead),
      splits: frame.phase === "racing" && !this.watchingOnly ? this.playerSplits.compute(this.splitTimer, frame.raceTimeS, ordered) : undefined,
      ...(frame.phase === "racing" ? { ...this.flagFields(frame.raceTimeS), raceTimeS: frame.raceTimeS } : {}),
      // (a driver who retired watches as a spectator does, with its own car in the standings as retired)
      ...(this.watchingOnly ? { spectating: true } : {}),
    };
  }
}
