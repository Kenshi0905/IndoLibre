/**
 * Rebindable controls: keyboard codes and controller / wheel buttons per action.
 * The defaults reproduce the original hard-coded layout exactly.
 */

import { text as t } from "@/lib/text";
import { perLanguage } from "@/lib/per-language";
import type { StartClutchControl } from "@/types/f1";
import { printedKey } from "./key-layout";

export type KeyAction =
  | "throttle"
  | "brake"
  | "steerLeft"
  | "steerRight"
  | "boostHold"
  | "boostLatch"
  | "overtake"
  | "aero"
  | "shiftUp"
  | "shiftDown"
  | "neutral"
  | "camera"
  | "freeCamera"
  | "tvCamera"
  | "racingLine"
  | "mute"
  | "nextTrack"
  | "autopilot"
  | "mouseSteer"
  | "restart"
  | "flyingLap"
  | "throttleHalf"
  | "brakeHalf"
  | "clutch"
  | "handbrake"
  | "replay"
  | "mfdPage"
  | "mfd"
  | "mfdUp"
  | "mfdDown"
  | "mfdPrev"
  | "mfdNext"
  | "hud"
  | "board"
  | "gtSimList"
  | "headlights"
  | "headlightFlash"
  | "pitLimiter"
  | "towToPit"
  | "tearOff"
  | "extraA"
  | "extraB"
  | "driveMode"
  | "mpsPresetCycle"
  | "mpsPreset1"
  | "mpsPreset2"
  | "mpsPreset3"
  | "mpsPreset4";

/** Actions a controller or wheel button can trigger */
export type PadAction =
  | "boost"
  | "overtake"
  | "aero"
  | "shiftUp"
  | "shiftDown"
  | "neutral"
  | "handbrake"
  | "camera"
  | "freeCamera"
  | "tvCamera"
  | "racingLine"
  | "restart"
  | "flyingLap"
  | "pause"
  | "mfd"
  | "mfdPage"
  | "mfdUp"
  | "mfdDown"
  | "mfdPrev"
  | "mfdNext"
  | "hud"
  | "board"
  | "headlights"
  | "headlightFlash"
  | "pitLimiter"
  | "towToPit"
  | "tearOff"
  | "extraA"
  | "extraB"
  | "driveMode"
  | "mpsPresetCycle"
  | "mpsPreset1"
  | "mpsPreset2"
  | "mpsPreset3"
  | "mpsPreset4";

export type KeyBindings = Record<KeyAction, string[]>;

/** Each action shows a primary and an alternative key (more when the defaults have them) */
export const KEY_SLOTS = 2;

export const KEY_ACTIONS: readonly { id: KeyAction; label: string }[] = [
  { id: "throttle", get label() { return t("game.keyActions.throttle"); } },
  { id: "brake", get label() { return t("game.keyActions.brake"); } },
  { id: "steerLeft", get label() { return t("game.keyActions.steerLeft"); } },
  { id: "steerRight", get label() { return t("game.keyActions.steerRight"); } },
  { id: "boostHold", get label() { return t("game.keyActions.boostHold"); } },
  { id: "boostLatch", get label() { return t("game.keyActions.boostLatch"); } },
  { id: "overtake", get label() { return t("game.keyActions.overtake"); } },
  { id: "aero", get label() { return t("game.keyActions.aero"); } },
  { id: "shiftUp", get label() { return t("game.keyActions.shiftUp"); } },
  { id: "shiftDown", get label() { return t("game.keyActions.shiftDown"); } },
  { id: "neutral", get label() { return t("game.keyActions.neutral"); } },
  { id: "camera", get label() { return t("game.keyActions.camera"); } },
  { id: "freeCamera", get label() { return t("game.keyActions.freeCamera"); } },
  { id: "tvCamera", get label() { return t("game.keyActions.tvCamera"); } },
  { id: "racingLine", get label() { return t("game.keyActions.racingLine"); } },
  { id: "mute", get label() { return t("game.keyActions.mute"); } },
  { id: "nextTrack", get label() { return t("game.keyActions.nextTrack"); } },
  { id: "autopilot", get label() { return t("game.keyActions.autopilot"); } },
  { id: "mouseSteer", get label() { return t("game.keyActions.mouseSteer"); } },
  { id: "restart", get label() { return t("game.keyActions.restart"); } },
  { id: "flyingLap", get label() { return t("game.keyActions.flyingLap"); } },
  { id: "throttleHalf", get label() { return t("game.keyActions.throttleHalf"); } },
  { id: "brakeHalf", get label() { return t("game.keyActions.brakeHalf"); } },
  { id: "clutch", get label() { return t("game.keyActions.clutch"); } },
  // Held: the rear wheels' handbrake, on the cars that have one; on any other car it does nothing
  { id: "handbrake", get label() { return t("game.keyActions.handbrake"); } },
  { id: "replay", get label() { return t("game.keyActions.replay"); } },
  { id: "mfdPage", get label() { return t("game.keyActions.mfdPage"); } },
  { id: "mfd", get label() { return t("game.keyActions.mfd"); } },
  // The MFD's dials, as the pad's D-pad works them: up / down pick a row, left / right change it (#561)
  { id: "mfdUp", get label() { return t("game.keyActions.mfdUp"); } },
  { id: "mfdDown", get label() { return t("game.keyActions.mfdDown"); } },
  { id: "mfdPrev", get label() { return t("game.keyActions.mfdPrev"); } },
  { id: "mfdNext", get label() { return t("game.keyActions.mfdNext"); } },
  { id: "hud", get label() { return t("game.keyActions.hud"); } },
  { id: "board", get label() { return t("game.keyActions.board"); } },
  // The ACC-Like HUD layout's list: keyboard only, as every pad button has a job already
  { id: "gtSimList", get label() { return t("game.keyActions.gtSimList"); } },
  { id: "headlights", get label() { return t("game.keyActions.headlights"); } },
  { id: "headlightFlash", get label() { return t("game.keyActions.headlightFlash"); } },
  { id: "pitLimiter", get label() { return t("game.keyActions.pitLimiter"); } },
  // Held for a second, and only once the car cannot move (car-recovery.ts): never a tap by accident
  { id: "towToPit", get label() { return t("game.keyActions.towToPit"); } },
  { id: "tearOff", get label() { return t("game.keyActions.tearOff"); } },
  // The car's own extras (extra-switches.ts): the LC-GT3's doors and bonnet, another car's lamps
  { id: "extraA", get label() { return t("game.keyActions.extraA"); } },
  { id: "extraB", get label() { return t("game.keyActions.extraB"); } },
  { id: "driveMode", get label() { return t("game.keyActions.driveMode"); } },
  { id: "mpsPresetCycle", get label() { return t("game.keyActions.mpsPresetCycle"); } },
  { id: "mpsPreset1", get label() { return t("game.keyActions.mpsPreset1"); } },
  { id: "mpsPreset2", get label() { return t("game.keyActions.mpsPreset2"); } },
  { id: "mpsPreset3", get label() { return t("game.keyActions.mpsPreset3"); } },
  { id: "mpsPreset4", get label() { return t("game.keyActions.mpsPreset4"); } },
];

