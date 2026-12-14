import * as THREE from "three";
import { toPhysical } from "./to-physical";
import { applyMaskedMetallicFinish, applyPaintFinish, blueWeight, SATIN_CARBON, SATIN_PAINT, tagPaintDetail } from "./paint-finish";
import { isInteriorGlassMaterial, prepareCarSurfaceMaterial, registerFinishLobe } from "./car-surface";
import { PROBE_ENV_GAIN_KEY } from "./probe-env-gain";

/**
 * Shading clean-up for ported Sketchfab cars (`ported-car-model.ts`).
 *
 * The exports carry values from their sim-mod origins that look wrong under real PBR: the R25 and RB8 bodies are
 * metalness 0.5-0.8 at roughness 0 (chrome), the BMW's tyres are 75% metallic, and any material without an explicit
 * metalness falls back to the glTF default of 1.0, so plastics, belts and details render as polished metal.
 *
 * Classes by material name (the exports keep descriptive names: `sf25_paints`, `mercedes_paint`, `WCCARBODY`,
 * `Carpaint`, `Body`, `*_tread`, `*carbon*`); a channel with its own texture keeps its authored values:
 * - paint: satin (paint-finish.ts), a matte dielectric base under a thin low-gloss coat, at full Fresnel reflectance
 *   (the exports' KHR_materials_specular values of 0.17-0.4 left the paint reflecting a third of what lacquer
 *   does). Any other material the export gave a clearcoat is a painted panel too (the SF71H's sides and wings).
 *   The RB22's blue is metallic, masked from its paint texture (the red, yellow and black on it stay satin);
 * - decals, numbers and colour layers: the paint's matte base;
 * - tyres: rubber, never metallic, rough;
 * - carbon: dielectric weave under a light satin coat;
 * - real metal (chrome, alloy, rims, discs, exhaust, mirrors): keeps its metalness, roughness at least 0.15
 *   except mirrors;
 * - everything else: dielectric (metalness 0), roughness at least 0.3.
 */

const PAINT = /paint|carbody|body|livery|skin/i;
const INTERIOR = /int_|interior|_in\b|cockpit|seat|belt|cinture/i;
/** Cabin parts for the readability lift below (INTERIOR also takes `paint_` for interior, which body paint must not get) */
const CABIN = /(?:^|_)int_|interior|_in\b|cockpit|seat|belt|cinture/i;
const TYRE = /tyre|tire|tread|sidewall|rubber/i;
const CARBON = /carbon|carb|_cf\b|cockpit_cf/i;
const MIRROR = /mirror/i;
/** Unreal's placeholder material, which the AMG GT3 Evo's mirror glass and rear-view monitor were exported with */
const EVO_MIRROR_GLASS = "WorldGridMaterial";
const METAL = /chrome|metal|allu|alu\b|alloy|exhaust|rim|hub|disc|disk|brake|caliper|calliper|spoke|titanium|steel/i;
const GLASS = /glass|windshield|windscreen|visor|clearled|led|lcd|light/i;
const DECAL = /decal|sticker|stiker|number|logo|colou?r/i;
/** Cloth seats, belts and harnesses: a soft sheen at grazing angles (three's sheen lobe) */
const FABRIC = /seat_?cloth|seat_black|interior_seat|fabric|cloth|alcantara|suede|seat_?belt|harness|cintur/i;
/** Brushed or bead-blasted metal (not the wheels, discs or polished chrome): anisotropic highlights */
const BRUSHED = /brush|_alu\b|\balu\b|alumin|titan|steel|exhaust/i;
const NOT_BRUSHED = /rim|wheel|hub|dis[ck]|brake|spoke|calip|callip|chrome|mirror/i;
const FABRIC_SHEEN_ROUGHNESS = 0.8;
const BRUSHED_ANISOTROPY = 0.6;
/**
 * Floor on the linear baseColorFactor multiplier for textured non-glass AC/ported materials: `port_ac_car.py`'s
 * `dim ** 2.2` dimming over-crushed dark interior suede/leather/plastic textures down to ~0.12 linear multiplier
 * (0.0015 reflectance on Zonda C12R), making cabins read as pitch black.
 */
