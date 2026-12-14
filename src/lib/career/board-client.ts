/**
 * The career board's client: whether it is on, sending a career at a season's end, and reading the board.
 * The server side is cloudflare/api/career-board.ts; what is sent is built by board-payload.ts.
 *
 * Exports for the screens:
 *   isCareerBoardOn(): boolean
 *     The build flag (NEXT_PUBLIC_CAREER_BOARD="1") and an online side. False: nothing in this file asks the network,
 *     and the hub shows no board. Synchronous, safe on the server.
 *   careerBoardAvailable(): Promise<boolean>
 *     The flag, then the Worker's run-time switch (GET /api/config `careerBoard`), read here only while the flag is on
 *     and kept for ten minutes. Both on: the hub shows the board. Never throws.
 *   submitCareerSeason(run, driver, opts?): Promise<CareerSubmitResult>
 *     Call once after `endSeason` stored the save (useCareerDrive). Sends `run`, then any other career in the save that
 *     the board is behind on (a send that failed before is retried here, at the next season end). Fire and forget:
 *     never throws, sends nothing while the board is off, and nothing for a career with no version 2 season.
 *   fetchCareerBoard(discipline, opts?) / fetchCareerDetail(careerId, name)
 *     A board page (with the named driver's own row) and a career's drill-down, as CareerBoard.tsx shows them.
 *
 * What the board remembers here: localStorage `librecorsa.careerBoard`, the mark (seasons:score, and the name and code
 * it went under) of each career the board has taken or refused for good, so a career is sent once per change, and once
 * more after a rename (the board moves its row to the new name). It reads the career save and never
 * writes it.
 */
import { CAREER_DISCIPLINES, type CareerDisciplineId } from "./ladder";
import { loadCareerSave, type CareerRun } from "./career-state";
import {
  boardMarkOf,
  careerBoardPayload,
  type CareerBoardDetail,
  type CareerBoardDetailRound,
  type CareerBoardDetailSeason,
  type CareerBoardPayload,
  type CareerBoardRow,
  type CareerBoardStatus,
  type CareerBoardSubmitBody,
} from "./board-payload";
import { getOrCreateDriverKey } from "@/lib/net/driver-key";
import { markOnlineAnswered, markOnlineUnreachable, onlineApiBase, onlineUrl } from "@/lib/net/online-config";
import { driverNameKey, requestJson } from "@/lib/net/board-client";

/** The build flag: "1" builds the board in; anything else (the default) leaves it out */
const BUILD_FLAG = process.env.NEXT_PUBLIC_CAREER_BOARD === "1";
/** The marks of careers the board is up to date on (or has refused for good), by career id */
export const CAREER_BOARD_STORAGE_KEY = "librecorsa.careerBoard";
/** How long the run-time switch's answer is kept */
const SWITCH_KEEP_MS = 10 * 60_000;
/** Careers sent at one season's end, the one just raced first */
const MAX_SENDS = 4;
const MAX_LIMIT = 50;
const MAX_STRING = 64;

/** True when this build has the career board and an online side to ask (see the file's head) */
export function isCareerBoardOn(): boolean {
  return BUILD_FLAG && onlineApiBase !== null;
}

let switchRead: { at: number; on: Promise<boolean> } | null = null;

/** The build flag, then the Worker's switch (GET /api/config `careerBoard`); false whenever either is off or unknown */
export function careerBoardAvailable(now: number = Date.now()): Promise<boolean> {
  if (!isCareerBoardOn()) return Promise.resolve(false);
  if (switchRead && now - switchRead.at < SWITCH_KEEP_MS) return switchRead.on;
  const url = onlineUrl("/config");
  const on = url
    ? requestJson(url, { method: "GET" }, true).then((res) => {
        const answered = Boolean(res && res.status === 200 && isRecord(res.body));
        // Out of reach: asked again next time rather than kept off for ten minutes
        if (!answered) switchRead = null;
        return answered && (res!.body as Record<string, unknown>).careerBoard === true;
      })
    : Promise.resolve(false);
  switchRead = { at: now, on };
  return on;
}

/** Forgets the switch's answer (tests, and after the player comes back online) */
export function forgetCareerBoardSwitch(): void {
  switchRead = null;
}

// ---- Sending

