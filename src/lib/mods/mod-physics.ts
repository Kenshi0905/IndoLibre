import type { CarSimProfile } from "@/lib/sim/f12026-car/F12026CarSim";

/**
 * A mod car's own physics: a patch on one of the game's vehicle models (`physics.base` in mod.json), written as the
 * parts of that model's `CarSimProfile` it changes: its config (mass, engine, gearbox, aero, tyres, suspension…), its
 * electronics, its braking envelope and the rest. The game's one car simulation (F12026CarSim) runs it, on the page or
 * in the simulation worker, exactly as it runs the game's own cars. Its garage, AI and HUD are the base model's.
 *
 * The patch can only change what the base model has, value for value of the same kind: a number for a number, a list
 * for a list, an object merged key by key. A key the base hasn't got, or a value of another kind, is a problem named by
 * its path, so a typo never passes as a car that drives like the base. The exceptions are the simulation's optional
 * values (`OPTIONAL_PROFILE_KEYS`, `OPTIONAL_PATHS`: a launch rpm, a turbo, a second bump stop, a fuel tank's place, a
 * rear tyre's own values…), which a patch may add to a base without them, each checked for its shape. Numbers must be finite, and what the simulation
 * divides by (a mass, an inertia, the car's and the wheels' dimensions, a gear ratio, a limiter) stays above zero;
 * anything else may be zero (a part switched off) or negative (a position, a camber). Tables keep their shape: a
 * curve's points stay [x, y] pairs in rising x, a suspension point stays [x, y, z], a two-value range stays two values.
 *
 *   {
 *     "format": 1,
 *     "profile": {
 *       "config": { "chassis": { "totalMassKg": 1180 }, "engine": { "powerCurve": [[1000, 90], [7500, 420]] } },
 *       "turbo": true
 *     }
 *   }
 */

export const MOD_PHYSICS_FORMAT = 1;

/**
 * Top-level profile keys a patch may set even when the base model leaves them out (their defaults apply there): each
 * a rate, a ratio or a temperature the simulation divides by or scales with, so above zero
 */
const OPTIONAL_PROFILE_KEYS: ReadonlySet<string> = new Set([
  "understeerRadPerMs2",
  "fuelFlowKgS",
  "fuelLPerS1000Rpm",
  "steerRatio",
  "setupPressureRefC",
  "aiMaxKerbRiseM",
]);

/**
 * Optional values deeper in the config a patch may set though the base model leaves them out (the simulation's
 * defaults apply there), by path with a tyre compound's or an axle's name as `*`: each checked for its shape here, as
 * the base's own value would check it. A tyre compound's `rearOverride` is checked value for value against the
 * compound's own (front) values, in `mergeCompound`
 */
const positive = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v > 0;
const atLeast0 = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0;
const finiteNumber = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
type Check = (v: unknown) => boolean;
/** An object's check, carrying its optional fields' checks: a base with the object, short of one of them, takes it */
type ShapedCheck = Check & { readonly optional: Readonly<Record<string, Check>> };
const shaped = (keys: Record<string, Check>, optional: Record<string, Check> = {}): ShapedCheck =>
  Object.assign(
    (v: unknown): boolean =>
      isRecord(v) && Object.entries(keys).every(([k, ok]) => ok(v[k])) && Object.entries(v).every(([k, x]) => (keys[k] ?? optional[k])?.(x) ?? false),
    { optional },
  );
/** What a hybrid's delivery control may read (`DeliveryInput` in F12026CarConfig.ts) */
const DELIVERY_INPUTS: ReadonlySet<string> = new Set([
  "throttle",
  "brake",
  "gear",
  "speedKmh",
  "rpm",
  "slipRatioMax",
  "slipRatioAvg",
  "latG",
  "steer",
  "oversteer",
  "frontSlipAngleMax",
  "frontSlipAngleAvg",
  "rearSlipAngleMax",
  "rearSlipAngleAvg",
  "rearSpeedRatio",
  "none",
]);
/** A curve of [x, y] points, x rising, both finite, at most `max` of them */
const curve =
  (max: number) =>
  (v: unknown): boolean =>
    Array.isArray(v) && v.length > 1 && v.length <= max && isRisingCurve(v) && v.every((r) => finiteNumber((r as number[])[0]) && finiteNumber((r as number[])[1]));
