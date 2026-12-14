/**
 * What the HUD says while the car ignores the player's steering and pedals for a reason they may not have chosen
 * (#432: "the wheel stops steering after pressing another button"): the free camera (its key flies the camera, and the
 * wheel, the pad and the pedals are not read for the car) and the autopilot (the car drives itself). Each names the
 * control that hands the car back on the device the player drives with. `InputOffNotice.tsx` draws it.
 *
 * Not said: the pause menu, the seat panel and a replay take the car too, each under a screen of its own; the cool-down
 * lap's autopilot after the flag is the game's, not a switch the player can have pressed.
 */

export type InputOffDevice = "keyboard" | "controller" | "wheel" | "touch";

export interface InputOffState {
  /** The camera shown ("free" is the free camera) */
  cameraMode: string;
  /** The autopilot has the car */
  autopilot: boolean;
  /** The player's own drive: no replay, not watching a race */
  own: boolean;
  /** Past the player's own flag in a race: the autopilot of the cool-down lap */
  flagged: boolean;
  /** What the player drove with last; undefined before any input */
  device: InputOffDevice | undefined;
  /** The keys bound, as printed; "—" or empty for none */
  freeCameraKey?: string;
  autopilotKey?: string;
  /** The free camera's button on the controller or the wheel, as printed; null for none (the default) */
  freeCameraButton?: Partial<Record<"controller" | "wheel", string | null>>;
}

/** How the car comes back: a key or a button to press, a pedal to press, or (nothing bound) the pause menu's switch */
export type InputOffControl = { kind: "key" | "button"; label: string } | { kind: "pedal" } | { kind: "menu" };

export interface InputOffNotice {
  reason: "freeCamera" | "autopilot";
  control: InputOffControl;
}

const bound = (label: string | null | undefined): label is string => typeof label === "string" && label !== "" && label !== "—";

/** The notice to show now, or null: the free camera first (it takes the steering and the pedals whatever drives the car) */
export function inputOffNotice(s: InputOffState): InputOffNotice | null {
  if (!s.own) return null;
  if (s.cameraMode === "free") {
    const button = s.device === "controller" || s.device === "wheel" ? s.freeCameraButton?.[s.device] : null;
    if (bound(button)) return { reason: "freeCamera", control: { kind: "button", label: button } };
    // A wheel or a pad with no button for it (none has one by default) is told the key: the keyboard is beside it
    if (bound(s.freeCameraKey) && s.device !== "touch") return { reason: "freeCamera", control: { kind: "key", label: s.freeCameraKey } };
    return { reason: "freeCamera", control: { kind: "menu" } };
  }
  if (s.autopilot && !s.flagged) {
    // A pedal takes the car back on a wheel, a pad or the touch pedals (the rim does not: its force feedback turns it);
    // on the keyboard any driving key does, and the autopilot's own key
    if (s.device === "wheel" || s.device === "controller" || s.device === "touch") return { reason: "autopilot", control: { kind: "pedal" } };
    if (bound(s.autopilotKey)) return { reason: "autopilot", control: { kind: "key", label: s.autopilotKey } };
    return { reason: "autopilot", control: { kind: "pedal" } };
  }
  return null;
}
