/**
 * The replay's highlights (#351): the moments worth watching again, found once when the replay opens from what was
 * recorded (offline and online alike): contacts and wall hits from the buffer's moments log, overtakes from the cars'
 * race distances changing order, the player's trips off the track, big slides from the cars' poses, and the fastest
 * lap. Moments close together are one highlight; the best are kept, the player's own first.
 */
import { REPLAY_FIELD, REPLAY_FLAG_OFF_TRACK, REPLAY_FLAG_PIT, type ReplayBuffer } from "./replay-buffer";

export type ReplayHighlightKind = "contact" | "wall" | "overtake" | "offTrack" | "slide" | "fastestLap";

export interface ReplayHighlight {
  /** Session time of the moment (s) */
  tS: number;
  kind: ReplayHighlightKind;
  /** The car the moment is about (the one passing, sliding, setting the lap; the player's side of a contact) */
  carId: string;
  /** The other car (the one passed, or touched) */
  otherId?: string;
  /** How much it is worth watching: higher first */
  score: number;
}

/** Seconds a highlight plays before and after its moment */
export const HIGHLIGHT_PRE_S = 4;
export const HIGHLIGHT_POST_S = 3;
/** Most highlights marked and played: a phone's bar is narrower */
export const MAX_HIGHLIGHTS = 30;
export const MAX_HIGHLIGHTS_PHONE = 12;

/** Moments closer than this are one highlight (the best of them stands for it) */
const CLUSTER_S = 4;
/** The scan's step through the recording (s): fine enough for a pass, light enough for an hour */
const SCAN_STEP_S = 0.25;
/** A pass counts once the new order has held this long (s): side by side through a corner is not one yet */
const PASS_HOLD_S = 2;
/** Two cars further apart than this (m) aren't racing each other: a swap is a pit stop or a crash, not a pass */
const PASS_GAP_M = 40;
/** An off-track excursion this long (s) or more is a moment */
const OFF_TRACK_MIN_S = 0.5;
/** A slide: the car pointing this far from where it goes (sine of the angle, about 14°) */
const SLIDE_SIN = 0.25;
/** …above this speed (m/s), for at least this long (s) */
const SLIDE_MIN_MS = 15;
const SLIDE_MIN_S = 0.4;
/** The player's own moments go before the others' */
const PLAYER_BONUS = 3;

const isPlayer = (h: Pick<ReplayHighlight, "carId" | "otherId">) => h.carId === "player" || h.otherId === "player";

/**
 * The highlights of a recording, in time order, at most `max`. Reads the buffer's stored values (no frames are built);
 * an hour of a full grid takes a few milliseconds
 */
export function findHighlights(buffer: ReplayBuffer, max = MAX_HIGHLIGHTS): ReplayHighlight[] {
  if (buffer.frameCount < 2 || max <= 0) return [];
  const found: ReplayHighlight[] = [];
  fromEvents(buffer, found);
  scanFrames(buffer, found);
  for (const h of found) if (isPlayer(h)) h.score += PLAYER_BONUS;
  return pick(found, max);
}

/** Contacts, wall hits and the fastest lap, from the buffer's moments log */
function fromEvents(buffer: ReplayBuffer, out: ReplayHighlight[]): void {
  let fastest: { tS: number; carId: string; ms: number } | null = null;
  for (const e of buffer.events()) {
    if (e.kind === "contact") {
      // The player's side first, so the camera follows them
      const flip = e.b === "player";
      const carId = flip && e.b ? e.b : e.a;
      const otherId = flip ? e.a : e.b;
      out.push({ tS: e.tS, kind: "contact", carId, ...(otherId ? { otherId } : {}), score: 5 + Math.min(e.value, 15) / 3 });
    } else if (e.kind === "wall") {
      out.push({ tS: e.tS, kind: "wall", carId: e.a, score: 4 + Math.min(e.value, 15) / 3 });
    } else if (e.kind === "best" && e.value > 0 && (fastest === null || e.value < fastest.ms)) {
      fastest = { tS: e.tS, carId: e.a, ms: e.value };
    }
  }
  if (fastest) out.push({ tS: fastest.tS, kind: "fastestLap", carId: fastest.carId, score: 7 });
}

