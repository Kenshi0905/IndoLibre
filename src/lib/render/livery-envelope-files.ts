import type { F1AtlasCarId } from "@/types/f1";

/** Each F1 body's baked envelope for the unfolded livery layout, under `public/` (scripts/cars/build-livery-envelopes.ts) */
export const F1_UNFOLD_ENVELOPE_FILES: Readonly<Record<F1AtlasCarId, string>> = {
  lc26: "cars/f12026/model/f12026-livery-envelope.bin",
  lc25: "cars/lc25/model/lc25-livery-envelope.bin",
};
