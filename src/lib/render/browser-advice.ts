/**
 * When the browser, not the game, is why it runs slowly: three cases named plainly, each once per device.
 *
 *   - "software": the renderer is a CPU rasteriser (gpu-health.ts classifyRenderer: SwiftShader, Microsoft Basic
 *     Render Driver, llvmpipe): graphics acceleration is off or blocked. Said once the circuit is in.
 *   - "integrated": a Windows PC drawing on its integrated GPU (Intel HD / UHD / Iris / Arc iGPU, AMD's APU graphics)
 *     and running under LOW_FPS after the warm-up. A laptop with a second GPU runs the browser on the integrated one
 *     unless Windows is told otherwise (Settings > System > Display > Graphics). A desktop whose integrated GPU is all
 *     it has would only be nagged: it is said once, with "your laptop" where the Battery Status API shows a battery in
 *     use, else with "if your laptop has a second graphics card".
 *   - "shaders": the loading's shaders step running past SLOW_SHADERS_MS on a browser that links shader programs on the
 *     main thread (no KHR_parallel_shader_compile: Firefox): one quiet line on the loading screen that Chrome or Edge
 *     load it faster.
 *   - "browser": Firefox or Safari on a desktop (preferredBrowserNote): one quiet card at the page's start that the game
 *     runs and loads best in Chrome or Edge (Chromium's parallel shader compile and its WebGPU). Never on touch screens,
 *     nor in the desktop app's or a store app's window, which choose their own engine. Play is never held.
 *   - "held30": the browser or the system holds the page near 30 fps from the loading screen on (usage-render.ts
 *     frameHoldOf "system30": iOS's Low Power Mode, a browser's battery saver), seen while driving past the warm-up
 *     without the player's own 30 fps cap. One quiet card in the menus that a battery saver is the likely cause; on a
 *     phone or tablet it names Low Power Mode. A 30 Hz screen reads the same and gets the card once too.
 *
 * "software" is also looked for at the page's start (gpu-health.ts pageStartRenderer, before the circuit loads) and
 * then said over the title and loading screens at once, so a player isn't left on a slow loading screen to find out.
 *
 * Nothing is said where storage is blocked (it could not be kept to once). Storage goes through gpu-health's
 * KeyValueStore so scripts/verify can run it on a Map.
 */

import type { KeyValueStore } from "./gpu-health";

export type BrowserAdviceKind = "software" | "integrated" | "shaders" | "browser" | "held30";

/**
 * What a session asks the menus to say (drive-session.ts DriveSnapshot.browserAdvice): `laptop` for "integrated" when
 * the battery shows a laptop, `touch` for "held30" on a phone or tablet
 */
export type BrowserAdvice = { kind: "software" | "integrated"; laptop?: boolean } | { kind: "held30"; touch: boolean };

/** The kinds already said on this device (JSON: { kind: wall-clock ms }) */
export const BROWSER_ADVICE_KEY = "librecorsa.browserAdvice";

/** The frame rate under which an integrated GPU's frames are worth a word (frames per second, after the warm-up) */
export const LOW_FPS = 40;
/** The driving the frame rate is judged over, after automatic quality's start grace (ms) */
export const LOW_FPS_WINDOW_MS = 20_000;
/** The shaders step this long without parallel compile says the line (ms) */
export const SLOW_SHADERS_MS = 12_000;

function readSaid(store: KeyValueStore | null): Record<string, number> | null {
  if (!store) return null;
  try {
    const raw = store.getItem(BROWSER_ADVICE_KEY);
    if (!raw) return {};
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, number>) : {};
  } catch {
    // Blocked storage reads throw: nothing said, ever (it couldn't be kept to once)
    return null;
  }
}

/** Whether this kind is still to be said here: not yet, and storage works */
export function adviceOpen(store: KeyValueStore | null, kind: BrowserAdviceKind): boolean {
  const said = readSaid(store);
  return said !== null && typeof said[kind] !== "number";
}

/** The kind was said (shown to the player): never again on this device */
export function markAdviceSaid(store: KeyValueStore | null, kind: BrowserAdviceKind, nowMs: number): void {
  const said = readSaid(store);
  if (said === null) return;
  try {
    store!.setItem(BROWSER_ADVICE_KEY, JSON.stringify({ ...said, [kind]: nowMs }));
  } catch {
    // Storage full or blocked
  }
}

/**
 * Integrated graphics by the renderer string: Intel's HD / UHD / Iris / Iris Xe and the newer "Intel(R) Graphics" and
 * numberless "Intel(R) Arc(TM) Graphics" (the Core Ultra iGPUs; a discrete Arc has a model number), AMD's APU graphics
 * ("AMD Radeon(TM) Graphics", "Radeon Vega 8 Graphics", the 610M-890M), and Mesa's names for the same. Software
 * renderers are not integrated GPUs (they get their own notice)
 */
