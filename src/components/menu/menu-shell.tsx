"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import { KeyCap } from "@/components/ui/prompts/KeyCap";
import { PadGlyph } from "@/components/ui/prompts/PadGlyph";
import { PromptBar, type Prompt } from "@/components/ui/prompts/PromptBar";
import { motionMode } from "@/components/ui/motion";
import { useSlidingIndicator } from "@/components/ui/sliding-indicator";
import {
  CHOSEN_INK,
  CHOSEN_MARK,
  CHOSEN_PILL,
  CURSOR_PILL,
  cx,
  DURATION_MS,
  GROUP_CURSOR_INK,
  HOVER_PILL,
  MOTION,
  PRESSED_PILL,
  type DurationToken,
} from "@/components/ui/styles";
import { Tooltip } from "@/components/ui/Tooltip";
import { t } from "@/i18n/runtime";
import type { UiSoundEvent } from "@/lib/audio/ui-sound-control";
import { useInputMode } from "./input-mode";
import { focusables, focusOnHover, useMoveHandler, type Dir } from "./useFocusNav";

/**
 * The parts the two menu shells share (the title menu and the pause menu): the rail's rows, the one main action at
 * the top of a rail, the footer prompts, and the reading-order moves inside an open panel.
 */

/**
 * Whether the words in the element are cut short (a truncated line, a clamped paragraph), looked at again as it is laid
 * out anew: a `Tooltip` gives the whole words only then, never repeating a line that is already whole. Pass the words,
 * so new ones are measured.
 */
export function useCutText<T extends HTMLElement>(words: string | undefined): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !words) {
      setCut(false);
      return;
    }
    const check = () => setCut(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    check();
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [words]);
  return [ref, cut];
}

/**
 * Words that may be cut short on their line or lines (truncate, line-clamp): cut, a pointer resting on them gets the
 * whole words in a tip. `whole` is the tip's words when the line itself only sums them up ("A, B, C and 2 more"); then
 * the tip is there whenever they differ from the line
 */
export function CutText({ as: Tag = "span", text, whole, className }: { as?: "span" | "h2"; text: string; whole?: string; className?: string }) {
  const [ref, cut] = useCutText<HTMLElement>(text);
  const tip = whole ?? text;
  return (
    <Tooltip content={cut || tip !== text ? tip : ""}>
      <Tag ref={ref as React.Ref<never>} className={className}>
        {text}
      </Tag>
    </Tooltip>
  );
}

/** The house curve as the stylesheet has it (an element's own animation takes no var()) */
function houseCurve(): string {
  return getComputedStyle(document.documentElement).getPropertyValue("--ease-lc").trim() || "cubic-bezier(0.2, 0.8, 0.2, 1)";
}

export interface ArrivalOptions {
  /** Where it comes from, mirrored right to left: px along the line (negative: from the start edge) */
  x?: number;
  /** And down the page: px or a percentage of its own height ("-100%": from above, its whole height) */
  y?: string;
  /** Fades in as it travels (a solid bar sliding in keeps its ink) */
  fade?: boolean;
  duration?: DurationToken;
  /** Waits this long first (never a part that takes a press: the cursor never waits on a reveal) */
  delay?: DurationToken;
}

/**
 * A part of a screen's frame arriving: from a few px away, or from off its edge, as the screen comes up. On transform
 * and opacity only, played on the element itself, so it takes a press from its first frame. Reduced motion fades it
 * (a part that would only travel shows at once); iOS shows it at once.
 */
export function arrive(el: HTMLElement | null, { x = 0, y = "0px", fade = true, duration = "slow", delay }: ArrivalOptions): Animation | null {
  const mode = motionMode();
  if (!el || mode === "off" || typeof el.animate !== "function") return null;
  if (mode === "reduce" && !fade) return null;
  const flip = getComputedStyle(el).direction === "rtl" ? -1 : 1;
  const from: Keyframe = mode === "full" ? { translate: `${x * flip}px ${y}` } : {};
  const to: Keyframe = mode === "full" ? { translate: "0px 0px" } : {};
  if (fade) {
    from.opacity = 0;
    to.opacity = 1;
  }
  return el.animate([from, to], {
    duration: DURATION_MS[duration],
    delay: delay ? DURATION_MS[delay] : 0,
    easing: houseCurve(),
    fill: "backwards",
  });
}

