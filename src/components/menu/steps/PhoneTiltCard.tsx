"use client";

import React, { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { SettingsCard } from "@/components/settings/fields";
import { useSettingsEnv } from "@/components/settings/env";
import { phoneTilt, tiltDeadZone, tiltInvert, tiltLinearity, tiltRange } from "@/components/settings/defs";
import { TiltCalibration } from "@/components/settings/TiltCalibration";
import { isTouchDevice } from "@/lib/input/touch-input";

/**
 * Phone tilt, for a controller player on a phone (#399): with the phone clamped in a controller (Razer Kishi,
 * Backbone, GameSir), the phone's own tilt steers and the controller keeps the pedals and buttons (phone-tilt.ts).
 * Switched on, the card shows the tilt's settings (the touch tilt's own, shared) and the live meter with Re-centre.
 * Only on a touch screen: a desktop has no phone to tilt.
 */
export function PhoneTiltCard() {
  const { settings } = useSettingsEnv();
  const tx = useTranslations("setup.phoneTilt");
  // Read on the client only, so the first render matches the server's
  const [touchScreen, setTouchScreen] = useState(false);
  useEffect(() => setTouchScreen(isTouchDevice()), []);
  if (!touchScreen) return null;
  const on = settings.padTuning.phoneTilt;
  return (
    <SettingsCard
      title={tx("title")}
      description={tx("description")}
      rows={on ? [phoneTilt, tiltRange, tiltLinearity, tiltDeadZone, tiltInvert] : [phoneTilt]}
    >
      {on ? <TiltCalibration /> : null}
    </SettingsCard>
  );
}
