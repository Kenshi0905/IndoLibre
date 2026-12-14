/*
 * How a lap on a board was driven, as small icons beside the driver's name in the input icon's style: car damage on for
 * the whole lap, and driving assists (Semi-Pro or Assisted, the assists the lap really used). A Pro lap, a lap with
 * damage off and a lap that does not say (stored before the boards kept it) show nothing. Each icon's name shows on
 * hover and is read out.
 */
import React from "react";
import { useTranslations } from "use-intl/react";
import { Icon } from "@/components/ui/icons/Icon";
import { Tooltip } from "@/components/ui/Tooltip";
import type { IconName } from "@/components/ui/icons/registry";
import type { AssistPreset } from "@/types/f1";

const Flag: React.FC<{ icon: IconName; label: string; className: string }> = ({ icon, label, className }) => (
  <Tooltip content={label} describe={false}>
    <span className={`inline-flex shrink-0 ${className}`}>
      <Icon name={icon} size="xs" />
      <span className="sr-only">{label}</span>
    </span>
  </Tooltip>
);

export const LapFlagIcons: React.FC<{ damage?: boolean; assists?: AssistPreset; className?: string }> = ({ damage, assists, className = "" }) => {
  const tf = useTranslations("board.flags");
  const tc = useTranslations("board.conditions");
  const assisted = assists === "semi_pro" || assists === "assisted";
  if (damage !== true && !assisted) return null;
  return (
    <>
      {damage === true ? <Flag icon="damage" label={tf("damage")} className={className} /> : null}
      {assisted ? <Flag icon="assists" label={tc(assists === "assisted" ? "assistedTitle" : "semiProTitle")} className={className} /> : null}
    </>
  );
};
