"use client";

import { useEffect } from "react";
// The switchboard only: the engine itself comes with a dynamic import once the sound is on (ui-sound-control.ts)
import {
  applyUiSoundSettings,
  playUiSound,
  setUiSoundMaster,
  uiSoundDebug,
  UI_SOUND_SET_IDS,
  type UiSoundDebug,
  type UiSoundSetId,
} from "@/lib/audio/ui-sound-control";
import { uiSoundListening, useUiSound } from "./useUiSound";

/** The game's audio settings the interface sound follows (PlayerSettings["audio"] fits) */
export interface UiSoundAudioSettings {
  uiSound: boolean;
  uiSoundSet: string;
  uiSoundVolume: number;
  /** The master volume and mute, which every sound answers to */
  volume: number;
  muted: boolean;
}

export interface UiSoundProps {
  /**
   * The menus may sound (default true). Pass false while driving: nothing then listens, so no cue can play under the
   * car. With the sound switched off in its settings nothing listens either way.
   */
  enabled?: boolean;
  /**
   * The game's audio settings, handed to the sound as they change (Settings > Audio saves them with the rest). The kit
   * leaves this out: its own switches save them.
   */
  audio?: UiSoundAudioSettings;
}

declare global {
  interface Window {
    /** The checks' handle on the interface sound (development builds and the kit only) */
    __lcUiSound?: { debug: () => UiSoundDebug & { listening: boolean }; play?: typeof playUiSound };
  }
}

/**
 * Installs the interface sound for the page it is mounted in (docs/DESIGN.md §12). Renders nothing. The kit mounts it;
 * the game shell mounts it once beside the menus, as `<UiSound enabled={inMenus} audio={settings.audio} />`.
 */
export function UiSound({ enabled = true, audio }: UiSoundProps) {
  const on = audio?.uiSound;
  const set = audio?.uiSoundSet;
  const volume = audio?.uiSoundVolume;
  const master = audio?.volume;
  const muted = audio?.muted;
  // Before the listeners' own effect, so they start (or not) on the game's settings
  useEffect(() => {
    if (on === undefined) return;
    setUiSoundMaster(master ?? 1, muted === true);
    applyUiSoundSettings({
      enabled: on,
      set: (UI_SOUND_SET_IDS as readonly string[]).includes(set ?? "") ? (set as UiSoundSetId) : undefined,
      volume,
    });
  }, [on, set, volume, master, muted]);
  useUiSound(enabled);
  useEffect(() => {
    if (process.env.NODE_ENV === "production" || window.__lcUiSound) return;
    window.__lcUiSound = { debug: () => ({ ...uiSoundDebug(), listening: uiSoundListening() }) };
    return () => {
      delete window.__lcUiSound;
    };
  }, []);
  return null;
}
