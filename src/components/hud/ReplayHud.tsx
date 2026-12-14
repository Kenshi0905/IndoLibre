"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import { REPLAY_TRACE_S, type ReplayCarView } from "@/lib/sim/replay-view";
import { useUnits } from "@/lib/settings/ui-prefs";
import { SPEED_LABEL, speedIn } from "@/lib/settings/units";
import { HUD_BRAKE, HUD_GLASS, HUD_INFO, HUD_LBL, HUD_THROTTLE } from "./hud-format";
import { gearLabel } from "./styles/hud-style-parts";
import { usePhoneLayout } from "./styles/PhoneHud";

/** The trace's drawing box (SVG units): the pedals' band on top, the steering's below */
const TRACE_W = 200;
const TRACE_H = 46;
const PEDAL_H = 28;
/** A small tag beside the place (in the pit lane, off the track) */
const TAG = "lc-mono rounded-lc-nub border border-white/10 bg-lc-void/70 px-1.5 py-px text-[10px] font-semibold whitespace-nowrap text-lc-fog";

/** One channel of the trace as an SVG path: newest at the right, `REPLAY_TRACE_S` across */
function tracePath(trace: Float32Array, n: number, channel: 1 | 2 | 3, yOf: (v: number) => number): string {
  let d = "";
  for (let i = 0; i < n; i++) {
    const x = TRACE_W - (Math.min(trace[i * 4], REPLAY_TRACE_S) / REPLAY_TRACE_S) * TRACE_W;
    d += `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${yOf(trace[i * 4 + channel]).toFixed(1)}`;
  }
  return d;
}

const yPedal = (v: number) => PEDAL_H - 1 - Math.max(0, Math.min(1, v)) * (PEDAL_H - 2);
const STEER_MID = (PEDAL_H + 2 + TRACE_H - 1) / 2;
const STEER_HALF = (TRACE_H - 1 - (PEDAL_H + 2)) / 2;
const ySteer = (v: number) => STEER_MID - Math.max(-1, Math.min(1, v)) * STEER_HALF;

export interface ReplayHudProps {
  view: ReplayCarView;
  /** The followed car's code and colour, as the replay bar shows them */
  label: string;
  color: string;
}

/**
 * The replay's HUD (#384): the followed car's place, speed, gear and inputs at the replay's time, with its last few
 * seconds of throttle, brake and steering. A car whose gear is a guess (a remote player's) shows none. Read-only: it
 * takes no input, and sits clear of the replay bar
 */
export const ReplayHud: React.FC<ReplayHudProps> = ({ view, label, color }) => {
  const tx = useTranslations("hud.replayHud");
  const ti = useTranslations("hud.inputTrace");
  const units = useUnits();
  const phone = usePhoneLayout();
  const L = useMemo(
    () => ({
      region: tx("region"),
      pit: tx("pit"),
      offTrack: tx("offTrack"),
      trace: tx("trace", { seconds: REPLAY_TRACE_S }),
      throttle: ti("throttle"),
      brake: ti("brake"),
      steering: ti("steering"),
    }),
    [tx, ti]
  );
  const speed = Math.round(speedIn(view.speedKmh, units.speed));
  const n = view.traceCount;
  const steerPct = Math.abs(view.steer) * 50;

  return (
    <section
      aria-label={L.region}
      className={`lc-ui-zoom pointer-events-none absolute start-3 flex flex-col rounded-lc-tile text-lc-chalk ${HUD_GLASS} ${
        phone ? "top-2 w-40 gap-1 p-2" : "top-16 w-56 gap-1.5 p-2.5 sm:top-20 short:top-2 short:w-44 short:gap-1 short:p-2"
      }`}
    >
      <div className="flex items-center gap-1.5">
        <span aria-hidden className="h-3.5 w-1 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="lc-mono text-[13px] font-semibold tracking-[0.06em]">{label}</span>
        {view.pit ? <span className={TAG}>{L.pit}</span> : view.offTrack ? <span className={TAG}>{L.offTrack}</span> : null}
        {view.position !== null && view.of > 1 ? (
          <span className="lc-data ms-auto text-[13px] font-semibold">{tx("position", { position: view.position, of: view.of })}</span>
        ) : null}
      </div>

      <div className="flex items-end gap-3">
        <span className="inline-flex items-baseline gap-1">
          <span className={`lc-disp leading-none tabular-nums ${phone ? "text-[22px]" : "text-[30px] short:text-[22px]"}`}>{speed}</span>
          <span className={HUD_LBL}>{SPEED_LABEL[units.speed]}</span>
        </span>
        {view.gear !== null ? (
          <span className={`lc-disp ms-auto leading-none ${phone ? "text-[22px]" : "text-[30px] short:text-[22px]"}`}>{gearLabel(view.gear)}</span>
        ) : null}
      </div>

      <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1">
        <span className={HUD_LBL}>{L.throttle}</span>
        <span className="h-1.5 overflow-hidden rounded-full bg-white/10">
          <span className="block h-full rounded-full" style={{ width: `${(view.throttle * 100).toFixed(1)}%`, backgroundColor: HUD_THROTTLE }} />
        </span>
        <span className={HUD_LBL}>{L.brake}</span>
        <span className="h-1.5 overflow-hidden rounded-full bg-white/10">
          <span className="block h-full rounded-full" style={{ width: `${(view.brake * 100).toFixed(1)}%`, backgroundColor: HUD_BRAKE }} />
        </span>
        <span className={HUD_LBL}>{L.steering}</span>
        <span className="relative h-1.5 overflow-hidden rounded-full bg-white/10">
          <span aria-hidden className="absolute inset-y-0 left-1/2 w-px bg-white/25" />
          <span
            className="absolute inset-y-0 rounded-full"
            style={{
              backgroundColor: HUD_INFO,
              width: `${steerPct.toFixed(1)}%`,
              left: view.steer < 0 ? `${(50 - steerPct).toFixed(1)}%` : "50%",
            }}
          />
        </span>
      </div>

      {n > 1 ? (
        <svg role="img" aria-label={L.trace} viewBox={`0 0 ${TRACE_W} ${TRACE_H}`} preserveAspectRatio="none" className={`w-full ${phone ? "h-8" : "h-11 short:h-8"}`}>
          <rect x={0} y={0} width={TRACE_W} height={TRACE_H} fill="rgba(255,255,255,0.04)" />
          <line x1={0} x2={TRACE_W} y1={PEDAL_H + 1} y2={PEDAL_H + 1} stroke="rgba(255,255,255,0.10)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <line x1={0} x2={TRACE_W} y1={STEER_MID} y2={STEER_MID} stroke="rgba(255,255,255,0.10)" strokeWidth={1} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
          <path d={tracePath(view.trace, n, 1, yPedal)} fill="none" stroke={HUD_THROTTLE} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <path d={tracePath(view.trace, n, 2, yPedal)} fill="none" stroke={HUD_BRAKE} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <path d={tracePath(view.trace, n, 3, ySteer)} fill="none" stroke={HUD_INFO} strokeWidth={1.25} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
      ) : null}
    </section>
  );
};
