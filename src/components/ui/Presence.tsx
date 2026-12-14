"use client";

import React, { cloneElement, isValidElement, useEffect, useRef, useState } from "react";
import { exitDelay } from "./motion";
import { DURATION_MS, type DurationToken } from "./styles";

/** Where a part is in its life: arriving, there, or on its way out (still mounted, inert) */
export type PresenceState = "enter" | "open" | "exit";

export interface PresenceTiming {
  /** How long it takes to arrive (the CSS must use the same token); "enter" turns "open" after it */
  enter?: DurationToken;
  /** How long it takes to leave; it is unmounted a frame after (motion.ts `exitDelay`), or at once with motion off */
  exit?: DurationToken;
  /** Play the entrance when it mounts already open (default true); false starts it at "open" */
  appear?: boolean;
}

type Phase = "closed" | PresenceState;

/**
 * Keeps a part mounted through its exit. `mounted` says whether to render it and `state` goes on it as
 * `data-state`, which the motion classes in globals.css read. Opening again while it leaves turns it straight back
 * ("exit" to "enter" on the same element, so a transition reverses from where it is, with no flicker).
 */
export function usePresence(open: boolean, { enter = "base", exit = "fast", appear = true }: PresenceTiming = {}) {
  const [phase, setPhase] = useState<Phase>(open ? (appear ? "enter" : "open") : "closed");
  // Follow `open` in this render rather than an effect later, so the part mounts (and starts leaving) in the very
  // commit that opens (or closes) it
  let now = phase;
  if (open && (phase === "closed" || phase === "exit")) now = "enter";
  else if (!open && (phase === "enter" || phase === "open")) now = exitDelay(exit) === 0 ? "closed" : "exit";
  if (now !== phase) setPhase(now);

  useEffect(() => {
    if (phase === "enter") {
      const t = window.setTimeout(() => setPhase((p) => (p === "enter" ? "open" : p)), DURATION_MS[enter]);
      return () => window.clearTimeout(t);
    }
    if (phase === "exit") {
      const t = window.setTimeout(() => setPhase((p) => (p === "exit" ? "closed" : p)), exitDelay(exit));
      return () => window.clearTimeout(t);
    }
  }, [phase, enter, exit]);

  return { mounted: now !== "closed", state: (now === "closed" ? "exit" : now) as PresenceState };
}

export interface PresenceProps extends PresenceTiming {
  open: boolean;
  /**
   * One element, which gets `data-state`, or a function of the state. While it leaves it is drawn as it last was
   * open, so content worked out from what opened it (a title from `item?.name`) does not empty as it fades.
   */
  children: React.ReactElement<{ "data-state"?: PresenceState }> | ((state: PresenceState) => React.ReactNode);
}

/** Mounts its child while `open` and through its exit: the base of every part that comes and goes */
export function Presence({ open, children, ...timing }: PresenceProps) {
  const { mounted, state } = usePresence(open, timing);
  const last = useRef(children);
  if (open) last.current = children;
  if (!mounted) return null;
  const shown = open ? children : last.current;
  if (typeof shown === "function") return <>{shown(state)}</>;
  return isValidElement(shown) ? cloneElement(shown, { "data-state": state }) : null;
}
