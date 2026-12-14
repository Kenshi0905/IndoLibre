"use client";

import React, { useLayoutEffect, useRef, useState } from "react";
import { cx, TONE_FILL, TONE_TEXT, type Tone } from "./styles";

/*
 * Work under way, as a bar or a ring (docs/DESIGN.md "Notifications and prompts"). `Meter` stays the labelled reading
 * (a name, a track, a value); these are the bare track for work in progress, in the same 8 px groove with the same lit
 * leading edge, and a ring for a small space (a button, a toast's icon).
 *
 * Compositor only: the bar slides its fill by `translate`, the ring turns two clipped half rings by `rotate`. No
 * animation as it mounts (it shows where the work is); a new value eases there from wherever the drawing is now, and
 * the drawing never goes back while it stays mounted (a new task takes a new `key`). Between updates the bar creeps on a
 * little, slower and slower, so a long gap never looks stuck. Reduced motion jumps to each value; nothing loops, unless
 * the bar is asked to `pulse` (its leading edge glows and dims, opacity only).
 */

const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

/** How far the bar creeps on its own past the last value: a fifth of what is left, at most 8 % */
const CREEP_SHARE = 0.2;
const CREEP_MAX = 0.08;

export interface ProgressBarProps {
  /** 0..1, or `"indeterminate"` while there is no measure yet */
  value: number | "indeterminate";
  /** What is under way, for screen readers ("Downloading Spa-Francorchamps"); or name it by `labelledBy` */
  label?: string;
  /** The id of an element whose words name it (a toast's title), in place of `label` */
  labelledBy?: string;
  /** The fill's colour by meaning (default `neutral`, fog); `info` for a download, `good` once it is done */
  tone?: Tone;
  /** `md` the 8 px groove (Meter's), `sm` 4 px inside a toast */
  size?: "sm" | "md";
  /** Read-out for screen readers (default the percentage) */
  valueText?: string;
  /** Creeps on between updates (default true) */
  creep?: boolean;
  /**
   * A slow glow on the leading edge (opacity only, on the compositor), so the bar shows it is alive where nothing else
   * moves: under reduced motion and on iOS, where the creep and the band's sweep are still, and on a main thread too
   * busy to draw (a loading screen). Indeterminate, the still band breathes the same way. Off by default
   */
  pulse?: boolean;
  className?: string;
}

/**
 * The fill's drawn position now (0..1): it is as wide as its track and slid back by what is left, so the slide over
 * the track's width is the part to go. Boxes, not computed values: they hold the animation's current frame, and the
 * ratio is the same under any zoom and either direction
 */
function drawnBar(fill: HTMLElement): number | null {
  const track = fill.parentElement;
  if (!track) return null;
  const f = fill.getBoundingClientRect();
  const t = track.getBoundingClientRect();
  if (!t.width) return null;
  return clamp01(1 - Math.abs(f.left - t.left) / t.width);
}

/**
 * The run toward a new value: from where the fill is drawn now, to the value (never back), then creeping on toward a
 * ceiling worked out from the value itself, so a stream of updates never carries the drawing ahead of the work
 */
export function progressRun(drawn: number, value: number, creep: boolean): { from: number; to: number; creep: number } {
  const to = Math.max(drawn, value);
  const ceiling = value >= 1 || !creep ? value : Math.min(1, value + Math.min(CREEP_MAX, (1 - value) * CREEP_SHARE));
  return { from: drawn, to, creep: Math.max(to, ceiling) };
}

/**
 * A progress bar: an 8 px (or 4 px) groove, the fill in its tone with a lit leading edge, right to left mirrored.
 * Indeterminate, a short band sweeps across it (a still, dimmed fill under reduced motion).
 */
