/**
 * SimHub's property names, as the shipped dashes read them, mapped onto the game's telemetry. Every name a baked dash
 * binds must be here (scripts/verify/verify-simhub-dash.ts checks it): either read from the telemetry (most through
 * `buildTelemetryPacket`, the same mapping the UDP telemetry output sends to dashboards) or a documented constant.
 *
 * SimHub's own conventions are kept where a dash depends on them: times are TimeSpans (`DashTime`), the gear a string
 * ("R", "N", "1".."8"), the clutch in % (100 = pressed in), fuel in litres, AC's `KersCharge` 0..1 and
 * `ErsPowerLevel` an index of the ERS deployment levels.
 */
import type { CarTelemetry } from "@/types/f1";
import { buildTelemetryPacket, type TelemetryOutPacket } from "@/lib/input/telemetry-out";
import { DashTime, type DashValue } from "./dotnet-format";

/** Everything a dash reads, for one redraw */
export interface DashFrame {
  t: CarTelemetry;
  /** `buildTelemetryPacket` of `t` */
  packet: TelemetryOutPacket;
  /** Live delta to the session's best lap (ms, + = slower); null without a best lap */
  deltaMs: number | null;
  /** Where the car's shift lights start and its shift point (rpm) */
  revRange: readonly [number, number];
  /** Rev limit (rpm) */
  maxRpm: number;
  /** Fuel used on the last complete lap (L); null until a lap has been measured */
  fuelPerLapL: number | null;
}

/** Race fuel, kg per litre (as the GT3 pages, gt3-dash-display.ts) */
export const FUEL_KG_PER_L = 0.74;

/**
 * The deployment levels the LC26's and LC25's ERS modes show as, in the 0..8 `ErsPowerLevel` scale the blue F1 dash
 * labels CHARGE, LOW, MID, HIGH, RACE --, RACE -, RACE, RACE +, RACE ++ (its JavaScript bindings). The Boost or
 * Overtake held reads as the top level
 */
export const ERS_MODE_LEVEL: Readonly<Record<string, number>> = {
  CHR: 0,
  LIC: 1,
  BAL: 2,
  PSH: 3,
  RAC: 6,
};
export const ERS_OVERRIDE_LEVEL = 8;

/** Engine temperatures the game does not model: a warm engine's, below every dash's warning */
export const ENGINE_WATER_C = 88;
export const ENGINE_OIL_C = 104;
/** The engine-brake setting (AC's 0-based index) the game's cars have no dial for: the middle of seven */
export const ENGINE_BRAKE_INDEX = 2;
/** The game SimHub would name: dashes pick properties by it, and bake folds it away (bake-simhub-dash.ts) */
export const CURRENT_GAME = "LibreCorsa";

type Getter = (f: DashFrame) => DashValue;

interface PropDef {
  get: Getter;
  /** What it reads, or for a constant, why it is one */
  doc: string;
  /** A constant the game has no telemetry for (documented, still drawn) */
  constant?: boolean;
}

const NEW = "DataCorePlugin.GameData.NewData.";
const RAW = "DataCorePlugin.GameRawData.";

const ms = (v: number | null | undefined): DashTime => new DashTime(typeof v === "number" && Number.isFinite(v) && v > 0 ? v / 1000 : 0);
const flag = (v: unknown): number => (v ? 1 : 0);

/** Inner tread band of tyre `i` (FL, FR, RL, RR): the right band on the left tyres, the left one on the right */
function innerTemp(f: DashFrame, i: number): number {
  const band = f.t.tireBandTempsC?.[i];
  if (band) return band[i % 2 === 0 ? 2 : 0];
  return f.packet.tyreTempC[i];
}

function ersLevel(f: DashFrame): number {
  if (f.t.manualOverrideActive || f.t.overtakeInUse) return ERS_OVERRIDE_LEVEL;
  const mode = f.t.liveTuner?.ersMode;
  return mode !== undefined && mode in ERS_MODE_LEVEL ? ERS_MODE_LEVEL[mode] : ERS_MODE_LEVEL.BAL;
}

function lastSectorMs(t: CarTelemetry): number | null {
  const s = t.currentSector;
  const idx = s > 1 ? s - 2 : 2;
  const v = t.sectorTimesMs?.[idx];
  return typeof v === "number" && v > 0 ? v : null;
}

