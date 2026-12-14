/**
 * The host's last room settings, kept in this browser (`bugesera.mp-room-config`) and used as the defaults of the next
 * room the player hosts (multiplayer-sync.ts `becomeHost`).
 *
 * Kept: what the host sets for the race itself (laps or time, contact, the class rule, start and launch, grid order,
 * the rules, qualifying, AI drivers and their level, the spectators' delay). Not kept: the circuit and its mod package,
 * the weather, the time of day and the clock speed (a room takes those from where its host is), and a scheduled race's
 * one car. Whatever is read back goes through the lobby's own sanitiser (wire.ts `sanitizeLobbySettings`), and only
 * the fields the saved value named are taken from it, so an old or a damaged value falls back to the room's defaults.
 *
 * No three.js and no DOM beyond localStorage: the verify scripts import this file.
 */
import { sanitizeLobbySettings, type LobbySettings } from './wire';

export const ROOM_CONFIG_KEY = 'bugesera.mp-room-config';

/** The settings a room keeps for the host's next one */
const KEPT = [
  'laps',
  'raceMinutes',
  'collisions',
  'carClass',
  'startType',
  'manualStart',
  'gridOrder',
  'rules',
  'qualifyingMinutes',
  'aiDrivers',
  'aiSkill',
  'watchDelayS',
] as const satisfies readonly (keyof LobbySettings)[];

export interface RoomConfig {
  settings: Partial<LobbySettings>;
  /** The host picked the start by hand, so picking a car class does not set it (`setLobbySettings`) */
  startPicked: boolean;
}

/** The part of a room's settings that is kept */
export function roomConfigOf(settings: LobbySettings, startPicked: boolean): RoomConfig {
  const kept: Record<string, unknown> = {};
  for (const k of KEPT) if (settings[k] !== undefined) kept[k] = settings[k];
  return { settings: kept as Partial<LobbySettings>, startPicked };
}

/** A kept value as read back, sanitised; null when it is not one */
export function parseRoomConfig(raw: string | null | undefined): RoomConfig | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const given = (data as { settings?: unknown }).settings;
  if (!given || typeof given !== 'object' || Array.isArray(given)) return null;
  const clean = sanitizeLobbySettings(given, 'private');
  const raws = given as Record<string, unknown>;
  const valid: Partial<Record<(typeof KEPT)[number], boolean>> = {
    // The sanitiser fills these three in when they are wrong: a wrong one is left out instead, for the room's default
    laps: typeof raws.laps === 'number' && Number.isFinite(raws.laps),
    collisions: clean.collisions === raws.collisions,
    carClass: clean.carClass === raws.carClass,
  };
  const kept: Record<string, unknown> = {};
  for (const k of KEPT) {
    if (!(k in raws) || clean[k] === undefined || valid[k] === false) continue;
    kept[k] = clean[k];
  }
  return { settings: kept as Partial<LobbySettings>, startPicked: (data as { startPicked?: unknown }).startPicked === true };
}

export function loadRoomConfig(): RoomConfig | null {
  try {
    return typeof localStorage === 'undefined' ? null : parseRoomConfig(localStorage.getItem(ROOM_CONFIG_KEY));
  } catch {
    return null;
  }
}

export function saveRoomConfig(settings: LobbySettings, startPicked: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(ROOM_CONFIG_KEY, JSON.stringify({ v: 1, ...roomConfigOf(settings, startPicked) }));
  } catch {
    // Storage full or blocked: the next room starts from the defaults
  }
}
