/**
 * The ACC-Like layout's own settings (layout id "gt-sim", laid out as a GT3 sim's race screen): a switch for each of
 * its elements, all on by default, whether its left-hand list shows the cars round the player on the road (relative)
 * or the running order (standings), and the radar's size. Saved with the HUD settings; a save without them gets the
 * defaults.
 */

/** The layout's elements, each with its own switch */
export const GT_SIM_PARTS = ["timing", "session", "banner", "relative", "radar", "cluster", "tyres", "damage", "pit"] as const;
export type GtSimPart = (typeof GT_SIM_PARTS)[number];

export type GtSimList = "relative" | "standings";
export const GT_SIM_LISTS: readonly GtSimList[] = ["relative", "standings"];

export type GtSimRadarSize = "small" | "medium" | "large";
export const GT_SIM_RADAR_SIZES: readonly GtSimRadarSize[] = ["small", "medium", "large"];
/** Each radar size against the medium one (the HUD size scales it on top, and the fit to the screen caps both) */
export const GT_SIM_RADAR_SCALE: Record<GtSimRadarSize, number> = { small: 0.8, medium: 1, large: 1.25 };

export interface GtSimHudSettings {
  /** Each element shown (true) or hidden */
  show: Record<GtSimPart, boolean>;
  /** The left-hand list: the cars round the player on the road, or the running order */
  list: GtSimList;
  /** The proximity radar in the middle of the screen */
  radarSize: GtSimRadarSize;
}

export const DEFAULT_GT_SIM_HUD: GtSimHudSettings = {
  show: Object.fromEntries(GT_SIM_PARTS.map((p) => [p, true])) as Record<GtSimPart, boolean>,
  list: "relative",
  radarSize: "medium",
};

/** The other list: the key that switches it while driving (bindings.ts `gtSimList`) and the settings card set the same choice */
export const switchGtSimList = (g: GtSimHudSettings): GtSimHudSettings => ({ ...g, list: g.list === "relative" ? "standings" : "relative" });

/**
 * The layout shows race control's calls and the pit stop itself while its race-message banner is on (that banner
 * carries the flags, penalties, track limits and pit calls). Switched off, they go back to the shared notices every
 * other layout uses, so no message is lost (`ownRaceControl`, `ownPit`).
 */
export const gtSimOwnsNotices = (hud: { gtSim?: GtSimHudSettings } | undefined): boolean => (hud?.gtSim ?? DEFAULT_GT_SIM_HUD).show.banner;

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** A save's ACC-Like settings: each switch a boolean or its default, the list and the radar size one of theirs */
export function parseGtSimHud(v: unknown): GtSimHudSettings {
  const d = DEFAULT_GT_SIM_HUD;
  if (!isObj(v)) return { show: { ...d.show }, list: d.list, radarSize: d.radarSize };
  const raw = isObj(v.show) ? v.show : {};
  const show = { ...d.show };
  for (const p of GT_SIM_PARTS) if (typeof raw[p] === "boolean") show[p] = raw[p] as boolean;
  return {
    show,
    list: GT_SIM_LISTS.includes(v.list as GtSimList) ? (v.list as GtSimList) : d.list,
    radarSize: GT_SIM_RADAR_SIZES.includes(v.radarSize as GtSimRadarSize) ? (v.radarSize as GtSimRadarSize) : d.radarSize,
  };
}
