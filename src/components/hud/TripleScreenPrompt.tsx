"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { looksLikeTriple } from "@/lib/display/screen-layout";
import { useNotice, voltB } from "@/components/ShellNotifications";
import { Icon } from "@/components/ui/icons/Icon";

const DISMISSED_KEY = "librecorsa.triple-prompt";

/**
 * On a window the shape of three screens side by side (NVIDIA Surround, AMD Eyefinity, or a window stretched across
 * three) while the game still draws one picture across them: offers Settings > Display > Screens once, where each
 * screen gets its own view. "Not now" is remembered; choosing three screens ends it too. A prompt of the notification
 * centre's bottom slot, one at a time with the others there.
 */
export function TripleScreenPrompt({ wanted, onSetUp }: { wanted: boolean; onSetUp: () => void }) {
  const [wide, setWide] = useState(false);
  const tx = useTranslations("hud.tripleScreenPrompt");
  useEffect(() => {
    const read = () => setWide(looksLikeTriple(window.innerWidth, window.innerHeight));
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  const setUp = useRef(onSetUp);
  setUp.current = onSetUp;
  const words = tx.markup("text", { b: (chunks) => chunks });
  useNotice(
    "triple-prompt",
    wanted && wide,
    () => ({
      slot: "bottom",
      icon: <Icon name="display" size="md" />,
      title: tx.rich("text", { b: voltB }),
      announce: words,
      actions: [
        { label: tx("setUp"), onPress: () => setUp.current() },
        { label: tx("dismiss"), onPress: () => {} },
      ],
      // Remembered when answered
      once: DISMISSED_KEY,
    }),
    words,
  );
  return null;
}
