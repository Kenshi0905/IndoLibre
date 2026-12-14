import { existsSync } from "node:fs";
import { join } from "node:path";
import { whatsNewFingerprint, type HomeData, type HomeLivery, type HomeVenueHero, type WhatsNewDay } from "@/components/home/home-data";
import { withBasePath } from "@/lib/base-path";
import {
  CAR_CLASSES,
  CARS,
  anyCarForVehicle,
  carThumbUrl,
  type CarDefinition,
  type CarId,
} from "@/lib/cars/car-registry";
import { carBoardTag } from "@/lib/cars/board-tag";
import { VEHICLE_MODEL_IDS, type VehicleModelId } from "@/types/f1";
import { OFF_BOARD_VEHICLES } from "@/lib/sim/lap-types";
import { REPO_CAR_IDS, REPO_TRACK_IDS } from "@/lib/hosted-content";
import outlines from "@/lib/home/circuit-outlines.json";
import carLiveriesJson from "@/lib/home/car-liveries.json";
import whatsNewJson from "@/lib/home/whats-new.json";
import { homeLiveryMetaOf } from "@/lib/home/car-liveries-builder";
import type { LapOutline } from "@/lib/home/lap-outline";
import { carModelSource, carPermissionBy, trackModelSource, trackPermissionBy } from "@/lib/model-source";
import { moddersList } from "@/lib/modders";
import { pressPieces } from "@/lib/press";
import { homeQualityText } from "@/lib/home/quality";
import { CONTACT_EMAIL, REPO_URL } from "@/lib/site";
import { CIRCUIT_TYPE_LABELS, CIRCUIT_VENUES, DEFAULT_TRACK_ID, VENUE_HERO_WIDTHS, circuitModder, circuitType, venueHeroUrl } from "@/lib/track-registry";

/** Written by scripts/site/build-home-outlines.ts, so its shape is LapOutline's (JSON reads a tuple as an array) */
const OUTLINES = outlines as unknown as Record<string, LapOutline>;
/** Written by scripts/site/build-home-liveries.ts; checked here only to warn when stale */
const CAR_LIVERIES = carLiveriesJson as unknown as Record<string, HomeLivery[]>;

/**
 * A car's picture, or null when this copy has none. A repository car would keep its own in the repository, so a
 * missing file would mean there is no picture (there are none now); a hosted car's is served from the asset bucket, not
 * from this folder.
 */
function thumbOf(id: CarId): string | null {
  const url = carThumbUrl(id);
  if (REPO_CAR_IDS.has(id) && !existsSync(join(process.cwd(), "public", url))) return null;
  return withBasePath(url);
}

/**
 * A venue's scenic Drive-tile hero still, or null when this copy has none. A repository circuit would keep its own in
 * git (there are none now); hosted circuits serve theirs from the asset bucket (and fall back cleanly in VenueHero if
 * not yet uploaded).
 */
function venueHeroOf(venueId: string): HomeVenueHero | null {
  const full = venueHeroUrl(venueId, 1600);
  if (REPO_TRACK_IDS.has(venueId) && !existsSync(join(process.cwd(), "public", full))) return null;
  return {
    src: withBasePath(full),
    srcSet: VENUE_HERO_WIDTHS.map((w) => `${withBasePath(venueHeroUrl(venueId, w))} ${w}w`).join(", "),
  };
}

/**
 * The cars of each online board: the listed cars on it in menu order, else (a preview car, which a weekly challenge
 * may run) the one the game knows. The rigid-body model's old F1 board has no car and is left out, and so is a model
 * with no board at all (`OFF_BOARD_VEHICLES`).
 */
function boardCarsByVehicle(): Map<VehicleModelId, CarDefinition[]> {
  const byVehicle = new Map<VehicleModelId, CarDefinition[]>();
  for (const c of CARS) byVehicle.set(c.physics, [...(byVehicle.get(c.physics) ?? []), c]);
  for (const v of VEHICLE_MODEL_IDS) {
    const known = v === "f12026-car" || OFF_BOARD_VEHICLES.has(v) ? undefined : anyCarForVehicle(v);
    if (known && !byVehicle.has(v)) byVehicle.set(v, [known]);
  }
  return byVehicle;
}

