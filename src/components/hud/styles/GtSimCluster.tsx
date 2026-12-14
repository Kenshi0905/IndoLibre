"use client";

import React, { useMemo } from "react";
import type { CarTelemetry } from "@/types/f1";
import { useUnits } from "@/lib/settings/ui-prefs";
import { aidsActive, atShiftPoint, formatSpeed, speedUnit } from "../hud-format";
import { aeroReadout, carHasDrs } from "../aero-label";
import { ersButtons } from "../ers-buttons";
import { fuelEstimate, raceLapsToGo } from "../gt-sim-data";
import { revLights, useFuelPerLap } from "./third-party-parts";
import { gearLabel } from "./hud-style-parts";
import { DEEP, LBL, LBL_TYPE, NONE, PLATE, Rule, TAG, VAL, type GtSimWords } from "./GtSimParts";

/**
 * The ACC-Like layout's instrument cluster (bottom right), laid out as a GT3 sim's race screen: shift lights across
 * the top, the gear in the middle of an rpm arc with its redline marked, the speed under it with the flaps' or the
 * motor's badge, the pedals beside it; fuel on board, laps of fuel and use per lap, then the electronics (TC and ABS
 * lit while they cut, brake bias, engine map or hybrid mode, force-feedback strength); a battery bar on a hybrid.
 */

export const CLUSTER_W = 432;
const LEDS = 10;
const LED_INDEX = Array.from({ length: LEDS }, (_, i) => i);

/* The dial: a 240° arc round the gear, in a 200 × 160 box */
const CX = 100;
const CY = 90;
const R = 74;
const SWEEP = 240;
const A0 = -SWEEP / 2;
const polar = (deg: number, r: number): [number, number] => {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.sin(a), CY - r * Math.cos(a)];
};
const arcPath = (from: number, to: number, r: number) => {
  const [x0, y0] = polar(from, r);
  const [x1, y1] = polar(to, r);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};
const ARC = arcPath(A0, A0 + SWEEP, R);

/** One lit shift light's colour and glow, kept per colour so a frame makes no new style */
const ledStyles = new Map<string, React.CSSProperties>();
function ledStyle(color: string): React.CSSProperties {
  let st = ledStyles.get(color);
  if (!st) {
    st = { backgroundColor: color, boxShadow: `0 0 8px color-mix(in srgb, ${color} 70%, transparent)` };
    ledStyles.set(color, st);
  }
  return st;
}

/** The dial's scale: a tick each thousand rpm to just past the shift point, and the redline band, drawn once per car */
const DialScale = React.memo<{ maxRpm: number; redFrom: number }>(({ maxRpm, redFrom }) => {
  const ticks: React.ReactElement[] = [];
  for (let rpm = 0; rpm <= maxRpm; rpm += 1000) {
    const deg = A0 + (rpm / maxRpm) * SWEEP;
    const [x0, y0] = polar(deg, R - 9);
    const [x1, y1] = polar(deg, R - (rpm % 2000 === 0 ? 17 : 13));
    const red = rpm >= redFrom;
    ticks.push(
      <line key={rpm} x1={x0} y1={y0} x2={x1} y2={y1} stroke={red ? "var(--color-lc-loss)" : "var(--color-lc-fog)"} strokeOpacity={red ? 1 : 0.55} strokeWidth={rpm % 2000 === 0 ? 2 : 1.2} />,
    );
  }
  const redDeg = A0 + (redFrom / maxRpm) * SWEEP;
  return (
    <g>
      <path d={ARC} fill="none" stroke="var(--color-lc-titanium)" strokeWidth={7} />
      <path d={arcPath(redDeg, A0 + SWEEP, R + 7)} fill="none" stroke="var(--color-lc-loss)" strokeWidth={3} />
      {ticks}
    </g>
  );
});
DialScale.displayName = "GtSimDialScale";

/** One pedal's bar: what the driver asks, filled from the bottom; lit in the caution colour while an aid cuts it */
const Pedal: React.FC<{ value: number; color: string; label: string; cutting?: boolean }> = ({ value, color, label, cutting }) => (
  <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} className="relative block h-full w-[7px] bg-lc-titanium">
    <i
      className="absolute inset-0 origin-bottom"
      style={{ backgroundColor: cutting ? "var(--color-lc-caution)" : color, transform: `scaleY(${Math.max(0, Math.min(1, value)).toFixed(3)})` }}
    />
  </span>
);

