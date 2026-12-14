"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { InputOffNotice as Notice } from "@/lib/input/input-off-notice";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import { HUD_GLASS, HUD_LBL } from "./hud-format";
import { usePhoneLayout } from "./styles/PhoneHud";
import { SkinBanner, skinCss, SkinTag, useHudSkin } from "./styles/third-party-skin";

/**
 * "Free camera · Steering and pedals are off · F7 to return" and "Autopilot · Press a pedal to take over" at the top
 * centre with race control's notices, for as long as the car is not taking the player's steering and pedals
 * (`inputOffNotice`, #432). It always shows, whatever the "Race messages" setting: without it a wheel that stops
 * steering looks broken.
 */
export const InputOffNotice: React.FC<{
  notice: Notice | null;
  /** One slim line: the title and the control alone (the HUD setting "Race notices") */
  compact?: boolean;
}> = ({ notice, compact = false }) => {
  const skin = useHudSkin();
  const phone = usePhoneLayout();
  const tx = useTranslations("hud.inputOffNotice");
  const reason = notice?.reason;
  const kind = notice?.control.kind;
  const label = notice && (notice.control.kind === "key" || notice.control.kind === "button") ? notice.control.label : "";
  const L = useMemo(() => {
    if (!reason || !kind) return null;
    const how =
      reason === "freeCamera"
        ? kind === "menu"
          ? tx("freeCameraMenu")
          : tx("freeCameraPress", { control: label })
        : kind === "pedal"
          ? tx("autopilotPedal")
          : tx("autopilotPress", { control: label });
    return {
      title: tx(reason),
      detail: reason === "freeCamera" ? tx("freeCameraDetail", { how }) : tx("autopilotDetail", { how }),
      how,
    };
  }, [tx, reason, kind, label]);
  if (!L) return null;
  const small = phone || compact;
  // One slim line still says how to get the car back: that is the part the player needs
  const text = compact ? L.how : L.detail;
  if (skin !== null) {
    return (
      <SkinBanner role="status" tone="caution" cut="sm" className={`relative mt-1 inline-flex items-center gap-2 pe-3 ps-2 ${compact ? "min-h-7 py-0.5" : "min-h-8 py-1"}`}>
        <SkinTag tone="caution" filled className="px-2 py-0.5 text-[11px] font-bold uppercase">
          <Icon name="warning" size="xs" />
          {L.title}
        </SkinTag>
        <span className={`text-[12px] font-bold whitespace-nowrap ${skinCss.inkDim}`}>{text}</span>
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
      <Badge tone="warn" variant="solid" size="sm" icon="warning">
        {L.title}
      </Badge>
      <span className={`${HUD_LBL} whitespace-nowrap text-lc-fog`}>{text}</span>
    </div>
  );
};
