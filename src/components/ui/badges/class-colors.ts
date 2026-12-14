import type { PaletteColor } from "../Badge";
import type { VehicleClassId } from "@/lib/cars/vehicle-class";

/** Car classes, by the code shown on the tag */
export type CarClassCode = "openWheel" | "gt3" | "hypercar" | "proto" | "stock" | "classic" | "road" | "formulaStudent";

/**
 * The one table of class colours (a data palette, so not the tones). Volt is the player's, so no class wears it.
 * The registry's class ids map onto these codes at the call site.
 */
export const CLASS_COLORS: Record<CarClassCode, { label: string; color: PaletteColor }> = {
  openWheel: { label: "Open-wheel", color: "pink" },
  gt3: { label: "GT", color: "cyan" },
  hypercar: { label: "Hypercar", color: "azure" },
  proto: { label: "Proto", color: "purple" },
  stock: { label: "Stock Car", color: "crimson" },
  classic: { label: "Classic", color: "lemon" },
  road: { label: "Road", color: "amber" },
  formulaStudent: { label: "Formula Student", color: "green" },
};

/** The tag code of each registry class (the registry's `CarClassId` and `VehicleClassId` are the same ids) */
export const CLASS_CODE: Readonly<Record<VehicleClassId, CarClassCode>> = {
  f1: "openWheel",
  gt3: "gt3",
  hypercar: "hypercar",
  proto: "proto",
  stock: "stock",
  classic: "classic",
  road: "road",
  fs: "formulaStudent",
};

/** Whether a class's cars are open-cockpit single-seaters (wings and a floor, no bodywork round the wheels) */
export const isOpenWheelCode = (code: CarClassCode): boolean => code === "openWheel" || code === "formulaStudent";
