import type { CarDefinition } from "@/lib/cars/car-registry";
import { supportOf, type SupportLink } from "@/lib/modder-support";
import { REPO_URL, SUPPORT_URL } from "@/lib/site";
import type { TrackInfo } from "@/lib/track-registry";

/**
 * Where a car's or circuit's 3D model comes from, as its Source chip shows it (CREDITS.md has the full notes), in the
 * order the panel shows it: the modder's support page, then their circuit or car, then everything else.
 */
export interface ModelSource {
  /** The modder's work: the mod, circuit or car they made */
  title: string;
  author: string;
  /** The work's page */
  url: string;
  /** The author's own page */
  authorUrl?: string;
  license: string;
  licenseUrl?: string;
  note?: string;
  /** The modder's support page (modder-support.ts), first in the panel */
  support?: SupportLink;
  /** Where the 3D model itself comes from, when the modder's work is something else (the Liana's physics) */
  model?: { title: string; author: string; url: string; license: string; licenseUrl?: string };
  /** Separate sound credit when the car's engine sound is by another author */
  sound?: { title?: string; author: string; url: string };
}

/** RISE Motordrome: the project's own circuit, also released for Assetto Corsa on OverTake, with two trackside tree models */
const RISE_SOURCE: ModelSource = {
  title: "RISE Motordrome",
  author: "Alp Yalay",
  authorUrl: "https://www.overtake.gg/members/khazmeister.1006084/",
  url: "https://www.overtake.gg/downloads/rise-motordrome-bugesera-rwanda.88890/",
  license: "All rights reserved",
  licenseUrl: `${REPO_URL}/blob/main/docs/licenses/rise-motordrome.md`,
  note: "Built for LibreCorsa and released for Assetto Corsa on OverTake, the only two games it may be played in. Its trees are the acacia by evolveduk and the shrub by Natural_Disbuster, both CC BY 4.0.",
  support: { url: SUPPORT_URL, via: "Buy Me a Coffee" },
};

/** A car's source: the credited modder's work first, and the model's own origin after it when that is someone else's */
export const carModelSource = (car: Pick<CarDefinition, "credit" | "modelSource" | "soundCredit">): ModelSource => {
  const { title, author, authorUrl, url, license, licenseUrl } = car.credit;
  const model = car.modelSource;
  const sc = car.soundCredit;
  return {
    title,
    author,
    authorUrl,
    url,
    license,
    licenseUrl,
    note: model?.note ?? car.credit.note,
    support: supportOf(author),
    model: model ? { title: model.title, author: model.author, url: model.url, license: model.license, licenseUrl: model.licenseUrl } : undefined,
    sound: sc ? { title: sc.engineSound, author: sc.author, url: sc.url } : undefined,
  };
};

/** A credit's own licence words say its modder gave permission ("Used with permission", "…the author's permission") */
const SAYS_PERMISSION = /\bpermission\b/i;

/**
 * Who let the game include this car, for the "Included with … permission" line: the credited modder when the credit
 * says they gave permission (CREDITS.md) and covers the whole car. Null for a model under a licence (CC BY…), for a
 * credit that covers only part of it (the Liana's: alekabul's physics, a model that isn't his) and for a mod package
 * the player installed.
 */
export function carPermissionBy(car: Pick<CarDefinition, "credit" | "modelSource" | "mod">): string | null {
  if (car.mod || car.modelSource || car.credit.label !== undefined) return null;
  return SAYS_PERMISSION.test(car.credit.license) ? car.credit.author : null;
}

/**
 * Who let the game include this circuit, as carPermissionBy: null for the project's own (RISE Motordrome), a
 * conversion with no permission on record (Dunsfold) and a mod package's circuit
 */
export function trackPermissionBy(track: Pick<TrackInfo, "credit" | "mod">): string | null {
  if (track.mod || !track.credit) return null;
  return SAYS_PERMISSION.test(track.credit.license) ? track.credit.author : null;
}

/** A circuit's model source; null for one with no credit that isn't the project's own */
export const trackModelSource = (track: Pick<TrackInfo, "credit" | "quality">): ModelSource | null => {
  if (!track.credit) return track.quality === "original" ? RISE_SOURCE : null;
  const { title, author, authorUrl, url, license, licenseUrl, note } = track.credit;
  return { title, author, authorUrl, url, license, licenseUrl, note, support: supportOf(author) };
};
