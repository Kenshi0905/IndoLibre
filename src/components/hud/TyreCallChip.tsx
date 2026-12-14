"use client";

/**
 * The player's tyre call on the HUD, top centre with the pit calls (playtest 4 Dec 2026, #5): once the water on the
 * racing line has asked for another tyre for a few seconds (intermediates, full wets, or slicks again), "Full wets
 * recommended", and "Box for full wets" while driving where the crew can change them. Gone at once when the tyre goes
 * on (player-tyre-call.ts `stepTyreCall`), and while a pit stop is under way (the pit overlay has the floor then).
 */
import React, { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry, TireCompound } from "@/types/f1";
import { Badge } from "@/components/ui/Badge";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { NO_TYRE_CALL, stepTyreCall, tyreCallDueInMs, type TyreCallKind } from "@/lib/sim/player-tyre-call";
import { HUD_GLASS } from "./hud-format";

/** Above this the car is driving, and the call is to box (km/h) */
const DRIVING_KMH = 15;

export const TyreCallChip: React.FC<{
  telemetry: CarTelemetry;
  /** The tyre on the car */
  compound: TireCompound;
  /** Water on the racing line (mm), from the weather badge's readout */
  waterMm: number | null | undefined;
  /** The car's compounds (absent: all of them) */
  compounds?: readonly TireCompound[];
}> = ({ telemetry, compound, waterMm, compounds }) => {
  const tx = useTranslations("hud.tyreCall");
  const stateRef = useRef(NO_TYRE_CALL);
  const [call, setCall] = useState<TyreCallKind | null>(null);
  // The list comes new with each render: stepped again only when what it holds changes
  const compoundsRef = useRef(compounds);
  compoundsRef.current = compounds;
  const compoundsKey = compounds?.join(",") ?? "";
  useEffect(() => {
    if (waterMm === null || waterMm === undefined) return;
    let timer: number | undefined;
    const step = () => {
      const now = performance.now();
      stateRef.current = stepTyreCall(stateRef.current, waterMm, compound, compoundsRef.current, now);
      setCall(stateRef.current.shown);
      const due = tyreCallDueInMs(stateRef.current, now);
      if (due !== null) timer = window.setTimeout(step, due + 50);
    };
    step();
    return () => window.clearTimeout(timer);
  }, [waterMm, compound, compoundsKey]);

  const pit = telemetry.pit;
  if (!call || telemetry.race?.phase === "finished" || (pit && pit.phase !== "track")) return null;
  const box = Boolean(pit) && Math.abs(telemetry.speedKmh || 0) > DRIVING_KMH;
  return (
    <div
      role="status"
      data-tyre-call={call}
      className={`mt-1 flex min-w-60 items-center gap-3 rounded-lc-row px-2.5 py-1.5 text-lc-chalk inset-ring inset-ring-lc-info/60 ${HUD_GLASS}`}
    >
      <Badge tone="info" variant="solid" size="sm">
        {tx("tyres")}
      </Badge>
      <span className="lc-disp flex flex-1 items-center gap-1.5 text-[15px] leading-none whitespace-nowrap">
        <CompoundGlyph compound={call === "slick" ? "soft" : call} size={15} decorative />
        {tx(box ? "box" : "recommended", { kind: call })}
      </span>
    </div>
  );
};
