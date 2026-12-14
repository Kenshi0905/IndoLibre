"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "use-intl/react";
import { isTextEntry } from "@/components/menu/focus-hover";
import { useInputMode } from "@/components/menu/input-mode";
import { focusables, useFocusNav, useMoveHandler, type Dir } from "@/components/menu/useFocusNav";
import { isMenuNavSuspended } from "@/components/menu/useMenuNav";
import { connectedPads } from "@/lib/input/menu-gamepad";
import { Button, IconButton } from "./Button";
import { Icon } from "./icons/Icon";
import { foreignModals, holdingLayerCount, inheritsZoom, isTopLayer, pushLayer, useLayerRoot } from "./layers";
import { LiveRegion } from "./LiveRegion";
import { exitDelay } from "./motion";
import {
  notifications as defaultStore,
  type NotificationAction,
  type NotificationItem,
  type NotificationSlotName,
  type NotificationSnapshot,
  type NotificationStore,
} from "./notifications";
import { usePresence } from "./Presence";
import { ProgressBar } from "./Progress";
import { KeysFromString } from "./prompts/KeyCap";
import { PadGlyph } from "./prompts/PadGlyph";
import { InputHint, NOTIFICATION_ICON, NOTIFICATION_TONE, PromptPill } from "./PromptPill";
import { queueUiSound } from "./sound/useUiSound";
import { cx, TONE_HAIRLINE, TONE_TEXT, uiZoomOf, Z, type ZTier } from "./styles";

/** The store's state, re-rendering when it changes (the server and the first render see an empty store) */
export function useNotifications(store: NotificationStore = defaultStore): NotificationSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}

/* ---- Geometry --------------------------------------------------------------------------------------------------- */

/** Between messages laid out (expanded), px */
const GAP = 8;
/** How far each older message shows past the front one's far edge while the stack is compressed, px */
const PEEK = 8;
/** How much narrower each older one is drawn than the one in front of it, each side, px */
const INSET = 12;
/** A touch on a compressed stack lays it out for this long */
const TOUCH_OPEN_MS = 4000;
/** A swipe further than this share of the message's width, or this fast (px/ms), dismisses it */
const SWIPE_SHARE = 0.35;
const SWIPE_MIN_PX = 48;
const SWIPE_SPEED = 0.5;
/** Movement before a press becomes a swipe, px */
const SWIPE_SLOP = 8;

type Edge = "top" | "bottom";
interface Place {
  y: number;
  /** Scale across and down: folded behind, a message is drawn to the front one's width, its words faded out */
  sx: number;
  sy: number;
  z: number;
  behind: boolean;
}

/** A message on its way out keeps the place it had */
interface Entry {
  item: NotificationItem;
  leftAt: number | null;
}

/**
 * The messages drawn: the shown ones and, for the length of their exit, the ones that just went (a timer, never
 * `transitionend`). One that comes back while leaving keeps its element and turns back from where it is.
 */
function useEntries(items: readonly NotificationItem[]): Entry[] {
  const [state, setState] = useState<{ src: readonly NotificationItem[]; list: Entry[] }>(() => ({
    src: items,
    list: items.map((item) => ({ item, leftAt: null })),
  }));
  let list = state.list;
  if (state.src !== items) {
    const exitMs = exitDelay("fast");
    const ids = new Set(items.map((i) => i.id));
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    const next: Entry[] = items.map((item) => ({ item, leftAt: null }));
    if (exitMs > 0) {
      for (const e of state.list) if (!ids.has(e.item.id)) next.push({ item: e.item, leftAt: e.leftAt ?? now });
    }
    list = next;
    setState({ src: items, list });
  }
  useEffect(() => {
    const exitMs = exitDelay("fast");
    const due = list.filter((e) => e.leftAt !== null).map((e) => (e.leftAt as number) + exitMs);
    if (!due.length) return;
    const t = window.setTimeout(
      () => {
        const now = performance.now();
        setState((s) => ({ ...s, list: s.list.filter((e) => e.leftAt === null || e.leftAt + exitMs > now + 1) }));
      },
      Math.max(0, Math.min(...due) - performance.now()),
    );
    return () => window.clearTimeout(t);
  }, [list]);
  return list;
}

/* ---- One message ------------------------------------------------------------------------------------------------ */

/** The time a message has left, as a hairline that drains (compositor only; a still line while it is held) */
function TimeBar({ item, inset }: { item: NotificationItem; inset: string }) {
  const total = item.total ?? 0;
  const left = Math.max(0, item.left ?? 0);
  if (!total) return null;
  // Each start or stop is a new line: running, it drains from what is left to nothing over that time; held, it stands
  return (
    <span
      aria-hidden
      key={`${item.running}:${left}:${item.count}`}
      data-running={item.running ? "" : undefined}
      className={cx("lc-n-timer pointer-events-none absolute bottom-0 h-px rounded-full bg-current", inset)}
      style={{ "--lc-n-frac": Math.min(1, left / total), "--lc-n-left": `${Math.round(left)}ms` } as React.CSSProperties}
    />
  );
}

/** "×3": the message fired again while it was up */
function Count({ n }: { n: number }) {
  const tx = useTranslations("common.notifications");
  return (
    <span key={n} className="lc-pop-spring inline-flex shrink-0 items-center rounded-lc-nub bg-white/7 px-1.5 py-0.5 lc-chip-text text-lc-micro leading-none text-lc-fog">
      <span aria-hidden>{tx("countShort", { count: n })}</span>
      <span className="sr-only">{tx("countSpoken", { count: n })}</span>
    </span>
  );
}

/**
 * The key that moves the cursor here, for the input in use: Alt + N, or the pad's View where the host lets the pad jump
 * (`padJump`); nothing on a touch screen
 */
function JumpHint({ pad }: { pad: boolean }) {
  const { mode, family } = useInputMode();
  if (mode === "pad") return pad ? <PadGlyph button="view" family={family} className="me-1" /> : null;
  if (mode === "keyboard") {
    return (
      <span aria-hidden className="me-1 inline-flex">
        <KeysFromString keys="Alt + N" />
      </span>
    );
  }
  return null;
}

