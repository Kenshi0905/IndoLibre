/**
 * The personal bests' summaries in browser storage (circuit, car, time, physics revision): a compact index in
 * localStorage, rebuilt from the lap database (IndexedDB) when missing or stale, and change notices across open tabs.
 * The lap recordings themselves, and their validation (which reads every car's setup ranges), stay in ghost-store.ts,
 * so a page that only shows times (the home page) doesn't load them. Every call degrades to null / [] when storage is
 * unavailable (SSR, private windows, blocked site data).
 */
import { foldVehicleModelId, isVehicleModelId, type VehicleModelId } from "@/types/f1";
import { isLapModCarId, lapModCar, lapPhysicsVersion } from "@/lib/sim/lap-types";

const DB_NAME = "bugesera-laps";
const DB_VERSION = 2;
export const STORE_NAME = "bestLaps";
export const LATEST_STORE_NAME = "latestLaps";
const BROADCAST_CHANNEL = "librecorsa-best-laps";
const STORAGE_PING_KEY = "librecorsa.bestLapsUpdatedAt";
// v2: entries name their mod car (`BestLapSummary.modCar`); a v1 index is dropped and built again
const SUMMARY_INDEX_KEY = "librecorsa.bestLapSummaries.v2";
const OLD_SUMMARY_INDEX_KEYS = ["librecorsa.bestLapSummaries.v1"];

function readSummaryIndex(): Record<string, BestLapSummary> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(SUMMARY_INDEX_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, BestLapSummary> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const s = extractBestLapSummary(v);
      if (s) out[k] = s;
    }
    return out;
  } catch {
    return null;
  }
}

function writeSummaryIndex(index: Record<string, BestLapSummary>): void {
  if (typeof window === "undefined") return;
  try {
    for (const old of OLD_SUMMARY_INDEX_KEYS) localStorage.removeItem(old);
    localStorage.setItem(SUMMARY_INDEX_KEY, JSON.stringify(index));
  } catch {
    // Storage full or unavailable: remove any previous index so future reads rebuild cleanly from IndexedDB
    try {
      localStorage.removeItem(SUMMARY_INDEX_KEY);
    } catch {
      // Ignore
    }
  }
}

export function patchSummaryIndex(key: string, summary: BestLapSummary | null): void {
  const index = readSummaryIndex();
  if (!index) return;
  if (summary) index[key] = summary;
  else delete index[key];
  writeSummaryIndex(index);
}

let idbReconcileScheduled = false;

async function buildSummaryMapFromIdb(): Promise<Record<string, BestLapSummary> | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise<Record<string, BestLapSummary> | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      tx.oncomplete = () => {
        const keys = keysReq.result ?? [];
        const vals = valsReq.result ?? [];
        const map: Record<string, BestLapSummary> = {};
        for (let i = 0; i < vals.length; i++) {
          const k = String(keys[i] ?? i);
          const s = extractBestLapSummary(vals[i]);
          if (s && k.startsWith(`${s.trackId}|`)) map[k] = s;
        }
        resolve(map);
      };
      tx.onabort = () => resolve(null);
      tx.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function summaryMapsEqual(a: Record<string, BestLapSummary>, b: Record<string, BestLapSummary>): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const k of aKeys) {
    const x = a[k];
    const y = b[k];
    if (!y || x.lapTimeMs !== y.lapTimeMs || x.vehicle !== y.vehicle || x.physicsVersion !== y.physicsVersion || x.modCar !== y.modCar) return false;
  }
  return true;
}

/** Once per page load, reconciles the fast localStorage summary index against IndexedDB in idle time (handles stale-build tabs) */
function scheduleIdleReconcile(initialIndex: Record<string, BestLapSummary>): void {
  if (idbReconcileScheduled || typeof window === "undefined") return;
  idbReconcileScheduled = true;
  const run = () => {
    void buildSummaryMapFromIdb().then((fresh) => {
      if (!fresh) return;
      const latest = readSummaryIndex() ?? initialIndex;
      if (summaryMapsEqual(latest, fresh)) return;
      writeSummaryIndex(fresh);
      summariesCache = Object.values(fresh).sort((a, b) => a.lapTimeMs - b.lapTimeMs);
      for (const cb of lapListeners) {
        try {
          cb();
        } catch {
          // Ignore subscriber errors
        }
      }
    });
  };
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (typeof ric === "function") ric(run, { timeout: 3000 });
  else window.setTimeout(run, 1500);
}

export interface BestLapSummary {
  trackId: string;
  vehicle: VehicleModelId;
  /** The mod car it was driven in (lap-types.ts `lapModCar`): never one of `vehicle`'s own cars' laps */
  modCar?: string;
  lapTimeMs: number;
  physicsVersion?: number;
  recordedAt: number;
}

