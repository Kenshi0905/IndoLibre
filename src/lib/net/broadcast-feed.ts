/**
 * A private room's clean broadcast feed, for a league's stream: the room's invite link with `&broadcast` added opens
 * the game as a spectator with nothing on screen but the race (the TV cameras, the running order, race control, the car
 * followed) and, between races, a card with the next race and its entry list. Made for an OBS browser source: no
 * menus, no buttons, no cursor, no music, no notices. It takes a spectator's place in the room and sees the race as a
 * spectator does (the room's delay); nothing about it runs on a server. No DOM beyond the page's address.
 */
import { parseInviteRoomCode } from './invite-room';

/** The invite link's mark for a broadcast feed */
export const BROADCAST_PARAM = 'broadcast';

/** A page address's query (`?room=LC-ABC123&broadcast`) asks for the broadcast feed: a room's invite with the mark */
export function broadcastIn(search: string): boolean {
  const q = new URLSearchParams(search);
  const mark = q.get(BROADCAST_PARAM);
  if (mark === null || mark === '0' || mark.toLowerCase() === 'false') return false;
  return parseInviteRoomCode(q.get('room')) !== null;
}

let cached: boolean | null = null;

/**
 * This page is a broadcast feed. Read once, from the address the page opened with: in streamer mode the address bar
 * loses `?room=` once the room is joined, and the feed stays one
 */
export function isBroadcastFeed(): boolean {
  if (cached === null) {
    const search = (globalThis as { location?: { search?: string } }).location?.search;
    if (typeof search !== 'string') return false;
    cached = broadcastIn(search);
  }
  return cached;
}

/** A room's broadcast link from its invite link */
export function broadcastLink(inviteUrl: string): string {
  const url = new URL(inviteUrl);
  url.searchParams.set(BROADCAST_PARAM, '1');
  return url.toString();
}