const TEXTURED_COLOR_FLOOR = 0.45;
/** Subtle IBL pickup boost for closed-cockpit interior materials so shaded cabins stay legible */
const INTERIOR_ENV_FLOOR = 1.35;

/** userData flag on an AC port's cabin trim (cabin-albedo-floor.ts liftCabinTrim raises it to real black) */
export const CABIN_TRIM_KEY = "lcCabinTrim";
/** Cabin trim an AC port names without the cabin words above (the Scirocco's `Dashboard`, `fabric_008`) */
const CABIN_TRIM = /dash|fabric|alcantara|suede|carpet/i;
/** Cabin parts that are lit, see-through or a shadow, and keep their own darkness: displays, gauges, lamps, symbols */
const NOT_TRIM = /lcd|screen|display|gauge|monitor|motec|led|light|lamp|glass|shadow|symbol|emissive|mirror|^null$|_null$/i;

/**
 * An AC port's cabin trim, by its name or KN5 material names (cabin-albedo-floor.ts): the ports only, whose textures
 * were painted for AC's gamma-space lighting; a displays' or lamps' material never
 */
function isAcCabinTrim(mat: THREE.Material, name: string): boolean {
  const kn5 = mat.userData?.kn5 as unknown;
  if (!Array.isArray(kn5)) return false;
  const std = mat as THREE.MeshStandardMaterial;
  if (std.transparent || std.emissiveMap || (std.emissive && std.emissive.getHex() !== 0)) return false;
  return isCabinTrimNamed([name, ...kn5.filter((s): s is string => typeof s === "string")]);
}

/** Whether a material's names (its own and its KN5 materials') make it cabin trim, not a display, lamp or shadow */
export function isCabinTrimNamed(names: readonly string[]): boolean {
  if (names.some((s) => NOT_TRIM.test(s))) return false;
  return names.some((s) => CABIN.test(s) || CABIN_TRIM.test(s));
}

/** Whether a material is a cabin part, by its name or (an AC port's generic `part_003`) by its KN5 material names */
function isCabinMaterial(mat: THREE.Material, name: string): boolean {
  if (CABIN.test(name)) return true;
  const kn5 = mat.userData?.kn5 as unknown;
  return Array.isArray(kn5) && kn5.some((s) => typeof s === "string" && CABIN.test(s));
}
/** Paints with metal flake, and which pixels of their colour texture carry it */
const METALLIC_PAINTS: readonly { name: RegExp; isMetal: (r: number, g: number, b: number) => number }[] = [
  { name: /^redbull_paint\b/i, isMetal: blueWeight },
];

const upgraded = new WeakMap<THREE.Material, THREE.Material>();
const flatChannels = new WeakMap<THREE.Texture, { rough: boolean; metal: boolean }>();

/**
 * Whether a metal / roughness map is a flat placeholder per channel (G roughness, B metal at ~1 everywhere): the
 * BMW's interior and exterior-detail maps are solid white, which makes the whole cockpit polished metal.
 */
function placeholderChannels(tex: THREE.Texture): { rough: boolean; metal: boolean } {
  const cached = flatChannels.get(tex);
  if (cached) return cached;
  let out = { rough: false, metal: false };
  const image = tex.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  if (typeof document !== "undefined" && image && image.width && image.height) {
    try {
      const size = 32;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(image, 0, 0, size, size);
        const px = ctx.getImageData(0, 0, size, size).data;
        let gMin = 255;
        let bMin = 255;
        for (let i = 0; i < px.length; i += 4) {
          gMin = Math.min(gMin, px[i + 1]);
          bMin = Math.min(bMin, px[i + 2]);
        }
        out = { rough: gMin > 240, metal: bMin > 240 };
      }
    } catch {
      // unreadable image: keep it
    }
  }
  flatChannels.set(tex, out);
  return out;
}

