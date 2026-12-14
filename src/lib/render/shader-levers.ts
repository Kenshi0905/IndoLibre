/*
 * WebGL shader cost levers (perf/webgl-perf-6): each one leaves out work whose result the frame doesn't use (or, where
 * noted, trades a sub-pixel difference for it). Every lever has an address switch for A/B cost and look checks:
 * `?lever-<name>=off` keeps the shader as it was before it. Read once, at compile time (no recompile when it changes).
 *   shadow     the sun's shadow: lit pixels stop after the blocker search's first four taps; faces turned from the
 *              sun (and an unlit or shadowless key light) skip the lookup
 *   spot       the headlights' spot lights: the low beam's shape only inside the cone, the range and with the lamp on;
 *              the shading skipped for a spot light that lands nowhere on the pixel
 *   asphalt    the circuit's shaders: the venue map not read by day, Low's tree bump and trackside detail
 *              derivatives skipped (uniform branches)
 *   uniforms   OPT-IN (`?lever-uniforms=on`): the cars' per-draw dirt / wetness and lamp light (car-surface.ts,
 *              car-lamp-light.ts) forced into the shared materials' programs only where the previous draw had the same
 *              material with other values, not by a program reset round every draw: ~35 fewer resets a frame in a
 *              rain race, no frame-time gain on the M4 Max (x4); for timing on Windows D3D11
 *   carpbr     the car paint: a pixel too far for rain beads (most of every car beyond a few metres) skips the beads,
 *              rivulets and the air's ripple noise, and one past 45 m (or a paint without flakes) skips the flakes
 *   aniso      OPT-IN (`?lever-aniso=on`): the circuit's textures' anisotropic filtering capped by the quality
 *              (texture-anisotropy.ts): no gain on the M4 Max, a softer distant road on Low; for timing on a weak GPU
 *   floodform  the floodlights on the cars (flood-lights.ts): a block per lamp slot behind the count, not a loop
 *   wetform    the wet road's lamp streaks and beam sheen (asphalt-sheen.ts): a block per slot, not a loop
 *   prepass    (perf/webgl-perf-8) the circuit and the player's car drawn depth-only before the scene into High's MSAA
 *              buffer on an Apple GPU (depth-prepass.ts); `?lever-prepass=on` turns it on elsewhere too (WebGL), for
 *              timing on Windows
 *   ahead      (perf/webgl-perf-9) the loading draws each material whose programs have linked into small stand-ins of
 *              the view's and the probe's targets while the rest link (compile-slices.ts pipelinesBesideLinks), so the
 *              GPU's pipelines for them are built beside the links rather than after them, and on a first visit on to
 *              every material once they have (WebGL, parallel compile)
 *   firstuse   (perf/webgl-perf-9) the warm-up does its programs' first uses ahead of the probe's and the frame's draws,
 *              each before any draw is queued (a first use waits for the GPU process: behind a draw, for its pipelines)
 *
 * Look options for the owner (perf/webgl-perf-8), all OPT-IN (`?lever-<name>=on`), each changing the picture a little
 * for frame time on High:
 *   msaa2        High's scene buffer takes 2x MSAA instead of 4x on an Apple GPU (WebGL)
 *   flood2       High's floodlights on the cars: the 2 nearest lamps instead of 4
 *   floodplayer  the floodlights light the player's car alone; the other cars keep the lamps' pools
 *   probe4x      (perf/webgl-perf-9) the reflection probe films at 4x MSAA on High (WebGL), as the view draws: its GPU
 *              pipelines are the view's (built once, not twice, on a first visit); its faces come out antialiased
 */

export type ShaderLever = "shadow" | "spot" | "asphalt" | "uniforms" | "carpbr" | "aniso" | "floodform" | "wetform" | "prepass" | "ahead" | "firstuse" | "msaa2" | "flood2" | "floodplayer" | "probe4x";

const cache = new Map<ShaderLever, boolean>();

/** An opt-in lever's switch: off unless `?lever-<name>=on` */
export function leverOptIn(name: ShaderLever): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get(`lever-${name}`) === "on";
}

/** A lever's address switch: on unless `?lever-<name>=off` */
export function leverOn(name: ShaderLever): boolean {
  let on = cache.get(name);
  if (on === undefined) {
    on = typeof window === "undefined" || new URLSearchParams(window.location.search).get(`lever-${name}`) !== "off";
    cache.set(name, on);
  }
  return on;
}
