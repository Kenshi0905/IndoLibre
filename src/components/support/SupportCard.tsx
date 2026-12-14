"use client";

import React, { useEffect, useId, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { focusOnHover } from "@/components/menu/useFocusNav";
import { DonateButton, MonthlyButton } from "@/components/support/support-parts";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { cx } from "@/components/ui/styles";
import { withBasePath } from "@/lib/base-path";
import { loadDriverKey } from "@/lib/net/driver-key";
import { cardAsked, type CardModder } from "@/lib/support-card";
import { fetchSupporterStatus, type SupporterStatus } from "@/lib/support-goal";
import { countSupportPress } from "@/lib/support-press";
import { markThanked, readPromptState, writePromptState } from "@/lib/support-prompt";
import { useStoreBuild } from "@/lib/use-store-build";

/** A support card to show (support-card.ts decides when): who to name, and how it goes away */
export interface SupportCardOffer {
  /** One per offer: the card counts as shown once, however often it mounts (the results card leaves under Pause) */
  id: string;
  /** The car's and circuit's modders with a support page on file, each once */
  modders: CardModder[];
  /** "Not now" */
  onClose: () => void;
}

const shown = new Set<string>();

/** This browser's storage, or null where it is blocked (the card then never shows) */
export const cardStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
const storage = cardStorage;

/**
 * Whether this browser's names wear the Supporter badge, from the driver key it already has (never one made just to
 * ask, and read-only so checking doesn't mint a supporter code row): with no key, no online side or no answer, null,
 * and the card may show
 */
export const askSupporter = (): Promise<SupporterStatus | null> => {
  const key = loadDriverKey();
  return key ? fetchSupporterStatus(key) : Promise.resolve(null);
};

/** A modder donate press: the note after a drive never names that modder again (support-prompt.ts) */
const thank = (maker: string) => {
  const store = storage();
  writePromptState(store, markThanked(readPromptState(store), maker));
};

/**
 * "Keep LibreCorsa free and support modders": a hard plate with the game's monthly support and tip buttons, the
 * support pages of the modders who made the car and circuit just driven, and "Not now". Only where the car isn't being
 * driven (a race's results, the title menu after a personal best); never in a store build, which has no payment links.
 * Every button and link takes the D-pad and Tab cursor of the screen it sits on; none starts with it.
 */
export function SupportCard({ offer, className }: { offer: SupportCardOffer; className?: string }) {
  const storeBuild = useStoreBuild();
  const t = useTranslations("hud.supportCard");
  const ts = useTranslations("game.support");
  const titleId = useId();
  const ref = useRef<HTMLElement | null>(null);

  // Shown once at least half of it has been on screen (at the end of a phone's scrolling results it may never be):
  // only then does its week start
  useEffect(() => {
    const el = ref.current;
    if (storeBuild || !el || shown.has(offer.id)) return;
    const mark = () => {
      if (shown.has(offer.id)) return;
      shown.add(offer.id);
      cardAsked(storage(), Date.now());
    };
    if (typeof IntersectionObserver === "undefined") {
      mark();
      return;
    }
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        mark();
        seen.disconnect();
      },
      { threshold: 0.5 }
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [offer.id, storeBuild]);

  if (storeBuild) return null;

  // At the end of the last row, so it is also the last stop of Tab
  const notNow = (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        cardAsked(storage(), Date.now());
        offer.onClose();
      }}
      className="ms-auto"
    >
      {t("notNow")}
    </Button>
  );

  return (
    <section
      ref={ref}
      aria-labelledby={titleId}
      className={cx("lc-show-chamfer-sm flex min-w-0 shrink-0 overflow-hidden border-t-2 border-lc-volt bg-lc-void/90 text-start", className)}
    >
      <span aria-hidden className="w-1.5 shrink-0 bg-lc-volt" />
      <div className="flex min-w-0 flex-1 flex-col gap-2 px-3.5 pt-2.5 pb-3 short:gap-1.5 short:pt-2 short:pb-2">
        <h3 id={titleId} className="lc-title m-0 pe-3 text-[15px] leading-tight text-balance text-lc-chalk short:text-lc-ui-sm">
          {t("title")}
        </h3>
        <p className="lc-body m-0 text-lc-ui-sm leading-snug short:text-lc-caption">{t("body")}</p>
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <MonthlyButton size="sm" variant="secondary" placement="support-card">
            {t("monthly")}
          </MonthlyButton>
          <DonateButton size="sm" variant="secondary" placement="support-card">
            {t("donate")}
          </DonateButton>
          <a
            href={withBasePath("/support#badge")}
            target="_blank"
            rel="noopener"
            onClick={() => countSupportPress("support-card", "page")}
            onPointerEnter={focusOnHover}
            className="inline-flex items-center gap-1 rounded-lc-nub px-1.5 py-1 text-[13px] font-semibold text-lc-fog underline decoration-lc-keyline underline-offset-2 outline-none hover:text-lc-chalk hover:decoration-lc-chalk focus:bg-lc-volt focus:text-lc-void focus:no-underline focus:shadow-lc-focus"
          >
            <span>{ts("codePanel.title")}</span>
            <Icon name="externalLink" size="xs" className="opacity-70" />
          </a>
          {offer.modders.length ? null : notNow}
        </div>
        {offer.modders.length ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-lc-line pt-2">
            {/* Pulled out by the links' own padding, so their icons line up with the text above; on the list, not on a
                link, where a negative margin would shrink the room max-w-full leaves it */}
            <ul className="m-0 -ms-1 flex max-w-full list-none flex-wrap gap-x-3 gap-y-1 p-0">
              {offer.modders.map((m) => (
                <li key={m.maker} className="max-w-full">
                  {/* A link, not a pill: a modder's name is as long as it is, and wraps on a phone */}
                  <a
                    href={m.support.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => thank(m.maker)}
                    onPointerEnter={focusOnHover}
                    className="inline-flex max-w-full items-center gap-1.5 px-1 py-1.5 text-lc-ui-sm leading-tight font-semibold text-lc-chalk underline decoration-lc-keyline underline-offset-2 outline-none hover:decoration-lc-chalk focus:bg-lc-volt focus:text-lc-void focus:no-underline focus:shadow-lc-focus"
                  >
                    <Icon name="support" size="xs" />
                    <span>{ts("supportOnSite", { maker: m.maker, site: m.support.via })}</span>
                    <Icon name="externalLink" size="xs" className="opacity-70" />
                  </a>
                </li>
              ))}
            </ul>
            {notNow}
          </div>
        ) : null}
      </div>
    </section>
  );
}
