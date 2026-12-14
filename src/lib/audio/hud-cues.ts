/**
 * Short HUD tones the layout asks for (the GT-Like layout's fastest-sector chimes and start countdown) and the
 * session plays through the car's audio (CarAudio.cue: synthesised, through the master gain, so mute and pause
 * apply). The layout only names the cue; the session decides whether anything is heard (driving, not a replay or the
 * menus), so a HUD drawn in the menus' preview or the layout editor stays silent.
 */

export type HudCue = "sector_pb" | "sector_best" | "lap_pb" | "lap_best" | "count_pip" | "count_go";

type Sink = (cue: HudCue) => void;

let sink: Sink | null = null;

/** The session's player for the HUD's cues; returns the call that takes it away again */
export function setHudCueSink(next: Sink): () => void {
  sink = next;
  return () => {
    if (sink === next) sink = null;
  };
}

/** Ask for a cue: heard where a session is driving, nothing otherwise */
export function playHudCue(cue: HudCue): void {
  sink?.(cue);
}
