"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, RaceControlFeedMessage, TrackLimitsStatus } from "@/types/f1";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import { FlagIcon } from "@/components/ui/badges/FlagIcon";
import { useUnits } from "@/lib/settings/ui-prefs";
import { HEIGHT_LABEL, heightIn, SPEED_LABEL, speedIn } from "@/lib/settings/units";
import { localizeRaceControlMessage, type RaceControlTranslate } from "../race-control-i18n";
import { BannerQueue, bannerItems, type BannerItem, type BannerView } from "../gt-sim-data";
import { formatOnce } from "./hud-style-parts";
import { PLATE, SLANT_RIGHT, TONE_FILL, VAL, type GtSimWords } from "./GtSimParts";

/**
 * The ACC-Like layout's race-message banner (top centre, under the session bar), laid out as a GT3 sim's race screen:
 * one line for race control, a short tag with its icon on the left and the call beside it. Flags, the VSC, a place or
 * time to give back, track-limits calls, penalties, blue flags, the box call and a required stop, from the same
 * readings the game's own banner and race feed get. Messages queue (gt-sim-data.ts `BannerQueue`): each has the line
 * for a few seconds, the most important first, and a standing flag comes back after them.
 */

export const BANNER_H = 34;
export const BANNER_W = 460;

const EMPTY: BannerView = { current: null, waiting: 0, nextChangeMs: null };

type Kind = RaceControlFeedMessage["kind"];
type LimitsKind = NonNullable<TrackLimitsStatus["message"]>["kind"];

const FEED_ICON: Record<Kind, IconName> = {
  yellow: "warning",
  green: "success",
  investigation: "search",
  penalty: "penalty",
  warning: "warning",
  nfa: "info",
  retired: "damage",
  info: "info",
};

const LIMITS_ICON: Record<LimitsKind, IconName> = {
  warning: "warning",
  final_warning: "warning",
  penalty: "penalty",
  disqualified: "penalty",
  lap_invalid: "trackLimits",
  cleared: "success",
  no_advantage: "info",
};

/** The banner's words: the game's own race-control, race-feed and pit words, resolved once per language */
function useBannerWords() {
  const rc = useTranslations("hud.raceControlBanner");
  const feed = useTranslations("hud.raceIncidentFeed");
  const feedMsg = useTranslations("hud.raceIncidentFeed.messages");
  const pit = useTranslations("hud.pit");
  return useMemo(() => {
    const translateMsg: RaceControlTranslate = (key, values) => (values ? feedMsg(key, values) : feedMsg(key));
    return {
      translateMsg,
      decisions: {
        warning: rc("decisions.warning"),
        final_warning: rc("decisions.finalWarning"),
        penalty: rc("decisions.penalty"),
        disqualified: rc("decisions.disqualified"),
        lap_invalid: rc("decisions.lapInvalid"),
        cleared: rc("decisions.cleared"),
        no_advantage: rc("decisions.noAdvantage"),
      } satisfies Record<LimitsKind, string>,
      calls: {
        yellow: feed("calls.yellow"),
        green: feed("calls.green"),
        warning: feed("calls.warning"),
        investigation: feed("calls.investigation"),
        penalty: feed("calls.penalty"),
        nfa: feed("calls.noAction"),
        retired: feed("calls.out"),
        info: feed("calls.raceControl"),
      } satisfies Record<Kind, string>,
      toCar: formatOnce((code: string) => rc("giveBack.toCar", { code })),
      dropTo: formatOnce((position: number) => rc("giveBack.dropTo", { position })),
      giveTime: formatOnce((seconds: string) => rc("giveBack.time", { seconds })),
      slowDown: rc("giveBack.slowDown"),
      underYellow: rc("giveBack.underYellow"),
      illegalOvertake: rc("giveBack.illegalOvertake"),
      trackLimits: rc("offTrack.trackLimits"),
      offTrack: rc("offTrack.offTrack"),
      underReview: rc("offTrack.underReview"),
      vsc: feed("vsc.tag"),
      vscEnding: feed("vsc.ending"),
      vscSlowDown: feed("vsc.slowDown"),
      vscSlowToTarget: feed("vsc.slowToTarget"),
      vscPrepare: feed("vsc.prepareForGreen"),
      vscNoOvertaking: feed("vsc.noOvertaking"),
      blue: feed("flag.blue"),
      yellow: feed("flag.yellow"),
      doubleYellow: feed("flag.doubleYellow"),
      yellowCue: feed("flag.yellowCue"),
      doubleYellowCue: feed("flag.doubleYellowCue"),
      letThrough: formatOnce((code: string) => feed("flag.letThrough", { code })),
      yieldNow: formatOnce((code: string) => feed("flag.yieldNow", { code })),
      lappedAhead: feed("flag.lappedAhead"),
      boxBox: pit("boxBox"),
      approach: formatOnce((limit: number) => pit("approach", { limit })),
      approachIn: formatOnce((side: string, distance: string) => pit("approachIn", { side, distance })),
      approachSide: formatOnce((side: string) => pit("approachSide", { side })),
      limiterKey: formatOnce((key: string) => pit("limiterKey", { key })),
      stopsPill: formatOnce((made: number, required: number) => pit("stopsPill", { made, required })),
      stopRequired: formatOnce((remaining: number) => pit("stopRequired", { remaining })),
    };
  }, [rc, feed, feedMsg, pit]);
}

