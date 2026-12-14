"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import type { MusicPool } from "@/lib/audio/music-catalog";
import { drsBeeps, drsCloseCue, kerbVolume, masterVolume, menuMusic, musicOn, musicTrackRows, mute, raceMusic, raceMusicOn, replayMusic, shiftBeep, spotterOn, spotterRadio, spotterVoice, spotterVolume, uiSoundOn, uiSoundSet, uiSoundVolume } from "../defs";
import { SettingsCard } from "../fields";

/** The pools listed track by track (the pre-race show's cue has the show's own switch in Display) */
type ListedPool = Exclude<MusicPool, "show">;
const POOLS: readonly ListedPool[] = ["menu", "race", "results"];
const TRACK_ROWS = Object.fromEntries(POOLS.map((p) => [p, musicTrackRows(p)])) as Record<ListedPool, ReturnType<typeof musicTrackRows>>;
const POOL_TITLE = { menu: "menuTracks", race: "raceTracks", results: "resultsTracks" } as const satisfies Record<ListedPool, string>;

/**
 * Settings > Audio: one master volume for every sound, the kerbs' own level, a saved mute, the music's level in each
 * part of the game (and, in Advanced, a switch per track), and the cockpit cues
 */
export function AudioPane() {
  const tx = useTranslations("settings.audio");
  return (
    <>
      <SettingsCard title={tx("sound")} rows={[masterVolume, kerbVolume, spotterVolume, mute]} first />
      <SettingsCard title={tx("interfaceSound")} rows={[uiSoundOn, uiSoundSet, uiSoundVolume]} />
      {/* Where the music comes from, for players who stream (CREDITS.md, music-catalog.ts: every piece CC0 or public domain) */}
      <SettingsCard title={tx("music")} description={tx("musicSource")} rows={[musicOn, menuMusic, raceMusicOn, raceMusic, replayMusic]} />
      {POOLS.map((pool) => (
        <SettingsCard key={pool} title={tx(POOL_TITLE[pool])} rows={TRACK_ROWS[pool]} />
      ))}
      <SettingsCard title={tx("cockpitCues")} rows={[drsBeeps, drsCloseCue, shiftBeep, spotterOn, spotterVoice, spotterRadio]} />
    </>
  );
}
