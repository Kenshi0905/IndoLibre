"use client";

import React, { useEffect, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui/Button";
import { LiveRegion } from "@/components/ui/LiveRegion";
import { Icon, type IconName } from "@/components/ui/icons";
import { cx } from "@/components/ui/styles";
import { SiteSection } from "@/components/home/SitePage";
import { withBasePath } from "@/lib/base-path";
import type { SupportLink } from "@/lib/modder-support";
import { fetchSiteTotals } from "@/lib/net/board-client";
import { getOrCreateDriverKey } from "@/lib/net/driver-key";
import { SUPPORT_MONTHLY_URL, SUPPORT_URL } from "@/lib/site";
import { fetchSupporterCode, fetchSupporterCredits, fetchSupportProgress, setSupporterCredit, type SupporterCode, type SupportProgress } from "@/lib/support-goal";
import type { SupportPlacement } from "@/lib/support-placements";
import { countSupportPress } from "@/lib/support-press";
import { useStoreBuild } from "@/lib/use-store-build";
import { Toggle } from "@/components/ui/Toggle";

/**
 * My own one-off tip link (Buy Me a Coffee), beside monthly support. Never in the Android app, which leaves payment
 * links out for Google Play's rules (store-mode.ts), as the modders' buttons do.
 */
export function DonateButton({
  size = "lg",
  block,
  variant = "primary",
  className,
  onClick,
  placement,
  children = "Donate",
}: {
  size?: ButtonSize;
  block?: boolean;
  variant?: ButtonVariant;
  className?: string;
  onClick?: () => void;
  /** Where it sits, for the Donate press counter (support-press.ts) */
  placement?: SupportPlacement;
  /** The label in the game's language (the support page's is English) */
  children?: React.ReactNode;
}) {
  const store = useStoreBuild();
  if (store) return null;
  return (
    <Button
      href={SUPPORT_URL}
      target="_blank"
      rel="noopener"
      variant={variant}
      size={size}
      block={block}
      icon={<Icon name="support" />}
      className={className}
      onClick={() => {
        if (placement) countSupportPress(placement, "once");
        onClick?.();
      }}
    >
      {children}
    </Button>
  );
}

/**
 * Monthly support through the membership levels: the page's main action, beside the one-off donation (secondary where
 * a screen has its own main action). Not in the Android app
 */
export function MonthlyButton({
  size = "lg",
  variant = "primary",
  className,
  onClick,
  placement,
  children = "Support monthly",
}: {
  size?: ButtonSize;
  variant?: ButtonVariant;
  className?: string;
  onClick?: () => void;
  /** Where it sits, for the Donate press counter (support-press.ts) */
  placement?: SupportPlacement;
  /** The label in the game's language (the support page's is English) */
  children?: React.ReactNode;
}) {
  const store = useStoreBuild();
  if (store) return null;
  return (
    <Button
      href={SUPPORT_MONTHLY_URL}
      target="_blank"
      rel="noopener"
      variant={variant}
      size={size}
      icon={<Icon name="support" />}
      className={className}
      onClick={() => {
        if (placement) countSupportPress(placement, "monthly");
        onClick?.();
      }}
    >
      {children}
    </Button>
  );
}

/** The month's total, read once per page: the badge section shows only once the supporter side answers */
let progressRead: Promise<SupportProgress | null> | null = null;
/** undefined while it is being read; null when the supporter side doesn't answer (switched off, or out of reach) */
function useSupportProgress(): SupportProgress | null | undefined {
  const [progress, setProgress] = useState<SupportProgress | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    progressRead ??= fetchSupportProgress();
    void progressRead.then((p) => live && setProgress(p));
    return () => {
      live = false;
    };
  }, []);
  return progress;
}

/** Rounded-down driver milestone for matter-of-fact copy, e.g. 277,935 -> "270,000+" */
function driverCountLabel(drivers: number | null | undefined): string | null {
  if (typeof drivers !== "number" || drivers < 1000) return null;
  const step = drivers >= 100_000 ? 10_000 : drivers >= 10_000 ? 5_000 : 1_000;
  const floored = Math.floor(drivers / step) * step;
  return `${floored.toLocaleString("en-US")}+`;
}

let driversRead: Promise<number | null> | null = null;

