import { existsSync } from "node:fs";
import { join } from "node:path";
import { withBasePath } from "@/lib/base-path";
import { CARS, carThumbUrl } from "@/lib/cars/car-registry";
import { REPO_CAR_IDS, REPO_TRACK_IDS } from "@/lib/hosted-content";
import { moddersList, type ModderWork } from "@/lib/modders";
import { workInEnglish, type ModderWorkItem } from "@/lib/modder-work";
import { LISTED_TRACKS, venueHeroUrl, venueOf } from "@/lib/track-registry";
import type { IconName } from "@/components/ui/icons";

/*
 * The modders on the support page (src/app/support), from the credits (modders.ts), each with a picture of something
 * they made. Read when the page is built, like the home page's data.
 */

/** What a modder made for the game, by the kind of work */
export type ModderRole = "circuits" | "cars" | "parts";

export interface SupportModder extends ModderWork {
  /** A picture of one of their works (a circuit's hero still or a car's picture), or null when this copy has none */
  picture: string | null;
  /** Their main kind of work: circuits first, then cars, then tyres, physics and sounds */
  role: ModderRole;
  /** For tyres, physics or sound, which have no picture of their own: what they made, as an icon */
  partIcon?: IconName;
}

/** A file under public/ for a repository circuit or car, which may be missing; hosted files are served elsewhere */
const local = (url: string, repo: boolean): string | null =>
  repo && !existsSync(join(process.cwd(), "public", url)) ? null : withBasePath(url);

/** Every credited modder, those who take donations first, each with one picture and their main kind of work */
export function supportModders(): SupportModder[] {
  const extra = new Map<string, { picture: string | null; role: ModderRole; partIcon?: IconName }>();
  const rank = { circuits: 0, cars: 1, parts: 2 } as const;
  const note = (name: string, picture: string | null, role: ModderRole) => {
    const had = extra.get(name);
    if (!had || rank[role] < rank[had.role]) extra.set(name, { picture, role });
  };
  // Tyres, physics and sounds sit on someone else's car: no picture, so the car's modder isn't shown as theirs
  const part = (name: string, partIcon: IconName) => {
    if (!extra.has(name)) extra.set(name, { picture: null, role: "parts", partIcon });
  };
  for (const t of LISTED_TRACKS) {
    if (!t.credit) continue;
    const venue = venueOf(t.id)?.id ?? t.id;
    note(t.credit.author, local(venueHeroUrl(venue, 960), REPO_TRACK_IDS.has(venue)), "circuits");
  }
  for (const c of CARS) {
    if (c.credit.label === "Physics by") part(c.credit.author, "settings");
    else note(c.credit.author, local(carThumbUrl(c.id), REPO_CAR_IDS.has(c.id)), "cars");
    if (c.tyreCredit) part(c.tyreCredit.author, "tyre");
    if (c.soundCredit) part(c.soundCredit.author, "audio");
  }
  return moddersList().map((m) => ({ ...m, ...(extra.get(m.name) ?? { picture: null, role: "parts" as const }) }));
}

/** "Barbagallo Raceway, Virginia International Raceway and 2 more" */
export const worksLine = (items: readonly ModderWorkItem[], max = 3): string => {
  const works = items.map(workInEnglish);
  return works.length <= max ? works.join(", ") : `${works.slice(0, max).join(", ")} and ${works.length - max} more`;
};
