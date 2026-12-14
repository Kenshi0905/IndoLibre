"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { isDualSensePadId } from "@/lib/input/dualsense-protocol";
import { dualSenseHid } from "@/lib/input/webhid-dualsense";
import { useGamepads } from "@/components/menu/useMenuNav";
import { useNotice, voltB } from "@/components/ShellNotifications";
import { Icon } from "@/components/ui/icons/Icon";

const DISMISSED_KEY = "librecorsa.dualsense-prompt";

/**
 * Offers the one click WebHID pairing needs when a DualSense is plugged in and not paired yet: without it the pad only
 * gets the browser's rumble, with no adaptive triggers, haptics or lights. "Dismiss" is remembered; Pair is not (the
 * prompt goes while the browser asks, and is back if the player cancels). A prompt of the notification centre's
 * bottom slot.
 */
export function DualSensePairPrompt({ wanted }: { wanted: boolean }) {
  const status = useSyncExternalStore(dualSenseHid.subscribe, dualSenseHid.getStatus, dualSenseHid.getStatus);
  const pads = useGamepads(wanted);
  const [supported, setSupported] = useState(false);
  const tx = useTranslations("hud.dualSensePairPrompt");
  useEffect(() => {
    setSupported(dualSenseHid.supported());
  }, []);
  const seen = pads.some((p) => isDualSensePadId(p.id));
  const words = tx.markup("text", { b: (chunks) => chunks });
  useNotice(
    "dualsense-prompt",
    wanted && supported && seen && status.state !== "connected" && status.state !== "connecting",
    () => ({
      slot: "bottom",
      icon: <Icon name="controller" size="md" />,
      title: tx.rich("text", { b: voltB }),
      announce: words,
      actions: [
        // requestDevice needs this press's user activation, so it runs inside the handler
        { label: tx("pair"), onPress: () => void dualSenseHid.connect(), keepOpen: true },
        { label: tx("dismiss"), onPress: () => {} },
      ],
      once: DISMISSED_KEY,
    }),
    words,
  );
  return null;
}
