"use client";

/**
 * GT-Like, the car's state: the tyre card (each tyre's three bands across the tread, left to right as seen from
 * behind, coloured by temperature and filled to the tread left in each), the damage diagram (a top view lighting the
 * front and rear aero, each corner's suspension and the engine) and the row of aid and warning lamps (dim when off, lit
 * when on, the caution colour while working, the loss colour for a warning).
 */
import React from "react";
import type { CarTelemetry, PlayerDamageStatus, TireCompound } from "@/types/f1";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import type { WeatherHudState } from "@/components/hud/WeatherBadge";
import { useUnits } from "@/lib/settings/ui-prefs";
import { HUD_LOSS, aidsActive, formatPressurePsi, formatTemp, pressureUnit, tyreHeatColor } from "../hud-format";
import { LBL, LBL_TYPE, PLATE } from "../styles/BladeParts";
import type { GtWords } from "./words";

const MONO = "lc-mono leading-none font-semibold whitespace-nowrap";
const CORNERS = [0, 1, 2, 3] as const;
const BANDS = [0, 1, 2] as const;
/** The damage lists its suspension FR, FL, RR, RL; the tyres go FL, FR, RL, RR */
const SUSPENSION_OF = [1, 0, 3, 2] as const;

/* ------------------------------------------------------------------------------------------------------------------ */
/* Tyres                                                                                                               */
/* ------------------------------------------------------------------------------------------------------------------ */

const BAND_H = 46;

/** One tyre: three bands, each its temperature's colour, filled from the bottom to the tread it has left */
const Tyre: React.FC<{ t: CarTelemetry; i: number; window: readonly [number, number]; flat: boolean; pressure: boolean; w: GtWords }> = ({
  t,
  i,
  window,
  flat,
  pressure,
  w,
}) => {
  const units = useUnits();
  const temps = t.tireBandTempsC?.[i];
  const wear = t.tireBandWearPct?.[i];
  const worn = Math.round(t.tireWearPct[i]);
  const left = i % 2 === 0;
  const avg = temps ? (temps[0] + temps[1] + temps[2]) / 3 : t.tireTempsC[i];
  const text = (c: number) => formatTemp(c, units);
  const label = temps ? w.tyreBands(w.corners[i], text(temps[0]), text(temps[1]), text(temps[2]), worn) : `${w.corners[i]}: ${text(avg)}`;
  const reading = (
    <span className={`flex flex-col gap-1 ${left ? "items-end" : "items-start"}`}>
      <b className={`${MONO} text-[15px]`} style={flat || avg > window[1] || avg < window[0] - 25 ? { color: flat ? HUD_LOSS : tyreHeatColor(avg, window) } : undefined}>
        {flat ? <Icon name="puncture" size="xs" className="size-4" /> : text(avg)}
      </b>
      <span className={`${LBL_TYPE} ${worn >= 75 ? "text-lc-loss" : worn >= 55 ? "text-lc-caution" : "text-lc-slate"}`}>{100 - worn}%</span>
      {pressure && t.tirePressuresPsi ? <span className={`${MONO} text-[11px] text-lc-fog`}>{formatPressurePsi(t.tirePressuresPsi[i], units)}</span> : null}
    </span>
  );
  return (
    <div role="img" aria-label={label} className={`flex items-center gap-2.5 ${left ? "" : "flex-row-reverse"}`}>
      {reading}
      <span aria-hidden className={`flex gap-px p-[3px] ${flat ? "bg-lc-loss/40" : "bg-white/8"}`}>
        {BANDS.map((b) => {
          const c = flat ? HUD_LOSS : tyreHeatColor(temps ? temps[b] : t.tireTempsC[i], window);
          const left = Math.max(0, Math.min(1, 1 - (wear ? wear[b] : t.tireWearPct[i]) / 100));
          return (
            <i key={b} className="relative block w-[9px] bg-lc-void/80" style={{ height: BAND_H }}>
              <u className="absolute inset-x-0 bottom-0 h-full origin-bottom" style={{ backgroundColor: c, transform: `scaleY(${left.toFixed(3)})` }} />
            </i>
          );
        })}
      </span>
    </div>
  );
};

