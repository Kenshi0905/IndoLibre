"use client";
/**
 * Lazy-loaded static data chunks for the home page: circuit outlines (src/lib/home/circuit-outlines.json) and car
 * liveries (src/lib/home/car-liveries.json). Modeled on `useWhatsNewDays` (src/lib/whats-new-seen.ts), but only
 * fetched when `wanted` is true so first-time visitors who click Drive never download unused outline or livery chunks.
 */
import { useEffect, useState } from "react";
import type { HomeLivery } from "@/components/home/home-data";
import { withBasePath } from "@/lib/base-path";
import type { LapOutline } from "@/lib/home/lap-outline";

let cachedOutlines: Record<string, LapOutline> | null = null;
let outlinesPromise: Promise<Record<string, LapOutline>> | null = null;

/** All circuit outlines as a separate chunk, loaded once per page (a failed load is retried on next demand) */
function loadCircuitOutlines(): Promise<Record<string, LapOutline>> {
  if (!outlinesPromise) {
    outlinesPromise = import("@/lib/home/circuit-outlines.json").then((m) => {
      cachedOutlines = m.default as unknown as Record<string, LapOutline>;
      return cachedOutlines;
    });
    outlinesPromise.catch(() => {
      outlinesPromise = null;
    });
  }
  return outlinesPromise;
}

/**
 * Loads the full circuit outlines map on demand (when the Circuits tab is open or a returning visitor has a
 * non-default track selected). Returns null until the chunk arrives.
 */
export function useCircuitOutlines(wanted: boolean): Record<string, LapOutline> | null {
  const [outlines, setOutlines] = useState<Record<string, LapOutline> | null>(() => cachedOutlines);
  useEffect(() => {
    if (!wanted || outlines) return;
    let live = true;
    void loadCircuitOutlines().then(
      (d) => live && setOutlines(d),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [wanted, outlines]);
  return outlines;
}

let cachedLiveries: Record<string, readonly HomeLivery[]> | null = null;
let liveriesPromise: Promise<Record<string, readonly HomeLivery[]>> | null = null;

/** All car liveries as a separate chunk, loaded once per page (a failed load is retried on next demand) */
function loadCarLiveries(): Promise<Record<string, readonly HomeLivery[]>> {
  if (!liveriesPromise) {
    liveriesPromise = import("@/lib/home/car-liveries.json").then((m) => {
      const raw = m.default as unknown as Record<string, readonly HomeLivery[]>;
      const mapped: Record<string, readonly HomeLivery[]> = {};
      for (const [carId, list] of Object.entries(raw)) {
        mapped[carId] = list.map((liv) => ({
          ...liv,
          thumb: liv.thumb ? withBasePath(liv.thumb) : null,
        }));
      }
      cachedLiveries = mapped;
      return cachedLiveries;
    });
    liveriesPromise.catch(() => {
      liveriesPromise = null;
    });
  }
  return liveriesPromise;
}

/**
 * Loads the full car liveries map on demand (when the Cars tab is open or a returning visitor has a non-default
 * livery or skin saved for the active car). Returns null until the chunk arrives.
 */
export function useCarLiveries(wanted: boolean): Record<string, readonly HomeLivery[]> | null {
  const [liveries, setLiveries] = useState<Record<string, readonly HomeLivery[]> | null>(() => cachedLiveries);
  useEffect(() => {
    if (!wanted || liveries) return;
    let live = true;
    void loadCarLiveries().then(
      (d) => live && setLiveries(d),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [wanted, liveries]);
  return liveries;
}
