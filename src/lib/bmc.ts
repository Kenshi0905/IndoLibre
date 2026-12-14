import { SUPPORT_URL } from "@/lib/site";

/**
 * Buy Me a Coffee's own tip popup, over the page instead of a new tab. Its script loads on the first press of a Donate
 * that uses it, never before, so a page where nobody presses one (the game at /play) never downloads it.
 *
 * The script adds a floating cup button (#bmc-wbtn, hidden in globals.css) that opens the popup, and sets itself up on
 * window's DOMContentLoaded, which has long fired by the time anyone presses Donate: so the first press loads it, sends
 * window a DOMContentLoaded of its own (React's and Next's listeners are on document, which an event sent to window
 * never reaches) and clicks the hidden button. The popup's backdrop closes it, and on a phone, where the popup fills the
 * screen, the ✕ in its corner; Esc closes it here too.
 *
 * Where the script can't run the tip page opens in a new tab instead: a blocker, no connection, or a cross-origin
 * isolated page (the desktop launcher's), which refuses another site's script and frame.
 */

const SCRIPT_URL = "https://cdnjs.buymeacoffee.com/1.0.0/widget.prod.min.js";

let loading = false;

/** The popup's backdrop: the script's full-window layer around the frame, which closes the popup when clicked */
function backdrop(): HTMLElement | null {
  return document.getElementById("bmc-iframe")?.parentElement ?? null;
}

/** Open while the backdrop covers the window (the script shrinks it to nothing when the popup closes) */
export function bmcPopupOpen(): boolean {
  return backdrop()?.style.width === "100%";
}

/** Told on each change of the backdrop's style: the popup opening or closing (BmcCodePanel.tsx) */
const listeners = new Set<() => void>();
let watched: HTMLElement | null = null;

/** Follows the backdrop once the script has made it */
function watch(): void {
  const b = backdrop();
  if (!b || b === watched) return;
  watched = b;
  new MutationObserver(() => listeners.forEach((l) => l())).observe(b, { attributes: true, attributeFilter: ["style"] });
}

/** For useSyncExternalStore with bmcPopupOpen: the listener hears the popup open and close */
export function subscribeBmcPopup(listener: () => void): () => void {
  listeners.add(listener);
  watch();
  return () => {
    listeners.delete(listener);
  };
}

/** Closes the popup if it is open; true when it was (a Back press it handled) */
export function closeBmcPopup(): boolean {
  if (!bmcPopupOpen()) return false;
  backdrop()?.click();
  return true;
}

/** The tip page in a new tab, or in this one where a popup blocker refuses the tab (the press was too long ago) */
function openTipPage(): void {
  let tab: Window | null = null;
  try {
    tab = window.open(SUPPORT_URL, "_blank");
    if (tab) tab.opener = null;
  } catch {
    // The tab opened, but in another browsing context group (a cross-origin isolated page): nothing to cut
  }
  if (!tab) window.location.assign(SUPPORT_URL);
}

/** Esc closes the popup before anything else on the page sees the key */
function onKey(e: KeyboardEvent): void {
  if (e.key !== "Escape" || !closeBmcPopup()) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}

/**
 * Opens the tip popup, loading its script on the first press.
 * @param description the line under the name in the popup, in the page's language
 */
export function openBmcPopup(description = "Keep LibreCorsa free and its servers running"): void {
  const button = document.getElementById("bmc-wbtn");
  if (button) {
    button.click();
    return;
  }
  if (loading) return;
  if (window.crossOriginIsolated) {
    openTipPage();
    return;
  }
  loading = true;

  const script = document.createElement("script");
  script.src = SCRIPT_URL;
  script.async = true;
  // The script reads its settings from its own tag, found by this name
  script.dataset.name = "BMC-Widget";
  script.dataset.cfasync = "false";
  script.dataset.id = "alpyalayg";
  script.dataset.description = description;
  script.dataset.message = "";
  script.dataset.color = "#FF813F";
  script.dataset.position = "Right";
  script.dataset.x_margin = "18";
  script.dataset.y_margin = "18";

  const open = () => {
    loading = false;
    const added = document.getElementById("bmc-wbtn");
    if (!added) {
      openTipPage();
      return;
    }
    window.addEventListener("keydown", onKey, true);
    watch();
    added.click();
  };
  script.onload = () => {
    // Pressed before the page finished parsing: the real event is still to come, after the script's listener
    if (document.readyState === "loading") {
      window.addEventListener("DOMContentLoaded", open, { once: true });
      return;
    }
    window.dispatchEvent(new Event("DOMContentLoaded"));
    open();
  };
  script.onerror = () => {
    loading = false;
    // A later press tries again with a fresh tag (the script finds the first tag of its name)
    script.remove();
    openTipPage();
  };
  document.body.appendChild(script);
}
