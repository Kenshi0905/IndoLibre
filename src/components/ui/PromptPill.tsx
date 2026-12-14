"use client";

import React, { useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { useInputMode } from "@/components/menu/input-mode";
import { Button } from "./Button";
import { Icon } from "./icons/Icon";
import type { InputHintSpec, NotificationAction, NotificationTone } from "./notifications";
import { KeysFromString } from "./prompts/KeyCap";
import { PadGlyph } from "./prompts/PadGlyph";
import { cx, TONE_TEXT, type Tone } from "./styles";

/** A notification tone as the kit's semantic tone (styles.ts), which follows the colour-blind palettes */
export const NOTIFICATION_TONE: Record<NotificationTone, Tone> = {
  neutral: "neutral",
  info: "info",
  success: "good",
  caution: "warn",
  danger: "bad",
};

/** Each tone's own icon: colour is never alone */
export const NOTIFICATION_ICON: Record<NotificationTone, React.ReactNode> = {
  neutral: <Icon name="info" size="md" />,
  info: <Icon name="info" size="md" />,
  success: <Icon name="success" size="md" />,
  caution: <Icon name="warning" size="md" />,
  danger: <Icon name="error" size="md" />,
};

export interface InputHintProps extends InputHintSpec {
  className?: string;
}

/**
 * A key cap or a pad glyph for the input in use (`<html data-input>`): the keys on a keyboard or with a mouse, the pad's
 * button once a controller is used. On a touch screen with no pad there is no key to show, and it draws nothing.
 */
export function InputHint({ keys, pad, label, className }: InputHintProps) {
  const { mode, family } = useInputMode();
  const glyph =
    mode === "pad" && pad ? (
      <PadGlyph button={pad} family={family} />
    ) : keys ? (
      <span className="pointer-coarse:hidden">
        <KeysFromString keys={keys} />
      </span>
    ) : null;
  if (!glyph) return null;
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1.5 text-lc-ui-sm font-semibold text-lc-fog", mode !== "pad" ? "pointer-coarse:hidden" : undefined, className)}>
      {label ? <span>{label}</span> : null}
      {glyph}
    </span>
  );
}

export interface PromptPillProps {
  /** The message: one line where it fits */
  children: React.ReactNode;
  /**
   * A second, quieter line under the message (what a download is waiting on, where a setting lives). With it the pill
   * takes the tile's corners; without it nothing changes
   */
  detail?: React.ReactNode;
  /** An `<Icon>`; default the tone's own */
  icon?: React.ReactNode;
  tone?: NotificationTone;
  /** "Hold [C]": a key cap or pad glyph for the input in use */
  hint?: InputHintSpec | null;
  /** Up to two: the first is the main one (volt), the second a ghost */
  actions?: readonly NotificationAction[];
  /** Adds "Not now" (or `dismissLabel`) when there are fewer than two actions */
  onDismiss?: () => void;
  dismissLabel?: string;
  /** While driving: smaller, on the HUD's glass, no buttons (a hint with its key stays) */
  compact?: boolean;
  /** Drawn before the actions (the centre's "jump here" key) */
  extra?: React.ReactNode;
  /** Runs an action (the centre passes its own, which also dismisses) */
  onAction?: (action: NotificationAction) => void;
  className?: string;
}

/**
 * The one shape for a one-time prompt or an input hint, bottom centre: a pill with the tone's icon, the message, a key
 * or pad glyph that follows the input in use, the main action and "Not now". Drawn by the notification centre's
 * bottom slot (one at a time); usable on its own where a screen keeps a hint of its own.
 */
export function PromptPill({
  children,
  detail,
  icon,
  tone = "neutral",
  hint,
  actions = [],
  onDismiss,
  dismissLabel,
  compact = false,
  extra,
  onAction,
  className,
}: PromptPillProps) {
  const tx = useTranslations("common.notifications");
  const shown = compact ? [] : actions.slice(0, 2);
  const notNow = !compact && onDismiss && shown.length < 2;
  const run = (a: NotificationAction) => (onAction ? onAction(a) : a.onPress());
  const hasDetail = detail !== undefined && detail !== null && detail !== false && detail !== "";
  // Too narrow for one line (a phone, a long message), the buttons go under the message and the pill becomes a tile
  const bodyRef = useRef<HTMLSpanElement>(null);
  const actionsRef = useRef<HTMLSpanElement>(null);
  const [wrapped, setWrapped] = useState(false);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const row = actionsRef.current;
    if (!body || !row) {
      setWrapped(false);
      return;
    }
    const check = () => setWrapped(row.offsetTop >= body.offsetTop + body.offsetHeight - 2);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(body.parentElement ?? body);
    return () => ro.disconnect();
  }, [shown.length, notNow, extra]);
  return (
    <div
      className={cx(
        "lc-n-surface relative flex max-w-full min-w-0 flex-wrap items-center shadow-lc-pop",
        wrapped || hasDetail ? "rounded-lc-tile" : "rounded-lc-action",
        compact
          ? "min-h-9 gap-x-2.5 gap-y-1 bg-lc-void/88 py-1 ps-3 pe-4 inset-ring inset-ring-white/10"
          : cx(
              "min-h-13 gap-x-3 gap-y-2 bg-lc-carbon/95 py-2 ps-4 inset-shadow-lc-edge inset-ring inset-ring-lc-line",
              shown.length || notNow ? "pe-2" : "pe-5",
            ),
        className,
      )}
    >
      <span ref={bodyRef} className="lc-n-body flex min-w-0 flex-1 basis-auto items-center gap-x-3 gap-y-1">
        <span aria-hidden className={cx("inline-flex shrink-0", TONE_TEXT[NOTIFICATION_TONE[tone]], compact ? "[&_svg]:size-4" : undefined)}>
          {icon ?? NOTIFICATION_ICON[tone]}
        </span>
        {hasDetail ? (
          <span className="flex min-w-0 flex-col">
            <span className={cx("min-w-0 leading-snug text-lc-chalk", compact ? "text-lc-ui-sm font-semibold" : "text-lc-ui-sm font-medium sm:text-lc-ui")}>
              {children}
            </span>
            <span className={cx("min-w-0 text-lc-fog", compact ? "truncate text-lc-caption" : "text-lc-ui-sm leading-snug")}>{detail}</span>
          </span>
        ) : (
          <span className={cx("min-w-0 leading-snug text-lc-chalk", compact ? "text-lc-ui-sm font-semibold" : "text-lc-ui-sm font-medium sm:text-lc-ui")}>
            {children}
          </span>
        )}
        {hint ? <InputHint {...hint} /> : null}
      </span>
      {extra || shown.length || notNow ? (
        <span ref={actionsRef} className="lc-n-body ms-auto flex shrink-0 items-center gap-1">
          {extra}
          {shown.map((a, i) => (
            <Button
              key={a.label}
              size="sm"
              variant={a.variant ?? (i === 0 ? "primary" : "ghost")}
              data-n-action=""
              onClick={() => run(a)}
            >
              {a.label}
            </Button>
          ))}
          {notNow ? (
            <Button size="sm" variant="ghost" data-n-action="" data-n-dismiss="" onClick={onDismiss}>
              {dismissLabel ?? tx("notNow")}
            </Button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