/** `arrive` as the element mounts: the ref to put on it */
export function useArrival<T extends HTMLElement>(options: ArrivalOptions): React.RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const first = useRef(options);
  useLayoutEffect(() => {
    const run = arrive(ref.current, first.current);
    return () => run?.cancel();
  }, []);
  return ref;
}

/**
 * A rail whose chosen entry's fill is one marker sliding from entry to entry (useSlidingIndicator, finding the
 * `data-rail-chosen` row): a press, or a change from outside the rail, glides it; a key or pad move in the rail lands it
 * at once. The marker lives and dies with the rail, so a rail that comes back starts with it placed, never gliding in
 * from where the last one was. Its rows take `marked` (the render prop's flag) and keep only their chalk ink over it.
 */
export function MarkedRail({
  chosen,
  itemsKey,
  className,
  children,
  ...rest
}: {
  /** The chosen entry's id (changes whenever the choice does) */
  chosen: string;
  /** Changes whenever the entries do */
  itemsKey: string;
  className?: string;
  children: (marked: boolean) => React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, "children" | "className">) {
  const ref = useRef<HTMLElement | null>(null);
  const { indicatorRef, ready } = useSlidingIndicator(ref, "[data-rail-chosen]", chosen, itemsKey);
  return (
    <nav ref={ref} className={cx("relative", className)} {...rest}>
      <span ref={indicatorRef} aria-hidden className={cx("lc-indicator rounded-lc-row", CHOSEN_MARK, ready ? undefined : "invisible")} />
      {children(ready)}
    </nav>
  );
}

export type RailRowSize = "lg" | "md" | "sm";

const ROW_SIZE: Record<RailRowSize, { box: string; label: string; icon: "lg" | "md" | "sm"; top: string }> = {
  // Race AI, Multiplayer on the title screen
  lg: {
    box: "w-full min-h-15 gap-4 rounded-lc-tile px-4 py-1.5 compact:min-h-13 phone:min-h-11 phone:gap-3 phone:px-3.5 phone:py-1",
    label: "lc-disp text-[24px] leading-none compact:text-[21px] phone:text-[17px]",
    icon: "lg",
    // Top-aligned, a row with a detail line keeps about the same space above and below it as when it was centred
    top: "pt-2 compact:pt-1.5 phone:pt-1.5",
  },
  // The setup grid of the title screen, the pause rail and the slim rail beside an open panel
  md: {
    box: "w-full min-h-12 gap-3 rounded-lc-row px-3.5 py-1 phone:min-h-11",
    label: "lc-title text-[16px] leading-tight phone:text-[15px]",
    icon: "md",
    top: "",
  },
  // The links under the title screen's grid
  sm: {
    box: "w-auto min-h-11 gap-2 rounded-lc-pill px-3",
    label: "text-lc-ui-sm font-semibold",
    icon: "sm",
    top: "",
  },
};

export interface RailRowProps {
  /** `data-rail-id`: the shells focus an entry by it, and the capture script finds it */
  id: string;
  label: string;
  /** One line under the label */
  detail?: string;
  icon: IconName;
  size?: RailRowSize;
  /** Its panel is open: chosen (chalk on line) while the cursor is elsewhere, volt only under the cursor */
  chosen?: boolean;
  /**
   * The rail draws the chosen fill itself, as one marker that slides from entry to entry (useSlidingIndicator, found
   * by `data-rail-chosen`): the chosen row keeps only its chalk ink, over the marker
   */
  marked?: boolean;
  /** `aria-expanded` for an entry that opens a panel (false while closed); absent for actions and links */
  expanded?: boolean;
  /** A link out, opened in a new tab, instead of an action */
  href?: string;
  /** The action; on a link, run as it opens */
  onClick?: () => void;
  /** A tag after the label ("2 in lobby") */
  badge?: React.ReactNode;
  /** Label colour at rest: chalk, or slate for a quiet list (the slim rail beside a panel) */
  tone?: "chalk" | "slate";
  /**
   * `center` (a list of one-line rows) or `top`: the label sits on the same line whether or not a detail line follows,
   * and the icon is centred on the label's line. For rows that stand beside or under rows with a detail line (the
   * title screen), so their labels line up across the grid.
   */
  align?: "center" | "top";
  /** Shows the cursor without the focus (the kit's state sheets) */
  forceCursor?: boolean;
  className?: string;
}

/**
 * One entry of a menu rail: icon, label, an optional line under it; the cursor fills it volt. A press sinks it a touch
 * and the spring lets it go.
 */
export const RailRow: React.FC<RailRowProps> = ({
  id,
  label,
  detail,
  icon,
  size = "md",
  chosen,
  marked,
  expanded,
  href,
  onClick,
  badge,
  tone = "chalk",
  align = "center",
  forceCursor,
  className,
}) => {
  const tx = useTranslations("menu.shell");
  const s = ROW_SIZE[size];
  const top = align === "top";
  // A label or detail line the rail cuts short (a long language, a long circuit name): its whole words in a tooltip,
  // which a pad and a touch screen show too (a `title` never did)
  const [labelRef, labelCut] = useCutText<HTMLSpanElement>(label);
  const [detailRef, detailCut] = useCutText<HTMLSpanElement>(detail);
  const tip = labelCut || detailCut ? [labelCut ? label : null, detailCut ? detail : null].filter(Boolean).join(" · ") : "";
  const classes = cx(
    "group flex min-w-0 cursor-pointer border-0 text-start no-underline",
    top ? "items-start" : "items-center",
    s.box,
    top ? s.top : undefined,
    MOTION,
    chosen ? (marked ? CHOSEN_INK : CHOSEN_PILL) : cx("bg-transparent", tone === "slate" ? "text-lc-slate" : "text-lc-chalk", HOVER_PILL),
    // Over a rail's sliding marker (a positioned row paints after it)
    marked !== undefined ? "relative" : undefined,
    PRESSED_PILL,
    CURSOR_PILL,
    className,
  );
  const inner = (
    <>
      <span
        className={cx(
          "inline-flex shrink-0",
          // Top-aligned: a box one label line tall (the label's own type, so `1lh` is that line at every size), the
          // icon centred in it
          top ? cx(s.label, "h-[1lh] items-center") : undefined,
          chosen ? "text-lc-chalk" : "text-lc-slate group-hover:text-lc-fog",
          GROUP_CURSOR_INK,
        )}
      >
        <Icon name={icon} size={s.icon} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        {/* A badge that leaves the label no room goes under it ("Multiplayer" beside "Entered" in a long language) */}
        <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span ref={labelRef} className={cx("min-w-0 truncate", s.label)}>
            {label}
          </span>
          {badge ? <span className="inline-flex shrink-0 not-italic">{badge}</span> : null}
        </span>
        {detail ? (
          // Up to two lines, never cut mid-number ("5.8…") or, right to left, from its start
          <span
            ref={detailRef}
            className="line-clamp-2 text-lc-caption leading-snug break-words text-lc-slate group-focus:text-lc-void/75 group-data-cursor:text-lc-void/75 phone:text-lc-micro"
          >
            {detail}
          </span>
        ) : null}
      </span>
      {href ? (
        <span className={cx("inline-flex shrink-0 text-lc-slate", GROUP_CURSOR_INK)}>
          <Icon name="externalLink" size="xs" label={tx("newTab")} />
        </span>
      ) : null}
    </>
  );
  return (
    <Tooltip content={tip}>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          data-rail-id={id}
          data-cursor={forceCursor ? "" : undefined}
          onPointerEnter={focusOnHover}
          onClick={onClick}
          className={classes}
        >
          {inner}
        </a>
      ) : (
        <button
          type="button"
          data-rail-id={id}
          data-rail-chosen={chosen ? "" : undefined}
          data-cursor={forceCursor ? "" : undefined}
          onPointerEnter={focusOnHover}
          onClick={onClick}
          aria-expanded={expanded}
          className={classes}
        >
          {inner}
        </button>
      )}
    </Tooltip>
  );
};

