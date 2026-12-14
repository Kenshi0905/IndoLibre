"use client";

import React, { useEffect, useRef, useState } from "react";
import type { PlayerDamageStatus } from "@/types/f1";
import { createDamageAlertTracker, detectDamageAlert, type DamageAlertEvent, type DamageAlertTrackerState } from "@/lib/sim/car-damage";
import type { CarClassCode } from "@/components/ui/badges/class-colors";
import { Icon } from "@/components/ui/icons/Icon";
import { HUD_LBL } from "./hud-format";
import { formatDamageAlert } from "./damage-words";
import { usePhoneLayout } from "./styles/PhoneHud";
import { SkinBanner, skinCss, SkinTag, useHudSkin } from "./styles/third-party-skin";

/** How long a damage alert stays up (ms) */
export const DAMAGE_ALERT_HOLD_MS = 4000;

/**
 * The newest damage that changes how the car drives, for `DAMAGE_ALERT_HOLD_MS`; null otherwise. Damage the HUD finds
 * already there when it mounts (a layout switch mid-race) is not called out again; a new run or a repaired car clears
 * the alert. While `suppressed` (the start lights, the layout editor) damage is followed but not called out.
 */
export function useDamageAlert(damage: PlayerDamageStatus | undefined, runId: number, suppressed = false): DamageAlertEvent | null {
  const trackerRef = useRef<DamageAlertTrackerState | null>(null);
  const runIdRef = useRef(runId);
  const [alert, setAlert] = useState<DamageAlertEvent | null>(null);

  useEffect(() => {
    trackerRef.current ??= createDamageAlertTracker();
    const event = detectDamageAlert(damage, performance.now(), trackerRef.current);
    if (runIdRef.current !== runId || !damage) {
      runIdRef.current = runId;
      setAlert(null);
    }
    if (event && !suppressed) setAlert(event);
  }, [damage, runId, suppressed]);

  const seq = alert?.seq;
  useEffect(() => {
    if (seq === undefined) return;
    const id = window.setTimeout(() => setAlert((cur) => (cur?.seq === seq ? null : cur)), DAMAGE_ALERT_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [seq]);

  return suppressed ? null : alert;
}

/**
 * The damage alert at the top middle of the screen: a hard plate with a solid tag (crimson when the car is badly hurt,
 * amber otherwise), what broke, and the car's damage. The third-party layouts draw it in their own skin.
 */
export const DamageAlert: React.FC<{ event: DamageAlertEvent | null; carClass: CarClassCode }> = ({ event, carClass }) => {
  const skin = useHudSkin();
  const phone = usePhoneLayout();
  if (!event) return null;
  const copy = formatDamageAlert(event, carClass);
  const critical = event.severity === "critical";

  if (skin !== null) {
    const tone = critical ? "loss" : "caution";
    return (
      <SkinBanner key={event.seq} role="alert" tone={tone} cut="sm" className="lc-np-in inline-flex min-h-10 items-center gap-2.5 py-1.5 pe-4 ps-2.5">
        <SkinTag tone={tone} filled className="px-2 py-0.5 text-[11px] font-bold uppercase">
          <Icon name={copy.icon} size="xs" />
          {copy.badge}
        </SkinTag>
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="text-[14px] font-bold tracking-[0.04em] uppercase sm:text-[15px]">{copy.text}</span>
          <span className={`text-[10px] uppercase ${skinCss.inkDim}`}>{copy.detail}</span>
        </span>
      </SkinBanner>
    );
  }

  return (
    <div
      key={event.seq}
      role="alert"
      data-damage-alert={event.kind}
      className={`lc-np-in relative inline-flex items-stretch bg-lc-void/92 text-lc-chalk shadow-lc-pop ${phone ? "min-h-8 rounded-lc-row overflow-hidden" : "min-h-11"} ${critical ? "lc-alert" : ""}`}
    >
      <span
        className={`lc-mono flex shrink-0 items-center font-extrabold tracking-[0.12em] whitespace-nowrap uppercase ${
          phone ? "gap-1 px-2 text-[10px] leading-none" : "gap-1.5 px-2.5 text-[11px] leading-none"
        } ${
          critical ? "bg-lc-loss text-lc-chalk" : "bg-lc-caution text-lc-void"
        }`}
      >
        <Icon name={copy.icon} size="xs" className={phone ? "size-3" : "size-3.5"} />
        {copy.badge}
      </span>
      <span className={`flex min-w-0 flex-col justify-center border-y border-e border-white/10 ${phone ? "gap-0.5 py-1 ps-2.5 pe-3" : "gap-1 py-1.5 ps-3 pe-4"}`}>
        <span className={`lc-disp leading-none tracking-[0.04em] whitespace-nowrap uppercase ${phone ? "text-[12px]" : "text-[16px]"}`}>{copy.text}</span>
        <span className={`${HUD_LBL} text-lc-fog`}>{copy.detail}</span>
      </span>
    </div>
  );
};
