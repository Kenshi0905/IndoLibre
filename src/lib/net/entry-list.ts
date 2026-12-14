/**
 * A private room's entry list: the car number and team its host gives each driver. Kept on the host's machine by
 * driver name (localStorage), so the same driver has the same number every race night, from any reload of theirs;
 * carried to everyone in the lobby (LobbyPlayer `number`, `team`) and into the results file a league keeps.
 */

/** A car number: one to three digits, as written (`07` and `7` are different numbers, as on a real car) */
export const CAR_NUMBER_RE = /^\d{1,3}$/;
/** A team's name (characters) */
export const TEAM_NAME_MAX = 32;
/** Drivers an entry list keeps (the oldest go first) */
export const ENTRY_LIST_MAX = 300;

const STORE_KEY = 'lc.roomEntryList';
const FORMAT = 'librecorsa-entries/1';

export interface Entry {
  number?: string;
  team?: string;
}

/** The same driver however their name was typed: case, spacing and width folded */
export const entryKey = (name: string): string => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** A car number as typed, or undefined when it isn't one */
export function cleanNumber(v: unknown): string | undefined {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const s = String(v).trim().replace(/^#/, '');
  return CAR_NUMBER_RE.test(s) ? s : undefined;
}

/** A team's name made safe to show, or undefined when there is none */
export function cleanTeam(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = Array.from(
    v
      .replace(/[\u0000-\u001f\u007f<>]/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, TEAM_NAME_MAX)
    .join('')
    .trim();
  return s || undefined;
}

/** Just the entry's fields that are set (none: an empty object) */
export function entryFields(e: Entry | undefined): Entry {
  const number = cleanNumber(e?.number);
  const team = cleanTeam(e?.team);
  return { ...(number ? { number } : {}), ...(team ? { team } : {}) };
}

/** The driver (other than `peerId`) already carrying this number, if any */
export function numberHolder<T extends { peerId: string; number?: string; spectator?: true }>(players: readonly T[], peerId: string, number: string): T | undefined {
  return players.find((p) => p.peerId !== peerId && !p.spectator && p.number === number);
}

function storage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** The longest name an entry keeps (a room's names are shorter: wire.ts) */
const ENTRY_NAME_MAX = 32;

/** The key of a name as the list keeps it: cut to what is stored first, so a reloaded list finds it again */
const storedKey = (name: string): string => entryKey(name.slice(0, ENTRY_NAME_MAX));

/** A host's entry list: name → entry, the latest change last */
export class EntryList {
  private entries = new Map<string, Entry & { name: string }>();

  constructor(private readonly store: Pick<Storage, 'getItem' | 'setItem'> | null = storage()) {
    try {
      const raw = this.store?.getItem(STORE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      const list = parsed && typeof parsed === 'object' && (parsed as { format?: unknown }).format === FORMAT ? (parsed as { entries?: unknown }).entries : null;
      if (Array.isArray(list)) {
        for (const e of list.slice(-ENTRY_LIST_MAX)) {
          if (!e || typeof e !== 'object' || typeof (e as { name?: unknown }).name !== 'string') continue;
          const fields = entryFields(e as Entry);
          const name = (e as { name: string }).name.slice(0, ENTRY_NAME_MAX);
          if (storedKey(name) && (fields.number || fields.team)) this.entries.set(storedKey(name), { name, ...fields });
        }
      }
    } catch {
      // Unreadable: an empty list
    }
  }

  /** The driver's entry (an empty one when they have none) */
  get(name: string): Entry {
    return entryFields(this.entries.get(storedKey(name)));
  }

  /** Sets (or, with nothing in it, clears) the driver's entry; kept for the next race night */
  set(name: string, entry: Entry): void {
    const key = storedKey(name);
    if (!key) return;
    const fields = entryFields(entry);
    this.entries.delete(key);
    if (fields.number || fields.team) this.entries.set(key, { name: name.slice(0, ENTRY_NAME_MAX), ...fields });
    while (this.entries.size > ENTRY_LIST_MAX) this.entries.delete(this.entries.keys().next().value as string);
    try {
      this.store?.setItem(STORE_KEY, JSON.stringify({ format: FORMAT, entries: [...this.entries.values()] }));
    } catch {
      // Full or off: the room keeps it until it closes
    }
  }
}