export function ProgressBar({
  value,
  label,
  labelledBy,
  tone = "neutral",
  size = "md",
  valueText,
  creep = true,
  pulse = false,
  className,
}: ProgressBarProps) {
  const indeterminate = value === "indeterminate";
  const v = indeterminate ? 0 : clamp01(value);
  const fillRef = useRef<HTMLSpanElement>(null);
  // What the fill runs: from where it was drawn, to the value (never back), then on to the creep point
  const [run, setRun] = useState<{ from: number; to: number; creep: number; name: "a" | "b" | null }>({ from: v, to: v, creep: v, name: null });
  // The inputs the last run was made for: a mount, or an effect run twice (strict mode), is no new value
  const ranFor = useRef({ v, indeterminate, creep });
  useLayoutEffect(() => {
    const was = ranFor.current;
    if (was.v === v && was.indeterminate === indeterminate && was.creep === creep) return;
    ranFor.current = { v, indeterminate, creep };
    if (indeterminate) return;
    const fill = fillRef.current;
    const drawn = fill ? (drawnBar(fill) ?? run.to) : run.to;
    const next = progressRun(drawn, v, creep);
    setRun((r) => ({ ...next, name: r.name === "a" ? "b" : "a" }));
    // Only a new value restarts the run; `run` is read as it stood
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, indeterminate, creep]);
  const pct = Math.round(v * 100);
  return (
    <span
      role="progressbar"
      aria-label={labelledBy ? undefined : label || undefined}
      aria-labelledby={labelledBy}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : pct}
      aria-valuetext={valueText ?? (indeterminate ? undefined : `${pct}%`)}
      className={cx(
        "relative block min-w-0 overflow-hidden rounded-lc-nub bg-lc-titanium inset-shadow-lc-groove [&:dir(rtl)]:-scale-x-100",
        size === "md" ? "h-2" : "h-1",
        className,
      )}
    >
      {indeterminate ? (
        <span
          aria-hidden
          data-pulse={pulse ? "" : undefined}
          className={cx("lc-progress-band absolute inset-y-0 start-0 rounded-lc-nub", TONE_FILL[tone])}
        />
      ) : (
        <span
          ref={fillRef}
          aria-hidden
          data-run={run.name ?? undefined}
          className={cx(
            "lc-progress-fill absolute inset-0 rounded-lc-nub",
            TONE_FILL[tone],
            // The leading edge (the track mirrors right to left, so its right is always the end); a pulsing one is its own
            // element just ahead of the fill, so at 0 % it still shows at the track's start
            !pulse && run.to > 0 && run.to < 1 ? "after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-white/45" : undefined,
          )}
          style={{ "--lc-p-from": run.from, "--lc-p-to": run.to, "--lc-p-creep": run.creep } as React.CSSProperties}
        >
          {pulse && run.to < 1 ? <span data-pulse="" className="lc-progress-pulse absolute inset-y-0 -right-0.5 w-0.5 bg-white" /> : null}
        </span>
      )}
    </span>
  );
}

/* ---- Ring ----------------------------------------------------------------------------------------------------- */

/** One half ring's turn: its angle (0..180°), how long it takes and how long it waits */
interface HalfTurn {
  deg: number;
  ms: number;
  delay: number;
}
export interface RingPlan {
  right: HalfTurn;
  left: HalfTurn;
}

/** The ring's drawn progress now, read from its two half rings' computed rotation */
export function drawnRing(right: HTMLElement | null, left: HTMLElement | null): number | null {
  if (!right || !left) return null;
  const angle = (el: HTMLElement, base: number) => {
    const r = getComputedStyle(el).rotate;
    return r && r !== "none" ? parseFloat(r) - base : 0;
  };
  const a = Math.max(0, Math.min(180, angle(right, 45)));
  const b = Math.max(0, Math.min(180, angle(left, 225)));
  return a < 179.5 ? a / 360 : 0.5 + b / 360;
}

/**
 * Turns `from` → `to` over `ms` at an even pace into the two half rings: the right half sweeps 0 → 50 %, then the left
 * half 50 → 100 % after it (the other way round going back), so the arc never breaks at the half
 */