/** The main action's three sizes: the title screen's hero, the pause rail, and the slim rail beside an open panel */
export type HeroSize = "hero" | "rail" | "slim";

const HERO_SIZE: Record<HeroSize, { box: string; disc: string; icon: "sm" | "md"; label: string; prompt: boolean; detail: boolean }> = {
  hero: {
    box: "min-h-22 gap-4.5 rounded-lc-card bg-lc-volt/6 py-3 pe-5 ps-3.5 inset-ring-2 inset-ring-lc-volt/40 hover:bg-lc-volt/10 compact:min-h-18 short:min-h-15 phone:min-h-13 phone:gap-3 phone:rounded-lc-tile phone:py-1.5 phone:ps-2.5",
    disc: "size-14 compact:size-12 short:size-10 phone:size-9",
    icon: "md",
    label: "text-[44px] compact:text-[36px] short:text-[28px] phone:text-[24px]",
    prompt: true,
    detail: true,
  },
  rail: {
    box: "mb-1 min-h-17 gap-3.5 rounded-lc-card bg-lc-volt/6 py-2 pe-4 ps-3 inset-ring-2 inset-ring-lc-volt/40 hover:bg-lc-volt/10 short:min-h-14 phone:min-h-13 phone:rounded-lc-tile",
    disc: "size-11 short:size-9 phone:size-8",
    icon: "md",
    label: "text-[30px] short:text-[24px] phone:text-[20px]",
    prompt: false,
    detail: true,
  },
  slim: {
    box: "min-h-13 gap-3 rounded-lc-row bg-transparent px-3 hover:bg-white/4",
    disc: "size-8",
    icon: "sm",
    label: "text-[24px]",
    prompt: false,
    detail: false,
  },
};

