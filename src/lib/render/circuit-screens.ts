import * as THREE from "three";
import { withBasePath } from "@/lib/base-path";
import type { GraphicsQuality } from "@/lib/settings/player-settings";

/*
 * Video screens of a circuit: a circuit's screen materials (a TV, a big screen, the Las Vegas Sphere) show a short
 * looping video instead of the placeholder picture its model carries. Each screen material is found by its name in the
 * loaded model at runtime, so the WebP and the KTX2 models (which keep the names) take it alike.
 *
 * Every screen first takes a still frame of its video, on every quality and device: no screen shows the model's test
 * card. On Medium and High away from phones the video then plays over it, muted and looping, while one of its screens
 * is in view and near enough to see, and pauses otherwise (and while the tab is hidden), so a paused video costs no
 * decoding and no uploads. Phones and Low keep the still.
 *
 * The picture goes on the material's colour map and its glow map both, so a screen keeps the glow its material has
 * (`nightEmissive` runs its strength with the night, venue-night-lighting.ts).
 *
 * The files are hosted beside the circuit (`/tracks/<id>/screens/`), named by the first 8 hex digits of their sha256,
 * so a new cut gets a new name. Upload them before deploying code that names them.
 *
 * Costs per frame while a video plays: one upload of its new frame when the video has one (rVFC), shared by every
 * screen showing it, and its mipmaps; the visibility test runs four times a second over a few spheres.
 */

/** A screen material of the circuit's model and how the picture lies on it */
export interface ScreenMaterialDef {
  /** The material's name in the circuit's model */
  material: string;
  /**
   * The part of the material's UV space the picture fills, [u0, v0, u1, v1] with v0 at the picture's top (the model's
   * UVs, which run down from 0 at the top of the image and may sit in the tile below, v -1..0). Swapped ends mirror
   * the picture. Default [0, -1, 1, 0], the whole -1..0 tile
   */
  uvRect?: readonly [number, number, number, number];
  /**
   * The material's UVs run past its picture (a screen made of several panels): the picture repeats, on every screen
   * of its video (they share one sampler)
   */
  repeat?: boolean;
}

/** A looping video and the screens that show it */
export interface ScreenVideoDef {
  /** VP9 WebM and H.264 MP4 cuts of the same loop, muted (relative to the base path) */
  webm: string;
  mp4: string;
  /** A frame of it (WebP), shown before it plays and instead of it on Low and on phones */
  still: string;
  /** How far away a screen still plays it (m); further away it shows its last frame */
  playRangeM: number;
  screens: readonly ScreenMaterialDef[];
}

/** Las Vegas: Nukedrop's Sphere loop, and his logo reel on the TVs and big screens */
const LAS_VEGAS_SCREENS: readonly ScreenVideoDef[] = [
  {
    webm: "/tracks/las_vegas/screens/sphere.0bb5f44c.webm",
    mp4: "/tracks/las_vegas/screens/sphere.0872dc24.mp4",
    still: "/tracks/las_vegas/screens/sphere.ca669127.webp",
    playRangeM: 2500,
    screens: [{ material: "material1" }],
  },
  {
    webm: "/tracks/las_vegas/screens/reel.33492e35.webm",
    mp4: "/tracks/las_vegas/screens/reel.37f07de2.mp4",
    still: "/tracks/las_vegas/screens/reel.f497986f.webp",
    playRangeM: 400,
    screens: [
      // The video fills the top 350 rows of this material's 600-row picture
      { material: "tv_screen", uvRect: [0, -1, 1, -1 + 350 / 600] },
      { material: "tv_screens" },
      { material: "tv_screens2" },
      { material: "dp5" },
      { material: "vegas-screen-2" },
      // The jumbotrons on the Paris: one runs over three panels
      { material: "vegas-screen-1", repeat: true },
    ],
  },
];

/** Each circuit's screens, by circuit id */
export const CIRCUIT_SCREENS: Readonly<Record<string, readonly ScreenVideoDef[]>> = {
  las_vegas: LAS_VEGAS_SCREENS,
};

export interface CircuitScreens {
  /** Each frame, with the view's camera: plays a video while one of its screens is near and in view */
  update(camera: THREE.Camera, nowMs: number): void;
  /** Videos on Medium and High; Low keeps the stills */
  setQuality(quality: GraphicsQuality): void;
  /** Puts the model's own pictures back (the model may be shown again) and frees the videos */
  dispose(): void;
}