export const PAD_ACTIONS: readonly { id: PadAction; label: string }[] = [
  { id: "shiftUp", get label() { return t("game.padActions.shiftUp"); } },
  { id: "shiftDown", get label() { return t("game.padActions.shiftDown"); } },
  { id: "neutral", get label() { return t("game.padActions.neutral"); } },
  // Held: the rear wheels' handbrake, on the cars that have one
  { id: "handbrake", get label() { return t("game.padActions.handbrake"); } },
  { id: "boost", get label() { return t("game.padActions.boost"); } },
  { id: "overtake", get label() { return t("game.padActions.overtake"); } },
  { id: "aero", get label() { return t("game.padActions.aero"); } },
  { id: "camera", get label() { return t("game.padActions.camera"); } },
  { id: "freeCamera", get label() { return t("game.padActions.freeCamera"); } },
  { id: "tvCamera", get label() { return t("game.padActions.tvCamera"); } },
  { id: "racingLine", get label() { return t("game.padActions.racingLine"); } },
  { id: "restart", get label() { return t("game.padActions.restart"); } },
  { id: "flyingLap", get label() { return t("game.padActions.flyingLap"); } },
  { id: "pause", get label() { return t("game.padActions.pause"); } },
  { id: "mfd", get label() { return t("game.padActions.mfd"); } },
  { id: "mfdPage", get label() { return t("game.padActions.mfdPage"); } },
  { id: "mfdUp", get label() { return t("game.padActions.mfdUp"); } },
  { id: "mfdDown", get label() { return t("game.padActions.mfdDown"); } },
  { id: "mfdPrev", get label() { return t("game.padActions.mfdPrev"); } },
  { id: "mfdNext", get label() { return t("game.padActions.mfdNext"); } },
  { id: "hud", get label() { return t("game.padActions.hud"); } },
  { id: "board", get label() { return t("game.padActions.board"); } },
  // One button for both, as GT7's L3 carries the switch and the flash: a tap flashes, a hold switches them on or off
  // (headlight-button.ts)
  { id: "headlights", get label() { return t("game.padActions.headlights"); } },
  { id: "headlightFlash", get label() { return t("game.padActions.headlightFlash"); } },
  { id: "pitLimiter", get label() { return t("game.padActions.pitLimiter"); } },
  { id: "towToPit", get label() { return t("game.padActions.towToPit"); } },
  { id: "tearOff", get label() { return t("game.padActions.tearOff"); } },
  { id: "extraA", get label() { return t("game.padActions.extraA"); } },
  { id: "extraB", get label() { return t("game.padActions.extraB"); } },
  // A hybrid's or an electric car's modes (its own, as its maker named them), in turn
  { id: "driveMode", get label() { return t("game.padActions.driveMode"); } },
  { id: "mpsPresetCycle", get label() { return t("game.padActions.mpsPresetCycle"); } },
  { id: "mpsPreset1", get label() { return t("game.padActions.mpsPreset1"); } },
  { id: "mpsPreset2", get label() { return t("game.padActions.mpsPreset2"); } },
  { id: "mpsPreset3", get label() { return t("game.padActions.mpsPreset3"); } },
  { id: "mpsPreset4", get label() { return t("game.padActions.mpsPreset4"); } },
];

/**
 * A new player's keys, and what Reset returns to: the WASD layout (KEY_LAYOUTS), driving on W A S D with the MFD under
 * the right hand on the arrows. Saves from before the layouts (#561) drove on both and had the MFD on − = , .: they keep
 * those keys as they were (parseKeys), shown as Custom until the player picks a layout.
 */
export const DEFAULT_KEY_BINDINGS: KeyBindings = {
  throttle: ["KeyW"],
  brake: ["KeyS"],
  steerLeft: ["KeyA"],
  steerRight: ["KeyD"],
  boostHold: ["Space", "ShiftLeft", "ShiftRight"],
  boostLatch: ["KeyB"],
  // The one free key by the left hand (EA's M is the mute here)
  overtake: ["KeyZ"],
  aero: ["KeyX"],
  shiftUp: ["KeyE"],
  shiftDown: ["KeyQ"],
  neutral: ["KeyN"],
  camera: ["KeyC"],
  freeCamera: ["F7"],
  tvCamera: ["F8"],
  racingLine: ["KeyR"],
  mute: ["KeyM"],
  // N is Neutral: K, free in the car and in the menus
  nextTrack: ["KeyK"],
  autopilot: ["KeyP"],
  mouseSteer: ["KeyV"],
  restart: ["Backspace"],
  // Outside a race: the lap starts over at speed (in a race it does nothing)
  flyingLap: ["KeyL"],
  throttleHalf: ["KeyF"],
  // Beside Half throttle
  brakeHalf: ["KeyG"],
  // No key: the clutch is the car's own until a player wants it
  clutch: [],
  // Space is the boost, and every letter has a job: Tab, under the left hand beside the WASD keys, free while driving
  handbrake: ["Tab"],
  replay: ["KeyT"],
  // Enter beside the arrows (I as before; Insert is not on every keyboard)
  mfdPage: ["Enter", "KeyI"],
  mfd: ["KeyO"],
  // The MFD's dials on the arrows: up / down pick a row, left / right change it (#561)
  mfdUp: ["ArrowUp"],
  mfdDown: ["ArrowDown"],
  mfdPrev: ["ArrowLeft"],
  mfdNext: ["ArrowRight"],
  hud: ["KeyH"],
  // Beside the HUD's own key, away from L (which restarts the lap)
  board: ["KeyJ"],
  // The ACC-Like layout's list, relative or standings: every letter has a job, so the key beside the drive mode's
  gtSimList: ["Quote"],
  headlights: ["KeyU"],
  // Beside the headlights' own key (on QWERTZ the key printed Z, still beside U)
  headlightFlash: ["KeyY"],
  // iRacing's pit limiter key is A; here A steers, so the key beside the brackets
  pitLimiter: ["Backslash"],
  // A tow to the pits for a car that cannot move, held for a second: T is the replay and every letter has a job, so
  // Home, off the letter block where no driving hand rests
  towToPit: ["Home"],
  // A visor tear-off (open cars, from the driver's eye): the dot, free while driving
  tearOff: ["Period"],
  // The car's extra switches (a door, the bonnet, lamps): every letter has a job, so the number row's first two
  extraA: ["Digit1"],
  extraB: ["Digit2"],
  // A hybrid's or an electric car's next mode: every letter has a job, so the key beside L
  driveMode: ["Semicolon"],
  // Unbound by default: ready for custom hotkeys, button boxes or rotary MPS switches
  mpsPresetCycle: [],
  mpsPreset1: [],
  mpsPreset2: [],
  mpsPreset3: [],
  mpsPreset4: [],
};

