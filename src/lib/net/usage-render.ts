/**
 * The usage counter's coarse picture of how the game ran (usage-modes.ts USAGE_EXTRAS: renderer, quality, fps, hitches,
 * stutter, hold, fps_device, gpu): which renderer drew, the preset chosen, the frame rate, the hitches and the stutters
 * over a stretch in wide bands, what held the frame rate, and the GPU's maker. Only these enumerated values leave the
 * page: never the renderer string, a GPU model, a measured number or anything that tells one machine from another of
 * its kind. Each is counted on its own, except the frame-rate band, which is also counted together with the kind of
 * screen (fps_device), and nothing else.
 *
 * The session (drive-session.ts) says what draws (noteUsageRender); the frames come from frame-stats.ts, summed over
 * each stretch of driving, each with what held it (frameHoldOf).
 */
import type { FrameHold, StretchFrames } from "../render/frame-stats";
import type { UsageExtras } from "./usage-modes";

type Extra<K extends keyof UsageExtras> = NonNullable<UsageExtras[K]>;

/**
 * Seconds of drawn driving frames a stretch needs before its frame rate and hitches are reported (the session's first
 * 20 s on track are never counted: frame-stats.ts noteDrivingFrame `warm`)
 */
export const USAGE_MIN_FRAME_S = 20;

/**
 * The frame-rate bands' lower edges, each a little under the rate it is named after: a 30 fps cap measures 29.9, a
 * 60 Hz screen 59.9, a 144 Hz one 143.8, and each belongs in the band that starts at its own rate, not the one below
 */
const FPS_BANDS: readonly [number, Extra<"fps">][] = [
  [137, "144_up"],
  [86, "90_144"],
  [57, "60_90"],
  [43, "45_60"],
  [28, "30_45"],
];

/** The band of `frames` drawn in `ms` of driving; undefined when too little was drawn to say */
export function fpsBucket(frames: number, ms: number): Extra<"fps"> | undefined {
  if (!(ms >= USAGE_MIN_FRAME_S * 1000) || !(frames > 0)) return undefined;
  const fps = (frames * 1000) / ms;
  for (const [edge, band] of FPS_BANDS) if (fps >= edge) return band;
  return "lt30";
}

/**
 * The band of `longFrames` (over 50 ms) in `ms` of driving, per minute; undefined when too little was drawn to say.
 * The stutters' band as well (frame-stats.ts STUTTER_RATIO), in the same steps so the two read side by side
 */
export function hitchBucket(longFrames: number, ms: number): Extra<"hitches"> | undefined {
  if (!(ms >= USAGE_MIN_FRAME_S * 1000)) return undefined;
  if (!(longFrames > 0)) return "none";
  const perMinute = longFrames / (ms / 60_000);
  return perMinute < 1 ? "lt1" : perMinute <= 5 ? "1_5" : "5_up";
}

/**
 * The fastest the page was let run (adaptive-quality.ts DisplayRate, ms between animation frames) that reads as held
 * near 30 fps: 26 to 40 ms (25 to 38 fps). iOS's Low Power Mode reads 33.3 from the loading screen on, and so do the
 * browsers' battery savers that hold pages at 30. A 48 or 50 Hz screen (20.8, 20 ms) is not held; slower than 25 fps
 * on a loading screen that draws nothing is no hold anyone named, and reads as none
 */
export const SYSTEM_HOLD_MIN_MS = 26;
export const SYSTEM_HOLD_MAX_MS = 40;

/**
 * What holds the frames drawn now: the browser or system near 30 fps (once `measured`) when the player's own cap isn't
 * at least as low; else the player's own cap (`capFps`, Settings > Display > Frame rate); else none
 */
export function frameHoldOf(capFps: number, displayIntervalMs: number, measured: boolean): FrameHold {
  if (
    measured &&
    displayIntervalMs >= SYSTEM_HOLD_MIN_MS &&
    displayIntervalMs <= SYSTEM_HOLD_MAX_MS &&
    (capFps === 0 || 1000 / capFps < displayIntervalMs - 2)
  ) {
    return "system30";
  }
  if (capFps > 0) return "own";
  return "none";
}

/**
 * A stretch's hold: whichever held most of its warm driving (ms under the player's cap, under the system's hold, and
 * the rest free); undefined when too little was drawn to say
 */
export function holdBucket(f: Pick<StretchFrames, "ms" | "ownMs" | "system30Ms">): Extra<"hold"> | undefined {
  if (!(f.ms >= USAGE_MIN_FRAME_S * 1000)) return undefined;
  const free = f.ms - f.ownMs - f.system30Ms;
  if (f.ownMs > f.system30Ms && f.ownMs > free) return "own";
  if (f.system30Ms > f.ownMs && f.system30Ms > free) return "system30";
  return "none";
}

