"use client";

import { useEffect, useState } from "react";
import { playerPad } from "@/lib/input/wheel-setup";
import { loadPlayerSettings, subscribePlayerSettings } from "@/lib/settings/player-settings";
import type { PadState } from "./useMenuNav";

/**
 * The device the menus name as the player's (wheel-setup.ts `playerPad`): the one bound to the steering, not the
 * first one the browser lists (a rim or button box often comes first, #11)
 */
export function usePlayerPad(pads: readonly PadState[]): PadState | undefined {
  const [steerPadId, setSteerPadId] = useState<string | null>(null);
  useEffect(() => {
    setSteerPadId(loadPlayerSettings().wheel.steer?.padId ?? null);
    return subscribePlayerSettings((s) => setSteerPadId(s.wheel.steer?.padId ?? null));
  }, []);
  return playerPad(pads, steerPadId);
}
