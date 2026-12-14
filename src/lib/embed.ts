/**
 * Another site showing the game in a frame. There, saves are kept apart from librecorsa.org (browsers partition a
 * framed page's storage by the site around it), full screen and wheels are often blocked, and the site's ads sit
 * around the game. /play answers with a card that sends the player to librecorsa.org (OfficialSiteGate), and the
 * other pages refuse frames outright (public/_headers).
 */

/** The game is in a frame, ours or anyone's (also read by the Install app button, which a frame can't use) */
export function isFramed(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/** What decides whether a frame is someone else's, as the browser reports it */
export type EmbedContext = {
  framed: boolean;
  /** This page's own origin and host name */
  origin: string;
  hostname: string;
  /** Every page around this one, nearest first (location.ancestorOrigins: Chromium and Safari; Firefox has none) */
  ancestorOrigins: readonly string[] | null;
};

/** Development and LAN testing: editor preview panes and test pages frame the dev server */
function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "::1") return true;
  const ip = host.split(".").map(Number);
  if (ip.length !== 4 || ip.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = ip;
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * True when a page of another site holds this one in a frame. A frame of a local or LAN dev server is fine, and so
 * is one inside pages of this same origin, when the browser lists them. Without that list (Firefox) every frame counts
 * as someone else's: the referrer can't stand in, since after the root page forwards a framed visit to /play it names
 * librecorsa.org itself, and no page of the site frames another.
 */
export function isForeignEmbed(ctx: EmbedContext): boolean {
  if (!ctx.framed || isLocalHost(ctx.hostname)) return false;
  if (!ctx.ancestorOrigins || ctx.ancestorOrigins.length === 0) return true;
  return ctx.ancestorOrigins.some((o) => o !== ctx.origin);
}

/** isForeignEmbed for the page this runs in */
export function inForeignEmbed(): boolean {
  if (typeof window === "undefined") return false;
  const ancestors = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  return isForeignEmbed({
    framed: isFramed(),
    origin: location.origin,
    hostname: location.hostname,
    ancestorOrigins: ancestors ? Array.from(ancestors) : null,
  });
}
