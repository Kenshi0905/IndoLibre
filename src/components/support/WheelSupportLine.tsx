"use client";

import React, { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { withBasePath } from "@/lib/base-path";
import { isStoreBuild } from "@/lib/store-mode";
import { readCardState } from "@/lib/support-card";
import { countSupportPress } from "@/lib/support-press";

/** When the line was seen: it never comes again */
export const WHEEL_SUPPORT_LINE_KEY = "lc.wheelSupportLine";
/** How long the line must stay visible before it counts as seen */
const SEEN_DELAY_MS = 3000;

const LINK = "text-lc-chalk underline decoration-lc-keyline underline-offset-2 hover:decoration-lc-chalk";

function markWheelLineSeen(): void {
  try {
    window.localStorage.setItem(WHEEL_SUPPORT_LINE_KEY, String(Date.now()));
  } catch {
    // Storage full or blocked: the line may come again
  }
}

/**
 * Whether the line may show in this browser: never in a store build (no payment links), not seen before, and the
 * supporter side hasn't said their names wear the Supporter badge (support-card.ts). Without storage, never: "once"
 * couldn't be kept. Shown even on first wheel setup (before any drive day), since wheel owners rarely return to
 * Settings → Wheel after binding their pedals and steering.
 */
function lineDue(): boolean {
  if (isStoreBuild()) return false;
  try {
    const store = window.localStorage;
    if (store.getItem(WHEEL_SUPPORT_LINE_KEY)) return false;
    return readCardState(store)?.supporter !== true;
  } catch {
    return false;
  }
}

/**
 * One line under a set-up wheel and pedals in Settings, once ever: wheel players have put real money into their gear
 * and are the likeliest to support. Marked seen only once it stays in view (or is clicked), never blindly on mount;
 * the support page opens in a new tab. `ready`: the wheel is there, with steering, throttle and brake bound.
 */
export function WheelSupportLine({ ready }: { ready: boolean }) {
  const t = useTranslations("setup.wheel");
  // Asked once per visit to the screen: a line that appears stays until the screen closes
  const [due] = useState(() => typeof window !== "undefined" && lineDue());
  const ref = useRef<HTMLParagraphElement | null>(null);
  const shown = due && ready;

  useEffect(() => {
    const el = ref.current;
    if (!shown || !el) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const schedule = () => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        markWheelLineSeen();
      }, SEEN_DELAY_MS);
    };
    if (typeof IntersectionObserver === "undefined") {
      schedule();
      return clear;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) schedule();
        else clear();
      },
      { threshold: 0.5 },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      clear();
    };
  }, [shown]);

  if (!shown) return null;
  return (
    <p ref={ref} className="lc-hint m-0 pt-1">
      {t.rich("supportLine", {
        link: (chunks) => (
          <a
            href={withBasePath("/support")}
            target="_blank"
            rel="noopener"
            onClick={() => {
              markWheelLineSeen();
              countSupportPress("wheel-settings", "page");
            }}
            className={LINK}
          >
            {chunks}
          </a>
        ),
      })}
    </p>
  );
}
