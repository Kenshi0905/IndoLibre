/**
 * A worker's timers. Chained `setTimeout` in Chrome waits at least 4 ms whatever it is asked, so a loop that wants a
 * wake every 4 ms, or every 2 ms, gets one about every 4.8 (measured in Chrome on an M4 Mac, a page busy 4 ms a frame
 * posting the worker a message each). Where the page shares memory with the worker (`sim-shared.ts`: a cross-origin
 * isolated page, the desktop app) the worker can wait with `Atomics.wait` instead, which keeps to the time asked: the
 * same 4 ms loop wakes every 4.001 ms, under 0.13 ms late at the 99th percentile, a 2 ms loop every 2.001 ms (0.06
 * ms), and the worker is awake 3 to 9 % of the time doing it. The page's messages are handled within 0.2 ms of being
 * posted at the 99th percentile, but about one in 200 takes a millisecond or more (up to 5), where on `setTimeout` none
 * takes over 0.2: Chrome sometimes hands the woken worker its message that late, whether the worker yields or idles.
 *
 * `Atomics.wait` blocks the worker, its messages included, so the page counts every message it posts in the shared
 * memory and wakes the worker (`wakeWorker`), the worker counts the ones it has handled (`received`), and the pacer
 * waits only while the two agree: a worker woken before the message itself has reached it that waited again would
 * leave the message until the wait ended, so the pacer yields for it instead. The pacer waits in parts: after each
 * wait it yields to the worker's own tasks (a message to itself, queued behind any the page sent meanwhile), so the
 * page's messages are always handled before a timer that fell due at the same time, as with `setTimeout`. A timed wait
 * on macOS overshoots by about a quarter, so each waits only part of the time left (`WAIT_SHARE`), and the last
 * fraction of a millisecond is spent yielding.
 *
 * Where waits keep overshooting badly (a system whose timer is coarse), the pacer goes back to `setTimeout` for good.
 * Without shared memory it is `setTimeout` from the start, exactly as before.
 */
import { SHARED_WAKE } from "./sim-shared";

export interface PacedTimer {
  /** Calls `fn` at `atMs` (the `performance.now()` clock), or as soon after as the worker can: replaces a call waiting */
  at(atMs: number, fn: () => void): void;
  /** Calls `fn` in `delayMs` (on `setTimeout`, exactly `setTimeout(fn, delayMs)`): replaces a call waiting */
  after(delayMs: number, fn: () => void): void;
  /** Drops the call waiting, if any */
  cancel(): void;
  /** A call is waiting */
  readonly pending: boolean;
}

export interface Pacer {
  /** A timer of its own: a loop each (a wake every 4 ms, force feedback every 2 ms), all paced together */
  timer(): PacedTimer;
  /** Waits with `Atomics.wait` (false: `setTimeout`, no shared memory or the waits overshot) */
  readonly precise: boolean;
  /**
   * The worker handled a message from the page: called for every one after the shared memory's own (which the page
   * posts first, uncounted), so the count keeps with the page's (`wakeWorker`)
   */
  received(): void;
  /** Drops every timer's call and lets the thread go */
  dispose(): void;
}

/**
 * Each wait takes this share of the time left: a timed wait on macOS overshoots by about a quarter and some, so a wait
 * of 0.8 of it still lands late more often than not; 0.6 lands short, and the next wait (or the yields) take the rest
 */
const WAIT_SHARE = 0.6;
/** With less than this left (ms) the pacer no longer waits, only yields, until the time comes */
const YIELD_ONLY_MS = 0.3;
/** A timed wait this far past its time (ms) is a bad one; this many more bad than good ones in a row and `setTimeout` takes over */
const BAD_WAIT_MS = 2;
const BAD_WAITS_TO_GIVE_UP = 8;
/**
 * The counts apart this long (ms) and the pacer takes the page's as it is: a message counted that never arrives as one
 * (a `messageerror`), or one posted without being counted, costs this much yielding once, not a worker that never waits
 */
const COUNTS_APART_MS = 5;

/** One timer's call */
interface Slot {
  atMs: number | null;
  fn: (() => void) | null;
  handle: ReturnType<typeof setTimeout> | null;
}

/**
 * `onGiveUp`: told when the waits overshot and `setTimeout` took over. For the checks: the wait, the clock, and the
 * way the pacer lets the worker's waiting tasks run before its next pass (defaults: `Atomics.wait`, `performance.now`,
 * and a message to itself, or `setImmediate` where there is one: Node, which runs a port's messages in batches, so a
 * port posting to itself would keep the page's waiting)
 */
export interface PacerHooks {
  onGiveUp?: () => void;
  wait?: (words: Int32Array, index: number, value: number, timeoutMs: number) => string;
  now?: () => number;
  yieldTo?: (pass: () => void) => void;
}

/** Node (the checks), not a browser: a bundler's stand-in for Node's timers is no reason to take them */
const inNode = () => typeof (globalThis as { process?: { versions?: { node?: unknown } } }).process?.versions?.node === "string";

