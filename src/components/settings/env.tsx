"use client";

import React, { createContext, useContext } from "react";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import type { CarId } from "@/lib/cars/car-registry";
import type { VehicleModelId } from "@/types/f1";
import type { MpRacingLineRule } from "@/lib/net/wire";
import type { SettingsCategory } from "./SettingsScreen";

/**
 * What every settings row reads and changes, shared by the Settings screen and first-run setup: the saved settings,
 * the one writer, and the few things that live outside the settings object (rumble, the car on track, VR, the seat).
 */
export interface SettingsEnv {
  settings: PlayerSettings;
  update: (fn: (prev: PlayerSettings) => PlayerSettings) => void;
  /**
   * A time trial on track holds the assists and the realism (time-trial-lock.ts): the words for why ("Fixed for the
   * Weekly Challenge"); null or absent when they are the player's to change
   */
  rulesFixed?: string | null;
  /**
   * A private room's racing line rule (room-racing-line.ts): anything but 'player' holds the line's switch and what it
   * shows ("Set by the room's host"); absent out of a room
   */
  racingLineRule?: MpRacingLineRule;
  /** Controller vibration, saved on its own key */
  rumble: boolean;
  onToggleRumble: () => void;
  /** The current car's steering lock (road-wheel degrees), for the countersteer sliders */
  steerLockDeg?: number;
  carId: CarId;
  vehicleModel: VehicleModelId;
  /** A car's name from its vehicle model id (the per-car force feedback list) */
  vehicleLabel?: (vehicle: string) => string;
  /** The car's own driver's-eye field of view (degrees) */
  carFovDeg?: number;
  vrSupported?: boolean;
  /** The session draws on WebGPU (Ultra): VR stays on WebGL, so it is not offered until the preset is High or lower */
  vrNeedsWebGL?: boolean;
  vrActive?: boolean;
  /** Ultra (beta) can be offered: a desktop with WebGPU whose WebGPU hasn't failed lately */
  ultraAvailable?: boolean;
  /**
   * What the Graphics tab says about the renderer, when it isn't the one the preset asks for: a switch to or from Ultra
   * waiting (with Switch now where the drive can restart on the other one), or Ultra drawn as High on WebGL because
   * WebGPU failed lately (with Try again). Null when the renderer is the one wanted
   */
  rendererStatus?: RendererStatus | null;
  onEnterVr?: () => void;
  /** What the automatic quality has lowered right now ("resolution 70%, car reflections off"); null with nothing */
  autoQualityLowered?: string | null;
  /** Claims a new name on the online board: null once it has taken, else why not */
  onRenameDriver?: (name: string) => Promise<string | null>;
  /** Closes the menus onto the seat panel (only while driving) */
  onOpenSeatPanel?: () => void;
  /**
   * Opens the live layout editor (the HUD's panels, and the touch controls where they are up) in place of Settings,
   * which comes back on `back` after (Display > HUD without one). Absent where there is no HUD to show, as in setup.
   */
  onEditHudLayout?: (back?: { category: SettingsCategory; tab: string }) => void;
  /** Opens first-run setup again */
  onRunSetup?: () => void;
  /** The driver key file, and the Save all file (settings and progress with the key, profile-file.ts), which Load reads too, and what the last try said */
  driverKey?: { onExport: () => void; onExportAll?: () => void; onImport: (file: File) => void; notice: string | null };
}

export type RendererStatus =
  | { kind: "toUltra" | "fromUltra"; onSwitchNow?: () => void }
  | { kind: "ultraOnWebGL"; onTryAgain: () => void };

const EnvContext = createContext<SettingsEnv | null>(null);

export const SettingsEnvProvider: React.FC<{ value: SettingsEnv; children: React.ReactNode }> = ({ value, children }) => (
  <EnvContext.Provider value={value}>{children}</EnvContext.Provider>
);

export function useSettingsEnv(): SettingsEnv {
  const env = useContext(EnvContext);
  if (!env) throw new Error("A settings row needs a SettingsEnvProvider above it");
  return env;
}
