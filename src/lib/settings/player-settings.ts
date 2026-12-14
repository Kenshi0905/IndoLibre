/**
 * The player's saved controls and driving preferences (localStorage, `bugesera.*` keys).
 * Everything is validated on load: a corrupt or partial save falls back field by field to the defaults.
 */
import { DEFAULT_SCREEN_SETTINGS, parseScreenSettings, type ScreenSettings } from "@/lib/display/screen-layout";
import { DEFAULT_RACE_SETUP, parseRaceSetup, type RaceSetup } from "@/lib/sim/race-setup";
import { TC_SCALE } from "@/lib/sim/tc-levels";
import { ABS_SCALE } from "@/lib/sim/abs-levels";
import {
  DEFAULT_LIVE_TUNER_PRESETS,
  sanitizeLiveTunerPresets,
  type LiveTunerPreset,
} from "@/lib/sim/live-tuner-presets";
import { MUSIC_TRACK_IDS } from "@/lib/audio/music-catalog";
import { DEFAULT_GT_LIKE_SETTINGS, parseGtLikeSettings, type GtLikeSettings } from "./gt-like-hud";
import { RENDER_SCALE_FLOOR, UPSCALE_DEFAULT, UPSCALE_MODES, type UpscaleMode } from "@/lib/render/adaptive-quality";
import { parseMaxVisibleCars, type MaxVisibleCarsSetting } from "@/lib/render/visible-cars";
import { F1_WHEEL_SCREENS, type F1WheelScreenChoice } from "@/lib/render/simhub-dash/choices";
import type { AssistPreset, CameraMode, CustomLiveryColors } from "@/types/f1";
import {
  DEFAULT_KEY_BINDINGS,
  BUMPER_SHIFT_BUTTONS,
  GT_STYLE_BUTTONS,
  PAD_LAYOUTS,
  RETIRED_FORMULA_STYLE_BUTTONS,
  RETIRED_GT_STYLE_BUTTONS,
  DEFAULT_PAD_BUTTONS,
  KEY_ACTIONS,
  isMfdDialKey,
  ORIGINAL_MFD_DIALS,
  DEFAULT_PAD_PEDAL_SOURCES,
  PAD_ACTIONS,
  PAD_PEDALS,
  samePedalSource,
  RESERVED_CODES,
  DEFAULT_PAD_STEER_STICK,
  PAD_STEER_STICKS,
  activePadSteerStick,
  pedalsOffSteerStick,
  type KeyBindings,
  type PadButtonBindings,
  type PadPedalSource,
  type PadPedalSources,
  type PadSteerStick,
} from "@/lib/input/bindings";
import {
  DEFAULT_WHEEL_SETTINGS,
  HAT_DIRECTIONS,
  MAX_PAD_BUTTONS,
  PAD_SENSITIVITY,
  STEER_LOCK_MIN_DEG,
  WHEEL_TYPE_MIN_FORCE,
  type AxisBinding,
  type ButtonBinding,
  type HatDirection,
  type InputDevice,
  type PadPedalTuning,
  type PadSensitivity,
  type PedalBinding,
  type WheelSettings,
} from "@/lib/input/device-input";
import {
  TILT_DEAD_ZONE_DEFAULT_DEG,
  TILT_DEAD_ZONE_MAX_DEG,
  TILT_LINEARITY_DEFAULT,
  TILT_LINEARITY_MAX,
  TILT_LINEARITY_MIN,
} from "@/lib/input/touch-input";
import { KB_STEER_RETURN_S, KB_STEER_RISE_S, KB_STEER_SENSITIVITY_DEFAULT, KB_STEER_SENSITIVITY_MAX, KB_STEER_SENSITIVITY_MIN } from "@/lib/input/keyboard-steer";
import { FREE_LOOK_RANGE_MAX, FREE_LOOK_RANGE_MIN } from "@/lib/input/free-look";
import { HELMET_CAM_STRENGTH_MAX, HELMET_CAM_STRENGTH_MIN } from "@/lib/render/head-motion";
import { GYRO_LOCK_MAX_DEG, GYRO_LOCK_MIN_DEG, GYRO_SENSITIVITY_MAX, GYRO_SENSITIVITY_MIN } from "@/lib/input/gyro-steer";
import { parseTiltZero } from "@/lib/input/tilt-steer";
import {
  MOUSE_PEDAL_DEADZONE_MAX,
  MOUSE_PEDAL_TRAVEL_MAX,
  MOUSE_PEDAL_TRAVEL_MIN,
  type MousePedalTuning,
} from "@/lib/input/mouse-pedals";
import { isMousePedalMode, type MousePedalMode } from "@/lib/input/mouse-buttons";
import { MOUSE_STEER_TRAVEL_DEFAULT, MOUSE_STEER_TRAVEL_MAX, MOUSE_STEER_TRAVEL_MIN } from "@/lib/input/mouse-steer";
import { mobileClassGpu } from "@/lib/vr/headset";
import { isDrivingCameraMode } from "@/lib/render/camera-modes";
import { parseCameraNudges, type CameraNudges } from "@/lib/settings/camera-nudges";
import { AI_SKILL_DEFAULT } from "@/lib/sim/ai-tuning";
import { DEFAULT_DEVICE_ASSIST_TUNING, sanitizeAssistTuning, type DeviceAssistTuning } from "@/lib/sim/steering-assist";
import { DEFAULT_HUD_PRESET, parseHudPreset, phoneScreen, type HudPreset } from "@/lib/settings/hud-layouts";
import { keepHiddenPhoneTyres, parseHudParts, type HudParts } from "@/lib/settings/hud-parts";
import { parseTouchParts, type TouchParts } from "@/lib/settings/touch-parts";
import { DEFAULT_GT_SIM_HUD, parseGtSimHud, type GtSimHudSettings } from "@/lib/settings/gt-sim-hud";
import { DEFAULT_TINYPEDAL_HUD, parseTinyPedalHud, type TinyPedalHudSettings } from "@/lib/settings/tinypedal-hud";
import { SIM_REALISM_LEVELS, type SimRealism } from "@/lib/sim/sim-realism";
import { DAMAGE_LEVELS, type DamageLevel } from "@/lib/sim/car-damage";
import { DEFAULT_SESSION_CONDITIONS, sanitizeConditions, type SessionConditions } from "@/lib/sim/weather";
import { DEFAULT_RACING_LINE_STYLE, parseRacingLineStyle, type RacingLineStyle } from "@/lib/render/racing-line-style";

export interface PlayerSettings {
  device: InputDevice;
  keys: KeyBindings;
  padButtons: PadButtonBindings;
  padSensitivity: PadSensitivity;
  wheel: WheelSettings;
  assistPreset: AssistPreset;
  racingLine: boolean;
  /** How the racing line (and the track-edge lines) are drawn, and whether its braking points follow grip (racing-line-style.ts) */
  racingLineStyle: RacingLineStyle;
  /** The way into the player's pit box, drawn once a stop is called (pit-guide.ts); its own switch, not the racing line's */
  pitGuide: boolean;
  gamepadAssist: boolean;
  /** Automatic gearbox; off = shift with Gear up / Gear down */
  autoGearbox: boolean;
  /**
   * A 2026 F1 car uses the Overtake earned in a race on the overtaking straights by itself, with a little less of it than
   * the driver's own press of Overtake gives
   */
  autoOvertake: boolean;
  /** Automatic clutch and anti-stall; off with manual gears = bite point, clutch slip and stalls */
  autoClutch: boolean;
  mouseSteer: boolean;
  /** Mouse steering: how far from the middle of the window full lock is, as a share of half its width (mouse-steer.ts) */
  mouseSteerTravel: number;
  /**
   * With mouse steering on, the pointer's height (mouse-pedals.ts) or the buttons (mouse-buttons.ts) work the throttle
   * and the brake; or the buttons shift
   */
  mousePedals: MousePedalSettings;
  liveryId: string | null;
  /** User-picked primary, secondary and accent colours when `liveryId === "custom"` */
  customLivery: CustomLiveryColors;
  camera: CameraMode | null;
  /**
   * Driver's-eye vertical FOV (degrees); null = the car's own. The other onboard cameras move by the same amount.
   */
  cockpitFovDeg: number | null;
  /** Where the player moved the cockpit and dash views, per car (Alt + arrows, or the MFD's CAM page) */
  cameraNudges: CameraNudges;
  /** Camera effects at speed: speed FOV, vignette, radial blur, shake (all off by default) */
  cameraFeel: CameraFeelSettings;
  /** Controller stick / trigger shaping (the sensitivity presets fill in its rate and dead zone) */
  padTuning: PadTuning;
  /** DualSense over WebHID: adaptive triggers, rumble, HD haptics (USB) and lights */
  dualSense: DualSenseSettings;
  /**
   * Read controllers from the browser's input events where it has them (Chrome's gamepad raw input events, behind a
   * flag or trial), else poll as always (input/gamepad-events.ts). The same values, sometimes newer. Off by default
   */
  gamepadEvents: boolean;
  /** Keyboard pedal / steering ramps and the half-throttle key */
  keyboardTuning: KeyboardTuning;
  hud: HudSettings;
  graphics: GraphicsSettings;
  touch: TouchSettings;
  /** Name, three-letter code and colour other players see */
  profile: DriverProfile;
  /** Race the ghost of the personal-best lap for this circuit and car */
  ghost: boolean;
  /** AI opponents' skill, 0 (Rookie) to 100 (Alien); default 95 */
  aiSkill: number;
  /** AI race: laps, field, grid, damage, start */
  race: RaceSetup;
  /** Simulation realism: tyre wear, temperature grip, fuel use and how hard rain bites (Full = the whole model) */
  realism: SimRealism;
  /**
   * Car damage in practice and the hotlap, driven alone (an AI race has its own in `race`, an online race the room's).
   * Off by default; a hit that puts the car out starts a flying lap with the car repaired
   */
  practiceDamage: DamageLevel;
  /** Weather, time of day and time multiplier for offline sessions (the host's apply online) */
  conditions: SessionConditions;
  /**
   * The player picked `conditions.timeOfDay` themselves. Until they do, a circuit with a time of its own (a night
   * race: the index's `defaultTimeOfDay`) starts at that instead (`resolveTimeOfDay`), and the others at the default
   */
  timeOfDayChosen: boolean;
  /** Starred and recently chosen cars and circuits (the car and circuit browsers) */
  library: ContentLibrary;
  /** Master volume and mute (Settings > Audio) */
  audio: AudioSettings;
  /** Units, UI scale, colour palette and how much of Settings is shown (Settings > Display > Interface) */
  ui: InterfaceSettings;
  /** One screen or three, and where the screens stand round the driver (Settings > Display > Screens) */
  screens: ScreenSettings;
  /** Live-tuner Multi-Position Switch (MPS) preset profiles bound to wheel rotaries, hotkeys or MFD buttons */
  tunerPresets: LiveTunerPreset[];
}