export interface NotificationCardProps {
  item: NotificationItem;
  /** Driving: compact, on the HUD's glass, no buttons, no countdown */
  quiet?: boolean;
  /** Drawn before the actions (the jump key) */
  extra?: React.ReactNode;
  onAction?: (action: NotificationAction) => void;
  onClose?: () => void;
}

/**
 * A status message: the tone's icon (colour is never alone) and hairline on a carbon pill, one line. With a second
 * line, progress or two actions it opens into a card with the tile's corners. A countdown hairline drains along its
 * foot while it runs.
 */
export function NotificationCard({ item, quiet = false, extra, onAction, onClose }: NotificationCardProps) {
  const tx = useTranslations("common.notifications");
  const titleId = useId();
  const tone = NOTIFICATION_TONE[item.tone];
  const actions = quiet ? [] : item.actions;
  const close = !quiet && item.dismissible && actions.length < 2 && onClose;
  const rich = !quiet && (item.detail !== null || item.progress !== null || actions.length > 1);
  const icon = item.icon ?? NOTIFICATION_ICON[item.tone];
  const run = (a: NotificationAction) => (onAction ? onAction(a) : a.onPress());
  // Driving, a title too long for one line wraps to two (line-clamp): measured, so the pill can take the tile's corners
  const quietTitleRef = useRef<HTMLSpanElement>(null);
  const [quietWraps, setQuietWraps] = useState(false);
  useLayoutEffect(() => {
    const el = quietTitleRef.current;
    if (!quiet || !el) {
      setQuietWraps(false);
      return;
    }
    const check = () => {
      const line = parseFloat(getComputedStyle(el).lineHeight) || 18;
      setQuietWraps(el.offsetHeight > line * 1.5);
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [quiet, item.title, item.detail]);
  const buttons =
    extra || actions.length || close ? (
      <span className={cx("lc-n-body flex shrink-0 items-center gap-1", rich ? "justify-end" : "ms-1")}>
        {extra}
        {actions.map((a, i) => (
          <Button key={a.label} size="sm" variant={a.variant ?? (i === 0 ? "secondary" : "ghost")} data-n-action="" onClick={() => run(a)}>
            {a.label}
          </Button>
        ))}
        {close ? (
          <IconButton size="sm" variant="ghost" icon={<Icon name="close" />} aria-label={tx("dismiss")} data-n-action="" data-n-dismiss="" onClick={onClose} />
        ) : null}
      </span>
    ) : null;

  if (quiet) {
    // A second line (the detail, or a title too long for one) opens the pill into the tile's corners
    const tall = item.detail !== null || quietWraps;
    const title = (
      <span
        ref={quietTitleRef}
        className={cx(
          "min-w-0 line-clamp-2 text-lc-ui-sm leading-snug font-semibold text-lc-chalk",
          item.detail === null ? "lc-n-body" : undefined,
        )}
      >
        {item.title}
      </span>
    );
    return (
      <div
        className={cx(
          "lc-n-surface relative flex min-h-9 max-w-full items-center gap-2 bg-lc-void/88 ps-3 pe-4 shadow-lc-pop inset-ring inset-ring-white/10",
          tall ? "rounded-lc-tile py-1.5" : "rounded-lc-action py-1",
        )}
      >
        <span aria-hidden className={cx("inline-flex shrink-0 [&_svg]:size-4", TONE_TEXT[tone])}>
          {icon}
        </span>
        {item.detail === null ? (
          title
        ) : (
          <span className="lc-n-body flex min-w-0 flex-col">
            {title}
            <span className="truncate text-lc-caption text-lc-fog">{item.detail}</span>
          </span>
        )}
        {item.hint ? <InputHint {...item.hint} className="lc-n-body" /> : null}
        {item.count > 1 ? <Count n={item.count} /> : null}
      </div>
    );
  }

  if (!rich) {
    return (
      <div
        className={cx(
          "lc-n-surface relative flex min-h-11 max-w-full items-center gap-2.5 rounded-lc-action bg-lc-carbon/95 py-1.5 ps-3.5 shadow-lc-pop inset-shadow-lc-edge",
          buttons ? "pe-1.5" : "pe-5",
          TONE_HAIRLINE[tone],
        )}
      >
        <span aria-hidden className={cx("inline-flex shrink-0", TONE_TEXT[tone])}>
          {icon}
        </span>
        <span className="lc-n-body flex min-w-0 items-center gap-2">
          <span className="min-w-0 text-lc-ui leading-snug font-semibold text-lc-chalk">{item.title}</span>
          {item.hint ? <InputHint {...item.hint} /> : null}
          {item.count > 1 ? <Count n={item.count} /> : null}
        </span>
        {buttons}
        <span className={TONE_TEXT[tone]}>
          <TimeBar item={item} inset="inset-x-6" />
        </span>
      </div>
    );
  }

  return (
    <div
      className={cx(
        "lc-n-surface relative flex w-96 max-w-full items-start gap-3 rounded-lc-tile bg-lc-carbon/95 py-3 ps-3.5 pe-3 shadow-lc-pop inset-shadow-lc-edge",
        TONE_HAIRLINE[tone],
      )}
    >
      <span aria-hidden className={cx("mt-px inline-flex shrink-0", TONE_TEXT[tone])}>
        {icon}
      </span>
      <div className="lc-n-body flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2">
            <span id={titleId} className="min-w-0 text-lc-ui leading-snug font-semibold text-lc-chalk">
              {item.title}
            </span>
            {item.count > 1 ? <Count n={item.count} /> : null}
          </span>
          {close ? (
            <IconButton
              size="sm"
              variant="ghost"
              icon={<Icon name="close" />}
              aria-label={tx("dismiss")}
              data-n-action=""
              data-n-dismiss=""
              className="-me-1 -mt-1.5 -mb-1"
              onClick={onClose}
            />
          ) : null}
        </div>
        {item.detail !== null ? <span className="text-lc-ui-sm leading-snug text-lc-fog">{item.detail}</span> : null}
        {item.progress !== null ? (
          <ProgressBar
            value={item.progress}
            labelledBy={titleId}
            tone={item.progress === 1 ? "good" : tone === "neutral" ? "info" : tone}
            size="sm"
            className="mt-1.5"
          />
        ) : null}
        {actions.length || extra ? (
          <span className="mt-2 flex flex-wrap items-center justify-end gap-1">
            {extra}
            {actions.map((a, i) => (
              <Button key={a.label} size="sm" variant={a.variant ?? (i === 0 ? "secondary" : "ghost")} data-n-action="" onClick={() => run(a)}>
                {a.label}
              </Button>
            ))}
          </span>
        ) : null}
      </div>
      <span className={TONE_TEXT[tone]}>
        <TimeBar item={item} inset="inset-x-4" />
      </span>
    </div>
  );
}

/* ---- The stack -------------------------------------------------------------------------------------------------- */

/** What the centre asks of a stack: move the cursor to one of its messages, or give the cursor back */
interface StackHandle {
  focusAction(id: string): boolean;
  hasFocus(): boolean;
  giveBack(): void;
}
const StackRegistry = createContext<Map<string, StackHandle> | null>(null);

export interface NotificationStackProps {
  /** The shown messages of this place (any order: the newest is drawn in front) */
  items: readonly NotificationItem[];
  /** The edge it grows from */
  edge: Edge;
  /** The store, for holding the timers under the pointer and for swipes; none for a plain list */
  store: NotificationStore | null;
  /**
   * How a finger dismisses a message: `x` sideways only (the page still scrolls under a vertical move: a prompt, a
   * slot inside a scroller), `xy` sideways or toward its edge (it takes every gesture: a toast at the top). Default `x`
   */
  swipe?: "x" | "xy";
  /** The slot name held while the pointer or the cursor is on it */
  place: NotificationSlotName;
  quiet?: boolean;
  /** Draws one message */
  render: (item: NotificationItem, ctx: { jump: boolean; quiet: boolean }) => React.ReactNode;
  /** The message that shows the jump key */
  jumpId?: string | null;
  /** Its messages apply `.lc-ui-zoom` themselves (a portal into an unzoomed root) */
  zoom?: boolean;
  /**
   * The tier of the screen it is drawn over (the centre's `over`): a modal dialog outside the kit at or under it is that
   * screen, so it never takes the Esc of a message holding the cursor
   */
  over?: string | null;
  label?: string;
  className?: string;
}

/** The cursor is the keyboard's or a pad's (the device the page last saw), not the pointer's hover */
const keyboardCursor = (el: Element | null): boolean => {
  const device = document.documentElement.dataset.input;
  return device === "keyboard" || device === "pad" || (!device && Boolean(el?.matches(":focus-visible")));
};

/**
 * Messages stacked from an edge. Compressed, the newest is in front and the older ones show as edges behind it, drawn
 * smaller; the pointer or the cursor on it lays them out one under another. Every place is a transform worked out from
 * the messages' measured sizes (layout px, so the menus' zoom divides out), and the stack reflows by transitions on it.
 */
export function NotificationStack({
  items,
  edge,
  store,
  swipe = "x",
  place,
  quiet = false,
  render,
  jumpId = null,
  zoom = false,
  over = null,
  label,
  className,
}: NotificationStackProps) {
  const entries = useEntries(items);
  const listRef = useRef<HTMLOListElement>(null);
  const els = useRef(new Map<string, HTMLLIElement>());
  const sizes = useRef(new Map<string, { w: number; h: number }>());
  const lastPlace = useRef(new Map<string, Place>());
  const [, remeasured] = useReducer((n: number) => n + 1, 0);
  const [hover, setHover] = useState(false);
  const [focusIn, setFocusIn] = useState(false);
  const [touchOpen, setTouchOpen] = useState(false);
  const [forced, setForced] = useState(false);
  const [owned, setOwned] = useState(false);
  const jumped = useRef(false);
  const hadFocus = useRef(false);
  const returnTo = useRef<HTMLElement | null>(null);
  const registry = useContext(StackRegistry);

  const active = entries.filter((e) => e.leftAt === null).sort((a, b) => b.item.order - a.item.order);
  const expanded = !quiet && active.length > 1 && (hover || focusIn || touchOpen || forced);
  const holding = hover || focusIn || touchOpen;

  // Held while the pointer or the cursor is on it, so a message is never spent while it is being read
  useEffect(() => {
    if (!store || !holding) return;
    return store.hold(place);
  }, [store, holding, place]);

  // A touch lays a compressed stack out for a while
  useEffect(() => {
    if (!touchOpen) return;
    const t = window.setTimeout(() => setTouchOpen(false), TOUCH_OPEN_MS);
    return () => window.clearTimeout(t);
  }, [touchOpen]);

  // Measured in layout px (offsetWidth and offsetHeight are not zoomed or transformed), before the frame is painted
  const measure = useCallback(() => {
    let changed = false;
    for (const [id, el] of els.current) {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const was = sizes.current.get(id);
      if (!was || was.w !== w || was.h !== h) {
        sizes.current.set(id, { w, h });
        changed = true;
      }
    }
    for (const id of [...sizes.current.keys()]) if (!els.current.has(id)) sizes.current.delete(id);
    if (changed) remeasured();
  }, []);
  useLayoutEffect(measure);
  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    observer.current = ro;
    for (const el of els.current.values()) ro.observe(el);
    return () => {
      ro.disconnect();
      observer.current = null;
    };
  }, [measure]);

  const placeOf = (): Map<string, Place> => {
    const out = new Map<string, Place>();
    const size = (id: string) => sizes.current.get(id) ?? { w: 0, h: 44 };
    const front = active[0] ? size(active[0].item.id) : { w: 0, h: 44 };
    const peek = quiet ? PEEK - 2 : PEEK;
    let along = 0;
    active.forEach((e, i) => {
      const s = size(e.item.id);
      let y = 0;
      let sx = 1;
      let sy = 1;
      if (expanded) {
        y = along;
        along += s.h + GAP;
      } else if (i > 0) {
        // Each fold a step narrower than the front, and no taller than the front and its peek (its top stays hidden)
        sy = 1 - 0.05 * i;
        if (s.h) sy = Math.max(0.2, Math.min(sy, (front.h + i * peek) / s.h));
        sx = front.w && s.w ? Math.max(0.2, (front.w - 2 * INSET * i) / s.w) : sy;
        y = front.h + i * peek - s.h * sy;
      }
      out.set(e.item.id, { y: edge === "top" ? y : -y, sx, sy, z: 50 - i, behind: !expanded && i > 0 });
    });
    return out;
  };
  const places = placeOf();
  for (const [id, p] of places) lastPlace.current.set(id, p);

  const giveBack = useCallback(() => {
    const to = returnTo.current;
    returnTo.current = null;
    jumped.current = false;
    if (to && to.isConnected && !to.closest("[inert]") && !(to as HTMLButtonElement).disabled) to.focus({ preventScroll: true });
    else if (listRef.current?.contains(document.activeElement)) (document.activeElement as HTMLElement | null)?.blur?.();
  }, []);

  // A message that held the cursor and went (its action, its timer, a newer one in its place) gives the cursor back
  useLayoutEffect(() => {
    if (!hadFocus.current) return;
    const a = document.activeElement;
    const list = listRef.current;
    if (!list) return;
    if (a && a !== document.body && list.contains(a) && !a.closest("[inert]")) return;
    if (!a || a === document.body || list.contains(a)) {
      hadFocus.current = false;
      setFocusIn(false);
      setOwned(false);
      giveBack();
    }
  });

  // The keyboard's or a pad's cursor in the stack: it takes the D-pad and A (its own menu navigation), Esc and B
  // dismiss the message under it, and an arrow off its edge hands the cursor back to where it came from
  const dismissFocused = useCallback(() => {
    const li = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-n-id]");
    const id = li?.dataset.nId;
    giveBack();
    if (id && store) store.dismiss(id, "user");
  }, [giveBack, store]);
  useFocusNav(listRef, { enabled: owned, onBack: dismissFocused, autoFocus: false });
  useMoveHandler((dir: Dir) => {
    const list = listRef.current;
    const from = document.activeElement as HTMLElement | null;
    if (!owned || !list || !from || !list.contains(from)) return false;
    const a = from.getBoundingClientRect();
    const ahead = focusables(list).some((el) => {
      if (el === from) return false;
      const b = el.getBoundingClientRect();
      const dx = b.left + b.width / 2 - (a.left + a.width / 2);
      const dy = b.top + b.height / 2 - (a.top + a.height / 2);
      return dir === "left" ? dx < -2 : dir === "right" ? dx > 2 : dir === "up" ? dy < -2 : dy > 2;
    });
    if (ahead) return false;
    giveBack();
    return true;
  });
  const token = useRef({}).current;
  const overNow = useRef(over);
  overNow.current = over;
  useEffect(() => {
    if (!owned) return;
    const pop = pushLayer(token, listRef.current);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !isTopLayer(token, listRef.current, overNow.current)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      dismissFocused();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      pop();
    };
  }, [owned, token, dismissFocused]);

  // The centre's jump: lay the stack out, then put the cursor on the message's first action
  useEffect(() => {
    if (!registry) return;
    const handle: StackHandle = {
      focusAction(id) {
        const li = els.current.get(id);
        if (!li) return false;
        returnTo.current = document.activeElement instanceof HTMLElement && !listRef.current?.contains(document.activeElement) ? document.activeElement : returnTo.current;
        jumped.current = true;
        setForced(true);
        requestAnimationFrame(() => {
          const target = li.querySelector<HTMLElement>("[data-n-action]:not([data-n-dismiss])") ?? li.querySelector<HTMLElement>("[data-n-action]");
          (target?.focus as ((o?: object) => void) | undefined)?.call(target, { preventScroll: true, focusVisible: true });
        });
        return true;
      },
      hasFocus: () => Boolean(listRef.current?.contains(document.activeElement)),
      giveBack,
    };
    registry.set(place, handle);
    return () => {
      if (registry.get(place) === handle) registry.delete(place);
    };
  }, [registry, place, giveBack]);

  const onPointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") return;
    setHover(false);
    // The pointer's hover put the focus on an action (focus-hover.ts): it goes back with the pointer
    if (listRef.current?.contains(document.activeElement) && !owned) {
      hadFocus.current = false;
      giveBack();
      setFocusIn(false);
    }
  };

  // The last message went with the pointer or the cursor on it: the list leaves the page with no pointerleave or blur
  // to say so, and a stack nothing hovers, holds or owns must not keep its slot's timers held, its Esc or its layer
  const empty = entries.length === 0;
  useLayoutEffect(() => {
    if (!empty) return;
    setHover(false);
    setFocusIn(false);
    setTouchOpen(false);
    setForced(false);
    setOwned(false);
    jumped.current = false;
    if (hadFocus.current) {
      hadFocus.current = false;
      giveBack();
    }
  }, [empty, giveBack]);

  // An empty list is not in the page (its name would be read for nothing)
  if (empty) return null;
  return (
    <ol
      ref={listRef}
      aria-label={label}
      data-n-edge={edge}
      // The menus' zoom applies once, to the whole stack, when its root does not already carry it
      className={cx("pointer-events-none relative m-0 list-none p-0", zoom ? "lc-ui-zoom" : undefined, className)}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") setHover(true);
      }}
      onPointerLeave={onPointerLeave}
      onPointerDown={(e) => {
        if (e.pointerType === "touch" && active.length > 1 && !expanded) setTouchOpen(true);
      }}
      onFocus={(e) => {
        if (!listRef.current?.contains(e.relatedTarget as Node | null) && e.relatedTarget instanceof HTMLElement) returnTo.current = e.relatedTarget;
        hadFocus.current = true;
        setFocusIn(true);
        if (jumped.current || keyboardCursor(e.target as Element)) setOwned(true);
      }}
      onBlur={(e) => {
        if (listRef.current?.contains(e.relatedTarget as Node | null)) return;
        hadFocus.current = false;
        jumped.current = false;
        setFocusIn(false);
        setOwned(false);
        setForced(false);
      }}
    >
      {entries.map((e) => {
        const id = e.item.id;
        const leaving = e.leftAt !== null;
        const p = (leaving ? lastPlace.current.get(id) : places.get(id)) ?? { y: 0, sx: 1, sy: 1, z: 1, behind: false };
        return (
          <StackItem
            key={id}
            item={e.item}
            edge={edge}
            place={p}
            leaving={leaving}
            expanded={expanded}
            swipe={store && !quiet ? swipe : null}
            onSwipe={() => store?.dismiss(id, "swipe")}
            register={(el) => {
              if (el) {
                els.current.set(id, el);
                observer.current?.observe(el);
              } else {
                const was = els.current.get(id);
                if (was) observer.current?.unobserve(was);
                els.current.delete(id);
              }
            }}
          >
            {render(e.item, { jump: id === jumpId && !focusIn, quiet })}
          </StackItem>
        );
      })}
    </ol>
  );
}