/** A pacer on the memory the page shares (`words`), or on `setTimeout` where there is none */
export function createPacer(words: Int32Array | null, hooks: PacerHooks = {}): Pacer {
  const now = hooks.now ?? (() => performance.now());
  const wait = hooks.wait ?? ((w: Int32Array, i: number, v: number, t: number) => Atomics.wait(w, i, v, t));
  const slots = new Set<Slot>();
  const yieldTo = hooks.yieldTo ?? (inNode() ? (pass: () => void) => void setImmediate(pass) : undefined);
  let precise = words !== null && typeof Atomics.wait === "function" && (yieldTo !== undefined || typeof MessageChannel === "function");
  let bad = 0;
  /**
   * The page's messages handled, against its count in the wake word: a wait for this value returns at once once the
   * page has posted another, so no message is missed, and none is waited past before it has been handled
   */
  let handled = 0;
  /** Since when the counts have been apart (a message on its way), or null */
  let apartSinceMs: number | null = null;
  let looping = false;
  const channel = precise && !yieldTo ? new MessageChannel() : null;
  const nextPass = yieldTo ? () => yieldTo(loop) : () => channel!.port2.postMessage(0);

  const viaTimeout = (slot: Slot, delayMs = slot.atMs === null ? 0 : Math.max(0, slot.atMs - now())) => {
    if (slot.atMs === null) return;
    slot.handle = setTimeout(() => {
      slot.handle = null;
      const fn = slot.fn;
      slot.atMs = null;
      slot.fn = null;
      fn?.();
    }, delayMs);
  };
  /** Every message the page has counted has been handled, so the worker may wait (or the counts went astray: taken as the page's) */
  const caughtUp = () => {
    const posted = Atomics.load(words!, SHARED_WAKE);
    if (posted === handled) {
      apartSinceMs = null;
      return true;
    }
    const t = now();
    if (apartSinceMs === null) apartSinceMs = t;
    else if (t - apartSinceMs > COUNTS_APART_MS) {
      handled = posted;
      apartSinceMs = null;
      return true;
    }
    return false;
  };
  const giveUp = () => {
    precise = false;
    looping = false;
    channel?.port1.close();
    for (const slot of slots) viaTimeout(slot);
    hooks.onGiveUp?.();
  };
  /**
   * One pass, run as one of the worker's tasks (after any the page's messages queued before it): the calls that are
   * due, then a wait toward the next, then the next pass. `looping` holds through the pass, so a call that sets a timer
   * starts no second pass
   */
  const loop = () => {
    const start = now();
    for (const slot of slots) {
      if (slot.atMs === null || slot.atMs > start) continue;
      const fn = slot.fn!;
      slot.atMs = null;
      slot.fn = null;
      try {
        fn();
      } catch (error) {
        // Reported as a timer's would be, and the other timers go on
        setTimeout(() => {
          throw error;
        });
      }
    }
    let next = Infinity;
    for (const slot of slots) if (slot.atMs !== null) next = Math.min(next, slot.atMs);
    if (next === Infinity) {
      looping = false;
      return;
    }
    const left = next - now();
    // (a message on its way: yielded for until it is handled)
    if (left > YIELD_ONLY_MS && caughtUp()) {
      const timeoutMs = left * WAIT_SHARE;
      const before = now();
      const result = wait(words!, SHARED_WAKE, handled, timeoutMs);
      if (result === "timed-out") {
        bad = now() - before - timeoutMs > BAD_WAIT_MS ? bad + 1 : Math.max(0, bad - 1);
        if (bad >= BAD_WAITS_TO_GIVE_UP) return giveUp();
      }
    }
    nextPass();
  };
  if (channel) channel.port1.onmessage = loop;

  return {
    timer(): PacedTimer {
      const slot: Slot = { atMs: null, fn: null, handle: null };
      slots.add(slot);
      const set = (atMs: number, fn: () => void, delayMs?: number) => {
        if (slot.handle !== null) clearTimeout(slot.handle);
        slot.handle = null;
        slot.atMs = atMs;
        slot.fn = fn;
        if (!precise) viaTimeout(slot, delayMs);
        else if (!looping) {
          looping = true;
          nextPass();
        }
      };
      return {
        at: (atMs, fn) => set(atMs, fn),
        after: (delayMs, fn) => set(now() + delayMs, fn, delayMs),
        cancel() {
          if (slot.handle !== null) clearTimeout(slot.handle);
          slot.handle = null;
          slot.atMs = null;
          slot.fn = null;
        },
        get pending() {
          return slot.atMs !== null;
        },
      };
    },
    get precise() {
      return precise;
    },
    received() {
      // (as the page's 32-bit count wraps)
      handled = (handled + 1) | 0;
    },
    dispose() {
      for (const slot of slots) {
        if (slot.handle !== null) clearTimeout(slot.handle);
        slot.handle = null;
        slot.atMs = null;
        slot.fn = null;
      }
      precise = false;
      looping = false;
      channel?.port1.close();
    },
  };
}
