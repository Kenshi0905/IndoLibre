"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, RecoveryTelemetry, StartClutchControl } from "@/types/f1";
import { RECOVERY_EVENT, type RecoveryAction } from "@/lib/sim/immobile-car";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import { ClutchPrompt, StallCue } from "./LaunchCue";
import { HUD_GLASS, HUD_LBL } from "./hud-format";
import { usePhoneLayout } from "./styles/PhoneHud";
import { SkinBanner, skinCss, SkinTag, useHudSkin } from "./styles/third-party-skin";

const ask = (action: RecoveryAction) => window.dispatchEvent(new CustomEvent(RECOVERY_EVENT, { detail: action }));

const CAUSE_ICON: Record<RecoveryTelemetry["cause"], IconName> = {
  damage: "damage",
  fuel: "fuel",
  stalled: "warning",
  stuck: "warning",
  off_road: "warning",
};

/** A control as its key cap or button glyph, or its name */
const Control: React.FC<{ control: StartClutchControl }> = ({ control }) =>
  "name" in control ? <span className="lc-mono text-[11px] whitespace-nowrap uppercase">{control.name}</span> : <ClutchPrompt control={control} />;

/**
 * One way out: a button for the pointer and the touch screen, with the control to hold on the device the player
 * drives with and a bar that fills as it is held
 */
const Way: React.FC<{
  action: RecoveryAction;
  label: string;
  hold: number;
  control?: StartClutchControl;
  plus?: StartClutchControl;
  danger?: boolean;
  holdWord: string;
}> = ({ action, label, hold, control, plus, danger = false, holdWord }) => (
  <span className="relative inline-flex">
    <Button
      size="sm"
      variant={danger ? "danger" : "secondary"}
      tabIndex={-1}
      className="pointer-events-auto"
      onClick={(e) => {
        // Never the focus: Space and Enter stay the car's
        e.currentTarget.blur();
        ask(action);
      }}
    >
      {control ? (
        <span className="inline-flex items-center gap-1">
          <span className="lc-mono text-[10px] uppercase opacity-80">{holdWord}</span>
          {plus ? (
            <>
              <Control control={plus} />
              <span aria-hidden>+</span>
            </>
          ) : null}
          <Control control={control} />
        </span>
      ) : null}
      <span className="whitespace-nowrap">{label}</span>
    </Button>
    <span aria-hidden className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 overflow-hidden rounded-full">
      <span className={`block h-full ${danger ? "bg-lc-loss" : "bg-lc-volt"}`} style={{ width: `${Math.round(Math.min(1, Math.max(0, hold)) * 100)}%` }} />
    </span>
  </span>
);

/**
 * The car cannot move: why, in plain words, and the two ways out (playtest, Dec 2026: cars that would not drive after
 * a crash with no word of why, one left on the racing line for three races). A tow to the pits and retiring from the
 * race, each with the control to hold on the device the player drives with, and as buttons for the pointer and the
 * touch screen. A stalled engine gets its restart first (the manual start's cue, `StallCue`), the ways out once it has
 * stayed stalled. While the tow is under way it counts it down.
 *
 * In the notice column whatever the HUD's "Race messages" setting says, and with the HUD hidden: without it the
 * player has a car that does nothing. `compact` (the HUD's slim notices, the phone) leaves the explanation out.
 */
