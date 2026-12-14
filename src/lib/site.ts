/** Public address of the hosted game, for canonical URLs, the sitemap and share cards */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://librecorsa.org").replace(/\/+$/, "");

export const SITE_NAME = "LibreCorsa";
export const SITE_TITLE = "LibreCorsa: Free Open-Source Browser Racing Simulator";
export const SITE_DESCRIPTION =
  "Free, open-source sim racing in your browser. 500 Hz physics, open-wheelers, GT3s, prototypes, road cars and karts, dynamic rain, AI and online racing, and wheel force feedback. No install required.";
export const REPO_URL = "https://github.com/librecorsa/librecorsa";
/** Where a rights holder asks for an asset to be credited, corrected or removed */
export const TAKEDOWN_URL = `${REPO_URL}/issues/new?template=takedown-request.yml`;
/** Voluntary tips (same as .github/FUNDING.yml); unlocks nothing in the game but the Supporter badge, the assets are non-commercial */
export const SUPPORT_URL = "https://buymeacoffee.com/alpyalayg";
/** Monthly support: the membership levels on the same page */
export const SUPPORT_MONTHLY_URL = "https://buymeacoffee.com/alpyalayg/membership";
/** Where to write to me: the press page, privacy requests and mods sent in from the home page's About section */
export const CONTACT_EMAIL = "contact@alpyalay.org";
/** Where press and creators write: interviews, questions, footage and coverage to list on the press page */
export const PRESS_EMAIL = "press@librecorsa.org";
/**
 * The game's subreddit, which I moderate: players' clips, setups, lap times and questions. Bugs still go to GitHub.
 * Its name is its label on every link, the same in every language
 */
export const SUBREDDIT_URL = "https://www.reddit.com/r/librecorsa/";
export const SUBREDDIT_NAME = "r/librecorsa";
/** Porting guides, app IDs and how the physics work (docs-site/, built from docs/) */
export const DOCS_URL = "https://docs.librecorsa.org";
/** The docs pages players look for most (docs-site/pages.mjs slugs), linked from the home page */
export const DOCS_FAQ_URL = `${DOCS_URL}/faq/`;
export const DOCS_CONTROLS_URL = `${DOCS_URL}/playing/controls/`;
/** Private vulnerability reports (SECURITY.md, /.well-known/security.txt) */
export const SECURITY_REPORT_URL = `${REPO_URL}/security/advisories/new`;
/**
 * A GitHub issue reporting a board lap (.github/ISSUE_TEMPLATE/lap-report.yml), titled "[Lap Issue] driver · circuit ·
 * car · time" with the lap's details filled in
 */
export function lapReportUrl(lap: { driver: string; circuit: string; car: string; lapTime: string; lapId: string }): string {
  const what = `${lap.circuit} · ${lap.car} · ${lap.lapTime}`;
  const q = new URLSearchParams({
    template: "lap-report.yml",
    title: `[Lap Issue] ${lap.driver} · ${what}`,
    driver: lap.driver,
    lap: what,
    "lap-id": lap.lapId,
  });
  return `${REPO_URL}/issues/new?${q.toString()}`;
}
/** My own accounts, where I post about the game; they link back to the site */
export const AUTHOR_LINKS = [
  { label: "YouTube", href: "https://www.youtube.com/@KhazAlp" },
  { label: "X", href: "https://x.com/alpyalay" },
] as const;
/**
 * Every account of mine, for search engines only (the schema.org data in the root layout): tying them to the site
 * tells search which LibreCorsa site is mine. The pages themselves link AUTHOR_LINKS alone
 */
export const AUTHOR_PROFILES = [
  "https://github.com/KhazP",
  ...AUTHOR_LINKS.map(({ href }) => href),
  "https://www.tiktok.com/@alpyalay",
  "https://www.reddit.com/user/qwertyalp1020",
] as const;
