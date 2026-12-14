/**
 * Browser storage for lap ghosts: personal bests in IndexedDB, plus .json ghost files
 * exported to and imported from the user's disk. Every call degrades to null / false / []
 * when storage is unavailable (SSR, private windows, blocked site data). The bests' summaries (times without the
 * recordings) are ghost-summaries.ts's, re-exported here.
 */
import type { VehicleModelId } from "@/types/f1";
import { validateLapRecording } from "@/lib/sim/lap-recorder";
import { lapBoardClass, lapModCar, type LapRecording } from "@/lib/sim/lap-types";
import { extractBestLapSummary, LATEST_STORE_NAME, notifyBestLapsChanged, openDb, patchSummaryIndex, STORE_NAME } from "./ghost-summaries";

export {
  bestLapForCircuit,
  bestLapsByVehicleForCircuit,
  extractBestLapSummary,
  listBestLapIndex,
  listBestLapSummaries,
  subscribeBestLaps,
  type BestLapSummary,
  type CircuitBestLap,
} from "./ghost-summaries";

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/**
 * Store key of a personal best: one per circuit, car and board class (assists, realism, surface, physics revision),
 * as the online boards split them, so an assisted lap never replaces the pro best. Laps saved before the split (no
 * conditions) keep the old circuit|car key. A mod car's laps (lap-types.ts `lapModCar`) add its id,
 * "<track>|<vehicle>|<board>|<mod car>": it shares its vehicle model's id, and this keeps its best, latest lap and ghost
 * apart from the model's own car's. The game's own cars keep the keys they always had
 */
function lapKey(trackId: string, vehicle: VehicleModelId, board: string | null = null, modCar: string | null = null): string {
  if (modCar) return `${trackId}|${vehicle}|${board ?? ""}|${modCar}`;
  return board ? `${trackId}|${vehicle}|${board}` : `${trackId}|${vehicle}`;
}

const boardOf = (lap: LapRecording): string | null => (lap.conditions ? lapBoardClass(lap.conditions) : null);

/** The key a personal best is saved under: its circuit, car (its mod car's, if any) and board class */
const keyOfLap = (lap: LapRecording): string => lapKey(lap.trackId, lap.vehicle, boardOf(lap), lapModCar(lap));

/** A lap moved off a key that isn't its own (`moveStray`): `lap` is null when a faster one was already there */
interface MovedLap {
  from: string;
  to: string;
  lap: LapRecording | null;
}

/**
 * Moves a lap found under a key that isn't its own to its own key, unless a faster lap of the same car is there already,
 * and takes it off `from`. Such a lap is a mod car's, saved under its vehicle model's key before mod cars kept their own
 * (marked `mod` on one of the game's own circuits, so `lapModCar` tells it apart): left there it would stand in the
 * model's own car's best and ghost. Runs inside the caller's readwrite transaction; `moved` collects what the summary
 * index must follow once it commits (`patchMoved`)
 */
function moveStray(store: IDBObjectStore, from: string, lap: LapRecording, moved: MovedLap[]): void {
  const to = keyOfLap(lap);
  if (to === from) return;
  const entry: MovedLap = { from, to, lap: null };
  moved.push(entry);
  const there = store.get(to);
  there.onsuccess = () => {
    const best = validateLapRecording(there.result ?? null);
    if (best && lapModCar(best) === lapModCar(lap) && best.lapTimeMs <= lap.lapTimeMs) return;
    store.put(lap, to);
    entry.lap = lap;
  };
  store.delete(from);
}

/** Brings the summary index in line with laps `moveStray` moved, once their transaction committed */
function patchMoved(moved: readonly MovedLap[]): void {
  for (const m of moved) {
    patchSummaryIndex(m.from, null);
    const summary = m.lap ? extractBestLapSummary(m.lap) : null;
    if (summary) patchSummaryIndex(m.to, summary);
  }
}

/** A stored lap under a key that isn't its own (`moveStray`), validated; null for one that is where it belongs */
const strayAt = (key: string, raw: unknown): LapRecording | null => {
  const lap = validateLapRecording(raw);
  return lap && lapModCar(lap) !== null && keyOfLap(lap) !== key ? lap : null;
};