/** One of the electronics: its label (lit while it cuts) and its setting, or Off */
const Aid: React.FC<{ label: string; value: string | null; active?: boolean; off: string }> = ({ label, value, active, off }) => (
  <span className={`flex min-w-0 flex-col gap-[5px] px-2 py-1.5 ${active ? "bg-lc-caution text-lc-void" : ""}`}>
    <span className={active ? `${LBL_TYPE} text-lc-void` : LBL}>{label}</span>
    {value === null ? (
      <span className={`lc-mono text-[13px] leading-[17px] font-bold uppercase ${active ? "" : "text-lc-slate"}`}>{off}</span>
    ) : (
      <span className={`${VAL} truncate text-[17px]`}>{value}</span>
    )}
  </span>
);

export const Cluster: React.FC<{ t: CarTelemetry; revRange: [number, number]; ffbGain: number | null | undefined; w: GtSimWords }> = ({ t, revRange, ffbGain, w }) => {
  const units = useUnits();
  const perLap = useFuelPerLap();
  const revFull = revRange[1];
  // The dial reads to the next thousand past the shift point; the red band from just short of it
  const maxRpm = Math.ceil((revFull * 1.04) / 1000) * 1000;
  const redFrom = Math.round((revFull * 0.97) / 100) * 100;
  const scale = useMemo(() => <DialScale maxRpm={maxRpm} redFrom={redFrom} />, [maxRpm, redFrom]);
  const lights = revLights(t.rpm, revRange, LEDS);
  const shift = atShiftPoint(t.rpm, revFull);
  const frac = Math.max(0, Math.min(1, t.rpm / maxRpm));
  const arcColor = shift ? "var(--color-lc-cyan)" : t.rpm >= revRange[0] ? "var(--color-lc-caution)" : "var(--color-lc-chalk)";
  const tuner = t.liveTuner;
  const aids = aidsActive(t);
  const fuel = fuelEstimate(t.fuelKg, perLap, raceLapsToGo(t.race, t.trackProgress));
  const hybrid = t.f12026?.hasErs ?? tuner?.hasErs ?? false;
  const mode = tuner?.driveModes?.length ? tuner.driveModes[tuner.driveMode ?? 0] : tuner?.hasErs ? tuner.ersMode : null;
  const aero = aeroReadout(t);
  const showAero = carHasDrs(t) && (aero.open || aero.armed || aero.queued);
  const ers = ersButtons(t);
  const push = ers.overtake === "on" || ers.overtake === "auto" ? "on" : ers.boostOn ? "on" : ers.overtake === "available" ? "ready" : null;
  const limiter = Boolean(t.pit?.limiterOn);
  const soc = Math.max(0, Math.min(1, t.ersBatteryPercent / 100));
  const clutch = Math.max(0, Math.min(1, 1 - t.clutch));
  return (
    <div role="group" aria-label={w.instruments} data-hud-avoid className={`w-[432px] text-lc-chalk ${PLATE}`}>
      {/* Shift lights: they fill from the left, every one in the shift colour at the shift point */}
      <div aria-hidden className={`flex gap-[5px] px-3 py-2 ${DEEP}`}>
        {LED_INDEX.map((i) => (
          <i key={i} className={`block h-[9px] flex-1 ${lights.on(i) ? "" : "bg-lc-titanium"}`} style={lights.on(i) ? ledStyle(lights.color(i)) : undefined} />
        ))}
      </div>
      <div className="grid grid-cols-[38px_200px_1fr]">
        {/* Pedals: throttle, brake, clutch */}
        <div className="flex items-stretch justify-center gap-[4px] py-4 pl-3">
          <Pedal value={t.throttle} color="var(--lc-sem-throttle)" label={w.throttle} cutting={aids.tc} />
          <Pedal value={t.brake} color="var(--lc-sem-brake)" label={w.brake} cutting={aids.abs} />
          <Pedal value={clutch} color="var(--color-lc-azure)" label={w.clutch} />
        </div>
        {/* The dial: rpm round the gear, the speed under it */}
        <div className="relative h-[156px]">
          <svg aria-hidden viewBox="0 0 200 160" className="absolute inset-0 h-full w-full">
            {scale}
            <path d={ARC} fill="none" stroke={arcColor} strokeWidth={7} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - frac} />
          </svg>
          <div className="absolute inset-x-0 top-[34px] flex flex-col items-center">
            <b
              role="img"
              aria-label={w.gear(gearLabel(t.gear))}
              className={`lc-disp text-[70px] leading-[0.9] ${shift ? "text-lc-cyan" : "text-lc-volt"}`}
            >
              {gearLabel(t.gear)}
            </b>
            <span className="mt-1 flex items-baseline gap-1">
              <b className={`${VAL} text-[24px]`}>{formatSpeed(t.speedKmh, units)}</b>
              <span className={LBL}>{speedUnit(units)}</span>
            </span>
          </div>
          <div className="absolute inset-x-0 bottom-1.5 flex justify-center gap-1.5">
            {limiter ? <span className={`${TAG} bg-lc-info text-lc-void`}>{w.limiter}</span> : null}
            {showAero ? <span className={`${TAG} ${aero.open ? "bg-lc-info text-lc-void" : "text-lc-info inset-ring inset-ring-lc-info"}`}>{aero.label}</span> : null}
            {push ? (
              <span className={`${TAG} ${push === "on" ? "bg-lc-info text-lc-void" : "text-lc-info inset-ring inset-ring-lc-info"}`}>
                {ers.overtake !== null || t.ersBoostActive === undefined ? w.overtake : w.boost}
              </span>
            ) : null}
          </div>
        </div>
        {/* Fuel, then the electronics */}
        <div className="relative flex flex-col">
          <Rule className="top-3! bottom-3!" />
          <div className="flex flex-col gap-[6px] px-3 pt-2.5 pb-2">
            <span className={LBL}>{w.fuel}</span>
            <span className="flex items-baseline gap-1">
              <b className={`${VAL} text-[24px] ${fuel.short ? "text-lc-loss" : ""}`}>{t.fuelKg.toFixed(1)}</b>
              <span className={LBL}>{w.kg}</span>
              <b className={`${VAL} ml-auto text-[15px] ${fuel.lapsLeft === null ? "text-lc-slate" : fuel.short ? "text-lc-loss" : ""}`}>
                {fuel.lapsLeft === null ? NONE : fuel.lapsLeft.toFixed(1)}
              </b>
              <span className={LBL}>{w.laps}</span>
            </span>
            <span className="flex items-baseline gap-1">
              <b className={`${VAL} text-[13px] ${perLap === null ? "text-lc-slate" : "text-lc-fog"}`}>{perLap === null ? NONE : perLap.toFixed(2)}</b>
              <span className={LBL}>{w.perLap}</span>
              {fuel.marginLaps !== null ? (
                <>
                  <b className={`${VAL} ml-auto text-[13px] ${fuel.marginLaps < 0 ? "text-lc-loss" : "text-lc-gain"}`}>
                    {fuel.marginLaps < 0 ? "−" : "+"}
                    {Math.abs(fuel.marginLaps).toFixed(1)}
                  </b>
                  <span className={LBL}>{w.toFlag}</span>
                </>
              ) : null}
            </span>
          </div>
          <div className="grid grid-cols-3 border-t border-white/7 px-1 py-1">
            <Aid label={w.tc} value={!tuner ? NONE : tuner.tcLevel > 0 ? String(tuner.tcLevel) : null} active={aids.tc} off={w.off} />
            <Aid label={w.abs} value={!tuner ? NONE : tuner.absLevel > 0 ? String(tuner.absLevel) : null} active={aids.abs} off={w.off} />
            <Aid label={w.bias} value={tuner ? tuner.brakeBiasPct.toFixed(1) : NONE} off={w.off} />
            <Aid label={w.map} value={tuner ? String(tuner.engineMap) : NONE} off={w.off} />
            {mode ? <Aid label={w.mode} value={mode} off={w.off} /> : null}
            {ffbGain !== null && ffbGain !== undefined ? <Aid label={w.ffb} value={`${Math.round(ffbGain * 100)}%`} off={w.off} /> : null}
          </div>
        </div>
      </div>
      {/* A hybrid's battery */}
      {hybrid ? (
        <div className={`flex h-[26px] items-center gap-3 border-t border-white/7 px-3 ${DEEP}`}>
          <span className={LBL}>{w.battery}</span>
          <span aria-hidden className="relative h-[7px] flex-1 overflow-hidden bg-lc-titanium">
            <i
              className={`absolute inset-0 origin-left ${soc < 0.1 ? "bg-lc-loss" : soc < 0.2 ? "bg-lc-caution" : "bg-lc-info"}`}
              style={{ transform: `scaleX(${soc.toFixed(3)})` }}
            />
          </span>
          <b className={`${VAL} w-[42px] text-right text-[13px]`}>{Math.round(t.ersBatteryPercent)}%</b>
        </div>
      ) : null}
    </div>
  );
};
