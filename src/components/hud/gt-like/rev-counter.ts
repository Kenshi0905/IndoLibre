import type { CarClassCode } from "@/components/ui/badges/class-colors";

/**
 * The GT-Like cluster's rev counter: the Digital / Analog / Auto choice, and the analog dial's scale. Pure, so
 * scripts/verify/verify-gt-like-hud.ts checks it headlessly.
 */

import type { RevCounterSetting } from "@/lib/settings/gt-like-hud";

export { REV_COUNTER_SETTINGS, type RevCounterSetting } from "@/lib/settings/gt-like-hud";

/**
 * The rev counter drawn: Auto gives a road car and a classic the round dial their own dashboards have, and a race car
 * (GT3, prototype, single-seater, kart) the digital bar its wheel or display shows
 */
export function revCounterKind(setting: RevCounterSetting, carClass: CarClassCode): "digital" | "analog" {
  if (setting !== "auto") return setting;
  return carClass === "road" || carClass === "classic" ? "analog" : "digital";
}

/** The steps a dial is numbered in (rpm), finest first */
const STEPS = [500, 1000, 2000, 2500, 5000] as const;
/** At most this many numbered steps round the dial */
const MAX_STEPS = 10;
/** The dial's top stays at least this far past the redline, so the red band never ends at the last mark */
const HEADROOM = 1.04;

export interface AnalogScale {
  /** The top mark (rpm) */
  top: number;
  /** The numbered step (rpm) */
  step: number;
  /** Numbered marks, 0 to `top` */
  marks: number;
}

/**
 * The analog dial's scale for a car whose redline is `redlineRpm`: the top mark is the redline rounded up to the
 * first whole step past it (with a little room), in the finest step that keeps the dial to ten numbers or fewer.
 * 7200 rpm → 8000 in thousands; 8000 → 9000; 18 700 → 20 000 in twos; 4500 → 5000 in halves.
 */
export function analogScale(redlineRpm: number): AnalogScale {
  const red = Number.isFinite(redlineRpm) && redlineRpm > 0 ? redlineRpm : 8000;
  const want = red * HEADROOM;
  for (const step of STEPS) {
    const top = Math.ceil(want / step) * step;
    if (top / step <= MAX_STEPS) return { top, step, marks: top / step };
  }
  const step = STEPS[STEPS.length - 1];
  const top = Math.ceil(want / step) * step;
  return { top, step, marks: top / step };
}

/** A dial's numbers in thousands: "8", "7.5" on a half-thousand scale */
export function analogMarkLabel(rpm: number): string {
  const k = rpm / 1000;
  return Number.isInteger(k) ? String(k) : k.toFixed(1);
}
