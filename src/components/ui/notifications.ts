import type React from "react";
import type { PadButtonName } from "./prompts/PadGlyph";

/*
 * The notification store (docs/DESIGN.md "Notifications and prompts"): one queue for status toasts, notices and
 * one-time prompts, with slots, priorities, dedupe and timing. Plain TypeScript, so the session and other non-React
 * code can call `notify()`; React reads it through `useNotifications` and draws it with `NotificationCentre`.
 *
 * Nothing runs while idle: one timer for the soonest thing due (an expiry, a stale wait, a slot freeing up) and a
 * `visibilitychange` listener, both only while the store holds something. Nothing is spent unseen: a message's time
 * runs only while its place is drawn (`attach`), the page is in view and nothing covers it. Safe to import on the server: no window,
 * document or storage is touched until something is shown.
 */

/** What a message means, by icon and hairline (never by fill): the semantic tokens follow the colour-blind palettes */
export type NotificationTone = "neutral" | "info" | "success" | "caution" | "danger";
/** `urgent` jumps a full queue; `low` never displaces anything and is dropped when it goes stale */
export type NotificationPriority = "low" | "normal" | "urgent";
/** `top`: status toasts; `bottom`: one prompt at a time; any other name is a slot a host draws in its own container */
export type NotificationSlotName = "top" | "bottom" | (string & {});
/** How it went: the timer, the player (close, Esc, Back), an action, a swipe, a newer one taking its place, ... */
export type DismissReason = "timeout" | "user" | "action" | "swipe" | "replaced" | "stale" | "program";

export interface NotificationAction {
  label: string;
  /**
   * Runs inside the press itself (a pointer click, Enter, pad A), so it keeps the press's user activation: WebHID's
   * `requestDevice` and fullscreen need that
   */
  onPress: () => void;
  /** Default: the first action `secondary` in a toast and `primary` in a prompt, the second `ghost` */
  variant?: "primary" | "secondary" | "ghost";
  /** Stays up after the press (default: the press dismisses it, as "action") */
  keepOpen?: boolean;
}

/** A key cap or pad glyph shown in a prompt, following the input in use ("Hold [C]" / "Hold [Y]") */
export interface InputHintSpec {
  /** Keys as text ("C", "Alt + N", "← →"); letters name physical keys and show as printed on this keyboard */
  keys?: string;
  /** The pad button for the same thing */
  pad?: PadButtonName;
  /** A verb before the glyph ("Hold") */
  label?: string;
}

export interface NotificationInput {
  /** A stable id: notifying again with an id that is still up updates it in place (a download's progress) */
  id?: string;
  /**
   * Dedupe: firing again while one with this key is up or waiting refreshes it in place instead of stacking: its timer
   * restarts, it counts (×2), and what changed is taken (a repeat at urgent moves a waiting one up the queue)
   */
  key?: string;
  /** After one with this key has gone, firing it again within this long (ms) is dropped (a low frame rate repeating) */
  cooldownMs?: number;
  slot?: NotificationSlotName;
  tone?: NotificationTone;
  priority?: NotificationPriority;
  title: React.ReactNode;
  /** A second line, quieter */
  detail?: React.ReactNode;
  /** Replaces the tone's own icon (an `<Icon>`) */
  icon?: React.ReactNode;
  /** 0..1, or `"indeterminate"` for work with no measure yet */
  progress?: number | "indeterminate" | null;
  /** Up to two (a third is ignored): "Cap to 30 fps", "Not now" */
  actions?: readonly NotificationAction[];
  /** Key cap or pad glyph hint (prompts) */
  hint?: InputHintSpec;
  /** ms on screen (the timer runs only while it shows and nothing holds it); `null` stays until dismissed */
  duration?: number | null;
  /** ms it may wait in a queue before it is dropped as stale (default: 10 s for low priority, else no limit) */
  ttl?: number | null;
  /**
   * May show while driving (`setQuiet(true)`): compact, in the top slot, without its actions. Default: a top-slot
   * message with no actions that is not low priority. A prompt held back meanwhile shows once the drive is paused.
   */
  driving?: boolean;
  /** A close button, or "Not now" on a prompt (default: on for a prompt, and for a toast nothing else would end) */
  dismissible?: boolean;
  /**
   * Shown once on this device: a localStorage key (`onceSeen`). `when: "dismissed"` (default) marks it as the player
   * ends it (close, Esc, a swipe or an action); `"shown"` once it has been in view (it goes by itself and is not offered
   * again). The key also dedupes: firing it again while it is up or waiting (an effect run twice) adds nothing. Where
   * storage is unavailable (private browsing) it holds for the session.
   */
  once?: string | { key: string; when?: "dismissed" | "shown" };
  onDismiss?: (reason: DismissReason) => void;
  /** What a screen reader says, when the title is not plain text */
  announce?: string;
}