/** A motor's delivery control (`DeliveryControl`): 1 to 16 stages, each limits' min at most its max */
const deliveryControl = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length >= 1 &&
  v.length <= 16 &&
  v.every(
    (st) =>
      shaped(
        {
          input: (x) => typeof x === "string" && DELIVERY_INPUTS.has(x),
          combine: (x) => x === "add" || x === "mult",
          lut: curve(64),
          min: finiteNumber,
          max: finiteNumber,
        },
        { filterS: positive },
      )(st) && (st as { min: number; max: number }).min <= (st as { min: number; max: number }).max,
  );
const driveMode = shaped(
  { name: (x) => typeof x === "string" && x.trim().length > 0 && x.length <= 40 },
  { crank: deliveryControl, axle: deliveryControl, engineChargeW: atLeast0, holdCharge: (x) => atLeast0(x) && (x as number) <= 1 },
);
/** A battery kept as Assetto Corsa keeps it (`ElectricDriveAccounting`) */
const driveAccounting = shaped(
  { crankDischargeS: positive, chargePerJ: atLeast0 },
  {
    axleDischargeS: positive,
    recovery: (x) => atLeast0(x) && (x as number) <= 1,
    brakeRearCorrectionNm: atLeast0,
    heatChargePerS: atLeast0,
    buttonOverride: (x) => typeof x === "boolean",
    brakeChargeOnly: (x) => typeof x === "boolean",
    aiButton: (x) => typeof x === "boolean",
  },
);
const turboData = shaped(
  { maxBoost: atLeast0, referenceRpm: positive, gamma: finiteNumber, spoolUpS: positive, spoolRefRpm: positive, spoolDownS: positive, displayMaxBoostBar: atLeast0 },
  { throttleInBoostLaw: (x) => typeof x === "boolean" },
);
const OPTIONAL_PATHS: ReadonlyMap<string, { ok: (v: unknown) => boolean; what: string }> = new Map([
  ["profile.config.clutch.launchRpm", { ok: positive, what: "an engine speed above 0 (rpm)" }],
  [
    "profile.config.engine.turbo",
    {
      ok: turboData,
      what: "a turbo: maxBoost, referenceRpm, gamma, spoolUpS, spoolRefRpm, spoolDownS, displayMaxBoostBar (times and speeds above 0), and throttleInBoostLaw (true or false) if it has one",
    },
  ],
  [
    "profile.config.engine.extraTurbos",
    {
      ok: (v) => Array.isArray(v) && v.length >= 1 && v.length <= 8 && v.every(turboData),
      what: "1 to 8 extra turbos, each with maxBoost, referenceRpm, gamma, spoolUpS, spoolRefRpm, spoolDownS, displayMaxBoostBar (times and speeds above 0), and throttleInBoostLaw if it has one",
    },
  ],
  [
    "profile.config.engine.torqueByGear",
    {
      ok: (v) => Array.isArray(v) && v.length > 1 && v.length <= 32 && isRisingCurve(v) && v.every((r) => atLeast0((r as number[])[0]) && atLeast0((r as number[])[1])),
      what: "[gear, torque share] points, gears rising, shares 0 or more",
    },
  ],
  ["profile.config.engine.airDensitySensitivity", { ok: atLeast0, what: "a share of 0 or more" }],
  ["profile.config.chassis.fuelTank", { ok: shaped({ y: finiteNumber, z: finiteNumber }), what: "{ y, z } (m from the CG)" }],
  // The rack torque the wheel's full force stands for (VehiclePhysics FFB_REFERENCE_NM, 600, where a base has none):
  // a car's own, fitted to its steering's loads, as the game's ports have theirs
  ["profile.config.chassis.ffbReferenceNm", { ok: positive, what: "a torque above 0 (Nm)" }],
  ["profile.config.suspensions.*.bumpStop.hardStop", { ok: shaped({ range: atLeast0, rate: atLeast0 }), what: "{ range, rate }, 0 or more" }],
  ["profile.config.suspensions.*.rockerProgressivityPerM", { ok: (v) => finiteNumber(v) && Math.abs(v as number) <= 20, what: "a number from -20 to 20 (per m)" }],
  ["profile.config.tyreCompounds.*.front.radiusGrowthPerRadS", { ok: atLeast0, what: "a growth of 0 or more (m per rad/s)" }],
  ["profile.config.tyreCompounds.*.rear.radiusGrowthPerRadS", { ok: atLeast0, what: "a growth of 0 or more (m per rad/s)" }],
  ["profile.config.tyreCompounds.*.modelData.rollingResistanceSlipGain", { ok: atLeast0, what: "a gain of 0 or more" }],
  ["profile.config.tyreCompounds.*.pressureData.pressureRollingGain", { ok: atLeast0, what: "a gain of 0 or more" }],
  ["profile.config.tyreCompounds.*.thermalData.surfaceHysteresis", { ok: atLeast0, what: "a surface rolling hysteresis of 0 or more (W per N per m/s)" }],
  [
    "profile.config.tyreCompounds.*.wetTraits",
    {
      ok: shaped(
        {
          dryGrip: positive,
          wetGrip: positive,
          clearMm: atLeast0,
          tempShiftC: finiteNumber,
          dryWearScale: positive,
          dryHeatScale: positive,
          wetWearScale: positive,
        },
        { treadDepthMm: atLeast0 },
      ),
      what: "{ dryGrip, wetGrip, clearMm, tempShiftC, dryWearScale, dryHeatScale, wetWearScale (rates and grips above 0, clearMm 0 or more), and treadDepthMm (0 or more, mm) if it has one }",
    },
  ],
  [
    "profile.config.tyreCompounds.*.wear",
    {
      ok: shaped(
        { curve: (v) => Array.isArray(v) && v.length > 1 && v.length <= 64 && isRisingCurve(v) && v.every((r) => atLeast0((r as number[])[0]) && atLeast0((r as number[])[1])) },
        { loadScaled: (x) => typeof x === "boolean", loadRefN: positive },
      ),
      what: "{ curve: [distance, grip] points, rising, 0 or more }, and loadScaled (true or false) and loadRefN (above 0, N) if it has them",
    },
  ],
  ["profile.config.brakes.handbrakeTorqueNm", { ok: positive, what: "a torque above 0 (Nm)" }],
  // The AI's and the HUD's plan of the car, on a base that plans without one (the 2026 F1 car drives the circuit's own
  // guide, made for it): a mod car on it planned on that guide drove the 2026 car's corner speeds, and a 1970s F1 car
  // slid round every slow corner of RISE on the autopilot
  [
    "profile.speedProfile",
    {
      ok: shaped(
        {
          massKg: positive,
          downforceCoef: atLeast0,
          dragCoef: positive,
          rearDownforceShare: (v) => atLeast0(v) && (v as number) <= 1,
          rearWeightFraction: (v) => positive(v) && (v as number) < 1,
          muLat: positive,
          muLong: positive,
          maxBrakeForceN: positive,
          maxDrivePowerW: positive,
          vMaxMs: positive,
        },
        { muLoadExp: atLeast0 },
      ),
      what: "a car's plan: massKg, downforceCoef, dragCoef, rearDownforceShare, rearWeightFraction, muLat, muLong, maxBrakeForceN, maxDrivePowerW, vMaxMs (shares from 0 to 1, the rest above 0), and muLoadExp (0 or more) if it has one",
    },
  ],
  // An electric motor on the axle the engine doesn't drive (a hybrid's electric front axle), on any base
  [
    "profile.config.eAxle",
    {
      ok: shaped(
        {
          torqueLut: (v) => Array.isArray(v) && v.length > 1 && v.length <= 64 && isRisingCurve(v) && v.every((r) => atLeast0((r as number[])[0]) && atLeast0((r as number[])[1])),
        },
        { battery: shaped({ dischargeS: positive }, { engineChargeW: positive }), vectoring: (x) => atLeast0(x) && (x as number) <= 1 },
      ),
      what: "{ torqueLut: [wheel rpm, Nm on the axle] points, rpm rising, both 0 or more; optionally battery: { dischargeS: seconds at the peak power, above 0; optionally engineChargeW: watts, above 0 }; optionally vectoring: 0 to 1 }",
    },
  ],
  // A hybrid's or an electric car's own drive modes and battery (`ElectricDriveData`), on any base
  [
    "profile.config.electricDrive",
    {
      ok: (v) =>
        shaped(
          {
            modes: (m) => Array.isArray(m) && m.length >= 1 && m.length <= 8 && m.every(driveMode),
            defaultMode: (x) => typeof x === "number" && Number.isInteger(x) && x >= 0,
          },
          { deployPerLapJ: positive, electricOnly: (x) => typeof x === "boolean", regenMaxG: (x) => positive(x) && (x as number) <= 2, accounting: driveAccounting },
        )(v) && (v as { defaultMode: number; modes: unknown[] }).defaultMode < (v as { defaultMode: number; modes: unknown[] }).modes.length,
      what:
        "{ modes: 1 to 8 of { name: up to 40 characters; optionally crank and axle: 1 to 16 stages of { input: throttle, brake, gear, speedKmh, rpm, slipRatioMax, slipRatioAvg, latG, steer, oversteer, frontSlipAngleMax, frontSlipAngleAvg, rearSlipAngleMax, rearSlipAngleAvg, rearSpeedRatio or none; combine: add or mult; lut: [input, value] points, input rising; min, max: min at most max; optionally filterS: seconds above 0 }; optionally engineChargeW: watts, 0 or more, and holdCharge: 0 to 1 }; defaultMode: the index of one of them; optionally deployPerLapJ: joules above 0, electricOnly: true or false, regenMaxG: above 0, at most 2, accounting: { crankDischargeS: seconds above 0; chargePerJ: 0 or more; optionally axleDischargeS: seconds above 0, recovery: 0 to 1, brakeRearCorrectionNm and heatChargePerS: 0 or more, buttonOverride, brakeChargeOnly and aiButton: true or false } }",
    },
  ],
  [
    "profile.config.awd.centre.maxTorqueByGear",
    {
      ok: (v) => Array.isArray(v) && v.length > 1 && v.length <= 32 && isRisingCurve(v) && v.every((r) => atLeast0((r as number[])[0]) && atLeast0((r as number[])[1])),
      what: "[gear, Nm] points, gears rising, torques 0 or more",
    },
  ],
]);
/** The path with the names a car chooses (its tyre compounds', its axles') as `*` */
const optionalPathKey = (path: string): string =>
  path.replace(/^(profile\.config\.tyreCompounds)\.[^.]+/, "$1.*").replace(/^(profile\.config\.suspensions)\.[^.]+/, "$1.*");

