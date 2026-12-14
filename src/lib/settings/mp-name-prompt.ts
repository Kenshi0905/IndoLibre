/**
 * The driver name asked for before a player hosts or joins an online room (hud/MultiplayerPanel.tsx): only while the
 * name is still the one the game made up (`needsDriverNamePrompt`), and once per browser, then never again
 * (`bugesera.mp-name-asked`), whatever the player answered.
 *
 * No React and no DOM beyond localStorage: the verify scripts import this file.
 */
import { needsDriverNamePrompt, sanitizeDriverName } from './player-settings';

export const MP_NAME_ASKED_KEY = 'bugesera.mp-name-asked';

/** The prompt was shown in this browser before. A browser that can't say (storage blocked) counts as asked */
export function mpNameAsked(): boolean {
  try {
    return typeof localStorage === 'undefined' ? true : localStorage.getItem(MP_NAME_ASKED_KEY) !== null;
  } catch {
    return true;
  }
}

export function markMpNameAsked(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(MP_NAME_ASKED_KEY, '1');
  } catch {
    // Storage blocked: `mpNameAsked` then says asked, so the prompt is not shown at all
  }
}

/** Ask now: the name is still the game's own, and this browser was never asked */
export function shouldAskMpName(profile: { generated?: boolean } | null | undefined): boolean {
  return profile?.generated !== undefined && needsDriverNamePrompt({ generated: profile.generated }) && !mpNameAsked();
}

/**
 * The name typed into the prompt, cleaned as the Profile pane cleans one (`sanitizeDriverName`), and whether it is a
 * new name to claim (nothing typed keeps the current one)
 */
export function mpNameDraft(draft: string, current: string): { name: string; changed: boolean } {
  if (draft.trim() === '') return { name: current, changed: false };
  const name = sanitizeDriverName(draft);
  return { name, changed: name !== current };
}