/** Keys that cannot be bound: Esc opens the menu, "/" starts the /boost command */
export const RESERVED_CODES: ReadonlySet<string> = new Set(["Escape", "Slash"]);

/** The MFD's four dials on the keyboard, named as the pad's D-pad actions (HUD_TOGGLE_EVENT has an event for each) */
export const MFD_DIAL_KEYS = ["mfdUp", "mfdDown", "mfdPrev", "mfdNext"] as const satisfies readonly KeyAction[];
export type MfdDialKey = (typeof MFD_DIAL_KEYS)[number];
const MFD_DIAL_KEY_SET: ReadonlySet<KeyAction> = new Set(MFD_DIAL_KEYS);
export const isMfdDialKey = (action: KeyAction): action is MfdDialKey => MFD_DIAL_KEY_SET.has(action);

/**
 * Each dial's original key, and the characters the MFD read for it before its dials were bindings (#561): it matched
 * the character typed (KeyboardEvent.key), shifted or not, on whatever key the player's layout prints it, alongside
 * whatever else that key did ("." also tears the visor off). While a dial keeps its original key, that key is read
 * the same way still (dialForCharacter, in the MFD), so nobody's dials move on an AZERTY or a QWERTZ keyboard; any
 * other key a dial has is read by its position, as every other binding is, through the drive's key handler.
 */
export const ORIGINAL_MFD_DIALS: Record<MfdDialKey, { code: string; chars: readonly string[] }> = {
  mfdUp: { code: "Equal", chars: ["=", "+"] },
  mfdDown: { code: "Minus", chars: ["-", "_"] },
  mfdPrev: { code: "Comma", chars: [",", "<"] },
  mfdNext: { code: "Period", chars: [".", ">"] },
};

/** Whether a dial reads this key by its position: a key the dial has that is not its original one */
const dialByCode = (keys: KeyBindings, dial: MfdDialKey, code: string) =>
  code !== ORIGINAL_MFD_DIALS[dial].code && (keys[dial] ?? []).includes(code);

/**
 * The dial a typed character works: one whose original key it is, while that dial still has its original key. Null
 * when the key pressed works a dial by its position already (the drive's key handler takes that one), so no press
 * ever steps two dials or one twice.
 */
export function dialForCharacter(keys: KeyBindings, key: string, code: string): MfdDialKey | null {
  if (MFD_DIAL_KEYS.some((dial) => dialByCode(keys, dial, code))) return null;
  return MFD_DIAL_KEYS.find((dial) => ORIGINAL_MFD_DIALS[dial].chars.includes(key) && (keys[dial] ?? []).includes(ORIGINAL_MFD_DIALS[dial].code)) ?? null;
}

/** The character a dial's original key is shown as (it is read as that character, wherever the layout prints it) */
export const originalDialLabel = (action: KeyAction, code: string): string | undefined =>
  isMfdDialKey(action) && ORIGINAL_MFD_DIALS[action].code === code ? ORIGINAL_MFD_DIALS[action].chars[0] : undefined;

/**
 * The two keyboard layouts (#561), one per hand position, offered in Controls > Keyboard and in first-run setup.
 * `wasd` (the default) drives on W A S D with the MFD under the right hand on the arrows; `arrows` drives on the arrows
 * with the MFD under the left hand on W A S D. Everything else is in the same place in both, so moving between them
 * changes only what the hands' places ask for:
 *
 * - The MFD's pages: Enter (and I) beside the arrows, R beside W A S D; never a Shift, as five quick taps of one bring
 *   up Windows' Sticky Keys. Its open / close: O, or 3 above W A S D. Never Ctrl (with W under a hand, Ctrl + W closes
 *   the tab), never Alt (Alt + a key moves the cockpit view), never a key the game keeps (Esc, /, [ ], − =, Page Up /
 *   Down).
 * - Arrows: the racing line leaves R for I (free once the MFD's pages leave it).
 * - Gears (Q / E), half throttle and half brake (F / G), DRS (X), overtake (Z), the handbrake (Tab) and the boost
 *   (Space, either Shift) stay under the left hand: on W A S D it drives with them under the same fingers, on the
 *   arrows it has nothing else to do but them and the MFD.
 */
export type KeyLayout = "wasd" | "arrows";

export const KEY_LAYOUTS: Record<KeyLayout, KeyBindings> = {
  wasd: DEFAULT_KEY_BINDINGS,
  arrows: {
    ...DEFAULT_KEY_BINDINGS,
    throttle: ["ArrowUp"],
    brake: ["ArrowDown"],
    steerLeft: ["ArrowLeft"],
    steerRight: ["ArrowRight"],
    racingLine: ["KeyI"],
    mfdPage: ["KeyR"],
    mfd: ["Digit3"],
    mfdUp: ["KeyW"],
    mfdDown: ["KeyS"],
    mfdPrev: ["KeyA"],
    mfdNext: ["KeyD"],
  },
};
export const KEY_LAYOUT_IDS = Object.keys(KEY_LAYOUTS) as KeyLayout[];

/** A layout's keys, as a copy the player's own rebinding can change */
export const keyLayoutBindings = (layout: KeyLayout): KeyBindings => structuredClone(KEY_LAYOUTS[layout]);

/** The ready-made layout these keys are, or null once the player has bound a key of their own */
export function matchKeyLayout(keys: KeyBindings): KeyLayout | null {
  return (
    KEY_LAYOUT_IDS.find((id) => KEY_ACTIONS.every(({ id: action }) => (keys[action] ?? []).join() === KEY_LAYOUTS[id][action].join())) ?? null
  );
}

/** Standard-mapping controller buttons (Xbox layout names) */
export type PadButtonBindings = Record<PadAction, number | null>;

/**
 * Gears on the bumpers, the layout every controller had before GT style became the default (17 Nov 2026). A saved
 * button map dates from then at the latest, so an action missing from one falls back to this, not to the new default.
 */
