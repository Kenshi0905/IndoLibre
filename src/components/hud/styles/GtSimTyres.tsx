"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, TireCompound } from "@/types/f1";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { Icon } from "@/components/ui/icons/Icon";
import { useUnits } from "@/lib/settings/ui-prefs";
import { TEMPERATURE_LABEL } from "@/lib/settings/units";
import { formatPressurePsi, formatTemp, pressureUnit } from "../hud-format";
import { bandWear, brakeBand, pressureBand, tyreBand, wearBand, wetCompound } from "../gt-sim-data";
import { BAND_COLOR, DEEP, LBL, LBL_TYPE, PLATE, TAG, VAL, type GtSimWords } from "./GtSimParts";

/**
 * The ACC-Like layout's tyres (beside the cluster), laid out as a GT3 sim's race screen: the four tyres as seen from
 * above, each with its tread's three bands (left to right as seen from behind, as the telemetry lists them) in cold
 * blue, ok green or hot orange and red, the brake disc's bar on the inside of the wheel, the wear (per band where the
 * telemetry carries it), the temperature and the hot pressure; the compound and whether it is a wet-weather tyre on
 * top.
 */

export const TYRES_W = 268;

const BAND_INDEX = [0, 1, 2] as const;

const Tyre: React.FC<{ t: CarTelemetry; i: number; flat: boolean; w: GtSimWords }> = ({ t, i, flat, w }) => {
  const units = useUnits();
  const window = t.tireOptimalTempC ?? ([85, 105] as const);
  const bands = t.tireBandTempsC?.[i];
  const temp = t.tireTempsC[i];
  const psi = t.tirePressuresPsi?.[i];
  const brake = t.brakeTempsC[i];
  const perBand = bandWear(t, i);
  const worn = t.tireWearPct[i];
  const left = i % 2 === 0;
  const tempText = formatTemp(temp, units);
  const psiText = psi === undefined ? "--" : formatPressurePsi(psi, units);
  const brakeBar = (
    <span aria-hidden className="relative block h-[40px] w-[6px] bg-lc-titanium">
      <i className="absolute inset-0 origin-bottom" style={{ backgroundColor: BAND_COLOR[brakeBand(brake)], transform: `scaleY(${Math.min(1, Math.max(0.06, brake / 1100)).toFixed(3)})` }} />
    </span>
  );
  return (
    <div role="img" aria-label={w.tyreSpoken(w.corners[i], tempText, psiText)} className={`flex flex-col gap-[5px] ${left ? "items-start" : "items-end"}`}>
      <span className={`flex items-stretch gap-[5px] ${left ? "" : "flex-row-reverse"}`}>
        <span className="relative flex gap-[2px]">
          {BAND_INDEX.map((b) => (
            <i
              key={b}
              aria-hidden
              className="block h-[40px] w-[15px]"
              style={{ backgroundColor: flat ? "var(--color-lc-loss)" : BAND_COLOR[tyreBand(bands ? bands[b] : temp, window)] }}
            />
          ))}
          {flat ? (
            <span className="absolute inset-0 grid place-items-center text-lc-chalk">
              <Icon name="puncture" size="xs" className="size-4" />
            </span>
          ) : null}
        </span>
        {brakeBar}
      </span>
      {/* Wear: each band's tread left (under its band, in the same order on every tyre), or the most worn band's alone */}
      <span aria-hidden className={`flex gap-[2px] ${left ? "" : "pl-[11px]"}`}>
        {perBand ? (
          BAND_INDEX.map((b) => (
            <span key={b} className="relative block h-[3px] w-[15px] bg-lc-titanium">
              <i className="absolute inset-0 origin-left" style={{ backgroundColor: BAND_COLOR[wearBand(perBand[b])], transform: `scaleX(${Math.max(0, 1 - perBand[b] / 100).toFixed(3)})` }} />
            </span>
          ))
        ) : (
          <span className="relative block h-[3px] w-[49px] bg-lc-titanium">
            <i className="absolute inset-0 origin-left" style={{ backgroundColor: BAND_COLOR[wearBand(worn)], transform: `scaleX(${Math.max(0, 1 - worn / 100).toFixed(3)})` }} />
          </span>
        )}
      </span>
      <span className={`flex items-baseline gap-2 ${left ? "" : "flex-row-reverse"}`}>
        <b className={`${VAL} text-[15px]`} style={{ color: flat ? "var(--color-lc-loss)" : BAND_COLOR[tyreBand(temp, window)] }}>
          {tempText}
        </b>
        <b className={`${VAL} text-[13px]`} style={psi === undefined ? undefined : { color: BAND_COLOR[pressureBand(psi, t.tireOptimalPsi?.[i])] }}>
          {psiText}
        </b>
        <span className={`lc-mono text-[10px] leading-none font-bold ${wearBand(worn) === "ok" ? "text-lc-slate" : ""}`} style={wearBand(worn) === "ok" ? undefined : { color: BAND_COLOR[wearBand(worn)] }}>
          {Math.round(worn)}%
        </span>
      </span>
    </div>
  );
};

export const TyreWidget: React.FC<{ t: CarTelemetry; compound: TireCompound; w: GtSimWords }> = ({ t, compound, w }) => {
  const units = useUnits();
  const txCompound = useTranslations("common.compounds.short");
  const names = useMemo(
    () => ({
      supersoft: txCompound("supersoft"),
      soft: txCompound("soft"),
      medium: txCompound("medium"),
      hard: txCompound("hard"),
      intermediate: txCompound("intermediate"),
      wet: txCompound("wet"),
    }) satisfies Record<TireCompound, string>,
    [txCompound],
  );
  const punctured = (t.race?.damage ?? t.practiceDamage)?.punctured;
  const wet = wetCompound(compound);
  return (
    <section aria-label={w.tyres} className={`w-[268px] text-lc-chalk ${PLATE}`}>
      <div className={`flex h-[25px] items-center gap-2 px-3 ${DEEP}`}>
        <CompoundGlyph compound={compound} size={15} />
        <b className={`${LBL_TYPE} text-lc-chalk`}>{names[compound]}</b>
        <span className={`${TAG} ml-auto ${wet ? "bg-lc-info text-lc-void" : "bg-lc-titanium text-lc-fog"}`}>
          {wet ? <Icon name="weatherRain" size="xs" className="size-3" /> : null}
          {wet ? w.wet : w.dry}
        </span>
      </div>
      <div className="relative grid grid-cols-2 gap-x-6 gap-y-3 px-3.5 pt-3 pb-2.5">
        {/* The car's spine between the wheels */}
        <i aria-hidden className="absolute top-5 bottom-8 left-1/2 w-[3px] -translate-x-1/2 bg-white/7" />
        {[0, 1, 2, 3].map((i) => (
          // The damage lists its corners FR, FL, RR, RL; the tyres go FL, FR, RL, RR
          <Tyre key={i} t={t} i={i} flat={Boolean(punctured?.[i ^ 1])} w={w} />
        ))}
      </div>
      <div className="flex justify-between px-3.5 pb-2">
        <span className={LBL}>{TEMPERATURE_LABEL[units.temperature]}</span>
        <span className={LBL}>{pressureUnit(units)}</span>
      </div>
    </section>
  );
};