/**
 * The optional value `key` of the object at `path`: one of its own (`OPTIONAL_PATHS`), or an optional field of an
 * optional object the base has, short of that field (a base's turbo without `throttleInBoostLaw`, a base's tyre wear
 * without `loadScaled`), checked as the whole object's check checks it
 */
function optionalValue(path: string, key: string): { ok: Check; what: string } | undefined {
  const own = OPTIONAL_PATHS.get(optionalPathKey(`${path}.${key}`));
  if (own) return own;
  const holder = OPTIONAL_PATHS.get(optionalPathKey(path));
  const fields = (holder?.ok as Partial<ShapedCheck> | undefined)?.optional;
  return holder && fields && Object.hasOwn(fields, key) ? { ok: fields[key], what: `its ${key} as ${holder.what} gives it` } : undefined;
}

/** The parts of a tyre compound the rear tyre may hold its own values of (`TyreCompound.rearOverride`) */
const REAR_OVERRIDE_PARTS: ReadonlySet<string> = new Set(["modelData", "camberData", "pressureData", "thermalData"]);

/** What a patch may never set: the profile's identity and the body outline (mod.json's `bodyPlan`) */
const LOCKED_PATHS: ReadonlySet<string> = new Set(["profile.id", "profile.model", "profile.bodyPlan", "profile.config.chassis.bodyPlan"]);