export function planRing(from: number, to: number, ms: number): RingPlan {
  const a = clamp01(from);
  const b = clamp01(to);
  const span = Math.abs(b - a);
  const rightPart = Math.abs(Math.min(b, 0.5) - Math.min(a, 0.5));
  const leftPart = Math.abs(Math.max(b, 0.5) - Math.max(a, 0.5));
  const rightMs = span ? (ms * rightPart) / span : 0;
  const leftMs = span ? (ms * leftPart) / span : 0;
  const right = { deg: Math.min(b, 0.5) * 360, ms: rightMs, delay: b >= a ? 0 : leftMs };
  const left = { deg: Math.max(0, b - 0.5) * 360, ms: leftMs, delay: b >= a ? rightMs : 0 };
  return { right, left };
}

const STILL: RingPlan = { right: { deg: 0, ms: 0, delay: 0 }, left: { deg: 0, ms: 0, delay: 0 } };

export const RING_SIZE = { sm: 16, md: 20, lg: 28 } as const;

export interface RingArcsProps {
  plan: RingPlan;
  rightRef?: React.Ref<HTMLSpanElement>;
  leftRef?: React.Ref<HTMLSpanElement>;
}

/** The two clipped half rings (drawn in `currentColor`); the ring's box sets the size and `--lc-ring-w` the stroke */
export function RingArcs({ plan, rightRef, leftRef }: RingArcsProps) {
  const turn = (t: HalfTurn, base: number) =>
    ({ rotate: `${base + t.deg}deg`, transitionDuration: `${Math.round(t.ms)}ms`, transitionDelay: `${Math.round(t.delay)}ms` }) as React.CSSProperties;
  return (
    <>
      <span aria-hidden className="lc-ring-half lc-ring-right">
        <span ref={rightRef} className="lc-ring-arc" style={turn(plan.right, 45)} />
      </span>
      <span aria-hidden className="lc-ring-half lc-ring-left">
        <span ref={leftRef} className="lc-ring-arc" style={turn(plan.left, 225)} />
      </span>
    </>
  );
}

export interface ProgressRingProps {
  value: number | "indeterminate";
  /** What is under way, for screen readers; or name it by `labelledBy` */
  label?: string;
  labelledBy?: string;
  tone?: Tone;
  size?: keyof typeof RING_SIZE;
  valueText?: string;
  className?: string;
}

/** How long the ring takes to reach a new value (its `slow` step) */
const RING_MS = 300;

/**
 * A progress ring: a faint track and an arc that turns clockwise from the top. Indeterminate, a quarter arc spins (a
 * still quarter under reduced motion). Read out as a progress bar.
 */
export function ProgressRing({ value, label, labelledBy, tone = "neutral", size = "md", valueText, className }: ProgressRingProps) {
  const indeterminate = value === "indeterminate";
  const v = indeterminate ? 0 : clamp01(value);
  const rightRef = useRef<HTMLSpanElement>(null);
  const leftRef = useRef<HTMLSpanElement>(null);
  const [plan, setPlan] = useState<RingPlan>(() => planRing(v, v, 0));
  // The inputs the last turn was planned for: a mount, or an effect run twice (strict mode), is no new value
  const ranFor = useRef({ v, indeterminate });
  useLayoutEffect(() => {
    const was = ranFor.current;
    if (was.v === v && was.indeterminate === indeterminate) return;
    ranFor.current = { v, indeterminate };
    if (indeterminate) return;
    const now = drawnRing(rightRef.current, leftRef.current) ?? 0;
    setPlan(planRing(now, Math.max(now, v), RING_MS));
  }, [v, indeterminate]);
  const px = RING_SIZE[size];
  const pct = Math.round(v * 100);
  return (
    <span
      role="progressbar"
      aria-label={labelledBy ? undefined : label || undefined}
      aria-labelledby={labelledBy}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : pct}
      aria-valuetext={valueText ?? (indeterminate ? undefined : `${pct}%`)}
      className={cx("lc-ring relative inline-block shrink-0", TONE_TEXT[tone], className)}
      style={{ width: px, height: px, "--lc-ring-w": `${size === "lg" ? 3 : 2}px` } as React.CSSProperties}
    >
      <span aria-hidden className="lc-ring-track" />
      {indeterminate ? <span aria-hidden className="lc-ring-spin" /> : <RingArcs plan={plan ?? STILL} rightRef={rightRef} leftRef={leftRef} />}
    </span>
  );
}
