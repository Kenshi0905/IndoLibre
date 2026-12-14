/**
 * Wheel setup rules kept out of the screens (#11), so the checks can run them without a browser
 * (scripts/verify/verify-button-box-input.ts): what a captured button does to the wheel's bindings, which device the
 * menus name as the player's, and what a wheel type change keeps.
 */
import type { PadAction } from "./bindings";
import { padUsbIds } from "./menu-gamepad";
import { knownDevice } from "./wheel-devices";
import {
  WHEEL_TYPE_DEFAULTS,
  isVirtualPad,
  wheelTypeMinForce,
  isWheelBaseId,
  isWheelId,
  rebindWheelButton,
  sameButtonBinding,
  type ButtonBinding,
  type WheelSettings,
  type WheelType,
} from "./device-input";

export type WheelCapture =
  /** Bound; `movedFrom` is the action the button was taken from, if any */
  | { kind: "bound"; buttons: Record<PadAction, ButtonBinding | null>; movedFrom: PadAction | null }
  /**
   * A gear paddle pressed while binding Neutral: it stays on its gear (both paddles together already select Neutral),
   * and the capture keeps listening for a button of its own
   */
  | { kind: "paddleForNeutral" };

/**
 * What binding `binding` to `action` does. A paddle already on Gear up or Gear down never moves to Neutral: pressing
 * both paddles together (which is Neutral already) would otherwise take one paddle off its gear.
 */
export function captureWheelButton(
  buttons: Record<PadAction, ButtonBinding | null>,
  action: PadAction,
  binding: ButtonBinding,
): WheelCapture {
  if (action === "neutral" && (sameButtonBinding(buttons.shiftUp, binding) || sameButtonBinding(buttons.shiftDown, binding))) {
    return { kind: "paddleForNeutral" };
  }
  const from = (Object.keys(buttons) as PadAction[]).find((id) => id !== action && sameButtonBinding(buttons[id], binding)) ?? null;
  return { kind: "bound", buttons: rebindWheelButton(buttons, action, binding), movedFrom: from };
}

/** The same for a controller's buttons: a button on Gear up or Gear down stays there when Neutral is bound */
export function padButtonIsGearForNeutral(action: PadAction, button: number, bound: Readonly<Record<PadAction, number | null>>): boolean {
  return action === "neutral" && (bound.shiftUp === button || bound.shiftDown === button);
}

/**
 * The device the menus name as the player's: the one that steers (a rim or button box enumerated first is not the
 * wheel, #11), else a wheel base known by name, else a controller, else the first device there.
 */
export function playerPad<P extends { id: string; mapping: string }>(pads: readonly P[], steerPadId: string | null | undefined): P | undefined {
  if (pads.length === 0) return undefined;
  const steering = steerPadId ? pads.find((p) => p.id === steerPadId) : undefined;
  if (steering) return steering;
  const base = pads.find((p) => isWheelId(p.id) && isWheelBaseId(p.id) && !isVirtualPad(p.id));
  if (base) return base;
  return pads.find((p) => p.mapping === "standard") ?? pads[0];
}

/**
 * A wheel type's own filter and dead zone, and its rotation and minimum force unless the player set them: a value other
 * than the current type's default was chosen, and changing the type (or a wheel setting itself up) never resets it
 * silently
 */
export function wheelTypePatch(current: Pick<WheelSettings, "type" | "rotationDeg" | "ffbMinForce">, type: WheelType): Partial<WheelSettings> {
  const own = current.rotationDeg !== WHEEL_TYPE_DEFAULTS[current.type].rotationDeg;
  return {
    type,
    ...WHEEL_TYPE_DEFAULTS[type],
    ...(own ? { rotationDeg: current.rotationDeg } : {}),
    ffbMinForce: wheelTypeMinForce(current, type),
  };
}

/** Lock-to-lock rotation the custom field accepts (degrees): the saved settings' own range */
export const ROTATION_MIN_DEG = 180;
export const ROTATION_MAX_DEG = 2520;

/** A typed rotation as whole degrees in range; null when it isn't a number */
export function parseRotation(text: string): number | null {
  const n = Number(text.trim().replace(/°$/, "").trim());
  if (!Number.isFinite(n) || text.trim() === "") return null;
  return Math.min(ROTATION_MAX_DEG, Math.max(ROTATION_MIN_DEG, Math.round(n)));
}

/**
 * A wheel base still on the USB id it shows before its maker's driver switches it (a Thrustmaster "FFB Wheel" b65d, a
 * TX, TS-XW or TS-PC on its boot id, an RS50 on c275), by the ids in its Gamepad.id; null for any other device. On that
 * id the base is a generic stand-in: its rotation is short, its buttons are laid out another way and it takes no force
 * (#337: a T300 RS GT that would not hold a small angle while calibrating), so the setup screen says to install the
 * driver and plug the wheel in again, before anything is calibrated against it
 */
export function wheelNotInOwnMode(padId: string): { mode: "startup"; name: string } | null {
  const ids = padUsbIds(padId);
  const known = ids === null ? null : knownDevice(ids.vendorId, ids.productId);
  return known?.kind === "base" && known.mode === "startup" ? { mode: "startup", name: known.name } : null;
}
