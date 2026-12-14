"use client";

import React, { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, SettingRow } from "@/components/ui";
import { TrackMeter } from "@/components/menu/steps/setup-ui";
import {
  currentSensorFrameAngle,
  readScreenTilt,
  requestTiltPermission,
  screenTiltDeg,
  tiltNeedsPermission,
  tiltSteerValue,
} from "@/lib/input/touch-input";
import { parseTiltZero, wrapDeg } from "@/lib/input/tilt-steer";
import { useSettingsEnv } from "./env";

/** With no reading in this long the meter says why: motion access to allow (iOS), or no sensor (ms) */
const QUIET_MS = 1500;

type Reading = "listening" | "live" | "allow" | "blocked" | "none";

/**
 * The screen's tilt, live (tilt-steer.ts screenTiltDeg, in tenths of a degree so the meter stays still at rest), the
 * first reading (straight ahead when none is saved, as when a drive starts), and what to say while there is none.
 * `listen` re-attaches the listener once motion access has been given.
 */
function useScreenTilt(listen: number): { deg: number | null; first: number | null; reading: Reading } {
  const [deg, setDeg] = useState<number | null>(null);
  const [first, setFirst] = useState<number | null>(null);
  const [reading, setReading] = useState<Reading>("listening");
  useEffect(() => {
    // Browsers only send tilt to a secure page (https, or localhost)
    if (!("DeviceOrientationEvent" in window) || !window.isSecureContext) {
      setReading("none");
      return;
    }
    let latest: number | null = null;
    let shown: number | null = null;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const rounded = latest === null ? null : Math.round(latest * 10) / 10;
      if (rounded !== shown) {
        shown = rounded;
        setDeg(rounded);
      }
    };
    const onReading = (ev: DeviceOrientationEvent) => {
      const d = screenTiltDeg(ev.beta, ev.gamma, currentSensorFrameAngle());
      if (d === null) return;
      if (latest === null) {
        setReading("live");
        setFirst((f) => f ?? d);
      }
      latest = d;
    };
    const quiet = window.setTimeout(() => {
      if (latest === null) setReading((r) => (r === "blocked" ? r : tiltNeedsPermission() ? "allow" : "none"));
    }, QUIET_MS);
    window.addEventListener("deviceorientation", onReading);
    raf = requestAnimationFrame(tick);
    return () => {
      window.clearTimeout(quiet);
      cancelAnimationFrame(raf);
      window.removeEventListener("deviceorientation", onReading);
    };
  }, [listen]);
  return { deg, first, reading };
}

/**
 * Settings > Controls > Touch > Tilt steering: the steering the screen's tilt gives right now, with the player's
 * straight ahead, range and invert, so a calibration can be seen working, and Recentre, which takes how the screen is
 * held as straight ahead and keeps it on this device. Recentre is a tap, so it also asks iOS for motion access.
 */
export function TiltCalibration() {
  const env = useSettingsEnv();
  const tx = useTranslations("settings.controls.tilt");
  const { touch } = env.settings;
  const [listen, setListen] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const { deg, first, reading } = useScreenTilt(listen);
  // With none saved, straight ahead is the first reading, as it is when a drive starts
  const zero = touch.tiltZeroDeg ?? first ?? 0;
  const steer = tiltSteerValue(deg, touch.tiltRangeDeg, {
    zeroDeg: zero,
    invert: touch.tiltInvert,
    deadZoneDeg: touch.tiltDeadZoneDeg,
    linearity: touch.tiltLinearity,
  });
  const fromStraight = deg === null ? null : Math.round(wrapDeg(deg - zero) * (touch.tiltInvert ? -1 : 1));

  const recentre = () => {
    if (busy) return;
    setBusy(true);
    // Asked inside the tap: iOS shows its motion prompt only then (the request goes out before the first await)
    void requestTiltPermission()
      .then((ok) => {
        setBlocked(!ok);
        if (!ok) return null;
        if (reading !== "live") setListen((n) => n + 1);
        return readScreenTilt();
      })
      .then((z) => {
        setBusy(false);
        if (z === null) return;
        env.update((s) => ({ ...s, touch: { ...s.touch, tiltZeroDeg: parseTiltZero(z) } }));
      });
  };

  const status = blocked
    ? tx("blocked")
    : reading === "allow"
      ? tx("allowMotion")
      : reading === "none"
        ? tx("noSensor")
        : null;
  return (
    <div className="flex flex-col gap-1">
      <div className="py-1">
        <TrackMeter
          label={tx("meter")}
          value={steer}
          detail={fromStraight === null ? "–" : `${fromStraight > 0 ? "+" : fromStraight < 0 ? "−" : ""}${Math.abs(fromStraight)}°`}
          color="var(--color-lc-info)"
          centered
        />
        {status ? <p className="lc-body pt-2 text-lc-dim">{status}</p> : null}
      </div>
      <SettingRow
        label={tx("straight")}
        hint={touch.tiltZeroDeg === null ? tx("hintAuto") : tx("hintSaved")}
        changed={touch.tiltZeroDeg !== null}
        onReset={() => env.update((s) => ({ ...s, touch: { ...s.touch, tiltZeroDeg: null } }))}
      >
        <Button size="sm" variant="secondary" onClick={recentre} disabled={busy}>
          {tx("recentre")}
        </Button>
      </SettingRow>
    </div>
  );
}
