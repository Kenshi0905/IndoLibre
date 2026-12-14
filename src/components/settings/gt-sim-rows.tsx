"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { t } from "@/i18n/runtime";
import type { MessageKey } from "@/i18n/types";
import { keyLabel } from "@/lib/input/bindings";
import {
  GT_SIM_LISTS,
  GT_SIM_PARTS,
  GT_SIM_RADAR_SIZES,
  type GtSimHudSettings,
  type GtSimList,
  type GtSimPart,
  type GtSimRadarSize,
} from "@/lib/settings/gt-sim-hud";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import { choice, lens, SettingsCard, toggle, type RowDef } from "./fields";
import { useSettingsEnv } from "./env";

/**
 * The ACC-Like layout's own card in Settings > Display > HUD, shown while that layout is chosen: a switch for each of
 * its elements, what its left-hand list shows (gt-sim-hud.ts: the same choice its key switches while driving) and the
 * radar's size
 */

const gtSim = <T,>(get: (g: GtSimHudSettings) => T, put: (g: GtSimHudSettings, value: T) => GtSimHudSettings) =>
  lens<T>(
    (s) => get(s.hud.gtSim),
    (s: PlayerSettings, value) => ({ ...s, hud: { ...s.hud, gtSim: put(s.hud.gtSim, value) } }),
  );

/** Each element's name and, where it needs one, its line under the name */
const PART_TEXT: Record<GtSimPart, { label: MessageKey; hint?: MessageKey }> = {
  timing: { label: "settings.rows.gtSim.timing.label", hint: "settings.rows.gtSim.timing.hint" },
  session: { label: "settings.rows.gtSim.session.label", hint: "settings.rows.gtSim.session.hint" },
  banner: { label: "settings.rows.gtSim.banner.label", hint: "settings.rows.gtSim.banner.hint" },
  relative: { label: "settings.rows.gtSim.relative.label", hint: "settings.rows.gtSim.relative.hint" },
  radar: { label: "settings.rows.gtSim.radar.label", hint: "settings.rows.gtSim.radar.hint" },
  cluster: { label: "settings.rows.gtSim.cluster.label", hint: "settings.rows.gtSim.cluster.hint" },
  tyres: { label: "settings.rows.gtSim.tyres.label", hint: "settings.rows.gtSim.tyres.hint" },
  damage: { label: "settings.rows.gtSim.damage.label", hint: "settings.rows.gtSim.damage.hint" },
  pit: { label: "settings.rows.gtSim.pit.label", hint: "settings.rows.gtSim.pit.hint" },
};

const LIST_TEXT: Record<GtSimList, MessageKey> = {
  relative: "settings.rows.gtSim.list.options.relative",
  standings: "settings.rows.gtSim.list.options.standings",
};

const partRow = (part: GtSimPart): RowDef => {
  const text = PART_TEXT[part];
  return toggle({
    id: `gtSim.${part}`,
    get label() { return t(text.label); },
    hint: text.hint ? () => t(text.hint!) : undefined,
    ...gtSim(
      (g) => g.show[part],
      (g, on: boolean) => ({ ...g, show: { ...g.show, [part]: on } }),
    ),
  });
};

const listRow = choice("segmented", {
  id: "gtSim.list",
  get label() { return t("settings.rows.gtSim.list.label"); },
  // With the key that switches it while driving, where one is bound (Controls)
  hint: (env) => {
    const hint = t("settings.rows.gtSim.list.hint");
    const code = env.settings.keys.gtSimList[0];
    return code ? `${hint} ${t("settings.rows.gtSim.list.keyHint", { key: keyLabel(code) })}` : hint;
  },
  // Only where the list is drawn
  hidden: (env) => !env.settings.hud.gtSim.show.relative,
  options: () => GT_SIM_LISTS.map((id) => ({ id, label: t(LIST_TEXT[id]) })),
  ...gtSim<string>(
    (g) => g.list,
    (g, list) => ({ ...g, list: GT_SIM_LISTS.includes(list as GtSimList) ? (list as GtSimList) : g.list }),
  ),
});

const RADAR_SIZE_TEXT: Record<GtSimRadarSize, MessageKey> = {
  small: "settings.rows.gtSim.radarSize.options.small",
  medium: "settings.rows.gtSim.radarSize.options.medium",
  large: "settings.rows.gtSim.radarSize.options.large",
};

const radarSizeRow = choice("segmented", {
  id: "gtSim.radarSize",
  get label() { return t("settings.rows.gtSim.radarSize.label"); },
  hint: () => t("settings.rows.gtSim.radarSize.hint"),
  // Only where the radar is drawn
  hidden: (env) => !env.settings.hud.gtSim.show.radar,
  options: () => GT_SIM_RADAR_SIZES.map((id) => ({ id, label: t(RADAR_SIZE_TEXT[id]) })),
  ...gtSim<string>(
    (g) => g.radarSize,
    (g, size) => ({ ...g, radarSize: GT_SIM_RADAR_SIZES.includes(size as GtSimRadarSize) ? (size as GtSimRadarSize) : g.radarSize }),
  ),
});

/** Rows drawn under an element's switch: the list's choice, the radar's size */
const UNDER: Partial<Record<GtSimPart, RowDef>> = { relative: listRow, radar: radarSizeRow };

/** The card's rows: the elements in screen order, each one's own choice under its switch */
export const GT_SIM_ROWS: readonly RowDef[] = GT_SIM_PARTS.flatMap((p) => {
  const under = UNDER[p];
  return under ? [partRow(p), under] : [partRow(p)];
});

/** The card, while the ACC-Like layout is the one chosen */
export function GtSimCard() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.display.gtSim");
  if (env.settings.hud.preset !== "gt-sim") return null;
  return <SettingsCard title={tx("title")} rows={[...GT_SIM_ROWS]} />;
}