/** Overtakes, off-track trips and slides, from the stored frames at `SCAN_STEP_S` */
function scanFrames(buffer: ReplayBuffer, out: ReplayHighlight[]): void {
  const cols: number[] = [];
  const ids: string[] = [];
  for (const id of buffer.carIds()) {
    const col = buffer.columnOf(id);
    if (col >= 0) {
      cols.push(col);
      ids.push(id);
    }
  }
  const n = cols.length;
  if (n === 0) return;
  // Per pair (i < j): which was ahead (+1: i, −1: j, 0: not known), and a new order waiting to hold
  const order = new Int8Array(n * n);
  const pendingSign = new Int8Array(n * n);
  const pendingAt = new Float64Array(n * n);
  // Per car: since when off the track / sliding (NaN: not), and the last sample's position and time
  const offSince = new Float64Array(n).fill(Number.NaN);
  const slideSince = new Float64Array(n).fill(Number.NaN);
  const slideWorst = new Float64Array(n);
  const lastX = new Float64Array(n).fill(Number.NaN);
  const lastZ = new Float64Array(n).fill(Number.NaN);
  const lastT = new Float64Array(n).fill(Number.NaN);
  const dist = new Float64Array(n);
  const inPit = new Uint8Array(n);

  const startS = buffer.startS;
  const endS = buffer.endS;
  let prevIdx = -1;
  for (let t = startS; t <= endS + 1e-6; t += SCAN_STEP_S) {
    const idx = buffer.indexAt(t);
    if (idx === prevIdx) continue;
    prevIdx = idx;
    const tS = buffer.timeAt(idx);
    for (let k = 0; k < n; k++) {
      const col = cols[k];
      const x = buffer.field(idx, col, REPLAY_FIELD.x);
      if (Number.isNaN(x)) {
        dist[k] = Number.NaN;
        lastX[k] = Number.NaN;
        offSince[k] = Number.NaN;
        slideSince[k] = Number.NaN;
        continue;
      }
      const z = buffer.field(idx, col, REPLAY_FIELD.z);
      const flags = buffer.field(idx, col, REPLAY_FIELD.flags);
      dist[k] = buffer.field(idx, col, REPLAY_FIELD.distM);
      inPit[k] = (flags & REPLAY_FLAG_PIT) !== 0 ? 1 : 0;

      // Off the track: a moment where it began, once it lasts
      if ((flags & REPLAY_FLAG_OFF_TRACK) !== 0 && !inPit[k]) {
        if (Number.isNaN(offSince[k])) offSince[k] = tS;
      } else {
        if (!Number.isNaN(offSince[k]) && tS - offSince[k] >= OFF_TRACK_MIN_S) {
          out.push({ tS: offSince[k], kind: "offTrack", carId: ids[k], score: 3 + Math.min(tS - offSince[k], 6) / 2 });
        }
        offSince[k] = Number.NaN;
      }

      // A slide: the travel between samples against where the car points (its local +z)
      const dt = tS - lastT[k];
      if (!Number.isNaN(lastX[k]) && dt > 0 && dt < 1) {
        const vx = (x - lastX[k]) / dt;
        const vz = (z - lastZ[k]) / dt;
        const v = Math.hypot(vx, vz);
        let sideways = 0;
        if (v >= SLIDE_MIN_MS) {
          const qx = buffer.field(idx, col, REPLAY_FIELD.qx);
          const qy = buffer.field(idx, col, REPLAY_FIELD.qy);
          const qz = buffer.field(idx, col, REPLAY_FIELD.qz);
          const qw = buffer.field(idx, col, REPLAY_FIELD.qw);
          const fx = 2 * (qx * qz + qw * qy);
          const fz = 1 - 2 * (qx * qx + qy * qy);
          const fl = Math.hypot(fx, fz);
          if (fl > 1e-6) sideways = Math.abs(vx * fz - vz * fx) / (v * fl);
        }
        if (sideways >= SLIDE_SIN && !inPit[k]) {
          if (Number.isNaN(slideSince[k])) {
            slideSince[k] = tS;
            slideWorst[k] = 0;
          }
          slideWorst[k] = Math.max(slideWorst[k], sideways);
        } else {
          if (!Number.isNaN(slideSince[k]) && tS - slideSince[k] >= SLIDE_MIN_S) {
            out.push({ tS: slideSince[k], kind: "slide", carId: ids[k], score: 2 + slideWorst[k] * 4 });
          }
          slideSince[k] = Number.NaN;
        }
      }
      lastX[k] = x;
      lastZ[k] = z;
      lastT[k] = tS;
    }

    // Overtakes: a pair's order by race distance turning over and holding, the two close and out of the pits
    for (let i = 0; i < n; i++) {
      const di = dist[i];
      for (let j = i + 1; j < n; j++) {
        const p = i * n + j;
        const dj = dist[j];
        if (Number.isNaN(di) || Number.isNaN(dj) || inPit[i] || inPit[j]) {
          order[p] = 0;
          pendingSign[p] = 0;
          continue;
        }
        const sign = di > dj ? 1 : di < dj ? -1 : 0;
        if (sign === 0) continue;
        if (order[p] === 0) {
          order[p] = sign;
          continue;
        }
        if (sign === order[p]) {
          pendingSign[p] = 0;
          continue;
        }
        if (Math.abs(di - dj) > PASS_GAP_M) {
          // Far apart: no pass, just the order as it now is
          order[p] = sign;
          pendingSign[p] = 0;
          continue;
        }
        if (pendingSign[p] !== sign) {
          pendingSign[p] = sign;
          pendingAt[p] = tS;
        } else if (tS - pendingAt[p] >= PASS_HOLD_S) {
          const passer = sign > 0 ? i : j;
          const passed = sign > 0 ? j : i;
          out.push({ tS: pendingAt[p], kind: "overtake", carId: ids[passer], otherId: ids[passed], score: 6 });
          order[p] = sign;
          pendingSign[p] = 0;
        }
      }
    }
  }
}

