import * as THREE from "three";
import { placeholderMaterial } from "@/lib/render/placeholder-material";
import { attachWheelBlur, disposeWheelBlur } from "@/lib/render/wheel-blur";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { createGltfLoader } from "@/lib/render/gltf-loader";
import { carTextureBudget, decodeImageAt } from "@/lib/render/car-texture-budget";
import { lightCarMemory } from "@/lib/render/car-memory";
import { assetProgress } from "@/lib/loading/asset-progress";
import { withBasePath } from "@/lib/base-path";
import type { CarTelemetry, TireCompound } from "@/types/f1";
import type { PortedSkin, SimCarRig } from "@/lib/car-builder-2026";
import type { Lc26ModelInstance } from "@/lib/lc26-car-model";
import { installTyreDeformation, type TyreDeformationHandle } from "@/lib/render/tyre-deformation";
import type { GtTyreBrand } from "@/lib/render/gt-tyre-sidewall";
import { CABIN_TRIM_KEY, cleanPortedCarMaterial, sharpenCarMaps } from "@/lib/render/ported-car-materials";
import { liftCabinTrim } from "@/lib/render/cabin-albedo-floor";
import { hasBrakeDisc, installBrakeGlow, type BrakeGlow } from "@/lib/render/brake-glow";
import { markPerCarCopy } from "@/lib/render/car-pool-source";
import {
  relativeMatrix,
  updateCorners,
  WHEEL_NODES,
  WHEEL_SIDES,
  type RigCorner,
  type WheelSeating,
} from "@/lib/render/corner-rig";
import { singlePassTransparency } from "@/lib/render/static-scene";
import { bodyFloorClearance, type StaticFloor } from "@/lib/render/body-floor";
import { disableCarCastShadow } from "@/lib/render/car-shadow-proxy";
import { installShadowTwin, type ShadowTwin } from "@/lib/render/car-shadow-twin";
import { moveToDetailLayer, PORTED_OPPONENT_MICRO } from "@/lib/render/layers";
import { mergeStaticMeshesByMaterial } from "@/lib/render/merge-static-meshes";
import { createOpponentLodController, type OpponentLodController } from "@/lib/render/car-lod";
import {
  clearAllProceduralLiveryCaches,
  installPortedProceduralLivery,
  isProceduralPaintMesh,
  PROCEDURAL_PROFILE_BY_MATERIAL,
  type ProceduralBodyProfile,
  type ProceduralLiveryController,
  type ProceduralLiverySurface,
} from "@/lib/render/ported-procedural-livery";
import { installPortedDriver, type PortedDriver } from "@/lib/render/ported-driver";
import { createDriverHelmet, type DriverHelmet } from "@/lib/render/driver-helmet";
import { createDriverFigure, type DriverFigure } from "@/lib/render/driver-figure";
import { whenNodePatchesStart } from "@/lib/render/node-patches";
import type { CarExtFx } from "@/lib/render/car-ext-fx-types";
import {
  CarExtFxController,
  collectExtFxPreservedMaterials,
  collectExtFxPreservedNodes,
  parseCarExtFx,
  withoutProceduralWipers,
} from "@/lib/render/car-ext-fx";
import { extNodeNameKeys } from "@/lib/render/car-ext-signals";

/**
 * Cars ported to one GLB each (a registry car's `modelUrl`), on any vehicle model. Node layout:
 *   CAR (extras: wheelCentres, tyreRadius, tyreHalfWidth, cameras, steer)
 *     BODY      body, driver and fixed interior (sprung)
 *     STEER     steering wheel pivot, column along its local +Z (optional)
 *     WHEEL_xx  hub pivot at the tread centre in the car's axes; children WHEEL_xx_RIM / WHEEL_xx_TYRE
 *     HUB_xx    a corner's parts that steer and ride with the wheel but don't spin (an upright, a fixed hub fairing),
 *               at the same centre (optional)
 *     DRIVER    the mod's driver, skinned, with its steering and shift clips (optional; render/ported-driver.ts)
 * Model space: +X left, +Y up, +Z forward, floor at y = 0 (the rig's axes). `chassis` puts the model's axle midpoint
 * on the vehicle model's.
 */
export interface PortedCarOptions {
  url: string;
  chassis: { wheelbase: number; frontWeightFraction: number; maxRoadWheelDeg: number };
  /** Steering wheel rotation each way at full lock (deg) */
  steerLockDeg: number;
  /**
   * The vehicle model's floor at rest (`staticFloorOf`): the body (and the cameras and steering wheel on it) moves
   * on its wheels until its floor is there, since exports model it at any height (some in a showroom pose well above
   * the wheels, which floated over the road). The wheels stay on the road.
   */
  floor: StaticFloor;
  /**
   * Rig-space cameras to use instead of the GLB's own (e.g. the AMG GT3's for every car on the GT3 model, or the
   * LC-LMDH's tuned cockpit sightline), built from where this model's steering wheel and front axle landed in rig space
   */
  cameraAnchors?: (fit: PortedCameraFit, glbAnchors: Lc26ModelInstance["cameraAnchors"]) => Lc26ModelInstance["cameraAnchors"];
  /** A 2018+ car: its tyres get the 2026 Pirelli sidewall, recoloured by the compound (the model's own otherwise) */
  pirelliSidewall?: boolean;
  /** Non-F1 racing car GT tyre sidewall brand (sagatron918 packs, `gt-tyre-sidewall.ts`) */
  gtSidewall?: GtTyreBrand | null;
  /**
   * A livery of the car's own to wear instead of the paint its GLB was made in: its files (`carSkinBaseUrl`) replace
   * the textures of the materials the GLB's `skinMaps` extras name
   */
  skin?: PortedSkin | null;
  /** Opponent car: casts shadows through a 1-draw proxy on SHADOW_PROXY_LAYER instead of its full mesh hierarchy */
  opponent?: boolean;
  /**
   * The windscreen pass sweeps the model's own wiper (windscreen-water.ts `carHasOwnWiper`): the extension's procedural
   * wipers are left out (`withoutProceduralWipers`)
   */
  ownWiper?: boolean;
  /**
   * The player's car on WebGL: its rigid bodywork casts the sun's shadow through one twin per face side
   * (car-shadow-twin.ts) instead of every body mesh; the parts that move or swap cast as before
   */
  shadowTwin?: boolean;
}

/** A ported model's driver and nose in rig space, once loaded */
export interface PortedCameraFit {
  /** Centre of the steering wheel's meshes (null: no `STEER` node) */
  steerCentre: THREE.Vector3 | null;
  /** Front axle line (z) */
  frontAxleZ: number;
}

interface PortedExtras {
  wheelCentres?: Record<string, [number, number, number]>;
  tyreRadius?: Record<string, number>;
  tyreHalfWidth?: Record<string, number>;
  cameras?: Partial<Record<string, { pos: [number, number, number]; pitchDeg: number; fov: number }>>;
  /** The wheel's shift lights (ported-wheel-dash.ts), handed on to the `STEER` node */
  revLeds?: unknown;
  /** The texts digital_instruments.ini draws (ac-digital-items.ts), handed on to the `STEER` node */
  digitalItems?: unknown;
  /** GLB material name -> the file of a livery that replaces its colour texture */
  skinMaps?: Record<string, string>;
  /** PART_ node -> the livery variants that show it (`CarSkin.variant`, "base" for a livery that names none) */
  partVariants?: Record<string, string[]>;
  /** Car extension effects manifest (scripts/cars/ac_ext_config.py -> render/car-ext-fx.ts) */
  extFx?: CarExtFx;
}

/** Livery textures, loaded once each and shared by every car wearing them */
const skinTextures = new Map<string, Promise<THREE.Texture | null>>();

