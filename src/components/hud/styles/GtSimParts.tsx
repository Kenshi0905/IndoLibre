"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { CarClassCode } from "@/components/ui/badges/class-colors";
import { CLASS_COLORS } from "@/components/ui/badges/class-colors";
import type { HeatBand } from "../gt-sim-data";
import { formatOnce } from "./hud-style-parts";

/**
 * What the ACC-Like layout's files share (styles/GtSim*.tsx, laid out as a GT3 sim's race screen): its plates, labels,
 * colours and words. The plates are the game's own hard dark plates (no radius, no blur) with the logo's slant on a
 * tag's edge, as Blade's are.
 */

/** The plate every panel is cut from, the darker strip of its heads and footers, and a raised well inside one */
export const PLATE = "bg-lc-void/88";
export const DEEP = "bg-lc-void/96";
export const WELL = "bg-white/6";
/** The panel's own label: mono caps */
export const LBL_TYPE = "lc-mono text-[10px] leading-none font-bold tracking-[0.14em] whitespace-nowrap uppercase";
export const LBL = `${LBL_TYPE} text-lc-slate`;
/** A value in the data face */
export const VAL = "lc-mono leading-none font-semibold whitespace-nowrap tabular-nums";
/** A small hard tag: a word on a block of colour */
export const TAG = "lc-mono inline-flex items-center gap-1 px-1.5 py-[3px] text-[9px] leading-none font-extrabold tracking-[0.1em] whitespace-nowrap uppercase";
/** The shared panels placed inside the layout (damage, pit, MFD, lap board) lose their radius and blur here */
export const HARD = "[&_*]:rounded-none! [&_*]:backdrop-blur-none!";
/** The logo's 12° slant on a tag's right edge */
export const SLANT_RIGHT = "[clip-path:polygon(0_0,100%_0,calc(100%-6px)_100%,0_100%)]";
export const NONE = "--";

/** A heat band's colour (the semantic tokens, so the colour-blind palette applies) */
export const BAND_COLOR: Record<HeatBand, string> = {
  cold: "var(--color-lc-cold)",
  ok: "var(--color-lc-ideal)",
  warm: "var(--color-lc-caution)",
  hot: "var(--color-lc-hot)",
};

/** A car class's colour, for the position boxes */
export const classColor = (c: CarClassCode): string => `var(--color-lc-${CLASS_COLORS[c].color})`;

/** Ink on a filled tag of each tone */
export const TONE_FILL: Record<"info" | "caution" | "loss" | "gain" | "neutral", string> = {
  info: "bg-lc-info text-lc-void",
  caution: "bg-lc-caution text-lc-void",
  loss: "bg-lc-loss text-lc-chalk",
  gain: "bg-lc-gain text-lc-void",
  neutral: "bg-lc-titanium text-lc-chalk",
};

/** A slanted hairline between two cells */
export const Rule: React.FC<{ className?: string }> = ({ className = "" }) => (
  <i aria-hidden className={`absolute top-2 bottom-2 left-0 w-px -skew-x-12 bg-white/12 ${className}`} />
);

/* ------------------------------------------------------------------------------------------------------------------ */
/* Words                                                                                                               */
/* ------------------------------------------------------------------------------------------------------------------ */

export type GtSimWords = ReturnType<typeof useGtSimWords>;

/** The layout's words in the current language, resolved once per language (the ones with values once per value) */
export function useGtSimWords() {
  const tx = useTranslations("hudStyles.gtSim");
  return useMemo(
    () => ({
      timing: tx("timing"),
      positionOf: formatOnce((position: number, total: number) => tx("positionOf", { position, total })),
      lapOf: formatOnce((lap: number, total: number) => tx("lapOf", { lap, total })),
      lap: formatOnce((lap: number) => tx("lap", { lap })),
      laps: tx("laps"),
      lapsLeft: tx("lapsLeft"),
      best: tx("best"),
      last: tx("last"),
      pred: tx("pred"),
      invalid: tx("invalid"),
      outLap: tx("outLap"),
      race: tx("race"),
      timeLeft: tx("timeLeft"),
      session: tx("session"),
      relative: tx("relative"),
      standings: tx("standings"),
      pit: tx("pit"),
      lapsUp: formatOnce((laps: number) => tx("lapsUp", { laps })),
      lapsDown: formatOnce((laps: number) => tx("lapsDown", { laps })),
      time: tx("time"),
      messages: tx("messages"),
      instruments: tx("instruments"),
      gear: formatOnce((gear: string) => tx("gear", { gear })),
      fuel: tx("fuel"),
      kg: tx("kg"),
      perLap: tx("perLap"),
      toFlag: tx("toFlag"),
      tc: tx("tc"),
      abs: tx("abs"),
      bias: tx("bias"),
      map: tx("map"),
      mode: tx("mode"),
      ffb: tx("ffb"),
      off: tx("off"),
      throttle: tx("throttle"),
      brake: tx("brake"),
      clutch: tx("clutch"),
      battery: tx("battery"),
      overtake: tx("overtake"),
      boost: tx("boost"),
      limiter: tx("limiter"),
      tyres: tx("tyres"),
      dry: tx("dry"),
      wet: tx("wet"),
      corners: [tx("corners.fl"), tx("corners.fr"), tx("corners.rl"), tx("corners.rr")] as const,
      tyreSpoken: formatOnce((corner: string, temp: string, pressure: string) => tx("tyreSpoken", { corner, temp, pressure })),
    }),
    [tx],
  );
}
