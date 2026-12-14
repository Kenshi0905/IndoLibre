/**
 * A private room's racing line rule over the player's own settings: the host sets it with the room's rules (wire.ts
 * `MpRaceRules.racingLine`) to each player's own choice (the default), off for everyone, or the braking zones only.
 *
 * Like a race's rules (session-rules.ts), it lies over the player's own settings for as long as they are in the room and
 * is never written into them: the racing line's switch, what it shows and the edge lines' colour are the room's while it
 * holds them (the settings and the pause menu say so, and edits to them are refused), and the player's own are back as
 * they were once out of the room. The rest of the line's look (length, opacity, colour, shape, warning) stays theirs.
 * Open races leave the line to each player.
 *
 * No React, no DOM: scripts/verify/verify-room-racing-line.ts checks it.
 */
import type { LobbySettings, MpRacingLineRule, RaceStartInfo, RoomKind } from "@/lib/net/wire";
import type { PlayerSettings } from "@/lib/settings/player-settings";

/** What decides the rule: the room the player is in (null: none) */
export interface RacingLineRoom {
  roomKind?: RoomKind;
  settings: Pick<LobbySettings, "rules">;
  /** The race under way: its start carries the rules it runs on */
  race?: Pick<RaceStartInfo, "rules"> | null;
}

/** The rule the player drives under: a private room's (its race's while one runs), else each player's own choice */
export function roomRacingLineRule(room: RacingLineRoom | null | undefined): MpRacingLineRule {
  // No protocol bump for it: the rule is advisory, and an older client ignores it (each player there keeps their own line)
  if (!room || room.roomKind === "public") return "player";
  return room.race?.rules?.racingLine ?? room.settings.rules?.racingLine ?? "player";
}

/** The rule holds the player's own choice (anything but 'player') */
export const racingLineHeld = (rule: MpRacingLineRule | null | undefined): rule is "off" | "zones" =>
  rule === "off" || rule === "zones";

/**
 * The settings the game draws by: the player's own with the room's rule over them. Off: no line, and the edge lines
 * white (their braking colour would be the line); braking zones only: the line on, showing the zones. `settings` itself
 * under each player's own choice
 */
export function withRoomRacingLine(settings: PlayerSettings, rule: MpRacingLineRule | null | undefined): PlayerSettings {
  if (rule === "off") {
    if (!settings.racingLine && settings.racingLineStyle.edgeColour === "white") return settings;
    return { ...settings, racingLine: false, racingLineStyle: { ...settings.racingLineStyle, edgeColour: "white" } };
  }
  if (rule === "zones") {
    if (settings.racingLine && settings.racingLineStyle.shows === "zones") return settings;
    return { ...settings, racingLine: true, racingLineStyle: { ...settings.racingLineStyle, shows: "zones" } };
  }
  return settings;
}

/**
 * `next` (an edit of the player's own settings) with what the room's rule holds kept as it was in `prev`: the line's
 * switch and what it shows, and under 'off' the edge lines' colour. `next` itself when nothing held moved
 */
export function holdRoomRacingLine(prev: PlayerSettings, next: PlayerSettings, rule: MpRacingLineRule | null | undefined): PlayerSettings {
  if (!racingLineHeld(rule) || prev === next) return next;
  const a = prev.racingLineStyle;
  const b = next.racingLineStyle;
  const holdSwitch = next.racingLine !== prev.racingLine;
  const holdShows = b.shows !== a.shows;
  const holdEdge = rule === "off" && b.edgeColour !== a.edgeColour;
  if (!holdSwitch && !holdShows && !holdEdge) return next;
  return {
    ...next,
    racingLine: prev.racingLine,
    racingLineStyle: { ...b, shows: a.shows, edgeColour: holdEdge ? a.edgeColour : b.edgeColour },
  };
}