export const BUMPER_SHIFT_BUTTONS: PadButtonBindings = {
  boost: 0, // A
  overtake: null,
  aero: 2, // X
  camera: 3, // Y
  shiftDown: 4, // LB
  shiftUp: 5, // RB
  // Gear up and gear down pressed together are neutral too, on every layout
  neutral: null,
  // Every button has a job already: a player can give the handbrake one
  handbrake: null,
  racingLine: null,
  restart: 8, // View
  flyingLap: null,
  pause: 9, // Menu
  mfd: 10, // LS click (L3)
  mfdPage: 1, // B
  mfdUp: 12, // D-pad ↑
  mfdDown: 13, // D-pad ↓
  mfdPrev: 14, // D-pad ←
  mfdNext: 15, // D-pad →
  hud: 11, // RS click (R3)
  // Every button has a job already: a player can give it one
  board: null,
  headlights: null,
  headlightFlash: null,
  pitLimiter: null,
  // No button is free on any layout: unbound, the Restart button held for a second tows the car while the recovery
  // prompt offers it (drive-session.ts), and a player can give the tow a button of its own
  towToPit: null,
  tearOff: null,
  extraA: null,
  extraB: null,
  driveMode: null,
  mpsPresetCycle: null,
  mpsPreset1: null,
  mpsPreset2: null,
  mpsPreset3: null,
  mpsPreset4: null,
  freeCamera: null,
  tvCamera: null,
};

/**
 * Gran Turismo 7: ✕ up, □ down, R1 change view, R3 nitro / overtake, L3 headlights (the switch and the flash on the
 * one button), Options pause. The right thumb is free in a drive. L3 was the MFD's own button: the MFD has none now,
 * since a D-pad press opens it and it folds itself away again
 */
export const GT_STYLE_BUTTONS: PadButtonBindings = {
  shiftUp: 0, // A (✕)
  shiftDown: 2, // X (□)
  // Gear up and gear down pressed together are neutral too, on every layout
  neutral: null,
  handbrake: null,
  boost: 11, // RS (R3)
  // Every button has a job: bind one, or let the assist use it (GT7 has one nitro / overtake button)
  overtake: null,
  camera: 5, // RB (R1)
  pause: 9, // Menu (Options)
  restart: 8, // View (Create)
  flyingLap: null,
  aero: 3, // Y (△)
  headlights: 10, // LS (L3)
  mfd: null,
  mfdPage: 1, // B (○)
  mfdUp: 12, // D-pad ↑
  mfdDown: 13, // D-pad ↓
  mfdPrev: 14, // D-pad ←
  mfdNext: 15, // D-pad →
  hud: 4, // LB (L1)
  racingLine: null,
  board: null,
  headlightFlash: null,
  pitLimiter: null,
  towToPit: null,
  tearOff: null,
  extraA: null,
  extraB: null,
  driveMode: null,
  mpsPresetCycle: null,
  mpsPreset1: null,
  mpsPreset2: null,
  mpsPreset3: null,
  mpsPreset4: null,
  freeCamera: null,
  tvCamera: null,
};

/**
 * GT style as it was until 22 Nov 2026 (L3 the MFD, no headlights). A saved map that is exactly this is a player who
 * picked GT style (or kept the default) then, and moves on to GT style as it is now (parsePlayerSettings)
 */
export const RETIRED_GT_STYLE_BUTTONS: PadButtonBindings = {
  ...GT_STYLE_BUTTONS,
  headlights: null,
  mfd: 10,
};

/** A new player's buttons: GT style, gears under the right thumb, which also holds Gear up as the clutch at a manual start */
export const DEFAULT_PAD_BUTTONS: PadButtonBindings = GT_STYLE_BUTTONS;

/**
 * Fallback layout for an uncalibrated steering wheel: shifts on bumpers (4/5) and leaves all MFD / TC controls
 * unbound so non-standard wheel paddles (e.g. Moza R3 buttons 12–13) never adjust Traction Control or other dials.
 */
export const WHEEL_FALLBACK_BUTTONS: PadButtonBindings = {
  ...BUMPER_SHIFT_BUTTONS,
  mfd: null,
  mfdPage: null,
  mfdUp: null,
  mfdDown: null,
  mfdPrev: null,
  mfdNext: null,
};

/** Fixed standard-mapping buttons: the triggers, the stick clicks */
export const PAD_THROTTLE_BUTTON = 7; // RT
export const PAD_BRAKE_BUTTON = 6; // LT
export const PAD_LEFT_STICK_BUTTON = 10; // LS (L3)
export const PAD_RIGHT_STICK_BUTTON = 11; // RS (R3)

/**
 * The pedals a controller drives. Each one reads from its own source ({@link PadPedalSources}), so another pedal
 * joins by adding its id here, a source in the saved map and a label. The clutch is 0..1 with 1 pressed (open), and
 * has no source until the player gives it one.
 */
export type PadPedal = "throttle" | "brake" | "clutch";
export const PAD_PEDALS = ["throttle", "brake", "clutch"] as const satisfies readonly PadPedal[];
export const PAD_PEDAL_LABELS: Record<PadPedal, string> = {
  get throttle() { return t("game.pedals.throttle"); },
  get brake() { return t("game.pedals.brake"); },
  get clutch() { return t("game.pedals.clutch"); },
};

/**
 * Where one pedal is read on a standard-mapping controller: an analogue button's travel (a trigger), or one half of a
 * stick axis (sign −1 the up / left half, 1 the down / right half; Gamepad API axes are + right / down)
 */
export type PadPedalSource = { kind: "button"; button: number } | { kind: "axis"; axis: number; sign: -1 | 1 };

/** Each pedal's source; null leaves that pedal off the controller (it reads 0) */
export type PadPedalSources = Record<PadPedal, PadPedalSource | null>;

/** The ready-made throttle / brake pairs the controller screen offers */
export type PadPedalSet = "triggers" | "stick";
export const PAD_PEDAL_SETS: Record<PadPedalSet, Pick<PadPedalSources, "throttle" | "brake">> = {
  triggers: { throttle: { kind: "button", button: PAD_THROTTLE_BUTTON }, brake: { kind: "button", button: PAD_BRAKE_BUTTON } },
  // Right stick, vertical: up throttle, down brake (classic Gran Turismo on a pad)
  stick: { throttle: { kind: "axis", axis: 3, sign: -1 }, brake: { kind: "axis", axis: 3, sign: 1 } },
};
export const PAD_PEDAL_SET_IDS = Object.keys(PAD_PEDAL_SETS) as PadPedalSet[];
export const DEFAULT_PAD_PEDAL_SOURCES: PadPedalSources = { ...PAD_PEDAL_SETS.triggers, clutch: null };

/**
 * The stick that steers a standard-mapping controller (#342): the left by default, or the right. Gyro and phone tilt
 * steer on their own; this only says which stick steers when a stick does
 */