/**
 * Lists whose length is the car's to choose (gears, a height map's breakpoints, a dial's steps). Any other list of two
 * or three numbers is a fixed pair or triple (a range, an [x, y] point, an [x, y, z] position) and keeps its length
 */
const FREE_LENGTH_LISTS: ReadonlySet<string> = new Set(["ratios", "frontRh", "rearRh", "deployStepsKw", "regenStepsKw"]);

/**
 * What the simulation divides by, or can't run without: these stay above zero when the base's are. The rest may be
 * zero or negative, as other models have them (no anti-roll bar, no preload, a roll centre below the ground)
 */
const POSITIVE_KEYS: ReadonlySet<string> = new Set([
  "totalMassKg",
  "unsprungMassFront",
  "unsprungMassRear",
  "wheelInertiaFront",
  "wheelInertiaRear",
  "wheelbase",
  "trackWidthFront",
  "trackWidthRear",
  "cgHeight",
  "radius",
  "rimRadius",
  "width",
  "ratios",
  "finalDrive",
  "redline_rpm",
  "upshift_rpm",
  "downshift_rpm",
  "maxRoadWheelDeg",
  // The engine's inertia (the chassis' is an object, `/\.inertia\./` below), a tyre's peak slip ratio, a turbo's spool
  // times and the speed its boost law is referred to
  "inertia",
  "slip_ratio_limit",
  "spoolUpS",
  "spoolDownS",
  "referenceRpm",
  // The fuel burnt for the engine's work divides by these
  "brakeThermalEfficiency",
  "lowerHeatingValueMJPerKg",
  // The battery's charge divides by what it holds
  "ERS_MAX_CHARGE",
  // The wheel's force divides by what its full force stands for
  "ffbReferenceNm",
]);
const mustStayPositive = (path: string): boolean => POSITIVE_KEYS.has(keyOf(path)) || /\.inertia\./.test(path) || /[Mm]ass(Kg)?$/.test(keyOf(path));