/** The driver as the lap boards know them: their name and short code (the profile's) */
export interface CareerBoardDriver {
  name: string;
  code: string;
}

/** Why a send didn't put the career on the board. `taken`, `name`, `banned`: the driver's name is the problem */
export type CareerSubmitProblem = "off" | "offline" | "limited" | "taken" | "name" | "banned" | "refused" | "error";

export interface CareerSubmitResult {
  /** Careers the board took in this send (the one just raced and any it was behind on) */
  sent: number;
  /** The career just raced: its place on its discipline's board, when the board took it */
  rank?: number;
  total?: number;
  /** The career just raced was already on the board as far as this */
  upToDate?: boolean;
  problem?: CareerSubmitProblem;
}

type SentMarks = Record<string, string>;

function readMarks(): SentMarks {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(CAREER_BOARD_STORAGE_KEY) ?? "{}");
    if (!isRecord(raw)) return {};
    const out: SentMarks = {};
    for (const [id, mark] of Object.entries(raw)) if (typeof mark === "string" && id.length <= MAX_STRING) out[id] = mark;
    return out;
  } catch {
    return {};
  }
}

function storeMark(careerId: string, mark: string): void {
  try {
    const marks = readMarks();
    marks[careerId] = mark;
    localStorage.setItem(CAREER_BOARD_STORAGE_KEY, JSON.stringify(marks));
  } catch {
    // Storage full or blocked: the career goes again next season, and the board answers notGrown
  }
}

/** What a sent career is remembered as: its mark, and the name and code it went under (a rename sends it again) */
export function sentMarkOf(payload: CareerBoardPayload, driver: CareerBoardDriver): string {
  return `${boardMarkOf(payload)}|${driverNameKey(driver.name.trim())}|${driver.code.trim()}`;
}

/**
 * The careers to send at a season's end, `run` first, then the others the board is behind on (their mark, or the name
 * they went under, differs from the one stored), at most MAX_SENDS. Careers with no version 2 season build no payload
 * and are never sent. Pure.
 */
export function careersToSend(run: CareerRun, others: readonly CareerRun[], marks: SentMarks, driver: CareerBoardDriver): CareerBoardPayload[] {
  const out: CareerBoardPayload[] = [];
  const first = careerBoardPayload(run);
  if (first && marks[first.id] !== sentMarkOf(first, driver)) out.push(first);
  for (const other of others) {
    if (out.length >= MAX_SENDS) break;
    if (other.id === run.id) continue;
    const p = careerBoardPayload(other);
    if (p && marks[p.id] !== sentMarkOf(p, driver)) out.push(p);
  }
  return out;
}

/** What one answer from POST /api/careers means here; `settled`: don't send this career again until it changes */
export function readSubmitAnswer(res: { status: number; body: unknown } | null): { settled: boolean; ok: boolean; rank?: number; total?: number; upToDate?: boolean; problem?: CareerSubmitProblem } {
  if (!res || res.status >= 500 || !isRecord(res.body)) return { settled: false, ok: false, problem: "offline" };
  const body = res.body;
  const code = typeof body.code === "string" ? body.code : "";
  if (res.status === 200 && body.ok === true) {
    return { settled: true, ok: true, rank: positiveInt(body.rank), total: positiveInt(body.total) };
  }
  if (code === "notGrown") return { settled: true, ok: false, upToDate: true };
  if (code === "off" || res.status === 404) return { settled: false, ok: false, problem: "off" };
  if (res.status === 429) return { settled: false, ok: false, problem: "limited" };
  if (code === "taken") return { settled: false, ok: false, problem: "taken" };
  if (code === "name") return { settled: false, ok: false, problem: "name" };
  if (code === "banned") return { settled: false, ok: false, problem: "banned" };
  // The formula can't produce what was sent (422): sending the same again gets the same answer
  if (res.status === 422) return { settled: true, ok: false, problem: "refused" };
  return { settled: false, ok: false, problem: "error" };
}

/**
 * Sends `run` to the career board at a season's end, and any other career in the save the board is behind on.
 * `opts.others` stands in for the save's careers (the kit and the tests); by default the save is read.
 */