const DEFS: Record<string, PropDef> = {
  [`${NEW}Gear`]: {
    get: (f) => (f.packet.gear < 0 ? "R" : f.packet.gear === 0 ? "N" : String(f.packet.gear)),
    doc: "gear: R, N, 1..8",
  },
  [`${NEW}Rpms`]: { get: (f) => f.packet.rpm, doc: "engine speed (rpm)" },
  [`${NEW}MaxRpm`]: { get: (f) => f.maxRpm, doc: "rev limit (rpm)" },
  [`${NEW}CarSettings_RPMRedLineSetting`]: { get: (f) => f.revRange[1], doc: "the car's shift point (rpm), as the dashes compare it with Rpms" },
  [`${NEW}CarSettings_CurrentDisplayedRPMPercent`]: {
    get: (f) => (f.maxRpm > 0 ? (f.packet.rpm / f.maxRpm) * 100 : 0),
    doc: "engine speed over the rev limit (%)",
  },
  [`${NEW}SpeedKmh`]: { get: (f) => f.packet.speedKmh, doc: "speed (km/h)" },
  [`${NEW}SpeedLocal`]: { get: (f) => f.packet.speedKmh, doc: "speed (km/h)" },
  [`${NEW}Clutch`]: {
    get: (f) => (f.t.engineStalled ? 100 : 0),
    doc:
      "the clutch as the dashes read it for their anti-stall warning (%, 100 = pressed in): 100 while the engine has " +
      "stalled, where the game's stall cue asks for the clutch; the automatic clutch opening at a standstill reads 0, " +
      "or the warning would show whenever the car stands in gear",
  },
  [`${NEW}Fuel`]: { get: (f) => f.packet.fuelKg / FUEL_KG_PER_L, doc: "fuel on board (L, from kg at 0.74 kg/L)" },
  [`${NEW}CurrentLap`]: {
    get: (f) => (f.t.race ? Math.max(1, f.t.race.lap) : Math.max(1, f.t.lapCount)),
    doc: "the lap being driven (the race's lap in a race)",
  },
  [`${NEW}CurrentLapTime`]: { get: (f) => ms(f.t.currentLapTimeMs), doc: "running lap time" },
  [`${NEW}LastLapTime`]: { get: (f) => ms(f.t.lastLapTimeMs), doc: "last lap time (zero without one)" },
  [`${NEW}BestLapTime`]: { get: (f) => ms(f.t.bestLapTimeMs), doc: "best lap of the session (zero without one)" },
  [`${NEW}AllTimeBest`]: { get: (f) => ms(f.t.bestLapTimeMs), doc: "best lap of the session: the game keeps no all-time best on the car" },
  [`${NEW}LastSectorTime`]: { get: (f) => ms(lastSectorMs(f.t)), doc: "the last sector completed" },
  [`${NEW}SessionTimeLeft`]: {
    get: (f) => new DashTime(f.t.qualifying ? Math.max(0, f.t.qualifying.remainingS) : 0),
    doc: "qualifying's clock; zero in sessions without one",
  },
  [`${NEW}Position`]: { get: (f) => f.t.race?.position ?? 1, doc: "race position; 1 outside a race (the only car timed)" },
  [`${NEW}IsInPitLane`]: { get: (f) => flag(f.t.pitLane), doc: "in the pit lane (1 / 0)" },
  [`${NEW}PitLimiterOn`]: { get: (f) => flag(f.t.pit?.limiterOn), doc: "pit limiter on (1 / 0)" },
  [`${NEW}Flag_Yellow`]: { get: (f) => flag(f.t.race?.yellow), doc: "yellow flag ahead (1 / 0)" },
  [`${NEW}Flag_Blue`]: { get: (f) => flag(f.t.race?.blueFlag), doc: "blue flag (1 / 0)" },
  [`${NEW}Flag_Green`]: { get: () => 0, doc: "the game shows no green flag on track", constant: true },
  [`${NEW}BrakeBias`]: { get: (f) => f.t.liveTuner?.brakeBiasPct ?? null, doc: "front brake balance (%)" },
  [`${NEW}TCLevel`]: { get: (f) => f.t.liveTuner?.tcLevel ?? 0, doc: "traction control dial" },
  [`${NEW}ABSLevel`]: { get: (f) => f.t.liveTuner?.absLevel ?? 0, doc: "ABS dial" },
  [`${NEW}TCActive`]: { get: (f) => flag(f.packet.tc || (f.t.liveTuner?.tcCutFraction ?? 0) > 0.02), doc: "traction control cutting (1 / 0)" },
  [`${NEW}ABSActive`]: {
    get: (f) => flag(f.packet.abs || (f.t.liveTuner?.absCutPerWheel ?? []).some((c) => c > 0.02)),
    doc: "ABS releasing (1 / 0)",
  },
  [`${NEW}TyreTemperatureFrontLeft`]: { get: (f) => f.packet.tyreTempC[0], doc: "tyre temperature FL (°C)" },
  [`${NEW}TyreTemperatureFrontRight`]: { get: (f) => f.packet.tyreTempC[1], doc: "tyre temperature FR (°C)" },
  [`${NEW}TyreTemperatureRearLeft`]: { get: (f) => f.packet.tyreTempC[2], doc: "tyre temperature RL (°C)" },
  [`${NEW}TyreTemperatureRearRight`]: { get: (f) => f.packet.tyreTempC[3], doc: "tyre temperature RR (°C)" },
  [`${NEW}TyreTemperatureFrontLeftInner`]: { get: (f) => innerTemp(f, 0), doc: "FL inner tread band (°C)" },
  [`${NEW}TyreTemperatureFrontRightInner`]: { get: (f) => innerTemp(f, 1), doc: "FR inner tread band (°C)" },
  [`${NEW}TyreTemperatureRearLeftInner`]: { get: (f) => innerTemp(f, 2), doc: "RL inner tread band (°C)" },
  [`${NEW}TyreTemperatureRearRightInner`]: { get: (f) => innerTemp(f, 3), doc: "RR inner tread band (°C)" },
  [`${NEW}BrakeTemperatureFrontLeft`]: { get: (f) => f.packet.brakeTempC[0], doc: "brake disc FL (°C)" },
  [`${NEW}BrakeTemperatureFrontRight`]: { get: (f) => f.packet.brakeTempC[1], doc: "brake disc FR (°C)" },
  [`${NEW}BrakeTemperatureRearLeft`]: { get: (f) => f.packet.brakeTempC[2], doc: "brake disc RL (°C)" },
  [`${NEW}BrakeTemperatureRearRight`]: { get: (f) => f.packet.brakeTempC[3], doc: "brake disc RR (°C)" },
  [`${NEW}WaterTemperature`]: { get: () => ENGINE_WATER_C, doc: "the game models no engine temperatures", constant: true },
  [`${NEW}OilTemperature`]: { get: () => ENGINE_OIL_C, doc: "the game models no engine temperatures", constant: true },
  "DataCorePlugin.CurrentGame": { get: () => CURRENT_GAME, doc: "this game, folded away at bake time", constant: true },
  "DataCorePlugin.Computed.Fuel_LitersPerLap": { get: (f) => f.fuelPerLapL, doc: "fuel used on the last complete lap (L)" },
  "PersistantTrackerPlugin.SessionBestLiveDeltaSeconds": {
    get: (f) => (f.deltaMs === null ? null : f.deltaMs / 1000),
    doc: "live delta to the session's best lap (s, + = slower); null without one",
  },
  [`${RAW}Physics.KersCharge`]: { get: (f) => f.packet.ersPct / 100, doc: "ERS store charge (0..1)" },
  [`${RAW}Telemetry.EnergyERSBatteryPct`]: { get: (f) => f.packet.ersPct / 100, doc: "ERS store charge (0..1)" },
  [`${RAW}Physics.ErsPowerLevel`]: {
    get: ersLevel,
    doc: "ERS mode as a level 0..8: CHR 0, LIC 1, BAL 2, PSH 3, RAC 6, the Boost / Overtake in use 8",
  },
  [`${RAW}Physics.EngineBrake`]: { get: () => ENGINE_BRAKE_INDEX, doc: "the game's cars have no engine-brake dial", constant: true },
};