/** The frame-rate band with the kind of screen (`fps_device`); undefined without either */
export function usageFpsDeviceOf(fps: UsageExtras["fps"], device: UsageExtras["device"]): UsageExtras["fps_device"] {
  return fps && device ? (`${device}_${fps}` as Extra<"fps_device">) : undefined;
}

/** The frame-rate band with the graphics preset (`fps_quality`); undefined without either */
export function usageFpsQualityOf(fps: UsageExtras["fps"], quality: UsageExtras["quality"]): UsageExtras["fps_quality"] {
  return fps && quality ? (`${quality}_${fps}` as Extra<"fps_quality">) : undefined;
}

/** Highest Automatic quality step reached relative to its ladder floor */
export function autoStepBucket(maxLevel: number, floor: number): Extra<"auto_step"> | undefined {
  if (!(floor > 0) || !Number.isFinite(maxLevel) || maxLevel < 0) return undefined;
  if (maxLevel === 0) return "none";
  return maxLevel >= floor ? "floor" : "mild";
}

/** Coarse browser RAM band from navigator.deviceMemory (GB); undefined when hidden */
export function ramBand(gb: number | null | undefined): Extra<"ram"> | undefined {
  if (typeof gb !== "number" || !Number.isFinite(gb) || gb <= 0) return undefined;
  return gb < 4 ? "lt4" : gb < 8 ? "4" : "8_up";
}

/** Coarse logical CPU core band from navigator.hardwareConcurrency */
export function coresBand(cores: number | null | undefined): Extra<"cores"> | undefined {
  if (typeof cores !== "number" || !Number.isFinite(cores) || cores <= 0) return undefined;
  return cores <= 4 ? "le4" : cores <= 8 ? "5_8" : "9_up";
}

