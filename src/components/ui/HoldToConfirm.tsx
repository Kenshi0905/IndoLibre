"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { connectedPads } from "@/lib/input/menu-gamepad";
import { Button, type ButtonSize } from "./Button";
import { LiveRegion } from "./LiveRegion";
import { planRing, RingArcs, type RingPlan } from "./Progress";
import { queueUiSound } from "./sound/useUiSound";
import { cx } from "./styles";

/*
 * A press and hold for a choice that is costly or cannot be undone (reset every setting, leave the race): the fill
 * grows while it is held and drains back if it is let go early; it fires once, when the hold completes. Pointer, touch,
 * Enter or Space held, and a pad's A held all work the same way.
 *
 * The other way, for anyone who cannot hold (a switch, a screen reader's double tap, a short tap): a short press arms
 * it ("Press again to confirm", announced), and a second press within ARMED_MS confirms. The second press must come
 * a moment after the first, so a double click never confirms by accident.
 *
 * Its sound is its own (docs/DESIGN.md §12): the button is `data-sound="none"`, so the page's listener plays no
 * `confirm` for its press, and the hold plays `holdProgress` at each quarter (rising, one note of the set's four per
 * quarter) and `holdDone` when it completes, through the listener's queue (queueUiSound): nothing while the sound is
 * off or nothing listens (driving), and the confirmation's cue outranks whatever it brings about (a dialog closing).
 */

export type HoldFeedback = "start" | "cancel" | "arm" | "confirm";

export interface HoldToConfirmProps {
  /** What is being held for, as the button's label: "Reset all settings" */
  children: React.ReactNode;
  onConfirm: () => void;
  /** How long to hold, ms (default 1200) */
  holdMs?: number;
  /** `danger` for what cannot be undone (default), `secondary` for what only costs (leaving a race) */
  variant?: "danger" | "secondary" | "primary";
  size?: ButtonSize;
  /** `fill` grows across the button; `ring` turns a small ring at its start (a narrow button) */
  appearance?: "fill" | "ring";
  icon?: React.ReactNode;
  disabled?: boolean;
  /** For a sound or a pad's rumble later: the hold starts, is let go early, arms, or confirms */
  onFeedback?: (event: HoldFeedback) => void;
  block?: boolean;
  className?: string;
}

/** A press shorter than this is a tap: it arms instead of draining */
const TAP_MS = 350;
/** How long an armed button waits for its second press */
const ARMED_MS = 4000;
/** The second press counts only this long after the first (a double click is not two choices) */
const SECOND_PRESS_MS = 400;
/** A full drain takes this long; a partial one its share */
const DRAIN_MS = 400;
/** The hold sounds a step at each of these shares of the way (then `holdDone` at the end) */
const STEPS = 4;
/** A confirm with no press held behind it (a bare second click) shows full this long, then drains back to rest */
const DONE_REST_MS = 400;

type Phase = "idle" | "holding" | "draining" | "armed" | "done";
type Source = "pointer" | "key" | "pad";

/** Where the fill is drawn now (0..1): it runs at an even pace, so the time since the last change says */
interface Run {
  from: number;
  at: number;
  /** +1 filling, -1 draining, 0 still */
  dir: 1 | -1 | 0;
}

/**
 * The controllers whose A is down now (standard layouts only: a wheel's button 0 can be a paddle held for a while, and
 * is never taken for a hold; its press arms the button like a tap)
 */
const padsWithA = (): number[] => {
  const out: number[] = [];
  for (const p of connectedPads()) if (p.mapping === "standard" && p.buttons[0]?.pressed) out.push(p.index);
  return out;
};

/**
 * A button that confirms when held (`holdMs`), with a fill (or a ring) that shows how far the hold has come. A tap arms
 * it instead and a second press confirms. `onConfirm` fires once per completed hold.
 */
