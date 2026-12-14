"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { Icon } from "./icons/Icon";
import { NotificationAnnouncer, NotificationStack } from "./NotificationCentre";
import { createNotificationStore, type NotificationItem, type NotificationStore, type NotificationTone } from "./notifications";
import { cx, TONE_HAIRLINE, TONE_TEXT } from "./styles";

export type ToastTone = "neutral" | "info" | "good" | "warn" | "bad";

const TONE_ICON: Record<ToastTone, React.ReactNode> = {
  neutral: <Icon name="info" size="md" />,
  info: <Icon name="info" size="md" />,
  good: <Icon name="success" size="md" />,
  warn: <Icon name="warning" size="md" />,
  bad: <Icon name="error" size="md" />,
};

/** A toast's tone as a notification's, and back */
const TO_NOTIFICATION: Record<ToastTone, NotificationTone> = { neutral: "neutral", info: "info", good: "success", warn: "caution", bad: "danger" };
const TO_TOAST: Record<NotificationTone, ToastTone> = { neutral: "neutral", info: "info", success: "good", caution: "warn", danger: "bad" };

/** Inside a stack, which brings it in and out itself */
const InStack = createContext(false);

export interface ToastProps {
  /** Tone by icon and hairline, never by fill */
  tone?: ToastTone;
  /** Replaces the tone's own icon */
  icon?: React.ReactNode;
  /** One line */
  children: React.ReactNode;
  /** An action at the end ("Undo"), a small ghost `Button` */
  action?: React.ReactNode;
  className?: string;
}

/**
 * One toast: a pill with an icon and one line. On its own it rises in as it mounts; in a `ToastRegion` (or the
 * notification centre) the stack brings it in and takes it out again.
 */
export function Toast({ tone = "neutral", icon, children, action, className }: ToastProps) {
  const inStack = useContext(InStack);
  return (
    <div
      className={cx(
        inStack ? undefined : "lc-toast-in",
        "lc-n-surface pointer-events-auto relative flex min-h-11 max-w-full items-center gap-2.5 rounded-lc-action bg-lc-carbon/95 py-1.5 ps-3.5 shadow-lc-pop",
        action ? "pe-1.5" : "pe-5",
        TONE_HAIRLINE[tone],
        className,
      )}
    >
      <span aria-hidden className={cx("inline-flex shrink-0", TONE_TEXT[tone])}>
        {icon ?? TONE_ICON[tone]}
      </span>
      <span className="lc-n-body min-w-0 text-lc-ui leading-snug font-semibold text-lc-chalk">{children}</span>
      {action ? <span className="lc-n-body ms-1 inline-flex shrink-0">{action}</span> : null}
    </div>
  );
}

export interface ToastItem {
  id: number;
  message: React.ReactNode;
  tone?: ToastTone;
  icon?: React.ReactNode;
}

/** The store behind a `useToasts` list, so its region can hold the timers under the pointer */
const STORE_LINK = Symbol("lc-toast-store");
type LinkedToasts = readonly ToastItem[] & { [STORE_LINK]?: NotificationStore };

const TOAST_SLOT = "toasts";
const EMPTY_TOASTS: ToastItem[] = [];

/** A toast list as stack entries (a list built by hand, with no store behind it) */
function asItems(toasts: readonly ToastItem[], cache: Map<number, { from: ToastItem; item: NotificationItem }>): NotificationItem[] {
  const out: NotificationItem[] = [];
  const keep = new Set<number>();
  toasts.forEach((t, i) => {
    keep.add(t.id);
    const was = cache.get(t.id);
    if (was && was.from === t) {
      out.push(was.item);
      return;
    }
    const item: NotificationItem = {
      id: `t${t.id}`,
      key: null,
      slot: TOAST_SLOT,
      place: TOAST_SLOT,
      tone: TO_NOTIFICATION[t.tone ?? "neutral"],
      priority: "normal",
      title: t.message,
      detail: null,
      icon: t.icon ?? null,
      progress: null,
      actions: [],
      hint: null,
      dismissible: false,
      driving: true,
      announce: null,
      status: "shown",
      count: 1,
      said: 1,
      order: t.id + i / 1000,
      total: null,
      left: null,
      running: false,
    };
    cache.set(t.id, { from: t, item });
    out.push(item);
  });
  for (const id of [...cache.keys()]) if (!keep.has(id)) cache.delete(id);
  return out;
}

/**
 * Where toasts appear: bottom centre, clear of the safe area. Render it once per screen; it stays in the page while
 * empty so the first toast is read out too. The newest is in front and older ones show as edges behind it; the pointer
 * on them lays them out and holds their timers; each comes in and goes out on the house curve.
 */