export type PadSteerStick = "left" | "right";
export const PAD_STEER_STICKS: readonly PadSteerStick[] = ["left", "right"];
export const DEFAULT_PAD_STEER_STICK: PadSteerStick = "left";
/** The x axis of the stick that steers (standard mapping: 0 the left stick's, 2 the right's) */
export const padSteerAxis = (stick: PadSteerStick | undefined): number => (stick === "right" ? 2 : 0);
/** Whether a standard-mapping axis is on the stick that steers */
export const onSteerStick = (axis: number, stick: PadSteerStick | undefined): boolean =>
  stick === "right" ? axis === 2 || axis === 3 : axis === 0 || axis === 1;
/** The same axis on the other stick (0 ↔ 2, 1 ↔ 3) */
const otherStickAxis = (axis: number) => (axis < 2 ? axis + 2 : axis - 2);

/**
 * A ready-made set's throttle and brake with `steer` steering: the stick pedals go on the stick that doesn't steer
 * (the right stick's vertical axis by default, the left's while the right stick steers)
 */
export function pedalSetSources(set: PadPedalSet, steer: PadSteerStick = DEFAULT_PAD_STEER_STICK): Pick<PadPedalSources, "throttle" | "brake"> {
  const s = PAD_PEDAL_SETS[set];
  if (steer !== "right") return s;
  const move = (src: PadPedalSource | null) =>
    src?.kind === "axis" && onSteerStick(src.axis, steer) ? { ...src, axis: otherStickAxis(src.axis) } : src;
  return { throttle: move(s.throttle), brake: move(s.brake) };
}

/**
 * The stick that steers, or null while phone tilt steers instead (so both sticks stay free for pedals). Gyro steering
 * doesn't free it: the gyro adds to the steering stick rather than replacing it (`combineStickAndGyro`).
 */
export function activePadSteerStick(
  steerStick: PadSteerStick | undefined,
  opts?: { phoneTilt?: boolean },
): PadSteerStick | null {
  if (opts?.phoneTilt) return null;
  return steerStick ?? DEFAULT_PAD_STEER_STICK;
}

/**
 * `sources` with no pedal on the stick that steers: a pedal on a stick axis there moves to the same axis of the other
 * stick (flipping to the opposite half if the other main pedal already sits on that half). A stick can't steer and
 * work a pedal, so moving the steering to the right stick takes the stick pedals to the left one (and back). Passing
 * `null` (when phone tilt steers instead of a stick) leaves `sources` untouched.
 */
export function pedalsOffSteerStick(sources: PadPedalSources, steer: PadSteerStick | null | undefined): PadPedalSources {
  if (steer === null) return sources;
  if (!PAD_PEDALS.some((p) => sources[p]?.kind === "axis" && onSteerStick((sources[p] as { axis: number }).axis, steer))) return sources;
  const out = { ...sources };
  for (const p of PAD_PEDALS) {
    const s = out[p];
    if (s?.kind !== "axis" || !onSteerStick(s.axis, steer)) continue;
    const moved: PadPedalSource = { ...s, axis: otherStickAxis(s.axis) };
    if (p === "clutch") {
      out.clutch = moved;
      continue;
    }
    const other = p === "throttle" ? out.brake : out.throttle;
    out[p] = samePedalSource(moved, other) ? { ...moved, sign: (moved.sign === -1 ? 1 : -1) as -1 | 1 } : moved;
  }
  if (out.clutch && (samePedalSource(out.clutch, out.throttle) || samePedalSource(out.clutch, out.brake))) out.clutch = null;
  return out;
}

/**
 * Keeps pedal axes off the steering stick whenever a stick steers; while phone tilt steers, pedals on either stick stay
 * where the player mapped them.
 */
export function syncPedalsForSteerStick(
  sources: PadPedalSources,
  steerStick: PadSteerStick | undefined,
  opts?: { phoneTilt?: boolean },
): PadPedalSources {
  return pedalsOffSteerStick(sources, activePadSteerStick(steerStick, opts));
}

export type RebindPadPedalResult =
  | { kind: "bound"; pedalSources: PadPedalSources; padButtons: PadButtonBindings }
  | { kind: "steerStick"; stick: PadSteerStick }
  | { kind: "pedal"; pedal: "throttle" | "brake" };

/**
 * Maps one controller pedal (`throttle`, `brake`, or `clutch`) to a stick half-axis or button.
 * While a stick steers (`steerStick !== null`), axes on that steering stick are refused. Binding throttle to brake's
 * source (or vice versa) swaps them; binding either to clutch's source clears clutch; binding clutch to throttle or
 * brake is refused. Any button action on a newly assigned pedal button is unbound.
 */
export function rebindPadPedal(
  sources: PadPedalSources,
  bindings: PadButtonBindings,
  pedal: PadPedal,
  source: PadPedalSource,
  steerStick: PadSteerStick | null,
): RebindPadPedalResult {
  if (source.kind === "axis" && steerStick !== null && onSteerStick(source.axis, steerStick)) {
    return { kind: "steerStick", stick: steerStick };
  }
  if (pedal === "clutch") {
    if (samePedalSource(source, sources.throttle)) return { kind: "pedal", pedal: "throttle" };
    if (samePedalSource(source, sources.brake)) return { kind: "pedal", pedal: "brake" };
  }
  const next: PadPedalSources = { ...sources };
  if (pedal === "throttle" || pedal === "brake") {
    const other = pedal === "throttle" ? "brake" : "throttle";
    if (samePedalSource(source, sources[other])) next[other] = sources[pedal];
    if (samePedalSource(source, sources.clutch)) next.clutch = null;
  }
  next[pedal] = source;
  return { kind: "bound", pedalSources: next, padButtons: freePedalButtons(bindings, next) };
}

export const samePedalSource = (a: PadPedalSource | null, b: PadPedalSource | null): boolean =>
  a === null || b === null
    ? a === b
    : a.kind === "button"
      ? b.kind === "button" && a.button === b.button
      : b.kind === "axis" && a.axis === b.axis && a.sign === b.sign;

/** The ready-made set the throttle and brake are on (other pedals are not part of a set), or null; `steer`: the stick that steers */
export function matchPedalSet(sources: PadPedalSources, steer: PadSteerStick = DEFAULT_PAD_STEER_STICK): PadPedalSet | null {
  return (
    PAD_PEDAL_SET_IDS.find((id) => {
      const set = pedalSetSources(id, steer);
      return samePedalSource(sources.throttle, set.throttle) && samePedalSource(sources.brake, set.brake);
    }) ?? null
  );
}

/** `sources` with a ready-made set's throttle and brake (its stick pedals off the stick that steers); any other pedal keeps its own */
export const withPedalSet = (sources: PadPedalSources, set: PadPedalSet, steer: PadSteerStick = DEFAULT_PAD_STEER_STICK): PadPedalSources => ({
  ...sources,
  ...pedalSetSources(set, steer),
});

