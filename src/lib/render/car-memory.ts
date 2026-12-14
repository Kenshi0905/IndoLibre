import { isXboxBrowser } from "@/lib/browser-support";
import { deviceGpuClass } from "@/lib/render/gpu-health";
import { mobileClassGpu } from "@/lib/vr/headset";

/**
 * Whether this device keeps car models light: a phone, tablet, standalone headset, Xbox Edge browser (tight ~1 GB
 * UWP memory container), or CPU software renderer (e.g. Microsoft Basic Render Driver / WARP). A car whose liveries
 * bring bodies of their own (F1 2007: eleven teams, 145-270 MB of textures
 * each once decoded) races its AI on its own body only here, and a ported car's textures fit a budget
 * (car-texture-budget.ts). An iPhone's tab is killed somewhere past 1-1.5 GB, and before this an F1 2007 session
 * loaded four team bodies (about 800 MB of textures) for the AI warm-up alone, practice included (#283).
 *
 * `?carmem=light` turns it on anywhere (a desktop, for testing), `?carmem=full` turns it off.
 */
export function lightCarMemory(): boolean {
  if (typeof window === "undefined") return false;
  const mode = new URLSearchParams(window.location.search).get("carmem");
  if (mode === "light") return true;
  if (mode === "full") return false;
  return mobileClassGpu() || isXboxBrowser() || deviceGpuClass() === "software";
}
