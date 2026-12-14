"use client";

import { useId, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { inElectronApp } from "@/components/account/format";
import { Button, Card, IconButton, Sheet } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { cx } from "@/components/ui/styles";
import { SITE_URL } from "@/lib/site";

/** When each place's notice was last dismissed on this device: { "title": <ms since 1970>, "ffb": … } */
const DISMISSED_KEY = "librecorsa.retired-app-notice";
/** A dismissed notice comes back after a week: the app stays retired and its force feedback stays broken */
export const RETIRED_APP_NOTICE_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
/** The launcher's downloads, on librecorsa.org, which the Electron app opens in its own window */
const DOWNLOAD_URL = `${SITE_URL}/download`;

/** The title screen, or Settings > Force feedback (and the wheel step of first-run setup, which shows the same cards) */
export type RetiredAppNoticeSpot = "title" | "ffb";

function readDismissed(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    // Storage unavailable or a value this build can't read: the notice shows
    return {};
  }
}

/** Dismissed less than a week ago here; a time ahead of the clock (it was set back) doesn't count */
function snoozed(spot: RetiredAppNoticeSpot, now: number): boolean {
  const at = readDismissed()[spot];
  return typeof at === "number" && at <= now && now - at < RETIRED_APP_NOTICE_SNOOZE_MS;
}

/** Every mounted notice, so a dismissal hides each copy of that place's (the title screen has one per layout) */
const listeners = new Set<() => void>();
function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** Dismissed where storage refused to keep it */
const hiddenThisVisit = new Set<RetiredAppNoticeSpot>();

function dismiss(spot: RetiredAppNoticeSpot): void {
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify({ ...readDismissed(), [spot]: Date.now() }));
  } catch {
    // Storage unavailable: hidden until the page loads again
    hiddenThisVisit.add(spot);
  }
  for (const l of listeners) l();
}

/**
 * In the retired Electron app only (never the launcher or a browser): it gets no more fixes and WebHID force feedback
 * doesn't work in it, so this points to the launcher's downloads, or to Chrome or Edge. Shown on the title screen and
 * at the top of Settings > Force feedback, where those players get stuck. Each place is dismissed on its own, for a
 * week (RETIRED_APP_NOTICE_SNOOZE_MS). Nothing in the static page: it shows once the browser has been asked.
 */
export function RetiredAppNotice({ spot, className }: { spot: RetiredAppNoticeSpot; className?: string }) {
  const tx = useTranslations("menu.retiredApp");
  const headingId = useId();
  const shown = useSyncExternalStore(
    subscribe,
    () => inElectronApp() && !hiddenThisVisit.has(spot) && !snoozed(spot, Date.now()),
    () => false,
  );
  if (!shown) return null;

  const close = (
    <IconButton
      size="sm"
      variant="ghost"
      icon={<Icon name="close" />}
      aria-label={tx("dismiss")}
      onClick={() => dismiss(spot)}
      className="-mt-1 -me-1 shrink-0"
    />
  );
  const heading = (
    <span className="flex items-start gap-2">
      <span aria-hidden className="mt-px inline-flex shrink-0 text-lc-caution">
        <Icon name="warning" size="sm" />
      </span>
      {tx("title")}
    </span>
  );
  const body = (
    <>
      <p className="lc-body m-0">{tx("body")}</p>
      <div className="flex flex-wrap gap-2">
        {/* Same window: the Electron app keeps librecorsa.org pages in it and sends the downloads to the system browser */}
        <Button size="sm" variant="secondary" icon={<Icon name="download" />} href={DOWNLOAD_URL}>
          {tx("getApp")}
        </Button>
      </div>
    </>
  );

  if (spot === "ffb") {
    return (
      <Card data-retired-app-notice={spot} title={heading} action={close} bodyClassName="gap-3" className={className}>
        {body}
      </Card>
    );
  }
  return (
    <Sheet role="region" aria-labelledby={headingId} data-retired-app-notice={spot} className={cx("flex w-full flex-col gap-3", className)}>
      <div className="flex items-start justify-between gap-3">
        <h2 id={headingId} className="lc-h3">
          {heading}
        </h2>
        {close}
      </div>
      {body}
    </Sheet>
  );
}