export const GtTyreCard: React.FC<{ t: CarTelemetry; compound: TireCompound; pressure: boolean; w: GtWords }> = ({ t, compound, pressure, w }) => {
  const units = useUnits();
  const window = t.tireOptimalTempC ?? ([85, 105] as const);
  const punctured = (t.race?.damage ?? t.practiceDamage)?.punctured;
  return (
    <section aria-label={w.tyres} className={`flex w-[236px] flex-col gap-2.5 px-3.5 pt-2.5 pb-3 text-lc-chalk ${PLATE}`}>
      <header className="flex items-center gap-2">
        <span className={LBL}>{w.tyres}</span>
        <span className="ml-auto flex items-center gap-1.5">
          <CompoundGlyph compound={compound} size={15} />
          <b className={`${MONO} text-[12px] font-bold uppercase`}>{w.compound[compound]}</b>
        </span>
        {pressure && t.tirePressuresPsi ? <span className={`${LBL_TYPE} text-lc-slate`}>{pressureUnit(units)}</span> : null}
      </header>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        {CORNERS.map((i) => (
          <Tyre key={i} t={t} i={i} window={window} flat={Boolean(punctured?.[SUSPENSION_OF[i]])} pressure={pressure} w={w} />
        ))}
      </div>
    </section>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Damage                                                                                                              */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Whether the car has any damage to show */
export function hasDamage(d: PlayerDamageStatus | undefined): d is PlayerDamageStatus {
  if (!d) return false;
  return d.overall > 0.01 || d.terminal || d.punctured.some(Boolean) || d.suspension.some((s) => s > 0.01);
}

const level = (v: number): string =>
  v >= 0.75 ? HUD_LOSS : v >= 0.4 ? "var(--color-lc-hot)" : v > 0.02 ? "var(--color-lc-caution)" : "var(--color-lc-chalk)";
const alpha = (v: number): number => (v > 0.02 ? 1 : 0.16);

/* The top view (100 × 170, nose up): our own drawing. The body, the wings, the wheels and the engine bay */
const BODY = "M 50 8 C 40 8 34 18 33 34 L 30 66 C 22 70 20 80 20 92 L 20 140 C 20 152 30 160 50 160 C 70 160 80 152 80 140 L 80 92 C 80 80 78 70 70 66 L 67 34 C 66 18 60 8 50 8 Z";
const COCKPIT = "M 42 74 L 58 74 L 61 100 L 39 100 Z";
const WHEELS = [
  { x: 6, y: 38 },
  { x: 82, y: 38 },
  { x: 6, y: 118 },
  { x: 82, y: 118 },
] as const;

export const GtDamage: React.FC<{ damage: PlayerDamageStatus; w: GtWords }> = ({ damage, w }) => {
  const parts: string[] = [];
  const say = (part: string, v: number) => {
    if (v > 0.02) parts.push(w.damageOf(part, Math.round(v * 100)));
  };
  say(w.damageParts.front, damage.front);
  say(w.damageParts.rear, damage.rear);
  CORNERS.forEach((i) => say(`${w.corners[i]} · ${w.damageParts.suspension}`, damage.suspension[SUSPENSION_OF[i]]));
  if (damage.terminal) parts.push(w.damageParts.engine);
  const engine = damage.terminal ? 1 : 0;
  const side = Math.max(damage.left, damage.right);
  return (
    <section aria-label={w.damage} className={`flex w-[104px] flex-col items-center gap-1.5 px-2 pt-2.5 pb-2 text-lc-chalk ${PLATE}`}>
      <span className={damage.terminal || damage.overall >= 0.4 ? `${LBL_TYPE} text-lc-loss` : LBL}>{w.damage}</span>
      <svg viewBox="0 0 100 170" role="img" aria-label={parts.length ? parts.join(", ") : w.damage} className="h-[118px] w-[70px]">
        {/* Body: its sides tinted by the side damage */}
        <path d={BODY} fill="var(--color-lc-chalk)" fillOpacity={0.06} stroke={level(side)} strokeOpacity={side > 0.02 ? 0.9 : 0.35} strokeWidth={2} />
        <path d={COCKPIT} fill="var(--color-lc-void)" stroke="var(--color-lc-chalk)" strokeOpacity={0.3} strokeWidth={1.2} />
        {/* Front and rear aero */}
        <rect x={14} y={2} width={72} height={9} fill={level(damage.front)} fillOpacity={alpha(damage.front)} />
        <rect x={16} y={156} width={68} height={10} fill={level(damage.rear)} fillOpacity={alpha(damage.rear)} />
        {/* The engine, behind the cockpit */}
        <rect x={38} y={108} width={24} height={30} fill={engine ? HUD_LOSS : "var(--color-lc-chalk)"} fillOpacity={engine ? 0.95 : 0.14} />
        {/* Each corner's suspension, with its wheel */}
        {CORNERS.map((i) => {
          const v = damage.suspension[SUSPENSION_OF[i]];
          const flat = damage.punctured[SUSPENSION_OF[i]];
          const { x, y } = WHEELS[i];
          return (
            <g key={i}>
              <rect x={x} y={y} width={12} height={26} fill={flat ? HUD_LOSS : level(v)} fillOpacity={flat ? 0.95 : alpha(v)} />
              <line x1={i % 2 === 0 ? x + 12 : x} y1={y + 13} x2={i % 2 === 0 ? 34 : 66} y2={y + 13} stroke={level(v)} strokeOpacity={v > 0.02 ? 1 : 0.25} strokeWidth={2.4} />
            </g>
          );
        })}
      </svg>
    </section>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Aids and warnings                                                                                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

type LampState = "off" | "on" | "working" | "warning";

const LAMP: Record<LampState, string> = {
  off: "bg-lc-void/80 text-lc-dim",
  on: "bg-lc-void/90 text-lc-chalk inset-ring inset-ring-white/18",
  working: "bg-lc-caution text-lc-void",
  warning: "bg-lc-loss text-lc-void",
};

/** The engine: our own glyph (a block with its intake on top and its mount at the side), the set has none */
const EngineGlyph: React.FC = () => (
  <svg viewBox="0 0 16 16" aria-hidden className="size-3.5" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="miter">
    <path d="M4 6h7l1.5 1.5H14V11h-1.5L11 12.5H5.5L4 11Z" />
    <path d="M4 8.75H2M2 7v3.5M6.5 6V4h3v2M5 4h5" />
  </svg>
);

const Lamp: React.FC<{ state: LampState; icon?: IconName; glyph?: React.ReactNode; label: string; stateWord: string }> = ({ state, icon, glyph, label, stateWord }) => (
  <span role="img" aria-label={stateWord} title={label} className={`grid h-6 w-7 place-items-center [clip-path:polygon(5px_0,100%_0,calc(100%-5px)_100%,0_100%)] ${LAMP[state]}`}>
    {glyph ?? (icon ? <Icon name={icon} size="xs" className="size-3.5" /> : null)}
  </span>
);

const DEVICE_ICON: Record<NonNullable<CarTelemetry["drivingInput"]>, IconName> = {
  keyboard: "keyboard",
  controller: "controller",
  wheel: "wheel",
  touch: "touch",
};

/** The lamps on the left of the cluster (the electronics) and on its right (warnings, lights, device, rain) */
export function useGtLamps(t: CarTelemetry, weather: WeatherHudState | null | undefined, w: GtWords) {
  const tuner = t.liveTuner;
  const aids = aidsActive(t);
  const damage = t.race?.damage ?? t.practiceDamage;
  const lamp = (key: string, state: LampState, label: string, icon?: IconName, glyph?: React.ReactNode) => (
    <Lamp key={key} state={state} icon={icon} glyph={glyph} label={label} stateWord={w.aid(label, state)} />
  );
  const device = t.drivingInput;
  // The steering of keys, a stick or the touch pads always runs through the steering assist; a wheel's never does
  const steerAssisted = device === "keyboard" || device === "controller" || device === "touch";
  const pit = t.pit;
  const left = [
    lamp("abs", !tuner || tuner.absLevel <= 0 ? "off" : aids.abs ? "working" : "on", w.abs, "abs"),
    lamp("tc", !tuner || tuner.tcLevel <= 0 ? "off" : aids.tc ? "working" : "on", w.tc, "tractionControl"),
    lamp("steer", steerAssisted ? "on" : "off", w.steeringAssist, "assists"),
    lamp("limiter", pit?.overLimit ? "warning" : pit?.limiterOn ? "working" : "off", w.limiter, "pitLane"),
  ];
  const engineWarn = Boolean(t.engineStalled || damage?.terminal);
  const right = [
    lamp("lights", weather?.headlightFlash ? "working" : weather?.headlightsOn ? "on" : "off", w.headlights, "headlights"),
    lamp("engine", engineWarn ? "warning" : t.iceOff ? "on" : "off", w.engine, undefined, <EngineGlyph />),
    lamp(
      "damage",
      damage?.terminal || damage?.punctured.some(Boolean) ? "warning" : damage && damage.overall > 0.02 ? "working" : "off",
      w.damage,
      "damage",
    ),
    lamp("rain", weather && weather.rain > 0.02 ? "on" : "off", w.rain, "weatherRain"),
    device ? lamp("device", "on", w.device(device), DEVICE_ICON[device]) : null,
  ];
  return { left, right };
}

export const GtLampRow: React.FC<{ lamps: React.ReactNode[]; label: string; className?: string }> = ({ lamps, label, className = "" }) => (
  <div role="group" aria-label={label} className={`flex items-center gap-1 ${className}`}>
    {lamps}
  </div>
);
