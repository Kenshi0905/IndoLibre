/**
 * A private room's code: read from a `?room=` invite link, and hidden on screen in streamer mode, so a stream shows
 * neither the code nor the link (the address bar drops `?room=` once the room is joined). Copy and Share still give
 * the real link, off stream. No three.js; the DOM and storage only where there are any (the checks run without).
 */

/** Where the streamer mode choice is kept on this device (account/save-model.ts KEY_CLASSES) */
export const STREAMER_MODE_KEY = "lc.streamerMode";
/** What stands for a room code on screen in streamer mode */
export const MASKED_ROOM_CODE = "••••••";

/** A raw `?room=` value or a typed code (`LC-ABC123`, `rwa-abc123`, `abc123`) as the bare code; null when not one */
export function parseInviteRoomCode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().replace(/^(RWA|LC)-/i, "").toUpperCase().slice(0, 6);
  return code.length >= 3 ? code : null;
}

/** The room code in a `?room=` invite link, normalised to the bare code; null when there is none or it is not one */
export function roomFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  return parseInviteRoomCode(new URLSearchParams(window.location.search).get("room"));
}

/** Takes `?room=` out of the address bar, keeping the rest of it and the page's history state */
export function stripInviteRoomFromUrl(): void {
  if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("room")) return;
    url.searchParams.delete("room");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // A history the page may not change: the link stays
  }
}

/** A room code as it is shown: masked in streamer mode */
export const maskRoomCode = (code: string, streamer: boolean): string => (code && streamer ? MASKED_ROOM_CODE : code);

/**
 * A line of text with the room codes in `codes` masked (also as `LC-<code>`), in streamer mode: the connection lines
 * name the room ("Joining room K7Q2XD…")
 */
export function maskRoomCodesInText(text: string, codes: readonly (string | null | undefined)[], streamer: boolean): string {
  if (!streamer || !text) return text;
  let out = text;
  for (const raw of codes) {
    const code = parseInviteRoomCode(raw ?? null);
    if (!code || !/^[A-Z0-9]+$/.test(code)) continue;
    // The code as the game writes it (upper case), so a word that spells it in the line stays
    out = out.replace(new RegExp(`\\b(?:(?:[Ll][Cc]|[Rr][Ww][Aa])-)?${code}\\b`, "g"), MASKED_ROOM_CODE);
  }
  return out;
}

type StreamerStore = Pick<Storage, "getItem" | "setItem">;
const deviceStorage = (): StreamerStore | null => {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
};

const listeners = new Set<() => void>();
let cached: boolean | null = null;

/** Streamer mode on this device (off until chosen) */
export function loadStreamerMode(storage: StreamerStore | null = deviceStorage()): boolean {
  if (storage === deviceStorage() && cached !== null) return cached;
  let on = false;
  try {
    on = storage?.getItem(STREAMER_MODE_KEY) === "1";
  } catch {
    // No storage: off
  }
  if (storage === deviceStorage()) cached = on;
  return on;
}

/** Switches streamer mode, for every screen showing a code; on, the address bar drops a `?room=` at once */
export function saveStreamerMode(on: boolean, storage: StreamerStore | null = deviceStorage()): void {
  try {
    storage?.setItem(STREAMER_MODE_KEY, on ? "1" : "0");
  } catch {
    // No storage: this page only
  }
  if (storage === deviceStorage()) cached = on;
  if (on) stripInviteRoomFromUrl();
  for (const l of listeners) l();
}

/** For React's useSyncExternalStore */
export function subscribeStreamerMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