function loadSkinTexture(url: string, like: THREE.Texture | null): Promise<THREE.Texture | null> {
  let tex = skinTextures.get(url);
  if (!tex) {
    tex = new THREE.TextureLoader()
      .loadAsync(withBasePath(url))
      .then(async (t) => {
        const img = t.image as HTMLImageElement | undefined;
        if (img && typeof img.decode === "function") await img.decode().catch(() => {});
        // On a phone no bigger than the texture it replaces, which the body's budget may have shrunk (#283)
        const own = like?.image as { width?: number; height?: number } | undefined;
        if (img?.naturalWidth && own?.width && own.height && lightCarMemory() && typeof createImageBitmap === "function") {
          const scale = Math.sqrt((own.width * own.height) / (img.naturalWidth * img.naturalHeight));
          if (scale < 1) {
            const size = { width: Math.max(1, Math.round(img.naturalWidth * scale)), height: Math.max(1, Math.round(img.naturalHeight * scale)) };
            (t as THREE.Texture<HTMLImageElement | ImageBitmap>).image = await decodeImageAt(img, size).catch(() => img);
          }
        }
        // As the GLB's own: glTF UVs (no flip), sRGB colour, repeating
        t.flipY = false;
        t.colorSpace = THREE.SRGBColorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = like?.anisotropy ?? 4;
        t.needsUpdate = true;
        return t;
      })
      .catch((err) => {
        console.warn(`Livery texture ${url} not loaded, keeping the model's paint`, err);
        return null;
      });
    skinTextures.set(url, tex);
  }
  return tex;
}

/** Disposes and clears cached skin textures (used by offline batch thumbnail rendering to cap VRAM across dozens of skins) */
export async function clearSkinTextureCache(): Promise<void> {
  clearAllProceduralLiveryCaches();
  const entries = [...skinTextures.values()];
  skinTextures.clear();
  for (const p of entries) {
    const tex = await p;
    tex?.dispose();
  }
}

const WHEELS = WHEEL_NODES;
const SIDE = WHEEL_SIDES;
const CAMERA_KEYS = ["cockpit", "tcam", "dash", "bumper", "nearChase", "farChase"] as const;

/**
 * The T-cam (model space, m) of ports whose GLB put it over a roof aerial, by the GLB's file name: the porter took the
 * aerial's tip (a rod 6-20 mm across) for the roof over the driver and set the camera 22 cm over that, 23-35 cm higher
 * than over the roof itself. Lowered where it was, the aerial would stand in the middle of the view, so each goes 22 cm
 * over the roof (as on every other port) just far enough forward that its aerials are behind it, out of any frame.
 * The GLBs keep the porter's until they are ported again.
 */
export const TCAM_CLEAR_OF_AERIALS: Readonly<Record<string, readonly [number, number, number]>> = {
  // a 31 cm aerial over the driver and a 15 cm post at the roof's front edge: ahead of both, over the roof's 1.20 m
  // (the GLB's was 1.765 m, 0.80 m over the eyes against 0.44-0.57 on the GT ports)
  "porsche-911-rsr.glb": [0, 1.42, 0.1],
  // a 33 cm aerial over the driver: just ahead of it, over the roof's 1.13 m (the GLB's 1.70 m)
  "vanwall-680.glb": [0, 1.35, 0.27],
  // a 22 cm aerial 20 cm left of the centre line, ahead of the driver: ahead of it, over the roof's front edge at
  // 1.07 m (the GLB's 1.584 m)
  "mtr-496r.glb": [0, 1.29, -0.03],
};

const templates = new Map<string, Promise<THREE.Group | null>>();
/** Templates loaded before a WebGPU session started: made again for it (whenNodePatchesStart) */
const settledTemplates = new Set<string>();
whenNodePatchesStart(() => {
  for (const url of settledTemplates) templates.delete(url);
  settledTemplates.clear();
});

/**
 * The `CAR` root a ported GLB's extras sit on. Found by its `wheelCentres`, not its name: three's GLTFLoader names the
 * scene before its nodes, so in a GLB whose scene is also called "CAR" (the GT3 ports') the root node loads as
 * "CAR_1" and `getObjectByName("CAR")` returns the scene, which has no extras.
 */
export function portedCarRoot(model: THREE.Object3D): THREE.Object3D {
  let root: THREE.Object3D | undefined;
  model.traverse((o) => {
    if (!root && (o.userData as Partial<PortedExtras> | undefined)?.wheelCentres) root = o;
  });
  return root ?? model.getObjectByName("CAR") ?? model;
}

/** Named body nodes/materials kept unmerged so headlight, taillight, mirror and dash hooks can find them cleanly */
const PRESERVED_BODY_NODE_RE = /(?:^|[^a-z])(?:head|light|lamp|tail|brake|stop|rear_?led|mirror|dash|display|screen|glass|lens|beam|bulb|drl|fog)/i;

/** Steering-wheel nodes/materials kept unmerged so live displays, shift LEDs and LCD overlays remain addressable */
const PRESERVED_STEER_NODE_RE = /(?:^|[^a-z])(?:display|screen|lcd|led|light|lamp|dash|glass|lens)/i;

/** Exact mirror-glass material names on ported cars (keeps exterior mirror housings out of micro-culling) */
const OPPONENT_MIRROR_MAT_RE = /^mirror(?:_face|_glass|_\d+)?$/i;

/** Close-range opponent micro-detail materials: kept off probe/mirrors on DETAIL_LAYER and hidden at LOD1 */
const OPPONENT_MICRO_MAT_RE =
  /(?:^|[^a-z])(?:int_|interior|cockpit|seat(?:_|s|\b)|headrest|(?:seat_?)?belt|harness|cintur|dash(?:board|_|\b)|display|screen|lcd|gauge|motec|calip|callip|exhaust|headliner)/i;

/** Exterior glass, windows and lamps must stay on layer 0 and remain visible at LOD1 */
const OPPONENT_MICRO_EXCLUDE_RE =
  /(?:wind_?screen|wind_?shield|window|glass|head_?light|head_?lamp|tail_?light|tail_?lamp|brake_?light|brake_?lamp|rear_?led|stop_?light|stop_?lamp|lamp|drl|fog)/i;

function isOpponentMicroMaterial(m: THREE.Material): boolean {
  if (m.transparent) return false;
  const name = m.name ?? "";
  if (OPPONENT_MIRROR_MAT_RE.test(name)) return true;
  if (OPPONENT_MICRO_EXCLUDE_RE.test(name)) return false;
  return OPPONENT_MICRO_MAT_RE.test(name);
}

/**
 * LC-LMDH cockpit sightline anchor relative to the steering-wheel centre: moves the eye forward and slightly lower
 * under the low prototype canopy (`[-0.008, +0.161, -0.262]` m, `-4°` pitch, `58°` FOV) so corners ahead open up past
 * the carbon roof visor and A-pillar while keeping the full steering-wheel LCD in view.
 */
export const LC_LMDH_COCKPIT_FROM_STEER = [-0.008, 0.161, -0.262] as const;

export function lcLmdhCameraAnchors(
  fit: PortedCameraFit,
  glbAnchors: Lc26ModelInstance["cameraAnchors"]
): Lc26ModelInstance["cameraAnchors"] {
  if (!fit.steerCentre) return glbAnchors;
  const [dx, dy, dz] = LC_LMDH_COCKPIT_FROM_STEER;
  const cockpitPos = new THREE.Vector3(fit.steerCentre.x + dx, fit.steerCentre.y + dy, fit.steerCentre.z + dz);
  const cockpit = {
    pos: cockpitPos,
    pitchRad: -4 * THREE.MathUtils.DEG2RAD,
    fovDeg: 58,
  };
  return {
    ...glbAnchors,
    cockpit,
    shoulder: {
      pos: cockpitPos.clone().add(new THREE.Vector3(0, 0.18, -0.3)),
      pitchRad: -8 * THREE.MathUtils.DEG2RAD,
      fovDeg: cockpit.fovDeg + 3,
    },
  };
}

/**
 * Parks the LC-LMDH's static vertical centre windscreen wiper down onto the lower passenger-side windscreen cowl so it
 * no longer bisects the cockpit sightline. Operates once on the cached GLB template (`BODY`'s `carbon_weave` mesh),
 * rotating only wiper arm/blade vertices above the pivot seam around `(0, 0.738, 1.496)`. Returns rotated vertex count.
 */
