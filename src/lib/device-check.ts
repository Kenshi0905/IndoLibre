import { assessBrowser, isXboxAgent, readBrowserEnv, type BrowserEnv } from "@/lib/browser-support";
import { browserFamily, integratedGpu, onWindows, type BrowserFamily } from "@/lib/render/browser-advice";
import { classifyRenderer, rendererName, type GpuClass } from "@/lib/render/gpu-health";
import { webgpuHeldBackInFirefox } from "@/lib/render/webgpu-renderer";
import { probeWebGPU } from "@/lib/render/webgpu-support";
import { isStandaloneHeadset, mobileClassGpu } from "@/lib/vr/headset";

/**
 * Local-only device capability check for /download ("Check my device").
 *
 * Reuses the game's own browser, GPU and WebGPU rules (browser-support.ts, gpu-health.ts, browser-advice.ts,
 * webgpu-support.ts, vr/headset.ts) so what a visitor sees here matches what /play actually does. Never writes to
 * storage and never sends anything over the network.
 *
 * Kept split into `probeDevice()` (DOM / WebGL2 / WebGPU probe, invoked only on a click) and `evaluateDevice()`
 * (pure classification) so scripts/verify/verify-device-check.ts can exercise every hardware tier deterministically.
 */

export type DeviceTier = "unsupported" | "minimum" | "recommended" | "ultra";
export type DevicePlatformKind = "desktop" | "mobile" | "vr" | "xbox";
export type CheckTone = "good" | "warn" | "bad" | "neutral";

export interface DeviceProbe {
  browser: BrowserEnv;
  browserFamily: BrowserFamily;
  /** True on touch-primary devices (phones/tablets) or standalone headsets */
  mobileClass: boolean;
  standaloneVr: boolean;
  windows: boolean;
  /** True when a WebGL2 context actually opened (false when hardware acceleration is off or blocked) */
  webgl2Context: boolean;
  gpuName: string | null;
  gpuClass: GpuClass;
  integrated: boolean;
  /** Desktop BC1/BC3 + sRGB support (needed for desktop KTX2) */
  hasBcTextures: boolean;
  /** Desktop BC7 support */
  hasBptcTextures: boolean;
  /** Mobile ETC2 or ASTC support (needed for phone/VR KTX2) */
  hasMobileTextures: boolean;
  /** KHR_parallel_shader_compile (faster first loads in Chromium) */
  parallelShaderCompile: boolean;
  maxTextureSize: number | null;
  /** Core-profile WebGPU adapter available (probeWebGPU) */
  webgpu: boolean;
  /** WebGPU held back on this browser (Firefox) */
  webgpuHeldBack: boolean;
  /** navigator.hardwareConcurrency when reported */
  cores: number | null;
  /**
   * navigator.deviceMemory in GB when reported (Chromium caps this at 8 for privacy, meaning "8 GB or more";
   * Safari and Firefox leave it null)
   */
  deviceMemoryGb: number | null;
  /** WebHID available (direct wheel FFB, DualSense adaptive triggers/haptics/gyro) */
  webhid: boolean;
  /** WebXR immersive-vr session supported */
  webxrVr: boolean;
  /** CSS viewport pixel ratio */
  dpr: number;
}

export interface DeviceCheckRow {
  id: string;
  label: string;
  value: string;
  tone: CheckTone;
}

export interface DeviceCheckResult {
  tier: DeviceTier;
  platform: DevicePlatformKind;
  badge: string;
  headline: string;
  summary: string;
  suggestedPreset: "Low" | "Medium" | "High" | "Ultra" | null;
  rows: DeviceCheckRow[];
  tips: string[];
}

function formatMemory(gb: number | null): string {
  if (gb === null || !(gb > 0)) return "Not reported by browser";
  // W3C Device Memory caps at 8 GB to limit fingerprinting: 8 means "8 GB or more"
  if (gb >= 8) return "8 GB+";
  return `${gb} GB`;
}

function formatCores(cores: number | null): string {
  if (cores === null || !(cores > 0)) return "Not reported";
  return `${cores} logical ${cores === 1 ? "core" : "cores"}`;
}

function isAppleGpu(name: string | null): boolean {
  return Boolean(name && /\bapple\b/i.test(name));
}

function isMaskedGpu(name: string | null): boolean {
  if (!name) return true;
  return /^(webkit webgl|mozilla|apple gpu|generic renderer|unknown gpu)$/i.test(name.trim());
}

