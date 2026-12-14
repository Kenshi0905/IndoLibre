import { keyLabel, PAD_PEDALS, PAD_STEER_STICKS, pedalsOnTriggers, syncPedalsForSteerStick, type PadSteerStick } from "@/lib/input/bindings";
import { PAD_SENSITIVITY } from "@/lib/input/device-input";
import { FREE_LOOK_RANGE_MAX, FREE_LOOK_RANGE_MIN, rightStickBusy } from "@/lib/input/free-look";
import { ffbCurveFromSlider, ffbCurveSliderValue } from "@/lib/input/ffb-shaper";
import { presetChosen } from "@/lib/sim/player-aids";
import { HELMET_CAM_STRENGTH_MAX, HELMET_CAM_STRENGTH_MIN } from "@/lib/render/head-motion";
import { F1_WHEEL_CARS } from "@/lib/render/simhub-dash/choices";
import { HOSTED_CONTENT } from "@/lib/hosted-content";
import { MOUSE_PEDAL_DEADZONE_MAX, MOUSE_PEDAL_TRAVEL_MAX, MOUSE_PEDAL_TRAVEL_MIN } from "@/lib/input/mouse-pedals";
import { MOUSE_STEER_TRAVEL_MAX, MOUSE_STEER_TRAVEL_MIN } from "@/lib/input/mouse-steer";
import { TILT_DEAD_ZONE_MAX_DEG, TILT_LINEARITY_MAX, TILT_LINEARITY_MIN, isTouchDevice, requestTiltPermission } from "@/lib/input/touch-input";
import { mobileClassGpu } from "@/lib/vr/headset";
import { CAMERA_MODES, DEFAULT_DRIVING_CAMERA, DRIVING_CAMERA_MODES } from "@/lib/render/camera-modes";
import { RENDER_SCALE_FLOOR, UPSCALE_MODES, sharpLowStepAllowed } from "@/lib/render/adaptive-quality";
import { MAX_VISIBLE_CARS_CHOICES, autoMaxVisibleCars, parseMaxVisibleCars } from "@/lib/render/visible-cars";
import { CAMERA_FEEL_FOV_MAX_DEG } from "@/lib/render/camera-feel";
import { deviceGpuClass } from "@/lib/render/gpu-health";
import {
  AUTO_QUALITY_MIN_SCALES,
  carMirrorsByPreset,
  carMirrorsOn,
  COCKPIT_FOV_MAX_DEG,
  COCKPIT_FOV_MIN_DEG,
  DEFAULT_PLAYER_SETTINGS,
  defaultPlayerSettings,
  DEFAULT_TOUCH_SETTINGS,
  FPS_CAPS,
  TOUCH_AUTO_BRAKES,
  TOUCH_SIZE_MAX,
  TOUCH_OPACITY_MIN,
  TOUCH_SIZE_MIN,
  TOUCH_STEER_SENSITIVITY_MAX,
  TOUCH_STEER_SENSITIVITY_MIN,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  UI_SOUND_SET_CHOICES,
  type FpsCap,
  type PlayerSettings,
  type UiSoundSetChoice,
  withCarMirrors,
} from "@/lib/settings/player-settings";
import { applyUiSoundSettings, playUiSound, unlockUiSound, type UiSoundSetId } from "@/lib/audio/ui-sound-control";
import { TOUCH_PRESET_IDS, TOUCH_PRESETS, touchPresetOf, withTouchPreset } from "@/lib/settings/touch-presets";
import {
  facingAngleRad,
  pictureSize,
  SCREEN_LIMITS,
  SIDE_SCREEN_SCALES,
  tripleFits,
  tripleScreenAspect,
  type ScreenSettings,
} from "@/lib/display/screen-layout";
import { RACE_START_MODE_HINTS, RACE_START_MODE_LABELS, RACE_START_MODES, type RaceStartMode } from "@/lib/sim/race-start";
import { SIM_REALISM_LABELS, SIM_REALISM_LEVELS } from "@/lib/sim/sim-realism";
import { DAMAGE_LEVEL_LABELS, DAMAGE_LEVELS, type DamageLevel } from "@/lib/sim/car-damage";
import { ASSIST_SLIDERS, type AssistSliderSpec } from "@/lib/sim/steering-assist";
import { racingLineHeld } from "@/lib/sim/room-racing-line";
import {
  EDGE_LINE_COLOURS,
  RACING_LINE_COLOURS,
  RACING_LINE_LENGTHS,
  RACING_LINE_OPACITY_MAX,
  RACING_LINE_OPACITY_MIN,
  RACING_LINE_SHAPES,
  RACING_LINE_SHOWS,
  RACING_LINE_WARNINGS,
  type EdgeLineColour,
  type RacingLineColour,
  type RacingLineLength,
  type RacingLineShape,
  type RacingLineShows,
  type RacingLineWarning,
} from "@/lib/render/racing-line-style";
import type { AssistPreset } from "@/types/f1";
import { MUSIC_TRACKS, type MusicPool } from "@/lib/audio/music-catalog";
import { GT_LIKE_DAMAGE_MODES, REV_COUNTER_SETTINGS, type GtLikeSettings } from "@/lib/settings/gt-like-hud";
import { languageChoices } from "@/i18n/catalogs";
import { t } from "@/i18n/runtime";
import type { Messages } from "@/i18n/types";
import type { MessageKeys, NestedKeyOf } from "use-intl";
import type { SettingsEnv } from "./env";
import {
  audio,
  choice,
  graphics,
  hud,
  kb,
  lens,
  mouse,
  pad,
  pct,
  pctOrOff,
  profile,
  slider,
  toggle,
  top,
  touch,
  wheel,
  type RowDef,
} from "./fields";

/**
 * Every plain setting (a switch, a slider, a choice) with its one label, hint and default, as settings-tree.md
 * names them. Rows that need their own drawing (key bindings, calibration, the driver's colour) live with their pane.
 *
 * The text is read from the messages (settings.rows.<row id>) each time a row is drawn, never once at load, so a change
 * of language shows at once: labels are getters; hints, options and off reasons are functions.
 */

type Rows = Messages["settings"]["rows"];
/** A message under settings.rows, such as "racingLine.hint" */
type RowKey = MessageKeys<Rows, NestedKeyOf<Rows>>;
const rt = (key: RowKey, values?: Record<string, string | number>) => t(`settings.rows.${key}`, values);

const key = (env: SettingsEnv, action: keyof PlayerSettings["keys"]) => keyLabel(env.settings.keys[action][0]);
const ms = (v: number) => `${Math.round(v * 1000)} ms`;
const curve = (v: number, digits = 2) =>
  Math.abs(v - 1) < 0.025
    ? t("settings.values.linear")
    : t(v > 1 ? "settings.values.progressive" : "settings.values.aggressive", { value: v.toFixed(digits) });
const ui = <K extends keyof PlayerSettings["ui"]>(k: K) =>
  lens<PlayerSettings["ui"][K]>((s) => s.ui[k], (s, v) => ({ ...s, ui: { ...s.ui, [k]: v } }));
const units = <K extends keyof PlayerSettings["ui"]["units"]>(k: K) =>
  lens<PlayerSettings["ui"]["units"][K]>(
    (s) => s.ui.units[k],
    (s, v) => ({ ...s, ui: { ...s.ui, units: { ...s.ui.units, [k]: v } } }),
  );

// ---- Driving > Assists

export type AssistLevel = "beginner" | "intermediate" | "sim";

export const ASSIST_LEVELS: readonly { id: AssistLevel; label: string; detail: string; preset: AssistPreset; racingLine: boolean }[] = (
  [
    { id: "beginner", preset: "assisted", racingLine: true },
    { id: "intermediate", preset: "semi_pro", racingLine: true },
    { id: "sim", preset: "pro", racingLine: false },
  ] as const
).map((level) => ({
  ...level,
  get label() { return rt(`assistLevel.options.${level.id}`); },
  get detail() { return rt(`assistLevel.details.${level.id}`); },
}));

const levelOf = (preset: AssistPreset): AssistLevel => (preset === "assisted" ? "beginner" : preset === "pro" ? "sim" : "intermediate");

export const assistLevel = choice("tiles", {
  id: "assistLevel",
  get label() { return rt("assistLevel.label"); },
  options: ASSIST_LEVELS,
  read: (env) => levelOf(env.settings.assistPreset),
  off: (env) => env.rulesFixed,
  write: (env, id) => {
    const level = ASSIST_LEVELS.find((l) => l.id === id) ?? ASSIST_LEVELS[1];
    // A new preset puts its own TC and ABS on the car, also the next time it is made
    presetChosen(env.vehicleModel, env.settings.assistPreset, level.preset);
    env.update((s) => ({
      ...s,
      assistPreset: level.preset,
      racingLine: level.racingLine,
      // Beginner and Intermediate keep auto-clutch on so players don't stall unexpectedly; Sim leaves it as set
      autoClutch: level.id === "sim" ? s.autoClutch : true,
      // Beginners on a controller get its steering assist too
      gamepadAssist: level.id === "beginner" && s.device === "controller" ? true : s.gamepadAssist,
    }));
  },
  initial: () => levelOf(DEFAULT_PLAYER_SETTINGS.assistPreset),
});

const presetLens = top("assistPreset");

export const tcAbs = choice("segmented", {
  id: "assistPreset",
  get label() { return rt("assistPreset.label"); },
  options: () => [
    { id: "pro", label: rt("assistPreset.options.pro") },
    { id: "semi_pro", label: rt("assistPreset.options.semi_pro") },
    { id: "assisted", label: rt("assistPreset.options.assisted") },
  ],
  off: (env) => env.rulesFixed,
  ...presetLens,
  // A new preset puts its own TC and ABS on the car, also the next time it is made
  write: (env, id) => {
    presetChosen(env.vehicleModel, env.settings.assistPreset, id as AssistPreset);
    presetLens.write(env, id as AssistPreset);
  },
});

/** Why a row of the racing line is the room's to set right now (a private room's rule), or null */
const roomHeldLine = (env: SettingsEnv) => (racingLineHeld(env.racingLineRule) ? rt(`racingLine.roomHeld.${env.racingLineRule}`) : null);

export const racingLine = toggle({
  id: "racingLine",
  get label() { return rt("racingLine.label"); },
  hint: (env) => rt("racingLine.hint", { key: key(env, "racingLine") }),
  off: roomHeldLine,
  ...top("racingLine"),
});

// The racing line's options (racing-line-style.ts), under it in a small group of their own
const lineStyle = <K extends keyof PlayerSettings["racingLineStyle"]>(k: K) =>
  lens<PlayerSettings["racingLineStyle"][K]>(
    (s) => s.racingLineStyle[k],
    (s, v) => ({ ...s, racingLineStyle: { ...s.racingLineStyle, [k]: v } }),
  );

