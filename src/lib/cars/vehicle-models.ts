import type * as THREE from "three";
import { text as t } from "@/lib/text";
import type { TireCompound, VehicleModelId } from "@/types/f1";
import type { BuiltTrackData } from "@/lib/track-data";
import type { SimulatorCar } from "@/lib/sim/simulator-car";
import type { CarClassRule } from "@/lib/net/wire";
import { F1Physics2026 } from "@/lib/f1-physics-2026";
import { F12026CarSim, F12026_SIM_PROFILE, type CarSimProfile } from "@/lib/sim/f12026-car/F12026CarSim";
import { F12026_CAR_CONFIG, carCompoundSlots, type CarPhysicsConfig } from "@/lib/sim/f12026-car/F12026CarConfig";
import { createLc26Sim, LC26_SIM_PROFILE } from "@/lib/sim/f12026-car/Lc26Sim";
import { LC25_SIM_PROFILE, createLc25Sim } from "@/lib/sim/f12025-car/Lc25Sim";
import { LC25_CAR_CONFIG } from "@/lib/sim/f12025-car/Lc25Config";
import { lc26OnRigidBody } from "./lc26-engine";
import { AMG_GT3_SIM_PROFILE, createAmgGt3Sim } from "@/lib/sim/gt3/AmgGt3Sim";
import { AMG_GT3_CONFIG } from "@/lib/sim/gt3/AmgGt3Config";
import { LC_GT3_SIM_PROFILE, createLcGt3Sim } from "@/lib/sim/gt3/LcGt3Sim";
import { LC_GT3_CONFIG } from "@/lib/sim/gt3/LcGt3Config";
import { SUZUKI_LIANA_SIM_PROFILE, createSuzukiLianaSim } from "@/lib/sim/road/SuzukiLianaSim";
import { SUZUKI_LIANA_CONFIG } from "@/lib/sim/road/SuzukiLianaConfig";
import { MTR_496R_SIM_PROFILE, createMtr496rSim } from "@/lib/sim/proto/Mtr496rSim";
import { MTR_496R_CONFIG } from "@/lib/sim/proto/Mtr496rConfig";
import { ZONDA_C12R_SIM_PROFILE, createZondaC12rSim } from "@/lib/sim/proto/ZondaC12rSim";
import { ZONDA_C12R_CONFIG } from "@/lib/sim/proto/ZondaC12rConfig";
import { LIGIER_JSP4_SIM_PROFILE, createLigierJsp4Sim } from "@/lib/sim/proto/LigierJsp4Sim";
import { LIGIER_JSP4_CONFIG } from "@/lib/sim/proto/LigierJsp4Config";
import { AUDI_R8_HIT_SIM_PROFILE, createAudiR8HitSim } from "@/lib/sim/proto/AudiR8HitSim";
import { AUDI_R8_HIT_CONFIG } from "@/lib/sim/proto/AudiR8HitConfig";
import { ORECA_07_SIM_PROFILE, createOreca07Sim } from "@/lib/sim/proto/Oreca07Sim";
import { ORECA_07_CONFIG } from "@/lib/sim/proto/Oreca07Config";
import { VANWALL_680_SIM_PROFILE, createVanwall680Sim } from "@/lib/sim/proto/Vanwall680Sim";
import { VANWALL_680_CONFIG } from "@/lib/sim/proto/Vanwall680Config";
import { LC_LMDH_SIM_PROFILE, createLcLmdhSim } from "@/lib/sim/proto/LcLmdhSim";
import { LC_LMDH_CONFIG } from "@/lib/sim/proto/LcLmdhConfig";
import { NISSAN_R33_SIM_PROFILE, createNissanR33Sim } from "@/lib/sim/classic/NissanR33Sim";
import { NISSAN_R33_CONFIG } from "@/lib/sim/classic/NissanR33Config";
import { NISSAN_R32_SIM_PROFILE, createNissanR32Sim } from "@/lib/sim/classic/NissanR32Sim";
import { NISSAN_R32_CONFIG } from "@/lib/sim/classic/NissanR32Config";
import { BMW_M1_PROCAR_SIM_PROFILE, createBmwM1ProcarSim } from "@/lib/sim/classic/BmwM1ProcarSim";
import { BMW_M1_PROCAR_CONFIG } from "@/lib/sim/classic/BmwM1ProcarConfig";
import { CHAPARRAL_2D_67_SIM_PROFILE, CHAPARRAL_2D_SIM_PROFILE, createChaparral2d67Sim, createChaparral2dSim } from "@/lib/sim/classic/Chaparral2dSim";
import { CHAPARRAL_2D_67_CONFIG, CHAPARRAL_2D_CONFIG } from "@/lib/sim/classic/Chaparral2dConfig";
import { PORSCHE_934_RSR_SIM_PROFILE, createPorsche934RsrSim } from "@/lib/sim/classic/Porsche934RsrSim";
import { PORSCHE_934_RSR_CONFIG } from "@/lib/sim/classic/Porsche934RsrConfig";
import { COPA_MONTANA_SIM_PROFILE, createCopaMontanaSim } from "@/lib/sim/stock/CopaMontanaSim";
import { COPA_MONTANA_CONFIG } from "@/lib/sim/stock/CopaMontanaConfig";
import { BMW_M6_GT3_SIM_PROFILE, createBmwM6Gt3Sim } from "@/lib/sim/gt3/BmwM6Gt3Sim";
import { BMW_M6_GT3_CONFIG } from "@/lib/sim/gt3/BmwM6Gt3Config";
import { MX5_GT4_SIM_PROFILE, createMx5Gt4Sim } from "@/lib/sim/gt3/Mx5Gt4Sim";
import { MX5_GT4_CONFIG } from "@/lib/sim/gt3/Mx5Gt4Config";
import { ASTON_VANTAGE_GTE_SIM_PROFILE, createAstonVantageGteSim } from "@/lib/sim/gt3/AstonVantageGteSim";
import { ASTON_VANTAGE_GTE_CONFIG } from "@/lib/sim/gt3/AstonVantageGteConfig";
import { PORSCHE_911_RSR_SIM_PROFILE, createPorsche911RsrSim } from "@/lib/sim/gt3/Porsche911RsrSim";
import { PORSCHE_911_RSR_CONFIG } from "@/lib/sim/gt3/Porsche911RsrConfig";
import { FERRARI_488_GTE_SIM_PROFILE, createFerrari488GteSim } from "@/lib/sim/gt3/Ferrari488GteSim";
import { FERRARI_488_GTE_CONFIG } from "@/lib/sim/gt3/Ferrari488GteConfig";
import { NISSAN_GTR_GT1_SIM_PROFILE, createNissanGtrGt1Sim } from "@/lib/sim/gt3/NissanGtrGt1Sim";
import { NISSAN_GTR_GT1_CONFIG } from "@/lib/sim/gt3/NissanGtrGt1Config";
import { F12007_SIM_PROFILE, createF12007Sim } from "@/lib/sim/f1-2007/F12007Sim";
import { F12007_CONFIG } from "@/lib/sim/f1-2007/F12007Config";
import { CAT04_SIM_PROFILE, createCat04Sim } from "@/lib/sim/fs/Cat04Sim";
import { CAT04_CONFIG } from "@/lib/sim/fs/Cat04Config";
import { VW_SCIROCCO_SIM_PROFILE, createVwSciroccoSim } from "@/lib/sim/road/VwSciroccoSim";
import { VW_SCIROCCO_CONFIG } from "@/lib/sim/road/VwSciroccoConfig";
import { KA100_KART_SIM_PROFILE, createKa100KartSim } from "@/lib/sim/kart/Ka100Sim";
import { KA100_KART_CONFIG } from "@/lib/sim/kart/Ka100Config";
import { LC26_ENGINE, LC26_TYRE_SETUP_RANGES } from "@/lib/sim/lc26-data";
import type { VehicleClassId as CarClassId } from "./vehicle-class";

