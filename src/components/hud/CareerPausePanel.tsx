"use client";

/**
 * The pause menu's career panel during a career round (career/live-round.ts): where the championship stands were the
 * race to end in this order against the promotion places, the stops the race requires, clean laps and incidents so far
 * (scoring version 2), and the season's three bonus
 * objectives with this race's number and the season's. Read only: nothing in it takes the cursor, so the rail's
 * gamepad and keyboard order is the actions' alone.
 */
import React from "react";
import { useTranslations } from "use-intl/react";
import type { CareerLivePanel, LiveObjective } from "@/lib/career/live-round";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { CardTitle } from "@/components/ui/Surface";
import { cx } from "@/components/ui/styles";

export const CareerPausePanel: React.FC<{ panel: CareerLivePanel; className?: string }> = ({ panel, className }) => {
  const tx = useTranslations("hud.careerRound.pause");
  const inPlaces = panel.promotion.standing <= panel.promotion.places;
  return (
    <section
      aria-label={tx("label")}
      data-career-panel
      className={cx("flex min-w-0 flex-col gap-2.5 rounded-lc-card border border-white/9 bg-lc-carbon/82 p-3.5 text-lc-chalk short:gap-2 short:p-3", className)}
    >
      <CardTitle>{tx("round", { round: panel.roundIndex + 1, rounds: panel.rounds })}</CardTitle>
      <dl className="m-0 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <dt className="lc-hint">{tx("championship")}</dt>
          <dd className="m-0 flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
            <span className="lc-data text-lc-ui-sm whitespace-nowrap">{tx("standing", { standing: panel.promotion.standing })}</span>
            <Badge tone={inPlaces ? "good" : "warn"} size="sm">
              {inPlaces ? tx("inPlaces", { places: panel.promotion.places }) : tx("outOfPlaces", { places: panel.promotion.places })}
            </Badge>
          </dd>
        </div>
        {panel.stops ? (
          <div className="flex items-center justify-between gap-3">
            <dt className="lc-hint">{tx("stops")}</dt>
            <dd className={cx("lc-data m-0 text-lc-ui-sm", panel.stops.made < panel.stops.required ? "text-lc-caution" : "text-lc-chalk")}>
              {tx("stopsMade", { made: panel.stops.made, required: panel.stops.required })}
            </dd>
          </div>
        ) : null}
        {panel.driving ? (
          <>
            <div className="flex items-center justify-between gap-3">
              <dt className="lc-hint">{tx("cleanLaps")}</dt>
              <dd className="lc-data m-0 text-lc-ui-sm text-lc-chalk">{tx("cleanLapsValue", { clean: panel.driving.cleanLaps, done: panel.driving.lapsDone })}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="lc-hint">{tx("incidents")}</dt>
              <dd className={cx("lc-data m-0 text-lc-ui-sm", panel.driving.incidents > 0 ? "text-lc-caution" : "text-lc-chalk")}>{panel.driving.incidents}</dd>
            </div>
          </>
        ) : null}
      </dl>
      {panel.objectives.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 border-t border-lc-line p-0 pt-2.5 short:gap-1.5 short:pt-2">
          {panel.objectives.map((o) => (
            <ObjectiveRow key={o.kind} o={o} />
          ))}
        </ul>
      ) : null}
    </section>
  );
};

const ObjectiveRow: React.FC<{ o: LiveObjective }> = ({ o }) => {
  const tx = useTranslations("hud.careerRound.pause");
  const names = useTranslations("menu.career.objective");
  const s = o.season;
  const status: { tone: BadgeTone; text: string } = s.done
    ? { tone: "good", text: tx("done") }
    : s.failed
      ? { tone: "bad", text: tx("missed") }
      : s.onPace
        ? { tone: "info", text: tx("onPace") }
        : { tone: "neutral", text: tx("open") };
  return (
    <li className="flex min-w-0 flex-col gap-0.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-lc-ui-sm leading-tight font-semibold text-lc-chalk">{names(o.kind, { target: o.target })}</span>
        <Badge tone={status.tone} size="sm">
          {status.text}
        </Badge>
      </div>
      <span className="lc-hint">
        {tx("progress", { race: raceText(o, tx), season: seasonText(o, tx) })}
      </span>
    </li>
  );
};

type Tx = ReturnType<typeof useTranslations<"hud.careerRound.pause">>;

/** This race's number for an objective, in words */
function raceText(o: LiveObjective, tx: Tx): string {
  const v = o.race;
  if (v === null) return tx("valueNone");
  switch (o.kind) {
    case "poleThreat":
    case "qualifyPro":
    case "podiumThreat":
    case "consistent":
      return tx("valuePlace", { value: v });
    case "leadTheCharge":
      return tx("valueLed", { value: v });
    case "putInTheWork":
      return tx("valuePct", { value: v });
    case "cleanRacer":
      return v > 0 ? tx("valueClean") : tx("valuePenalised");
    case "fastestLap":
      return v > 0 ? tx("valueFastest") : tx("valueNotFastest");
  }
}

/** The season's number for it, with this race in as it stands */
function seasonText(o: LiveObjective, tx: Tx): string {
  const v = o.season.value;
  if (v === null) return tx("valueNone");
  switch (o.kind) {
    case "poleThreat":
    case "podiumThreat":
      return tx("valueBest", { value: v });
    case "qualifyPro":
    case "consistent":
      return tx("valueAvg", { value: v });
    case "putInTheWork":
      return tx("valuePct", { value: v });
    case "cleanRacer":
    case "leadTheCharge":
    case "fastestLap":
      return tx("valueCount", { value: v, target: o.target });
  }
}
