"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Well } from "@/components/ui";
import { desktopApp } from "@/lib/mods/launcher-imports";

/** Whether the game runs in the desktop app: false in a browser, and until the launcher has answered */
export function useDesktopApp(): boolean {
  const [inApp, setInApp] = useState(false);
  useEffect(() => {
    let live = true;
    void desktopApp().then((yes) => {
      if (live) setInApp(yes);
    });
    return () => {
      live = false;
    };
  }, []);
  return inApp;
}

/**
 * The desktop app's first setup step: its storage is its own (the game is served from 127.0.0.1, not librecorsa.org),
 * so a player who drove on the website starts with nothing. Loading the website's Save all file brings their settings,
 * progress and driver key over, and the page starts again on them with setup done. Signing in to the account is the
 * other way, under Profile and data.
 */
export function FromWebsite({ onLoad, notice }: { onLoad: (file: File) => void; notice: string | null }) {
  const inApp = useDesktopApp();
  const tx = useTranslations("menu.wizard.fromWebsite");
  const fileRef = useRef<HTMLInputElement | null>(null);
  if (!inApp) return null;
  return (
    <Well className="mb-4 flex flex-wrap items-center gap-3 px-4 py-3">
      <p className="lc-hint m-0 min-w-0 flex-1 basis-[36ch]">{notice ?? tx("body")}</p>
      <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>
        {tx("load")}
      </Button>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onLoad(f);
          e.target.value = "";
        }}
      />
    </Well>
  );
}
