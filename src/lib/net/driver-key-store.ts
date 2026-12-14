/**
 * Lightweight browser storage for the driver key (`bugesera.driverKey`).
 * Kept apart from driver-key.ts (which re-exports loadDriverKey and getOrCreateDriverKey) so
 * homepage components like BmcCodePanel can read or mint the key without pulling profile-file.ts
 * or player-settings.ts into the landing bundle.
 */
export const DRIVER_KEY_STORAGE_KEY = "bugesera.driverKey";
export const DRIVER_KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

/** The key minted while storage is blocked; lost with the page */
let sessionKey: string | null = null;

export function clearSessionDriverKey(): void {
  sessionKey = null;
}

function base64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The saved key, or null when there is none (or storage is blocked) */
export function loadDriverKey(): string | null {
  try {
    const key = localStorage.getItem(DRIVER_KEY_STORAGE_KEY);
    return key && DRIVER_KEY_PATTERN.test(key) ? key : null;
  } catch {
    return null;
  }
}

export function saveDriverKey(key: string): boolean {
  try {
    localStorage.setItem(DRIVER_KEY_STORAGE_KEY, key);
    sessionKey = null;
    return true;
  } catch {
    return false;
  }
}

/** The saved key, or the in-memory session key if storage is blocked */
export function currentDriverKey(): string | null {
  return loadDriverKey() ?? sessionKey;
}

/** The saved key, or a new random one (32 bytes) saved for next time */
export function getOrCreateDriverKey(): string {
  const existing = loadDriverKey() ?? sessionKey;
  if (existing) return existing;
  const key = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  // Storage blocked: keep it for this session at least, or every upload would mint a new key and the player's own
  // name would read as taken on the second one
  if (!saveDriverKey(key)) sessionKey = key;
  return key;
}
