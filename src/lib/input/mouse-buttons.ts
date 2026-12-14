/**
 * Mouse buttons (#291): with mouse steering on, the left button works the throttle and the right one the brake, the
 * way Live for Speed sets up a mouse; or, with the pedals elsewhere, the left button shifts down and the right one up.
 * The pedal buttons are keys to the car: drive-session.ts hands them to the throttle and brake keys' ramp (Throttle
 * rise, Brake rise) and pedal help, so a press rises over the same time a key's does.
 *
 * A button counts only when it goes down on the driving view itself (not on a HUD button or a menu) while the mouse
 * drives the car, and only until it is let go. A pause, another window, the free camera or the setting switched lets
 * go of it, and it counts again only on a fresh press: a Resume click never comes back as throttle.
 *
 * Pointer events, not mouse events: a second button pressed while one is down comes as a `pointermove` whose `button`
 * is the one that changed. The `pointerdown` is never cancelled, as that would stop the `mousemove` events mouse
 * steering reads; the `mousedown` is, so a held button sweeping across the HUD selects no text.
 */

/** What works the throttle and the brake while mouse steering is on: the keys (off), the pointer's height or the buttons */
export type MousePedalMode = "off" | "height" | "buttons";
export const MOUSE_PEDAL_MODES: readonly MousePedalMode[] = ["off", "height", "buttons"];
export const isMousePedalMode = (v: unknown): v is MousePedalMode =>
  typeof v === "string" && (MOUSE_PEDAL_MODES as readonly string[]).includes(v);

/** What the mouse's buttons do: nothing, the pedals, or the gear shifts */
export type MouseButtonUse = "none" | "pedals" | "shift";

/** The buttons' job with these settings: the pedals when they are on the buttons, otherwise the shifts if that is on */
export function mouseButtonUse(mouseSteer: boolean, pedals: { mode: MousePedalMode; buttonShift: boolean }): MouseButtonUse {
  if (!mouseSteer) return "none";
  if (pedals.mode === "buttons") return "pedals";
  return pedals.buttonShift ? "shift" : "none";
}

/** One frame of the buttons: the pedal keys held, the shifts pressed since the last frame */
export interface MouseButtonFrame {
  throttle: boolean;
  brake: boolean;
  shiftUp: boolean;
  shiftDown: boolean;
  /** A pedal button went down since the last frame (it takes the car back from the autopilot, as a pedal key does) */
  pedalPressed: boolean;
}

/** `MouseEvent.button` and the `MouseEvent.buttons` bits */
const LEFT = 0;
const RIGHT = 2;
const LEFT_BIT = 1;
const RIGHT_BIT = 2;

type Listenable = Pick<EventTarget, "addEventListener" | "removeEventListener">;

export class MouseButtons {
  /** Held since a press that counted */
  left = false;
  right = false;
  /** Presses since the last frame: a click shorter than a frame still shifts */
  private leftPresses = 0;
  private rightPresses = 0;
  /** The buttons' job as of the last frame, none while the mouse isn't driving: presses count only when it isn't */
  private use: MouseButtonUse = "none";
  /** A counted right press whose context menu is still to come (Windows opens it on the release) */
  private menuOwed = false;
  private readonly out: MouseButtonFrame = { throttle: false, brake: false, shiftUp: false, shiftDown: false, pedalPressed: false };

  /**
   * A pointer event from the mouse. `button`: the button that changed (`PointerEvent.button`; -1 for a plain move),
   * `buttons`: the ones down now (bitmask), `onView`: it landed on the driving view. Whatever isn't down any more is
   * let go, wherever the pointer is; a press counts only on the view while the mouse drives the car.
   */
  pointer(button: number, buttons: number, onView: boolean): void {
    if ((buttons & LEFT_BIT) === 0) this.left = false;
    if ((buttons & RIGHT_BIT) === 0) this.right = false;
    // A new right press: a menu still owed to an earlier one (released outside the window) is no longer coming
    if (button === RIGHT && (buttons & RIGHT_BIT) !== 0) this.menuOwed = false;
    if (this.use === "none" || !onView) return;
    if (button === LEFT && (buttons & LEFT_BIT) !== 0 && !this.left) {
      this.left = true;
      this.leftPresses++;
    } else if (button === RIGHT && (buttons & RIGHT_BIT) !== 0 && !this.right) {
      this.right = true;
      this.rightPresses++;
      this.menuOwed = true;
    }
  }

