"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { t } from "@/i18n/runtime";
import type { MessageKey } from "@/i18n/types";
import {
  TINYPEDAL_CORE_PARTS,
  TINYPEDAL_EXTRA_PARTS,
  TINYPEDAL_LIST_MODES,
  TINYPEDAL_RADAR_SIZES,
  type TinyPedalHudSettings,
  type TinyPedalListMode,
  type TinyPedalPart,
  type TinyPedalRadarSize,
} from "@/lib/settings/tinypedal-hud";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import { choice, lens, SettingsCard, toggle, type RowDef } from "./fields";
import { useSettingsEnv } from "./env";

/**
 * The TinyPedal layout's modular customization cards in Settings > Display > HUD, shown while
 * TinyPedal is the chosen layout: individual toggles for every core and telemetry/chassis widget,
 * race list mode (Relative / Standings / Both / Off), and proximity radar size.
 */

const tinyPedal = <T,>(
  get: (tp: TinyPedalHudSettings) => T,
  put: (tp: TinyPedalHudSettings, value: T) => TinyPedalHudSettings,
) =>
  lens<T>(
    (s) => get(s.hud.tinyPedal),
    (s: PlayerSettings, value) => ({ ...s, hud: { ...s.hud, tinyPedal: put(s.hud.tinyPedal, value) } }),
  );

const PART_TEXT: Record<TinyPedalPart, { label: MessageKey; hint: MessageKey }> = {
  session: { label: "settings.rows.tinyPedal.session.label", hint: "settings.rows.tinyPedal.session.hint" },
  timing: { label: "settings.rows.tinyPedal.timing.label", hint: "settings.rows.tinyPedal.timing.hint" },
  deltabest: { label: "settings.rows.tinyPedal.deltabest.label", hint: "settings.rows.tinyPedal.deltabest.hint" },
  flag: { label: "settings.rows.tinyPedal.flag.label", hint: "settings.rows.tinyPedal.flag.hint" },
  gear: { label: "settings.rows.tinyPedal.gear.label", hint: "settings.rows.tinyPedal.gear.hint" },
  rpmLed: { label: "settings.rows.tinyPedal.rpmLed.label", hint: "settings.rows.tinyPedal.rpmLed.hint" },
  trailing: { label: "settings.rows.tinyPedal.trailing.label", hint: "settings.rows.tinyPedal.trailing.hint" },
  pedal: { label: "settings.rows.tinyPedal.pedal.label", hint: "settings.rows.tinyPedal.pedal.hint" },
  steeringWheel: { label: "settings.rows.tinyPedal.steeringWheel.label", hint: "settings.rows.tinyPedal.steeringWheel.hint" },
  onboard: { label: "settings.rows.tinyPedal.onboard.label", hint: "settings.rows.tinyPedal.onboard.hint" },
  fuel: { label: "settings.rows.tinyPedal.fuel.label", hint: "settings.rows.tinyPedal.fuel.hint" },
  tyreTemp: { label: "settings.rows.tinyPedal.tyreTemp.label", hint: "settings.rows.tinyPedal.tyreTemp.hint" },
  tyreWear: { label: "settings.rows.tinyPedal.tyreWear.label", hint: "settings.rows.tinyPedal.tyreWear.hint" },
  brakeTemp: { label: "settings.rows.tinyPedal.brakeTemp.label", hint: "settings.rows.tinyPedal.brakeTemp.hint" },
  trackMap: { label: "settings.rows.tinyPedal.trackMap.label", hint: "settings.rows.tinyPedal.trackMap.hint" },
  weather: { label: "settings.rows.tinyPedal.weather.label", hint: "settings.rows.tinyPedal.weather.hint" },
  radar: { label: "settings.rows.tinyPedal.radar.label", hint: "settings.rows.tinyPedal.radar.hint" },
  damage: { label: "settings.rows.tinyPedal.damage.label", hint: "settings.rows.tinyPedal.damage.hint" },
  frictionCircle: { label: "settings.rows.tinyPedal.frictionCircle.label", hint: "settings.rows.tinyPedal.frictionCircle.hint" },
  tyrePressure: { label: "settings.rows.tinyPedal.tyrePressure.label", hint: "settings.rows.tinyPedal.tyrePressure.hint" },
  brakePressure: { label: "settings.rows.tinyPedal.brakePressure.label", hint: "settings.rows.tinyPedal.brakePressure.hint" },
  electricMotor: { label: "settings.rows.tinyPedal.electricMotor.label", hint: "settings.rows.tinyPedal.electricMotor.hint" },
  steeringMeter: { label: "settings.rows.tinyPedal.steeringMeter.label", hint: "settings.rows.tinyPedal.steeringMeter.hint" },
  wheelTelemetry: { label: "settings.rows.tinyPedal.wheelTelemetry.label", hint: "settings.rows.tinyPedal.wheelTelemetry.hint" },
  suspension: { label: "settings.rows.tinyPedal.suspension.label", hint: "settings.rows.tinyPedal.suspension.hint" },
  pitEstimate: { label: "settings.rows.tinyPedal.pitEstimate.label", hint: "settings.rows.tinyPedal.pitEstimate.hint" },
  navigation: { label: "settings.rows.tinyPedal.navigation.label", hint: "settings.rows.tinyPedal.navigation.hint" },
};

