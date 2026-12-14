import React from "react";
import { cx } from "./styles";

/** Announcement urgency for a live region: `polite` (`role="status"`) or `assertive` (`role="alert"`) */
export type LivePoliteness = "polite" | "assertive";

export interface LiveRegionProps extends React.HTMLAttributes<HTMLElement> {
  /** `polite` pairs `role="status"` with `aria-live="polite"`; `assertive` pairs `role="alert"` with `aria-live="assertive"` */
  politeness?: LivePoliteness;
  /** Whether assistive technology reads the whole region on change (default `true`; set `false` when the region also holds interactive controls) */
  atomic?: boolean;
  /** Keep the text for screen readers only (uses `.sr-only`, never `display: none`) */
  visuallyHidden?: boolean;
  /** Element tag to render (default `"div"`) */
  as?: "div" | "span" | "p";
}

/**
 * Persistent ARIA live region (WCAG 2.2 SC 4.1.3). Keep this mounted in the DOM while empty without `display: none`
 * or `visibility: hidden` so the first status or error message announces reliably across screen readers.
 */
export function LiveRegion({
  politeness = "polite",
  atomic = true,
  visuallyHidden = false,
  as: Tag = "div",
  role,
  className,
  children,
  ...rest
}: LiveRegionProps) {
  return (
    <Tag
      {...rest}
      role={role ?? (politeness === "assertive" ? "alert" : "status")}
      aria-live={politeness}
      aria-atomic={atomic ? true : undefined}
      className={cx(visuallyHidden && "sr-only", className)}
    >
      {children}
    </Tag>
  );
}