export async function submitCareerSeason(run: CareerRun, driver: CareerBoardDriver, opts: { others?: readonly CareerRun[] } = {}): Promise<CareerSubmitResult> {
  try {
    if (!(await careerBoardAvailable())) return { sent: 0, problem: "off" };
    const url = onlineUrl("/careers");
    const name = driver.name.trim();
    const code = driver.code.trim();
    if (!url || !name || !code) return { sent: 0, problem: "name" };
    const others = opts.others ?? loadCareerSave().runs;
    const queue = careersToSend(run, others, readMarks(), { name, code });
    const result: CareerSubmitResult = { sent: 0 };
    if (!queue.length) return careerBoardPayload(run) ? { sent: 0, upToDate: true } : result;
    const driverKey = getOrCreateDriverKey();
    for (const career of queue) {
      const body: CareerBoardSubmitBody = { driverKey, name, code, career };
      const res = await requestJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const answer = readSubmitAnswer(res);
      if (answer.problem === "offline") markOnlineUnreachable();
      else markOnlineAnswered();
      if (answer.settled) storeMark(career.id, sentMarkOf(career, { name, code }));
      if (answer.ok) result.sent++;
      if (career.id === run.id) {
        if (answer.rank) result.rank = answer.rank;
        if (answer.total) result.total = answer.total;
        if (answer.upToDate) result.upToDate = true;
        if (answer.problem) result.problem = answer.problem;
      }
      // Nothing more goes while the board can't take any: the rest wait for the next season end
      if (answer.problem && answer.problem !== "refused") {
        result.problem ??= answer.problem;
        break;
      }
    }
    return result;
  } catch {
    return { sent: 0, problem: "error" };
  }
}

// ---- Reading

/** A page of a discipline's board, with the named driver's best career on it (null: no name, or none there) */
export interface CareerBoardPage {
  discipline: CareerDisciplineId;
  rows: CareerBoardRow[];
  /** Careers on this discipline's board */
  total: number;
  offset: number;
  me: CareerBoardRow | null;
}

/** Why a read gave nothing: the board switched off, the server out of reach, or an answer that made no sense */
export type CareerBoardReadProblem = "off" | "offline" | "error";
export type CareerBoardRead<T> = { ok: true; value: T } | { ok: false; problem: CareerBoardReadProblem };

const STATUSES: readonly CareerBoardStatus[] = ["active", "complete", "over"];

/** One row from the network, or null: only known fields of the right type, strings capped */
export function parseCareerRow(raw: unknown): CareerBoardRow | null {
  if (!isRecord(raw)) return null;
  const rank = positiveInt(raw.rank);
  const careerId = cappedString(raw.careerId);
  const name = cappedString(raw.name);
  const code = cappedString(raw.code, 16);
  const topSeries = cappedString(raw.topSeries);
  const score = nonNegativeInt(raw.score);
  const seasons = nonNegativeInt(raw.seasons);
  const status = STATUSES.find((s) => s === raw.status);
  if (!rank || !careerId || !name || !code || !topSeries || score === undefined || seasons === undefined || !status) return null;
  return {
    rank,
    careerId,
    name,
    code,
    score,
    seasons,
    oldSeasons: nonNegativeInt(raw.oldSeasons) ?? 0,
    topSeries,
    status,
    updatedAt: nonNegativeInt(raw.updatedAt) ?? 0,
  };
}

/** A board page from the network, or null when it isn't one */
export function parseCareerPage(raw: unknown, discipline: CareerDisciplineId): CareerBoardPage | null {
  if (!isRecord(raw) || raw.ok !== true || !Array.isArray(raw.rows)) return null;
  const rows = raw.rows.map(parseCareerRow).filter((r): r is CareerBoardRow => r !== null);
  return {
    discipline,
    rows,
    total: nonNegativeInt(raw.total) ?? rows.length,
    offset: nonNegativeInt(raw.offset) ?? 0,
    me: raw.me === null || raw.me === undefined ? null : parseCareerRow(raw.me),
  };
}

/** A career's drill-down: its row on the board and its seasons with their rounds */
export interface CareerBoardCareer {
  row: CareerBoardRow;
  detail: CareerBoardDetail;
}