export function parkLcLmdhWiper(body: THREE.Object3D): number {
  const pivot = new THREE.Vector3(0, 0.738, 1.496);
  const fromDir = new THREE.Vector3(0, 0.244, -0.434).normalize();
  const toDir = new THREE.Vector3(-0.852, -0.05, -0.521).normalize();
  const rot = new THREE.Quaternion().setFromUnitVectors(fromDir, toDir);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  let moved = 0;

  body.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material) || mesh.material.name !== "carbon_weave") return;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!pos) return;
    const inWiperBox = (vi: number) => {
      const x = pos.getX(vi);
      const y = pos.getY(vi);
      const z = pos.getZ(vi);
      return Math.abs(x) <= 0.022 && y >= 0.745 && y <= 0.975 && z >= 1.06 && z <= 1.52;
    };
    const index = mesh.geometry.index;
    const triVerts = index ? index.count : pos.count;
    const wiperVerts = new Set<number>();
    const otherVerts = new Set<number>();
    for (let i = 0; i + 2 < triVerts; i += 3) {
      const a = index ? index.getX(i) : i;
      const b = index ? index.getX(i + 1) : i + 1;
      const c = index ? index.getX(i + 2) : i + 2;
      if (inWiperBox(a) && inWiperBox(b) && inWiperBox(c)) {
        wiperVerts.add(a);
        wiperVerts.add(b);
        wiperVerts.add(c);
      } else {
        otherVerts.add(a);
        otherVerts.add(b);
        otherVerts.add(c);
      }
    }
    if (wiperVerts.size === 0) return;

    const normal = mesh.geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
    let meshMoved = 0;
    for (const vi of wiperVerts) {
      if (otherVerts.has(vi)) continue;
      v.fromBufferAttribute(pos, vi).sub(pivot).applyQuaternion(rot).add(pivot);
      pos.setXYZ(vi, v.x, v.y, v.z);
      if (normal) {
        n.fromBufferAttribute(normal, vi).applyQuaternion(rot).normalize();
        normal.setXYZ(vi, n.x, n.y, n.z);
      }
      meshMoved++;
    }
    if (meshMoved > 0) {
      pos.needsUpdate = true;
      if (normal) normal.needsUpdate = true;
      mesh.geometry.computeBoundingBox();
      mesh.geometry.computeBoundingSphere();
      moved += meshMoved;
    }
  });
  return moved;
}

/**
 * Separates interior/roll-cage meshes that share a car's exterior paint material (e.g. BMW M4 GT3's `D_Body_*` /
 * `SM_Interior_*` sharing `BMWMAT_GT3_EVO_car_paint1`) onto a dedicated unpainted dark-steel clone before
 * `mergeStaticMeshesByMaterial`, so projected liveries only paint exterior bodywork.
 */
function detachUnpaintedInteriorMeshes(body: THREE.Object3D): void {
  const cageClones = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>();
  const cageCloneFor = (src: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial => {
    let copy = cageClones.get(src);
    if (!copy) {
      copy = src.clone();
      copy.name = `${src.name}_unpainted_interior`;
      copy.map = null;
      copy.color.setHex(0x343942);
      copy.roughness = 0.52;
      copy.metalness = 0.35;
      const phys = copy as THREE.MeshPhysicalMaterial;
      if (phys.isMeshPhysicalMaterial) {
        phys.clearcoat = 0.08;
        phys.clearcoatRoughness = 0.45;
      }
      copy.needsUpdate = true;
      cageClones.set(src, copy);
    }
    return copy;
  };
  const isExcluded = (car: ProceduralBodyProfile["car"], mesh: THREE.Mesh): boolean =>
    !isProceduralPaintMesh(car, mesh.name) ||
    Boolean(mesh.parent && !isProceduralPaintMesh(car, mesh.parent.name));

  body.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) {
      let changed = false;
      const next = mesh.material.map((m) => {
        const src = m as THREE.MeshStandardMaterial;
        const prof = src.isMeshStandardMaterial ? PROCEDURAL_PROFILE_BY_MATERIAL[src.name] : undefined;
        if (!prof || !isExcluded(prof.car, mesh)) return m;
        changed = true;
        return cageCloneFor(src);
      });
      if (changed) mesh.material = next;
      return;
    }
    const src = mesh.material as THREE.MeshStandardMaterial;
    const prof = src.isMeshStandardMaterial ? PROCEDURAL_PROFILE_BY_MATERIAL[src.name] : undefined;
    if (!prof || !isExcluded(prof.car, mesh)) return;
    mesh.material = cageCloneFor(src);
  });
}

/** Loads (once) and caches a ported car GLB; the rigs clone it. Exported to pre-warm opponents before a race */
export function loadTemplate(url: string): Promise<THREE.Group | null> {
  let template = templates.get(url);
  if (!template) {
    template = (async () => {
      if (typeof window === "undefined") return null;
      const full = withBasePath(url);
      assetProgress.begin("car");
      try {
        const loader = createGltfLoader();
        // A phone fits the body's textures to a budget (#283)
        if (lightCarMemory()) loader.register(carTextureBudget());
        const gltf = await loader.loadAsync(full, (event) => assetProgress.progress("car", event));
        const scene = gltf.scene;
        // A driver's steering and shift clips, carried by the template to every rig cloned from it
        scene.animations = gltf.animations;
        scene.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.material = Array.isArray(mesh.material)
            ? mesh.material.map(cleanPortedCarMaterial)
            : cleanPortedCarMaterial(mesh.material);
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          let allTransparent = mats.length > 0;
          for (const m of mats) {
            const std = m as THREE.MeshStandardMaterial;
            sharpenCarMaps(m);
            if (std.transparent) std.depthWrite = false;
            else allTransparent = false;
            singlePassTransparency(std);
          }
          // Transparent windscreen and side-window glass must not cast opaque sun shadows into the cockpit
          mesh.castShadow = !allTransparent;
          mesh.receiveShadow = true;
        });
        // An AC port's cabin trim darker than any real material, raised to real black (measured where its meshes
        // cover its texture, before the merges below)
        liftCabinTrim(scene, (m) => m.userData[CABIN_TRIM_KEY] === true);
        alignWheelAxles(scene);
        // Merge static same-material meshes under BODY and STEER once on the template (e.g. bmw-m4-gt3 217 -> ~18 body draws)
        const car = portedCarRoot(scene);
        const extras = (car.userData ?? {}) as PortedExtras;
        const variantNodes = new Set(Object.keys(extras.partVariants ?? {}));
        // Shift lights on the body (a dash's) or wheel stay nodes of their own, for the dash to light
        const ledNodes = new Set(((extras.revLeds as { leds?: { node: string }[] } | undefined)?.leds ?? []).map((l) => l.node));
        // The car extension effects' nodes and materials (lamps, displays, needles, wipers...) stay apart on BODY and STEER
        const extFxNodes = collectExtFxPreservedNodes(extras.extFx);
        const extFxMats = collectExtFxPreservedMaterials(extras.extFx);
        const body = scene.getObjectByName("BODY");
        if (body) {
          if (url.includes("lc-lmdh")) parkLcLmdhWiper(body);
          detachUnpaintedInteriorMeshes(body);
          mergeStaticMeshesByMaterial(body, {
            namePrefix: "PORTED_BODY_Merged",
            disposeSources: true,
            skip: (obj) => {
              // (the GLB's own name too: three's loader strips reserved characters, as on STEER below)
              const glbName = (obj.userData?.name as string | undefined) ?? obj.name;
              if (obj.name === "STEER" || variantNodes.has(obj.name) || variantNodes.has(glbName) || ledNodes.has(obj.name) || ledNodes.has(glbName)) return true;
              if (extFxNodes.has(obj.name) || extFxNodes.has(glbName) || extNodeNameKeys(obj.name).some((k) => extFxNodes.has(k))) return true;
              if (obj.name.startsWith("PART_")) return true;
              if (PRESERVED_BODY_NODE_RE.test(obj.name)) return true;
              const m = (obj as THREE.Mesh).isMesh && !Array.isArray((obj as THREE.Mesh).material) ? ((obj as THREE.Mesh).material as THREE.Material) : null;
              if (m && (PRESERVED_BODY_NODE_RE.test(m.name) || extFxMats.has(m.name))) return true;
              return false;
            },
          });
        }
        const steer = scene.getObjectByName("STEER");
        if (steer) {
          mergeStaticMeshesByMaterial(steer, {
            namePrefix: "PORTED_STEER_Merged",
            disposeSources: true,
            skip: (obj) => {
              // three's loader strips reserved characters ("ren_wheel.008" -> "ren_wheel008") and keeps the GLB's name
              const glbName = (obj.userData?.name as string | undefined) ?? obj.name;
              if (variantNodes.has(obj.name) || variantNodes.has(glbName) || ledNodes.has(obj.name) || ledNodes.has(glbName)) return true;
              if (extFxNodes.has(obj.name) || extFxNodes.has(glbName)) return true;
              if (obj.name.startsWith("PART_") || PRESERVED_STEER_NODE_RE.test(obj.name)) return true;
              const m = (obj as THREE.Mesh).isMesh && !Array.isArray((obj as THREE.Mesh).material) ? ((obj as THREE.Mesh).material as THREE.Material) : null;
              if (m && (PRESERVED_STEER_NODE_RE.test(m.name) || extFxMats.has(m.name))) return true;
              return false;
            },
          });
        }
        scene.updateMatrixWorld(true);
        assetProgress.done("car");
        return scene;
      } catch (err) {
        console.warn(`Car model ${url} not loaded, using the placeholder body`, err);
        assetProgress.fail("car");
        return null;
      }
    })();
    templates.set(url, template);
    void template.then(() => settledTemplates.add(url));
  }
  return template;
}

