import { withBasePath } from "@/lib/base-path";

/**
 * The "Powered by LibreCorsa" notice: the attribution the additional terms in ADDITIONAL-TERMS.md (AGPL section 7(b))
 * ask every copy to keep, shown on the About page and in the in-game Credits. The name and the link are written out
 * here, not taken from SITE_NAME or SITE_URL, so they stay the same in a renamed copy.
 */
export const POWERED_BY_URL = "https://librecorsa.org";

export function PoweredByLibreCorsa({ className }: { className?: string }) {
  return (
    <a href={POWERED_BY_URL} target="_blank" rel="noopener" className={`inline-flex w-fit rounded-[6px] ${className ?? ""}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={withBasePath("/branding/powered-by-librecorsa.svg")}
        alt="Powered by LibreCorsa"
        width={184}
        height={48}
        loading="lazy"
      />
    </a>
  );
}
