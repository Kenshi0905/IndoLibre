"use client";

import React from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { seasonTest, testCircuit, type SeasonState } from "@/lib/career/career-state";
import { formatLapTime } from "@/components/hud/hud-format";
import { Button, Well, cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import type { CalibrationState } from "@/lib/career/adaptive-ai";
import { CalibrationBadge, trackLabel } from "./career-ui";

/**
 * The season's test day, one strip inside the season's main panel: where it runs (the next round's circuit, the first
 * before the season starts), and once driven its programme's result there in the season's car: the laps run, the best
 * clean lap against the target (the pace of the promotion places). Optional: nothing waits on it.
 */
export const TestDayStrip: React.FC<{
  season: SeasonState;
  onTestDay: () => void;
  /** Adaptive AI's calibration (while the race settings are adaptive): the test day's laps set it */
  calibration?: CalibrationState;
  className?: string;
}> = ({ season, onTestDay, calibration, className }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const at = testCircuit(season);
  if (!at) return null;
  const track = trackLabel(at.trackId);
  const result = seasonTest(season, at.trackId, season.settings.car);
  const gapMs = result?.bestMs != null && result.targetMs != null ? result.bestMs - result.targetMs : null;
  const gap = gapMs !== null ? format.number(Math.abs(gapMs) / 1000, { minimumFractionDigits: 3, maximumFractionDigits: 3 }) : "";

  const stat = (label: string, value: string) => (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
      <span className="lc-hint">{label}</span>
      <span className="lc-data text-lc-ui text-lc-chalk">
        <bdi>{value}</bdi>
      </span>
    </span>
  );

  return (
    <Well className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-2", className)}>
      <span className="flex min-w-0 items-center gap-2">
        <Icon name="drive" size="sm" className="shrink-0 text-lc-slate" />
        <span className="truncate text-lc-ui-sm font-semibold text-lc-chalk">{tx("testDayCircuit", { circuit: track.name })}</span>
      </span>
      {result ? (
        <span className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
          {stat(tx("statLaps"), format.number(result.laps))}
          {stat(tx("testBest"), result.bestMs ? formatLapTime(result.bestMs) : tx("testNoBest"))}
          {stat(tx("testTarget"), result.targetMs ? formatLapTime(result.targetMs) : tx("testNoTarget"))}
        </span>
      ) : null}
      {gapMs !== null ? (
        <Badge tone={gapMs <= 0 ? "good" : "warn"} size="sm" icon={gapMs <= 0 ? "success" : "lapTimes"}>
          {gapMs <= 0 ? tx("testUnderTarget", { gap }) : tx("testOverTarget", { gap })}
        </Badge>
      ) : null}
      {calibration ? <CalibrationBadge state={calibration} /> : null}
      <span className="ms-auto">
        <Button variant="secondary" size="md" icon={<Icon name="drive" />} onClick={onTestDay}>
          {tx("testDrive")}
        </Button>
      </span>
    </Well>
  );
};
