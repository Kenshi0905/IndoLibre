"use client";

import { getActivePointToPoint } from "@/lib/track-data";
import React, { useMemo, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, PlayerDamageStatus, TireCompound } from "@/types/f1";
import { Badge } from "@/components/ui/Badge";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { FlagIcon, type FlagKind } from "@/components/ui/badges/FlagIcon";
import { Icon } from "@/components/ui/icons/Icon";
import { DeltaBadge, formatDelta } from "@/components/ui/badges/DeltaBadge";
import { useUnits } from "@/lib/settings/ui-prefs";
import {
  atShiftPoint,
  deltaDigits,
  formatDeltaFit,
  formatLapClock,
  formatSpeed,
  formatTemp,
  HUD_GREEN,
  HUD_LOSS,
  HUD_RED,
  HUD_SHIFT,
  NO_TIME,
  speedUnit,
  tyreHeatColor,
} from "../hud-format";
import { anchor, formatOnce, gearLabel, HUD_LBL, hudPartDrawn, InvalidTag, type HudDesignProps } from "./hud-style-parts";
import { HotEl, HotHudProvider, HotSlot, useHotLayer } from "../hot-hud";
import type { HotCtx, HotField } from "../hot-hud-writer";
import { useDisplayLap } from "./third-party-parts";
import { aeroReadout } from "../aero-label";

import { raceClockText } from "@/components/hud/race-clock";
import { PHONE_SCREEN_QUERY } from "@/lib/settings/hud-layouts";
/** A phone in either orientation: narrow, or a landscape screen this short */
const PHONE_QUERY = PHONE_SCREEN_QUERY;

function subscribePhone(onChange: () => void) {
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/** True on a phone-sized screen, where the Phone HUD replaces the chosen style */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}

/**
 * Where race control's notices go under the Phone HUD: under the gear and speed. The in-race HUD and the HUD test page
 * both place them here, and the touch controls keep clear of one notice line at these tops (touch-layout.ts)
 */
export const PHONE_HUD_NOTICES = "landscape:top-[92px] phone:landscape:top-[72px] portrait:top-[216px] phone:portrait:top-[196px]";

/** The Phone HUD's words in the current language, resolved once per language */
function usePhoneWords() {
  const tx = useTranslations("hudStyles.phone");
  const tb = useTranslations("hudStyles.blade");
  const tf = useTranslations("hudStyles.f1Like");
  return useMemo(
    () => ({
      timing: tx("timing"),
      outLap: tx("outLap"),
      /** "Lap 3" on a circuit, "Run 3" on a hill climb */
      lapOrRun: formatOnce((kind: "lap" | "run", lap: number) => tx("lapOrRun", { kind, lap: String(lap) })),
      raceLap: formatOnce((lap: number, total: number) =>
        total ? tx("raceLapOfTotal", { lap: String(lap), total: String(total) }) : tx("raceLap", { lap: String(lap) }),
      ),
      /** The race's length, on the grid */
      raceLaps: formatOnce((laps: number) => tx("raceLaps", { laps: String(laps) })),
      positionOf: formatOnce((position: number, total: number) => tb("positionOf", { position, total })),
      tyres: tx("tyres"),
      tyre: formatOnce((corner: string, temp: string, tread: number) => tx("tyre", { corner, temp, tread })),
      corners: [tb("corners.fl"), tb("corners.fr"), tb("corners.rl"), tb("corners.rr")],
      punctured: tb("punctured"),
      limitsSpoken: formatOnce((count: number, of: number) => tb("limitsSpoken", { count, of })),
      penalty: formatOnce((seconds: number) => tb("penalty", { seconds })),
      damage: formatOnce((pct: number) => tf("damage", { pct })),
      flags: {
        vsc: tb("flags.vsc"),
        vscEnding: tb("flags.vscEnding"),
        yellow: tb("flags.yellow"),
        doubleYellow: tb("flags.doubleYellow"),
        blue: tb("flags.blue"),
      },
    }),
    [tx, tb, tf],
  );
}

