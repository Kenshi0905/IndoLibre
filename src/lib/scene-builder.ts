import * as THREE from "three";
import { bumpStaticShadows } from "@/lib/render/static-shadow-epoch";
import type { BuiltTrackData } from "@/lib/track-data";
import { withBasePath } from "@/lib/base-path";
import type { BrakingGuide } from "@/lib/sim/speed-profile";
import {
  applyAsphaltSheen,
  createRacingLineMask,
  type RacingLineMask,
} from "@/lib/render/asphalt-sheen";
import type { RunoffStyle, TrackSamplePoint } from "@/types/f1";
import { createGltfLoader } from "@/lib/render/gltf-loader";
import { acquireKtx2Loader, ktx2HiresWanted, ktx2Ready, releaseKtx2Loader } from "@/lib/render/ktx2";
import { ktx2HiresModelUrl, ktx2ModelUrl } from "@/lib/ktx2-models";
import { modelBuildUrl } from "@/lib/model-builds";
import { assetProgress } from "@/lib/loading/asset-progress";
import { applySceneryDetail, prepareTreeGeometry, sceneryKind, setSceneryTime } from "@/lib/render/scenery-detail";
import { applySurfaceDetail, surfaceKindForName } from "@/lib/render/surface-detail";
import { registerCutout } from "@/lib/render/alpha-coverage";
import { attachSceneryInstances, loadSceneryInstances, resetSceneryInstances } from "@/lib/render/scenery-instances";
import { SPARSE_CUTOUT, cleanScanMaterial } from "@/lib/render/scan-materials";
import { applyWireAa } from "@/lib/render/wire-aa";
import { applyTracksideWetness } from "@/lib/render/trackside-wet";
import { isCircuitWater, registerCircuitWater, resetCircuitWater } from "@/lib/render/circuit-water";
import { trackColliders } from "@/lib/sim/track-colliders";
import { fitVisualRoad, inheritedTag } from "@/lib/render/fit-visual-road";
import { fillRoadSeams, type SeamFillOptions } from "@/lib/render/seam-fill";
import { noteLoadStep } from "@/lib/render/load-profiler";
import type { GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { createRacingLineVisual, type RacingLineVisual } from "@/lib/render/racing-line-visual";
import { createTrackEdgeVisual, type TrackEdgeVisual } from "@/lib/render/track-edge-visual";
import { cutSceneryBoxes, isCutMaterialMesh, type SceneryCutBox } from "@/lib/scenery-cuts";
import { freezeStaticTransforms, singlePassTransparency } from "@/lib/render/static-scene";
import { attachDriftingObjects, type DriftingObjects } from "@/lib/render/drifting-objects";
import { loadVenueLayout } from "@/lib/render/venue-model";
import { tieredAnisotropy } from "@/lib/render/texture-anisotropy";
import { disposeTree } from "@/lib/render/dispose-tree";
import { venueModelFiles, type VenueModelFiles, type VenuePair } from "@/lib/venue-models";
import { mobileClassGpu } from "@/lib/vr/headset";
import { isXboxBrowser } from "@/lib/browser-support";

/** Nodes of fences, nets and wire whose materials have generic names (a model's "Track_Fences_Safety_Mesh") */
const THIN_NODE = /fence|wire|chain|cage|catch|(^|[^a-z])net([^a-z]|$)/i;

/** The built scene of the active circuit */
export interface BuiltCircuitScene {
  sceneGroup: THREE.Group;
  racingLineMesh: THREE.Mesh;
  startLightMeshes: THREE.Mesh[];
  updateEnvironment: (elapsedSeconds: number) => void;
  /** Darkens a converted circuit's tyre grooves (AC `groove.ini`) with the racing line's rubber (0..1) */
  setGrooveRubber: (rubber: number) => void;
  /** The racing line (racing-line-visual.ts): its style is set on it */
  racingLine: RacingLineVisual;
  /** The track-edge lines (track-edge-visual.ts): their style is set on them */
  trackEdges: TrackEdgeVisual;
  /**
   * Recolours the braking line ahead of the car; `guide` = the car's braking guide to show (else the circuit's), `edges`:
   * the track-edge lines are drawn this frame
   */
  updateDynamicRacingLine: (carS: number, carSpeedMs: number, guide?: BrakingGuide | null, edges?: boolean) => void;
  /**
   * Sits the racing-line dashes on the real driving surface (the centreline profile misses the road's crown and
   * camber away from the centre, so off-centre dashes sank into or floated over it)
   */
  seatRacingLine: (ground: GroundQuery) => void;
  /** Start gantry: null = idle (green), 0..5 = number of red lights lit */
  setStartLights: (redCount: number | null) => void;
  /** Starts downloading the circuit GLB when `buildCircuitScene` was called with `deferModel: true` (idempotent) */
  startModelLoad: () => void;
  /**
   * Deferred, the circuit's bytes may come in ahead of the rest of its load, at low priority (earlyModelBytes):
   * `startModelBytes` starts them, and `startModelLoad` then only lets them be parsed, so the caller may hold it until
   * the main thread is free of the menus' own warm-up
   */
  modelBytesEarly: boolean;
  /** With `modelBytesEarly`, starts the circuit's download alone, at low priority (idempotent; else nothing) */
  startModelBytes: () => void;
  /**
   * The authored track root once the GLB is in the scene (Track_Collider_* nodes included, hidden), e.g. for
   * `TrackColliderQuery.fromTrackRoot`. Never settles when the GLB cannot load (headless or fallback track).
   */
  trackRoot: Promise<THREE.Object3D>;
  /** Detaches `sceneGroup` and disposes its GPU resources; late-arriving track GLBs are disposed without attaching */
  dispose: () => void;
}

// RISE Motordrome: one glTF exported from the Blender build (public/tracks/rwanda_official/rwanda_official.glb), with
// the scenery of its Assetto Corsa release added by scripts/tracks/rwanda-official/ac_merge.mjs (the same naming).
// Node naming contract: Track_* (racing surfaces, barriers), Track_Collider_* (invisible physics proxies,
// extras.collider = true), Terrain, Lake, Env_* (vegetation, canopies) and Prop_* (buildings, stands, gantry).
// The other circuits (scripts/tracks/build_track.py) wrap a converted scan in `Track_Model` and append hidden
// `Track_Collider_*` / `Track_Surface_*` physics meshes (extras.hidden = true); `track.meshUrl` names the file.
// Older builds also carry `Track_Kerbs_Visual` (the physics kerbs in red / white paint over the scan): hidden, the scan
// shows its own kerbs.

// Flat overlays drawn on top of the asphalt / run-off; pulled towards the camera to avoid z-fighting.
const DECAL_NODES: Record<string, number> = {
  Track_Markings: -2,
  Track_Pit_Markings: -2,
  Track_Runoff_Decals: -2,
  Track_Kerbs: -1,
  Track_Kerbs_Visual: -1,
  // RISE Motordrome's kerb blocks lie 5 mm over the hump the cars drive on (scripts/tracks/rwanda-official/bl_kerbs.py)
  Track_Kerb_Blocks: -2,
  Track_Runoff_Paint: -1,
};
/**
 * Diffuse roughness (EON diffuse BRDF, three r187+) for the circuits' concrete by material name. Rough surfaces
 * back-scatter: with the low golden-hour sun behind the camera sunlit concrete reads brighter, and looking into the
 * sun a little darker, where Lambert shading looks the same from every side. Only materials named per surface
 * match (Rwanda's Pit_Apron_Concrete, Motegi's *CONCRETE*); the scanned circuits share one atlas material and keep
 * plain Lambert.
 *
 * The terrain grass stays Lambert on purpose: the rough lobe flattens the shading across slopes, so the ground's
 * relief (the real elevation of the site) read differently from how it was modelled.
 */
const ROUGH_DIFFUSE: readonly (readonly [RegExp, number])[] = [[/concrete/i, 0.5]];
const roughDiffuseConversions = new WeakMap<THREE.Material, THREE.Material>();

/** The material with its rough-diffuse lobe: physical materials in place, standard ones as a shared physical copy */
function withRoughDiffuse(mat: THREE.Material): THREE.Material {
  const std = mat as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial) return mat;
  const amount = ROUGH_DIFFUSE.find(([re]) => re.test(mat.name))?.[1];
  if (amount === undefined) return mat;
  const phys = mat as THREE.MeshPhysicalMaterial;
  if (phys.isMeshPhysicalMaterial) {
    phys.diffuseRoughness = amount;
    return mat;
  }
  let out = roughDiffuseConversions.get(mat);
  if (!out) {
    const copy = new THREE.MeshPhysicalMaterial();
    THREE.MeshStandardMaterial.prototype.copy.call(copy, std);
    // MeshStandardMaterial.copy() resets the defines to STANDARD only
    copy.defines = { STANDARD: "", PHYSICAL: "" };
    copy.diffuseRoughness = amount;
    roughDiffuseConversions.set(mat, copy);
    out = copy;
  }
  return out;
}

export const SHADOW_RECEIVE_ONLY = new Set([
  "Terrain",
  "Lake",
  "Track_Asphalt_Road",
  "Track_Pitlane",
  "Track_Runoff_Paint",
  "Track_Markings",
  "Track_Pit_Markings",
  "Track_Runoff_Decals",
  "Track_Kerbs",
  "Track_Kerbs_Visual",
  "Track_Kerb_Blocks",
]);

/**
 * A `castShadow` extra (true or false) on the mesh or the nearest node above it, below `root`; undefined when none
 * sets one, and the naming and size rules decide. glTF node and mesh extras land in `userData`.
 */
export function castShadowExtra(obj: THREE.Object3D, root: THREE.Object3D): boolean | undefined {
  for (let node: THREE.Object3D | null = obj; node && node !== root; node = node.parent) {
    const v = node.userData?.castShadow;
    if (typeof v === "boolean") return v;
  }
  return undefined;
}

