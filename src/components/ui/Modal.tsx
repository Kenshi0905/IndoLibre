"use client";

import React, { useId } from "react";
import { useTranslations } from "use-intl/react";
import { IconButton } from "./Button";
import { Icon } from "./icons/Icon";
import { Overlay, type FieldEscape } from "./Overlay";
import { cx } from "./styles";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  /** Heading rendered at the top of the modal (plain title, never preceded by an eyebrow) */
  title: React.ReactNode;
  /** Classes for the heading element; defaults to `lc-h2` */
  titleClassName?: string;
  /** Accessible name override when `title` contains complex markup */
  ariaLabel?: string;
  /** Optional content directly under the heading (e.g. driver badges or summary line) */
  subtitle?: React.ReactNode;
  /** Optional control beside the close button */
  headerAction?: React.ReactNode;
  /** Optional footer bar pinned at the bottom of the modal */
  footer?: React.ReactNode;
  /** Width preset: `md` (580 px) or `lg` (840 px, default for modal pages) */
  size?: "md" | "lg";
  /** Esc in one of its text fields: `close` (default), `leave` an edit in progress first, or `clear` the field first (Overlay) */
  fieldEscape?: FieldEscape;
  children: React.ReactNode;
}

/** Clear of the notch and home indicator on every side, closer to the edges on phones */
const SAFE_PADDING =
  "pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] phone:pt-[max(0.5rem,env(safe-area-inset-top))] phone:pr-[max(0.5rem,env(safe-area-inset-right))] phone:pb-[max(0.5rem,env(safe-area-inset-bottom))] phone:pl-[max(0.5rem,env(safe-area-inset-left))]";

/**
 * Larger frosted modal sheet for detail pages (e.g. driver profiles), on the shared dialog base (Overlay): the
 * dialog scrim, safe-area framing, Esc (left to a popover or dialog opened over it), the Tab trap, B to close, and the
 * focus back on the triggering control on close. The focus starts on `[data-nav-default]`, else the close button.
 */
export function Modal({
  open,
  onClose,
  title,
  titleClassName,
  ariaLabel,
  subtitle,
  headerAction,
  footer,
  size = "lg",
  fieldEscape,
  children,
}: ModalProps) {
  const tx = useTranslations("common.dialog");
  const titleId = useId();
  return (
    <Overlay
      open={open}
      onDismiss={onClose}
      aria-labelledby={ariaLabel ? undefined : titleId}
      aria-label={ariaLabel}
      initialFocus={MODAL_FIRST_FOCUS}
      fieldEscape={fieldEscape}
      layerClassName={SAFE_PADDING}
      className={cx(
        "lc-glass flex max-h-full w-full [backdrop-filter:none] flex-col overflow-hidden rounded-lc-sheet text-lc-chalk shadow-lc-sheet",
        size === "lg" ? "max-w-[840px]" : "max-w-[580px]",
      )}
    >
      <header className="flex items-start justify-between gap-3 border-b border-lc-line px-6 py-4 phone:px-4 phone:py-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <h2 id={titleId} className={cx("m-0 min-w-0", titleClassName ?? "lc-h2")}>
            {title}
          </h2>
          {subtitle ? <div className="min-w-0">{subtitle}</div> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {headerAction}
          <IconButton
            size="sm"
            variant="ghost"
            icon={<Icon name="close" />}
            aria-label={tx("close")}
            data-modal-close=""
            onClick={onClose}
          />
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 py-4 phone:gap-3 phone:px-4 phone:py-3.5">
        {children}
      </div>
      {footer ? <footer className="border-t border-lc-line px-6 py-3 phone:px-4">{footer}</footer> : null}
    </Overlay>
  );
}

const MODAL_FIRST_FOCUS = ["[data-nav-default]", "[data-modal-close]"] as const;
