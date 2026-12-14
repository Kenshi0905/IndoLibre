"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry } from "@/types/f1";
import { HUD_BRAKE, HUD_CAUTION, HUD_INFO, HUD_LBL, HUD_LOSS, HUD_THROTTLE, aidsActive } from "./hud-format";
import { HotEl, HotHudProvider, useHotLayer } from "./hot-hud";
import type { HotCtx, HotField } from "./hot-hud-writer";

/** What an aid cuts is a caution on its own bar (ABS on the brake, TC on the throttle); the label under it lights too */
const ABS_COLOR = HUD_CAUTION;
const TC_COLOR = HUD_CAUTION;
/** The clutch is identity, not state */
const CLUTCH_COLOR = "var(--color-lc-azure)";

/** What the pedals asked for and what the electronics let through (0..1 each) */
export function pedalLayers(t: CarTelemetry) {
  const tuner = t.liveTuner;
  const tcCut = Math.max(0, Math.min(1, tuner?.tcCutFraction ?? 0));
  const absPerWheel: [number, number, number, number] = tuner?.absCutPerWheel ?? [0, 0, 0, 0];
  const absCut = Math.max(0, Math.min(1, Math.max(...absPerWheel)));
  const throttle = Math.max(0, Math.min(1, t.throttle));
  const brake = Math.max(0, Math.min(1, t.brake));
  const aids = aidsActive(t);
  return {
    throttle,
    throttleOut: throttle * (1 - tcCut),
    tcActive: aids.tc,
    brake,
    brakeOut: brake * (1 - absCut),
    absActive: aids.abs,
    absPerWheel,
    clutch: Math.max(0, Math.min(1, 1 - t.clutch)),
    ffb: Math.min(1, Math.abs(t.ffbTorqueNorm ?? 0)),
    ffbClip: Boolean(t.ffbClipping),
    steer: Math.max(-1, Math.min(1, t.steering)),
  };
}

/** The layers read once per commit, however many of the bars' leaves ask for them */
let pedalSeen: CarTelemetry | null = null;
let pedalCache: ReturnType<typeof pedalLayers> | null = null;
export function pedalsOf(t: CarTelemetry): ReturnType<typeof pedalLayers> {
  if (pedalCache === null || t !== pedalSeen) {
    pedalSeen = t;
    pedalCache = pedalLayers(t);
  }
  return pedalCache;
}

/**
 * One vertical bar: the electronics' output filled solid from the bottom, the part the driver asked for but the
 * electronics cut drawn on top in the intervention colour (striped and pulsing while it acts).
 *
 * Every reading is a hot leaf (hot-hud.tsx): the writer fills the bars at the telemetry's rate with no render behind
 * them, and the band an aid cuts is always in the markup, hidden until there is something to show.
 */
type Read<T> = (c: HotCtx) => T;

const Bar: React.FC<{
  label: string;
  /** The word under the bar while the force feedback clips */
  clipLabel?: string;
  demand: Read<number>;
  output?: Read<number>;
  color: Read<string>;
  cutColor?: string;
  active?: Read<boolean>;
  clip?: Read<boolean>;
  h: number;
  w: number;
  showLabel: boolean;
}> = ({ label, clipLabel, demand, output, color, cutColor, active, clip, h, w, showLabel }) => {
  const out: Read<number> = output ?? demand;
  const cut: Read<number> = (c) => Math.max(0, demand(c) - out(c));
  const cutBand = cutColor
    ? `repeating-linear-gradient(135deg, ${cutColor} 0 3px, color-mix(in srgb, ${cutColor} 60%, transparent) 3px 6px)`
    : "";
  const cutFields: readonly HotField[] = [
    { to: "class", read: (c) => `absolute inset-x-0 ${active?.(c) ? "lc-cut" : ""}` },
    { to: "style:display", read: (c) => (cut(c) > 0.005 ? null : "none") },
    { to: "style:bottom", read: (c) => `${out(c) * 100}%` },
    { to: "style:height", read: (c) => `${cut(c) * 100}%` },
  ];
  const labelFields: readonly HotField[] = [
    { to: "style:color", read: (c) => (active?.(c) ? (cutColor ?? null) : clip?.(c) ? HUD_LOSS : null) },
    { to: "text", read: (c) => (clip?.(c) ? (clipLabel ?? label) : label) },
  ];
  return (
    <span className="flex flex-col items-center gap-1">
      <HotEl
        className="relative overflow-hidden rounded-sm bg-white/7 inset-ring inset-ring-white/5"
        style={{ height: h, width: w }}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label}
        fields={[{ to: "attr:aria-valuenow", read: (c) => Math.round(out(c) * 100) }]}
      >
        <HotEl
          className="absolute inset-0 origin-bottom"
          fields={[
            { to: "style:transform", read: (c) => `scaleY(${out(c)})` },
            { to: "style:background-color", read: color },
          ]}
        />
        {cutColor ? <HotEl style={{ background: cutBand }} fields={cutFields} /> : null}
        {clip ? <HotEl className="absolute inset-x-0 top-0 h-1 bg-lc-loss" fields={[{ to: "style:display", read: (c) => (clip(c) ? null : "none") }]} /> : null}
      </HotEl>
      {showLabel ? <HotEl className={`${HUD_LBL} tracking-[0.06em]`} fields={labelFields} /> : null}
    </span>
  );
};

