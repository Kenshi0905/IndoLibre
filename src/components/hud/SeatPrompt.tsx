"use client";

/**
 * The first time the player drives in a cockpit view (cockpit or dash), a short note that the seat and the field of
 * view can be set, and how (#21: the seat panel only opened by holding the camera key, which nobody found). Shown once:
 * it goes after a while or with Not now, and either way is not offered again. It never takes the focus from driving.
 *
 * Through the notification centre: on track a compact line at the top (the key to hold, nothing to press), and in the
 * pause menu the prompt at the bottom with Adjust seat and Not now. Taken back without being spent when the drive stops
 * wanting it (another view, the seat panel opened, Settings), and offered again when it wants it next.
 */
import { useRef } from "react";
import { useTranslations } from "use-intl/react";
import { markOnceSeen } from "@/components/ui";
import { useNotice, voltB, wrapping } from "@/components/ShellNotifications";
import { Icon } from "@/components/ui/icons/Icon";
import { t } from "@/i18n/runtime";
import { keyLabel, padButtonLabel } from "@/lib/input/bindings";
import type { PlayerSettings } from "@/lib/settings/player-settings";

export const SEAT_PROMPT_KEY = "librecorsa.seat-prompt";
/** How long the note stays on screen (ms) */
export const SEAT_PROMPT_MS = 12_000;

/** The note is not needed any more: shown, dismissed, or the seat panel found another way */
export function markSeatPromptSeen(): void {
  // Storage unavailable: remembered for this visit, offered again next one
  markOnceSeen(SEAT_PROMPT_KEY);
}

/**
 * The camera binding as its cap reads on the device the player drives with: the wheel's own button, the controller's,
 * else the keyboard's key. Holding it opens the seat panel
 */
export function seatKeyLabel(s: Pick<PlayerSettings, "device" | "keys" | "padButtons" | "wheel">): string {
  if (s.device === "wheel") {
    const b = s.wheel.buttons.camera;
    if (b && !b.hat && !b.axisPress) return t("game.pedals.button", { number: String(b.button) });
  }
  if (s.device === "controller" && s.padButtons.camera !== null) return padButtonLabel(s.padButtons.camera);
  return keyLabel(s.keys.camera[0]);
}

/** `holdLabel`: the camera key or pad button, as the player's device names it; holding it opens the seat panel */
export function SeatPrompt({ wanted, holdLabel, onAdjust }: { wanted: boolean; holdLabel: string; onAdjust: () => void }) {
  const tx = useTranslations("hud.seatPrompt");
  const adjust = useRef(onAdjust);
  adjust.current = onAdjust;
  const words = tx.markup("text", { key: holdLabel, b: (chunks) => chunks });
  useNotice(
    "seat-prompt",
    wanted,
    () => ({
      slot: "bottom",
      tone: "info",
      icon: <Icon name="camera" size="md" />,
      // On track too, as a compact line without its buttons; they come with the pause
      driving: true,
      title: wrapping(tx.rich("text", { key: holdLabel, b: voltB })),
      announce: words,
      actions: [
        { label: tx("adjust"), onPress: () => adjust.current() },
        { label: tx("dismiss"), onPress: () => {} },
      ],
      duration: SEAT_PROMPT_MS,
      // Spent when answered, and when its time is up (not when the drive takes it back first)
      once: SEAT_PROMPT_KEY,
      onDismiss: (reason) => {
        if (reason === "timeout") markSeatPromptSeen();
      },
    }),
    words,
  );
  return null;
}