export const RecoveryPrompt: React.FC<{
  t: CarTelemetry;
  /** False where the HUD is not the driver's (a replay, watching) */
  active: boolean;
  compact?: boolean;
}> = ({ t, active, compact = false }) => {
  const skin = useHudSkin();
  const phone = usePhoneLayout();
  const tx = useTranslations("hud.recoveryPrompt");
  const L = useMemo(
    () => ({
      title: {
        damage: tx("title.damage"),
        fuel: tx("title.fuel"),
        stalled: tx("title.stalled"),
        stuck: tx("title.stuck"),
        off_road: tx("title.offRoad"),
      },
      detail: {
        collision: tx("detail.collision"),
        wall_impact: tx("detail.wallImpact"),
        suspension: tx("detail.suspension"),
        damage: tx("detail.damage"),
        fuel: tx("detail.fuel"),
        stuck: tx("detail.stuck"),
        off_road: tx("detail.offRoad"),
      },
      hold: tx("hold"),
      retire: tx("retire"),
      retireConfirm: tx("retireConfirm"),
      retireAsk: tx("retireAsk"),
      towTitle: tx("towTitle"),
    }),
    [tx],
  );
  const r = t.recovery;
  const towS = r?.towing ? Math.ceil(r.towing.leftS) : r?.tow ? Math.round(r.tow.timeS) : 0;
  // (the seconds change once a second at most: the sentence is made again only then)
  const towWords = useMemo(
    () => ({ tow: tx("tow", { seconds: towS }), towing: tx("towing", { seconds: towS }), recovering: tx("recovering", { seconds: towS }) }),
    [tx, towS],
  );
  if (!r || !active) return null;
  const small = phone || compact;

  if (r.towing) {
    const words = r.towing.pit ? towWords.towing : towWords.recovering;
    if (skin !== null) {
      return (
        <SkinBanner role="status" tone="caution" cut="sm" className={`relative mt-1 inline-flex items-center gap-2 pe-3 ps-2 ${compact ? "min-h-7 py-0.5" : "min-h-8 py-1"}`}>
          <SkinTag tone="caution" filled className="px-2 py-0.5 text-[11px] font-bold uppercase">
            <Icon name="garage" size="xs" />
            {L.towTitle}
          </SkinTag>
          <span className={`lc-data text-[12px] whitespace-nowrap ${skinCss.inkDim}`}>{words}</span>
        </SkinBanner>
      );
    }
    return (
      <div
        role="status"
        className={`relative mt-1 inline-flex items-center rounded-lc-row text-lc-chalk inset-ring inset-ring-lc-caution/60 ${
          small ? "min-h-7 gap-1.5 py-0.5 pe-2.5 ps-1" : "min-h-9 gap-2 py-1 pe-3.5 ps-1.5"
        } ${HUD_GLASS}`}
      >
        <Badge tone="warn" variant="solid" size="sm" icon="garage">
          {L.towTitle}
        </Badge>
        <span className={`${HUD_LBL} whitespace-nowrap text-lc-fog`}>{words}</span>
      </div>
    );
  }

  const detail =
    r.cause === "damage" ? L.detail[r.reason ?? "damage"] : r.cause === "stalled" ? null : L.detail[r.cause];
  const ways =
    r.tow || r.retire ? (
      <span className="flex flex-wrap items-center justify-center gap-2">
        {r.tow ? <Way action="tow" label={towWords.tow} hold={r.tow.hold} control={r.tow.control} holdWord={L.hold} /> : null}
        {r.retire ? (
          <Way
            action="retire"
            label={r.retire.confirm ? L.retireConfirm : L.retire}
            hold={r.retire.hold}
            control={r.retire.control}
            plus={r.retire.plus}
            danger={r.retire.confirm}
            holdWord={L.hold}
          />
        ) : null}
      </span>
    ) : null;
  const confirmLine = r.retire?.confirm ? <span className={`${HUD_LBL} whitespace-nowrap text-lc-loss`}>{L.retireAsk}</span> : null;
  // A stall the driver can still clear is no alarm; a car that cannot go on is
  const alarm = r.cause !== "off_road" && (r.cause !== "stalled" || ways !== null);
  const stall = r.cause === "stalled" ? <StallCue telemetry={t} bare /> : null;

  if (skin !== null) {
    const tone = alarm ? "loss" : "caution";
    return (
      <SkinBanner role="alert" tone={tone} cut="sm" className={`relative mt-1 inline-flex flex-col items-center gap-1.5 pe-3 ps-2 ${compact ? "py-1" : "py-1.5"}`}>
        <span className="inline-flex items-center gap-2">
          <SkinTag tone={tone} filled className="px-2 py-0.5 text-[11px] font-bold uppercase">
            <Icon name={CAUSE_ICON[r.cause]} size="xs" />
            {L.title[r.cause]}
          </SkinTag>
          {compact || !detail ? null : <span className={`text-[12px] font-bold whitespace-nowrap uppercase ${skinCss.inkDim}`}>{detail}</span>}
        </span>
        {stall}
        {ways}
        {confirmLine}
      </SkinBanner>
    );
  }
  return (
    <div
      role="alert"
      data-recovery={r.cause}
      className={`relative mt-1 inline-flex flex-col items-center rounded-lc-row text-lc-chalk inset-ring ${alarm ? "inset-ring-lc-loss/70" : "inset-ring-lc-caution/60"} ${
        small ? "gap-1 py-1 pe-2.5 ps-1.5" : "gap-1.5 py-1.5 pe-3.5 ps-2"
      } ${HUD_GLASS}`}
    >
      <span className={`inline-flex items-center ${small ? "gap-1.5" : "gap-2"}`}>
        <Badge tone={alarm ? "bad" : "warn"} variant="solid" size="sm" icon={CAUSE_ICON[r.cause]}>
          {L.title[r.cause]}
        </Badge>
        {compact || !detail ? null : <span className={`${HUD_LBL} whitespace-nowrap text-lc-fog`}>{detail}</span>}
      </span>
      {stall}
      {ways}
      {confirmLine}
    </div>
  );
};
