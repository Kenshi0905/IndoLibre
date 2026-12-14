/**
 * What of race control's notices at the top centre the player has asked to see (Settings > Display > HUD):
 *
 * - `hud.noticeSize`: "compact" draws each notice as one slim line (a size smaller, no detail line under it), the
 *   default on a phone-sized screen, where the notices sit over the road ahead.
 * - `hud.raceMessages`: "penalties" hides what only informs: a yellow flag and its "Track clear", the green flag,
 *   "no further action", the lapped car ahead, and the plain off-track / under-review state. What costs the player
 *   something, or asks something of them, always shows: a penalty (a disqualification is one), a warning (its strikes
 *   with it), a deleted lap, a contact under investigation, a retirement, the blue flag, a place still owed back, the
 *   Virtual Safety Car's delta, and race control's own word to the player (`info`: online, a race director's
 *   message, "ghosted", "penalty served").
 *
 * Pure: the banners (RaceControlBanner, RaceIncidentFeed) and scripts/verify/verify-race-notices.ts read the same rules.
 */
import type { RaceControlFeedMessage, TrackLimitsStatus } from "@/types/f1";
import type { HudSettings } from "@/lib/settings/player-settings";

export type RaceMessagesMode = HudSettings["raceMessages"];

/** Whether the notices draw compact: the player's setting, and without settings (the HUD test page) a phone's screen */
export function noticesCompact(hud: Pick<HudSettings, "noticeSize"> | undefined, phone: boolean): boolean {
  return hud ? hud.noticeSize === "compact" : phone;
}

type FeedKind = RaceControlFeedMessage["kind"];

/** The feed's calls that stay under "Penalties only" */
const FEED_KEPT: ReadonlySet<FeedKind> = new Set<FeedKind>(["penalty", "warning", "investigation", "retired", "info"]);

/** Whether a call of race control's feed shows */
export function feedMessageShown(kind: FeedKind, mode: RaceMessagesMode): boolean {
  return mode === "all" || FEED_KEPT.has(kind);
}

/**
 * The newest call of the feed (newest first) that shows: filtered before the first is taken, so a "Track clear" on top
 * never hides the penalty under it
 */
export function firstFeedMessage(messages: readonly RaceControlFeedMessage[] | undefined, mode: RaceMessagesMode): RaceControlFeedMessage | undefined {
  if (!messages) return undefined;
  if (mode === "all") return messages[0];
  for (const m of messages) if (FEED_KEPT.has(m.kind)) return m;
  return undefined;
}

/** Whether a standing flag chip shows: the blue flag always (the player must let a car by) */
export function flagChipShown(flag: "blue" | "yellow" | "doubleYellow" | "lappedAhead", mode: RaceMessagesMode): boolean {
  return mode === "all" || flag === "blue";
}

type TrackLimitsCall = NonNullable<TrackLimitsStatus["message"]>["kind"];

/** Whether a track-limits decision shows: "cleared" and "no advantage" are the ones that cost nothing */
export function trackLimitsCallShown(kind: TrackLimitsCall, mode: RaceMessagesMode): boolean {
  return mode === "all" || (kind !== "cleared" && kind !== "no_advantage");
}

/** Whether the plain "Track limits · off track / under review" state shows (a place or time owed back always does) */
export function offTrackNoteShown(mode: RaceMessagesMode): boolean {
  return mode === "all";
}
