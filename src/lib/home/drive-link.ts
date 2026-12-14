/**
 * The home page's links into the game:
 * - Drive: the circuit and car are already picked there, so `/play?drive` goes out on track once the circuit has
 *   loaded, past the title menu.
 * - Career: `/play?career` opens the career screen over the title menu (#21: players didn't know there was one).
 * A plain `/play` opens on the title menu in the garage.
 */
const DRIVE_PARAM = "drive";
const CAREER_PARAM = "career";

/** `/play` (with its base path) as the home page's Drive opens it */
export const driveHref = (playHref: string): string => `${playHref}?${DRIVE_PARAM}`;
/** `/play` (with its base path) as the home page's Career tile opens it */
export const careerHref = (playHref: string): string => `${playHref}?${CAREER_PARAM}`;

/** Whether the address carries `param`; the mark is taken off it, so a reload opens the menus */
function takeMark(param: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(param)) return false;
    url.searchParams.delete(param);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    return true;
  } catch {
    return false;
  }
}

/** Whether the address carries the Drive mark (non-destructive peek, before `takeDriveLink` strips it) */
export function hasDriveLink(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return new URL(window.location.href).searchParams.has(DRIVE_PARAM);
  } catch {
    return false;
  }
}

/** Whether this page was opened by a Drive link */
export const takeDriveLink = (): boolean => takeMark(DRIVE_PARAM);
/** Whether this page was opened by the Career tile */
export const takeCareerLink = (): boolean => takeMark(CAREER_PARAM);
