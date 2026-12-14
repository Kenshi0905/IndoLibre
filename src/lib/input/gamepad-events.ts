import type { PadLike } from "./device-input";

/**
 * Controller input events (Settings > Controls > Controller, off by default). Chrome's event-driven gamepad input
 * (a DevTrial from Chrome 147, behind chrome://flags/#gamepad-raw-input-change-event, or an origin trial) fires an
 * event on the window for each input report a pad sends, carrying a snapshot of the pad as it was then. Polling with
 * navigator.getGamepads() reads the browser's last copy, which can trail the newest report.
 *
 * The game still reads its controllers once per frame (device-input.ts connectedPads, then the same mapping, dead zones
 * and edges as always): only where the axes and buttons come from changes. For each pad the newer of the polled pad and
 * the last event's snapshot wins, by their timestamps, so a frame never sees older values than polling would give; a
 * pad no event has spoken for yet, a browser without the events, or the setting off, is polled exactly as before.
 * Everything else about the pad (its id, mapping, rumble) is the polled pad's own.
 *
 * The explainer and the Blink intent spell the event differently, so both names are listened for. Never seen fire on
 * a browser this was tested in (Chromium 145 has neither): the merge is proved with injected events (verify-gamepad-events).
 */
export const GAMEPAD_EVENT_NAMES = ["gamepadrawinputchanged", "rawgamepadinputchange"] as const;

/** The pad state an event carries (a Gamepad snapshot) */
export interface PadSnapshot {
  readonly id: string;
  readonly index: number;
  readonly timestamp: number;
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly value: number; readonly pressed: boolean }[];
}

/** Maximum age (ms) of a cached raw gamepad snapshot without a newer event before falling back to polling */
export const GAMEPAD_SNAPSHOT_TTL_MS = 250;

/** Visibility event target (typically `document`) watched for tab hide events */
export interface VisibilityTargetLike extends EventTarget {
  readonly hidden?: boolean;
}

/** A polled pad: a Gamepad, or a stand-in (a WebHID pad) that has no timestamp */
type PolledPad = PadLike & { readonly timestamp?: number };

export class GamepadEventSource {
  private target: EventTarget | null = null;
  private visibilityTarget: VisibilityTargetLike | null = null;
  /** The newest snapshot per pad slot (Gamepad.index), along with its arrival time on `now()` */
  private readonly latest = new Map<number, { snap: PadSnapshot; receivedAt: number }>();
  /**
   * Per slot: the polled timestamp at the last read, and whether an event came since. A poll that moved on with no event
   * in between means the events stopped (focus, a trial ending) while the pad still reports: the snapshot is dropped
   * and the poll used, whatever the two timestamps say (nothing guarantees they share a clock)
   */
  private readonly lastPoll = new Map<number, { polledAt: number | undefined; eventSince: boolean }>();
  /** Events received since attached (diagnostics: whether the browser has them at all) */
  events = 0;

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly ttlMs: number = GAMEPAD_SNAPSHOT_TTL_MS
  ) {}

  private readonly onEvent = (e: Event) => {
    const pad = (e as Event & { gamepad?: PadSnapshot | null }).gamepad;
    if (!pad || typeof pad.index !== "number" || typeof pad.id !== "string" || !pad.axes || !pad.buttons) return;
    this.events++;
    const had = this.latest.get(pad.index);
    if (!had || !(had.snap.timestamp > pad.timestamp)) {
      this.latest.set(pad.index, { snap: pad, receivedAt: this.now() });
    }
    const seen = this.lastPoll.get(pad.index);
    if (seen) seen.eventSince = true;
  };
  private readonly onDisconnect = (e: Event) => {
    const index = (e as Event & { gamepad?: { index?: number } | null }).gamepad?.index;
    if (typeof index !== "number") return;
    this.latest.delete(index);
    this.lastPoll.delete(index);
  };
  private readonly onBlur = () => {
    this.clear();
  };
  private readonly onVisibilityChange = () => {
    if (this.visibilityTarget?.hidden !== false) this.clear();
  };

  /** Drops every cached snapshot and poll history (on focus loss, hidden tab, or detach) */
  clear(): void {
    this.latest.clear();
    this.lastPoll.clear();
  }

  /** Listens on `target` (the window) and `visibilityTarget` (default `document`), or stops with null */
  attach(target: EventTarget | null, visibilityTarget?: VisibilityTargetLike | null): void {
    const nextVisibility =
      target === null
        ? null
        : visibilityTarget !== undefined
          ? visibilityTarget
          : typeof document !== "undefined"
            ? document
            : null;
    if (target === this.target && nextVisibility === this.visibilityTarget) return;
    if (this.target) {
      for (const name of GAMEPAD_EVENT_NAMES) this.target.removeEventListener(name, this.onEvent);
      this.target.removeEventListener("gamepaddisconnected", this.onDisconnect);
      this.target.removeEventListener("blur", this.onBlur);
    }
    if (this.visibilityTarget) {
      this.visibilityTarget.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.clear();
    this.target = target;
    this.visibilityTarget = nextVisibility;
    if (target) {
      for (const name of GAMEPAD_EVENT_NAMES) target.addEventListener(name, this.onEvent);
      target.addEventListener("gamepaddisconnected", this.onDisconnect);
      target.addEventListener("blur", this.onBlur);
    }
    if (nextVisibility) {
      nextVisibility.addEventListener("visibilitychange", this.onVisibilityChange);
    }
  }

  get attached(): boolean {
    return this.target !== null;
  }

  /**
   * `pad` with the axes and buttons of the newest event snapshot for its slot, where that is the same device, fresh
   * within `ttlMs`, and newer than the polled state; else `pad` itself (the same object)
   */
  freshest<P extends PolledPad>(pad: P): P {
    if (!this.target) return pad;
    const polledTs = typeof pad.timestamp === "number" ? pad.timestamp : undefined;
    const seen = this.lastPoll.get(pad.index);
    const stalled = seen !== undefined && seen.polledAt !== polledTs && !seen.eventSince;
    if (seen) {
      seen.polledAt = polledTs;
      seen.eventSince = false;
    } else this.lastPoll.set(pad.index, { polledAt: polledTs, eventSince: false });
    if (stalled) this.latest.delete(pad.index);
    const entry = this.latest.get(pad.index);
    if (!entry) return pad;
    if (this.now() - entry.receivedAt > this.ttlMs) {
      this.latest.delete(pad.index);
      return pad;
    }
    const { snap } = entry;
    if (snap.id !== pad.id) return pad;
    const polledAt = polledTs ?? -Infinity;
    if (!(snap.timestamp > polledAt)) return pad;
    return {
      id: pad.id,
      index: pad.index,
      mapping: pad.mapping,
      connected: pad.connected,
      timestamp: snap.timestamp,
      axes: snap.axes,
      buttons: snap.buttons,
      vibrationActuator: (pad as { vibrationActuator?: unknown }).vibrationActuator,
    } as unknown as P;
  }
}

/** The page's one source, attached while the setting is on (setGamepadEvents) */
export const gamepadEvents = new GamepadEventSource();

/** Turns the events on or off for the page (the session, from the setting) */
export function setGamepadEvents(on: boolean): void {
  gamepadEvents.attach(on && typeof window !== "undefined" ? window : null);
}
