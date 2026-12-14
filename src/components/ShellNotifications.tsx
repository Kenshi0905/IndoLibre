"use client";

import React, { useEffect, useRef, useSyncExternalStore } from "react";
import { NotificationCentre, notifications, notify, type NotificationInput, type NotificationOver } from "@/components/ui";
import { Icon } from "@/components/ui/icons";

/*
 * The game's notification centre (docs/DESIGN.md "Notifications and prompts"), mounted once by the simulator with what
 * the shell knows: the screen open now, whether the player is driving, and whether the loading screen covers it. The
 * messages themselves come through `notify()` from wherever they start (the HUD's calls, the prompts, TrackGate).
 */

/** The title menu marks <html data-title-panel> while one of its panels is open (TitleMenu.tsx) */
const TITLE_PANEL = "data-title-panel";

function watchTitlePanel(onChange: () => void): () => void {
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: [TITLE_PANEL] });
  return () => mo.disconnect();
}
const titlePanelOpen = () => document.documentElement.hasAttribute(TITLE_PANEL);
const never = () => false;

/** A window under 32rem tall (the `short:` variant): the HUD's top column sits higher there */
function watchShort(onChange: () => void): () => void {
  const mq = window.matchMedia("(max-height: 32rem)");
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
const isShort = () => window.matchMedia("(max-height: 32rem)").matches;

/**
 * While driving the top slot sits under the HUD's top-centre column (the launch hint, race control's calls), where the
 * camera call sat: 4.75rem from the top, 3rem on a short window, and always clear of the safe area
 */
const DRIVING_TOP = "max(3.75rem, calc(4.75rem - env(safe-area-inset-top, 0px)))";
const DRIVING_TOP_SHORT = "max(2.25rem, calc(3rem - env(safe-area-inset-top, 0px)))";

export interface ShellNotificationCentreProps {
  /** The tier of the screen open now: `shell` (title, pause, showroom), `menu` (Settings, setup, career), `results` */
  over: NotificationOver | null;
  /** On track: compact, top only, no actions; prompts wait for the pause */
  quiet: boolean;
  /** The loading screen (or the compile cover) is over everything: nothing counts down under it */
  covered: boolean;
  /** The menus own the pad, so its View button may jump to a message (never on track, where View restarts) */
  padJump: boolean;
}

export function ShellNotificationCentre({ over, quiet, covered, padJump }: ShellNotificationCentreProps) {
  const panel = useSyncExternalStore(watchTitlePanel, titlePanelOpen, never);
  const short = useSyncExternalStore(watchShort, isShort, never);
  // A title panel's footer holds the bottom edge on a wide screen: prompts wait there, their place kept, until it closes
  useEffect(() => {
    if (!panel) return;
    return notifications.configureSlot("bottom", { max: 0, quietMax: 0 });
  }, [panel]);
  return (
    <NotificationCentre
      over={over}
      quiet={quiet}
      covered={covered}
      padJump={padJump}
      topOffset={quiet ? (short ? DRIVING_TOP_SHORT : DRIVING_TOP) : undefined}
    />
  );
}

/**
 * Offers a message for as long as `when` holds, from the moment it starts to hold, and takes it back when it stops (or
 * this unmounts): a message answered or timed out meanwhile is not offered again until `when` starts again. `words`
 * stands for what it says: when it changes while the message is up (the language, a key rebound), it is said anew in
 * place, its timer left as it was
 */
export function useNotice(id: string, when: boolean, input: () => NotificationInput, words = ""): void {
  const latest = useRef(input);
  latest.current = input;
  useEffect(() => {
    if (!when) return;
    notify({ ...latest.current(), id });
    return () => notifications.dismiss(id, "program");
  }, [id, when]);
  const said = useRef(words);
  useEffect(() => {
    if (said.current === words) return;
    said.current = words;
    if (!when || !notifications.get(id)) return;
    const { duration: _duration, ...rest } = latest.current();
    notifications.update(id, rest);
  }, [id, when, words]);
}

/** A message's words in the volt the prompts use for the thing to press or turn on */
export const voltB = (chunks: React.ReactNode) => <b className="font-semibold text-lc-volt">{chunks}</b>;

/**
 * A title that may run to two lines: a message on track is drawn as one compact line cut at its end, which would cut
 * the key to hold or the setting to turn on from a tip (a gap in the kit's quiet card, which keeps no detail either)
 */
export const wrapping = (node: React.ReactNode) => <span className="whitespace-normal">{node}</span>;

/**
 * The loading screen went on by itself before the page had a user gesture: the sound waits for the first input, and the
 * title says so meanwhile (gone with that input)
 */
export function SoundOnInputPrompt({ shown, text }: { shown: boolean; text: string }) {
  useNotice("sound-on-input", shown, () => ({
    slot: "bottom",
    priority: "low",
    // It waits as long as it applies, behind a prompt with something to choose
    ttl: null,
    duration: null,
    dismissible: false,
    icon: <Icon name="volume" size="md" />,
    title: text,
  }));
  return null;
}
