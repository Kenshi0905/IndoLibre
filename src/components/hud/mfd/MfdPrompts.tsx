"use client";

/*
 * The MFD's button prompts, as the F1 games draw theirs: the controller's own glyphs (Xbox letters, PlayStation
 * shapes, a generic pad's positions) for the buttons the player has bound, or the keys when they drive on the keyboard.
 */
import React, { useEffect, useState } from "react";
import { useInputMode } from "@/components/menu/input-mode";
import { KeyCap, PadGlyph, type ArrowKey, type PadButtonName } from "@/components/ui/prompts";
import { keyLabel, originalDialLabel, padButtonLabel, type KeyAction, type KeyBindings, type PadButtonBindings } from "@/lib/input/bindings";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { loadPlayerSettings, subscribePlayerSettings } from "@/lib/settings/player-settings";

/** What a prompt stands for: the D-pad's two axes, the MFD button (tap), and open / close */
export type MfdControl = "vertical" | "horizontal" | "page" | "toggle";

/** Standard-mapping buttons 0..15 as prompt glyphs (beyond them: a wheel's or a button box's numbered button) */
const STANDARD_GLYPH: readonly PadButtonName[] = [
  "a",
  "b",
  "x",
  "y",
  "lb",
  "rb",
  "lt",
  "rt",
  "view",
  "menu",
  "l3",
  "r3",
  "dpad-up",
  "dpad-down",
  "dpad-left",
  "dpad-right",
];

export interface MfdBindings {
  pad: PadButtonBindings;
  keys: KeyBindings;
}

/** The player's buttons and keys, followed as they change (empty until the first read after mount) */
export function useMfdBindings(): MfdBindings {
  const [b, setB] = useState<MfdBindings | null>(null);
  useEffect(() => {
    const read = () => {
      const s = loadPlayerSettings();
      setB({ pad: s.padButtons, keys: s.keys });
    };
    read();
    return subscribePlayerSettings(read);
  }, []);
  return b ?? { pad: {} as PadButtonBindings, keys: {} as KeyBindings };
}

const ARROW_OF: Record<string, ArrowKey> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
/** Keys not every keyboard has (a laptop's nav block): a prompt shows another of the action's keys before them */
const OFF_MAIN_BLOCK: ReadonlySet<string> = new Set(["Insert", "Delete", "Home", "End", "PageUp", "PageDown"]);

/** The key a prompt shows for an action: its first, unless that one is off the main block and it has another */
const shownKey = (keys: KeyBindings, action: KeyAction): string | undefined => {
  const bound = keys[action] ?? [];
  return bound.find((c) => !OFF_MAIN_BLOCK.has(c)) ?? bound[0];
};

/**
 * One key as a cap: an arrow drawn, a dial's original key as the character the MFD reads it by (− = , ., wherever the
 * layout prints them), any other as printed on this keyboard
 */
const BoundKeyCap: React.FC<{ action: KeyAction; code: string }> = ({ action, code }) => {
  const arrow = ARROW_OF[code];
  if (arrow) return <KeyCap arrow={arrow} />;
  const label = originalDialLabel(action, code) ?? keyLabel(code);
  // Lifted off the baseline, so they sit in the middle of their caps as the other keys' signs do
  return <KeyCap>{label === "," || label === "." ? <span className="relative -top-[3px]">{label}</span> : label}</KeyCap>;
};

const PadButton: React.FC<{ button: number; family: ReturnType<typeof useInputMode>["family"] }> = ({ button, family }) =>
  button >= 0 && button < STANDARD_GLYPH.length ? (
    <PadGlyph button={STANDARD_GLYPH[button]} family={family} />
  ) : (
    <KeyCap>{padButtonLabel(button)}</KeyCap>
  );

/** The glyph(s) for one control, in the input last used; null when it has no button */
export const ControlGlyph: React.FC<{ control: MfdControl }> = ({ control }) => {
  const input = useInputMode();
  const { pad, keys } = useMfdBindings();
  // Key names as printed on this keyboard, re-read when the layout is known or changes
  useKeyLayout();
  if (input.mode === "pad") {
    if (control === "vertical" || control === "horizontal") {
      const [a, b] = control === "vertical" ? [pad.mfdUp, pad.mfdDown] : [pad.mfdPrev, pad.mfdNext];
      if (a === 12 && b === 13) return <PadGlyph button="dpad-vertical" family={input.family} />;
      if (a === 14 && b === 15) return <PadGlyph button="dpad-horizontal" family={input.family} />;
      if (a == null && b == null) return null;
      return (
        <span className="inline-flex items-center gap-0.5">
          {a != null ? <PadButton button={a} family={input.family} /> : null}
          {b != null ? <PadButton button={b} family={input.family} /> : null}
        </span>
      );
    }
    // Open / close on a pad is the MFD button held (the F1 games' way), else a button of its own
    const button = control === "page" ? pad.mfdPage : (pad.mfdPage ?? pad.mfd);
    return button == null ? null : <PadButton button={button} family={input.family} />;
  }
  if (control === "vertical" || control === "horizontal") {
    // The player's own dial keys (#561), in the order the MFD's own keys were drawn: − then =, , then .
    const pair: KeyAction[] = control === "vertical" ? ["mfdDown", "mfdUp"] : ["mfdPrev", "mfdNext"];
    const caps = pair.map((action) => ({ action, code: shownKey(keys, action) })).filter((k): k is { action: KeyAction; code: string } => Boolean(k.code));
    if (caps.length === 0) return null;
    return (
      <span className="inline-flex items-center gap-0.5">
        {caps.map((k) => (
          <BoundKeyCap key={k.action} action={k.action} code={k.code} />
        ))}
      </span>
    );
  }
  const action: KeyAction = control === "page" ? "mfdPage" : "mfd";
  const code = shownKey(keys, action);
  return code ? <BoundKeyCap action={action} code={code} /> : null;
};

/** Open / close on a pad is the MFD button held, as in the F1 games (the label says "Hold"), when it has a button */
export function useCloseIsHold(): boolean {
  const input = useInputMode();
  const { pad } = useMfdBindings();
  return input.mode === "pad" && pad.mfdPage != null;
}
