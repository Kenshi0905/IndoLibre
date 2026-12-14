/**
 * The open races' results, from the site's API (cloudflare/api/results.ts): a week's latest races and its standings
 * of drivers whose name is proven with their driver key, and one driver's all-time record. Answers are validated
 * before use; null when races are off or the answer could not be read.
 */
import { getOnlineConfig, onlineUrl } from "./online-config";
import { isVehicleModelId, type VehicleModelId } from "@/types/f1";
import { isRaceMinutes } from "../sim/race-length";

const REQUEST_TIMEOUT_MS = 8000;
const MAX_TEXT = 64;

export interface RacePodiumPlace {
  position: number;
  name: string;
  code: string;
  /** Race time with penalties (s); null for a DNF */
  timeS: number | null;
  dnf: boolean;
}

export interface WeekRace {
  id: string;
  finishedMs: number;
  trackId: string;
  vehicle: string;
  laps: number;
  podium: RacePodiumPlace[];
}

export interface WeekStanding {
  name: string;
  starts: number;
  wins: number;
  podiums: number;
}

export interface WeekRaceResults {
  week: string;
  /** Newest first */
  races: WeekRace[];
  /** By wins, then podiums */
  standings: WeekStanding[];
}

export interface DriverRecord {
  name: string;
  starts: number;
  wins: number;
  podiums: number;
  /** Best finishing place; null without a finish */
  bestFinish: number | null;
  /** The driver's safety rating (src/lib/net/safety-rating.ts) and the races it is from; null before one */
  safety: { sr: number; races: number } | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1e6 ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, MAX_TEXT) : null);