type BannerWords = ReturnType<typeof useBannerWords>;

/**
 * The banner's queue, run when what race control has out changes and when a message's turn ends, never per frame:
 * the live numbers on show (the VSC delta, the time to give a place back) are read as the banner draws
 */
function useBannerView(t: CarTelemetry): BannerView {
  const tl = t.trackLimits;
  const race = t.race;
  const pit = t.pit;
  const feed = race?.raceControl;
  const items = useMemo(
    () => bannerItems({ trackLimits: tl, offTrack: t.offTrack, race, pit }),
    // What changes the calls, not the numbers that change every frame
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      Boolean(tl),
      tl?.message?.atMs,
      tl?.message?.kind,
      tl?.pending?.stage,
      t.offTrack,
      race?.phase,
      race?.totalLaps,
      race?.lap,
      race?.yellow,
      race?.raceFlag?.kind,
      race?.doubleYellow,
      race?.blueFlag,
      race?.blueFlagWarn,
      race?.lappedAhead,
      Boolean(race?.vsc),
      race?.giveBack?.code,
      feed?.[0]?.id,
      feed?.[1]?.id,
      pit?.phase,
      pit?.stopsMade,
      pit?.stopsRequired,
    ],
  );
  const queue = useMemo(() => new BannerQueue(4000, 15_000), []);
  const runId = t.runId ?? 0;
  const run = useRef(runId);
  const [view, setView] = useState<BannerView>(EMPTY);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (run.current !== runId) {
      run.current = runId;
      queue.clear();
    }
    const now = performance.now();
    const v = queue.update(now, items);
    setView(v);
    if (v.nextChangeMs === null) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), Math.max(16, v.nextChangeMs - now + 8));
    return () => window.clearTimeout(id);
  }, [items, tick, queue, runId]);
  return view;
}

/** The strikes towards the next track-limits step: hard squares, filled and outlined (never colour alone) */
const Pips: React.FC<{ status: TrackLimitsStatus }> = ({ status }) => {
  if (status.strikesPerPenalty <= 0) return null;
  if (status.ladder?.scoring === "weighted_pts") {
    return (
      <span className={`${VAL} text-[13px] text-lc-caution`}>
        {status.warnings.toFixed(2)}/{status.ladder.pointsAllowed.toFixed(1)}
      </span>
    );
  }
  const n = Math.floor(status.warnings);
  return (
    <span aria-hidden className="flex gap-1">
      {Array.from({ length: status.strikesPerPenalty }, (_, i) => (
        <i key={i} className={`block size-2 ${i < n ? "bg-lc-caution" : "inset-ring-[1.5px] inset-ring-lc-keyline"}`} />
      ))}
    </span>
  );
};

