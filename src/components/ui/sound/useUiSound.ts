"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_UI_SOUND_SETTINGS,
  getUiSoundSettings,
  HOVER_DB,
  HOVER_GAP_MS,
  isUiSoundEvent,
  MAX_PAN,
  playUiSound,
  loadUiSoundEngine,
  primeUiSound,
  releaseUiSound,
  stealUiSound,
  subscribeUiSoundSettings,
  type UiSoundEvent,
  type UiSoundSettings,
} from "@/lib/audio/ui-sound-control";
import { isTextEntry } from "@/components/menu/focus-hover";
import { onLayerChange } from "../layers";

/*
 * The interface sound, wired once for a whole page (docs/DESIGN.md §12): a few listeners on the document and window that
 * read what the player did from the page itself, so no control needs wiring of its own.
 *
 *   move      the focus moved: under the arrows, Tab or a pad (html[data-input="pad"]), or following the mouse (quieter)
 *   confirm   a click on a button, link, option or menu item (Enter, Space and pad A click too)
 *   refuse    a click on something aria-disabled or busy, a press on something disabled
 *   toggle    a switch or check box changed (aria-checked, or a native check box clicked)
 *   tab       a tab became the chosen one (aria-selected)
 *   tick      a slider or stepper changed value (aria-valuetext / aria-valuenow, or an input event on a range)
 *   open      a dialog opened (the kit's layer stack, layers.ts)
 *   close     a dialog closed other than by a button inside it (Esc, B, the scrim)
 *   back      Esc or Backspace that moved the focus or closed a list; on a pad, the screen under the cursor going away
 *   notify    a toast came in (a stack's message by queueUiSound, from its announcer; a lone toast by its entrance animation)
 *   start     a click on anything marked data-sound="start"
 *
 * `data-sound="<event>"` on an element (or the closest ancestor that has one) makes its press play that event instead,
 * and `data-sound="none"` silences it, its children, and whatever a press on it brings about.
 *
 * One cue per gesture: what a press brings about in the same moment (the focus landing, a list closing, a value set)
 * is gathered for one task and only the strongest plays. A cue within SUPERSEDE_MS of another gives way to it, or takes
 * its place if it is stronger.
 *
 * Nothing runs until the sound is on and a page has mounted the installer: with it off, no listener is attached.
 * Every handler is passive and cheap; the one layout read (the focused control's place across the screen, for the pan)
 * happens after the event, in the cue's own task, at most once a second per control.
 */

/** Priority of each cue among those one gesture brings about */
const PRIORITY: Record<UiSoundEvent, number> = {
  start: 90,
  refuse: 85,
  open: 80,
  close: 78,
  back: 70,
  toggleOn: 60,
  toggleOff: 60,
  tab: 55,
  holdDone: 52,
  confirm: 50,
  holdProgress: 35,
  tick: 30,
  move: 10,
  notify: 0,
};
/** A `data-sound` override outranks whatever else the press brings about */
const EXPLICIT = 100;

/** A press or key this recent is what brought a change about */
const GESTURE_MS = 150;
/** A cue this soon after another gives way to it, or replaces it when stronger */
const SUPERSEDE_MS = 80;
/** A focus landing this soon after an arrow or Tab key is the player moving */
const NAV_KEY_MS = 80;
/** A focus landing this soon after a pointer press is the press itself (its click speaks) */
const PRESS_FOCUS_MS = 80;
/** A focus landing this soon after the mouse crossed onto something is the cursor following the mouse */
const HOVER_MS = 50;
/** A state change with no input this recent (a timer, the page itself) makes no sound */
const AMBIENT_MS = 1500;

const ACTIONABLE = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="link"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="button"]',
  'input[type="submit"]',
  'input[type="reset"]',
].join(", ");

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS"]);

interface Candidate {
  /** Or worked out when the gesture is gathered (a native check box reads its state then) */
  event: UiSoundEvent | (() => UiSoundEvent | null);
  el: Element | null;
  prio: number;
  value?: number;
  hover?: boolean;
}

