/**
 * Leaving a content browser with a card picked but its main action never pressed (playtest: a player clicked a car,
 * went to the Circuit tab without pressing "Choose car", and drove a whole session in the old car believing it was
 * the new one).
 *
 * The browser remembers the card the player picked on purpose (a click, or Enter / Ⓐ on a card: `pendingPick`), not
 * the one the d-pad's focus merely passed over. When it goes away with a pick still pending, a browser that asked for
 * it (`ContentBrowser.onLeave`) is told, and decides what leaving means. For cars it means the pick is taken
 * (`carAppliedOnLeave`). The circuit browser does not ask: loading a circuit reloads the whole scene, which is not
 * something to start because a panel closed.
 *
 * No React: the verify scripts import this file.
 */

/** What happened to the pick */
export type PickEvent =
  /** A card picked on purpose: clicked, or Enter / Ⓐ on it */
  | { kind: "pick"; id: string }
  /** The main action ran (Choose car), by its button or a double click: nothing is pending any more */
  | { kind: "acted" }
  /** Ⓑ / Esc from the detail pane back to the card: the player stepped back from that pick */
  | { kind: "steppedBack" };

/** The pick still waiting for its main action after `event` (null: none) */
export function pendingPick(pending: string | null, event: PickEvent): string | null {
  return event.kind === "pick" ? event.id : null;
}

export interface CarLeaveView {
  /** The car the browser was left with (`pendingPick`) */
  pickedId: string | null;
  /** The car in use */
  currentId: string;
  /** The car cannot change now (an online race running): the browser says why instead of offering Choose car */
  locked: boolean;
  /** The picked car's vehicle model is allowed by the room's or the scheduled race's car rule (true with no rule) */
  allowed: boolean;
  /** The picked car is one the game has (a pick whose car left the list, a mod removed, is dropped) */
  known: boolean;
}

/**
 * Whether leaving the car browser takes the picked car: only where "Choose car" itself was on offer for it. A locked
 * car, one the room does not allow (its button would say Locked, or Leave race) or one that is gone keeps today's
 * behaviour: the pick is dropped
 */
export function carAppliedOnLeave(view: CarLeaveView): boolean {
  return view.pickedId !== null && view.pickedId !== view.currentId && view.known && !view.locked && view.allowed;
}