export function ToastRegion({ toasts, className }: { toasts: readonly ToastItem[]; className?: string }) {
  const tx = useTranslations("common.notifications");
  const store = (toasts as LinkedToasts)[STORE_LINK] ?? null;
  const cache = useRef(new Map<number, { from: ToastItem; item: NotificationItem }>());
  const snap = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.getSnapshot ?? emptySnapshot,
    store?.getServerSnapshot ?? emptySnapshot,
  );
  const items = useMemo(
    () => (store ? snap.items.filter((i) => i.status === "shown" && i.place === TOAST_SLOT) : asItems(toasts, cache.current)),
    [store, snap, toasts],
  );
  const byId = useMemo(() => new Map(toasts.map((t) => [`t${t.id}`, t])), [toasts]);
  return (
    <div
      className={cx(
        "pointer-events-none fixed right-[max(1rem,env(safe-area-inset-right))] left-[max(1rem,env(safe-area-inset-left))] bottom-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] z-(--z-lc-toast) mx-auto flex w-120 max-w-[calc(100%-2rem)] flex-col items-center gap-2",
        className,
      )}
    >
      <NotificationAnnouncer items={items} />
      <InStack.Provider value>
        <NotificationStack
          items={items}
          edge="bottom"
          store={store}
          place={TOAST_SLOT}
          label={tx("screenRegion")}
          className="w-full"
          render={(item) => {
            const t = byId.get(item.id);
            return (
              <Toast tone={t?.tone ?? TO_TOAST[item.tone]} icon={t?.icon ?? item.icon ?? undefined}>
                {t?.message ?? item.title}
              </Toast>
            );
          }}
        />
      </InStack.Provider>
    </div>
  );
}

const noSubscribe = () => () => {};
const EMPTY_SNAPSHOT = createNotificationStore().getServerSnapshot();
const emptySnapshot = () => EMPTY_SNAPSHOT;

/** Two toast lists that draw the same: same toasts, same words, tone and icon, in the same order */
const sameToasts = (a: readonly ToastItem[], b: readonly ToastItem[]) =>
  a.length === b.length && a.every((t, i) => t.id === b[i].id && t.message === b[i].message && t.tone === b[i].tone && t.icon === b[i].icon);

/**
 * Toast state for a screen: `show` adds one that leaves on its own after `duration` ms (default 4 s), `dismiss`
 * removes one now. Pass `toasts` to a `ToastRegion`. At most three show at once: a fourth waits until the oldest has
 * been on screen for 1.5 s, then takes its place. Their time runs only while the screen is mounted and the tab is in
 * view, and holds while the pointer is on them. Everything stops when the screen unmounts.
 *
 * `toasts` keeps its identity while nothing drawn changes (a timer starting or stopping is not a change). It carries a
 * link to its store, so pass it to `ToastRegion` as it is: a copy (`filter`, `map`, a spread) still draws, with its
 * motion, but without the store the region can no longer hold the timers under the pointer.
 */
export function useToasts(duration = 4000) {
  const [store] = useState(() => createNotificationStore({ slots: { [TOAST_SLOT]: { max: 3, quietMax: 3, kind: "stack" } } }));
  const next = useRef(1);
  const tones = useRef(new Map<number, { tone?: ToastTone; icon?: React.ReactNode; message: React.ReactNode }>());
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  // The screen draws its toasts (by a region or by hand) while it is mounted; when it goes, so do they and their timers
  useEffect(() => {
    const detach = store.attach(TOAST_SLOT);
    return () => {
      detach();
      store.reset();
    };
  }, [store]);

  const last = useRef<ToastItem[]>(EMPTY_TOASTS);
  const toasts = useMemo(() => {
    const shown = snap.items.filter((i) => i.status === "shown");
    if (!shown.length && !snap.items.length) tones.current.clear();
    const list: ToastItem[] = shown.map((i) => {
      const id = Number(i.id.slice(1));
      const t = tones.current.get(id);
      return { id, message: t?.message ?? i.title, tone: t?.tone ?? TO_TOAST[i.tone], icon: t?.icon };
    });
    if (sameToasts(list, last.current) && last.current !== EMPTY_TOASTS) return last.current;
    Object.defineProperty(list, STORE_LINK, { value: store, enumerable: false });
    last.current = list;
    return list;
  }, [snap, store]);

  const dismiss = useCallback(
    (id: number) => {
      store.dismiss(`t${id}`, "program");
      tones.current.delete(id);
    },
    [store],
  );

  const show = useCallback(
    (message: React.ReactNode, options: { tone?: ToastTone; icon?: React.ReactNode } = {}) => {
      const id = next.current++;
      tones.current.set(id, { ...options, message });
      store.notify({
        id: `t${id}`,
        slot: TOAST_SLOT,
        title: message,
        tone: TO_NOTIFICATION[options.tone ?? "neutral"],
        icon: options.icon,
        duration,
      });
      return id;
    },
    [store, duration],
  );

  return { toasts, show, dismiss };
}
