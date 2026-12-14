"use client";

import React, { useCallback, useLayoutEffect, useRef } from "react";
import Link from "next/link";
import { useTranslations } from "use-intl/react";
import { focusOnHover } from "@/components/menu/focus-hover";
import { Icon } from "./icons/Icon";
import { CHOSEN_TILE, CURSOR_TILE, cx, DISABLED, IDLE_TILE, MOTION, TILE_PRESS } from "./styles";
import { Tooltip } from "./Tooltip";
import { useChangedSinceMount } from "./use-changed";

interface CommonProps {
  /** The picture: an <img>, an outline, a render. It fills the frame; give it `object-cover` or `object-contain` */
  media: React.ReactNode;
  /** Shape of the picture frame (default 16 / 9) */
  aspect?: "video" | "wide" | "square" | "auto";
  title: React.ReactNode;
  /** One line of key facts under the title */
  meta?: React.ReactNode;
  /** Badges under the facts (`Badge`, `ClassTag`, `QualityBadge`) */
  badges?: React.ReactNode;
  /** Over the picture's top-left corner: a state badge ("Current", "New") */
  overlay?: React.ReactNode;
  /**
   * A second control such as a favourite `IconButton` or a source chip: on the picture's top-right corner (side by
   * side: on its own row under the text). It is a sibling of the tile's button, never inside it, so each has its
   * own focus.
   */
  action?: React.ReactNode;
  /**
   * A compact control anchored along the bottom edge of the stacked picture frame (such as a venue's layout picker).
   * Like `action`, it sits as a sibling of the tile's button so neither nests interactive elements nor changes tile
   * height. Interactive children inside it must set `pointer-events-auto`.
   */
  mediaFooter?: React.ReactNode;
  /** The tile is the one in use (white edge); the cursor is the volt edge */
  chosen?: boolean;
  /**
   * The tile is the one previewed: its detail shows elsewhere (a side pane) while the cursor is free to move on. A
   * restrained marker apart from the cursor's volt edge and the chosen white edge and check: the hover edge and a short
   * bar along its foot, and `aria-current` (unless `controlProps` sets its own)
   */
  previewed?: boolean;
  /**
   * Words over the tile, as a Tooltip. Left out: its name, shown only when the tile cuts it short (a string `title`;
   * the tile's accessible name has all of it). A node: words of your own, always. `false`: none (for a Tooltip of
   * your own wrapped round the tile, which takes the tile's ref and handlers)
   */
  tooltip?: React.ReactNode | false;
  /**
   * The picture fades in once it has loaded and decoded, rather than drawing in as it arrives; one already loaded
   * (cached) shows at once, and one that fails shows as it is. For an <img> anywhere in `media`
   */
  imageArrive?: boolean;
  /** Text and picture side by side from `sm` up instead of stacked */
  horizontal?: boolean;
  disabled?: boolean;
  forceCursor?: boolean;
  navDefault?: boolean;
  /**
   * Extra attributes and handlers for the tile's own button or link (a `data-*` hook, `onFocus`, `onDoubleClick`,
   * `aria-label`, a `ref`). Its look is not open: `className` goes on the wrapper.
   */
  controlProps?: Omit<React.HTMLAttributes<HTMLElement>, "className" | "children" | "onClick"> & {
    [key: `data-${string}`]: string | undefined;
    ref?: React.Ref<HTMLElement>;
  };
  className?: string;
}

/**
 * What a wrapper such as Tooltip hands the tile (`<Tooltip content="…"><MediaTile … /></Tooltip>`): the ref and the
 * handlers go on the tile's own button or link, after `controlProps`' own
 */
interface TriggerProps {
  ref?: React.Ref<HTMLElement>;
  "aria-describedby"?: string;
  onPointerEnter?: React.PointerEventHandler<HTMLElement>;
  onPointerLeave?: React.PointerEventHandler<HTMLElement>;
  onPointerDown?: React.PointerEventHandler<HTMLElement>;
  onPointerMove?: React.PointerEventHandler<HTMLElement>;
  onPointerUp?: React.PointerEventHandler<HTMLElement>;
  onPointerCancel?: React.PointerEventHandler<HTMLElement>;
  onFocus?: React.FocusEventHandler<HTMLElement>;
  onBlur?: React.FocusEventHandler<HTMLElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  onClick?: React.MouseEventHandler<HTMLElement>;
  onClickCapture?: React.MouseEventHandler<HTMLElement>;
  onContextMenu?: React.MouseEventHandler<HTMLElement>;
}

type AsButton = { href?: undefined; onSelect: () => void; "aria-pressed"?: boolean };
type AsLink = { href: string; onSelect?: undefined; "aria-pressed"?: undefined };

