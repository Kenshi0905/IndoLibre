"use client";

import React from "react";
import type { CarTelemetry } from "@/types/f1";
import { FlagIcon } from "@/components/ui/badges/FlagIcon";
import { Icon } from "@/components/ui/icons/Icon";
import { useUnits } from "@/lib/settings/ui-prefs";
import { getActivePointToPoint } from "@/lib/track-data";
import { atShiftPoint, formatDeltaFit, formatLapClock, formatLapTime, formatSpeed, speedUnit } from "../hud-format";
import { revLights, useDisplayLap } from "./third-party-parts";
import { anchor, gearLabel, type HudDesignProps, type HudStyleOptions } from "./hud-style-parts";
import { CORNER_EDGE, DEEP, EDGE, HARD, LBL, PLATE, useBladeFit, useBladeWords, type Words } from "./BladeParts";
import { flagState } from "./BladeOrder";
import { ledStyle } from "./BladeHud";

import { raceClockText } from "@/components/hud/race-clock";
/**
 * Minimal: the least a driver needs, on one small plate at the bottom centre. Rev lights along its top; the speed, the
 * volt gear and the delta to the best lap; under them the running lap's clock, the race position (the best lap outside
 * a race) and the lap count. A flag chip rises above it only while the flag is not green. The corners stay empty but
 * for the folded MFD (bottom right), a force-feedback wheel's meter (bottom left) and what the shared layer hands the
 * top left (split gaps, damage, the time trial's target, the lap board) when there is any.
 * Hard plates only, and Blade's words: nothing here says what Blade does not.
 */
export const MINIMAL_STYLE: HudStyleOptions = { bottomClearance: 168, ownsBottomLeft: true, mfdFolded: true, ownDeltaBar: true };

const REV_LEDS = 12;
const LED_INDEX = Array.from({ length: REV_LEDS }, (_, i) => i);

const VAL = "lc-mono leading-none font-semibold";
const STRIP = "lc-mono flex items-center gap-1.5 px-3.5 text-[15px] leading-none font-semibold whitespace-nowrap";
const SLATE_SUFFIX = "text-[12px] font-semibold text-lc-slate";

/** The flag the player is under, while it is anything but green (Blade's order header reads the same) */
const FlagChip: React.FC<{ t: CarTelemetry; w: Words }> = ({ t, w }) => {
  const flag = flagState(t, w);
  if (!flag || flag.flag === "green") return null;
  return (
    <div
      role="status"
      className={`lc-mono mb-1.5 flex items-center gap-2 self-center py-1 pr-3 pl-1 text-[11px] leading-none font-extrabold tracking-[0.14em] whitespace-nowrap text-lc-void uppercase ${flag.fill}`}
    >
      <span className="grid size-5 place-items-center bg-lc-void text-lc-chalk">
        {flag.flag ? <FlagIcon flag={flag.flag} size={16} /> : <Icon name="damage" size="xs" className="size-3.5" />}
      </span>
      {flag.word}
      {flag.note ? <span className="tracking-normal">{flag.note}</span> : null}
    </div>
  );
};

