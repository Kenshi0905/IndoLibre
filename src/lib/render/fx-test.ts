/**
 * `?profile&fxtest=smoke,gravel,sparks,flames,steam`: forces the player's car to throw an effect whatever it is
 * doing, so a headless run (chase camera on autopilot) can screenshot and measure it on either renderer. Visual only:
 * the effects' emitters read it, nothing the car does changes. Without `?profile` it is always off.
 *
 * Off-track debris (offtrack-debris.ts): `gravel`, `grass` or `paved` runs the player's wheels on that ground, `slide`
 * spins and slides its rear wheels, `aigravel` / `aigrass` runs the AI cars' wheels on that ground.
 */
let wanted: Set<string> | null = null;

export function fxTest(name: string): boolean {
  if (wanted === null) {
    if (typeof window === "undefined") return false;
    const q = new URLSearchParams(window.location.search);
    wanted = new Set(q.has("profile") ? (q.get("fxtest") ?? "").split(",").filter(Boolean) : []);
  }
  return wanted.has(name);
}
