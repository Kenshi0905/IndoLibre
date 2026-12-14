/**
 * The sound's unlock once the loading screen goes on by itself. A browser lets a page start audio only after a user
 * gesture: the loading screen's "Press any key" used to be that gesture. Now the loading screen leaves as soon as
 * everything is in, so:
 *  - a page that has had a gesture already (navigator.userActivation.hasBeenActive: the player clicked through the
 *    menus to a circuit switch, or pressed a key while it loaded) unlocks at once;
 *  - and, whatever happened there, the first key, click, tap or controller button anywhere unlocks it (again: the calls
 *    are idempotent), once that input carries the gesture (userActivation.isActive). A controller's button tries it
 *    too: where the browser counts the press as a gesture it unlocks there, and where it does not the listening goes
 *    on, and the next key, click or tap does it (as "Press any key" pressed with a pad did).
 * Nothing waits for the input: the player is in the menus meanwhile, without sound until then.
 */

/** navigator.userActivation, where the browser has it */
export interface ActivationState {
  hasBeenActive: boolean;
  isActive: boolean;
}

export function pageActivation(): ActivationState | null {
  if (typeof navigator === "undefined") return null;
  const ua = (navigator as Navigator & { userActivation?: ActivationState }).userActivation;
  return ua ? { hasBeenActive: ua.hasBeenActive, isActive: ua.isActive } : null;
}

/**
 * Whether the page may start audio now, without an input: it has had a user gesture. A browser without
 * navigator.userActivation (Safari before 16.4) is assumed not to allow it (the first input does it there)
 */
export function canUnlockNow(activation: ActivationState | null): boolean {
  return activation?.hasBeenActive === true;
}

export interface FirstInputUnlockOptions<Pad = unknown> {
  /** Starts the audio (the session's unlockAudio); called inside the input's handler */
  unlock: () => void;
  /** After the unlock, on a touch screen's tap: the old "Tap to continue" also took the tab full screen */
  onTap?: () => void;
  /** Whether an input now should be ignored (a GPU notice is up: its session is about to go) */
  ignore?: () => boolean;
  /** Where the keys and pointers are heard (window) */
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** The pads, polled a frame at a time, and whether one of them has a button newly pressed (padPressTracker) */
  pads?: () => readonly Pad[];
  padPressed?: (pads: readonly Pad[]) => boolean;
  activation?: () => ActivationState | null;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (id: number) => void;
  /** Called once the unlock has been done inside a gesture (the hint about sound can go) */
  onUnlocked?: () => void;
}

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS"]);

/**
 * Listens for the first input that carries a user gesture and unlocks the audio in it. Returns the disarm (also done
 * by itself once unlocked).
 */
export function armFirstInputUnlock<Pad>(opts: FirstInputUnlockOptions<Pad>): () => void {
  const activation = opts.activation ?? pageActivation;
  const raf = opts.requestFrame ?? ((cb: () => void) => requestAnimationFrame(cb));
  const caf = opts.cancelFrame ?? ((id: number) => cancelAnimationFrame(id));
  let armed = true;
  let frame = 0;
  const disarm = () => {
    if (!armed) return;
    armed = false;
    opts.target.removeEventListener("keydown", onKey as EventListener, true);
    opts.target.removeEventListener("pointerdown", onPointer as EventListener, true);
    opts.target.removeEventListener("pointerup", onPointer as EventListener, true);
    if (frame) caf(frame);
    frame = 0;
  };
  /**
   * The unlock, and done if this input carried the gesture. Where the browser cannot tell, a key, click or tap is
   * assumed to (they always are one), a controller's button is not: the listening goes on for one of those
   */
  const tryUnlock = (tap: boolean, pad = false) => {
    if (!armed || opts.ignore?.()) return;
    try {
      opts.unlock();
    } catch (err) {
      console.warn("Audio could not start on this input", err);
    }
    if (tap) opts.onTap?.();
    const a = activation();
    if (a === null ? !pad : a.isActive) {
      disarm();
      opts.onUnlocked?.();
    }
  };
  function onKey(e: KeyboardEvent) {
    if (e.repeat || MODIFIERS.has(e.key)) return;
    tryUnlock(false);
  }
  function onPointer(e: PointerEvent) {
    // A mouse gives the gesture on its press, a finger or a pen on its release (as the browser counts them)
    const mouse = e.pointerType === "mouse";
    if ((e.type === "pointerdown") !== mouse) return;
    tryUnlock(!mouse);
  }
  // Capture: heard before a menu's own handler stops it
  opts.target.addEventListener("keydown", onKey as EventListener, true);
  opts.target.addEventListener("pointerdown", onPointer as EventListener, true);
  opts.target.addEventListener("pointerup", onPointer as EventListener, true);
  if (opts.pads && opts.padPressed) {
    const pads = opts.pads;
    const pressed = opts.padPressed;
    const poll = () => {
      if (!armed) return;
      frame = raf(poll);
      const list = pads();
      if (pressed(list)) tryUnlock(false, true);
    };
    frame = raf(poll);
  }
  return disarm;
}
