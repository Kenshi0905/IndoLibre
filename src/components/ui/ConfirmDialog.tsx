"use client";

import React, { useId, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { Button } from "./Button";
import { Overlay } from "./Overlay";
import { cx } from "./styles";

export interface ConfirmDialogProps {
  open: boolean;
  /** The question ("Reset key bindings?"); for `info`, what it explains ("Add LibreCorsa to your Home Screen") */
  title: string;
  /** One sentence on what happens; for `info`, the few it takes */
  children: React.ReactNode;
  /** The destructive action's label, a verb ("Reset bindings"); for `info`, the acknowledgement ("Got it") */
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  /**
   * Esc, B and the backdrop; `onCancel` unless given. Set it when the cancel button does more than close ("Don't show
   * again"), so a stray tap beside the sheet does not do that
   */
  onDismiss?: () => void;
  /** `danger` (the default) asks before a destructive action; `info` explains something, and the acknowledgement leads */
  tone?: "danger" | "info";
  /** Icon beside the question (24 px): crimson, or info for `info` */
  icon?: React.ReactNode;
  /**
   * The confirm action is running: its label pulses, and nothing dismisses the dialog (Cancel, Esc, B and the backdrop
   * do nothing) until the caller closes it
   */
  busy?: boolean;
}

/**
 * Asks before a destructive action (reset bindings, clear data, end the race for everyone): a small sheet with the
 * question, one sentence, and the safe and danger buttons. The focus starts on the safe one; Esc or B cancels.
 * The `info` tone is the same sheet explaining something instead (how to install the game): the icon in info, the
 * acknowledgement a primary button with the focus, the other choice a ghost one. Esc, B and the backdrop call
 * `onDismiss`, which is `onCancel` unless given. Not a native `<dialog>`: in a race Esc is also the pause key, so the
 * dialog catches Esc before anything else hears it. It runs its own menu navigation while open, so the screen below
 * takes no input. Built on the shared dialog base (Overlay), which also brings the enter and exit motion.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  onDismiss,
  tone = "danger",
  icon,
  busy,
}: ConfirmDialogProps) {
  const tx = useTranslations("common.confirm");
  const info = tone === "info";
  const titleId = useId();
  const bodyId = useId();
  const dismissLatest = useRef(onDismiss ?? onCancel);
  dismissLatest.current = onDismiss ?? onCancel;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  /** Esc, B and the backdrop: dismisses unless the confirm action is running */
  const dismiss = () => {
    if (!busyRef.current) dismissLatest.current();
  };

  return (
    <Overlay
      open={open}
      onDismiss={dismiss}
      // An explainer is no alert: the player opened it
      role={info ? "dialog" : "alertdialog"}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      // The safe choice takes the focus first; in an info dialog, the acknowledgement
      initialFocus="[data-nav-default]"
      className="lc-glass flex w-full max-w-[26rem] [backdrop-filter:none] flex-col gap-4 rounded-lc-sheet p-6 text-lc-chalk shadow-lc-sheet phone:p-5"
    >
      <div className="flex items-start gap-3">
        {icon ? (
          <span
            aria-hidden
            className={cx("mt-px inline-flex shrink-0 [&_svg]:size-6", info ? "text-lc-info" : "text-lc-crimson")}
          >
            {icon}
          </span>
        ) : null}
        <div className="flex min-w-0 flex-col gap-2">
          <h2 id={titleId} className="lc-h3 text-[20px]">
            {title}
          </h2>
          <p id={bodyId} className="lc-body m-0">
            {children}
          </p>
        </div>
      </div>
      <div className={cx("flex flex-wrap items-center justify-end gap-2.5 pt-1")}>
        <Button
          variant={info ? "ghost" : "secondary"}
          size="md"
          onClick={onCancel}
          data-nav-default={info ? undefined : ""}
          disabledReason={busy ? tx("busy") : undefined}
        >
          {cancelLabel ?? tx("cancel")}
        </Button>
        <Button
          variant={info ? "primary" : "danger"}
          size="md"
          loading={busy}
          onClick={onConfirm}
          data-nav-default={info ? "" : undefined}
        >
          {confirmLabel}
        </Button>
      </div>
    </Overlay>
  );
}
