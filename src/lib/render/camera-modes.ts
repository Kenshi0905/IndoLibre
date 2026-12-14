import { text as t } from "@/lib/text";
import type { CameraMode } from "@/types/f1";
import type { GraphicsQuality } from "./adaptive-quality";

/** The car model's onboard camera anchors (`SimCarRig.getCameraAnchors()`) */
export type OnboardAnchor = "cockpit" | "shoulder" | "tcam" | "bumper";

/**
 * Where a view sits: one of the model's anchors, or "overWheel", placed per car from the driver's eye
 * (`onboard-views.ts`; the models' own "dash" anchors are forward-facing dashboard cameras that leave the dash out)
 */
export type ViewAnchor = OnboardAnchor | "overWheel";

/**
 * What each view does. Every view-dependent choice in the game reads a flag here rather than testing the mode, so a
 * new view is one row. The flags are separate because the views really do differ: the nose camera hears the cabin
 * but has no steering wheel in shot, and the shoulder view moves with the driver's neck but sees no visor.
 */
export interface CameraModeSpec {
  /** In the pause menu, the HUD and the touch controls */
  label: string;
  /** Under the label where the setup screen offers this as a starting view */
  blurb?: string;
  /** The car model's anchor this view sits on (placed by the camera code when the rig has none); null outside the car */
  anchor: ViewAnchor | null;
  /** From inside the helmet: the driver's head is left out of the frame, rain lands on the visor */
  driverEye: boolean;
  /** At the driver's head: the neck moves it, unless head movement is "static" */
  driverHead: boolean;
  /** Seen from inside the car: the controller's right stick can look around from it (render/head-motion.ts) */
  freeLook: boolean;
  /** The steering wheel is in shot, so its display redraws */
  wheelInShot: boolean;
  /** The car's own mirrors or dash rear-view monitor can be in shot, so their live rear-view pass runs */
  mirrorsInShot: boolean;
  /**
   * The car's outside mirrors (on its sidepods or doors: a ported AC car's, `WingMirrors.outside`) can be in shot, so
   * their live pass runs while their glass is on screen: the cabin views, the T-cam, the chase views and the free camera
   */
  outsideMirrorsInShot: boolean;
  /** The player's field-of-view setting shifts it (onboard views only) */
  playerFov: boolean;
  /** Plays the mod's interior engine event; outside views hear the exterior one */
  interiorAudio: boolean;
  /** Inside the cabin, its dark trim filling much of the frame: a closed car's is exposed brighter (cabinExposureFor) */
  inCabin: boolean;
  /**
   * When the virtual mirror strip shows on Auto (virtual-mirror-auto.ts): "always" where no wing mirror is on screen,
   * "noSideMirrors" in a cockpit whose wing mirrors don't cover the sides, "onRequest" (the chase views) in a race;
   * on Always in all of these. "never" in the views far from the car, whatever the setting
   */
  virtualMirror: "always" | "noSideMirrors" | "onRequest" | "never";
}

export const CAMERA_MODES: Readonly<Record<CameraMode, CameraModeSpec>> = {
  chase_close: {
    get label() { return t("game.camera.chaseClose"); },
    get blurb() { return t("game.camera.chaseCloseDetail"); },
    anchor: null,
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: false,
    mirrorsInShot: false,
    outsideMirrorsInShot: true,
    playerFov: false,
    interiorAudio: false,
    inCabin: false,
    virtualMirror: "onRequest",
  },
  chase: {
    get label() { return t("game.camera.chase"); },
    get blurb() { return t("game.camera.chaseDetail"); },
    anchor: null,
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: false,
    mirrorsInShot: false,
    outsideMirrorsInShot: true,
    playerFov: false,
    interiorAudio: false,
    inCabin: false,
    virtualMirror: "onRequest",
  },
  chase_far: {
    get label() { return t("game.camera.chaseFar"); },
    get blurb() { return t("game.camera.chaseFarDetail"); },
    anchor: null,
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: false,
    mirrorsInShot: false,
    outsideMirrorsInShot: true,
    playerFov: false,
    interiorAudio: false,
    inCabin: false,
    virtualMirror: "onRequest",
  },
  chase_low: {
    get label() { return t("game.camera.chaseLow"); },
    get blurb() { return t("game.camera.chaseLowDetail"); },
    anchor: null,
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: false,
    mirrorsInShot: false,
    outsideMirrorsInShot: true,
    playerFov: false,
    interiorAudio: false,
    inCabin: false,
    virtualMirror: "onRequest",
  },
  tv_pod: {
    get label() { return t("game.camera.tvPod"); },
    get blurb() { return t("game.camera.tvPodDetail"); },
    anchor: "tcam",
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: true,
    mirrorsInShot: false,
    outsideMirrorsInShot: true,
    playerFov: true,
    interiorAudio: true,
    inCabin: false,
    virtualMirror: "always",
  },
  cockpit_shoulder: {
    get label() { return t("game.camera.cockpitShoulder"); },
    anchor: "shoulder",
    driverEye: false,
    driverHead: true,
    freeLook: true,
    wheelInShot: true,
    mirrorsInShot: true,
    outsideMirrorsInShot: true,
    playerFov: true,
    interiorAudio: true,
    inCabin: true,
    virtualMirror: "always",
  },
  cockpit: {
    get label() { return t("game.camera.cockpit"); },
    get blurb() { return t("game.camera.cockpitDetail"); },
    anchor: "cockpit",
    driverEye: true,
    driverHead: true,
    freeLook: true,
    wheelInShot: true,
    mirrorsInShot: true,
    outsideMirrorsInShot: true,
    playerFov: true,
    interiorAudio: true,
    inCabin: true,
    virtualMirror: "noSideMirrors",
  },
  dash: {
    get label() { return t("game.camera.dash"); },
    get blurb() { return t("game.camera.dashDetail"); },
    anchor: "overWheel",
    driverEye: false,
    driverHead: false,
    freeLook: true,
    wheelInShot: true,
    mirrorsInShot: true,
    outsideMirrorsInShot: true,
    playerFov: true,
    interiorAudio: true,
    inCabin: true,
    virtualMirror: "always",
  },
  nose: {
    get label() { return t("game.camera.nose"); },
    anchor: "bumper",
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: false,
    mirrorsInShot: false,
    outsideMirrorsInShot: false,
    playerFov: false,
    interiorAudio: true,
    inCabin: false,
    virtualMirror: "always",
  },
  helicopter: {
    get label() { return t("game.camera.helicopter"); },
    anchor: null,
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: false,
    mirrorsInShot: false,
    outsideMirrorsInShot: false,
    playerFov: false,
    interiorAudio: false,
    inCabin: false,
    virtualMirror: "never",
  },
  tv_side: {
    get label() { return t("game.camera.tvSide"); },
    anchor: null,
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: false,
    mirrorsInShot: false,
    outsideMirrorsInShot: false,
    playerFov: false,
    interiorAudio: false,
    inCabin: false,
    virtualMirror: "never",
  },
  free: {
    get label() { return t("game.camera.free"); },
    get blurb() { return t("game.camera.freeDetail"); },
    anchor: null,
    driverEye: false,
    driverHead: false,
    freeLook: false,
    wheelInShot: false,
    mirrorsInShot: false,
    outsideMirrorsInShot: true,
    playerFov: false,
    interiorAudio: false,
    inCabin: false,
    virtualMirror: "never",
  },
};

