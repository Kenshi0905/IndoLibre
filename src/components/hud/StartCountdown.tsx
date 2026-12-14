"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry } from "@/types/f1";
import {
  BIG_JUMP_START_PENALTY_S,
  JUMP_START_PENALTY_S,
  ROLLING_BIG_SPEED_PENALTY_S,
  ROLLING_SPEED_PENALTY_S,
} from "@/lib/sim/race-start";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import { HUD_GLASS } from "./hud-format";
import { SkinBanner, SkinTag, useHudSkin } from "./styles/third-party-skin";

type StartNotice = NonNullable<CarTelemetry["startNotice"]>;

/** "4:32" */
const clock = (s: number) => {
  const whole = Math.max(0, Math.ceil(s));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * The one-line launch tip for the start coming: hold the clutch and the revs on a manual start, the formation speed on
 * a rolling one, each with its time penalty when the room gives them. Nothing for an assisted start (the car is held)
 */
export function useLaunchTip(launch: StartNotice["launch"] | undefined, penalties: boolean): string | null {
  const tx = useTranslations("hud.startCountdown");
  return useMemo(() => {
    if (launch === "manual") {
      return penalties ? tx("manualTipPenalty", { small: JUMP_START_PENALTY_S, big: BIG_JUMP_START_PENALTY_S }) : tx("manualTip");
    }
    if (launch === "rolling") {
      return penalties
        ? tx("rollingTipPenalty", { small: ROLLING_SPEED_PENALTY_S, big: ROLLING_BIG_SPEED_PENALTY_S })
        : tx("rollingTip");
    }
    return null;
  }, [tx, launch, penalties]);
}

/**
 * The clock to a scheduled race's lights (issue #222), one small pill at the top as qualifying's clock is, while the
 * player drives around waiting for its grid to form; on the grid the lights' own countdown takes over. The HUD toggle
 * clears it with the other panels
 */
export const StartClock: React.FC<{ notice: StartNotice }> = ({ notice }) => {
  const skin = useHudSkin();
  const tx = useTranslations("hud.startCountdown");
  // The clock re-renders every frame: its words are read once per language
  const words = useMemo(() => ({ label: tx("clock"), badge: tx("badge") }), [tx]);
  const time = clock(notice.leftS);
  if (skin !== null) {
    return (
      <SkinBanner role="timer" aria-label={words.label} cut="sm" className="relative inline-flex h-8 items-center gap-2 pe-3.5 ps-1.5">
        <SkinTag className="px-2 py-0.5 text-[11px] font-bold uppercase">{words.badge}</SkinTag>
        <span className="lc-data text-[15px] leading-none">{time}</span>
      </SkinBanner>
    );
  }
  return (
    <div role="timer" aria-label={words.label} className={`relative inline-flex h-8 items-center gap-2 rounded-full pe-3.5 ps-1.5 text-lc-chalk ${HUD_GLASS}`}>
      <Badge tone="neutral" variant="solid" size="sm" icon="time">
        {words.badge}
      </Badge>
      <span className="lc-data text-[15px] leading-none">{time}</span>
    </div>
  );
};

/**
 * On the grid before the lights (issue #222), in place of the assisted start's "hold the throttle": a manual start's
 * tip, since the throttle held with the clutch out takes the car away at the first light, a jump start; or a rolling
 * start's, to hold the formation speed to the green flag
 */
export const GridLaunchTip: React.FC<{ launch: "manual" | "rolling"; penalties: boolean }> = ({ launch, penalties }) => {
  const skin = useHudSkin();
  const tip = useLaunchTip(launch, penalties);
  if (!tip) return null;
  if (skin !== null) {
    return (
      <SkinBanner cut="sm" className="inline-flex min-h-10 items-center gap-2.5 py-1.5 pe-4 ps-3">
        <Icon name="play" size="xs" />
        <span dir="auto" className="text-[13px] font-semibold sm:text-[14px]">{tip}</span>
      </SkinBanner>
    );
  }
  return (
    <div className={`inline-flex min-h-10 items-center gap-2.5 rounded-lc-row py-1.5 pe-4 ps-3 ${HUD_GLASS}`}>
      <Icon name="play" size="xs" className="text-lc-volt" />
      <span dir="auto" className="lc-title text-[13px] text-lc-chalk sm:text-[14px]">{tip}</span>
    </div>
  );
};