/** What one call shows: its tag (icon and word), the line beside it, and on the right a live reading or a meter */
function Call({ item, t, b, limiterKey }: { item: BannerItem; t: CarTelemetry; b: BannerWords; limiterKey?: string }) {
  const units = useUnits();
  const race = t.race;
  const tl = t.trackLimits;
  let icon: React.ReactNode = null;
  let tag = "";
  let text: string = item.text ?? "";
  let detail = item.detail;
  let right: React.ReactNode = null;
  let bar: number | null = null;
  let tone = item.tone;
  switch (item.kind) {
    case "giveBack": {
      const pending = tl?.pending?.stage === "give_back" ? tl.pending : null;
      const yellow = !pending ? race?.giveBack : undefined;
      icon = yellow ? <FlagIcon flag={yellow.double ? "doubleYellow" : "yellow"} size={14} /> : <Icon name={pending?.giveBackPosition != null ? "overtake" : "trackLimits"} size="xs" />;
      tag = yellow ? b.underYellow : pending?.giveBackPosition != null ? b.illegalOvertake : b.trackLimits;
      text = yellow
        ? b.toCar(yellow.code)
        : pending?.giveBackPosition != null
          ? b.dropTo(pending.giveBackPosition)
          : pending?.gainS != null
            ? b.giveTime(pending.gainS.toFixed(2))
            : b.slowDown;
      const left = pending?.remainingS ?? yellow?.remainingS ?? 0;
      bar = pending?.progress ?? yellow?.progress ?? 0;
      right = <span className={`${VAL} text-[13px] text-lc-caution`}>{left.toFixed(1)} s</span>;
      break;
    }
    case "vsc": {
      const vsc = race?.vsc;
      const danger = Boolean(vsc && vsc.deltaS < -0.5);
      tone = danger ? "loss" : "caution";
      icon = <FlagIcon flag="doubleYellow" size={14} />;
      tag = vsc?.phase === "ending" ? b.vscEnding : b.vsc;
      text = danger ? b.vscSlowDown : vsc && vsc.graceS > 0 ? b.vscSlowToTarget : vsc?.phase === "ending" ? b.vscPrepare : b.vscNoOvertaking;
      if (vsc) {
        right = (
          <span className={`${VAL} text-[15px] ${vsc.deltaS < 0 ? "text-lc-loss" : "text-lc-gain"}`}>
            {vsc.deltaS >= 0 ? "+" : "−"}
            {Math.abs(vsc.deltaS).toFixed(2)}
          </span>
        );
      }
      break;
    }
    case "blueWarn":
    case "blue":
      icon = <FlagIcon flag="blue" size={14} />;
      tag = b.blue;
      text = item.kind === "blueWarn" ? b.yieldNow(item.code ?? "") : b.letThrough(item.code ?? "");
      break;
    case "yellow":
    case "doubleYellow":
      icon = <FlagIcon flag={item.kind} size={14} />;
      tag = item.kind === "doubleYellow" ? b.doubleYellow : b.yellow;
      text = item.kind === "doubleYellow" ? b.doubleYellowCue : b.yellowCue;
      break;
    case "limits": {
      const k = item.limitsKind ?? "warning";
      icon =
        k === "final_warning" || k === "disqualified" ? <FlagIcon flag={k === "disqualified" ? "black" : "blackWhite"} size={14} /> : <Icon name={LIMITS_ICON[k]} size="xs" />;
      tag = b.decisions[k];
      if (race && tl && (k === "warning" || k === "final_warning" || k === "penalty")) right = <Pips status={tl} />;
      break;
    }
    case "review":
      icon = <Icon name="trackLimits" size="xs" />;
      tag = b.trackLimits;
      text = t.offTrack ? b.offTrack : b.underReview;
      if (race && tl) right = <Pips status={tl} />;
      break;
    case "feed": {
      const k = item.feedKind ?? "info";
      icon = k === "yellow" ? <FlagIcon flag={item.text === "Double yellow" ? "doubleYellow" : "yellow"} size={14} /> : k === "green" ? <FlagIcon flag="green" size={14} /> : <Icon name={FEED_ICON[k]} size="xs" />;
      tag = b.calls[k];
      const localized = localizeRaceControlMessage({ text: item.text ?? "", detail: item.detail }, b.translateMsg);
      text = localized.text;
      detail = localized.detail;
      break;
    }
    case "boxCall": {
      const pit = t.pit;
      icon = <Icon name="pitLane" size="xs" />;
      tag = b.boxBox;
      const side = pit?.entrySide;
      const ahead = pit?.entryM ? Math.round(heightIn(pit.entryM, units.speed) / 10) * 10 : 0;
      text = side
        ? ahead > 0
          ? b.approachIn(side, `${ahead} ${HEIGHT_LABEL[units.speed]}`)
          : b.approachSide(side)
        : b.approach(Math.round(speedIn(pit?.limitKmh ?? 80, units.speed)));
      // The limiter's key, as the shared pit panel names it on the way in
      if (limiterKey) detail = b.limiterKey(limiterKey);
      if (side && pit) {
        right = (
          <span className={`${VAL} text-[12px] text-lc-fog`}>
            {Math.round(speedIn(pit.limitKmh, units.speed))} {SPEED_LABEL[units.speed]}
          </span>
        );
      }
      break;
    }
    case "pitWindow": {
      const pit = t.pit;
      icon = <Icon name="pitLane" size="xs" />;
      tag = pit ? b.stopsPill(pit.stopsMade, pit.stopsRequired) : "";
      text = b.stopRequired(item.stops ?? 1);
      break;
    }
    case "lapped":
      icon = <Icon name="overtake" size="xs" />;
      tag = b.lappedAhead;
      text = item.code ?? "";
      break;
  }
  const bad = tone === "loss";
  return (
    <>
      <span className={`flex h-full shrink-0 items-center gap-1.5 pr-4 pl-2.5 ${SLANT_RIGHT} ${TONE_FILL[tone]}`}>
        {icon}
        <span className="lc-mono text-[11px] leading-none font-extrabold tracking-[0.08em] whitespace-nowrap uppercase">{tag}</span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-[3px] px-3">
        <span className="lc-title truncate text-[14px] leading-none text-lc-chalk">{text}</span>
        {detail ? <span className="lc-mono truncate text-[9px] leading-none font-bold tracking-[0.1em] text-lc-slate uppercase">{detail}</span> : null}
      </span>
      {right ? <span className="flex shrink-0 items-center pr-3">{right}</span> : null}
      {bar !== null ? (
        <i aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] bg-lc-titanium">
          <i className="absolute inset-0 origin-left bg-lc-caution" style={{ transform: `scaleX(${Math.max(0, Math.min(1, bar)).toFixed(3)})` }} />
        </i>
      ) : null}
      {bad ? <i aria-hidden className="absolute inset-0 inset-ring inset-ring-lc-loss/70" /> : null}
    </>
  );
}

/** The banner: drawn only while it has something to say (its slot under the session bar stays clear otherwise) */
export const RaceBanner: React.FC<{ t: CarTelemetry; w: GtSimWords; limiterKey?: string; maxW?: number }> = ({ t, w, limiterKey, maxW }) => {
  const b = useBannerWords();
  const view = useBannerView(t);
  const item = view.current;
  if (!item) return null;
  const urgent = item.tone === "loss" || item.tone === "caution";
  return (
    <div
      role={urgent ? "alert" : "status"}
      aria-label={w.messages}
      className={`relative flex h-[34px] w-[460px] max-w-full items-stretch overflow-hidden ${PLATE}`}
      style={maxW ? { maxWidth: maxW } : undefined}
    >
      <Call key={item.key} item={item} t={t} b={b} limiterKey={limiterKey} />
      {view.waiting > 0 ? <span className={`${VAL} flex shrink-0 items-center bg-lc-titanium px-2 text-[11px] text-lc-fog`}>+{view.waiting}</span> : null}
    </div>
  );
};
