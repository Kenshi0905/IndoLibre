/**
 * A private room's own code and optional password, for a league that posts the same link every week.
 *
 * The password never leaves the browser: the host and each guest send the room server a key, the SHA-256 of the room
 * code and the password, and the server lets a guest in only when its key matches the host's
 * (cloudflare/api/room.ts). Rooms paired by the public broker (no room server) have no password check.
 */

/** A code the host picks: letters and digits, as the room server takes them (room.ts ROOM_CODE_RE) */
export const CUSTOM_ROOM_CODE_RE = /^[A-Z0-9]{3,6}$/;
/** A room key on the wire: 64 hex digits */
export const ROOM_KEY_RE = /^[0-9a-f]{64}$/;
/** The longest password the room settings take (characters) */
export const ROOM_PASSWORD_MAX = 64;

/** A typed room code as the rooms use it: without the invite's LC- (or old RWA-) prefix, upper case, letters and digits only, six at most */
export const normalizeRoomCode = (raw: string): string =>
  raw
    .trim()
    .toUpperCase()
    .replace(/^(RWA|LC)-/, '')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);

/** The key for a room's password; null for no password (empty), or where this browser can't hash (an insecure page) */
export async function roomKeyFor(code: string, password: string): Promise<string | null> {
  const pw = Array.from(password.normalize('NFC')).slice(0, ROOM_PASSWORD_MAX).join('');
  if (!pw) return null;
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(`librecorsa-room:${normalizeRoomCode(code)}:${pw}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** This browser can hash a room password (crypto.subtle: https pages and localhost) */
export const canUseRoomPassword = (): boolean => typeof crypto !== 'undefined' && crypto.subtle !== undefined;