/** The pedal a button drives, if any: a button that is a pedal can do nothing else */
export const pedalOnButton = (sources: PadPedalSources, button: number): PadPedal | null =>
  PAD_PEDALS.find((p) => {
    const s = sources[p];
    return s?.kind === "button" && s.button === button;
  }) ?? null;

/** The stick click under each pedal stick's thumb (a firm push on the stick can press it) */
export function pedalStickClicks(sources: PadPedalSources): number[] {
  const clicks = new Set<number>();
  for (const p of PAD_PEDALS) {
    const s = sources[p];
    if (s?.kind === "axis") clicks.add(s.axis < 2 ? PAD_LEFT_STICK_BUTTON : PAD_RIGHT_STICK_BUTTON);
  }
  return [...clicks];
}

/** Both triggers are their usual pedals (throttle RT, brake LT): what trigger rumble and adaptive triggers act on */
export const pedalsOnTriggers = (sources: PadPedalSources): boolean =>
  pedalOnButton(sources, PAD_THROTTLE_BUTTON) === "throttle" && pedalOnButton(sources, PAD_BRAKE_BUTTON) === "brake";

/** Where a pedal is read, in words: "trigger" (RT / LT), "right stick up", another button's name, or "not set" */
export function pedalSourceText(source: PadPedalSource | null): string {
  const words = sourceWords();
  if (!source) return words.notSet;
  if (source.kind === "button") {
    return source.button === PAD_THROTTLE_BUTTON || source.button === PAD_BRAKE_BUTTON ? words.trigger : padButtonLabel(source.button);
  }
  const { side, way } = stickWay(source);
  return words.stick[side][way];
}

const STICK_WAYS = ["up", "down", "left", "right"] as const;
const stickWords = (side: "left" | "right") =>
  Object.fromEntries(STICK_WAYS.map((way) => [way, t("game.pedals.stick", { side, way })])) as Record<(typeof STICK_WAYS)[number], string>;

/** The words for where a pedal is read, once per language: the start cue asks for the clutch's every frame */
const sourceWords = perLanguage(() => ({
  notSet: t("game.pedals.notSet"),
  trigger: t("game.pedals.trigger"),
  stick: { left: stickWords("left"), right: stickWords("right") },
  clutchPedal: t("game.pedals.clutchPedal"),
}));

/** Which stick and which way a stick pedal is pushed, for the messages that say it */
function stickWay(source: Extract<PadPedalSource, { kind: "axis" }>): { side: "left" | "right"; way: "up" | "down" | "left" | "right" } {
  const vertical = source.axis % 2 === 1;
  const way = vertical ? (source.sign < 0 ? "up" : "down") : source.sign < 0 ? "left" : "right";
  return { side: source.axis < 2 ? "left" : "right", way };
}

/** How to press a pedal, for a prompt: "Hold RT", "Push the right stick up" */
export const pressPedalText = (source: PadPedalSource | null): string =>
  !source
    ? t("game.pedals.pressThrottle")
    : source.kind === "button"
      ? t("game.pedals.holdButton", { button: padButtonLabel(source.button) })
      : t("game.pedals.pushStick", stickWay(source));

/** `bindings` with every action on a pedal's button unbound (the same object when there is none) */
export function freePedalButtons(bindings: PadButtonBindings, sources: PadPedalSources): PadButtonBindings {
  const taken = (button: number | null) => button !== null && pedalOnButton(sources, button) !== null;
  if (!PAD_ACTIONS.some(({ id }) => taken(bindings[id]))) return bindings;
  const next = { ...bindings };
  for (const { id } of PAD_ACTIONS) if (taken(next[id])) next[id] = null;
  return next;
}

/** Ready-made controller layouts, after the defaults of the racing games players come from */
export type PadLayout = "gt" | "gtClassic" | "f1" | "forza" | "bumper";

/**
 * Each layout puts what its game has on the same buttons (standard mapping; Xbox names, PlayStation in brackets). An
 * action the game lacks keeps its Bumper shift button when that one is free, else takes a free one. All of them
 * leave the D-pad (the MFD's dials) alone, keep Menu on pause and restart on View: restart is not a rewind, and it must
 * not sit under a thumb. A layout also names its throttle / brake set: the trigger layouts leave RT / LT to them, the
 * stick layout shifts on them and leaves R3 free, since the thumb on the pedal stick can click it.
 */