function meshMaterialNames(obj: THREE.Mesh): string[] {
  const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
  const names: string[] = [];
  for (const m of mats) {
    if (m?.name) names.push(m.name);
  }
  if (!names.length && typeof obj.userData?.materialName === "string" && obj.userData.materialName) {
    names.push(obj.userData.materialName);
  }
  return names;
}

/**
 * Whether a circuit mesh is excluded from casting shadows by per-track `noShadowMeshes` or `noShadowMaterials`.
 * Checks both `obj.name` and the original glTF node name (`userData.name` before duplicate renaming).
 */
export function isShadowExcluded(
  obj: THREE.Mesh,
  root: THREE.Object3D,
  noShadowMeshes?: ReadonlySet<string>,
  noShadowMaterials?: ReadonlySet<string>
): boolean {
  if (noShadowMeshes?.size) {
    if (noShadowMeshes.has(obj.name)) return true;
    const origName = inheritedTag<string>(obj, "name", root);
    if (origName && noShadowMeshes.has(origName)) return true;
  }
  if (noShadowMaterials?.size) {
    const names = meshMaterialNames(obj);
    if (names.length > 0 && names.every((n) => noShadowMaterials.has(n))) return true;
  }
  return false;
}

export interface MeshShadowCheckParams {
  obj: THREE.Mesh;
  root: THREE.Object3D;
  topName: string;
  isDecal: boolean;
  receiveOnly: boolean;
  sizeY: number;
  castExtra: boolean | undefined;
  noShadowMeshes?: ReadonlySet<string>;
  noShadowMaterials?: ReadonlySet<string>;
}

/**
 * Decides whether a visual circuit mesh casts shadows: per-track declarative exclusions (`noShadowMeshes` /
 * `noShadowMaterials`) win first, then glTF `castShadow` extras, then `Track_Model` (`sizeY > 1.2` excluding decals
 * and ground-fitted road meshes) or standard `Prop_*` / `Env_*` / non-surface `Track_*` rules.
 */
export function shouldMeshCastShadow({
  obj,
  root,
  topName,
  isDecal,
  receiveOnly,
  sizeY,
  castExtra,
  noShadowMeshes,
  noShadowMaterials,
}: MeshShadowCheckParams): boolean {
  if (isShadowExcluded(obj, root, noShadowMeshes, noShadowMaterials)) return false;
  if (castExtra !== undefined) return castExtra;
  if (topName === "Track_Model") {
    const onGround = obj.userData?.onGround === true || !!inheritedTag(obj, "keepShape", root);
    return !isDecal && !onGround && sizeY > 1.2;
  }
  return !receiveOnly && (topName.startsWith("Prop_") || topName.startsWith("Env_") || topName.startsWith("Track_"));
}

const COLLIDER_DEBUG_COLOURS: Record<string, number> = {
  Track_Surface_Road: 0x3b82f6,
  Track_Surface_Kerb: 0xef4444,
  Track_Surface_Runoff: 0xfacc15,
  Track_Surface_Gravel: 0xf97316,
  Track_Surface_Grass: 0x22c55e,
  Track_Collider_Wall_Left: 0xd946ef,
  Track_Collider_Wall_Right: 0xd946ef,
};
const colliderDebugMaterials = new Map<string, THREE.MeshBasicMaterial>();

