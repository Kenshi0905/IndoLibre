/**
 * Where the simulation runs: in a Web Worker (what ships), where a frame that takes long to draw no longer stalls the
 * car, or on the page's own thread. The worker drives the player's own car in practice and online and runs AI races,
 * the whole field with it, on every device: a steering wheel's car, and every car online, in lockstep with the frames
 * (the page's car to the bit, a wheel's force feedback sent to the bridge from there), except one whose force WebHID
 * plays. The page keeps an online room's own work (its race control, its AI cars, contact with the other cars), and
 * everything when the worker cannot start. `?sim=main` in the address keeps the whole simulation on the page and
 * `?sim=worker` undoes that; the choice is kept for the browser.
 */
export type SimMode = "main" | "worker";

const STORAGE_KEY = "librecorsa.simMode";

export function simMode(): SimMode {
  if (typeof window === "undefined" || typeof Worker === "undefined") return "main";
  const sim = new URLSearchParams(window.location.search).get("sim");
  const fromUrl = sim === "worker" || sim === "main" ? sim : null;
  try {
    if (fromUrl) localStorage.setItem(STORAGE_KEY, fromUrl);
    return localStorage.getItem(STORAGE_KEY) === "main" ? "main" : "worker";
  } catch {
    // Storage blocked: the address still decides for this visit
    return fromUrl ?? "worker";
  }
}
