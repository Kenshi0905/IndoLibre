import type { CarSkin } from "./car-registry";
import { LC_GT3_LIVERIES } from "@/lib/render/lc-gt3-livery-painter";

/**
 * The LC-GT3's liveries: first the factory white and teal the model is painted in (`skins[0]`), then the ones drawn
 * in code by `src/lib/render/lc-gt3-livery-painter.ts`, all LibreCorsa's own.
 */
export const LC_GT3_SKINS: readonly CarSkin[] = [
  {
    id: "lc_gt3_factory",
    name: "#3 LibreCorsa Factory",
    swatch: ["#e9ecef", "#007f8c", "#14171c"],
    useModelPaint: true,
  },
  ...LC_GT3_LIVERIES.map((l) => ({ id: l.id, name: l.name, swatch: l.swatch, procedural: l.id }) satisfies CarSkin),
];
