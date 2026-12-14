"use client";

import React, { useEffect, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { CameraMode } from "@/types/f1";
import { CAMERA_MODES } from "@/lib/render/camera-modes";
import { Icon } from "@/components/ui/icons/Icon";
import { notifications, notify } from "@/components/ui/notifications";

const SHOW_MS = 2200;
const FREE_SHOW_MS = 4600;
/** One message for every switch: it changes in place, its time starting again */
const ID = "camera";

export interface CameraToastProps {
  cameraMode: CameraMode;
  /** Only announce changes while on track or watching a replay (hidden in title/pause menus) */
  active: boolean;
  /** Printed label of the Free camera toggle key (e.g. "F7") */
  freeCameraKey?: string;
}

/**
 * The camera's new view for a moment when it changes on track and in replays, and the free camera's flight keys with
 * it: through the notification centre (docs/DESIGN.md §11), a compact line under the HUD's top centre, said to screen
 * readers by the centre's live region. Taken back at once when a menu, the seat panel, the podium or the pre-race show
 * comes up. Draws nothing itself.
 */
export function CameraToast({ cameraMode, active, freeCameraKey = "F7" }: CameraToastProps) {
  const prevMode = useRef<CameraMode>(cameraMode);
  const tx = useTranslations("hud.cameraToast");

  useEffect(() => {
    const prev = prevMode.current;
    prevMode.current = cameraMode;
    if (prev === cameraMode || !active) return;
    const spec = CAMERA_MODES[cameraMode];
    if (!spec) return;
    const coarsePointer = window.matchMedia?.("(pointer: coarse)").matches;
    const freeHint = cameraMode === "free" ? (coarsePointer ? tx("freeHintTouch") : tx("freeHintKeys", { key: freeCameraKey })) : null;
    notify({
      id: ID,
      tone: "neutral",
      icon: <Icon name="camera" size="md" />,
      // The flight keys under the view's name: on track the centre's compact line keeps no detail (a gap in the kit)
      title: freeHint ? (
        <span className="flex flex-col whitespace-normal">
          <span>{spec.label}</span>
          <span className="lc-mono text-[11px] font-normal text-lc-fog">{freeHint}</span>
        </span>
      ) : (
        spec.label
      ),
      announce: freeHint ? `${spec.label}. ${freeHint}` : spec.label,
      duration: cameraMode === "free" ? FREE_SHOW_MS : SHOW_MS,
      driving: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- said for a change of view, in the words of that moment
  }, [cameraMode, active]);

  // Gone at once when leaving the track for a menu
  useEffect(() => {
    if (!active) notifications.dismiss(ID);
  }, [active]);
  useEffect(() => () => notifications.dismiss(ID), []);

  return null;
}