export const racingLineShows = choice("segmented", {
  id: "racingLineShows",
  get label() { return rt("racingLineShows.label"); },
  hint: () => rt("racingLineShows.hint"),
  options: () => RACING_LINE_SHOWS.map((id) => ({ id, label: rt(`racingLineShows.options.${id}`) })),
  off: roomHeldLine,
  ...lineStyle("shows"),
  write: (env, id) => lineStyle("shows").write(env, id as RacingLineShows),
});

export const racingLineFollowsGrip = toggle({
  id: "racingLineFollowsGrip",
  get label() { return rt("racingLineFollowsGrip.label"); },
  hint: () => rt("racingLineFollowsGrip.hint"),
  ...lineStyle("followsGrip"),
});

export const racingLineLength = choice("segmented", {
  id: "racingLineLength",
  get label() { return rt("racingLineLength.label"); },
  hint: () => rt("racingLineLength.hint"),
  options: () => RACING_LINE_LENGTHS.map((id) => ({ id, label: rt(`racingLineLength.options.${id}`) })),
  ...lineStyle("length"),
  write: (env, id) => lineStyle("length").write(env, id as RacingLineLength),
});

export const racingLineOpacity = slider({
  id: "racingLineOpacity",
  get label() { return rt("racingLineOpacity.label"); },
  min: RACING_LINE_OPACITY_MIN,
  max: RACING_LINE_OPACITY_MAX,
  step: 0.05,
  format: pct,
  ...lineStyle("opacity"),
});

export const racingLineColour = choice("segmented", {
  id: "racingLineColour",
  get label() { return rt("racingLineColour.label"); },
  hint: () => rt("racingLineColour.hint"),
  options: () => RACING_LINE_COLOURS.map((id) => ({ id, label: rt(`racingLineColour.options.${id}`) })),
  ...lineStyle("colour"),
  write: (env, id) => lineStyle("colour").write(env, id as RacingLineColour),
});

export const racingLineShape = choice("segmented", {
  id: "racingLineShape",
  get label() { return rt("racingLineShape.label"); },
  options: () => RACING_LINE_SHAPES.map((id) => ({ id, label: rt(`racingLineShape.options.${id}`) })),
  ...lineStyle("shape"),
  write: (env, id) => lineStyle("shape").write(env, id as RacingLineShape),
});

export const racingLineWarning = choice("segmented", {
  id: "racingLineWarning",
  get label() { return rt("racingLineWarning.label"); },
  hint: () => rt("racingLineWarning.hint"),
  options: () => RACING_LINE_WARNINGS.map((id) => ({ id, label: rt(`racingLineWarning.options.${id}`) })),
  ...lineStyle("warning"),
  write: (env, id) => lineStyle("warning").write(env, id as RacingLineWarning),
});

export const trackEdges = toggle({
  id: "trackEdges",
  get label() { return rt("trackEdges.label"); },
  hint: () => rt("trackEdges.hint"),
  ...lineStyle("edges"),
});

export const trackEdgeColour = choice("segmented", {
  id: "trackEdgeColour",
  get label() { return rt("trackEdgeColour.label"); },
  options: () => EDGE_LINE_COLOURS.map((id) => ({ id, label: rt(`trackEdgeColour.options.${id}`) })),
  hidden: (env) => !env.settings.racingLineStyle.edges,
  // With the line off in a room, the edges stay white (their braking colour would be the line)
  off: (env) => (env.racingLineRule === "off" ? rt("racingLine.roomHeld.off") : null),
  ...lineStyle("edgeColour"),
  write: (env, id) => lineStyle("edgeColour").write(env, id as EdgeLineColour),
});

/** The racing line's options, in the order they are drawn */
export const RACING_LINE_OPTION_ROWS: readonly RowDef[] = [
  racingLineShows,
  racingLineFollowsGrip,
  racingLineLength,
  racingLineOpacity,
  racingLineColour,
  racingLineShape,
  racingLineWarning,
  trackEdges,
  trackEdgeColour,
];

export const pitGuide = toggle({
  id: "pitGuide",
  get label() { return rt("pitGuide.label"); },
  hint: () => rt("pitGuide.hint"),
  ...top("pitGuide"),
});

export const autoGearbox = toggle({
  id: "autoGearbox",
  get label() { return rt("autoGearbox.label"); },
  hint: (env) => rt("autoGearbox.hint", { up: key(env, "shiftUp"), down: key(env, "shiftDown") }),
  ...top("autoGearbox"),
});

export const autoOvertake = toggle({
  id: "autoOvertake",
  get label() { return rt("autoOvertake.label"); },
  hint: (env) => rt("autoOvertake.hint", { key: key(env, "overtake") }),
  ...top("autoOvertake"),
});

/** Why no manual clutch is usable right now, or null when one is */
function autoClutchBlockReason(s: PlayerSettings): "gearbox" | "wheel" | "controller" | "touch" | "keyboard" | null {
  if (s.autoGearbox) return "gearbox";
  if (s.device === "wheel") return s.wheel.clutch !== null ? null : "wheel";
  if (s.device === "controller") return s.padTuning.pedalSources.clutch !== null ? null : "controller";
  const touchActive = s.touch.mode === "on" || (s.touch.mode === "auto" && isTouchDevice());
  if (touchActive) return "touch";
  return s.keys.clutch.length > 0 ? null : "keyboard";
}

export const autoClutch = toggle({
  id: "autoClutch",
  get label() { return rt("autoClutch.label"); },
  hint: (env) => {
    const reason = autoClutchBlockReason(env.settings);
    if (!env.settings.autoClutch && reason) return rt(`autoClutch.overridden.${reason}`);
    return rt("autoClutch.hint");
  },
  // Only block switching auto clutch OFF when no manual clutch is usable; if already off, keep it clickable so players can turn it back on or reset it
  off: (env) => {
    const reason = env.settings.autoClutch ? autoClutchBlockReason(env.settings) : null;
    return reason && rt(`autoClutch.off.${reason}`);
  },
  ...top("autoClutch"),
});

export const controllerSteerAssist = toggle({
  id: "gamepadAssist",
  get label() { return rt("gamepadAssist.label"); },
  hint: () => rt("gamepadAssist.hint"),
  ...top("gamepadAssist"),
});

export const throttleHelp = toggle({
  id: "exitAssist",
  get label() { return rt("exitAssist.label"); },
  hint: () => rt("exitAssist.hint"),
  ...kb("exitAssist"),
});

export const brakeHelp = toggle({
  id: "brakeAssist",
  get label() { return rt("brakeAssist.label"); },
  hint: () => rt("brakeAssist.hint"),
  ...kb("brakeAssist"),
});

export const realism = choice("segmented", {
  id: "realism",
  get label() { return rt("realism.label"); },
  hint: (env) => SIM_REALISM_LABELS[env.settings.realism].detail,
  options: () => SIM_REALISM_LEVELS.map((id) => ({ id, label: SIM_REALISM_LABELS[id].label })),
  off: (env) => env.rulesFixed,
  ...top("realism"),
});

/** What each practice damage level does (an AI race sets its own in the race rules, an online race the room's) */
const PRACTICE_DAMAGE_HINTS: Record<DamageLevel, string> = {
  get off() { return rt("practiceDamage.hints.off"); },
  get reduced() { return rt("practiceDamage.hints.reduced"); },
  get full() { return rt("practiceDamage.hints.full"); },
};

export const practiceDamage = choice("segmented", {
  id: "practiceDamage",
  get label() { return rt("practiceDamage.label"); },
  hint: (env) => PRACTICE_DAMAGE_HINTS[env.settings.practiceDamage],
  options: () => DAMAGE_LEVELS.map((id) => ({ id, label: DAMAGE_LEVEL_LABELS[id] })),
  ...top("practiceDamage"),
});

/** A standing start's launch, kept with the race setup: the pre-race rules show the same choice */
export const launch = choice("segmented", {
  id: "launch",
  get label() { return rt("launch.label"); },
  hint: (env) => (env.settings.autoGearbox ? rt("autoClutch.off.gearbox") : RACE_START_MODE_HINTS[env.settings.race.launch]),
  off: (env) => (env.settings.autoGearbox ? rt("autoClutch.off.gearbox") : null),
  options: (env) =>
    RACE_START_MODES.map((id) => ({
      id,
      label: RACE_START_MODE_LABELS[id],
      disabled: env.settings.autoGearbox && id === "manual",
    })),
  read: (env) => (env.settings.autoGearbox ? "assisted" : env.settings.race.launch),
  initial: () => DEFAULT_PLAYER_SETTINGS.race.launch,
  write: (env, id) => env.update((s) => ({ ...s, race: { ...s.race, launch: id as RaceStartMode } })),
});

export const ghost = toggle({
  id: "ghost",
  get label() { return rt("ghost.label"); },
  ...top("ghost"),
});

// ---- Driving > Steering help

/** A device's steering assist sliders; the countersteer cap stops at the current car's lock */
export function assistSliders(device: "keyboard" | "controller"): RowDef[] {
  const field = device === "keyboard" ? kb : pad;
  return ASSIST_SLIDERS.map((spec: AssistSliderSpec) => {
    const lockMax = (env: SettingsEnv) =>
      spec.key === "maxSelfSteerAngleDeg" && env.steerLockDeg !== undefined
        ? Math.max(spec.min, Math.min(spec.max, Math.floor(env.steerLockDeg)))
        : spec.max;
    return slider({
      id: `${device}-${spec.key}`,
      get label() { return spec.label; },
      hint: () => spec.hint,
      advanced: true,
      min: spec.min,
      max: lockMax,
      step: spec.step,
      format: (v, env) =>
        spec.key === "maxSelfSteerAngleDeg" && v >= lockMax(env) && env.steerLockDeg !== undefined
          ? t("settings.values.fullLock", { value: spec.format(v) })
          : spec.format(v),
      ...field(spec.key),
    });
  });
}

export const pedalHelpStrength = slider({
  id: "pedalAssistStrength",
  get label() { return rt("pedalAssistStrength.label"); },
  hint: () => rt("pedalAssistStrength.hint"),
  advanced: true,
  min: 0,
  max: 1,
  step: 0.05,
  format: pct,
  ...kb("pedalAssistStrength"),
});

// ---- Controls > Keyboard

export const mouseSteer = toggle({
  id: "mouseSteer",
  get label() { return rt("mouseSteer.label"); },
  hint: (env) => rt("mouseSteer.hint", { key: key(env, "mouseSteer") }),
  ...top("mouseSteer"),
});

