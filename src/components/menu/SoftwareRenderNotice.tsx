"use client";

import { useId, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Card, Sheet } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { cx } from "@/components/ui/styles";
import { deviceGpuClass } from "@/lib/render/gpu-health";
import { dismissSoftwareNotice, softwareNoticeDismissed, softwareNoticeShown, subscribeSoftwareNotice } from "./software-render-notice";

/** The browser's own settings pages (typed into the address bar: they can't be links), as GpuLostNotice names them */
const ADDRESS = {
  chrome: "chrome://settings/system",
  edge: "edge://settings/system",
  firefox: "about:preferences",
  support: "about:support",
} as const;

/** The title screen, or the top of Settings > Display > Graphics */
export type SoftwareRenderNoticeSpot = "title" | "settings";

/**
 * While the browser draws the game on the CPU (software-render-notice.ts): what is wrong, and where the browser's
 * switch is, in the words of the one-time notice and of GpuLostNotice. It stays until it is closed, and comes back
 * with the next page load for as long as the renderer is a software one. Nothing in the static page: it shows once
 * the browser has been asked (the renderer's name is the running session's, else the one kept from the last visit).
 */
export function SoftwareRenderNotice({ spot, className }: { spot: SoftwareRenderNoticeSpot; className?: string }) {
  const tx = useTranslations("menu.browserAdvice");
  const headingId = useId();
  const shown = useSyncExternalStore(
    subscribeSoftwareNotice,
    () => softwareNoticeShown(deviceGpuClass(), softwareNoticeDismissed()),
    () => false,
  );
  if (!shown) return null;

  const heading = (
    <span className="flex items-start gap-2">
      <span aria-hidden className="mt-px inline-flex shrink-0 text-lc-caution">
        <Icon name="warning" size="sm" />
      </span>
      {tx("softwareTitle")}
    </span>
  );
  const close = (
    <Button size="sm" variant="secondary" onClick={dismissSoftwareNotice} className="shrink-0">
      {tx("gotIt")}
    </Button>
  );
  const body = (
    <>
      <p className="lc-body m-0">{tx("softwareBody")}</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-lc-ui-sm leading-snug text-lc-fog">
        <li>{tx("softwareChromium", { chrome: ADDRESS.chrome, edge: ADDRESS.edge })}</li>
        <li>{tx("softwareFirefox", { firefox: ADDRESS.firefox, support: ADDRESS.support })}</li>
      </ul>
    </>
  );

  if (spot === "settings") {
    return (
      <Card data-software-render-notice={spot} role="status" title={heading} action={close} bodyClassName="gap-3" className={className}>
        {body}
      </Card>
    );
  }
  return (
    <Sheet role="region" aria-labelledby={headingId} data-software-render-notice={spot} className={cx("flex w-full flex-col gap-3", className)}>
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