type PhoneWords = ReturnType<typeof usePhoneWords>;

/** The flag or VSC the player is under: one at a time, the VSC first */
interface PhoneFlag {
  flag: FlagKind;
  text: string;
  /** The VSC delta, or who is lapping */
  note?: string;
  /** A note that moves with the car (the VSC delta): written into its leaf, not rendered */
  noteRead?: (c: HotCtx) => string;
  /** Background and ink (Tailwind classes) */
  tone: string;
}

/** What race control has on the player: track limits strikes, time penalties and damage */
interface PhoneStatus {
  showLimits: boolean;
  limitCount: number;
  limitOf: number;
  totalPenaltyS: number;
  damage: PlayerDamageStatus | undefined;
  showDamage: boolean;
  hasPuncture: boolean;
  /** Damage bad enough to read in red */
  damageBad: boolean;
}

/** Rev lights: six green, three red, three in the shift colour */
const LEDS = 12;
const ledColor = (i: number) => (i < 6 ? HUD_GREEN : i < 9 ? HUD_RED : HUD_SHIFT);

/**
 * The HUD glass without its backdrop blur, for the tyres: on a phone each blurred panel re-blurs the moving 3D view
 * every frame, and at 74 % void the blur barely shows
 */
const PHONE_GLASS = "border border-white/7 bg-lc-void/74 shadow-lc-pop";

/** Type drawn straight on the scene, without a panel: a dark edge and a soft halo keep it readable over sky or kerbs */
const PHONE_INK = "[text-shadow:0_1px_2px_rgb(0_0_0/0.9),0_0_10px_rgb(0_0_0/0.6)]";

/** The flag pill's colours: caution for a yellow or the VSC, red once the VSC delta runs out, cyan for a blue flag */
const CAUTION = "bg-lc-caution text-lc-void";

function phoneFlag(t: CarTelemetry, w: PhoneWords): PhoneFlag | null {
  const race = t.race;
  if (!race || race.phase !== "racing") return null;
  if (race.vsc) {
    return {
      flag: "doubleYellow",
      text: race.vsc.phase === "ending" ? w.flags.vscEnding : w.flags.vsc,
      note: formatDeltaFit(race.vsc.deltaS, 1),
      noteRead: (c) => {
        const vsc = c.t.race?.vsc;
        return vsc ? formatDeltaFit(vsc.deltaS, 1) : "";
      },
      tone: race.vsc.deltaS < -0.5 ? "bg-lc-loss text-lc-chalk" : CAUTION,
    };
  }
  if (race.doubleYellow) return { flag: "doubleYellow", text: w.flags.doubleYellow, tone: CAUTION };
  if (race.yellow) return { flag: "yellow", text: w.flags.yellow, tone: CAUTION };
  if (race.blueFlag) return { flag: "blue", text: w.flags.blue, note: race.blueFlag, tone: "bg-lc-cyan text-lc-void" };
  return null;
}

function phoneStatus(t: CarTelemetry): PhoneStatus {
  const race = t.race;
  const limits = t.trackLimits;
  const playerRow = race?.standings.find((s) => s.isPlayer);
  const damage = race?.damage ?? t.practiceDamage;
  const hasPuncture = Boolean(damage?.punctured.some(Boolean));
  return {
    showLimits: Boolean(limits && (race || limits.warnings > 0 || limits.penaltyS > 0)),
    limitCount: limits ? limits.warnings : 0,
    limitOf: limits ? Math.max(1, limits.strikesPerPenalty) : 0,
    totalPenaltyS: Math.max(limits?.penaltyS ?? 0, playerRow?.penaltyS ?? 0),
    damage,
    showDamage: Boolean(damage && (damage.terminal || hasPuncture || damage.overall >= 0.08)),
    hasPuncture,
    damageBad: Boolean(damage && (damage.terminal || hasPuncture || damage.overall >= 0.45)),
  };
}