/**
 * The mouse pedals ride on mouse steering (its key switches both) and show only with it; the height's tuning only with
 * the pedals on the pointer's height, and the buttons' shifts only with the pedals off the buttons
 */
const noMouseSteer = (env: SettingsEnv) => !env.settings.mouseSteer;
const noHeightPedals = (env: SettingsEnv) => noMouseSteer(env) || env.settings.mousePedals.mode !== "height";

export const mousePedals = choice("segmented", {
  id: "mousePedals",
  get label() { return rt("mousePedals.label"); },
  hint: (env) => {
    const mode = env.settings.mousePedals.mode;
    return mode === "height" ? rt("mousePedals.hint") : mode === "buttons" ? rt("mousePedals.buttonsHint") : undefined;
  },
  options: () => [
    { id: "off", label: t("settings.values.off") },
    { id: "height", label: rt("mousePedals.options.height") },
    { id: "buttons", label: rt("mousePedals.options.buttons") },
  ],
  hidden: noMouseSteer,
  ...mouse("mode"),
});

export const mouseButtonShift = toggle({
  id: "mouseButtonShift",
  get label() { return rt("mouseButtonShift.label"); },
  hint: () => rt("mouseButtonShift.hint"),
  hidden: (env) => noMouseSteer(env) || env.settings.mousePedals.mode === "buttons",
  ...mouse("buttonShift"),
});

/** Mouse steering's sensitivity: how far from the middle full lock is (#376) */
export const mouseSteerTravel = slider({
  id: "mouseSteerTravel",
  get label() { return rt("mouseSteerTravel.label"); },
  hint: () => rt("mouseSteerTravel.hint"),
  min: MOUSE_STEER_TRAVEL_MIN,
  max: MOUSE_STEER_TRAVEL_MAX,
  step: 0.05,
  format: pct,
  hidden: noMouseSteer,
  ...top("mouseSteerTravel"),
});

/** Controls > Keyboard's Mouse card: steering and its travel, then the pedals, the buttons' shifts and the height's tuning */
export const mouseRows: RowDef[] = [
  mouseSteer,
  mouseSteerTravel,
  mousePedals,
  mouseButtonShift,
  slider({
    id: "mousePedalTravel",
    get label() { return rt("mousePedalTravel.label"); },
    hint: () => rt("mousePedalTravel.hint"),
    advanced: true,
    min: MOUSE_PEDAL_TRAVEL_MIN,
    max: MOUSE_PEDAL_TRAVEL_MAX,
    step: 0.05,
    format: pct,
    hidden: noHeightPedals,
    ...mouse("travel"),
  }),
  slider({
    id: "mousePedalDeadzone",
    get label() { return rt("mousePedalDeadzone.label"); },
    hint: () => rt("mousePedalDeadzone.hint"),
    advanced: true,
    min: 0,
    max: MOUSE_PEDAL_DEADZONE_MAX,
    step: 0.01,
    format: pct,
    hidden: noHeightPedals,
    ...mouse("deadzone"),
  }),
  toggle({
    id: "mousePedalInvert",
    get label() { return rt("mousePedalInvert.label"); },
    hint: () => rt("mousePedalInvert.hint"),
    advanced: true,
    hidden: noHeightPedals,
    ...mouse("invert"),
  }),
];

export const keyboardFeel: RowDef[] = [
  slider({ id: "throttleRiseS", get label() { return rt("throttleRiseS.label"); }, advanced: true, min: 0, max: 1, step: 0.01, format: ms, ...kb("throttleRiseS") }),
  slider({ id: "brakeRiseS", get label() { return rt("brakeRiseS.label"); }, advanced: true, min: 0, max: 1, step: 0.01, format: ms, ...kb("brakeRiseS") }),
  slider({
    id: "steerRiseS",
    get label() { return rt("steerRiseS.label"); },
    hint: () => rt("steerRiseS.hint"),
    advanced: true,
    min: 0.05,
    max: 1,
    step: 0.01,
    format: ms,
    ...kb("steerRiseS"),
  }),
  slider({ id: "steerReturnS", get label() { return rt("steerReturnS.label"); }, advanced: true, min: 0.05, max: 1, step: 0.01, format: ms, ...kb("steerReturnS") }),
  slider({ id: "steerSensitivity", get label() { return rt("steerSensitivity.label"); }, hint: () => rt("steerSensitivity.hint"), min: 0.5, max: 1.5, step: 0.05, format: (v) => `${v.toFixed(2)}x`, ...kb("steerSensitivity") }),
  slider({ id: "halfThrottle", get label() { return rt("halfThrottle.label"); }, advanced: true, min: 0.2, max: 0.9, step: 0.01, format: pct, ...kb("halfThrottle") }),
  slider({ id: "halfBrake", get label() { return rt("halfBrake.label"); }, advanced: true, min: 0.2, max: 0.9, step: 0.01, format: pct, ...kb("halfBrake") }),
];

// ---- Controls > Controller

export const vibration = toggle({
  id: "rumble",
  get label() { return rt("rumble.label"); },
  read: (env) => env.rumble,
  write: (env, on) => {
    if (on !== env.rumble) env.onToggleRumble();
  },
  initial: () => true,
});

/** Steering speed and the inner dead zone start from the chosen steering feel */
const feel = (env: SettingsEnv) => PAD_SENSITIVITY[env.settings.padSensitivity];

/** With the pedals off the triggers (stick pedals), the triggers shift gears: nothing pulses in them */
export const needsTriggerPedals = (env: SettingsEnv) =>
  pedalsOnTriggers(env.settings.padTuning.pedalSources) ? null : t("settings.off.triggerPedals");
const onStick = (env: SettingsEnv) => PAD_PEDALS.some((p) => env.settings.padTuning.pedalSources[p]?.kind === "axis");

/**
 * The stick that steers (#342). While a stick steers, stick pedals never share it: moving the steering onto the stick
 * they are on takes them to the other stick (`syncPedalsForSteerStick`). While phone tilt steers instead, pedals stay
 * where the player mapped them on either stick (gyro steering only adds to the stick, so it keeps the rule).
 */
export const steerStick = choice("segmented", {
  id: "steerStick",
  get label() { return rt("steerStick.label"); },
  hint: (env) =>
    env.settings.padTuning.phoneTilt
      ? rt("steerStick.hintPhoneTilt")
      : env.settings.padTuning.steerStick === "right"
        ? rt(onStick(env) ? "steerStick.hintRightPedals" : "steerStick.hintRight")
        : undefined,
  options: () => PAD_STEER_STICKS.map((id) => ({ id, label: rt(`steerStick.options.${id}`) })),
  read: (env) => env.settings.padTuning.steerStick,
  write: (env, id) =>
    env.update((s) => {
      const stick = id as PadSteerStick;
      const pedalSources = syncPedalsForSteerStick(s.padTuning.pedalSources, stick, { phoneTilt: s.padTuning.phoneTilt });
      return { ...s, padTuning: { ...s.padTuning, steerStick: stick, pedalSources } };
    }),
  initial: () => DEFAULT_PLAYER_SETTINGS.padTuning.steerStick,
});

export const controllerFineTuning: RowDef[] = [
  slider({
    id: "steeringRate",
    get label() { return rt("steeringRate.label"); },
    advanced: true,
    min: 0.1,
    max: 1.5,
    step: 0.05,
    format: (v) => `${v.toFixed(2)}x`,
    ...pad("steeringRate"),
    initial: (env) => feel(env).steeringRate,
  }),
  slider({
    id: "deadzone",
    get label() { return rt("deadzone.label"); },
    advanced: true,
    min: 0,
    max: 0.3,
    step: 0.01,
    format: pct,
    ...pad("deadzone"),
    initial: (env) => feel(env).deadzone,
  }),
  slider({ id: "outerDeadzone", get label() { return rt("outerDeadzone.label"); }, advanced: true, min: 0, max: 0.3, step: 0.01, format: pct, ...pad("outerDeadzone") }),
  slider({
    id: "linearity",
    get label() { return rt("linearity.label"); },
    hint: () => rt("linearity.hint"),
    advanced: true,
    min: 0.5,
    max: 3,
    step: 0.05,
    format: (v) => (Math.abs(v - 1) < 0.025 ? t("settings.values.linear") : v.toFixed(2)),
    ...pad("linearity"),
  }),
  slider({
    id: "throttleGamma",
    get label() { return rt("throttleGamma.label"); },
    hint: () => rt("throttleGamma.hint"),
    advanced: true,
    min: 0.5,
    max: 3,
    step: 0.05,
    format: (v) => curve(v),
    ...pad("throttleGamma"),
  }),
  slider({
    id: "brakeGamma",
    get label() { return rt("brakeGamma.label"); },
    hint: () => rt("brakeGamma.hint"),
    advanced: true,
    min: 0.5,
    max: 3,
    step: 0.05,
    format: (v) => curve(v),
    ...pad("brakeGamma"),
  }),
  slider({
    id: "stickPedalDeadzone",
    get label() { return rt("stickPedalDeadzone.label"); },
    advanced: true,
    min: 0,
    max: 0.3,
    step: 0.01,
    format: pct,
    off: (env) => (onStick(env) ? null : rt("stickPedalDeadzone.off")),
    ...pad("stickPedalDeadzone"),
  }),
];

export const triggerRumble = toggle({
  id: "triggerRumble",
  get label() { return rt("triggerRumble.label"); },
  hint: () => rt("triggerRumble.hint"),
  advanced: true,
  off: needsTriggerPedals,
  ...pad("triggerRumble"),
});

export const triggerSlip = toggle({
  id: "triggerSlipAlwaysOn",
  get label() { return rt("triggerSlipAlwaysOn.label"); },
  advanced: true,
  off: (env) => needsTriggerPedals(env) ?? (env.settings.padTuning.triggerRumble ? null : rt("triggerSlipAlwaysOn.off")),
  ...pad("triggerSlipAlwaysOn"),
});

// ---- Controls > Controller > Look around

/** The right stick steers (when phone tilt is off), or a pedal is on it (the stick pedals, a clutch on it): the stick can't also turn the head */
const rightStickTaken = (env: SettingsEnv) =>
  !env.settings.padTuning.phoneTilt && env.settings.padTuning.steerStick === "right"
    ? rt("freeLook.offSteerStick")
    : rightStickBusy(env.settings.padTuning.pedalSources)
      ? rt("freeLook.offStickPedals")
      : null;
const lookOff = (env: SettingsEnv) => rightStickTaken(env) ?? (env.settings.padTuning.freeLook ? null : rt("freeLookRange.off"));