/** One highlight per cluster of moments (its best), then the best `max` of those, in time order */
function pick(found: ReplayHighlight[], max: number): ReplayHighlight[] {
  found.sort((a, b) => a.tS - b.tS);
  const clusters: ReplayHighlight[] = [];
  let clusterStart = Number.NEGATIVE_INFINITY;
  for (const h of found) {
    const last = clusters[clusters.length - 1];
    if (last && h.tS - clusterStart <= CLUSTER_S) {
      if (h.score > last.score) clusters[clusters.length - 1] = h;
      continue;
    }
    clusters.push(h);
    clusterStart = h.tS;
  }
  if (clusters.length <= max) return clusters;
  return clusters
    .slice()
    .sort((a, b) => b.score - a.score || Number(isPlayer(b)) - Number(isPlayer(a)) || a.tS - b.tS)
    .slice(0, max)
    .sort((a, b) => a.tS - b.tS);
}

/** A highlight's window shorter than this (s) is one the last window already showed: the reel passes it by */
const REEL_MIN_S = 1;

/** The reel's next highlight from `index` on worth a cut: past those the last one already showed; −1 past the end */
export function nextReelIndex(windows: readonly { fromS: number; toS: number }[], index: number): number {
  for (let i = Math.max(0, index); i < windows.length; i++) if (windows[i].toS - windows[i].fromS >= REEL_MIN_S) return i;
  return -1;
}

/**
 * Where each highlight plays: `HIGHLIGHT_PRE_S` before its moment to `HIGHLIGHT_POST_S` after, inside the recording.
 * A highlight starting before the last one ends picks up where that one stops, so none is shown twice
 */
export function highlightWindows(list: readonly ReplayHighlight[], startS: number, endS: number): { fromS: number; toS: number }[] {
  const out: { fromS: number; toS: number }[] = [];
  let lastTo = Number.NEGATIVE_INFINITY;
  for (const h of list) {
    const fromS = Math.max(startS, h.tS - HIGHLIGHT_PRE_S, lastTo);
    const toS = Math.min(endS, h.tS + HIGHLIGHT_POST_S);
    out.push({ fromS, toS: Math.max(fromS, toS) });
    lastTo = Math.max(lastTo, toS);
  }
  return out;
}
