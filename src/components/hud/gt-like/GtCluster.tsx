"use client";

/**
 * GT-Like, bottom centre: the cluster. One slanted plate: the brake bar at its left end, the fuel's E–F arc, the speed
 * and the gear (volt, the shift colour at the shift point) with the corner's suggested gear beside it, the engine's
 * revs, a turbo's boost (×100 kPa, on a car with a turbo) or a hybrid's battery, and the throttle bar at its right end.
 * The revs are a bar of segments over the speed (Digital) or a round dial rising over the plate (Analog), whose top mark
 * is the redline rounded up; Auto gives road cars and classics the dial.
 */
import React, { useEffect, useMemo, useState } from "react";
import type { CarTelemetry } from "@/types/f1";
import { Icon } from "@/components/ui/icons/Icon";
import { useUnits } from "@/lib/settings/ui-prefs";
import type { RevCounterSetting } from "@/lib/settings/gt-like-hud";
import { HUD_BRAKE, HUD_CAUTION, HUD_INFO, HUD_LOSS, HUD_RED, HUD_SHIFT, HUD_THROTTLE, atShiftPoint, formatSpeed, speedUnit } from "../hud-format";
import { fuelLapsLeft } from "../third-party-data";
import { revLights, useFuelPerLap, useStartFuel } from "../styles/third-party-parts";
import { arcPath, carClassCode, polar, useGearHint } from "../styles/game-style-parts";
import { gearLabel } from "../styles/hud-style-parts";
import { LBL, LBL_TYPE, PLATE } from "../styles/BladeParts";
import { pedalLayers } from "../PedalBars";
import { analogMarkLabel, analogScale, revCounterKind } from "./rev-counter";
import type { GtWords } from "./words";

/** The cluster's own size (px at 100 %), for the corners' fit beside it */
export const CLUSTER_W = 690;
export const CLUSTER_H = 132;
/** How far the analog dial rises over the plate */
export const DIAL_RISE = 46;

const MONO = "lc-mono leading-none font-semibold whitespace-nowrap";
const REV_SEGMENTS = 22;
const SEG_INDEX = Array.from({ length: REV_SEGMENTS }, (_, i) => i);

/** Whether the car has shown a turbo's boost this run (an engine without one reads zero throughout) */
function useHasTurbo(t: CarTelemetry): boolean {
  const run = `${t.runId ?? 0}:${t.f12026?.carId ?? ""}`;
  const [seen, setSeen] = useState({ run, turbo: false });
  const spooled = Math.abs(t.turboBoostBar) > 0.05;
  useEffect(() => {
    if (seen.run !== run) setSeen({ run, turbo: spooled });
    else if (spooled && !seen.turbo) setSeen({ run, turbo: true });
  }, [run, spooled, seen]);
  return seen.run === run && seen.turbo;
}

/* ------------------------------------------------------------------------------------------------------------------ */

/** One pedal bar: what reaches the car filled from the bottom, what the electronics cut on top in the caution colour */
const PedalBar: React.FC<{ demand: number; output: number; color: string; working: boolean; label: string; tag: string }> = ({
  demand,
  output,
  color,
  working,
  label,
  tag,
}) => {
  const cut = Math.max(0, demand - output);
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(output * 100)} className="flex h-full w-[22px] flex-col items-center gap-1.5 py-3">
      <div className="relative w-2 flex-1 overflow-hidden bg-white/8">
        <i className="absolute inset-x-0 bottom-0 h-full origin-bottom" style={{ backgroundColor: color, transform: `scaleY(${output.toFixed(3)})` }} />
        {cut > 0.005 ? (
          <i
            className="absolute inset-x-0 h-full origin-bottom"
            style={{ backgroundColor: HUD_CAUTION, bottom: `${(output * 100).toFixed(1)}%`, transform: `scaleY(${cut.toFixed(3)})` }}
          />
        ) : null}
      </div>
      <span className={`${LBL_TYPE} ${working ? "text-lc-caution" : "text-lc-slate"}`}>{tag}</span>
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */

const FUEL_R = 46;
const FUEL_FROM = -62;
const FUEL_TO = 62;
const FUEL_TRACK = arcPath(70, 64, FUEL_R, FUEL_FROM, FUEL_TO);
const FUEL_TICKS = [0, 0.25, 0.5, 0.75, 1].map((f) => {
  const a = FUEL_FROM + (FUEL_TO - FUEL_FROM) * f;
  const [x0, y0] = polar(70, 64, FUEL_R - 6, a);
  const [x1, y1] = polar(70, 64, FUEL_R + 2, a);
  return { x0, y0, x1, y1, f };
});
const [EX, EY] = polar(70, 64, FUEL_R + 12, FUEL_FROM);
const [FX, FY] = polar(70, 64, FUEL_R + 12, FUEL_TO);

/** The fuel: an E–F arc against what the car started the run with, and the laps it is good for */
const FuelArc: React.FC<{ t: CarTelemetry; w: GtWords }> = ({ t, w }) => {
  const start = useStartFuel();
  const perLap = useFuelPerLap();
  const frac = start > 0 ? Math.min(1, Math.max(0, t.fuelKg / start)) : 0;
  const laps = fuelLapsLeft(t.fuelKg, perLap);
  const low = frac < 0.12 || (laps !== null && laps < 1.5);
  const at = FUEL_FROM + (FUEL_TO - FUEL_FROM) * frac;
  const [nx, ny] = polar(70, 64, FUEL_R - 2, at);
  return (
    <div role="group" aria-label={w.fuel} className="relative flex h-full w-[150px] flex-col items-center">
      <svg viewBox="0 0 140 74" className="mt-2 h-[74px] w-[140px]" aria-hidden>
        <path d={FUEL_TRACK} fill="none" stroke="var(--color-lc-chalk)" strokeOpacity={0.14} strokeWidth={6} />
        {frac > 0.005 ? <path d={arcPath(70, 64, FUEL_R, FUEL_FROM, at)} fill="none" stroke={low ? HUD_LOSS : "var(--color-lc-chalk)"} strokeWidth={6} /> : null}
        {FUEL_TICKS.map((k) => (
          <line key={k.f} x1={k.x0} y1={k.y0} x2={k.x1} y2={k.y1} stroke="var(--color-lc-void)" strokeWidth={k.f === 0.5 ? 2 : 1.5} />
        ))}
        <line x1={70} y1={64} x2={nx} y2={ny} stroke={low ? HUD_LOSS : "var(--color-lc-volt)"} strokeWidth={2.4} />
        <circle cx={70} cy={64} r={3.5} fill="var(--color-lc-titanium)" />
        <text x={EX} y={EY + 4} textAnchor="middle" className="lc-mono" fontSize={11} fontWeight={700} fill={low ? HUD_LOSS : "var(--color-lc-slate)"}>
          {w.fuelE}
        </text>
        <text x={FX} y={FY + 4} textAnchor="middle" className="lc-mono" fontSize={11} fontWeight={700} fill="var(--color-lc-slate)">
          {w.fuelF}
        </text>
      </svg>
      <span className="-mt-1 flex items-center gap-1.5">
        <Icon name="fuel" size="xs" className={`size-3.5 ${low ? "text-lc-loss" : "text-lc-slate"}`} />
        <b className={`${MONO} text-[13px] ${low ? "text-lc-loss" : ""}`}>{laps === null ? `${t.fuelKg.toFixed(1)} kg` : w.fuelLaps(laps.toFixed(1))}</b>
      </span>
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */

/** The right of the cluster: the engine's revs as a number, then a turbo's boost or a hybrid's battery */
const PowerCell: React.FC<{ t: CarTelemetry; revFull: number; w: GtWords }> = ({ t, revFull, w }) => {
  const hasTurbo = useHasTurbo(t);
  // As every layout reads it: a car without the channel has a hybrid's store (the LC26's own physics)
  const hasErs = t.f12026?.hasErs !== false;
  const frac = Math.min(1, Math.max(0, t.rpm / Math.max(1, revFull)));
  const rpmColor = atShiftPoint(t.rpm, revFull) ? HUD_SHIFT : frac >= 0.94 ? HUD_RED : undefined;
  // Boost from −1 (full vacuum) to +2.5 bar: the bar's zero sits at its first quarter-ish
  const boost = t.turboBoostBar;
  const boostFrac = Math.min(1, Math.max(0, (boost + 1) / 3.5));
  const zeroAt = 1 / 3.5;
  const soc = Math.min(1, Math.max(0, t.ersBatteryPercent / 100));
  return (
    <div className="flex h-full w-[150px] flex-col justify-center gap-2.5 pr-2 pl-4">
      <span className="flex items-baseline gap-1.5">
        <b className={`${MONO} text-[22px]`} style={rpmColor ? { color: rpmColor } : undefined}>
          {Math.round(t.rpm)}
        </b>
        <span className={LBL}>{w.rpm}</span>
      </span>
      {hasErs ? (
        <span className="flex flex-col gap-1.5" title={w.battery}>
          <span className="flex items-baseline justify-between">
            <span className={LBL}>{w.battery}</span>
            <b className={`${MONO} text-[13px]`}>{Math.round(t.ersBatteryPercent)}%</b>
          </span>
          <span aria-hidden className="relative block h-[5px] bg-lc-titanium">
            <i className="absolute inset-0 origin-left" style={{ backgroundColor: soc < 0.12 ? HUD_LOSS : HUD_INFO, transform: `scaleX(${soc.toFixed(3)})` }} />
          </span>
        </span>
      ) : hasTurbo ? (
        <span className="flex flex-col gap-1.5" title={w.boost}>
          <span className="flex items-baseline justify-between gap-1">
            <span className={LBL}>{w.boost}</span>
            <b className={`${MONO} text-[13px]`}>
              {boost >= 0 ? "+" : "−"}
              {Math.abs(boost).toFixed(2)}
              <span className="ml-1 text-[10px] text-lc-slate">{w.boostUnit}</span>
            </b>
          </span>
          <span aria-hidden className="relative block h-[5px] bg-lc-titanium">
            {boostFrac >= zeroAt ? (
              <i className="absolute inset-y-0 origin-left bg-lc-info" style={{ left: `${zeroAt * 100}%`, width: `${(boostFrac - zeroAt) * 100}%` }} />
            ) : (
              <i className="absolute inset-y-0 bg-lc-fog/60" style={{ left: `${boostFrac * 100}%`, width: `${(zeroAt - boostFrac) * 100}%` }} />
            )}
            <i className="absolute -top-[3px] h-[11px] w-px bg-lc-chalk" style={{ left: `${zeroAt * 100}%` }} />
          </span>
        </span>
      ) : null}
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */

/** The gear: a volt tile, the shift colour at the shift point, with the corner's suggested gear beside it */
const GearTile: React.FC<{ t: CarTelemetry; shift: boolean; hint: number | null; size: "lg" | "md"; w: GtWords }> = ({ t, shift, hint, size, w }) => (
  <span className="flex items-center gap-1.5">
    <span
      role="img"
      aria-label={w.gear(gearLabel(t.gear))}
      className={`grid ${size === "lg" ? "size-[76px]" : "size-[60px]"} place-items-center text-lc-void [clip-path:polygon(10px_0,100%_0,calc(100%-10px)_100%,0_100%)] ${
        shift ? "bg-lc-cyan" : "bg-lc-volt"
      }`}
    >
      <b className={`lc-disp leading-none ${size === "lg" ? "text-[62px]" : "text-[48px]"}`}>{gearLabel(t.gear)}</b>
    </span>
    {/* The suggested gear's slot keeps its room, so nothing moves when it shows */}
    <span
      role={hint !== null ? "img" : undefined}
      aria-label={hint !== null ? w.suggestedGear(gearLabel(hint)) : undefined}
      aria-hidden={hint === null ? true : undefined}
      className={`flex h-11 w-8 flex-col items-center justify-center gap-0.5 ${hint !== null ? "bg-lc-loss text-lc-void" : "bg-white/5 text-lc-dim"}`}
    >
      <Icon name="shiftDown" size="xs" className="size-3" />
      <b className="lc-disp text-[18px] leading-none">{hint !== null ? gearLabel(hint) : ""}</b>
    </span>
  </span>
);

/** Digital: the rev segments across the top, the speed and the gear under them */
const DigitalCore: React.FC<{ t: CarTelemetry; revRange: [number, number]; shift: boolean; hint: number | null; w: GtWords }> = ({
  t,
  revRange,
  shift,
  hint,
  w,
}) => {
  const units = useUnits();
  const lights = revLights(t.rpm, revRange, REV_SEGMENTS);
  return (
    <div className="flex h-full w-[300px] flex-col items-center justify-center gap-2.5 px-2">
      <div aria-hidden className="flex w-full gap-[3px]">
        {SEG_INDEX.map((i) => {
          const on = lights.on(i);
          return <i key={i} className={`block h-[10px] flex-1 -skew-x-12 ${on ? "" : "bg-white/10"}`} style={on ? { backgroundColor: lights.color(i) } : undefined} />;
        })}
      </div>
      <div className="flex w-full items-center justify-between">
        <span className="flex flex-col items-end">
          <b className={`${MONO} text-[56px] tracking-[-0.03em]`}>{formatSpeed(t.speedKmh, units)}</b>
          <span className={`${LBL} mt-1`}>{speedUnit(units)}</span>
        </span>
        <GearTile t={t} shift={shift} hint={hint} size="lg" w={w} />
      </div>
    </div>
  );
};

/** The analog dial: 270° from 0 to the top mark, the redline band, the needle; the speed in its lower half */
const DIAL = 200;
const DC = DIAL / 2;
const DIAL_FROM = -135;
const DIAL_TO = 135;
const dialAngle = (f: number) => DIAL_FROM + (DIAL_TO - DIAL_FROM) * Math.min(1, Math.max(0, f));

/** The dial's face for a top mark and step: drawn once per car, not per frame */
const DialFace: React.FC<{ top: number; step: number; redline: number }> = React.memo(({ top, step, redline }) => {
  const ticks: React.ReactNode[] = [];
  const minor = step / 2;
  for (let v = 0, i = 0; v <= top + 1e-6; v += minor, i++) {
    const major = i % 2 === 0;
    const a = dialAngle(v / top);
    const red = v >= redline - 1e-3;
    const [x0, y0] = polar(DC, DC, major ? 74 : 79, a);
    const [x1, y1] = polar(DC, DC, 86, a);
    ticks.push(<line key={`t${i}`} x1={x0} y1={y0} x2={x1} y2={y1} stroke={red ? HUD_RED : "var(--color-lc-chalk)"} strokeOpacity={major ? 0.9 : 0.35} strokeWidth={major ? 2.2 : 1.2} />);
    if (major) {
      const [tx, ty] = polar(DC, DC, 61, a);
      ticks.push(
        <text key={`n${i}`} x={tx} y={ty + 4} textAnchor="middle" className="lc-mono" fontSize={12} fontWeight={700} fill={red ? HUD_RED : "var(--color-lc-fog)"}>
          {analogMarkLabel(v)}
        </text>,
      );
    }
  }
  return (
    <g>
      <circle cx={DC} cy={DC} r={96} fill="var(--color-lc-void)" fillOpacity={0.92} />
      <circle cx={DC} cy={DC} r={96} fill="none" stroke="var(--color-lc-chalk)" strokeOpacity={0.14} strokeWidth={1} />
      <path d={arcPath(DC, DC, 89, dialAngle(redline / top), DIAL_TO)} fill="none" stroke={HUD_RED} strokeWidth={5} />
      {ticks}
    </g>
  );
});
DialFace.displayName = "DialFace";

const AnalogCore: React.FC<{ t: CarTelemetry; revFull: number; shift: boolean; hint: number | null; w: GtWords }> = ({ t, revFull, shift, hint, w }) => {
  const units = useUnits();
  const scale = useMemo(() => analogScale(revFull), [revFull]);
  const a = dialAngle(t.rpm / scale.top);
  const [nx, ny] = polar(DC, DC, 84, a);
  const [bx, by] = polar(DC, DC, -14, a);
  const needle = shift ? HUD_SHIFT : t.rpm >= revFull ? HUD_RED : "var(--color-lc-volt)";
  return (
    <div className="relative flex h-full w-[300px] items-end justify-center gap-2">
      <svg
        viewBox={`0 0 ${DIAL} ${DIAL}`}
        role="img"
        aria-label={w.tachometer}
        className="relative z-[1] -mb-1 shrink-0"
        style={{ width: 178, height: 178, marginTop: -DIAL_RISE }}
      >
        <DialFace top={scale.top} step={scale.step} redline={revFull} />
        <text x={DC} y={DC - 26} textAnchor="middle" className="lc-mono" fontSize={9} fontWeight={700} letterSpacing="0.12em" fill="var(--color-lc-slate)">
          {w.rpmUnit}
        </text>
        <text x={DC} y={DC + 44} textAnchor="middle" className="lc-mono" fontSize={30} fontWeight={600} fill="var(--color-lc-chalk)">
          {formatSpeed(t.speedKmh, units)}
        </text>
        <text x={DC} y={DC + 60} textAnchor="middle" className="lc-mono" fontSize={9} fontWeight={700} letterSpacing="0.12em" fill="var(--color-lc-slate)">
          {speedUnit(units).toUpperCase()}
        </text>
        <line x1={bx} y1={by} x2={nx} y2={ny} stroke={needle} strokeWidth={3} strokeLinecap="square" />
        <circle cx={DC} cy={DC} r={7} fill="var(--color-lc-titanium)" stroke={needle} strokeWidth={2} />
        {shift ? <circle cx={DC} cy={DC} r={95} fill="none" stroke={HUD_SHIFT} strokeWidth={3} /> : null}
      </svg>
      <span className="mb-4">
        <GearTile t={t} shift={shift} hint={hint} size="md" w={w} />
      </span>
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */

export const GtCluster: React.FC<{
  t: CarTelemetry;
  revRange: [number, number];
  revCounter: RevCounterSetting;
  pedals: boolean;
  w: GtWords;
}> = ({ t, revRange, revCounter, pedals, w }) => {
  const revFull = revRange[1];
  const shift = atShiftPoint(t.rpm, revFull);
  const hint = useGearHint(t, revFull);
  const kind = revCounterKind(revCounter, carClassCode(t));
  const p = pedalLayers(t);
  return (
    <div role="group" aria-label={w.tachometer} data-hud-avoid className="relative text-lc-chalk" style={{ width: CLUSTER_W, height: CLUSTER_H }}>
      <div
        className={`absolute inset-0 flex items-stretch justify-between px-[18px] [clip-path:polygon(18px_0,calc(100%-18px)_0,100%_100%,0_100%)] ${PLATE}`}
      >
        {pedals ? <PedalBar demand={p.brake} output={p.brakeOut} color={HUD_BRAKE} working={p.absActive} label={w.brake} tag={w.brakeTag} /> : <span className="w-[22px]" />}
        <FuelArc t={t} w={w} />
        <i aria-hidden className="my-4 w-px -skew-x-12 bg-white/12" />
        {kind === "analog" ? null : <DigitalCore t={t} revRange={revRange} shift={shift} hint={hint} w={w} />}
        {kind === "analog" ? <span className="w-[300px]" /> : null}
        <i aria-hidden className="my-4 w-px -skew-x-12 bg-white/12" />
        <PowerCell t={t} revFull={revFull} w={w} />
        {pedals ? <PedalBar demand={p.throttle} output={p.throttleOut} color={HUD_THROTTLE} working={p.tcActive} label={w.throttle} tag={w.throttleTag} /> : <span className="w-[22px]" />}
      </div>
      {/* The analog dial rises over the plate, outside its clip */}
      {kind === "analog" ? (
        <div className="absolute inset-y-0 left-1/2 -translate-x-1/2">
          <AnalogCore t={t} revFull={revFull} shift={shift} hint={hint} w={w} />
        </div>
      ) : null}
    </div>
  );
};