const MAX_PROBLEMS = 50;

const LOCKED = (path: string): string => `${path}: set by the game (a car's outline is mod.json's bodyPlan)`;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const kindOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v);

const keyOf = (path: string): string => path.slice(path.lastIndexOf(".") + 1).replace(/\[\d+\]$/, "");

/** Every row a list of [x, y] pairs, with x rising: a curve the simulation looks values up in */
const isRisingCurve = (v: readonly unknown[]): boolean =>
  v.length > 1 &&
  v.every((row, i) => Array.isArray(row) && row.length === 2 && typeof row[0] === "number" && (i === 0 || row[0] > (v[i - 1] as number[])[0]));

function mergeList(base: readonly unknown[], patch: readonly unknown[], path: string, problems: string[]): unknown {
  if (patch.length === 0 || patch.length > 4096) {
    problems.push(`${path}: must hold 1 to 4096 values`);
    return base;
  }
  if (base.length === 0) {
    problems.push(`${path}: is empty in the base model, so there is nothing to change`);
    return base;
  }
  const numbers = base.every((x) => typeof x === "number");
  if (numbers && (base.length === 2 || base.length === 3) && !FREE_LENGTH_LISTS.has(keyOf(path)) && patch.length !== base.length) {
    problems.push(`${path}: must hold ${base.length} numbers, as the base model's does`);
    return base;
  }
  // Each item against the base's own at that place (the rear wing against the rear wing), past its end against the first
  const out = patch.map((item, i) => mergeValue(base[i] ?? base[0], item, `${path}[${i}]`, problems));
  if (isRisingCurve(base) && !isRisingCurve(out)) problems.push(`${path}: must be [x, y] points with x rising, as the base model's are`);
  return out;
}