/** Translucent flat colour for a physics node in the `?colliders=1` view; null = keep it hidden */
function colliderDebugMaterial(name: string): THREE.MeshBasicMaterial | null {
  const colour = COLLIDER_DEBUG_COLOURS[name];
  if (colour === undefined) return null;
  let mat = colliderDebugMaterials.get(name);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({
      color: colour,
      transparent: true,
      opacity: name.startsWith("Track_Collider_Wall") ? 0.55 : 0.4,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    colliderDebugMaterials.set(name, mat);
  }
  return mat;
}

/** Bumped by every loadTrackGlb call; only the latest call's result is used */
let trackLoadGen = 0;
class SupersededLoad extends Error {}

/** Yields one macrotask between heavy CPU post-parse stages so the showroom stays smooth while a circuit loads */
const yieldCpuSlice = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Max main-thread time (ms) spent in one chunk of the post-parse circuit mesh setup before yielding */
const TRACK_SETUP_SLICE_MS = 8;

/**
 * True when every `Track_Model` node under `root` already carries `userData[flag] === true` (pre-baked at build time,
 * e.g. `roadFitted` / `seamsFilled`). Checks every `Track_Model` so a venue split with one unbaked half still runs.
 */
export function isTrackModelsBaked(root: THREE.Object3D, flag: "roadFitted" | "seamsFilled"): boolean {
  let found = false;
  let allBaked = true;
  root.traverse((o) => {
    if (o.name !== "Track_Model") return;
    found = true;
    if (o.userData?.[flag] !== true) allBaked = false;
  });
  return found && allBaked;
}

function loadTrackGlb(
  /** The circuit GLB; none on a synthetic test track, which keeps the procedural stand-in */
  url: string | undefined,
  glbGroup: THREE.Group,
  fallbackGroup: THREE.Group,
  onLoaded: (root: THREE.Object3D) => void,
  sheenMask: RacingLineMask,
  /** Scenery files that replace some of the circuit's own (scenery-instances.ts); loaded alongside */
  sceneryUrls: readonly string[] = [],
  /** The scan's racing-surface materials (track data `mesh.roadMaterials`): drawn with the asphalt shader */
  roadMaterials: readonly string[] = [],
  /** World boxes of the scan to leave out (track data `mesh.cutBoxes`) */
  cutBoxes: readonly SceneryCutBox[] = [],
  /** Scan materials whose meshes are left out (track data `mesh.cutMaterials`) */
  cutMaterials: readonly string[] = [],
  /** The layout's split model (venue-models.ts): loaded in place of `url`, which stays the fallback */
  split?: VenueModelFiles,
  /** The lap's edges are the ones whose seams get filled (seam-fill.ts) */
  lap?: SeamFillOptions["lap"],
  /** Mesh/node names excluded from casting shadows (track data `noShadowMeshes`) */
  noShadowMeshes: readonly string[] = [],
  /** Material names excluded from casting shadows (track data `noShadowMaterials`) */
  noShadowMaterials: readonly string[] = [],
  /** Returns true once the owning `BuiltCircuitScene` has been disposed */
  isDisposed: () => boolean = () => false,
  /**
   * Early bytes (deferModel with earlyModelBytes): the files come in from this call on at low priority, and everything
   * else (the track's task, parsing, a venue's pair, the scenery) waits for this to settle, as the deferred load waited
   * to start
   */
  parseGate?: Promise<void>
): void {
  const cutMaterialNames = new Set(cutMaterials);
  const roadMaterialNames = new Set(roadMaterials);
  const noShadowMeshNames = new Set(noShadowMeshes);
  const noShadowMaterialNames = new Set(noShadowMaterials);
  if (!url || typeof window === "undefined" || typeof fetch === "undefined") {
    // A circuit with no 3D model uses the procedural stand-in permanently: mark its track task ready at once
    if (!url && typeof window !== "undefined") assetProgress.done("track");
    return;
  }
  // A newer circuit load (the simulator remounted on another track) supersedes this one: its late result must not
  // mark the new track's progress done or register its scenery instances
  const gen = ++trackLoadGen;
  const current = () => gen === trackLoadGen && !isDisposed();
  resetSceneryInstances();
  const loadScenery = () => Promise.all(sceneryUrls.map(loadSceneryInstances));
  // The gate also opens when the circuit is disposed before it would have (so the KTX2 loader is let go): each wait on
  // it starts nothing for a load that is no longer current
  const sceneryLoad = parseGate ? parseGate.then(() => (current() ? loadScenery() : [])) : loadScenery();

  // `?colliders=1`: draw the physics surfaces (by type) and barriers over the scan, to check them against it
  const showColliders = new URLSearchParams(window.location.search).get("colliders") === "1";
  /** Each source material's decal clones, by polygon offset and decal flag: meshes that share a material share them */
  const decalClones = new WeakMap<THREE.Material, Map<string, THREE.Material>>();
  type ProgressNote = { loaded: number; total: number; lengthComputable?: boolean };
  // Early bytes: the track's task begins once the gate opens (so the watchdog's stall clock starts with it), and shows
  // at once what came in before
  let taskBegun = !parseGate;
  let earlyNote: ProgressNote | null = null;
  if (parseGate) {
    void parseGate.then(() => {
      if (!current()) return;
      taskBegun = true;
      assetProgress.begin("track");
      if (earlyNote) assetProgress.progress("track", earlyNote);
    });
  } else assetProgress.begin("track");
  // A superseded download keeps running: its bytes must not move the newer load's progress bar
  const onProgress = (event: ProgressNote) => {
    if (!current()) return;
    if (taskBegun) assetProgress.progress("track", event);
    else earlyNote = { loaded: event.loaded, total: event.total, lengthComputable: event.lengthComputable };
  };
  // Circuit scans are meshopt-compressed (scripts/tracks/compress-track-glb.mjs)
  const ownUrl = url;
  const loadGlb = (file: string) => {
    if (!parseGate) {
      return createGltfLoader()
        .loadAsync(withBasePath(file), onProgress)
        .then((gltf) => gltf.scene);
    }
    // Early: the file now at low priority; parsed (main-thread work) once the gate opens. The loader is made then too,
    // so it takes the KTX2 loader as a load made at that point would
    const full = withBasePath(file);
    const bytes = new THREE.FileLoader().setResponseType("arraybuffer").setPriority("low").loadAsync(full, onProgress);
    return Promise.all([bytes, parseGate])
      .then(([data]) => {
        if (!current()) throw new SupersededLoad();
        return createGltfLoader().parseAsync(data as ArrayBuffer, THREE.LoaderUtils.extractUrlBase(full));
      })
      .then((gltf) => gltf.scene);
  };
  // A model rebuilt since the track data went up (model-builds.ts); the track data's own if it can't load
  const rebuiltUrl = modelBuildUrl(url);
  const loadOwnGlb = () =>
    rebuiltUrl
      ? loadGlb(rebuiltUrl).catch((err) => {
          if (!current()) throw new SupersededLoad();
          console.warn("Model %s not available, loading %s:", rebuiltUrl, ownUrl, err);
          return loadGlb(ownUrl);
        })
      : loadGlb(ownUrl);
  // GPU-compressed textures (ktx2-models.ts, a venue's ktx2Build; render/ktx2.ts decides who gets them)
  const ktx2Url = ktx2ModelUrl(url);
  const ktx2 = ktx2Url || split?.ktx2 ? acquireKtx2Loader() : null;
  // A desktop on High or Ultra tries the circuit's 4K set first, if it has one
  const hiresUrl = ktx2 && ktx2HiresWanted() ? ktx2HiresModelUrl(url) : undefined;
  // A load with KTX2 textures also fails when the transcoder can't start (else it would wait for them forever)
  const transcoded = <T>(load: Promise<T>) => (ktx2 ? Promise.all([load, ktx2Ready()]).then(([result]) => result) : load);
  // A layout of a venue with a shared model loads that pair (the same scene); its own GLB if the pair can't load
  const loadPair = (files: VenuePair, label: string, fallback: () => Promise<THREE.Group>) => {
    // A venue's pair loads and parses in one: early, it waits for the gate whole, as the deferred load did
    const loadBoth = () => loadVenueLayout(withBasePath(files.layoutUrl), withBasePath(files.sharedUrl), onProgress);
    const pair = parseGate
      ? parseGate.then(() => {
          if (!current()) throw new SupersededLoad();
          return loadBoth();
        })
      : loadBoth();
    return (files === split?.ktx2 ? transcoded(pair) : pair).catch((err) => {
      if (!current()) throw new SupersededLoad();
      console.warn("%s not available, falling back:", label, err);
      return fallback();
    });
  };
  const loadWebpPairOrOwn = () => (split ? loadPair(split, `Venue model ${split.venue} ${split.build}`, loadOwnGlb) : loadOwnGlb());
  const loadSplitOrOwn = () =>
    split?.ktx2 && ktx2 ? loadPair(split.ktx2, `Venue model ${split.venue} ${split.ktx2.build} (KTX2)`, loadWebpPairOrOwn) : loadWebpPairOrOwn();
  const loadKtx2OrRest = () =>
    ktx2Url && ktx2
      ? transcoded(loadGlb(ktx2Url)).catch((err) => {
          if (!current()) throw new SupersededLoad();
          console.warn("KTX2 model %s not available, loading %s:", ktx2Url, url, err);
          return loadSplitOrOwn();
        })
      : loadSplitOrOwn();
  const chosen = hiresUrl
    ? transcoded(loadGlb(hiresUrl)).catch((err) => {
        if (!current()) throw new SupersededLoad();
        console.warn("4K KTX2 model %s not available, loading the standard set:", hiresUrl, err);
        return loadKtx2OrRest();
      })
    : loadKtx2OrRest();
  // The transcoder's workers are freed once the circuit's textures are in
  const loaded = ktx2 ? chosen.finally(releaseKtx2Loader) : chosen;
  loaded
    .then(async (root) => {
      if (!current()) {
        disposeTree(root);
        throw new SupersededLoad();
      }
      root.name = "CircuitTrack";
      // `?perf=1`: the circuit's own steps once parsed, in the load report (render/load-profiler.ts)
      noteLoadStep("circuit parsed: colliders");
      const box = new THREE.Box3();
      const size = new THREE.Vector3();
      root.updateMatrixWorld(true);
      const colliders = trackColliders(root);
      await yieldCpuSlice();
      if (!current()) {
        disposeTree(root);
        throw new SupersededLoad();
      }
      if (colliders.conformSurfaces && colliders.ground) {
        if (!isTrackModelsBaked(root, "roadFitted")) {
          noteLoadStep("circuit: road fitted to the ground (not baked)");
          fitVisualRoad(root, colliders.ground, roadMaterials);
          await yieldCpuSlice();
          if (!current()) {
            disposeTree(root);
            throw new SupersededLoad();
          }
        }
        // The mod's gaps between the asphalt and the terrain beside it, fitted with their heights kept, open onto the
        // sky's ground: filled with the terrain's own surface (seam-fill.ts)
        if (!isTrackModelsBaked(root, "seamsFilled")) {
          noteLoadStep("circuit: road seams filled (not baked)");
          fillRoadSeams(root, roadMaterials, { lap });
          await yieldCpuSlice();
          if (!current()) {
            disposeTree(root);
            throw new SupersededLoad();
          }
        }
      }
      noteLoadStep("circuit: meshes set up");
      const nodes: THREE.Object3D[] = [];
      root.traverse((obj) => nodes.push(obj));
      let sliceStart = performance.now();
      for (let idx = 0; idx < nodes.length; idx++) {
        if (idx > 0 && performance.now() - sliceStart >= TRACK_SETUP_SLICE_MS) {
          await yieldCpuSlice();
          if (!current()) {
            disposeTree(root);
            throw new SupersededLoad();
          }
          sliceStart = performance.now();
        }
        const obj = nodes[idx];
        // Exported node extras land on the node; the mesh child inherits nothing, so walk up.
        let node: THREE.Object3D | null = obj;
        let topName = obj.name;
        let isCollider = false;
        let isDecal = false;
        while (node && node !== root) {
          if (node.userData?.collider || node.userData?.hidden) isCollider = true;
          if (node.userData?.decal) isDecal = true;
          topName = node.name;
          node = node.parent;
        }
        if (isCollider) {
          const debug = showColliders && obj instanceof THREE.Mesh ? colliderDebugMaterial(topName) : null;
          if (debug) {
            (obj as THREE.Mesh).material = debug;
            obj.renderOrder = 2;
          } else {
            obj.visible = false;
          }
          continue;
        }
        if (!(obj instanceof THREE.Mesh)) continue;
        if (topName === "Track_Model" && isCutMaterialMesh(obj, cutMaterialNames)) {
          obj.visible = false;
          continue;
        }
        if (topName === "Track_Model" && cutBoxes.length && !inheritedTag(obj, "sceneryCut", root)) cutSceneryBoxes(obj, cutBoxes);
        // The scans show their own kerbs: the generated red / white overlay older builds drew over them stays hidden
        // (its physics twin, Track_Surface_Kerb, is a collider and unaffected)
        if (topName === "Track_Kerbs_Visual") {
          obj.visible = false;
          continue;
        }

        const receiveOnly = SHADOW_RECEIVE_ONLY.has(topName) || isDecal;
        obj.receiveShadow = true;
        const castExtra = castShadowExtra(obj, root);
        let sizeY = 0;
        if (castExtra === undefined && topName === "Track_Model") {
          // Converted scans have no naming contract: only tall things (stands, buildings, trees) cast. What lies on
          // the ground never does, as a mod draws it: what the fit laid flat on the ground (`onGround`,
          // fit-visual-road.ts: the asphalt, its lines and markings) and modelled kerbs. Merged across a circuit's
          // climbs, they passed for tall, and their edges, a centimetre or two over the ground beside them, drew jagged
          // shadow-map teeth along the lines at a low sun. Per-circuit exclusions also drop heavy low-relief
          // barriers, tyre walls, marshals, workers, fence posts, and terrain meshes (`noShadowMaterials`).
          obj.geometry.computeBoundingBox();
          box.copy(obj.geometry.boundingBox!).applyMatrix4(obj.matrixWorld).getSize(size);
          sizeY = size.y;
        }
        obj.castShadow = shouldMeshCastShadow({
          obj,
          root,
          topName,
          isDecal,
          receiveOnly,
          sizeY,
          castExtra,
          noShadowMeshes: noShadowMeshNames,
          noShadowMaterials: noShadowMaterialNames,
        });

        if (topName === "Track_Model") {
          for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) cleanScanMaterial(m);
        }
        obj.material = Array.isArray(obj.material) ? obj.material.map(withRoughDiffuse) : withRoughDiffuse(obj.material);
        const offset = DECAL_NODES[topName] ?? (isDecal ? -2 : undefined);
        if (offset !== undefined) {
          const cloneForDecal = (m: THREE.Material): THREE.Material => {
            const key = `${offset}:${isDecal ? 1 : 0}`;
            let clones = decalClones.get(m);
            if (!clones) decalClones.set(m, (clones = new Map()));
            let c = clones.get(key);
            if (!c) clones.set(key, (c = m.clone()));
            return c;
          };
          obj.material = Array.isArray(obj.material) ? obj.material.map(cloneForDecal) : cloneForDecal(obj.material);
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        // Flat, untextured scenery (trees, roofs, spire, lake, paint): shader detail, and the trees'
        // normals, tint and occlusion baked into their geometry (scenery-detail.ts)
        let treeShading = false;
        let baseY = 0;
        if (mats.some((m) => sceneryKind(m) !== null)) {
          if (mats.some((m) => m.name === "Tree_Trunk" || m.name === "Tree_Canopy")) {
            treeShading = prepareTreeGeometry(obj.geometry, mats.some((m) => m.name === "Tree_Trunk") ? "trunk" : "canopy");
          }
          obj.geometry.computeBoundingBox();
          baseY = box.copy(obj.geometry.boundingBox!).applyMatrix4(obj.matrixWorld).min.y;
        }
        for (const mat of mats) {
          singlePassTransparency(mat);
          // Alpha-tested cut-outs (leaf cards, fences): alpha-to-coverage on the MSAA tiers; fences, nets and wire keep
          // their coverage at a distance on the others too
          registerCutout(mat, SPARSE_CUTOUT.test(mat.name ?? "") || THIN_NODE.test(obj.name ?? ""));
          applySceneryDetail(mat, { baseY, treeShading });
          if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
          if (!isDecal && !mat.transparent && (topName === "Track_Asphalt_Road" || (topName === "Track_Model" && roadMaterialNames.has(mat.name)))) {
            applyAsphaltSheen(mat, sheenMask);
          } else if (sceneryKind(mat) === null) {
            // Kerbs, run-off, pit lane, walls, grass: wet with the road (the flat scenery has its own wet look)
            applyTracksideWetness(mat, topName === "Track_Model");
          }
          // Scanned close-up detail (kerbs, gravel, grass, concrete; the flat scenery's paint as worn kerb paint), after
          // the material's other patches
          const surface = sceneryKind(mat) === "PAINT" ? "kerb" : surfaceKindForName(mat.name ?? "");
          if (surface && !isDecal && mat.customProgramCacheKey().indexOf("asphalt-sheen") < 0) applySurfaceDetail(mat, surface);
          for (const tex of [mat.map, mat.roughnessMap, mat.metalnessMap, mat.normalMap]) {
            if (tex) tieredAnisotropy(tex, 8);
          }
          if (offset !== undefined) {
            mat.polygonOffset = true;
            mat.polygonOffsetFactor = offset;
            mat.polygonOffsetUnits = offset;
            if (isDecal) mat.depthWrite = false;
          } else if (typeof mat.userData?.depthOffset === "number") {
            // A converted circuit's paint that lies a millimetre or two over the ground under it (glTF material extras
            // `depthOffset`, as DECAL_NODES gives by node name): its kerbs and lines, which fought the run-off and
            // asphalt beneath for depth and came out in jagged, cut-off pieces at a distance
            mat.polygonOffset = true;
            mat.polygonOffsetFactor = mat.userData.depthOffset;
            mat.polygonOffsetUnits = mat.userData.depthOffset;
          }
        }
        if (offset !== undefined) obj.renderOrder = 1;
        // Cables built as geometry: kept about a pixel wide, faded to their coverage (wire-aa.ts)
        if (!isDecal) applyWireAa(obj);
        // The harbour, ponds and pools: Ultra draws them as moving water (circuit-water.ts; WebGPU only)
        if (!isDecal && !Array.isArray(obj.material) && isCircuitWater(obj.material.name)) registerCircuitWater(obj);
      }
      return sceneryLoad.then((files) => {
        if (!current()) {
          disposeTree(root);
          throw new SupersededLoad();
        }
        // Before onLoaded, so the camera occlusion pass and the shader warm-up see them
        for (const scenery of files) if (scenery) attachSceneryInstances(root, scenery);
        return root;
      });
    })
    .then((root) => {
      if (!current()) {
        disposeTree(root);
        return;
      }
      glbGroup.add(root);
      onLoaded(root);
      // The circuit never moves: its transforms are fixed from here (static-scene.ts)
      freezeStaticTransforms(glbGroup);

      // Hide the procedural stand-in geometry once the authored circuit is live
      fallbackGroup.visible = false;
      // The sun's cached static shadows: the circuit's own model replaces its stand-in
      bumpStaticShadows();
      assetProgress.done("track");
    })
    .catch((err) => {
      if (err instanceof SupersededLoad || !current()) return;
      console.warn("Using fallback procedural track geometry:", err);
      // Early bytes that failed before the gate: the track's task fails once it would have begun
      if (parseGate) void parseGate.then(() => current() && assetProgress.fail("track"));
      else assetProgress.fail("track");
    });
}

/**
 * Whether a deferred circuit's bytes may come in ahead of the rest of its load (from the moment the car's own bytes are
 * in, at low priority, so they never share the car's bandwidth; drive-session.ts), with only their parsing deferred:
 * where the browser takes a fetch's priority hint, and not on a phone-class device or an Xbox, whose memory would then
 * hold the circuit's file beside the car's as that is parsed. Elsewhere the whole load waits for the car, as before.
 */
function earlyModelBytes(): boolean {
  if (typeof window === "undefined" || typeof Request === "undefined") return false;
  if (mobileClassGpu() || isXboxBrowser()) return false;
  // `?earlycircuit=0`: the whole load waits, to compare the two orders (docs/PERFORMANCE.md, URL parameters)
  if (new URLSearchParams(window.location.search).get("earlycircuit") === "0") return false;
  // A browser that knows the hint reads it from the request's options
  let read = false;
  try {
    new Request("data:,", {
      get priority() {
        read = true;
        return "low";
      },
    } as RequestInit);
  } catch {
    return false;
  }
  return read;
}

function createAsphaltTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#282c37";
    ctx.fillRect(0, 0, 1024, 1024);

    for (let i = 0; i < 36000; i++) {
      const x = Math.random() * 1024;
      const y = Math.random() * 1024;
      const v = 32 + Math.floor(Math.random() * 28);
      ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
      ctx.fillRect(x, y, 2, 2);
    }

    const grad = ctx.createLinearGradient(180, 0, 844, 0);
    grad.addColorStop(0, "rgba(12,14,18,0)");
    grad.addColorStop(0.35, "rgba(12,14,18,0.28)");
    grad.addColorStop(0.5, "rgba(12,14,18,0.42)");
    grad.addColorStop(0.65, "rgba(12,14,18,0.28)");
    grad.addColorStop(1, "rgba(12,14,18,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(180, 0, 664, 1024);

    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(16, 0, 18, 1024);
    ctx.fillRect(990, 0, 18, 1024);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tieredAnisotropy(tex, 16);
  return tex;
}

function createRunoffPatternTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#7a0b3b";
    ctx.fillRect(0, 0, 256, 512);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 10, 512);
    ctx.fillStyle = "#16a34a";
    ctx.fillRect(10, 0, 34, 512);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(44, 0, 6, 512);
    ctx.fillStyle = "#5c082c";
    ctx.fillRect(210, 0, 46, 512);

    const b1 = 256;
    ctx.fillStyle = "#00a3e0";
    ctx.fillRect(b1, 0, 256, 512);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(b1, 0, 10, 512);
    ctx.fillStyle = "#16a34a";
    ctx.fillRect(b1 + 10, 0, 24, 512);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(b1 + 34, 0, 6, 512);

    for (let y = 0; y < 512; y += 2) {
      const phase = (y / 512) * Math.PI * 2;
      const w1 = b1 + 108 + Math.sin(phase) * 22;
      const w2 = b1 + 156 + Math.sin(phase + 0.9) * 24;
      const w3 = b1 + 202 + Math.cos(phase * 2) * 18;

      ctx.fillStyle = "#00a3e0";
      ctx.fillRect(b1 + 40, y, w1 - (b1 + 40), 2);
      ctx.fillStyle = "#fad201";
      ctx.fillRect(w1, y, w2 - w1, 2);
      ctx.fillStyle = "#16a34a";
      ctx.fillRect(w2, y, w3 - w2, 2);
      ctx.fillStyle = "#1e3a8a";
      ctx.fillRect(w3, y, b1 + 256 - w3, 2);
    }

    const b2 = 512;
    ctx.fillStyle = "#d6bc94";
    ctx.fillRect(b2, 0, 256, 512);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(b2, 0, 10, 512);
    ctx.fillStyle = "#16a34a";
    ctx.fillRect(b2 + 10, 0, 22, 512);

    for (let y = 0; y < 512; y += 2) {
      const phase = (y / 512) * Math.PI * 2;
      const w1 = b2 + 78 + Math.sin(phase) * 16;
      const w2 = b2 + 114 + Math.sin(phase + 0.8) * 16;
      const w3 = b2 + 148 + Math.cos(phase * 2) * 14;

      ctx.fillStyle = "#00a3e0";
      ctx.fillRect(b2 + 32, y, w1 - (b2 + 32), 2);
      ctx.fillStyle = "#fad201";
      ctx.fillRect(w1, y, w2 - w1, 2);
      ctx.fillStyle = "#16a34a";
      ctx.fillRect(w2, y, w3 - w2, 2);
      ctx.fillStyle = "#d6bc94";
      ctx.fillRect(w3, y, b2 + 256 - w3, 2);
    }

    const b3 = 768;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(b3, 0, 12, 512);
    ctx.fillStyle = "#00a3e0";
    ctx.fillRect(b3 + 12, 0, 96, 512);
    ctx.fillStyle = "#fad201";
    ctx.fillRect(b3 + 108, 0, 68, 512);
    ctx.fillStyle = "#16a34a";
    ctx.fillRect(b3 + 176, 0, 80, 512);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tieredAnisotropy(tex, 16);
  return tex;
}

function createProceduralRunoffTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // Band 0 (u in [0, 0.5], left side with u swapped so texture is unmirrored): inner verge at x=512, outer border at x=0
    // Band 1 (u in [0.5, 1], right side): inner verge at x=512, outer border at x=1024
    for (let band = 0; band < 2; band++) {
      const bx = band * 512;
      ctx.fillStyle = "#353b45";
      ctx.fillRect(bx, 0, 512, 1024);

      // Subtle tarmac aggregate noise
      for (let i = 0; i < 6000; i++) {
        const x = bx + ((i * 7919) % 512);
        const y = (i * 104729) % 1024;
        const v = 46 + ((i * 31) % 24);
        ctx.fillStyle = `rgb(${v},${v + 4},${v + 9})`;
        ctx.fillRect(x, y, 2, 2);
      }

      if (band === 0) {
        // Left side (u=0.496 inner -> u=0.004 outer)
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(bx + 498, 0, 14, 1024);
        ctx.fillStyle = "#262b33";
        ctx.fillRect(bx + 460, 0, 38, 1024);
        ctx.fillStyle = "#ccff00";
        ctx.fillRect(bx + 450, 0, 10, 1024);
        ctx.fillStyle = "#181c24";
        ctx.fillRect(bx, 0, 62, 1024);
        ctx.fillStyle = "#ff2a3c";
        ctx.fillRect(bx + 52, 0, 10, 1024);
      } else {
        // Right side (u=0.504 inner -> u=0.996 outer)
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(bx, 0, 14, 1024);
        ctx.fillStyle = "#262b33";
        ctx.fillRect(bx + 14, 0, 38, 1024);
        ctx.fillStyle = "#ccff00";
        ctx.fillRect(bx + 52, 0, 10, 1024);
        ctx.fillStyle = "#181c24";
        ctx.fillRect(bx + 450, 0, 62, 1024);
        ctx.fillStyle = "#ff2a3c";
        ctx.fillRect(bx + 450, 0, 10, 1024);
      }

      // Baked "LIBRECORSA.ORG" lettering painted directly into the runoff surface (unmirrored on both sides)
      ctx.save();
      ctx.translate(bx + 256, 512);
      ctx.rotate(band === 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
      ctx.font = "900 84px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "rgba(248, 250, 252, 0.82)";
      ctx.fillText("LIBRECORSA.ORG", 0, -28);
      ctx.fillStyle = "rgba(204, 255, 0, 0.9)";
      ctx.fillRect(-390, 24, 780, 10);
      ctx.font = "700 32px system-ui, -apple-system, sans-serif";
      ctx.fillStyle = "rgba(204, 255, 0, 0.85)";
      ctx.fillText("FREE BROWSER RACING SIM  •  LIBRECORSA.ORG", 0, 62);
      ctx.restore();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 16;
  return tex;
}

function createProceduralBoardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 2048;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // Two contrasting panels tiled seamlessly along every perimeter barrier, ad-board and gantry
    // Panel 1 (0..1024): charcoal + electric lime LIBRECORSA.ORG
    ctx.fillStyle = "#11151d";
    ctx.fillRect(0, 0, 1024, 256);
    ctx.fillStyle = "#ccff00";
    ctx.fillRect(0, 0, 1024, 18);
    ctx.fillRect(0, 238, 1024, 18);
    ctx.fillStyle = "#ff2a3c";
    ctx.beginPath();
    ctx.moveTo(0, 18);
    ctx.lineTo(54, 18);
    ctx.lineTo(26, 238);
    ctx.lineTo(0, 238);
    ctx.closePath();
    ctx.fill();
    const drawWordmark = (panelX: number, mainColor: string, orgColor: string) => {
      ctx.font = "900 96px system-ui, -apple-system, sans-serif";
      ctx.textBaseline = "middle";
      const wMain = ctx.measureText("LIBRECORSA").width;
      const wOrg = ctx.measureText(".ORG").width;
      const startX = panelX + 540 - (wMain + wOrg) * 0.5;
      ctx.textAlign = "left";
      ctx.fillStyle = mainColor;
      ctx.fillText("LIBRECORSA", startX, 132);
      ctx.fillStyle = orgColor;
      ctx.fillText(".ORG", startX + wMain, 132);
    };
    drawWordmark(0, "#f8fafc", "#ccff00");

    // Panel 2 (1024..2048): crisp white + dark LIBRECORSA.ORG with red accent
    ctx.fillStyle = "#f4f7fb";
    ctx.fillRect(1024, 0, 1024, 256);
    ctx.fillStyle = "#11151d";
    ctx.fillRect(1024, 0, 1024, 18);
    ctx.fillRect(1024, 238, 1024, 18);
    ctx.fillStyle = "#ccff00";
    ctx.beginPath();
    ctx.moveTo(1024, 18);
    ctx.lineTo(1078, 18);
    ctx.lineTo(1050, 238);
    ctx.lineTo(1024, 238);
    ctx.closePath();
    ctx.fill();
    drawWordmark(1024, "#11151d", "#dc2626");
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 16;
  return tex;
}

function createProceduralGroundTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#3a5232";
    ctx.fillRect(0, 0, 1024, 1024);
    // Mowed turf stripes
    ctx.fillStyle = "rgba(255, 255, 255, 0.035)";
    for (let x = 0; x < 1024; x += 64) ctx.fillRect(x, 0, 32, 1024);
    // Fine turf grain
    for (let i = 0; i < 16000; i++) {
      const x = (i * 7919) % 1024;
      const y = (i * 104729) % 1024;
      const d = (i * 17) % 18;
      ctx.fillStyle = `rgb(${50 + d},${74 + d},${42 + d})`;
      ctx.fillRect(x, y, 2, 2);
    }
    // Baked proving-ground lawn stencil visible from aerial/helicopter views
    ctx.font = "900 88px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(236, 245, 228, 0.22)";
    ctx.fillText("LIBRECORSA.ORG", 512, 340);
    ctx.fillText("LIBRECORSA.ORG", 512, 720);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(14, 14);
  tex.anisotropy = 8;
  return tex;
}

function getRunoffAtlasUVRange(style: RunoffStyle): [number, number] {
  switch (style) {
    case "qatar_maroon":
    case "main_straight":
      return [0.008, 0.242];
    case "visit_rwanda_blue":
    case "rwandair_blue_yellow":
      return [0.258, 0.492];
    case "hills_yellow_green":
    case "bugesera_cyan":
    default:
      return [0.508, 0.742];
  }
}

function pushQuadUpward(
  indices: number[],
  baseVert: number,
  side: number
): void {
  if (side > 0) {
    indices.push(
      baseVert,
      baseVert + 1,
      baseVert + 2,
      baseVert + 1,
      baseVert + 3,
      baseVert + 2
    );
  } else {
    indices.push(
      baseVert,
      baseVert + 2,
      baseVert + 1,
      baseVert + 1,
      baseVert + 2,
      baseVert + 3
    );
  }
}