export const freeLookRows: RowDef[] = [
  toggle({
    id: "freeLook",
    get label() { return rt("freeLook.label"); },
    hint: () => rt("freeLook.hint"),
    off: rightStickTaken,
    ...pad("freeLook"),
  }),
  slider({
    id: "freeLookRange",
    get label() { return rt("freeLookRange.label"); },
    advanced: true,
    min: FREE_LOOK_RANGE_MIN,
    max: FREE_LOOK_RANGE_MAX,
    step: 0.05,
    mark: 1,
    format: pct,
    off: lookOff,
    ...pad("freeLookRange"),
  }),
  toggle({
    id: "freeLookInvertY",
    get label() { return rt("freeLookInvertY.label"); },
    off: lookOff,
    ...pad("freeLookInvertY"),
  }),
];

export const gamepadEvents = toggle({
  id: "gamepadEvents",
  get label() { return rt("gamepadEvents.label"); },
  hint: () => rt("gamepadEvents.hint"),
  advanced: true,
  ...top("gamepadEvents"),
});

// ---- Controls > Wheel

export const wheelSteerFilters: RowDef[] = [
  slider({
    id: "steerDeadzone",
    get label() { return rt("steerDeadzone.label"); },
    advanced: true,
    min: 0,
    max: 0.1,
    step: 0.005,
    format: (v) => `${(v * 100).toFixed(1)}%`,
    ...wheel("steerDeadzone"),
  }),
  slider({
    id: "steerSmoothingS",
    get label() { return rt("steerSmoothingS.label"); },
    advanced: true,
    min: 0,
    max: 0.08,
    step: 0.005,
    format: (v) => (v <= 0 ? t("settings.values.off") : ms(v)),
    ...wheel("steerSmoothingS"),
  }),
];

export const wheelBrakeCurve = slider({
  id: "wheelBrakeGamma",
  get label() { return rt("wheelBrakeGamma.label"); },
  hint: () => rt("wheelBrakeGamma.hint"),
  advanced: true,
  min: 0.5,
  max: 2.5,
  step: 0.1,
  format: (v) => curve(v, 1),
  ...wheel("brakeGamma"),
});

// ---- Controls > Touch

const noTouch = () => (isTouchDevice() ? null : t("settings.off.touchScreen"));
const touchOff = (env: SettingsEnv) => (env.settings.touch.mode === "off" ? rt("touchLayout.off") : null);

export const touchMode = choice("segmented", {
  id: "touchMode",
  get label() { return rt("touchMode.label"); },
  options: () => [
    { id: "auto", label: rt("touchMode.options.auto") },
    { id: "on", label: rt("touchMode.options.on") },
    { id: "off", label: rt("touchMode.options.off") },
  ],
  ...touch("mode"),
});

export const touchLayout = choice("segmented", {
  id: "touchLayout",
  get label() { return rt("touchLayout.label"); },
  hint: () => rt("touchLayout.hint"),
  off: (env) => (env.settings.touch.mode === "off" ? rt("touchLayout.off") : null),
  options: () => [
    { id: "sliders", label: rt("touchLayout.options.sliders") },
    { id: "wheel", label: rt("touchLayout.options.wheel") },
    { id: "buttons", label: rt("touchLayout.options.buttons") },
  ],
  ...touch("layout"),
});

/** The touch controls' named styles (touch-presets.ts); a mix of their settings shows none chosen */
export const touchPreset = choice("tiles", {
  id: "touchPreset",
  get label() { return rt("touchPreset.label"); },
  off: (env) => (env.settings.touch.mode === "off" ? rt("touchLayout.off") : null),
  columns: 2,
  options: () =>
    TOUCH_PRESET_IDS.map((id) => ({ id, label: rt(`touchPreset.options.${id}`), detail: rt(`touchPreset.details.${id}`) })),
  read: (env) => touchPresetOf(env.settings.touch),
  // A tilt style asks for motion access inside this tap (iOS shows its prompt only then); refused, the controls fall
  // back to the slider on track and offer a retry
  write: (env, id) => {
    const preset = TOUCH_PRESET_IDS.find((p) => p === id);
    if (!preset) return;
    if (TOUCH_PRESETS[preset].tiltSteer) void requestTiltPermission();
    env.update((s) => ({ ...s, touch: withTouchPreset(s.touch, preset) }));
  },
  initial: () => touchPresetOf(DEFAULT_TOUCH_SETTINGS),
});

/** The car accelerates by itself while the touch controls drive (touch-drive-assist.ts) */
export const touchAutoThrottle = toggle({
  id: "touchAutoThrottle",
  get label() { return rt("touchAutoThrottle.label"); },
  hint: () => rt("touchAutoThrottle.hint"),
  off: touchOff,
  ...touch("autoThrottle"),
});

/** The car brakes for the corners by itself while the touch controls drive (touch-drive-assist.ts) */
export const touchAutoBrake = choice("segmented", {
  id: "touchAutoBrake",
  get label() { return rt("touchAutoBrake.label"); },
  hint: () => rt("touchAutoBrake.hint"),
  off: touchOff,
  options: () => TOUCH_AUTO_BRAKES.map((id) => ({ id, label: rt(`touchAutoBrake.options.${id}`) })),
  ...touch("autoBrake"),
});

const tiltSteerLens = touch("tiltSteer");

export const tiltSteer = toggle({
  id: "tiltSteer",
  get label() { return rt("tiltSteer.label"); },
  off: noTouch,
  ...tiltSteerLens,
  // iOS sends tilt only once the player allows it, and shows its prompt only to a request made inside a tap: this
  // switch's tap is one, so the prompt comes as tilt is turned on (as it does in the setup's Tilt choice). Refused,
  // the touch controls fall back to the slider and offer a retry on track.
  write: (env, on) => {
    if (on) void requestTiltPermission();
    tiltSteerLens.write(env, on);
  },
});

/** The tilt rows set touch tilt and the controller's phone tilt alike: either one on uses them */
const needsTilt = (env: SettingsEnv) =>
  noTouch() ?? (env.settings.touch.tiltSteer || env.settings.padTuning.phoneTilt ? null : rt("tiltRangeDeg.off"));

export const tiltRange = slider({
  id: "tiltRangeDeg",
  get label() { return rt("tiltRangeDeg.label"); },
  hint: () => rt("tiltRangeDeg.hint"),
  off: needsTilt,
  min: 10,
  max: 60,
  step: 1,
  format: (v) => `${Math.round(v)}°`,
  ...touch("tiltRangeDeg"),
});

/** Progressive response curve for fine tilt micro-adjustments around straight ahead (tilt-steer.ts, #345) */
export const tiltLinearity = slider({
  id: "tiltLinearity",
  get label() { return rt("tiltLinearity.label"); },
  hint: () => rt("tiltLinearity.hint"),
  off: needsTilt,
  min: TILT_LINEARITY_MIN,
  max: TILT_LINEARITY_MAX,
  step: 0.1,
  mark: 1,
  format: (v) => curve(v, 1),
  ...touch("tiltLinearity"),
});

/** How far the device turns before tilt steers at all (tilt-steer.ts `tiltSteerValue`) */
export const tiltDeadZone = slider({
  id: "tiltDeadZoneDeg",
  get label() { return rt("tiltDeadZoneDeg.label"); },
  hint: () => rt("tiltDeadZoneDeg.hint"),
  off: needsTilt,
  min: 0,
  max: TILT_DEAD_ZONE_MAX_DEG,
  step: 0.5,
  format: (v) => `${Number.isInteger(v) ? v : v.toFixed(1)}°`,
  ...touch("tiltDeadZoneDeg"),
});

export const tiltInvert = toggle({
  id: "tiltInvert",
  get label() { return rt("tiltInvert.label"); },
  hint: () => rt("tiltInvert.hint"),
  off: needsTilt,
  ...touch("tiltInvert"),
});

const phoneTiltLens = pad("phoneTilt");

/**
 * The phone's own tilt steers while a controller drives (phone-tilt.ts): a phone clamped in a controller like a Razer
 * Kishi or Backbone. It steers with the tilt rows above; the controller keeps the pedals and buttons
 */
export const phoneTilt = toggle({
  id: "phoneTilt",
  get label() { return rt("phoneTilt.label"); },
  hint: () => rt("phoneTilt.hint"),
  off: noTouch,
  ...phoneTiltLens,
  // As Tilt to steer: iOS shows its motion prompt only to a request made inside a tap, and this switch's tap is one.
  // Switching it off hands steering back to the stick, so any pedal on that stick moves to the other one.
  write: (env, on) => {
    if (on) void requestTiltPermission();
    env.update((s) => {
      const pedalSources = on
        ? s.padTuning.pedalSources
        : syncPedalsForSteerStick(s.padTuning.pedalSources, s.padTuning.steerStick, { phoneTilt: false });
      return { ...s, padTuning: { ...s.padTuning, phoneTilt: on, pedalSources } };
    });
  },
});

/** Sensitivity multiplier for on-screen analogue steering (slider and wheel, #213) */
export const touchSteerSensitivity = slider({
  id: "touchSteerSensitivity",
  get label() { return rt("touchSteerSensitivity.label"); },
  hint: () => rt("touchSteerSensitivity.hint"),
  off: (env) =>
    touchOff(env) ??
    (env.settings.touch.tiltSteer
      ? rt("touchSteerSensitivity.offTilt")
      : env.settings.touch.layout === "buttons"
        ? rt("touchSteerSensitivity.offButtons")
        : null),
  min: TOUCH_STEER_SENSITIVITY_MIN,
  max: TOUCH_STEER_SENSITIVITY_MAX,
  step: 0.05,
  mark: 1,
  format: pct,
  ...touch("steerSensitivity"),
});

// The touch controls' size and place (touch-layout.ts): each drawn on the screen as it changes (TouchPlacement)

export const touchSize = slider({
  id: "touchSize",
  get label() { return rt("touchSize.label"); },
  hint: () => rt("touchSize.hint"),
  off: touchOff,
  min: TOUCH_SIZE_MIN,
  max: TOUCH_SIZE_MAX,
  step: 0.05,
  mark: 1,
  format: pct,
  ...touch("size"),
});

/** A share of the room the controls have on this screen: 100 % is as far as they go without touching anything */
export const touchInset = slider({
  id: "touchInset",
  get label() { return rt("touchInset.label"); },
  hint: () => rt("touchInset.hint"),
  off: touchOff,
  min: 0,
  max: 1,
  step: 0.05,
  format: pct,
  ...touch("inset"),
});

export const touchLift = slider({
  id: "touchLift",
  get label() { return rt("touchLift.label"); },
  hint: () => rt("touchLift.hint"),
  off: touchOff,
  min: 0,
  max: 1,
  step: 0.05,
  format: pct,
  ...touch("lift"),
});

