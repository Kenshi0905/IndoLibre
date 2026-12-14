"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import type { PodiumRow } from "@/lib/render/podium-shot";
import { PlayerTag } from "@/components/ui/badges";

/**
 * Names and places over the podium shot, in the order the cars stand (P2, P1, P3). A tap anywhere skips to the table;
 * keys and pad buttons skip it in the drive itself. Without `onSkip` (a league's broadcast feed) it only shows.
 */
export const PodiumOverlay: React.FC<{ rows: readonly PodiumRow[]; trackName: string; onSkip?: () => void }> = ({ rows, trackName, onSkip }) => {
  const tx = useTranslations("hud.podiumOverlay");
  const place = (p: number) => (p === 1 ? tx("first") : p === 2 ? tx("second") : p === 3 ? tx("third") : "");
  const byPlace = (p: number) => rows.find((r) => r.position === p);
  const order = [byPlace(2), byPlace(1), byPlace(3)];
  return (
    <div
      className={`lc-ui-zoom ${onSkip ? "pointer-events-auto cursor-pointer" : "pointer-events-none"} fixed inset-0 z-(--z-lc-results) flex flex-col justify-between bg-linear-to-b from-lc-void/55 via-transparent via-40% to-lc-void/75 pt-[max(1.25rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] text-lc-chalk select-none`}
      role="dialog"
      aria-label={tx("label")}
      // On the click, not the press: the table must not appear under a finger still down and take the tap
      onClick={onSkip}
    >
      <h2 className="lc-panel-in lc-h2 text-center">{trackName}</h2>
      {/* The names are what the shot is for: the music's track card finds another spot than over them */}
      <div className="flex flex-col items-center gap-4" data-toast-avoid="">
        <div className="grid w-full max-w-[760px] grid-cols-3 items-end gap-2 sm:gap-4">
          {order.map((r, i) =>
            r ? (
              <div
                key={`${r.position}-${r.driverCode}`}
                className="lc-rise-in flex min-w-0 flex-col items-center gap-1.5 text-center"
                style={{ animationDelay: `${r.position === 1 ? 150 : r.position === 2 ? 400 : 650}ms` }}
              >
                <span
                  // ui-allow: text-arbitrary the podium's places are display type sized to the shot, past the heading roles
                  className={`lc-disp ${r.position === 1 ? "text-[44px] sm:text-[64px]" : "text-[32px] sm:text-[46px]"} ${
                    r.isPlayer ? "text-lc-volt" : "text-lc-chalk"
                  }`}
                >
                  {place(r.position)}
                </span>
                <span className="inline-flex max-w-full items-center gap-2">
                  {/* The team's colour: data */}
                  <span aria-hidden className="h-4 w-1 shrink-0 rounded-full" style={{ backgroundColor: r.teamColorHex }} />
                  {/* ui-allow: text-arbitrary a name under its place, scaled with it (broadcast caption over the shot) */}
                  <span className={`line-clamp-2 font-bold break-words ${r.position === 1 ? "text-[17px] sm:text-[22px]" : "text-[15px] sm:text-[18px]"}`}>
                    {r.name}
                  </span>
                </span>
                {r.isPlayer ? (
                  <PlayerTag size="sm" />
                ) : r.name !== r.driverCode ? (
                  // The code under the name, unless the name is the code (the AI drivers)
                  <span className="lc-data text-lc-caption tracking-[0.12em] text-lc-slate">{r.driverCode}</span>
                ) : null}
              </div>
            ) : (
              <span key={`empty-${i}`} aria-hidden />
            ),
          )}
        </div>
        {onSkip ? <span className="lc-hint text-lc-fog">{tx("skip")}</span> : null}
      </div>
    </div>
  );
};