/** A drill-down from the network, or null: seasons with their rounds, numbers only where numbers belong */
export function parseCareerDetail(raw: unknown): CareerBoardCareer | null {
  if (!isRecord(raw) || raw.ok !== true || !isRecord(raw.detail) || !Array.isArray(raw.detail.seasons)) return null;
  const row = parseCareerRow(raw.row);
  if (!row) return null;
  const seasons: CareerBoardDetailSeason[] = [];
  for (const s of raw.detail.seasons) {
    if (!isRecord(s) || !Array.isArray(s.rounds)) return null;
    const seriesId = cappedString(s.seriesId);
    const attempt = positiveInt(s.attempt);
    const position = positiveInt(s.position);
    const gridSize = positiveInt(s.gridSize);
    const score = nonNegativeInt(s.score);
    if (!seriesId || !attempt || !position || !gridSize || score === undefined) return null;
    const rounds: CareerBoardDetailRound[] = [];
    for (const r of s.rounds) {
      if (!isRecord(r)) return null;
      const trackId = cappedString(r.trackId);
      const rScore = nonNegativeInt(r.score);
      const mult = typeof r.mult === "number" && Number.isFinite(r.mult) && r.mult >= 0 && r.mult <= 100 ? r.mult : undefined;
      const laps = nonNegativeInt(r.laps);
      if (!trackId || rScore === undefined || mult === undefined || laps === undefined) return null;
      rounds.push({
        trackId,
        grid: positiveInt(r.grid) ?? 0,
        position: positiveInt(r.position) ?? 0,
        dnf: r.dnf === true,
        laps,
        lapsCompleted: nonNegativeInt(r.lapsCompleted) ?? 0,
        cleanLaps: nonNegativeInt(r.cleanLaps) ?? null,
        incidents: nonNegativeInt(r.incidents) ?? null,
        mult,
        score: rScore,
      });
    }
    seasons.push({ seriesId, attempt, position, gridSize, promoted: s.promoted === true, score, car: cappedString(s.car) ?? "", rounds });
  }
  return { row, detail: { seasons } };
}

/** A page of a discipline's board; with `name`, that driver's own row and place too (never cached on the way) */
export async function fetchCareerBoard(
  discipline: CareerDisciplineId,
  opts: { name?: string; offset?: number; limit?: number } = {},
): Promise<CareerBoardRead<CareerBoardPage>> {
  if (!CAREER_DISCIPLINES.includes(discipline)) return { ok: false, problem: "error" };
  if (!(await careerBoardAvailable())) return { ok: false, problem: "off" };
  const base = onlineUrl("/careers");
  if (!base) return { ok: false, problem: "off" };
  const query = new URLSearchParams({ discipline });
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(opts.limit ?? 20)));
  query.set("limit", String(limit));
  if (opts.offset && opts.offset > 0) query.set("offset", String(Math.floor(opts.offset)));
  const name = opts.name?.trim();
  if (name) query.set("name", name);
  const res = await requestJson(`${base}?${query}`, { method: "GET" }, !name);
  return readAnswer(res, (body) => parseCareerPage(body, discipline));
}

/** A career's seasons and rounds, as the board keeps them (its driver's name proves which row) */
export async function fetchCareerDetail(careerId: string, name: string): Promise<CareerBoardRead<CareerBoardCareer>> {
  if (!(await careerBoardAvailable())) return { ok: false, problem: "off" };
  const base = onlineUrl(`/careers/${encodeURIComponent(careerId)}`);
  if (!base) return { ok: false, problem: "off" };
  const res = await requestJson(`${base}?${new URLSearchParams({ name })}`, { method: "GET" }, true);
  return readAnswer(res, parseCareerDetail);
}

function readAnswer<T>(res: { status: number; body: unknown } | null, parse: (body: unknown) => T | null): CareerBoardRead<T> {
  if (!res || res.status >= 500) {
    markOnlineUnreachable();
    return { ok: false, problem: "offline" };
  }
  markOnlineAnswered();
  if (res.status === 404 && isRecord(res.body) && res.body.code === "off") {
    forgetCareerBoardSwitch();
    return { ok: false, problem: "off" };
  }
  const value = res.status === 200 ? parse(res.body) : null;
  return value ? { ok: true, value } : { ok: false, problem: "error" };
}

// ---- Small readers

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1e9 ? value : undefined;
}
function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : undefined;
}
function cappedString(value: unknown, max = MAX_STRING): string | undefined {
  return typeof value === "string" && value.length > 0 ? value.slice(0, max) : undefined;
}