const refused = (el: Element): boolean =>
  el.getAttribute("aria-disabled") === "true" || el.getAttribute("aria-busy") === "true" || (el as HTMLButtonElement).disabled === true;

/** What a control says about a cue it queues itself (HoldToConfirm's steps) */
export interface QueueUiSoundOptions {
  /** 0..1: where a value sits in its range, for a cue that follows one (`holdProgress`, `tick`) */
  value?: number;
  /** The control it comes from, for the slight pan by its place on the screen */
  el?: Element | null;
  /**
   * The control's own cue, standing for its press: it outranks whatever else that press brings about in the same moment
   * (a dialog the confirmation closes), as a `data-sound` override does
   */
  explicit?: boolean;
}

/** The live installation's queue, while one listens */
let enqueue: ((event: UiSoundEvent, opts: QueueUiSoundOptions) => void) | null = null;

/**
 * A cue the page cannot show the listener (a message coming into a notification stack, a hold-to-confirm's steps):
 * gathered with whatever the gesture that brought it about plays, as the listener's own are (a notify follows the
 * press's cue), and nothing at all while nothing listens: the sound off, no installer, or driving.
 */
export function queueUiSound(event: UiSoundEvent, opts: QueueUiSoundOptions = {}): void {
  enqueue?.(event, opts);
}

