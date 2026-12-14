/**
 * Pure car display metadata shared by `src/lib/cars/car-registry.ts` and lightweight non-3D pages (`/stats`, `/admin`).
 * Kept free of `three`, `src/lib/sim/CarAudio.ts`, and all `src/lib/sim/` modules so display-name lookups never pull
 * 3D rendering or vehicle physics into client bundles.
 */
import type { VehicleModelId } from "@/types/f1";
import { carListed } from "@/lib/hosted-content";

export type BuiltInCarId =
  | "lc26"
  | "lc25"
  | "amg-gt3"
  | "bmw-m4-gt3"
  | "bmw-m6-gt3"
  | "mx5-gt4"
  | "aston-vantage-gte"
  | "porsche-911-rsr"
  | "ferrari-488-gte"
  | "nissan-gtr-gt1"
  | "lc-gt3"
  | "mtr-496r"
  | "zonda-c12r"
  | "ligier-jsp4"
  | "audi-r8-hit"
  | "oreca-07"
  | "vanwall-680"
  | "lc-lmdh"
  | "liana"
  | "nissan-r33-jgtc"
  | "nissan-r32-jtcc"
  | "bmw-m1-procar"
  | "vw-scirocco-gtx"
  | "chaparral-2d"
  | "chaparral-2d-67"
  | "porsche-934-rsr"
  | "copa-montana"
  | "f1-2007"
  | "cat04"
  | "ka100";

export interface CarDisplayMeta {
  readonly id: BuiltInCarId;
  readonly physics: VehicleModelId;
  readonly title: string;
  readonly preview?: boolean;
}

/**
 * Single source of truth for built-in car IDs, physics model IDs, display titles, and preview flags,
 * ordered identically to `BUILT_IN_CARS` in `src/lib/cars/car-registry.ts`.
 */
export const BUILT_IN_CAR_META: readonly CarDisplayMeta[] = [
  { id: "lc26", physics: "lc26", title: "LC26 Prototype" },
  { id: "lc25", physics: "lc25", title: "LC25 Prototype" },
  { id: "f1-2007", physics: "f1-2007", title: "F1 2007" },
  { id: "cat04", physics: "cat04", title: "ETSEIB Motorsport CAT04" },
  { id: "amg-gt3", physics: "amg-gt3", title: "Mercedes-AMG GT3 Evo" },
  { id: "bmw-m4-gt3", physics: "amg-gt3", title: "BMW M4 GT3 Evo" },
  { id: "bmw-m6-gt3", physics: "bmw-m6-gt3", title: "BMW M6 GT3" },
  { id: "mx5-gt4", physics: "mx5-gt4", title: "Mazda MX-5 NE GT4" },
  { id: "aston-vantage-gte", physics: "aston-vantage-gte", title: "Aston Martin V8 Vantage GTE" },
  { id: "porsche-911-rsr", physics: "porsche-911-rsr", title: "Porsche 911 RSR" },
  { id: "ferrari-488-gte", physics: "ferrari-488-gte", title: "Ferrari 488 GTE Evo" },
  { id: "nissan-gtr-gt1", physics: "nissan-gtr-gt1", title: "Nissan GT-R NISMO GT1" },
  { id: "lc-gt3", physics: "lc-gt3", title: "LC-GT3" },
  { id: "mtr-496r", physics: "mtr-496r", title: "MTRacing 496R" },
  { id: "zonda-c12r", physics: "zonda-c12r", title: "Pagani Zonda C12R" },
  { id: "ligier-jsp4", physics: "ligier-jsp4", title: "Ligier JS P4" },
  { id: "audi-r8-hit", physics: "audi-r8-hit", title: "Audi R8 Hypercar" },
  { id: "oreca-07", physics: "oreca-07", title: "Oreca 07" },
  { id: "vanwall-680", physics: "vanwall-680", title: "Vanwall Vandervell 680" },
  { id: "lc-lmdh", physics: "lc-lmdh", title: "LC-LMDH" },
  { id: "liana", physics: "liana", title: "Suzuki Liana 1.6" },
  { id: "nissan-r33-jgtc", physics: "nissan-r33-jgtc", title: "Nissan Skyline GT-R R33 JGTC" },
  { id: "nissan-r32-jtcc", physics: "nissan-r32-jtcc", title: "Nissan Skyline GT-R R32 JTCC" },
  { id: "bmw-m1-procar", physics: "bmw-m1-procar", title: "BMW M1 Procar" },
  { id: "vw-scirocco-gtx", physics: "vw-scirocco-gtx", title: "Volkswagen Scirocco GTX 16V" },
  { id: "chaparral-2d", physics: "chaparral-2d", title: "Chaparral 2D" },
  { id: "chaparral-2d-67", physics: "chaparral-2d-67", title: "Chaparral 2D 427" },
  { id: "porsche-934-rsr", physics: "porsche-934-rsr", title: "Porsche 934 Turbo RSR" },
  { id: "copa-montana", physics: "copa-montana", title: "Chevrolet Copa Montana" },
  { id: "ka100", physics: "ka100", title: "KA100 Kart", preview: true },
];

export const CAR_META_BY_ID: Readonly<Record<BuiltInCarId, CarDisplayMeta>> = Object.fromEntries(
  BUILT_IN_CAR_META.map((c) => [c.id, c]),
) as Readonly<Record<BuiltInCarId, CarDisplayMeta>>;

/** Listed non-preview cars, matching `CARS` in `src/lib/cars/car-registry.ts` */
const LISTED_CAR_META: readonly CarDisplayMeta[] = BUILT_IN_CAR_META.filter((c) => carListed(c.id) && !c.preview);

const CAR_DISPLAY_NAMES = new Map<string, string>();
for (const c of LISTED_CAR_META) {
  if (!CAR_DISPLAY_NAMES.has(c.physics)) {
    CAR_DISPLAY_NAMES.set(c.physics, c.title);
  }
}

/**
 * Human-readable car name for a vehicle physics ID: the title of the first listed non-preview car on that physics
 * model, falling back to the raw ID when unknown or unlisted.
 */
export function carDisplayName(physicsId: string): string {
  return CAR_DISPLAY_NAMES.get(physicsId) ?? physicsId;
}