/** How solid the touch controls are drawn: fainter shows more of the track, and a press lands the same */
export const touchOpacity = slider({
  id: "touchOpacity",
  get label() { return rt("touchOpacity.label"); },
  hint: () => rt("touchOpacity.hint"),
  off: touchOff,
  min: TOUCH_OPACITY_MIN,
  max: 1,
  step: 0.05,
  format: pct,
  ...touch("opacity"),
});

// ---- Force feedback

/** An effect's strength slider; its label and hint are read from the messages when drawn */
const fx = (id: keyof PlayerSettings["wheel"], label: () => string, hint?: () => string, step = 5): RowDef =>
  slider({
    id,
    get label() { return label(); },
    hint,
    advanced: true,
    min: 0,
    max: 1,
    step: step / 100,
    format: pctOrOff,
    ...wheel(id as "ffbKerb"),
  });

export const ffbOn = toggle({ id: "ffbEnabled", get label() { return rt("ffbEnabled.label"); }, ...wheel("ffbEnabled") });

/** The car's own strength and minimum force (set from the force meter), which it drives with instead of the global ones */
const ownFfb = (env: SettingsEnv) => env.settings.wheel.ffbPerCar?.[env.vehicleModel];
const carName = (env: SettingsEnv) => env.vehicleLabel?.(env.vehicleModel) ?? env.vehicleModel;

/**
 * A force feedback strength value: the car's own while it has one (the force meter's "Set for this car"), else the
 * global one. The slider edits the one the car drives with, and its hint says which: a global slider that moved but did
 * nothing in a car with its own was the bug. "Use global" (the per-car list) drops the car's own
 */
function ffbStrengthLens(field: "gain" | "minForce", global: "ffbGain" | "ffbMinForce") {
  const lensGlobal = wheel(global);
  return {
    read: (env: SettingsEnv) => ownFfb(env)?.[field] ?? env.settings.wheel[global],
    write: (env: SettingsEnv, value: number) => {
      const vehicle = env.vehicleModel;
      env.update((s) => {
        const own = s.wheel.ffbPerCar?.[vehicle];
        if (!own) return { ...s, wheel: { ...s.wheel, [global]: value } };
        return { ...s, wheel: { ...s.wheel, ffbPerCar: { ...s.wheel.ffbPerCar, [vehicle]: { ...own, [field]: value } } } };
      });
    },
    initial: lensGlobal.initial,
  };
}

export const ffbStrength = slider({
  id: "ffbGain",
  get label() { return rt("ffbGain.label"); },
  hint: (env) => (ownFfb(env) ? rt("ffbGain.hintOwn", { car: carName(env), global: pct(env.settings.wheel.ffbGain) }) : undefined),
  min: 0,
  max: 2,
  step: 0.05,
  format: pct,
  mark: 1,
  ...ffbStrengthLens("gain", "ffbGain"),
});

export const ffbEffects: RowDef[] = [
  fx("ffbDamping", () => rt("ffbDamping.label"), undefined, 1),
  fx("ffbKerb", () => rt("ffbKerb.label")),
  fx("ffbAbs", () => rt("ffbAbs.label")),
  fx("ffbSlip", () => rt("ffbSlip.label"), () => rt("ffbSlip.hint")),
  fx("ffbShift", () => rt("ffbShift.label"), () => rt("ffbShift.hint")),
];

export const ffbFineTuning: RowDef[] = [
  slider({
    id: "ffbCurve",
    get label() { return rt("ffbCurve.label"); },
    hint: () => rt("ffbCurve.hint"),
    advanced: true,
    min: -50,
    max: 50,
    step: 5,
    format: (v) => (v === 0 ? t("settings.values.linear") : `${v > 0 ? "+" : ""}${v}`),
    // + lifts light forces: the saved exponent is the same as before, only the number shown is the other way round
    read: (env) => ffbCurveSliderValue(env.settings.wheel.ffbCurve),
    write: (env, v) => env.update((s) => ({ ...s, wheel: { ...s.wheel, ffbCurve: ffbCurveFromSlider(v) } })),
    initial: () => ffbCurveSliderValue(DEFAULT_PLAYER_SETTINGS.wheel.ffbCurve),
  }),
  slider({
    id: "ffbMinForce",
    get label() { return rt("ffbMinForce.label"); },
    hint: (env) =>
      ownFfb(env) ? rt("ffbMinForce.hintOwn", { car: carName(env), global: pctOrOff(env.settings.wheel.ffbMinForce) }) : rt("ffbMinForce.hint"),
    advanced: true,
    min: 0,
    max: 0.2,
    step: 0.01,
    format: pctOrOff,
    ...ffbStrengthLens("minForce", "ffbMinForce"),
  }),
  slider({
    id: "ffbFilterS",
    get label() { return rt("ffbFilterS.label"); },
    advanced: true,
    min: 0,
    max: 0.05,
    step: 0.001,
    format: (v) => (v <= 0 ? t("settings.values.raw") : ms(v)),
    ...wheel("ffbFilterS"),
  }),
  fx("ffbDownforceComp", () => rt("ffbDownforceComp.label"), () => rt("ffbDownforceComp.hint")),
];

export const ffbFriction = fx("ffbFriction", () => rt("ffbFriction.label"), () => rt("ffbFriction.hint"));
export const ffbInertia = fx("ffbInertia", () => rt("ffbInertia.label"), () => rt("ffbInertia.hint"));

export const collisionGuard = toggle({
  id: "ffbCollisionGuard",
  get label() { return rt("ffbCollisionGuard.label"); },
  hint: () => rt("ffbCollisionGuard.hint"),
  advanced: true,
  ...wheel("ffbCollisionGuard"),
});

export const revLights = toggle({
  id: "revLeds",
  get label() { return rt("revLeds.label"); },
  advanced: true,
  ...wheel("revLeds"),
});

// ---- Display > Graphics

export const quality = choice("tiles", {
  id: "quality",
  get label() { return rt("quality.label"); },
  // Phones and tablets draw without MSAA at every level (drive-session.ts): only they are told so. Ultra (beta, High
  // on the WebGPU renderer) shows only on a desktop whose browser has WebGPU (render/webgpu-support.ts)
  options: (env) => {
    const touch = mobileClassGpu();
    return [
      { id: "low", label: rt("quality.options.low"), detail: rt("quality.details.low") },
      { id: "medium", label: rt("quality.options.medium"), detail: rt(touch ? "quality.details.mediumTouch" : "quality.details.medium") },
      { id: "high", label: rt("quality.options.high"), detail: rt(touch ? "quality.details.highTouch" : "quality.details.high") },
      ...(env.ultraAvailable ? [{ id: "ultra", label: rt("quality.options.ultra"), detail: rt("quality.details.ultra") }] : []),
    ];
  },
  columns: (env) => (env.ultraAvailable ? 4 : 3),
  // A desktop whose GPU can't carry the preset chosen (gpu-health.ts: an older Intel chip on High or Ultra, a CPU
  // rasteriser above Low) is told so, with the preset that suits it. Phones have their own defaults
  hint: (env) => {
    const q = env.settings.graphics.quality;
    if (q === "low" || mobileClassGpu()) return undefined;
    const gpu = deviceGpuClass();
    if (gpu === "software") return rt("quality.softwareSlow");
    if (gpu === "weak" && (q === "high" || q === "ultra")) return rt(q === "ultra" ? "quality.weakUltra" : "quality.weakHigh");
    return undefined;
  },
  // (the renderer a switch to or from Ultra waits on, and Ultra drawn on WebGL, have a row of their own: GraphicsTab)
  ...graphics("quality"),
  // A saved Ultra where it isn't offered (WebGPU gone, or failed lately) draws High: the row says so
  read: (env) => (env.settings.graphics.quality === "ultra" && !env.ultraAvailable ? "high" : env.settings.graphics.quality),
});

export const sharpLow = toggle({
  id: "sharpLow",
  get label() { return rt("sharpLow.label"); },
  // From a Lowest resolution of 70% up, automatic quality keeps it on (adaptive-quality.ts, SHARP_LOW_OFF_SCALE)
  hint: (env) => rt(sharpLowStepAllowed(env.settings.graphics.autoQualityMinScale) ? "sharpLow.hintAuto" : "sharpLow.hint"),
  off: (env) => (env.settings.graphics.quality === "low" ? null : rt("sharpLow.off")),
  ...graphics("sharpLow"),
});

const RENDER_SCALES = Array.from({ length: 21 }, (_, i) => 0.5 + i * 0.05);

export const renderScale = choice("select", {
  id: "renderScale",
  get label() { return rt("renderScale.label"); },
  options: RENDER_SCALES.map((v) => ({ id: v.toFixed(2), label: pct(v) })),
  read: (env) => (Math.round(env.settings.graphics.renderScale * 20) / 20).toFixed(2),
  write: (env, id) => env.update((s) => ({ ...s, graphics: { ...s.graphics, renderScale: Number(id) } })),
  initial: () => DEFAULT_PLAYER_SETTINGS.graphics.renderScale.toFixed(2),
});

/**
 * Ultra's upscaling (adaptive-quality.ts UpscaleMode): the scene drawn below the screen's resolution and rebuilt to it
 * over several frames by Ultra's temporal resolve. Shown only while Ultra is chosen (GraphicsTab)
 */
export const upscale = choice("segmented", {
  id: "upscale",
  get label() { return rt("upscale.label"); },
  hint: () => rt("upscale.hint"),
  options: () => UPSCALE_MODES.map((id) => ({ id, label: rt(`upscale.options.${id}`) })),
  ...graphics("upscale"),
});

export const sharpen = toggle({
  id: "sharpen",
  get label() { return rt("sharpen.label"); },
  hint: () => rt("sharpen.hint"),
  ...graphics("sharpen"),
});

export const frameRate = choice("select", {
  id: "fpsCap",
  get label() { return rt("fpsCap.label"); },
  hint: () => rt("fpsCap.hint"),
  options: () =>
    FPS_CAPS.map((cap) => ({
      id: String(cap),
      label: cap === 0 ? rt("fpsCap.options.full") : rt("fpsCap.options.fps", { fps: cap }),
    })),
  read: (env) => String(env.settings.graphics.fpsCap),
  write: (env, id) => {
    const parsed = Number(id) as FpsCap;
    env.update((s) => ({ ...s, graphics: { ...s.graphics, fpsCap: FPS_CAPS.includes(parsed) ? parsed : 0 } }));
  },
  initial: () => String(defaultPlayerSettings().graphics.fpsCap),
});

export const autoQuality = toggle({
  id: "autoQuality",
  get label() { return rt("autoQuality.label"); },
  hint: (env) => (env.autoQualityLowered ? rt("autoQuality.hintLowered", { what: env.autoQualityLowered }) : rt("autoQuality.hint")),
  ...graphics("autoQuality"),
});

