import type { AeroSetupPreset } from "@/types/f1";
import type { AeroData } from "./f12026-car/F12026CarConfig";
import { Lut } from "./lut";

/** Speed the garage quotes an aero package's effect at (km/h) */
export const AERO_PACKAGE_QUOTE_KMH = 200;
/** Sea-level air (kg/m³) for the garage's numbers */
const QUOTE_AIR_DENSITY = 1.225;

/** Each package's wing angles against the car's own (deg): [front wing or splitter, rear wing] */
export type AeroPackagesDeg = Readonly<Record<AeroSetupPreset, readonly [number, number]>>;

export interface AeroPackageEffect {
  /** Downforce against Balanced (N, + = more) */
  downforceN: number;
  /** Drag against Balanced (N, + = more) */
  dragN: number;
}

/** True when the car's packages are all the same wings: it has one package, and the garage hides the choice */
export function hasOneAeroPackage(packagesDeg: AeroPackagesDeg): boolean {
  const [f, r] = packagesDeg.balanced;
  return (["low_downforce", "high_downforce"] as const).every((p) => packagesDeg[p][0] === f && packagesDeg[p][1] === r);
}

/**
 * What an aero package changes against Balanced at `speedKmh`, with the car at its static ride heights and the
 * player's wing steps (`trimDeg`) on top: the wings' own lift and drag at the package's angles, as the simulation
 * reads them (the rest of the car's aero is the same in every package).
 */
export function aeroPackageEffect(
  aero: AeroData,
  packagesDeg: AeroPackagesDeg,
  preset: AeroSetupPreset,
  trimDeg: { front: number; rear: number } = { front: 0, rear: 0 },
  speedKmh = AERO_PACKAGE_QUOTE_KMH
): AeroPackageEffect {
  const q = 0.5 * QUOTE_AIR_DENSITY * (speedKmh / 3.6) ** 2;
  // A ride-height map carries the floor and body's ground effect itself: the wings add their angle's lift alone
  const map = Boolean(aero.rhMap);
  const wings = aero.wings
    .filter((w) => w.name !== "VENTURI_FLOOR")
    .map((w) => {
      const h =
        w.heightRef === "front"
          ? aero.front_target_height
          : w.heightRef === "rear"
            ? aero.rear_target_height
            : 0.5 * (aero.front_target_height + aero.rear_target_height);
      return {
        w,
        cl: new Lut(w.lutAOA_CL),
        cd: new Lut(w.lutAOA_CD),
        ghCl: map ? 1 : new Lut(w.lutGH_CL_mult).evaluate(h),
        ghCd: map ? 1 : new Lut(w.lutGH_CD_mult).evaluate(h),
      };
    });
  const forces = (p: AeroSetupPreset) => {
    const [front, rear] = packagesDeg[p];
    let down = 0;
    let drag = 0;
    for (const { w, cl, cd, ghCl, ghCd } of wings) {
      const aoa = w.angleDeg + (w.name === "FRONT_WING" ? front + trimDeg.front : rear + trimDeg.rear);
      down += q * cl.evaluate(aoa) * ghCl * w.area;
      drag += q * cd.evaluate(aoa) * ghCd * w.area;
    }
    return { down, drag };
  };
  const a = forces(preset);
  const b = forces("balanced");
  return { downforceN: a.down - b.down, dragN: a.drag - b.drag };
}