export const PAD_LAYOUTS: Record<PadLayout, { label: string; pedals: PadPedalSet; buttons: PadButtonBindings }> = {
  // The default
  gt: { get label() { return t("game.padLayouts.gt"); }, pedals: "triggers", buttons: GT_STYLE_BUTTONS },
  // Classic Gran Turismo on a pad: right stick up throttle, down brake, R2 up, L2 down; the rest as GT style, with
  // the boost off R3 (now under the pedal thumb) onto ✕ and the HUD onto □, so L1 and the left stick's up / down
  // stay free (a clutch or a starter can go there). No headlight button found in GT4 to GT6, so none here
  gtClassic: {
    get label() { return t("game.padLayouts.gtClassic"); },
    pedals: "stick",
    buttons: {
      shiftUp: 7, // RT (R2)
      shiftDown: 6, // LT (L2)
      neutral: null,
      handbrake: null,
      boost: 0, // A (✕)
      overtake: null,
      camera: 5, // RB (R1)
      pause: 9, // Menu (Options)
      restart: 8, // View (Create)
      flyingLap: null,
      aero: 3, // Y (△)
      mfd: 10, // LS (L3)
      mfdPage: 1, // B (○)
      mfdUp: 12, // D-pad ↑
      mfdDown: 13, // D-pad ↓
      mfdPrev: 14, // D-pad ←
      mfdNext: 15, // D-pad →
      hud: 2, // X (□)
      racingLine: null,
      board: null,
      headlights: null,
      headlightFlash: null,
      pitLimiter: null,
      towToPit: null,
      tearOff: null,
      extraA: null,
      extraB: null,
      driveMode: null,
      mpsPresetCycle: null,
      mpsPreset1: null,
      mpsPreset2: null,
      mpsPreset3: null,
      mpsPreset4: null,
      freeCamera: null,
      tvCamera: null,
    },
  },
  // F1 24: A up, X down, B overtake, Y DRS, RB next camera, Menu pause; F1 25's 2026 pack: LB its Overtake / Boost
  // (EA's controls hub), so Overtake there, and the MFD's pages on the D-pad that opens it. No headlight control found
  // in the F1 games
  f1: {
    get label() { return t("game.padLayouts.f1"); },
    pedals: "triggers",
    buttons: {
      shiftUp: 0, // A (✕)
      shiftDown: 2, // X (□)
      neutral: null,
      handbrake: null,
      boost: 1, // B (○)
      overtake: 4, // LB (L1)
      aero: 3, // Y (△)
      camera: 5, // RB (R1)
      pause: 9, // Menu (Options)
      restart: 8, // View (Create)
      flyingLap: null,
      mfd: 10, // LS (L3)
      mfdPage: null,
      mfdUp: 12, // D-pad ↑
      mfdDown: 13, // D-pad ↓
      mfdPrev: 14, // D-pad ←
      mfdNext: 15, // D-pad →
      hud: 11, // RS (R3)
      racingLine: null,
      board: null,
      headlights: null,
      headlightFlash: null,
      pitLimiter: null,
      towToPit: null,
      tearOff: null,
      extraA: null,
      extraB: null,
      driveMode: null,
      mpsPresetCycle: null,
      mpsPreset1: null,
      mpsPreset2: null,
      mpsPreset3: null,
      mpsPreset4: null,
      freeCamera: null,
      tvCamera: null,
    },
  },
  // Forza: B up, X down (manual layout), RB switch camera, LS toggle convertible, Menu pause. No headlight control
  // found in Forza Motorsport (its players say the lights follow the time of day)
  forza: {
    get label() { return t("game.padLayouts.forza"); },
    pedals: "triggers",
    buttons: {
      shiftUp: 1, // B (○)
      shiftDown: 2, // X (□)
      neutral: null,
      handbrake: null,
      boost: 0, // A (✕)
      overtake: null,
      camera: 5, // RB (R1)
      aero: 10, // LS (L3)
      pause: 9, // Menu (Options)
      restart: 8, // View (Create)
      flyingLap: null,
      mfd: 4, // LB (L1)
      mfdPage: 3, // Y (△)
      mfdUp: 12, // D-pad ↑
      mfdDown: 13, // D-pad ↓
      mfdPrev: 14, // D-pad ←
      mfdNext: 15, // D-pad →
      hud: 11, // RS (R3)
      racingLine: null,
      board: null,
      headlights: null,
      headlightFlash: null,
      pitLimiter: null,
      towToPit: null,
      tearOff: null,
      extraA: null,
      extraB: null,
      driveMode: null,
      mpsPresetCycle: null,
      mpsPreset1: null,
      mpsPreset2: null,
      mpsPreset3: null,
      mpsPreset4: null,
      freeCamera: null,
      tvCamera: null,
    },
  },
  // Gears on the bumpers: the default until 17 Nov 2026, so the layout most saved settings still have
  bumper: { get label() { return t("game.padLayouts.bumper"); }, pedals: "triggers", buttons: BUMPER_SHIFT_BUTTONS },
};

export const PAD_LAYOUT_IDS = Object.keys(PAD_LAYOUTS) as PadLayout[];

/**
 * Formula style as it was until 23 Nov 2026 (LB the MFD's pages, no Overtake button). A saved map that is exactly this
 * is a player who picked Formula style then, and moves on to it as it is now (parsePlayerSettings)
 */
export const RETIRED_FORMULA_STYLE_BUTTONS: PadButtonBindings = {
  ...PAD_LAYOUTS.f1.buttons,
  overtake: null,
  mfdPage: 4,
};

/** The ready-made layout these bindings and pedals are, or null once the player has rebound a button or moved the pedals */
export function matchPadLayout(
  bindings: PadButtonBindings,
  sources: PadPedalSources = DEFAULT_PAD_PEDAL_SOURCES,
  steer: PadSteerStick = DEFAULT_PAD_STEER_STICK,
): PadLayout | null {
  const set = matchPedalSet(sources, steer);
  return (
    PAD_LAYOUT_IDS.find(
      (id) =>
        PAD_LAYOUTS[id].pedals === set &&
        PAD_ACTIONS.every(({ id: action }) => (bindings[action] ?? null) === PAD_LAYOUTS[id].buttons[action]),
    ) ?? null
  );
}

/** Window events the game loop fires for the HUD's own pad toggles and MFD dial controls */
export const HUD_TOGGLE_EVENT = {
  mfd: "lc:toggle-mfd",
  mfdPage: "lc:mfd-page",
  mfdUp: "lc:mfd-up",
  mfdDown: "lc:mfd-down",
  mfdPrev: "lc:mfd-prev",
  mfdNext: "lc:mfd-next",
  hud: "lc:toggle-hud",
  board: "lc:toggle-board",
  // The ACC-Like layout's list between the relative and the standings (keyboard only)
  gtSimList: "lc:toggle-gt-sim-list",
} as const;

export const STANDARD_BUTTON_NAMES: Record<number, string> = {
  0: "A",
  1: "B",
  2: "X",
  3: "Y",
  4: "LB",
  5: "RB",
  6: "LT",
  7: "RT",
  8: "View",
  9: "Menu",
  10: "LS",
  11: "RS",
  12: "D-pad ↑",
  13: "D-pad ↓",
  14: "D-pad ←",
  15: "D-pad →",
  16: "Home",
};

export const padButtonLabel = (button: number | null | undefined) =>
  button === null || button === undefined ? "—" : (STANDARD_BUTTON_NAMES[button] ?? t("game.pedals.button", { number: String(button) }));

/** Dead keys' combining accents, as the spacing characters printed on the key */
const DEAD_KEY_CAPS: Record<string, string> = {
  "̀": "`",
  "́": "´",
  "̂": "^",
  "̃": "~",
  "̈": "¨",
  "̊": "°",
  "̧": "¸",
};

/**
 * Readable label for a KeyboardEvent.code: the key as printed on the player's keyboard where the browser says (on
 * AZERTY, KeyW is "Z"), else its US name. The number row keeps its digits, which every layout prints on those keys.
 */
