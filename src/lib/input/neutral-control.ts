/**
 * The control that selects neutral on the device the player drives with, as the stall banner names it next to the
 * clutch: the key bound to Neutral, the controller's or the wheel's Neutral button, and where none is bound, both gear
 * controls together (both paddles on a wheel), which select neutral on every device.
 */
import { t } from "@/i18n/runtime";
import type { StartClutchControl } from "@/types/f1";
import { HAT_ARROW, type ButtonBinding } from "./device-input";

/** The words the names are made of: the session passes them in the player's language */
export interface NeutralWords {
  /** A wheel's two shift paddles pressed together */
  bothPaddles: string;
  /** Gear up and Gear down pressed together (a controller or the keyboard) */
  bothGears: string;
  /** A wheel button by its binding (`Button 7`, a D-pad direction, an axis) */
  wheelButton: (binding: ButtonBinding) => string;
}

export interface NeutralBindings {
  /** The device the clutch is read from (`resolveActiveClutchBinding`): the one the player drives with */
  activeDevice: "keyboard" | "controller" | "wheel" | "touch";
  /** Keyboard codes bound to Neutral */
  neutralKeys: readonly string[];
  /** The controller button bound to Neutral */
  padNeutral: number | null;
  /** The wheel button bound to Neutral */
  wheelNeutral: ButtonBinding | null;
  /** A key code as its cap reads */
  keyLabel: (code: string) => string;
}

/** Neutral as the stall banner shows it: a key cap, a controller glyph or a name. None on touch (no stall there) */
export function neutralControl(b: NeutralBindings, words: NeutralWords): StartClutchControl | undefined {
  switch (b.activeDevice) {
    case "wheel":
      return { name: b.wheelNeutral ? words.wheelButton(b.wheelNeutral) : words.bothPaddles };
    case "controller":
      return b.padNeutral !== null ? { pad: b.padNeutral } : { name: words.bothGears };
    case "keyboard":
      return b.neutralKeys[0] ? { key: b.keyLabel(b.neutralKeys[0]) } : { name: words.bothGears };
    default:
      return undefined;
  }
}

/** The words in the current language */
export function neutralWords(): NeutralWords {
  return {
    bothPaddles: t("hud.launchCue.bothPaddles"),
    bothGears: t("hud.launchCue.bothGears"),
    wheelButton: (b) =>
      b.hat
        ? t("setup.wheelButtons.boundHat", { dir: HAT_ARROW[b.hat.dir] })
        : b.axisPress
          ? t("setup.wheelButtons.boundAxis", { axis: String(b.axisPress.axis), value: `${b.axisPress.value < 0 ? "−" : "+"}${Math.abs(b.axisPress.value).toFixed(2)}` })
          : t("game.pedals.button", { number: String(b.button) }),
  };
}