/**
 * The rail's main action (Drive on the title screen, Resume in pause): the one volt thing at rest, a play disc and a
 * display label, where the focus starts. Under the pointer the play mark nudges forward; a press sinks the whole
 * action a touch (the disc a little more) and the spring lets it go.
 */
export const HeroAction: React.FC<{
  id: string;
  label: string;
  detail?: string;
  onClick: () => void;
  size?: HeroSize;
  /** Shows the cursor without the focus (the kit's state sheets) */
  forceCursor?: boolean;
  /** Its interface sound in place of a confirm (docs/DESIGN.md §12): "start" for Drive, none for Resume */
  sound?: UiSoundEvent;
}> = ({ id, label, detail, onClick, size = "hero", forceCursor, sound }) => {
  const { mode, family } = useInputMode();
  const s = HERO_SIZE[size];
  return (
    <button
      type="button"
      data-rail-id={id}
      data-nav-default=""
      data-sound={sound}
      data-cursor={forceCursor ? "" : undefined}
      onPointerEnter={focusOnHover}
      onClick={onClick}
      className={cx(
        "group flex w-full min-w-0 cursor-pointer items-center border-0 text-start text-lc-chalk",
        "active:scale-[calc(1-0.012*var(--lc-motion-travel))] motion-reduce:active:scale-100",
        MOTION,
        "outline-none focus-visible:outline-none focus:bg-lc-volt focus:text-lc-void focus:shadow-lc-focus focus:inset-ring-transparent active:bg-lc-volt-dim",
        "data-cursor:bg-lc-volt data-cursor:text-lc-void data-cursor:shadow-lc-focus data-cursor:inset-ring-transparent",
        "in-data-[input=keyboard]:focus:transition-none in-data-[input=pad]:focus:transition-none",
        s.box,
      )}
    >
      <span
        aria-hidden
        className={cx(
          "inline-flex shrink-0 items-center justify-center rounded-lc-knob bg-lc-volt text-lc-void inset-shadow-lc-volt-edge",
          MOTION,
          "group-active:scale-[calc(1-0.06*var(--lc-motion-travel))] motion-reduce:group-active:scale-100",
          "group-focus:bg-lc-void group-focus:text-lc-volt group-focus:inset-shadow-none",
          "group-data-cursor:bg-lc-void group-data-cursor:text-lc-volt group-data-cursor:inset-shadow-none",
          "in-data-[input=keyboard]:group-focus:transition-none in-data-[input=pad]:group-focus:transition-none",
          s.disc,
        )}
      >
        <Icon
          name="play"
          size={s.icon}
          className="translate-x-px transition-[translate] duration-lc-base ease-lc-spring group-hover:translate-x-[calc(1px+2px*var(--lc-motion-travel))] in-data-[input=keyboard]:transition-none in-data-[input=pad]:transition-none"
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1 phone:gap-0.5">
        <span className={cx("lc-disp leading-none", s.label)}>{label}</span>
        {detail && s.detail ? (
          <span className="truncate text-lc-ui font-semibold text-lc-fog group-focus:text-lc-void/75 group-data-cursor:text-lc-void/75 phone:text-lc-caption">{detail}</span>
        ) : null}
      </span>
      {s.prompt ? (
        <span className={cx("hidden shrink-0 sm:inline-flex", mode === "pad" ? undefined : "pointer-coarse:hidden")}>
          {mode === "pad" ? <PadGlyph button="a" family={family} /> : <KeyCap>Enter</KeyCap>}
        </span>
      ) : null}
    </button>
  );
};

