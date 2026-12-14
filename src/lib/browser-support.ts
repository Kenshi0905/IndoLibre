/**
 * What this browser lacks of what the game uses, checked once before the first circuit loads (TrackGate), so a missing
 * piece is named instead of the game failing without a word (#12: a viewer on Xbox couldn't get in).
 *
 * The game needs two things to start at all:
 * - WebGL 2: three.js draws with nothing else. Here only the API is looked for: a browser that has it but refuses the
 *   context (hardware acceleration off, a GPU reset) is told so by the drive session's own notice, which the check
 *   can't do better without opening a second context on the GPU.
 * - WebAssembly: the circuits and cars are meshopt-compressed and decode in it. Without it the first circuit fails and
 *   the old message blamed the internet connection. Microsoft Edge's enhanced security mode turns it off (or runs it in
 *   an interpreter) on sites it doesn't know.
 *
 * The rest it does without, in a lesser way (each said in one line): Web Workers (the physics run on the page; the
 * model and texture decoders on the page too), Web Audio (no sound), storage (nothing kept past the visit) and the
 * Gamepad API (keyboard, mouse or touch only). SharedArrayBuffer / cross-origin isolation is optional: enabled on
 * /play (Cloudflare, the offline launcher, and next dev) when supported, with postMessage fallbacks where absent.
 *
 * The user agent only picks the words: on an Xbox the controller drives Edge's cursor until the page is given it, and
 * an Edge tab on a console has less memory than a PC's, so the first start there is on Medium graphics.
 */

/** A browser feature the game uses */
export type BrowserFeature = "webgl2" | "wasm" | "worker" | "audio" | "storage" | "gamepad";

/** The features that stop the game, in the order the stop screen names them */
export const BLOCKING_FEATURES: readonly BrowserFeature[] = ["webgl2", "wasm"];
/** The features it starts without */
export const DEGRADED_FEATURES: readonly BrowserFeature[] = ["worker", "audio", "storage", "gamepad"];

/** What was found in this browser: each feature present or not, and its user agent */
export type BrowserEnv = Record<BrowserFeature, boolean> & { userAgent: string; xbox?: boolean };

export interface BrowserSupport {
  /** Missing, and the game can't start without them */
  blocking: BrowserFeature[];
  /** Missing, and the game starts without them */
  degraded: BrowserFeature[];
  /** Edge (or any browser) on an Xbox console, from its user agent or Xbox-specific navigator hints */
  xbox: boolean;
}

/** An Xbox console's browser: older Edge builds carry "Xbox" ("…; Xbox; Xbox Series X)" on Edge) */
export const isXboxAgent = (userAgent: string): boolean => /\bXbox\b/i.test(userAgent);

/**
 * Whether this page runs in an Xbox console browser (tight ~1 GB UWP RAM/VRAM container).
 * Modern Chromium Edge on Xbox (e.g. Edge 150) sends a reduced desktop Windows 10 User-Agent with no "Xbox" token,
 * so we also check User-Agent Client Hints and Microsoft's Xbox-specific `navigator.gamepadInputEmulation` property.
 */
export function isXboxBrowser(g: typeof globalThis = globalThis): boolean {
  const nav = (
    g as {
      navigator?: {
        userAgent?: unknown;
        userAgentData?: { platform?: unknown; model?: unknown };
        gamepadInputEmulation?: unknown;
      };
    }
  ).navigator;
  if (!nav) return false;
  if (typeof nav.userAgent === "string" && isXboxAgent(nav.userAgent)) return true;
  if (typeof nav.userAgentData?.platform === "string" && isXboxAgent(nav.userAgentData.platform)) return true;
  if (typeof nav.userAgentData?.model === "string" && isXboxAgent(nav.userAgentData.model)) return true;
  return typeof nav.gamepadInputEmulation === "string";
}

/**
 * Asks the console's browser to hand the page the controller instead of moving its cursor with it: the opt-out from
 * mouse mode Microsoft documents for web pages on Xbox (`navigator.gamepadInputEmulation = "gamepad"`, from the
 * console's HTML apps and the old Edge; the game's menus all work from the controller). Whether today's Edge on Xbox
 * honours it is unconfirmed: a browser that doesn't know it keeps an unused field, and the start notice still says how
 * to switch Edge to game controls. False when it couldn't be set
 */
export function askForControllerInput(g: typeof globalThis = globalThis): boolean {
  try {
    const nav = (g as { navigator?: { gamepadInputEmulation?: string } }).navigator;
    if (!nav) return false;
    nav.gamepadInputEmulation = "gamepad";
    return true;
  } catch {
    return false;
  }
}

export function assessBrowser(env: BrowserEnv): BrowserSupport {
  return {
    blocking: BLOCKING_FEATURES.filter((f) => !env[f]),
    degraded: DEGRADED_FEATURES.filter((f) => !env[f]),
    xbox: env.xbox ?? isXboxAgent(env.userAgent),
  };
}

/** The smallest valid WebAssembly module: the magic number and version */
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

/** WebAssembly that compiles: the object can be there with compiling switched off */
function hasWasm(g: typeof globalThis): boolean {
  try {
    const wasm = (g as { WebAssembly?: typeof WebAssembly }).WebAssembly;
    if (typeof wasm !== "object" || wasm === null || typeof wasm.instantiate !== "function") return false;
    return new wasm.Module(EMPTY_WASM) instanceof wasm.Module;
  } catch {
    return false;
  }
}

/** Storage that takes a write: Safari's and Firefox's strict private modes and blocked site data throw */
function hasStorage(g: typeof globalThis): boolean {
  try {
    const store = (g as { localStorage?: Storage }).localStorage;
    if (!store) return false;
    const key = "bugesera.storage-probe";
    store.setItem(key, "1");
    store.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Reads this browser's features (`g`: the global object, swapped in the checks) */
export function readBrowserEnv(g: typeof globalThis = globalThis): BrowserEnv {
  const w = g as unknown as Record<string, unknown>;
  const nav = w.navigator as { userAgent?: string; getGamepads?: unknown } | undefined;
  return {
    webgl2: typeof w.WebGL2RenderingContext === "function",
    wasm: hasWasm(g),
    worker: typeof w.Worker === "function",
    audio: typeof w.AudioContext === "function" || typeof w.webkitAudioContext === "function",
    storage: hasStorage(g),
    gamepad: typeof nav?.getGamepads === "function",
    userAgent: typeof nav?.userAgent === "string" ? nav.userAgent : "",
    xbox: isXboxBrowser(g),
  };
}