interface StackItemProps {
  item: NotificationItem;
  edge: Edge;
  place: Place;
  leaving: boolean;
  expanded: boolean;
  /** Its swipe (none: not swipeable, and the page keeps every gesture) */
  swipe: "x" | "xy" | null;
  onSwipe: () => void;
  register: (el: HTMLLIElement | null) => void;
  children: React.ReactNode;
}

/** One message's box in the stack: placed by transform, swiped by touch, inert behind the front one and as it leaves */
function StackItem({ item, edge, place, leaving, expanded, swipe, onSwipe, register, children }: StackItemProps) {
  const ref = useRef<HTMLLIElement | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; axis: "x" | "y" | null; moved: boolean; samples: { t: number; x: number; y: number }[] } | null>(null);
  const [swiped, setSwiped] = useState<{ axis: "x" | "y"; out: number } | null>(null);
  const setRef = useCallback(
    (el: HTMLLIElement | null) => {
      ref.current = el;
      register(el);
    },
    // The stack's callback is made anew each render; the element is what matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const reset = (el: HTMLElement) => {
    el.removeAttribute("data-swiping");
    el.style.removeProperty("--lc-n-dx");
    el.style.removeProperty("--lc-n-dy");
    el.style.removeProperty("--lc-n-fade");
  };

  const onPointerDown = (e: React.PointerEvent<HTMLLIElement>) => {
    // One finger or one button at a time: a second pointer while one drags is not a new swipe
    if (!swipe || leaving || e.button !== 0 || drag.current) return;
    // A mouse presses the buttons; a finger may start a swipe anywhere
    if (e.pointerType === "mouse" && (e.target as Element).closest("button, a, input")) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null, moved: false, samples: [{ t: e.timeStamp, x: 0, y: 0 }] };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLLIElement>) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el || e.pointerId !== d.id) return;
    // The button came up where the item could not hear it (outside, before the drag took the pointer): no drag now
    if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
      drag.current = null;
      reset(el);
      return;
    }
    // Window px to the stack's own px (a zoomed menu)
    const z = uiZoomOf(el) || 1;
    const dx = (e.clientX - d.x) / z;
    const dy = (e.clientY - d.y) / z;
    if (!d.axis) {
      if (Math.hypot(dx, dy) < SWIPE_SLOP) return;
      d.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
      // Sideways only: a vertical move is the page's (a scroll), not a swipe
      if (d.axis === "y" && swipe !== "xy") {
        drag.current = null;
        return;
      }
      d.moved = true;
      el.setPointerCapture(e.pointerId);
      el.setAttribute("data-swiping", "");
    }
    d.samples.push({ t: e.timeStamp, x: dx, y: dy });
    if (d.samples.length > 6) d.samples.shift();
    const w = el.offsetWidth || 1;
    if (d.axis === "x") {
      el.style.setProperty("--lc-n-dx", `${dx}px`);
      el.style.setProperty("--lc-n-fade", String(Math.max(0.2, 1 - Math.abs(dx) / w)));
    } else {
      // Toward its own edge it follows the finger; away from it, it gives a little and no more
      const toward = edge === "top" ? dy < 0 : dy > 0;
      el.style.setProperty("--lc-n-dy", `${toward ? dy : dy * 0.2}px`);
      if (toward) el.style.setProperty("--lc-n-fade", String(Math.max(0.2, 1 - Math.abs(dy) / 80)));
    }
  };
  const onPointerEnd = (e: React.PointerEvent<HTMLLIElement>) => {
    const d = drag.current;
    const el = ref.current;
    // Another finger lifting is not the end of this one's swipe
    if (d && e.pointerId !== d.id) return;
    drag.current = null;
    if (!d || !el || !d.axis) return;
    const last = d.samples[d.samples.length - 1];
    const first = d.samples[0];
    const dt = Math.max(1, last.t - first.t);
    const w = el.offsetWidth || 1;
    let out = 0;
    if (e.type === "pointerup") {
      if (d.axis === "x") {
        const v = (last.x - first.x) / dt;
        if (Math.abs(last.x) > Math.max(SWIPE_MIN_PX, w * SWIPE_SHARE) || (Math.abs(v) > SWIPE_SPEED && Math.abs(last.x) > 12)) out = Math.sign(last.x || v);
      } else {
        const v = (last.y - first.y) / dt;
        const toward = edge === "top" ? -1 : 1;
        if (last.y * toward > 28 || (v * toward > SWIPE_SPEED * 0.8 && last.y * toward > 8)) out = toward;
      }
    }
    if (!out) {
      reset(el);
      return;
    }
    el.removeAttribute("data-swiping");
    setSwiped({ axis: d.axis, out });
    onSwipe();
  };

  const inert = leaving || place.behind;
  return (
    <li
      ref={setRef}
      data-n-id={item.id}
      data-state={leaving ? "exit" : "open"}
      data-edge={edge}
      data-behind={place.behind ? "" : undefined}
      data-expanded={expanded ? "" : undefined}
      data-swiped={swiped?.axis}
      data-swipe={swipe && !leaving ? swipe : undefined}
      inert={inert || undefined}
      aria-hidden={place.behind || undefined}
      className={cx(
        "lc-n-item absolute inset-x-0 mx-auto w-fit max-w-full",
        edge === "top" ? "top-0" : "bottom-0",
        inert ? "pointer-events-none" : "pointer-events-auto",
      )}
      style={
        {
          "--lc-n-y": `${place.y}px`,
          "--lc-n-sx": place.sx,
          "--lc-n-sy": place.sy,
          "--lc-n-out": swiped?.out ?? 0,
          "--lc-n-gap": `${GAP}px`,
          zIndex: place.z,
        } as React.CSSProperties
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={(e) => {
        // A swipe is not a press on what it started over
        if (swiped) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {children}
    </li>
  );
}

/* ---- Announcements ---------------------------------------------------------------------------------------------- */

const plain = (node: React.ReactNode): string => (typeof node === "string" ? node : typeof node === "number" ? String(node) : "");

/**
 * Says each message once as it shows, and again only when its words change (never for a countdown, a progress tick or
 * a repeat): politely, or at once for an urgent one. The drawn messages are not live regions, so their buttons are
 * never read out with them. Always in the page, even empty, so the first message is read too.
 *
 * A message showing for the first time also plays the interface sound's `notify` (once however many show together;
 * nothing while the sound is off or driving), unless `quiet`: one that shows while quiet stays silent after it too.
 */
export function NotificationAnnouncer({ items, quiet = false }: { items: readonly NotificationItem[]; quiet?: boolean }) {
  const said = useRef(new Map<string, number>());
  const [text, setText] = useState({ polite: "", assertive: "", n: 0 });
  useEffect(() => {
    let polite = "";
    let assertive = "";
    let fresh = false;
    for (const it of items) {
      if (it.status !== "shown" || said.current.get(it.id) === it.said) continue;
      if (!said.current.has(it.id)) fresh = true;
      said.current.set(it.id, it.said);
      const words = it.announce ?? [plain(it.title), plain(it.detail)].filter(Boolean).join(". ");
      if (!words) continue;
      if (it.priority === "urgent") assertive = assertive ? `${assertive} ${words}` : words;
      else polite = polite ? `${polite} ${words}` : words;
    }
    for (const id of [...said.current.keys()]) if (!items.some((i) => i.id === id)) said.current.delete(id);
    if (fresh && !quiet) queueUiSound("notify");
    if (!polite && !assertive) return;
    // The same words twice in a row are read again: a no-break space tells them apart
    setText((t) => ({
      polite: polite ? polite + (t.n % 2 ? " " : "") : t.polite,
      assertive: assertive ? assertive + (t.n % 2 ? " " : "") : t.assertive,
      n: t.n + 1,
    }));
  }, [items, quiet]);
  return (
    <>
      <LiveRegion visuallyHidden politeness="polite">
        {text.polite}
      </LiveRegion>
      <LiveRegion visuallyHidden politeness="assertive">
        {text.assertive}
      </LiveRegion>
    </>
  );
}

/* ---- The centre ------------------------------------------------------------------------------------------------- */

/** A tier messages can sit over: anything below the dialogs (`notice`), which always stay on top */
export type NotificationOver = Exclude<ZTier, "notice">;

export interface NotificationCentreProps {
  store?: NotificationStore;
  /** Driving: compact, top slot only, one or two at a time, no buttons, no countdown */
  quiet?: boolean;
  /** Something covers the messages (a loading screen): their timers hold */
  covered?: boolean;
  /**
   * The tier of the screen open now (`shell` for the title or pause menu, `menu` for Settings): both slots rise one step
   * over it, so a message is never drawn under the screen the player looks at, and stay under dialogs. Leave it out
   * with nothing open (top on `toast`, bottom on `prompt`). A screen that has a place of its own for messages mounts a
   * `NotificationSlot` instead
   */
  over?: NotificationOver | null;
  /** The tiers they sit on with nothing open (default `toast` for the top, `prompt` for the bottom) */
  tiers?: { top?: ZTier; bottom?: ZTier };
  /** Space past the safe area, as CSS lengths: the top slot clears a screen's header (default 1rem / 1.25rem) */
  topOffset?: string;
  bottomOffset?: string;
  /** Alt + N moves the cursor to the newest message with a choice (default true) */
  shortcut?: boolean;
  /**
   * The pad's View button does the same. Off by default: the game binds View to restart while driving, so the host
   * turns it on only while its menus own the pad (paused, a menu open), never during a drive
   */
  padJump?: boolean;
}

/** Shown messages of one place, the newest last, kept as one array while the snapshot holds */
const shownIn = (snap: NotificationSnapshot, place: string) => snap.items.filter((i) => i.status === "shown" && i.place === place);

const devWarn = (message: string) => {
  if (process.env.NODE_ENV !== "production") console.warn(`[notifications] ${message}`);
};

/** Runs an action inside its press, and dismisses its message even when the action throws */
const runAction = (store: NotificationStore, item: NotificationItem, a: NotificationAction) => {
  try {
    a.onPress();
  } finally {
    if (!a.keepOpen) store.dismiss(item.id, "action");
  }
};

/** A renderer draws `places` of the store while mounted (until then their messages wait unseen) */
function useAttach(store: NotificationStore, places: readonly string[], on: boolean): void {
  const key = places.join("\u0000");
  useEffect(() => {
    if (!on) return;
    const off = key.split("\u0000").map((p) => store.attach(p));
    return () => off.forEach((f) => f());
  }, [store, key, on]);
}

/** The centres mounted on each store, first first: only the first draws and speaks */
const centres = new WeakMap<NotificationStore, { list: object[]; listeners: Set<() => void> }>();
function centresOf(store: NotificationStore) {
  let rec = centres.get(store);
  if (!rec) centres.set(store, (rec = { list: [], listeners: new Set() }));
  return rec;
}
function useCentreOwner(store: NotificationStore, token: object): boolean {
  const rec = centresOf(store);
  const subscribe = useCallback(
    (l: () => void) => {
      rec.listeners.add(l);
      return () => {
        rec.listeners.delete(l);
      };
    },
    [rec],
  );
  const owner = useSyncExternalStore(
    subscribe,
    () => rec.list[0] === token,
    () => false,
  );
  useEffect(() => {
    rec.list.push(token);
    if (rec.list.length > 1) devWarn("a second NotificationCentre on one store draws nothing: mount one per store");
    for (const l of [...rec.listeners]) l();
    return () => {
      const i = rec.list.indexOf(token);
      if (i >= 0) rec.list.splice(i, 1);
      for (const l of [...rec.listeners]) l();
    };
  }, [rec, token]);
  return owner;
}

/** A slot's z-index: its own tier, or one step over the screen open now (CSS works the numbers out from the tokens) */
const zOver = (base: ZTier, over: NotificationOver | null | undefined): React.CSSProperties | undefined =>
  over ? { zIndex: `max(var(--z-lc-${base}), calc(var(--z-lc-${over}) + 1))` } : undefined;

/** A host's own slot (`slot`), or a centre's: drawn where it is mounted, no portal */
export interface NotificationSlotProps {
  slot: NotificationSlotName;
  store?: NotificationStore;
  /** The edge it grows from inside its container (default `bottom`) */
  edge?: Edge;
  /** How many show at once (default 3); put back as it was when the slot goes */
  max?: number;
  /** Its name for screen readers (default "Messages on this screen") */
  label?: string;
  /**
   * How its box is positioned (default `relative`, as it always was). `absolute`, `fixed` or `sticky` with the
   * placing classes in `className` (`inset-x-0 bottom-4`), since `cx` joins classes without merging them; `null` sets
   * none, for a `className` that positions it by itself
   */
  position?: "relative" | "absolute" | "fixed" | "sticky" | "static" | null;
  className?: string;
}

/**
 * A slot drawn inside a host's own container, for a screen with a place of its own (Settings' sticky foot): no portal
 * and no zoom of its own (it takes the host's). Its messages come through `notify({ slot })`, and wait unseen while no
 * slot of that name is mounted.
 */
export function NotificationSlot({ slot, store = defaultStore, edge = "bottom", max, label, position = "relative", className }: NotificationSlotProps) {
  const tx = useTranslations("common.notifications");
  const snap = useNotifications(store);
  useEffect(() => {
    if (max === undefined) return;
    return store.configureSlot(slot, { max, quietMax: Math.min(max, 2) });
  }, [store, slot, max]);
  useAttach(store, [slot], true);
  const items = useMemo(() => shownIn(snap, slot), [snap, slot]);
  const own = useMemo(() => snap.items.filter((i) => i.place === slot), [snap, slot]);
  return (
    <div className={cx("pointer-events-none", position ?? undefined, "flex w-full justify-center", className)}>
      <NotificationAnnouncer items={own} quiet={snap.quiet} />
      <NotificationStack
        items={items}
        edge={edge}
        store={store}
        swipe="x"
        place={slot}
        quiet={snap.quiet}
        label={label ?? tx("screenRegion")}
        className="w-full max-w-[30rem]"
        render={(item, ctx) => (
          <NotificationCard item={item} quiet={ctx.quiet} onAction={(a) => runAction(store, item, a)} onClose={() => store.dismiss(item.id, "user")} />
        )}
      />
    </div>
  );
}

/**
 * Where the game's messages show: status toasts at the top centre, one prompt at a time at the bottom centre, each
 * clear of the safe area and inside the UI frame on three screens (portalled like a dialog, the zoom applied once).
 * Mount it once per store (a second one on the same store draws nothing). `quiet` while driving, `covered` while a
 * loading screen is over it, `over` with the tier of the screen open now.
 *
 * The keyboard reaches a message with a choice by Alt + N (the newest one), and a pad by View where the host allows it
 * (`padJump`); from there the D-pad moves between its buttons, A presses, B, Esc or Backspace dismisses it and gives the
 * cursor back, and an arrow off its edge gives the cursor back without dismissing. Tab reaches its buttons as well.
 * Nothing takes the focus by itself.
 */
export function NotificationCentre({
  store = defaultStore,
  quiet = false,
  covered = false,
  over = null,
  tiers,
  topOffset = "1rem",
  bottomOffset = "1.25rem",
  shortcut = true,
  padJump = false,
}: NotificationCentreProps) {
  const tx = useTranslations("common.notifications");
  const snap = useNotifications(store);
  const token = useRef({}).current;
  const owner = useCentreOwner(store, token);
  // Every centre's say counts (quiet while any is driving); each takes back only its own
  useEffect(() => {
    store.setQuiet(quiet, token);
    return () => store.setQuiet(false, token);
  }, [store, quiet, token]);
  useEffect(() => {
    store.setCovered(covered, token);
    return () => store.setCovered(false, token);
  }, [store, covered, token]);
  useAttach(store, ["top", "bottom"], owner);

  const top = useMemo(() => (owner ? shownIn(snap, "top") : []), [snap, owner]);
  const bottom = useMemo(() => (owner ? shownIn(snap, "bottom") : []), [snap, owner]);
  // A host's own slot announces its own messages
  const own = useMemo(() => snap.items.filter((i) => i.place === "top" || i.place === "bottom"), [snap]);
  // Mounted while there is something to draw, and through the last exit; picked up afresh each time, so it lands in
  // the UI frame once there is one
  const { mounted } = usePresence(top.length + bottom.length > 0, { enter: "base", exit: "fast", appear: false });
  const root = useLayerRoot(mounted, () => null);
  const registry = useRef(new Map<string, StackHandle>()).current;
  const overNow = useRef(over);
  overNow.current = over;

  // The newest message with a choice, which the jump key reaches (none while driving)
  const jumpTarget = useMemo(() => {
    if (snap.quiet) return null;
    let best: NotificationItem | null = null;
    for (const i of [...top, ...bottom]) if (i.actions.length && (!best || i.order > best.order)) best = i;
    return best;
  }, [snap.quiet, top, bottom]);

  // Read by the listeners through refs, so a progress tick (a new item each time) never restarts them
  const target = useRef(jumpTarget);
  target.current = jumpTarget;
  const jump = useCallback(() => {
    for (const h of registry.values()) {
      if (h.hasFocus()) {
        h.giveBack();
        return;
      }
    }
    const t = target.current;
    if (t) registry.get(t.place)?.focusAction(t.id);
  }, [registry]);
  const free = useCallback(
    () =>
      [...registry.values()].some((h) => h.hasFocus()) ||
      (!isMenuNavSuspended() &&
        holdingLayerCount() === 0 &&
        !isTextEntry(document.activeElement) &&
        // A modal dialog drawn outside the kit holds the page, unless it is the screen the centre was told it sits
        // over (`over`: Settings and the career screen call themselves modal dialogs, on the menu tier)
        foreignModals(overNow.current).length === 0),
    [registry],
  );

  const hasTarget = Boolean(jumpTarget);
  useEffect(() => {
    if (!shortcut || !hasTarget || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== "KeyN" || e.repeat || !free()) return;
      e.preventDefault();
      e.stopPropagation();
      jump();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shortcut, hasTarget, free, jump]);

  // The pad's View button, where the host lets the pad jump: read only while a message with a choice is up, on its
  // press edge (a View already held when the poll starts is not a press)
  const viewWas = useRef(true);
  useEffect(() => {
    if (!padJump || !hasTarget || typeof window === "undefined") return;
    const viewDown = () => connectedPads().some((p) => p.mapping === "standard" && Boolean(p.buttons[8]?.pressed));
    viewWas.current = viewDown();
    let raf = 0;
    const poll = () => {
      raf = requestAnimationFrame(poll);
      const down = viewDown();
      if (down && !viewWas.current && free()) jump();
      viewWas.current = down;
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [padJump, hasTarget, free, jump]);

  const zoom = !inheritsZoom(root);
  const hint = (show: boolean) => (show && shortcut ? <JumpHint pad={padJump} /> : null);

  return (
    <>
      {owner ? <NotificationAnnouncer items={own} quiet={quiet || snap.quiet} /> : null}
      {mounted && root
        ? createPortal(
            <StackRegistry.Provider value={registry}>
              <div
                className={cx("pointer-events-none fixed inset-x-0 top-0 flex justify-center", Z[tiers?.top ?? "toast"])}
                // Physical sides for the physical safe areas: the slot is centred, so it reads the same right to left
                style={{
                  paddingTop: `calc(env(safe-area-inset-top, 0px) + ${topOffset})`,
                  paddingLeft: "max(1rem, env(safe-area-inset-left))",
                  paddingRight: "max(1rem, env(safe-area-inset-right))",
                  ...zOver(tiers?.top ?? "toast", over),
                }}
              >
                <NotificationStack
                  items={top}
                  edge="top"
                  store={store}
                  swipe="xy"
                  place="top"
                  quiet={snap.quiet}
                  zoom={zoom}
                  over={over}
                  jumpId={jumpTarget?.place === "top" ? jumpTarget.id : null}
                  label={tx("region")}
                  className="w-full max-w-[30rem]"
                  render={(item, ctx) => (
                    <NotificationCard
                      item={item}
                      quiet={ctx.quiet}
                      extra={hint(ctx.jump)}
                      onAction={(a) => runAction(store, item, a)}
                      onClose={() => store.dismiss(item.id, "user")}
                    />
                  )}
                />
              </div>
              <div
                className={cx("pointer-events-none fixed inset-x-0 bottom-0 flex justify-center", Z[tiers?.bottom ?? "prompt"])}
                style={{
                  paddingBottom: `calc(env(safe-area-inset-bottom, 0px) + ${bottomOffset})`,
                  paddingLeft: "max(1rem, env(safe-area-inset-left))",
                  paddingRight: "max(1rem, env(safe-area-inset-right))",
                  ...zOver(tiers?.bottom ?? "prompt", over),
                }}
              >
                <NotificationStack
                  items={bottom}
                  edge="bottom"
                  store={store}
                  swipe="x"
                  place="bottom"
                  quiet={snap.quiet}
                  zoom={zoom}
                  over={over}
                  jumpId={jumpTarget?.place === "bottom" ? jumpTarget.id : null}
                  label={tx("promptsRegion")}
                  className="w-full max-w-[44rem]"
                  render={(item, ctx) => (
                    <PromptPill
                      icon={item.icon ?? undefined}
                      detail={item.detail}
                      tone={item.tone}
                      hint={item.hint}
                      actions={item.actions}
                      compact={ctx.quiet}
                      extra={hint(ctx.jump)}
                      onAction={(a) => runAction(store, item, a)}
                      onDismiss={item.dismissible ? () => store.dismiss(item.id, "user") : undefined}
                    >
                      {item.title}
                    </PromptPill>
                  )}
                />
              </div>
            </StackRegistry.Provider>,
            root,
          )
        : null}
    </>
  );
}