/** Dielectric F0 of 4 % (specular 1, white): what lacquer and resin reflect, unless a map says otherwise */
export function fullReflectance(p: THREE.MeshPhysicalMaterial): void {
  if (!p.specularIntensityMap) p.specularIntensity = 1;
  if (!p.specularColorMap) p.specularColor.setRGB(1, 1, 1);
}

/** Anisotropic filtering on every map of a material, not only the colour map: normal and roughness detail stays sharp at grazing angles */
export function sharpenCarMaps(mat: THREE.Material, anisotropy = 8): void {
  for (const v of Object.values(mat)) {
    if (v instanceof THREE.Texture && v.anisotropy < anisotropy) {
      v.anisotropy = anisotropy;
      v.needsUpdate = true;
    }
  }
}

/** Whether an AC port's GLB marks the material as car paint (glTF extras `kn5`: the KN5 shader names) */
function isKn5CarPaint(mat: THREE.Material): boolean {
  const kn5 = mat.userData?.kn5 as unknown;
  return Array.isArray(kn5) && kn5.some((s) => typeof s === "string" && /CARPAINT/i.test(s));
}

/** Whether the GLB gives the material a finish of its own from its AC values (glTF extras `acFinish`) */
export function hasAcFinish(mat: THREE.Material): boolean {
  return typeof mat.userData?.acFinish === "object" && mat.userData.acFinish !== null;
}

