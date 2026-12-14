/**
 * Where the game asks for support, for the Donate press counter (src/lib/support-press.ts, cloudflare/api/support.ts):
 * the owner's page shows presses per place, so a place that never gets one can go.
 */
export const SUPPORT_PLACEMENTS = [
  /** The home page's Donate tile, which opens the tip popup */
  "home-tile",
  /** The support page's own Donate and Support monthly buttons */
  "support-page",
  /** The title menu's Donate */
  "title-menu",
  /** My own line in the note after a drive */
  "note",
  /** The support card after a race at the flag or a personal best */
  "support-card",
  /** The online race card while entered and waiting for the start */
  "waiting-room",
  /** The once-only line under a set-up wheel in Settings */
  "wheel-settings",
  /** The Supporter code beside the tip popup */
  "code-panel",
  /** The persistent footer link on the home page */
  "footer",
  /** The quiet support link in the Downloads tab and /download page */
  "downloads",
  /** The quiet support link in What's new */
  "whats-new",
] as const;
export type SupportPlacement = (typeof SUPPORT_PLACEMENTS)[number];

/** What a press opened: the one-off tip, monthly support, the support page, or the code copied */
export const SUPPORT_PRESS_KINDS = ["once", "monthly", "page", "copy"] as const;
export type SupportPressKind = (typeof SUPPORT_PRESS_KINDS)[number];

export const isSupportPlacement = (v: unknown): v is SupportPlacement => (SUPPORT_PLACEMENTS as readonly unknown[]).includes(v);
export const isSupportPressKind = (v: unknown): v is SupportPressKind => (SUPPORT_PRESS_KINDS as readonly unknown[]).includes(v);