export function HoldToConfirm({
  children,
  onConfirm,
  holdMs = 1200,
  variant = "danger",
  size = "md",
  appearance = "fill",
  icon,
  disabled = false,
  onFeedback,
  block,
  className,
}: HoldToConfirmProps) {
  const tx = useTranslations("common.hold");
  const hintId = useId();
  const [phase, setPhase] = useState<Phase>("idle");
  const [run, setRun] = useState<Run>({ from: 0, at: 0, dir: 0 });
  const [said, setSaid] = useState("");
  const source = useRef<Source | null>(null);
  const pressedAt = useRef(0);
  const armedAt = useRef(0);
  const timer = useRef<number | null>(null);
  /** The hold's steps still to sound, cleared whenever the hold stops filling */
  const steps = useRef<number[]>([]);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const raf = useRef(0);
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;
  const runRef = useRef(run);
  runRef.current = run;
  const latest = useRef({ onConfirm, onFeedback, holdMs, disabled });
  latest.current = { onConfirm, onFeedback, holdMs, disabled };

  const progressAt = useCallback((t: number, r: Run = runRef.current) => {
    const { holdMs: ms } = latest.current;
    if (r.dir === 1) return Math.min(1, r.from + (t - r.at) / ms);
    if (r.dir === -1) return Math.max(0, r.from - (t - r.at) / DRAIN_MS);
    return r.from;
  }, []);

  const clearTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const stopPadWatch = () => {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
  };
  const clearSteps = () => {
    for (const t of steps.current) window.clearTimeout(t);
    steps.current = [];
  };
  /**
   * The steps ahead of `from` (0..1), each at its quarter of the hold: the first at once on a fresh press, a resumed one
   * only from the next quarter up. Step n of four plays at n / 3, so the four climb the set's four notes
   */
  const soundSteps = (from: number, holdMs: number) => {
    clearSteps();
    for (let n = 0; n < STEPS; n++) {
      const at = n / STEPS;
      if (at < from - 1e-6) continue;
      const play = () => queueUiSound("holdProgress", { value: n / (STEPS - 1), el: buttonRef.current });
      if (at <= from + 1e-6) play();
      else steps.current.push(window.setTimeout(play, (at - from) * holdMs));
    }
  };
  useEffect(
    () => () => {
      clearTimer();
      clearSteps();
      stopPadWatch();
    },
    [],
  );

  /** Fires: true when it did (not when it was turned off meanwhile) */
  const confirm = useCallback((): boolean => {
    clearTimer();
    clearSteps();
    // Turned off meanwhile (a choice that no longer applies): it never fires
    if (latest.current.disabled) return false;
    setRun({ from: 1, at: performance.now(), dir: 0 });
    setPhase("done");
    setSaid("");
    // The confirmation's cue speaks for the press: what it brings about (a dialog closing) gives way to it
    queueUiSound("holdDone", { el: buttonRef.current, explicit: true });
    latest.current.onFeedback?.("confirm");
    latest.current.onConfirm();
    return true;
  }, []);

  /** Back to rest from wherever it is: drains what was filled, then rests */
  const drain = useCallback(() => {
    setSaid("");
    clearTimer();
    clearSteps();
    const now = performance.now();
    const p = progressAt(now);
    setRun({ from: p, at: now, dir: p > 0 ? -1 : 0 });
    setPhase(p > 0 ? "draining" : "idle");
    if (p > 0) timer.current = window.setTimeout(() => setPhase("idle"), p * DRAIN_MS + 20);
  }, [progressAt]);

  const arm = useCallback(() => {
    clearTimer();
    clearSteps();
    const now = performance.now();
    const p = progressAt(now);
    armedAt.current = now;
    setRun({ from: p, at: now, dir: p > 0 ? -1 : 0 });
    setPhase("armed");
    // Said each time it arms: a no-break space makes the same words new
    setSaid((s) => (s === tx("again") ? `${tx("again")} ` : tx("again")));
    latest.current.onFeedback?.("arm");
    timer.current = window.setTimeout(() => {
      setPhase("idle");
      setSaid("");
    }, ARMED_MS);
  }, [progressAt, tx]);

  /** A press begins: confirms an armed button, otherwise starts the hold from where the fill is drawn now */
  const begin = useCallback(
    (from: Source) => {
      if (disabled) return;
      const now = performance.now();
      if (phaseRef.current === "done") return;
      if (phaseRef.current === "armed") {
        if (now - armedAt.current >= SECOND_PRESS_MS) confirm();
        source.current = from;
        pressedAt.current = now;
        return;
      }
      clearTimer();
      source.current = from;
      pressedAt.current = now;
      const p = progressAt(now);
      setRun({ from: p, at: now, dir: 1 });
      setPhase("holding");
      latest.current.onFeedback?.("start");
      soundSteps(p, latest.current.holdMs);
      timer.current = window.setTimeout(confirm, (1 - p) * latest.current.holdMs);
    },
    [disabled, confirm, progressAt],
  );

  /** The press ends: a tap arms, a partial hold drains, a completed one rests */
  const end = useCallback(
    (from: Source, cancelled = false) => {
      if (source.current !== from) return;
      source.current = null;
      stopPadWatch();
      clearSteps();
      const ph = phaseRef.current;
      if (ph === "done") {
        // Let go after it fired: rest again, ready for another time
        setRun({ from: 0, at: performance.now(), dir: 0 });
        setPhase("idle");
        return;
      }
      if (ph !== "holding") return;
      const short = performance.now() - pressedAt.current < TAP_MS;
      if (short && !cancelled) arm();
      else {
        latest.current.onFeedback?.("cancel");
        drain();
      }
    },
    [arm, drain],
  );

  // Turned off mid-hold or while armed: the press is over, the fill drains
  useEffect(() => {
    if (!disabled) return;
    const ph = phaseRef.current;
    if (ph !== "holding" && ph !== "armed") return;
    source.current = null;
    stopPadWatch();
    drain();
  }, [disabled, drain]);

  // Losing the window (Alt + Tab mid-hold) lets go
  useEffect(() => {
    if (phase !== "holding") return;
    const onBlur = () => source.current && end(source.current, true);
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [phase, end]);

  const now = typeof performance !== "undefined" ? performance.now() : 0;
  const shownP = progressAt(now, run);
  const target = run.dir === 1 ? 1 : run.dir === -1 ? 0 : run.from;
  const ms = run.dir === 1 ? (1 - run.from) * holdMs : run.dir === -1 ? run.from * DRAIN_MS : 0;
  const plan: RingPlan = planRing(run.from, target, ms);
  const armed = phase === "armed";
  const label = (
    <span className="inline-grid">
      <span className={cx("col-start-1 row-start-1 transition-opacity duration-lc-fast", armed ? "opacity-0" : undefined)}>{children}</span>
      <span aria-hidden className={cx("col-start-1 row-start-1 transition-opacity duration-lc-fast", armed ? undefined : "opacity-0")}>
        {tx("again")}
      </span>
    </span>
  );

  return (
    <>
      <Button
        ref={buttonRef}
        variant={variant}
        size={size}
        block={block}
        disabled={disabled}
        aria-describedby={hintId}
        data-hold={phase}
        // Its press plays its own cues (the steps, then holdDone), never the listener's confirm
        data-sound="none"
        icon={
          appearance === "ring" ? (
            // Heavier than a progress ring: it sits on the button's own colour (dark ink on a filled button), so a
            // thin line or a faint track would be lost there
            <span className="lc-ring relative inline-block size-5" style={{ "--lc-ring-w": "3px", "--lc-ring-track": "0.32" } as React.CSSProperties}>
              <span aria-hidden className="lc-ring-track" />
              <RingArcs plan={plan} />
            </span>
          ) : (
            icon
          )
        }
        className={cx("isolate touch-manipulation [-webkit-touch-callout:none]", appearance === "fill" ? "overflow-hidden" : undefined, className)}
        onPointerDown={(e) => {
          if (e.button !== 0 || disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          begin("pointer");
        }}
        onPointerUp={() => end("pointer")}
        // The cursor moved on (an arrow, Tab) while Enter, Space or A was down: its key-up goes elsewhere, so the
        // hold ends here and drains
        onBlur={() => source.current && end(source.current, true)}
        onPointerCancel={() => end("pointer", true)}
        onLostPointerCapture={() => end("pointer", true)}
        onContextMenu={(e) => {
          if (phaseRef.current === "holding" || phaseRef.current === "done") e.preventDefault();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          // The press is ours: no click from Enter, no page scroll from Space, and the menu keys leave it alone
          e.preventDefault();
          if (e.repeat) return;
          begin("key");
        }}
        onKeyUp={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          end("key");
        }}
        onClick={(e) => {
          // A pointer's or a key's press is already handled; a bare click is a pad's A (held: a hold) or assistive tech
          if (e.detail > 0 || source.current) return;
          const holders = padsWithA();
          if (holders.length) {
            begin("pad");
            // Held while those controllers keep A down; another one pressing A later does not extend it
            const watch = () => {
              const still = padsWithA();
              if (holders.some((i) => still.includes(i))) raf.current = requestAnimationFrame(watch);
              else end("pad");
            };
            raf.current = requestAnimationFrame(watch);
            return;
          }
          if (phaseRef.current === "armed") {
            // No press is held behind this one, so no let-go will rest it: it drains back on its own, ready again
            if (performance.now() - armedAt.current >= SECOND_PRESS_MS && confirm()) timer.current = window.setTimeout(drain, DONE_REST_MS);
            return;
          }
          arm();
        }}
      >
        {appearance === "fill" ? (
          <span
            aria-hidden
            className="lc-hold-fill pointer-events-none absolute inset-0 -z-10 bg-current opacity-22"
            style={
              {
                "--lc-hold": target,
                "--lc-hold-from": shownP,
                transitionDuration: `${Math.round(ms)}ms`,
              } as React.CSSProperties
            }
          />
        ) : null}
        {label}
      </Button>
      <span id={hintId} className="sr-only">
        {tx("spoken")}
      </span>
      <LiveRegion visuallyHidden politeness="polite">
        {said}
      </LiveRegion>
    </>
  );
}
