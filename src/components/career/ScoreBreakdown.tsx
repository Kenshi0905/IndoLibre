"use client";

import React from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import type { MultPartId, RaceScoreBreakdown, ScoreLine } from "@/lib/career/score-v2";
import { cx } from "@/components/ui";

/**
 * A race's score line by line (score-v2.ts `RaceScoreBreakdown`, either scoring version): the performance lines with
 * their points out of the most they give, the bonuses, the multiplier's parts, the retry factor, the score. The
 * multiplier and the score are the stored ones (career-view.ts `roundScoreView`); where the multiplier's parts were not
 * kept and the season's settings changed since, only the parts the round carries are listed and the stored total
 * stands.
 */
export const ScoreBreakdown: React.FC<{
  breakdown: RaceScoreBreakdown;
  /** The multiplier's parts add up to the shown multiplier */
  partsKnown?: boolean;
  /** Names for the AI part: the level raced at, or adaptive AI's skill */
  aiDetail?: string;
  className?: string;
}> = ({ breakdown: b, partsKnown = true, aiDetail, className }) => {
  const tx = useTranslations("menu.career");
  const format = useFormatter();
  const num = (n: number) => format.number(n);
  const mult = (n: number) => format.number(n, { maximumFractionDigits: 2 });
  const performance = b.lines.filter((l) => l.kind === "performance");
  const bonuses = b.lines.filter((l) => l.kind === "bonus");
  const partLabel = (id: MultPartId) => tx(`multPart.${id}`);

  const row = (l: ScoreLine) => (
    <div key={l.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-0.5">
      <span className={cx("min-w-0 text-lc-ui-sm", l.points > 0 ? "text-lc-fog" : "text-lc-slate")}>{tx(`scoreLine.${l.id}`)}</span>
      <span className="lc-data text-end text-lc-ui-sm whitespace-nowrap">
        <bdi>
          <span className={l.points > 0 ? "text-lc-chalk" : "text-lc-slate"}>{num(l.points)}</span>
          {l.max !== null ? <span className="text-lc-dim"> / {num(l.max)}</span> : null}
        </bdi>
      </span>
    </div>
  );

  /** A group's own row: its name and what it adds up to (a row of the table, not a label over it) */
  const group = (label: string, value: React.ReactNode) => (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 pt-2 pb-0.5">
      <span className="text-lc-ui font-semibold text-lc-chalk">{label}</span>
      {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
      <span className="lc-data text-end text-[15px] text-lc-chalk">
        <bdi>{value}</bdi>
      </span>
    </div>
  );

  return (
    <div className={cx("flex min-w-0 flex-col", className)}>
      {group(tx("scorePerformance"), num(b.performance))}
      <div className="flex flex-col divide-y divide-lc-line/60 ps-3">{performance.map(row)}</div>
      {group(tx("scoreBonuses"), num(b.bonuses))}
      <div className="flex flex-col divide-y divide-lc-line/60 ps-3">{bonuses.map(row)}</div>

      <div className="mt-2 border-t border-lc-line">{group(tx("scoreMultiplier"), `×${mult(b.mult)}`)}</div>
      <div className="flex flex-col gap-1.5 ps-3">
        {b.multParts.length ? (
          <div className="flex flex-wrap gap-1.5" role="list">
            {b.multParts.map((p) => (
              <span
                key={p.id}
                role="listitem"
                className="inline-flex min-h-7 items-center gap-1.5 rounded-lc-nub border border-lc-line bg-lc-well px-2 text-lc-caption text-lc-fog"
              >
                <span>{p.id === "ai" && aiDetail ? tx("multPartAiOf", { detail: aiDetail }) : partLabel(p.id)}</span>
                <span className="lc-data text-lc-chalk">
                  <bdi>+{mult(p.value)}</bdi>
                </span>
              </span>
            ))}
          </div>
        ) : null}
        {!partsKnown ? <p className="lc-hint m-0">{tx("scorePartsNotKept")}</p> : null}
        {b.version === 2 && b.retries > 0 ? (
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3">
            <span className="text-lc-ui text-lc-fog">{tx("scoreRetries", { count: b.retries })}</span>
            <span className="lc-data text-end text-lc-ui text-lc-loss">
              <bdi>×{mult(b.retryFactor)}</bdi>
            </span>
          </div>
        ) : null}
      </div>

      <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 border-t border-lc-line pt-2">
        <span className="lc-row-label">{tx("scoreTotal")}</span>
        {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
        <span className="lc-data text-end text-[22px] leading-none text-lc-chalk">{num(b.score)}</span>
      </div>
      <p className="lc-hint m-0 pt-1 text-end">
        <bdi>{tx("scoreEquation", { total: num(b.total), mult: mult(b.mult), score: num(b.score) })}</bdi>
      </p>
    </div>
  );
};
