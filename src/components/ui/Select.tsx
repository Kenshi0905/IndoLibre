"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Icon } from "./icons/Icon";
import { focusOnHover, useFocusNav } from "@/components/menu/useFocusNav";
import { Popover } from "./Popover";
import { useRowControl, type ControlA11yProps } from "./SettingRow";
import { CHOSEN_PILL, CURSOR_PILL, cx, DISABLED, HOVER_PILL, MOTION, PRESSED_PILL } from "./styles";

export interface SelectOption<T extends string> {
  id: T;
  label: string;
  /** One short line under the label in the list */
  detail?: string;
  disabled?: boolean;
}

export interface SelectProps<T extends string> extends ControlA11yProps {
  options: readonly SelectOption<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Shown when the value matches no option */
  placeholder?: string;
  forceCursor?: boolean;
  /** Compact inline pill for dense toolbars (keeps auto width and compact height on phones/touch) */
  compact?: boolean;
  /** Width of the trigger (default 12 rem) */
  className?: string;
}

/**
 * A row control showing the current value and a chevron. It opens a list in a popover (a portal, so no card clips
 * it): up / down or the D-pad move, Enter / A chooses, Esc / B closes without changing, and the focus goes back to the
 * control. The open list runs its own navigation, so the screen below takes no input meanwhile. On Popover: the list
 * grows from the control and fades as it goes, stays inside the UI frame, and follows the control as the page scrolls.
 */
export function Select<T extends string>({
  options,
  value,
  onChange,
  placeholder,
  forceCursor,
  compact = false,
  className,
  ...a11yProps
}: SelectProps<T>) {
  const { disabled, navDefault, a11y, id } = useRowControl(a11yProps);
  const tx = useTranslations("common.select");
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const valueId = useId();
  const current = options.find((o) => o.id === value);
  const valueText = current?.label ?? placeholder ?? tx("placeholder");

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  // After a press outside that gave the focus to nothing (a dialog's scrim, which keeps the focus off the page, or a
  // bare spot): the cursor goes back to the control rather than vanishing with the list
  const keepCursor = useCallback(() => {
    const at = document.activeElement;
    if (!at || at === document.body || listRef.current?.contains(at)) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  // Tab leaves the list for the control, as Esc does (Popover takes Esc, a press outside and Back)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      e.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close]);

  // The open list is a screen of its own: the D-pad moves in it, A chooses, B closes
  useFocusNav(listRef, { enabled: open, onBack: () => close() });

  const choose = (o: SelectOption<T>) => {
    if (o.disabled) return;
    if (o.id !== value) onChange(o.id);
    close();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        {...a11y}
        // The name says the value too: the row's label (or the given name) and then what it is set to
        aria-label={a11y["aria-label"] ? tx("labelValue", { label: a11y["aria-label"], value: valueText }) : undefined}
        aria-labelledby={a11y["aria-labelledby"] ? `${a11y["aria-labelledby"]} ${valueId}` : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        data-nav-default={navDefault ? "" : undefined}
        data-cursor={forceCursor ? "" : undefined}
        onPointerEnter={focusOnHover}
        onClick={() => {
          if (!disabled) setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && e.altKey && !disabled) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cx(
          "group inline-flex max-w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lc-action text-start",
          compact ? "h-8 w-auto pe-2 ps-3" : "h-10 w-48 pe-3 ps-4 pointer-coarse:h-11 phone:w-full",
          "bg-lc-titanium text-lc-chalk inset-ring inset-ring-lc-line hover:bg-lc-line hover:inset-ring-lc-keyline",
          open ? "bg-lc-line inset-ring-lc-keyline" : undefined,
          MOTION,
          DISABLED,
          PRESSED_PILL,
          CURSOR_PILL,
          className,
        )}
      >
        <span
          id={valueId}
          title={valueText}
          className={cx(
            compact ? "min-w-0 truncate text-[12px] font-semibold" : "min-w-0 truncate text-[14px] font-semibold",
            // A placeholder under the cursor takes the volt pill's ink, not slate on volt
            current ? undefined : "text-lc-slate group-focus:text-lc-void/70 group-data-cursor:text-lc-void/70",
          )}
        >
          {valueText}
        </span>
        <Icon
          name="expand"
          className={cx("transition-transform duration-lc-base ease-lc motion-reduce:transition-none", open ? "rotate-180" : undefined)}
        />
      </button>
      <Popover
        open={open}
        anchor={triggerRef}
        // A press outside leaves the focus where it went; Esc and Back put it back on the control
        onClose={(why) => {
          close(why !== "outside");
          if (why === "outside") window.setTimeout(keepCursor, 0);
        }}
        side="bottom"
        align="start"
        offset={6}
        margin={12}
        width="anchor"
        minWidth={224}
        maxHeight={360}
        scroll="follow"
        floatingRef={listRef}
        id={listId}
        role="listbox"
        aria-labelledby={a11y["aria-labelledby"] ?? id}
        aria-label={a11y["aria-label"]}
        className="flex flex-col gap-0.5 overflow-y-auto overscroll-contain rounded-lc-tile border border-white/7 bg-lc-carbon p-1.5 shadow-lc-pop"
      >
        {options.map((o) => {
          const chosen = o.id === value;
          return (
            <button
              key={o.id}
              type="button"
              role="option"
              aria-selected={chosen}
              aria-disabled={o.disabled || undefined}
              tabIndex={-1}
              onPointerEnter={focusOnHover}
              onClick={() => choose(o)}
              className={cx(
                "group flex min-h-10 w-full shrink-0 cursor-pointer items-center gap-3 rounded-lc-nub px-3 py-2 text-start pointer-coarse:min-h-11",
                MOTION,
                DISABLED,
                chosen ? CHOSEN_PILL : cx("text-lc-fog", HOVER_PILL),
                PRESSED_PILL,
                CURSOR_PILL,
              )}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[14px] font-semibold" title={o.label}>
                  {o.label}
                </span>
                {o.detail ? (
                  <span className="truncate text-lc-caption leading-snug text-lc-slate group-focus:text-lc-void/70">
                    {o.detail}
                  </span>
                ) : null}
              </span>
              {chosen ? <Icon name="check" /> : null}
            </button>
          );
        })}
      </Popover>
    </>
  );
}
