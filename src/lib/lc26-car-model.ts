import * as THREE from "three";
import { attachWheelBlur, disposeWheelBlur } from "@/lib/render/wheel-blur";
import { createGltfLoader } from "@/lib/render/gltf-loader";
import { carTextureBudget } from "@/lib/render/car-texture-budget";
import { lightCarMemory } from "@/lib/render/car-memory";
import { sharpenCarMaps } from "@/lib/render/ported-car-materials";
import { assetProgress, type AssetTaskId } from "@/lib/loading/asset-progress";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { withBasePath } from "@/lib/base-path";
import { LC26_CHASSIS } from "@/lib/sim/lc26-data";
import type { CarTelemetry, F1AtlasCarId, LiveryConfig, TireCompound } from "@/types/f1";
import {
  installTyreDeformation,
  setTyreDeformationMap,
  type TyreDeformationHandle,
} from "@/lib/render/tyre-deformation";
import { applyRearRainLight } from "@/lib/render/golden-hour-environment";
import { PAINT_ZONE_MATERIALS, setLc26LiveryColours, upgradeLc26Materials } from "@/lib/render/car-materials";
import { brakeGlowIntensity, BRAKE_GLOW_COLOR, PHYSICS_TO_TELEMETRY } from "@/lib/render/brake-glow";
import { markPerCarCopy } from "@/lib/render/car-pool-source";
import { installVertexOcclusion } from "@/lib/render/vertex-occlusion";
import { whenNodePatchesStart } from "@/lib/render/node-patches";
import { createDriverFigure } from "@/lib/render/driver-figure";
import { createDriverHelmet } from "@/lib/render/driver-helmet";
import { installShadowTwin, type ShadowTwin } from "@/lib/render/car-shadow-twin";
import {
  installF1LiveryPaint,
  type F1LiverySurface,
} from "@/lib/render/livery-repaint";
import { moveToDetailLayer, moveToDriverHeadLayer } from "@/lib/render/layers";
import {
  relativeMatrix,
  updateCorners,
  WHEEL_NODES,
  WHEEL_SIDES,
  type RigCorner,
  type WheelSeating,
} from "@/lib/render/corner-rig";
import { singlePassTransparency } from "@/lib/render/static-scene";
import { createSuspensionArms, type ArmHub } from "@/lib/render/suspension-arms";
import { disableCarCastShadow } from "@/lib/render/car-shadow-proxy";
import { mergeStaticMeshesByMaterial, skinMovingParts } from "@/lib/render/merge-static-meshes";
import { createOpponentLodController } from "@/lib/render/car-lod";

/**
 * The 2026 Prototype's body (`public/cars/f12026/model/f12026.glb`): Qvist Designs' 2026 concept, ported by
 * `scripts/cars/port_qvist_f1.mjs`. On builds without the GLB `loadLc26Template()` resolves to null and the procedural
 * car stays in place.
 *
 * Model space: +X left, +Y up, +Z forward, tyres on y = 0 — the same axes as the rig, so only a translation is needed.
 *
 * Paint: the body's zone materials (`PAINT_ZONE_MATERIALS`) take the selected LiveryConfig's primary, secondary and
 * accent, per car. A GLB with a livery mask (root extras `liveryMask`) mixes them in the shader instead. Moving parts:
 * wheels, the brake drums on them (`SUSP_xx`), the suspension arms (`ARM_xx_n`, `render/suspension-arms.ts`), steering
 * wheel, the wing flaps (extras `aeroClosed` / `aeroOpen`) and, where the GLB has one, a skinned driver; a body
 * without one gets a helmet at its extras' `helmet.pos`.
 */
export const LC26_MODEL_URL = "/cars/f12026/model/f12026.glb";
export const LC25_MODEL_URL = "/cars/lc25/model/lc25.glb";

export interface Lc26RigChassis {
  wheelbase: number;
  frontWeightFraction: number;
  steering?: { lockDeg: number; ratio: number };
}

export interface Lc26CameraAnchor {
  /** Rig-local position (m): +X left, +Y up, +Z forward */
  pos: THREE.Vector3;
  pitchRad: number;
  fovDeg: number;
}

