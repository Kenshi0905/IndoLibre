"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isTextEntry } from "@/components/menu/focus-hover";
import { focusables, tabStops, useFocusNav, useMoveHandler, type Dir } from "@/components/menu/useFocusNav";
import { boxesAround, restoreFocus, type FocusReturn } from "./focusable";
import { inheritsZoom, isTopLayer, LAYER_ATTR, pressAnswered, pushLayer, topLayerSurface, useBackLayer, useLayerRoot } from "./layers";
import { usePresence } from "./Presence";
import { cx, SCRIM, Z, type ZTier } from "./styles";

export interface OverlayProps {
  open: boolean;
  /** Esc, B, Backspace, a press on the scrim, and the system Back on a touch screen. The caller decides whether to close */
  onDismiss: () => void;
  /** `alertdialog` for a question that interrupts (a destructive confirm); `dialog` otherwise */
  role?: "dialog" | "alertdialog";
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-label"?: string;
  /**
   * Where the focus starts, as selectors tried in order (default `[data-nav-default]`); without a match, the first
   * control that is not a text field. A field that took the focus as it mounted (autoFocus) keeps it.
   */
  initialFocus?: string | readonly string[];
  /** The scrim behind it (docs/DESIGN.md §5): `dialog` (default), `menu`, or `none` */
  scrim?: keyof typeof SCRIM | "none";
  /** Its tier (default `notice`, over everything) */
  tier?: ZTier;
  /** A press on the scrim dismisses (default true) */
  dismissOnBackdrop?: boolean;
  /** Classes of the panel: its surface, size and inner layout */
  className?: string;
  /**
   * Classes of the full-screen box that places the panel: its padding (default `p-4`) and alignment (centred). Not
   * modal, the box sets no alignment of its own and this places the card (default `items-end justify-center p-4`)
   */
  layerClassName?: string;
  /**
   * `false`: a card that does not hold the page (the browser advice notice). No scrim, no focus trap and no first
   * focus; the page behind stays usable (the box round the card lets presses through). It still enters and leaves with
   * the dialog motion, is named a dialog (`aria-modal="false"`), and is a layer: Esc closes it while it holds the
   * cursor or while no dialog or list is open (a dialog opened over it takes its own first), and Esc in a text field
   * on the page still only leaves the field. The cursor reaches it by Tab or a press; inside it the D-pad and A work,
   * B dismisses, and an arrow off its edge hands the cursor back to where it came from. Default `true`
   */
  modal?: boolean;
  /**
   * Esc while a text field in it has the cursor. `close` (default): it closes, as it always has. `leave`: when the
   * field holds an edit made since it took the cursor, the first Esc only leaves the field, onto the next control in the
   * dialog that is not a field (else the one before), and the next Esc closes. `clear`: a field with text in it is
   * emptied by the first Esc (as a search box is), and the next Esc closes. Either way an Esc that ends an input
   * method's composition is the input method's, and Esc in an untouched (or empty) field still closes
   */
  fieldEscape?: FieldEscape;
  children: React.ReactNode;
}

/** What Esc does in a dialog's text field (Overlay's `fieldEscape`) */
export type FieldEscape = "close" | "leave" | "clear";

/** Each panel's way back, so a layer opened from inside another can find it once that one has gone */
const returns = new WeakMap<Element, FocusReturn>();

/** A field's text: an input's or text area's value, else (contenteditable) its text */
const textOf = (el: HTMLElement): string =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? "");

/** Empties a field the way typing would, so a controlled React field hears it (its value setter, then `input`) */
function clearField(el: HTMLElement): void {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, "");
  } else el.textContent = "";
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * The one base for dialogs (Modal, ConfirmDialog): a portal, a scrim, a focus trap with a first focus and a way
 * back, Esc, and the enter and exit motion.
 *
 * - Portalled into the UI frame on three screens or a 32:9 one, so it lands on the centre screen, else into the body
 *   (site pages); the panel applies `.lc-ui-zoom` itself, once.
 * - Not a native `<dialog>`: in a race Esc is also the pause key, so it takes Esc on window in the capture phase,
 *   before anything else hears it. Only the top layer takes it (layers.ts).
 * - It runs its own menu navigation while open (useFocusNav), so the screen below takes no input; B and Backspace
 *   dismiss. On a touch screen the system Back dismisses it first.
 * - Everything it does follows `open` and happens the moment it closes (the focus goes back, the screen below takes
 *   input again). Only the drawing outlives it: for `fast` it fades out, inert, unnamed, and drawn as it last was.
 */
