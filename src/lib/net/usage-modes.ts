/**
 * What a usage report may say, shared by the game (usage.ts) and the Worker (cloudflare/api/usage.ts). No imports, so
 * the Worker takes nothing of the browser side with it.
 */

/** What kind of driving a stretch was */
export const USAGE_MODES = ["practice", "time_trial", "ai_race", "open_race", "room_race"] as const;
export type UsageMode = (typeof USAGE_MODES)[number];

export const isUsageMode = (value: unknown): value is UsageMode => typeof value === "string" && (USAGE_MODES as readonly string[]).includes(value);

/** Stretches shorter than this are not reported (half a minute) */
export const MIN_USAGE_MINUTES = 0.5;
/** One report counts at most this long */
export const MAX_USAGE_MINUTES = 240;

/**
 * Laps a report may claim per minute driven: the shortest circuit is under a kilometre, about 13 s a lap at a speed no
 * car reaches there, so six a minute is more than any real stretch completes
 */
export const MAX_LAPS_PER_MINUTE = 6;

/**
 * The laps a report counts: a whole number of laps, at most six a minute of the (capped) minutes plus the one under way
 * as it started; anything else (older builds send none) counts as none, and the rest of the report still counts
 */
export function usageLapsOf(raw: unknown, minutes: number): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) return 0;
  const cap = Math.floor(Math.min(Math.max(minutes, 0), MAX_USAGE_MINUTES) * MAX_LAPS_PER_MINUTE) + 1;
  return Math.min(raw, cap);
}

/**
 * Extra fields a report may carry, each optional (older builds send none). Each one is added up on its own, per day:
 * never crossed with the circuit or the country, so together they can't single a player out. Two fields cross the
 * frame-rate band with one other coarse field: `fps_device` (screen kind) and `fps_quality` (graphics preset).
 * Nothing else is crossed.
 */
export const USAGE_EXTRAS = {
  /** What the car is driven with: the input setting, or touch when the on-screen controls drive a keyboard setting */
  input: ["keyboard", "controller", "wheel", "touch"],
  /** The kind of screen: a fine pointer is a desktop; a coarse one a phone or a tablet by its short side; standalone VR headsets are `vr` */
  device: ["desktop", "tablet", "phone", "vr"],
  /** Water on the racing line when the stretch ended */
  weather: ["dry", "wet"],
  /** The assist preset */
  assists: ["pro", "semi_pro", "assisted"],
  /**
   * What drew the stretch: WebGL, WebGPU, or WebGL standing in for a WebGPU the player picked (Ultra) but the browser
   * or the GPU could not give
   */
  renderer: ["webgl", "webgpu", "webgl_fallback"],
  /** The graphics preset the player chose (before the automatic quality's steps) */
  quality: ["low", "medium", "high", "ultra"],
  /**
   * Frames drawn a second over the stretch's driving, in bands (usage-render.ts fpsBucket): under 30, 30-45, 45-60,
   * 60-90, 90-144, 144 and over. Left out when the stretch drew too little to say
   */
  fps: ["lt30", "30_45", "45_60", "60_90", "90_144", "144_up"],
  /** Drawn frames over 50 ms per minute of driving (usage-render.ts hitchBucket): none, under one, one to five, more */
  hitches: ["none", "lt1", "1_5", "5_up"],
  /**
   * Drawn frames far longer than the stretch's own typical frame, per minute of driving (frame-stats.ts STUTTER_*,
   * usage-render.ts hitchBucket's bands): a steady slow frame rate reads none, a fast one broken by spikes does not
   */
  stutter: ["none", "lt1", "1_5", "5_up"],
  /**
   * What held the stretch's frame rate (usage-render.ts usageHoldOf): nothing (free to run at the screen's rate), the
   * player's own 30 fps cap, or the browser or the system holding the page near 30 fps from the start (a battery
   * saver), most of the stretch's driving
   */
  hold: ["none", "own", "system30"],
  /**
   * The frame-rate band together with the kind of screen, `<device>_<fps>` (usage-render.ts usageFpsDeviceOf).
   * Left out when either is
   */
  fps_device: [
    "desktop_lt30", "desktop_30_45", "desktop_45_60", "desktop_60_90", "desktop_90_144", "desktop_144_up",
    "tablet_lt30", "tablet_30_45", "tablet_45_60", "tablet_60_90", "tablet_90_144", "tablet_144_up",
    "phone_lt30", "phone_30_45", "phone_45_60", "phone_60_90", "phone_90_144", "phone_144_up",
    "vr_lt30", "vr_30_45", "vr_45_60", "vr_60_90", "vr_90_144", "vr_144_up",
  ],
  /**
   * The frame-rate band together with the graphics preset, `<quality>_<fps>` (usage-render.ts usageFpsQualityOf).
   * Left out when either is
   */
  fps_quality: [
    "low_lt30", "low_30_45", "low_45_60", "low_60_90", "low_90_144", "low_144_up",
    "medium_lt30", "medium_30_45", "medium_45_60", "medium_60_90", "medium_90_144", "medium_144_up",
    "high_lt30", "high_30_45", "high_45_60", "high_60_90", "high_90_144", "high_144_up",
    "ultra_lt30", "ultra_30_45", "ultra_45_60", "ultra_60_90", "ultra_90_144", "ultra_144_up",
  ],
  /** Highest Automatic quality step reached during the stretch: none, partway down (mild), or hit its floor */
  auto_step: ["none", "mild", "floor"],
  /** Worst Compute Pressure CPU state seen during the stretch (Chromium only; omitted where unavailable) */
  pressure: ["nominal", "fair", "serious", "critical"],
  /** One-shot recovery noted before or during this stretch: track-load OOM kill, WebGL context loss, or WebGPU failure */
  recovery: ["oom", "gl_lost", "webgpu_fail"],
  /** Coarse browser-reported RAM band from navigator.deviceMemory (omitted where hidden, e.g. Safari/Firefox) */
  ram: ["lt4", "4", "8_up"],
  /** Coarse logical CPU core band from navigator.hardwareConcurrency */
  cores: ["le4", "5_8", "9_up"],
  /** Where the game is running: browser tab, installed web app, desktop launcher, Android app, or Apple App Store app */
  channel: ["web", "pwa", "launcher", "android", "apple"],
  /** Browser engine family */
  engine: ["chromium", "safari", "firefox", "other"],
  /** The GPU's maker only (usage-render.ts gpuClass), never its model or the renderer string */
  gpu: ["apple", "nvidia", "amd", "intel", "qualcomm", "arm", "imagination", "software", "other"],
} as const;
export type UsageExtraName = keyof typeof USAGE_EXTRAS | "build";
export type UsageExtras = { [K in keyof typeof USAGE_EXTRAS]?: (typeof USAGE_EXTRAS)[K][number] } & {
  /** The deployed build: the first seven hex digits of its commit */
  build?: string;
};