export interface AudioSettings {
  /** Master volume, 0 to 1 */
  volume: number;
  /** The tyres' roar and rumble on the kerbs, 0 to 1.5 of their own level */
  kerbs: number;
  /** Silences everything without losing the volume (the Mute key toggles it) */
  muted: boolean;
  /** The music's level in the menus, in a race (from the lights out to the flag) and over the results and replays, 0 to 1 */
  menuMusic: number;
  raceMusic: number;
  replayMusic: number;
  /** Music while driving (practice, qualifying and a race up to the flag); off by default, the results music plays either way */
  raceMusicOn: boolean;
  /** Soundtrack tracks switched off (ids from music-catalog.ts) */
  musicOff: string[];
  /** The music alone is off (the title screen's music button), every other sound playing on */
  musicMuted: boolean;
  /** A voice calls the cars alongside (sim/spotter.ts) */
  spotter: boolean;
  /** Spotter voice callout volume, 0 to 1 */
  spotterVolume: number;
  /** Spotter voice pack */
  spotterVoice: "jim" | "clare" | "geoffrey";
  /** Pit-wall radio bandpass filter & squelch */
  spotterRadio: boolean;
  /** The menus' interface sound (lib/audio/ui-sound.ts): off by default */
  uiSound: boolean;
  /** Its set: ids from ui-sound.ts UI_SOUND_SET_IDS */
  uiSoundSet: UiSoundSetChoice;
  /** Its level, 0 to 1, under the master volume */
  uiSoundVolume: number;
}

/** The interface sound's sets (ui-sound.ts UI_SOUND_SET_IDS, kept here so the settings do not load the engine) */
export const UI_SOUND_SET_CHOICES = ["felt", "desk", "marimba", "synth"] as const;
export type UiSoundSetChoice = (typeof UI_SOUND_SET_CHOICES)[number];

// The interface settings (units, scale, palette, detail, language) live in interface-settings.ts, which every page's
// language provider reads without the rest of these settings
export * from "./interface-settings";
import {
  DEFAULT_CUSTOM_LIVERY,
  DEFAULT_INTERFACE_SETTINGS,
  parseCustomLivery,
  parseInterface,
  SETTINGS_STORAGE_KEY,
  type InterfaceSettings,
} from "./interface-settings";

export type LibraryKind = "cars" | "circuits";

/**
 * Favourites and recents, by car id and circuit (layout) id. Ids are kept even when their content is gone from this
 * build: the browsers only show ids they know, and a car that comes back keeps its star.
 */
export interface ContentLibrary {
  favorites: Record<LibraryKind, string[]>;
  /** Most recent first */
  recent: Record<LibraryKind, string[]>;
}

export interface PadTuning extends DeviceAssistTuning, PadPedalTuning {
  /** Stick smoothing rate multiplier of the steering assist (higher = quicker) */
  steeringRate: number;
  /** Inner stick dead zone (0..0.3) */
  deadzone: number;
  /** Outer dead zone: stick travel past 1 − this reads as full (0..0.3) */
  outerDeadzone: number;
  /** Stick response curve: 1 linear, > 1 finer near centre (0.5..3) */
  linearity: number;
  /** Throttle / brake response curves, whatever they are read from: 1 linear, > 1 finer at light pressure (0.5..3) */
  throttleGamma: number;
  brakeGamma: number;
  /** Impulse-trigger rumble (Xbox): ABS in LT, wheelspin in RT */
  triggerRumble: boolean;
  /** Buzz LT / RT as the tyres near their peak slip with ABS / traction control on too (off: only with them off) */
  triggerSlipAlwaysOn: boolean;
  /** The right stick looks around from the onboard views, when no pedal is on it (input/free-look.ts) */
  freeLook: boolean;
  /** How far a full push of the stick turns the head: a multiple of the stick's angles (0.5..1.5) */
  freeLookRange: number;
  /** Stick up looks down */
  freeLookInvertY: boolean;
  /**
   * The phone's own tilt steers while the controller drives (a phone clamped in a telescopic pad: Razer Kishi,
   * Backbone, GameSir), with the touch tilt's range, curve, dead zone, invert and straight ahead (`touch.tilt*`); the
   * stick steers only until the phone sends a tilt reading
   */
  phoneTilt: boolean;
  /**
   * The stick that steers (#342): the left, or the right. The stick pedals sit on the other one (`pedalsOffSteerStick`),
   * and looking around is off while the right stick steers
   */
  steerStick: PadSteerStick;
}

/** What the lightbar shows while driving: the revs (green to red, flashing at the shift), the driver colour, nothing */
export type DualSenseLightbar = "revs" | "driver" | "off";

export interface DualSenseSettings {
  /** Brake and throttle resistance, with ABS, lock-up, wheelspin, shifts and limiter felt in L2 / R2 */
  adaptiveTriggers: boolean;
  /** Trigger resistance and vibration 0..1 */
  triggerStrength: number;
  /** Optional firm threshold-braking step near upper L2 travel (useful with ABS off) */
  brakeThresholdWall: boolean;
  /** Rumble emulation strength 0..1.5 (Bluetooth without 0x32 haptics, or USB with HD haptics off) */
  rumbleStrength: number;
  /** HD haptics through USB audio or Bluetooth 0x32 (USB asks the browser to list audio devices once) */
  hdHaptics: boolean;
  /** HD haptics level 0..1.5 */
  hapticStrength: number;
  /** Engine vibration in the HD haptics 0..1 */
  engineHaptics: number;
  lightbar: DualSenseLightbar;
  /** Lightbar and player-LED brightness 0.2..1 */
  ledBrightness: number;
  /** The five player LEDs as rev lights */
  revLeds: boolean;
  /** Gyro steering: tilt the pad like a steering wheel, alongside the stick (WebHID only; the DualShock 4's too) */
  gyroSteer: boolean;
  /** Tilt for full lock, degrees each way (10..90) */
  gyroLockDeg: number;
  /** Response around the centre (0.5..1.5): 1 linear, below 1 calmer, above 1 sharper */
  gyroSensitivity: number;
}

export const DUALSENSE_LIGHTBAR_MODES = ["revs", "driver", "off"] as const satisfies readonly DualSenseLightbar[];

export const DEFAULT_DUALSENSE_SETTINGS: DualSenseSettings = {
  adaptiveTriggers: true,
  triggerStrength: 0.6,
  brakeThresholdWall: false,
  rumbleStrength: 1,
  hdHaptics: false,
  hapticStrength: 1,
  engineHaptics: 0.3,
  lightbar: "revs",
  ledBrightness: 1,
  revLeds: true,
  gyroSteer: false,
  gyroLockDeg: 35,
  gyroSensitivity: 1,
};

/**
 * Mouse pedals, with mouse steering: up from the middle of the window is throttle and down is brake (mouse-pedals.ts),
 * or the left button is throttle and the right one brake (mouse-buttons.ts). The tuning is the pointer height's
 */
export interface MousePedalSettings extends MousePedalTuning {
  /** What works the pedals while mouse steering is on; off leaves them on the keys */
  mode: MousePedalMode;
  /** With the pedals off the buttons: the left button shifts down and the right one up */
  buttonShift: boolean;
}

export interface KeyboardTuning extends DeviceAssistTuning {
  /** Pedal ramp times 0 → 1 (s) */
  throttleRiseS: number;
  brakeRiseS: number;
  /** Steering ramp to the speed limit and back to centre (s) */
  steerRiseS: number;
  steerReturnS: number;
  /** Steering sensitivity: how quickly a held key steers in, × each car's own curve (0.5..1.5, keyboard-steer.ts) */
  steerSensitivity: number;
  /** Throttle while the half-throttle key is held with throttle (0.2..0.9) */
  halfThrottle: number;
  /** Brake while the half-brake key is held (0.2..0.9) */
  halfBrake: number;
  /** With traction control off, eases the throttle key back while the rear tyres pass their grip */
  exitAssist: boolean;
  /** With ABS off, eases the brake key back while the tyres pass their grip */
  brakeAssist: boolean;
  /** How early and deeply Throttle help and Brake help trim slip (0..1, 0.5 = default) */
  pedalAssistStrength: number;
}

/**
 * In-race HUD style: Blade (the default), Trackside, Pit wall, Endurance, Racing line, Telemetry (a wheel dash plus
 * tyres, channels and inputs), Minimal, the GT-like and F1-like layouts, or a third-party layout (the list and the
 * credits: hud-layouts.ts)
 */
export type { HudPreset } from "@/lib/settings/hud-layouts";
export { HUD_PRESETS } from "@/lib/settings/hud-layouts";

export interface HudSettings {
  preset: HudPreset;
  /** Overall HUD size (0.75..1.5) */
  scale: number;
  /** Where the player has moved and resized each layout's corner groups (hud-parts.ts); a layout without one is as it comes */
  parts: HudParts;
  /** Rolling throttle / brake / steering trace */
  inputTrace: boolean;
  /** In a replay: the followed car's speed, gear, place and inputs (the replay bar's HUD switch) */
  replayHud: boolean;
  /** Live delta bar against the best lap */
  deltaBar: boolean;
  /** Card with sectors, corner speeds and the theoretical best after every lap */
  lapSummary: boolean;
  /** HUD rear-view mirror: auto = with other cars about (a race, other players), in onboard views without wing mirrors on screen */
  virtualMirror: VirtualMirrorMode;
  /** Timing tower gaps: to the car ahead (interval) or to the leader */
  towerGaps: "interval" | "leader";
  /** Circuit map: the whole lap, or a zoomed heading-up map around the car */
  mapMode: "full" | "local";
  /** Proximity radar: fades in when a car is alongside or close behind */
  radar: boolean;
  /** Race split gaps: time to the cars directly ahead and behind */
  splitGaps: boolean;
  /** The MFD folds to its status pill after a few seconds without input */
  mfdAutoCollapse: boolean;
  /** Cockpit beeps: DRS available (two tones) and DRS open (chime) */
  drsBeep: boolean;
  /** Subtle cockpit cue when the DRS / Straight-Mode flap closes (off by default) */
  drsCloseBeep: boolean;
  /** Short beep 150 rpm before the rev limiter */
  shiftBeep: boolean;
  /**
   * Driver's-eye camera: "natural" holds the head against the chassis' suspension pitch and roll, the way a neck
   * does, and turns it a little toward the corner; "static" (Locked, the default since 4 Dec 2026) bolts it to the car
   * with no head motion or shake.
   */
  headMovement: "natural" | "static";
  /** The LC26's and LC25's wheel screen: the game's own page, or the blue F1 dash (simhub-dash/lazy-screen.ts) */
  wheelScreen: F1WheelScreenChoice;
  /**
   * Helmet cam: the driver's head moves with the g-forces (forward under braking, back under power, out in corners,
   * down over bumps) and, in an open cockpit, shakes in the wind with speed. Off by default: some players find it
   * nauseating. Needs head movement "natural" (render/head-motion.ts)
   */
  helmetCam: boolean;
  /** How much of the helmet cam's motion: a multiple of its designed amounts (0.1..1.5) */
  helmetCamStrength: number;
  /**
   * The lap board while driving (large screens, outside races): folded to one line and opened for a few seconds after
   * each lap ("lapEnd"), always open, or always folded
   */
  boardWidget: BoardWidgetMode;
  /** Names over the other players' and AI cars, the top three in podium colours */
  showPlayerNames: boolean;
  /** Advanced bottom-right suspension, grip and aero engineering telemetry widget */
  engineeringTelemetry: boolean;
  /** A frames-per-second counter in the top-right corner while driving (#21); off unless the player turns it on */
  showFps: boolean;
  /** The career's pre-race show before each round (the circuit, the weather, the tyres, the grid) */
  preRaceShow: boolean;
  /** After an offline AI race, the full-screen podium (the top three, the top ten, the fastest lap) before the table */
  fullPodium: boolean;
  /** In an offline AI race: the broadcast's driver cards (winner, new leader, fastest lap, pit stop, retired) and battle strip */
  raceEventCards: boolean;
  /**
   * Race control's notices at the top centre (track limits, flags, penalties): as designed, or each as one slim line
   * with no detail line under it. Compact by default on a phone-sized screen (`defaultHudSettings`)
   */
  noticeSize: NoticeSize;
  /**
   * Which of those notices show: all of them, or only what costs or asks something (penalties, warnings, the blue
   * flag, a disqualification); "penalties" hides the yellow and green flags' notes, "Track clear" and the plain
   * off-track state (components/hud/race-messages.ts)
   */
  raceMessages: RaceMessagesChoice;
  /** The GT-Like layout's own parts and choices (gt-like-hud.ts) */
  gtLike: GtLikeSettings;
  /** The ACC-Like layout's own switches: each of its elements, and its list (relative or standings) */
  gtSim: GtSimHudSettings;
  /** The TinyPedal layout's own modular widget switches, list mode, and radar size (tinypedal-hud.ts) */
  tinyPedal: TinyPedalHudSettings;
}

