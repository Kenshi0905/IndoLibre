"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { focusOnHover } from "@/components/menu/focus-hover";
import type { FloatingSide } from "./floating";
import { Icon } from "./icons/Icon";
import { cx, MOTION } from "./styles";
import { Tooltip } from "./Tooltip";

export interface InfoTipProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "type" | "content"> {
  /** The explanation */
  content: React.ReactNode;
  /** What it explains, as the label beside it reads: the button is named "About {label}" */
  label: string;
  side?: FloatingSide;
}

/**
 * A small (i) beside a label whose explanation would otherwise sit in a `title`: the pointer rests on it, the cursor
 * lands on it, or a finger taps it, and the explanation shows. The way to reach a tooltip on a touch screen without
 * knowing to hold a control.
 */
export function InfoTip({ content, label, side, className, onPointerEnter, ...rest }: InfoTipProps) {
  const tx = useTranslations("common.tooltip");
  return (
    <Tooltip content={content} side={side} tapToShow>
      <button
        type="button"
        aria-label={tx("about", { label })}
        {...rest}
        onPointerEnter={(e) => {
          focusOnHover(e);
          onPointerEnter?.(e);
        }}
        className={cx(
          "inline-flex size-6 shrink-0 cursor-help items-center justify-center rounded-full align-middle text-lc-slate [&_svg]:size-4 pointer-coarse:size-8",
          "outline-none hover:text-lc-chalk focus:bg-lc-volt focus:text-lc-void focus:shadow-lc-focus data-cursor:bg-lc-volt data-cursor:text-lc-void",
          MOTION,
          className,
        )}
      >
        <Icon name="info" />
      </button>
    </Tooltip>
  );
}
