/**
 * A car switched to on the title screen (the showroom) or in the first-run wizard, the two places that show the car
 * from outside: what is on screen until the new car's model is in.
 *
 * The old car used to be disposed at once. A ported car's model takes seconds to arrive, so the showroom stood empty
 * (or with a grey stand-in), and then the picture froze while the new car's shaders compiled (playtest: "an empty wall
 * for seconds"). Now the car on screen stays, exactly as it stood, with the new one hidden beside it in the scene,
 * until the new model is in: both change places in one frame, the frame that also queues the new car's compile, so
 * the picture that holds through the compile is still the old car's (drive-session.ts swapCarRig, releaseOutgoingCar).
 *
 * That is two cars' textures at once for a moment, so not where car models are kept light (car-memory.ts: phones,
 * tablets, headsets, the Xbox browser, a CPU renderer): there the old car goes first, as before, and the page's
 * "Preparing car" cover is up over the showroom until the new car has been drawn. Not on WebGPU either, for now: the
 * car's headlight spots hang on the car there, and hiding a car's lights changes the scene's light set (every lit
 * material built again); there too the old car goes first and the cover is up. The cover waits a moment before it
 * shows (SHOWROOM_COVER_DELAY_MS): a car from the cache is drawn before that, with no flash of a cover.
 *
 * No three.js and no DOM: the verify scripts import this file.
 */
export interface CarSwapContext {
  /** The app's phase when the car is switched */
  phase: string;
  /** Car models are kept light on this device (car-memory.ts lightCarMemory) */
  lightMemory: boolean;
  /** The WebGPU renderer draws this session */
  webgpu: boolean;
  /** The car on screen has its model in (a car that never arrived is nothing to keep up) */
  modelShown: boolean;
}

/** The phases that show the player's car from outside while it is picked: the title screen and the wizard */
export function showsPickedCar(phase: string): boolean {
  return phase === "title" || phase === "wizard";
}

/** The car on screen stays up while the new one loads: the showroom, a device with room for two, WebGL */
export function keepsOutgoingCar(c: CarSwapContext): boolean {
  return showsPickedCar(c.phase) && !c.lightMemory && !c.webgpu && c.modelShown;
}

export interface CarSwapWait {
  /** The new car's model is in */
  modelIn: boolean;
  phase: string;
  nowMs: number;
  /** When the wait is given up (the model never came) */
  untilMs: number;
}

/** The kept car goes and the new one shows: its model is in, the showroom was left, or it never came */
export function outgoingCarReleased(w: CarSwapWait): boolean {
  return w.modelIn || !showsPickedCar(w.phase) || w.nowMs >= w.untilMs;
}

/** How long a switch may take before the cover shows (ms): a car from the cache is drawn sooner */
export const SHOWROOM_COVER_DELAY_MS = 150;

/** The "Preparing car" cover is wanted over the showroom at a switch: only where the old car could not be kept */
export function showroomCarCoverOn(c: Pick<CarSwapContext, "phase" | "lightMemory" | "webgpu">): boolean {
  return showsPickedCar(c.phase) && (c.lightMemory || c.webgpu);
}

/** ... and shows once the switch has taken SHOWROOM_COVER_DELAY_MS */
export function showroomCarCoverShows(nowMs: number, fromMs: number): boolean {
  return nowMs - fromMs >= SHOWROOM_COVER_DELAY_MS;
}

/**
 * ... and comes down once a frame has drawn the new car (`drew`: nothing holds the picture, so its compile is done),
 * or the showroom was left (the drive's own cover takes over), or the model never came
 */
export function showroomCarCoverEnds(w: CarSwapWait & { drew: boolean }): boolean {
  return (w.modelIn && w.drew) || !showsPickedCar(w.phase) || w.nowMs >= w.untilMs;
}

/**
 * Which rig goes at a switch while another is already kept up (A on screen, B loading, now C picked): B, which was
 * never shown, goes at once; A stays. Never more than two cars at a time
 */
export function switchDisposes(keptAlready: boolean, keepNow: boolean): "current" | "none" {
  return keptAlready || !keepNow ? "current" : "none";
}
