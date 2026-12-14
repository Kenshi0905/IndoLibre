"use client";

import React, { useEffect, useId, useRef } from "react";
import { focusables, focusOnHover } from "@/components/menu/useFocusNav";
import { isTextEntry } from "@/components/menu/focus-hover";
import { LiveRegion, Overlay } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { accountWords } from "@/lib/account/account-words";
import { cx, CURSOR_ROW, MOTION } from "@/components/ui/styles";

export interface AccountDialogProps {
  open: boolean;
  /** The question ("Join the account of Alp (Discord)?") */
  title: string;
  /** The sentences under it, and anything to fill in or tick */
  children: React.ReactNode;
  /** The buttons, the safe or main one marked `data-nav-default` (where the focus starts) */
  actions: React.ReactNode;
  /** Esc, B and the backdrop: the safe choice, never a destructive one. Ignored while `busy` */
  onDismiss: () => void;
  /** An action is running: nothing dismisses the dialog until it ends */
  busy?: boolean;
  /** `danger` asks before a destructive action (an alert dialog); `info` asks or explains */
  tone?: "danger" | "info";
  /** What the last try said, under the body */
  error?: string | null;
  /** Wider, for a choice with two sides to compare */
  wide?: boolean;
  /** The buttons one under another, full width (three or more choices, or a phone) */
  stackActions?: boolean;
  /** A new step of the same dialog (the code checked, now the question): the focus moves to its default again */
  step?: string;
}

/** The dialog's panel: the Overlay marks it as a layer */
const PANEL = "[data-lc-layer]";

/** Safe-area padding round the panel, as Modal's */
const SAFE_PADDING =
  "pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] phone:pt-[max(0.5rem,env(safe-area-inset-top))] phone:pb-[max(0.5rem,env(safe-area-inset-bottom))]";

/**
 * The account screens' question sheet, on the kit's Overlay as ConfirmDialog is (portal over everything, the scrim,
 * the focus kept inside, Esc and B caught before any screen below hears them, the focus handed back on close, the
 * enter and exit motion), with room for more than one sentence: a code to type, a tick box, two saves side by side,
 * three choices, and what went wrong.
 */
export function AccountDialog({
  open,
  title,
  children,
  actions,
  onDismiss,
  busy,
  tone = "info",
  error,
  wide,
  stackActions,
  step,
}: AccountDialogProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const dismissLatest = useRef(onDismiss);
  dismissLatest.current = onDismiss;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // A press on the scrim closes it, wherever the focus is; only Esc leaves the code field first
  const pressAt = useRef(-Infinity);
  useEffect(() => {
    if (!open) return;
    const onPress = () => {
      pressAt.current = performance.now();
    };
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
  }, [open]);
  const dismiss = () => {
    if (busyRef.current) return;
    const active = document.activeElement;
    const panel = bodyRef.current?.closest(PANEL);
    const pressed = performance.now() - pressAt.current < 100;
    // In the code field, Esc only leaves the field, as everywhere in the menus: onto the next control here, never onto
    // a screen below (Settings would take it to its own next row)
    if (!pressed && panel && isTextEntry(active) && panel.contains(active)) {
      const list = focusables(panel);
      const next = list.slice(list.indexOf(active as HTMLElement) + 1).find((x) => !isTextEntry(x)) ?? list.find((x) => !isTextEntry(x));
      (active as HTMLElement).blur();
      next?.focus({ preventScroll: true });
      return;
    }
    dismissLatest.current();
  };

  // A later step of an open dialog starts on its own default, as the first did
  const firstStep = useRef(true);
  useEffect(() => {
    if (!open) {
      firstStep.current = true;
      return;
    }
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    const raf = requestAnimationFrame(() =>
      bodyRef.current?.closest(PANEL)?.querySelector<HTMLElement>("[data-nav-default]")?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(raf);
  }, [open, step]);

  return (
    <Overlay
      open={open}
      onDismiss={dismiss}
      role={tone === "danger" ? "alertdialog" : "dialog"}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      layerClassName={SAFE_PADDING}
      className={cx(
        "lc-glass flex max-h-full w-full [backdrop-filter:none] flex-col gap-4 overflow-y-auto overscroll-contain rounded-lc-sheet p-6 text-lc-chalk shadow-lc-sheet phone:gap-3 phone:p-4.5",
        wide ? "max-w-[36rem] short:max-w-[44rem]" : "max-w-[28rem]",
      )}
    >
      <div ref={bodyRef} className="flex min-w-0 flex-col gap-2.5">
        {/* ui-allow: text-arbitrary a dialog's question at the size of the kit's ConfirmDialog title */}
        <h2 id={titleId} className="lc-h3 text-[20px] text-balance">
          {title}
        </h2>
        <div id={bodyId} className="lc-body flex min-w-0 flex-col gap-3">
          {children}
        </div>
      </div>
      <ErrorLine error={error} emptyClassName="-mt-4 phone:-mt-3" />
      <div
        className={cx(
          "flex gap-2.5 pt-1",
          // Several choices: one under another, two by two on a short screen (a landscape phone). Two buttons: side by
          // side, one under the other (the main one on top) on a narrow screen
          stackActions
            ? "flex-col items-stretch short:grid short:grid-cols-2"
            : "flex-wrap items-center justify-end max-sm:flex-col-reverse max-sm:items-stretch",
        )}
      >
        {actions}
      </div>
    </Overlay>
  );
}

/** What went wrong, in the loss colour with its icon; always in the page so a new one is read out */
export function ErrorLine({
  error,
  className,
  emptyClassName = "-mt-1",
}: {
  error?: string | null;
  className?: string;
  /** Margin collapse applied when empty to cancel the parent column's gap (defaults to Card's `gap-1`) */
  emptyClassName?: string;
}) {
  return (
    <LiveRegion politeness="assertive" className={error ? className : emptyClassName}>
      {error ? (
        <p className="m-0 flex items-start gap-1.5 text-lc-ui-sm leading-[1.4] font-medium text-lc-loss">
          <Icon name="error" size="sm" className="mt-px" />
          <span>{accountWords(error)}</span>
        </p>
      ) : null}
    </LiveRegion>
  );
}

/**
 * A tick box with its sentence, as one full-width row (the whole row is the target, ringed by the cursor): for a
 * choice inside a question, where a switch would read as a setting
 */
export function TickBox({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onPointerEnter={focusOnHover}
      onClick={() => onChange(!checked)}
      className={cx(
        "group -mx-2 flex min-h-11 w-[calc(100%+1rem)] cursor-pointer items-start gap-3 rounded-lc-row px-2 py-2.5 text-start outline-none hover:bg-white/4 disabled:cursor-not-allowed disabled:opacity-40",
        MOTION,
        CURSOR_ROW,
      )}
    >
      <span
        aria-hidden
        className={cx(
          "inline-flex size-5.5 shrink-0 items-center justify-center rounded-lc-nub border-[1.5px] [&_svg]:size-3.5",
          MOTION,
          checked ? "border-lc-chalk bg-lc-chalk text-lc-void" : "border-lc-slate bg-transparent text-transparent",
        )}
      >
        <Icon name="check" size="xs" />
      </span>
      <span className="lc-row-label">{children}</span>
    </button>
  );
}
