/**
 * Whether the racing line (and the track-edge lines) are drawn on the road now. They are the player's driving aids:
 * shown while they drive (and behind the loading screen, so the warm-up compiles them), never behind the menus, on a
 * league's broadcast feed, or in a replay, which is footage of the race and not the drive itself.
 */
export interface RacingLineView {
  /** The player's setting (Racing line, or the edge lines' own) */
  on: boolean;
  /** A league's broadcast feed (broadcast-feed.ts) */
  broadcastFeed: boolean;
  /** The app's phase: the line shows in "driving" and "loading" only */
  phase: string;
  /** An instant or full-race replay is on screen */
  replaying: boolean;
}

export function racingLineShown(view: RacingLineView): boolean {
  return view.on && !view.broadcastFeed && !view.replaying && (view.phase === "driving" || view.phase === "loading");
}