/** Every property name the game maps, canonical, with what it reads */
export const DASH_PROPERTIES: Readonly<Record<string, Readonly<PropDef>>> = DEFS;

/** Constants folded into the formulas at bake time */
export const DASH_BAKE_CONSTANTS: Readonly<Record<string, string>> = { "DataCorePlugin.CurrentGame": CURRENT_GAME };

const ALIASES = new Map<string, string>();
for (const name of Object.keys(DEFS)) {
  ALIASES.set(name.toLowerCase(), name);
  if (name.startsWith(NEW)) {
    const short = name.slice(NEW.length);
    ALIASES.set(short.toLowerCase(), name);
    ALIASES.set(`DataCorePlugin.GameData.${short}`.toLowerCase(), name);
    ALIASES.set(`GameData.NewData.${short}`.toLowerCase(), name);
    ALIASES.set(`GameData.${short}`.toLowerCase(), name);
  }
  if (name.startsWith(RAW)) ALIASES.set(name.slice("DataCorePlugin.".length).toLowerCase(), name);
}

/**
 * A property's canonical name: SimHub takes `[SpeedKmh]` for `DataCorePlugin.GameData.NewData.SpeedKmh`,
 * `GameRawData.X` for `DataCorePlugin.GameRawData.X`, and any casing. An unknown name comes back as written
 */
export function canonicalPropName(name: string): string {
  return ALIASES.get(name.trim().toLowerCase()) ?? name.trim();
}

/** Reads a canonical property from a frame; an unmapped name reads as null */
export function readDashProp(f: DashFrame, name: string): DashValue {
  const def = DEFS[name];
  return def ? def.get(f) : null;
}

/** A frame from the telemetry and what the session knows besides */
export function dashFrame(
  t: CarTelemetry,
  opts: { deltaMs: number | null; revRange: readonly [number, number]; maxRpm: number; fuelPerLapL: number | null; nowMs: number }
): DashFrame {
  const packet = buildTelemetryPacket(t, { car: "", track: "", maxRpm: opts.maxRpm, yawRateRadS: 0, pitchRad: 0, rollRad: 0, nowMs: opts.nowMs });
  return { t, packet, deltaMs: opts.deltaMs, revRange: opts.revRange, maxRpm: opts.maxRpm, fuelPerLapL: opts.fuelPerLapL };
}
