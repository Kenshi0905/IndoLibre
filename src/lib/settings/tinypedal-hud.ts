/**
 * The TinyPedal layout's own modular widget settings (layout id "tinypedal"):
 * individual switches for every telemetry-backed TinyPedal widget, race list mode
 * (relative / standings / both / off), and proximity radar size. Saved with player
 * HUD settings; saves without it fall back cleanly to defaults.
 */

/** Core TinyPedal widgets shown on the main customization card */
export const TINYPEDAL_CORE_PARTS = [
  "session",
  "timing",
  "deltabest",
  "flag",
  "gear",
  "rpmLed",
  "trailing",
  "pedal",
  "steeringWheel",
  "onboard",
  "fuel",
  "tyreTemp",
  "tyreWear",
  "brakeTemp",
  "trackMap",
  "weather",
  "radar",
  "damage",
] as const;

/** Extra TinyPedal engineering & chassis widgets (off by default, toggleable individually) */
export const TINYPEDAL_EXTRA_PARTS = [
  "frictionCircle",
  "tyrePressure",
  "brakePressure",
  "electricMotor",
  "steeringMeter",
  "wheelTelemetry",
  "suspension",
  "pitEstimate",
  "navigation",
] as const;

export const TINYPEDAL_PARTS = [...TINYPEDAL_CORE_PARTS, ...TINYPEDAL_EXTRA_PARTS] as const;
export type TinyPedalPart = (typeof TINYPEDAL_PARTS)[number];

export type TinyPedalListMode = "relative" | "standings" | "both" | "off";
export const TINYPEDAL_LIST_MODES: readonly TinyPedalListMode[] = ["relative", "standings", "both", "off"];

export type TinyPedalRadarSize = "small" | "medium" | "large";
export const TINYPEDAL_RADAR_SIZES: readonly TinyPedalRadarSize[] = ["small", "medium", "large"];
export const TINYPEDAL_RADAR_PX: Record<TinyPedalRadarSize, number> = { small: 128, medium: 156, large: 196 };

export interface TinyPedalHudSettings {
  /** Per-widget visibility switches */
  show: Record<TinyPedalPart, boolean>;
  /** Race timing list mode: relative cars, full standings, both stacked, or off */
  list: TinyPedalListMode;
  /** Proximity radar diameter preset */
  radarSize: TinyPedalRadarSize;
}

const DEFAULT_SHOW: Record<TinyPedalPart, boolean> = {
  // Core widgets: on by default (matching TinyPedal's out-of-the-box layout + key sim essentials)
  session: true,
  timing: true,
  deltabest: true,
  flag: true,
  gear: true,
  rpmLed: true,
  trailing: true,
  pedal: true,
  steeringWheel: true,
  onboard: true,
  fuel: true,
  tyreTemp: true,
  tyreWear: true,
  brakeTemp: true,
  trackMap: true,
  weather: true,
  radar: true,
  damage: true,
  // Extra telemetry & chassis widgets: off by default so the screen stays crisp until enabled
  frictionCircle: false,
  tyrePressure: false,
  brakePressure: false,
  electricMotor: false,
  steeringMeter: false,
  wheelTelemetry: false,
  suspension: false,
  pitEstimate: false,
  navigation: false,
};

export const DEFAULT_TINYPEDAL_HUD: TinyPedalHudSettings = {
  show: { ...DEFAULT_SHOW },
  list: "relative",
  radarSize: "medium",
};

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Parse a saved TinyPedal settings block, filling any missing or invalid keys from defaults */
export function parseTinyPedalHud(v: unknown): TinyPedalHudSettings {
  const d = DEFAULT_TINYPEDAL_HUD;
  if (!isObj(v)) return { show: { ...d.show }, list: d.list, radarSize: d.radarSize };
  const raw = isObj(v.show) ? v.show : {};
  const show = { ...d.show };
  for (const p of TINYPEDAL_PARTS) {
    if (typeof raw[p] === "boolean") show[p] = raw[p] as boolean;
  }
  return {
    show,
    list: TINYPEDAL_LIST_MODES.includes(v.list as TinyPedalListMode) ? (v.list as TinyPedalListMode) : d.list,
    radarSize: TINYPEDAL_RADAR_SIZES.includes(v.radarSize as TinyPedalRadarSize)
      ? (v.radarSize as TinyPedalRadarSize)
      : d.radarSize,
  };
}