function mergeValue(base: unknown, patch: unknown, path: string, problems: string[]): unknown {
  if (problems.length >= MAX_PROBLEMS) return base;
  if (LOCKED_PATHS.has(path)) {
    problems.push(LOCKED(path));
    return base;
  }
  if (typeof patch === "number") {
    if (!Number.isFinite(patch)) problems.push(`${path}: must be a finite number`);
    else if (typeof base !== "number") problems.push(`${path}: is a ${kindOf(base)} in the base model, not a number`);
    // A mass, a length, a rate or a stiffness stays above zero: the simulation divides by them
    else if (base > 0 && patch <= 0 && mustStayPositive(path)) problems.push(`${path}: must stay above 0, as the base model's is`);
    else return patch;
    return base;
  }
  if (typeof patch === "boolean" || typeof patch === "string") {
    if (typeof base !== typeof patch) {
      problems.push(`${path}: is a ${kindOf(base)} in the base model, not a ${typeof patch}`);
      return base;
    }
    return patch;
  }
  if (Array.isArray(patch)) {
    if (!Array.isArray(base)) {
      problems.push(`${path}: is a ${kindOf(base)} in the base model, not a list`);
      return base;
    }
    return mergeList(base, patch, path, problems);
  }
  if (isRecord(patch)) {
    if (!isRecord(base)) {
      problems.push(`${path}: is a ${kindOf(base)} in the base model, not an object`);
      return base;
    }
    const out: Record<string, unknown> = { ...base };
    // A tyre compound's rear values: each against the compound's own as the patch leaves it (an optional value it
    // gives the front included), the base's rear values kept where not given
    const compound = /^profile\.config\.tyreCompounds\.[^.]+$/.test(path);
    for (const [key, value] of Object.entries(patch)) {
      if (key === "rearOverride" && compound) continue;
      // Its own keys only: `__proto__`, `constructor` and the like are no value of a profile
      if (!Object.hasOwn(base, key)) {
        const optional = optionalValue(path, key);
        if (!optional) problems.push(`${path}.${key}: the base model has no such value`);
        else if (!optional.ok(value)) problems.push(`${path}.${key}: must be ${optional.what}`);
        else out[key] = value;
        continue;
      }
      out[key] = mergeValue(base[key], value, `${path}.${key}`, problems);
    }
    if (compound && Object.hasOwn(patch, "rearOverride")) out.rearOverride = mergeRearOverride(out, patch.rearOverride, `${path}.rearOverride`, problems);
    return out;
  }
  problems.push(`${path}: ${kindOf(patch)} is not a value a profile holds`);
  return base;
}

/**
 * A tyre compound's rear tyre values (`rearOverride`): each of its parts (model, camber, pressure, heat) holds only the
 * values the rear has of its own, each checked against the compound's own value of that name (the front's), or the
 * base's rear value where it has one. What the patch leaves out stays shared with the front, as the base has it
 */
function mergeRearOverride(compound: Record<string, unknown>, patch: unknown, path: string, problems: string[]): unknown {
  const own = isRecord(compound.rearOverride) ? compound.rearOverride : {};
  if (!isRecord(patch)) {
    problems.push(`${path}: must be an object of the rear tyre's own values`);
    return compound.rearOverride;
  }
  const out: Record<string, unknown> = { ...own };
  for (const [part, values] of Object.entries(patch)) {
    const front = compound[part];
    if (!REAR_OVERRIDE_PARTS.has(part) || !isRecord(front)) {
      problems.push(`${path}.${part}: the base model has no such value`);
      continue;
    }
    if (!isRecord(values)) {
      problems.push(`${path}.${part}: must be an object of the rear tyre's own values`);
      continue;
    }
    const rear = isRecord(own[part]) ? own[part] : {};
    const merged: Record<string, unknown> = { ...rear };
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(front, key)) {
        problems.push(`${path}.${part}.${key}: the base model has no such value`);
        continue;
      }
      merged[key] = mergeValue(Object.hasOwn(rear, key) ? rear[key] : front[key], value, `${path}.${part}.${key}`, problems);
    }
    out[part] = merged;
  }
  return out;
}