/**
 * A tyre's axle in the wheel's frame (`local`: the tyre mesh's transform there), or null for one with no faces. A tyre
 * is a body of revolution, so the faces round its tread face away from the axle: the axle is the direction their
 * area-weighted normals have least of, the faces tried being those within 60 degrees of square to the last guess
 * (three passes from the wheel's X). Unlike the vertices' spread, this doesn't lean towards the side with more detail:
 * a lettered outer sidewall pulled that estimate 0.7 degrees off F1 2007's true left tyres, and up to 4 off the 934's.
 */
export function tyreAxle(tyre: THREE.Mesh, local: THREE.Matrix4): THREE.Vector3 | null {
  const pos = tyre.geometry.getAttribute("position");
  const index = tyre.geometry.getIndex();
  const faces = index ? index.count / 3 : pos.count / 3;
  if (!faces) return null;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const vert = (k: number, out: THREE.Vector3) => out.fromBufferAttribute(pos, index ? index.getX(k) : k).applyMatrix4(local);
  const axle = new THREE.Vector3(1, 0, 0);
  for (let pass = 0; pass < 3; pass++) {
    const s = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz of the normals, by area
    for (let f = 0; f < faces; f++) {
      vert(3 * f, a);
      vert(3 * f + 1, b);
      vert(3 * f + 2, c);
      n.crossVectors(b.sub(a), c.sub(a));
      const area = n.length();
      if (area < 1e-12) continue;
      n.multiplyScalar(1 / area);
      if (Math.abs(n.dot(axle)) > 0.5) continue;
      s[0] += area * n.x * n.x; s[1] += area * n.x * n.y; s[2] += area * n.x * n.z;
      s[3] += area * n.y * n.y; s[4] += area * n.y * n.z; s[5] += area * n.z * n.z;
    }
    // Its smallest eigenvector (power iteration on the shifted matrix)
    const tr = s[0] + s[3] + s[5];
    if (!(tr > 0)) return null;
    const m = new THREE.Matrix3().set(tr - s[0], -s[1], -s[2], -s[1], tr - s[3], -s[4], -s[2], -s[4], tr - s[5]);
    for (let k = 0; k < 64; k++) axle.applyMatrix3(m).normalize();
    if (axle.x < 0) axle.negate();
  }
  return axle;
}

/**
 * Re-bases each wheel so it spins about its own axle. Some exports bake 1.5-2 degrees of toe or camber into the wheel
 * geometry (all four BMW M4 GT3 wheels, the M1 Procar's fronts), so spinning about the wheel node's X axis wobbled.
 * The axle is the tyre's (`tyreAxle`); the geometry is turned to put it on X and the node takes the inverse turn, so
 * the wheel looks the same at rest and spins true. Done once on the template.
 */
function alignWheelAxles(scene: THREE.Object3D): void {
  const replacedGeometries = new Set<THREE.BufferGeometry>();
  for (const name of WHEELS) {
    const wheel = scene.getObjectByName(name);
    if (!wheel) continue;
    wheel.updateMatrixWorld(true);
    const toWheel = wheel.matrixWorld.clone().invert();
    const meshes: THREE.Mesh[] = [];
    wheel.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && obj !== wheel) meshes.push(obj as THREE.Mesh);
    });
    const tyre = meshes.find((m) => m.name.endsWith("_TYRE"));
    if (!tyre) continue;
    const axle = tyreAxle(tyre, toWheel.clone().multiply(tyre.matrixWorld));
    if (!axle) continue;
    const tiltDeg = THREE.MathUtils.radToDeg(axle.angleTo(new THREE.Vector3(1, 0, 0)));
    if (tiltDeg < 0.25) continue;
    const align = new THREE.Quaternion().setFromUnitVectors(axle, new THREE.Vector3(1, 0, 0));
    const R = new THREE.Matrix4().makeRotationFromQuaternion(align);
    for (const mesh of meshes) {
      // bake the mesh's own transform relative to the wheel, then turn it onto the axle
      const meshLocal = toWheel.clone().multiply(mesh.matrixWorld);
      const prevGeometry = mesh.geometry;
      mesh.geometry = prevGeometry.clone();
      replacedGeometries.add(prevGeometry);
      mesh.geometry.applyMatrix4(R.clone().multiply(meshLocal));
      mesh.removeFromParent();
      wheel.add(mesh);
      mesh.position.set(0, 0, 0);
      mesh.quaternion.identity();
      mesh.scale.set(1, 1, 1);
    }
    wheel.quaternion.multiply(align.clone().invert());
    wheel.updateMatrixWorld(true);
  }
  if (replacedGeometries.size > 0) {
    const stillUsed = new Set<THREE.BufferGeometry>();
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) stillUsed.add(mesh.geometry);
    });
    for (const geo of replacedGeometries) {
      if (!stillUsed.has(geo)) geo.dispose();
    }
  }
}


/** A box the size of a car, shown while (or instead of, when the GLB is missing) the model loads */
export function placeholderBody(): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1.9, 0.8, 4.8),
    placeholderMaterial()
  );
  mesh.position.y = 0.55;
  mesh.castShadow = true;
  return mesh;
}

/** Body drop per model and vehicle-model floor, measured once (it reads every level face of the body) */
const bodyDrops = new Map<string, number>();

/**
 * How far (m) to lower a model's body for its floor to sit on the vehicle model's at rest (`bodyFloorClearance`;
 * negative raises it); 0 for a model with no `BODY` node or too little level area between its axles to measure
 */
function bodyDropOf(
  model: THREE.Object3D,
  car: THREE.Object3D,
  offset: THREE.Vector3,
  frontAxleZ: number,
  rearAxleZ: number,
  url: string,
  f: StaticFloor
): number {
  const key = `${url}|${offset.y}|${offset.z}|${f.frontAxleZ}|${f.rearAxleZ}|${f.frontY}|${f.rearY}`;
  let drop = bodyDrops.get(key);
  if (drop === undefined) {
    const body = model.getObjectByName("BODY");
    const toCar = new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z).multiply(car.matrixWorld.clone().invert());
    const clearance = body ? bodyFloorClearance(body, toCar, frontAxleZ + offset.z, rearAxleZ + offset.z, f) : null;
    if (clearance === null) console.warn(`Ported car model ${url}: no floor found under BODY, body left as modelled`);
    drop = clearance ?? 0;
    bodyDrops.set(key, drop);
  }
  return drop;
}

