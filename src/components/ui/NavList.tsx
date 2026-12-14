"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { focusZone, useMoveHandler } from "@/components/menu/useFocusNav";
import { edgeFadeStyle, NO_EDGES, sameEdges, stripEdges, type StripEdges } from "./edge-fade";
import { useSlidingIndicator } from "./sliding-indicator";
import { CHOSEN_INK, CHOSEN_MARK, CHOSEN_PILL, CURSOR_PILL, cx, GROUP_CURSOR_INK, HOVER_PILL, MOTION, PRESSED_PILL } from "./styles";
import { Tooltip } from "./Tooltip";

export interface NavListItem<T extends string> {
  id: T;
  label: string;
  /** Icon on the left (20 px) */
  icon?: React.ReactNode;
  /** A number after the label (settings changed, items inside) */
  count?: number;
  /** Accessible meaning of the count ("3 changed") */
  countLabel?: string;
  /** A state badge after the label, in place of the count */
  badge?: React.ReactNode;
}

export interface NavListProps<T extends string> {
  items: readonly NavListItem<T>[];
  value: T;
  onChange: (id: T) => void;
  "aria-label": string;
  /** `data-nav-zone` of the list (default "nav") */
  navZone?: string;
  /** `data-nav-zone` of the pane beside it: right enters it */
  paneZone?: string;
  /** The id of the pane the list controls */
  panelId?: string;
  forceCursorOn?: T;
  className?: string;
  /**
   * A narrow column of icons, each category's name only for screen readers and as its tooltip: beside the pane on a
   * phone on its side (touch-ui.ts), where the row over the pane would take the height the pane needs
   */
  iconRail?: boolean;
}

/** The nearest ancestor of `el` holding the named zone, to look the pane up from the list */
function zoneRoot(el: Element | null, zone: string): Element | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    if (p.querySelector(`[data-nav-zone="${CSS.escape(zone)}"]`)) return p;
  }
  return null;
}

/**
 * The left column of a settings-style screen: categories with an icon, a label and a count or state. Up / down move
 * and choose; right enters the pane. The current category is chosen (white), the cursor volt. Hovering does not move
 * the cursor, since that would switch the pane under the pointer. On phones it turns into a row that scrolls sideways.
 *
 * The chosen fill is one marker, with a thin bar on its leading edge in the column, that glides to a category chosen
 * by a click or a shoulder button (useSlidingIndicator); up / down put it under the cursor at once.
 */
