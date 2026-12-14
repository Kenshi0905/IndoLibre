"use client";

import React, { useEffect, useRef } from "react";
import type { CarTelemetry, TireCompound } from "@/types/f1";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { Icon } from "@/components/ui/icons/Icon";
import { Trend } from "@/components/ui/icons/Trend";
import { useUnits } from "@/lib/settings/ui-prefs";
import {
  HUD_CAUTION,
  HUD_INFO,
  HUD_LOSS,
  HUD_RED,
  HUD_SHIFT,
  LAP_MARK_COLOR,
  atShiftPoint,
  aidsActive,
  formatDeltaFit,
  formatLapClock,
  formatLapTime,
  formatSectorTime,
  formatSpeed,
  formatTemp,
  lapClockMs,
  lapMark,
  sectorDone,
  speedUnit,
  tyreHeatColor,
} from "../hud-format";
import { aeroReadout, carHasDrs } from "../aero-label";
import { InputTrace, type InputSample } from "../InputTrace";
import { PedalBars, pedalsOf } from "../PedalBars";
import { ersButtons } from "../ers-buttons";
import { fuelLapsLeft, idealLapMs, predictedLapMs, sessionBestLapMs } from "../third-party-data";
import { revLights, useFuelPerLap } from "./third-party-parts";
import { type ErsState } from "./game-style-parts";
import { HotEl, HotHudProvider, HotSlot, useHotCtx, useHotLayer } from "../hot-hud";
import type { HotCtx, HotField } from "../hot-hud-writer";
import { anchor, gearLabel, type HudDesignProps, type HudStyleOptions } from "./hud-style-parts";
import { BLADE_W, CORNER_EDGE, DEEP, EDGE, HARD, LBL, LBL_TYPE, NONE, PLATE, scaleOf, useBladeFit, useBladeWords, useOwnWidth, type Words } from "./BladeParts";
import { cornerBeside } from "./corner-beside";
import { BladeMap, BladeOrder } from "./BladeOrder";

/**
 * Blade, the default layout: one low slanted instrument across the bottom centre carries the whole car (tyres, fuel,
 * speed, the raised gear tile with the rev lights closing in on it, delta to the best lap, energy, electronics), and
 * the corners carry the race: a compact order window top left with the flag state in its header and the weather and
 * track-limits count in its footer, the circuit as bare numbered dots under it, and lap timing top right. Bottom left,
 * the driver's inputs (a short trace of throttle, brake and steering beside the pedal bars), or with a force-feedback
 * wheel its force meter, and both when the player's Input trace setting is on.
 * Hard plates only: no radius, no blur.
 *
 * Every number that moves with the car is a hot leaf (hot-hud.tsx): the writer puts the new reading straight into the
 * node at the telemetry's rate, so driving this layout costs no React render at all. What changes shape rather than
 * value — an arrow turning round, a sector going purple, a tag appearing — is drawn in a `HotSlot`, which renders only
 * when its own readings move.
 */
export const BLADE_STYLE: HudStyleOptions = { bottomClearance: 176, ownsBottomLeft: true, mfdFolded: true, ownDeltaBar: true, ownTrace: true };

const REV_LEDS = 8;

/* ------------------------------------------------------------------------------------------------------------------ */
/* Top right: lap timing                                                                                               */
/* ------------------------------------------------------------------------------------------------------------------ */

const TIME_TYPE = "lc-mono text-[11px] leading-none font-bold tracking-[0.18em] whitespace-nowrap uppercase";
const TIME_LBL = `${TIME_TYPE} text-lc-slate`;
const TIME_CELL = "flex items-baseline justify-between gap-2 border-t border-white/7 px-4 py-2";
const TIME_VAL = "lc-mono text-[16px] leading-none font-semibold whitespace-nowrap";

/** The running sector's own clock: the lap's, less the sectors already done */
function runningSectorMs(t: CarTelemetry): number {
  let doneMs = 0;
  for (let i = 0; i < 3; i++) if (sectorDone(t, i)) doneMs += t.sectorTimesMs[i];
  return Math.max(0, lapClockMs(t) - doneMs);
}