/** What donations are for, grounded in the live number of drivers on the boards */
export function SupportGoal({ className }: { className?: string }) {
  const [drivers, setDrivers] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    driversRead ??= fetchSiteTotals()
      .then((t) => t?.drivers ?? null)
      .catch(() => null);
    void driversRead.then((n) => live && setDrivers(n));
    return () => {
      live = false;
    };
  }, []);
  const audience = driverCountLabel(drivers);
  return (
    <p className={cx("lc-body m-0 text-[16px] leading-[1.6] text-lc-fog", className)}>
      {audience
        ? `Donations cover monthly server, multiplayer, leaderboard, and asset hosting costs for ${audience} drivers. If you race regularly, monthly support is the easiest way to help keep it running.`
        : "Donations cover monthly server, multiplayer, leaderboard, and asset hosting costs. If you race regularly, monthly support is the easiest way to help keep it running."}
    </p>
  );
}

/**
 * The Supporter badge's section, shown once the supporter side answers: before the webhook's secret is set, a code
 * could be shown but never found
 */
export function SupporterBadgeSection() {
  const progress = useSupportProgress();
  if (!progress) return null;
  return (
    <SiteSection id="badge" title="Supporter badge">
      <SupporterCodeBox className="max-w-[68ch]" />
    </SiteSection>
  );
}

/**
 * The code to put in the Buy Me a Coffee message, so the Supporter badge finds this player's names. Loaded
 * automatically on the support page (with the driver key this browser posts laps with, made here if it has none yet)
 * so donors don't miss their code before clicking Buy Me a Coffee.
 */
export function SupporterCodeBox({ className }: { className?: string }) {
  const [state, setState] = useState<"loading" | "failed" | SupporterCode>("loading");
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const ask = () => {
    setState("loading");
    let key: string;
    try {
      key = getOrCreateDriverKey();
    } catch {
      setState("failed");
      return;
    }
    void fetchSupporterCode(key).then((c) => setState(c ?? "failed"));
  };
  useEffect(() => {
    let live = true;
    let key: string;
    try {
      key = getOrCreateDriverKey();
    } catch {
      setState("failed");
      return;
    }
    void fetchSupporterCode(key).then((c) => {
      if (live) setState(c ?? "failed");
    });
    return () => {
      live = false;
    };
  }, []);
  const copy = (code: string) => {
    countSupportPress("code-panel", "copy");
    void navigator.clipboard?.writeText(code).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      },
      () => undefined,
    );
  };
  const done = typeof state === "object" ? state : null;
  // Thanked by name in the credits: the switch shows the server's word once it answers
  const credit = (next: boolean) => {
    if (!done || saving) return;
    setSaving(true);
    setState({ ...done, credit: next });
    let key: string;
    try {
      key = getOrCreateDriverKey();
    } catch {
      setState(done);
      setSaving(false);
      return;
    }
    void setSupporterCredit(key, next).then((said) => {
      setState({ ...done, credit: said ?? done.credit });
      setSaving(false);
    });
  };
  return (
    <div className={cx("flex flex-col gap-3", className)}>
      <div className="flex flex-wrap items-center gap-2.5 self-start rounded-lc-nub border border-lc-line bg-lc-well/60 px-3 py-2">
        <span className="lc-body font-semibold text-lc-green">Your driver name</span>
        <Badge tone={{ color: "green" }} variant="soft" size="sm" icon="support">
          Supporter
        </Badge>
      </div>
      <p className="lc-body m-0 text-[17px] leading-relaxed text-lc-fog">
        Supporters get this badge beside their name on leaderboards and driver profiles. Everything else stays
        identical: all cars, circuits, and online races are free for everyone. Paste your code below into your Buy Me a
        Coffee message from the browser you drive in to link the badge automatically.
      </p>
      {done ? (
        <div className="flex flex-wrap items-center gap-3">
          <code className="rounded-lc-nub bg-lc-well px-3 py-2 font-mono text-[18px] tracking-wider text-lc-chalk select-all">{done.code}</code>
          <Button size="md" variant="secondary" icon={<Icon name={copied ? "check" : "copy"} />} onClick={() => copy(done.code)}>
            {copied ? "Copied" : "Copy code"}
          </Button>
          <LiveRegion as="span" politeness="polite" visuallyHidden>
            {copied ? "Copied" : ""}
          </LiveRegion>
          {done.supporter ? (
            <span className="lc-hint">{done.monthly ? "Monthly Supporter badge active. Thank you." : "Supporter badge active. Thank you."}</span>
          ) : null}
        </div>
      ) : null}
      {done ? (
        <div className="flex max-w-[52ch] items-center justify-between gap-4">
          <span id="supporter-credit" className="lc-body text-[16px] text-lc-fog">
            List my driver name in the credits
          </span>
          <Toggle checked={done.credit} onChange={credit} hideState aria-labelledby="supporter-credit" />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {state === "failed" ? (
            <Button size="md" variant="secondary" onClick={ask}>
              Retry loading code
            </Button>
          ) : (
            <span className="lc-hint">Loading your code…</span>
          )}
          {/* Mounted while loading too: a live region only announces text that changes after it is in the page */}
          <LiveRegion as="span" politeness="assertive" visuallyHidden={state !== "failed"} className={state === "failed" ? "lc-hint" : undefined}>
            {state === "failed" ? "Couldn’t load a code right now. Try again shortly." : ""}
          </LiveRegion>
        </div>
      )}
      <p className="lc-hint m-0">Forgot to include your code? Email me your driver name and I’ll add the badge manually.</p>
    </div>
  );
}