/** One message as the renderer reads it: immutable, replaced whenever it changes */
export interface NotificationItem {
  readonly id: string;
  readonly key: string | null;
  /** The slot it asked for */
  readonly slot: NotificationSlotName;
  /** Where it is drawn now: a driving-friendly prompt moves to the top while quiet */
  readonly place: NotificationSlotName;
  readonly tone: NotificationTone;
  readonly priority: NotificationPriority;
  readonly title: React.ReactNode;
  readonly detail: React.ReactNode;
  readonly icon: React.ReactNode;
  readonly progress: number | "indeterminate" | null;
  readonly actions: readonly NotificationAction[];
  readonly hint: InputHintSpec | null;
  readonly dismissible: boolean;
  readonly driving: boolean;
  readonly announce: string | null;
  readonly status: "shown" | "waiting";
  /** Times it has fired while up (dedupe) */
  readonly count: number;
  /** Bumped when its title changes, so the renderer announces it again (never on a timer, a detail or progress tick) */
  readonly said: number;
  /** Order it came to the front in: the stack draws the highest first */
  readonly order: number;
  /** Its timer: the whole run (ms), what was left (ms) as of `at`, and whether it is counting down now */
  readonly total: number | null;
  readonly left: number | null;
  readonly running: boolean;
}

export interface NotificationSnapshot {
  readonly version: number;
  /** Everything up or waiting, oldest first */
  readonly items: readonly NotificationItem[];
  readonly quiet: boolean;
  readonly covered: boolean;
}

export interface SlotConfig {
  /** How many show at once */
  max: number;
  /** While quiet (driving) */
  quietMax: number;
  /** `stack`: a newer message retires the oldest once it has been seen; `queue`: one at a time, the rest wait */
  kind: "stack" | "queue";
}

/** The clock and timers the store runs on (a test passes its own) */
export interface NotificationClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** The page is hidden (another tab, a minimised window): timers hold */
  hidden(): boolean;
  /** Calls back when that changes; returns the unsubscribe */
  onHiddenChange(fn: () => void): () => void;
}

/** Ms a status toast stays by tone; long words get longer (READ_MS_PER_CHAR) */
export const TONE_DURATION_MS: Record<NotificationTone, number> = {
  neutral: 4000,
  info: 4000,
  success: 3000,
  caution: 6000,
  danger: 8000,
};
/** A message with something to press stays at least this long */
const ACTION_MIN_MS = 8000;
/** About 15 characters a second, on top of a base, for text that runs long */
const READ_BASE_MS = 1500;
const READ_MS_PER_CHAR = 65;
const READ_MAX_MS = 12000;
/** A timer that resumes (the pointer left, the tab came back) has at least this long left, so nothing vanishes at once */
export const RESUME_MIN_MS = 1200;
/** A shown toast is retired for a newer one only once it has been on screen this long */
export const MIN_SEEN_MS = 1500;
/** A low-priority message waits this long at most */
const LOW_TTL_MS = 10000;
/** At most this many actions */
const MAX_ACTIONS = 2;
/** Ended keys are remembered at least this long, or their own cooldown if longer (cooldowns) */
const COOLDOWN_KEEP_MS = 10 * 60 * 1000;