export const ALL_CAMERA_MODES = Object.keys(CAMERA_MODES) as CameraMode[];

/** Chase camera modes handled by DynamicChaseCamera presets */
export type ChaseCameraMode = "chase_close" | "chase" | "chase_far" | "chase_low";

/**
 * Whether the chase views render the live rear-view pass for a ported car's outside mirrors: on High and Ultra. On Low
 * and Medium the glass keeps its own material (the sky's reflection): the pass costs ~2-4.5 ms of CPU and draws a frame
 * for glass a few pixels across, on the machines that can least spare it (playtest 4 Dec 2026, #11). The cabin views
 * and the T-cam keep it on every tier.
 */
export const chaseOutsideMirrors = (quality: GraphicsQuality): boolean => quality === "high" || quality === "ultra";

export const isChaseCameraMode = (mode: CameraMode): mode is ChaseCameraMode =>
  mode === "chase_close" || mode === "chase" || mode === "chase_far" || mode === "chase_low";

/** Driving views offered as a saved default camera (excludes transient Free camera) */
export const DRIVING_CAMERA_MODES: readonly CameraMode[] = ALL_CAMERA_MODES.filter((m) => m !== "free");

export const isCameraMode = (value: unknown): value is CameraMode =>
  typeof value === "string" && Object.hasOwn(CAMERA_MODES, value);

export const isDrivingCameraMode = (value: unknown): value is CameraMode =>
  isCameraMode(value) && value !== "free";

/**
 * Views the camera key (and the pause menu's camera cycle) steps through. Trackside TV is not one of them: it has its
 * own key and pause menu button (`tvCamera`), as the free camera has, and the camera key leaves it for the driving view
 */
export const CAMERA_CYCLE: readonly CameraMode[] = [
  "cockpit",
  "dash",
  "tv_pod",
  "chase_close",
  "chase",
  "chase_far",
];

/** Default driving view before the player chooses one (T-Cam / TV Pod) */
export const DEFAULT_DRIVING_CAMERA: CameraMode = "tv_pod";

/** Views the setup screen offers to start in */
export const STARTING_CAMERAS: readonly CameraMode[] = ["cockpit", "tv_pod", "chase"];

/**
 * How much brighter a closed car's cabin views are exposed than the views outside it: the eye adapts to a cabin's
 * black trim in the roof's shade, one exposure for both left it near black. About the mean of the AC versions of our
 * closed cars' OUTBOARD_EXPOSURE / ONBOARD_EXPOSURE (1.25-2.3; the open cars' are 1): open cockpits keep the outside's
 */
export const CLOSED_CABIN_EXPOSURE = 1.6;

/** The exposure multiplier for a view of a car with (`closedCockpit`) or without a roof */
export function cabinExposureFor(mode: CameraMode, closedCockpit: boolean): number {
  return closedCockpit && CAMERA_MODES[mode].inCabin ? CLOSED_CABIN_EXPOSURE : 1;
}

/** The view after `mode` in the cycle (views outside the cycle return to its start) */
export function nextCameraMode(mode: CameraMode): CameraMode {
  return CAMERA_CYCLE[(CAMERA_CYCLE.indexOf(mode) + 1) % CAMERA_CYCLE.length];
}

/** Driver's-eye FOV of a car with no model camera anchors (the procedural car); the FOV setting shifts every onboard view from it */
export const FALLBACK_COCKPIT_FOV_DEG = 62;