/** The texture transform that lays the picture over `rect` of the material's UV space */
export function screenUvTransform(rect: readonly [number, number, number, number]): {
  repeat: [number, number];
  offset: [number, number];
} {
  const [u0, v0, u1, v1] = rect;
  const rx = 1 / (u1 - u0);
  const ry = 1 / (v1 - v0);
  return { repeat: [rx, ry], offset: [-u0 * rx, -v0 * ry] };
}

const DEFAULT_RECT = [0, -1, 1, 0] as const;
/** Screens of a material are grouped in cells this size for the visibility test (m) */
const SCREEN_CELL_M = 40;
const VISIBILITY_INTERVAL_MS = 250;

interface ScreenSphere {
  center: THREE.Vector3;
  radius: number;
}

/** The places a material shows up in the model, as a few world-space spheres (a merged mesh holds screens far apart) */
function screenSpheres(meshes: readonly THREE.Mesh[]): ScreenSphere[] {
  const cells = new Map<string, THREE.Vector3[]>();
  const p = new THREE.Vector3();
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    const pos = mesh.geometry.getAttribute("position");
    if (!pos) continue;
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const key = `${Math.floor(p.x / SCREEN_CELL_M)},${Math.floor(p.z / SCREEN_CELL_M)}`;
      let list = cells.get(key);
      if (!list) cells.set(key, (list = []));
      list.push(p.clone());
    }
  }
  const out: ScreenSphere[] = [];
  for (const points of cells.values()) {
    const box = new THREE.Box3().setFromPoints(points);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    out.push({ center: sphere.center, radius: sphere.radius });
  }
  return out;
}

interface Swapped {
  material: THREE.MeshStandardMaterial;
  map: THREE.Texture | null;
  emissiveMap: THREE.Texture | null;
}

interface ScreenVideo {
  def: ScreenVideoDef;
  video: HTMLVideoElement;
  /** The first texture; the others share its source, so a new frame goes up once */
  textures: THREE.VideoTexture[];
  still: HTMLImageElement | null;
  spheres: ScreenSphere[];
  /** The video has a frame to show: the textures show it rather than the still */
  live: boolean;
  playing: boolean;
  wanted: boolean;
}

/**
 * Gives a circuit's screen materials their video (or its still). Call once its model is loaded, before the shader
 * warm-up (the screens' materials compile for a video texture). Returns null for a circuit without screens.
 */