const DEFAULT_SLOTS: Record<string, SlotConfig> = {
  top: { max: 3, quietMax: 2, kind: "stack" },
  bottom: { max: 1, quietMax: 1, kind: "queue" },
};
const OTHER_SLOT: SlotConfig = { max: 3, quietMax: 2, kind: "stack" };

const RANK: Record<NotificationPriority, number> = { low: 0, normal: 1, urgent: 2 };

/* ---- Shown once: the caller's own "don't show again" ------------------------------------------------------------ */

/** Keys seen this session: storage can be missing or refuse (a private window), and a tip still shows only once */
const seenHere = new Set<string>();

/** The player has seen (or dismissed) the message kept under `key` on this device, or in this session */
export function onceSeen(key: string): boolean {
  if (seenHere.has(key)) return true;
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
/** Remembers it on this device (storage unavailable: for this session only, so it is offered again next visit) */
export function markOnceSeen(key: string): void {
  seenHere.add(key);
  try {
    localStorage.setItem(key, "1");
  } catch {
    // Storage unavailable: remembered for this session
  }
}
/** Forgets it (a "show tips again" setting) */
export function clearOnceSeen(key: string): void {
  seenHere.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing to forget
  }
}

const onceKeyOf = (input: NotificationInput): string | undefined => (typeof input.once === "string" ? input.once : input.once?.key);
const onceWhenOf = (input: NotificationInput): "dismissed" | "shown" =>
  typeof input.once === "string" ? "dismissed" : (input.once?.when ?? "dismissed");
/** What makes two messages the same one: their `key`, else their shown-once key (an effect that runs twice) */
const dedupeKeyOf = (input: NotificationInput): string | undefined => {
  if (input.key) return input.key;
  const once = onceKeyOf(input);
  return once ? `\u0000once:${once}` : undefined;
};

/* ---- The store ---------------------------------------------------------------------------------------------- */

interface Rec {
  id: string;
  seq: number;
  input: NotificationInput;
  slot: NotificationSlotName;
  tone: NotificationTone;
  priority: NotificationPriority;
  driving: boolean;
  status: "shown" | "waiting";
  /** Displaced by an urgent one: it goes back first among its equals */
  deferred: boolean;
  count: number;
  said: number;
  order: number;
  total: number | null;
  left: number | null;
  /** When `left` was last measured */
  at: number;
  running: boolean;
  /** Time on screen while it could be seen (for MIN_SEEN_MS), and since when it is counting */
  seen: number;
  seenSince: number | null;
  /** Its shown-once key is marked (`when: "shown"`): the first moment it could actually be seen */
  onceMarked: boolean;
  queuedAt: number;
  ttl: number | null;
  view: NotificationItem | null;
}

const textOf = (node: React.ReactNode): string =>
  typeof node === "string" ? node : typeof node === "number" ? String(node) : "";

/** The default run for a message: by tone, longer for long words, at least ACTION_MIN_MS with something to press */
export function defaultDuration(input: Pick<NotificationInput, "tone" | "title" | "detail" | "actions" | "slot">): number | null {
  // A prompt stays until it is answered unless it says otherwise
  if ((input.slot ?? "top") === "bottom") return null;
  const base = TONE_DURATION_MS[input.tone ?? "neutral"];
  const chars = textOf(input.title).length + textOf(input.detail).length;
  const reading = Math.min(READ_MAX_MS, READ_BASE_MS + chars * READ_MS_PER_CHAR);
  const withActions = input.actions?.length ? ACTION_MIN_MS : 0;
  return Math.max(base, reading, withActions);
}

const browserClock = (): NotificationClock => ({
  now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  onHiddenChange: (fn) => {
    if (typeof document === "undefined") return () => {};
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  },
});

const EMPTY: NotificationSnapshot = Object.freeze({ version: 0, items: Object.freeze([]) as readonly NotificationItem[], quiet: false, covered: false });

/** Who claims quiet or covered when the caller names nobody */
const ANYONE = Symbol("lc-notifications-anyone");