/** Installs the listeners; returns their removal */
function install(): () => void {
  const doc = document;
  const root = doc.documentElement;
  const now = () => performance.now();
  const inputMode = () => root.dataset.input;
  const silenced = (el: Element | null | undefined) => Boolean(el?.closest('[data-sound="none"]'));

  let pending: Candidate[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastKeyAt = -Infinity;
  let lastNavKeyAt = -Infinity;
  let lastPointerDownAt = -Infinity;
  let lastOverAt = -Infinity;
  let lastClickAt = -Infinity;
  let lastClickEl: Element | null = null;
  let pointerHeld = false;
  let silentUntil = -Infinity;
  let lastFocus: Element | null = doc.activeElement;
  let backCheck: { active: Element | null } | null = null;
  let played: { event: UiSoundEvent; prio: number; at: number } | null = null;
  const lastTick = new WeakMap<Element, string>();
  const modal = new WeakMap<Element, boolean>();
  const panCache = new WeakMap<Element, { pan: number; at: number }>();

  const later = () => {
    if (timer === null) timer = setTimeout(flush, 0);
  };
  const queue = (c: Candidate) => {
    pending.push(c);
    later();
  };

  /** The control's place across the window as a pan, read once a second at most, and only for a cue that plays */
  const panOf = (el: Element | null): number => {
    if (!el || !el.isConnected) return 0;
    const t = now();
    const hit = panCache.get(el);
    if (hit && t - hit.at < 1000) return hit.pan;
    const r = el.getBoundingClientRect();
    const w = window.innerWidth || 1;
    const pan = r.width || r.height ? Math.max(-1, Math.min(1, ((r.left + r.width / 2) / w) * 2 - 1)) * MAX_PAN : 0;
    panCache.set(el, { pan, at: t });
    return pan;
  };

  /** Plays the strongest cue the gesture brought about */
  const flush = () => {
    timer = null;
    const t = now();
    if (backCheck) {
      // Esc / Backspace counts as a step back only when it did something: the focus moved, or its control went away
      const before = backCheck.active;
      backCheck = null;
      const active = doc.activeElement;
      const gone = before && (!before.isConnected || before.closest("[inert]"));
      if (active !== before || gone) pending.push({ event: "back", el: active, prio: PRIORITY.back });
    }
    const list = pending;
    pending = [];
    let best: (Candidate & { event: UiSoundEvent }) | null = null;
    let notify = false;
    for (const c of list) {
      const event = typeof c.event === "function" ? c.event() : c.event;
      if (!event) continue;
      if (event === "notify") {
        notify = true;
        continue;
      }
      if (!best || c.prio > best.prio) best = { ...c, event };
    }
    if (best && played && played.event !== best.event && t - played.at < SUPERSEDE_MS) {
      if (best.prio <= played.prio) best = null;
      else stealUiSound(played.event, SUPERSEDE_MS / 1000);
    }
    if (best) {
      if (best.event !== "move") stealUiSound("move", 0.04);
      const el = best.el;
      const ok = playUiSound(best.event, {
        value: best.value,
        pan: () => panOf(el),
        db: best.hover ? HOVER_DB : undefined,
        gapMs: best.hover ? HOVER_GAP_MS : undefined,
      });
      if (ok) played = { event: best.event, prio: best.prio, at: t };
    }
    if (notify) playUiSound("notify", { delay: best ? 0.09 : 0 });
  };

  const tick = (el: Element) => {
    let v: number;
    let min: number;
    let max: number;
    if (el instanceof HTMLInputElement && el.type === "range") {
      v = Number(el.value);
      min = Number(el.min || 0);
      max = Number(el.max || 100);
    } else if (el.getAttribute("role") === "slider") {
      v = Number(el.getAttribute("aria-valuenow"));
      min = Number(el.getAttribute("aria-valuemin") ?? 0);
      max = Number(el.getAttribute("aria-valuemax") ?? 100);
    } else return;
    if (!Number.isFinite(v)) return;
    const key = String(v);
    if (lastTick.get(el) === key) return;
    lastTick.set(el, key);
    queue({ event: "tick", el, prio: PRIORITY.tick, value: max > min ? (v - min) / (max - min) : 0 });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const t = now();
    lastKeyAt = t;
    if (!MODIFIERS.has(e.key)) primeUiSound();
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    switch (e.code) {
      case "ArrowUp":
      case "ArrowDown":
      case "ArrowLeft":
      case "ArrowRight":
      case "Tab":
        lastNavKeyAt = t;
        return;
      case "Escape":
      case "Backspace": {
        const target = e.target instanceof Element ? e.target : null;
        if (e.repeat || silenced(target)) return;
        if (e.code === "Backspace" && (isTextEntry(target) || target instanceof HTMLSelectElement)) return;
        backCheck = { active: doc.activeElement };
        later();
      }
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    lastPointerDownAt = now();
    pointerHeld = true;
    primeUiSound();
    if (e.button !== 0) return;
    // A disabled control takes no click, but the press reaches it: that is the refusal
    const off = e.target instanceof Element ? e.target.closest("button:disabled, input:disabled, select:disabled, textarea:disabled") : null;
    if (off && !silenced(off)) queue({ event: "refuse", el: off, prio: PRIORITY.refuse });
  };
  const onPointerUp = () => {
    pointerHeld = false;
  };
  // WebKit lets audio start in a touchend or a click, and may not count a pointerdown: each primes too (cheap, and
  // nothing at all with the sound off, when no listener is attached)
  const onTouchEnd = () => primeUiSound();
  const onPointerOver = (e: PointerEvent) => {
    if (e.pointerType === "mouse") lastOverAt = now();
  };

  const onClick = (e: MouseEvent) => {
    const t = now();
    lastClickAt = t;
    primeUiSound();
    const target = e.target instanceof Element ? e.target : null;
    lastClickEl = target;
    if (!target) return;
    const sound = target.closest("[data-sound]")?.getAttribute("data-sound") ?? null;
    if (sound === "none") {
      silentUntil = t + GESTURE_MS;
      return;
    }
    const el = target.closest(ACTIONABLE);
    // A helper part hidden from the reader (a stepper's own minus and plus): its control speaks for it
    if (!el || el.getAttribute("aria-hidden") === "true") return;
    if (refused(el)) return queue({ event: "refuse", el, prio: PRIORITY.refuse });
    if (isUiSoundEvent(sound)) return queue({ event: sound, el, prio: EXPLICIT });
    const role = el.getAttribute("role");
    // A switch, a check box or a tab speaks through its state change (heard below, whatever changed it)
    if (role === "switch" || role === "checkbox" || role === "menuitemcheckbox" || role === "tab") return;
    if (el instanceof HTMLInputElement && el.type === "checkbox") {
      return queue({ event: () => (el.checked ? "toggleOn" : "toggleOff"), el, prio: PRIORITY.toggleOn });
    }
    // An option already chosen, pressed again, changes nothing
    if ((role === "radio" || role === "menuitemradio") && el.getAttribute("aria-checked") === "true") return;
    queue({ event: "confirm", el, prio: PRIORITY.confirm });
  };

  const onFocusIn = (e: FocusEvent) => {
    const el = e.target instanceof Element ? e.target : null;
    const prev = lastFocus;
    lastFocus = el;
    if (!el || el === prev || el === doc.body || el === root || silenced(el)) return;
    const t = now();
    if (t < silentUntil || t - lastPointerDownAt < PRESS_FOCUS_MS) return;
    if (t - lastNavKeyAt < NAV_KEY_MS) return queue({ event: "move", el, prio: PRIORITY.move });
    const mode = inputMode();
    if (mode === "pad") {
      // B has no event of its own: the screen the cursor was on going away, with no press before it, is a step back
      const left = prev && (!prev.isConnected || prev.closest("[inert]"));
      if (left && t - lastClickAt > GESTURE_MS) return queue({ event: "back", el, prio: PRIORITY.back });
      return queue({ event: "move", el, prio: PRIORITY.move });
    }
    // The cursor following the mouse (focus-hover.ts); anything else is the page moving the focus, which is silent
    if (t - lastOverAt < HOVER_MS && t - lastKeyAt > GESTURE_MS && getUiSoundSettings().hover) {
      queue({ event: "move", el, prio: PRIORITY.move, hover: true });
    }
  };

  const onInput = (e: Event) => {
    const el = e.target;
    if (el instanceof HTMLInputElement && el.type === "range" && !silenced(el) && now() >= silentUntil) tick(el);
  };

  const onAnimation = (e: AnimationEvent) => {
    if (e.animationName === "lc-toast-in" && !silenced(e.target as Element)) queue({ event: "notify", el: null, prio: PRIORITY.notify });
  };

  const observer = new MutationObserver((records) => {
    const t = now();
    // Only what the player brought about: a change with no input before it (a timer, the page) stays silent
    const live = t - Math.max(lastKeyAt, lastPointerDownAt, lastClickAt) < AMBIENT_MS || pointerHeld || inputMode() === "pad";
    if (!live || t < silentUntil) return;
    for (const r of records) {
      const el = r.target as Element;
      const name = r.attributeName;
      if (!name) continue;
      const v = el.getAttribute(name);
      if (v === r.oldValue || silenced(el)) continue;
      if (name === "aria-selected") {
        if (v === "true" && el.getAttribute("role") === "tab") queue({ event: "tab", el, prio: PRIORITY.tab });
      } else if (name === "aria-checked") {
        const role = el.getAttribute("role");
        if (role === "switch" || role === "checkbox" || role === "menuitemcheckbox") {
          queue({ event: v === "true" ? "toggleOn" : "toggleOff", el, prio: PRIORITY.toggleOn });
        }
      } else tick(el);
    }
  });
  observer.observe(root, {
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ["aria-selected", "aria-checked", "aria-valuetext", "aria-valuenow"],
  });

  const offLayers = onLayerChange((change, surface) => {
    const t = now();
    if (t < silentUntil) return;
    if (change === "open") {
      // A card that says it is not modal (Overlay's modal={false}) comes and goes without the dialog's sound
      const ariaModal = surface?.getAttribute("aria-modal");
      const isModal = Boolean(surface && (ariaModal === "true" || (ariaModal !== "false" && /dialog/.test(surface.getAttribute("role") ?? ""))));
      if (surface) modal.set(surface, isModal);
      // A list opening (a drop-down) is the press that opened it: its confirm plays
      if (isModal) queue({ event: "open", el: surface, prio: PRIORITY.open });
      return;
    }
    const isModal = surface ? (modal.get(surface) ?? surface.classList.contains("lc-motion-dialog")) : false;
    // Closed by a button inside it: that button's own cue plays
    if (t - lastClickAt < GESTURE_MS && lastClickEl && surface?.contains(lastClickEl)) return;
    if (isModal) queue({ event: "close", el: surface, prio: PRIORITY.close });
    else if (t - lastKeyAt < GESTURE_MS || t - lastPointerDownAt < GESTURE_MS || inputMode() === "pad") {
      queue({ event: "back", el: surface, prio: PRIORITY.back });
    }
  });

  const capture = { capture: true, passive: true } as const;
  window.addEventListener("keydown", onKeyDown, capture);
  window.addEventListener("pointerdown", onPointerDown, capture);
  window.addEventListener("pointerup", onPointerUp, capture);
  window.addEventListener("pointercancel", onPointerUp, capture);
  window.addEventListener("touchend", onTouchEnd, capture);
  // On the window, so it is heard before React (whose root is the document) moves the focus under the mouse
  window.addEventListener("pointerover", onPointerOver, capture);
  doc.addEventListener("click", onClick, capture);
  doc.addEventListener("focusin", onFocusIn, capture);
  doc.addEventListener("input", onInput, capture);
  doc.addEventListener("animationstart", onAnimation, capture);
  enqueue = (event, opts) => queue({ event, el: opts.el ?? null, prio: opts.explicit ? EXPLICIT : PRIORITY[event], value: opts.value });

  return () => {
    enqueue = null;
    window.removeEventListener("keydown", onKeyDown, capture);
    window.removeEventListener("pointerdown", onPointerDown, capture);
    window.removeEventListener("pointerup", onPointerUp, capture);
    window.removeEventListener("pointercancel", onPointerUp, capture);
    window.removeEventListener("touchend", onTouchEnd, capture);
    window.removeEventListener("pointerover", onPointerOver, capture);
    doc.removeEventListener("click", onClick, capture);
    doc.removeEventListener("focusin", onFocusIn, capture);
    doc.removeEventListener("input", onInput, capture);
    doc.removeEventListener("animationstart", onAnimation, capture);
    observer.disconnect();
    offLayers();
    // The press that ended the listening (Resume, Drive) still has its cue waiting for this task: it plays now, the
    // same whichever runs first, the press's own task or React's effects; nothing heard after it is played
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
      if (now() - Math.max(lastClickAt, lastKeyAt, lastPointerDownAt) < GESTURE_MS) flush();
    }
    pending = [];
    backCheck = null;
  };
}

let users = 0;
let teardown: (() => void) | null = null;
let unsubscribe: (() => void) | null = null;

/** Installers mounted, enabled or not: when the last goes, the sound closes its context (the next cue opens one) */
let mounted = 0;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;

/** Listening exactly while an installer is mounted and enabled and the sound is on */
function reconcile(): void {
  const want = users > 0 && getUiSoundSettings().enabled;
  if (want && !teardown) {
    teardown = install();
    // The engine comes in now, ahead of the first gesture (it is not in the page's bundle)
    loadUiSoundEngine();
  } else if (!want && teardown) {
    teardown();
    teardown = null;
  }
}

/** Whether the interface sound's listeners are attached now (the kit and the checks read it) */
export const uiSoundListening = (): boolean => teardown !== null;

/**
 * Makes the page's controls sound while mounted with `enabled` (default true). One installation however many mount it;
 * nothing at all is attached while the sound is off. Pass `enabled={false}` while driving.
 */
export function useUiSound(enabled = true): void {
  useEffect(() => {
    mounted++;
    if (releaseTimer !== null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
    return () => {
      if (--mounted > 0) return;
      // After the commit: a remount in the same breath (React's development double mount, a page swapping its
      // installer) keeps the sound as it is
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        if (mounted === 0) releaseUiSound();
      }, 0);
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    if (users++ === 0) unsubscribe = subscribeUiSoundSettings(reconcile);
    reconcile();
    return () => {
      if (--users === 0) {
        unsubscribe?.();
        unsubscribe = null;
      }
      reconcile();
    };
  }, [enabled]);
}

/** The interface sound's settings, re-rendering when they change */
export function useUiSoundSettings(): UiSoundSettings {
  return useSyncExternalStore(subscribeUiSoundSettings, getUiSoundSettings, () => DEFAULT_UI_SOUND_SETTINGS);
}
