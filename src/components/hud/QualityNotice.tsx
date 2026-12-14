"use client";

import React, { useEffect, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { Icon } from "@/components/ui/icons/Icon";
import { notifications, notify } from "@/components/ui/notifications";

/** How long the note stays up while driving (ms) */
const SHOWN_MS = 4000;
/** The graphics stepped down: said again only once this has passed since the last one went (drive-session.ts says it once a minute at most) */
const LOWERED_COOLDOWN_MS = 60_000;
/**
 * Still slow with every step taken: once per situation. The session says so again on each slow stretch, every few
 * seconds while it lasts, so it rests this long after it went (and the offer to cap after it was answered)
 */
const FLOOR_COOLDOWN_MS = 5 * 60_000;

const LOWERED = "quality-lowered";
const FLOOR = "quality-floor";
const CAP = "quality-cap";

/** `lowered`: the graphics stepped down; `floor`: the lowest step and still slow */
type Notice = { id: number; kind: "lowered" | "floor" };

/** Notes already said: the shell renders again many times with the same one */
const seen = new WeakSet<Notice>();

export interface QualityNoticeOptions {
  /** The frame rate cap now (0: none): at 30 or under there is nothing to offer */
  fpsCap: number;
  /** Sets the frame rate cap to 30 fps, as Settings > Display > Frame rate does */
  onCapTo30: () => void;
  /** On track: the note shows compact and the offer waits for the pause */
  driving: boolean;
}

/**
 * The automatic quality's notes, through the notification centre (docs/DESIGN.md §11):
 *
 * - "Graphics scaled down": a compact caution line on track for a few seconds, at most once a minute.
 * - "Low FPS": the same compact line on track, once per situation (it rests five minutes after it went, however often
 *   the session says it). With it comes the offer to cap the frame rate at 30 fps, which is a choice and so never shows
 *   on track: it waits for the pause menu (or the title, if the drive ends first), where "Cap to 30 fps" sets the
 *   frame rate setting. Capped at 30 or under, both go.
 */
export function useQualityNotice(notice: Notice | null, { fpsCap, onCapTo30, driving }: QualityNoticeOptions): void {
  const tx = useTranslations("hud.qualityNotice");
  const cap = useRef(onCapTo30);
  cap.current = onCapTo30;
  const onTrack = useRef(driving);
  onTrack.current = driving;
  const capped = fpsCap !== 0 && fpsCap <= 30;
  useEffect(() => {
    if (!notice || seen.has(notice)) return;
    seen.add(notice);
    const icon = <Icon name="graphics" size="md" />;
    const words = tx(notice.kind);
    // On track the compact line keeps to one line and cuts its end: these may run to two
    const title = <span className="whitespace-normal">{words}</span>;
    if (notice.kind === "lowered") {
      // Already up: left as it is (a repeat would hold it up and count it)
      if (!notifications.get(LOWERED)) {
        notify({ id: LOWERED, key: LOWERED, cooldownMs: LOWERED_COOLDOWN_MS, tone: "caution", icon, title, announce: words, duration: SHOWN_MS });
      }
      return;
    }
    if (capped) return;
    // Off the track the offer alone says it
    if (onTrack.current && !notifications.get(FLOOR)) {
      notify({ id: FLOOR, key: FLOOR, cooldownMs: FLOOR_COOLDOWN_MS, tone: "caution", icon, title, announce: words, duration: SHOWN_MS, driving: true });
    }
    if (!notifications.get(CAP)) {
      notify({
        id: CAP,
        key: CAP,
        cooldownMs: FLOOR_COOLDOWN_MS,
        tone: "caution",
        icon,
        title: words,
        actions: [{ label: tx("capTo30"), onPress: () => cap.current() }],
        dismissible: true,
        // A choice: never on track, where nothing is pressed
        driving: false,
      });
    }
  }, [notice, tx, capped]);
  // Capped meanwhile (here or in Settings): nothing left to offer
  useEffect(() => {
    if (!capped) return;
    notifications.dismiss(CAP);
    notifications.dismiss(FLOOR);
  }, [capped]);
  // Off the track the offer takes the line's place: one message, with its button
  useEffect(() => {
    if (!driving) notifications.dismiss(FLOOR);
  }, [driving]);
}

/**
 * Was the HUD's pill under the race-control notices. The notes are said through the notification centre now
 * (`useQualityNotice`, called by the shell, which can set the frame rate cap); the HUD's mount draws nothing.
 */
export function QualityNotice(_props: { notice: Notice | null }): null {
  return null;
}
