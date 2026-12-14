import { isXboxBrowser } from "@/lib/browser-support";
import { deviceGpuClass } from "@/lib/render/gpu-health";
import { mobileClassGpu } from "@/lib/vr/headset";

/**
 * Whether this browser can offer the Ultra preset: a desktop (no phone, tablet or standalone headset) whose browser
 * has WebGPU and hands out an adapter. Asking for an adapter is cheap and imports nothing of three's WebGPU build; the
 * answer is asked once per page and kept. Phones are never asked: Ultra is not for them, and some mobile drivers
 * stall on the request. The adapter asked for is a core one (the default feature level), so a GPU that only has
 * compatibility-mode WebGPU is not offered Ultra; the renderer refuses such a device too (webgpu-renderer.ts).
 */
let known: boolean | null = null;
let pending: Promise<boolean> | null = null;

const ADAPTER_TIMEOUT_MS = 3000;

/** The kept answer: true or false once asked, null before */
export function webgpuAdapterKnown(): boolean | null {
  return known;
}

/** Asks once (later calls share the answer); never throws */
export function probeWebGPU(): Promise<boolean> {
  if (known !== null) return Promise.resolve(known);
  if (pending) return pending;
  pending = (async () => {
    if (typeof navigator === "undefined" || mobileClassGpu() || isXboxBrowser() || deviceGpuClass() === "software") return false;
    const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
    if (!gpu || typeof gpu.requestAdapter !== "function") return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const adapter = await Promise.race([
        gpu.requestAdapter({ powerPreference: "high-performance" }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), ADAPTER_TIMEOUT_MS);
        }),
      ]);
      return adapter !== null;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  })().then((ok) => {
    known = ok;
    return ok;
  });
  return pending;
}
