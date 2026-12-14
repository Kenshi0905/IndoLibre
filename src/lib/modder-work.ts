/*
 * A modder's works as the lists say them (modders.ts builds them from the credits): kept apart from the registries so
 * the home page can word them without loading every car and circuit.
 */

/** What part of someone else's car a modder made: its physics, tyres, engine sound or other sounds */
export type ModderPart = "physics" | "tyres" | "engineSound" | "sound";

/** One work of a modder's: a circuit or a car, or a part of a car ("Liana" with "physics") */
export interface ModderWorkItem {
  /** The circuit's name or the car's title, as credited */
  title: string;
  /** Absent for a whole circuit or car */
  part?: ModderPart;
}

/** The English words for a work, for the English-only support page and the checks: "Liana (physics)" */
const PART_WORDS: Record<ModderPart, string> = { physics: "physics", tyres: "tyres", engineSound: "engine sound", sound: "sound" };
export const workInEnglish = (w: ModderWorkItem): string => (w.part ? `${w.title} (${PART_WORDS[w.part]})` : w.title);

/** A work in the reader's language, with `part` saying the part from the strings (common.modderWork) */
export const workText = (w: ModderWorkItem, part: (part: ModderPart, title: string) => string): string => (w.part ? part(w.part, w.title) : w.title);
