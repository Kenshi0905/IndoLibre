/**
 * Whether this browser can give a wheel force feedback at all, so the wheel setup and a one-time notice can say so
 * plainly. Force feedback reaches the wheel over WebHID (webhid-ffb.ts), which only desktop Chromium browsers have
 * (Chrome, Edge, Opera; not Firefox, Safari or any browser on Android or iOS) and only on a secure page (https,
 * localhost, 127.0.0.1), or through the Windows bridge (`npm run ffb`), which normal players don't run. Decided by
 * feature, never by user agent: the user agent only names the browser in the words.
 */
import { isLikelyWheel, isWheelId, type PadLike } from "./device-input";

/** Why force feedback can't work here: no WebHID in this browser, or a page that isn't secure (WebHID is hidden there) */
export type FfbBrowserBlock = "noWebHid" | "insecure";

export interface FfbBrowserEnv {
  /** `navigator.hid` exists */
  hasHid: boolean;
  /** `isSecureContext` (true where the browser doesn't say) */
  secure: boolean;
  /** The local bridge is connected: it drives the wheel whatever the browser */
  bridgeConnected: boolean;
}

/** Null when force feedback can work: WebHID on a secure page, or the bridge connected */
export function ffbBrowserBlock(env: FfbBrowserEnv): FfbBrowserBlock | null {
  if (env.bridgeConnected) return null;
  // Chrome leaves `navigator.hid` out of an insecure page, so check that first: there "use Chrome" would be wrong
  if (!env.secure) return "insecure";
  return env.hasHid ? null : "noWebHid";
}

/** This page's WebHID facts (no bridge: the caller adds wheelFfb's status) */
export function readFfbBrowserEnv(bridgeConnected: boolean): FfbBrowserEnv {
  const hasHid = typeof navigator !== "undefined" && "hid" in navigator && Boolean((navigator as { hid?: unknown }).hid);
  const secure = typeof globalThis.isSecureContext === "boolean" ? globalThis.isSecureContext : true;
  return { hasHid, secure, bridgeConnected };
}

/** The browser's name for the words, from its user agent; null when it isn't one players should be told about by name */
export function ffbBrowserName(userAgent: string): "Firefox" | "Safari" | null {
  if (/Firefox\/|FxiOS\//.test(userAgent)) return "Firefox";
  // Every Chromium says "Safari" too, and iOS browsers say CriOS / EdgiOS: only Apple's own Safari is named
  if (/Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|CriOS\/|EdgiOS\/|Edg\/|OPR\/|SamsungBrowser\//.test(userAgent)) {
    return "Safari";
  }
  return null;
}

/** Pads' names: a controller with a non-standard mapping (common in Firefox) is not taken for a wheel */
const PAD_NAME = /045e|xbox|xinput|054c|playstation|dualsense|dualshock|wireless controller|gamepad|controller|joy-?con|8bitdo/i;

/** A wheel for the notice: stricter than isLikelyWheel, so pad players never see it */
export function isWheelForNotice(pad: Pick<PadLike, "id" | "mapping">): boolean {
  if (!isLikelyWheel(pad)) return false;
  return isWheelId(pad.id) || !PAD_NAME.test(pad.id);
}