/** App distribution channel from what the page can observe */
export function usageChannelOf(o: {
  appleApp?: boolean;
  storeBuild?: boolean;
  installed?: boolean;
  userAgent?: string;
  hostname?: string;
}): Extra<"channel"> {
  if (o.appleApp || (o.userAgent && /LibreCorsaApp\//.test(o.userAgent))) return "apple";
  if (o.storeBuild) return "android";
  const local = o.hostname === "127.0.0.1" || o.hostname === "localhost" || o.hostname === "[::1]";
  if ((o.userAgent && /Electron\//.test(o.userAgent)) || (local && o.installed)) return "launcher";
  return o.installed ? "pwa" : "web";
}

/** The GPU's maker from a renderer string or a WebGPU adapter's vendor; undefined when the browser hides it */
export function gpuClass(name: string | null | undefined): Extra<"gpu"> | undefined {
  const n = (name ?? "").toLowerCase().trim();
  if (!n) return undefined;
  if (/swiftshader|llvmpipe|softpipe|lavapipe|software|basic render|\bwarp\b/.test(n)) return "software";
  if (/apple/.test(n)) return "apple";
  if (/nvidia|geforce|quadro|rtx|gtx/.test(n)) return "nvidia";
  if (/\bamd\b|radeon|\bati\b|advanced micro|xclipse/.test(n)) return "amd";
  if (/intel|\b(?:uhd|iris)\s+(?:xe\s+)?graphics\b/.test(n)) return "intel";
  if (/qualcomm|adreno/.test(n)) return "qualcomm";
  if (/\barm\b|mali|immortalis/.test(n)) return "arm";
  if (/imagination|powervr/.test(n)) return "imagination";
  // Masked or generic API strings carry no GPU maker (Firefox RFP, WebGL fallback RENDERER, Privacy browsers)
  if (/^(webkit webgl|mozilla|gecko|generic renderer|unknown gpu|no webgl|mesa|webgl\b.*|opengl\b.*|direct3d\b.*|d3d\d+.*|metal|vulkan|angle(\s*\([^)]*\))?)$/.test(n)) {
    return undefined;
  }
  return "other";
}

/** What draws the session, kept for the stretch's report (a stretch often ends after the session is gone) */
let render: Pick<UsageExtras, "renderer" | "quality" | "gpu"> = {};

/**
 * The session's renderer: `webgpu` when three's WebGPU renderer draws it, else WebGL (a fallback when the player's
 * preset asks for WebGPU), the preset chosen, and the GPU's name, of which only the maker is kept
 */
export function noteUsageRender(r: { webgpu: boolean; quality: Extra<"quality">; wantsWebGPU: boolean; gpuName: string | null }): void {
  const gpu = gpuClass(r.gpuName);
  render = { renderer: r.webgpu ? "webgpu" : r.wantsWebGPU ? "webgl_fallback" : "webgl", quality: r.quality, ...(gpu ? { gpu } : {}) };
}

/** The preset chosen changed mid-session (Settings > Display) */
export function noteUsageQuality(quality: Extra<"quality">): void {
  if (render.renderer) render = { ...render, quality };
}

/** The renderer extras as last noted (none before a session has drawn) */
export function usageRenderNow(): Pick<UsageExtras, "renderer" | "quality" | "gpu"> {
  return {
    ...(render.renderer ? { renderer: render.renderer } : {}),
    ...(render.quality ? { quality: render.quality } : {}),
    ...(render.gpu ? { gpu: render.gpu } : {}),
  };
}

/** Stretch-scoped hardware telemetry accumulated while driving, read and reset at stretch end */
const PRESSURE_RANK: Record<Extra<"pressure">, number> = { nominal: 0, fair: 1, serious: 2, critical: 3 };
let stretchAutoMax = -1;
let stretchAutoFloor = 0;
let stretchPressure: Extra<"pressure"> | undefined;
let pendingRecovery: Extra<"recovery"> | undefined;

/** Notes the active Automatic quality level and ladder floor during a driving stretch */
export function noteUsageAutoStep(level: number, floor: number): void {
  if (!(floor > 0) || !Number.isFinite(level) || level < 0) return;
  if (level > stretchAutoMax) stretchAutoMax = level;
  if (floor > stretchAutoFloor) stretchAutoFloor = floor;
}

/** Notes the Compute Pressure CPU state observed during warm driving (keeps the worst state of the stretch) */
export function noteUsagePressure(state: Extra<"pressure"> | null | undefined): void {
  if (!state || !(state in PRESSURE_RANK)) return;
  if (!stretchPressure || PRESSURE_RANK[state] > PRESSURE_RANK[stretchPressure]) stretchPressure = state;
}

/** Notes a one-shot recovery event (OOM track-load crash, visible WebGL context loss, WebGPU init/device failure) */
export function noteUsageRecovery(kind: Extra<"recovery">): void {
  pendingRecovery = kind;
}

/**
 * Returns and resets stretch-scoped hardware extras (`auto_step`, `pressure`, and one-shot `recovery`).
 * `consumeRecovery`: true when a stretch is actually sent, false when a short stretch is discarded so the recovery
 * stays queued until the player completes a reportable stretch.
 */
export function takeUsageStretchExtras(consumeRecovery = true): Pick<UsageExtras, "auto_step" | "pressure" | "recovery"> {
  const autoStep = stretchAutoMax >= 0 ? autoStepBucket(stretchAutoMax, stretchAutoFloor) : undefined;
  const pressure = stretchPressure;
  const recovery = consumeRecovery ? pendingRecovery : undefined;
  stretchAutoMax = -1;
  stretchAutoFloor = 0;
  stretchPressure = undefined;
  if (consumeRecovery) pendingRecovery = undefined;
  return {
    ...(autoStep ? { auto_step: autoStep } : {}),
    ...(pressure ? { pressure } : {}),
    ...(recovery ? { recovery } : {}),
  };
}

/**
 * The frame extras of a stretch from its drawn driving frames (frame-stats.ts takeStretchFrames): frames, their ms,
 * those over 50 ms, the stutters and what held them; with the kind of screen (`device`) and preset (`quality`), the
 * frame-rate band crossed with each
 */
export function usageFramesOf(
  f: StretchFrames,
  device?: UsageExtras["device"],
  quality?: UsageExtras["quality"],
): Pick<UsageExtras, "fps" | "hitches" | "stutter" | "hold" | "fps_device" | "fps_quality"> {
  const fps = fpsBucket(f.frames, f.ms);
  const hitches = hitchBucket(f.long, f.ms);
  const stutter = hitchBucket(f.stutter, f.ms);
  const hold = holdBucket(f);
  const fpsDevice = usageFpsDeviceOf(fps, device);
  const fpsQuality = usageFpsQualityOf(fps, quality);
  return {
    ...(fps ? { fps } : {}),
    ...(hitches ? { hitches } : {}),
    ...(stutter ? { stutter } : {}),
    ...(hold ? { hold } : {}),
    ...(fpsDevice ? { fps_device: fpsDevice } : {}),
    ...(fpsQuality ? { fps_quality: fpsQuality } : {}),
  };
}