const LIST_TEXT: Record<TinyPedalListMode, MessageKey> = {
  relative: "settings.rows.tinyPedal.list.options.relative",
  standings: "settings.rows.tinyPedal.list.options.standings",
  both: "settings.rows.tinyPedal.list.options.both",
  off: "settings.rows.tinyPedal.list.options.off",
};

const RADAR_SIZE_TEXT: Record<TinyPedalRadarSize, MessageKey> = {
  small: "settings.rows.tinyPedal.radarSize.options.small",
  medium: "settings.rows.tinyPedal.radarSize.options.medium",
  large: "settings.rows.tinyPedal.radarSize.options.large",
};

const partRow = (part: TinyPedalPart): RowDef => {
  const text = PART_TEXT[part];
  return toggle({
    id: `tinyPedal.${part}`,
    get label() {
      return t(text.label);
    },
    hint: () => t(text.hint),
    ...tinyPedal(
      (tp) => tp.show[part],
      (tp, on: boolean) => ({ ...tp, show: { ...tp.show, [part]: on } }),
    ),
  });
};

const listRow = choice("segmented", {
  id: "tinyPedal.list",
  get label() {
    return t("settings.rows.tinyPedal.list.label");
  },
  hint: () => t("settings.rows.tinyPedal.list.hint"),
  options: () => TINYPEDAL_LIST_MODES.map((id) => ({ id, label: t(LIST_TEXT[id]) })),
  ...tinyPedal<string>(
    (tp) => tp.list,
    (tp, list) => ({ ...tp, list: TINYPEDAL_LIST_MODES.includes(list as TinyPedalListMode) ? (list as TinyPedalListMode) : tp.list }),
  ),
});

const radarSizeRow = choice("segmented", {
  id: "tinyPedal.radarSize",
  get label() {
    return t("settings.rows.tinyPedal.radarSize.label");
  },
  hint: () => t("settings.rows.tinyPedal.radarSize.hint"),
  hidden: (env) => !env.settings.hud.tinyPedal.show.radar,
  options: () => TINYPEDAL_RADAR_SIZES.map((id) => ({ id, label: t(RADAR_SIZE_TEXT[id]) })),
  ...tinyPedal<string>(
    (tp) => tp.radarSize,
    (tp, size) => ({
      ...tp,
      radarSize: TINYPEDAL_RADAR_SIZES.includes(size as TinyPedalRadarSize) ? (size as TinyPedalRadarSize) : tp.radarSize,
    }),
  ),
});

const UNDER: Partial<Record<TinyPedalPart, RowDef>> = {
  session: listRow,
  radar: radarSizeRow,
};

export const TINYPEDAL_CORE_ROWS: readonly RowDef[] = TINYPEDAL_CORE_PARTS.flatMap((p) => {
  const under = UNDER[p];
  return under ? [partRow(p), under] : [partRow(p)];
});

export const TINYPEDAL_EXTRA_ROWS: readonly RowDef[] = TINYPEDAL_EXTRA_PARTS.map(partRow);

/** TinyPedal modular widget cards, shown while TinyPedal is the active HUD layout */
export function TinyPedalCard() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.display.tinyPedal");
  if (env.settings.hud.preset !== "tinypedal") return null;
  return (
    <>
      <SettingsCard title={tx("title")} description={tx("description")} rows={[...TINYPEDAL_CORE_ROWS]} />
      <SettingsCard title={tx("extraTitle")} description={tx("extraDescription")} rows={[...TINYPEDAL_EXTRA_ROWS]} />
    </>
  );
}