/** Moves the laps found under keys that aren't theirs (`moveStray`), checking each again inside the move's transaction */
function moveStrays(db: IDBDatabase, keys: readonly string[]): void {
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const moved: MovedLap[] = [];
    for (const key of keys) {
      const req = store.get(key);
      req.onsuccess = () => {
        const stray = strayAt(key, req.result ?? null);
        if (stray) moveStray(store, key, stray, moved);
      };
    }
    tx.oncomplete = () => {
      if (!moved.length) return;
      patchMoved(moved);
      notifyBestLapsChanged();
    };
  } catch {
    // Storage gone: the laps stay where they are, and the next listing tries again
  }
}

/** Runs one request in its own transaction; resolves null on any failure */
function runRequest<T>(
  mode: IDBTransactionMode,
  build: (store: IDBObjectStore) => IDBRequest<T>,
  storeName: string = STORE_NAME,
): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) {
          resolve(null);
          return;
        }
        try {
          const tx = db.transaction(storeName, mode);
          const req = build(tx.objectStore(storeName));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

/**
 * Personal-best lap for a circuit and car on a board class, or null. Without a class (or with no lap on it yet) a
 * best saved before boards were split is used, being of unknown class. The car is `vehicle`'s own, or the mod car
 * `modCar` on it (lap-types.ts `lapModCar`): never another car's lap, so a mod car's lap still under its vehicle
 * model's key (`moveStray`) is no best of the model's own car.
 */
export async function loadBestLap(
  trackId: string,
  vehicle: VehicleModelId,
  board: string | null = null,
  modCar: string | null = null,
): Promise<LapRecording | null> {
  const read = async (key: string) => {
    const raw = await runRequest("readonly", (store) => store.get(key));
    if (raw === null || raw === undefined) return null;
    const lap = validateLapRecording(raw);
    return lap && lap.trackId === trackId && lap.vehicle === vehicle && lapModCar(lap) === modCar ? lap : null;
  };
  // A best saved before the 2026 Prototype was renamed sits under its old id
  const old = vehicle === "lc26" && !modCar ? ("vf26" as VehicleModelId) : null; // keep-old-id
  if (board) {
    const lap = (await read(lapKey(trackId, vehicle, board, modCar))) ?? (old ? await read(lapKey(trackId, old, board)) : null);
    if (lap) return lap;
  }
  const legacy = (await read(lapKey(trackId, vehicle, null, modCar))) ?? (old ? await read(lapKey(trackId, old)) : null);
  return legacy && (!board || boardOf(legacy) === null || boardOf(legacy) === board) ? legacy : null;
}

/**
 * Stores the lap if it is faster than the stored one of its car (or none is stored); resolves true when stored. A mod
 * car's lap goes under its own key (`lapKey`); a mod car's lap still under the key of its vehicle model's own car is
 * moved to its own key first (`moveStray`), so it no longer keeps that car's slower laps out.
 */
export async function saveBestLapIfFaster(rec: LapRecording): Promise<boolean> {
  const lap = validateLapRecording(rec);
  if (!lap) return false;
  const db = await openDb();
  if (!db) return false;
  const modCar = lapModCar(lap);
  const key = keyOfLap(lap);
  // A best saved before the 2026 Prototype was renamed counts too: a slower first lap under the new id must not hide it
  const oldKey = lap.vehicle === "lc26" && !modCar ? lapKey(lap.trackId, "vf26" as VehicleModelId, boardOf(lap)) : null; // keep-old-id
  return new Promise<boolean>((resolve) => {
    try {
      // Read and write in one transaction so two laps cannot race each other
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      let stored = false;
      const moved: MovedLap[] = [];
      const current = store.get(key);
      const put = () => {
        store.put(lap, key);
        stored = true;
      };
      current.onsuccess = () => {
        const here = validateLapRecording(current.result ?? null);
        // Another car's lap under this key is no best of this car's: it moves to its own
        const stray = here && lapModCar(here) !== modCar ? here : null;
        if (stray) moveStray(store, key, stray, moved);
        const best = stray ? null : here;
        if (best && best.lapTimeMs <= lap.lapTimeMs) return;
        if (!oldKey) return put();
        const prior = store.get(oldKey);
        prior.onsuccess = () => {
          const older = validateLapRecording(prior.result ?? null);
          if (older && lapModCar(older) === null && older.lapTimeMs <= lap.lapTimeMs) return;
          put();
        };
      };
      tx.oncomplete = () => {
        patchMoved(moved);
        if (stored) {
          const summary = extractBestLapSummary(lap);
          if (summary) patchSummaryIndex(key, summary);
        }
        if (stored || moved.length) notifyBestLapsChanged();
        resolve(stored);
      };
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/** The personal best stored under a store key ("<track>|<car>|<board>"), validated; null when there is none */
export async function loadBestLapByKey(key: string): Promise<LapRecording | null> {
  const raw = await runRequest("readonly", (store) => store.get(key));
  return raw === null || raw === undefined ? null : validateLapRecording(raw);
}

/**
 * Every stored personal best (for the local leaderboard and Lap times), fastest first; each names its car by its
 * vehicle model and mod car (lap-types.ts `lapModCar`). A mod car's lap found under its vehicle model's key is moved to
 * its own (`moveStray`), in a transaction after this read, so a read that follows already finds it there
 */
export async function listBestLaps(): Promise<LapRecording[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise<LapRecording[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      tx.oncomplete = () => {
        const keys = keysReq.result ?? [];
        const vals = valsReq.result ?? [];
        const laps: LapRecording[] = [];
        const strays: string[] = [];
        for (let i = 0; i < vals.length; i++) {
          const lap = validateLapRecording(vals[i]);
          if (!lap) continue;
          laps.push(lap);
          const key = String(keys[i] ?? "");
          if (lapModCar(lap) !== null && keyOfLap(lap) !== key) strays.push(key);
        }
        if (strays.length) moveStrays(db, strays);
        resolve(laps.sort((a, b) => a.lapTimeMs - b.lapTimeMs));
      };
      tx.onabort = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

/**
 * Removes the stored personal best for a circuit and car (on one board class; without one, the unsplit best), the
 * mod car `modCar`'s when given
 */
export async function deleteBestLap(trackId: string, vehicle: VehicleModelId, board: string | null = null, modCar: string | null = null): Promise<void> {
  const key = lapKey(trackId, vehicle, board, modCar);
  const res = await runRequest("readwrite", (store) => store.delete(key));
  if (res === null) return;
  patchSummaryIndex(key, null);
  if (vehicle === "lc26" && !modCar) {
    const oldKey = lapKey(trackId, "vf26" as VehicleModelId, board); // keep-old-id
    const oldRes = await runRequest("readwrite", (store) => store.delete(oldKey));
    if (oldRes !== null) patchSummaryIndex(oldKey, null);
  }
  notifyBestLapsChanged();
}

/** Persists the player's most recent completed lap for a track/car (a mod car's under its own key) in the lap database */
export async function saveLatestLap(rec: LapRecording): Promise<void> {
  const lap = validateLapRecording(rec);
  if (!lap) return;
  await runRequest("readwrite", (store) => store.put(lap, lapKey(lap.trackId, lap.vehicle, null, lapModCar(lap))), LATEST_STORE_NAME);
}

/**
 * Loads the player's most recent completed lap for a track/car (`vehicle`'s own, or the mod car `modCar` on it) from the
 * lap database. Never another car's: a mod car's lap saved under its vehicle model's key before mod cars kept their own
 * is skipped, and the model's own car's next lap takes its place
 */
export async function loadLatestLap(trackId: string, vehicle: VehicleModelId, modCar: string | null = null): Promise<LapRecording | null> {
  const raw = await runRequest("readonly", (store) => store.get(lapKey(trackId, vehicle, null, modCar)), LATEST_STORE_NAME);
  if (raw === null || raw === undefined) return null;
  const lap = validateLapRecording(raw);
  return lap && lap.trackId === trackId && lap.vehicle === vehicle && lapModCar(lap) === modCar ? lap : null;
}

/** m.ss.mmm, e.g. 1.23.456 for 83456 ms */
function formatLapFileTime(ms: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  return `${minutes}.${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

/** Downloads the lap as a .json ghost file (anchor + Blob URL, revoked afterwards). File name: `ghost-<trackId>-<vehicle>-<m.ss.mmm>.json` */
export function exportLapFile(rec: LapRecording): void {
  try {
    const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "-");
    const blob = new Blob([JSON.stringify(rec)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `ghost-${safe(rec.trackId)}-${safe(rec.vehicle)}-${formatLapFileTime(rec.lapTimeMs)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // Downloads blocked or unavailable: nothing to do
  }
}

/** Reads a user-chosen file (max 5 MB) and validates it with validateLapRecording; resolves null when invalid */
export async function importLapFile(file: File): Promise<LapRecording | null> {
  try {
    if (file.size > MAX_IMPORT_BYTES) return null;
    const text = await file.text();
    return validateLapRecording(JSON.parse(text));
  } catch {
    return null;
  }
}
