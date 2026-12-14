"use client";

import React from "react";
import { Tooltip } from "@/components/ui/Tooltip";

/**
 * A name or a line that may be cut short (`truncate`, `line-clamp`): its whole text in the kit's tooltip when the
 * pointer rests on it. It stays out of the focus order (the row or control around it is what the cursor lands on), and
 * the text is already read in full, so the tooltip describes nothing.
 */
export function Clipped({
  text,
  className,
  dir,
  children,
}: {
  /** The whole text, shown in the tooltip */
  text: string;
  className?: string;
  dir?: "auto" | "ltr" | "rtl";
  /** What the line shows, when it is not the text itself */
  children?: React.ReactNode;
}) {
  return (
    <Tooltip content={text} describe={false}>
      <span dir={dir} className={className}>
        {children ?? text}
      </span>
    </Tooltip>
  );
}
