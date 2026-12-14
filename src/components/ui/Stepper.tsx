"use client";

import React, { useEffect, useRef } from "react";
import { Icon } from "./icons/Icon";
import { focusOnHover } from "@/components/menu/focus-hover";
import { useRowControl, type ControlA11yProps } from "./SettingRow";
import { RollingText } from "./NumberMotion";
import { cx, MOTION } from "./styles";

export interface StepperProps extends ControlA11yProps {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  /** Read-out text (default the number) */
  format?: (value: number) => string;
  forceCursor?: boolean;
  className?: string;
}

const HOLD_DELAY_MS = 400;
/** A held button repeats at this pace at first, then quickens to `HOLD_FASTEST_MS`, so a long way is quick and a short one exact */
const HOLD_RATE_MS = 140;
const HOLD_FASTEST_MS = 45;
const HOLD_QUICKEN = 0.86;

/**
 * Minus, the value, plus: for small integer ranges that are cheap to change (laps, cars drawn in full; the AI field is a
 * list, as a new one restarts a running race). The part that takes the focus is a range input laid over the whole
 * control, so left / right step it from the keyboard and the D-pad alike
 * (the menu navigation adjusts range inputs), and a screen reader hears one slider. The two round buttons are for the
 * mouse and touch; they hold to repeat, quickening the longer they are held. The value rolls a notch each step.
 */
export function Stepper({ value, onChange, min, max, step = 1, format, forceCursor, className, ...a11yProps }: StepperProps) {
  const { row, disabled, navDefault, a11y } = useRowControl(a11yProps);
  const inputRef = useRef<HTMLInputElement>(null);
  const timer = useRef<number | null>(null);
  const latest = useRef(value);
  latest.current = value;
  // Read by the hold's timer, which outlives the render it started in
  const disabledNow = useRef(disabled);
  disabledNow.current = disabled;
  const text = format ? format(value) : String(value);
  const width = Math.max((format ? format(min) : String(min)).length, (format ? format(max) : String(max)).length);

  const set = (next: number) => {
    if (disabledNow.current) return;
    const clamped = Math.min(max, Math.max(min, next));
    if (clamped !== latest.current) {
      latest.current = clamped;
      onChange(clamped);
    }
  };
  const stopHold = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stopHold, []);
  // Turned off mid-hold (a setting that locks it): the hold ends there, and turning it back on does not resume it
  useEffect(() => {
    if (disabled) stopHold();
  }, [disabled]);

  const startHold = (sign: 1 | -1) => (e: React.PointerEvent<HTMLButtonElement>) => {
    // Keep the focus on the range input, where the keys and the row ring live
    e.preventDefault();
    inputRef.current?.focus({ preventScroll: true });
    set(latest.current + sign * step);
    const repeat = (delay: number) => {
      timer.current = window.setTimeout(() => {
        if (disabledNow.current) {
          timer.current = null;
          return;
        }
        set(latest.current + sign * step);
        // At the limit the button turns disabled, and some browsers then send it no pointerup: the hold ends here, or
        // it would keep pushing a later key step straight back to the limit
        if (sign > 0 ? latest.current >= max : latest.current <= min) {
          timer.current = null;
          return;
        }
        repeat(Math.max(HOLD_FASTEST_MS, delay === HOLD_DELAY_MS ? HOLD_RATE_MS : delay * HOLD_QUICKEN));
      }, delay);
    };
    stopHold();
    repeat(HOLD_DELAY_MS);
  };

  const stepButton = (sign: 1 | -1) => {
    const off = disabled || (sign < 0 ? value <= min : value >= max);
    return (
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        data-nav-skip=""
        disabled={off}
        onPointerDown={startHold(sign)}
        onPointerUp={stopHold}
        onPointerLeave={stopHold}
        onPointerCancel={stopHold}
        className={cx(
          "relative z-10 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lc-knob text-lc-fog",
          "hover:bg-white/6 hover:text-lc-chalk active:bg-lc-titanium disabled:cursor-not-allowed disabled:opacity-30",
          "active:scale-[calc(1-0.08*var(--lc-motion-travel))] motion-reduce:active:scale-100 disabled:active:scale-100",
          "pointer-coarse:size-11 pointer-fine:after:absolute pointer-fine:after:-inset-1",
          MOTION,
        )}
      >
        <Icon name={sign < 0 ? "remove" : "add"} />
      </button>
    );
  };

  return (
    <span
      data-cursor={forceCursor && !row ? "" : undefined}
      // The input takes no pointer events (the buttons do), so hovering the control focuses it from here
      onPointerEnter={(e) => {
        if (inputRef.current) {
          focusOnHover({
            pointerType: e.pointerType,
            clientX: e.clientX,
            clientY: e.clientY,
            currentTarget: inputRef.current,
          } as unknown as React.PointerEvent<HTMLElement>);
        }
      }}
      className={cx(
        "relative inline-flex h-10 shrink-0 items-center gap-1 rounded-lc-track bg-lc-void p-1 inset-ring inset-ring-lc-line inset-shadow-lc-groove pointer-coarse:h-12",
        // On its own the control rings itself; in a row the row does
        row ? undefined : "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-lc-volt",
        row ? undefined : "data-cursor:outline-2 data-cursor:outline-offset-2 data-cursor:outline-lc-volt",
        disabled ? "cursor-not-allowed opacity-40" : undefined,
        MOTION,
        className,
      )}
    >
      {stepButton(-1)}
      <span
        aria-hidden
        className="lc-data inline-flex justify-center text-[15px] text-lc-chalk"
        style={{ minWidth: `${Math.max(2, width) + 1}ch` }}
      >
        <RollingText text={text} value={value} decorative />
      </span>
      {stepButton(1)}
      <input
        ref={inputRef}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        {...a11y}
        aria-valuetext={text}
        data-row-quiet={row ? "" : undefined}
        data-nav-default={navDefault ? "" : undefined}
        onChange={(e) => set(Number(e.target.value))}
        className="pointer-events-none absolute inset-0 m-0 h-full w-full appearance-none opacity-0 outline-none"
      />
    </span>
  );
}
