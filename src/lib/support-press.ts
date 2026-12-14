import { onlineUrl } from "@/lib/net/online-config";
import { readAnonymousUsage } from "@/lib/settings/interface-settings";
import type { SupportPlacement, SupportPressKind } from "@/lib/support-placements";

/**
 * Counts one press of a Donate, Support monthly or support page link (POST /api/support/press, support.ts): the place
 * and what it opened, nothing else, added to the day's count on the owner's page. Like the anonymous usage stats, it
 * stays home when "Share anonymous usage stats" is off. Sent as a beacon, so a press that leaves the page (a link in
 * this tab) still counts, and nothing waits on it.
 */
export function countSupportPress(placement: SupportPlacement, kind: SupportPressKind): void {
  try {
    if (!readAnonymousUsage()) return;
    const url = onlineUrl("/support/press");
    if (!url) return;
    // Plain text: no preflight, and a beacon may carry it to the API's own address
    const body = JSON.stringify({ placement, kind });
    if (navigator.sendBeacon?.(url, new Blob([body], { type: "text/plain" }))) return;
    void fetch(url, { method: "POST", body, keepalive: true, credentials: "omit", headers: { "Content-Type": "text/plain" } }).catch(() => undefined);
  } catch {
    // Storage or the network refused: one press not counted
  }
}
