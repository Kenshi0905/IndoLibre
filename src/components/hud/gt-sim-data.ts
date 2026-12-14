import type { Band3, CarTelemetry, PitTelemetry, RaceControlFeedMessage, RaceStandingEntry, RaceStatus, TrackLimitsStatus } from "@/types/f1";
import { predictedLapMs, referenceLapS, wrapLap } from "./third-party-data";
import { directorFlagBanner } from "@/lib/net/steward/race-flags";

/**
 * The readings of the ACC-Like layout (styles/GtSimHud.tsx), laid out as a GT3 sim's race screen: the relative list
 * round the player, the gap trends, the fuel estimate, the predicted lap, the race-message queue and the tyre colour
 * bands. Pure (no React, no DOM, no words), so scripts/verify/verify-gt-sim-hud.ts checks them headlessly.
 *
 * The HUD publishes at 30 Hz: what runs every frame here fills objects it already has instead of making new ones.
 */

/* ------------------------------------------------------------------------------------------------------------------ */
/* The relative list: the cars nearest the player on the road                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

/** One row of the relative list (or of the standings drawn in the same rows) */
export interface RelativeRow {
  /** False for an empty slot: fewer cars that side of the player than the list has rows for */
  used: boolean;
  code: string;
  /** The multiplayer name, else undefined (the code stands for the driver) */
  name: string | undefined;
  isPlayer: boolean;
  /** Race position, 1 = leading */
  position: number;
  /** Time to the car on the road (s): + ahead of the player, − behind, 0 for the player */
  gapS: number;
  /** Laps the car is ahead of (+, lapping the player) or behind (−, lapped by the player) in the race */
  lapsAhead: number;
  inPit: boolean;
  color: string;
}

/**
 * The name a list row prints beside the car's code: the driver's name, or nothing where there is none or it only
 * repeats the code (an AI field's drivers go by their codes), so a row never reads "NYA NYA"
 */
export function rowName(code: string, name: string | undefined): string {
  const n = name?.trim() ?? "";
  return n && n.toUpperCase() !== code.trim().toUpperCase() ? n : "";
}

const emptyRow = (): RelativeRow => ({ used: false, code: "", name: undefined, isPlayer: false, position: 0, gapS: 0, lapsAhead: 0, inPit: false, color: "" });

function fillRow(row: RelativeRow, e: RaceStandingEntry, position: number, gapS: number, lapsAhead: number, inPit: boolean): void {
  row.used = true;
  row.code = e.driverCode;
  row.name = e.name;
  row.isPlayer = e.isPlayer;
  row.position = position;
  row.gapS = gapS;
  row.lapsAhead = lapsAhead;
  row.inPit = inPit;
  row.color = e.teamColorHex;
}

/**
 * The relative list's rows, kept from frame to frame: `perSide` cars ahead on the road (the furthest first), the
 * player, then `perSide` behind (the nearest first), always `2 · perSide + 1` rows with the player in the middle. A
 * side with fewer cars leaves its outer rows empty, so the list keeps its height and the player their row.
 *
 * The gap is the road distance at the reference lap's average speed, as a relative board reads; a lapping or lapped
 * car is listed by where it is on the road, with its laps up or down. Without track positions it falls back to the
 * running order's gaps. Retired and finished cars leave the list; a car in the pit lane stays, marked.
 */
export class RelativeBoard {
  readonly rows: RelativeRow[];
  // The nearest cars each side as standings indices and gaps, sorted nearest first; reused every frame
  private readonly aheadIdx: number[];
  private readonly aheadGap: number[];
  private readonly aheadLaps: number[];
  private readonly behindIdx: number[];
  private readonly behindGap: number[];
  private readonly behindLaps: number[];
  private nAhead = 0;
  private nBehind = 0;