export type NoticeSize = "full" | "compact";
export const NOTICE_SIZES: readonly NoticeSize[] = ["full", "compact"];
export type RaceMessagesChoice = "all" | "penalties";
export const RACE_MESSAGES_CHOICES: readonly RaceMessagesChoice[] = ["all", "penalties"];

export type BoardWidgetMode = "lapEnd" | "open" | "closed";
export const BOARD_WIDGET_MODES: readonly BoardWidgetMode[] = ["lapEnd", "open", "closed"];

export type VirtualMirrorMode = "auto" | "always" | "off";

/**
 * The graphics preset. "ultra" (beta) is High drawn on the WebGPU renderer, offered only on desktops whose browser has
 * WebGPU (render/webgpu-support.ts); a session that can't have WebGPU draws High for it. Saves from before Ultra keep
 * their preset.
 */
export type GraphicsQuality = "low" | "medium" | "high" | "ultra";

export interface GraphicsSettings {
  quality: GraphicsQuality;
  /** Render resolution relative to the screen (0.5..1.5) */
  renderScale: number;
  /** The drivers' bodies and arms in the cars that have them (their helmets always show) */
  driverBody: boolean;
  /**
   * Lower the graphics a step at a time when the frames stay slow while driving, and (off touch screens) bring them back
   * when the frames are fine again, never above the player's own (render/adaptive-quality.ts). On by default everywhere
   * since 30 Nov 2026 (desktop saves from before were moved to on once: AUTO_QUALITY_ON_V2_KEY)
   */
  autoQuality: boolean;
  /**
   * "Lowest resolution": the lowest Render resolution automatic quality may step down to (one of
   * AUTO_QUALITY_MIN_SCALES). At 1 it never lowers the resolution under 100% and only turns effects down. The default is
   * the floor the step-down always had (RENDER_SCALE_FLOOR, 60%)
   */
  autoQualityMinScale: AutoQualityMinScale;
  /** Frames drawn per second at most: 0 = as many as the screen shows, or a cap (30, 60, 90, 120) */
  fpsCap: FpsCap;
  /** Keep the 1.5x pixel-ratio cap on Low instead of dropping to 1x ("Sharp Low") */
  sharpLow: boolean;
  /** Contrast-adaptive sharpening in the final post-processing pass (on by default on touch screens) */
  sharpen: boolean;
  /**
   * Ultra's upscaling (render/adaptive-quality.ts UpscaleMode): the share of the screen the scene draws at before
   * Ultra's temporal resolve fills it in. Ultra only (WebGPU); Native is the full resolution
   */
  upscale: UpscaleMode;
  /**
   * The road's fine tiled detail blurred along the direction of travel by how far the camera moved in the frame, so at
   * speed the grain doesn't seem to slide backwards (render/surface-detail.ts). Off by default
   */
  roadDetailBlur: boolean;
  /**
   * Draw the cars (and the cameras on them) where they will be when the frame reaches the screen, carried forward from
   * the frame's time by their own velocity (render/display-lead.ts). Drawing only: the simulation, its inputs, the laps
   * and what is sent online keep the frame's time. Off by default
   */
  displayTimePose: boolean;
  /**
   * A low-latency WebGL canvas (Chrome's `desynchronized`): the frame goes to the screen without waiting for the page's
   * compositor, a little sooner, and may tear. Taken when the renderer is made (the next circuit loaded). No effect on Ultra
   * (WebGPU's canvas has no such option). Off by default
   */
  lowLatencyCanvas: boolean;
  /**
   * Max visible cars: only this many other cars drawn, the nearest the camera, the rest still racing (render/visible-cars.ts).
   * "auto" follows the preset (`autoMaxVisibleCars`: every car on High and Ultra, fewer on Medium and Low, fewer still
   * on phones), so a preset change moves it; a number is the player's own and stays through preset changes
   */
  maxVisibleCars: MaxVisibleCarsSetting;
  /**
   * The car's own 3D mirrors (#323): its wing and interior mirrors and a dash's rear-view screen, live or plain dark
   * glass. Off skips their rear-view render pass. null follows the preset (`carMirrorsOn`: off on Low, on above); the
   * Mirrors switch stores a choice only where it differs from the preset's, so it stays put when the preset changes.
   * The HUD's virtual mirror is its own setting (`hud.virtualMirror`)
   */
  carMirrors: boolean | null;
}

/** The car mirrors' default on a graphics preset: off on Low (a phone's frame time), on above */
export const carMirrorsByPreset = (quality: GraphicsQuality): boolean => quality !== "low";

/**
 * Whether the car's own mirrors are live: the player's choice, else the preset's. In a headset they are the only rear
 * view, so the Low default doesn't take them away there (a player's own Off still does)
 */
export function carMirrorsOn(graphics: Pick<GraphicsSettings, "quality" | "carMirrors">, inHeadset = false): boolean {
  if (graphics.carMirrors !== null) return graphics.carMirrors;
  return inHeadset || carMirrorsByPreset(graphics.quality);
}

/**
 * `graphics` with the Mirrors switch at `on`: stored only where it differs from the preset's default (null follows
 * the preset), so a Reset, or the preset's own value, goes back to following it
 */
export function withCarMirrors<G extends Pick<GraphicsSettings, "quality" | "carMirrors">>(graphics: G, on: boolean): G {
  return { ...graphics, carMirrors: on === carMirrorsByPreset(graphics.quality) ? null : on };
}

/**
 * Camera effects at speed (Settings > Display > Camera), each 0..1 and 0 by default: extra on top of what each view
 * already does, so at 0 every view is as it was. They apply to the onboard views, and to the outside views too when
 * `outside` is on; never in a headset or on three screens (render/camera-feel.ts)
 */
export interface CameraFeelSettings {
  /** Wider field of view as the speed rises (up to CAMERA_FEEL_FOV_MAX_DEG at full speed) */
  speedFov: number;
  /** Darker corners as the speed rises */
  vignette: number;
  /** Blur streaking out from the middle of the picture as the speed rises */
  radialBlur: number;
  /** More shake from the road, the kerbs and the speed */
  shake: number;
  /** The outside views (chase and the others) take them too */
  outside: boolean;
}

export const DEFAULT_CAMERA_FEEL: CameraFeelSettings = { speedFov: 0, vignette: 0, radialBlur: 0, shake: 0, outside: false };

export type FpsCap = 0 | 30 | 60 | 90 | 120;
export const FPS_CAPS: readonly FpsCap[] = [0, 30, 60, 90, 120];

export type AutoQualityMinScale = 0.6 | 0.7 | 0.8 | 0.9 | 1;
export const AUTO_QUALITY_MIN_SCALES: readonly AutoQualityMinScale[] = [0.6, 0.7, 0.8, 0.9, 1];

/** A saved Lowest resolution: the nearest of the choices (a number), else `fallback` */
function parseAutoQualityMinScale(v: unknown, fallback: AutoQualityMinScale): AutoQualityMinScale {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return AUTO_QUALITY_MIN_SCALES.reduce((best, c) => (Math.abs(c - v) < Math.abs(best - v) ? c : best));
}

export type TouchMode = "auto" | "on" | "off";
export type TouchLayout = "sliders" | "wheel" | "buttons";
export const TOUCH_LAYOUTS: readonly TouchLayout[] = ["sliders", "wheel", "buttons"];
/**
 * The car brakes for the corners on its own while the touch controls drive (touch-drive-assist.ts): off, low (a light
 * press the player adds to) or high (all the braking the corner needs)
 */
export type TouchAutoBrake = "off" | "low" | "high";
export const TOUCH_AUTO_BRAKES: readonly TouchAutoBrake[] = ["off", "low", "high"];

export interface TouchSettings {
  /** On-screen pedals and steering: auto shows them on touch screens */
  mode: TouchMode;
  /** Sliders for analogue steering and pedals, or four hold buttons (left, right, brake, throttle) */
  layout: TouchLayout;
  /** Steer by tilting the device instead of the on-screen steering pad or buttons */
  tiltSteer: boolean;
  /** Tilt angle for full lock (degrees, 10..60) */
  tiltRangeDeg: number;
  /** Tilt steering curve exponent (1 = linear, higher = finer micro-adjustments around straight ahead) */
  tiltLinearity: number;
  /** Tilt either way of level that steers nothing (degrees, 0..TILT_DEAD_ZONE_MAX_DEG) */
  tiltDeadZoneDeg: number;
  /** Tilt steering with left and right swapped */
  tiltInvert: boolean;
  /** Touch steering sensitivity multiplier for the slider and on-screen wheel (0.5..2.0, 1 = standard travel) */
  steerSensitivity: number;
  /** The car accelerates on its own while the touch controls drive; a brake press (or the auto brake) lifts it */
  autoThrottle: boolean;
  /** The car brakes for the corners on its own while the touch controls drive */
  autoBrake: TouchAutoBrake;
  /**
   * The screen tilt that steers straight (tilt-steer.ts screenTiltDeg, degrees), saved by Recentre; null takes how
   * the screen is held as each drive starts or resumes
   */
  tiltZeroDeg: number | null;
  /** Size of the pedals, steering and driving buttons together (TOUCH_SIZE_MIN..TOUCH_SIZE_MAX, 1 = as drawn) */
  size: number;
  /** How far the two clusters move in from the sides, as a share of the room they have there (0..1) */
  inset: number;
  /** How far the two clusters move up from the bottom, as a share of the room under the HUD (0..1) */
  lift: number;
  /**
   * How solid the steering, pedals and driving buttons are drawn (TOUCH_OPACITY_MIN..1, 1 = as drawn): fainter shows
   * more of the track through them. They take a press the same at any opacity.
   */
  opacity: number;
  /** Clusters the player moved and resized in the layout editor, per orientation (touch-parts.ts): these stay put */
  parts: TouchParts;
}

/** The touch controls' size range: small enough for a phone held close, big enough for a 13-inch tablet's thumbs */
export const TOUCH_SIZE_MIN = 0.7;
export const TOUCH_SIZE_MAX = 1.5;
/** The faintest the touch controls go: still there to aim a thumb at */
export const TOUCH_OPACITY_MIN = 0.2;
/** Touch steering sensitivity range for the steering slider and on-screen wheel */
export const TOUCH_STEER_SENSITIVITY_MIN = 0.5;
export const TOUCH_STEER_SENSITIVITY_MAX = 2;
export const TOUCH_STEER_SENSITIVITY_DEFAULT = 1;

export interface DriverProfile {
  name: string;
  /** Three letters, upper case */
  code: string;
  /** #RRGGBB */
  color: string;
  /** The game picked the name (first run): the first leaderboard upload asks the player to keep or change it */
  generated: boolean;
  /** New personal bests go on the online board by themselves (once the player has a name of their own) */
  autoUpload: boolean;
  /** Anonymous driving totals (POST /api/usage) and live-count heartbeats (POST /api/live) */
  anonymousUsage: boolean;
}