/** The flag or VSC as a solid pill in the flag's colour: its icon, its name, and its note */
const FlagPill: React.FC<{ flag: PhoneFlag }> = ({ flag }) => (
  <div
    role="status"
    className={`lc-mono flex min-w-[112px] items-center justify-between gap-1.5 rounded-lc-nub px-1.5 py-1 text-[11px] leading-none font-extrabold tracking-[0.08em] uppercase ${flag.tone}`}
  >
    <span className="flex min-w-0 items-center gap-1">
      <FlagIcon flag={flag.flag} size={13} />
      <span className="truncate">{flag.text}</span>
    </span>
    {flag.noteRead ? (
      <HotEl className="lc-data shrink-0 tracking-normal" fields={[{ to: "text", read: flag.noteRead }]} />
    ) : flag.note ? (
      <span className="lc-data shrink-0 tracking-normal">{flag.note}</span>
    ) : null}
  </div>
);

/** Track limits strikes (icon, count, a pip per strike), time penalties and damage, each only while there is something to say */
const StatusChips: React.FC<{ s: PhoneStatus; w: PhoneWords }> = ({ s, w }) => {
  if (!s.showLimits && s.totalPenaltyS <= 0 && !s.showDamage) return null;
  const pct = Math.round((s.damage?.overall ?? 0) * 100);
  return (
    <div className={`flex items-center gap-2 rounded-lc-nub px-1.5 py-1 [text-shadow:none] ${PHONE_GLASS}`}>
      {s.showLimits ? (
        <span className="inline-flex items-center gap-1" aria-label={w.limitsSpoken(s.limitCount, s.limitOf)}>
          <Icon name="trackLimits" size="xs" className={`size-3 ${s.limitCount > 0 ? "text-lc-caution" : "text-lc-slate"}`} />
          <span className={`lc-data text-[11px] leading-none ${s.limitCount > 0 ? "text-lc-caution" : "text-lc-chalk"}`}>
            {s.limitCount}/{s.limitOf}
          </span>
          {s.limitOf <= 6 ? (
            <span aria-hidden className="flex gap-0.5">
              {Array.from({ length: s.limitOf }, (_, i) => (
                <i key={i} className={`block size-1.5 rounded-[1px] ${i < s.limitCount ? "bg-lc-caution" : "bg-white/20"}`} />
              ))}
            </span>
          ) : null}
        </span>
      ) : null}
      {s.totalPenaltyS > 0 ? (
        <span className="inline-flex items-center gap-0.5 text-lc-loss">
          <Icon name="penalty" size="xs" className="size-3" />
          <span className="lc-data text-[11px] leading-none">{w.penalty(s.totalPenaltyS)}</span>
        </span>
      ) : null}
      {s.showDamage ? (
        <span className={`inline-flex items-center gap-0.5 ${s.damageBad ? "text-lc-loss" : "text-lc-caution"}`} aria-label={w.damage(pct)}>
          <Icon name={s.hasPuncture ? "puncture" : "damage"} size="xs" className="size-3" />
          <span className="lc-data text-[11px] leading-none">{pct}%</span>
        </span>
      ) : null}
    </div>
  );
};

/** The corners as the telemetry lists them: front left, front right, rear left, rear right */
const CORNERS = [0, 1, 2, 3] as const;

/**
 * The tyres (#288): each temperature in the colour of its heat (a flat one red, with the
 * puncture mark), then the compound and the most worn tyre's tread
 */
/** The tread left on the most worn tyre (%), as the chip under the compound shows it */
const treadOf = (t: CarTelemetry, i: number): number => Math.max(0, Math.min(100, Math.round(100 - (t.tireWearPct[i] ?? 0))));
const leastTread = (t: CarTelemetry): number => Math.min(treadOf(t, 0), treadOf(t, 1), treadOf(t, 2), treadOf(t, 3));
const tyreRange = (t: CarTelemetry): readonly [number, number] => t.tireOptimalTempC ?? ([85, 105] as const);