export function keyLabel(code: string | undefined): string {
  if (!code) return "—";
  const printed = code.startsWith("Digit") ? undefined : printedKey(code);
  // A dead key reports its combining accent: the cap shows the accent on its own (AZERTY's ^ key)
  if (printed && /^\p{M}$/u.test(printed) && DEAD_KEY_CAPS[printed]) return DEAD_KEY_CAPS[printed];
  // A space or an unknown combining mark prints nothing readable on a key cap. Upper case only where it keeps the
  // length: the German ß key would read "SS"
  if (printed && printed.trim() && !/^\p{M}+$/u.test(printed)) {
    const upper = printed.toUpperCase();
    return upper.length === printed.length ? upper : printed;
  }
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return `Num ${code.slice(6)}`;
  const named: Record<string, string> = {
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    Space: "Space",
    ShiftLeft: "L-Shift",
    ShiftRight: "R-Shift",
    ControlLeft: "L-Ctrl",
    ControlRight: "R-Ctrl",
    AltLeft: "L-Alt",
    AltRight: "R-Alt",
    // Geist Mono has no ⌫: the word, so the key cap never falls back to another font
    Backspace: "Bksp",
    Enter: "Enter",
    Tab: "Tab",
    CapsLock: "Caps",
    Comma: ",",
    Period: ".",
    Semicolon: ";",
    Slash: "/",
    Quote: "'",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Minus: "-",
    Equal: "=",
    Backquote: "`",
    Insert: "Ins",
    // Keys a US keyboard lacks (ISO, Japanese), named when the browser can't say what they print
    IntlBackslash: "ISO \\",
    IntlRo: "Ro",
    IntlYen: "Yen",
  };
  return named[code] ?? code;
}

/**
 * code → action lookup for the key handlers. A key an MFD dial shares with another control (a save from before #561
 * has "." for MFD right and the visor tear-off) is that control's here: the MFD reads its dial by the character typed (dialForCharacter)
 */
export function buildKeyLookup(bindings: KeyBindings): Map<string, KeyAction> {
  const map = new Map<string, KeyAction>();
  for (const dials of [false, true]) {
    for (const { id } of KEY_ACTIONS) {
      if (isMfdDialKey(id) !== dials) continue;
      for (const code of bindings[id] ?? []) {
        if (code && !map.has(code)) map.set(code, id);
      }
    }
  }
  return map;
}

/**
 * Binds `code` to `action`'s `slot`. A key already used elsewhere moves here, and the
 * binding it replaces moves to where that key was (a swap), so no action silently loses its key. A replaced key another
 * action also has (the "." a save from before #561 shares between a dial and the tear-off) stays with that one instead of moving
 * on, so the swap never leaves two controls on one key.
 */
export function rebindKey(bindings: KeyBindings, action: KeyAction, slot: number, code: string): KeyBindings {
  if (RESERVED_CODES.has(code)) return bindings;
  const next: KeyBindings = Object.fromEntries(
    Object.entries(bindings).map(([k, v]) => [k, [...v]])
  ) as KeyBindings;
  const held = next[action][slot];
  let previous = held && !KEY_ACTIONS.some(({ id }) => id !== action && (bindings[id] ?? []).includes(held)) ? held : undefined;
  for (const { id } of KEY_ACTIONS) {
    const idx = next[id].indexOf(code);
    if (idx === -1) continue;
    if (id === action && idx === slot) return bindings;
    // (the replaced key goes to one action only: a key two actions shared would otherwise leave them sharing the old one)
    if (previous) {
      next[id][idx] = previous;
      previous = undefined;
    } else next[id].splice(idx, 1);
  }
  while (next[action].length <= slot) next[action].push("");
  next[action][slot] = code;
  next[action] = next[action].filter(Boolean);
  return next;
}

/** Removes the key in `action`'s `slot` */
export function clearKey(bindings: KeyBindings, action: KeyAction, slot: number): KeyBindings {
  const next = { ...bindings, [action]: bindings[action].filter((_, i) => i !== slot) };
  return next;
}

/** Binds a controller button; a button already used by another action is unbound there */
export function rebindPadButton(bindings: PadButtonBindings, action: PadAction, button: number): PadButtonBindings {
  const next = { ...bindings };
  for (const key of Object.keys(next) as PadAction[]) {
    if (next[key] === button) next[key] = null;
  }
  next[action] = button;
  return next;
}

/** Removes the controller button bound to `action` */
export function clearPadButton(bindings: PadButtonBindings, action: PadAction): PadButtonBindings {
  return bindings[action] === null ? bindings : { ...bindings, [action]: null };
}

/**
 * Whether the active input device has a clutch bound, plus the control prompt to display in the start / stall cue.
 * Scoped strictly to the active device so a leftover keyboard clutch binding never soft-locks a controller, wheel or
 * touch player whose own device has no clutch bound, while an idle plugged-in gamepad/HID never disables a keyboard
 * player's manual clutch.
 */
export function resolveActiveClutchBinding(params: {
  deviceSource: "wheel" | "controller" | "legacy" | null;
  touchActive: boolean;
  keyClutchCodes: readonly string[];
  padClutchSource: PadPedalSource | null;
  wheelClutchBound: boolean;
  settingsDevice?: "keyboard" | "controller" | "wheel";
  lastDrivingInput?: "keyboard" | "controller" | "wheel" | "touch" | null;
}): {
  bound: boolean;
  control: StartClutchControl | undefined;
  activeDevice: "keyboard" | "controller" | "wheel" | "touch";
} {
  if (params.touchActive) {
    return { bound: false, control: undefined, activeDevice: "touch" };
  }
  // Ignore stale lastDrivingInput if that device has since disconnected or been turned off
  const validLast =
    params.lastDrivingInput === "touch"
      ? null
      : (params.lastDrivingInput === "controller" || params.lastDrivingInput === "wheel") && params.deviceSource === null
        ? null
        : params.lastDrivingInput ?? null;

  let activeDevice: "keyboard" | "controller" | "wheel";
  if (validLast === "keyboard" || validLast === "controller" || validLast === "wheel") {
    activeDevice = validLast;
  } else if (params.deviceSource === "wheel") {
    activeDevice = "wheel";
  } else if (params.settingsDevice === "controller") {
    activeDevice = "controller";
  } else if (params.settingsDevice === "wheel") {
    activeDevice = "wheel";
  } else if (params.settingsDevice === "keyboard") {
    activeDevice = params.deviceSource === "legacy" && params.wheelClutchBound ? "wheel" : "keyboard";
  } else if (params.deviceSource === "controller") {
    activeDevice = "controller";
  } else if (params.deviceSource === "legacy") {
    activeDevice = "wheel";
  } else {
    activeDevice = "keyboard";
  }

  if (activeDevice === "controller") {
    if (params.padClutchSource === null) return { bound: false, control: undefined, activeDevice };
    const control: StartClutchControl =
      params.padClutchSource.kind === "button"
        ? { pad: params.padClutchSource.button }
        : { name: pedalSourceText(params.padClutchSource) };
    return { bound: true, control, activeDevice };
  }
  if (activeDevice === "wheel") {
    return params.wheelClutchBound
      ? { bound: true, control: { name: sourceWords().clutchPedal }, activeDevice }
      : { bound: false, control: undefined, activeDevice };
  }
  const firstKey = params.keyClutchCodes[0];
  return firstKey
    ? { bound: true, control: { key: keyLabel(firstKey) }, activeDevice }
    : { bound: false, control: undefined, activeDevice };
}