  /**
   * One frame. `use`: the buttons' job in the settings (mouseButtonUse); `live`: the car is being driven with the
   * mouse (not paused, no menu, no free camera). Not live lets go of both buttons. The object returned is reused.
   */
  frame(use: MouseButtonUse, live: boolean): MouseButtonFrame {
    const now = live ? use : "none";
    if (now !== this.use) {
      this.release();
      this.use = now;
    }
    const o = this.out;
    o.throttle = now === "pedals" && this.left;
    o.brake = now === "pedals" && this.right;
    o.shiftDown = now === "shift" && this.leftPresses > 0;
    o.shiftUp = now === "shift" && this.rightPresses > 0;
    o.pedalPressed = now === "pedals" && this.leftPresses + this.rightPresses > 0;
    this.leftPresses = this.rightPresses = 0;
    return o;
  }

  /** Whether `button` (`MouseEvent.button`) is held by a press that counted: its `mousedown` is the game's */
  holds(button: number): boolean {
    return (button === LEFT && this.left) || (button === RIGHT && this.right);
  }

  /** A context menu asked for: true to swallow it, while the mouse's buttons drive the car or for a right press they took */
  contextMenu(): boolean {
    const owed = this.menuOwed;
    this.menuOwed = false;
    return this.use !== "none" || owed;
  }

  /** Both buttons let go: they count again only on a fresh press */
  release(): void {
    this.left = this.right = false;
    this.leftPresses = this.rightPresses = 0;
  }

  /**
   * Listens for the mouse's buttons on the window: presses and releases, the `mousedown` and the context menu of a
   * press the game took, and a release when the window loses focus or the pointer lock goes. `isView`: whether an
   * event's target is the driving view. Returns the function that stops listening.
   */
  listen(win: Listenable, doc: Listenable & { readonly pointerLockElement?: Element | null }, isView: (target: EventTarget | null) => boolean): () => void {
    const onPointer = (e: Event) => {
      const p = e as PointerEvent;
      if (p.pointerType !== "mouse") return;
      // A cancelled pointer has let go of everything
      this.pointer(p.button, p.type === "pointercancel" ? 0 : p.buttons, isView(p.target));
    };
    // A held button's mousedown would start a text selection as the pointer sweeps across the HUD to steer
    const onMouseDown = (e: Event) => {
      if (this.holds((e as MouseEvent).button)) e.preventDefault();
    };
    const onContextMenu = (e: Event) => {
      if (this.contextMenu()) e.preventDefault();
    };
    // Its mouseup goes to another window
    const onBlur = () => this.release();
    const onPointerLock = () => {
      if (!doc.pointerLockElement) this.release();
    };
    const pointerTypes = ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const;
    for (const type of pointerTypes) win.addEventListener(type, onPointer);
    win.addEventListener("mousedown", onMouseDown);
    win.addEventListener("contextmenu", onContextMenu);
    win.addEventListener("blur", onBlur);
    doc.addEventListener("pointerlockchange", onPointerLock);
    return () => {
      for (const type of pointerTypes) win.removeEventListener(type, onPointer);
      win.removeEventListener("mousedown", onMouseDown);
      win.removeEventListener("contextmenu", onContextMenu);
      win.removeEventListener("blur", onBlur);
      doc.removeEventListener("pointerlockchange", onPointerLock);
    };
  }
}