/**
 * The lowest Render resolution automatic quality may step down to (adaptive-quality.ts): the same units as Render
 * resolution, so at 100% (with Render resolution at 100% or less) only the effects step down
 */
export const autoQualityMinScale = choice("select", {
  id: "autoQualityMinScale",
  get label() { return rt("autoQualityMinScale.label"); },
  advanced: true,
  hint: (env) => {
    const g = env.settings.graphics;
    if (g.autoQualityMinScale < 1 || g.renderScale > 1) return rt("autoQualityMinScale.hint");
    // Low has no effects on its ladder: at 100% nothing is left to step down
    return rt(g.quality === "low" ? "autoQualityMinScale.hintLow" : "autoQualityMinScale.hintEffects");
  },
  off: (env) => (env.settings.graphics.autoQuality ? null : rt("autoQualityMinScale.off")),
  options: AUTO_QUALITY_MIN_SCALES.map((v) => ({ id: v.toFixed(1), label: pct(v) })),
  read: (env) => env.settings.graphics.autoQualityMinScale.toFixed(1),
  write: (env, id) =>
    env.update((s) => ({
      ...s,
      graphics: { ...s.graphics, autoQualityMinScale: AUTO_QUALITY_MIN_SCALES.find((v) => v.toFixed(1) === id) ?? RENDER_SCALE_FLOOR },
    })),
  initial: () => defaultPlayerSettings().graphics.autoQualityMinScale.toFixed(1),
});

export const driverBody = toggle({
  id: "driverBody",
  get label() { return rt("driverBody.label"); },
  hint: () => rt("driverBody.hint"),
  ...graphics("driverBody"),
});

/**
 * The car's own 3D mirrors (#323): off skips their rear-view pass. Off on Low by default, on above; the switch stores a
 * choice only where it differs from the preset's (`withCarMirrors`), so Reset goes back to following the preset
 */
export const carMirrors = toggle({
  id: "carMirrors",
  get label() { return rt("carMirrors.label"); },
  hint: () => rt("carMirrors.hint"),
  read: (env) => carMirrorsOn(env.settings.graphics),
  write: (env, on) => env.update((s) => ({ ...s, graphics: withCarMirrors(s.graphics, on) })),
  initial: (env) => carMirrorsByPreset(env.settings.graphics.quality),
});

export const roadDetailBlur = toggle({
  id: "roadDetailBlur",
  get label() { return rt("roadDetailBlur.label"); },
  hint: () => rt("roadDetailBlur.hint"),
  advanced: true,
  ...graphics("roadDetailBlur"),
});

export const displayTimePose = toggle({
  id: "displayTimePose",
  get label() { return rt("displayTimePose.label"); },
  hint: () => rt("displayTimePose.hint"),
  advanced: true,
  ...graphics("displayTimePose"),
});

export const lowLatencyCanvas = toggle({
  id: "lowLatencyCanvas",
  get label() { return rt("lowLatencyCanvas.label"); },
  hint: () => rt("lowLatencyCanvas.hint"),
  advanced: true,
  // WebGPU's canvas has no such option
  off: (env) => (env.settings.graphics.quality === "ultra" && env.ultraAvailable ? rt("lowLatencyCanvas.offUltra") : null),
  ...graphics("lowLatencyCanvas"),
});

/**
 * Max visible cars (render/visible-cars.ts): only the cars nearest the camera drawn in a big field. Auto follows the
 * preset (and says what it stands for on this one); a number is the player's own and stays through preset changes
 */
export const maxVisibleCars = choice("select", {
  id: "maxVisibleCars",
  get label() { return rt("maxVisibleCars.label"); },
  hint: () => rt("maxVisibleCars.hint"),
  options: (env) => {
    const auto = autoMaxVisibleCars(env.settings.graphics.quality, mobileClassGpu());
    return [
      { id: "auto", label: auto === 0 ? rt("maxVisibleCars.options.autoAll") : rt("maxVisibleCars.options.autoCount", { count: auto }) },
      ...MAX_VISIBLE_CARS_CHOICES.map((n) => ({
        id: String(n),
        label: n === 0 ? rt("maxVisibleCars.options.all") : rt("maxVisibleCars.options.count", { count: n }),
      })),
    ];
  },
  read: (env) => String(env.settings.graphics.maxVisibleCars),
  write: (env, id) =>
    env.update((s) => ({ ...s, graphics: { ...s.graphics, maxVisibleCars: parseMaxVisibleCars(id === "auto" ? id : Number(id), "auto") } })),
  initial: () => String(defaultPlayerSettings().graphics.maxVisibleCars),
});

// ---- Display > HUD

/* The layout itself is chosen in its own picker (HudLayoutPicker, the list in hud-layouts.ts) */

export const hudSize = slider({ id: "hudScale", get label() { return rt("hudScale.label"); }, min: 0.75, max: 1.5, step: 0.05, format: pct, mark: 1, ...hud("scale") });

export const deltaBar = toggle({ id: "deltaBar", get label() { return rt("deltaBar.label"); }, ...hud("deltaBar") });
export const lapSummary = toggle({ id: "lapSummary", get label() { return rt("lapSummary.label"); }, ...hud("lapSummary") });
export const mirror = choice("segmented", {
  id: "virtualMirror",
  get label() { return rt("virtualMirror.label"); },
  hint: () => rt("virtualMirror.hint"),
  options: () => [
    { id: "auto", label: rt("virtualMirror.options.auto") },
    { id: "always", label: rt("virtualMirror.options.always") },
    { id: "off", label: rt("virtualMirror.options.off") },
  ],
  ...hud("virtualMirror"),
});
export const radar = toggle({ id: "radar", get label() { return rt("radar.label"); }, ...hud("radar") });
export const playerNames = toggle({
  id: "showPlayerNames",
  get label() { return rt("showPlayerNames.label"); },
  ...hud("showPlayerNames"),
});
export const preRaceShow = toggle({
  id: "preRaceShow",
  get label() { return rt("preRaceShow.label"); },
  hint: () => rt("preRaceShow.hint"),
  ...hud("preRaceShow"),
});
export const fullPodium = toggle({
  id: "fullPodium",
  get label() { return rt("fullPodium.label"); },
  hint: () => rt("fullPodium.hint"),
  ...hud("fullPodium"),
});
export const raceEventCards = toggle({
  id: "raceEventCards",
  get label() { return rt("raceEventCards.label"); },
  hint: () => rt("raceEventCards.hint"),
  ...hud("raceEventCards"),
});
/** Race control's notices at the top centre: their size, and which of them show (components/hud/race-messages.ts) */
export const noticeSize = choice("segmented", {
  id: "noticeSize",
  get label() { return rt("noticeSize.label"); },
  hint: () => rt("noticeSize.hint"),
  options: () => [
    { id: "full", label: rt("noticeSize.options.full") },
    { id: "compact", label: rt("noticeSize.options.compact") },
  ],
  ...hud("noticeSize"),
});
export const raceMessages = choice("segmented", {
  id: "raceMessages",
  get label() { return rt("raceMessages.label"); },
  hint: () => rt("raceMessages.hint"),
  options: () => [
    { id: "all", label: rt("raceMessages.options.all") },
    { id: "penalties", label: rt("raceMessages.options.penalties") },
  ],
  ...hud("raceMessages"),
});
export const boardWidget = choice("segmented", {
  id: "boardWidget",
  get label() { return rt("boardWidget.label"); },
  options: () => [
    { id: "lapEnd", label: rt("boardWidget.options.lapEnd") },
    { id: "open", label: rt("boardWidget.options.open") },
    { id: "closed", label: rt("boardWidget.options.closed") },
  ],
  ...hud("boardWidget"),
});
export const engineeringTelemetry = toggle({
  id: "engineeringTelemetry",
  get label() { return rt("engineeringTelemetry.label"); },
  hint: () => rt("engineeringTelemetry.hint"),
  ...hud("engineeringTelemetry"),
});

export const fpsCounter = toggle({
  id: "showFps",
  get label() { return rt("showFps.label"); },
  hint: () => rt("showFps.hint"),
  ...hud("showFps"),
});

export const hudAdvanced: RowDef[] = [
  toggle({
    id: "inputTrace",
    get label() { return rt("inputTrace.label"); },
    advanced: true,
    ...hud("inputTrace"),
  }),
  choice("segmented", {
    id: "towerGaps",
    get label() { return rt("towerGaps.label"); },
    advanced: true,
    options: () => [
      { id: "interval", label: rt("towerGaps.options.interval") },
      { id: "leader", label: rt("towerGaps.options.leader") },
    ],
    ...hud("towerGaps"),
  }),
  choice("segmented", {
    id: "mapMode",
    get label() { return rt("mapMode.label"); },
    advanced: true,
    options: () => [
      { id: "full", label: rt("mapMode.options.full") },
      { id: "local", label: rt("mapMode.options.local") },
    ],
    ...hud("mapMode"),
  }),
  toggle({ id: "splitGaps", get label() { return rt("splitGaps.label"); }, advanced: true, ...hud("splitGaps") }),
  toggle({
    id: "mfdAutoCollapse",
    get label() { return rt("mfdAutoCollapse.label"); },
    advanced: true,
    ...hud("mfdAutoCollapse"),
  }),
];

// ---- Display > HUD > GT-Like layout (shown while it is the layout)

const gtLikeField = <K extends keyof GtLikeSettings>(field: K) =>
  lens<GtLikeSettings[K]>(
    (s) => s.hud.gtLike[field],
    (s, value) => ({ ...s, hud: { ...s.hud, gtLike: { ...s.hud.gtLike, [field]: value } } }),
  );
const gtLikeToggle = (field: Exclude<keyof GtLikeSettings, "revCounter" | "damage">, hint = false, advanced = false) =>
  toggle({
    id: `gtLike.${field}`,
    get label() { return rt(`gtLike.${field}.label` as RowKey); },
    ...(hint ? { hint: () => rt(`gtLike.${field}.hint` as RowKey) } : {}),
    ...(advanced ? { advanced: true } : {}),
    ...gtLikeField(field),
  });

