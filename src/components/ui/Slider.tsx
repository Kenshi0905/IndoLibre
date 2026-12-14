"use client";

import React, { useRef } from "react";
import { focusOnHover } from "@/components/menu/focus-hover";
import { useRowControl, type ControlA11yProps } from "./SettingRow";
import { RollingText } from "./NumberMotion";
import { cx } from "./styles";

export interface SliderProps extends ControlA11yProps {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  /** The step while a key is held down or with Shift (default a tenth of the range) */
  bigStep?: number;
  /** Read-out text (default the value plus `unit`) */
  format?: (value: number) => string;
  /** Unit after the value in the default read-out ("%", " m") */
  unit?: string;
  /** Draws a tick at the default value */
  defaultValue?: number;
  /**
   * A named point on the track, labelled under it and readable with the thumb on it: 100 % on a slider whose range
   * goes past 100 % (kerbs, force feedback, sizes), so it never reads as the end of the range
   */
  mark?: { value: number; label: string };
  /** Hide the read-out (only where the row shows the value another way) */
  hideValue?: boolean;
  className?: string;
}

/** Key repeats before a held arrow switches to the big step */
const ACCEL_AFTER = 6;

/** A range of this many steps or fewer shows each step as a tick under the track */
const MAX_TICKS = 10;

const decimalsOf = (n: number) => (String(n).split(".")[1] ?? "").length;

/**
 * A 6 px track with the volt fill to the value, the chalk thumb with a volt ring (`.lc-range`), and the value in
 * `lc-data` at the end, rolling a notch each step. Left / right step it (held: bigger steps; Shift or LT / RT on a pad:
 * the big step). A coarse range (ten steps or fewer) shows its steps as ticks; while the thumb is dragged the value
 * rides above it, clear of the finger.
 */
export function Slider({
  value,
  onChange,
  min,
  max,
  step = 1,
  bigStep,
  format,
  unit = "",
  defaultValue,
  mark,
  hideValue,
  className,
  ...a11yProps
}: SliderProps) {
  const { row, disabled, navDefault, a11y } = useRowControl(a11yProps);
  const repeats = useRef(0);
  const span = max - min || 1;
  const pct = ((Math.min(max, Math.max(min, value)) - min) / span) * 100;
  // The thumb's centre travels from 10 px to the width less 10 px
  const at = (v: number) => `calc(10px + (100% - 20px) * ${(Math.min(max, Math.max(min, v)) - min) / span})`;
  const marked = mark !== undefined && mark.value > min && mark.value < max ? mark : undefined;
  const big = bigStep ?? Math.max(step, Math.round(span / 10 / step) * step);
  const decimals = Math.max(decimalsOf(step), decimalsOf(min));
  const text = format ? format(value) : `${value.toFixed(decimals)}${unit}`;
  // The stops the slider can really land on between its ends (0 to 1 by 0.3: 0.3, 0.6 and 0.9), a tick on each while
  // there are few; the epsilon keeps a stop that float error puts a hair short of a whole step. Worked out only for a
  // range that shows them: a fine one (thousands of steps) builds nothing, and a step of 0 (no steps) draws no ticks
  const steps = Math.floor(span / step + 1e-9);
  const ticks =
    steps >= 1 && steps <= MAX_TICKS
      ? Array.from({ length: steps }, (_, i) => Number((min + (i + 1) * step).toFixed(decimals))).filter((v) => v < max - step * 1e-9)
      : [];
  const fraction = (Math.min(max, Math.max(min, value)) - min) / span;

  const commit = (next: number) => {
    if (disabled) return;
    const snapped = Math.min(max, Math.max(min, min + Math.round((next - min) / step) * step));
    const clean = Number(snapped.toFixed(decimals));
    if (clean !== value) onChange(clean);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    // Handled here (the menu navigation sees defaultPrevented and leaves it): a held key speeds up
    e.preventDefault();
    repeats.current = e.repeat ? repeats.current + 1 : 0;
    const size = e.shiftKey || repeats.current >= ACCEL_AFTER ? big : step;
    commit(value + (e.key === "ArrowRight" ? size : -size));
  };

  return (
    <span className={cx("flex w-64 max-w-full min-w-0 items-center gap-3 phone:w-full", className)}>
      {/* The track runs left to right in every language: the native range, its fill and the marks placed on it agree */}
      <span dir="ltr" className="relative flex h-11 min-w-0 flex-1 items-center">
        {defaultValue !== undefined ? (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 h-3.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-lc-fog/70"
            style={{ left: at(defaultValue) }}
          />
        ) : null}
        {ticks.map((t) => (
          <span
            key={t}
            aria-hidden
            className="pointer-events-none absolute top-[calc(50%+6px)] h-1 w-px -translate-x-1/2 bg-lc-keyline"
            style={{ left: at(t) }}
          />
        ))}
        {marked && marked.value !== defaultValue ? (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 h-3.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-lc-fog/70"
            style={{ left: at(marked.value) }}
          />
        ) : null}
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          {...a11y}
          aria-valuetext={text}
          data-row-quiet={row ? "" : undefined}
          data-nav-default={navDefault ? "" : undefined}
          onPointerEnter={focusOnHover}
          onKeyDown={onKeyDown}
          onKeyUp={() => {
            repeats.current = 0;
          }}
          onChange={(e) => commit(Number(e.target.value))}
          className={cx(
            "peer lc-range relative",
            disabled ? "cursor-not-allowed opacity-40 [&::-webkit-slider-thumb]:cursor-not-allowed" : undefined,
          )}
          style={{ "--lc-fill": `${pct}%` } as React.CSSProperties}
        />
        {/* The value over the thumb while it is dragged: a box the track's width, its middle on the thumb (moved on
            transform only, as the value changes) */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-[calc(50%+16px)] flex justify-center opacity-0 transition-opacity duration-lc-fast ease-lc peer-active:opacity-100"
          style={{ translate: `calc(${fraction} * (100% - 20px) + 10px - 50%) 0` }}
        >
          <span
            className={cx(
              "lc-data rounded-lc-nub bg-lc-chalk px-1.5 py-0.5 text-lc-caption leading-none whitespace-nowrap text-lc-void",
              "translate-y-1 transition-[translate] duration-lc-fast ease-lc in-[.peer:active~*]:translate-y-0 motion-reduce:translate-y-0",
            )}
          >
            {text}
          </span>
        </span>
        {marked ? (
          // Under the thumb, clear of it (the tick on the track hides under a thumb that sits on it), and drawn after the
          // input so its halo does not tint it: the point stays named wherever the thumb is
          <span
            aria-hidden
            className={cx(
              "lc-mono pointer-events-none absolute bottom-0 -translate-x-1/2 text-lc-micro leading-none font-semibold whitespace-nowrap text-lc-slate",
              disabled ? "opacity-40" : undefined,
            )}
            style={{ left: at(marked.value) }}
          >
            {marked.label}
          </span>
        ) : null}
      </span>
      {hideValue ? null : (
        <span aria-hidden className="lc-data inline-flex min-w-16 shrink-0 justify-end text-[14px] whitespace-nowrap text-lc-chalk">
          <RollingText text={text} value={value} decorative />
        </span>
      )}
    </span>
  );
}