export function NavList<T extends string>({
  items,
  value,
  onChange,
  navZone = "nav",
  paneZone,
  panelId,
  forceCursorOn,
  className,
  iconRail = false,
  ...aria
}: NavListProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  // Each entry's name, for its tooltip: shown only while the name is cut short or kept for screen readers alone
  const [labelRefs] = useState(() => new Map<string, React.RefObject<HTMLSpanElement | null>>());
  const labelRef = (id: string) => {
    let r = labelRefs.get(id);
    if (!r) labelRefs.set(id, (r = { current: null }));
    return r;
  };
  const pointing = useRef(false);
  const { indicatorRef, ready } = useSlidingIndicator(
    listRef,
    '[role="tab"][aria-selected="true"]',
    value,
    items.map((it) => `${it.id}:${it.label}`).join("|"),
  );

  // On a phone the list is one sideways row: the ends with categories scrolled past them fade, so a cut-off label
  // reads as more to scroll rather than a clipped word (a column never scrolls sideways, so it never fades)
  const [edges, setEdges] = useState<StripEdges>(NO_EDGES);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const check = () => {
      const next = stripEdges(list);
      setEdges((e) => (sameEdges(e, next) ? e : next));
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(list);
    list.addEventListener("scroll", check, { passive: true });
    let live = true;
    document.fonts?.ready.then(() => {
      if (live) check();
    });
    return () => {
      live = false;
      ro.disconnect();
      list.removeEventListener("scroll", check);
    };
  }, [items.length]);

  const inList = () => {
    const a = document.activeElement;
    return Boolean(a && listRef.current?.contains(a));
  };
  const enterPane = (): boolean => {
    if (!paneZone || !inList()) return false;
    return focusZone(zoneRoot(listRef.current, paneZone), paneZone);
  };
  // The D-pad's right goes into the pane at its default row, not to whatever happens to sit nearest
  useMoveHandler((dir) => (dir === "right" ? enterPane() : false));

  // Chosen from outside (a shoulder button), or a tap whose focus came late: the cursor follows the choice
  useEffect(() => {
    const list = listRef.current;
    const active = document.activeElement;
    if (!list || !active || !list.contains(active)) return;
    const item = list.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(value)}"]`);
    if (item && item !== active) item.focus({ preventScroll: true });
    item?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [value]);

  const onFocus = (id: T) => (e: React.FocusEvent<HTMLButtonElement>) => {
    if (id === value) return;
    const from = e.relatedTarget as Node | null;
    if (pointing.current || (from && listRef.current?.contains(from))) {
      onChange(id);
      return;
    }
    const current = listRef.current?.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(value)}"]`);
    if (current) current.focus({ preventScroll: true });
    else onChange(id);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // The pane sits beside the list on the reading side: right, or left in a right-to-left language
    if (e.key === (getComputedStyle(e.currentTarget).direction === "rtl" ? "ArrowLeft" : "ArrowRight")) {
      if (enterPane()) e.preventDefault();
      return;
    }
    const keys: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, Home: -Infinity, End: Infinity };
    const d = keys[e.key];
    if (d === undefined) return;
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = d === -Infinity ? 0 : d === Infinity ? buttons.length - 1 : i + d;
    if (i < 0 || next < 0 || next >= buttons.length) return;
    e.preventDefault();
    buttons[next].focus({ preventScroll: true });
    buttons[next].scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-orientation="vertical"
      {...aria}
      data-nav-zone={navZone}
      onKeyDown={onKeyDown}
      onPointerDown={() => {
        pointing.current = true;
      }}
      onPointerUp={() => {
        pointing.current = false;
      }}
      onPointerLeave={() => {
        pointing.current = false;
      }}
      className={cx(
        "relative flex min-w-0 flex-col gap-1",
        !iconRail && "phone:flex-row phone:overflow-x-auto phone:[scrollbar-width:none]",
        className,
      )}
      style={edgeFadeStyle(edges)}
    >
      <span
        ref={indicatorRef}
        aria-hidden
        data-chosen=""
        className={cx(
          "lc-indicator",
          CHOSEN_MARK,
          iconRail
            ? "rounded-lc-pill"
            : cx(
                "rounded-lc-row phone:rounded-lc-pill",
                // The leading bar of a timing tower's current line; not on a phone's sideways row
                "before:absolute before:inset-y-3 before:start-1 before:w-0.75 before:rounded-full before:bg-lc-chalk/70 phone:before:hidden",
              ),
          ready ? undefined : "invisible",
        )}
      />
      {items.map((it) => {
        const chosen = it.id === value;
        return (
          <Tooltip key={it.id} content={it.label} describe={false} onlyWhenCut={labelRef(it.id)}>
            <button
              type="button"
              role="tab"
              data-nav-id={it.id}
              aria-selected={chosen}
              aria-controls={panelId}
              tabIndex={chosen ? 0 : -1}
              data-nav-default={chosen ? "" : undefined}
              data-cursor={forceCursorOn === it.id ? "" : undefined}
              onFocus={onFocus(it.id)}
              onClick={() => {
                if (!chosen) onChange(it.id);
              }}
              className={cx(
                iconRail
                  ? "group relative flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lc-pill"
                  : cx(
                      "group relative flex min-h-12 w-full min-w-0 cursor-pointer items-center gap-3 rounded-lc-row px-3.5 text-start",
                      "phone:min-h-11 phone:w-auto phone:shrink-0 phone:rounded-lc-pill phone:px-4",
                    ),
                "[&_svg]:size-5 [&_svg]:shrink-0",
                MOTION,
                chosen ? (ready ? CHOSEN_INK : CHOSEN_PILL) : cx("text-lc-slate", HOVER_PILL),
                PRESSED_PILL,
                CURSOR_PILL,
              )}
            >
              {it.icon ? (
                <span
                  aria-hidden
                  className={cx("inline-flex", chosen ? "text-lc-chalk" : "text-lc-slate group-hover:text-lc-fog", GROUP_CURSOR_INK)}
                >
                  {it.icon}
                </span>
              ) : null}
              {/* On a phone the row shows every category: the ones not chosen keep only their icon (the name stays for
                  screen readers and as the tooltip), so no category's name runs off the screen in a long language */}
              <span
                ref={labelRef(it.id)}
                className={cx(
                  "lc-title min-w-0 flex-1 truncate text-lc-row-lg leading-tight phone:flex-none phone:text-[15px]",
                  iconRail && it.icon ? "sr-only" : !chosen && it.icon ? "phone:sr-only" : "",
                )}
              >
                {it.label}
              </span>
              {it.badge ? (
                <span className="inline-flex shrink-0">{it.badge}</span>
              ) : it.count ? (
                <span
                  className={cx(
                    "lc-chip-text inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-lc-pill px-1.5 tabular-nums",
                    "bg-lc-titanium text-lc-fog group-focus:bg-lc-void/15 group-focus:text-lc-void group-data-cursor:bg-lc-void/15 group-data-cursor:text-lc-void",
                  )}
                >
                  <span aria-hidden={it.countLabel ? true : undefined}>{it.count}</span>
                  {it.countLabel ? <span className="sr-only">{it.countLabel}</span> : null}
                </span>
              ) : null}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