const Cluster: React.FC<{
  t: CarTelemetry;
  deltaS: number | null;
  revRange: [number, number];
  lapInvalid: boolean;
  showDeltaBar: boolean;
  w: Words;
}> = ({ t, deltaS, revRange, lapInvalid, showDeltaBar, w }) => {
  const units = useUnits();
  const displayLap = useDisplayLap(t);
  const lights = revLights(t.rpm, revRange, REV_LEDS);
  const shift = atShiftPoint(t.rpm, revRange[1]);
  const gear = gearLabel(t.gear);
  const known = deltaS !== null && Number.isFinite(deltaS);
  // ±1 s fills a side of the bar, as on Blade
  const side = known ? Math.min(1, Math.abs(deltaS)) : 0;
  const race = t.race;
  const racing = race && race.phase !== "lights";
  // A timed race: its time left instead, on the grid too
  const counter = race
    ? (raceClockText(race) ??
      (racing
        ? w.lap(displayLap)
        : race.totalLaps
          ? w.raceLaps(race.totalLaps)
          : null))
    : t.outLap
      ? w.outLap
      : (getActivePointToPoint() ? w.run : w.lap)(displayLap);

  return (
    <div role="group" aria-label={w.instrument} data-hud-avoid className="flex w-[456px] flex-col text-lc-chalk">
      <FlagChip t={t} w={w} />

      {/* Rev lights: one strip across the plate, filling left to right */}
      <div aria-hidden className="mb-1 grid grid-cols-12 gap-[3px]">
        {LED_INDEX.map((i) => (
          <i key={i} className={`block h-[5px] ${lights.on(i) ? "" : "bg-lc-void/80"}`} style={lights.on(i) ? ledStyle(lights.color(i)) : undefined} />
        ))}
      </div>

      <div className={`grid h-16 grid-cols-[1fr_96px_1fr] ${PLATE}`}>
        <div className="flex flex-col items-end justify-center gap-1 pr-4" aria-label={w.speed}>
          <span className={`${VAL} text-[40px] tracking-[-0.03em]`}>{formatSpeed(t.speedKmh, units)}</span>
          <span className={LBL}>{speedUnit(units)}</span>
        </div>
        {/* The gear: volt, the shift colour at the shift point */}
        <div role="img" aria-label={w.gear(gear)} className={`grid place-items-center text-lc-void ${shift ? "bg-lc-cyan" : "bg-lc-volt"}`}>
          <b className="lc-disp text-[60px] leading-none">{gear}</b>
        </div>
        <div className="flex flex-col items-start justify-center gap-1.5 pl-4">
          <span className={LBL}>{w.deltaBest}</span>
          <span className={`${VAL} text-[24px] tracking-[-0.02em] whitespace-nowrap ${!known ? "text-lc-slate" : deltaS <= 0 ? "text-lc-gain" : "text-lc-loss"}`}>
            {known ? formatDeltaFit(deltaS) : "--.---"}
          </span>
          {showDeltaBar ? (
            <div aria-hidden className="relative h-1 w-24 bg-lc-titanium">
              {known && side > 0.004 ? (
                <i
                  className={`absolute inset-y-0 w-1/2 ${deltaS <= 0 ? "right-1/2 origin-right bg-lc-gain" : "left-1/2 origin-left bg-lc-loss"}`}
                  style={{ transform: `scaleX(${side.toFixed(3)})` }}
                />
              ) : null}
              <i className="absolute -top-[3px] left-1/2 h-2.5 w-px bg-lc-fog" />
            </div>
          ) : null}
        </div>
      </div>

      {/* The lap: its clock (crimson once cut), the position in a race or the best lap outside one, the lap count */}
      <div className={`grid h-7 grid-cols-3 border-t border-white/7 ${DEEP}`}>
        <span className={`${STRIP} ${lapInvalid ? "text-lc-loss" : ""}`} aria-label={lapInvalid ? `${w.lapTime} · ${w.invalid}` : w.lapTime}>
          {lapInvalid ? <Icon name="trackLimits" size="xs" className="size-3" /> : null}
          <span>{formatLapClock(t)}</span>
        </span>
        {race ? (
          <span className={`${STRIP} justify-center`} aria-label={w.positionOf(race.position, race.fieldSize)}>
            P{race.position}
            <span className={SLATE_SUFFIX}>/{race.fieldSize}</span>
          </span>
        ) : (
          <span className={`${STRIP} justify-center`}>
            <span className={LBL}>{w.best}</span>
            <b className={`font-semibold ${t.bestLapTimeMs ? "" : "text-lc-slate"}`}>{formatLapTime(t.bestLapTimeMs)}</b>
          </span>
        )}
        <span className={`${STRIP} justify-end uppercase`}>
          {/* On the grid the race's length is one phrase, read in its language's direction */}
          {race && !racing ? <span dir="auto">{counter}</span> : counter}
          {racing && race.totalLaps ? <span className={SLATE_SUFFIX}>/ {race.totalLaps}</span> : null}
        </span>
      </div>
    </div>
  );
};

export const MinimalHud: React.FC<HudDesignProps> = ({ t, deltaS, revRange, scale, mfd, channels, ffb, touch, lapInvalid, leftExtra, showDeltaBar }) => {
  const w = useBladeWords();
  const { s } = useBladeFit(scale);
  return (
    <div className="pointer-events-none absolute inset-0 select-none">
      {/* Top left: only what the shared layer hands over (split gaps, damage, the target, the lap board) */}
      {leftExtra ? (
        <div className={`absolute flex w-[392px] flex-col items-start gap-2 ${HARD}`} style={{ top: EDGE, left: EDGE, ...anchor(s, "top left") }}>
          {leftExtra}
        </div>
      ) : null}

      {/* Bottom left: a force-feedback wheel's meter */}
      {!touch && ffb ? (
        <div className={`absolute flex flex-col items-start gap-2 ${HARD}`} style={{ bottom: EDGE, left: CORNER_EDGE, ...anchor(s, "bottom left") }}>
          {ffb}
        </div>
      ) : null}

      {/* Bottom centre: the plate */}
      <div className="absolute left-1/2 -translate-x-1/2" style={{ bottom: EDGE, ...anchor(s, "bottom center") }}>
        <Cluster t={t} deltaS={deltaS} revRange={revRange} lapInvalid={lapInvalid} showDeltaBar={showDeltaBar !== false} w={w} />
      </div>

      {/* Bottom right: the MFD (folded to its status line until opened) and the engineering channels */}
      {mfd || channels ? (
        <div className={`absolute flex flex-col items-end gap-2 ${HARD}`} style={{ bottom: EDGE, right: CORNER_EDGE, ...anchor(s, "bottom right") }}>
          {mfd}
          {channels}
        </div>
      ) : null}
    </div>
  );
};