/** Cold pressure (psi) and static camber (deg) a model's tyre setup is clamped to */
export interface TyreSetupRanges {
  coldPsiRange: readonly [number, number];
  frontCamberRange: readonly [number, number];
  rearCamberRange: readonly [number, number];
}

/**
 * Everything the game needs to know about a vehicle model (the physics a car drives on), in one place: adding a
 * model is one entry here. Values are read from the model's own config wherever it has them.
 */
export interface VehicleModel {
  id: VehicleModelId;
  classId: CarClassId;
  /**
   * A new car of this model on a circuit; `trackRoot` is the circuit mesh its ground queries hit. `bodyPlan`: the plan
   * of another body it wears (`CarDefinition.bodyPlan`), taken by the models that carry more than one body (the GT3)
   */
  createSim(track: BuiltTrackData, trackRoot: THREE.Object3D | null, bodyPlan?: readonly (readonly [number, number])[]): SimulatorCar;
  /** Rev limiter (rpm): the shift beep sounds 150 rpm short of it */
  limiterRpm: number;
  /** Top of the telemetry-out packet's rpm bar */
  telemetryMaxRpm: number;
  tyreSetupRanges: TyreSetupRanges;
  /** The chassis a ported body on this model is fitted to (axles, floor), and the axles it drives (the car's card) */
  rigConfig: Pick<CarPhysicsConfig, "chassis" | "aero" | "drivenAxle" | "awd" | "compoundSlots">;
  /** The model's own car (no ported GLB) has the GT3 dash and mirrors rather than the LC26 wheel display */
  gt3Cockpit: boolean;
  /** The plank throws sparks off the road at speed */
  floorSparks: boolean;
  /**
   * The one tyre this model runs in every compound slot (a road car's street tyre): the menus name it instead of
   * offering slicks and rain tyres. Absent: the soft / medium / hard / intermediate / wet choice
   */
  onlyTyre?: string;
  /**
   * The profile the game's car simulation (F12026CarSim) runs this model on: what a mod car's physics file patches
   * (mods/mod-physics.ts). Absent for the LC26, whose own simulation is another
   */
  simProfile?: CarSimProfile;
}