async function getJson(path: string, query: Record<string, string>): Promise<unknown> {
  const base = onlineUrl(path);
  if (!base || typeof fetch === "undefined" || !(await getOnlineConfig()).races) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}?${new URLSearchParams(query).toString()}`, { signal: controller.signal, credentials: "omit" });
    return res.ok ? await res.json().catch(() => null) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parsePlace(v: unknown): RacePodiumPlace | null {
  if (!isRecord(v)) return null;
  const position = count(v.position);
  const name = text(v.name);
  if (position === null || position < 1 || name === null) return null;
  const timeS = typeof v.timeS === "number" && Number.isFinite(v.timeS) && v.timeS > 0 ? v.timeS : null;
  return { position, name, code: text(v.code) ?? "DRV", timeS, dnf: v.dnf === true };
}

/** An answer of GET /api/races/results, validated; null when it is not one */
export function parseWeekRaceResults(body: unknown): WeekRaceResults | null {
  if (!isRecord(body) || typeof body.week !== "string" || !Array.isArray(body.races) || !Array.isArray(body.standings)) return null;
  const races = body.races.slice(0, 20).flatMap((r): WeekRace[] => {
    if (!isRecord(r)) return [];
    const id = text(r.id);
    const laps = count(r.laps);
    if (id === null || laps === null || typeof r.finishedMs !== "number" || !Number.isFinite(r.finishedMs)) return [];
    const podium = Array.isArray(r.podium) ? r.podium.slice(0, 3).map(parsePlace).filter((p): p is RacePodiumPlace => p !== null) : [];
    return [{ id, finishedMs: r.finishedMs, trackId: text(r.trackId) ?? "", vehicle: text(r.vehicle) ?? "", laps, podium }];
  });
  const standings = body.standings.slice(0, 50).flatMap((s): WeekStanding[] => {
    if (!isRecord(s)) return [];
    const name = text(s.name);
    const starts = count(s.starts);
    const wins = count(s.wins);
    const podiums = count(s.podiums);
    return name === null || starts === null || wins === null || podiums === null ? [] : [{ name, starts, wins, podiums }];
  });
  return { week: body.week.slice(0, 16), races, standings };
}

/** An answer of GET /api/drivers/record, validated; null when it is not one */
export function parseDriverRecord(body: unknown): DriverRecord | null {
  if (!isRecord(body)) return null;
  const starts = count(body.starts);
  const wins = count(body.wins);
  const podiums = count(body.podiums);
  if (starts === null || wins === null || podiums === null) return null;
  const best = count(body.bestFinish);
  const sf = isRecord(body.safety) ? body.safety : null;
  const sr = sf && typeof sf.sr === "number" && Number.isFinite(sf.sr) && sf.sr >= 0 && sf.sr <= 100 ? sf.sr : null;
  const srRaces = sf ? count(sf.races) : null;
  return {
    name: text(body.name) ?? "",
    starts,
    wins,
    podiums,
    bestFinish: best !== null && best >= 1 ? best : null,
    safety: sr !== null && srRaces !== null && srRaces > 0 ? { sr, races: srRaces } : null,
  };
}

/** A weekly challenge's races ("2026-W46"): its latest races and its standings */
export async function fetchWeekRaceResults(week: string): Promise<WeekRaceResults | null> {
  return parseWeekRaceResults(await getJson("/races/results", { week }));
}

/** A driver's record in the open races, by the name they race under */
export async function fetchDriverRecord(name: string): Promise<DriverRecord | null> {
  const trimmed = name.trim().slice(0, MAX_TEXT);
  if (!trimmed) return null;
  return parseDriverRecord(await getJson("/drivers/record", { name: trimmed }));
}

/**
 * A scheduled race as the server announces it (cloudflare/api/race.ts `publicPair`): its circuit, car and laps are the
 * server's word, never worked out here from this device's clock
 */
export interface ScheduledRaceInfo {
  /** The race's number, when the answer said it */
  index?: number;
  /** When its lights start, on this device's clock (epoch ms); null when the answer did not say */
  startsMs: number | null;
  trackId: string;
  vehicle: VehicleModelId;
  /** The car shown and driven, when its vehicle has more than one (car-registry.ts) */
  car?: string;
  /** The race's laps; in a timed race (`raceMinutes`) the server's estimate of them */
  laps: number;
  /** The hourly long race's time (min, race-length.ts): a timed race. Absent: a race over `laps` */
  raceMinutes?: number;
  /** The hour's race on the weekly challenge's pair (at half past) */
  weekly: boolean;
  /** The challenge week it is in ("2026-W49"): its assists and realism are the race's */
  week: string;
  /**
   * Every car races the car's own setup, put on before the grid (race-rotation.ts `fixedSetupSlot`); absent: each on
   * its own garage setup, as from a server older than the rule
   */
  fixedSetup?: true;
}

const TRACK_ID_RE = /^[a-z0-9_]{1,48}$/;
const CAR_ID_RE = /^[a-z0-9-]{1,48}$/;
const WEEK_RE = /^\d{4}-W\d{2}$/;

/** A race of the server's answer, its start moved onto this device's clock by `offsetMs` (device minus server); null if malformed */
export function parseScheduledRace(v: unknown, offsetMs = 0): ScheduledRaceInfo | null {
  if (!isRecord(v)) return null;
  const { trackId, vehicle, car, laps, raceMinutes, weekly, week, startsMs, index, fixedSetup } = v;
  if (typeof trackId !== "string" || !TRACK_ID_RE.test(trackId) || typeof vehicle !== "string" || !isVehicleModelId(vehicle)) return null;
  if (typeof laps !== "number" || !Number.isInteger(laps) || laps < 1 || laps > 200 || typeof week !== "string" || !WEEK_RE.test(week)) return null;
  return {
    ...(typeof index === "number" && Number.isInteger(index) && index > 0 ? { index } : {}),
    startsMs: typeof startsMs === "number" && Number.isFinite(startsMs) ? startsMs + offsetMs : null,
    trackId,
    vehicle,
    ...(typeof car === "string" && CAR_ID_RE.test(car) ? { car } : {}),
    laps,
    ...(isRaceMinutes(raceMinutes) ? { raceMinutes } : {}),
    weekly: weekly === true,
    week,
    ...(fixedSetup === true ? { fixedSetup: true as const } : {}),
  };
}

/** Who is waiting for the next scheduled race (how many, the first few names), and the next races as the server will run them */
export interface RaceWaiting {
  /** Everyone entered in the next race, every split counted */
  waiting: number;
  names: string[];
  /** The next race and the ones after it, soonest first, their starts on this device's clock; empty from an older server */
  races: ScheduledRaceInfo[];
  /** How many cars one split of the next race seats (absent from an older server) */
  seats?: number;
  /** How many are in each of its splits, Split 1 first (race-splits.ts; absent from an older server) */
  splits?: number[];
}

/** `deviceNowMs`: this device's clock when the answer came, to put the server's starts on it (the answer's `now`) */
export function parseRaceWaiting(body: unknown, deviceNowMs: number = Date.now()): RaceWaiting | null {
  if (!isRecord(body)) return null;
  const waiting = count(body.waiting);
  if (waiting === null) return null;
  const names = Array.isArray(body.names) ? body.names.map(text).filter((n): n is string => n !== null).slice(0, 6) : [];
  const offsetMs = typeof body.now === "number" && Number.isFinite(body.now) ? deviceNowMs - body.now : 0;
  const races = Array.isArray(body.races)
    ? body.races
        .slice(0, 6)
        .map((r) => parseScheduledRace(r, offsetMs))
        .filter((r): r is ScheduledRaceInfo => r !== null && r.startsMs !== null)
    : [];
  const seats = count(body.seats);
  const splits = Array.isArray(body.splits) ? body.splits.slice(0, 16).map(count) : [];
  return {
    waiting,
    names,
    races,
    ...(seats !== null && seats > 0 ? { seats } : {}),
    ...(splits.length > 0 && splits.every((n): n is number => n !== null) ? { splits: splits as number[] } : {}),
  };
}

/** GET /api/races/waiting: for the Races card of a player not in the next race yet. Null without races or on a failed read */
export async function fetchRaceWaiting(): Promise<RaceWaiting | null> {
  return parseRaceWaiting(await getJson("/races/waiting", {}));
}