export interface Lc26ModelInstance {
  bodyGroup: THREE.Group;
  cameraAnchors: Record<
    "cockpit" | "shoulder" | "tcam" | "dash" | "bumper" | "nearChase" | "farChase",
    Lc26CameraAnchor
  >;
  /** `wheels` drives the contact-patch / sidewall deformation and seats the wheels on the road; omitted = undeformed */
  update: (telemetry: CarTelemetry, wheelRotationRad: number, dtSeconds: number, wheels?: WheelSeating) => void;
  /** Swap the tyre sidewall texture per compound */
  setTireCompound: (compound: TireCompound) => void;
  /** Livery colours for the masked paint */
  setLivery: (livery: LiveryConfig) => void;
  /** Install the simplified WebGL shadow twin lazily if skipped at initial attach */
  ensureShadowTwin?: () => void;
  dispose: () => void;
}

interface TemplateAssets {
  tyreMaps: Partial<Record<TireCompound, THREE.Texture>>;
  animations: THREE.AnimationClip[];
}

const templatePromises = new Map<string, Promise<THREE.Group | null>>();
/** Templates loaded before a WebGPU session started: made again for it (whenNodePatchesStart) */
const settledTemplates = new Set<string>();
whenNodePatchesStart(() => {
  for (const url of settledTemplates) templatePromises.delete(url);
  settledTemplates.clear();
});
// Kept out of userData: Object3D.clone() JSON-serialises userData, which would encode every texture per car
const templateAssets = new WeakMap<THREE.Object3D, TemplateAssets>();
/** Shared merged static BODY BufferGeometries per template so every opponent reuses one GPU buffer & one LOD1 build */
const opponentMergedCache = new WeakMap<THREE.Object3D, Map<string, THREE.BufferGeometry>>();

/** `task`: the loading-screen task its download counts toward (the player's car, or the opponents' when it differs) */
export function loadLc26Template(modelUrl: string = LC26_MODEL_URL, task: AssetTaskId = "car"): Promise<THREE.Group | null> {
  let promise = templatePromises.get(modelUrl);
  if (!promise) {
    promise = (async () => {
      if (typeof window === "undefined") return null;
      const url = withBasePath(modelUrl);
      assetProgress.begin(task);
      try {
        const loader = createGltfLoader();
        if (lightCarMemory()) loader.register(carTextureBudget());
        const gltf = await loader.loadAsync(url, (event) => assetProgress.progress(task, event));
        const scene = gltf.scene;
        // Per-compound tyre maps are stored as extra textures (index list in the root node extras)
        const tyreIdx = ((scene.getObjectByName("LC26") ?? scene.getObjectByName("VF26"))?.userData /* keep-old-id */?.tyreMaps ?? {}) as Record<string, number>;
        const tyreMaps: Partial<Record<TireCompound, THREE.Texture>> = {};
        for (const [compound, idx] of Object.entries(tyreIdx)) {
          const tex = (await gltf.parser.getDependency("texture", idx)) as THREE.Texture;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 8;
          tyreMaps[compound as TireCompound] = tex;
        }
        templateAssets.set(scene, { tyreMaps, animations: gltf.animations });
        scene.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          // bounds of skinned meshes come from the standing bind pose, not the seated one
          if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) mesh.frustumCulled = false;
          // A few meshes come without texture coordinates (the suspension arms, a carbon part of the body) under a
          // textured material: WebGL reads a missing attribute as zero, WebGPU warned on every build ("Vertex
          // attribute uv not found") and read zero as well. Zeros here keep both looking as they did, and quiet
          const geo = mesh.geometry as THREE.BufferGeometry | undefined;
          if (geo && !geo.getAttribute("uv") && geo.getAttribute("position")) {
            geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(geo.getAttribute("position").count * 2), 2));
          }
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            const std = m as THREE.MeshStandardMaterial;
            sharpenCarMaps(m);
            if (std.transparent) std.depthWrite = false;
            singlePassTransparency(std);
          }
        });
        scene.updateMatrixWorld(true);
        assetProgress.done(task);
        return scene;
      } catch (err) {
        console.warn("LC26 model not loaded, using the procedural car", err);
        assetProgress.fail(task);
        return null;
      }
    })();
    templatePromises.set(modelUrl, promise);
    void promise.then(() => settledTemplates.add(modelUrl));
  }
  return promise;
}

const WHEELS = WHEEL_NODES;
const SIDE = WHEEL_SIDES;
/** Index into a CarTelemetry [FL, FR, RL, RR] array for each physics wheel (FR, FL, RR, RL) */


function setFromMatrix(obj: THREE.Object3D, m: THREE.Matrix4): void {
  m.decompose(obj.position, obj.quaternion, obj.scale);
}