  constructor(readonly perSide = 3) {
    this.rows = Array.from({ length: perSide * 2 + 1 }, emptyRow);
    this.aheadIdx = new Array<number>(perSide).fill(0);
    this.aheadGap = new Array<number>(perSide).fill(0);
    this.aheadLaps = new Array<number>(perSide).fill(0);
    this.behindIdx = new Array<number>(perSide).fill(0);
    this.behindGap = new Array<number>(perSide).fill(0);
    this.behindLaps = new Array<number>(perSide).fill(0);
  }

  /** Index of the player's row */
  get playerRow(): number {
    return this.perSide;
  }

  /**
   * Fills the rows from this frame's standings. `playerInPit`: the player is in the pit lane (the session's own
   * reading, which the standings may not carry for the player). Returns false (every row empty) outside a race.
   */
  update(t: Pick<CarTelemetry, "race" | "bestLapTimeMs" | "lastLapTimeMs">, lengthM: number, playerInPit = false): boolean {
    for (const r of this.rows) r.used = false;
    this.nAhead = 0;
    this.nBehind = 0;
    const standings = t.race?.standings;
    if (!standings?.length) return false;
    let meI = -1;
    for (let i = 0; i < standings.length; i++) if (standings[i].isPlayer) meI = i;
    if (meI < 0) return false;
    const me = standings[meI];
    const lapS = referenceLapS(t);
    const onRoad = me.trackS !== undefined && lengthM > 0;
    for (let i = 0; i < standings.length; i++) {
      const e = standings[i];
      if (i === meI || e.retired || e.finished || e.dq) continue;
      let gapS: number;
      let laps: number;
      if (onRoad && e.trackS !== undefined) {
        const dS = wrapLap(e.trackS - me.trackS!, lengthM);
        gapS = (dS / lengthM) * lapS;
        laps = e.raceDistM !== undefined && me.raceDistM !== undefined ? Math.round((e.raceDistM - me.raceDistM - dS) / lengthM) : e.lap - me.lap;
      } else {
        gapS = me.gapToLeaderS - e.gapToLeaderS;
        laps = 0;
      }
      if (gapS > 0) this.insert(true, i, gapS, laps);
      else this.insert(false, i, -gapS, laps);
    }
    const p = this.perSide;
    // Ahead: the furthest of those kept at the top, the nearest just above the player
    for (let k = 0; k < this.nAhead; k++) {
      const i = this.aheadIdx[k];
      fillRow(this.rows[p - 1 - k], standings[i], i + 1, this.aheadGap[k], this.aheadLaps[k], Boolean(standings[i].inPit));
    }
    fillRow(this.rows[p], me, meI + 1, 0, 0, playerInPit || Boolean(me.inPit));
    for (let k = 0; k < this.nBehind; k++) {
      const i = this.behindIdx[k];
      fillRow(this.rows[p + 1 + k], standings[i], i + 1, -this.behindGap[k], this.behindLaps[k], Boolean(standings[i].inPit));
    }
    return true;
  }

  /** Keeps the `perSide` nearest cars on one side, nearest first (an insertion into a short sorted list) */
  private insert(ahead: boolean, index: number, dist: number, laps: number): void {
    const idx = ahead ? this.aheadIdx : this.behindIdx;
    const gap = ahead ? this.aheadGap : this.behindGap;
    const lap = ahead ? this.aheadLaps : this.behindLaps;
    let n = ahead ? this.nAhead : this.nBehind;
    let k = n;
    while (k > 0 && gap[k - 1] > dist) k--;
    if (k >= this.perSide) return;
    for (let j = Math.min(n, this.perSide - 1); j > k; j--) {
      idx[j] = idx[j - 1];
      gap[j] = gap[j - 1];
      lap[j] = lap[j - 1];
    }
    idx[k] = index;
    gap[k] = dist;
    lap[k] = laps;
    n = Math.min(this.perSide, n + 1);
    if (ahead) this.nAhead = n;
    else this.nBehind = n;
  }
}