const PhoneTyres: React.FC<{ t: CarTelemetry; compound: TireCompound; w: PhoneWords; s: PhoneStatus }> = ({ t, compound, w, s }) => {
  const units = useUnits();
  const corner = (i: number): readonly HotField[] => [
    { to: "text", read: (c: HotCtx) => formatTemp(c.t.tireTempsC[i] ?? 0, units) },
    { to: "style:color", read: (c: HotCtx) => tyreHeatColor(c.t.tireTempsC[i] ?? 0, tyreRange(c.t)) },
    { to: "attr:aria-label", read: (c: HotCtx) => w.tyre(w.corners[i], formatTemp(c.t.tireTempsC[i] ?? 0, units), treadOf(c.t, i)) },
  ];
  const tread: readonly HotField[] = [
    { to: "class", read: (c: HotCtx) => `lc-data text-[10px] leading-none ${leastTread(c.t) < 25 ? "text-lc-loss" : leastTread(c.t) < 50 ? "text-lc-caution" : "text-lc-fog"}` },
    { to: "text", read: (c: HotCtx) => `${leastTread(c.t)}%` },
  ];
  return (
    <section role="group" aria-label={w.tyres} className={`flex items-center gap-2 rounded-lc-row px-2 py-1.5 ${PHONE_GLASS}`}>
      <div className="grid grid-cols-2 gap-x-2 gap-y-0.5">
        {CORNERS.map((i) => {
          // The damage lists its corners FR, FL, RR, RL; the temperatures go FL, FR, RL, RR
          const flat = Boolean(s.damage?.punctured?.[i ^ 1]);
          return flat ? (
            <span
              key={i}
              aria-label={`${w.corners[i]}: ${w.punctured}`}
              className="lc-data w-[28px] text-[11px] leading-none"
              style={{ color: HUD_LOSS }}
            >
              <Icon name="puncture" size="xs" className="size-3" />
            </span>
          ) : (
            <HotEl key={i} className="lc-data w-[28px] text-[11px] leading-none" fields={corner(i)} />
          );
        })}
      </div>
      <span className="flex flex-col items-center gap-0.5">
        <CompoundGlyph compound={compound} size={13} />
        <HotEl fields={tread} />
      </span>
    </section>
  );
};

/**
 * How far the tyres go down per 100 % of HUD size over 100 % (px): the position's height (60 px on a tablet, 51 on a
 * phone) and half the tyres' own (39 px), each grown by that much
 */
const TYRES_DROP = 80;

/** As wide as a delta, in its place, before there is a lap to compare with: the column never jumps when one comes */
const DELTA_BOX = "w-17 justify-center phone:w-15";

/**
 * Phone: one HUD for small screens, after the mobile racers, in large type drawn straight on the scene with no glass.
 * Everything lives along the top edge so the thumbs on the steering pad and pedals never cover it: the position and
 * lap top-left under the touch pause / camera buttons, the gear, speed, rev lights and ERS top-centre (under the
 * corners on a screen stood up), the running lap and the delta top-right, with the flag as a solid pill and track
 * limits, penalties and damage as icons with a number under them. The delta always shows: a blank badge until there
 * is a lap to compare with, and the invalid tag beside it on a cut lap. It sits in the HUD's safe frame, so its offsets
 * start where a notch or the Dynamic Island ends. The tyres sit under the position (under the notices on a phone
 * stood up), clear of the touch controls at any size and height; a player can hide them in the layout editor.
 */
