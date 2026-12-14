"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { Badge } from "@/components/ui/Badge";
import type { RaceRulesSummary } from "@/lib/sim/race-entry";

/**
 * What a race holds every car to, as badges: TC and ABS, realism, the setup, the track, the time of day and the grip (playtest 2 Dec 2026, #7). The
 * Races card shows them before and after entering; the banner on the grid shows them again while the lights wait, so
 * the race's TC and ABS are never a surprise. On Pro each car keeps its own electronics: the race car's levels are said
 * (playtest 4 Dec 2026 #4), in the same plain tone as the rest, since nothing is taken off the car
 */
export const RaceRulesBadges: React.FC<{ rules: RaceRulesSummary; className?: string }> = ({ rules, className = "" }) => {
  const tx = useTranslations("hud.raceRules");
  const aids = rules.assists === "pro" ? rules.aids : undefined;
  const aidsText = !aids
    ? tx("aids", { assists: rules.assists })
    : aids.tc > 0 && aids.abs > 0
      ? tx("aidsOwnBoth", { tc: aids.tc, abs: aids.abs })
      : aids.tc > 0
        ? tx("aidsOwnTc", { tc: aids.tc })
        : aids.abs > 0
          ? tx("aidsOwnAbs", { abs: aids.abs })
          : tx("aidsNone");
  return (
    <ul className={`m-0 flex list-none flex-wrap gap-1.5 p-0 ${className}`} aria-label={tx("region")}>
      <li>
        <Badge tone="neutral" variant="soft">
          {aidsText}
        </Badge>
      </li>
      <li>
        <Badge tone="neutral" variant="soft">
          {tx("realism", { realism: rules.realism })}
        </Badge>
      </li>
      <li>
        <Badge tone="neutral" variant="soft">
          {tx(rules.ownSetup ? "ownSetup" : "fixedSetup")}
        </Badge>
      </li>
      {rules.dry ? (
        <li>
          <Badge tone="neutral" variant="soft">
            {tx("dry")}
          </Badge>
        </li>
      ) : null}
      {rules.timeOfDay ? (
        <li>
          <Badge tone="neutral" variant="soft">
            {tx("timeOfDay", { time: rules.timeOfDay })}
          </Badge>
        </li>
      ) : null}
      {rules.grip ? (
        <li>
          <Badge tone="neutral" variant="soft">
            {tx("grip", { grip: rules.grip })}
          </Badge>
        </li>
      ) : null}
    </ul>
  );
};

/**
 * On the grid until the lights: the race's rules in one banner in the HUD's top-centre column, under the start lights
 * and the mirror. The badges say it all; no label line over them (the list is named for screen readers)
 */
export const RaceRulesBanner: React.FC<{ rules: RaceRulesSummary }> = ({ rules }) => (
  <div role="status" aria-live="polite" className="lc-toast-in rounded-lc-tile border border-lc-line bg-lc-carbon/95 px-3 py-2 shadow-lc-pop">
    <RaceRulesBadges rules={rules} className="justify-center" />
  </div>
);
