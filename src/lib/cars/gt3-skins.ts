import type { CarSkin } from "./car-registry";

/** Where the AMG GT3 Evo's painted atlas liveries are: beside the car's model on the hosted content (`carSkinBaseUrl`) */
const amgAtlas = (skinId: string): string => `/cars/amg-gt3/skins/${skinId}/atlas.webp`;

/**
 * Mercedes-AMG GT3 Evo liveries:
 * Default (`skins[0]`) is the Verstappen Racing Red Bull Daytona livery by overwu (after Road Rhym's design), then
 * Simon Getz's `#3 Team Verstappen Racing 24HN 2026`, both painted 2048px 5-panel atlases transferred from their ACC
 * liveries (CREDITS.md; the 24HN one replaces the GLB's own baked paint, which stays as the fallback while an atlas
 * loads or if it fails), then 7 current-grid procedural 2048px GT3 team liveries (`src/lib/render/gt3-livery-painter.ts`).
 */
export const AMG_GT3_SKINS: readonly CarSkin[] = [
  {
    id: "amg_verstappen_daytona",
    name: "#03 Verstappen Racing Daytona",
    swatch: ["#c8ccd2", "#1e3a8a", "#dc143c"],
    atlas: amgAtlas("amg_verstappen_daytona"),
  },
  {
    // Keeps the id of the model-paint livery it replaces, so a saved pick still finds it
    id: "verstappen_3",
    name: "#3 Verstappen Racing 24HN",
    swatch: ["#0d1c45", "#dc143c", "#f6c915"],
    atlas: amgAtlas("verstappen_3"),
  },
  {
    id: "amg_mamba_48",
    name: "#48 Mamba Racing",
    swatch: ["#e8cc00", "#007c36", "#111318"],
    procedural: "amg_mamba_48",
  },
  {
    id: "amg_iron_lynx_61",
    name: "#61 Iron Lynx (WEC)",
    swatch: ["#11141a", "#b0ea00", "#eef3f8"],
    procedural: "amg_iron_lynx_61",
  },
  {
    id: "amg_iron_lynx_79",
    name: "#79 Iron Lynx Cobalt",
    swatch: ["#0042b0", "#10141d", "#29ccf5"],
    procedural: "amg_iron_lynx_79",
  },
  {
    id: "amg_getspeed_17",
    name: "#17 GetSpeed Performance",
    swatch: ["#f2f5f9", "#131720", "#e11d2e"],
    procedural: "amg_getspeed_17",
  },
  {
    id: "amg_gruppem_99",
    name: "#99 GruppeM Racing",
    swatch: ["#dde4ec", "#d60024", "#0d2042"],
    procedural: "amg_gruppem_99",
  },
  {
    id: "amg_express_75",
    name: "#75 75 Express",
    swatch: ["#ff5a00", "#0e1117", "#f5c542"],
    procedural: "amg_express_75",
  },
  {
    id: "amg_silver_arrow_00",
    name: "#00 Affalterbach Works",
    swatch: ["#c7d0da", "#10141a", "#00d4be"],
    procedural: "amg_silver_arrow_00",
  },
];

/**
 * BMW M4 GT3 Evo liveries:
 * Default (`skins[0]`) is `#33 Verstappen Racing` (procedural 2048px matte navy/crimson/gold wrap),
 * followed by 6 current-grid procedural GT3 team liveries plus the original factory carbon stealth finish.
 */
export const BMW_M4_GT3_SKINS: readonly CarSkin[] = [
  {
    id: "bmw_verstappen_33",
    name: "#33 Verstappen Racing",
    swatch: ["#0d1c45", "#dc143c", "#f6c915"],
    procedural: "bmw_verstappen_33",
  },
  {
    id: "bmw_wrt_32",
    name: "#32 Team WRT Works",
    swatch: ["#f3f6fa", "#009fe3", "#e11d2e"],
    procedural: "bmw_wrt_32",
  },
  {
    id: "bmw_wrt_46",
    name: "#46 WRT \"Il Dottore\"",
    swatch: ["#0b2363", "#d8ec00", "#f4f7fb"],
    procedural: "bmw_wrt_46",
  },
  {
    id: "bmw_rowe_98",
    name: "#98 ROWE Racing",
    swatch: ["#13161d", "#f2f5f9", "#f2cf00"],
    procedural: "bmw_rowe_98",
  },
  {
    id: "bmw_schubert_11",
    name: "#11 Schubert Motorsport",
    swatch: ["#f5f7fa", "#008f36", "#13171f"],
    procedural: "bmw_schubert_11",
  },
  {
    id: "bmw_paul_miller_1",
    name: "#1 Paul Miller Racing",
    swatch: ["#f6f8fb", "#008e42", "#004da8"],
    procedural: "bmw_paul_miller_1",
  },
  {
    id: "bmw_turner_96",
    name: "#96 Turner Motorsport",
    swatch: ["#ebb800", "#003fa8", "#f8fafc"],
    procedural: "bmw_turner_96",
  },
  {
    id: "bmw_stealth_25",
    name: "#25 Factory Carbon Stealth",
    swatch: ["#14171d", "#2c333f", "#009fe3"],
    useModelPaint: true,
  },
];