const LapTiming: React.FC<{ t: CarTelemetry; w: Words }> = ({ t, w }) => {
  const solo = !t.race;

  const clockFields: readonly HotField[] = [
    { to: "class", read: (c) => `lc-mono text-[40px] leading-[0.9] font-semibold tracking-[-0.02em] whitespace-nowrap ${c.lapInvalid ? "text-lc-loss" : ""}` },
    { to: "text", read: (c) => formatLapClock(c.t) },
  ];
  const bestFields: readonly HotField[] = [
    {
      to: "class",
      read: (c) => {
        const session = sessionBestLapMs(c.t);
        const bestIsSession = c.t.bestLapTimeMs !== null && session !== null && c.t.bestLapTimeMs <= session + 0.5;
        return `${TIME_VAL} ${c.t.bestLapTimeMs ? (bestIsSession ? "text-lc-best" : "text-lc-gain") : "text-lc-slate"}`;
      },
    },
    { to: "text", read: (c) => formatLapTime(c.t.bestLapTimeMs) },
  ];
  const optimalFields: readonly HotField[] = [
    { to: "class", read: (c) => `${TIME_VAL} ${idealLapMs(c.t) ? "" : "text-lc-slate"}` },
    { to: "text", read: (c) => formatLapTime(idealLapMs(c.t)) },
  ];
  const predicted = (c: HotCtx) => (c.t.outLap ? null : predictedLapMs(c.t.bestLapTimeMs, c.deltaS));

  return (
    <section aria-label={w.timing} className={`w-full text-lc-chalk ${PLATE}`}>
      <div className="flex items-end justify-between gap-3 px-4 pt-[13px] pb-[11px]">
        <HotEl fields={clockFields} />
        <span className="flex flex-col items-end gap-[7px] pb-px">
          <span className={TIME_LBL}>{w.lapTime}</span>
          {/* Invalid, out-lap, or on for a personal best: a word that comes and goes, not a reading. A word beside an
              icon has a span of its own: React then never removes or inserts beside a bare text node, which a browser's
              page translation swaps for its own (the game stopped at the line, #336) */}
          <HotSlot keys={(c) => [c.lapInvalid, Boolean(c.t.outLap), c.deltaS !== null && c.deltaS < 0]}>
            {(c) =>
              c.lapInvalid ? (
                <span className={`${TIME_TYPE} inline-flex items-center gap-1 text-lc-loss`}>
                  <Icon name="trackLimits" size="xs" className="size-3" />
                  <span>{w.invalid}</span>
                </span>
              ) : c.t.outLap && !c.t.race ? (
                <span className={TIME_LBL}>{w.outLap}</span>
              ) : c.deltaS !== null && c.deltaS < 0 && !c.t.outLap ? (
                <span dir="auto" className={`${TIME_TYPE} inline-flex items-center gap-1 text-lc-gain`}>
                  <Trend direction="up" size={9} />
                  <span>{w.onPb}</span>
                </span>
              ) : (
                <span className={TIME_LBL} aria-hidden>
                  &nbsp;
                </span>
              )
            }
          </HotSlot>
        </span>
      </div>
      <div className="grid grid-cols-2">
        <div className={`${TIME_CELL} border-r`}>
          <span className={TIME_LBL}>{w.last}</span>
          <b className={`${TIME_VAL} inline-flex items-center gap-1 ${t.lastLapValid === false ? "text-lc-loss" : ""}`}>
            {t.lastLapValid === false && t.lastLapTimeMs ? <Icon name="trackLimits" size="xs" label={w.invalid} className="size-3" /> : null}
            <span>{formatLapTime(t.lastLapTimeMs)}</span>
          </b>
        </div>
        <div className={TIME_CELL}>
          <span className={TIME_LBL}>{w.best}</span>
          <HotEl as="b" fields={bestFields} />
        </div>
        <div className={`${TIME_CELL} border-r`}>
          <span className={TIME_LBL}>{w.optimal}</span>
          <HotEl as="b" fields={optimalFields} />
        </div>
        <div className={TIME_CELL}>
          <span className={TIME_LBL}>{w.pred}</span>
          {/* The arrow turns with the delta: the time beside it is a hot leaf inside */}
          <HotSlot keys={(c) => [predicted(c) === null || c.deltaS === null, (c.deltaS ?? 0) <= 0]}>
            {(c) => (
              <b
                className={`${TIME_VAL} inline-flex items-center gap-1 ${
                  predicted(c) === null || c.deltaS === null ? "text-lc-slate" : c.deltaS <= 0 ? "text-lc-gain" : "text-lc-loss"
                }`}
              >
                {predicted(c) !== null && c.deltaS !== null ? <Trend direction={c.deltaS <= 0 ? "up" : "down"} size={9} /> : null}
                <HotEl fields={[{ to: "text", read: (cc) => formatLapTime(predicted(cc)) }]} />
              </b>
            )}
          </HotSlot>
        </div>
      </div>
      <div className={`grid grid-cols-3 gap-0.5 border-t border-white/7 ${DEEP}`}>
        {[0, 1, 2].map((i) => {
          const done = sectorDone(t, i);
          const current = !t.outLap && i + 1 === t.currentSector;
          const ms = t.sectorTimesMs[i];
          const best = t.bestSectorTimesMs[i];
          const mark = done ? lapMark(ms, best, solo) : null;
          const color = mark ? LAP_MARK_COLOR[mark] : undefined;
          const tag = !mark
            ? w.sector[i]
            : mark === "best"
              ? w.sectorBest[i]
              : mark === "pb"
                ? w.sectorPb[i]
                : `${w.sector[i]} +${((ms - (best ?? ms)) / 1000).toFixed(2)}`;
          // How far through the running sector the car is, against its best time there
          const fill = (c: HotCtx) => (current && best ? Math.min(1, runningSectorMs(c.t) / best) : 0);
          const timeFields: readonly HotField[] = [
            { to: "class", read: (c) => `lc-mono text-[13px] leading-none font-semibold ${done || (current && lapClockMs(c.t) > 0) ? "" : "text-lc-dim"}` },
            { to: "text", read: (c) => (done ? formatSectorTime(ms) : current && lapClockMs(c.t) > 0 ? formatSectorTime(runningSectorMs(c.t)) : NONE) },
          ];
          return (
            <div key={i} className="min-w-0 pb-[7px]">
              <i aria-hidden className="relative mb-[7px] block h-[5px] overflow-hidden bg-lc-titanium" style={color ? { backgroundColor: color } : undefined}>
                {current ? <HotEl as="u" className="absolute inset-0 origin-left bg-lc-fog" fields={[{ to: "style:transform", read: (c) => `scaleX(${fill(c).toFixed(3)})` }]} /> : null}
              </i>
              <p className="flex items-baseline justify-between gap-1.5 px-2.5" style={color ? { color } : undefined}>
                <HotEl as="b" fields={timeFields} />
                <em className={`lc-mono text-[10px] leading-none font-extrabold tracking-[0.06em] whitespace-nowrap uppercase not-italic ${mark ? "" : "text-lc-slate"}`}>
                  {tag}
                </em>
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Bottom centre: the blade                                                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

const CELL = "relative flex min-w-0 flex-col justify-center px-4";
/** A cell of label, value and a bottom row: the labels share one top line, the bottom rows one bottom line */
const STACK = `${CELL} justify-start! pt-2.5 pb-2.5`;
const VAL = "lc-mono leading-none font-semibold";
const UNIT = "lc-mono text-[11px] leading-none font-semibold text-lc-slate uppercase";
/** The slanted hairline between two cells */
const Rule: React.FC = () => <i aria-hidden className="absolute top-3 bottom-3 left-0 w-px -skew-x-12 bg-white/12" />;

/** One lit rev light's colour and glow, kept per colour so a frame makes no new style */
const ledStyles = new Map<string, React.CSSProperties>();
export function ledStyle(color: string): React.CSSProperties {
  let st = ledStyles.get(color);
  if (!st) {
    st = { backgroundColor: color, boxShadow: `0 0 10px color-mix(in srgb, ${color} 65%, transparent)` };
    ledStyles.set(color, st);
  }
  return st;
}

/** The glow a lit light wears, kept per colour as `ledStyle` keeps the pair */
const ledGlows = new Map<string, string>();
function ledGlow(color: string): string {
  let glow = ledGlows.get(color);
  if (glow === undefined) {
    glow = `0 0 10px color-mix(in srgb, ${color} 65%, transparent)`;
    ledGlows.set(color, glow);
  }
  return glow;
}

const LED_INDEX = Array.from({ length: REV_LEDS }, (_, i) => i);

/** The rev lights read once per commit, not once per light per field */
let ledSeen: CarTelemetry | null = null;
let ledRange: readonly number[] | null = null;
let ledLights: ReturnType<typeof revLights> | null = null;
function ledsOf(c: HotCtx, revRange: [number, number]): ReturnType<typeof revLights> {
  if (ledLights === null || c.t !== ledSeen || revRange !== ledRange) {
    ledSeen = c.t;
    ledRange = revRange;
    ledLights = revLights(c.t.rpm, revRange, REV_LEDS);
  }
  return ledLights;
}

/** The tread left on the most worn tyre (%) */
const tyreLife = (t: CarTelemetry): number => Math.max(0, Math.round(100 - Math.max(...t.tireWearPct)));
const tyreWindow = (t: CarTelemetry): readonly [number, number] => t.tireOptimalTempC ?? ([85, 105] as const);

const TyreCell: React.FC<{ t: CarTelemetry; compound: TireCompound; w: Words }> = ({ t, compound, w }) => {
  const units = useUnits();
  const punctured = (t.race?.damage ?? t.practiceDamage)?.punctured;
  const lifeFields: readonly HotField[] = [
    { to: "class", read: (c) => `${LBL_TYPE} ${tyreLife(c.t) < 25 ? "text-lc-loss" : tyreLife(c.t) < 50 ? "text-lc-caution" : "text-lc-slate"}` },
    { to: "text", read: (c) => w.life(tyreLife(c.t)) },
  ];
  // Inside the window the number stays chalk; outside it takes the bar's colour
  const heat = (c: HotCtx, i: number) => tyreHeatColor(c.t.tireTempsC[i], tyreWindow(c.t));
  const outside = (c: HotCtx, i: number) => {
    const window = tyreWindow(c.t);
    const temp = c.t.tireTempsC[i];
    return temp > window[1] || temp < window[0] - 25;
  };
  return (
    <div role="group" aria-label={w.tyres} className={`${CELL} flex-row! items-center justify-start! gap-3 pl-[30px]!`}>
      <div className="flex flex-col gap-[7px]">
        <span className="flex items-center gap-1.5">
          <CompoundGlyph compound={compound} size={17} />
          <b className="lc-mono text-[13px] leading-none font-bold whitespace-nowrap uppercase">{w.compound[compound]}</b>
        </span>
        <HotEl fields={lifeFields} />
      </div>
      <div className="grid grid-cols-[auto_auto] gap-x-[11px] gap-y-1.5">
        {[0, 1, 2, 3].map((i) => {
          // The damage lists its corners FR, FL, RR, RL; the temperatures go FL, FR, RL, RR
          const flat = Boolean(punctured?.[i ^ 1]);
          if (flat) {
            return (
              <span key={i} aria-label={`${w.corners[i]}: ${w.punctured}`} className={`${VAL} flex items-center gap-1.5 text-[16px]`} style={{ color: HUD_LOSS }}>
                <i aria-hidden className="block h-[22px] w-[9px]" style={{ backgroundColor: HUD_LOSS }} />
                <Icon name="puncture" size="xs" className="size-4" />
              </span>
            );
          }
          return (
            <HotEl
              key={i}
              className={`${VAL} flex items-center gap-1.5 text-[16px]`}
              fields={[
                { to: "style:color", read: (c) => (outside(c, i) ? heat(c, i) : null) },
                { to: "attr:aria-label", read: (c) => w.tyre(w.corners[i], formatTemp(c.t.tireTempsC[i], units)) },
              ]}
            >
              <HotEl as="i" aria-hidden className="block h-[22px] w-[9px]" fields={[{ to: "style:background-color", read: (c) => heat(c, i) }]} />
              <HotEl fields={[{ to: "text", read: (c) => formatTemp(c.t.tireTempsC[i], units) }]} />
            </HotEl>
          );
        })}
      </div>
    </div>
  );
};

/** Laps of fuel beyond the flag, once a lap's use has been measured: the race's laps to go from where the car is */
function fuelMargin(t: CarTelemetry, perLap: number | null): number | null {
  const laps = fuelLapsLeft(t.fuelKg, perLap);
  const race = t.race;
  const toGo = race && race.phase === "racing" && race.totalLaps ? Math.max(0, race.totalLaps - (race.lap - 1 + t.trackProgress)) : null;
  return laps !== null && toGo !== null ? laps - toGo : null;
}

const FuelCell: React.FC<{ t: CarTelemetry; w: Words }> = ({ t, w }) => {
  const perLap = useFuelPerLap();
  const short = (c: HotCtx) => {
    const margin = fuelMargin(c.t, perLap);
    const laps = fuelLapsLeft(c.t.fuelKg, perLap);
    return margin !== null ? margin < 0 : laps !== null && laps < 1;
  };
  const hasMargin = fuelMargin(t, perLap) !== null;
  return (
    <div className={STACK}>
      <Rule />
      <span className={LBL}>{w.fuel}</span>
      <div className="mt-[7px] flex items-baseline gap-[5px]">
        <HotEl
          fields={[
            { to: "class", read: (c) => `${VAL} text-[27px] ${short(c) ? "text-lc-loss" : ""}` },
            { to: "text", read: (c) => c.t.fuelKg.toFixed(1) },
          ]}
        />
        <span className={UNIT}>{w.kg}</span>
      </div>
      <div className="lc-mono mt-auto flex items-baseline gap-2 text-[11px] leading-none font-bold whitespace-nowrap uppercase">
        <HotEl
          fields={[
            { to: "class", read: (c) => (fuelLapsLeft(c.t.fuelKg, perLap) === null ? "text-lc-slate" : "") },
            { to: "text", read: (c) => w.fuelLaps(fuelLapsLeft(c.t.fuelKg, perLap) === null ? NONE : (fuelLapsLeft(c.t.fuelKg, perLap) as number).toFixed(1)) },
          ]}
        />
        {hasMargin ? (
          <HotEl
            title={w.fuelMargin}
            fields={[
              { to: "class", read: (c) => ((fuelMargin(c.t, perLap) ?? 0) < 0 ? "text-lc-loss" : "text-lc-gain") },
              {
                to: "text",
                read: (c) => {
                  const margin = fuelMargin(c.t, perLap) ?? 0;
                  return `${margin < 0 ? "−" : "+"}${Math.abs(margin).toFixed(1)}`;
                },
              },
            ]}
          />
        ) : null}
      </div>
    </div>
  );
};

const SpeedCell: React.FC<{ t: CarTelemetry; w: Words }> = ({ t, w }) => {
  const units = useUnits();
  const aero = aeroReadout(t);
  // The flaps' state, while there is something to say: open, or armed or queued for the zone ahead (a car without the
  // channel still has flaps, and only reports them open)
  const showAero = carHasDrs(t) && (aero.open || aero.armed || aero.queued);
  return (
    <div className={`${CELL} items-end pr-[22px]!`} aria-label={w.speed}>
      <Rule />
      <HotEl className={`${VAL} text-[52px] tracking-[-0.03em]`} fields={[{ to: "text", read: (c) => formatSpeed(c.t.speedKmh, units) }]} />
      <div className="mt-[5px] flex items-center gap-2">
        {showAero ? (
          <span
            className={`lc-mono text-[10px] leading-none font-extrabold tracking-[0.08em] whitespace-nowrap uppercase ${
              aero.open ? "bg-lc-info px-1 py-0.5 text-lc-void" : "px-1 py-0.5 text-lc-info inset-ring inset-ring-lc-info"
            }`}
          >
            {aero.label}
          </span>
        ) : null}
        <span className={LBL}>{speedUnit(units)}</span>
      </div>
    </div>
  );
};

const DeltaCell: React.FC<{ showBar: boolean; w: Words }> = ({ showBar, w }) => {
  const known = (c: HotCtx) => c.deltaS !== null && Number.isFinite(c.deltaS);
  // ±1 s fills a side of the bar
  const side = (c: HotCtx) => (known(c) ? Math.min(1, Math.abs(c.deltaS as number)) : 0);
  return (
    <div className={`${STACK} pl-6!`}>
      <span className={LBL}>{w.deltaBest}</span>
      <HotEl
        fields={[
          {
            to: "class",
            read: (c) =>
              `${VAL} mt-[5px] text-[33px] tracking-[-0.02em] whitespace-nowrap ${!known(c) ? "text-lc-slate" : (c.deltaS as number) <= 0 ? "text-lc-gain" : "text-lc-loss"}`,
          },
          { to: "text", read: (c) => (known(c) ? formatDeltaFit(c.deltaS as number) : "--.---") },
        ]}
      />
      {showBar ? (
        <div aria-hidden className="relative mt-auto h-1 w-28 bg-lc-titanium">
          {/* The fill swaps sides as the lap turns from gain to loss: a shape, so it is drawn on that change alone */}
          <HotSlot keys={(c) => [known(c) && side(c) > 0.004, (c.deltaS ?? 0) <= 0]}>
            {(c) =>
              known(c) && side(c) > 0.004 ? (
                <HotEl
                  as="i"
                  className={`absolute inset-y-0 w-1/2 ${(c.deltaS as number) <= 0 ? "right-1/2 origin-right bg-lc-gain" : "left-1/2 origin-left bg-lc-loss"}`}
                  fields={[{ to: "style:transform", read: (cc) => `scaleX(${side(cc).toFixed(3)})` }]}
                />
              ) : null
            }
          </HotSlot>
          <i className="absolute -top-[3px] left-1/2 h-2.5 w-px bg-lc-fog" />
        </div>
      ) : null}
    </div>
  );
};

const HARVESTING: ReadonlySet<ErsState> = new Set(["braking", "liftCoast", "superclip", "trickle"]);
const TAG = "lc-mono min-w-0 truncate text-[10px] leading-none font-extrabold tracking-[0.08em] uppercase";

/** The energy cell's tag: Overtake or the Boost as the driver has them, else what the store is doing */
const EnergyTag: React.FC<{ t: CarTelemetry; state: ErsState; w: Words }> = ({ t, state, w }) => {
  const ctl = ersButtons(t);
  const solid = `${TAG} bg-lc-info px-1 py-0.5 text-lc-void`;
  if (ctl.overtake === "lowGrip") return <span className={`${TAG} text-lc-caution`}>{w.lowGrip}</span>;
  if (ctl.overtake === "on" || ctl.overtake === "auto") {
    return (
      <span className={solid} title={w.overtakeOn}>
        {w.overtake}
      </span>
    );
  }
  if (ctl.boostOn) return <span className={solid}>{t.ersBoostActive !== undefined ? w.boost : w.overtake}</span>;
  if (ctl.overtake === "available") {
    return (
      <span className={`${TAG} px-1 py-0.5 text-lc-info inset-ring inset-ring-lc-info`} title={w.overtakeReady}>
        {w.overtake}
      </span>
    );
  }
  if (ctl.overtake === "locked" || ctl.boostLocked) {
    return (
      <span className={`${TAG} text-lc-dim line-through`} title={w.overtakeLocked}>
        {w.overtake}
      </span>
    );
  }
  if (state === "deploy" || state === "boost" || state === "overtake") return <span className={`${TAG} text-lc-info`}>{w.deploy}</span>;
  if (HARVESTING.has(state)) return <span className={`${TAG} text-lc-gain`}>{w.harvest}</span>;
  if (state === "clipped") return <span className={`${TAG} text-lc-caution`}>{w.clip}</span>;
  return null;
};

const socOf = (t: CarTelemetry): number => Math.min(1, Math.max(0, t.ersBatteryPercent / 100));

const EnergyCell: React.FC<{ t: CarTelemetry; w: Words }> = ({ t, w }) => {
  const mode = t.liveTuner?.hasErs !== false ? t.liveTuner?.ersMode : undefined;
  // A hybrid's or an electric car's own mode, by its maker's name
  const drive = t.liveTuner?.driveModes?.[t.liveTuner.driveMode ?? 0];
  const color = (c: HotCtx) => {
    const soc = socOf(c.t);
    return soc < 0.1 ? HUD_LOSS : soc < 0.2 ? HUD_CAUTION : HUD_INFO;
  };
  return (
    <div className={STACK}>
      <Rule />
      <span className={`${LBL_TYPE} truncate text-lc-info`}>{drive ?? (mode ? (w.ersMode[mode] ?? w.ersModeRaw(mode)) : w.ers)}</span>
      <div className="mt-[7px] flex items-baseline gap-[5px]">
        <HotEl className={`${VAL} text-[27px]`} fields={[{ to: "text", read: (c) => String(Math.round(c.t.ersBatteryPercent)) }]} />
        <span className={UNIT}>%</span>
        <span className="ml-auto flex min-w-0 self-center">
          {/* A word that comes and goes with what the store is doing */}
          <HotSlot keys={(c) => [c.ersState, ersButtons(c.t).overtake, ersButtons(c.t).boostOn, ersButtons(c.t).boostLocked, c.t.ersBoostActive !== undefined]}>
            {(c) => <EnergyTag t={c.t} state={c.ersState} w={w} />}
          </HotSlot>
        </span>
      </div>
      <div aria-hidden className="relative mt-auto h-[5px] overflow-hidden bg-lc-titanium">
        <HotEl
          as="i"
          className="absolute inset-0 origin-left"
          fields={[
            { to: "style:background-color", read: color },
            { to: "style:transform", read: (c) => `scaleX(${socOf(c.t).toFixed(3)})` },
          ]}
        />
      </div>
    </div>
  );
};

/** A car without a hybrid: the engine speed takes the energy cell */
const RpmCell: React.FC<{ revFull: number; w: Words }> = ({ revFull, w }) => {
  const frac = (c: HotCtx) => Math.min(1, Math.max(0, c.t.rpm / Math.max(1, revFull)));
  const color = (c: HotCtx) => {
    const f = frac(c);
    return atShiftPoint(c.t.rpm, revFull) ? HUD_SHIFT : f >= 0.94 ? HUD_RED : f >= 0.86 ? HUD_CAUTION : "var(--color-lc-chalk)";
  };
  return (
    <div className={STACK}>
      <Rule />
      <span className={LBL}>{w.rpm}</span>
      <div className="mt-[7px] flex items-baseline">
        <HotEl className={`${VAL} text-[27px]`} fields={[{ to: "text", read: (c) => String(Math.round(c.t.rpm)) }]} />
      </div>
      <div aria-hidden className="relative mt-auto h-[5px] overflow-hidden bg-lc-titanium">
        <HotEl
          as="i"
          className="absolute inset-0 origin-left"
          fields={[
            { to: "style:background-color", read: color },
            { to: "style:transform", read: (c) => `scaleX(${frac(c).toFixed(3)})` },
          ]}
        />
      </div>
    </div>
  );
};

/** One dial of the electronics cell: its level, "off" for an aid the car is running without, a lit label while it cuts */
const Dial: React.FC<{ label: string; value: (c: HotCtx) => string | null; active?: (c: HotCtx) => boolean; title?: string; off: string }> = ({
  label,
  value,
  active,
  title,
  off,
}) => (
  <HotEl className="flex flex-col items-start gap-[7px]" fields={[{ to: "attr:title", read: (c) => (active?.(c) ? (title ?? null) : null) }]}>
    <HotEl fields={[{ to: "class", read: (c) => (active?.(c) ? `${LBL_TYPE} -mx-1 -my-0.5 bg-lc-caution px-1 py-0.5 text-lc-void` : LBL) }]}>{label}</HotEl>
    <HotEl
      fields={[
        { to: "class", read: (c) => (value(c) === null ? "lc-mono text-[15px] leading-[22px] font-bold text-lc-slate uppercase" : `${VAL} text-[22px] leading-[22px]! whitespace-nowrap`) },
        { to: "text", read: (c) => value(c) ?? off },
      ]}
    />
  </HotEl>
);

const ElectronicsCell: React.FC<{ w: Words }> = ({ w }) => (
  <div className={`${CELL} flex-row! items-center justify-between! pr-[34px]! pl-[20px]!`}>
    <Rule />
    <Dial
      label={w.tc}
      value={(c) => (!c.t.liveTuner ? NONE : c.t.liveTuner.tcLevel > 0 ? String(c.t.liveTuner.tcLevel) : null)}
      active={(c) => aidsActive(c.t).tc}
      title={w.cutting(w.tc)}
      off={w.off}
    />
    <Dial
      label={w.abs}
      value={(c) => (!c.t.liveTuner ? NONE : c.t.liveTuner.absLevel > 0 ? String(c.t.liveTuner.absLevel) : null)}
      active={(c) => aidsActive(c.t).abs}
      title={w.cutting(w.abs)}
      off={w.off}
    />
    <Dial label={w.bias} value={(c) => (c.t.liveTuner ? c.t.liveTuner.brakeBiasPct.toFixed(1) : NONE)} off={w.off} />
    <Dial label={w.engineMap} value={(c) => (c.t.liveTuner ? String(c.t.liveTuner.engineMap) : NONE)} off={w.off} />
  </div>
);

const Blade: React.FC<{
  t: CarTelemetry;
  compound: TireCompound;
  revRange: [number, number];
  showDeltaBar: boolean;
  w: Words;
}> = ({ t, compound, revRange, showDeltaBar, w }) => {
  const revFull = revRange[1];
  const hasErs = t.f12026?.hasErs !== false;
  const led = (i: number) => {
    const lights = (c: HotCtx) => ledsOf(c, revRange);
    return (
      <HotEl
        key={i}
        as="i"
        fields={[
          { to: "class", read: (c) => `block h-2.5 w-[31px] -skew-x-12 ${lights(c).on(i) ? "" : "bg-lc-void/80"}` },
          { to: "style:background-color", read: (c) => (lights(c).on(i) ? lights(c).color(i) : null) },
          { to: "style:box-shadow", read: (c) => (lights(c).on(i) ? ledGlow(lights(c).color(i)) : null) },
        ]}
      />
    );
  };
  return (
    <div role="group" aria-label={w.instrument} data-hud-avoid className="relative h-[132px] w-[1192px] text-lc-chalk">
      {/* Rev lights: two strips that fill from the ends in towards the gear */}
      <div aria-hidden className="absolute right-[calc(50%+62px)] bottom-[87px] flex gap-1">
        {LED_INDEX.map(led)}
      </div>
      <div aria-hidden className="absolute bottom-[87px] left-[calc(50%+72px)] flex flex-row-reverse gap-1">
        {LED_INDEX.map(led)}
      </div>

      <div
        className={`absolute inset-x-0 bottom-0 grid h-20 grid-cols-[238px_150px_152px_112px_152px_162px_226px] [clip-path:polygon(17px_0,100%_0,calc(100%-17px)_100%,0_100%)] ${PLATE}`}
      >
        <TyreCell t={t} compound={compound} w={w} />
        <FuelCell t={t} w={w} />
        <SpeedCell t={t} w={w} />
        <div />
        <DeltaCell showBar={showDeltaBar} w={w} />
        {hasErs ? <EnergyCell t={t} w={w} /> : <RpmCell revFull={revFull} w={w} />}
        <ElectronicsCell w={w} />
      </div>

      {/* The gear: a raised slanted tile, volt, the shift colour at the shift point */}
      <HotEl
        as="div"
        role="img"
        fields={[
          { to: "attr:aria-label", read: (c) => w.gear(gearLabel(c.t.gear)) },
          {
            to: "class",
            read: (c) =>
              `absolute bottom-0 left-1/2 z-[2] -ml-[58px] grid h-[132px] w-[116px] -skew-x-12 place-items-center text-lc-void ${
                atShiftPoint(c.t.rpm, revFull) ? "bg-lc-cyan" : "bg-lc-volt"
              }`,
          },
        ]}
      >
        <HotEl as="b" className="lc-disp -mt-0.5 skew-x-12 text-[116px] leading-none" fields={[{ to: "text", read: (c) => gearLabel(c.t.gear) }]} />
      </HotEl>
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Bottom left: the driver's inputs                                                                                    */
/* ------------------------------------------------------------------------------------------------------------------ */

/** The trace's width (px): the panel comes out as wide as the MFD's in the other corner */
const INPUTS_TRACE_W = 216;

/**
 * Throttle, brake and steering over the last five seconds, the pedal bars beside them (what TC and ABS cut, striped),
 * on a plate: how smooth a controller's triggers and stick really are, which a wheel's force meter cannot say.
 *
 * The pedal bars are hot leaves and are handed in already drawn, so the trace's canvas — which takes a sample on every
 * commit and can only be fed by a render — is the one part of this layout that still renders while driving.
 */
/** What the trace draws, from the commit it is given */
function traceSample(t: CarTelemetry): InputSample {
  const p = pedalsOf(t);
  return { throttle: t.throttle, brake: t.brake, steering: t.steering, steerInput: t.steerInput, throttleOut: p.throttleOut, brakeOut: p.brakeOut };
}

/**
 * The input trace keeps a buffer of its own and draws from it every frame, so with a writer in front of the layout it
 * is handed a sample on each commit and never renders; with none it is rendered with its layout, as before.
 */
const BladeInputs: React.FC<{ pedals: React.ReactNode }> = ({ pedals }) => {
  const { ctx, writer } = useHotCtx();
  const feed = useRef<((sample: InputSample) => void) | null>(null);
  useEffect(() => {
    if (!writer) return;
    return writer.onTick((c) => feed.current?.(traceSample(c.t)));
  }, [writer]);
  return (
    <div className={`px-3.5 pt-2.5 pb-3 ${PLATE}`}>
      <InputTrace frameless width={INPUTS_TRACE_W} feed={feed} sample={traceSample(ctx.t)} steerLockDeg={ctx.t.steerLockDeg} aside={pedals} />
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */

export const BladeHud: React.FC<HudDesignProps> = ({
  t,
  deltaS,
  map,
  compound = "soft",
  revRange,
  scale,
  mfd,
  channels,
  ffb,
  touch,
  lapInvalid,
  towerGaps,
  mapMode,
  leftExtra,
  weather,
  showDeltaBar,
  showTrace,
}) => {
  const layer = useHotLayer({ t, deltaS, lapInvalid });
  const w = useBladeWords();
  const { s, half } = useBladeFit(scale);
  const [leftRef, leftW] = useOwnWidth();
  const inputs = !ffb || Boolean(showTrace);
  const [rightRef, rightW] = useOwnWidth();
  const centre = anchor(s, "bottom center");
  const left = anchor(s, "bottom left");
  const right = anchor(s, "bottom right");
  // A panel in a bottom corner sits beside the blade where there is the room for it at the sizes the player has set
  // (the blade's end slants away from a low panel, so touching widths still leave a gap), else above the blade's bar
  const bladeK = scaleOf(centre);
  const beside = useRef({ left: true, right: true });
  const cornerBottom = (side: "left" | "right", width: number, style: React.CSSProperties) => {
    const spare = half - (BLADE_W / 2) * bladeK - width * scaleOf(style);
    // The panel's width changes when the fonts arrive, which re-renders this with them loaded
    const fontsLoaded = typeof document === "undefined" || document.fonts?.status !== "loading";
    const { beside: on, keep } = cornerBeside(beside.current[side], spare, fontsLoaded);
    beside.current[side] = keep;
    return on ? EDGE : `calc(${EDGE} + ${Math.round(108 * bladeK)}px)`;
  };
  // Drawn out here so the trace's own render never redraws them: they keep themselves up to date
  const pedals = <PedalBars t={t} showFfb={false} showClutch={false} />;

  return (
    <HotHudProvider value={layer}>
    <div className="pointer-events-none absolute inset-0 select-none">
      {/* Top left: the order window, the circuit under it, then the split gaps, damage and lap board */}
      <div className="absolute flex w-[408px] flex-col items-start" style={{ top: EDGE, left: EDGE, ...anchor(s, "top left") }}>
        <BladeOrder t={t} w={w} compound={compound} lapInvalid={lapInvalid} gaps={towerGaps === "leader" ? "leader" : "you"} weather={weather} />
        <BladeMap map={map} t={t} local={mapMode === "local"} label={w.map} className="mt-6 ml-2" />
        {leftExtra ? <div className={`mt-3 flex w-full flex-col gap-2 ${HARD}`}>{leftExtra}</div> : null}
      </div>

      {/* Top right: lap timing. The weather is in the order window's footer, so the shared weather panel is not drawn */}
      <div className="absolute flex w-[392px] flex-col items-end" style={{ top: EDGE, right: EDGE, ...anchor(s, "top right") }}>
        <LapTiming t={t} w={w} />
      </div>

      {/* Bottom left: the driver's inputs without a force-feedback wheel (or with the Input trace setting on), the
          wheel's force meter with one; under the touch controls, their steering pad's */}
      {!touch && (ffb || inputs) ? (
        <div ref={leftRef} className={`absolute flex flex-col items-start gap-2 ${HARD}`} style={{ bottom: cornerBottom("left", leftW, left), left: CORNER_EDGE, ...left }}>
          {inputs ? <BladeInputs pedals={pedals} /> : null}
          {ffb}
        </div>
      ) : null}

      {/* Bottom centre: the blade */}
      <div className="absolute left-1/2 -translate-x-1/2" style={{ bottom: EDGE, ...centre }}>
        <Blade t={t} compound={compound} revRange={revRange} showDeltaBar={showDeltaBar !== false} w={w} />
      </div>

      {/* Bottom right: the MFD (folded to its status line until opened) and the engineering channels */}
      {mfd || channels ? (
        <div ref={rightRef} className={`absolute flex flex-col items-end gap-2 ${HARD}`} style={{ bottom: cornerBottom("right", rightW, right), right: CORNER_EDGE, ...right }}>
          {mfd}
          {channels}
        </div>
      ) : null}
    </div>
    </HotHudProvider>
  );
};