export const DEFAULT_PAD_TUNING: PadTuning = {
  steeringRate: PAD_SENSITIVITY.default.steeringRate,
  deadzone: PAD_SENSITIVITY.default.deadzone,
  outerDeadzone: 0.02,
  linearity: 1,
  throttleGamma: 1,
  // A softer first half of the trigger, so a light squeeze is light braking: the cars' brakes lock the fronts at under
  // half pedal below 150 km/h, as a real car's do, with no pedal force to feel it by
  brakeGamma: 1.8,
  // The triggers until the player picks the right stick (Buttons card, or the GT classic layout)
  pedalSources: DEFAULT_PAD_PEDAL_SOURCES,
  stickPedalDeadzone: 0.1,
  triggerRumble: true,
  triggerSlipAlwaysOn: false,
  freeLook: true,
  freeLookRange: 1,
  freeLookInvertY: false,
  phoneTilt: false,
  steerStick: DEFAULT_PAD_STEER_STICK,
  ...DEFAULT_DEVICE_ASSIST_TUNING,
};

export const DEFAULT_MOUSE_PEDALS: MousePedalSettings = {
  mode: "off",
  buttonShift: false,
  travel: 0.7,
  deadzone: 0.08,
  invert: false,
};

export const DEFAULT_KEYBOARD_TUNING: KeyboardTuning = {
  throttleRiseS: 0.25,
  brakeRiseS: 0.17,
  steerRiseS: KB_STEER_RISE_S,
  steerReturnS: KB_STEER_RETURN_S,
  steerSensitivity: KB_STEER_SENSITIVITY_DEFAULT,
  halfThrottle: 0.5,
  halfBrake: 0.5,
  exitAssist: true,
  brakeAssist: true,
  pedalAssistStrength: 0.5,
  ...DEFAULT_DEVICE_ASSIST_TUNING,
};

/** The fields each settings card shows: its Reset restores exactly these (the steering assist card's: ASSIST_SLIDERS) */
export const PAD_FINE_TUNING_FIELDS = [
  "steeringRate",
  "deadzone",
  "outerDeadzone",
  "linearity",
  "throttleGamma",
  "brakeGamma",
  "stickPedalDeadzone",
  "triggerRumble",
  "triggerSlipAlwaysOn",
] as const satisfies readonly (keyof PadTuning)[];
export const KEYBOARD_FEEL_FIELDS = [
  "throttleRiseS",
  "brakeRiseS",
  "steerRiseS",
  "steerReturnS",
  "steerSensitivity",
  "halfThrottle",
  "halfBrake",
] as const satisfies readonly (keyof KeyboardTuning)[];
export const KEYBOARD_PEDAL_HELP_FIELDS = ["pedalAssistStrength", "exitAssist", "brakeAssist"] as const satisfies readonly (keyof KeyboardTuning)[];
/** The pause menu's rows under its steering assist card */
export const PAUSE_KEYBOARD_FIELDS = ["steerRiseS", "steerReturnS", ...KEYBOARD_PEDAL_HELP_FIELDS] as const;
export const PAUSE_PAD_FIELDS = ["steeringRate", "triggerRumble", "triggerSlipAlwaysOn"] as const satisfies readonly (keyof PadTuning)[];

function withDefaults<T extends object>(tuning: T, defaults: T, fields: readonly (keyof T)[]): T {
  const out = { ...tuning };
  for (const f of fields) out[f] = defaults[f];
  return out;
}

/** `tuning` with `fields` back at their defaults; the steering rate and dead zone at the chosen feel preset's */
export function resetPadTuning(tuning: PadTuning, fields: readonly (keyof PadTuning)[], feel: PadSensitivity): PadTuning {
  const { steeringRate, deadzone } = PAD_SENSITIVITY[feel];
  return withDefaults(tuning, { ...DEFAULT_PAD_TUNING, steeringRate, deadzone }, fields);
}

/** `tuning` with `fields` back at their defaults */
export const resetKeyboardTuning = (tuning: KeyboardTuning, fields: readonly (keyof KeyboardTuning)[]): KeyboardTuning =>
  withDefaults(tuning, DEFAULT_KEYBOARD_TUNING, fields);

export const DEFAULT_HUD_SETTINGS: HudSettings = {
  preset: DEFAULT_HUD_PRESET,
  scale: 1,
  parts: {},
  inputTrace: false,
  replayHud: true,
  deltaBar: true,
  lapSummary: true,
  virtualMirror: "auto",
  towerGaps: "interval",
  mapMode: "full",
  radar: true,
  splitGaps: true,
  // Off: a wheel button that opens the MFD would otherwise see it vanish 3.5 s later, which reads as a glitch
  mfdAutoCollapse: false,
  drsBeep: true,
  drsCloseBeep: false,
  shiftBeep: false,
  headMovement: "static",
  wheelScreen: "blue",
  helmetCam: false,
  helmetCamStrength: 1,
  boardWidget: "lapEnd",
  showPlayerNames: true,
  engineeringTelemetry: false,
  showFps: false,
  preRaceShow: true,
  fullPodium: true,
  raceEventCards: true,
  // What the page is prerendered with; a phone-sized screen's default is compact (defaultHudSettings)
  noticeSize: "full",
  raceMessages: "all",
  gtLike: DEFAULT_GT_LIKE_SETTINGS,
  gtSim: DEFAULT_GT_SIM_HUD,
  tinyPedal: DEFAULT_TINYPEDAL_HUD,
};

/**
 * This screen's HUD defaults: DEFAULT_HUD_SETTINGS, with race control's notices compact on a phone-sized screen, where
 * they sit over the road ahead (playtest: the banners blocked the view). What a first visit, a save from before the
 * setting, a reset and the row's default mean in the browser
 */
export function defaultHudSettings(): HudSettings {
  return phoneScreen() ? { ...DEFAULT_HUD_SETTINGS, noticeSize: "compact" } : DEFAULT_HUD_SETTINGS;
}

export const DEFAULT_CONTENT_LIBRARY: ContentLibrary = {
  favorites: { cars: [], circuits: [] },
  recent: { cars: [], circuits: [] },
};
/** Longest lists kept: favourites can grow with the content, recents are a short history */
export const LIBRARY_FAVORITES_MAX = 256;
export const LIBRARY_RECENT_MAX = 12;
const LIBRARY_ID_MAX_LENGTH = 64;

/** The graphics defaults the page is prerendered with (no device to ask on the server); see defaultGraphicsSettings */
export const DEFAULT_GRAPHICS_SETTINGS: GraphicsSettings = {
  quality: "high",
  renderScale: 1,
  driverBody: false,
  autoQuality: true,
  autoQualityMinScale: RENDER_SCALE_FLOOR,
  fpsCap: 0,
  sharpLow: false,
  sharpen: false,
  upscale: UPSCALE_DEFAULT,
  roadDetailBlur: false,
  displayTimePose: false,
  lowLatencyCanvas: false,
  maxVisibleCars: "auto",
  carMirrors: null,
};

/**
 * The graphics a player starts on until they pick their own: on a touch screen (phones and tablets) Medium (no bloom,
 * no MSAA, fewer trees, sharpening on), elsewhere High; automatic quality on for both. It asks the device, so call it in
 * the browser (on the server it is DEFAULT_GRAPHICS_SETTINGS); a saved choice always wins over it.
 *
 * Automatic quality is on on desktops too (the owner's call, 30 Nov 2026): a player who never opens the settings, on a
 * laptop or a 4K or ultrawide screen, still gets a playable frame rate. It only lowers things from the preset chosen and
 * brings them back when the frames are fine again; it never takes a resolution step on frames the CPU holds (a lower
 * resolution doesn't cure those) nor in the first seconds of a drive (shader compiles, uploads).
 *
 * The frame rate is the screen's everywhere: 60 fps feels better while a phone is cool, and the step-down handles the
 * heat; 30 fps is the player's choice for long sessions.
 */
export function defaultGraphicsSettings(): GraphicsSettings {
  const touch = mobileClassGpu();
  return {
    ...DEFAULT_GRAPHICS_SETTINGS,
    quality: touch ? "medium" : DEFAULT_GRAPHICS_SETTINGS.quality,
    sharpen: touch,
  };
}

export const DEFAULT_TOUCH_SETTINGS: TouchSettings = {
  mode: "auto",
  layout: "sliders",
  tiltSteer: false,
  tiltRangeDeg: 30,
  tiltLinearity: TILT_LINEARITY_DEFAULT,
  tiltDeadZoneDeg: TILT_DEAD_ZONE_DEFAULT_DEG,
  tiltInvert: false,
  steerSensitivity: TOUCH_STEER_SENSITIVITY_DEFAULT,
  autoThrottle: false,
  autoBrake: "off",
  tiltZeroDeg: null,
  size: 1,
  inset: 0,
  lift: 0,
  opacity: 1,
  parts: {},
};

/** The race music 12 dB under the menus' (a quarter of the level), under the engine and the tyres */
export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  volume: 1,
  kerbs: 1,
  muted: false,
  menuMusic: 0.8,
  raceMusic: 0.2,
  replayMusic: 0.8,
  raceMusicOn: false,
  musicOff: [],
  musicMuted: false,
  spotter: false,
  spotterVolume: 1,
  spotterVoice: "jim",
  spotterRadio: true,
  uiSound: false,
  uiSoundSet: "felt",
  uiSoundVolume: 0.6,
};

export const DEFAULT_DRIVER_PROFILE: DriverProfile = {
  name: "Driver",
  code: "DRV",
  color: "#E10600",
  generated: false,
  autoUpload: true,
  anonymousUsage: true,
};

/** Words for generated names; any pair plus " 999" fits the 16-character name limit */
const NAME_WORDS = [
  ["Apex", "Late", "Slick", "Turbo", "Rapid", "Swift", "Bold", "Wild", "Lucky", "Iron", "Neon", "Volt", "Prime", "Sharp", "Clean", "Flat"],
  ["Falcon", "Comet", "Viper", "Arrow", "Lynx", "Hornet", "Raven", "Mako", "Puma", "Bolt", "Racer", "Pilot", "Fox", "Hawk", "Orca", "Wasp"],
] as const;

/**
 * A readable random driver ("Apex Falcon 427", code FAL) so new players never share the default
 * "Driver" on the leaderboard, where a taken name is refused. Three digits: with two, the 23,040 names ran out (half
 * were taken by 30 Nov 2026) and a new player's laps were refused as often as not; three give 230,400.
 */
export function randomDriverProfile(rand: () => number = Math.random): DriverProfile {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)];
  const noun = pick(NAME_WORDS[1]);
  const name = `${pick(NAME_WORDS[0])} ${noun} ${100 + Math.floor(rand() * 900)}`;
  return { ...DEFAULT_DRIVER_PROFILE, name, code: sanitizeDriverCode(noun), generated: true };
}

/**
 * Whether `name` is one `randomDriverProfile` makes (or made, with two digits), exactly as it wrote it: a name the
 * game gave the player rather than one they typed, which another player may have been given too
 */
export function isMadeUpDriverName(name: string): boolean {
  const m = /^(\S+) (\S+) ([1-9]\d{1,2})$/.exec(name);
  return m !== null && (NAME_WORDS[0] as readonly string[]).includes(m[1]) && (NAME_WORDS[1] as readonly string[]).includes(m[2]);
}

/** The code the game gave a made-up name (its animal's first letters), or null for any other name */
export function madeUpNameCode(name: string): string | null {
  return isMadeUpDriverName(name) ? sanitizeDriverCode(name.split(" ")[1]) : null;
}