/**
 * BMW M6 GT3 liveries, from vityaz's mod's own skins (scripts/cars/port_ac_car.py --skins-out writes
 * public/cars/bmw-m6-gt3/skins/skins.json): its test car, and the same car with its endurance lights and dash
 */
export const BMW_M6_GT3_SKINS: readonly CarSkin[] = [
  {
    id: "m6",
    name: "Test car",
    swatch: ["#383838", "#989898"],
    files: [],
    variant: "m6",
  },
  {
    id: "m6_endu",
    name: "Test car · endurance",
    swatch: ["#383838", "#989898"],
    files: ["int_decal_dash.png"],
    variant: "endu",
  },
];

/**
 * Porsche 911 RSR liveries, from Yezhrod's mod's own skins (scripts/cars/port_ac_car.py --skins-out writes
 * public/cars/porsche-911-rsr/skins/skins.json): the 2017-2020 Le Mans (LM24), WEC and ELMS cars. The Le Mans cars
 * wear their Le Mans parts (`lm24`); the first is the GLB's own paint
 */
export const PORSCHE_911_RSR_SKINS: readonly CarSkin[] = [
  {
    id: "2017_91_porsche_gt_team_lm24",
    name: "2017 #91 Porsche GT Team LM24",
    swatch: ["#d8d8e8", "#081818"],
    files: [],
    variant: "lm24",
  },
  {
    id: "2017_92_porsche_gt_team_lm24",
    name: "2017 #92 Porsche GT Team LM24",
    swatch: ["#d8d8e8", "#181818"],
    files: ["ext_banner.png", "sidelightnumber.png", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_56_team_project_1_lm24",
    name: "2018 #56 Team Project 1 LM24",
    swatch: ["#181818", "#f8c808"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_56_team_project_1_wec",
    name: "2018 #56 Team Project 1 WEC",
    swatch: ["#f8c808", "#181818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_77_dempsey-proton_competition_lm24",
    name: "2018 #77 Dempsey-Proton Competition LM24",
    swatch: ["#181818", "#68b8d8"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_77_dempsey-proton_competition_wec",
    name: "2018 #77 Dempsey-Proton Competition WEC",
    swatch: ["#181818", "#68b8d8"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_77_proton_competition_elms",
    name: "2018 #77 Proton Competition ELMS",
    swatch: ["#383838", "#080808"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_80_ebimotors_elms",
    name: "2018 #80 Ebimotors ELMS",
    swatch: ["#080818", "#d8b858"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_80_ebimotors_lm24",
    name: "2018 #80 Ebimotors LM24",
    swatch: ["#080818", "#d8b858"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_86_gulf_racing_elms",
    name: "2018 #86 Gulf Racing ELMS",
    swatch: ["#a8c8f8", "#f86818"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_86_gulf_racing_lm24",
    name: "2018 #86 Gulf Racing LM24",
    swatch: ["#a8c8f8", "#080818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_86_gulf_racing_wec",
    name: "2018 #86 Gulf Racing WEC",
    swatch: ["#a8c8f8", "#586888"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_88_dempsey-proton_competition_lm24",
    name: "2018 #88 Dempsey-Proton Competition LM24",
    swatch: ["#181818", "#585858"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_88_dempsey-proton_competition_wec",
    name: "2018 #88 Dempsey-Proton Competition WEC",
    swatch: ["#181818", "#585858"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_88_proton_competition_elms",
    name: "2018 #88 Proton Competition ELMS",
    swatch: ["#383838", "#f8f8f8"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_91_porsche_gt_team_lm24",
    name: "2018 #91 Porsche GT Team LM24",
    swatch: ["#f8f8f8", "#181848"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_91_porsche_gt_team_wec",
    name: "2018 #91 Porsche GT Team WEC",
    swatch: ["#d8d8e8", "#181818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_92_porsche_gt_team_lm24",
    name: "2018 #92 Porsche GT Team LM24",
    swatch: ["#d89898", "#684848"],
    files: ["ext_banner.png", "glass_and_lights_front.png", "sidelightnumber.png", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_92_porsche_gt_team_wec",
    name: "2018 #92 Porsche GT Team WEC",
    swatch: ["#d8d8e8", "#181818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2018_93_porsche_gt_team_lm24",
    name: "2018 #93 Porsche GT Team LM24",
    swatch: ["#d8d8e8", "#181818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_94_porsche_gt_team_lm24",
    name: "2018 #94 Porsche GT Team LM24",
    swatch: ["#d8d8e8", "#181818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2018_99_proton_competition_lm24",
    name: "2018 #99 Proton Competition LM24",
    swatch: ["#18b818", "#282828"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_56_team_project_1_elms",
    name: "2019 #56 Team Project 1 ELMS",
    swatch: ["#181818", "#585818"],
    files: ["ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2019_56_team_project_1_lm24",
    name: "2019 #56 Team Project 1 LM24",
    swatch: ["#181818", "#682808"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_77_dempsey-proton_competition_elms",
    name: "2019 #77 Dempsey-Proton Competition ELMS",
    swatch: ["#a8a8b8", "#181818"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2019_77_dempsey-proton_competition_lm24",
    name: "2019 #77 Dempsey-Proton Competition LM24",
    swatch: ["#181818", "#68b8d8"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_78_proton_competition_lm24",
    name: "2019 #78 Proton Competition LM24",
    swatch: ["#080818", "#f8f8f8"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_80_ebimotors_elms",
    name: "2019 #80 Ebimotors ELMS",
    swatch: ["#081838", "#b89848"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2019_86_gulf_racing_lm24",
    name: "2019 #86 Gulf Racing LM24",
    swatch: ["#a8c8f8", "#080818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_88_dempsey-proton_competition_lm24",
    name: "2019 #88 Dempsey-Proton Competition LM24",
    swatch: ["#181818", "#585858"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_88_proton_competition_elms",
    name: "2019 #88 Proton Competition ELMS",
    swatch: ["#0888c8", "#181848"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2019_91_porsche_gt_team_lm24",
    name: "2019 #91 Porsche GT Team LM24",
    swatch: ["#d8d8e8", "#181818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_92_porsche_gt_team_lm24",
    name: "2019 #92 Porsche GT Team LM24",
    swatch: ["#d8d8e8", "#181818"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_93_porsche_gt_team_lm24",
    name: "2019 #93 Porsche GT Team LM24",
    swatch: ["#e8e8f8", "#181818"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2019_94_porsche_gt_team_lm24",
    name: "2019 #94 Porsche GT Team LM24",
    swatch: ["#181818", "#787878"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2020_56_team_project_1_lm24",
    name: "2020 #56 Team Project 1 LM24",
    swatch: ["#f8f8f8", "#c8c8d8"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2020_56_team_project_1_wec",
    name: "2020 #56 Team Project 1 WEC",
    swatch: ["#f8c808", "#181818"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_57_team_project_1_lm24",
    name: "2020 #57 Team Project 1 LM24",
    swatch: ["#683888", "#381848"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2020_57_team_project_1_wec",
    name: "2020 #57 Team Project 1 WEC",
    swatch: ["#f8c808", "#181818"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_77_dempsey-proton_competition_lm24",
    name: "2020 #77 Dempsey-Proton Competition LM24",
    swatch: ["#68b8d8", "#181818"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2020_77_dempsey-proton_competition_wec",
    name: "2020 #77 Dempsey-Proton Competition WEC",
    swatch: ["#68b8d8", "#181818"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_77_proton_competition_elms",
    name: "2020 #77 Proton Competition ELMS",
    swatch: ["#080818", "#484858"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_78_proton_competition_lm24",
    name: "2020 #78 Proton Competition LM24",
    swatch: ["#0888c8", "#181848"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2020_78_proton_competition_wec",
    name: "2020 #78 Proton Competition WEC",
    swatch: ["#080818", "#f8f8f8"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_86_gulf_racing_elms",
    name: "2020 #86 Gulf Racing ELMS",
    swatch: ["#181818", "#682808"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_86_gulf_racing_lm24",
    name: "2020 #86 Gulf Racing LM24",
    swatch: ["#180818", "#682808"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2020_86_gulf_racing_wec",
    name: "2020 #86 Gulf Racing WEC",
    swatch: ["#181818", "#682808"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_88_dempsey_proton_competition_lm24",
    name: "2020 #88 Dempsey-Proton Competition LM24",
    swatch: ["#181818", "#585858"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2020_88_dempsey_proton_competition_wec",
    name: "2020 #88 Dempsey-Proton Competition WEC",
    swatch: ["#181818", "#585858"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_89_team_project_1_lm24",
    name: "2020 #89 Team Project 1 LM24",
    swatch: ["#181818", "#f8c808"],
    files: ["ext_banner.png", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
  {
    id: "2020_93_proton_competition_elms",
    name: "2020 #93 Proton Competition ELMS",
    swatch: ["#081818", "#089858"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
  },
  {
    id: "2020_99_dempsey_proton_competition_lm24",
    name: "2020 #99 Dempsey-Proton Competition LM24",
    swatch: ["#484858", "#181818"],
    files: ["ext_banner.png", "ext_carbon.jpg", "ext_carbon_heatshield.jpg", "ext_rim.jpg", "glass_and_lights_front.png", "sidelightnumber.png", "tyre_d.jpg", "vehicle_exterior_mm_ext.jpg"],
    variant: "lm24",
  },
];

/**
 * Ferrari 488 GTE Evo liveries, from Yezhrod's mod's own skins (scripts/cars/port_ac_car.py --skins-out writes
 * public/cars/ferrari-488-gte/skins/skins.json): the WEC and ELMS cars of 2018-2023, the GLB's own first. The 2018-2020
 * cars run without the later roof antenna (variant "wec", as their skins hide it)
 */
export const FERRARI_488_GTE_SKINS: readonly CarSkin[] = [
  { id: "2018_51_af_corse_wec", name: "2018 #51 AF Corse WEC", swatch: ["#980808", "#181818"], files: [], variant: "wec" },
  { id: "2018_71_af_corse_wec", name: "2018 #71 AF Corse WEC", swatch: ["#980808", "#181818"], files: ["vehicle_exterior_mm_ext.jpg"], variant: "wec" },
  { id: "2019_51_luzich_racing_elms", name: "2019 #51 Luzich Racing ELMS", swatch: ["#181818", "#a80808"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2019_55_spirit_of_race_elms", name: "2019 #55 Spirit of Race ELMS", swatch: ["#081818", "#f8f8f8"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2019_60_kessel_racing_elms", name: "2019 #60 Kessel Racing ELMS", swatch: ["#181818", "#0848a8"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2019_66_jmw_motorsport_elms", name: "2019 #66 JMW Motorsport ELMS", swatch: ["#e8b808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2019_83_kessel_racing_elms", name: "2019 #83 Kessel Racing ELMS", swatch: ["#0848a8", "#082858"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_51_af_corse_elms", name: "2020 #51 AF Corse ELMS", swatch: ["#980808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_51_af_corse_wec", name: "2020 #51 AF Corse WEC", swatch: ["#980808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_54_af_corse_elms", name: "2020 #54 AF Corse ELMS", swatch: ["#c8c8d8", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_54_af_corse_wec", name: "2020 #54 AF Corse WEC", swatch: ["#a8a8b8", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_55_spirit_of_race_elms", name: "2020 #55 Spirit of Race ELMS", swatch: ["#081818", "#f8f8f8"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_60_iron_lynx_elms", name: "2020 #60 Iron Lynx ELMS", swatch: ["#181818", "#787808"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_62_red_river_sport_wec", name: "2020 #62 Red River Sport WEC", swatch: ["#680818", "#f8f8f8"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_66_jmw_motorsport_elms", name: "2020 #66 JMW Motorsport ELMS", swatch: ["#e8c808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_70_mr_racing_wec", name: "2020 #70 MR Racing WEC", swatch: ["#181818", "#d8d8e8"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_71_af_corse_wec", name: "2020 #71 AF Corse WEC", swatch: ["#980808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_74_kessel_racing_elms", name: "2020 #74 Kessel Racing ELMS", swatch: ["#f8f8f8", "#d82818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_83_af_corse_wec", name: "2020 #83 AF Corse WEC", swatch: ["#f8f8f8", "#181818"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_83_iron_lynx_elms", name: "2020 #83 Iron Lynx ELMS", swatch: ["#c80848", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2020_88_af_corse_elms", name: "2020 #88 AF Corse ELMS", swatch: ["#f8f8f8", "#181818"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"], variant: "wec" },
  { id: "2021_388_rinaldi_racing_wec", name: "2021 #388 Rinaldi Racing WEC", swatch: ["#f80808", "#181818"], files: ["ext_cbn.jpg", "ext_glass_sponsor.jpg", "ext_rims.jpg", "vehicle_exterior_mm_ext.jpg", "wc_team_body1_fl.jpg", "wheel_b.jpg"] },
  { id: "2021_47_cetilar_racing_wec", name: "2021 #47 Cetilar Racing WEC", swatch: ["#082888", "#080818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_51_af_corse_wec", name: "2021 #51 AF Corse WEC", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_52_af_corse_wec", name: "2021 #52 AF Corse WEC", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_54_af_corse_wec", name: "2021 #54 AF Corse WEC", swatch: ["#a8a8b8", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_55_spirit_of_race_elms", name: "2021 #55 Spirit of Race ELMS", swatch: ["#f8f8f8", "#081818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_57_kessel_racing_wec", name: "2021 #57 Kessel Racing WEC", swatch: ["#d8d808", "#181818"], files: ["ext_glass_sponsor.jpg", "ext_rims.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_60_iron_lynx_elms", name: "2021 #60 Iron Lynx ELMS", swatch: ["#f8f808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_60_iron_lynx_wec", name: "2021 #60 Iron Lynx WEC", swatch: ["#f8f808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_61_af_corse_elms", name: "2021 #61 AF Corse ELMS", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_61_af_corse_wec", name: "2021 #61 AF Corse WEC", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_66_jmw_motorsport_elms", name: "2021 #66 JMW Motorsport ELMS", swatch: ["#181818", "#e8c808"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_71_inception_racing_wec", name: "2021 #71 Inception Racing WEC", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_80_iron_lynx_elms", name: "2021 #80 Iron Lynx ELMS", swatch: ["#f8f8f8", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_83_af_corse_wec", name: "2021 #83 AF Corse WEC", swatch: ["#989898", "#181818"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_83_iron_lynx_elms", name: "2021 #83 Iron Lynx ELMS", swatch: ["#181818", "#e80878"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_85_iron_lynx_wec", name: "2021 #85 Iron Lynx WEC", swatch: ["#181818", "#e80878"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2021_88_af_corse_elms", name: "2021 #88 AF Corse ELMS", swatch: ["#989898", "#484848"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_21_af_corse_wec", name: "2022 #21 AF Corse WEC", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_21_af_corse_wec_bahrein", name: "2022 #21 AF Corse WEC Bahrain", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_21_af_corse_wec_spa", name: "2022 #21 AF Corse WEC Spa", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_21_af_corse_wec_sebring", name: "2022 #21 AF Corse WEC Sebring", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_32_rinaldi_racing_elms", name: "2022 #32 Rinaldi Racing ELMS", swatch: ["#f80808", "#181818"], files: ["ext_cbn.jpg", "ext_glass_sponsor.jpg", "ext_rims.jpg", "vehicle_exterior_mm_ext.jpg", "wc_team_body1_fl.jpg", "wheel_b.jpg"] },
  { id: "2022_33_rinaldi_racing_elms", name: "2022 #33 Rinaldi Racing ELMS", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "ext_rims.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_51_af_corse_wec", name: "2022 #51 AF Corse WEC", swatch: ["#e80808", "#181818"], files: ["int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_52_af_corse_wec", name: "2022 #52 AF Corse WEC", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_54_af_corse_wec", name: "2022 #54 AF Corse WEC", swatch: ["#a8a8b8", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_55_spirit_of_race_elms", name: "2022 #55 Spirit of Race ELMS", swatch: ["#081818", "#f8f8f8"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_57_kessel_racing_elms", name: "2022 #57 Kessel Racing ELMS", swatch: ["#e8f808", "#181818"], files: ["ext_glass_sponsor.jpg", "ext_rims.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_60_iron_lynx_elms", name: "2022 #60 Iron Lynx ELMS", swatch: ["#e8e808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_60_iron_lynx_wec", name: "2022 #60 Iron Lynx WEC", swatch: ["#e8e808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_66_jmw_motorsport_elms", name: "2022 #66 JMW Motorsport ELMS", swatch: ["#181818", "#b8c8d8"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_71_spirit_of_race_wec", name: "2022 #71 Spirit of Race WEC", swatch: ["#c80808", "#580808"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_83_iron_lynx_elms", name: "2022 #83 Iron Lynx ELMS", swatch: ["#e80878", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2022_85_iron_lynx_wec", name: "2022 #85 Iron Lynx WEC", swatch: ["#e80878", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_21_af_corse_wec_rd1_sebring", name: "2023 #21 AF Corse WEC Sebring", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_21_af_corse_wec_rd2_portimao", name: "2023 #21 AF Corse WEC Portimao", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_21_af_corse_wec_rd3_spa", name: "2023 #21 AF Corse WEC Spa", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_21_af_corse_wec_rd5_monza", name: "2023 #21 AF Corse WEC Monza", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_21_af_corse_wec_rd6_fuji", name: "2023 #21 AF Corse WEC Fuji", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_21_af_corse_wec_rd7_bahrain", name: "2023 #21 AF Corse WEC Bahrain", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_50_formula_racing_elms", name: "2023 #50 Formula Racing ELMS", swatch: ["#680808", "#181818"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_51_af_corse_elms", name: "2023 #51 AF Corse ELMS", swatch: ["#e80808", "#0858a8"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_54_af_corse_wec_rd1_sebring", name: "2023 #54 AF Corse WEC Sebring", swatch: ["#a8a8b8", "#686878"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_54_af_corse_wec_rd2_portimao", name: "2023 #54 AF Corse WEC Portimao", swatch: ["#a8a8b8", "#686878"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_54_af_corse_wec_rd3_spa", name: "2023 #54 AF Corse WEC Spa", swatch: ["#a8a8b8", "#686878"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_54_af_corse_wec_rd5_monza", name: "2023 #54 AF Corse WEC Monza", swatch: ["#a8a8b8", "#686878"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_54_af_corse_wec_rd6_fuji", name: "2023 #54 AF Corse WEC Fuji", swatch: ["#a8a8b8", "#686878"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_54_af_corse_wec_rd7_bahrain", name: "2023 #54 AF Corse WEC Bahrain", swatch: ["#a8a8b8", "#686878"], files: ["ext_glass_sponsor.jpg", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_55_spirit_of_race_elms", name: "2023 #55 Spirit of Race ELMS", swatch: ["#f8f8f8", "#081818"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_57_kessel_racing_elms", name: "2023 #57 Kessel Racing ELMS", swatch: ["#e8f808", "#181818"], files: ["ext_glass_sponsor.jpg", "glass_rear.png", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_57_kessel_racing_wec", name: "2023 #57 Kessel Racing WEC", swatch: ["#e8f808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_66_jmw_motorsport_elms", name: "2023 #66 JMW Motorsport ELMS", swatch: ["#d8f808", "#181818"], files: ["ext_calipers_hub_spring.jpg", "ext_glass_sponsor.jpg", "ext_rims.jpg", "glass_rear.png", "int_occ_metal_carpaint.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_83_richard_mille_wec_rd1_sebring", name: "2023 #83 Richard Mille WEC Sebring", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_83_richard_mille_wec_rd2_portimao", name: "2023 #83 Richard Mille WEC Portimao", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_83_richard_mille_wec_rd2_spa", name: "2023 #83 Richard Mille WEC Spa", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_83_richard_mille_wec_rd5_monza", name: "2023 #83 Richard Mille WEC Monza", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_83_richard_mille_wec_rd6_fuji", name: "2023 #83 Richard Mille WEC Fuji", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
  { id: "2023_83_richard_mille_wec_rd7_bahrain", name: "2023 #83 Richard Mille WEC Bahrain", swatch: ["#e80808", "#181818"], files: ["ext_glass_sponsor.jpg", "vehicle_exterior_mm_ext.jpg", "wheel_b.jpg"] },
];