/**
 * Dual-layer vertical pedal gauges: Clutch | Brake | Throttle | FFB. The throttle shows the torque TC cuts
 * in amber at the top of the bar, the brake shows the pressure ABS releases in magenta, FFB shows clipping in red,
 * and a bidirectional steering bar runs underneath.
 */
export const PedalBars: React.FC<{
  t: CarTelemetry;
  size?: "compact" | "full";
  showFfb?: boolean;
  showClutch?: boolean;
  className?: string;
}> = ({ t, size = "full", showFfb = true, showClutch = true, className = "" }) => {
  const layer = useHotLayer({ t, deltaS: null, lapInvalid: false });
  const full = size === "full";
  const h = full ? 64 : 34;
  const w = full ? 12 : 7;
  const hasFfb = showFfb && t.ffbTorqueNorm !== undefined;
  const tx = useTranslations("hud.pedalBars");
  const L = useMemo(() => ({ clutch: tx("clutch"), clip: tx("clip"), region: tx("region"), steering: tx("steering") }), [tx]);
  return (
    <HotHudProvider value={layer}>
    <div className={`flex flex-col gap-1.5 ${className}`} aria-label={L.region}>
      <div className={`flex items-end ${full ? "gap-2" : "gap-1.25"}`}>
        {showClutch ? <Bar label={L.clutch} demand={(c) => pedalsOf(c.t).clutch} color={() => CLUTCH_COLOR} h={h} w={w} showLabel={full} /> : null}
        <Bar
          label="ABS"
          demand={(c) => pedalsOf(c.t).brake}
          output={(c) => pedalsOf(c.t).brakeOut}
          color={() => HUD_BRAKE}
          cutColor={ABS_COLOR}
          active={(c) => pedalsOf(c.t).absActive}
          h={h}
          w={w}
          showLabel={full}
        />
        <Bar
          label="TC"
          demand={(c) => pedalsOf(c.t).throttle}
          output={(c) => pedalsOf(c.t).throttleOut}
          color={() => HUD_THROTTLE}
          cutColor={TC_COLOR}
          active={(c) => pedalsOf(c.t).tcActive}
          h={h}
          w={w}
          showLabel={full}
        />
        {hasFfb ? (
          <Bar
            label="FFB"
            clipLabel={L.clip}
            demand={(c) => pedalsOf(c.t).ffb}
            color={(c) => (pedalsOf(c.t).ffbClip ? HUD_LOSS : "var(--color-lc-fog)")}
            clip={(c) => pedalsOf(c.t).ffbClip}
            h={h}
            w={w}
            showLabel={full}
          />
        ) : null}
      </div>
      {full ? (
        <span className="relative h-1.25 w-full overflow-hidden rounded-full bg-white/7" aria-label={L.steering}>
          <span className="absolute inset-y-0 left-1/2 w-px bg-lc-chalk/40" />
          <HotEl
            className="absolute inset-y-0 rounded-full"
            style={{ backgroundColor: HUD_INFO }}
            fields={[
              { to: "style:left", read: (c) => `${50 + Math.min(0, pedalsOf(c.t).steer) * 50}%` },
              { to: "style:width", read: (c) => `${Math.abs(pedalsOf(c.t).steer) * 50}%` },
            ]}
          />
        </span>
      ) : null}
    </div>
    </HotHudProvider>
  );
};