/**
 * Builds the serialized `HomeData` prop for `HomeHub`.
 * Only the default layout's outline is serialized inline; all other circuit outlines and all car livery records are
 * lazy-loaded on demand from `circuit-outlines.json` and `car-liveries.json` (`useCircuitOutlines`, `useCarLiveries`).
 */
export function buildHomeData(): HomeData {
  const missingOutlines = CIRCUIT_VENUES.flatMap((v) => v.layouts.filter((t) => !OUTLINES[t.id]).map((t) => t.id));
  if (missingOutlines.length) console.warn(`Home page: no outline for ${missingOutlines.join(", ")} (npm run home-outlines)`);

  const staleLiveries: string[] = [];
  const cars = CARS.map((c) => {
    const { liveryStore, liveryCount } = homeLiveryMetaOf(c);
    if (liveryCount > 0 && (CAR_LIVERIES[c.id]?.length ?? 0) !== liveryCount) staleLiveries.push(c.id);
    return {
      id: c.id,
      vehicle: c.physics,
      title: c.title,
      classTitle: CAR_CLASSES.find((k) => k.id === c.classId)?.title ?? "",
      classId: c.classId,
      year: c.year,
      quality: c.quality,
      thumb: thumbOf(c.id),
      liveryStore,
      liveryCount,
      source: carModelSource(c),
      permissionBy: carPermissionBy(c),
    };
  });
  if (staleLiveries.length) console.warn(`Home page: stale liveries for ${staleLiveries.join(", ")} (npm run home-liveries)`);

  // The press page's articles and creators' videos together
  const pieces = pressPieces();
  const boardCarList = [...boardCarsByVehicle()];

  return {
    defaultTrackId: DEFAULT_TRACK_ID,
    defaultCarId: CARS[0].id,
    venues: CIRCUIT_VENUES.map((v) => ({
      id: v.id,
      name: v.name,
      country: v.country,
      types: [...new Set(v.layouts.map((t) => CIRCUIT_TYPE_LABELS[circuitType(t)]))],
      typeIds: [...new Set(v.layouts.map(circuitType))],
      modders: [...new Set(v.layouts.map(circuitModder))],
      layouts: v.layouts.map((t) => ({
        id: t.id,
        layout: t.layout,
        lengthM: t.lengthM,
        turns: t.turns,
        quality: t.quality,
        outline: t.id === DEFAULT_TRACK_ID ? (OUTLINES[t.id] ?? null) : null,
      })),
      hero: venueHeroOf(v.id),
      source: trackModelSource(v.layouts[0]),
      permissionBy: trackPermissionBy(v.layouts[0]),
    })),
    cars,
    qualityText: homeQualityText(),
    // Enough for the Press & media card's three rows once a piece posted on several platforms is one row
    coverage: pieces.slice(0, 9),
    coverageCount: pieces.length,
    contactEmail: CONTACT_EMAIL,
    repoUrl: REPO_URL,
    supportUrl: withBasePath("/support"),
    modders: moddersList(),
    boardCars: Object.fromEntries(VEHICLE_MODEL_IDS.map((v) => [v, carBoardTag(v)])),
    // A board two cars share is named for the first, with the other under it
    boardCarChoices: boardCarList.map(([id, [first, ...others]]) => ({
      id,
      label: first.title,
      ...(others.length ? { detail: `Shared with the ${others.map((c) => c.title).join(", ")}` } : {}),
    })),
    carTitles: Object.fromEntries(boardCarList.flatMap(([, list]) => list.map((c) => [c.id, c.title]))),
    whatsNewToken: whatsNewFingerprint(whatsNewJson as WhatsNewDay[]),
  };
}