/** Pure classification from a probe snapshot into tier, suggested preset, capability rows and tips */
export function evaluateDevice(p: DeviceProbe): DeviceCheckResult {
  const support = assessBrowser(p.browser);
  const xbox = support.xbox || isXboxAgent(p.browser.userAgent);
  const platform: DevicePlatformKind = p.standaloneVr ? "vr" : xbox ? "xbox" : p.mobileClass ? "mobile" : "desktop";

  const blockingMissing = support.blocking;
  const webglUsable = p.browser.webgl2 && p.webgl2Context;
  const software = p.gpuClass === "software";
  const weak = p.gpuClass === "weak";
  const lowRam = p.deviceMemoryGb !== null && p.deviceMemoryGb < 4;
  const midRam = p.deviceMemoryGb !== null && p.deviceMemoryGb >= 4 && p.deviceMemoryGb < 8;
  const lowCores = p.cores !== null && p.cores <= 4;
  const strongCores = p.cores === null || p.cores >= 6;
  const ultraCapable =
    platform === "desktop" &&
    webglUsable &&
    blockingMissing.length === 0 &&
    p.webgpu &&
    !p.webgpuHeldBack &&
    !software &&
    !weak &&
    (!p.integrated || isAppleGpu(p.gpuName)) &&
    !lowRam &&
    !midRam &&
    strongCores;

  let tier: DeviceTier;
  let suggestedPreset: DeviceCheckResult["suggestedPreset"];
  let badge: string;
  let headline: string;
  let summary: string;

  if (blockingMissing.length > 0 || !webglUsable || software) {
    tier = "unsupported";
    suggestedPreset = null;
    badge = "Needs setup";
    if (blockingMissing.includes("wasm") && !blockingMissing.includes("webgl2")) {
      headline = "WebAssembly is turned off in this browser";
      summary = "LibreCorsa needs WebAssembly to unpack circuits and cars. Turn it back on for librecorsa.org to play.";
    } else if (software && xbox) {
      headline = "Xbox Edge has no hardware 3D acceleration";
      summary =
        "Microsoft Edge on Xbox is exposing WebGL2 only through Microsoft's CPU software renderer (Microsoft Basic Render Driver / WARP) instead of the console's GPU, which is too slow for real-time 3D play.";
    } else if (software) {
      headline = "Hardware 3D acceleration is off";
      summary =
        "This browser is drawing 3D graphics on the CPU (software rendering). Turn on graphics acceleration in browser settings and reload.";
    } else {
      headline = "3D graphics (WebGL2) are unavailable";
      summary =
        "This browser could not open a hardware-accelerated WebGL2 context. Enable graphics acceleration or try Chrome or Edge.";
    }
  } else if (platform === "vr") {
    tier = lowRam ? "minimum" : "recommended";
    suggestedPreset = "Medium";
    badge = "Standalone VR";
    headline = "Ready for standalone VR";
    summary =
      "LibreCorsa automatically applies mobile-class VR defaults here (Medium graphics, 72 Hz, 0.5 fixed foveation, 4x eye MSAA, and KTX2 textures).";
  } else if (platform === "xbox") {
    tier = "minimum";
    suggestedPreset = "Medium";
    badge = "Console browser";
    headline = "Ready on Xbox Edge (Medium)";
    summary =
      "LibreCorsa starts Xbox Edge on Medium to fit console tab memory limits. Switch Edge from cursor mode to game controls to drive with your controller.";
  } else if (platform === "mobile") {
    if (lowRam || !p.hasMobileTextures || lowCores) {
      tier = "minimum";
      suggestedPreset = lowRam ? "Low" : "Medium";
      badge = "Minimum (Mobile)";
      headline = "Meets minimum mobile specs";
      summary =
        "Playable with mobile-class defaults and Automatic quality. Close background apps on larger circuits and consider the 30 fps cap for longer races.";
    } else {
      tier = "recommended";
      suggestedPreset = "Medium";
      badge = "Recommended (Mobile)";
      headline = "Ready for mobile play";
      summary =
        "Supports WebGL2 and GPU-compressed mobile textures. LibreCorsa starts on Medium with Automatic quality, Sharpen, and a 96 MB per-car texture budget.";
    }
  } else if (ultraCapable) {
    tier = "ultra";
    suggestedPreset = "Ultra";
    badge = "Ultra ready";
    headline = "Ready for High and Ultra (WebGPU)";
    summary =
      "This desktop supports hardware WebGL2 and a core-profile WebGPU adapter. High runs out of the box, and Ultra (WebGPU) is available in Graphics settings.";
  } else if (weak || lowRam || (p.integrated && lowCores)) {
    tier = "minimum";
    suggestedPreset = "Low";
    badge = "Minimum (Desktop)";
    headline = "Meets minimum desktop specs";
    summary =
      weak
        ? "LibreCorsa detects this GPU class and starts on Low with Automatic quality and gentle shader warm-up for steadier frame pacing."
        : "Playable on Low or Medium with Automatic quality enabled. Keeping AI grids to 3 to 5 cars helps frame pacing.";
  } else if (p.integrated || midRam || lowCores) {
    tier = "minimum";
    suggestedPreset = "Medium";
    badge = "Minimum to Recommended";
    headline = "Ready for Low or Medium on desktop";
    summary =
      p.integrated
        ? "Integrated graphics detected. Medium with Automatic quality is a good starting point; if this laptop has a dedicated GPU, assign the browser to it."
        : "Solid for solo driving and smaller grids on Medium with Automatic quality.";
  } else {
    tier = "recommended";
    suggestedPreset = "High";
    badge = "Recommended (Desktop)";
    headline = "Meets recommended desktop specs";
    summary =
      "Ready for High graphics with 4K desktop KTX2 textures, 500 Hz physics, and full AI or online grids.";
  }

  // --- Capability rows ---
  const apiProblems: string[] = [];
  if (!p.browser.webgl2 || !p.webgl2Context) apiProblems.push("WebGL2 unavailable");
  if (!p.browser.wasm) apiProblems.push("WebAssembly off");
  const coreRow: DeviceCheckRow = {
    id: "apis",
    label: "WebGL2 & WebAssembly",
    value: apiProblems.length ? apiProblems.join(", ") : p.parallelShaderCompile ? "Ready (parallel shaders)" : "Ready",
    tone: apiProblems.length ? "bad" : p.parallelShaderCompile ? "good" : "neutral",
  };

  const gpuDisplay = p.gpuName
    ? isMaskedGpu(p.gpuName)
      ? `${p.gpuName} (model hidden by browser)`
      : p.gpuName
    : p.webgl2Context
      ? "Detected (name hidden by browser)"
      : "Unavailable";
  const gpuRow: DeviceCheckRow = {
    id: "gpu",
    label: "Graphics card",
    value: gpuDisplay,
    tone: !p.webgl2Context || software ? "bad" : weak || (p.integrated && platform === "desktop" && !isAppleGpu(p.gpuName)) ? "warn" : "good",
  };

  const webgpuRow: DeviceCheckRow = {
    id: "webgpu",
    label: "WebGPU (Ultra preset)",
    value:
      platform === "mobile" || platform === "vr"
        ? "Not used on mobile or VR (WebGL2 only)"
        : p.webgpuHeldBack
          ? "Held back in Firefox (uses WebGL2)"
          : p.webgpu
            ? "Core adapter available"
            : "Not available (uses WebGL2)",
    tone:
      platform === "mobile" || platform === "vr"
        ? "neutral"
        : p.webgpu && !p.webgpuHeldBack
          ? "good"
          : "neutral",
  };

  const cpuRamValue = `${formatCores(p.cores)} · RAM: ${formatMemory(p.deviceMemoryGb)}`;
  const cpuRamRow: DeviceCheckRow = {
    id: "cpu-ram",
    label: "CPU & memory",
    value: cpuRamValue,
    tone: lowRam ? "warn" : lowCores && platform === "desktop" ? "warn" : "good",
  };

  const texSupported = platform === "mobile" || platform === "vr" ? p.hasMobileTextures : p.hasBcTextures || p.hasBptcTextures;
  const texValue =
    !p.webgl2Context
      ? "Unavailable"
      : platform === "mobile" || platform === "vr"
        ? p.hasMobileTextures
          ? "ETC2 / ASTC ready (mobile KTX2)"
          : "WebP fallback (higher memory use)"
        : p.hasBcTextures || p.hasBptcTextures
          ? p.hasBptcTextures
            ? "BC1/BC3 + BC7 ready (2K / 4K KTX2)"
            : "BC1/BC3 ready (KTX2)"
          : "WebP fallback";
  const texRow: DeviceCheckRow = {
    id: "textures",
    label: "GPU textures",
    value: texValue,
    tone: !p.webgl2Context ? "bad" : texSupported ? "good" : "warn",
  };

  const inputParts: string[] = [];
  if (p.browser.gamepad) inputParts.push("Gamepad API");
  if (p.webhid) inputParts.push("WebHID (direct wheel FFB & DualSense)");
  if (p.webxrVr) inputParts.push("WebXR VR");
  const inputRow: DeviceCheckRow = {
    id: "input",
    label: "Controllers & wheels",
    value: inputParts.length ? inputParts.join(" · ") : "Keyboard, mouse, or touch",
    tone: p.webhid ? "good" : p.browser.gamepad ? "neutral" : "warn",
  };

  // --- Targeted tips ---
  const tips: string[] = [];
  if (blockingMissing.includes("wasm")) {
    tips.push("In Microsoft Edge, add librecorsa.org to Enhanced Security exceptions so WebAssembly can run.");
  }
  if (software && xbox) {
    tips.push("Xbox Edge currently restricts WebGL2 to CPU software rendering (WARP) inside the console sandbox, which a website cannot override. Use a PC, Mac, phone, or supported VR headset instead.");
  } else if (software || !webglUsable) {
    tips.push("Enable graphics acceleration in your browser's System settings (Chrome/Edge: Settings > System > Use graphics acceleration when available) and reload.");
  }
  if (platform === "desktop" && p.windows && p.integrated && !software) {
    tips.push("If this Windows laptop also has an NVIDIA or AMD GPU, assign your browser to High performance under Windows Settings > System > Display > Graphics.");
  }
  if (platform === "desktop" && (p.browserFamily === "firefox" || p.browserFamily === "safari")) {
    tips.push("Chrome or Edge loads shaders faster (parallel shader compile) and adds WebHID wheel force feedback, DualSense adaptive triggers, and WebGPU Ultra.");
  }
  if (isMaskedGpu(p.gpuName) && p.webgl2Context && p.deviceMemoryGb === null) {
    tips.push("This browser hides the exact GPU model and RAM size for privacy, so the verdict is based on detected APIs and texture support.");
  }
  if (platform === "mobile" && (lowRam || tier === "minimum")) {
    tips.push("Turn on the 30 fps frame-rate cap under Settings > Display > Graphics for steadier pacing and less heat on long runs.");
  }
  if (support.degraded.includes("storage")) {
    tips.push("Site storage is currently blocked (strict private mode): the game will run, but settings, laps, and setups will not save between visits.");
  }
  if (support.degraded.includes("worker")) {
    tips.push("Web Workers are disabled: 500 Hz physics will run on the main thread, which lowers frame rate in AI races.");
  }

  return {
    tier,
    platform,
    badge,
    headline,
    summary,
    suggestedPreset,
    rows: [coreRow, gpuRow, webgpuRow, cpuRamRow, texRow, inputRow],
    tips,
  };
}

