import { useEffect, useRef } from "react";
import { focusables } from "@/components/menu/useFocusNav";

/**
 * The first element matching `selector` under `root` outside a leaving layer: while a ScreenTransition swaps, the old
 * layer stays drawn for a moment, inert, and a plain query would find its copy first (which can never take the focus)
 */
export function liveQuery(root: ParentNode | null | undefined, selector: string): HTMLElement | null {
  if (!root) return null;
  for (const el of root.querySelectorAll<HTMLElement>(selector)) if (!el.closest("[inert]")) return el;
  return null;
}

/**
 * The default control of what `root` shows now, else the tab or option chosen last (what made the change, when the new
 * content has no control of its own), else its first control: never in a leaving layer
 */
export function liveDefault(root: HTMLElement | null | undefined, zone?: string): HTMLElement | null {
  if (!root) return null;
  return (
    (zone ? liveQuery(root, `[data-nav-zone="${zone}"] [data-nav-default]`) : null) ??
    liveQuery(root, "[data-nav-default]") ??
    liveQuery(root, '[role="tab"][aria-selected="true"], [role="radio"][aria-checked="true"]') ??
    focusables(root)[0] ??
    null
  );
}

/**
 * Focus is the cursor: when a ScreenTransition under `root` swaps (`key` changes) and the cursor was in the layer that
 * leaves (inert now, so the browser drops it to the page), it lands on the new layer's default control. A cursor
 * anywhere else (the tab strip that made the change) stays where it is.
 */
export function useCursorFollowsLayer(root: React.RefObject<HTMLElement | null>, key: string, zone?: string): void {
  const was = useRef(key);
  useEffect(() => {
    // Only a change: never on mounting (nor on strict mode's second run of the same key)
    if (was.current === key) return;
    was.current = key;
    const place = () => {
      const at = document.activeElement as HTMLElement | null;
      const lost = !at || at === document.body || at.closest("[inert]") !== null;
      if (!lost) return;
      const r = root.current;
      if (!r) return;
      // Not while a dialog over the screen (not the screen itself, nor one it sits in) has the cursor. A card that does
      // not hold the page (`aria-modal="false"`: the browser advice, the seat panel, a kit Overlay that is not modal)
      // never takes the cursor as it opens, so it does not keep the cursor off the new layer
      const over = [...document.querySelectorAll('[role="dialog"]:not([aria-modal="false"]), [role="alertdialog"]:not([aria-modal="false"])')].some(
        (d) => d !== r && !d.contains(r) && !r.contains(d),
      );
      if (over) return;
      liveDefault(r, zone)?.focus({ preventScroll: true });
    };
    // After the swap's commit, and once more after the leaving layer's moment (a focus dropped late)
    const raf = requestAnimationFrame(place);
    const late = window.setTimeout(place, 140);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(late);
    };
  }, [key, root, zone]);
}
