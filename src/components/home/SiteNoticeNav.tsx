"use client";

import type { RefObject } from "react";
import { focusables, useFocusNav } from "@/components/menu/useFocusNav";

/**
 * Controller and keyboard navigation for SiteNotice, split out so the root error boundary doesn't bundle gamepad/wheel
 * input code into every route's initial JavaScript.
 */
export function SiteNoticeNav({ rootRef }: { rootRef: RefObject<HTMLElement | null> }) {
  useFocusNav(rootRef, {
    onStart: () => {
      const root = rootRef.current;
      if (root) focusables(root)[0]?.click();
    },
    // Nothing is focused until a controller or the keys are used
    autoFocus: false,
  });
  return null;
}