/** Values that must agree with one another, each fine on its own: what the simulation needs of the whole */
function profileProblems(profile: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const config = isRecord(profile.config) ? profile.config : {};
  const chassis = isRecord(config.chassis) ? config.chassis : {};
  const n = (v: unknown): number => (typeof v === "number" ? v : NaN);
  const front = n(chassis.frontWeightFraction);
  if (!(front > 0 && front < 1)) problems.push("profile.config.chassis.frontWeightFraction: must be between 0 and 1");
  const sprung = n(chassis.totalMassKg) - 2 * n(chassis.unsprungMassFront) - 2 * n(chassis.unsprungMassRear);
  if (!(sprung > 0)) problems.push("profile.config.chassis: totalMassKg must be more than the four wheels' unsprung mass (2 × front + 2 × rear)");
  // A ride-height map: one row per rear height, one value per front height
  const aero = isRecord(config.aero) ? config.aero : {};
  const map = isRecord(aero.rhMap) ? aero.rhMap : null;
  const rising = (v: unknown[]) => v.every((x, i) => typeof x === "number" && (i === 0 || x > (v[i - 1] as number)));
  if (map && Array.isArray(map.frontRh) && Array.isArray(map.rearRh)) {
    for (const axis of ["frontRh", "rearRh"] as const) {
      if (!rising(map[axis] as unknown[])) problems.push(`profile.config.aero.rhMap.${axis}: the heights must rise`);
    }
    for (const grid of ["cl", "cd", "balance"]) {
      const rows = map[grid];
      if (rows === undefined) continue;
      if (!Array.isArray(rows) || rows.length !== map.rearRh.length || !rows.every((r) => Array.isArray(r) && r.length === (map.frontRh as unknown[]).length)) {
        problems.push(`profile.config.aero.rhMap.${grid}: must be ${map.rearRh.length} rows (rearRh) of ${map.frontRh.length} values (frontRh)`);
      }
    }
  }
  return problems;
}

export type ModPhysicsResult = { ok: true; profile: CarSimProfile } | { ok: false; errors: string[] };

/**
 * The profile a mod car drives on: `base` with the physics file's patch made, named `id` (the simulation keeps plans
 * and guides per profile id, so each car's, and each version's, must be its own), wearing `bodyPlan` when given
 */
export function modSimProfile(base: CarSimProfile, file: unknown, id: string, bodyPlan?: readonly (readonly [number, number])[]): ModPhysicsResult {
  if (!isRecord(file)) return { ok: false, errors: ["physics file: must be a JSON object"] };
  if (file.format !== MOD_PHYSICS_FORMAT) return { ok: false, errors: [`physics file: format must be ${MOD_PHYSICS_FORMAT}`] };
  const patch = file.profile;
  if (!isRecord(patch)) return { ok: false, errors: ['physics file: "profile" must be an object of the values it changes'] };
  const problems: string[] = [];
  const out: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    const path = `profile.${key}`;
    if (LOCKED_PATHS.has(path)) {
      problems.push(LOCKED(path));
      continue;
    }
    if (!Object.hasOwn(out, key) || (key === "speedProfile" && out[key] === undefined)) {
      const optional = OPTIONAL_PATHS.get(path);
      if (optional) {
        if (optional.ok(value)) out[key] = value;
        else problems.push(`${path}: must be ${optional.what}`);
      } else if (!OPTIONAL_PROFILE_KEYS.has(key)) problems.push(`${path}: the base model has no such value`);
      else if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) problems.push(`${path}: must be a number above 0`);
      else out[key] = value;
      continue;
    }
    out[key] = mergeValue(out[key], value, path, problems);
  }
  if (!problems.length) problems.push(...profileProblems(out));
  if (problems.length) return { ok: false, errors: problems.slice(0, MAX_PROBLEMS) };
  out.id = id;
  // It drives as the base model everywhere but its own plans: setups, fuel, wing steps, AI, HUD
  out.model = (base.model ?? base.id) as CarSimProfile["model"];
  if (bodyPlan) out.bodyPlan = bodyPlan;
  return { ok: true, profile: out as unknown as CarSimProfile };
}
