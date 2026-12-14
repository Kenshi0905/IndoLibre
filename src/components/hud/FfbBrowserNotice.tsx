"use client";

import { useTranslations } from "use-intl/react";
import { useFfbBrowserBlock } from "@/components/menu/useFfbBrowserBlock";
import { useGamepads } from "@/components/menu/useMenuNav";
import { useNotice, voltB } from "@/components/ShellNotifications";
import { Icon } from "@/components/ui/icons/Icon";
import { isWheelForNotice } from "@/lib/input/ffb-browser";

const DISMISSED_KEY = "librecorsa.ffb-browser-notice";

/**
 * Once per device, when a wheel is plugged into a browser that can't give it force feedback (Firefox, Safari, any
 * phone or tablet browser, or a page that isn't secure): forces need Chrome or Edge, and the wheel still steers.
 * Players had gone looking for a broken setting. Never for pads, keyboard or touch, nor where WebHID works or the
 * bridge is connected. "Got it" is remembered here. A prompt of the notification centre's bottom slot.
 */
export function FfbBrowserNotice({ wanted }: { wanted: boolean }) {
  const info = useFfbBrowserBlock();
  // Only polled where it could show: a WebHID browser never reads the pads for it
  const pads = useGamepads(wanted && info !== null);
  const tx = useTranslations("hud.ffbBrowserNotice");
  const key = info?.block === "insecure" ? "textInsecure" : info?.browser ? "textNamed" : "text";
  const browser = info?.browser ?? "";
  const words = tx.markup(key, { b: (chunks) => chunks, browser });
  useNotice(
    "ffb-browser-notice",
    wanted && info !== null && pads.some(isWheelForNotice),
    () => ({
      slot: "bottom",
      tone: "caution",
      icon: <Icon name="forceFeedback" size="md" />,
      title: tx.rich(key, { b: voltB, browser }),
      announce: words,
      // Its one answer: no Not now beside it
      actions: [{ label: tx("dismiss"), onPress: () => {}, variant: "ghost" }],
      dismissible: false,
      once: DISMISSED_KEY,
    }),
    words,
  );
  return null;
}
