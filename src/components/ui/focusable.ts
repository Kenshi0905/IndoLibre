/**
 * What can hold the focus, in one place: the menus' navigation (menu/useFocusNav.ts) and the kit's layers (Overlay,
 * Popover) read the same selector, so a dialog's Tab trap and the D-pad agree on what a control is.
 *
 * A leaf module (no imports), so useFocusNav can take the selector without going through the kit's index.
 */

/** Every element that can take the focus: enabled controls, links, and anything with a tabindex other than -1 */
export const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Where the focus may land when the control that opened a layer has gone: never a text field (focusing one would
 * raise a touch screen's keyboard), and never a card's reset button
 */
const FALLBACK =
  'button:not([disabled]):not([data-card-reset]), input:not([disabled]):is([type="checkbox"], [type="radio"], [type="range"]), select:not([disabled])';

/** Where the focus goes back to when a layer closes: the control that opened it and the boxes round that control */
export interface FocusReturn {
  opener: HTMLElement | null;
  /** The boxes round the opener, nearest first, up to its screen part (a `data-nav-zone`): never further out */
  around: HTMLElement[];
  /** The return of the layer the opener sat in, for when that layer has gone too (a dialog swapped for a confirm) */
  parent?: FocusReturn;
}

/** The boxes round `el`, nearest first, up to and including its nav zone */
export function boxesAround(el: Element | null): HTMLElement[] {
  const around: HTMLElement[] = [];
  // Nothing had the focus: there is no box to look in (the whole page would hand it to its first button)
  if (typeof document === "undefined" || !el || el === document.body || el === document.documentElement) return around;
  for (let box = el?.parentElement ?? null; box && box !== document.body; box = box.parentElement) {
    around.push(box);
    if (box.hasAttribute("data-nav-zone")) break;
  }
  return around;
}

/**
 * Puts the focus back where the player was: on the opener while it is still there and enabled, else on the first
 * control still in the nearest box round it, else (the opener sat in a layer that has closed meanwhile) wherever that
 * layer would have put it back.
 */
export function restoreFocus(back: FocusReturn | undefined): void {
  for (let step = back, hops = 0; step && hops < 8; step = step.parent, hops++) {
    const { opener } = step;
    if (opener?.isConnected && opener !== document.body && !(opener as HTMLButtonElement).disabled && !opener.closest("[inert]")) {
      opener.focus({ preventScroll: true });
      return;
    }
    for (const box of step.around) {
      if (!box.isConnected || box.closest("[inert]")) continue;
      const next = box.querySelector<HTMLElement>(FALLBACK);
      if (next) {
        next.focus({ preventScroll: true });
        return;
      }
    }
  }
}