/**
 * The standings drawn in the same rows: the whole order when it fits, else the leader and a run of cars round the
 * player (the player kept in view). Gaps are to the leader or to the car ahead (`gaps`), as the timing tower's setting
 * says; the player's own row reads 0. Rows past the field stay empty.
 */
export function fillStandingsRows(rows: RelativeRow[], race: Pick<RaceStatus, "standings"> | undefined, gaps: "interval" | "leader", playerInPit = false): boolean {
  for (const r of rows) r.used = false;
  const st = race?.standings;
  if (!st?.length) return false;
  const n = rows.length;
  let me = 0;
  for (let i = 0; i < st.length; i++) if (st[i].isPlayer) me = i;
  // The leader, then n − 1 cars round the player (the whole field when it fits)
  let start = 0;
  if (st.length > n && n >= 3) {
    const span = n - 1;
    start = Math.max(1, me - Math.floor((span - 1) / 2));
    start = Math.min(start, st.length - span);
  }
  let row = 0;
  const put = (i: number) => {
    const e = st[i];
    const gap = e.isPlayer ? 0 : gaps === "leader" ? e.gapToLeaderS : (e.intervalS ?? 0);
    fillRow(rows[row++], e, i + 1, gap, 0, e.isPlayer ? playerInPit || Boolean(e.inPit) : Boolean(e.inPit));
  };
  if (start > 0) put(0);
  for (let i = start; i < st.length && row < n; i++) put(i);
  return true;
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Gap trends                                                                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

export type GapTrend = "closing" | "opening" | "steady";

interface TrendState {
  refAbs: number;
  refAtMs: number;
  side: number;
  laps: number;
  trend: GapTrend;
}

/**
 * Whether the gap to each car is shrinking or growing: the change in its size over at least `windowMs`, as a rate (s of
 * gap per s), with a dead band so a steady gap reads steady. A car that changes side (a pass), changes lap or goes
 * unseen for a while starts again from steady.
 */
export class GapTrends {
  private readonly state = new Map<string, TrendState>();

  constructor(
    readonly windowMs = 1000,
    /** Gap change per second below which the gap reads steady */
    readonly deadBand = 0.02,
  ) {}

  update(code: string, gapS: number, nowMs: number, lapsAhead = 0): GapTrend {
    const side = gapS > 0 ? 1 : gapS < 0 ? -1 : 0;
    const abs = Math.abs(gapS);
    const s = this.state.get(code);
    if (!s) {
      this.state.set(code, { refAbs: abs, refAtMs: nowMs, side, laps: lapsAhead, trend: "steady" });
      return "steady";
    }
    if (s.side !== side || s.laps !== lapsAhead || nowMs - s.refAtMs > this.windowMs * 5 || nowMs < s.refAtMs) {
      s.refAbs = abs;
      s.refAtMs = nowMs;
      s.side = side;
      s.laps = lapsAhead;
      s.trend = "steady";
      return "steady";
    }
    const dt = nowMs - s.refAtMs;
    if (dt >= this.windowMs) {
      const rate = (abs - s.refAbs) / (dt / 1000);
      s.trend = rate < -this.deadBand ? "closing" : rate > this.deadBand ? "opening" : "steady";
      s.refAbs = abs;
      s.refAtMs = nowMs;
    }
    return s.trend;
  }

  /** A new run: every trend starts again */
  clear(): void {
    this.state.clear();
  }
}

/**
 * The colour a gap takes, as the player sees it: a car ahead coming back (closing) or a car behind dropping away
 * (opening) is good news; the other way round is bad news. Steady, or the player's own row, is neutral.
 */
export function gapTone(gapS: number, trend: GapTrend): "gain" | "loss" | "neutral" {
  if (trend === "steady" || gapS === 0) return "neutral";
  const ahead = gapS > 0;
  return (trend === "closing") === ahead ? "gain" : "loss";
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Fuel and the predicted lap                                                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Laps of the race still to drive from where the car is, null outside a lap race (or once the player has finished) */
export function raceLapsToGo(race: Pick<RaceStatus, "phase" | "totalLaps" | "lap"> | undefined, trackProgress: number): number | null {
  if (!race || race.phase !== "racing" || !race.totalLaps) return null;
  const progress = Math.min(1, Math.max(0, trackProgress));
  return Math.max(0, race.totalLaps - (race.lap - 1 + progress));
}

export interface FuelEstimate {
  /** Laps the fuel on board lasts at the measured use, null until a lap has been measured */
  lapsLeft: number | null;
  /** Laps of fuel beyond the flag (− short), null outside a lap race or before a lap's use is known */
  marginLaps: number | null;
  /** Fuel still to add to reach the flag (kg, 0 when it reaches), null when unknown */
  shortKg: number | null;
  /** The fuel will not reach the flag, or (outside a race) lasts under a lap */
  short: boolean;
}

/** What the fuel on board does at `perLapKg` with `lapsToGo` laps of the race left (null: not a lap race) */
export function fuelEstimate(fuelKg: number, perLapKg: number | null, lapsToGo: number | null): FuelEstimate {
  const known = perLapKg !== null && perLapKg > 0.01 && fuelKg >= 0;
  const lapsLeft = known ? fuelKg / perLapKg : null;
  const marginLaps = lapsLeft !== null && lapsToGo !== null ? lapsLeft - lapsToGo : null;
  const shortKg = known && lapsToGo !== null ? Math.max(0, lapsToGo * perLapKg - fuelKg) : null;
  const short = marginLaps !== null ? marginLaps < 0 : lapsLeft !== null && lapsLeft < 1;
  return { lapsLeft, marginLaps, shortKg, short };
}

/**
 * The lap the running one is heading for: the best lap plus the live delta. None on the out-lap (no lap is being
 * timed), without a best lap or without a delta.
 */
export function predictedLap(t: Pick<CarTelemetry, "bestLapTimeMs" | "outLap">, deltaS: number | null): number | null {
  if (t.outLap) return null;
  return predictedLapMs(t.bestLapTimeMs, deltaS);
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* The race-message banner                                                                                             */
/* ------------------------------------------------------------------------------------------------------------------ */

export type BannerKind =
  /** A place or time to give back: track limits, or a pass under yellow */
  | "giveBack"
  | "vsc"
  /** Race control has warned the player for ignoring the blue flag */
  | "blueWarn"
  | "blue"
  | "yellow"
  | "doubleYellow"
  /** A track-limits call: warning, penalty, lap deleted, cleared, no further action */
  | "limits"
  /** An excursion being judged: off the track, or back on and under review */
  | "review"
  /** Race control's other calls (investigations, penalties, retirements, information) */
  | "feed"
  /** Boxing on the way in */
  | "boxCall"
  /** A required pit stop still to make */
  | "pitWindow"
  /** The player is catching a car a lap or more down */
  | "lapped";

export type BannerTone = "info" | "caution" | "loss" | "gain" | "neutral";

export interface BannerItem {
  /** Identity: a message (not sticky) has its turn once per key */
  key: string;
  kind: BannerKind;
  tone: BannerTone;
  /** Shown for as long as its state lasts (a flag, the VSC, a give-back); else a message with a turn of its own */
  sticky: boolean;
  /** Higher shows first */
  priority: number;
  /** A message's words as race control gave them (already in the player's language where the game wrote them) */
  text?: string;
  detail?: string;
  /** A car's code (blue flag, lapped car, give-back) */
  code?: string;
  /** The track-limits call or race-control call it carries */
  limitsKind?: NonNullable<TrackLimitsStatus["message"]>["kind"];
  feedKind?: RaceControlFeedMessage["kind"];
  /** Required stops still to make (pit window), and whether the race is nearly run */
  stops?: number;
  urgent?: boolean;
}

/** Priorities: bad news and what the player must act on first; a message beats a standing flag, which comes back after it */
export const BANNER_PRIORITY = {
  giveBack: 100,
  penalty: 90,
  blueWarn: 85,
  vsc: 80,
  limits: 70,
  review: 65,
  feedUrgent: 70,
  feed: 60,
  blue: 48,
  doubleYellow: 47,
  yellow: 46,
  pitWindowUrgent: 42,
  boxCall: 40,
  pitWindow: 20,
  lapped: 10,
} as const;

export interface BannerInput {
  trackLimits: TrackLimitsStatus | undefined;
  offTrack: boolean;
  race:
    | Pick<RaceStatus, "phase" | "totalLaps" | "lap" | "yellow" | "doubleYellow" | "blueFlag" | "blueFlagWarn" | "lappedAhead" | "vsc" | "giveBack" | "raceControl" | "raceFlag">
    | undefined;
  pit: Pick<PitTelemetry, "phase" | "stopsMade" | "stopsRequired"> | undefined;
}

const LIMITS_TONE: Record<NonNullable<TrackLimitsStatus["message"]>["kind"], BannerTone> = {
  warning: "caution",
  final_warning: "caution",
  penalty: "loss",
  disqualified: "loss",
  lap_invalid: "loss",
  cleared: "gain",
  no_advantage: "neutral",
};

const FEED_TONE: Record<RaceControlFeedMessage["kind"], BannerTone> = {
  yellow: "caution",
  green: "gain",
  investigation: "caution",
  penalty: "loss",
  warning: "caution",
  nfa: "neutral",
  retired: "loss",
  info: "neutral",
};

/**
 * Everything the banner could say now, unordered: the standing states (sticky) and the messages race control has out.
 * The live numbers (the VSC delta, the time left to give a place back) are read by the banner as it draws.
 */
export function bannerItems(input: BannerInput): BannerItem[] {
  const out: BannerItem[] = [];
  const { trackLimits: tl, race, pit } = input;
  // A race over: nothing more to say
  if (race?.phase === "finished") return out;
  const p = BANNER_PRIORITY;
  // Owed back: track limits first, else a pass under yellow
  if (tl?.pending?.stage === "give_back") {
    out.push({ key: "giveBack", kind: "giveBack", tone: "caution", sticky: true, priority: p.giveBack });
  } else if (race?.giveBack) {
    out.push({ key: "giveBack", kind: "giveBack", tone: "caution", sticky: true, priority: p.giveBack, code: race.giveBack.code });
  }
  const msg = tl?.message;
  if (msg) {
    const bad = msg.kind === "penalty" || msg.kind === "disqualified";
    out.push({
      key: `limits:${msg.atMs}:${msg.kind}`,
      kind: "limits",
      tone: LIMITS_TONE[msg.kind],
      sticky: false,
      priority: bad ? p.penalty : p.limits,
      text: msg.text,
      detail: msg.detail,
      limitsKind: msg.kind,
    });
  }
  if (tl && tl.pending?.stage !== "give_back" && (input.offTrack || tl.pending)) {
    out.push({ key: "review", kind: "review", tone: "caution", sticky: true, priority: p.review });
  }
  if (race) {
    if (race.vsc) out.push({ key: "vsc", kind: "vsc", tone: "caution", sticky: true, priority: p.vsc });
    if (race.blueFlag) {
      out.push(
        race.blueFlagWarn
          ? { key: "blueWarn", kind: "blueWarn", tone: "loss", sticky: true, priority: p.blueWarn, code: race.blueFlag }
          : { key: "blue", kind: "blue", tone: "info", sticky: true, priority: p.blue, code: race.blueFlag },
      );
    }
    if (race.doubleYellow) out.push({ key: "doubleYellow", kind: "doubleYellow", tone: "caution", sticky: true, priority: p.doubleYellow });
    else if (race.yellow && !directorFlagBanner(race.raceFlag)) out.push({ key: "yellow", kind: "yellow", tone: "caution", sticky: true, priority: p.yellow });
    for (const m of race.raceControl ?? []) {
      const bad = m.kind === "penalty" || m.kind === "retired";
      const urgent = m.kind === "warning" || m.kind === "investigation";
      out.push({
        key: `feed:${m.id}`,
        kind: "feed",
        tone: FEED_TONE[m.kind],
        sticky: false,
        priority: bad ? p.penalty : urgent ? p.feedUrgent : p.feed,
        text: m.text,
        detail: m.detail,
        feedKind: m.kind,
      });
    }
    if (race.lappedAhead) out.push({ key: "lapped", kind: "lapped", tone: "info", sticky: true, priority: p.lapped, code: race.lappedAhead });
  }
  if (pit) {
    if (pit.phase === "approach") out.push({ key: "boxCall", kind: "boxCall", tone: "caution", sticky: true, priority: p.boxCall });
    const stops = pit.stopsRequired - pit.stopsMade;
    if (stops > 0 && pit.phase === "track" && race?.phase === "racing") {
      const urgent = Boolean(race.totalLaps && race.totalLaps - race.lap <= 1);
      out.push({
        key: "pitWindow",
        kind: "pitWindow",
        tone: urgent ? "caution" : "neutral",
        sticky: true,
        priority: urgent ? p.pitWindowUrgent : p.pitWindow,
        stops,
        urgent,
      });
    }
  }
  return out;
}

export interface BannerView {
  /** The item on the banner now, null for none */
  current: BannerItem | null;
  /** Messages waiting for their turn behind it */
  waiting: number;
  /** When the banner next changes on its own (a message's turn ends, a waiting one goes stale), null for never */
  nextChangeMs: number | null;
}

interface Queued {
  item: BannerItem;
  sinceMs: number;
  shownAtMs: number | null;
}

/**
 * One line, one call at a time. A message (not sticky) joins the queue once, in priority order behind the one on
 * show, has the banner for `holdMs`, then gives way; one that waits longer than `maxWaitMs` behind more important
 * calls is dropped, as it would be old news. A standing state (sticky) shows whenever nothing more important is
 * queued, for as long as it lasts. A higher-priority state takes the banner from a lower message, whose turn runs on.
 */
export class BannerQueue {
  private queue: Queued[] = [];
  /** Keys already queued, oldest first: a message race control still lists is not shown twice */
  private readonly seen = new Set<string>();

  constructor(
    readonly holdMs = 4000,
    readonly maxWaitMs = 15_000,
    private readonly keep = 64,
  ) {}

  update(nowMs: number, live: readonly BannerItem[]): BannerView {
    // New messages join behind the one on show, ahead of anything less important
    for (const item of live) {
      if (item.sticky || this.seen.has(item.key)) continue;
      this.seen.add(item.key);
      if (this.seen.size > this.keep) this.seen.delete(this.seen.values().next().value as string);
      let k = this.queue.length;
      while (k > 0 && this.queue[k - 1].shownAtMs === null && this.queue[k - 1].item.priority < item.priority) k--;
      this.queue.splice(k, 0, { item, sinceMs: nowMs, shownAtMs: null });
    }
    // A message whose turn is over, or that went stale waiting, leaves
    this.queue = this.queue.filter((q) => (q.shownAtMs !== null ? nowMs - q.shownAtMs < this.holdMs : nowMs - q.sinceMs < this.maxWaitMs));
    let sticky: BannerItem | null = null;
    for (const item of live) if (item.sticky && (!sticky || item.priority > sticky.priority)) sticky = item;
    const head = this.queue[0] ?? null;
    let current: BannerItem | null = sticky;
    if (head && (!sticky || head.item.priority >= sticky.priority)) {
      if (head.shownAtMs === null) head.shownAtMs = nowMs;
      current = head.item;
    }
    let next: number | null = null;
    for (const q of this.queue) {
      const at = q.shownAtMs !== null ? q.shownAtMs + this.holdMs : q.sinceMs + this.maxWaitMs;
      if (next === null || at < next) next = at;
    }
    const waiting = this.queue.length - (head && current === head.item ? 1 : 0);
    return { current, waiting, nextChangeMs: next };
  }

  /** A new run: nothing queued, nothing remembered */
  clear(): void {
    this.queue = [];
    this.seen.clear();
  }
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Tyre and brake colour bands                                                                                         */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Cold (blue), in the window (green), warm (orange) and hot (red) */
export type HeatBand = "cold" | "ok" | "warm" | "hot";

/** Tread temperature against the compound's window: under it cold, in it ok, up to 10 °C over warm, past that hot */
export function tyreBand(tempC: number, window: readonly [number, number] = [85, 105]): HeatBand {
  const [lo, hi] = window;
  if (!(tempC >= lo)) return "cold";
  if (tempC <= hi) return "ok";
  return tempC <= hi + 10 ? "warm" : "hot";
}

/** Brake disc temperature: cold under 300 °C, working to 850, warm to 950, hot past it */
export function brakeBand(tempC: number): HeatBand {
  if (!(tempC >= 300)) return "cold";
  if (tempC <= 850) return "ok";
  return tempC <= 950 ? "warm" : "hot";
}

/** Hot pressure against the tyre's best: within 0.5 psi ok, under it cold, up to 1.5 over warm, past that hot */
export function pressureBand(psi: number, optimalPsi: number | undefined): HeatBand {
  if (optimalPsi === undefined || !Number.isFinite(optimalPsi)) return "ok";
  const d = psi - optimalPsi;
  if (d < -0.5) return "cold";
  if (d <= 0.5) return "ok";
  return d <= 1.5 ? "warm" : "hot";
}

/** Tread worn (% of the band's tread): under half ok, under three quarters warm, past that hot */
export function wearBand(wornPct: number): HeatBand {
  if (!(wornPct < 75)) return "hot";
  return wornPct < 50 ? "ok" : "warm";
}

/**
 * The wear of each tread band of tyre `i` (FL, FR, RL, RR), left to right as seen from behind, where the telemetry
 * carries it per band; null where it has only the most worn band's (`tireWearPct`)
 */
export function bandWear(t: CarTelemetry, i: number): Band3 | null {
  const perBand = (t as CarTelemetry & { tireBandWearPct?: readonly Band3[] }).tireBandWearPct;
  return perBand?.[i] ?? null;
}

/** The car is on wet-weather tyres */
export const wetCompound = (c: string): boolean => c === "intermediate" || c === "wet";

/* ------------------------------------------------------------------------------------------------------------------ */
/* Fit                                                                                                                */
/* ------------------------------------------------------------------------------------------------------------------ */

/** The layout's blocks at 100 % (px): what the fit keeps apart */
export const GT_SIM_BLOCKS = {
  /** The timing column: the plate over the relative list */
  leftW: 340,
  leftH: 386,
  /** The bottom-right row: the tyres beside the cluster (a hybrid's with its battery line) */
  rowW: 708,
  rowH: 230,
  /** The bottom-left stack under the timing column: the folded MFD over the damage, and a wheel's force meter */
  stackH: 120,
  ffbH: 94,
  /** The session bar over the banner (the two, the gap between them), and the banner at its narrowest */
  topH: 72,
  sessionH: 30,
  bannerH: 34,
  topGap: 8,
  bannerMinW: 240,
  /** The radar */
  radarW: 170,
  radarH: 234,
  /** The gap the radar keeps from the banner and the bottom row, and the one between the other blocks */
  radarGap: 14,
  gap: 12,
} as const;

/**
 * The race HUD's shared notices under the layout's top-centre group (px at 100 %, `topClearance`): below the session
 * bar and the banner as the player has them switched, none where both are off. The notices' column starts 16 px from
 * the top and the group at the corner inset, up to 32 px, so the clearance takes that 16 px in as well and keeps the
 * same gap as between the bar and the banner.
 */
export function gtSimTopClearance(show: { session: boolean; banner: boolean }): number {
  const b = GT_SIM_BLOCKS;
  const group = (show.session ? b.sessionH : 0) + (show.session && show.banner ? b.topGap : 0) + (show.banner ? b.bannerH : 0);
  return group ? group + 16 + b.topGap : 0;
}

/** The smallest the fit draws the layout: its 10 px labels at the HUD's 9 px floor */
const FIT_FLOOR = 0.9;

/** The corner inset on a frame W px wide (the layouts' EDGE: 1.67 % of the frame's width, 14..32 px) */
export const gtSimEdge = (W: number): number => Math.min(32, Math.max(14, W * 0.0167));

/**
 * How far over the frame's bottom inset the radar's centre sits to clear the bottom-right row (px), where that row
 * reaches in under the middle of the screen at these scales (the row's `sRow`, the radar's `sRadar`: the HUD size
 * times the radar size); null where it does not, and the radar stays mid-screen. The radar takes the higher of the
 * two: mid-screen, or this far up.
 */
export function gtSimRadarLift(W: number, sRow: number, sRadar: number): number | null {
  const b = GT_SIM_BLOCKS;
  const rowUnder = W - gtSimEdge(W) - b.rowW * sRow < W / 2 + (b.radarW * sRadar) / 2 + b.radarGap;
  return rowUnder ? Math.round((b.rowH + b.radarGap) * sRow + (b.radarH * sRadar) / 2) : null;
}

/**
 * The size the layout is drawn at on a W × H frame (px) for the size asked (`s`): `s`, or less where its blocks would
 * otherwise run into each other: the timing column and the bottom-right row (side by side, or one above the other),
 * the bottom-left stack under the timing column, the banner at its narrowest beside the timing column, and the radar
 * (`radar`: its size against the medium one, 0 while it is switched off) under the banner, clear of the timing column
 * and beside, over or lifted over the bottom row. Never under 0.9 for the fit's sake (the labels' floor): a window
 * that small overlaps rather than drawing type nobody can read.
 */
export function gtSimFit(s: number, W: number, H: number, ffb: boolean, radar = 1): number {
  const b = GT_SIM_BLOCKS;
  if (!(W > 0) || !(H > 0)) return s;
  const e = gtSimEdge(W);
  const leftVsRow = Math.max((W - 2 * e - b.gap) / (b.leftW + b.rowW), (H - 2 * e - b.gap) / (b.leftH + b.rowH));
  const leftVsStack = (H - 2 * e - b.gap) / (b.leftH + b.stackH + (ffb ? b.ffbH : 0));
  const banner = (W / 2 - e - b.gap) / (b.leftW + b.bannerMinW / 2);
  let middle = Infinity;
  if (radar > 0) {
    const rw = b.radarW * radar;
    const rh = b.radarH * radar;
    // Mid-screen it stays under the session bar and the banner…
    const underTop = (H / 2 - e - b.radarGap) / (b.topH + rh / 2);
    // …beside the bottom-right row, over it where it is, or lifted over it (`gtSimRadarLift`) on a short screen…
    const besideRow = (W / 2 - e - b.radarGap) / (b.rowW + rw / 2);
    const overRow = (H / 2 - e) / (rh / 2 + b.rowH + b.radarGap);
    const liftedOverRow = (H - 2 * e - b.radarGap) / (b.topH + rh + b.rowH + b.radarGap);
    // …and beside the timing column
    const besideLeft = (W / 2 - e - b.gap) / (b.leftW + rw / 2);
    middle = Math.min(underTop, Math.max(besideRow, overRow, liftedOverRow), besideLeft);
  }
  const fit = Math.min(leftVsRow, leftVsStack, middle, banner);
  return Math.min(s, Math.max(FIT_FLOOR, fit));
}
