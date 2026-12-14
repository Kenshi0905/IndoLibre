import type { CameraModeSpec } from "./camera-modes";
import type { VirtualMirrorMode } from "@/lib/settings/player-settings";

/** What decides whether the HUD's rear-view mirror shows in the current view */
export interface VirtualMirrorScene {
  /** The view's own rule (`CameraModeSpec.virtualMirror`) */
  view: CameraModeSpec["virtualMirror"];
  /** The player's choice (Settings > Display > HUD, or the pause menu's HUD tab) */
  setting: VirtualMirrorMode;
  /** The car's own mirrors cover both sides and are on screen (a cockpit's wing mirrors) */
  carMirrorsCoverSides: boolean;
  /** A race is on: an AI race or an online race */
  racing: boolean;
  /** Other players driving the circuit (an online room's practice) */
  peersOnTrack: number;
}

/**
 * Whether the HUD mirror shows. Always: in every view near the car, chase views and cockpits included, even one whose
 * own mirrors cover the sides (a player who picks Always wants it there: #367, the LC26's cockpit). Auto: only with other cars
 * about (a race, or other players in the room; practice, the hotlap and qualifying are driven alone), in the views
 * whose own mirrors are off screen or missing (T-cam, shoulder, dash, nose, a cockpit whose mirrors don't cover the
 * sides), and in the chase views during a race, where the car's own mirrors are too small to read. Never in the views
 * far from the car (trackside TV, helicopter, free camera).
 */
export function virtualMirrorWanted(s: VirtualMirrorScene): boolean {
  if (s.setting === "off" || s.view === "never") return false;
  if (s.setting === "always") return true;
  const othersAbout = s.racing || s.peersOnTrack > 0;
  switch (s.view) {
    case "always":
      return othersAbout;
    case "noSideMirrors":
      return othersAbout && !s.carMirrorsCoverSides;
    case "onRequest":
      return s.racing;
  }
}
