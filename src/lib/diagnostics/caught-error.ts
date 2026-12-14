/**
 * An error the play page's error screen caught (src/app/play/error.tsx): which message the screen gives, and the
 * error kept in the game's error log (error-log.ts) so a report sent after the restart carries it. React reports a
 * caught error through the console the framework kept before the log started, so without this it never reaches the
 * report (#336, #349: the game stopped at the line for players whose browser translated the page).
 */
import { logLine, noteForReport } from "./error-log";

/** The classes Chrome's page translation puts on <html> while it shows the page translated */
const TRANSLATED_CLASSES = ["translated-ltr", "translated-rtl"] as const;

/** The page's class list, or null with no page (on the server, in a static export's build) */
const htmlClasses = (): Pick<DOMTokenList, "contains"> | null =>
  typeof document === "undefined" ? null : (document.documentElement?.classList ?? null);

/** Whether the browser shows the page translated (Chrome marks <html> while its translation runs); false with no page */
export function pageTranslated(classes: Pick<DOMTokenList, "contains"> | null = htmlClasses()): boolean {
  try {
    return classes !== null && TRANSLATED_CLASSES.some((c) => classes.contains(c));
  } catch {
    return false;
  }
}

/** A property of a thrown value as text: anything can be thrown, and a getter can throw too */
function textOf(thrown: unknown, key: "name" | "message"): string {
  try {
    const value = thrown !== null && typeof thrown === "object" ? (thrown as Record<string, unknown>)[key] : undefined;
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/**
 * Whether the browser's translation most likely stopped the game: React finding a text node gone that the translation
 * swapped for its own (a NotFoundError from removeChild or insertBefore), or any error on a translated page
 */
export const translationCrash = (error: unknown, translated: boolean): boolean => translated || textOf(error, "name") === "NotFoundError";

/** Keeps the caught error in the game's error log, and a note when the page was translated. Never throws */
export function noteCaughtError(error: unknown, translated: boolean): void {
  try {
    const name = textOf(error, "name") || "Error";
    const message = textOf(error, "message");
    logLine("error", `Error screen: ${name}${message ? `: ${message}` : ""}`);
    if (translated) noteForReport("[translate] the browser was translating the page when the game stopped");
  } catch {
    // The log must never break the error screen
  }
}