export type MediaTileProps = CommonProps & TriggerProps & (AsButton | AsLink);

/** The handlers a wrapper may hand the tile, each run after `controlProps`' own */
const PASSED = [
  "onPointerLeave",
  "onPointerDown",
  "onPointerMove",
  "onPointerUp",
  "onPointerCancel",
  "onFocus",
  "onBlur",
  "onKeyDown",
  "onClickCapture",
  "onContextMenu",
] as const;

function chain<E>(a: ((e: E) => void) | undefined, b: ((e: E) => void) | undefined): ((e: E) => void) | undefined {
  if (!a || !b) return a ?? b;
  return (e: E) => {
    a(e);
    b(e);
  };
}

function setRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as React.RefObject<T | null>).current = value;
}

const ASPECT = { video: "aspect-video", wide: "aspect-[2/1]", square: "aspect-square", auto: "" } as const;

/** A picture that loads (from the cache, say) within this long of being put in shows at once, with no fade */
const ARRIVE_GRACE_MS = 60;

/**
 * A picture tile: a car, a circuit, a livery. The whole tile is one button (or one link) with a picture frame, a
 * title, a line of facts and a row of badges; a second control goes in `action`. Chosen is the white edge with a check, the cursor
 * the volt edge and halo, as on `OptionTile`. Under the pointer or the cursor the picture leans in a little (a picture
 * given as an <img> or <svg>); a press sinks the tile a touch.
 */