/** True while the player still only has an auto-generated name and hasn't chosen or explicitly kept one yet */
export function needsDriverNamePrompt(profile: Pick<DriverProfile, "generated">): boolean {
  return profile.generated === true;
}

/** Marks the player's current display name as explicitly confirmed so early name prompts do not repeat */
export function confirmDriverProfileName(profile: DriverProfile): DriverProfile {
  return profile.generated ? { ...profile, generated: false } : profile;
}

/** Code for a name the player typed: its first three letters (or the default code's to fill in) */
export const codeFromName = (name: string) => sanitizeDriverCode(name);

/** Three upper-case letters from any input ("" → the default code) */
export const sanitizeDriverCode = (v: string) => {
  const letters = v.normalize("NFD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);
  return letters.length === 3 ? letters : (letters + DEFAULT_DRIVER_PROFILE.code).slice(0, 3);
};
/** Printable name of at most 16 characters */
export const sanitizeDriverName = (v: string) =>
  Array.from(v.replace(/[\u0000-\u001f\u007f<>]/g, "").trim()).slice(0, 16).join("") || DEFAULT_DRIVER_PROFILE.name;
export const sanitizeColor = (v: string) => (/^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : DEFAULT_DRIVER_PROFILE.color);

/** Set once the force direction was flipped to match DirectInput / PID: an older save's `ffbInvert: true` is reset once */
export const FFB_POLARITY_V2_KEY = "bugesera.ffb_polarity_v2";
/** Set once the spotter's default moved to off: an older save's inherited `spotter: true` is reset once */
export const SPOTTER_DEFAULT_OFF_V2_KEY = "bugesera.spotter_default_off_v2";
/**
 * Set once automatic quality's desktop default moved to on (30 Nov 2026): an older desktop save's `autoQuality: false`
 * is moved to on once. A save keeps the whole graphics object, so the old default and a player's own "off" look the
 * same there: both move. Touch saves are left alone (on was their default, so off was the player's own)
 */
export const AUTO_QUALITY_ON_V2_KEY = "bugesera.auto_quality_on_v2";
/**
 * Set once a belt or gear wheel's minimum force started at 5 % (4 Dec 2026, `WHEEL_TYPE_MIN_FORCE`): an older save with
 * such a wheel still at the old 0 % default is moved to it once. The old default and a player's own 0 look the same
 * there: both move
 */
export const FFB_BELT_MIN_FORCE_V1_KEY = "bugesera.ffb_belt_min_v1";
/**
 * Set once head movement's default moved to Locked (4 Dec 2026): an older save still on Natural is moved to Locked once.
 * A save keeps the whole HUD object, so the old default and a player's own Natural look the same there: both move,
 * except a save with the helmet cam on, which needs Natural and so was the player's own choice
 */
export const HEAD_LOCKED_V1_KEY = "bugesera.head_locked_v1";
/**
 * Set once the Phone HUD's tyres started shown (8 Dec 2026, #288): an older save's tyres panel that was moved and then
 * hidden again (kept with no `hidden`, as hidden was the default) is marked hidden once, so it stays hidden
 * (hud-parts.ts `keepHiddenPhoneTyres`). One never touched shows.
 */
export const PHONE_TYRES_SHOWN_V1_KEY = "bugesera.phone_tyres_shown_v1";

/** Driver's-eye vertical FOV range (a calculated single-screen FOV is often near 30°) */
export const COCKPIT_FOV_MIN_DEG = 25;
export const COCKPIT_FOV_MAX_DEG = 90;
export const clampFov = (deg: number) => Math.min(COCKPIT_FOV_MAX_DEG, Math.max(COCKPIT_FOV_MIN_DEG, deg));
export const ONBOARDED_STORAGE_KEY = "bugesera.onboarded";

export const DEFAULT_PLAYER_SETTINGS: PlayerSettings = {
  device: "keyboard",
  keys: DEFAULT_KEY_BINDINGS,
  padButtons: DEFAULT_PAD_BUTTONS,
  padSensitivity: "default",
  wheel: DEFAULT_WHEEL_SETTINGS,
  assistPreset: "semi_pro",
  racingLine: true,
  racingLineStyle: DEFAULT_RACING_LINE_STYLE,
  pitGuide: true,
  gamepadAssist: true,
  autoGearbox: true,
  autoOvertake: true,
  autoClutch: true,
  mouseSteer: false,
  mouseSteerTravel: MOUSE_STEER_TRAVEL_DEFAULT,
  mousePedals: DEFAULT_MOUSE_PEDALS,
  liveryId: null,
  customLivery: DEFAULT_CUSTOM_LIVERY,
  camera: null,
  cockpitFovDeg: null,
  cameraNudges: {},
  cameraFeel: DEFAULT_CAMERA_FEEL,
  padTuning: DEFAULT_PAD_TUNING,
  dualSense: DEFAULT_DUALSENSE_SETTINGS,
  gamepadEvents: false,
  keyboardTuning: DEFAULT_KEYBOARD_TUNING,
  hud: DEFAULT_HUD_SETTINGS,
  graphics: DEFAULT_GRAPHICS_SETTINGS,
  touch: DEFAULT_TOUCH_SETTINGS,
  profile: DEFAULT_DRIVER_PROFILE,
  ghost: true,
  aiSkill: AI_SKILL_DEFAULT,
  race: DEFAULT_RACE_SETUP,
  realism: "full",
  practiceDamage: "off",
  conditions: DEFAULT_SESSION_CONDITIONS,
  timeOfDayChosen: false,
  library: DEFAULT_CONTENT_LIBRARY,
  audio: DEFAULT_AUDIO_SETTINGS,
  ui: DEFAULT_INTERFACE_SETTINGS,
  screens: DEFAULT_SCREEN_SETTINGS,
  // On the TC and ABS scales, as a loaded preset is stamped (`sanitizeLiveTunerPresets`): the defaults read back as they are
  tunerPresets: DEFAULT_LIVE_TUNER_PRESETS.map((p) => ({ ...p, patch: { ...p.patch }, tcScale: TC_SCALE, absScale: ABS_SCALE })),
};

/**
 * DEFAULT_PLAYER_SETTINGS with this device's graphics (defaultGraphicsSettings) and this screen's HUD
 * (defaultHudSettings): what a first visit, a reset or a row's default means in the browser. The other groups are the
 * shared defaults themselves, so copy before editing.
 */
export function defaultPlayerSettings(): PlayerSettings {
  return { ...DEFAULT_PLAYER_SETTINGS, graphics: defaultGraphicsSettings(), hud: defaultHudSettings() };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  options.includes(v as T) ? (v as T) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const num = (v: unknown, lo: number, hi: number, fallback: number) => (isNum(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const index = (v: unknown) => isNum(v) && Number.isInteger(v) && v >= 0 && v < 64;

function parseKeys(v: unknown): KeyBindings {
  if (!isObj(v)) return { ...DEFAULT_KEY_BINDINGS };
  const out = { ...DEFAULT_KEY_BINDINGS };
  // The player's own bindings first; reserved keys (rebindKey refuses them) are dropped
  const claimed = new Set<string>();
  const saved = new Set<string>();
  for (const { id } of KEY_ACTIONS) {
    const codes = v[id];
    if (!Array.isArray(codes)) continue;
    out[id] = codes.filter((c): c is string => isStr(c) && !RESERVED_CODES.has(c)).slice(0, 4);
    out[id].forEach((c) => claimed.add(c));
    saved.add(id);
  }
  // An action the save predates gets its default keys, minus any the player already uses for something else. The MFD's
  // dials are the exception (#561): before they were bindings the MFD read − = , . itself, whatever else those keys
  // did, so a save from then keeps them all, shared or not, and still read by the character typed (dialForCharacter)
  for (const { id } of KEY_ACTIONS) {
    if (saved.has(id)) continue;
    out[id] = isMfdDialKey(id) ? [ORIGINAL_MFD_DIALS[id].code] : DEFAULT_KEY_BINDINGS[id].filter((c) => !claimed.has(c));
  }
  return out;
}

function parsePadButtons(v: unknown): PadButtonBindings {
  // No saved map: a new player, on today's default
  if (!isObj(v)) return { ...DEFAULT_PAD_BUTTONS };
  // A saved map was made on Bumper shift or from it: an action it lacks takes that layout's button, not GT style's
  const base = BUMPER_SHIFT_BUTTONS;
  const out = { ...base };
  const claimed = new Set<number>();
  const saved = new Set<string>();
  for (const { id } of PAD_ACTIONS) {
    if (v[id] === null) out[id] = null;
    else if (index(v[id])) out[id] = v[id] as number;
    else continue;
    saved.add(id);
    if (out[id] !== null) claimed.add(out[id] as number);
  }
  // Same for the controller: a default button the player has given to another action stays unbound here
  for (const { id } of PAD_ACTIONS) {
    const d = base[id];
    if (!saved.has(id) && d !== null && claimed.has(d)) out[id] = null;
  }
  // GT style as it was before the headlights took L3 (22 Nov 2026): such a player gets GT style as it is now
  if (PAD_ACTIONS.every(({ id }) => out[id] === RETIRED_GT_STYLE_BUTTONS[id])) return { ...GT_STYLE_BUTTONS };
  // Formula style as it was before Overtake took LB (23 Nov 2026): such a player gets Formula style as it is now
  if (PAD_ACTIONS.every(({ id }) => out[id] === RETIRED_FORMULA_STYLE_BUTTONS[id])) return { ...PAD_LAYOUTS.f1.buttons };
  return out;
}

function parseAxis(v: unknown): AxisBinding | null {
  if (!isObj(v) || !isStr(v.padId) || !index(v.axis)) return null;
  return { padId: v.padId, axis: v.axis as number, center: num(v.center, -1, 1, 0), invert: bool(v.invert, false) };
}

function parsePedal(v: unknown): PedalBinding | null {
  if (!isObj(v) || !isStr(v.padId) || !index(v.axis) || !isNum(v.idle) || !isNum(v.full)) return null;
  return { padId: v.padId, axis: v.axis as number, idle: num(v.idle, -1, 1, 0), full: num(v.full, -1, 1, 1) };
}

/** A wheel or button box button: up to the browser's own cap (a rim's 70th button was dropped on load at 64, #11) */
const buttonIndex = (v: unknown) => isNum(v) && Number.isInteger(v) && v >= 0 && v < MAX_PAD_BUTTONS;

function parseButton(v: unknown): ButtonBinding | null {
  if (!isObj(v) || !isStr(v.padId)) return null;
  if (isObj(v.hat) && index(v.hat.axis) && typeof v.hat.dir === "string" && (HAT_DIRECTIONS as readonly string[]).includes(v.hat.dir)) {
    const split = v.hat.split === true ? { split: true } : {};
    return { padId: v.padId, button: -1, hat: { axis: v.hat.axis as number, dir: v.hat.dir as HatDirection, ...split } };
  }
  const a = v.axisPress;
  if (isObj(a) && index(a.axis) && isNum(a.value) && isNum(a.rest) && Math.abs(a.value) <= 1.05 && Math.abs(a.rest) <= 5) {
    return { padId: v.padId, button: -1, axisPress: { axis: a.axis as number, value: a.value as number, rest: a.rest as number } };
  }
  if (!buttonIndex(v.button)) return null;
  return { padId: v.padId, button: v.button as number };
}

function parseWheel(v: unknown): WheelSettings {
  const d = DEFAULT_WHEEL_SETTINGS;
  if (!isObj(v)) return structuredClone(d);
  const buttons = { ...d.buttons };
  if (isObj(v.buttons)) {
    for (const { id } of PAD_ACTIONS) buttons[id] = parseButton(v.buttons[id]);
  }
  return {
    type: oneOf(v.type, ["direct_drive", "belt_gear"] as const, d.type),
    rotationDeg: num(v.rotationDeg, 180, 2520, d.rotationDeg),
    steer: parseAxis(v.steer),
    throttle: parsePedal(v.throttle),
    brake: parsePedal(v.brake),
    clutch: parsePedal(v.clutch),
    handbrake: parsePedal(v.handbrake),
    brakeGamma: num(v.brakeGamma, 0.5, 3, d.brakeGamma),
    steerDeadzone: num(v.steerDeadzone, 0, 0.2, d.steerDeadzone),
    steerSmoothingS: num(v.steerSmoothingS, 0, 0.2, d.steerSmoothingS),
    ffbEnabled: bool(v.ffbEnabled, d.ffbEnabled),
    ffbGain: num(v.ffbGain, 0, 2, d.ffbGain),
    ffbMinForce: num(v.ffbMinForce, 0, 0.2, d.ffbMinForce),
    ffbCurve: num(v.ffbCurve, 0.5, 2, d.ffbCurve),
    ffbKerb: num(v.ffbKerb, 0, 1, d.ffbKerb),
    ffbAbs: num(v.ffbAbs, 0, 1, d.ffbAbs),
    ffbSlip: num(v.ffbSlip, 0, 1, d.ffbSlip),
    ffbShift: num(v.ffbShift, 0, 1, d.ffbShift),
    ffbInvert: bool(v.ffbInvert, d.ffbInvert),
    ffbDamping: num(v.ffbDamping, 0, 1, d.ffbDamping),
    ffbFilterS: num(v.ffbFilterS, 0, 0.05, d.ffbFilterS),
    ffbFriction: num(v.ffbFriction, 0, 1, d.ffbFriction),
    ffbInertia: num(v.ffbInertia, 0, 1, d.ffbInertia),
    ffbDownforceComp: num(v.ffbDownforceComp, 0, 1, d.ffbDownforceComp),
    ffbCollisionGuard: bool(v.ffbCollisionGuard, d.ffbCollisionGuard),
    revLeds: bool(v.revLeds, d.revLeds),
    ffbPerCar: parsePerCarFfb(v.ffbPerCar),
    steerLockPerCar: parsePerCarLock(v.steerLockPerCar),
    hidFfb: bool(v.hidFfb, d.hidFfb),
    telemetryOut: bool(v.telemetryOut, d.telemetryOut),
    // 20777 was the default once; it is the F1 games' port, so a saved 20777 moves to the new default
    telemetryPort: v.telemetryPort === 20777 ? d.telemetryPort : Math.round(num(v.telemetryPort, 1024, 65535, d.telemetryPort)),
    buttons,
  };
}

function parsePerCarLock(v: unknown): WheelSettings["steerLockPerCar"] {
  const out: WheelSettings["steerLockPerCar"] = {};
  if (!isObj(v)) return out;
  for (const [car, lock] of Object.entries(v).slice(0, 16)) {
    if (isNum(lock)) out[car.slice(0, 32)] = Math.round(num(lock, STEER_LOCK_MIN_DEG, 2520, STEER_LOCK_MIN_DEG));
  }
  return out;
}

function parsePerCarFfb(v: unknown): WheelSettings["ffbPerCar"] {
  const out: WheelSettings["ffbPerCar"] = {};
  if (!isObj(v)) return out;
  for (const [car, entry] of Object.entries(v).slice(0, 16)) {
    if (isObj(entry) && isNum(entry.gain) && isNum(entry.minForce)) {
      out[car.slice(0, 32)] = { gain: num(entry.gain, 0, 2, 1), minForce: num(entry.minForce, 0, 0.2, 0) };
    }
  }
  return out;
}

/** A saved pedal source, or undefined when it is not one */
function parsePedalSource(v: unknown): PadPedalSource | null | undefined {
  if (v === null) return null;
  if (!isObj(v)) return undefined;
  if (v.kind === "button" && index(v.button)) return { kind: "button", button: v.button as number };
  if (v.kind === "axis" && index(v.axis) && (v.sign === -1 || v.sign === 1)) return { kind: "axis", axis: v.axis as number, sign: v.sign };
  return undefined;
}

/**
 * Each pedal's saved source; a missing or broken one takes its default. A pedal with a source by default (the throttle,
 * the brake) cannot be saved off the controller: null there takes the default too. While a stick steers on the right
 * (#342) no pedal stays on it: one there moves to the left stick (`pedalsOffSteerStick`); while phone tilt steers (no
 * stick owns steering), or with the left steering, the sources load as saved
 */
function parsePedalSources(v: unknown, steerStick: PadSteerStick, opts?: { phoneTilt?: boolean }): PadPedalSources {
  let out = { ...DEFAULT_PAD_PEDAL_SOURCES };
  if (!isObj(v)) return out;
  for (const p of PAD_PEDALS) {
    const source = parsePedalSource(v[p]);
    if (source !== undefined && (source !== null || DEFAULT_PAD_PEDAL_SOURCES[p] === null)) out[p] = source;
  }
  const active = activePadSteerStick(steerStick, opts);
  if (active === "right") out = pedalsOffSteerStick(out, active);
  // A clutch on the throttle's or the brake's own source would open the clutch with every press of that pedal
  if (out.clutch && (samePedalSource(out.clutch, out.throttle) || samePedalSource(out.clutch, out.brake))) out.clutch = null;
  return out;
}

function parsePadTuning(v: unknown): PadTuning {
  const d = DEFAULT_PAD_TUNING;
  if (!isObj(v)) return structuredClone(d);
  const steerStick = oneOf(v.steerStick, PAD_STEER_STICKS, d.steerStick);
  const phoneTilt = bool(v.phoneTilt, d.phoneTilt);
  return {
    steeringRate: num(v.steeringRate, 0.1, 1.5, d.steeringRate),
    deadzone: num(v.deadzone, 0, 0.3, d.deadzone),
    outerDeadzone: num(v.outerDeadzone, 0, 0.3, d.outerDeadzone),
    linearity: num(v.linearity, 0.5, 3, d.linearity),
    throttleGamma: num(v.throttleGamma, 0.5, 3, d.throttleGamma),
    brakeGamma: num(v.brakeGamma, 0.5, 3, d.brakeGamma),
    // Saves from before pedal sources have none: the triggers, as they drove
    pedalSources: parsePedalSources(v.pedalSources, steerStick, { phoneTilt }),
    stickPedalDeadzone: num(v.stickPedalDeadzone, 0, 0.3, d.stickPedalDeadzone),
    triggerRumble: bool(v.triggerRumble, d.triggerRumble),
    triggerSlipAlwaysOn: bool(v.triggerSlipAlwaysOn, d.triggerSlipAlwaysOn),
    freeLook: bool(v.freeLook, d.freeLook),
    freeLookRange: num(v.freeLookRange, FREE_LOOK_RANGE_MIN, FREE_LOOK_RANGE_MAX, d.freeLookRange),
    freeLookInvertY: bool(v.freeLookInvertY, d.freeLookInvertY),
    phoneTilt,
    steerStick,
    ...sanitizeAssistTuning(v),
  };
}

function parseDualSense(v: unknown): DualSenseSettings {
  const d = DEFAULT_DUALSENSE_SETTINGS;
  if (!isObj(v)) return structuredClone(d);
  return {
    adaptiveTriggers: bool(v.adaptiveTriggers, d.adaptiveTriggers),
    triggerStrength: num(v.triggerStrength, 0, 1, d.triggerStrength),
    brakeThresholdWall: bool(v.brakeThresholdWall, d.brakeThresholdWall),
    rumbleStrength: num(v.rumbleStrength, 0, 1.5, d.rumbleStrength),
    hdHaptics: bool(v.hdHaptics, d.hdHaptics),
    hapticStrength: num(v.hapticStrength, 0, 1.5, d.hapticStrength),
    engineHaptics: num(v.engineHaptics, 0, 1, d.engineHaptics),
    lightbar: oneOf(v.lightbar, DUALSENSE_LIGHTBAR_MODES, d.lightbar),
    ledBrightness: num(v.ledBrightness, 0.2, 1, d.ledBrightness),
    revLeds: bool(v.revLeds, d.revLeds),
    gyroSteer: bool(v.gyroSteer, d.gyroSteer),
    gyroLockDeg: num(v.gyroLockDeg, GYRO_LOCK_MIN_DEG, GYRO_LOCK_MAX_DEG, d.gyroLockDeg),
    gyroSensitivity: num(v.gyroSensitivity, GYRO_SENSITIVITY_MIN, GYRO_SENSITIVITY_MAX, d.gyroSensitivity),
  };
}

function parseMousePedals(v: unknown): MousePedalSettings {
  const d = DEFAULT_MOUSE_PEDALS;
  if (!isObj(v)) return structuredClone(d);
  return {
    // A save from before the buttons (#291) had the pointer's height on or off
    mode: isMousePedalMode(v.mode) ? v.mode : v.enabled === true ? "height" : d.mode,
    buttonShift: bool(v.buttonShift, d.buttonShift),
    travel: num(v.travel, MOUSE_PEDAL_TRAVEL_MIN, MOUSE_PEDAL_TRAVEL_MAX, d.travel),
    deadzone: num(v.deadzone, 0, MOUSE_PEDAL_DEADZONE_MAX, d.deadzone),
    invert: bool(v.invert, d.invert),
  };
}

function parseKeyboardTuning(v: unknown): KeyboardTuning {
  const d = DEFAULT_KEYBOARD_TUNING;
  if (!isObj(v)) return structuredClone(d);
  return {
    throttleRiseS: num(v.throttleRiseS, 0, 1, d.throttleRiseS),
    brakeRiseS: num(v.brakeRiseS, 0, 1, d.brakeRiseS),
    steerRiseS: num(v.steerRiseS, 0.05, 1, d.steerRiseS),
    steerReturnS: num(v.steerReturnS, 0.05, 1, d.steerReturnS),
    steerSensitivity: num(v.steerSensitivity, KB_STEER_SENSITIVITY_MIN, KB_STEER_SENSITIVITY_MAX, d.steerSensitivity),
    halfThrottle: num(v.halfThrottle, 0.2, 0.9, d.halfThrottle),
    halfBrake: num(v.halfBrake, 0.2, 0.9, d.halfBrake),
    exitAssist: bool(v.exitAssist, d.exitAssist),
    brakeAssist: bool(v.brakeAssist, d.brakeAssist),
    pedalAssistStrength: num(v.pedalAssistStrength, 0, 1, d.pedalAssistStrength),
    ...sanitizeAssistTuning(v),
  };
}

function parseHud(v: unknown): HudSettings {
  // A save from before a screen-dependent setting takes this screen's default (compact notices on a phone)
  const d = defaultHudSettings();
  if (!isObj(v)) return structuredClone(d);
  return {
    // Older saves: "full" (the old default) moves to the new default, "engineer" to Telemetry; a layout this build
    // doesn't have (a newer build's, a removed one) to Broadcast
    preset: parseHudPreset(v.preset),
    scale: num(v.scale, 0.75, 1.5, d.scale),
    inputTrace: bool(v.inputTrace, d.inputTrace),
    replayHud: bool(v.replayHud, d.replayHud),
    deltaBar: bool(v.deltaBar, d.deltaBar),
    lapSummary: bool(v.lapSummary, d.lapSummary),
    virtualMirror: oneOf(v.virtualMirror, ["auto", "always", "off"] as const, d.virtualMirror),
    towerGaps: oneOf(v.towerGaps, ["interval", "leader"] as const, d.towerGaps),
    mapMode: oneOf(v.mapMode, ["full", "local"] as const, d.mapMode),
    radar: bool(v.radar, d.radar),
    splitGaps: bool(v.splitGaps, d.splitGaps),
    mfdAutoCollapse: bool(v.mfdAutoCollapse, d.mfdAutoCollapse),
    drsBeep: bool(v.drsBeep, d.drsBeep),
    drsCloseBeep: bool(v.drsCloseBeep, d.drsCloseBeep),
    shiftBeep: bool(v.shiftBeep, d.shiftBeep),
    parts: parseHudParts(v.parts),
    // Older saves: Neck FX switched off asked for a still camera
    headMovement: oneOf(v.headMovement, ["natural", "static"] as const, v.neckFx === false ? "static" : d.headMovement),
    wheelScreen: oneOf(v.wheelScreen, F1_WHEEL_SCREENS, d.wheelScreen),
    helmetCam: bool(v.helmetCam, d.helmetCam),
    helmetCamStrength: num(v.helmetCamStrength, HELMET_CAM_STRENGTH_MIN, HELMET_CAM_STRENGTH_MAX, d.helmetCamStrength),
    boardWidget: oneOf(v.boardWidget, BOARD_WIDGET_MODES, d.boardWidget),
    showPlayerNames: bool(v.showPlayerNames, d.showPlayerNames),
    engineeringTelemetry: bool(v.engineeringTelemetry, d.engineeringTelemetry),
    showFps: bool(v.showFps, d.showFps),
    preRaceShow: bool(v.preRaceShow, d.preRaceShow),
    fullPodium: bool(v.fullPodium, d.fullPodium),
    raceEventCards: bool(v.raceEventCards, d.raceEventCards),
    noticeSize: oneOf(v.noticeSize, NOTICE_SIZES, d.noticeSize),
    raceMessages: oneOf(v.raceMessages, RACE_MESSAGES_CHOICES, d.raceMessages),
    gtLike: parseGtLikeSettings(v.gtLike),
    gtSim: parseGtSimHud(v.gtSim),
    tinyPedal: parseTinyPedalHud(v.tinyPedal),
  };
}

function parseGraphics(v: unknown): GraphicsSettings {
  // A save without graphics (or without a valid preset) gets this device's default; a saved preset is kept
  const d = defaultGraphicsSettings();
  if (!isObj(v)) return d;
  return {
    quality: oneOf(v.quality, ["low", "medium", "high", "ultra"] as const, d.quality),
    renderScale: num(v.renderScale, 0.5, 1.5, d.renderScale),
    driverBody: bool(v.driverBody, d.driverBody),
    // Saves from before these take this device's defaults
    autoQuality: bool(v.autoQuality, d.autoQuality),
    autoQualityMinScale: parseAutoQualityMinScale(v.autoQualityMinScale, d.autoQualityMinScale),
    fpsCap: FPS_CAPS.includes(v.fpsCap as FpsCap) ? (v.fpsCap as FpsCap) : d.fpsCap,
    sharpLow: bool(v.sharpLow, d.sharpLow),
    sharpen: bool(v.sharpen, d.sharpen),
    upscale: oneOf(v.upscale, UPSCALE_MODES, d.upscale),
    roadDetailBlur: bool(v.roadDetailBlur, d.roadDetailBlur),
    displayTimePose: bool(v.displayTimePose, d.displayTimePose),
    lowLatencyCanvas: bool(v.lowLatencyCanvas, d.lowLatencyCanvas),
    maxVisibleCars: parseMaxVisibleCars(v.maxVisibleCars, d.maxVisibleCars),
    // Saves from before the switch follow the preset
    carMirrors: typeof v.carMirrors === "boolean" ? v.carMirrors : null,
  };
}

function parseCameraFeel(v: unknown): CameraFeelSettings {
  const d = DEFAULT_CAMERA_FEEL;
  if (!isObj(v)) return { ...d };
  return {
    speedFov: num(v.speedFov, 0, 1, d.speedFov),
    vignette: num(v.vignette, 0, 1, d.vignette),
    radialBlur: num(v.radialBlur, 0, 1, d.radialBlur),
    shake: num(v.shake, 0, 1, d.shake),
    outside: bool(v.outside, d.outside),
  };
}

function parseTouch(v: unknown): TouchSettings {
  const d = DEFAULT_TOUCH_SETTINGS;
  if (!isObj(v)) return structuredClone(d);
  return {
    mode: oneOf(v.mode, ["auto", "on", "off"] as const, d.mode),
    layout: oneOf(v.layout, TOUCH_LAYOUTS, d.layout),
    tiltSteer: bool(v.tiltSteer, d.tiltSteer),
    tiltRangeDeg: num(v.tiltRangeDeg, 10, 60, d.tiltRangeDeg),
    tiltLinearity: num(v.tiltLinearity, TILT_LINEARITY_MIN, TILT_LINEARITY_MAX, d.tiltLinearity),
    tiltDeadZoneDeg: num(v.tiltDeadZoneDeg, 0, TILT_DEAD_ZONE_MAX_DEG, d.tiltDeadZoneDeg),
    tiltInvert: bool(v.tiltInvert, d.tiltInvert),
    steerSensitivity: num(v.steerSensitivity, TOUCH_STEER_SENSITIVITY_MIN, TOUCH_STEER_SENSITIVITY_MAX, d.steerSensitivity),
    autoThrottle: bool(v.autoThrottle, d.autoThrottle),
    autoBrake: oneOf(v.autoBrake, TOUCH_AUTO_BRAKES, d.autoBrake),
    tiltZeroDeg: parseTiltZero(v.tiltZeroDeg),
    size: num(v.size, TOUCH_SIZE_MIN, TOUCH_SIZE_MAX, d.size),
    inset: num(v.inset, 0, 1, d.inset),
    lift: num(v.lift, 0, 1, d.lift),
    opacity: num(v.opacity, TOUCH_OPACITY_MIN, 1, d.opacity),
    parts: parseTouchParts(v.parts),
  };
}

function parseAudio(v: unknown): AudioSettings {
  const d = DEFAULT_AUDIO_SETTINGS;
  if (!isObj(v)) return { ...d, musicOff: [] };
  return {
    volume: num(v.volume, 0, 1, d.volume),
    kerbs: num(v.kerbs, 0, 1.5, d.kerbs),
    muted: bool(v.muted, d.muted),
    menuMusic: num(v.menuMusic, 0, 1, d.menuMusic),
    raceMusic: num(v.raceMusic, 0, 1, d.raceMusic),
    replayMusic: num(v.replayMusic, 0, 1, d.replayMusic),
    raceMusicOn: bool(v.raceMusicOn, d.raceMusicOn),
    musicOff: Array.isArray(v.musicOff) ? [...new Set(v.musicOff.filter((id) => isStr(id) && MUSIC_TRACK_IDS.has(id)))] : [],
    musicMuted: bool(v.musicMuted, d.musicMuted),
    spotter: bool(v.spotter, d.spotter),
    spotterVolume: num(v.spotterVolume, 0, 1, d.spotterVolume),
    spotterVoice: oneOf(v.spotterVoice, ["jim", "clare", "geoffrey"] as const, d.spotterVoice),
    spotterRadio: bool(v.spotterRadio, d.spotterRadio),
    uiSound: bool(v.uiSound, d.uiSound),
    uiSoundSet: oneOf(v.uiSoundSet, UI_SOUND_SET_CHOICES, d.uiSoundSet),
    uiSoundVolume: num(v.uiSoundVolume, 0, 1, d.uiSoundVolume),
  };
}

function parseProfile(v: unknown): DriverProfile {
  if (!isObj(v)) return { ...DEFAULT_DRIVER_PROFILE };
  return {
    name: sanitizeDriverName(isStr(v.name) ? v.name : ""),
    code: sanitizeDriverCode(isStr(v.code) ? v.code : ""),
    color: sanitizeColor(isStr(v.color) ? v.color : ""),
    generated: bool(v.generated, false),
    autoUpload: bool(v.autoUpload, true),
    anonymousUsage: bool(v.anonymousUsage, true),
  };
}

/** Unique, printable ids of sane length, at most `max` of them; anything else is dropped */
function parseIdList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const id of v) {
    if (out.length >= max) break;
    if (!isStr(id) || !id || id.length > LIBRARY_ID_MAX_LENGTH || !/^[\w.-]+$/.test(id) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

function parseLibrary(v: unknown): ContentLibrary {
  if (!isObj(v)) return structuredClone(DEFAULT_CONTENT_LIBRARY);
  const fav = isObj(v.favorites) ? v.favorites : {};
  const recent = isObj(v.recent) ? v.recent : {};
  return {
    favorites: { cars: parseIdList(fav.cars, LIBRARY_FAVORITES_MAX), circuits: parseIdList(fav.circuits, LIBRARY_FAVORITES_MAX) },
    recent: { cars: parseIdList(recent.cars, LIBRARY_RECENT_MAX), circuits: parseIdList(recent.circuits, LIBRARY_RECENT_MAX) },
  };
}

/**
 * Stars or unstars: `ids` are the entry's ids (a circuit venue passes every layout's). Starring adds the first one;
 * unstarring removes them all, so a venue starred through any of its layouts comes off in one press.
 */
export function toggleLibraryFavorite(lib: ContentLibrary, kind: LibraryKind, ids: readonly string[]): ContentLibrary {
  if (!ids.length) return lib;
  const list = lib.favorites[kind];
  const starred = ids.some((id) => list.includes(id));
  const next = starred ? list.filter((id) => !ids.includes(id)) : [...list, ids[0]].slice(-LIBRARY_FAVORITES_MAX);
  return { ...lib, favorites: { ...lib.favorites, [kind]: next } };
}

/** Moves an id to the front of the recents; returns the same object when it already is first (no re-render) */
export function pushLibraryRecent(lib: ContentLibrary, kind: LibraryKind, id: string): ContentLibrary {
  const list = lib.recent[kind];
  if (list[0] === id) return lib;
  const next = [id, ...list.filter((x) => x !== id)].slice(0, LIBRARY_RECENT_MAX);
  return { ...lib, recent: { ...lib.recent, [kind]: next } };
}

/** The default time of day before midday (DEFAULT_SESSION_CONDITIONS): saves from then hold it when it wasn't picked */
const LEGACY_DEFAULT_TIME_OF_DAY = "golden_hour";

/**
 * The saved conditions and whether their time of day was the player's pick. A time not picked follows the game's
 * default, so a save made under the old default (golden hour) starts at the new one (midday); a picked golden hour
 * stays. A save from before the flag: a time other than the default of that time was the player's pick.
 */
function savedConditions(raw: Record<string, unknown>, defaults: SessionConditions): { conditions: SessionConditions; timeOfDayChosen: boolean } {
  const conditions = sanitizeConditions(raw.conditions);
  const chosen = bool(raw.timeOfDayChosen, conditions.timeOfDay !== LEGACY_DEFAULT_TIME_OF_DAY);
  return { conditions: chosen ? conditions : { ...conditions, timeOfDay: defaults.timeOfDay }, timeOfDayChosen: chosen };
}

/** Validates a parsed save; unknown or invalid fields take their defaults */
export function parsePlayerSettings(raw: unknown): PlayerSettings {
  const d = DEFAULT_PLAYER_SETTINGS;
  // A copy: handing out the shared defaults would let any in-place edit corrupt them for the rest of the session
  if (!isObj(raw)) return structuredClone(defaultPlayerSettings());
  return {
    device: oneOf(raw.device, ["keyboard", "controller", "wheel"] as const, d.device),
    keys: parseKeys(raw.keys),
    padButtons: parsePadButtons(raw.padButtons),
    padSensitivity: oneOf(raw.padSensitivity, Object.keys(PAD_SENSITIVITY) as PadSensitivity[], d.padSensitivity),
    wheel: parseWheel(raw.wheel),
    assistPreset: oneOf(raw.assistPreset, ["pro", "semi_pro", "assisted"] as const, d.assistPreset),
    racingLine: bool(raw.racingLine, d.racingLine),
    racingLineStyle: parseRacingLineStyle(raw.racingLineStyle),
    pitGuide: bool(raw.pitGuide, d.pitGuide),
    gamepadAssist: bool(raw.gamepadAssist, d.gamepadAssist),
    autoGearbox: bool(raw.autoGearbox, d.autoGearbox),
    autoOvertake: bool(raw.autoOvertake, d.autoOvertake),
    autoClutch: bool(raw.autoClutch, d.autoClutch),
    mouseSteer: bool(raw.mouseSteer, d.mouseSteer),
    mouseSteerTravel: num(raw.mouseSteerTravel, MOUSE_STEER_TRAVEL_MIN, MOUSE_STEER_TRAVEL_MAX, d.mouseSteerTravel),
    mousePedals: parseMousePedals(raw.mousePedals),
    liveryId: isStr(raw.liveryId) ? raw.liveryId : null,
    customLivery: parseCustomLivery(raw.customLivery),
    camera: isDrivingCameraMode(raw.camera) ? raw.camera : null,
    cockpitFovDeg:
      typeof raw.cockpitFovDeg === "number" && Number.isFinite(raw.cockpitFovDeg)
        ? Math.round(clampFov(raw.cockpitFovDeg))
        : null,
    cameraNudges: parseCameraNudges(raw.cameraNudges),
    cameraFeel: parseCameraFeel(raw.cameraFeel),
    padTuning: isObj(raw.padTuning)
      ? parsePadTuning(raw.padTuning)
      : // Older saves only have the preset: start the tuning from it
        {
          ...parsePadTuning(undefined),
          steeringRate: PAD_SENSITIVITY[oneOf(raw.padSensitivity, Object.keys(PAD_SENSITIVITY) as PadSensitivity[], d.padSensitivity)].steeringRate,
          deadzone: PAD_SENSITIVITY[oneOf(raw.padSensitivity, Object.keys(PAD_SENSITIVITY) as PadSensitivity[], d.padSensitivity)].deadzone,
        },
    dualSense: parseDualSense(raw.dualSense),
    gamepadEvents: bool(raw.gamepadEvents, d.gamepadEvents),
    keyboardTuning: parseKeyboardTuning(raw.keyboardTuning),
    hud: parseHud(raw.hud),
    graphics: parseGraphics(raw.graphics),
    touch: parseTouch(raw.touch),
    profile: parseProfile(raw.profile),
    ghost: bool(raw.ghost, d.ghost),
    aiSkill: Math.round(num(raw.aiSkill, 0, 100, d.aiSkill)),
    race: parseRaceSetup(raw.race),
    realism: oneOf(raw.realism, SIM_REALISM_LEVELS, d.realism),
    // A save from before this setting has none: off, as practice always was
    practiceDamage: oneOf(raw.practiceDamage, DAMAGE_LEVELS, d.practiceDamage),
    ...savedConditions(raw, d.conditions),
    library: parseLibrary(raw.library),
    audio: parseAudio(raw.audio),
    ui: parseInterface(raw.ui),
    screens: parseScreenSettings(raw.screens),
    tunerPresets: sanitizeLiveTunerPresets(raw.tunerPresets),
  };
}

/** Where the kit kept the interface sound before Settings > Audio had its rows (development builds only) */
const OLD_UI_SOUND_KEY = "bugesera.uiSound.v1";

/**
 * Carries the kit's old interface sound into a save that has none of its own (in place, before it is parsed): true when
 * it did. A save that has one keeps it, so the sound never comes on for a player who turned it off
 */
function carryOldUiSound(json: unknown, old: string | null): boolean {
  if (old === null || !isObj(json) || !isObj(json.audio) || json.audio.uiSound !== undefined) return false;
  let o: unknown;
  try {
    o = JSON.parse(old);
  } catch {
    return false;
  }
  if (!isObj(o)) return false;
  json.audio.uiSound = bool(o.enabled, false);
  json.audio.uiSoundSet = oneOf(o.set, UI_SOUND_SET_CHOICES, DEFAULT_AUDIO_SETTINGS.uiSoundSet);
  json.audio.uiSoundVolume = num(o.volume, 0, 1, DEFAULT_AUDIO_SETTINGS.uiSoundVolume);
  return true;
}

export function loadPlayerSettings(): PlayerSettings {
  let settings = defaultPlayerSettings();
  let rawProfile: unknown = undefined;
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const oldUiSound = localStorage.getItem(OLD_UI_SOUND_KEY);
    const polarityV2 = localStorage.getItem(FFB_POLARITY_V2_KEY) === "1";
    const spotterOffV2 = localStorage.getItem(SPOTTER_DEFAULT_OFF_V2_KEY) === "1";
    const autoQualityV2 = localStorage.getItem(AUTO_QUALITY_ON_V2_KEY) === "1";
    const beltMinV1 = localStorage.getItem(FFB_BELT_MIN_FORCE_V1_KEY) === "1";
    const headLockedV1 = localStorage.getItem(HEAD_LOCKED_V1_KEY) === "1";
    const tyresShownV1 = localStorage.getItem(PHONE_TYRES_SHOWN_V1_KEY) === "1";
    if (raw) {
      const json: unknown = JSON.parse(raw);
      rawProfile = isObj(json) ? json.profile : undefined;
      const carried = carryOldUiSound(json, oldUiSound);
      settings = parsePlayerSettings(json);
      let migrated = carried;
      if (!polarityV2 && settings.wheel.ffbInvert) {
        settings = { ...settings, wheel: { ...settings.wheel, ffbInvert: false } };
        if (isObj(json) && isObj(json.wheel)) {
          json.wheel.ffbInvert = false;
          migrated = true;
        }
      }
      if (!spotterOffV2 && settings.audio.spotter) {
        settings = { ...settings, audio: { ...settings.audio, spotter: false } };
        if (isObj(json) && isObj(json.audio)) {
          json.audio.spotter = false;
          migrated = true;
        }
      }
      if (!autoQualityV2 && !settings.graphics.autoQuality && !mobileClassGpu()) {
        settings = { ...settings, graphics: { ...settings.graphics, autoQuality: true } };
        if (isObj(json) && isObj(json.graphics)) {
          json.graphics.autoQuality = true;
          migrated = true;
        }
      }
      const beltMin = WHEEL_TYPE_MIN_FORCE.belt_gear;
      if (!beltMinV1 && settings.wheel.type === "belt_gear" && settings.wheel.ffbMinForce === 0) {
        settings = { ...settings, wheel: { ...settings.wheel, ffbMinForce: beltMin } };
        if (isObj(json) && isObj(json.wheel)) {
          json.wheel.ffbMinForce = beltMin;
          migrated = true;
        }
      }
      if (!headLockedV1 && settings.hud.headMovement === "natural" && !settings.hud.helmetCam) {
        settings = { ...settings, hud: { ...settings.hud, headMovement: "static" } };
        if (isObj(json) && isObj(json.hud)) {
          json.hud.headMovement = "static";
          migrated = true;
        }
      }
      if (!tyresShownV1 && isObj(json) && isObj(json.hud) && keepHiddenPhoneTyres(json.hud.parts)) {
        settings = { ...settings, hud: { ...settings.hud, parts: parseHudParts(json.hud.parts) } };
        migrated = true;
      }
      // The reset is stored before the flag that says it was done (just the migrated field(s), the rest of the save as
      // it was): a load that no save follows must not stamp the flag over a save that still says true
      if (migrated) {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(json));
      }
      // The kit's old key goes only once its value is stored above (a failed write skips this); otherwise it stays, unread
      if (carried) localStorage.removeItem(OLD_UI_SOUND_KEY);
    }
    // Only after the migrated settings are stored (a failed write above skips it); nothing to migrate otherwise
    if (!polarityV2) localStorage.setItem(FFB_POLARITY_V2_KEY, "1");
    if (!spotterOffV2) localStorage.setItem(SPOTTER_DEFAULT_OFF_V2_KEY, "1");
    if (!autoQualityV2) localStorage.setItem(AUTO_QUALITY_ON_V2_KEY, "1");
    if (!beltMinV1) localStorage.setItem(FFB_BELT_MIN_FORCE_V1_KEY, "1");
    if (!headLockedV1) localStorage.setItem(HEAD_LOCKED_V1_KEY, "1");
    if (!tyresShownV1) localStorage.setItem(PHONE_TYRES_SHOWN_V1_KEY, "1");
  } catch {
    // Storage unavailable or corrupt JSON: defaults
  }
  // First run, or a save from before generated names that still has the shared default: a name of its own.
  // A save that records `generated` keeps whatever it has, even a player who chose "Driver".
  const untouched = !isObj(rawProfile) || (rawProfile.generated === undefined && settings.profile.name === DEFAULT_DRIVER_PROFILE.name);
  if (untouched) {
    const fresh = randomDriverProfile();
    const p = settings.profile;
    settings = {
      ...settings,
      profile: {
        ...fresh,
        code: p.code === DEFAULT_DRIVER_PROFILE.code ? fresh.code : p.code,
        color: p.color,
        autoUpload: p.autoUpload,
        anonymousUsage: p.anonymousUsage,
      },
    };
  }
  return settings;
}

const settingsListeners = new Set<(settings: PlayerSettings) => void>();

/** Runs `fn` whenever this tab saves player settings; returns an unsubscribe function */
export function subscribePlayerSettings(fn: (settings: PlayerSettings) => void): () => void {
  settingsListeners.add(fn);
  return () => {
    settingsListeners.delete(fn);
  };
}

export function savePlayerSettings(settings: PlayerSettings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    localStorage.setItem(FFB_POLARITY_V2_KEY, "1");
    localStorage.setItem(SPOTTER_DEFAULT_OFF_V2_KEY, "1");
    localStorage.setItem(AUTO_QUALITY_ON_V2_KEY, "1");
    localStorage.setItem(FFB_BELT_MIN_FORCE_V1_KEY, "1");
    localStorage.setItem(HEAD_LOCKED_V1_KEY, "1");
    localStorage.setItem(PHONE_TYRES_SHOWN_V1_KEY, "1");
  } catch {
    // Storage unavailable: the settings last for this session only
  }
  for (const fn of settingsListeners) fn(settings);
}

export function loadOnboarded(): boolean {
  try {
    return localStorage.getItem(ONBOARDED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveOnboarded() {
  try {
    localStorage.setItem(ONBOARDED_STORAGE_KEY, "1");
  } catch {
    // Storage unavailable: the setup shows again next visit
  }
}

const RUMBLE_STORAGE_KEY = "bugesera.rumble";

/** Gamepad rumble is on unless it was switched off last time */
export function loadRumble(): boolean {
  try {
    return localStorage.getItem(RUMBLE_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveRumble(enabled: boolean) {
  try {
    localStorage.setItem(RUMBLE_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Storage unavailable: the choice lasts for this session only
  }
}
