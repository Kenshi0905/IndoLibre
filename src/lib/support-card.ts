import type { SupportLink } from "@/lib/modder-support";
import { readPromptState, writePromptState, type PromptStore } from "@/lib/support-prompt";

/**
 * The support card, "Keep LibreCorsa free and support modders": after a good moment off the track, a plate with the
 * game's own monthly support and tip links, and the support pages of the modders who made the car and circuit just
 * driven. A gentle ask, never a nag:
 *  - only where the car isn't being driven: the results of a race the player finished at the flag (an online race
 *    only once every car is classified), or the title menu after a session with a personal best;
 *  - not before the player's MIN_SESSIONS-th finished session (a race at the flag, or a session with a lap in it);
 *  - at most once every CARD_GAP_MS, counted from whichever came last of this card and the game's own line in the
 *    note after a drive (`ownShownAt` in support-prompt.ts), so a day-1 modder-only note does not lock out the card;
 *    "Not now" starts the week again;
 *  - never in a store build (no payment links there, store-mode.ts), never to a driver whose names wear the Supporter
 *    badge (fetchSupporterStatus; no answer counts as no badge), and never without working storage, where "Not now"
 *    could not be kept.
 * The rules take their storage and clock as arguments (scripts/verify/verify-support-card.ts runs them on a Map).
 */

export const SUPPORT_CARD_KEY = "lc.supportCard";
/** The least time between two asks, the card's or the game's own note line */
export const CARD_GAP_MS = 7 * 24 * 3600 * 1000;
/** The card waits for this many finished sessions */
export const MIN_SESSIONS = 2;

export interface CardState {
  /** Finished sessions counted */
  sessions: number;
  /** The last session counted: a race's results seen twice (provisional, then final) count once */
  lastSession: string | null;
  /** When the card was last on screen, or put away with "Not now" */
  lastShownAt: number | null;
  /** The supporter side said this browser's names wear the Supporter badge: never asked again */
  supporter: boolean;
}

export type CardStore = PromptStore;

const EMPTY: CardState = { sessions: 0, lastSession: null, lastShownAt: null, supporter: false };
const time = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const count = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? Math.min(v, 1e6) : 0);

/** The stored state; null without storage, or when reading it fails (the card never shows then) */
export function readCardState(store: CardStore | null): CardState | null {
  if (!store) return null;
  let raw: string | null;
  try {
    raw = store.getItem(SUPPORT_CARD_KEY);
  } catch {
    return null;
  }
  if (!raw) return { ...EMPTY };
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    return {
      sessions: count(v.sessions),
      lastSession: typeof v.lastSession === "string" ? v.lastSession.slice(0, 64) : null,
      lastShownAt: time(v.lastShownAt),
      supporter: v.supporter === true,
    };
  } catch {
    // Unreadable: counting starts again
    return { ...EMPTY };
  }
}

/** False when the state couldn't be kept (storage full or blocked) */
export function writeCardState(store: CardStore | null, state: CardState): boolean {
  if (!store) return false;
  try {
    store.setItem(SUPPORT_CARD_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/** A finished session, counted once by its id */
export const countSession = (state: CardState, id: string): CardState =>
  state.lastSession === id ? state : { ...state, sessions: Math.min(state.sessions + 1, 1e6), lastSession: id };

/** Why the card stays away, or "show" */
export type CardVerdict = "show" | "store" | "supporter" | "sessions" | "recent";

export function cardVerdict(
  state: CardState,
  ctx: {
    now: number;
    storeBuild: boolean;
    /** When the game's own line in the note after a drive was last shown (`ownShownAt`, support-prompt.ts) */
    noteShownAt: number | null;
  },
): CardVerdict {
  if (ctx.storeBuild) return "store";
  if (state.supporter) return "supporter";
  if (state.sessions < MIN_SESSIONS) return "sessions";
  const asked = [state.lastShownAt, ctx.noteShownAt].filter((t): t is number => t !== null);
  if (asked.length && ctx.now - Math.max(...asked) < CARD_GAP_MS) return "recent";
  return "show";
}

/** The supporter side's answer: the badge keeps the card away; no answer (switched off, out of reach) doesn't */
export const isSupporter = (status: { supporter: boolean } | null): boolean => status?.supporter === true;

/** One modder's support page on the card */
export interface CardModder {
  maker: string;
  support: SupportLink;
}

/**
 * The car's and circuit's modders who have a support page on file, in that order, each once: a modder who made both
 * (or two credits that lead to the same page) is named once. A modder with no page on file is left out, never
 * guessed.
 */
export function cardModders(makers: readonly ({ name: string; support?: SupportLink } | null | undefined)[]): CardModder[] {
  const out: CardModder[] = [];
  for (const m of makers) {
    const support = m?.support;
    if (!m || !support) continue;
    if (out.some((o) => o.maker === m.name || o.support.url === support.url)) continue;
    out.push({ maker: m.name, support });
  }
  return out;
}

/**
 * A session has ended: counts it once (`sessionId`) and says whether the card may show for it. `happy`: this session
 * may carry the card (a race at the flag, final; a session with a personal best). The supporter side is asked last,
 * only when everything else says yes.
 */
export async function offerCard(o: {
  store: CardStore | null;
  sessionId: string;
  happy: boolean;
  now: number;
  storeBuild: boolean;
  askSupporter: () => Promise<{ supporter: boolean } | null>;
}): Promise<boolean> {
  if (o.storeBuild) return false;
  const read = readCardState(o.store);
  if (!read) return false;
  const state = countSession(read, o.sessionId);
  // A count that can't be kept means a "Not now" couldn't be either
  if (!writeCardState(o.store, state)) return false;
  if (!o.happy) return false;
  const noteShownAt = readPromptState(o.store).ownShownAt;
  if (cardVerdict(state, { now: o.now, storeBuild: o.storeBuild, noteShownAt }) !== "show") return false;
  let status: { supporter: boolean } | null = null;
  try {
    status = await o.askSupporter();
  } catch {
    status = null;
  }
  if (!isSupporter(status)) return true;
  writeCardState(o.store, { ...(readCardState(o.store) ?? state), supporter: true });
  return false;
}

/**
 * The card is on screen, or was put away with "Not now": its week starts, and the note after a drive's with it, so
 * the note doesn't follow it back on the title menu
 */
export function cardAsked(store: CardStore | null, now: number): void {
  const state = readCardState(store);
  if (!state) return;
  writeCardState(store, { ...state, lastShownAt: now });
  writePromptState(store, { ...readPromptState(store), lastShownAt: now, ownShownAt: now });
}
