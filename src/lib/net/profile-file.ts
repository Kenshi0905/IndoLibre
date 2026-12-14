/**
 * The "Save all" file: the player's settings and progress with their driver key, to take them to a browser or a
 * desktop app whose storage starts empty (the app serves the game from 127.0.0.1, another origin than librecorsa.org,
 * so it can't read what the website kept). Settings > Profile and data > Data saves it; Load there, under Lap times,
 * or on the desktop app's first setup step reads it (driver-key.ts importDriverKeyFile).
 *
 * It holds the keys the cloud save carries (save-model.ts KEY_CLASSES "synced": settings in full, setups, liveries,
 * careers, race history, the last car and circuit) and a few of this device's that go with them (PAIRED). Laps and
 * ghosts (IndexedDB), mods, hardware notes, network tokens and the sync's own records stay behind. A file is
 * untrusted: what it may write is checked again on the way in, value by value.
 *
 * Pure over a StorageLike, as save-model.ts is: scripts/verify/verify-profile-file.ts runs it as the browser does.
 */
import { classifyKey, SETTINGS_KEY, type StorageLike } from "@/lib/account/save-model";
import { FFB_POLARITY_V2_KEY, ONBOARDED_STORAGE_KEY, SPOTTER_DEFAULT_OFF_V2_KEY } from "@/lib/settings/player-settings";

export const PROFILE_FILE_TYPE = "librecorsa-profile";
export const PROFILE_FILE_VERSION = 1;
/** Largest file read: race history and careers are the big ones, far below this */
export const MAX_PROFILE_FILE_BYTES = 4 * 1024 * 1024;

/**
 * This device's keys that belong with the settings: the settings' migration marks (without them the next load would
 * migrate the moved settings a second time and flip the wheel's force), the player's own rules kept while a challenge
 * or a career round had its own (put back over the settings at the next start), the first-run mark (a player bringing
 * their settings has been through setup) and the controller's vibration. A file with the settings and without one of
 * the first three takes it off here too: the settings it brings stand on their own.
 */
const PAIRED_WITH_SETTINGS: readonly string[] = [FFB_POLARITY_V2_KEY, SPOTTER_DEFAULT_OFF_V2_KEY, "librecorsa.ownRules"];
const PAIRED: readonly string[] = [...PAIRED_WITH_SETTINGS, ONBOARDED_STORAGE_KEY, "bugesera.rumble"];

/** Whether a file may carry (and write) this key */
export const profileKeyAllowed = (key: string): boolean => classifyKey(key) === "synced" || PAIRED.includes(key);

export interface ProfileFile {
  type: typeof PROFILE_FILE_TYPE;
  version: typeof PROFILE_FILE_VERSION;
  name: string;
  code?: string;
  /** The driver key; left out when this browser has none yet */
  key?: string;
  entries: Record<string, string>;
}

/** This storage's share for the file */
export function collectProfileEntries(storage: StorageLike): Record<string, string> {
  const entries: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key === null || !profileKeyAllowed(key)) continue;
    const value = storage.getItem(key);
    if (value !== null) entries[key] = value;
  }
  return entries;
}

export function profileFileBody(entries: Record<string, string>, name: string, code: string | undefined, key: string | null): ProfileFile {
  return {
    type: PROFILE_FILE_TYPE,
    version: PROFILE_FILE_VERSION,
    name,
    ...(code ? { code } : {}),
    ...(key ? { key } : {}),
    entries,
  };
}

/**
 * The entries a file's `entries` field may write, or null when it isn't one: string values only, keys the file may
 * carry only. A file with the settings and without a migration mark is a save from before that migration: the mark
 * is taken off here too (null), so this device migrates the settings as the other would have. The same for the
 * player's own rules: without them in the file, this device's would be put back over the settings the file brings.
 */
export function readProfileEntries(raw: unknown): Record<string, string | null> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && profileKeyAllowed(key)) out[key] = value;
  }
  if (typeof out[SETTINGS_KEY] === "string") {
    for (const mark of PAIRED_WITH_SETTINGS) if (!(mark in out)) out[mark] = null;
  }
  return out;
}

/**
 * Writes the entries (null takes a key off). All or nothing: a write the storage refuses (full, blocked) puts back
 * what was there before, and the answer is false.
 */
export function applyProfileEntries(storage: StorageLike, entries: Record<string, string | null>): boolean {
  const before = new Map<string, string | null>();
  try {
    for (const [key, value] of Object.entries(entries)) {
      if (!before.has(key)) before.set(key, storage.getItem(key));
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
    }
    return true;
  } catch {
    try {
      for (const [key, value] of before) {
        if (value === null) storage.removeItem(key);
        else storage.setItem(key, value);
      }
    } catch {
      // Storage gone altogether: nothing more to put back
    }
    return false;
  }
}

/** Whether a chosen file is a Save all file: Load asks first then, as it replaces this browser's settings and progress */
export async function isProfileFile(file: Blob): Promise<boolean> {
  if (file.size > MAX_PROFILE_FILE_BYTES) return false;
  try {
    const raw: unknown = JSON.parse(await file.text());
    return typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === PROFILE_FILE_TYPE;
  } catch {
    return false;
  }
}
