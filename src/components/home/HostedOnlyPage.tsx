"use client";

import { useTranslations } from "use-intl/react";
import { HOSTED_ORIGIN } from "@/lib/hosted-content";
import { LEAD, READ, SiteIntro, SitePage, TEXT_LINK } from "@/components/home/SitePage";

/**
 * The home page and the car list of a copy that lists no circuit or no car: a static export of a clone, without the
 * hosted files (`hosted-content.ts`). It has nothing to drive, so it says where the game is played. Its words come from
 * the messages (home.hostedOnly, and the title the game's own gate shows), so it reads in the player's language.
 */
export function HostedOnlyPage({ missing }: { missing: "circuits" | "cars" }) {
  const gate = useTranslations("game.trackGate");
  const tx = useTranslations("home.hostedOnly");
  return (
    <SitePage action={null}>
      <SiteIntro title={gate(missing === "cars" ? "noCarsTitle" : "noCircuitsTitle")}>
        <p className={LEAD}>{tx("lead")}</p>
        <p className={READ}>
          {tx.rich("read", {
            site: (chunks) => (
              <a href={`${HOSTED_ORIGIN}/play`} translate="no" className={TEXT_LINK}>
                {chunks}
              </a>
            ),
            code: (chunks) => <code translate="no">{chunks}</code>,
          })}
        </p>
      </SiteIntro>
    </SitePage>
  );
}