/** The cleaned-up material (shared: a source material used by several meshes maps to one result) */
export function cleanPortedCarMaterial(mat: THREE.Material): THREE.Material {
  const done = upgraded.get(mat);
  if (done) return done;
  const std = mat as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial) return mat;
  const name = mat.name ?? "";
  // Separate single-sided interior glass sheets (e.g. R32 JTCC Glass_IN, M1 Procar INT_GLASS) face the driver with
  // front faces; keep their tint light so the cockpit view stays clear on every quality preset (issue #371)
  if (isInteriorGlassMaterial(std) && std.opacity < 0.85) {
    std.opacity = Math.min(std.opacity, 0.14);
  }
  if (hasAcFinish(mat)) {
    // A finish the AC porter made from the material's own shader values (scripts/cars/port_ac_car.py `apply_ac_finish`):
    // its roughness, reflection head on and at grazing angles, and coat are the source's, kept as made
    const isPaint = (PAINT.test(name) && !INTERIOR.test(name) && !GLASS.test(name)) || isKn5CarPaint(mat);
    if (isPaint) tagPaintDetail(mat, SATIN_PAINT);
    // Cabin parts only (exterior rims, suspension and engine parts keep the porter's values)
    if (!isPaint && !std.transparent && !GLASS.test(name) && isCabinMaterial(mat, name)) {
      // Recover an over-crushed linear baseColorFactor on textured parts (e.g. Zonda C12R suede at 0.12)
      if (std.map) {
        const peak = Math.max(std.color.r, std.color.g, std.color.b);
        if (peak > 0.01 && peak < TEXTURED_COLOR_FLOOR) std.color.multiplyScalar(TEXTURED_COLOR_FLOOR / peak);
      }
      // Honor high authored ksAmbient (> 0.55, e.g. Zonda interior carbon ksAmbient = 1.0 over near-black weave) via IBL pickup
      const ac = mat.userData?.acFinish as { ksAmbient?: number } | undefined;
      const ksAmb = typeof ac?.ksAmbient === "number" && Number.isFinite(ac.ksAmbient) ? ac.ksAmbient : 0;
      const ambBoost = ksAmb > 0.55 ? Math.min(2.0, 1 + (ksAmb - 0.5) * 2.0) : 1;
      const minEnv = Math.max(INTERIOR_ENV_FLOOR, ambBoost);
      if ((std.envMapIntensity ?? 1) < minEnv) std.envMapIntensity = minEnv;
      // The reflection probe sets envMapIntensity on every car material: the lift reaches the cabin through its gain
      std.userData[PROBE_ENV_GAIN_KEY] = Math.max(std.envMapIntensity, minEnv);
    }
    // Cabin trim, which liftCabinTrim raises to real black once the model's meshes are known
    if (!isPaint && isAcCabinTrim(mat, name)) std.userData[CABIN_TRIM_KEY] = true;
    mat.needsUpdate = true;
    upgraded.set(mat, mat);
    prepareCarSurfaceMaterial(mat);
    return mat;
  }
  // a solid-white placeholder map says nothing: drop it and fall back to the rules below
  // Each map judged on its own channel (B for metal, G for roughness): glTF shares one texture between the two
  // slots, but a model with separate maps must not have its roughness decided by the metal map
  if (std.metalnessMap && placeholderChannels(std.metalnessMap).metal) {
    std.metalnessMap = null;
    std.metalness = 1;
  }
  if (std.roughnessMap && placeholderChannels(std.roughnessMap).rough) std.roughnessMap = null;
  const ownMetal = !!std.metalnessMap;
  const ownRough = !!std.roughnessMap;
  let out: THREE.Material = mat;

  if (std.transparent && !std.map && /window.*sticker|sticker.*window/i.test(name)) {
    // An untextured window-sticker mesh (e.g. AMG GT3 Evo's MI_Vehicle_Windows_Stickers) has no artwork and otherwise
    // sits inside every window as a 56% opaque black sheet on top of the glass itself
    std.opacity = 0;
    std.visible = false;
    std.userData.lcNoSurface = true;
    std.needsUpdate = true;
    upgraded.set(mat, std);
    return std;
  }

  if (name === EVO_MIRROR_GLASS) {
    // The AMG GT3 Evo's mirror glass and rear-view monitor carry Unreal's placeholder material, near-white. The live
    // rear view is an overlay on top of it (gt3-dash-display.ts gt3MirrorPatches), so with Mirrors off (Low's
    // default), in the views that don't draw them, and on every other Evo on track, this is what shows: dark glass
    // like the other cars' mirrors, not a white panel (#535, #204)
    std.color.setScalar(0.03);
    std.metalness = 0;
    std.roughness = 0.05;
  } else if (GLASS.test(name)) {
    // lights, screens and glass keep their look; only the metal default goes
    if (!ownMetal && std.metalness > 0.99) std.metalness = 0;
  } else if (TYRE.test(name)) {
    if (!ownMetal) std.metalness = 0;
    if (!ownRough) std.roughness = Math.max(std.roughness, 0.75);
  } else if (PAINT.test(name) && !INTERIOR.test(name)) {
    // The exports' metallic paint tinted reflections with the base colour and darkened the diffuse, a silver cast
    // over the livery (issues #53, #54); their mirror clearcoat read as a road car's, not a race car's satin
    const p = toPhysical(std);
    const metallic = METALLIC_PAINTS.find((m) => m.name.test(name));
    if (!metallic || !applyMaskedMetallicFinish(p, metallic.isMetal)) applyPaintFinish(p, SATIN_PAINT);
    fullReflectance(p);
    out = p;
  } else if (CARBON.test(name)) {
    const p = toPhysical(std);
    applyPaintFinish(p, SATIN_CARBON);
    if (INTERIOR.test(name)) p.clearcoat = 0.1;
    fullReflectance(p);
    out = p;
  } else if ((std as THREE.MeshPhysicalMaterial).clearcoat > 0) {
    // Painted panels the names do not call paint (the SF71H's Sides, Front_Wing, Rear_Wing): the export's clearcoat
    // says lacquer, and its mirror finish made the car a chrome toy
    const p = std as THREE.MeshPhysicalMaterial;
    applyPaintFinish(p, SATIN_PAINT);
    fullReflectance(p);
  } else if (DECAL.test(name)) {
    if (!ownMetal) std.metalness = 0;
    if (!ownRough) std.roughness = Math.max(std.roughness, SATIN_PAINT.roughness);
  } else if (MIRROR.test(name)) {
    // a mirror face stays a mirror
  } else if (FABRIC.test(name) && !CARBON.test(name)) {
    if (!ownMetal) std.metalness = 0;
    if (!ownRough) std.roughness = Math.max(std.roughness, 0.75);
    const p = toPhysical(std);
    p.sheenRoughness = FABRIC_SHEEN_ROUGHNESS;
    // The fibres' own colour, lifted: a dark seat's nap shows grey at grazing angles
    p.sheenColor.copy(p.color).lerp(new THREE.Color(1, 1, 1), 0.35);
    registerFinishLobe(p, (on) => {
      p.sheen = on ? 1 : 0;
    });
    out = p;
  } else if (METAL.test(name) || BRUSHED.test(name)) {
    if (!ownRough) std.roughness = Math.max(std.roughness, 0.15);
    if (BRUSHED.test(name) && !NOT_BRUSHED.test(name)) {
      const p = toPhysical(std);
      // car-surface.ts patches it wherever it is (the cabin too): its patch gives a mesh without UVs a tangent frame
      p.userData.lcAniso = true;
      registerFinishLobe(p, (on) => {
        p.anisotropy = on ? BRUSHED_ANISOTROPY : 0;
      });
      out = p;
    }
  } else {
    // Not named as metal: decals, colour layers, plastics and fabric are dielectrics (the exports' 0.5-0.8 left the
    // sponsor colours greyed and silvery)
    if (!ownMetal) std.metalness = 0;
    if (!ownRough) std.roughness = Math.max(std.roughness, 0.3);
  }
  // The exports' KHR_materials_specular dims every dielectric part to a fraction of a real F0; glass keeps its own
  if ((out as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial && !GLASS.test(name)) fullReflectance(out as THREE.MeshPhysicalMaterial);
  // Keep closed-cockpit interior materials readable in shaded cabins (recover crushed baseColorFactor + soft IBL floor)
  if (CABIN.test(name) && !out.userData.lcPaint && !std.transparent && !GLASS.test(name)) {
    const oStd = out as THREE.MeshStandardMaterial;
    if (oStd.map) {
      const peak = Math.max(oStd.color.r, oStd.color.g, oStd.color.b);
      if (peak > 0.01 && peak < TEXTURED_COLOR_FLOOR) oStd.color.multiplyScalar(TEXTURED_COLOR_FLOOR / peak);
    }
    if ((oStd.envMapIntensity ?? 1) < INTERIOR_ENV_FLOOR) oStd.envMapIntensity = INTERIOR_ENV_FLOOR;
    oStd.userData[PROBE_ENV_GAIN_KEY] = oStd.envMapIntensity;
  }
  // An AC port's cabin trim (an older port names it `part_009`), which liftCabinTrim raises to real black
  if (!out.userData.lcPaint && isAcCabinTrim(mat, name)) out.userData[CABIN_TRIM_KEY] = true;
  // An AC port's car paint (KN5 shader EXT_CARPAINT) that the name rules above did not take for paint still gets
  // the flake (its own values stay)
  if (!out.userData.lcPaint && isKn5CarPaint(mat)) tagPaintDetail(out, SATIN_PAINT);
  out.needsUpdate = true;
  upgraded.set(mat, out);
  prepareCarSurfaceMaterial(out);
  return out;
}

/**
 * The stock AMG GT3 model's materials, which skip the name rules above (they would flatten its metal grilles): every
 * part but the glass at full reflectance, and the paint under a glossy clearcoat
 */
export function cleanGt3Material(mat: THREE.Material): void {
  const p = mat as THREE.MeshPhysicalMaterial;
  if (!p.isMeshPhysicalMaterial) return;
  const name = mat.name ?? "";
  if (GLASS.test(name) || /glass|glaaass|glss|window/i.test(name)) return;
  fullReflectance(p);
  if (/Paint_/i.test(name)) applyPaintFinish(p, SATIN_PAINT);
  p.needsUpdate = true;
  prepareCarSurfaceMaterial(p);
}