export interface SkinSlot {
  mat: THREE.MeshStandardMaterial;
  file: string;
  own: THREE.Texture | null;
  /** False when the material is already a per-rig clone owned (and disposed) by `installTyreDeformation`. */
  ownedBySkin: boolean;
}

/**
 * Clones materials named in `skinMaps` so each rig can swap liveries without mutating the shared GLB template.
 * Materials in `preserveMaterials` (per-wheel tyre deformation materials carrying `onBeforeCompile` and
 * `customProgramCacheKey` hooks) are already private per-rig clones and are bound directly as skin slots without
 * cloning — Three.js `Material.clone()` does not copy shader hooks.
 */
export function collectSkinSlots(
  roots: readonly THREE.Object3D[],
  skinMaps: Readonly<Record<string, string>>,
  preserveMaterials?: ReadonlySet<THREE.Material>
): SkinSlot[] {
  const slots: SkinSlot[] = [];
  const copies = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const seenPreserved = new Set<THREE.Material>();
  const visit = (o: THREE.Object3D) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    const file = skinMaps[src.name];
    if (!file || !src.isMeshStandardMaterial) return;
    if (preserveMaterials?.has(src)) {
      if (!seenPreserved.has(src)) {
        seenPreserved.add(src);
        slots.push({ mat: src, file, own: src.map, ownedBySkin: false });
      }
      return;
    }
    let copy = copies.get(src);
    if (!copy) {
      copy = src.clone();
      copies.set(src, copy);
      slots.push({ mat: copy, file, own: src.map, ownedBySkin: true });
    }
    mesh.material = copy;
  };
  for (const r of roots) r.traverse(visit);
  return slots;
}

/**
 * A ported car's rig: model body (and steering wheel) in `chassisGroup` (sprung), wheels on per-corner steer pivots
 * under `root` (unsprung), aligned so the model's axles sit on the physics axles.
 */
