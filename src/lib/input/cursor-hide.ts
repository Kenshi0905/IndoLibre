/**
 * When the mouse cursor leaves the picture while driving (drive-session.ts hides it over the canvas).
 *
 * A mouse or keyboard driver's cursor goes after two seconds at rest. A wheel or a controller driver isn't holding the
 * mouse at all: their cursor goes as soon as the mouse has been still for a moment, and at once when the drive
 * resumes, so it never sits in the windscreen (playtest: a wheel user's cursor stayed in the middle of the screen).
 * Moving the mouse always brings it back, and it stays while it rests on a HUD panel or button.
 */
export const CURSOR_HIDE_IDLE_MS = 2000;
/** A wheel or pad drives: the rest a moved mouse gets before its cursor goes again (long enough to reach a button) */
export const CURSOR_HIDE_DEVICE_MS = 250;

/**
 * What on the page keeps the cursor on screen: something modal the player has to answer (the results, a confirm, the
 * settings: `aria-modal="true"`, or an alert dialog), an open menu, or the HUD layout editor. A HUD card that only
 * informs (the lap summary is a non-modal `role="dialog"`) does not: it sat on screen for seconds after every lap and
 * kept the cursor there with it.
 */
export const CURSOR_KEEP_SELECTOR = '[aria-modal="true"], [role="alertdialog"], [role="menu"], [data-hud-editor]';

/** The device the frame's steering and pedals came from (device-input.ts `DeviceFrame.source`): null is the keyboard or mouse */
export type CursorDriveSource = "wheel" | "controller" | "legacy" | null;

/** How long the mouse rests before its cursor goes (ms) */
export function cursorHideDelayMs(source: CursorDriveSource): number {
  return source === null ? CURSOR_HIDE_IDLE_MS : CURSOR_HIDE_DEVICE_MS;
}

/** Whether the cursor goes now: at rest for its delay, and not resting on a HUD panel or button */
export function cursorHidesNow(view: { nowMs: number; lastMoveMs: number; overUi: boolean; source: CursorDriveSource }): boolean {
  return !view.overUi && view.nowMs - view.lastMoveMs >= cursorHideDelayMs(view.source);
}

/**
 * The drive resumes (from pause, the menus, a replay): whether the cursor's rest counts from now. With a mouse or the
 * keyboard it does (the click that resumed is the mouse in use). With a wheel or a pad it counts from the mouse's own
 * last move, so a drive resumed from the wheel has no cursor on its first frames
 */
export function cursorRestartsOnResume(source: CursorDriveSource): boolean {
  return source === null;
}