export interface CircuitBestLap {
  lapTimeMs: number;
  vehicle: VehicleModelId;
  /** True when the lap was driven in the player's currently selected car model */
  forCurrentCar: boolean;
  /** True when only laps from an older physics/circuit board revision exist */
  legacyPhysics: boolean;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
let summariesCache: BestLapSummary[] | null = null;
const lapListeners = new Set<() => void>();
let crossTabChannel: BroadcastChannel | null = null;
let crossTabSubscribed = false;

export function notifyBestLapsChanged(broadcast = true): void {
  summariesCache = null;
  for (const cb of lapListeners) {
    try {
      cb();
    } catch {
      // Ignore subscriber errors
    }
  }
  if (!broadcast || typeof window === "undefined") return;
  try {
    crossTabChannel ??= typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(BROADCAST_CHANNEL) : null;
    crossTabChannel?.postMessage(Date.now());
  } catch {
    // BroadcastChannel unavailable
  }
  try {
    localStorage.setItem(STORAGE_PING_KEY, String(Date.now()));
  } catch {
    // Storage unavailable
  }
}

function ensureCrossTabSubscription(): void {
  if (crossTabSubscribed || typeof window === "undefined") return;
  crossTabSubscribed = true;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      crossTabChannel ??= new BroadcastChannel(BROADCAST_CHANNEL);
      crossTabChannel.addEventListener("message", () => notifyBestLapsChanged(false));
    }
  } catch {
    // Ignore
  }
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_PING_KEY || e.key === SUMMARY_INDEX_KEY) notifyBestLapsChanged(false);
  });
}

/** Subscribes to local PB saves/deletes (including across open tabs, e.g. /play -> /) */
export function subscribeBestLaps(listener: () => void): () => void {
  ensureCrossTabSubscription();
  lapListeners.add(listener);
  return () => {
    lapListeners.delete(listener);
  };
}

/** Opens the lap database once; resolves null when IndexedDB is unavailable */
export function openDb(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        if (typeof indexedDB === "undefined") {
          resolve(null);
          return;
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
          if (!db.objectStoreNames.contains(LATEST_STORE_NAME)) {
            db.createObjectStore(LATEST_STORE_NAME);
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          // Another tab changed the schema: close and reopen on next use
          db.onversionchange = () => {
            db.close();
            dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    }).then((db) => {
      // A failed open is not cached: a transient error (or storage freed later) gets another try on the next call
      if (!db) dbPromise = null;
      return db;
    });
  }
  return dbPromise;
}

/** Lightweight extraction of summary metadata from a raw stored record or summary index entry */
export function extractBestLapSummary(raw: unknown): BestLapSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.trackId !== "string" || !r.trackId) return null;
  const vehicle = foldVehicleModelId(r.vehicle);
  if (!isVehicleModelId(vehicle)) return null;
  if (typeof r.lapTimeMs !== "number" || !Number.isFinite(r.lapTimeMs) || r.lapTimeMs <= 0) return null;
  const cond = r.conditions && typeof r.conditions === "object" ? (r.conditions as Record<string, unknown>) : null;
  const rawPv = typeof r.physicsVersion === "number" ? r.physicsVersion : cond?.physicsVersion;
  const pv = typeof rawPv === "number" && Number.isFinite(rawPv) ? rawPv : undefined;
  const recordedAt = typeof r.recordedAt === "number" && Number.isFinite(r.recordedAt) ? r.recordedAt : 0;
  // As validateLapRecording reads it: a lap that names its mod car is a mod lap
  const modCar = lapModCar({
    trackId: r.trackId,
    mod: r.mod === true || isLapModCarId(r.modCar) ? true : undefined,
    modCar: isLapModCarId(r.modCar) ? r.modCar : undefined,
  });
  return {
    trackId: r.trackId,
    vehicle,
    ...(modCar ? { modCar } : {}),
    lapTimeMs: r.lapTimeMs,
    ...(pv !== undefined ? { physicsVersion: pv } : {}),
    recordedAt,
  };
}

/** Fast cached summary list of every stored personal best, fastest first (backed by a compact localStorage index) */
export async function listBestLapSummaries(): Promise<readonly BestLapSummary[]> {
  if (summariesCache) return summariesCache;
  const indexed = readSummaryIndex();
  if (indexed) {
    const out = Object.values(indexed).sort((a, b) => a.lapTimeMs - b.lapTimeMs);
    summariesCache = out;
    scheduleIdleReconcile(indexed);
    return out;
  }
  const built = await buildSummaryMapFromIdb();
  if (!built) return [];
  writeSummaryIndex(built);
  const out = Object.values(built).sort((a, b) => a.lapTimeMs - b.lapTimeMs);
  summariesCache = out;
  return out;
}