export const USAGE_BUILD_RE = /^[0-9a-f]{7}$/;

/** The extras of a report that are allowed values; anything else is left out, the rest of the report still counts */
export function usageExtrasOf(raw: Record<string, unknown>): UsageExtras {
  const out: Record<string, string> = {};
  for (const [name, allowed] of Object.entries(USAGE_EXTRAS)) {
    const value = raw[name];
    if (typeof value === "string" && (allowed as readonly string[]).includes(value)) out[name] = value;
  }
  if (typeof raw.build === "string" && USAGE_BUILD_RE.test(raw.build)) out.build = raw.build;
  return out as UsageExtras;
}

/**
 * What a stretch's pause menu was used for: opened at all, a rail action, a tab chosen, a quick setting changed, a
 * Settings page opened from its card. A report says which were used at least once in the stretch, never how often or
 * in what order; each is added up on its own per day (name "pause" in the extras' table), so the share of stretches
 * that used one can be read without anything tying one use to another.
 */
export const PAUSE_USES = [
  "opened",
  // The rail
  "resume", "restart", "flying_lap", "renderer", "end_qualifying", "race", "replay", "vr", "settings", "main_menu",
  // The tabs, chosen (Quick settings is open first: chosen means came back to it)
  "tab_quick", "tab_conditions", "tab_garage", "tab_corners", "tab_multiplayer", "tab_lap_times", "tab_feedback",
  // Quick settings changed
  "camera_view", "free_camera", "tv_camera", "fov", "mirror", "racing_line", "hud_layout", "autopilot",
  "volume", "race_music", "skip_track", "spotter", "ffb_strength", "steering_feel", "rumble", "mouse_steer",
  "mouse_pedals", "touch_layout", "tilt_steer", "recentre_tilt", "auto_accelerate", "auto_brake", "quality", "full_screen",
  // A card's button to its Settings page
  "link_camera", "link_hud", "link_ffb", "link_controls", "link_audio", "link_graphics",
] as const;
export type PauseUse = (typeof PAUSE_USES)[number];

/** The pause uses of a report: allowed names only, each once (anything else is left out, the report still counts) */
export function pauseUsesOf(raw: unknown): PauseUse[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set<string>(PAUSE_USES);
  return [...new Set(raw.filter((v): v is PauseUse => typeof v === "string" && allowed.has(v)))];
}