/**
 * A shell's footer prompts. Phones get the short list (`phonePrompts`) so the footer stays on one line.
 */
/**
 * In the Garage a changed row can be put back with Delete or the pad's X (`useFocusNav`'s `rowReset`). True while the
 * cursor is on such a row, so the prompt bar names the key only when it does something.
 */
export function useRowResettable(on: boolean): boolean {
  const [resettable, setResettable] = useState(false);
  useEffect(() => {
    if (!on) return;
    const check = () =>
      setResettable(Boolean(document.activeElement?.closest("[data-setting-row]")?.querySelector("[data-row-reset]")));
    check();
    // A row gains its reset when its value changes, with no focus move: look again after any change in the panel
    document.addEventListener("focusin", check);
    document.addEventListener("input", check);
    document.addEventListener("click", check);
    return () => {
      document.removeEventListener("focusin", check);
      document.removeEventListener("input", check);
      document.removeEventListener("click", check);
    };
  }, [on]);
  return on && resettable;
}

/** The prompt for it, the same words as in Settings (its label read when the prompt bar draws it) */
export const RESET_ROW_PROMPT = {
  action: "select",
  get label() {
    return t("menu.shell.resetRow");
  },
  key: "Delete",
  pad: "x",
} as const;

export const ShellPrompts: React.FC<{ prompts: readonly Prompt[]; phonePrompts: readonly Prompt[] }> = ({ prompts, phonePrompts }) => (
  <>
    <div className="min-w-0 phone:hidden">
      <PromptBar prompts={prompts} rule={false} />
    </div>
    <div className="hidden min-w-0 phone:block">
      <PromptBar prompts={phonePrompts} rule={false} className="flex-nowrap" />
    </div>
  </>
);

/**
 * A control's box for the up / down moves below: the whole setting row it sits in, even a row of several options (a
 * segmented control), so a row on the right of a narrow column is not passed over for a full-width one further down.
 */
function boxOf(el: HTMLElement): DOMRect {
  const row = el.closest("[data-setting-row]");
  return (row ?? el).getBoundingClientRect();
}