export function createPortedCarRig(options: PortedCarOptions): SimCarRig {
  const root = new THREE.Group();
  root.name = "PORTED_CAR_RIG";
  const chassisGroup = new THREE.Group();
  root.add(chassisGroup);
  const placeholder = placeholderBody();
  if (options.opponent) placeholder.castShadow = false;
  chassisGroup.add(placeholder);

  const { chassis } = options;
  const maxRoadWheelRad = chassis.maxRoadWheelDeg * THREE.MathUtils.DEG2RAD;
  const steerLockRad = options.steerLockDeg * THREE.MathUtils.DEG2RAD;
  let cameraAnchors: Lc26ModelInstance["cameraAnchors"] | null = null;

  const corners: RigCorner[] = [];
  let steerPivot: THREE.Object3D | null = null;
  const steerRest = new THREE.Quaternion();
  let opponentLod: OpponentLodController | null = null;
  let lastLod: 0 | 1 = 0;
  // The mod's driver, when the model has one, and an opponent's steering wheel it holds
  let driver: PortedDriver | null = null;
  // A model without one: the 2026 car's helmet where the driver's eye is, and the figure holding the player's wheel
  let standInHelmet: DriverHelmet | null = null;
  let standInFigure: DriverFigure | null = null;
  let extFxCtrl: CarExtFxController | null = null;
  let opponentWheel: THREE.Object3D | null = null;
  let disposed = false;
  // The compound the sidewalls show; the tyres are built when the model loads
  let compound: TireCompound = "medium";
  // The livery: this rig's copies of the materials it repaints (with their own textures), and the skin it wears
  const skinSlots: SkinSlot[] = [];
  let proceduralLivery: ProceduralLiveryController | null = null;
  let brakeGlow: BrakeGlow | null = null;
  let shadowTwin: ShadowTwin | null = null;
  let wantShadowTwin = Boolean(options.shadowTwin);
  let buildShadowTwinNow: (() => void) | null = null;
  let skin = options.skin ?? null;
  // A livery's own parts (the GLB's `partVariants`): each shown only for the liveries of its variants
  const parts: { node: THREE.Object3D; variants: readonly string[] }[] = [];
  const applySkin = (): Promise<void> => {
    const wearing = skin;
    const variant = wearing?.variant ?? "base";
    for (const part of parts) part.node.visible = part.variants.includes(variant);
    const pending: Promise<void>[] = [];
    if (wearing?.atlas && proceduralLivery) {
      pending.push(proceduralLivery.setAtlas(wearing.atlas, wearing.finish).then(() => undefined));
    } else {
      proceduralLivery?.set(wearing?.procedural ?? null);
    }
    for (const slot of skinSlots) {
      // No livery, procedural / painted-atlas livery, or one that leaves this file as the model has it
      if (!wearing || wearing.procedural || wearing.atlas || (wearing.files && !wearing.files.includes(slot.file))) {
        slot.mat.map = slot.own;
        slot.mat.needsUpdate = true;
        continue;
      }
      pending.push(
        loadSkinTexture(`${wearing.baseUrl}/${slot.file}`, slot.own).then((tex) => {
          if (disposed || skin !== wearing || !tex) return;
          slot.mat.map = tex;
          slot.mat.needsUpdate = true;
        })
      );
    }
    return Promise.all(pending).then(() => undefined);
  };

  // The body it wears: the livery's own when it brings one (a season's team cars under one entry), else the car's
  const bodyUrlOf = (s: PortedSkin | null) => s?.modelUrl ?? options.url;
  let bodyUrl = bodyUrlOf(skin);
  // The latest body asked for (a later livery's supersedes a load still under way), and how to take the one on the
  // car off again when another replaces it
  let bodyLoad = 0;
  let clearBody: (() => void) | null = null;
  // Settles once that body is on the car in its livery (or a later pick superseded it)
  const loadBody = (url: string): Promise<void> => {
    const load = ++bodyLoad;
    return loadTemplate(url).then((template) => {
      if (!template || disposed || load !== bodyLoad) return;
      clearBody?.();
      clearBody = null;
      return buildBody(template, url);
    });
  };

  /** Puts a body on the rig; settles once its livery's textures are on */
  const buildBody = (template: THREE.Group, url: string): Promise<void> => {
    // A driver's skinned meshes need their own skeleton, on the clone's bones
    let hasSkin = false;
    template.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) hasSkin = true;
    });
    const model = hasSkin ? (cloneSkinned(template) as THREE.Group) : template.clone(true);
    model.updateMatrixWorld(true);
    const car = portedCarRoot(model);
    const extras = (car.userData ?? {}) as PortedExtras;
    const find = (name: string) => model.getObjectByName(name);

    // Axle midpoint on the physics' (rig origin = CG on the ground), tyres on the ground
    if (!extras.wheelCentres?.WHEEL_LF || !extras.wheelCentres?.WHEEL_LR) {
      console.warn("Ported car model has no wheelCentres: axles placed at nominal positions");
    }
    const lf = extras.wheelCentres?.WHEEL_LF ?? [0.8, 0.35, 1.5];
    const lr = extras.wheelCentres?.WHEEL_LR ?? [0.8, 0.35, -1.5];
    const physicsMidZ = chassis.wheelbase * (0.5 - chassis.frontWeightFraction);
    const offset = new THREE.Vector3(0, (extras.tyreRadius?.LF ?? lf[1]) - lf[1], physicsMidZ - 0.5 * (lf[2] + lr[2]));

    // The body, and everything placed on it, moves on its wheels to put its floor on the physics'; the wheels keep
    // `offset`
    const bodyOffset = offset.clone();
    bodyOffset.y -= bodyDropOf(model, car, offset, lf[2], lr[2], url, options.floor);
    const bodyGroup = new THREE.Group();
    bodyGroup.name = "PORTED_BODY";
    bodyGroup.position.copy(bodyOffset);

    // The steering wheel's centre in rig space, read before the nodes move (the model is at its bind pose here)
    const steerSource = find("STEER");
    const steerBox = steerSource ? new THREE.Box3().setFromObject(steerSource, true) : null;
    const steerCentre =
      steerBox && !steerBox.isEmpty()
        ? steerBox.getCenter(new THREE.Vector3()).applyMatrix4(car.matrixWorld.clone().invert()).add(bodyOffset)
        : null;
    const cameraFit: PortedCameraFit = { steerCentre, frontAxleZ: lf[2] + offset.z };

    const tyreMaterials = new Set<THREE.Material>();
    const hubs: THREE.Object3D[] = [];
    WHEELS.forEach((wheelName, i) => {
      const wheel = find(wheelName);
      if (!wheel) return;
      const wheelBind = relativeMatrix(wheel, car);
      const centre = new THREE.Vector3().setFromMatrixPosition(wheelBind);
      const steer = new THREE.Group();
      steer.name = `PORTED_STEER_${SIDE[i]}`;
      steer.position.copy(centre).add(offset);
      // Rim and tyre spin about the wheel node's X (the axle)
      const spin = new THREE.Group();
      spin.name = `PORTED_SPIN_${SIDE[i]}`;
      for (const child of [...wheel.children]) spin.add(child);
      wheel.add(spin);
      new THREE.Matrix4()
        .makeTranslation(-centre.x, -centre.y, -centre.z)
        .multiply(wheelBind)
        .decompose(wheel.position, wheel.quaternion, wheel.scale);
      steer.add(wheel);
      // What hangs off the corner's suspension (an upright, the callipers, a fixed hub fairing): steered and sprung with
      // the wheel, not spun
      const hub = find(`HUB_${SIDE[i]}`);
      if (hub) {
        new THREE.Matrix4()
          .makeTranslation(-centre.x, -centre.y, -centre.z)
          .multiply(relativeMatrix(hub, car))
          .decompose(hub.position, hub.quaternion, hub.scale);
        steer.add(hub);
        hubs.push(hub);
      }
      root.add(steer);

      const tyreMesh = spin.getObjectByName(`${wheelName}_TYRE`) as THREE.Mesh | undefined;
      const tyre = tyreMesh?.isMesh
        ? installTyreDeformation(tyreMesh, {
            unloadedRadiusM: extras.tyreRadius?.[SIDE[i]] ?? 0.34,
            halfWidthM: extras.tyreHalfWidth?.[SIDE[i]] ?? 0.16,
            pirelliSidewall: options.pirelliSidewall ? compound : undefined,
            gtSidewall: !options.pirelliSidewall && options.gtSidewall ? { brand: options.gtSidewall, compound } : undefined,
            subdivide: !options.opponent,
          })
        : null;
      if (tyre && tyreMesh?.isMesh && !Array.isArray(tyreMesh.material)) {
        tyreMaterials.add(tyreMesh.material);
      }
      // The rim at speed: the model's own blurred rim, else a disc of its mean colour (wheel-blur.ts)
      const blur = attachWheelBlur(spin, wheelName, {
        isLeft: i % 2 === 1,
        tyreRadiusM: extras.tyreRadius?.[SIDE[i]] ?? 0.34,
        ownMaterials: !options.opponent,
      });
      corners.push({ steer, spin, isFront: i < 2, isLeft: i % 2 === 1, restY: steer.position.y, tyre, blur });
    });

    const body = find("BODY");
    if (body) bodyGroup.add(body);
    const steerNode = find("STEER");
    if (steerNode) {
      bodyGroup.add(steerNode);
      if (options.opponent) {
        // Interior steering wheel is not readable on opponent cars; hiding it saves 1-63 draws per car
        steerNode.visible = false;
      } else {
        steerPivot = steerNode;
        steerRest.copy(steerNode.quaternion);
        if (extras.revLeds) steerNode.userData.revLeds = extras.revLeds;
        if (extras.digitalItems) steerNode.userData.digitalItems = extras.digitalItems;
      }
    }
    // The driver sits on the body (its floor drop with it); the livery's helmet, suit and gloves are among the
    // materials collected below
    const driverNode = find("DRIVER");
    if (driverNode) {
      bodyGroup.add(driverNode);
      driver = installPortedDriver(driverNode, model.animations, { opponent: !!options.opponent });
      if (options.opponent && steerNode) {
        // Its hands hold a wheel: shown and turned while the driver is posed (near), hidden past it
        opponentWheel = steerNode;
        steerPivot = steerNode;
        steerRest.copy(steerNode.quaternion);
        steerNode.visible = lastLod === 0;
      }
    }
    for (const [name, variants] of Object.entries(extras.partVariants ?? {})) {
      const node = bodyGroup.getObjectByName(name) ?? find(name);
      if (node) parts.push({ node, variants });
    }
    // Attach bodyGroup to chassisGroup BEFORE building CarExtFxController so `root` contains both body and wheels,
    // and build CarExtFxController BEFORE collectSkinSlots so livery slots bind directly to any upgraded/cloned
    // extension materials without orphaning slots or dropping shader hooks.
    if (placeholder.parent) {
      placeholder.removeFromParent();
      // (its material is every placeholder's: placeholder-material.ts)
      placeholder.geometry.dispose();
    }
    chassisGroup.add(bodyGroup);
    // The player's car only: an AI car's extension effects copy its materials per car, and a rig made at a race's start
    // (a car near the player draws its own meshes) took the session's patches in the race's order, not the warm-up's,
    // so each copy built its program again after Drive (WebGL) or its pipeline (WebGPU). The AI cars keep the lamps,
    // brake glow and dashes every car has (car-headlights.ts, brake-glow.ts) until the copies are warmed that way too
    const parsedExtFx = options.opponent ? null : parseCarExtFx(extras.extFx);
    if (parsedExtFx) {
      // The discs glow by temperature through installBrakeGlow below (one copy per corner, drawn by the AI field's pool
      // as a per-instance emissive): the extension's own disc glow is left out wherever that will find a disc, so no
      // disc has two owners writing its emissive
      const extFxDiscs = parsedExtFx.brakeDiscs && hasBrakeDisc([...corners.map((c) => c.steer), bodyGroup])
        ? { ...parsedExtFx, brakeDiscs: undefined }
        : parsedExtFx;
      // A wiper the windscreen pass sweeps has no second owner turning it
      const extFxHere = options.ownWiper ? withoutProceduralWipers(extFxDiscs) : extFxDiscs;
      const eye = extras.cameras?.cockpit?.pos;
      extFxCtrl = new CarExtFxController(root, bodyGroup, model.animations, extFxHere, {
        opponent: !!options.opponent,
        bodyOffset,
        cabinEye: eye ? new THREE.Vector3(eye[0], eye[1], eye[2]) : undefined,
      });
      extFxCtrl.setCompound(compound);
      bodyGroup.userData.extFx = parsedExtFx;
      bodyGroup.userData.extFxOffset = bodyOffset.clone();
    }
    // The materials a livery repaints, copied for this car (the template's are every car's): the body's and the
    // wheels' (a livery can recolour the rims). Tyre deformation and extension FX materials are already private clones
    // with shader hooks, so keep them in place instead of cloning over them.
    const skinMaps = extras.skinMaps;
    if (skinMaps) {
      const preservedMaterials = new Set<THREE.Material>(tyreMaterials);
      if (extFxCtrl) {
        for (const m of extFxCtrl.getOwnedMaterials()) preservedMaterials.add(m);
      }
      // The corners' steer groups: the spinning wheel and any hub parts beside it
      skinSlots.push(...collectSkinSlots([bodyGroup, ...corners.map((c) => c.steer)], skinMaps, preservedMaterials));
    }
    // Procedural bodywork livery controller (AMG GT3 Evo, BMW M4 GT3 Evo, LC-LMDH, Suzuki Liana)
    if (body) {
      bodyGroup.updateMatrixWorld(true);
      let procProfile: ProceduralBodyProfile | null = null;
      const procSurfaces: ProceduralLiverySurface[] = [];
      const slotByMat = new Map<THREE.Material, SkinSlot>(skinSlots.map((s) => [s.mat, s]));
      const replacedSlots = new Set<SkinSlot>();
      const cloneForProcedural = (src: THREE.MeshStandardMaterial, frameMatrix: THREE.Matrix4): THREE.MeshStandardMaterial => {
        const copy = src.clone();
        markPerCarCopy(copy, src, "paint");
        procSurfaces.push({ material: copy, frameMatrix });
        const slot = slotByMat.get(src);
        if (slot) {
          skinSlots.push({ mat: copy, file: slot.file, own: slot.own, ownedBySkin: false });
          replacedSlots.add(slot);
        }
        return copy;
      };
      // Each surface's frame from the local matrices inside bodyGroup, not the world's: bodyGroup hangs on the placed rig
      // by now (the extension effects' order above), and the world's rounding differs with where a rig stands, so a
      // raced car's frame (the AI field's pool shares paint by its digits: pool-livery.ts poolLiveryFrameKey) missed
      // the parked warm-up rigs' by a "-0.0000", and the pool made and built another paint material after Drive
      const inBodyGroup = (o: THREE.Object3D): THREE.Matrix4 => {
        const m = new THREE.Matrix4();
        for (let q: THREE.Object3D | null = o; q && q !== bodyGroup; q = q.parent) m.premultiply(q.matrix);
        return m;
      };
      const bodyInverse = inBodyGroup(body).invert();
      bodyGroup.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const frameMatrix = bodyInverse.clone().multiply(inBodyGroup(mesh));
        if (Array.isArray(mesh.material)) {
          let changed = false;
          const next = mesh.material.map((m) => {
            const src = m as THREE.MeshStandardMaterial;
            const prof = src.isMeshStandardMaterial ? PROCEDURAL_PROFILE_BY_MATERIAL[src.name] : undefined;
            if (!prof) return m;
            procProfile = prof;
            changed = true;
            return cloneForProcedural(src, frameMatrix);
          });
          if (changed) mesh.material = next;
          return;
        }
        const src = mesh.material as THREE.MeshStandardMaterial;
        const prof = src.isMeshStandardMaterial ? PROCEDURAL_PROFILE_BY_MATERIAL[src.name] : undefined;
        if (!prof) return;
        procProfile = prof;
        mesh.material = cloneForProcedural(src, frameMatrix);
      });
      if (replacedSlots.size > 0) {
        const stillUsed = new Set<THREE.Material>();
        for (const scope of [bodyGroup, ...corners.map((c) => c.spin)]) {
          scope.traverse((o) => {
            const m = (o as THREE.Mesh).material;
            if (!m) return;
            if (Array.isArray(m)) for (const entry of m) stillUsed.add(entry);
            else stillUsed.add(m);
          });
        }
        for (let i = skinSlots.length - 1; i >= 0; i--) {
          const slot = skinSlots[i];
          if (replacedSlots.has(slot) && !stillUsed.has(slot.mat)) {
            if (slot.ownedBySkin) slot.mat.dispose();
            skinSlots.splice(i, 1);
          }
        }
      }
      if (procProfile && procSurfaces.length > 0) {
        proceduralLivery = installPortedProceduralLivery(procSurfaces, procProfile);
      }
    }
    const skinned = applySkin();
    // Each corner's own disc material, glowing by its temperature (a livery's slots and the tyres stay as they are)
    brakeGlow = installBrakeGlow(
      corners.map((c) => c.steer),
      new Set<THREE.Material>([...skinSlots.map((s) => s.mat), ...tyreMaterials, ...(extFxCtrl?.getOwnedMaterials() ?? [])]),
      bodyGroup
    );
    // The player's rigid bodywork in the sun's shadow as one draw per face side; only parts that move (STEER) or swap
    // visibility with liveries (partVariants / PART_*) are skipped. Transparent glass does not cast shadows, so direct
    // sunlight enters closed cockpits naturally through windscreens and side windows.
    const installTwin = () => {
      if (!body || shadowTwin || options.opponent) return;
      const variantNodes = new Set(Object.keys(extras.partVariants ?? {}));
      // The car extension effects' nodes and the nodes its animation clips move (wipers, wings, doors) cast on their own
      const extMoving = collectExtFxPreservedNodes(extras.extFx);
      for (const clip of model.animations) for (const track of clip.tracks) extMoving.add(track.name.slice(0, track.name.lastIndexOf(".")));
      const twinStartMs = performance.now();
      shadowTwin = installShadowTwin(body, {
        skip: (obj) =>
          obj.name === "STEER" || variantNodes.has(obj.name) || obj.name.startsWith("PART_") || extMoving.has(obj.name),
      });
      if (shadowTwin) {
        const twin = shadowTwin;
        const builtMs = performance.now() - twinStartMs;
        void twin.simplified.then(() =>
          console.info(
            `[gpu] the car's shadow twin: ${twin.sources} meshes in ${twin.draws} draw(s), ${Math.round(twin.triangles / 1000)}k triangles, built in ${builtMs.toFixed(0)} ms`
          )
        );
      }
    };
    buildShadowTwinNow = installTwin;
    if (wantShadowTwin) installTwin();
    if (options.opponent) {
      disableCarCastShadow(bodyGroup);
      for (const c of corners) disableCarCastShadow(c.steer);
      // Close-range opponent micro-details (hubs, posed driver, wheel, mirror glass, interior/dash/calipers/exhaust):
      // kept off probe and mirror passes on DETAIL_LAYER and hidden completely at LOD1, matching LC26/LC25
      const opponentCloseDetails: THREE.Object3D[] = [];
      const seenClose = new Set<THREE.Object3D>();
      const addCloseDetail = (obj: THREE.Object3D) => {
        if (seenClose.has(obj)) return;
        seenClose.add(obj);
        opponentCloseDetails.push(obj);
      };
      if (PORTED_OPPONENT_MICRO) {
        for (const hub of hubs) addCloseDetail(hub);
        if (driver) for (const m of driver.fullDetail) addCloseDetail(m);
        if (opponentWheel) addCloseDetail(opponentWheel);
      }
      if (PORTED_OPPONENT_MICRO && body) {
        const variantNodeSet = new Set(parts.map((p) => p.node));
        const ledNodes = new Set(((extras.revLeds as { leds?: { node: string }[] } | undefined)?.leds ?? []).map((l) => l.node));
        const visitBody = (obj: THREE.Object3D) => {
          if (
            obj !== body &&
            (obj === steerNode || obj === driverNode || variantNodeSet.has(obj) || obj.name.startsWith("PART_") || !obj.visible)
          ) {
            return;
          }
          if (ledNodes.has(obj.name) || obj.userData?.mirror || /^MIRROR_\d+$/i.test(obj.name)) {
            addCloseDetail(obj);
            return;
          }
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh && !Array.isArray(mesh.material) && isOpponentMicroMaterial(mesh.material)) {
            addCloseDetail(mesh);
            return;
          }
          for (const child of obj.children) visitBody(child);
        };
        visitBody(body);
      }
      if (PORTED_OPPONENT_MICRO) for (const obj of opponentCloseDetails) moveToDetailLayer(obj);
      opponentLod = createOpponentLodController([bodyGroup, ...corners.map((c) => c.steer)], {
        microMeshes: PORTED_OPPONENT_MICRO ? opponentCloseDetails : driver?.fullDetail,
      });
      opponentLod.setLod(lastLod);
      driver?.setLevel(lastLod);
    }
    // What this body put on the rig, for a livery that brings another (the template's own geometry and materials stay
    // with the template, for every car still wearing it)
    clearBody = () => {
      extFxCtrl?.dispose();
      extFxCtrl = null;
      opponentLod?.dispose();
      opponentLod = null;
      driver?.dispose();
      driver = null;
      standInHelmet?.group.removeFromParent();
      standInHelmet?.dispose();
      standInHelmet = null;
      standInFigure?.dispose();
      standInFigure = null;
      opponentWheel = null;
      proceduralLivery?.dispose();
      proceduralLivery = null;
      brakeGlow?.dispose();
      brakeGlow = null;
      shadowTwin?.dispose();
      shadowTwin = null;
      buildShadowTwinNow = null;
      for (const c of corners) {
        c.tyre?.dispose();
        if (c.blur) disposeWheelBlur(c.blur);
        c.steer.removeFromParent();
      }
      corners.length = 0;
      for (const slot of skinSlots) if (slot.ownedBySkin) slot.mat.dispose();
      skinSlots.length = 0;
      parts.length = 0;
      steerPivot = null;
      bodyGroup.removeFromParent();
    };

    const cams = { ...extras.cameras };
    const tcamPos = TCAM_CLEAR_OF_AERIALS[url.slice(url.lastIndexOf("/") + 1)];
    if (tcamPos && cams.tcam) cams.tcam = { ...cams.tcam, pos: [...tcamPos] };
    const anchors = {} as Lc26ModelInstance["cameraAnchors"];
    for (const key of CAMERA_KEYS) {
      const c = cams[key] ?? { pos: [0, 0.9, 0] as [number, number, number], pitchDeg: -5, fov: 58 };
      anchors[key] = {
        pos: new THREE.Vector3(...c.pos).add(bodyOffset),
        pitchRad: c.pitchDeg * THREE.MathUtils.DEG2RAD,
        fovDeg: c.fov,
      };
    }
    // Behind and above the eye point, for the sim's shoulder view, unless the model places its own (a kart's upright
    // driver fills the view from behind the head)
    const shoulder = cams.shoulder;
    anchors.shoulder = shoulder
      ? { pos: new THREE.Vector3(...shoulder.pos).add(bodyOffset), pitchRad: shoulder.pitchDeg * THREE.MathUtils.DEG2RAD, fovDeg: shoulder.fov }
      : {
          pos: anchors.cockpit.pos.clone().add(new THREE.Vector3(0, 0.18, -0.3)),
          pitchRad: -8 * THREE.MathUtils.DEG2RAD,
          fovDeg: anchors.cockpit.fovDeg + 3,
        };
    cameraAnchors = options.cameraAnchors?.(cameraFit, anchors) ?? anchors;
    // A model without a driver of its own (every port but the F1 2007's) would show an empty seat from outside (#22:
    // replays and Trackside TV): the 2026 car's helmet goes where the driver's eye is (its centre 5.5 cm behind the
    // eye, as on the 2026 car) and, on the player's car, the figure under it holds the steering wheel. Added after the
    // livery and the opponents' level of detail, which leave them alone.
    if (!driverNode && (cams.cockpit || options.cameraAnchors)) {
      const eye = cameraAnchors.cockpit.pos.clone().sub(bodyOffset);
      // An opponent's in two draws, its parts shared by the field (the player's keeps its own five)
      standInHelmet = createDriverHelmet();
      standInHelmet.group.position.set(eye.x, eye.y + 0.005, eye.z - 0.055);
      bodyGroup.add(standInHelmet.group);
      // The shoulder view, straight behind the eye, would be filled by the helmet: it goes over the inboard shoulder
      // as the 2026 car's does (over the left rim for a central seat)
      const inboard = Math.abs(eye.x) > 0.1 ? -Math.sign(eye.x) : 1;
      cameraAnchors = {
        ...cameraAnchors,
        shoulder: {
          pos: cameraAnchors.cockpit.pos.clone().add(new THREE.Vector3(0.2 * inboard, 0.2, -0.22)),
          pitchRad: -9 * THREE.MathUtils.DEG2RAD,
          fovDeg: cameraAnchors.cockpit.fovDeg + 3,
        },
      };
      if (options.opponent) disableCarCastShadow(standInHelmet.group);
      else if (steerNode) {
        standInFigure = createDriverFigure({ helmet: standInHelmet.group.position, wheel: steerNode, frame: bodyGroup });
        bodyGroup.add(standInFigure.group);
      }
    }
    return skinned;
  };
  void loadBody(bodyUrl);

  const updateFromTelemetry = (
    t: CarTelemetry,
    _pitchRad: number,
    _rollRad: number,
    wheelRotationRad: number,
    _dtSeconds?: number,
    wheels?: WheelSeating
  ) => {
    // telemetry.steering = road-wheel angle / max angle, + = right; rotation.y + = left
    const roadWheel = -t.steering * maxRoadWheelRad;
    if (steerPivot) {
      // About the column (local +Z): a positive angle takes the top of the rim to -X, i.e. right
      steerPivot.quaternion.copy(steerRest);
      steerPivot.rotateZ(t.steering * steerLockRad);
    }
    updateCorners(corners, roadWheel, wheelRotationRad, wheels, t.speedMs);
    brakeGlow?.update(t.brakeTempsC);
    if (options.opponent) {
      const lod: 0 | 1 = wheels?.lod ?? 0;
      lastLod = lod;
      opponentLod?.setLod(lod);
      // Posed near, the low-detail figure at rest past LOD1's reach, none where the tyres flatten (past ~150 m, and
      // past LOD1's 12 m on Low graphics)
      driver?.setLevel(lod === 0 ? 0 : (wheels?.detail ?? 1) === 0 ? 2 : 1);
      if (opponentWheel) opponentWheel.visible = lod === 0;
      // The stand-in helmet goes where a mod's driver would (past the tyres' flattening reach)
      if (standInHelmet) standInHelmet.group.visible = (wheels?.detail ?? 1) !== 0;
    }
    driver?.update(t.steering * options.steerLockDeg, t, _dtSeconds ?? 1 / 60);
    standInFigure?.update(t.steering * steerLockRad, _dtSeconds ?? 1 / 60);
    extFxCtrl?.update(t, _dtSeconds ?? 1 / 60);
  };

  return {
    root,
    chassisGroup,
    helmetGroup: new THREE.Group(),
    // The model keeps its own paint (or wears a livery of its own, `setSkin`); a 2026 car's tyre sidewalls show the
    // compound
    setLivery: () => {},
    setSkin: (next) => {
      const nextBody = bodyUrlOf(next);
      if (
        nextBody === bodyUrl &&
        next?.baseUrl === skin?.baseUrl &&
        next?.variant === skin?.variant &&
        next?.procedural === skin?.procedural &&
        next?.atlas === skin?.atlas &&
        next?.finish === skin?.finish
      ) {
        return Promise.resolve();
      }
      skin = next;
      if (nextBody !== bodyUrl) {
        // Another body: the livery goes on with it once it has loaded (`buildBody` applies the skin)
        bodyUrl = nextBody;
        return loadBody(nextBody);
      }
      return applySkin();
    },
    setTireCompound: (c) => {
      compound = c;
      for (const corner of corners) corner.tyre?.setCompound(c);
      extFxCtrl?.setCompound(c);
    },
    getCameraAnchors: () => cameraAnchors,
    getLc26Body: () => null,
    getExtFx: () => extFxCtrl,
    ensureShadowTwin: () => {
      if (options.opponent || disposed) return;
      wantShadowTwin = true;
      buildShadowTwinNow?.();
    },
    updateFromTelemetry,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      extFxCtrl?.dispose();
      extFxCtrl = null;
      opponentLod?.dispose();
      opponentLod = null;
      driver?.dispose();
      driver = null;
      standInHelmet?.dispose();
      standInHelmet = null;
      standInFigure?.dispose();
      standInFigure = null;
      proceduralLivery?.dispose();
      proceduralLivery = null;
      brakeGlow?.dispose();
      brakeGlow = null;
      shadowTwin?.dispose();
      shadowTwin = null;
      buildShadowTwinNow = null;
      for (const c of corners) {
        c.tyre?.dispose();
        if (c.blur) disposeWheelBlur(c.blur);
      }
      corners.length = 0;
      for (const slot of skinSlots) if (slot.ownedBySkin) slot.mat.dispose();
      skinSlots.length = 0;
      root.removeFromParent();
    },
  };
}