/**
 * Fractional frame of the driver's steer clip for a steering-wheel angle. `table[i]` is the wheel angle (deg,
 * + = right) that frame i was measured to represent; it is monotonic, flat where the hands stop moving.
 */
function steerFrame(table: number[], deg: number): number {
  let lo = 0;
  let hi = table.length - 1;
  if (deg <= table[lo]) return lo;
  if (deg >= table[hi]) {
    while (hi > 0 && table[hi - 1] >= table[hi]) hi--;
    return hi;
  }
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (table[mid] <= deg) lo = mid;
    else hi = mid;
  }
  const span = table[hi] - table[lo];
  return lo + (span > 1e-6 ? (deg - table[lo]) / span : 0);
}

/**
 * Attach a clone of the LC26 template to an existing car rig.
 * - body + cockpit go into `chassisGroup` (sprung: pitch / roll / heave)
 * - wheels, uprights and discs go into per-corner pivots under `root` (unsprung), steered and spun here
 */
export function attachLc26Model(
  template: THREE.Group,
  root: THREE.Group,
  chassisGroup: THREE.Group,
  /**
   * `shadowTwin` (the player's car on WebGL): the rigid bodywork casts the sun's shadow through one twin per face side
   * (car-shadow-twin.ts) instead of every body mesh; the parts that move cast as before
   */
  options: { opponent?: boolean; chassis?: Lc26RigChassis; carId?: F1AtlasCarId; shadowTwin?: boolean } = {}
): Lc26ModelInstance {
  const assets = templateAssets.get(template) ?? { tyreMaps: {}, animations: [] };
  const model = cloneSkinned(template) as THREE.Group;
  model.updateMatrixWorld(true);
  // Hosted car bodies ported before the rename still name their root the old way
  const vf = model.getObjectByName("LC26") ?? model.getObjectByName("VF26") ?? model; // keep-old-id
  const extras = (vf.userData ?? {}) as {
    wheelCentres?: Record<string, [number, number, number]>;
    cameras?: Record<string, { pos: [number, number, number]; pitchDeg: number; fov: number }>;
    driver?: { steerClip: string; fps: number; steerAngleDeg: number[] };
    helmet?: { pos: [number, number, number] };
    liveryMask?: boolean;
  };
  const find = (name: string) => model.getObjectByName(name);

  // Align the model's front axle with the physics front axle (the rig origin is the CG projected on the
  // ground) and sit the tyres on the ground.
  const chassis = options.chassis ?? LC26_CHASSIS;
  const cgToFront = chassis.wheelbase * (1 - chassis.frontWeightFraction);
  const lf = extras.wheelCentres?.WHEEL_LF ?? [0.731, 0.26, 1.521];
  const tyre = find("WHEEL_LF_TYRE") as THREE.Mesh | undefined;
  tyre?.geometry.computeBoundingBox();
  const tyreRadius = tyre?.geometry.boundingBox ? tyre.geometry.boundingBox.max.y : 0.349;
  const offset = new THREE.Vector3(0, tyreRadius - lf[1], cgToFront - lf[2]);

  const bodyGroup = new THREE.Group();
  bodyGroup.name = "LC26_BODY";
  bodyGroup.position.copy(offset);

  // Per-corner pivots. Built before re-parenting so the bind matrices can be read from the clone.
  interface Corner extends RigCorner {
    discMat: THREE.MeshStandardMaterial | null;
    upright: THREE.Object3D | null;
  }
  const corners: Corner[] = [];
  const hubs = new Map<string, ArmHub>();
  // The arms' frame against the model's, read before anything is re-parented
  const bodyNode = find("BODY");
  const modelToBody = bodyNode ? relativeMatrix(bodyNode, vf).invert() : null;
  WHEELS.forEach((wheelName, i) => {
    const wheel = find(wheelName);
    if (!wheel) return;
    const wheelBind = relativeMatrix(wheel, vf);
    const centre = new THREE.Vector3().setFromMatrixPosition(wheelBind);
    const steer = new THREE.Group();
    steer.name = `LC26_STEER_${SIDE[i]}`;
    steer.position.copy(centre).add(offset);
    const pivotBind = new THREE.Matrix4().makeTranslation(centre.x, centre.y, centre.z);
    const pivotInv = pivotBind.clone().invert();

    // Upright / hub carrier: steers with the wheel, does not spin
    const upright = find(`SUSP_${SIDE[i]}`) ?? null;
    if (upright) {
      const m = pivotInv.clone().multiply(relativeMatrix(upright, vf));
      steer.add(upright);
      setFromMatrix(upright, m);
    }
    // Wheel node keeps its camber rotation; rim, tyre and disc spin about its local X axis (the axle)
    const wheelLocal = pivotInv.clone().multiply(wheelBind);
    const wheelInv = wheelBind.clone().invert();
    const spin = new THREE.Group();
    spin.name = `LC26_SPIN_${SIDE[i]}`;
    for (const child of [...wheel.children]) spin.add(child);
    const disc = find(`DISC_${SIDE[i]}`);
    let discMat: THREE.MeshStandardMaterial | null = null;
    if (disc) {
      const m = wheelInv.clone().multiply(relativeMatrix(disc, vf));
      spin.add(disc);
      setFromMatrix(disc, m);
      const dm = disc as THREE.Mesh;
      if (dm.isMesh) {
        discMat = (dm.material as THREE.MeshStandardMaterial).clone();
        markPerCarCopy(discMat, dm.material as THREE.Material, "emissive");
        discMat.emissive = new THREE.Color(BRAKE_GLOW_COLOR);
        discMat.emissiveIntensity = 0;
        dm.material = discMat;
      }
    }
    wheel.add(spin);
    steer.add(wheel);
    setFromMatrix(wheel, wheelLocal);
    root.add(steer);
    hubs.set(SIDE[i], { steer, centre });
    corners.push({
      steer,
      spin,
      isFront: i < 2,
      isLeft: i % 2 === 1,
      discMat,
      upright,
      restY: steer.position.y,
      tyre: null,
    });
  });

  // Belts buckled with a driver in the seat; lying open on the seat otherwise
  const driver = find("DRIVER");
  const harnessNode = find(driver ? "HARNESS_ON" : "HARNESS_OFF") ?? null;
  for (const name of ["BODY", "COCKPIT", "DRIVER", driver ? "HARNESS_ON" : "HARNESS_OFF"]) {
    const part = find(name);
    if (part) bodyGroup.add(part);
  }
  find(driver ? "HARNESS_OFF" : "HARNESS_ON")?.removeFromParent();
  chassisGroup.add(bodyGroup);
  // Suspension arms: articulated on the player's car; on opponents all 18 arms merge into BODY's EXT_carbon below
  const arms = !options.opponent && bodyNode && modelToBody ? createSuspensionArms(bodyNode, root, hubs, modelToBody) : null;

  // Driver arms follow the wheel through the mod's driver_steer clip (time set from the wheel angle)
  const helmet = driver?.getObjectByName("HELMET") ?? null;
  // The cockpit camera leaves this layer out (the eye point sits inside the helmet); the sun's shadow camera
  // keeps it, so the head still shadows the cockpit
  if (helmet) moveToDriverHeadLayer(helmet);
  const steerTable = extras.driver?.steerAngleDeg ?? [];
  const steerClip = assets.animations.find((a) => a.name === (extras.driver?.steerClip ?? "steer"));
  let driverMixer: THREE.AnimationMixer | null = null;
  let steerAction: THREE.AnimationAction | null = null;
  if (driver && steerClip && steerTable.length > 1) {
    driverMixer = new THREE.AnimationMixer(driver);
    steerAction = driverMixer.clipAction(steerClip);
    steerAction.play();
    steerAction.paused = true;
  }
  const driverFps = extras.driver?.fps ?? 30;

  // Active aero (X-mode) flap poses baked from the mod's DRS animation
  interface AeroPart {
    obj: THREE.Object3D;
    p0: THREE.Vector3;
    q0: THREE.Quaternion;
    p1: THREE.Vector3;
    q1: THREE.Quaternion;
  }
  const aero: AeroPart[] = [];
  bodyGroup.traverse((obj) => {
    const ud = obj.userData as { aeroClosed?: number[]; aeroOpen?: number[] };
    if (!ud.aeroClosed || !ud.aeroOpen) return;
    const p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), p1 = new THREE.Vector3(), q1 = new THREE.Quaternion();
    const s = new THREE.Vector3();
    new THREE.Matrix4().fromArray(ud.aeroClosed).decompose(p0, q0, s);
    new THREE.Matrix4().fromArray(ud.aeroOpen).decompose(p1, q1, s);
    aero.push({ obj, p0, q0, p1, q1 });
  });
  let aeroBlend = 0;

  // Steering wheel (STEER_BASE, bind rotation = identity): +rotation.z turns the rim clockwise as seen by
  // the driver (top of the rim moves to the right, -X), i.e. a right turn.
  const steerBase = bodyGroup.getObjectByName("STEER_BASE");
  const steerSpec = chassis.steering ?? LC26_CHASSIS.steering;
  const lockRad = steerSpec.lockDeg * THREE.MathUtils.DEG2RAD;
  const maxRoadWheelRad = lockRad / steerSpec.ratio;

  // Shift lights on the wheel rim (player car only: opponents hide the interior wheel assembly)
  const ledMats: THREE.MeshStandardMaterial[] = [];
  if (!options.opponent) {
    bodyGroup.getObjectByName("LED_RPM_0")?.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = (mesh.material as THREE.MeshStandardMaterial).clone();
      mesh.material = mat;
      ledMats.push(mat);
    });
  } else if (steerBase) {
    steerBase.visible = false;
  }

  // Tyres: each corner gets its own deforming clone of the tyre material (one shared shader program), so
  // the contact patch flattens, the sidewalls bulge and the carcass shears under the physics loads
  const tyreMaps = assets.tyreMaps;
  const tyreHandles: (TyreDeformationHandle | null)[] = corners.map((c) => {
    let tyreMesh: THREE.Mesh | null = null;
    c.spin.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.name.endsWith("_TYRE")) tyreMesh = mesh;
    });
    if (!tyreMesh) return null;
    const mesh = tyreMesh as THREE.Mesh;
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox!;
    // The wheel node's baked camber needs no telling: the rig gives the shader the road in the wheel node's own frame
    return installTyreDeformation(mesh, {
      unloadedRadiusM: box.max.y,
      halfWidthM: box.max.x,
      // The 2025 Pirelli textures round the whole tyre (the model's tyres are plain); the 2026 Pirelli sidewall if
      // those cannot be fetched. Both follow setTireCompound. The wheels are not mirrored, so +X is the car's left
      pirelliSidewall: "medium",
      tyreWrapOuterSide: c.isLeft ? 1 : -1,
      subdivide: !options.opponent,
    });
  });
  corners.forEach((c, i) => (c.tyre = tyreHandles[i]));
  // The rims at speed: a disc of their mean colour over the spokes (wheel-blur.ts)
  corners.forEach((c, i) => {
    c.blur = attachWheelBlur(c.spin, WHEELS[i], { isLeft: c.isLeft, tyreRadiusM: tyreHandles[i]?.unloadedRadiusM ?? 0.36, ownMaterials: !options.opponent });
  });
  const liveTyreHandles = tyreHandles.filter((h): h is TyreDeformationHandle => h !== null);
  const setTireCompound = (compound: TireCompound) => {
    const map = tyreMaps[compound];
    if (map) setTyreDeformationMap(liveTyreHandles, map);
    for (const h of liveTyreHandles) h.setCompound(compound);
  };

  // Clearcoat paint, carbon weave (body, wings, uprights) and the rear FIA rain / ERS light, bright enough to bloom
  const liveryMask = extras.liveryMask === true;
  upgradeLc26Materials(bodyGroup, { liveryMask });
  for (const c of corners) upgradeLc26Materials(c.steer, { liveryMask });
  applyRearRainLight(bodyGroup);

  // Each car gets its own paint zone materials (the upgraded ones are shared by every clone of the template):
  // - BODY paint zones carry the procedural tri-orthographic livery shader.
  // - Active-aero flaps get their own material clone with their closed-pose matrix (`aeroClosed`) as `uLiveryFrame`
  //   so wing sponsor banners and stripes stay locked to the flaps even when X-Mode opens them.
  const zoneMats = new Map<string, THREE.MeshStandardMaterial[]>();
  const ownZone = new Map<string, THREE.MeshStandardMaterial>();
  const liverySurfaces: F1LiverySurface[] = [];
  const flapNodeFor = (obj: THREE.Object3D): THREE.Object3D | null => {
    for (let o: THREE.Object3D | null = obj; o && o !== bodyGroup; o = o.parent) {
      if (o.userData.aeroClosed) return o;
    }
    return null;
  };
  bodyGroup.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const flapNode = flapNodeFor(mesh);
    const own = (m: THREE.Material): THREE.Material => {
      if (!PAINT_ZONE_MATERIALS.includes(m.name)) return m;
      const key = `${m.uuid}:${flapNode ? flapNode.uuid : "body"}`;
      let c = ownZone.get(key);
      if (!c) {
        c = (m as THREE.MeshStandardMaterial).clone();
        markPerCarCopy(c, m, "paint");
        ownZone.set(key, c);
        zoneMats.set(m.name, [...(zoneMats.get(m.name) ?? []), c]);
        if ((c as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
          const frameMatrix = flapNode?.userData.aeroClosed
            ? new THREE.Matrix4().fromArray(flapNode.userData.aeroClosed as number[])
            : undefined;
          liverySurfaces.push({ material: c as THREE.MeshPhysicalMaterial, frameMatrix });
        }
      }
      return c;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
  });

  // Per-car rim material clone so liveries with iconic rim finishes (e.g. 1978 Black & Gold) can tint wheels cleanly
  let ownRimMat: THREE.MeshStandardMaterial | null = null;
  let defaultRimColor: THREE.Color | null = null;
  for (const c of corners) {
    c.spin.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const swapRim = (m: THREE.Material): THREE.Material => {
        if (m.name !== "EXT_RIM" || !(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return m;
        if (!ownRimMat) {
          ownRimMat = (m as THREE.MeshStandardMaterial).clone();
          markPerCarCopy(ownRimMat, m, "color");
          defaultRimColor = ownRimMat.color.clone();
        }
        return ownRimMat;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swapRim) : swapRim(mesh.material);
    });
  }

  const proceduralPaint = !liveryMask && liverySurfaces.length ? installF1LiveryPaint(liverySurfaces, { carId: options.carId }) : null;

  // A body without a driver of its own gets one: a helmet in the cockpit and, with a steering wheel to hold, the
  // figure under it
  const driverHelmet = !driver && extras.helmet ? createDriverHelmet() : null;
  if (driverHelmet && extras.helmet) {
    driverHelmet.group.position.fromArray(extras.helmet.pos);
    bodyGroup.add(driverHelmet.group);
  }
  const driverFigure =
    driverHelmet && steerBase
      ? createDriverFigure({ helmet: driverHelmet.group.position, wheel: steerBase, frame: bodyGroup, coarse: options.opponent })
      : null;
  if (driverFigure) bodyGroup.add(driverFigure.group);

  // The body's baked shading, where its porter made it
  installVertexOcclusion([bodyGroup, ...corners.map((c) => c.steer)]);

  // Merge static same-material meshes on BODY (on opponents this also collapses all 18 ARM_* wishbones into 1 EXT_carbon
  // draw and shares the merged BufferGeometry across every opponent) and on the player's STEER_BASE.
  const ownMergedGeometries: THREE.BufferGeometry[] = [];
  if (bodyNode) {
    let geometryCache: Map<string, THREE.BufferGeometry> | undefined;
    if (options.opponent) {
      geometryCache = opponentMergedCache.get(template);
      if (!geometryCache) {
        geometryCache = new Map();
        opponentMergedCache.set(template, geometryCache);
      }
    }
    mergeStaticMeshesByMaterial(bodyNode, {
      namePrefix: "LC26_BODY_Merged",
      geometryCache,
      createdGeometries: geometryCache ? undefined : ownMergedGeometries,
      skip: (obj) => {
        if (obj === steerBase || obj === driver || obj === helmet || obj === harnessNode) return true;
        if (obj.userData?.aeroClosed) return true;
        if (!options.opponent && obj.userData?.arm) return true;
        const m = (obj as THREE.Mesh).isMesh && !Array.isArray((obj as THREE.Mesh).material) ? ((obj as THREE.Mesh).material as THREE.Material) : null;
        if (m && (m.name === "mirror_1" || m.name === "mirror_2" || m.name === "EXT_clearled_security")) return true;
        return false;
      },
    });
  }
  // The player's arms, each turned every frame, and the body's merged carbon they share a material with: one skinned
  // draw instead of 19
  if (!options.opponent && bodyNode) {
    const armMeshes: THREE.Mesh[] = [];
    bodyNode.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && obj.userData?.arm) armMeshes.push(obj as THREE.Mesh);
    });
    const carbon = armMeshes[0]?.material;
    const bodyCarbon = carbon
      ? (bodyNode.children.find((c) => (c as THREE.Mesh).isMesh && (c as THREE.Mesh).material === carbon && c.name.startsWith("LC26_BODY_Merged")) as THREE.Mesh | undefined)
      : undefined;
    skinMovingParts(bodyNode, bodyCarbon ? [bodyCarbon, ...armMeshes] : armMeshes, "LC26_BODY_Skinned_carbon", ownMergedGeometries);
  }
  if (!options.opponent && steerBase) {
    const ledRoot = steerBase.getObjectByName("LED_RPM_0");
    mergeStaticMeshesByMaterial(steerBase, {
      namePrefix: "LC26_STEER_Merged",
      createdGeometries: ownMergedGeometries,
      skip: (obj) => {
        if (obj === ledRoot) return true;
        const m = (obj as THREE.Mesh).isMesh && !Array.isArray((obj as THREE.Mesh).material) ? ((obj as THREE.Mesh).material as THREE.Material) : null;
        return m?.name === "INT_DISPLAY";
      },
    });
  }

  // Close-range opponent micro-details (hubs, driver, harness, mirror glass, cockpit tub, exhaust): kept off probe/mirror
  // passes on DETAIL_LAYER and hidden completely at LOD1 (>= 48 m), where heavy body/wing/wheel meshes swap to ~22% tris.
  const opponentCloseDetails: THREE.Object3D[] = [];
  if (options.opponent) {
    for (const c of corners) if (c.upright) opponentCloseDetails.push(c.upright);
    if (driverFigure) opponentCloseDetails.push(driverFigure.group);
    if (harnessNode) opponentCloseDetails.push(harnessNode);
    const MICRO_MATS = new Set(["mirror_1", "mirror_2", "INT_cockpit", "EXT_exhaust"]);
    bodyGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material)) return;
      if (MICRO_MATS.has((mesh.material as THREE.Material).name)) opponentCloseDetails.push(mesh);
    });
    for (const obj of opponentCloseDetails) moveToDetailLayer(obj);
  }
  const opponentLod = options.opponent
    ? createOpponentLodController([bodyGroup, ...corners.map((c) => c.spin)], { microMeshes: opponentCloseDetails })
    : null;
  let closeDetailsVisible = true;

  // Opponent cars cast through a 1-draw shadow proxy on SHADOW_PROXY_LAYER instead of ~60 high-poly meshes
  if (options.opponent) {
    disableCarCastShadow(bodyGroup);
    for (const c of corners) disableCarCastShadow(c.steer);
  }

  // The player's rigid bodywork (BODY, COCKPIT) in the sun's shadow as one draw per face side. Left to cast on their
  // own: the steering wheel, the driver (and its helmet or figure), the belts, the X-mode flaps, the skinned arms and
  // carbon, the mirrors' glass and the security light (as the merge leaves them), and the wheels (outside the body)
  let shadowTwin: ShadowTwin | null = null;
  const ensureShadowTwin = () => {
    if (shadowTwin || options.opponent) return;
    const twinStartMs = performance.now();
    const ownParts = new Set<THREE.Object3D | null | undefined>([steerBase, driver, helmet, harnessNode, driverFigure?.group, driverHelmet?.group]);
    shadowTwin = installShadowTwin(bodyGroup, {
      skip: (obj) => {
        if (ownParts.has(obj) || obj.userData?.aeroClosed || obj.userData?.arm) return true;
        const m = (obj as THREE.Mesh).isMesh && !Array.isArray((obj as THREE.Mesh).material) ? ((obj as THREE.Mesh).material as THREE.Material) : null;
        return Boolean(m && (m.name === "mirror_1" || m.name === "mirror_2" || m.name === "EXT_clearled_security"));
      },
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
  if (options.shadowTwin) ensureShadowTwin();

  const cameraAnchors = {} as Lc26ModelInstance["cameraAnchors"];
  const cams = extras.cameras ?? {};
  for (const key of ["cockpit", "tcam", "dash", "bumper", "nearChase", "farChase"] as const) {
    const c = cams[key] ?? { pos: [0, 0.74, 0], pitchDeg: -5, fov: 55 };
    cameraAnchors[key] = {
      pos: new THREE.Vector3(c.pos[0], c.pos[1], c.pos[2]).add(offset),
      pitchRad: c.pitchDeg * THREE.MathUtils.DEG2RAD,
      fovDeg: c.fov,
    };
  }
  // Over the left cockpit rim, behind the eye point, for the sim's shoulder view
  cameraAnchors.shoulder = {
    pos: cameraAnchors.cockpit.pos.clone().add(new THREE.Vector3(0.2, 0.2, -0.22)),
    pitchRad: -9 * THREE.MathUtils.DEG2RAD,
    fovDeg: 58,
  };

  const update = (
    t: CarTelemetry,
    wheelRotationRad: number,
    dtSeconds: number,
    wheels?: WheelSeating
  ) => {
    // Front wheels: telemetry.steering = road-wheel angle / max angle, + = right. rotation.y + = left.
    const roadWheel = -t.steering * maxRoadWheelRad;
    updateCorners(corners, roadWheel, wheelRotationRad, wheels, t.speedMs);
    arms?.update();
    if (opponentLod) {
      const lod: 0 | 1 = wheels?.lod ?? (wheels?.detail !== undefined && wheels.detail < 2 ? 1 : 0);
      opponentLod.setLod(lod);
      closeDetailsVisible = lod === 0;
    }
    if (!options.opponent && steerBase) steerBase.rotation.z = t.steering * lockRad;
    if (closeDetailsVisible) driverFigure?.update(t.steering * lockRad, dtSeconds);
    if (driverMixer && steerAction) {
      steerAction.time = steerFrame(steerTable, t.steering * steerSpec.lockDeg) / driverFps;
      driverMixer.update(0);
    }

    const target = t.activeAeroMode === "X_MODE" ? 1 : 0;
    aeroBlend += (target - aeroBlend) * Math.min(1, dtSeconds * 6);
    for (const a of aero) {
      a.obj.position.lerpVectors(a.p0, a.p1, aeroBlend);
      a.obj.quaternion.slerpQuaternions(a.q0, a.q1, aeroBlend);
    }

    corners.forEach((c, i) => {
      if (!c.discMat) return;
      // `corners` follow the physics wheel order (FR, FL, RR, RL); telemetry arrays are [FL, FR, RL, RR]
      c.discMat.emissiveIntensity = brakeGlowIntensity(t.brakeTempsC?.[PHYSICS_TO_TELEMETRY[i]] ?? 0);
    });
    if (ledMats.length) {
      const rpmFrac = THREE.MathUtils.clamp((t.rpm - 8800) / (12850 - 8800), 0, 1);
      for (const m of ledMats) m.emissiveIntensity = 0.15 + rpmFrac * 3;
    }
  };

  const setLivery = (livery: LiveryConfig) => {
    if (liveryMask) setLc26LiveryColours(livery.primary, livery.secondary, livery.accent);
    const colours: Record<string, string> = {
      EXT_PAINT_PRIMARY: livery.primary,
      EXT_PAINT_SECONDARY: livery.secondary,
      EXT_PAINT_ACCENT: livery.accent,
    };
    const useProcedural = !liveryMask && proceduralPaint !== null;
    const appliedProcedural = useProcedural ? proceduralPaint.set(livery) : false;
    if (!appliedProcedural) {
      if (!useProcedural) proceduralPaint?.set(null);
      for (const [name, mats] of zoneMats) for (const m of mats) m.color.set(colours[name]);
    }
    if (ownRimMat && defaultRimColor) {
      if (livery.visual?.rimColor) ownRimMat.color.set(livery.visual.rimColor);
      else ownRimMat.color.copy(defaultRimColor);
    }
    driverHelmet?.setColours(livery.primary, livery.secondary, livery.accent);
    driverFigure?.setColours(livery.primary, livery.secondary, livery.accent);
  };

  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    shadowTwin?.dispose();
    shadowTwin = null;
    proceduralPaint?.dispose?.();
    opponentLod?.dispose();
    driverMixer?.stopAllAction();
    driverHelmet?.dispose();
    driverFigure?.dispose();
    for (const g of ownMergedGeometries) g.dispose();
    for (const m of ownZone.values()) m.dispose();
    ownRimMat?.dispose();
    for (const m of ledMats) m.dispose();
    ledMats.length = 0;
    for (const h of liveTyreHandles) h.dispose();
    bodyGroup.removeFromParent();
    for (const c of corners) {
      c.discMat?.dispose();
      c.discMat = null;
      c.steer.removeFromParent();
      if (c.blur) disposeWheelBlur(c.blur);
    }
  };

  return { bodyGroup, cameraAnchors, update, setTireCompound, setLivery, ensureShadowTwin, dispose };
}