export function MediaTile(props: MediaTileProps) {
  const {
    media,
    aspect = "video",
    title,
    meta,
    badges,
    overlay,
    action,
    mediaFooter,
    chosen,
    horizontal,
    disabled,
    forceCursor,
    navDefault,
    controlProps,
    className,
    previewed,
    tooltip,
    imageArrive,
  } = props;
  const tx = useTranslations("common.mediaTile");
  const picked = useChangedSinceMount(Boolean(chosen));
  const titleRef = useRef<HTMLSpanElement>(null);
  const frameRef = useRef<HTMLSpanElement>(null);
  const ownRef = controlProps?.ref;
  const passedRef = props.ref;
  const controlRef = useCallback(
    (node: HTMLElement | null) => {
      setRef(ownRef, node);
      setRef(passedRef, node);
    },
    [ownRef, passedRef],
  );

  // A picture still loading a moment after it is put in (ARRIVE_GRACE_MS) waits unseen, then fades in once decoded
  // (globals.css, .lc-media-arrive); one loaded already, or from the cache within that moment, shows at once. Looked at
  // as it mounts, and again whenever the picture changes (a new src)
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!imageArrive || !frame) return;
    const arrive = (img: HTMLImageElement) => {
      img
        .decode()
        .catch(() => {})
        .then(() => {
          if (img.dataset.lcArrive === "wait") img.dataset.lcArrive = "in";
        });
    };
    const late = new Set<HTMLImageElement>();
    for (const img of frame.querySelectorAll("img")) {
      if (img.complete) {
        if (img.dataset.lcArrive === "wait") delete img.dataset.lcArrive;
      } else late.add(img);
    }
    const timer = late.size
      ? window.setTimeout(() => {
          for (const img of late) if (!img.complete && img.isConnected) img.dataset.lcArrive = "wait";
        }, ARRIVE_GRACE_MS)
      : 0;
    const onLoad = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLImageElement && t.dataset.lcArrive === "wait") arrive(t);
    };
    const onError = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLImageElement) delete t.dataset.lcArrive;
    };
    frame.addEventListener("load", onLoad, true);
    frame.addEventListener("error", onError, true);
    return () => {
      window.clearTimeout(timer);
      frame.removeEventListener("load", onLoad, true);
      frame.removeEventListener("error", onError, true);
    };
  }, [imageArrive, media]);
  const classes = cx(
    "group relative flex h-full w-full min-w-0 cursor-pointer overflow-hidden rounded-lc-tile border-[1.5px] text-start",
    horizontal ? "flex-col sm:flex-row" : "flex-col",
    "active:bg-white/2",
    TILE_PRESS,
    MOTION,
    DISABLED,
    chosen ? CHOSEN_TILE : IDLE_TILE,
    previewed && !chosen ? "border-lc-keyline bg-white/3" : undefined,
    CURSOR_TILE,
  );
  const inner = (
    <>
      <span
        ref={frameRef}
        className={cx(
          "relative block shrink-0 overflow-hidden bg-lc-well [&>img]:size-full [&>svg]:size-full",
          // The picture leans in under the pointer or the cursor (at once on a key or pad move, as the cursor lands);
          // an opacity change of the caller's own (a picture fading in) runs on the same timing
          "[&>:is(img,svg)]:transition-[scale,opacity] [&>:is(img,svg)]:duration-lc-slow [&>:is(img,svg)]:ease-lc",
          imageArrive ? "lc-media-arrive" : undefined,
          "in-data-[input=keyboard]:[&>:is(img,svg)]:transition-none in-data-[input=pad]:[&>:is(img,svg)]:transition-none",
          "group-hover:[&>:is(img,svg)]:scale-[calc(1+0.03*var(--lc-motion-travel))] group-focus:[&>:is(img,svg)]:scale-[calc(1+0.03*var(--lc-motion-travel))]",
          ASPECT[aspect],
          horizontal ? "w-full sm:w-2/5" : "w-full",
        )}
      >
        {media}
        {overlay ? <span className="absolute top-2 start-2 flex flex-wrap gap-1">{overlay}</span> : null}
      </span>
      {/* Side by side, the action sits on its own row under the text; stacked, it sits on the picture */}
      <span className={cx("flex min-w-0 flex-1 flex-col gap-1 p-3", action && horizontal ? "pb-12" : undefined)}>
        <span className="flex min-w-0 items-start justify-between gap-2">
          <span
            // A name cut short reads in full in a tooltip (the tile's accessible name has all of it)
            ref={titleRef}
            className={cx("lc-title min-w-0 truncate text-lc-tile leading-tight", chosen ? "text-lc-chalk" : "text-lc-fog group-hover:text-lc-chalk group-focus:text-lc-chalk")}
          >
            {title}
          </span>
          {chosen ? (
            <Icon name="success" label={tx("chosen")} className={cx("mt-px shrink-0 text-lc-chalk", picked ? "lc-pop-spring" : undefined)} />
          ) : null}
        </span>
        {meta ? <span className="lc-hint line-clamp-2">{meta}</span> : null}
        {badges ? <span className="mt-1 flex flex-wrap items-center gap-1">{badges}</span> : null}
      </span>
      {previewed ? <span aria-hidden data-previewed="" className="pointer-events-none absolute inset-x-0 bottom-1.5 mx-auto h-0.5 w-8 rounded-full bg-lc-chalk/60" /> : null}
    </>
  );
  const { ref: _controlRef, ...controlRest } = controlProps ?? {};
  void _controlRef;
  const passed: Record<string, unknown> = {};
  for (const name of PASSED) {
    const fn = chain<never>(controlProps?.[name] as ((e: never) => void) | undefined, props[name] as ((e: never) => void) | undefined);
    if (fn) passed[name] = fn;
  }
  const shared = {
    ...controlRest,
    ...passed,
    ref: controlRef,
    "aria-describedby": cx(controlProps?.["aria-describedby"], props["aria-describedby"]) || undefined,
    "aria-current": controlProps?.["aria-current"] ?? (previewed ? true : undefined),
    "aria-disabled": disabled || undefined,
    "data-cursor": forceCursor ? "" : undefined,
    "data-own-ring": "",
    "data-nav-default": navDefault ? "" : undefined,
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
      focusOnHover(e);
      controlProps?.onPointerEnter?.(e);
      props.onPointerEnter?.(e);
    },
    className: classes,
  };
  // Its name in a tooltip when it is cut short, or the caller's own words (`tooltip`)
  const ownWords = tooltip !== undefined && tooltip !== false && tooltip !== null && tooltip !== "";
  const tip = tooltip === false ? undefined : ownWords ? tooltip : typeof title === "string" ? title : undefined;
  return (
    <div className={cx("relative min-w-0", className)}>
      <Tooltip content={tip} describe={ownWords} onlyWhenCut={ownWords ? undefined : titleRef}>
        {props.href !== undefined ? (
          <Link
            href={props.href}
            {...shared}
            // A disabled link tile stays put, as the button form does
            onClick={(e) => {
              props.onClick?.(e);
              if (disabled) e.preventDefault();
            }}
          >
            {inner}
          </Link>
        ) : (
          <button
            type="button"
            aria-pressed={props["aria-pressed"]}
            {...shared}
            onClick={(e) => {
              props.onClick?.(e);
              if (!disabled) props.onSelect();
            }}
          >
            {inner}
          </button>
        )}
      </Tooltip>
      {action ? <span className={cx("absolute end-2 flex", horizontal ? "bottom-2" : "top-2")}>{action}</span> : null}
      {mediaFooter && !horizontal ? (
        <span className={cx("pointer-events-none absolute inset-x-[1.5px] top-[1.5px]", ASPECT[aspect])}>
          <span className="pointer-events-none absolute end-2 bottom-2 start-2 flex items-end justify-start">
            {mediaFooter}
          </span>
        </span>
      ) : null}
    </div>
  );
}
