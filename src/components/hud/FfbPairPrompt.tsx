"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { webHidFfb, wheelFfb } from "@/lib/input/wheel-ffb";
import { useNotice, wrapping } from "@/components/ShellNotifications";
import { Icon } from "@/components/ui/icons/Icon";

/** How long the notice stays when the player drives off with the wheel unpaired (ms) */
const DRIVING_NOTICE_MS = 10_000;

/** The notice while driving is said once per page load */
let drivingNoticeSaid = false;

/**
 * Asks once for the click browser force feedback needs. Wheel auto-setup switches it on, but the browser only lets a
 * page open a wheel from inside a click, so without this the wheel stays silent and nothing says why. Shown while
 * browser force feedback is wanted, a wheel is bound and none is paired: as a prompt with Connect on the title and in
 * the pause menu (`wanted`), and while driving (`driving`) as a short notice that points there, once per page load,
 * since a wheel player has no hand on the mouse and players drove whole sessions without noticing the force
 * feedback was off. Both through the notification centre: the prompt in its bottom slot, the notice a compact line at
 * the top on track.
 */
export function FfbPairPrompt({ wanted, driving = false }: { wanted: boolean; driving?: boolean }) {
  const status = useSyncExternalStore(webHidFfb.subscribe, webHidFfb.getStatus, webHidFfb.getStatus);
  const bridge = useSyncExternalStore(wheelFfb.subscribe, wheelFfb.getStatus, wheelFfb.getStatus);
  const [dismissed, setDismissed] = useState(false);
  const [noticeNow, setNoticeNow] = useState(false);
  const tx = useTranslations("hud.ffbPairPrompt");
  // With the browser's wheel unpaired the native bridge gives the force feedback when it runs: then the wheel has it
  const bridgeDriving = bridge.connection === "connected" && bridge.device !== null && bridge.error === null;
  const unpaired = status.state === "idle" && !bridgeDriving;
  useEffect(() => {
    if (!driving || !unpaired || dismissed || drivingNoticeSaid) return;
    drivingNoticeSaid = true;
    setNoticeNow(true);
  }, [driving, unpaired, dismissed]);
  // The pause (or the end of the drive) takes it back: the prompt with Connect is there instead
  useEffect(() => {
    if (!driving) setNoticeNow(false);
  }, [driving]);
  useNotice(
    "ffb-pair-driving",
    noticeNow && driving && unpaired,
    () => ({
      tone: "caution",
      title: wrapping(tx("driving")),
      announce: tx("driving"),
      duration: DRIVING_NOTICE_MS,
      driving: true,
      icon: <Icon name="wheel" size="md" />,
      // Its time up or swiped away: said, not again this page load (the drive taking it back is no answer)
      onDismiss: (reason) => {
        if (reason !== "program") setNoticeNow(false);
      },
    }),
    tx("driving"),
  );
  useNotice(
    "ffb-pair-prompt",
    wanted && !dismissed && unpaired,
    () => ({
      slot: "bottom",
      tone: "caution",
      icon: <Icon name="wheel" size="md" />,
      title: tx("text"),
      actions: [
        // requestDevice needs this press's user activation, so it runs inside the handler; the prompt goes once the
        // wheel is pairing, and stays if the player cancels the browser's list
        { label: tx("connect"), onPress: () => void webHidFfb.connect(), keepOpen: true },
        // Not offered again until the page is loaded again
        { label: tx("dismiss"), onPress: () => setDismissed(true) },
      ],
      // Esc or a swipe is a dismissal too, until the page is loaded again
      onDismiss: (reason) => {
        if (reason === "user" || reason === "swipe") setDismissed(true);
      },
    }),
    tx("text"),
  );
  return null;
}