/** The nearest control in `items` straight up or down from `from` */
function nearestVertical(from: HTMLElement, items: HTMLElement[], dir: "up" | "down"): HTMLElement | null {
  const a = boxOf(from);
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of items) {
    if (el === from) continue;
    const b = boxOf(el);
    const ahead = dir === "down" ? b.top + b.height / 2 - (a.top + a.height / 2) : a.top + a.height / 2 - (b.top + b.height / 2);
    if (ahead <= 2) continue;
    const gap = Math.max(0, dir === "down" ? b.top - a.bottom : a.top - b.bottom);
    let side = Math.max(0, b.left - a.right, a.left - b.right);
    if (side === 0) side = Math.abs(b.left + b.width / 2 - (a.left + a.width / 2)) * 0.05;
    const score = gap + side * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function land(target: HTMLElement) {
  // A row of options is entered on the one it is set to (moving inside the group goes where it points)
  const group = target.closest('[role="radiogroup"]');
  const from = document.activeElement;
  const el = (group && !(from && group.contains(from)) ? group.querySelector<HTMLElement>('[aria-checked="true"]') : null) ?? target;
  (el.focus as (o?: object) => void)({ preventScroll: true, focusVisible: true });
  (el.closest("label") ?? el).scrollIntoView({ block: "nearest", inline: "nearest" });
}

/**
 * Up and down inside a shell's open panel follow reading order and stay in the panel:
 * - In a block of side-by-side columns (`data-nav-columns` on their container), down runs to the end of a column,
 *   then on to the top of the next one; up runs back the same way. Without this, down from the end of a short left
 *   column jumps sideways into the middle of the right one.
 * - Down from the panel's last control stays in the panel (the rail sits lower on the left and used to take it); the
 *   screen scrolls on instead, to any text below.
 */
export function usePanelReadingOrder(rootRef: React.RefObject<HTMLElement | null>, zone = "panel"): void {
  const scrollingRef = useRef(false);
  useMoveHandler((dir: Dir) => {
    if (dir !== "up" && dir !== "down") return false;
    const root = rootRef.current;
    const panel = root?.querySelector<HTMLElement>(`[data-nav-zone="${zone}"]`);
    const active = document.activeElement as HTMLElement | null;
    if (!root || !panel || !active || !panel.contains(active)) return false;
    // A control that takes up / down itself (a slider) is the navigation's to handle
    if (active instanceof HTMLSelectElement) return false;

    const grid = active.closest<HTMLElement>("[data-nav-columns]");
    if (grid && panel.contains(grid)) {
      const cols = Array.from(grid.children).filter((c): c is HTMLElement => c instanceof HTMLElement && focusables(c).length > 0);
      const col = cols.find((c) => c.contains(active));
      if (col) {
        const inCol = nearestVertical(active, focusables(col), dir);
        if (inCol) {
          land(inCol);
          return true;
        }
        const i = cols.indexOf(col);
        const next = cols[dir === "down" ? i + 1 : i - 1];
        if (next) {
          const items = focusables(next);
          const target = dir === "down" ? items[0] : items[items.length - 1];
          if (target) {
            land(target);
            return true;
          }
        }
      }
    }

    // A bar pinned over the bottom of the panel (the race's start bar, `data-nav-pinned`) sits on top of the rows that
    // scroll under it: it is the end of the reading order, never a stop on the way down to them
    const pinned = (el: Element) => el.closest("[data-nav-pinned]") !== null;
    if (pinned(active)) {
      if (dir === "down") return true;
    } else {
      const next = nearestVertical(active, focusables(panel), dir);
      if (next && pinned(next)) {
        const unpinned = nearestVertical(
          active,
          focusables(panel).filter((el) => !pinned(el)),
          dir,
        );
        if (unpinned) {
          land(unpinned);
          return true;
        }
      }
    }

    if (dir === "down" && !nearestVertical(active, focusables(panel), "down")) {
      // Nothing further down in the panel: hold the cursor and show the rest of the page
      if (!scrollingRef.current) {
        scrollingRef.current = true;
        root.scrollBy({ top: 120, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        window.setTimeout(() => (scrollingRef.current = false), 120);
      }
      return true;
    }
    return false;
  });
}
