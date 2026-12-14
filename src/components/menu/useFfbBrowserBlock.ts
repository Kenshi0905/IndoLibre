"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { ffbBrowserBlock, ffbBrowserName, readFfbBrowserEnv, type FfbBrowserBlock } from "@/lib/input/ffb-browser";
import { wheelFfb } from "@/lib/input/wheel-ffb";

export interface FfbBrowserBlockInfo {
  block: FfbBrowserBlock;
  /** "Firefox" or "Safari" for the words, else null ("this browser") */
  browser: string | null;
}

/**
 * Why this browser can't give a wheel force feedback, or null when it can (WebHID on a secure page, or the bridge
 * connected). Null until mounted: the server can't tell, so nothing shows in the static page.
 */
export function useFfbBrowserBlock(): FfbBrowserBlockInfo | null {
  const bridge = useSyncExternalStore(wheelFfb.subscribe, wheelFfb.getStatus, wheelFfb.getStatus);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  const block = ffbBrowserBlock(readFfbBrowserEnv(bridge.connection === "connected"));
  return block ? { block, browser: ffbBrowserName(navigator.userAgent) } : null;
}
