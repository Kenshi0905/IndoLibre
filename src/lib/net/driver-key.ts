/**
 * The driver key: a random secret kept in this browser that claims the player's name on the online board
 * (cloudflare/api/board.ts stores only its SHA-256). It is sent with uploads, renames, key lookups, account joins,
 * race reports and supporter codes, and to the race server in an open race (`identify`, multiplayer-sync.ts: a finish
 * there claims a free name too, cloudflare/api/results.ts), and nowhere else. It is never written into lap or ghost
 * files, and can be exported to a file to move to another browser or device.
 */
import { text as t } from "@/lib/text";
import { codeFromName, sanitizeDriverCode, sanitizeDriverName, type DriverProfile } from "@/lib/settings/player-settings";
import { driverNameKey } from "./board-client";
import { nameProblem } from "./name-filter";
import {
  applyProfileEntries,
  collectProfileEntries,
  MAX_PROFILE_FILE_BYTES,
  PROFILE_FILE_TYPE,
  PROFILE_FILE_VERSION,
  profileFileBody,
  readProfileEntries,
} from "./profile-file";

import {
  clearSessionDriverKey,
  currentDriverKey,
  DRIVER_KEY_PATTERN as KEY_PATTERN,
  DRIVER_KEY_STORAGE_KEY as STORAGE_KEY,
  getOrCreateDriverKey,
  loadDriverKey,
  saveDriverKey,
} from "./driver-key-store";

export { getOrCreateDriverKey, loadDriverKey };

const FILE_TYPE = "librecorsa-driver-key";
const MAX_FILE_BYTES = 4096;

