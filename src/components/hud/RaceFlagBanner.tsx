"use client";

/**
 * A private room's race director's flag over the race, as the driver is under it (race-flags.ts): a full-course yellow
 * with its limit and the car's speed against it, a red flag, the chequered flag coming early, green coming. Also a
 * drive-through or stop-go still to serve. A virtual safety car shows as an AI race's does (its delta, on every HUD
 * layout), so it is left out here.
 */
import React from "react";
import { useTranslations } from "use-intl/react";
import type { RaceStatus } from "@/types/f1";
import { FlagBadge } from "@/components/ui/badges/FlagBadge";
import { Icon } from "@/components/ui/icons";
import { HUD_GLASS } from "./hud-format";

export const RaceFlagBanner: React.FC<{ race: RaceStatus; speedKmh: number }> = ({ race, speedKmh }) => {
  const tx = useTranslations("hud.raceFlag");
  const flag = race.raceFlag;
  const serve = race.toServe;
  const flagShown = flag && flag.kind !== "vsc" && flag.kind !== "green";
  if (!flagShown && !serve) return null;
  return (
    <div className="flex flex-col items-center gap-1.5">
      {flagShown && flag ? (
        <div
          role="status"
          className={`inline-flex min-h-10 items-center gap-2.5 rounded-lc-row py-1 pe-4 ps-2 text-lc-chalk ${HUD_GLASS} ${flag.speeding ? "lc-alert" : ""}`}
        >
          <FlagBadge flag={flag.kind === "fcy" ? "doubleYellow" : flag.kind === "red" ? "red" : "chequered"} size="lg" variant="solid">
            {flag.kind === "fcy" ? tx("fcy") : flag.kind === "red" ? tx("red") : tx("chequered")}
          </FlagBadge>
          <span className="lc-disp text-[16px]">
            {flag.ending
              ? tx("greenIn", { seconds: Math.ceil(flag.greenInS ?? 0) })
              : flag.kind === "chequered"
                ? tx("chequeredDetail", { laps: flag.laps ?? 0 })
                : flag.kind === "red"
                  ? tx("redDetail", { kmh: flag.limitKmh ?? 80 })
                  : tx("fcyDetail", { kmh: flag.limitKmh ?? 80 })}
          </span>
          {flag.limitKmh !== undefined && flag.kind !== "chequered" ? (
            <span className={`lc-data text-[16px] tabular-nums ${flag.speeding ? "text-lc-loss" : "text-lc-gain"}`}>
              {tx("speed", { kmh: Math.round(speedKmh), limit: flag.limitKmh })}
            </span>
          ) : null}
        </div>
      ) : null}
      {serve ? (
        <div role="status" className={`inline-flex min-h-10 items-center gap-2.5 rounded-lc-row py-1 pe-4 ps-3 text-lc-chalk ${HUD_GLASS} inset-ring-1 inset-ring-lc-caution/70`}>
          <Icon name="pitLane" size="sm" className="text-lc-caution" />
          <span className="lc-disp text-[16px]">
            {serve.kind === "drive_through" ? tx("driveThrough") : tx("stopGo", { seconds: serve.seconds ?? 0 })}
          </span>
          <span className="lc-data text-[14px] text-lc-caution">
            {serve.lapsLeft > 0 ? tx("lapsLeft", { laps: serve.lapsLeft }) : tx("thisLap")}
            {serve.more ? ` · ${tx("more", { count: serve.more })}` : ""}
          </span>
        </div>
      ) : null}
    </div>
  );
};