/** Runs the local browser probe on demand; disposes its temporary WebGL2 context right away */
export async function probeDevice(): Promise<DeviceProbe> {
  const browser = readBrowserEnv();
  const nav = typeof navigator === "undefined" ? null : (navigator as Navigator & {
    deviceMemory?: number;
    hid?: unknown;
    xr?: { isSessionSupported?: (mode: string) => Promise<boolean> };
    userAgentData?: { brands?: readonly { brand: string }[] };
  });

  let webgl2Context = false;
  let gpuName: string | null = null;
  let hasBcTextures = false;
  let hasBptcTextures = false;
  let hasMobileTextures = false;
  let parallelShaderCompile = false;
  let maxTextureSize: number | null = null;

  if (typeof document !== "undefined" && browser.webgl2) {
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2", { powerPreference: "high-performance" });
      if (gl) {
        webgl2Context = true;
        gpuName = rendererName(gl);
        hasBcTextures = Boolean(
          gl.getExtension("WEBGL_compressed_texture_s3tc") && gl.getExtension("WEBGL_compressed_texture_s3tc_srgb"),
        );
        hasBptcTextures = Boolean(gl.getExtension("EXT_texture_compression_bptc"));
        hasMobileTextures = Boolean(
          gl.getExtension("WEBGL_compressed_texture_astc") || gl.getExtension("WEBGL_compressed_texture_etc"),
        );
        parallelShaderCompile = Boolean(gl.getExtension("KHR_parallel_shader_compile"));
        const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
        maxTextureSize = Number.isFinite(maxTex) && maxTex > 0 ? maxTex : null;
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch {
      webgl2Context = false;
    }
  }

  const [webgpu, webxrVr] = await Promise.all([
    probeWebGPU(),
    nav?.xr?.isSessionSupported ? nav.xr.isSessionSupported("immersive-vr").catch(() => false) : Promise.resolve(false),
  ]);

  const cores = typeof nav?.hardwareConcurrency === "number" && nav.hardwareConcurrency > 0 ? nav.hardwareConcurrency : null;
  const deviceMemoryGb = typeof nav?.deviceMemory === "number" && nav.deviceMemory > 0 ? nav.deviceMemory : null;

  return {
    browser,
    browserFamily: browserFamily(browser.userAgent, nav?.userAgentData?.brands),
    mobileClass: mobileClassGpu(),
    standaloneVr: isStandaloneHeadset(browser.userAgent),
    windows: onWindows(),
    webgl2Context,
    gpuName,
    gpuClass: classifyRenderer(gpuName),
    integrated: integratedGpu(gpuName),
    hasBcTextures,
    hasBptcTextures,
    hasMobileTextures,
    parallelShaderCompile,
    maxTextureSize,
    webgpu,
    webgpuHeldBack: webgpuHeldBackInFirefox(browser.userAgent),
    cores,
    deviceMemoryGb,
    webhid: Boolean(nav?.hid),
    webxrVr,
    dpr: typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : 1,
  };
}