/** Builds the scene of the active circuit: a procedural stand-in at once, the circuit's own model once it loads */
export function buildCircuitScene(
  track: BuiltTrackData,
  options?: { /** Wait for `startModelLoad()` before fetching the circuit GLB so the car GLB gets bandwidth first */ deferModel?: boolean }
): BuiltCircuitScene {
  // The last circuit's water meshes (Ultra's moving water) go with it
  resetCircuitWater();
  const sceneGroup = new THREE.Group();
  // Never moves: its children update their own transforms, but it no longer forces all of theirs every frame
  sceneGroup.matrixAutoUpdate = false;
  const glbGroup = new THREE.Group();
  glbGroup.name = "CircuitGlbGroup";
  sceneGroup.add(glbGroup);

  const fallbackGroup = new THREE.Group();
  fallbackGroup.name = "FallbackProceduralGroup";
  sceneGroup.add(fallbackGroup);


  const samples = track.samples;
  const n = samples.length;
  const proceduralOnly = !track.meshUrl;
  const asphaltVRepeat = Math.max(30, Math.round(track.totalLengthM / 30));

  // ============================================================================
  // 1. FALLBACK ASPHALT TRACK RIBBON MESH (Active before the circuit GLB finishes loading)
  // ============================================================================
  const trackGeom = new THREE.BufferGeometry();
  const trackPositions: number[] = [];
  const trackNormals: number[] = [];
  const trackUVs: number[] = [];
  const trackIndices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const sample = samples[i % n];
    const halfW = sample.width * 0.5;
    const leftPt = sample.position
      .clone()
      .addScaledVector(sample.binormal, -halfW);
    const rightPt = sample.position
      .clone()
      .addScaledVector(sample.binormal, halfW);

    trackPositions.push(leftPt.x, leftPt.y, leftPt.z);
    trackPositions.push(rightPt.x, rightPt.y, rightPt.z);

    trackNormals.push(sample.normal.x, sample.normal.y, sample.normal.z);
    trackNormals.push(sample.normal.x, sample.normal.y, sample.normal.z);

    const vCoord = (i / n) * asphaltVRepeat;
    trackUVs.push(0, vCoord);
    trackUVs.push(1, vCoord);

    if (i < n) {
      const base = i * 2;
      trackIndices.push(base, base + 1, base + 2);
      trackIndices.push(base + 1, base + 3, base + 2);
    }
  }

  trackGeom.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(trackPositions, 3)
  );
  trackGeom.setAttribute(
    "normal",
    new THREE.Float32BufferAttribute(trackNormals, 3)
  );
  trackGeom.setAttribute("uv", new THREE.Float32BufferAttribute(trackUVs, 2));
  trackGeom.setIndex(trackIndices);

  const asphaltMat = new THREE.MeshStandardMaterial({
    map: createAsphaltTexture(),
    roughness: 0.68,
    metalness: 0.08,
    side: THREE.DoubleSide,
  });
  // Rubbered-in racing line, shared by the fallback ribbon and the authored Track_Asphalt_Road
  const sheenMask = createRacingLineMask(track);
  applyAsphaltSheen(asphaltMat, sheenMask);

  const trackMesh = new THREE.Mesh(trackGeom, asphaltMat);
  trackMesh.receiveShadow = true;
  fallbackGroup.add(trackMesh);

  // Chequered start/finish line painted across s = 0 on the stand-in road
  if (n > 0) {
    const sf = samples[0];
    const sfCols = 14;
    const sfRows = 2;
    const sfLenM = 2.4;
    const sfWidth = sf.width - 0.5;
    const sfPositions: number[] = [];
    const sfNormals: number[] = [];
    const sfColors: number[] = [];
    const sfIndices: number[] = [];
    let sfVert = 0;
    for (let r = 0; r < sfRows; r++) {
      const l0 = -sfLenM * 0.5 + (r / sfRows) * sfLenM;
      const l1 = -sfLenM * 0.5 + ((r + 1) / sfRows) * sfLenM;
      for (let c = 0; c < sfCols; c++) {
        const w0 = -sfWidth * 0.5 + (c / sfCols) * sfWidth;
        const w1 = -sfWidth * 0.5 + ((c + 1) / sfCols) * sfWidth;
        const shade = (r + c) % 2 === 0 ? 0.96 : 0.08;
        const pt = (along: number, across: number) =>
          sf.position
            .clone()
            .addScaledVector(sf.tangent, along)
            .addScaledVector(sf.binormal, across)
            .addScaledVector(sf.normal, 0.016);
        const a = pt(l0, w0);
        const b = pt(l0, w1);
        const d = pt(l1, w0);
        const e = pt(l1, w1);
        sfPositions.push(a.x, a.y, a.z, b.x, b.y, b.z, d.x, d.y, d.z, e.x, e.y, e.z);
        for (let k = 0; k < 4; k++) {
          sfNormals.push(sf.normal.x, sf.normal.y, sf.normal.z);
          sfColors.push(shade, shade, shade);
        }
        sfIndices.push(sfVert, sfVert + 1, sfVert + 2, sfVert + 1, sfVert + 3, sfVert + 2);
        sfVert += 4;
      }
    }
    const sfGeom = new THREE.BufferGeometry();
    sfGeom.setAttribute("position", new THREE.Float32BufferAttribute(sfPositions, 3));
    sfGeom.setAttribute("normal", new THREE.Float32BufferAttribute(sfNormals, 3));
    sfGeom.setAttribute("color", new THREE.Float32BufferAttribute(sfColors, 3));
    sfGeom.setIndex(sfIndices);
    const sfMesh = new THREE.Mesh(
      sfGeom,
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.55,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    );
    sfMesh.receiveShadow = true;
    fallbackGroup.add(sfMesh);
  }

  // ============================================================================
  // 2. FALLBACK RUNOFF APRONS & KERBS
  // ============================================================================
  const runoffGeom = new THREE.BufferGeometry();
  const runoffPositions: number[] = [];
  const runoffNormals: number[] = [];
  const runoffUVs: number[] = [];
  const runoffIndices: number[] = [];
  let runoffVertCount = 0;

  const kerbGeom = new THREE.BufferGeometry();
  const kerbPositions: number[] = [];
  const kerbNormals: number[] = [];
  const kerbColors: number[] = [];
  const kerbIndices: number[] = [];
  let kerbVertCount = 0;

  const runoffWidth = 12.5;
  const kerbWidth = 1.45;
  const runoffVRepeat = proceduralOnly ? Math.max(20, Math.round(track.totalLengthM / 36)) : 160;
  const wallOuterAt = (s: TrackSamplePoint, side: number): number => {
    const hw = s.width * 0.5;
    if (!proceduralOnly) return hw + runoffWidth;
    const w = side === -1 ? s.wallLeftM : s.wallRightM;
    return w !== undefined && Number.isFinite(w) && w > hw + 1 ? w : hw + runoffWidth;
  };

  for (let i = 0; i < n; i++) {
    const s0 = samples[i];
    const s1 = samples[(i + 1) % n];

    const v0 = (i / n) * runoffVRepeat;
    const v1 = ((i + 1) / n) * runoffVRepeat;

    for (const side of [-1, 1]) {
      const hw0 = s0.width * 0.5;
      const hw1 = s1.width * 0.5;
      const out0 = wallOuterAt(s0, side);
      const out1 = wallOuterAt(s1, side);

      const [uIn, uOut] = proceduralOnly
        ? side === -1
          ? ([0.496, 0.004] as const)
          : ([0.504, 0.996] as const)
        : getRunoffAtlasUVRange(s0.runoffStyle);

      const p0Inner = s0.position
        .clone()
        .addScaledVector(s0.binormal, side * hw0)
        .addScaledVector(s0.normal, -0.01);
      const p0Outer = s0.position
        .clone()
        .addScaledVector(s0.binormal, side * out0)
        .addScaledVector(s0.normal, -0.04);
      const p1Inner = s1.position
        .clone()
        .addScaledVector(s1.binormal, side * hw1)
        .addScaledVector(s1.normal, -0.01);
      const p1Outer = s1.position
        .clone()
        .addScaledVector(s1.binormal, side * out1)
        .addScaledVector(s1.normal, -0.04);

      runoffPositions.push(
        p0Inner.x,
        p0Inner.y,
        p0Inner.z,
        p0Outer.x,
        p0Outer.y,
        p0Outer.z,
        p1Inner.x,
        p1Inner.y,
        p1Inner.z,
        p1Outer.x,
        p1Outer.y,
        p1Outer.z
      );

      for (let k = 0; k < 4; k++) {
        runoffNormals.push(s0.normal.x, s0.normal.y, s0.normal.z);
      }

      runoffUVs.push(uIn, v0, uOut, v0, uIn, v1, uOut, v1);
      pushQuadUpward(runoffIndices, runoffVertCount, side);
      runoffVertCount += 4;

      const hasKerb = side === -1 ? s0.kerbLeft : s0.kerbRight;
      if (hasKerb) {
        const kCol = proceduralOnly
          ? Math.floor(i / 2) % 2 === 0
            ? new THREE.Color(0xdc2626)
            : new THREE.Color(0xf8fafc)
          : i % 3 === 0
            ? new THREE.Color(0x00a3e0)
            : i % 3 === 1
              ? new THREE.Color(0xfad201)
              : new THREE.Color(0x16a34a);

        const k0In = s0.position
          .clone()
          .addScaledVector(s0.binormal, side * (hw0 - 0.15))
          .addScaledVector(s0.normal, 0.03);
        const k0Out = s0.position
          .clone()
          .addScaledVector(s0.binormal, side * (hw0 + kerbWidth))
          .addScaledVector(s0.normal, 0.05);
        const k1In = s1.position
          .clone()
          .addScaledVector(s1.binormal, side * (hw1 - 0.15))
          .addScaledVector(s1.normal, 0.03);
        const k1Out = s1.position
          .clone()
          .addScaledVector(s1.binormal, side * (hw1 + kerbWidth))
          .addScaledVector(s1.normal, 0.05);

        kerbPositions.push(
          k0In.x,
          k0In.y,
          k0In.z,
          k0Out.x,
          k0Out.y,
          k0Out.z,
          k1In.x,
          k1In.y,
          k1In.z,
          k1Out.x,
          k1Out.y,
          k1Out.z
        );

        for (let k = 0; k < 4; k++) {
          kerbNormals.push(s0.normal.x, s0.normal.y, s0.normal.z);
          kerbColors.push(kCol.r, kCol.g, kCol.b);
        }

        pushQuadUpward(kerbIndices, kerbVertCount, side);
        kerbVertCount += 4;
      }
    }
  }

  runoffGeom.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(runoffPositions, 3)
  );
  runoffGeom.setAttribute(
    "normal",
    new THREE.Float32BufferAttribute(runoffNormals, 3)
  );
  runoffGeom.setAttribute(
    "uv",
    new THREE.Float32BufferAttribute(runoffUVs, 2)
  );
  runoffGeom.setIndex(runoffIndices);

  const runoffMesh = new THREE.Mesh(
    runoffGeom,
    new THREE.MeshStandardMaterial({
      map: proceduralOnly ? createProceduralRunoffTexture() : createRunoffPatternTexture(),
      vertexColors: false,
      roughness: 0.62,
      metalness: 0.04,
    })
  );
  runoffMesh.receiveShadow = true;
  applyTracksideWetness(runoffMesh.material, false, "paint");
  fallbackGroup.add(runoffMesh);

  kerbGeom.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(kerbPositions, 3)
  );
  kerbGeom.setAttribute(
    "normal",
    new THREE.Float32BufferAttribute(kerbNormals, 3)
  );
  kerbGeom.setAttribute(
    "color",
    new THREE.Float32BufferAttribute(kerbColors, 3)
  );
  kerbGeom.setIndex(kerbIndices);

  const kerbMesh = new THREE.Mesh(
    kerbGeom,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.45,
    })
  );
  applyTracksideWetness(kerbMesh.material, false, "paint");
  fallbackGroup.add(kerbMesh);

  // For circuits that have no 3D model, build the proving-ground turf and a single merged mesh of baked
  // librecorsa.org perimeter barriers, trackside hoarding boards and overhead gantries.
  if (proceduralOnly && n > 0) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let minY = Infinity;
    for (const s of samples) {
      if (s.position.x < minX) minX = s.position.x;
      if (s.position.x > maxX) maxX = s.position.x;
      if (s.position.z < minZ) minZ = s.position.z;
      if (s.position.z > maxZ) maxZ = s.position.z;
      if (s.position.y < minY) minY = s.position.y;
    }
    const groundSpan = Math.max(maxX - minX, maxZ - minZ) + 1600;
    const groundGeom = new THREE.PlaneGeometry(groundSpan, groundSpan);
    groundGeom.rotateX(-Math.PI * 0.5);
    const groundMesh = new THREE.Mesh(
      groundGeom,
      new THREE.MeshStandardMaterial({
        map: createProceduralGroundTexture(),
        roughness: 0.95,
        metalness: 0,
      })
    );
    groundMesh.position.set((minX + maxX) * 0.5, minY - 0.14, (minZ + maxZ) * 0.5);
    groundMesh.receiveShadow = true;
    fallbackGroup.add(groundMesh);

    const bPositions: number[] = [];
    const bNormals: number[] = [];
    const bUVs: number[] = [];
    const bIndices: number[] = [];
    let bVert = 0;

    const pushQuad = (
      a: THREE.Vector3,
      b: THREE.Vector3,
      c: THREE.Vector3,
      d: THREE.Vector3,
      norm: THREE.Vector3,
      u0: number,
      u1: number,
      v0: number,
      v1: number
    ) => {
      bPositions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z);
      for (let k = 0; k < 4; k++) bNormals.push(norm.x, norm.y, norm.z);
      bUVs.push(u0, v0, u1, v0, u0, v1, u1, v1);
      bIndices.push(bVert, bVert + 1, bVert + 2, bVert + 1, bVert + 3, bVert + 2);
      bVert += 4;
    };

    // Continuous perimeter barriers + taller integrated ad-boards on straights and outer bends
    const panelCycleM = 28;
    for (let i = 0; i < n; i++) {
      const s0 = samples[i];
      const s1 = samples[(i + 1) % n];
      const dist0 = s0.s;
      const dist1 = i + 1 < n ? s1.s : track.totalLengthM;
      for (const side of [-1, 1]) {
        const out0 = wallOuterAt(s0, side);
        const out1 = wallOuterAt(s1, side);
        const isOutsideCorner = (side === -1 && s0.curvature > 0.004) || (side === 1 && s0.curvature < -0.004);
        const isStraightBoard = Math.abs(s0.curvature) < 0.002 && Math.floor(dist0 / 35) % 2 === 0;
        const h = isOutsideCorner || isStraightBoard ? 2.1 : 1.35;

        const bot0 = s0.position.clone().addScaledVector(s0.binormal, side * out0).addScaledVector(s0.normal, -0.05);
        const bot1 = s1.position.clone().addScaledVector(s1.binormal, side * out1).addScaledVector(s1.normal, -0.05);
        const top0 = bot0.clone().addScaledVector(s0.normal, h);
        const top1 = bot1.clone().addScaledVector(s1.normal, h);
        const inward = s0.binormal.clone().multiplyScalar(-side);

        // Left wall (side = -1): +s reads left-to-right; right wall (side = +1): -s reads left-to-right
        if (side === -1) {
          pushQuad(bot0, bot1, top0, top1, inward, dist0 / panelCycleM, dist1 / panelCycleM, 0, 1);
        } else {
          pushQuad(bot1, bot0, top1, top0, inward, -dist1 / panelCycleM, -dist0 / panelCycleM, 0, 1);
        }
      }
    }

    // Overhead gantries / ad-bridges merged into the same baked board mesh (start gantry + two mid-lap bridges)
    const poleSlot = track.spawnGrid[0];
    const startGantryS =
      poleSlot && Number.isFinite(poleSlot.s) && poleSlot.s > 0 && poleSlot.s < track.totalLengthM * 0.5
        ? (poleSlot.s + 26) % track.totalLengthM
        : 14;
    const bridgeDistances = [startGantryS + 0.85, track.totalLengthM * 0.42, track.totalLengthM * 0.72];
    for (const bs of bridgeDistances) {
      const sp = track.getSampleAtDistance(bs);
      const spanHalf = sp.width * 0.5 + 4.2;
      const yBot = 5.4;
      const yTop = 7.2;
      const depth = 1.2;
      const fwd = sp.tangent.clone().normalize();
      const right = sp.binormal.clone().normalize();
      const up = sp.normal.clone().normalize();
      const basePt = (across: number, along: number, height: number) =>
        sp.position
          .clone()
          .addScaledVector(right, across)
          .addScaledVector(fwd, along)
          .addScaledVector(up, height);

      // Front face (facing oncoming traffic: -fwd) reads left-to-right from -spanHalf to +spanHalf
      pushQuad(
        basePt(-spanHalf, -depth * 0.5, yBot),
        basePt(spanHalf, -depth * 0.5, yBot),
        basePt(-spanHalf, -depth * 0.5, yTop),
        basePt(spanHalf, -depth * 0.5, yTop),
        fwd.clone().negate(),
        0,
        1,
        0,
        1
      );
      // Back face (+fwd) reads left-to-right from +spanHalf to -spanHalf
      pushQuad(
        basePt(spanHalf, depth * 0.5, yBot),
        basePt(-spanHalf, depth * 0.5, yBot),
        basePt(spanHalf, depth * 0.5, yTop),
        basePt(-spanHalf, depth * 0.5, yTop),
        fwd,
        0,
        1,
        0,
        1
      );
      // Support pillars outside the track edges
      const pillarW = 0.7;
      for (const side of [-1, 1]) {
        const px = side * (spanHalf - pillarW * 0.5);
        pushQuad(
          basePt(px - side * pillarW * 0.5, -depth * 0.5, -0.1),
          basePt(px - side * pillarW * 0.5, depth * 0.5, -0.1),
          basePt(px - side * pillarW * 0.5, -depth * 0.5, yTop),
          basePt(px - side * pillarW * 0.5, depth * 0.5, yTop),
          right.clone().multiplyScalar(-side),
          0,
          0.08,
          0,
          1
        );
        pushQuad(
          basePt(px - pillarW * 0.5, -depth * 0.5, -0.1),
          basePt(px + pillarW * 0.5, -depth * 0.5, -0.1),
          basePt(px - pillarW * 0.5, -depth * 0.5, yTop),
          basePt(px + pillarW * 0.5, -depth * 0.5, yTop),
          fwd.clone().negate(),
          0,
          0.08,
          0,
          1
        );
      }
    }

    const boardGeom = new THREE.BufferGeometry();
    boardGeom.setAttribute("position", new THREE.Float32BufferAttribute(bPositions, 3));
    boardGeom.setAttribute("normal", new THREE.Float32BufferAttribute(bNormals, 3));
    boardGeom.setAttribute("uv", new THREE.Float32BufferAttribute(bUVs, 2));
    boardGeom.setIndex(bIndices);
    const boardMesh = new THREE.Mesh(
      boardGeom,
      new THREE.MeshStandardMaterial({
        map: createProceduralBoardTexture(),
        roughness: 0.48,
        metalness: 0.06,
        side: THREE.DoubleSide,
      })
    );
    boardMesh.name = "ProceduralBoards";
    boardMesh.receiveShadow = true;
    fallbackGroup.add(boardMesh);
  }

  // ============================================================================
  // 3. THE RACING LINE AND THE TRACK-EDGE LINES (racing-line-visual.ts, track-edge-visual.ts)
  // ============================================================================
  const racingLine = createRacingLineVisual(track);
  const racingLineMesh = racingLine.mesh;
  sceneGroup.add(racingLineMesh);
  const trackEdges = createTrackEdgeVisual(track);
  sceneGroup.add(trackEdges.mesh);
  const seatRacingLine = (ground: GroundQuery) => {
    racingLine.seat(ground);
    trackEdges.seat(ground);
  };
  const lineFrame = { carS: 0, carSpeedMs: 0, guide: null as BrakingGuide | null };
  const updateDynamicRacingLine = (carS: number, carSpeedMs: number, guide: BrakingGuide | null = null, edges = false) => {
    lineFrame.carS = carS;
    lineFrame.carSpeedMs = carSpeedMs;
    lineFrame.guide = guide;
    racingLine.update(lineFrame);
    trackEdges.update(lineFrame, edges);
  };

  // ============================================================================
  // 4. F1 STARTING LIGHTS
  // ============================================================================
  // F1 start lights: five pods over the first red-lamp row of the light assembly hung in the start gantry
  // (s = 14 m, right of the centreline). Until the circuit GLB is live (and headless) they hang at the same
  // place from the track frame; once it loads they snap onto the authored assembly (Prop_StartLights_0).
  const poleSlot = track.spawnGrid[0];
  const START_LINE_S =
    poleSlot && Number.isFinite(poleSlot.s) && poleSlot.s > 0 && poleSlot.s < track.totalLengthM * 0.5
      ? (poleSlot.s + 26) % track.totalLengthM
      : 14;
  const startSample = track.getSampleAtDistance(START_LINE_S);
  const startFwd = startSample.tangent.clone().normalize();
  const startRight = startSample.binormal.clone().normalize();
  const startLightGroup = new THREE.Group();
  startLightGroup.name = "StartLightPods";
  sceneGroup.add(startLightGroup);

  /** Lamp states (emissive colour and intensity) shared by the LibreCorsa pods and a converted circuit's own lamps */
  const LAMP_RED = { hex: 0xff1a0a, intensity: 3.2 };
  const LAMP_GREEN = { hex: 0x22c55e, intensity: 2.4 };
  const startLightMeshes: THREE.Mesh[] = [];
  const podGeom = new THREE.CylinderGeometry(0.17, 0.17, 0.12, 16);
  podGeom.rotateX(Math.PI * 0.5);
  for (let i = 0; i < 5; i++) {
    const pod = new THREE.Mesh(
      podGeom,
      new THREE.MeshStandardMaterial({
        color: 0x16a34a,
        emissive: LAMP_GREEN.hex,
        emissiveIntensity: LAMP_GREEN.intensity,
      })
    );
    pod.name = `StartLight_${i}`;
    startLightGroup.add(pod);
    startLightMeshes.push(pod);
  }
  const placePods = (center: THREE.Vector3, halfDepth: number, spacing: number) => {
    const face = center.clone().addScaledVector(startFwd, -(halfDepth + 0.05));
    startLightMeshes.forEach((pod, i) => {
      pod.position.copy(face).addScaledVector(startRight, (i - 2) * spacing);
      pod.lookAt(pod.position.clone().sub(startFwd));
    });
  };
  placePods(
    startSample.position
      .clone()
      .addScaledVector(startSample.normal, 5.75)
      .addScaledVector(startRight, 2.2),
    0.3,
    0.59
  );

  const acRedSemaphores: THREE.MeshStandardMaterial[][] = [[], [], [], [], []];
  const acGreenSemaphores: THREE.MeshStandardMaterial[] = [];
  const grooveMeshes: { mat: THREE.MeshStandardMaterial; min: number; max: number; mult: number }[] = [];
  let startLightState: number | null | undefined;

  const applySemaphoreMaterials = (redCount: number | null) => {
    for (let i = 0; i < 5; i++) {
      const lit = redCount !== null && i < redCount;
      for (const m of acRedSemaphores[i]) {
        m.emissive.setHex(lit ? LAMP_RED.hex : 0x000000);
        m.emissiveIntensity = lit ? LAMP_RED.intensity : 0;
      }
    }
    const greenLit = redCount === null;
    for (const m of acGreenSemaphores) {
      m.emissive.setHex(greenLit ? LAMP_GREEN.hex : 0x000000);
      m.emissiveIntensity = greenLit ? LAMP_GREEN.intensity : 0;
    }
  };

  /** A converted circuit's tyre-groove meshes (AC `groove.ini`), each with its own material to fade */
  const collectGrooves = (root: THREE.Object3D) => {
    root.traverse((obj) => {
      const cfg = inheritedTag<{ min?: number; max?: number; mult?: number }>(obj, "groove", root);
      if (!cfg || !(obj instanceof THREE.Mesh)) return;
      const cloned = (Array.isArray(obj.material) ? obj.material : [obj.material]).map((m) => m.clone());
      obj.material = Array.isArray(obj.material) ? cloned : cloned[0];
      for (const m of cloned) {
        if (!(m instanceof THREE.MeshStandardMaterial)) continue;
        m.transparent = true;
        grooveMeshes.push({ mat: m, min: Number(cfg.min ?? 0.25), max: Number(cfg.max ?? 0.9), mult: Number(cfg.mult ?? 1.0) });
      }
    });
    setGrooveRubber(0);
  };

  /**
   * The start lights on the circuit: the LibreCorsa pods on its gantry model, or a converted circuit's own lamps
   * (`AC_SEMAPHORE_RED01..05`, `AC_SEMAPHORE_GREEN*`), which then light in the pods' place
   */
  const attachStartLightsToGantry = (root: THREE.Object3D) => {
    root.updateMatrixWorld(true);
    let ownLamps = false;
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      // The glTF's own node name: the loader renames repeated names (a second `AC_SEMAPHORE_RED01` becomes `..._1`)
      const nm = inheritedTag<string>(obj, "name", root) ?? obj.name;
      const red = /^AC_SEMAPHORE_RED0?([1-5])$/i.exec(nm);
      const ksRed = !red ? /^KS_START_LIGHT_([0-4])$/i.exec(nm) : null;
      const green = /^AC_SEMAPHORE_GREEN/i.test(nm);
      if (!red && !ksRed && !green) return;
      const cloned = (Array.isArray(obj.material) ? obj.material : [obj.material]).map((m) => m.clone());
      obj.material = Array.isArray(obj.material) ? cloned : cloned[0];
      for (const m of cloned) {
        if (!(m instanceof THREE.MeshStandardMaterial)) continue;
        if (red) acRedSemaphores[Number(red[1]) - 1].push(m);
        else if (ksRed) acRedSemaphores[Number(ksRed[1])].push(m);
        else acGreenSemaphores.push(m);
      }
      if (red || ksRed) ownLamps = true;
    });
    if (startLightState !== undefined) applySemaphoreMaterials(startLightState);

    /** The pods across the front of a gantry model, on its first red row, at least `minSpacing` apart */
    const placePodsOn = (gantry: THREE.Object3D, minSpacing: number, bounds?: { minF: number; maxF: number }) => {
      // Extent of the model along the start direction and across it, from its own vertices: on a diagonal straight
      // the axis-aligned box of a thin panel is far deeper than the panel, and the pods would hang in front of it.
      // `bounds` lets a shared mesh (e.g. Istanbul Park's main gantry + mid-grid repeater) frame only the main gantry.
      let minF = Infinity;
      let maxF = -Infinity;
      let minR = Infinity;
      let maxR = -Infinity;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      const v = new THREE.Vector3();
      gantry.traverse((obj) => {
        const pos = obj instanceof THREE.Mesh ? obj.geometry.getAttribute("position") : undefined;
        if (!pos) return;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
          const f = v.dot(startFwd);
          if (bounds && (f < bounds.minF || f > bounds.maxF)) continue;
          const r = v.dot(startRight);
          minF = Math.min(minF, f);
          maxF = Math.max(maxF, f);
          minR = Math.min(minR, r);
          maxR = Math.max(maxR, r);
          minX = Math.min(minX, v.x);
          maxX = Math.max(maxX, v.x);
          minY = Math.min(minY, v.y);
          maxY = Math.max(maxY, v.y);
          minZ = Math.min(minZ, v.z);
          maxZ = Math.max(maxZ, v.z);
        }
      });
      if (minF > maxF) return;
      const center = new THREE.Vector3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      // Four lamps per column (amber, green, red, red): sit on the first red row, 1/8 of the height below centre
      center.y -= (maxY - minY) * 0.125;
      placePods(center, (maxF - minF) * 0.5, Math.max(minSpacing, (maxR - minR) / 5));
    };
    const gantry = root.getObjectByName("Prop_StartLights_0");
    const acGantry = root.getObjectByName("startlight_SUB1");
    const istLights = root.getObjectByName("core_start_lights_a_chunk0");
    const istGantry = root.getObjectByName("ist_start_gantry_a_chunk0");
    if (gantry) placePodsOn(gantry, 0);
    else if (acGantry) placePodsOn(acGantry, 0.28);
    else if (istLights && istGantry) {
      const gb = new THREE.Box3().setFromObject(istGantry);
      const gf = gb.getCenter(new THREE.Vector3()).dot(startFwd);
      placePodsOn(istLights, 0.28, { minF: gf - 15, maxF: gf + 15 });
    } else if (ownLamps) startLightGroup.visible = false;
  };

  /** A converted circuit's balloons and blimp (drifting-objects.ts), once the circuit has loaded */
  let drifting: DriftingObjects | null = null;

  const updateEnvironment = (elapsedSeconds: number) => {
    setSceneryTime(elapsedSeconds);
    drifting?.update(elapsedSeconds);
  };

  const setGrooveRubber = (rubber: number) => {
    for (const g of grooveMeshes) {
      g.mat.opacity = THREE.MathUtils.clamp(THREE.MathUtils.lerp(g.min, g.max, Math.min(1, rubber * g.mult)), 0.1, 1.0);
    }
  };

  const setStartLights = (redCount: number | null) => {
    if (redCount === startLightState) return;
    startLightState = redCount;
    startLightMeshes.forEach((pod, i) => {
      const mat = pod.material as THREE.MeshStandardMaterial;
      if (redCount === null) {
        mat.color.setHex(0x16a34a);
        mat.emissive.setHex(LAMP_GREEN.hex);
        mat.emissiveIntensity = LAMP_GREEN.intensity;
      } else if (i < redCount) {
        mat.color.setHex(0xdc2626);
        mat.emissive.setHex(LAMP_RED.hex);
        mat.emissiveIntensity = LAMP_RED.intensity;
      } else {
        mat.color.setHex(0x1a0505);
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    });
    applySemaphoreMaterials(redCount);
  };

  // Asynchronously load the circuit's own model (browser only), optionally deferred until the car GLB settles. Deferred
  // where a fetch's priority is honoured (earlyModelBytes), its bytes may start earlier (startModelBytes) at low
  // priority, and only the rest of the load (parsing, the track's task) waits for startModelLoad
  let circuitDisposed = false;
  let resolveTrackRoot: (root: THREE.Object3D) => void = () => {};
  const trackRoot = new Promise<THREE.Object3D>((resolve) => (resolveTrackRoot = resolve));
  let modelLoadStarted = false;
  const modelBytesEarly = Boolean(options?.deferModel && track.meshUrl && earlyModelBytes());
  let openParseGate = () => {};
  const parseGate = modelBytesEarly ? new Promise<void>((resolve) => (openParseGate = resolve)) : undefined;
  const loadModel = () =>
    loadTrackGlb(
      track.meshUrl,
      glbGroup,
      fallbackGroup,
      (root) => {
        if (circuitDisposed) {
          root.removeFromParent();
          disposeTree(root);
          return;
        }
        attachStartLightsToGantry(root);
        collectGrooves(root);
        drifting = attachDriftingObjects(root);
        resolveTrackRoot(root);
      },
      sheenMask,
      track.sceneryUrls ?? [],
      track.roadMaterials ?? [],
      track.sceneryCuts ?? [],
      track.sceneryCutMaterials ?? [],
      venueModelFiles(track.id),
      // The road edges a driver sees: across the track and 15 m beyond its sides (the run-off's own asphalt, the pit exit)
      samples.map((p) => ({ x: p.position.x, z: p.position.z, reach: p.width / 2 + 15 })),
      track.noShadowMeshes ?? [],
      track.noShadowMaterials ?? [],
      () => circuitDisposed,
      parseGate
    );
  let modelBytesStarted = false;
  const startModelBytes = () => {
    if (!parseGate || modelBytesStarted || circuitDisposed) return;
    modelBytesStarted = true;
    loadModel();
  };
  const startModelLoad = () => {
    if (modelLoadStarted || circuitDisposed) return;
    modelLoadStarted = true;
    if (parseGate) {
      startModelBytes();
      openParseGate();
    } else loadModel();
  };
  if (!options?.deferModel) startModelLoad();

  const dispose = () => {
    if (circuitDisposed) return;
    circuitDisposed = true;
    // Early bytes whose gate never opened: their load (holding the KTX2 loader since the bytes started) settles as
    // superseded and lets the loader go, instead of waiting on the gate for ever
    openParseGate();
    drifting = null;
    sceneGroup.removeFromParent();
    disposeTree(sceneGroup);
  };

  // The procedural stand-in is placed once
  freezeStaticTransforms(fallbackGroup);

  return {
    sceneGroup,
    racingLineMesh,
    racingLine,
    trackEdges,
    seatRacingLine,
    startLightMeshes,
    updateEnvironment,
    setGrooveRubber,
    updateDynamicRacingLine,
    setStartLights,
    startModelLoad,
    modelBytesEarly,
    startModelBytes,
    trackRoot,
    dispose,
  };
}