const devWarn = (message: string) => {
  if (typeof process !== "undefined" && process.env.NODE_ENV === "production") return;
  console.warn(`[notifications] ${message}`);
};

export interface NotificationStore {
  /** Shows a message (or queues it); returns its id, or null when it was dropped (shown once already, cooling down) */
  notify(input: NotificationInput): string | null;
  /** Changes one in place: its words, progress, actions, tone, priority, slot. A new `duration` restarts its timer */
  update(id: string, patch: Partial<NotificationInput>): void;
  dismiss(id: string, reason?: DismissReason): void;
  /** Every message, or every one in a slot */
  dismissAll(slot?: NotificationSlotName, reason?: DismissReason): void;
  /** Holds a slot's timers (the pointer on the stack, the cursor in it); call the function returned to let go */
  hold(slot: NotificationSlotName): () => void;
  /**
   * A renderer draws this place (the centre its top and bottom, a host its own slot); call the function returned when
   * it goes. A place nobody draws is as good as covered: its messages wait there unseen, their timers held, and nothing
   * is spent (a shown-once tip is not marked) until something draws them
   */
  attach(place: NotificationSlotName): () => void;
  /** Driving: compact, top slot only, no actions, no low-priority messages. Quiet while any `source` says so */
  setQuiet(quiet: boolean, source?: unknown): void;
  /** Something covers the messages (a loading screen): every timer holds. Covered while any `source` says so */
  setCovered(covered: boolean, source?: unknown): void;
  /** Changes a slot's size or kind; call the function returned to put back what it was */
  configureSlot(slot: NotificationSlotName, config: Partial<SlotConfig>): () => void;
  get(id: string): NotificationItem | null;
  subscribe(listener: () => void): () => void;
  getSnapshot(): NotificationSnapshot;
  getServerSnapshot(): NotificationSnapshot;
  /** Drops everything without callbacks and stops its timer (a screen that owned it unmounts) */
  reset(): void;
}

