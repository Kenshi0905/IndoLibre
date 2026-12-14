/**
 * The touch controls' named styles, as the mobile racers offer them (Settings > Controls > Touch > Control style, and
 * the first-run setup's touch choices): each sets the touch settings that make up the style, and any other mix of them
 * is the player's own ("custom").
 *
 * - tiltAuto: tilt to steer; the car accelerates and brakes for the corners itself (the easiest)
 * - tilt: tilt to steer, with the brake and throttle pedals
 * - sliders: the steering slider and the pedals
 * - wheel: an on-screen steering wheel and the pedals
 * - buttons: four buttons (left, right, brake, throttle), with the steering assist
 */
import type { TouchSettings } from "./player-settings";

export const TOUCH_PRESET_IDS = ["tiltAuto", "tilt", "sliders", "wheel", "buttons"] as const;
export type TouchPresetId = (typeof TOUCH_PRESET_IDS)[number];

type PresetFields = Pick<TouchSettings, "tiltSteer" | "layout" | "autoThrottle" | "autoBrake">;

export const TOUCH_PRESETS: Record<TouchPresetId, PresetFields> = {
  tiltAuto: { tiltSteer: true, layout: "sliders", autoThrottle: true, autoBrake: "high" },
  tilt: { tiltSteer: true, layout: "sliders", autoThrottle: false, autoBrake: "off" },
  sliders: { tiltSteer: false, layout: "sliders", autoThrottle: false, autoBrake: "off" },
  wheel: { tiltSteer: false, layout: "wheel", autoThrottle: false, autoBrake: "off" },
  buttons: { tiltSteer: false, layout: "buttons", autoThrottle: false, autoBrake: "off" },
};

/** The style these settings make, or "custom" when they mix two */
export function touchPresetOf(t: PresetFields): TouchPresetId | "custom" {
  for (const id of TOUCH_PRESET_IDS) {
    const p = TOUCH_PRESETS[id];
    // With tilt the steering is the device, so the steering pad's style doesn't tell two tilt styles apart
    if (p.tiltSteer === t.tiltSteer && (t.tiltSteer || p.layout === t.layout) && p.autoThrottle === t.autoThrottle && p.autoBrake === t.autoBrake)
      return id;
  }
  return "custom";
}

/** The touch settings with a style's fields set (the rest, such as tilt's range and the layout, kept) */
export function withTouchPreset(t: TouchSettings, id: TouchPresetId): TouchSettings {
  const p = TOUCH_PRESETS[id];
  // A tilt style keeps the pad's style the player had, which only shows if tilt is refused
  return { ...t, ...p, layout: p.tiltSteer ? t.layout : p.layout };
}
