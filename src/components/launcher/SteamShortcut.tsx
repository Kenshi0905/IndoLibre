"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, SettingRow } from "@/components/ui";
import { cx } from "@/components/ui/styles";
import { Icon } from "@/components/ui/icons";
import { SettingsCard } from "@/components/settings/fields";
import { addLauncherToSteam, LauncherError, launcherPresence, readLauncherSteam, type LauncherSteam } from "@/lib/mods/launcher-imports";

/** What the last press did: added or updated, refused while Steam runs, or failed with the launcher's words */
type Outcome = { kind: "added" | "updated" } | { kind: "running" } | { kind: "failed"; message: string };

/**
 * Settings > Profile and data > Data, under the desktop app only, with Steam installed: "Add to Steam" puts LibreCorsa
 * in the player's Steam library as a non-Steam game, with its cover, background, logo and icon (launcher/steam.go).
 * Pressed again it brings the entry and the art up to date. Steam must be closed while it is written, so the card
 * reads the state again when the window comes back to the front (after the player quit Steam).
 */
export function SteamShortcut() {
  const tx = useTranslations("settings.profile.data");
  const [info, setInfo] = useState<LauncherSteam | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const read = useCallback(async () => {
    if ((await launcherPresence()) !== "session") return null;
    // A launcher released before this has no Steam call (404): the card stays away
    return readLauncherSteam().catch(() => null);
  }, []);

  useEffect(() => {
    let live = true;
    const refresh = () =>
      void read().then((next) => {
        if (!live || !next) return;
        setInfo(next);
        // Steam has quit since a press was refused while it ran: the warning goes
        if (!next.running) setOutcome((cur) => (cur?.kind === "running" ? null : cur));
      });
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, [read]);

  if (!info || !info.found || (!info.available && info.reason !== "translocated")) return null;

  const add = async () => {
    setBusy(true);
    setOutcome(null);
    let done: Outcome;
    try {
      done = { kind: (await addLauncherToSteam()).result };
    } catch (err) {
      done =
        err instanceof LauncherError && err.code === "steam-running"
          ? { kind: "running" }
          : { kind: "failed", message: err instanceof Error ? err.message : String(err) };
    }
    // The state read again first, so the button's words and what happened change together
    const next = await read();
    if (next) setInfo(next);
    setOutcome(done);
    setBusy(false);
  };

  const inLibrary = info.added > 0 && info.added === info.accounts;
  const otherCopy = !inLibrary && info.added + info.other > 0;
  const running = outcome?.kind === "running" || (outcome === null && info.running);
  let hint: string;
  let caution = false;
  if (!info.available) {
    hint = tx("steamMoveApp");
    caution = true;
  } else if (outcome?.kind === "added" || outcome?.kind === "updated") {
    hint = tx(outcome.kind === "added" ? "steamAdded" : "steamUpdated");
  } else if (outcome?.kind === "failed") {
    hint = tx("steamFailed", { error: outcome.message });
    caution = true;
  } else if (running) {
    hint = tx("steamRunning");
    caution = true;
  } else {
    hint = tx(inLibrary ? "steamInLibrary" : otherCopy ? "steamOtherCopy" : "steamHint");
  }

  return (
    <SettingsCard title={tx("steam")}>
      <SettingRow
        label={tx("steamLibrary")}
        hint={
          // What a press did is said as it lands; what the card shows on opening isn't announced
          <span role={outcome ? (caution ? "alert" : "status") : undefined} className={cx(caution && "text-lc-caution")}>
            {hint}
          </span>
        }
      >
        <Button
          size="sm"
          variant="secondary"
          icon={<Icon name={inLibrary || otherCopy ? "refresh" : "add"} />}
          loading={busy}
          disabled={busy || !info.available}
          onClick={() => void add()}
        >
          {tx(inLibrary ? "steamUpdateArt" : otherCopy ? "steamUpdateEntry" : "steamAdd")}
        </Button>
      </SettingRow>
    </SettingsCard>
  );
}