export const PhoneHud: React.FC<HudDesignProps> = ({ t, deltaS, revRange, scale, touch, lapInvalid, compound = "medium" }) => {
  // The driving numbers below are written straight into their leaves at the telemetry's rate (hot-hud.tsx); everything
  // else on this layout moves rarely enough to render
  const layer = useHotLayer({ t, deltaS, lapInvalid });
  const race = t.race;
  const [revStart, revFull] = revRange;
  const litOf = (rpm: number) => Math.round(Math.min(1, Math.max(0, (rpm - revStart) / (revFull - revStart))) * LEDS);
  const shiftOf = (rpm: number) => atShiftPoint(rpm, revFull);
  const hasErs = t.f12026?.hasErs ?? true;
  // DRS or X-mode open: the touch Aero button rings it too, but a controller hides the touch controls
  const aero = aeroReadout(t);
  const units = useUnits();
  const w = usePhoneWords();
  const lap = useDisplayLap(t);
  const flag = phoneFlag(t, w);
  const status = phoneStatus(t);
  const gearFields: readonly HotField[] = [
    { to: "class", read: (c) => `lc-disp text-[58px] leading-[0.8] transition-colors duration-75 phone:text-[44px] ${shiftOf(c.t.rpm) ? "text-lc-cyan" : "text-lc-volt"}` },
    { to: "text", read: (c) => gearLabel(c.t.gear) },
  ];
  const ledFields = (i: number): readonly HotField[] => [
    { to: "style:background-color", read: (c) => (shiftOf(c.t.rpm) ? HUD_SHIFT : i < litOf(c.t.rpm) ? ledColor(i) : "var(--color-lc-titanium)") },
  ];
  const clockFields: readonly HotField[] = [
    { to: "class", read: (c) => `lc-data text-[24px] leading-none phone:text-[19px] ${PHONE_INK} ${c.lapInvalid ? "text-lc-loss" : "text-lc-chalk"}` },
    { to: "text", read: (c) => formatLapClock(c.t) },
  ];
  // On the grid the race's length, as Blade gives it
  const gridLaps = race && race.phase === "lights" && race.totalLaps ? race.totalLaps : 0;
  // A timed race: its time left instead, on the grid too
  const lapText = race
    ? (raceClockText(race) ??
      (gridLaps
        ? w.raceLaps(gridLaps)
        : w.raceLap(lap, race.totalLaps ?? 0)))
    : t.outLap
      ? w.outLap
      : w.lapOrRun(getActivePointToPoint() ? "run" : "lap", lap);

  return (
    <HotHudProvider value={layer}>
    <div className="pointer-events-none absolute inset-0 select-none">
      {/* Top-left, under the touch pause / camera buttons: the position, then the lap (the lap alone outside a race).
          The race's laps read in their language's direction ("5 لفات"), the lap of the race left to right */}
      <div className={`absolute flex flex-col items-start gap-1.5 ${PHONE_INK}`} style={{ top: touch ? 64 : 12, left: touch ? 16 : 12, ...anchor(scale, "top left") }}>
        {race ? (
          <span className="lc-disp text-[52px] leading-[0.8] text-lc-chalk phone:text-[42px]" aria-label={w.positionOf(race.position, race.standings.length)}>
            P{race.position}
            <span className="text-[22px] text-lc-fog phone:text-[18px]">/{race.standings.length}</span>
          </span>
        ) : null}
        <span
          className={race ? "lc-mono text-[12px] leading-none font-bold tracking-[0.1em] text-lc-chalk uppercase phone:text-[11px]" : "lc-disp text-[30px] leading-none text-lc-chalk phone:text-[24px]"}
          dir={gridLaps ? "auto" : undefined}
        >
          {lapText}
        </span>
      </div>

      {/* Tyres (shown unless the player hides them, #288): under the position; on a phone stood up with the touch controls,
          where they would reach the gear, under the notice line. Above HUD size 100 % they go down as the position grows
          down over them (it grows from its top, they from their middle) */}
      {hudPartDrawn("center left") ? (
        <div
          className={`absolute ${touch ? "top-[136px] phone:top-[124px] phone:portrait:top-[252px]" : "top-[84px] phone:top-[72px]"}`}
          style={{ left: touch ? 16 : 12, marginTop: Math.max(0, (scale ?? 1) - 1) * TYRES_DROP, ...anchor(scale, "center left") }}
        >
          <PhoneTyres t={t} compound={compound} w={w} s={status} />
        </div>
      ) : null}

      {/* Top-centre (under the corners on a screen stood up): the gear, the speed, the rev lights and the ERS store */}
      <div className="absolute left-1/2 -translate-x-1/2 portrait:top-[132px] landscape:top-3" style={anchor(scale, "top center")}>
        <div className={`relative flex w-[168px] flex-col gap-1 phone:w-[140px] ${PHONE_INK}`}>
          {/* Beside the speed, outside the block, so the block keeps its size for the touch keep-outs */}
          {aero.open ? (
            <Badge tone="info" variant="solid" size="hud" icon="drsOpen" aria-label={aero.label} className="absolute top-1 left-full ms-1.5 [text-shadow:none]" />
          ) : null}
          <div className="flex items-end justify-center gap-2.5">
            <HotEl fields={gearFields} />
            <span className="flex items-baseline gap-1">
              <HotEl className="lc-data text-[32px] leading-[0.85] tracking-[-0.02em] text-lc-chalk phone:text-[26px]" fields={[{ to: "text", read: (c) => formatSpeed(c.t.speedKmh, units) }]} />
              <span className={`${HUD_LBL} text-lc-fog`}>{speedUnit(units)}</span>
            </span>
          </div>
          <div className="flex gap-0.75" aria-hidden>
            {Array.from({ length: LEDS }, (_, i) => (
              <HotEl key={i} className="h-1.5 flex-1 rounded-full shadow-[0_0_0_1px_rgb(0_0_0/0.45)] phone:h-1" fields={ledFields(i)} />
            ))}
          </div>
          {hasErs ? (
            <div className="flex items-center gap-1" aria-hidden>
              {/* The motor's lamp lights when it deploys: a drawing, so this one small part renders on that change */}
              <HotSlot keys={(c) => [c.t.mgukPowerKw > 0]}>
                {(c) => <Icon name="ers" size="xs" className={`size-3 shrink-0 ${c.t.mgukPowerKw > 0 ? "text-lc-info" : "text-lc-slate"}`} />}
              </HotSlot>
              <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-white/15">
                <HotEl className="absolute inset-y-0 left-0 rounded-full bg-lc-info" fields={[{ to: "style:width", read: (c) => `${c.t.ersBatteryPercent}%` }]} />
              </span>
            </div>
          ) : null}
        </div>
      </div>

      {/* Top-right: the running lap and the delta, then the flag and whatever race control has on the player. As wide
          as the lap toast's chip, which tucks under it on a phone held sideways (LapSummary) */}
      <section
        aria-label={w.timing}
        data-phone-timing=""
        className="absolute flex w-[176px] flex-col items-end gap-1.5 landscape:w-[196px] phone:w-[160px] phone:gap-1"
        style={{ top: 12, right: 12, ...anchor(scale, "top right") }}
      >
        <HotEl fields={clockFields} />
        <span className="flex items-center gap-1.5">
          {layer.ctx.lapInvalid ? <InvalidTag /> : null}
          {/* The delta badge is a drawing (its arrow and its tone turn with the gap): it renders when the time it shows
              moves, and not on a commit that leaves it where it was */}
          <HotSlot keys={(c) => [c.deltaS === null ? "" : formatDelta(Math.max(-999.9, Math.min(999.9, c.deltaS)), deltaDigits(c.deltaS))]}>
            {(c) =>
              c.deltaS === null ? (
                // The other layouts' blank time, in a level delta's neutral badge; nothing to say aloud yet
                <span aria-hidden className="inline-flex">
                  <Badge tone="neutral" variant="solid" size="sm" className={`lc-mono tabular-nums ${DELTA_BOX}`}>
                    {NO_TIME}
                  </Badge>
                </span>
              ) : (
                // As wide as an ordinary delta however far off the lap is ("+41.84", "+123.4"): fewer decimals, never a held 9.999
                <DeltaBadge seconds={Math.max(-999.9, Math.min(999.9, c.deltaS))} digits={deltaDigits(c.deltaS)} size="sm" variant="solid" className={DELTA_BOX} />
              )
            }
          </HotSlot>
        </span>
        {flag ? <FlagPill flag={flag} /> : null}
        <StatusChips s={status} w={w} />
      </section>
    </div>
    </HotHudProvider>
  );
};
