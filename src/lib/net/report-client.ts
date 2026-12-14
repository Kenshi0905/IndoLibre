/**
 * Sends a player's report of another driver (cloudflare/api/reports.ts): the race, who reported whom and why, and the
 * clip (report-clip.ts). The driver key goes in the body, never the URL: the server keeps only its SHA-256, for the
 * daily cap.
 */
import { storedSplitRaceId } from "./race-splits";
import { text as tx } from "@/lib/text";
import { getOrCreateDriverKey } from "./driver-key";
import { onlineUrl } from "./online-config";
import type { ReportClip, ReportReason } from "./report-clip";
import type { RaceStartInfo } from "./wire";

export interface ReportInput {
  start: RaceStartInfo;
  /** An open race (the race server's) rather than a private room's */
  open: boolean;
  reporter: { name: string; code: string };
  accused: { name: string; code: string };
  reason: ReportReason;
  text: string;
  /** Race time of the moment reported (s) */
  atS: number | null;
  clip: ReportClip | null;
}

/**
 * The race's id as the results keep it: an open race's "open-<start ms>-<index>" (results.ts), with "-s<n>" for its
 * Split n past the first (race-splits.ts), else the room's own
 */
export function reportRaceId(start: RaceStartInfo, open: boolean): string {
  const m = /^race(\d+)(?:s(\d{1,2}))?$/.exec(start.id);
  if (open && m) return storedSplitRaceId(Math.round(start.lightsStartHostMs), Number(m[1]), m[2] ? Number(m[2]) : 1);
  return start.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "room";
}

/** Null when the report went, else what went wrong (in the player's language where the server gave nothing) */
export async function sendReport(input: ReportInput): Promise<string | null> {
  const url = onlineUrl("/reports");
  if (!url) return tx("game.report.offline");
  if (!input.clip) return tx("game.report.noClip");
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      body: JSON.stringify({
        driverKey: getOrCreateDriverKey(),
        race: { id: reportRaceId(input.start, input.open), kind: input.open ? "open" : "room", trackId: input.start.trackId },
        reporter: input.reporter,
        accused: input.accused,
        reason: input.reason,
        text: input.text,
        atS: input.atS,
        clip: input.clip,
      }),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return typeof body?.error === "string" ? body.error : tx("game.report.failed");
  } catch {
    return tx("game.report.failed");
  }
}
