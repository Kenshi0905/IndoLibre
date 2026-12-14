"use client";

import React, { useEffect, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { Icon } from "@/components/ui/icons/Icon";
import { notifications, notify } from "@/components/ui/notifications";

const SHOW_MS = 1800;
/** One message for every change: it changes in place, its time starting again */
const ID = "drive-mode";

export interface DriveModeToastProps {
  /** The car's drive modes (`LiveTunerState.driveModes`), as its maker named them; none on a car without */
  modes?: readonly string[];
  /** The mode it is in */
  mode?: number;
  /** Only announce changes while driving (hidden in menus, the seat panel and the podium) */
  active: boolean;
}

/** The mode's name after what it is (a drive mode, an MPS preset, a preset just saved), on the compact line */
function say(label: string, name: string): void {
  notify({
    id: ID,
    tone: "neutral",
    icon: <Icon name="ers" size="md" />,
    title: (
      <>
        <span className="font-normal text-lc-fog">{label}</span> {name}
      </>
    ),
    announce: `${label}: ${name}`,
    duration: SHOW_MS,
    driving: true,
  });
}

/**
 * A hybrid's or an electric car's drive mode, named for a moment when it changes (the drive mode key, a controller's
 * button, the MFD's ERS dial), and an MPS preset picked or saved: through the notification centre (docs/DESIGN.md §11),
 * a compact line under the camera's on track, said to screen readers by the centre's live region. Draws nothing itself.
 */
export function DriveModeToast({ modes, mode, active }: DriveModeToastProps) {
  // The modes by their names: the telemetry may hand over a new list of the same car's modes each frame
  const car = modes?.join("\n") ?? "";
  const prev = useRef<{ car: string; mode?: number }>({ car, mode });
  const tx = useTranslations("hud.driveModeToast");

  useEffect(() => {
    const before = prev.current;
    prev.current = { car, mode };
    // A change of mode in the same car: not the car's first mode, nor another car's
    if (!active || !modes || modes.length < 2 || mode === undefined || before.car !== car || before.mode === mode) return;
    const name = modes[mode];
    if (!name) return;
    say(tx("label"), name);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `car` stands for `modes`
  }, [car, mode, active]);

  useEffect(() => {
    if (!active) return;
    const onPreset = (e: Event) => {
      const detail = (e as CustomEvent<{ name?: string; saved?: boolean }>).detail;
      if (!detail?.name) return;
      say(detail.saved ? tx("presetSaved") : tx("presetLabel"), detail.name);
    };
    window.addEventListener("lc:mps-preset", onPreset);
    return () => window.removeEventListener("lc:mps-preset", onPreset);
  }, [active, tx]);

  // Gone at once when leaving the drive for a menu
  useEffect(() => {
    if (!active) notifications.dismiss(ID);
  }, [active]);
  useEffect(() => () => notifications.dismiss(ID), []);

  return null;
}