export function attachCircuitScreens(
  root: THREE.Object3D,
  trackId: string,
  opts: { quality: GraphicsQuality; stillsOnly: boolean }
): CircuitScreens | null {
  const defs = CIRCUIT_SCREENS[trackId];
  if (!defs?.length) return null;
  const byName = new Map<string, { material: THREE.MeshStandardMaterial; meshes: THREE.Mesh[] }>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const std = m as THREE.MeshStandardMaterial;
      if (!std?.isMeshStandardMaterial || !std.name) continue;
      let entry = byName.get(std.name);
      if (!entry) byName.set(std.name, (entry = { material: std, meshes: [] }));
      if (entry.material === std) entry.meshes.push(mesh);
    }
  });

  const swapped: Swapped[] = [];
  const videos: ScreenVideo[] = [];
  let disposed = false;
  let videoOn = false;
  for (const def of defs) {
    const found = def.screens
      .map((screen) => ({ screen, entry: byName.get(screen.material) }))
      .filter((f): f is { screen: ScreenMaterialDef; entry: { material: THREE.MeshStandardMaterial; meshes: THREE.Mesh[] } } =>
        Boolean(f.entry)
      );
    if (!found.length) continue;
    const video = document.createElement("video");
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.preload = "none";
    video.crossOrigin = "anonymous";
    const textures: THREE.VideoTexture[] = [];
    const meshes: THREE.Mesh[] = [];
    // One sampler for every screen of the video: three keeps a GL texture per sampler under a shared source and
    // puts each new frame on the first one drawn only, so a screen sampled differently would keep its first frame
    const wrap = found.some((f) => f.screen.repeat) ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    const anisotropy = Math.max(1, ...found.map((f) => (f.entry.material.map ?? f.entry.material.emissiveMap)?.anisotropy ?? 1));
    for (const { screen, entry } of found) {
      const mat = entry.material;
      const original = mat.map ?? mat.emissiveMap;
      const tex = textures.length ? (textures[0].clone() as THREE.VideoTexture) : new THREE.VideoTexture(video);
      tex.name = `Screen_${screen.material}`;
      tex.colorSpace = THREE.SRGBColorSpace;
      // the model's convention (glTF): UV v runs down from the picture's top
      tex.flipY = false;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = anisotropy;
      tex.channel = original?.channel ?? 0;
      tex.wrapS = tex.wrapT = wrap;
      const { repeat, offset } = screenUvTransform(screen.uvRect ?? DEFAULT_RECT);
      tex.repeat.set(repeat[0], repeat[1]);
      tex.offset.set(offset[0], offset[1]);
      textures.push(tex);
      swapped.push({ material: mat, map: mat.map, emissiveMap: mat.emissiveMap });
      mat.map = tex;
      if (mat.emissiveMap) mat.emissiveMap = tex;
      mat.needsUpdate = true;
      meshes.push(...entry.meshes);
    }
    const sv: ScreenVideo = {
      def,
      video,
      textures,
      still: null,
      spheres: screenSpheres(meshes),
      live: false,
      playing: false,
      wanted: false,
    };
    videos.push(sv);
    // The still, until the video has a frame (and for good on Low and on phones)
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      if (disposed) return;
      sv.still = img;
      if (!sv.live) showImage(sv, img);
    };
    img.src = withBasePath(def.still);
    video.addEventListener("loadeddata", () => {
      if (disposed || !videoOn) return;
      sv.live = true;
      showImage(sv, video);
    });
  }
  if (!videos.length) return null;

  let nextCheckMs = 0;
  const frustum = new THREE.Frustum();
  const viewProj = new THREE.Matrix4();
  const camPos = new THREE.Vector3();
  const sphere = new THREE.Sphere();

  function showImage(sv: ScreenVideo, image: HTMLImageElement | HTMLVideoElement): void {
    // The textures share one source: one upload serves every screen (a video texture whose picture is the still
    // until the video has a frame, so its material compiles once for both)
    (sv.textures[0].source as { data: unknown }).data = image;
    for (const tex of sv.textures) tex.needsUpdate = true;
  }

  const setVideoOn = (on: boolean) => {
    if (on === videoOn || disposed) return;
    videoOn = on;
    for (const sv of videos) {
      if (on) {
        if (!sv.video.src) {
          const webm = sv.video.canPlayType('video/webm; codecs="vp9"') !== "";
          sv.video.preload = "auto";
          sv.video.src = withBasePath(webm ? sv.def.webm : sv.def.mp4);
        }
      } else {
        sv.video.pause();
        sv.playing = false;
        sv.wanted = false;
        sv.live = false;
        // let the decoder go
        sv.video.removeAttribute("src");
        sv.video.load();
        if (sv.still) showImage(sv, sv.still);
      }
    }
  };

  const onVisibility = () => {
    if (!document.hidden) return;
    for (const sv of videos) {
      sv.video.pause();
      sv.playing = false;
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  const applyQuality = (quality: GraphicsQuality) => setVideoOn(!opts.stillsOnly && quality !== "low");
  applyQuality(opts.quality);

  return {
    update(camera, nowMs) {
      if (disposed || !videoOn || nowMs < nextCheckMs) return;
      nextCheckMs = nowMs + VISIBILITY_INTERVAL_MS;
      camera.updateMatrixWorld();
      viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(viewProj);
      camPos.setFromMatrixPosition(camera.matrixWorld);
      for (const sv of videos) {
        sv.wanted =
          !document.hidden &&
          sv.spheres.some((s) => {
            if (camPos.distanceTo(s.center) - s.radius > sv.def.playRangeM) return false;
            sphere.set(s.center, s.radius);
            return frustum.intersectsSphere(sphere);
          });
        if (sv.wanted && !sv.playing) {
          sv.playing = true;
          // muted video may start on its own; a refusal (power saving) leaves the still or the last frame
          sv.video.play().catch(() => {
            sv.playing = false;
          });
        } else if (!sv.wanted && sv.playing) {
          sv.video.pause();
          sv.playing = false;
        }
      }
    },
    setQuality(quality) {
      applyQuality(quality);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      for (const { material, map, emissiveMap } of swapped) {
        material.map = map;
        material.emissiveMap = emissiveMap;
        material.needsUpdate = true;
      }
      for (const sv of videos) {
        sv.video.pause();
        sv.video.removeAttribute("src");
        sv.video.load();
        // the video texture cancels its frame callback on the video it was made with
        sv.textures[0].source.data = sv.video;
        for (const tex of sv.textures) tex.dispose();
      }
    },
  };
}
