"use client";

import React, { useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry } from "@/types/f1";
import { LowFuelWatch, raceLapsToGo } from "@/lib/sim/low-fuel";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import { HUD_GLASS, HUD_LBL } from "./hud-format";
import { usePhoneLayout } from "./styles/PhoneHud";
import { useFuelPerLap } from "./styles/third-party-parts";
import { SkinBanner, skinCss, SkinTag, useHudSkin } from "./styles/third-party-skin";

/**
 * The low-fuel warning at the top centre, in every layout (only TinyPedal's flag widget said it before): "Low fuel"
 * for a few seconds as the fuel on board falls under 1.5 laps of the car's measured use, and "Fuel critical" under
 * half a lap, each once per crossing (`LowFuelWatch`). Nothing on a car that burns no fuel, before a lap has been
 * measured (the run's fuel per lap, `useFuelPerLap`), or when the fuel covers the race's laps to go.
 */
export const LowFuelNotice: React.FC<{
  t: CarTelemetry;
  /** False where the HUD is not the driver's (a replay, watching) */
  active: boolean;
  /** One slim line, no laps left (the HUD setting "Race notices") */
  compact?: boolean;
}> = ({ t, active, compact = false }) => {
  const skin = useHudSkin();
  const phone = usePhoneLayout();
  const perLapKg = useFuelPerLap();
  const tx = useTranslations("hud.lowFuelNotice");
  const L = useMemo(() => ({ low: tx("low"), critical: tx("critical") }), [tx]);
  const watchRef = useRef<LowFuelWatch | null>(null);
  watchRef.current ??= new LowFuelWatch();
  // Read in the render, as the final-lap notice is: this slot renders with every telemetry tick
  const notice = watchRef.current.update({
    nowMs: performance.now(),
    fuelKg: t.fuelKg,
    perLapKg,
    lapsToGo: raceLapsToGo(t.race, t.trackProgress),
    runId: t.runId,
    active: active && !t.race?.spectating && t.race?.phase !== "finished",
  });
  const lapsText = useMemo(() => (notice ? tx("lapsLeft", { laps: notice.lapsLeft.toFixed(1) }) : ""), [tx, notice?.lapsLeft]);
  if (!notice) return null;
  const critical = notice.level === "critical";
  const small = phone || compact;
  if (skin !== null) {
    const tone = critical ? "loss" : "caution";
    return (
      <SkinBanner role="alert" tone={tone} cut="sm" className={`relative mt-1 inline-flex items-center gap-2 pe-3 ps-2 ${compact ? "min-h-7 py-0.5" : "min-h-8 py-1"} ${critical ? "lc-alert" : ""}`}>
        <SkinTag tone={tone} filled className="px-2 py-0.5 text-[11px] font-bold uppercase">
          <Icon name="fuel" size="xs" />
          {L[notice.level]}
        </SkinTag>
        {compact ? null : <span className={`lc-data text-[12px] whitespace-nowrap ${skinCss.inkDim}`}>{lapsText}</span>}
      </SkinBanner>
    );
  }
  return (
    <div
      role="alert"
      className={`relative mt-1 inline-flex items-center rounded-lc-row text-lc-chalk inset-ring ${
        small ? "min-h-7 gap-1.5 py-0.5 pe-2.5 ps-1" : "min-h-9 gap-2 py-1 pe-3.5 ps-1.5"
      } ${critical ? "inset-ring-lc-loss/70 lc-alert" : "inset-ring-lc-caution/60"} ${HUD_GLASS}`}
    >
      <Badge tone={critical ? "bad" : "warn"} variant="solid" size="sm" icon="fuel">
        {L[notice.level]}
      </Badge>
      {compact ? null : <span className={`${HUD_LBL} whitespace-nowrap text-lc-fog`}>{lapsText}</span>}
    </div>
  );
};
