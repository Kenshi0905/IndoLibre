import type { SupportLink } from "@/lib/modder-support";

/**
 * The note after a drive: back on the main menu after driving a modder's circuit or car, a small note names who made
 * them and offers their donation link. A gentle nudge, never a nag:
 *  - only after a real drive (MIN_DRIVE_MS on that circuit and car), and only for makers who take donations;
 *  - once per circuit and once per car, ever: shown counts as seen, closing it too;
 *  - at most once a week, whatever was driven;
 *  - never again for a maker the player pressed the donate button for.
 * A drive with nothing left to say spends nothing: the week's chance waits for one that has. The rules take their
 * storage and clock as arguments (scripts/verify/verify-support-prompt.ts runs them on a Map).
 *
 * My own line, for the game itself, goes under the modders' and only to regular players: signed in to an account, or
 * with real drives on REGULAR_DRIVE_DAYS different days. It shares the weekly cap, comes at most once a month
 * (OWN_PROMPT_GAP_MS), may come alone once every circuit and car driven has been named, and never again once its
 * button was pressed.
 */

export const SUPPORT_PROMPT_KEY = "librecorsa.supportPrompt";
/** The shortest drive the note follows */
export const MIN_DRIVE_MS = 2 * 60 * 1000;
/** The least time between two notes */
export const PROMPT_GAP_MS = 7 * 24 * 3600 * 1000;
/** My own line: the game, which links to the support page */
export const OWN_KEY = "game:librecorsa";
export const OWN_MAKER = "LibreCorsa";
/** The least time between two of my own lines */
export const OWN_PROMPT_GAP_MS = 30 * 24 * 3600 * 1000;
/** Different days with a real drive before a player without an account counts as a regular */
export const REGULAR_DRIVE_DAYS = 3;
/** The drive days kept: enough to tell a regular */
const MAX_DRIVE_DAYS = 10;

export interface PromptItem {
  /** "circuit:<venue>" or "car:<id>": what has been seen */
  key: string;
  /** "game": my own line (OWN_KEY) */
  kind: "circuit" | "car" | "game";
  /** "Circuit de Monaco", "Suzuki Liana 1.6" */
  title: string;
  maker: string;
  /** "Model", "Physics" (a car's credit's own word); "Circuit" */
  role: string;
  support: SupportLink;
}

export interface PromptState {
  lastShownAt: number | null;
  seen: string[];
  /** Makers whose donate button was pressed (OWN_MAKER for my own line's) */
  thanked: string[];
  /** When my own line was last in a note */
  ownShownAt: number | null;
  /** The days (UTC, "2026-11-30") with a real drive, oldest first, the last MAX_DRIVE_DAYS */
  driveDays: string[];
}

export interface PromptStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const EMPTY: PromptState = { lastShownAt: null, seen: [], thanked: [], ownShownAt: null, driveDays: [] };
const time = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function readPromptState(store: PromptStore | null): PromptState {
  try {
    const raw = store?.getItem(SUPPORT_PROMPT_KEY);
    if (!raw) return EMPTY;
    const v = JSON.parse(raw) as Record<string, unknown>;
    return {
      lastShownAt: time(v.lastShownAt),
      seen: strings(v.seen),
      thanked: strings(v.thanked),
      ownShownAt: time(v.ownShownAt),
      driveDays: strings(v.driveDays).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(-MAX_DRIVE_DAYS),
    };
  } catch {
    return EMPTY;
  }
}

export function writePromptState(store: PromptStore | null, state: PromptState): void {
  try {
    store?.setItem(SUPPORT_PROMPT_KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the note may come again next week, which is no harm
  }
}

/**
 * What a note after this drive would name: the drive's circuit and car whose makers take donations, not seen, not
 * thanked. Null: no note (a short drive, inside the week, or nothing left to name).
 */
export function promptFor(
  candidates: readonly PromptItem[],
  driveMs: number,
  state: PromptState,
  now: number,
  /** My own line, when this player is a regular (isRegular) */
  own: PromptItem | null = null,
): PromptItem[] | null {
  if (driveMs < MIN_DRIVE_MS) return null;
  if (state.lastShownAt !== null && now - state.lastShownAt < PROMPT_GAP_MS) return null;
  const items = candidates.filter((c) => !state.seen.includes(c.key) && !state.thanked.includes(c.maker));
  if (own && !state.thanked.includes(own.maker) && (state.ownShownAt === null || now - state.ownShownAt >= OWN_PROMPT_GAP_MS)) items.push(own);
  return items.length ? items : null;
}

/** A real drive (MIN_DRIVE_MS) counts its day towards being a regular; anything shorter changes nothing */
export function recordDriveDay(state: PromptState, driveMs: number, now: number): PromptState {
  if (driveMs < MIN_DRIVE_MS) return state;
  const day = new Date(now).toISOString().slice(0, 10);
  if (state.driveDays.includes(day)) return state;
  return { ...state, driveDays: [...state.driveDays, day].slice(-MAX_DRIVE_DAYS) };
}

/** Signed in to an account, or driving on enough different days */
export const isRegular = (state: PromptState, signedIn: boolean): boolean => signedIn || state.driveDays.length >= REGULAR_DRIVE_DAYS;

/** The note was shown: its circuit and car are seen, the week starts, and my own line's month if it was there */
export const markShown = (state: PromptState, items: readonly PromptItem[], now: number): PromptState => ({
  ...state,
  lastShownAt: now,
  seen: [...new Set([...state.seen, ...items.filter((i) => i.kind !== "game").map((i) => i.key)])],
  ownShownAt: items.some((i) => i.kind === "game") ? now : state.ownShownAt,
});

/** The donate button was pressed: that maker is never named again */
export const markThanked = (state: PromptState, maker: string): PromptState => ({
  ...state,
  thanked: state.thanked.includes(maker) ? state.thanked : [...state.thanked, maker],
});
