import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HomeLivery } from "@/components/home/home-data";
import {
  carLiveryThumbUrl,
  carSkinSwatchBackground,
  carSkinThumbUrl,
  carTakesLivery,
  type CarDefinition,
  type CarId,
} from "@/lib/cars/car-registry";
import { REPO_CAR_IDS } from "@/lib/hosted-content";
import { LIVERY_CATEGORY_LABELS, liveriesForCar } from "@/lib/track-data";
import type { LiveryConfig } from "@/types/f1";

const F1_SWATCH = (liv: LiveryConfig): string =>
  liv.visual?.swatchCss ?? `linear-gradient(130deg, ${liv.primary} 0 52%, ${liv.accent} 52% 64%, ${liv.secondary} 64% 100%)`;

const F1_LIVERY_ORDER = ["house", "grid2026", "retro", "mod"] as const;

function rawVariantThumbOf(id: CarId, url: string): string | null {
  if (REPO_CAR_IDS.has(id) && !existsSync(join(process.cwd(), "public", url))) return null;
  return url;
}

/**
 * Builds the home page's livery records for a car (raw root-relative thumb paths, without basePath).
 * Server/script-only: client code loads the generated `src/lib/home/car-liveries.json` chunk instead so the game's
 * car and track registries stay out of the homepage bundle.
 */
export function homeLiveriesOf(c: CarDefinition): { liveryStore?: "settings" | "skin"; liveries: HomeLivery[] } {
  if (carTakesLivery(c.id)) {
    const available = liveriesForCar(c.id);
    const ordered = F1_LIVERY_ORDER.flatMap((cat) =>
      available
        .filter((liv) => (liv.category ?? "house") === cat)
        .map((liv) => ({
          id: liv.id,
          name: liv.name,
          detail: liv.team,
          group: LIVERY_CATEGORY_LABELS[cat],
          swatch: F1_SWATCH(liv),
          thumb: rawVariantThumbOf(c.id, liv.thumbUrl ?? carLiveryThumbUrl(c.id, liv.id)),
        })),
    );
    return { liveryStore: "settings", liveries: ordered };
  }
  if (c.skins && c.skins.length > 1) {
    return {
      liveryStore: "skin",
      liveries: c.skins.map((skin) => ({
        id: skin.id,
        name: skin.name,
        swatch: carSkinSwatchBackground(skin),
        thumb: rawVariantThumbOf(c.id, carSkinThumbUrl(c.id, skin.id)),
      })),
    };
  }
  return { liveries: [] };
}

/** Lightweight livery metadata serialized into `HomeData` without the full livery records */
export function homeLiveryMetaOf(c: CarDefinition): { liveryStore?: "settings" | "skin"; liveryCount: number } {
  const { liveryStore, liveries } = homeLiveriesOf(c);
  return { liveryStore, liveryCount: liveries.length };
}