export function Overlay({
  open,
  onDismiss,
  role = "dialog",
  initialFocus = "[data-nav-default]",
  scrim = "dialog",
  tier = "notice",
  dismissOnBackdrop = true,
  className,
  layerClassName,
  modal = true,
  fieldEscape = "close",
  children,
  ...aria
}: OverlayProps) {
  const passive = !modal;
  const fieldEscapeNow = useRef(fieldEscape);
  fieldEscapeNow.current = fieldEscape;
  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const token = useRef({}).current;
  const dismissLatest = useRef(onDismiss);
  dismissLatest.current = onDismiss;
  const dismiss = () => dismissLatest.current();
  const focusFirst = useRef(initialFocus);
  focusFirst.current = initialFocus;

  // What had the focus as it opened, read while it renders: by its effect a field inside may have taken the focus
  // already (autoFocus), and the focus goes back to the opener on close, not to a field that is gone
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") openerRef.current = document.activeElement as HTMLElement | null;
  wasOpen.current = open;

  const { mounted, state } = usePresence(open, { enter: "base", exit: "fast" });
  const root = useLayerRoot(mounted, () => openerRef.current);

  // Drawn as it last was while it leaves (the caller's content often comes from what opened it, now gone)
  const content = useRef(children);
  if (open) content.current = children;

  // Not modal, it runs the menu navigation only while the cursor is in it, and remembers where the cursor came from
  const [holding, setHolding] = useState(false);
  const cameFrom = useRef<FocusReturn | null>(null);
  useFocusNav(panelRef, { enabled: open && (modal || holding), onBack: dismiss, autoFocus: false });
  useBackLayer(open, dismiss);
  const handBack = () => {
    const back = cameFrom.current;
    if (back) restoreFocus(back);
    else (document.activeElement as HTMLElement | null)?.blur?.();
  };
  useMoveHandler((dir: Dir) => {
    const p = panelRef.current;
    const from = document.activeElement as HTMLElement | null;
    if (modal || !holding || !p || !from || !p.contains(from)) return false;
    const a = from.getBoundingClientRect();
    const ahead = focusables(p).some((el) => {
      if (el === from) return false;
      const b = el.getBoundingClientRect();
      const dx = b.left + b.width / 2 - (a.left + a.width / 2);
      const dy = b.top + b.height / 2 - (a.top + a.height / 2);
      return dir === "left" ? dx < -2 : dir === "right" ? dx > 2 : dir === "up" ? dy < -2 : dy > 2;
    });
    if (ahead) return false;
    handBack();
    return true;
  });

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const opener = openerRef.current && openerRef.current !== document.body ? openerRef.current : null;
    // The layer the opener sat in; with nothing focused (opened by a timer, or after a press on a scrim), the one
    // it opened over
    const holder = opener ? opener.closest(`[${LAYER_ATTR}]`) : topLayerSurface();
    const back: FocusReturn = { opener, around: boxesAround(opener), parent: holder ? returns.get(holder) : undefined };
    if (panel) returns.set(panel, back);
    const pop = pushLayer(token, panel, { passive });
    // Not modal: the focus stays where it is
    const raf = passive ? 0 : requestAnimationFrame(() => {
      const p = panelRef.current;
      if (!p || p.contains(document.activeElement)) return;
      const wanted = typeof focusFirst.current === "string" ? [focusFirst.current] : focusFirst.current;
      for (const selector of wanted) {
        const el = p.querySelector<HTMLElement>(selector);
        if (el) {
          el.focus({ preventScroll: true });
          return;
        }
      }
      const stops = tabStops(p);
      (stops.find((el) => !isTextEntry(el)) ?? stops[0])?.focus({ preventScroll: true });
    });
    const onKey = (e: KeyboardEvent) => {
      // A layer opened over this one (a confirm, a drop-down's list) takes its own keys
      if (!isTopLayer(token, panelRef.current)) return;
      if (passive) {
        // Typing on the page: its own Esc leaves the field. Tab is the page's
        const a = document.activeElement;
        if (e.key !== "Escape" || (isTextEntry(a) && !panelRef.current?.contains(a))) return;
      }
      if (e.key === "Escape") {
        if (fieldEscapeNow.current !== "close" && escapeField(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        dismiss();
        return;
      }
      if (e.key !== "Tab") return;
      // Ours alone: a screen's own Tab trap below (Settings) must not move the focus out from under the dialog
      e.stopImmediatePropagation();
      e.preventDefault();
      const items = panelRef.current ? tabStops(panelRef.current) : [];
      if (!items.length) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === items.length - 1 ? 0 : i + 1;
      items[next].focus();
    };
    // A field's text as it took the cursor, so `leave` knows an edit in progress from a field the cursor only crossed
    const started = new WeakMap<Element, string>();
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && isTextEntry(t) && panelRef.current?.contains(t)) started.set(t, textOf(t));
    };
    const active = document.activeElement;
    if (active instanceof HTMLElement && isTextEntry(active) && panel?.contains(active)) started.set(active, textOf(active));
    /** The opt-in Esc in a field (`fieldEscape`): true when it took the key */
    const escapeField = (e: KeyboardEvent): boolean => {
      const p = panelRef.current;
      const a = document.activeElement;
      if (!p || !(a instanceof HTMLElement) || !isTextEntry(a) || !p.contains(a)) return false;
      const taken = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
        return true;
      };
      // An input method's own Esc ends its composition (left to it); it never closes the dialog
      if (e.isComposing || e.keyCode === 229) {
        e.stopImmediatePropagation();
        return true;
      }
      const text = textOf(a);
      if (fieldEscapeNow.current === "clear") {
        if (!text) return false;
        clearField(a);
        started.set(a, "");
        return taken();
      }
      if (text === (started.get(a) ?? text)) return false;
      const list = focusables(p);
      const at = list.findIndex((x) => x === a || x.contains(a) || a.contains(x));
      const next = list.slice(at + 1).find((x) => !isTextEntry(x)) ?? list.slice(0, Math.max(0, at)).reverse().find((x) => !isTextEntry(x));
      a.blur();
      (next?.focus as ((o?: object) => void) | undefined)?.call(next, { preventScroll: true, focusVisible: true });
      return taken();
    };
    window.addEventListener("keydown", onKey, true);
    panel?.addEventListener("focusin", onFocusIn);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey, true);
      panel?.removeEventListener("focusin", onFocusIn);
      pop();
      if (passive) {
        // Not modal, the focus moves only if it was in the card: back to where it came from
        const p = panelRef.current;
        const a = document.activeElement;
        if (p && a && p.contains(a)) restoreFocus(cameFrom.current ?? back);
        cameFrom.current = null;
        setHolding(false);
        return;
      }
      // Back to where the player was; an opener that went away (a card's Reset once nothing is left to reset) or
      // turned disabled hands the focus to the first control still in the nearest box round it, never to the page
      restoreFocus(back);
    };
    // Once per opening: the callbacks are read through refs
  }, [open, token, passive]);

  if (!mounted || !root) return null;
  const leaving = state === "exit";
  if (passive) {
    return createPortal(
      <div
        data-state={state}
        inert={leaving || undefined}
        className={cx("pointer-events-none fixed inset-0 flex", Z[tier], layerClassName ?? "items-end justify-center p-4")}
      >
        <div
          ref={panelRef}
          role={leaving ? undefined : role}
          aria-modal={leaving ? undefined : "false"}
          aria-labelledby={leaving ? undefined : aria["aria-labelledby"]}
          aria-describedby={leaving ? undefined : aria["aria-describedby"]}
          aria-label={leaving ? undefined : aria["aria-label"]}
          {...{ [LAYER_ATTR]: "" }}
          data-state={state}
          className={cx(
            "lc-motion-dialog relative",
            leaving ? undefined : "pointer-events-auto",
            inheritsZoom(root) ? undefined : "lc-ui-zoom",
            className,
          )}
          onFocus={(e) => {
            const from = e.relatedTarget;
            if (from instanceof HTMLElement && !panelRef.current?.contains(from)) cameFrom.current = { opener: from, around: boxesAround(from) };
            setHolding(true);
          }}
          onBlur={(e) => {
            if (!panelRef.current?.contains(e.relatedTarget as Node | null)) setHolding(false);
          }}
        >
          {open ? children : content.current}
        </div>
      </div>,
      root,
    );
  }
  return createPortal(
    <div
      data-state={state}
      inert={leaving || undefined}
      className={cx(
        "fixed inset-0 flex items-center justify-center",
        Z[tier],
        leaving ? "pointer-events-none" : "pointer-events-auto",
        layerClassName ?? "p-4",
      )}
      onPointerDown={(e) => {
        // A press on the scrim itself, while this is the top layer: a press that closed a list open over it (which has
        // left the stack by now) is not also taken for this one
        if (!dismissOnBackdrop || leaving || pressAnswered(e.nativeEvent)) return;
        if (e.target !== e.currentTarget && e.target !== scrimRef.current) return;
        if (isTopLayer(token, panelRef.current)) dismiss();
      }}
      onMouseDown={(e) => {
        // A press on the scrim leaves the focus where it is (on what this dialog handed it back to, if it closed),
        // never on the page
        if (e.target === e.currentTarget || e.target === scrimRef.current) e.preventDefault();
      }}
    >
      {scrim !== "none" ? (
        <div ref={scrimRef} aria-hidden data-state={state} className={cx("lc-motion-fade absolute inset-0", SCRIM[scrim])} />
      ) : null}
      <div
        ref={panelRef}
        // Named a dialog only while it is one: on its way out it is inert, and checks for an open dialog let go at once
        role={leaving ? undefined : role}
        aria-modal={leaving ? undefined : "true"}
        aria-labelledby={leaving ? undefined : aria["aria-labelledby"]}
        aria-describedby={leaving ? undefined : aria["aria-describedby"]}
        aria-label={leaving ? undefined : aria["aria-label"]}
        {...{ [LAYER_ATTR]: "" }}
        data-state={state}
        className={cx("lc-motion-dialog relative", inheritsZoom(root) ? undefined : "lc-ui-zoom", className)}
      >
        {open ? children : content.current}
      </div>
    </div>,
    root,
  );
}