function downloadJson(body: unknown, fileName: string): boolean {
  try {
    const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

/** Downloads the key as librecorsa-driver-key.json; false when this browser has no key yet */
export function exportDriverKeyFile(driverName: string, driverCode?: string): boolean {
  const key = currentDriverKey();
  if (!key) return false;
  const body = {
    type: FILE_TYPE,
    version: 1,
    name: driverName,
    ...(driverCode ? { code: driverCode } : {}),
    key,
  };
  return downloadJson(body, "librecorsa-driver-key.json");
}

/**
 * Downloads the settings and progress with the key (profile-file.ts) as librecorsa-save.json, for the desktop app or
 * another browser; false when the storage can't be read or the download is blocked
 */
export function exportProfileFile(driverName: string, driverCode?: string): boolean {
  try {
    const body = profileFileBody(collectProfileEntries(localStorage), driverName, driverCode, currentDriverKey());
    return downloadJson(body, "librecorsa-save.json");
  } catch {
    return false;
  }
}

/**
 * Reads an exported key file and makes it this browser's key; resolves the name (and optional code) it was saved with.
 * A "Save all" file (profile-file.ts) writes its settings and progress too, and its key when it has one: `restored`,
 * and the page must reload without saving its own settings over them. With `keyOnly` (Lap times' Import key, which
 * asks nothing first) only its key is taken.
 */
export async function importDriverKeyFile(
  file: File,
  keyOnly = false,
): Promise<{ ok: true; name: string; code: string; restored?: boolean } | { ok: false; error: string }> {
  const notAKey = { ok: false as const, error: t("game.driverKey.notAKeyFile") };
  try {
    if (file.size > MAX_PROFILE_FILE_BYTES) return notAKey;
    const raw: unknown = JSON.parse(await file.text());
    if (typeof raw !== "object" || raw === null) return notAKey;
    const { type, version, key, name, code, entries } = raw as Record<string, unknown>;
    const identity = {
      name: typeof name === "string" ? name.slice(0, 64) : "",
      code: typeof code === "string" ? code.slice(0, 16) : "",
    };
    if (type === PROFILE_FILE_TYPE) {
      if (version !== PROFILE_FILE_VERSION) return notAKey;
      if (key !== undefined && (typeof key !== "string" || !KEY_PATTERN.test(key))) return notAKey;
      if (keyOnly) {
        if (typeof key !== "string") return notAKey;
        return saveDriverKey(key) ? { ok: true, ...identity } : { ok: false, error: t("game.driverKey.blocked") };
      }
      const writes = readProfileEntries(entries);
      if (!writes) return notAKey;
      // The key in the same all-or-nothing write: a key the storage refuses puts the settings and progress back too
      if (!applyProfileEntries(localStorage, typeof key === "string" ? { ...writes, [STORAGE_KEY]: key } : writes)) {
        return { ok: false, error: t("game.driverKey.blocked") };
      }
      if (typeof key === "string") clearSessionDriverKey();
      return { ok: true, ...identity, restored: true };
    }
    // A key file is small: older builds read no more than this, and neither does this one
    if (file.size > MAX_FILE_BYTES) return notAKey;
    if (type !== FILE_TYPE || typeof key !== "string" || !KEY_PATTERN.test(key)) return notAKey;
    if (!saveDriverKey(key)) return { ok: false, error: t("game.driverKey.blocked") };
    return { ok: true, ...identity };
  } catch {
    return notAKey;
  }
}

/** Identity fields learned from an exported key file or from POST /api/drivers/lookup */
export interface ImportedDriverIdentity {
  name?: string | null;
  code?: string | null;
  /** Canonical lower-cased claim key when the server found a claim without a display-cased lap or race row */
  nameKey?: string | null;
}

const cleanPrintableName = (raw: string | null | undefined): string | null => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.replace(/[\u0000-\u001f\u007f<>]/g, "").trim();
  if (!trimmed) return null;
  const sanitized = sanitizeDriverName(trimmed);
  return nameProblem(sanitized) ? null : sanitized;
};

const cleanCode = (raw: string | null | undefined): string | null => {
  if (typeof raw !== "string") return null;
  const letters = raw.normalize("NFD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);
  return letters.length > 0 ? sanitizeDriverCode(letters) : null;
};

/**
 * Picks the display name to restore from `identity` (server lookup or key file), preserving `fallback.name`'s letter
 * casing when the server only has a lower-cased `nameKey` for the same name. Returns null when neither carries a valid
 * name.
 */
export function resolveImportedDriverName(
  identity: ImportedDriverIdentity,
  fallback?: { name?: string | null },
): string | null {
  const direct = cleanPrintableName(identity.name);
  if (direct) return direct;
  const fallbackName = cleanPrintableName(fallback?.name);
  const key = typeof identity.nameKey === "string" ? identity.nameKey.trim() : "";
  if (key) {
    if (fallbackName && driverNameKey(fallbackName) === key) return fallbackName;
    return cleanPrintableName(key);
  }
  return fallbackName;
}

/**
 * Applies an imported key's driver name and three-letter code onto `prev` without renaming anything on the online
 * boards (the imported key already owns the name there). Marks the profile as non-generated when a name is restored,
 * derives the code from the restored name when switching away from a generated or different identity unless an explicit
 * code is provided, and returns `prev` unchanged when nothing differs.
 */
export function applyImportedDriverIdentity(
  prev: DriverProfile,
  identity: ImportedDriverIdentity,
  fallback?: { name?: string | null; code?: string | null },
): DriverProfile {
  const nextName = resolveImportedDriverName(identity, fallback);
  const directCode = cleanCode(identity.code);
  const fallbackName = cleanPrintableName(fallback?.name);
  const fallbackCode =
    cleanCode(fallback?.code) &&
    (!nextName || !fallbackName || driverNameKey(nextName) === driverNameKey(fallbackName))
      ? cleanCode(fallback?.code)
      : null;
  const explicitCode = directCode ?? fallbackCode;

  let nextCode = prev.code;
  if (explicitCode) {
    nextCode = explicitCode;
  } else if (nextName && (prev.generated || driverNameKey(nextName) !== driverNameKey(prev.name))) {
    nextCode = codeFromName(nextName);
  }

  if (!nextName) {
    return nextCode === prev.code ? prev : { ...prev, code: nextCode };
  }
  if (nextName === prev.name && nextCode === prev.code && !prev.generated) return prev;
  return { ...prev, name: nextName, code: nextCode, generated: false };
}
