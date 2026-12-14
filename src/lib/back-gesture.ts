"use client";

import { useEffect, useRef } from "react";
import { isTouchDevice } from "@/lib/input/touch-input";

/**
 * The system Back (Android's back gesture or button, and so the installed Android app's) closes what is open in the
 * game, as it would in a native app, instead of leaving the page: the pause menu resumes, Settings closes, a title
 * screen panel goes back to the title screen.
 *
 * Each open layer pushes a history entry on the page's own address (no URL change, so the app router only keeps its
 * state on it) and is closed when that entry is popped. Closed from inside the game instead (a button, Esc), it takes
 * its entry back off, and that pop is not taken for a Back. Layers stack: Settings over the pause menu goes first.
 *
 * Touch screens only (`isTouchDevice`): a desktop browser's Back keeps doing what it always did.
 */

interface Layer {
  onBack: () => void;
  /** Its entry has been popped (by a Back): nothing to take off when it closes */
  popped: boolean;
}

const layers: Layer[] = [];
/** Live history entry IDs pushed by this page load (1:1 with unpopped layers plus `spare`) */
const activeIds: number[] = [];
/** Own entry IDs whose `history.go(-pop)` has been dispatched and is still traversing asynchronously */
const inFlightPopIds = new Set<number>();
const PAGE_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
let nextEntryId = 0;
/** Fallback pop counter only when `window.history` has no `state` property */
let ownPops = 0;
/**
 * Entries of layers closed from inside the game, about to be taken off. They go a moment later, in one step, so a
 * layer opening meanwhile takes one over instead of pushing a new one: a back still pending when a push lands is
 * resolved from where it was called, and would leave the new layer's entry ahead of the page (React's development
 * remount does exactly this).
 */
let spare = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

interface BackState {
  lcBack?: boolean;
  lcBackPage?: string;
  lcBackId?: number;
  lcBackRun?: number;
}

const currentBackState = (): { hasState: boolean; state: BackState | null } => {
  const hasState = "state" in window.history;
  const raw = hasState ? window.history.state : null;
  return { hasState, state: raw && typeof raw === "object" ? (raw as BackState) : null };
};

const isOwnLiveState = (state: BackState | null): boolean =>
  Boolean(state?.lcBack && state.lcBackPage === PAGE_ID && typeof state.lcBackId === "number");

const isTopOurs = (): boolean => {
  const { hasState, state } = currentBackState();
  return !hasState || (isOwnLiveState(state) && activeIds.length > 0 && state!.lcBackId === activeIds[activeIds.length - 1]);
};

function onPopState(): void {
  const { hasState, state } = currentBackState();
  if (hasState) {
    // Retire any in-flight pop IDs we have now traversed past
    if (isOwnLiveState(state)) {
      for (const id of inFlightPopIds) if (id > state!.lcBackId!) inFlightPopIds.delete(id);
    } else {
      inFlightPopIds.clear();
    }
    // Entry IDs increase monotonically within this page load:
    // - Landing on `expectedTopId` is our own `history.go()` settling on the surviving top layer.
    // - Landing on `id > expectedTopId` is either an intermediate in-flight own pop or Forward onto an older own entry.
    // - Landing on `id < expectedTopId` (or a foreign / pre-reload entry) means the top layer was genuinely popped.
    const expectedTopId = activeIds.length > 0 ? activeIds[activeIds.length - 1] : undefined;
    if (expectedTopId !== undefined && isOwnLiveState(state) && state!.lcBackId! >= expectedTopId) return;
  } else if (ownPops > 0) {
    ownPops--;
    return;
  }
  const top = layers.pop();
  if (!top) return;
  if (activeIds.length > 0) activeIds.pop();
  top.popped = true;
  top.onBack();
}

function flushSpare(): void {
  flushTimer = null;
  if (spare <= 0) return;
  const n = spare;
  spare = 0;
  const { hasState, state } = currentBackState();
  const topActiveId = activeIds.length > 0 ? activeIds[activeIds.length - 1] : undefined;
  const onActiveTop = isOwnLiveState(state) && topActiveId !== undefined && state!.lcBackId === topActiveId;
  const onInFlight = !onActiveTop && isOwnLiveState(state) && inFlightPopIds.has(state!.lcBackId!);
  if (hasState && !onActiveTop && !onInFlight) {
    // Another history entry sits on top of ours: leave navigation alone and drop the orphaned entry ids
    inFlightPopIds.clear();
    activeIds.splice(Math.max(0, activeIds.length - n), n);
    return;
  }
  if (onActiveTop) inFlightPopIds.clear();
  const remainingInRun =
    hasState && typeof state?.lcBackRun === "number" ? Math.max(0, state.lcBackRun - (onInFlight ? inFlightPopIds.size : 0)) : n;
  const pop = Math.min(n, remainingInRun);
  const removed = activeIds.splice(Math.max(0, activeIds.length - n), n);
  if (pop <= 0) return;
  if (hasState) {
    for (const id of removed.slice(-pop)) inFlightPopIds.add(id);
  } else {
    ownPops++;
  }
  try {
    window.history.go(-pop);
  } catch {
    if (hasState) {
      for (const id of removed.slice(-pop)) inFlightPopIds.delete(id);
    } else if (ownPops > 0) {
      ownPops--;
    }
  }
}

/** Opens a layer that the next Back closes (calling `onBack`); the function returned takes it off when it closes itself */
export function openBackLayer(onBack: () => void): () => void {
  const layer: Layer = { onBack, popped: false };
  if (!listening) {
    window.addEventListener("popstate", onPopState);
    listening = true;
  }
  layers.push(layer);
  if (spare > 0 && isTopOurs()) {
    // An entry a closed layer left, not yet taken off: this layer takes it over
    spare--;
  } else {
    if (spare > 0) {
      activeIds.splice(Math.max(0, activeIds.length - spare), spare);
      spare = 0;
    }
    try {
      const { state } = currentBackState();
      const prevRun = isTopOurs() && typeof state?.lcBackRun === "number" ? state.lcBackRun : 0;
      const entryId = ++nextEntryId;
      window.history.pushState({ lcBack: true, lcBackPage: PAGE_ID, lcBackId: entryId, lcBackRun: prevRun + 1 }, "");
      activeIds.push(entryId);
    } catch {
      // A sandboxed frame without history: Back does what the browser does
      layer.popped = true;
    }
  }
  return () => {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
    if (layer.popped) return;
    layer.popped = true;
    spare++;
    flushTimer ??= setTimeout(flushSpare, 0);
  };
}

/**
 * While `active`, the system Back calls `onBack` (which should close the layer) instead of leaving the page, on a touch
 * screen. `onBack` is read when the Back arrives, so it may change between renders.
 */
export function useBackGesture(active: boolean, onBack: () => void): void {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => {
    if (!active || typeof window === "undefined" || !isTouchDevice()) return;
    return openBackLayer(() => latest.current());
  }, [active]);
}

/** For the verify suite: the layers open now, the pops still to be ignored and the entries about to be taken off */
export const backGestureState = () => ({ layers: layers.length, ownPops, spare });
