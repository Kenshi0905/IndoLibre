"use client";

/**
 * After the engine stalls a second time in a drive on the manual clutch, a short note that Auto clutch would stop it,
 * with a button that turns it on. Shown once on this device: it goes after a while, with Not now or with the button,
 * and is not offered again. It never takes the focus from driving.
 *
 * Through the notification centre: on track a compact line at the top, nothing to press; in the pause menu the prompt
 * at the bottom with its two buttons. Taken back without being spent when the drive stops wanting it (Settings, VR,
 * Auto clutch turned on elsewhere).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { markOnceSeen } from "@/components/ui";
import { useNotice, voltB, wrapping } from "@/components/ShellNotifications";
import { Icon } from "@/components/ui/icons/Icon";
import type { TelemetrySource } from "@/components/F1TelemetryHud";

export const STALL_PROMPT_KEY = "librecorsa.stall-prompt";
/** How long the note stays on screen (ms) */
export const STALL_PROMPT_MS = 15_000;
/** The stall that brings the note up: the second of a drive */
export const STALL_PROMPT_AFTER = 2;

const noSubscribe = () => () => {};
const notStalled = () => false;

/**
 * `driving`: a drive is on (the count starts again with the next one). `wanted`: the note may show now (Auto clutch
 * off, nothing over the drive). `source`: the session's telemetry, read for the stall alone
 */
export function StallPrompt({ source, driving, wanted, onTurnOn }: { source: TelemetrySource | null | undefined; driving: boolean; wanted: boolean; onTurnOn: () => void }) {
  const tx = useTranslations("hud.stallPrompt");
  const stalled = useSyncExternalStore(
    source?.subscribe ?? noSubscribe,
    source ? () => source.getSnapshot().engineStalled === true : notStalled,
    notStalled,
  );
  const stalls = useRef(0);
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (!driving) {
      stalls.current = 0;
      setDue(false);
    }
  }, [driving]);
  useEffect(() => {
    if (!stalled || !driving) return;
    stalls.current += 1;
    if (stalls.current >= STALL_PROMPT_AFTER) setDue(true);
  }, [stalled, driving]);
  const turnOn = useRef(onTurnOn);
  turnOn.current = onTurnOn;
  const words = tx.markup("text", { b: (chunks) => chunks });
  useNotice(
    "stall-prompt",
    due && wanted,
    () => ({
      slot: "bottom",
      tone: "info",
      icon: <Icon name="gearbox" size="md" />,
      // On track too, as a compact line without its buttons; they come with the pause
      driving: true,
      title: wrapping(tx.rich("text", { b: voltB })),
      announce: words,
      actions: [
        { label: tx("turnOn"), onPress: () => turnOn.current() },
        { label: tx("dismiss"), onPress: () => {} },
      ],
      duration: STALL_PROMPT_MS,
      // Spent when answered, and when its time is up (not when the drive takes it back first)
      once: STALL_PROMPT_KEY,
      onDismiss: (reason) => {
        if (reason === "timeout") markOnceSeen(STALL_PROMPT_KEY);
      },
    }),
    words,
  );
  return null;
}