/**
 * Collapses the modder donation directory on the web /support page so it stays accessible without competing with
 * LibreCorsa's primary support CTA. Opens automatically if the visitor followed a #modders hash link, and renders
 * open in store builds where LibreCorsa's own payment buttons are hidden.
 */
export function ModdersDisclosure({ count, children }: { count: number; children: React.ReactNode }) {
  const store = useStoreBuild();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const sync = () => {
      if (window.location.hash === "#modders") setOpen(true);
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  if (store) return <>{children}</>;
  return (
    <details
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      className="group flex flex-col gap-6"
    >
      <summary className="inline-flex cursor-pointer list-none items-center gap-2 self-start rounded-lc-nub border border-lc-line bg-lc-well/60 px-4 py-2.5 text-[15px] font-semibold text-lc-chalk transition-colors hover:border-lc-keyline hover:bg-lc-well [&::-webkit-details-marker]:hidden">
        <Icon name="next" size="sm" className="transition-transform duration-150 group-open:rotate-90" />
        <span>{open ? `Hide the ${count} modders` : `Support the ${count} modders behind the circuits and cars`}</span>
      </summary>
      {children}
    </details>
  );
}

/** Rendered only outside the Android app: the lines around a tip link that read wrong without one */
export function OutsideStore({ children }: { children: React.ReactNode }) {
  return useStoreBuild() ? null : <>{children}</>;
}

/**
 * The header's way back into the game: secondary, so monthly support stays the page's one main action (DESIGN.md), and
 * primary in the Android app, where the page has no payment links
 */
export function PlayLink() {
  const store = useStoreBuild();
  return (
    <Button href={withBasePath("/play")} native variant={store ? "primary" : "secondary"} size="md" icon={<Icon name="drive" />}>
      Play now
    </Button>
  );
}

/**
 * A modder's name, linked to their page. In the Android app a name whose page is their donation page stays plain
 * text, as on the home page's About, and so does a name with no page (Dunsfold's ACU).
 */
export function ModderName({
  name,
  url,
  support,
  className,
  plainClassName = "self-start text-lc-chalk",
}: {
  name: string;
  url: string;
  support?: SupportLink;
  /** The link's look */
  className?: string;
  /** The look as plain text (no underline) */
  plainClassName?: string;
}) {
  const store = useStoreBuild();
  if ((store && support && url === support.url) || !url) return <span className={plainClassName}>{name}</span>;
  return (
    <a href={url} target="_blank" rel="noopener" className={className}>
      {name}
    </a>
  );
}

/**
 * A picture of a modder's work; a missing file (not uploaded yet) leaves the frame empty instead of broken. Without a
 * picture, `icon` says what they made (a tyre, a sound).
 */
export function ModderPicture({ src, icon, className }: { src: string | null; icon?: IconName; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={cx("flex items-center justify-center overflow-hidden bg-lc-well text-lc-dim", className)}>
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- a static export serves pictures as they are
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover" />
      ) : icon ? (
        <Icon name={icon} size="lg" />
      ) : null}
    </div>
  );
}

/**
 * The supporters who asked to be thanked by name (the switch beside the code), on the support page: nothing until
 * there is one
 */
export function SupporterThanks() {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void fetchSupporterCredits().then((n) => live && setNames(n));
    return () => {
      live = false;
    };
  }, []);
  if (!names.length) return null;
  return (
    <SiteSection id="thanks" title="Thank you">
      <p className="lc-body m-0 max-w-[68ch] text-[17px] leading-relaxed text-lc-fog">
        Thank you to everyone who supports LibreCorsa, including those who opted to be listed:
      </p>
      <ul className="m-0 flex max-w-[68ch] list-none flex-wrap gap-x-5 gap-y-1.5 p-0">
        {names.map((n) => (
          <li key={n} className="lc-body text-[16px] font-semibold text-lc-green">
            {n}
          </li>
        ))}
      </ul>
    </SiteSection>
  );
}
