import React from "react";
import { LiveRegion, type LivePoliteness } from "./LiveRegion";
import { Well } from "./Surface";
import { cx } from "./styles";

export type StatusBannerTone = "info" | "good" | "warn" | "bad";

const BANNER_TONE_TEXT: Record<StatusBannerTone, string | undefined> = {
  info: undefined,
  good: "text-lc-gain",
  warn: "text-lc-caution",
  bad: "text-lc-loss",
};

export interface StatusBannerProps {
  /** Visual tone of the banner message; `bad` defaults to `politeness="assertive"`, others to `"polite"` */
  tone?: StatusBannerTone;
  /** Overrides automatic politeness selection (`status` for non-error updates, `alert` for errors) */
  politeness?: LivePoliteness;
  /** Optional trailing action control (e.g. a Restart or Retry button) */
  action?: React.ReactNode;
  /** Banner message; when empty (`null`, `undefined`, `false`, `""`), the outer `LiveRegion` stays mounted without the `Well` */
  children?: React.ReactNode;
  /** Classes applied to the outer `LiveRegion` when the banner is visible */
  className?: string;
  /** Classes applied to the outer `LiveRegion` when empty (e.g. negative top margin to cancel a parent flex gap) */
  emptyClassName?: string;
  /** Extra classes applied to the inner `Well` */
  wellClassName?: string;
}

/**
 * Status or error banner built on `Well` inside a persistent `LiveRegion`. Always mount it in place so the first
 * appearance of a message is announced without moving focus. When `action` is supplied, `aria-atomic` is omitted so
 * screen readers do not read the action button twice.
 *
 * A message arriving rises a few pixels into place (`.lc-arrive`; a fade under reduced motion, at once on iOS).
 */
export function StatusBanner({
  tone = "info",
  politeness,
  action,
  children,
  className,
  emptyClassName,
  wellClassName,
}: StatusBannerProps) {
  const visible = children !== null && children !== undefined && children !== false && children !== "";
  const resolvedPoliteness: LivePoliteness = politeness ?? (tone === "bad" ? "assertive" : "polite");
  return (
    <LiveRegion
      politeness={resolvedPoliteness}
      atomic={!action}
      className={visible ? className : emptyClassName}
    >
      {visible ? (
        <Well
          className={cx(
            "lc-arrive flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5",
            wellClassName,
          )}
        >
          <span className={cx("lc-body m-0", BANNER_TONE_TEXT[tone])}>{children}</span>
          {action}
        </Well>
      ) : null}
    </LiveRegion>
  );
}
