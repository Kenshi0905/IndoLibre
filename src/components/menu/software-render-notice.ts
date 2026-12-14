import type { GpuClass } from "@/lib/render/gpu-health";

/**
 * The standing warning while the browser draws the game on the CPU (gpu-health.ts classifies the renderer as
 * `software`: SwiftShader, llvmpipe, WARP; almost always hardware acceleration switched off in the browser). A strong
 * PC ran badly for a whole playtest because of it: the one-time notice over the loading screen (browser-advice.ts) had
 * been said once on that device and never again.
 *
 * This one stays for as long as the renderer is a software one: a row at the top of Settings > Display > Graphics and
 * a small notice on the title screen (SoftwareRenderNotice.tsx). Closing either hides both until the page is loaded
 * again: kept in memory only, with no storage key, so every visit that still draws on the CPU says so once more.
 *
 * No React and no DOM: the verify scripts import this file.
 */
let dismissed = false;
const listeners = new Set<() => void>();

/** Whether the warning shows: a software renderer, and not closed on this page load */
export function softwareNoticeShown(gpuClass: GpuClass, closed: boolean): boolean {
  return gpuClass === "software" && !closed;
}

export function softwareNoticeDismissed(): boolean {
  return dismissed;
}

/** Closes every copy of the warning until the page loads again */
export function dismissSoftwareNotice(): void {
  if (dismissed) return;
  dismissed = true;
  for (const l of listeners) l();
}

export function subscribeSoftwareNotice(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => void listeners.delete(onChange);
}

/** A new page load (the verify scripts stand in for one) */
export function resetSoftwareNoticeForTest(): void {
  dismissed = false;
}