const INTEGRATED_INTEL = /intel.*\b(u?hd graphics|hd \d{3,4}\b|iris|graphics\b(?!\s*\d)|arc\(tm\) graphics|arc graphics)|mesa (dri )?intel/i;
const DISCRETE_INTEL = /intel.*arc.*\b[ab]\d{3}/i;
const INTEGRATED_AMD = /(amd|ati).*radeon(\(tm\))?\s*(graphics|vega \d+|r[2-7] graphics|\d{3}m\b)|radeon(\(tm\))?\s*(vega \d+ graphics|\d{3}m\b)|\b(renoir|cezanne|rembrandt|phoenix|raphael|barcelo|lucienne|picasso|raven)\b/i;

export function integratedGpu(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  if (!n || /swiftshader|llvmpipe|softpipe|lavapipe|basic render/i.test(n)) return false;
  if (DISCRETE_INTEL.test(n)) return false;
  return INTEGRATED_INTEL.test(n) || INTEGRATED_AMD.test(n);
}

/** Windows, by the client hints or the user agent */
export function onWindows(): boolean {
  if (typeof navigator === "undefined") return false;
  const hints = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  if (hints?.platform) return /windows/i.test(hints.platform);
  return /windows/i.test(navigator.userAgent);
}

/** What the Battery Status API says (the fields read here) */
export interface BatteryReading {
  charging: boolean;
  level: number;
}

/**
 * A laptop for sure: a battery running down or not full. A desktop with no battery reads as charging at 100 %, and so
 * does a laptop plugged in and full: that is no signal either way (null)
 */
export function laptopFromBattery(b: BatteryReading | null): true | null {
  if (!b) return null;
  return !b.charging || b.level < 0.99 ? true : null;
}

/** The Battery Status API's reading where the browser has it (Chromium), else null */
export async function readBattery(): Promise<BatteryReading | null> {
  try {
    const get = (navigator as Navigator & { getBattery?: () => Promise<BatteryReading> }).getBattery;
    if (typeof get !== "function") return null;
    const b = await get.call(navigator);
    return { charging: Boolean(b.charging), level: Number(b.level) };
  } catch {
    return null;
  }
}

/**
 * Counts the frames drawn while driving after the warm-up, and says once whether the frame rate is under LOW_FPS. Not
 * judged under the 30 fps cap, nor on a screen held under 50 Hz: the frame rate is then the player's or the system's
 */
export class LowFpsWatch {
  private fromMs = -1;
  private frames = 0;
  private decided = false;

  /**
   * A drawn driving frame at `nowMs`, `drivingMs` into the session's driving: true once, when LOW_FPS_WINDOW_MS of
   * frames after `graceMs` ran under LOW_FPS
   */
  frame(nowMs: number, drivingMs: number, graceMs: number, capFps: number, displayIntervalMs: number): boolean {
    if (this.decided || drivingMs < graceMs) return false;
    if ((capFps > 0 && capFps < 50) || displayIntervalMs > 1000 / 50) {
      this.decided = true;
      return false;
    }
    if (this.fromMs < 0) {
      this.fromMs = nowMs;
      this.frames = 0;
      return false;
    }
    this.frames++;
    const spanMs = nowMs - this.fromMs;
    if (spanMs < LOW_FPS_WINDOW_MS) return false;
    this.decided = true;
    return (this.frames * 1000) / spanMs < LOW_FPS;
  }

  /** Driving stopped (pause, menus): the window starts again at the next driving frame */
  interrupt(): void {
    if (!this.decided) this.fromMs = -1;
  }
}

/** The browser's engine family: every Blink browser (Chrome, Edge, Brave, Opera, Vivaldi, Samsung Internet) is "chromium" */
export type BrowserFamily = "chromium" | "firefox" | "safari" | "other";

/**
 * The family from the user agent, and the client hints' brands where the browser has them (only Chromium does). Safari
 * is WebKit's own browser: a WebKit view in an app names no "Safari/" (and iOS's other browsers are left to touch)
 */
export function browserFamily(userAgent: string, brands?: readonly { brand: string }[] | null): BrowserFamily {
  if (brands?.some((b) => /chromium/i.test(b.brand))) return "chromium";
  if (/\b(Firefox|FxiOS)\//.test(userAgent)) return "firefox";
  if (/\b(Chrome|Chromium|CriOS|Edg|EdgA|EdgiOS|OPR|SamsungBrowser)\//.test(userAgent)) return "chromium";
  if (/\bAppleWebKit\//.test(userAgent) && /\bSafari\//.test(userAgent)) return "safari";
  return "other";
}

/**
 * Which browser the "browser" note names (Firefox or Safari), or null where none is due: a Chromium browser, an unknown
 * one, a touch screen, or the window of the desktop app or a store app (`shell`)
 */
export function preferredBrowserNote(o: {
  userAgent: string;
  brands?: readonly { brand: string }[] | null;
  touch: boolean;
  shell: boolean;
}): "firefox" | "safari" | null {
  if (o.touch || o.shell) return null;
  const family = browserFamily(o.userAgent, o.brands);
  return family === "firefox" || family === "safari" ? family : null;
}