export const gtLikeRows: RowDef[] = [
  gtLikeToggle("order", true),
  gtLikeToggle("timer"),
  gtLikeToggle("chimes", true),
  gtLikeToggle("map"),
  gtLikeToggle("lapList"),
  gtLikeToggle("cluster"),
  choice("segmented", {
    id: "gtLike.revCounter",
    get label() { return rt("gtLike.revCounter.label"); },
    hint: () => rt("gtLike.revCounter.hint"),
    options: () => REV_COUNTER_SETTINGS.map((id) => ({ id, label: rt(`gtLike.revCounter.options.${id}`) })),
    hidden: (env) => !env.settings.hud.gtLike.cluster,
    ...gtLikeField("revCounter"),
  }),
  gtLikeToggle("pedals"),
  gtLikeToggle("tyres", true),
  { ...gtLikeToggle("tyrePressure"), hidden: (env: SettingsEnv) => !env.settings.hud.gtLike.tyres },
  choice("segmented", {
    id: "gtLike.damage",
    get label() { return rt("gtLike.damage.label"); },
    options: () => GT_LIKE_DAMAGE_MODES.map((id) => ({ id, label: rt(`gtLike.damage.options.${id}`) })),
    ...gtLikeField("damage"),
  }),
  gtLikeToggle("aids", true),
  gtLikeToggle("blindSpot", true),
  gtLikeToggle("mfdRadar"),
  gtLikeToggle("overtake", true),
  gtLikeToggle("startCamera", true),
  gtLikeToggle("countdown"),
  { ...gtLikeToggle("countdownBeeps"), hidden: (env: SettingsEnv) => !env.settings.hud.gtLike.countdown },
  gtLikeToggle("pitPanel", true),
  gtLikeToggle("session", true),
  gtLikeToggle("brakeCue", true),
];

// ---- Display > Camera

export const defaultView = choice("select", {
  id: "camera",
  get label() { return rt("camera.label"); },
  hint: (env) => rt("camera.hint", { key: key(env, "camera") }),
  options: () => DRIVING_CAMERA_MODES.map((id) => ({ id, label: CAMERA_MODES[id].label, detail: CAMERA_MODES[id].blurb })),
  read: (env) => env.settings.camera ?? DEFAULT_DRIVING_CAMERA,
  write: (env, id) => env.update((s) => ({ ...s, camera: id as PlayerSettings["camera"] })),
  initial: () => DEFAULT_PLAYER_SETTINGS.camera ?? DEFAULT_DRIVING_CAMERA,
});

export const fieldOfView = slider({
  id: "cockpitFovDeg",
  get label() { return rt("cockpitFovDeg.label"); },
  hint: (env) =>
    env.settings.cockpitFovDeg === null
      ? rt("cockpitFovDeg.hintCarOwn")
      : rt("cockpitFovDeg.hintCarDefault", { degrees: String(env.carFovDeg ?? 60) }),
  min: COCKPIT_FOV_MIN_DEG,
  max: COCKPIT_FOV_MAX_DEG,
  step: 1,
  format: (v, env) => (env.settings.cockpitFovDeg === null ? rt("cockpitFovDeg.valueCar", { value: String(v) }) : `${v}°`),
  // Three screens with the true field of view: the screens set it (Display > Screens)
  off: (env) => (env.settings.screens.mode === "triple" && env.settings.screens.physicalFov ? rt("cockpitFovDeg.offTrueFov") : null),
  read: (env) => env.settings.cockpitFovDeg ?? Math.round(env.carFovDeg ?? 60),
  // The car's own value is "the car's own" (null): each car then keeps its own on a car change
  write: (env, v) =>
    env.update((s) => ({ ...s, cockpitFovDeg: Math.round(v) === Math.round(env.carFovDeg ?? 60) ? null : Math.round(v) })),
  initial: (env) => Math.round(env.carFovDeg ?? 60),
});

export const headMovement = choice("segmented", {
  id: "headMovement",
  get label() { return rt("headMovement.label"); },
  options: () => [
    { id: "natural", label: rt("headMovement.options.natural") },
    { id: "static", label: rt("headMovement.options.static") },
  ],
  ...hud("headMovement"),
});

/** The LC26's and LC25's wheel page: the game's own or the blue dash (hosted, so not in a clone of the repository) */
export const wheelScreen = choice("segmented", {
  id: "wheelScreen",
  get label() { return rt("wheelScreen.label"); },
  hint: () => rt("wheelScreen.hint"),
  options: () => [
    { id: "standard", label: rt("wheelScreen.options.standard") },
    { id: "blue", label: rt("wheelScreen.options.blue") },
  ],
  off: (env) => (!HOSTED_CONTENT ? rt("wheelScreen.offCopy") : F1_WHEEL_CARS.includes(env.carId) ? null : rt("wheelScreen.offCar")),
  ...hud("wheelScreen"),
});

/** The helmet cam moves the head on top of the natural neck: with the head locked to the car it does nothing */
const needsNaturalHead = (env: SettingsEnv) => (env.settings.hud.headMovement === "natural" ? null : rt("helmetCam.offLocked"));

export const helmetCam = toggle({
  id: "helmetCam",
  get label() { return rt("helmetCam.label"); },
  hint: () => rt("helmetCam.hint"),
  off: needsNaturalHead,
  ...hud("helmetCam"),
});

export const helmetCamStrength = slider({
  id: "helmetCamStrength",
  get label() { return rt("helmetCamStrength.label"); },
  advanced: true,
  min: HELMET_CAM_STRENGTH_MIN,
  max: HELMET_CAM_STRENGTH_MAX,
  step: 0.05,
  mark: 1,
  format: pct,
  off: (env) => needsNaturalHead(env) ?? (env.settings.hud.helmetCam ? null : rt("helmetCamStrength.off")),
  ...hud("helmetCamStrength"),
});

// ---- Display > Camera > At speed (render/camera-feel.ts)

const camFeel = <K extends keyof PlayerSettings["cameraFeel"]>(k: K) =>
  lens<PlayerSettings["cameraFeel"][K]>((s) => s.cameraFeel[k], (s, v) => ({ ...s, cameraFeel: { ...s.cameraFeel, [k]: v } }));
/** Three screens set the true field of view and centre nothing on the driver: the effects stay off there */
const feelOff = (env: SettingsEnv) => (env.settings.screens.mode === "triple" ? t("settings.display.camera.speedOffTriple") : null);

export const speedFov = slider({
  id: "speedFov",
  get label() { return rt("speedFov.label"); },
  hint: () => rt("speedFov.hint", { degrees: String(CAMERA_FEEL_FOV_MAX_DEG) }),
  min: 0,
  max: 1,
  step: 0.05,
  format: pctOrOff,
  off: feelOff,
  ...camFeel("speedFov"),
});

export const speedVignette = slider({
  id: "speedVignette",
  get label() { return rt("speedVignette.label"); },
  hint: () => rt("speedVignette.hint"),
  min: 0,
  max: 1,
  step: 0.05,
  format: pctOrOff,
  off: feelOff,
  ...camFeel("vignette"),
});

export const radialBlur = slider({
  id: "radialBlur",
  get label() { return rt("radialBlur.label"); },
  hint: () => rt("radialBlur.hint"),
  min: 0,
  max: 1,
  step: 0.05,
  format: pctOrOff,
  off: feelOff,
  ...camFeel("radialBlur"),
});

export const cameraShake = slider({
  id: "cameraShake",
  get label() { return rt("cameraShake.label"); },
  hint: () => rt("cameraShake.hint"),
  min: 0,
  max: 1,
  step: 0.05,
  format: pctOrOff,
  off: feelOff,
  ...camFeel("shake"),
});

export const cameraFeelOutside = toggle({
  id: "cameraFeelOutside",
  get label() { return rt("cameraFeelOutside.label"); },
  hint: () => rt("cameraFeelOutside.hint"),
  off: feelOff,
  ...camFeel("outside"),
});

export const cameraFeelRows: RowDef[] = [speedFov, speedVignette, radialBlur, cameraShake, cameraFeelOutside];

// ---- Display > Screens

const screens = <K extends keyof ScreenSettings>(k: K) =>
  lens<ScreenSettings[K]>((s) => s.screens[k], (s, v) => ({ ...s, screens: { ...s.screens, [k]: v } }));
/** One screen's pixel aspect now: a third of the window with three screens on it, else the window */
export function screenAspectNow(mode: ScreenSettings["mode"]): number {
  if (typeof window === "undefined") return 16 / 9;
  const w = window.innerWidth;
  const h = Math.max(1, window.innerHeight);
  return mode === "triple" && tripleFits(w, h) ? tripleScreenAspect(w, h) : w / h;
}
/** The side angle (degrees) that faces the eye for these screens */
export function facingAngleDeg(s: ScreenSettings): number {
  const { w } = pictureSize(s.diagonalIn, screenAspectNow(s.mode));
  return (facingAngleRad(w, s.bezelMm / 1000, s.distanceCm / 100) * 180) / Math.PI;
}
const roundHalf = (v: number) => Math.round(v * 2) / 2;
const tripleOnly = (env: SettingsEnv) => (env.settings.screens.mode === "triple" ? null : rt("screens.tripleOnly"));

export const screensMode = choice("segmented", {
  id: "screensMode",
  get label() { return rt("screensMode.label"); },
  hint: () => rt("screensMode.hint"),
  options: () => [
    { id: "single", label: rt("screensMode.options.single") },
    { id: "triple", label: rt("screensMode.options.triple") },
  ],
  ...screens("mode"),
});

export const screenSize = slider({
  id: "screenSize",
  get label() { return rt("screenSize.label"); },
  hint: () => rt("screenSize.hint"),
  min: SCREEN_LIMITS.diagonalIn.min,
  max: SCREEN_LIMITS.diagonalIn.max,
  step: 0.5,
  bigStep: 2,
  format: (v) => rt("screenSize.value", { value: String(v) }),
  ...screens("diagonalIn"),
});

export const screenDistance = slider({
  id: "screenDistance",
  get label() { return rt("screenDistance.label"); },
  hint: () => rt("screenDistance.hint"),
  min: SCREEN_LIMITS.distanceCm.min,
  max: SCREEN_LIMITS.distanceCm.max,
  step: 1,
  bigStep: 5,
  format: (v) => `${v} cm`,
  ...screens("distanceCm"),
});

export const screenBezel = slider({
  id: "screenBezel",
  get label() { return rt("screenBezel.label"); },
  hint: () => rt("screenBezel.hint"),
  min: SCREEN_LIMITS.bezelMm.min,
  max: SCREEN_LIMITS.bezelMm.max,
  step: 1,
  format: (v) => `${v} mm`,
  off: tripleOnly,
  ...screens("bezelMm"),
});

export const sideAngle = slider({
  id: "sideAngle",
  get label() { return rt("sideAngle.label"); },
  hint: (env) => rt("sideAngle.hint", { degrees: String(Math.round(facingAngleDeg(env.settings.screens))) }),
  min: SCREEN_LIMITS.sideAngleDeg.min,
  max: SCREEN_LIMITS.sideAngleDeg.max,
  step: 0.5,
  bigStep: 5,
  format: (v, env) => (env.settings.screens.sideAngleDeg === null ? rt("sideAngle.valueFacing", { value: String(v) }) : `${v}°`),
  off: tripleOnly,
  // Facing the eye is null: it follows the size and distance as they change
  read: (env) => env.settings.screens.sideAngleDeg ?? roundHalf(facingAngleDeg(env.settings.screens)),
  write: (env, v) =>
    env.update((s) => ({
      ...s,
      screens: { ...s.screens, sideAngleDeg: Math.abs(v - roundHalf(facingAngleDeg(s.screens))) < 0.25 ? null : roundHalf(v) },
    })),
  // Back to facing the eye
  initial: (env) => roundHalf(facingAngleDeg(env.settings.screens)),
});

