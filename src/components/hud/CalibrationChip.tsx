"use client";

/**
 * A career test day on adaptive AI: how far the field's calibration to the player's pace has come (career/adaptive-ai.ts
 * `calibrationState`): no clean lap yet, one or two, or enough. On the HUD with the other calls, top centre.
 */
import React from "react";
import { useTranslations } from "use-intl/react";
import type { CalibrationState } from "@/lib/career/adaptive-ai";
import { Badge } from "@/components/ui/Badge";
import { HUD_GLASS } from "./hud-format";

export const CalibrationChip: React.FC<{ state: CalibrationState }> = ({ state }) => {
  const tx = useTranslations("hud.careerRound.calibration");
  return (
    <div
      role="status"
      data-calibration={state}
      className={`mt-1 flex items-center gap-2.5 rounded-lc-row px-2.5 py-1.5 text-lc-chalk ${HUD_GLASS}`}
    >
      <Badge tone={state === "ready" ? "good" : state === "almost" ? "info" : "neutral"} variant={state === "ready" ? "solid" : "soft"} size="sm">
        {tx("label")}
      </Badge>
      <span className="text-[13px] leading-none font-semibold whitespace-nowrap">{tx(state)}</span>
    </div>
  );
};
