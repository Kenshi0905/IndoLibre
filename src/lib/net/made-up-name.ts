/**
 * A made-up driver name another player already holds on the boards. The game gives every new player one
 * (player-settings.ts `randomDriverProfile`), and two players can be given the same: by 30 Nov 2026 half the two-digit
 * names were taken, and a player who kept theirs had every lap refused as "This name is taken". The player never chose
 * that name, so the game claims another made-up one on the board for them and their laps go up under it. A name the
 * player typed is never changed.
 */
import { isMadeUpDriverName, madeUpNameCode, randomDriverProfile } from "@/lib/settings/player-settings";

export interface NewNameDeps {
  /** Claims `to` on the board for this browser's driver key, moving what it held under `from` (leaderboard.ts `renameOnBoard`) */
  rename: (from: string, to: string, code: string) => Promise<{ ok: boolean; taken?: boolean }>;
  /** A new made-up name and its code (`randomDriverProfile`) */
  random?: () => { name: string; code: string };
}

/** How many made-up names are tried, each taken by someone else, before the player is left to pick one */
export const NEW_NAME_TRIES = 5;

/**
 * A new made-up name claimed on the board for a driver whose made-up name `taken` another player holds, with its code
 * (the new name's own, or the one the player set themselves). Null for a name the player typed, or when no new name
 * could be claimed (the board out of reach or saying no, or every name tried taken).
 */
export async function takeNewMadeUpName(taken: { name: string; code: string }, deps: NewNameDeps): Promise<{ name: string; code: string } | null> {
  if (!isMadeUpDriverName(taken.name)) return null;
  const ownCode = taken.code !== madeUpNameCode(taken.name);
  const random = deps.random ?? (() => randomDriverProfile());
  for (let i = 0; i < NEW_NAME_TRIES; i++) {
    const next = random();
    if (next.name === taken.name) continue;
    const code = ownCode ? taken.code : next.code;
    // From no name: this key never held the taken one, so there is nothing of it to move (and another driver's name,
    // barred or not, is none of this one's business)
    const res = await deps.rename("", next.name, code).catch(() => ({ ok: false, taken: false }));
    if (res.ok) return { name: next.name, code };
    if (!res.taken) return null;
  }
  return null;
}