export const eyeHeight = slider({
  id: "eyeHeight",
  get label() { return rt("eyeHeight.label"); },
  hint: () => rt("eyeHeight.hint"),
  advanced: true,
  min: SCREEN_LIMITS.eyeHeightCm.min,
  max: SCREEN_LIMITS.eyeHeightCm.max,
  step: 0.5,
  format: (v) => `${v > 0 ? "+" : ""}${v} cm`,
  off: tripleOnly,
  ...screens("eyeHeightCm"),
});

export const trueFov = toggle({
  id: "trueFov",
  get label() { return rt("trueFov.label"); },
  hint: () => rt("trueFov.hint"),
  off: tripleOnly,
  ...screens("physicalFov"),
});

export const sideScale = choice("segmented", {
  id: "sideScale",
  get label() { return rt("sideScale.label"); },
  hint: () => rt("sideScale.hint"),
  options: () => SIDE_SCREEN_SCALES.map((v) => ({ id: String(v), label: pct(v) })),
  off: tripleOnly,
  read: (env) => String(env.settings.screens.sideScale),
  write: (env, id) => env.update((s) => ({ ...s, screens: { ...s.screens, sideScale: Number(id) as ScreenSettings["sideScale"] } })),
  initial: () => String(DEFAULT_PLAYER_SETTINGS.screens.sideScale),
});

// ---- Display > Interface

/** Automatic follows the browser; each language is listed under its own name, as its speakers look for it */
export const language = choice("select", {
  id: "language",
  get label() { return rt("language.label"); },
  options: () => [
    { id: "auto", label: rt("language.options.auto"), detail: rt("language.details.auto") },
    ...languageChoices().map(({ code, name }) => ({ id: code, label: name })),
  ],
  ...ui("language"),
});

export const speedUnit = choice("segmented", {
  id: "speedUnit",
  get label() { return rt("speedUnit.label"); },
  options: [{ id: "kmh", label: "km/h" }, { id: "mph", label: "mph" }],
  ...units("speed"),
});
export const temperatureUnit = choice("segmented", {
  id: "temperatureUnit",
  get label() { return rt("temperatureUnit.label"); },
  options: [{ id: "c", label: "°C" }, { id: "f", label: "°F" }],
  ...units("temperature"),
});
export const pressureUnit = choice("segmented", {
  id: "pressureUnit",
  get label() { return rt("pressureUnit.label"); },
  options: [{ id: "bar", label: "bar" }, { id: "psi", label: "psi" }],
  ...units("pressure"),
});

export const uiScale = slider({
  id: "uiScale",
  get label() { return rt("uiScale.label"); },
  min: UI_SCALE_MIN,
  max: UI_SCALE_MAX,
  step: 0.05,
  format: pct,
  mark: 1,
  ...ui("scale"),
});

export const palette = choice("select", {
  id: "palette",
  get label() { return rt("palette.label"); },
  options: () => [
    { id: "standard", label: rt("palette.options.standard") },
    { id: "protan", label: rt("palette.options.protan"), detail: rt("palette.details.protan") },
    { id: "deutan", label: rt("palette.options.deutan"), detail: rt("palette.details.deutan") },
    { id: "tritan", label: rt("palette.options.tritan"), detail: rt("palette.details.tritan") },
  ],
  ...ui("palette"),
});

// ---- Audio

export const masterVolume = slider({ id: "volume", get label() { return rt("volume.label"); }, min: 0, max: 1, step: 0.05, format: pct, ...audio("volume") });
// The kerbs go up to 150 %: the named 100 % keeps it from reading like Master volume, whose 100 % is the end
export const kerbVolume = slider({ id: "kerbs", get label() { return rt("kerbs.label"); }, min: 0, max: 1.5, step: 0.05, format: pct, mark: 1, ...audio("kerbs") });
// The spotter: a voice that calls cars alongside (sim/spotter.ts). Its volume is relative to the master's
export const spotterOn = toggle({ id: "spotter", get label() { return rt("spotter.label"); }, get hint() { return rt("spotter.hint"); }, ...audio("spotter") });
const spotterOff = (env: SettingsEnv) => (env.settings.audio.spotter ? null : rt("spotter.off"));
export const spotterVolume = slider({
  id: "spotterVolume",
  get label() { return rt("spotterVolume.label"); },
  off: spotterOff,
  min: 0,
  max: 1,
  step: 0.05,
  format: pctOrOff,
  ...audio("spotterVolume"),
});
export const spotterVoice = choice("segmented", {
  id: "spotterVoice",
  get label() { return rt("spotterVoice.label"); },
  off: spotterOff,
  // The Kokoro voices' names; the ids are kept from the first voice set so saved settings still match
  options: () => [
    { id: "jim", label: "George" },
    { id: "clare", label: "Emma" },
    { id: "geoffrey", label: "Adam" },
  ],
  ...audio("spotterVoice"),
});
export const spotterRadio = toggle({
  id: "spotterRadio",
  get label() { return rt("spotterRadio.label"); },
  get hint() { return rt("spotterRadio.hint"); },
  off: spotterOff,
  ...audio("spotterRadio"),
});
export const mute = toggle({
  id: "muted",
  get label() { return rt("muted.label"); },
  hint: (env) => rt("muted.hint", { key: key(env, "mute") }),
  ...audio("muted"),
});
export const drsBeeps = toggle({ id: "drsBeep", get label() { return rt("drsBeep.label"); }, ...hud("drsBeep") });
export const drsCloseCue = toggle({ id: "drsCloseBeep", get label() { return rt("drsCloseBeep.label"); }, ...hud("drsCloseBeep") });
export const shiftBeep = toggle({ id: "shiftBeep", get label() { return rt("shiftBeep.label"); }, ...hud("shiftBeep") });

export const musicOn = toggle({
  id: "musicOn",
  get label() { return rt("musicOn.label"); },
  ...lens<boolean>(
    (st) => !st.audio.musicMuted,
    (st, on) => ({ ...st, audio: { ...st.audio, musicMuted: !on } }),
  ),
});
export const menuMusic = slider({ id: "menuMusic", get label() { return rt("menuMusic.label"); }, min: 0, max: 1, step: 0.05, format: pctOrOff, ...audio("menuMusic") });
export const raceMusicOn = toggle({ id: "raceMusicOn", get label() { return rt("raceMusicOn.label"); }, ...audio("raceMusicOn") });
export const raceMusic = slider({
  id: "raceMusic",
  get label() { return rt("raceMusic.label"); },
  hint: (env) => rt("raceMusic.hint", { key: key(env, "nextTrack") }),
  off: (env) => (env.settings.audio.raceMusicOn ? null : rt("raceMusic.off")),
  min: 0,
  max: 1,
  step: 0.05,
  format: pctOrOff,
  ...audio("raceMusic"),
});
export const replayMusic = slider({ id: "replayMusic", get label() { return rt("replayMusic.label"); }, min: 0, max: 1, step: 0.05, format: pctOrOff, ...audio("replayMusic") });

// The menus' interface sound (lib/audio/ui-sound.ts), off by default. The game hands these to it as they change
// (<UiSound audio>); each row also tells it at once, so the press that changed it is heard in the new state
const uiSoundOff = (env: SettingsEnv) => (env.settings.audio.uiSound ? null : rt("uiSound.off"));
const uiSoundSets: readonly UiSoundSetId[] = UI_SOUND_SET_CHOICES;
export const uiSoundOn = toggle({
  id: "uiSound",
  get label() { return rt("uiSound.label"); },
  get hint() { return rt("uiSound.hint"); },
  ...audio("uiSound"),
  write: (env, on) => {
    audio("uiSound").write(env, on);
    applyUiSoundSettings({ enabled: on });
    // Nothing listened while it was off: the switch's own sound says it is on
    if (on) {
      unlockUiSound();
      playUiSound("toggleOn", { force: true });
    }
  },
});
export const uiSoundSet = choice("tiles", {
  id: "uiSoundSet",
  get label() { return rt("uiSoundSet.label"); },
  off: uiSoundOff,
  columns: 2,
  options: () => uiSoundSets.map((id) => ({ id, label: rt(`uiSoundSet.options.${id}`), detail: rt(`uiSoundSet.details.${id}`) })),
  ...audio("uiSoundSet"),
  // The tile's press then sounds in the set just chosen: the preview
  write: (env, id) => {
    audio("uiSoundSet").write(env, id as UiSoundSetChoice);
    applyUiSoundSettings({ set: id as UiSoundSetChoice });
  },
});
export const uiSoundVolume = slider({
  id: "uiSoundVolume",
  get label() { return rt("uiSoundVolume.label"); },
  off: uiSoundOff,
  min: 0,
  max: 1,
  step: 0.05,
  format: pctOrOff,
  ...audio("uiSoundVolume"),
  write: (env, v) => {
    audio("uiSoundVolume").write(env, v);
    applyUiSoundSettings({ volume: v });
  },
});

/** One switch per soundtrack track, by pool (Advanced): a track switched off never plays */
export const musicTrackRows = (pool: MusicPool) =>
  MUSIC_TRACKS.filter((track) => track.pool === pool).map((track) =>
    toggle({
      id: `music-${track.id}`,
      label: track.title,
      hint: `${track.composer}, ${track.performer}`,
      advanced: true,
      ...lens<boolean>(
        (st) => !st.audio.musicOff.includes(track.id),
        (st, on) => ({
          ...st,
          audio: { ...st.audio, musicOff: on ? st.audio.musicOff.filter((id) => id !== track.id) : [...st.audio.musicOff, track.id] },
        }),
      ),
    }),
  );

// ---- Profile and data

export const autoUpload = toggle({
  id: "autoUpload",
  get label() { return rt("autoUpload.label"); },
  ...profile("autoUpload"),
});

export const anonymousUsage = toggle({
  id: "anonymousUsage",
  get label() { return rt("anonymousUsage.label"); },
  hint: () => rt("anonymousUsage.hint"),
  ...profile("anonymousUsage"),
});

export const telemetryOut = toggle({
  id: "telemetryOut",
  get label() { return rt("telemetryOut.label"); },
  hint: () => rt("telemetryOut.hint"),
  advanced: true,
  ...wheel("telemetryOut"),
});

export const detail = ui("detail");
