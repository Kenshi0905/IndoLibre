"use client";

import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "use-intl/react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { Toggle } from "@/components/ui/Toggle";
import { bmcPopupOpen, subscribeBmcPopup } from "@/lib/bmc";
import { fetchSupporterCode, setSupporterCredit, type SupporterCode } from "@/lib/support-goal";
import { countSupportPress } from "@/lib/support-press";
import { useStoreBuild } from "@/lib/use-store-build";

/** This browser's code, asked for once per page while it comes back; a failed ask is tried again at the next open */
let codeRead: Promise<SupporterCode | null> | null = null;
function readCode(): Promise<SupporterCode | null> {
  codeRead ??= (async () => {
    try {
      const { getOrCreateDriverKey } = await import("@/lib/net/driver-key");
      const code = await fetchSupporterCode(getOrCreateDriverKey());
      if (!code) codeRead = null;
      return code;
    } catch {
      codeRead = null;
      return null;
    }
  })();
  return codeRead;
}

/**
 * The Supporter code beside Buy Me a Coffee's tip popup (src/lib/bmc.ts), while it is open: the code to put in the
 * message, so the Supporter badge finds this browser's names, a Copy button, and a switch to be thanked by name in the
 * credits. Under the popup's frame on a computer, at the bottom of the screen on a phone; the frame makes room for it
 * (globals.css, html[data-bmc-code]). Shown only once the code has come: with the supporter side off or out of reach,
 * the popup stands alone.
 *
 * Mounted once on a page whose Donate opens the popup. Above the popup's backdrop, so a press on it never closes the
 * popup.
 */
export function BmcCodePanel() {
  const store = useStoreBuild();
  const open = useSyncExternalStore(subscribeBmcPopup, bmcPopupOpen, () => false);
  const t = useTranslations("game.support.codePanel");
  const titleId = useId();
  const [code, setCode] = useState<SupporterCode | null>(null);
  const [credit, setCredit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open || store || code) return;
    let live = true;
    void readCode().then((c) => {
      if (!live || !c) return;
      setCode(c);
      setCredit(c.credit);
    });
    return () => {
      live = false;
    };
  }, [open, store, code]);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);

  const shown = open && !store && code !== null;

  // The frame makes room for the panel's height, which changes with the language and the window's width
  useLayoutEffect(() => {
    const el = ref.current;
    if (!shown || !el) return;
    const root = document.documentElement;
    const size = () => root.style.setProperty("--lc-bmc-code-h", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    size();
    root.setAttribute("data-bmc-code", "");
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(size);
    resize?.observe(el);
    return () => {
      resize?.disconnect();
      root.removeAttribute("data-bmc-code");
      root.style.removeProperty("--lc-bmc-code-h");
    };
  }, [shown]);

  if (!shown || !code) return null;

  const copy = () => {
    countSupportPress("code-panel", "copy");
    void navigator.clipboard?.writeText(code.code).then(
      () => setCopied(true),
      () => undefined,
    );
  };
  const toggleCredit = (next: boolean) => {
    if (saving) return;
    setSaving(true);
    setCredit(next);
    void import("@/lib/net/driver-key")
      .then(({ getOrCreateDriverKey }) => setSupporterCredit(getOrCreateDriverKey(), next))
      .then((said) => {
        setCredit(said ?? !next);
        setSaving(false);
        if (said !== null) codeRead = Promise.resolve({ ...code, credit: said });
      })
      .catch(() => {
        setCredit(!next);
        setSaving(false);
      });
  };

  return createPortal(
    <section
      ref={ref}
      aria-labelledby={titleId}
      className="lc-bmc-code lc-show-chamfer-sm flex overflow-hidden border-t-2 border-lc-volt bg-lc-void text-start shadow-lc-pop"
    >
      <span aria-hidden className="w-1.5 shrink-0 bg-lc-volt" />
      <div className="flex min-w-0 flex-1 flex-col gap-2 px-3.5 pt-2.5 pb-3">
        <h2 id={titleId} className="lc-title m-0 text-lc-ui leading-tight text-lc-chalk">
          {t("title")}
        </h2>
        <p className="lc-body m-0 text-lc-ui-sm leading-snug">{code.supporter ? t("supporter") : t("body")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="rounded-lc-nub bg-lc-well px-2.5 py-1.5 font-mono text-[16px] tracking-wider text-lc-chalk select-all">{code.code}</code>
          <Button size="sm" variant="secondary" icon={<Icon name={copied ? "check" : "copy"} />} onClick={copy}>
            {copied ? t("copied") : t("copy")}
          </Button>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span id={`${titleId}-credit`} className="lc-body text-lc-ui-sm leading-snug">
            {t("credit")}
          </span>
          <Toggle checked={credit} onChange={toggleCredit} hideState aria-labelledby={`${titleId}-credit`} />
        </div>
      </div>
    </section>,
    document.body,
  );
}
