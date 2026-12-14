"use client";

import React, { useEffect, useRef } from "react";
import type { NowPlaying } from "@/lib/audio/bgm-controller";
import { Icon } from "@/components/ui/icons/Icon";
import { notifications, notify } from "@/components/ui/notifications";

/** How long each track's card stays (ms) */
const SHOW_MS = 4000;
/** How long a track waits for a place (a full stack) before it goes unannounced (ms) */
const WAIT_MS = 2000;
/** One message for the music: a newer track takes the place of the last (in place, not counted as a repeat) */
const ID = "now-playing";

/**
 * The music's new track for four seconds: the title, and the composer under it. Each track once (a track picked up
 * again after the grid or a circuit change keeps its announcement); over the menus too. Through the notification centre
 * (docs/DESIGN.md §11) as a low-priority toast: it never waits long for a place and never pushes another message
 * out. On track it is the compact line under the HUD's top row; in Career it goes unannounced, and a card already up as
 * Career opens goes with it. Draws nothing itself.
 */
export function NowPlayingToast({ nowPlaying }: { nowPlaying: NowPlaying | null }) {
  const lastSeq = useRef(0);
  // Career opening (CareerScreen sets <html data-career-open> while it is mounted) takes a card that is up with it
  useEffect(() => {
    const root = document.documentElement;
    const watch = new MutationObserver(() => {
      if (root.hasAttribute("data-career-open")) notifications.dismiss(ID, "program");
    });
    watch.observe(root, { attributes: true, attributeFilter: ["data-career-open"] });
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    if (!nowPlaying || nowPlaying.seq <= lastSeq.current) return;
    lastSeq.current = nowPlaying.seq;
    // Career has its own music screen
    if (document.documentElement.hasAttribute("data-career-open")) return;
    notify({
      id: ID,
      priority: "low",
      tone: "neutral",
      icon: <Icon name="music" size="md" />,
      title: nowPlaying.title,
      detail: nowPlaying.composer || undefined,
      duration: SHOW_MS,
      // On track too, as the compact line: low priority alone would keep it off the drive
      driving: true,
      // Said as it comes or not at all: a track that waited long would be old news
      ttl: WAIT_MS,
    });
  }, [nowPlaying]);
  return null;
}
