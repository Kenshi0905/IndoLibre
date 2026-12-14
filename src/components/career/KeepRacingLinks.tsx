"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import type { CareerKeepRacing } from "./career-screen-types";
import { Button, Tooltip, Well, cx } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { carTitle, trackLabel } from "./career-ui";
import type { KeepRacingTarget } from "./career-view";

/**
 * Links from a finished season or career into the same car and circuit's lap board and an open AI race: one strip
 * (its name, the car and circuit, the two buttons), or with `bare` the two buttons alone (a dialog's footer)
 */
export const KeepRacingLinks: React.FC<{
  target: KeepRacingTarget | null;
  onKeepRacing?: (target: CareerKeepRacing) => void;
  bare?: boolean;
  className?: string;
}> = ({ target, onKeepRacing, bare, className }) => {
  const tx = useTranslations("menu.career");
  if (!target || !onKeepRacing) return null;
  const where = `${carTitle(target.car)} · ${trackLabel(target.trackId).name}`;
  const buttons = (
    <span className={cx("flex flex-wrap items-center gap-2", bare ? className : "ms-auto")}>
      <Tooltip content={where}>
        <Button variant="secondary" size="md" icon={<Icon name="lapTimes" />} onClick={() => onKeepRacing({ kind: "board", ...target })}>
          {tx("keepRacingBoard")}
        </Button>
      </Tooltip>
      <Tooltip content={where}>
        <Button variant="secondary" size="md" icon={<Icon name="race" />} onClick={() => onKeepRacing({ kind: "aiRace", ...target })}>
          {tx("keepRacingAiRace")}
        </Button>
      </Tooltip>
    </span>
  );
  if (bare) return buttons;
  return (
    <Well className={cx("flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2", className)}>
      <span className="text-lc-ui-sm font-semibold text-lc-chalk">{tx("keepRacingTitle")}</span>
      <span className="lc-hint min-w-0 truncate">{where}</span>
      {buttons}
    </Well>
  );
};
