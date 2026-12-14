/**
 * Pure vehicle-model -> car-class metadata shared by the Cloudflare Worker, the home page, and in-game UI.
 * Kept strictly free of simulator, audio, Three.js, and React imports so Workers and SSR stay lightweight.
 */
import type { VehicleModelId } from "@/types/f1";

export type VehicleClassId = "f1" | "gt3" | "hypercar" | "proto" | "stock" | "classic" | "road" | "fs";

export const VEHICLE_CLASS_IDS = ["f1", "gt3", "hypercar", "proto", "stock", "classic", "road", "fs"] as const satisfies readonly VehicleClassId[];

export const isVehicleClassId = (v: unknown): v is VehicleClassId =>
  typeof v === "string" && (VEHICLE_CLASS_IDS as readonly string[]).includes(v);

/** Palette token colour for each car class (matches src/components/ui/badges/class-colors.ts) */
export type VehicleClassColor = "pink" | "cyan" | "azure" | "purple" | "crimson" | "lemon" | "amber" | "green";

export interface VehicleClassMeta {
  id: VehicleClassId;
  /** Short tag for compact FL badges ("F1", "GT", "Hypercar", "Proto", "Stock", "Classic", "Road", "FS") */
  short: string;
  /** Readable class label for filters and section headers */
  label: string;
  color: VehicleClassColor;
}

export const VEHICLE_CLASS_META: Readonly<Record<VehicleClassId, VehicleClassMeta>> = {
  f1: { id: "f1", short: "F1", label: "Open-wheel", color: "pink" },
  gt3: { id: "gt3", short: "GT", label: "GT", color: "cyan" },
  hypercar: { id: "hypercar", short: "Hypercar", label: "Hypercar", color: "azure" },
  proto: { id: "proto", short: "Proto", label: "Prototypes", color: "purple" },
  stock: { id: "stock", short: "Stock", label: "Stock Car", color: "crimson" },
  classic: { id: "classic", short: "Classic", label: "Classic", color: "lemon" },
  road: { id: "road", short: "Road", label: "Road", color: "amber" },
  fs: { id: "fs", short: "FS", label: "Formula Student", color: "green" },
};

/** Typed over VehicleModelId so adding a new vehicle model fails to compile until its class is assigned */
export const VEHICLE_CLASS_OF: Readonly<Record<VehicleModelId, VehicleClassId>> = {
  lc26: "f1",
  lc25: "f1",
  "f12026-car": "f1",
  "amg-gt3": "gt3",
  "lc-gt3": "gt3",
  "bmw-m6-gt3": "gt3",
  "mx5-gt4": "gt3",
  "aston-vantage-gte": "gt3",
  "porsche-911-rsr": "gt3",
  "ferrari-488-gte": "gt3",
  "nissan-gtr-gt1": "gt3",
  "mtr-496r": "proto",
  "zonda-c12r": "proto",
  "ligier-jsp4": "proto",
  "audi-r8-hit": "hypercar",
  "oreca-07": "proto",
  "vanwall-680": "hypercar",
  "lc-lmdh": "hypercar",
  "nissan-r33-jgtc": "classic",
  "nissan-r32-jtcc": "classic",
  "bmw-m1-procar": "classic",
  "chaparral-2d": "classic",
  "chaparral-2d-67": "classic",
  "porsche-934-rsr": "classic",
  "copa-montana": "stock",
  "f1-2007": "f1",
  cat04: "fs",
  liana: "road",
  "vw-scirocco-gtx": "road",
  // A preview with no class of its own yet: the road class keeps GT sidewall branding off it. It is in no picker and
  // posts no laps (lap-types.ts OFF_BOARD_VEHICLES); a kart class needs the Worker's class list too
  ka100: "road",
};

/** Concise display name for each vehicle model, for badge tooltips, popovers and Hall of Fame */
export const VEHICLE_DISPLAY_NAME: Readonly<Record<VehicleModelId, string>> = {
  lc26: "Proto 26",
  lc25: "LC25 Proto",
  "f12026-car": "F1 Teams",
  "amg-gt3": "GT3",
  "lc-gt3": "LC-GT3",
  "bmw-m6-gt3": "BMW M6 GT3",
  "mx5-gt4": "Mazda MX-5 NE GT4",
  "aston-vantage-gte": "Aston Martin V8 Vantage GTE",
  "porsche-911-rsr": "Porsche 911 RSR",
  "ferrari-488-gte": "Ferrari 488 GTE Evo",
  "nissan-gtr-gt1": "Nissan GT-R NISMO GT1",
  "mtr-496r": "MTRacing 496R",
  "zonda-c12r": "Pagani Zonda C12R",
  "ligier-jsp4": "Ligier JS P4",
  "audi-r8-hit": "Audi R8 Hypercar",
  "oreca-07": "Oreca 07",
  "vanwall-680": "Vanwall Vandervell 680",
  "lc-lmdh": "LC-LMDH",
  "nissan-r33-jgtc": "Skyline R33 GT500",
  "nissan-r32-jtcc": "Skyline R32 Gr.A",
  "bmw-m1-procar": "BMW M1 Procar",
  "chaparral-2d": "Chaparral 2D '66",
  "chaparral-2d-67": "Chaparral 2D '67",
  "porsche-934-rsr": "Porsche 934 RSR",
  "copa-montana": "Chevrolet Copa Montana",
  "f1-2007": "F1 2007",
  cat04: "CAT04",
  liana: "Suzuki Liana",
  "vw-scirocco-gtx": "VW Scirocco GTX",
  ka100: "KA100 Kart",
};

export function vehicleClassOf(vehicle: string): VehicleClassId | null {
  return Object.prototype.hasOwnProperty.call(VEHICLE_CLASS_OF, vehicle)
    ? VEHICLE_CLASS_OF[vehicle as VehicleModelId]
    : null;
}

export function vehicleDisplayName(vehicle: string): string {
  return Object.prototype.hasOwnProperty.call(VEHICLE_DISPLAY_NAME, vehicle)
    ? VEHICLE_DISPLAY_NAME[vehicle as VehicleModelId]
    : vehicle;
}