export function createNotificationStore(options: { clock?: NotificationClock; slots?: Record<string, Partial<SlotConfig>> } = {}): NotificationStore {
  const clock = options.clock ?? browserClock();
  const slots = new Map<string, SlotConfig>(Object.entries(DEFAULT_SLOTS).map(([k, v]) => [k, { ...v }]));
  for (const [k, v] of Object.entries(options.slots ?? {})) slots.set(k, { ...(slots.get(k) ?? OTHER_SLOT), ...v });

  const recs: Rec[] = [];
  /** Keys that ended: when, and how long a cooldown may still ask about them */
  const ended = new Map<string, { at: number; keep: number }>();
  /** Holds by slot, one token each, so a release from before a reset never lets go of a later hold */
  const holds = new Map<string, Set<object>>();
  /** Renderers by place */
  const drawn = new Map<string, number>();
  const quietBy = new Set<unknown>();
  const coverBy = new Set<unknown>();
  const listeners = new Set<() => void>();
  let seq = 0;
  let order = 0;
  let quiet = false;
  let covered = false;
  let hiddenNow = false;
  let timer: unknown = null;
  let unwatchHidden: (() => void) | null = null;
  let snapshot: NotificationSnapshot = EMPTY;
  let version = 0;
  let emitting = false;

  const configOf = (slot: string): SlotConfig => slots.get(slot) ?? OTHER_SLOT;
  const placeOf = (r: Rec): NotificationSlotName => (quiet && r.slot === "bottom" && r.driving ? "top" : r.slot);
  const allowed = (r: Rec): boolean => !quiet || r.driving;
  /** Something could see this place now: the page is in view, nothing covers it, and something draws it */
  const visibleAt = (place: string) => !hiddenNow && !covered && (drawn.get(place) ?? 0) > 0;
  const heldAt = (place: string) => (holds.get(place)?.size ?? 0) > 0;
  /** A shown message counts down when nothing holds it: not unseen (hidden, covered, undrawn), not its slot held */
  const shouldRun = (r: Rec): boolean => r.status === "shown" && r.total !== null && visibleAt(placeOf(r)) && !heldAt(placeOf(r));

  /** Brings every clock up to `now`: what is left, and time seen */
  function settle(now: number): void {
    for (const r of recs) {
      if (r.running && r.left !== null) r.left = Math.max(0, r.left - (now - r.at));
      r.at = now;
      if (r.seenSince !== null) {
        r.seen += now - r.seenSince;
        r.seenSince = now;
      }
    }
  }

  /** Starts or stops each clock as the conditions now say; a timer resuming keeps RESUME_MIN_MS at least */
  function retime(now: number): void {
    for (const r of recs) {
      const run = shouldRun(r);
      if (run && !r.running && r.left !== null && r.left < RESUME_MIN_MS && r.left < (r.total ?? 0)) {
        r.left = Math.min(r.total ?? RESUME_MIN_MS, RESUME_MIN_MS);
      }
      if (run !== r.running) {
        r.running = run;
        r.at = now;
        r.view = null;
      }
      const seeing = r.status === "shown" && visibleAt(placeOf(r));
      if (seeing && r.seenSince === null) r.seenSince = now;
      else if (!seeing && r.seenSince !== null) {
        r.seen += now - r.seenSince;
        r.seenSince = null;
      }
      // Shown once as it shows: the first moment it can actually be seen, never while nothing draws it
      if (seeing && !r.onceMarked && onceWhenOf(r.input) === "shown") {
        const key = onceKeyOf(r.input);
        if (key) markOnceSeen(key);
        r.onceMarked = true;
      }
    }
  }

  const visibleFor = (r: Rec, now: number) => r.seen + (r.seenSince !== null ? now - r.seenSince : 0);

  function show(r: Rec, now: number): void {
    r.status = "shown";
    r.deferred = false;
    r.order = ++order;
    r.at = now;
    r.view = null;
  }

  function park(r: Rec, now: number): void {
    r.status = "waiting";
    r.deferred = true;
    r.running = false;
    r.queuedAt = now;
    r.view = null;
  }

  /** The order a slot's waiting messages get in: urgent first, a displaced one before its equals, then oldest */
  const byPriority = (a: Rec, b: Rec) =>
    RANK[b.priority] - RANK[a.priority] || Number(b.deferred) - Number(a.deferred) || a.seq - b.seq;

  /** Lets waiting messages in where there is room, or where they may displace one; returns when to look again */
  function admit(now: number): number | null {
    let recheck: number | null = null;
    // Messages that may not show now (quiet) go back to waiting, their timers held
    for (const r of recs) if (r.status === "shown" && !allowed(r)) park(r, now);
    // A waiting shown-once message the player has seen meanwhile (a twin, another tab) is not offered after all. Not one
    // that marked its key itself as it showed (`when: "shown"`) and was parked since (a drive, an urgent message): it is
    // the one seen, and comes back
    for (const r of [...recs]) {
      const once = onceKeyOf(r.input);
      if (r.status === "waiting" && !r.onceMarked && once && onceSeen(once)) end(r, "stale", now);
    }
    const places = new Set(recs.map(placeOf));
    for (const place of places) {
      const cfg = configOf(place);
      const max = quiet ? cfg.quietMax : cfg.max;
      const shown = recs.filter((r) => r.status === "shown" && placeOf(r) === place).sort((a, b) => a.order - b.order);
      // More shown than there is room for now (quiet came on, a slot was made smaller): the lowest and oldest give
      // way, a timed one already read ends, any other waits for its turn again
      while (shown.length > Math.max(0, max)) {
        const out = [...shown].sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.order - b.order)[0];
        shown.splice(shown.indexOf(out), 1);
        if (cfg.kind === "stack" && out.total !== null && visibleFor(out, now) >= MIN_SEEN_MS) end(out, "replaced", now);
        else park(out, now);
      }
      const waiting = recs.filter((r) => r.status === "waiting" && placeOf(r) === place && allowed(r)).sort(byPriority);
      for (const w of waiting) {
        if (shown.length < max) {
          show(w, now);
          shown.push(w);
          continue;
        }
        if (w.priority === "low") continue;
        // Nothing is swapped out from under the pointer or the cursor: only an urgent message takes a held place
        if (w.priority !== "urgent" && heldAt(place)) continue;
        // Who could make room: the oldest shown message of lower or equal rank that has a timer (a persistent one
        // stays until answered); an urgent newcomer takes the place of any non-urgent one at once
        const candidates = shown.filter((s) =>
          w.priority === "urgent" ? s.priority !== "urgent" : cfg.kind === "stack" && s.total !== null && RANK[s.priority] <= RANK[w.priority],
        );
        let victim: Rec | undefined;
        for (const c of candidates) {
          if (w.priority === "urgent" || visibleFor(c, now) >= MIN_SEEN_MS) {
            victim = c;
            break;
          }
          // Not seen long enough yet: look again when it has been
          if (visibleAt(place)) {
            const at = now + (MIN_SEEN_MS - visibleFor(c, now));
            recheck = recheck === null ? at : Math.min(recheck, at);
          }
        }
        if (!victim) continue;
        shown.splice(shown.indexOf(victim), 1);
        if (cfg.kind === "queue" || victim.total === null) park(victim, now);
        else end(victim, "replaced", now);
        show(w, now);
        shown.push(w);
      }
    }
    return recheck;
  }

  /** Ended keys past any cooldown that could still ask about them are forgotten */
  function prune(now: number): void {
    for (const [k, e] of ended) if (now - e.at > e.keep) ended.delete(k);
  }

  /** Takes a message out, remembering its key for cooldowns, and tells its owner */
  function end(r: Rec, reason: DismissReason, now: number): void {
    const i = recs.indexOf(r);
    if (i >= 0) recs.splice(i, 1);
    prune(now);
    const key = dedupeKeyOf(r.input);
    if (key) ended.set(key, { at: now, keep: Math.max(COOLDOWN_KEEP_MS, r.input.cooldownMs ?? 0) });
    const once = onceKeyOf(r.input);
    if (once && onceWhenOf(r.input) === "dismissed" && (reason === "user" || reason === "action" || reason === "swipe")) {
      markOnceSeen(once);
    }
    const cb = r.input.onDismiss;
    if (cb) queueMicrotask(() => cb(reason));
  }

  function onHiddenChange(): void {
    settle(clock.now());
    hiddenNow = clock.hidden();
    tick();
  }

  /** Expires what is due, lets the queue in, starts and stops clocks, sets the one timer, and tells the readers */
  function tick(): void {
    const now = clock.now();
    // The page's visibility is read before any clock starts: a message sent while the tab is in the background waits
    if (recs.length && !unwatchHidden) {
      hiddenNow = clock.hidden();
      unwatchHidden = clock.onHiddenChange(onHiddenChange);
    }
    settle(now);
    for (const r of [...recs]) {
      if (r.status === "shown" && r.running && r.left !== null && r.left <= 0) end(r, "timeout", now);
      else if (r.status === "waiting" && r.ttl !== null && now - r.queuedAt >= r.ttl) end(r, "stale", now);
    }
    const recheck = admit(now);
    retime(now);
    schedule(now, recheck);
    // Watches the page's visibility only while there is something to hold
    if (!recs.length && unwatchHidden) {
      unwatchHidden();
      unwatchHidden = null;
      hiddenNow = false;
    }
    emit();
  }

  function schedule(now: number, recheck: number | null): void {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    let due = recheck ?? Infinity;
    for (const r of recs) {
      if (r.running && r.left !== null) due = Math.min(due, now + r.left);
      if (r.status === "waiting" && r.ttl !== null) due = Math.min(due, r.queuedAt + r.ttl);
    }
    if (due === Infinity) return;
    timer = clock.setTimeout(() => {
      timer = null;
      tick();
    }, Math.max(0, due - now));
  }

  function viewOf(r: Rec): NotificationItem {
    if (r.view) return r.view;
    const i = r.input;
    const actions = (i.actions ?? []).slice(0, MAX_ACTIONS);
    r.view = Object.freeze({
      id: r.id,
      key: i.key ?? null,
      slot: r.slot,
      place: placeOf(r),
      tone: r.tone,
      priority: r.priority,
      title: i.title,
      detail: i.detail ?? null,
      icon: i.icon ?? null,
      progress: i.progress ?? null,
      actions,
      hint: i.hint ?? null,
      // A prompt always has its "Not now"; a toast its close button when nothing else would end it
      dismissible: i.dismissible ?? (r.slot === "bottom" || (r.total === null && actions.length === 0)),
      driving: r.driving,
      announce: i.announce ?? null,
      status: r.status,
      count: r.count,
      said: r.said,
      order: r.order,
      total: r.total,
      left: r.left,
      running: r.running,
    });
    return r.view;
  }

  function emit(): void {
    // A place change (quiet on or off) redraws every view
    snapshot = Object.freeze({ version: ++version, items: Object.freeze(recs.map(viewOf)), quiet, covered });
    if (emitting) return;
    emitting = true;
    try {
      for (const l of [...listeners]) l();
    } finally {
      emitting = false;
    }
  }

  const resolve = (input: NotificationInput) => {
    const slot = input.slot ?? "top";
    const priority = input.priority ?? "normal";
    const total = input.duration === undefined ? defaultDuration(input) : input.duration;
    const driving = input.driving ?? (slot === "top" && priority !== "low" && !input.actions?.length);
    const ttl = input.ttl === undefined ? (priority === "low" ? LOW_TTL_MS : null) : input.ttl;
    return { slot, priority, total, driving, ttl, tone: input.tone ?? "neutral" };
  };

  /** Takes a message's changed input in: tone, priority (a repeat that is urgent escalates), driving, slot, wait */
  function apply(r: Rec, now: number, restart: boolean): void {
    const res = resolve(r.input);
    r.tone = res.tone;
    r.priority = res.priority;
    r.driving = res.driving;
    r.ttl = res.ttl;
    if (res.slot !== r.slot) {
      r.slot = res.slot;
      // Another slot: it queues there afresh, first among its equals
      if (r.status === "shown") park(r, now);
      r.queuedAt = now;
    }
    if (restart) {
      r.total = res.total;
      r.left = res.total;
      if (r.status === "waiting") r.queuedAt = now;
    }
    r.view = null;
  }

  const live = (pred: (r: Rec) => boolean) => recs.find(pred) ?? null;

  /** Sets a claim (quiet, covered) for one source; returns whether the overall state changed */
  const claim = (set: Set<unknown>, on: boolean, source: unknown): boolean => {
    if (on === set.has(source)) return false;
    if (on) set.add(source);
    else set.delete(source);
    return true;
  };

  const store: NotificationStore = {
    notify(input) {
      const now = clock.now();
      if (typeof input.title !== "string" && typeof input.title !== "number" && !input.announce) {
        devWarn("a title that is not plain text needs `announce`, or screen readers hear nothing");
      }
      // An id still up is the same message changed (a download's progress), shown once or not
      if (input.id) {
        const same = live((r) => r.id === input.id);
        if (same) {
          store.update(same.id, input);
          return same.id;
        }
      }
      const once = onceKeyOf(input);
      if (once && onceSeen(once)) return null;
      const dedupe = dedupeKeyOf(input);
      if (dedupe) {
        const same = live((r) => dedupeKeyOf(r.input) === dedupe);
        if (same) {
          settle(now);
          const before = textOf(same.input.title);
          same.input = { ...same.input, ...input, id: same.id };
          // Fresh: its full run again, and it comes to the front of its stack
          apply(same, now, true);
          // Counted only by a `key`: a shown-once twin (an effect run twice) is the same message, not a repeat
          if (input.key) same.count += 1;
          if (same.status === "shown") same.order = ++order;
          if (before !== textOf(input.title)) same.said += 1;
          tick();
          return same.id;
        }
        const last = ended.get(dedupe);
        if (input.cooldownMs && last !== undefined && now - last.at < input.cooldownMs) return null;
      }
      const r = resolve(input);
      const id = input.id ?? `lc-n-${++seq}`;
      recs.push({
        id,
        seq: ++seq,
        input,
        slot: r.slot,
        tone: r.tone,
        priority: r.priority,
        driving: r.driving,
        status: "waiting",
        deferred: false,
        count: 1,
        said: 1,
        order: 0,
        total: r.total,
        left: r.total,
        at: now,
        running: false,
        seen: 0,
        seenSince: null,
        onceMarked: false,
        queuedAt: now,
        ttl: r.ttl,
        view: null,
      });
      tick();
      return id;
    },

    update(id, patch) {
      const r = live((x) => x.id === id);
      if (!r) return;
      const now = clock.now();
      settle(now);
      // Said again only when its title changes: a detail that counts up ("48 MB of 212 MB") is not news
      const before = textOf(r.input.title);
      r.input = { ...r.input, ...patch, id: r.id };
      apply(r, now, "duration" in patch);
      if (textOf(r.input.title) !== before) r.said += 1;
      tick();
    },

    dismiss(id, reason = "program") {
      const r = live((x) => x.id === id);
      if (!r) return;
      end(r, reason, clock.now());
      tick();
    },

    dismissAll(slot, reason = "program") {
      const now = clock.now();
      for (const r of [...recs]) if (slot === undefined || r.slot === slot || placeOf(r) === slot) end(r, reason, now);
      tick();
    },

    hold(slot) {
      settle(clock.now());
      const token = {};
      let set = holds.get(slot);
      if (!set) holds.set(slot, (set = new Set()));
      set.add(token);
      tick();
      return () => {
        const s = holds.get(slot);
        // Released already, or the store was reset since: nothing of this hold is left to let go
        if (!s?.delete(token)) return;
        if (!s.size) holds.delete(slot);
        settle(clock.now());
        tick();
      };
    },

    attach(place) {
      settle(clock.now());
      drawn.set(place, (drawn.get(place) ?? 0) + 1);
      if (recs.length) tick();
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        settle(clock.now());
        const n = (drawn.get(place) ?? 1) - 1;
        if (n <= 0) drawn.delete(place);
        else drawn.set(place, n);
        if (recs.length) tick();
      };
    },

    setQuiet(next, source = ANYONE) {
      settle(clock.now());
      if (!claim(quietBy, next, source)) return;
      const was = quiet;
      quiet = quietBy.size > 0;
      if (was === quiet) return;
      for (const r of recs) r.view = null;
      // Low-priority messages are not kept for after the drive
      if (quiet) for (const r of [...recs]) if (r.priority === "low" && !r.driving) end(r, "stale", clock.now());
      tick();
    },

    setCovered(next, source = ANYONE) {
      settle(clock.now());
      if (!claim(coverBy, next, source)) return;
      const was = covered;
      covered = coverBy.size > 0;
      if (was !== covered) tick();
    },

    configureSlot(slot, config) {
      const before = slots.get(slot);
      const next = { ...configOf(slot), ...config };
      slots.set(slot, next);
      if (recs.length) tick();
      return () => {
        // Changed again since: that change is someone else's to undo
        if (slots.get(slot) !== next) return;
        if (before) slots.set(slot, before);
        else slots.delete(slot);
        if (recs.length) tick();
      };
    },

    get(id) {
      const r = live((x) => x.id === id);
      return r ? viewOf(r) : null;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => EMPTY,

    reset() {
      recs.length = 0;
      holds.clear();
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
      if (unwatchHidden) {
        unwatchHidden();
        unwatchHidden = null;
        hiddenNow = false;
      }
      emit();
    },
  };
  return store;
}

/** The game's one store: `notify()` from anywhere, drawn by the `NotificationCentre` the page mounts */
export const notifications: NotificationStore = createNotificationStore();

/** Shows a message in the default store (see `NotificationInput`); returns its id, or null when it was dropped */
export const notify = (input: NotificationInput): string | null => notifications.notify(input);
