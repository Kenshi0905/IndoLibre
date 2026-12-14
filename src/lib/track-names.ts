/**
 * Lightweight circuit display-name lookup backed by `public/tracks/index.json` and `hosted-content.ts`.
 * Kept free of `three`, `track-data.ts`, and `src/lib/sim/` so non-3D pages (`/stats`, `/admin`) resolve
 * human-readable circuit names synchronously without pulling simulator code into their client bundles.
 */
import trackIndex from "../../public/tracks/index.json";
import { trackListed } from "@/lib/hosted-content";

interface TrackNameEntry {
  id: string;
  name: string;
  layout?: string;
  country: string;
  unlisted?: boolean;
}

/** An id the game no longer names ("yas_marina") as words ("Yas Marina") */
const idWords = (id: string): string =>
  id.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const LISTED_TRACK_ENTRIES: readonly TrackNameEntry[] = (trackIndex as TrackNameEntry[]).filter((t) =>
  trackListed(t.id),
);

/**
 * Number of visible (non-unlisted) layouts per venue (same name and country), matching `CIRCUIT_VENUES` / `venueOf`
 * in `src/lib/track-registry.ts`.
 */
const VENUE_LAYOUT_COUNTS = new Map<string, number>();
for (const t of LISTED_TRACK_ENTRIES) {
  if (t.unlisted) continue;
  const key = `${t.name}\0${t.country}`;
  VENUE_LAYOUT_COUNTS.set(key, (VENUE_LAYOUT_COUNTS.get(key) ?? 0) + 1);
}

const CIRCUIT_DISPLAY_NAMES = new Map<string, string>();
for (const t of LISTED_TRACK_ENTRIES) {
  const layouts = t.unlisted ? 1 : (VENUE_LAYOUT_COUNTS.get(`${t.name}\0${t.country}`) ?? 1);
  const label = layouts > 1 && t.layout ? `${t.name} · ${t.layout}` : t.name;
  CIRCUIT_DISPLAY_NAMES.set(t.id, label);
}

/**
 * Human-readable circuit name for a track ID: `${name} · ${layout}` when the listed venue has more than one layout,
 * otherwise `name`, falling back to `idWords(id)` for retired or unknown IDs.
 */
export function circuitDisplayName(id: string): string {
  return CIRCUIT_DISPLAY_NAMES.get(id) ?? idWords(id);
}
