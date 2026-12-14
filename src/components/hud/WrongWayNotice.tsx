"use client";

import React, { useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry } from "@/types/f1";
import { WrongWayDetector, wrongWayJudged } from "@/lib/sim/wrong-way";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import { HUD_GLASS, HUD_LBL } from "./hud-format";
import { usePhoneLayout } from "./styles/PhoneHud";
import { SkinBanner, skinCss, SkinTag, useHudSkin } from "./styles/third-party-skin";

/**
 * "Wrong way · Turn around" at the top centre with race control's notices, outside an online race: up once the car has
 * been driven backwards round the lap for two seconds (`WrongWayDetector`), gone as soon as it goes the right way.
 * It always shows, whatever the "Race messages" setting: it is a warning, not a note.
 */
export const WrongWayNotice: React.FC<{
  t: CarTelemetry;
  lapLengthM: number;
  /** False where the HUD is not the driver's (a replay, watching) or the course has no lap to go round (point to point) */
  active: boolean;
  /** One slim line, no detail (the HUD setting "Race notices") */
  compact?: boolean;
}> = ({ t, lapLengthM, active, compact = false }) => {
  const skin = useHudSkin();
  const phone = usePhoneLayout();
  const tx = useTranslations("game.raceControl");
  const L = useMemo(() => ({ title: tx("wrongWay"), detail: tx("wrongWayDetail") }), [tx]);
  const detectorRef = useRef<WrongWayDetector | null>(null);
  detectorRef.current ??= new WrongWayDetector();
  // Read in the render, as the final-lap notice is: this slot renders with every telemetry tick
  const shown = detectorRef.current.update({
    nowMs: performance.now(),
    lapDistM: t.trackDistanceM,
    lapLengthM,
    speedMs: t.speedMs,
    onRoad: !t.offTrack && !t.pitLane,
    active: active && wrongWayJudged(t),
    runId: t.runId,
  });
  if (!shown) return null;
  const small = phone || compact;
  if (skin !== null) {
    return (
      <SkinBanner role="alert" tone="loss" cut="sm" className={`lc-alert relative mt-1 inline-flex items-center gap-2 pe-3 ps-2 ${compact ? "min-h-7 py-0.5" : "min-h-8 py-1"}`}>
        <SkinTag tone="loss" filled className="px-2 py-0.5 text-[11px] font-bold uppercase">
          <Icon name="warning" size="xs" />
          {L.title}
        </SkinTag>
        {compact ? null : <span className={`text-[12px] font-bold whitespace-nowrap uppercase ${skinCss.inkDim}`}>{L.detail}</span>}
      </SkinBanner>
    );
  }
  return (
    <div
      role="alert"
      className={`lc-alert relative mt-1 inline-flex items-center rounded-lc-row text-lc-chalk inset-ring inset-ring-lc-loss/70 ${
        small ? "min-h-7 gap-1.5 py-0.5 pe-2.5 ps-1" : "min-h-9 gap-2 py-1 pe-3.5 ps-1.5"
      } ${HUD_GLASS}`}
    >
      <Badge tone="bad" variant="solid" size="sm" icon="warning">
        {L.title}
      </Badge>
      {compact ? null : <span className={`${HUD_LBL} whitespace-nowrap text-lc-fog`}>{L.detail}</span>}
    </div>
  );
};
