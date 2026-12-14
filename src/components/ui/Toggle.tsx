"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { focusOnHover } from "@/components/menu/focus-hover";
import { useRowControl, type ControlA11yProps } from "./SettingRow";
import { cx, DISABLED, MOTION } from "./styles";

export interface ToggleProps extends ControlA11yProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The state written beside the switch, so colour is not alone (default "On" / "Off") */
  onLabel?: string;
  offLabel?: string;
  /** Leave the state word out (only where the row says it another way) */
  hideState?: boolean;
  /** Shows the cursor without the focus (the kit's state sheets); in a row the row takes it */
  forceCursor?: boolean;
  className?: string;
}

/**
 * The 30 x 56 switch: on is a chalk track with a void knob, off a titanium track with a slate knob. The state is
 * written beside it. Enter / A flips it; in a `SettingRow` the row takes the cursor ring and a click on the label
 * flips it too.
 *
 * The knob travels on the spring and, while the switch is held, stretches toward the side it is going to (its far edge
 * stays put), so a press reads before the release. On runs to the end of the line: the knob mirrors right to left.
 */
export function Toggle({
  checked,
  onChange,
  onLabel,
  offLabel,
  hideState,
  forceCursor,
  className,
  ...a11yProps
}: ToggleProps) {
  const { row, disabled, navDefault, a11y } = useRowControl(a11yProps);
  const tx = useTranslations("common.toggle");
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-2.5", className)}>
      {hideState ? null : (
        <span aria-hidden className="lc-chip-text min-w-6 text-end text-lc-slate tabular-nums">
          {checked ? (onLabel ?? tx("on")) : (offLabel ?? tx("off"))}
        </span>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        {...a11y}
        data-row-quiet={row ? "" : undefined}
        data-nav-default={navDefault ? "" : undefined}
        data-cursor={forceCursor && !row ? "" : undefined}
        onPointerEnter={focusOnHover}
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
        className={cx(
          "group relative h-7.5 w-14 shrink-0 cursor-pointer rounded-lc-knob",
          // A 44 px target on touch screens without growing the drawing
          "before:absolute before:-inset-x-1 before:inset-y-0 pointer-coarse:before:-inset-y-1.75",
          "focus-visible:outline-offset-3 data-cursor:outline-2 data-cursor:outline-offset-3 data-cursor:outline-lc-volt",
          MOTION,
          DISABLED,
          checked
            ? "bg-lc-chalk active:bg-lc-fog"
            : "bg-lc-titanium inset-ring inset-ring-lc-line inset-shadow-lc-groove hover:inset-ring-lc-keyline active:bg-lc-carbon",
        )}
      >
        <span
          aria-hidden
          className={cx(
            "absolute start-1.25 top-1.25 size-5 rounded-lc-knob",
            "transition-[translate,scale,background-color] duration-lc-base ease-lc-spring motion-reduce:transition-none",
            "group-active:scale-x-[calc(1+0.25*var(--lc-motion-travel))] group-aria-disabled:group-active:scale-x-100",
            checked
              ? "origin-right translate-x-6.5 bg-lc-void rtl:origin-left rtl:-translate-x-6.5"
              : "origin-left translate-x-0 bg-lc-slate group-hover:bg-lc-fog rtl:origin-right",
          )}
        />
      </button>
    </span>
  );
}
