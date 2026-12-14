/**
 * A private room's AI drivers as its lobby lists them: who they are, under which reserved ids, in which car and
 * livery. The cars themselves run in room-ai.ts, on the host only. No physics here: the lobby (multiplayer-sync.ts)
 * reads this.
 */
import { dedupeDriverCodes, MAX_ROOM_AI, ROOM_AI_ID_PREFIX, type RoomAiDriver } from '@/lib/net/wire';
import { liveriesForCar, liveryForDriverCode } from '@/lib/track-data';
import type { VehicleModelId } from '@/types/f1';
import { aiDriversFor } from './ai-drivers';
import { AI_SKILL_LEVELS } from './ai-tuning';

/** A room's AI skill unless its host lowers it: the top of the AI races' scale */
export const ROOM_AI_SKILL_DEFAULT = Math.max(...AI_SKILL_LEVELS.map((l) => l.value));

/** The reserved id of the room's `slot`th AI driver (from 0) */
export const roomAiId = (slot: number): string => `${ROOM_AI_ID_PREFIX}${slot + 1}`;

/** The room's AI skill from its settings (0-100) */
export const roomAiSkillOf = (settings: { aiSkill?: number }): number =>
  typeof settings.aiSkill === 'number' && Number.isFinite(settings.aiSkill) ? Math.max(0, Math.min(100, settings.aiSkill)) : ROOM_AI_SKILL_DEFAULT;

/**
 * The AI drivers a room's host runs: the first `count` of the AI races' drivers (at most `cap`, and MAX_ROOM_AI), each
 * with a code none of the players has, in `vehicle` (the room's spec car, else the host's), each in a livery of its own
 * and not the host's (`hostLiveryId`)
 */
export function roomAiRoster(
  count: number,
  players: readonly { peerId: string; code: string; name: string }[],
  vehicle: VehicleModelId | undefined,
  options: { cap?: number; hostLiveryId?: string | null } = {},
): RoomAiDriver[] {
  const n = Math.max(0, Math.min(Math.floor(count) || 0, MAX_ROOM_AI, options.cap ?? MAX_ROOM_AI));
  if (n === 0) return [];
  const drivers = aiDriversFor(n).slice(0, n);
  const codes = dedupeDriverCodes([
    ...players.map((p) => ({ id: p.peerId, code: p.code, name: p.name })),
    ...drivers.map((d, i) => ({ id: roomAiId(i), code: d.code, name: d.code })),
  ]);
  // Liveries the car can wear, the host's own left out (a ported car with skins of its own picks one per car itself)
  const taken = new Set<string>(options.hostLiveryId ? [options.hostLiveryId] : []);
  const pool = liveriesForCar(vehicle).filter((l) => l.category === 'grid2026');
  return drivers.map((d, i) => {
    let livery = liveryForDriverCode(d.code).id;
    if (taken.has(livery)) livery = pool.find((l) => !taken.has(l.id))?.id ?? livery;
    taken.add(livery);
    const code = codes.get(roomAiId(i)) ?? d.code;
    return { id: roomAiId(i), name: code, code, color: d.teamColorHex, ...(vehicle ? { vehicle } : {}), liveryId: livery };
  });
}

/** A room race's roster as the race takes it: the lobby's players, then its AI drivers */
export function raceRosterOf(lobby: {
  players: readonly { peerId: string; name: string; code: string; color: string }[];
  ai?: readonly RoomAiDriver[];
} | null): { peerId: string; name: string; code: string; color: string }[] {
  if (!lobby) return [];
  return [...lobby.players, ...(lobby.ai ?? []).map((a) => ({ peerId: a.id, name: a.name, code: a.code, color: a.color }))];
}

/** Who is in the race by the lobby: its players and the AI drivers still running; and the AI drivers out of it */
export function racePresenceOf(lobby: { players: readonly { peerId: string }[]; ai?: readonly RoomAiDriver[] }): { present: string[]; retired: string[] } {
  const ai = lobby.ai ?? [];
  return {
    present: [...lobby.players.map((p) => p.peerId), ...ai.filter((a) => !a.out).map((a) => a.id)],
    retired: ai.filter((a) => a.out).map((a) => a.id),
  };
}
