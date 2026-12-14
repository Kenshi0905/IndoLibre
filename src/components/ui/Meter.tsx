import React from "react";
import { cx, TONE_FILL, type Tone } from "./styles";

export interface MeterProps {
  label: string;
  /** 0..1 */
  value: number;
  /** Fill colour by meaning (default `good`) */
  tone?: Tone;
  /** Read-out text (default the percentage) */
  detail?: string;
  /** Width of the label column, to line up a stack of meters (default 5 rem) */
  labelClassName?: string;
  /**
   * The name and the read-out on one line above a full-width track, both in body text: for lists whose names are long
   * (a circuit, a car) or whose read-out is a phrase ("12.3 h · 45 sessions")
   */
  stacked?: boolean;
  /** `progressbar` for work under way (a download); `meter` (the default) for a reading */
  role?: "meter" | "progressbar";
  className?: string;
}

/**
 * A labelled 0..1 bar: the label, an 8 px titanium track, the fill in its tone, the value in `lc-data`. A change slides
 * the fill on the house curve (never a spring: a reading must not overshoot what it reads); a fill under way carries a
 * thin lit leading edge, so the point it has reached reads at a glance.
 */
export function Meter({ label, value, tone = "good", detail, labelClassName = "w-20", stacked, role = "meter", className }: MeterProps) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  const pct = Math.round(v * 100);
  const text = detail ?? `${pct}%`;
  const aria = {
    role,
    "aria-label": label,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": pct,
    "aria-valuetext": text,
  } as const;
  // Right to left the track fills from the right (:dir() follows the nearest dir, so the left-to-right HUD keeps it)
  const track = (
    <span
      aria-hidden
      className={cx(
        "relative block h-2 min-w-0 overflow-hidden rounded-lc-nub bg-lc-titanium inset-shadow-lc-groove [&:dir(rtl)]:-scale-x-100",
        stacked ? "w-full" : "flex-1",
      )}
    >
      <span
        // Slid in by transform (no layout while shaders compile on the main thread); the track clips it, the right end stays round
        className={cx(
          "absolute inset-0 rounded-lc-nub transition-transform duration-lc-slow ease-lc motion-reduce:transition-none",
          TONE_FILL[tone],
          // The leading edge (the track mirrors right to left, so its right is always the end)
          pct > 0 && pct < 100 ? "after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-white/45" : undefined,
        )}
        style={{ transform: `translateX(${pct - 100}%)` }}
      />
    </span>
  );
  if (stacked) {
    return (
      <div {...aria} className={cx("flex min-w-0 flex-col gap-1.5", className)}>
        <span aria-hidden className="flex min-w-0 items-baseline justify-between gap-3">
          <span className="min-w-0 truncate text-lc-ui leading-tight font-medium text-lc-chalk">{label}</span>
          <span className="lc-data shrink-0 text-[12px] text-lc-fog">{text}</span>
        </span>
        {track}
      </div>
    );
  }
  return (
    <div
      role={role}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={text}
      className={cx("flex min-w-0 items-center gap-3", className)}
    >
      <span aria-hidden className={cx("lc-lbl shrink-0 truncate", labelClassName)}>
        {label}
      </span>
      {track}
      <span aria-hidden className="lc-data w-14 shrink-0 text-end text-[12px] text-lc-chalk">
        {text}
      </span>
    </div>
  );
}