/**
 * Picks the headline personal best for a circuit:
 *   1. Current physics revision + currently selected car (fastest across assist/weather boards)
 *   2. Current physics revision + any car (fallback, flagged `forCurrentCar: false` so UI shows its car tag)
 *   3. Older physics revision + currently selected car
 *   4. Older physics revision + any car
 * The selected car is `preferredVehicle`'s own, or the mod car `preferredModCar` on it. A mod car's laps are never
 * another car's fallback: the tag names a car by its vehicle model, which would name the model's own car
 */
export function bestLapForCircuit(
  summaries: readonly BestLapSummary[],
  trackId: string,
  preferredVehicle?: VehicleModelId | null,
  preferredModCar: string | null = null,
): CircuitBestLap | null {
  let curSame: BestLapSummary | null = null;
  let curAny: BestLapSummary | null = null;
  let oldSame: BestLapSummary | null = null;
  let oldAny: BestLapSummary | null = null;

  for (let i = 0; i < summaries.length; i++) {
    const s = summaries[i];
    if (s.trackId !== trackId) continue;
    const isCurrentPhysics = s.physicsVersion !== undefined && s.physicsVersion === lapPhysicsVersion(s.vehicle, trackId);
    const sameCar = preferredVehicle != null && s.vehicle === preferredVehicle && (s.modCar ?? null) === preferredModCar;
    const anyCar = s.modCar === undefined;
    if (isCurrentPhysics) {
      if (sameCar && (!curSame || s.lapTimeMs < curSame.lapTimeMs)) curSame = s;
      if (anyCar && (!curAny || s.lapTimeMs < curAny.lapTimeMs)) curAny = s;
    } else {
      if (sameCar && (!oldSame || s.lapTimeMs < oldSame.lapTimeMs)) oldSame = s;
      if (anyCar && (!oldAny || s.lapTimeMs < oldAny.lapTimeMs)) oldAny = s;
    }
  }

  if (curSame) return { lapTimeMs: curSame.lapTimeMs, vehicle: curSame.vehicle, forCurrentCar: true, legacyPhysics: false };
  if (curAny) return { lapTimeMs: curAny.lapTimeMs, vehicle: curAny.vehicle, forCurrentCar: false, legacyPhysics: false };
  if (oldSame) return { lapTimeMs: oldSame.lapTimeMs, vehicle: oldSame.vehicle, forCurrentCar: true, legacyPhysics: true };
  if (oldAny) return { lapTimeMs: oldAny.lapTimeMs, vehicle: oldAny.vehicle, forCurrentCar: false, legacyPhysics: true };
  return null;
}

/**
 * Fastest personal best per vehicle for a circuit (current physics preferred per car), fastest first: the game's own
 * cars' (a mod car's laps would be named after its vehicle model's own car)
 */
export function bestLapsByVehicleForCircuit(
  summaries: readonly BestLapSummary[],
  trackId: string,
): { vehicle: VehicleModelId; lapTimeMs: number; legacyPhysics: boolean }[] {
  const byVehicle = new Map<VehicleModelId, { lapTimeMs: number; legacyPhysics: boolean }>();
  for (const s of summaries) {
    if (s.trackId !== trackId || s.modCar !== undefined) continue;
    const legacy = s.physicsVersion === undefined || s.physicsVersion !== lapPhysicsVersion(s.vehicle, trackId);
    const prev = byVehicle.get(s.vehicle);
    if (!prev || (prev.legacyPhysics && !legacy) || (prev.legacyPhysics === legacy && s.lapTimeMs < prev.lapTimeMs)) {
      byVehicle.set(s.vehicle, { lapTimeMs: s.lapTimeMs, legacyPhysics: legacy });
    }
  }
  return [...byVehicle.entries()]
    .map(([vehicle, v]) => ({ vehicle, ...v }))
    .sort((a, b) => Number(a.legacyPhysics) - Number(b.legacyPhysics) || a.lapTimeMs - b.lapTimeMs);
}

/**
 * Every stored personal best's summary under its store key (the cloud save, src/lib/account, keys best laps by it).
 * Read from the summary index, so no recording is loaded; the index is built from IndexedDB when there is none.
 */
export async function listBestLapIndex(): Promise<Record<string, BestLapSummary>> {
  await listBestLapSummaries();
  return readSummaryIndex() ?? (await buildSummaryMapFromIdb()) ?? {};
}
