"use client";
/**
 * Whether a visitor has read the latest What's new notes (src/lib/home/whats-new.json). The home page's What's new tab
 * and the title menu's What's new panel share one stored fingerprint, so reading the notes in either place clears the
 * mark in both.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { whatsNewFingerprint, type WhatsNewDay } from "@/components/home/home-data";

export { whatsNewFingerprint };

/** The What's new feed the visitor last opened (its fingerprint), so a new or updated day lights the mark again */
export const WHATS_NEW_SEEN_KEY = "librecorsa.whatsNewSeen";

/** The notes behind this fingerprint have not been opened here (storage unavailable counts as not opened) */
export function whatsNewUnseen(token: string): boolean {
  if (!token) return false;
  try {
    return localStorage.getItem(WHATS_NEW_SEEN_KEY) !== token;
  } catch {
    return true;
  }
}

/** Marks the notes behind this fingerprint as read */
export function markWhatsNewSeen(token: string): void {
  if (!token) return;
  try {
    localStorage.setItem(WHATS_NEW_SEEN_KEY, token);
  } catch {
    // Storage unavailable: the mark stays off for this visit
  }
}

let notes: Promise<readonly WhatsNewDay[]> | null = null;

/** The notes, a chunk of their own that no page's HTML carries, loaded once per page (a failed load is tried again) */
function loadWhatsNew(): Promise<readonly WhatsNewDay[]> {
  if (!notes) {
    notes = import("@/lib/home/whats-new.json").then((m) => m.default as WhatsNewDay[]);
    notes.catch(() => {
      notes = null;
    });
  }
  return notes;
}

/**
 * The notes for the home page's What's new section: loaded at once while `wanted` (the section is open), else in idle
 * time after the page has loaded, so they never compete with the page's first paint and are usually in before the
 * section opens. Null until they arrive; empty if the open section can't load them (offline before the chunk was
 * cached).
 */
export function useWhatsNewDays(wanted: boolean): readonly WhatsNewDay[] | null {
  const [days, setDays] = useState<readonly WhatsNewDay[] | null>(null);
  useEffect(() => {
    if (days) return;
    let live = true;
    const load = () =>
      void loadWhatsNew().then(
        (d) => live && setDays(d),
        () => live && wanted && setDays([]),
      );
    if (wanted) {
      load();
      return () => {
        live = false;
      };
    }
    let idle: number | null = null;
    const ric = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
    const later = () => {
      idle = ric ? ric(load, { timeout: 5000 }) : window.setTimeout(load, 2000);
    };
    if (document.readyState === "complete") later();
    else window.addEventListener("load", later, { once: true });
    return () => {
      live = false;
      window.removeEventListener("load", later);
      if (idle !== null) {
        if (ric) window.cancelIdleCallback(idle);
        else window.clearTimeout(idle);
      }
    };
  }, [wanted, days]);
  return days;
}

/**
 * The notes for a page that does not ship them in its HTML (the game's title menu): loaded after mount as a chunk of
 * their own, so the notes never delay the game. `days` is null until they arrive and empty if they can't load
 * (offline before the chunk was cached).
 */
export function useWhatsNewNotes(): { days: readonly WhatsNewDay[] | null; unseen: boolean; markSeen: () => void } {
  const [days, setDays] = useState<readonly WhatsNewDay[] | null>(null);
  const [unseen, setUnseen] = useState(false);
  useEffect(() => {
    let live = true;
    loadWhatsNew().then(
      (d) => live && setDays(d),
      () => live && setDays([]),
    );
    return () => {
      live = false;
    };
  }, []);
  const token = useMemo(() => (days ? whatsNewFingerprint(days) : ""), [days]);
  useEffect(() => {
    setUnseen(whatsNewUnseen(token));
    // Read on the home page in another tab: the mark goes out here too
    const onStorage = (e: StorageEvent) => {
      if (e.key === WHATS_NEW_SEEN_KEY || e.key === null) setUnseen(whatsNewUnseen(token));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [token]);
  const markSeen = useCallback(() => {
    if (!token) return;
    setUnseen(false);
    markWhatsNewSeen(token);
  }, [token]);
  return { days, unseen, markSeen };
}