export const VEHICLE_MODELS: Readonly<Record<VehicleModelId, VehicleModel>> = {
  lc26: {
    id: "lc26",
    classId: "f1",
    createSim: (track, trackRoot) => {
      // On the rigid-body engine, unless the older one was asked for (`lc26-engine.ts`)
      if (lc26OnRigidBody()) return createLc26Sim(track, trackRoot);
      const car = new F1Physics2026(track);
      if (trackRoot) car.attachTrackRoot(trackRoot);
      return car;
    },
    limiterRpm: LC26_ENGINE.limiterRpm,
    telemetryMaxRpm: LC26_ENGINE.maxRpm,
    tyreSetupRanges: LC26_TYRE_SETUP_RANGES,
    simProfile: LC26_SIM_PROFILE,
    // No ported body runs on the LC26 model today; one would be fitted like the other F1 cars
    rigConfig: F12026_CAR_CONFIG,
    gt3Cockpit: false,
    floorSparks: true,
  },
  lc25: {
    id: "lc25",
    classId: "f1",
    createSim: (track, trackRoot) => createLc25Sim(track, trackRoot),
    limiterRpm: LC25_CAR_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 15000,
    tyreSetupRanges: LC25_SIM_PROFILE,
    simProfile: LC25_SIM_PROFILE,
    rigConfig: LC25_CAR_CONFIG,
    gt3Cockpit: false,
    floorSparks: true,
  },
  "f12026-car": {
    id: "f12026-car",
    classId: "f1",
    createSim: (track, trackRoot) => new F12026CarSim(track, trackRoot),
    limiterRpm: F12026_CAR_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 15000,
    tyreSetupRanges: F12026_SIM_PROFILE,
    simProfile: F12026_SIM_PROFILE,
    rigConfig: F12026_CAR_CONFIG,
    gt3Cockpit: false,
    floorSparks: true,
  },
  "amg-gt3": {
    id: "amg-gt3",
    classId: "gt3",
    createSim: (track, trackRoot, bodyPlan) => createAmgGt3Sim(track, trackRoot, bodyPlan),
    limiterRpm: AMG_GT3_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8250,
    tyreSetupRanges: AMG_GT3_SIM_PROFILE,
    simProfile: AMG_GT3_SIM_PROFILE,
    rigConfig: AMG_GT3_CONFIG,
    gt3Cockpit: true,
    floorSparks: false,
  },
  // LibreCorsa's own GT3: its body is its own GLB, which brings its own cameras
  "lc-gt3": {
    id: "lc-gt3",
    classId: "gt3",
    createSim: (track, trackRoot, bodyPlan) => createLcGt3Sim(track, trackRoot, bodyPlan),
    limiterRpm: LC_GT3_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8750,
    tyreSetupRanges: LC_GT3_SIM_PROFILE,
    simProfile: LC_GT3_SIM_PROFILE,
    rigConfig: LC_GT3_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  liana: {
    id: "liana",
    classId: "road",
    createSim: (track, trackRoot) => createSuzukiLianaSim(track, trackRoot),
    limiterRpm: SUZUKI_LIANA_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 7500,
    tyreSetupRanges: SUZUKI_LIANA_SIM_PROFILE,
    simProfile: SUZUKI_LIANA_SIM_PROFILE,
    rigConfig: SUZUKI_LIANA_CONFIG,
    // Its only body is the ported GLB, which brings its own cameras
    gt3Cockpit: false,
    floorSparks: false,
    get onlyTyre() {
      return t("game.tyres.street");
    },
  },
  "mtr-496r": {
    id: "mtr-496r",
    classId: "proto",
    createSim: (track, trackRoot) => createMtr496rSim(track, trackRoot),
    limiterRpm: MTR_496R_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 10_500,
    tyreSetupRanges: MTR_496R_SIM_PROFILE,
    simProfile: MTR_496R_SIM_PROFILE,
    rigConfig: MTR_496R_CONFIG,
    // Its only body is the ported GLB, which brings its own cameras
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Exzzeria's Zonda C12R: its only body is its ported GLB, which brings its own cameras
  "zonda-c12r": {
    id: "zonda-c12r",
    classId: "proto",
    createSim: (track, trackRoot) => createZondaC12rSim(track, trackRoot),
    limiterRpm: ZONDA_C12R_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 9000,
    tyreSetupRanges: ZONDA_C12R_SIM_PROFILE,
    simProfile: ZONDA_C12R_SIM_PROFILE,
    rigConfig: ZONDA_C12R_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // iballobar13's JS P4: its only body is its ported GLB, which brings its own cameras
  "ligier-jsp4": {
    id: "ligier-jsp4",
    classId: "proto",
    createSim: (track, trackRoot) => createLigierJsp4Sim(track, trackRoot),
    limiterRpm: LIGIER_JSP4_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: LIGIER_JSP4_SIM_PROFILE,
    simProfile: LIGIER_JSP4_SIM_PROFILE,
    rigConfig: LIGIER_JSP4_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // iballobar13's R8: its only body is its ported GLB, which brings its own cameras
  "audi-r8-hit": {
    id: "audi-r8-hit",
    classId: "hypercar",
    createSim: (track, trackRoot) => createAudiR8HitSim(track, trackRoot),
    limiterRpm: AUDI_R8_HIT_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 10000,
    tyreSetupRanges: AUDI_R8_HIT_SIM_PROFILE,
    simProfile: AUDI_R8_HIT_SIM_PROFILE,
    rigConfig: AUDI_R8_HIT_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Yezhrod's Oreca 07: its only body is its ported GLB, which brings its own cameras
  "oreca-07": {
    id: "oreca-07",
    classId: "proto",
    createSim: (track, trackRoot) => createOreca07Sim(track, trackRoot),
    limiterRpm: ORECA_07_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 10000,
    tyreSetupRanges: ORECA_07_SIM_PROFILE,
    simProfile: ORECA_07_SIM_PROFILE,
    rigConfig: ORECA_07_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Yezhrod's 680: its only body is its ported GLB, which brings its own cameras
  "vanwall-680": {
    id: "vanwall-680",
    classId: "hypercar",
    createSim: (track, trackRoot) => createVanwall680Sim(track, trackRoot),
    limiterRpm: VANWALL_680_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 10000,
    tyreSetupRanges: VANWALL_680_SIM_PROFILE,
    simProfile: VANWALL_680_SIM_PROFILE,
    rigConfig: VANWALL_680_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  "lc-lmdh": {
    id: "lc-lmdh",
    classId: "hypercar",
    createSim: (track, trackRoot) => createLcLmdhSim(track, trackRoot),
    limiterRpm: LC_LMDH_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 9000,
    tyreSetupRanges: LC_LMDH_SIM_PROFILE,
    simProfile: LC_LMDH_SIM_PROFILE,
    rigConfig: LC_LMDH_CONFIG,
    // Its only body is a ported GLB, which brings its own cameras
    gt3Cockpit: false,
    floorSparks: false,
  },
  // The classic Nissans: each only body is its ported GLB, which brings its own cameras
  "nissan-r33-jgtc": {
    id: "nissan-r33-jgtc",
    classId: "classic",
    createSim: (track, trackRoot) => createNissanR33Sim(track, trackRoot),
    limiterRpm: NISSAN_R33_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: NISSAN_R33_SIM_PROFILE,
    simProfile: NISSAN_R33_SIM_PROFILE,
    rigConfig: NISSAN_R33_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  "nissan-r32-jtcc": {
    id: "nissan-r32-jtcc",
    classId: "classic",
    createSim: (track, trackRoot) => createNissanR32Sim(track, trackRoot),
    limiterRpm: NISSAN_R32_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 9000,
    tyreSetupRanges: NISSAN_R32_SIM_PROFILE,
    simProfile: NISSAN_R32_SIM_PROFILE,
    rigConfig: NISSAN_R32_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Pfalzdriver's cars: each one's only body is its ported GLB, which brings its own cameras
  "bmw-m1-procar": {
    id: "bmw-m1-procar",
    classId: "classic",
    createSim: (track, trackRoot) => createBmwM1ProcarSim(track, trackRoot),
    limiterRpm: BMW_M1_PROCAR_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 10_000,
    tyreSetupRanges: BMW_M1_PROCAR_SIM_PROFILE,
    simProfile: BMW_M1_PROCAR_SIM_PROFILE,
    rigConfig: BMW_M1_PROCAR_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  "vw-scirocco-gtx": {
    id: "vw-scirocco-gtx",
    classId: "road",
    createSim: (track, trackRoot) => createVwSciroccoSim(track, trackRoot),
    limiterRpm: VW_SCIROCCO_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: VW_SCIROCCO_SIM_PROFILE,
    simProfile: VW_SCIROCCO_SIM_PROFILE,
    rigConfig: VW_SCIROCCO_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
    get onlyTyre() {
      return t("game.tyres.street");
    },
  },
  // NPanic's Chaparrals: each one's only body is its ported GLB, which brings its own cameras
  "chaparral-2d": {
    id: "chaparral-2d",
    classId: "classic",
    createSim: (track, trackRoot) => createChaparral2dSim(track, trackRoot),
    limiterRpm: CHAPARRAL_2D_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: CHAPARRAL_2D_SIM_PROFILE,
    simProfile: CHAPARRAL_2D_SIM_PROFILE,
    rigConfig: CHAPARRAL_2D_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  "chaparral-2d-67": {
    id: "chaparral-2d-67",
    classId: "classic",
    createSim: (track, trackRoot) => createChaparral2d67Sim(track, trackRoot),
    limiterRpm: CHAPARRAL_2D_67_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: CHAPARRAL_2D_67_SIM_PROFILE,
    simProfile: CHAPARRAL_2D_67_SIM_PROFILE,
    rigConfig: CHAPARRAL_2D_67_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Pfalzdriver's 934: its only body is its ported GLB, which brings its own cameras
  "porsche-934-rsr": {
    id: "porsche-934-rsr",
    classId: "classic",
    createSim: (track, trackRoot) => createPorsche934RsrSim(track, trackRoot),
    limiterRpm: PORSCHE_934_RSR_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 9000,
    tyreSetupRanges: PORSCHE_934_RSR_SIM_PROFILE,
    simProfile: PORSCHE_934_RSR_SIM_PROFILE,
    rigConfig: PORSCHE_934_RSR_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // iballobar13's Copa Montana: its only body is its ported GLB, which brings its own cameras
  "copa-montana": {
    id: "copa-montana",
    classId: "stock",
    createSim: (track, trackRoot) => createCopaMontanaSim(track, trackRoot),
    limiterRpm: COPA_MONTANA_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 7000,
    tyreSetupRanges: COPA_MONTANA_SIM_PROFILE,
    simProfile: COPA_MONTANA_SIM_PROFILE,
    rigConfig: COPA_MONTANA_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // vityaz's M6 GT3: its only body is its ported GLB, which brings its own cameras
  "bmw-m6-gt3": {
    id: "bmw-m6-gt3",
    classId: "gt3",
    createSim: (track, trackRoot, bodyPlan) => createBmwM6Gt3Sim(track, trackRoot, bodyPlan),
    limiterRpm: BMW_M6_GT3_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: BMW_M6_GT3_SIM_PROFILE,
    simProfile: BMW_M6_GT3_SIM_PROFILE,
    rigConfig: BMW_M6_GT3_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // iballobar13's MX-5 GT4: its only body is its ported GLB, which brings its own cameras
  "mx5-gt4": {
    id: "mx5-gt4",
    classId: "gt3",
    createSim: (track, trackRoot, bodyPlan) => createMx5Gt4Sim(track, trackRoot, bodyPlan),
    limiterRpm: MX5_GT4_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: MX5_GT4_SIM_PROFILE,
    simProfile: MX5_GT4_SIM_PROFILE,
    rigConfig: MX5_GT4_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Yezhrod's Vantage GTE: its only body is its ported GLB, which brings its own cameras
  "aston-vantage-gte": {
    id: "aston-vantage-gte",
    classId: "gt3",
    createSim: (track, trackRoot, bodyPlan) => createAstonVantageGteSim(track, trackRoot, bodyPlan),
    limiterRpm: ASTON_VANTAGE_GTE_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 9000,
    tyreSetupRanges: ASTON_VANTAGE_GTE_SIM_PROFILE,
    simProfile: ASTON_VANTAGE_GTE_SIM_PROFILE,
    rigConfig: ASTON_VANTAGE_GTE_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Yezhrod's 911 RSR: its only body is its ported GLB, which brings its own cameras
  "porsche-911-rsr": {
    id: "porsche-911-rsr",
    classId: "gt3",
    createSim: (track, trackRoot, bodyPlan) => createPorsche911RsrSim(track, trackRoot, bodyPlan),
    limiterRpm: PORSCHE_911_RSR_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 10000,
    tyreSetupRanges: PORSCHE_911_RSR_SIM_PROFILE,
    simProfile: PORSCHE_911_RSR_SIM_PROFILE,
    rigConfig: PORSCHE_911_RSR_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Yezhrod's 488 GTE Evo: its only body is its ported GLB, which brings its own cameras
  "ferrari-488-gte": {
    id: "ferrari-488-gte",
    classId: "gt3",
    createSim: (track, trackRoot, bodyPlan) => createFerrari488GteSim(track, trackRoot, bodyPlan),
    limiterRpm: FERRARI_488_GTE_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: FERRARI_488_GTE_SIM_PROFILE,
    simProfile: FERRARI_488_GTE_SIM_PROFILE,
    rigConfig: FERRARI_488_GTE_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Yezhrod's GT-R NISMO GT1: its only body is its ported GLB, which brings its own cameras
  "nissan-gtr-gt1": {
    id: "nissan-gtr-gt1",
    classId: "gt3",
    createSim: (track, trackRoot, bodyPlan) => createNissanGtrGt1Sim(track, trackRoot, bodyPlan),
    limiterRpm: NISSAN_GTR_GT1_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 8000,
    tyreSetupRanges: NISSAN_GTR_GT1_SIM_PROFILE,
    simProfile: NISSAN_GTR_GT1_SIM_PROFILE,
    rigConfig: NISSAN_GTR_GT1_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // Cimmerian Iter's 2007 grid: one physics for every team; each team's body is its ported GLB, chosen by the livery,
  // and brings its own cameras
  "f1-2007": {
    id: "f1-2007",
    classId: "f1",
    createSim: (track, trackRoot) => createF12007Sim(track, trackRoot),
    limiterRpm: F12007_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 20000,
    tyreSetupRanges: F12007_SIM_PROFILE,
    simProfile: F12007_SIM_PROFILE,
    rigConfig: F12007_CONFIG,
    gt3Cockpit: false,
    floorSparks: true,
  },
  // iballobar13's CAT04: its only body is its ported GLB, which brings its own cameras
  cat04: {
    id: "cat04",
    classId: "fs",
    createSim: (track, trackRoot) => createCat04Sim(track, trackRoot),
    limiterRpm: CAT04_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 14000,
    tyreSetupRanges: CAT04_SIM_PROFILE,
    simProfile: CAT04_SIM_PROFILE,
    rigConfig: CAT04_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
  // A KA100 Senior sprint kart on ohyeah2389's kart physics: one gear, a centrifugal clutch, rear brakes only. Its only
  // body is its ported GLB, which brings its own cameras
  ka100: {
    id: "ka100",
    classId: "road",
    createSim: (track, trackRoot) => createKa100KartSim(track, trackRoot),
    limiterRpm: KA100_KART_CONFIG.gearbox.gears.redline_rpm,
    telemetryMaxRpm: 17000,
    tyreSetupRanges: KA100_KART_SIM_PROFILE,
    simProfile: KA100_KART_SIM_PROFILE,
    rigConfig: KA100_KART_CONFIG,
    gt3Cockpit: false,
    floorSparks: false,
  },
};

export const vehicleModelSpec = (id: VehicleModelId): VehicleModel => VEHICLE_MODELS[id];

/**
 * A new car of a model on a circuit, on `profile` when the car has physics of its own (a mod car's physics file, run
 * by the game's car simulation), else the model's own
 */
export function createVehicleSim(
  vehicle: VehicleModelId,
  track: BuiltTrackData,
  trackRoot: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[],
  profile?: CarSimProfile,
): SimulatorCar {
  if (profile) return new F12026CarSim(track, trackRoot, profile);
  // Another body on the model (a mod car, the BMW on the AMG): the model's own profile with that body's outline
  const own = VEHICLE_MODELS[vehicle].simProfile;
  if (bodyPlan && own) return new F12026CarSim(track, trackRoot, { ...own, bodyPlan });
  return VEHICLE_MODELS[vehicle].createSim(track, trackRoot, bodyPlan);
}

export const isVehicleModelId = (value: unknown): value is VehicleModelId =>
  typeof value === "string" && Object.hasOwn(VEHICLE_MODELS, value);

/** The vehicle models an online room's class rule lets in: "any" every model, a class its own models */
/**
 * The tyre compounds a car's data fills, softest first: the garage, the pit wall and the pre-race show list these (a
 * super soft only on a car whose data has one). The first is the one the car starts on in the dry
 */
export function carTyreCompounds(vehicle: VehicleModelId): TireCompound[] {
  return carCompoundSlots(VEHICLE_MODELS[vehicle].rigConfig.compoundSlots);
}

/**
 * The compound a car switched to starts on: the last car's, but a car left on its own first (softest) compound starts
 * the next on that one's first (from any car to the F1 2007 its super soft, and back to the other car's soft)
 */
export function switchedCarCompound(
  last: TireCompound,
  lastCompounds: readonly TireCompound[] | undefined,
  nextCompounds: readonly TireCompound[] | undefined
): TireCompound {
  return last === (lastCompounds?.[0] ?? "soft") ? (nextCompounds?.[0] ?? "soft") : last;
}

export function vehicleModelsFor(rule: CarClassRule): VehicleModelId[] {
  return Object.values(VEHICLE_MODELS)
    .filter((m) => rule === "any" || m.classId === rule)
    .map((m) => m.id);
}
