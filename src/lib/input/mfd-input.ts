/*
 * MFD dial button auto-repeat (TC, ABS, brake bias, diff, engine map, ERS), kept apart from the drive loop so the
 * checks can test it frame by frame (scripts/verify/verify-input.ts).
 *
 * Driven strictly by resolved PadAction bindings from DeviceInputReader (never raw button indices), so steering
 * wheel shift paddles on buttons 12–15 (such as Moza R3 ES/ES-X rims) cannot touch MFD dials unless explicitly bound.
 *
 * Also the MFD button's tap and hold (`MfdPageButton`); what the D-pad does on each tab is mfd-tabs.ts.
 */
import type { TireCompound } from "@/types/f1";
import type { PadAction } from "./bindings";

export const MFD_DIAL_ACTIONS = ["mfdUp", "mfdDown", "mfdPrev", "mfdNext"] as const;
export type MfdDialAction = (typeof MFD_DIAL_ACTIONS)[number];

const MFD_DIAL_ACTION_SET: ReadonlySet<PadAction> = new Set(MFD_DIAL_ACTIONS);

export function isMfdDialAction(action: PadAction): action is MfdDialAction {
  return MFD_DIAL_ACTION_SET.has(action);
}

/** Delay before a held MFD dial button starts repeating (ms) */
export const MFD_REPEAT_DELAY_MS = 320;
/** Interval between repeated MFD dial steps while held (ms) */
export const MFD_REPEAT_RATE_MS = 95;

/** Tracks rising-edge + hold-to-repeat timing for bound MFD dial actions */
export class MfdRepeatController {
  private repeatAt = new Map<MfdDialAction, number>();

  /**
   * One frame: `pressed` and `held` come from DeviceInputReader; `active` is true while driving live.
   * When inactive (menus, paused, seat panel, replay), timers clear so a button held through a menu never fires.
   */
  update(
    pressed: ReadonlySet<PadAction>,
    held: ReadonlySet<PadAction> | undefined,
    nowMs: number,
    active: boolean,
  ): MfdDialAction[] {
    if (!active) {
      this.repeatAt.clear();
      return [];
    }
    const fired: MfdDialAction[] = [];
    for (const action of MFD_DIAL_ACTIONS) {
      if (pressed.has(action)) {
        fired.push(action);
        if (held?.has(action)) this.repeatAt.set(action, nowMs + MFD_REPEAT_DELAY_MS);
        else this.repeatAt.delete(action);
        continue;
      }
      if (!held?.has(action)) {
        this.repeatAt.delete(action);
        continue;
      }
      const nextAt = this.repeatAt.get(action);
      if (nextAt !== undefined && nowMs >= nextAt) {
        fired.push(action);
        this.repeatAt.set(action, nowMs + MFD_REPEAT_RATE_MS);
      }
    }
    return fired;
  }
}

/** The Pit page's compounds, left to right, for a car with the usual five (a car's own: `PitTelemetry.compounds`) */
export const PIT_COMPOUNDS: readonly TireCompound[] = ["soft", "medium", "hard", "intermediate", "wet"];

/**
 * The MFD button as the F1 games use theirs: a tap walks the MFD's tabs (on release), held for `MFD_HOLD_MS` it opens
 * or closes the MFD instead. Strictly by the resolved `mfdPage` binding, so whatever the player bound works this way.
 */
export const MFD_HOLD_MS = 450;

export class MfdPageButton {
  private downAt: number | null = null;

  /** One frame: returns "page" for a tap, "toggle" for a hold, else null. Inactive (menus, a replay), it forgets the press */
  update(pressed: boolean, held: boolean, nowMs: number, active: boolean): "page" | "toggle" | null {
    if (!active) {
      this.downAt = null;
      return null;
    }
    if (pressed) {
      this.downAt = nowMs;
      return null;
    }
    if (this.downAt === null) return null;
    if (!held) {
      this.downAt = null;
      return "page";
    }
    if (nowMs - this.downAt >= MFD_HOLD_MS) {
      this.downAt = null;
      return "toggle";
    }
    return null;
  }
}
