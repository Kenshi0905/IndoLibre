"use client";

/**
 * A private room's host gives a driver their car number and team (entry-list.ts). Kept by the driver's name on the
 * host's machine, so the same driver has them every race night; in the lobby, on the spectators' running order and in
 * the results file.
 */
import React, { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Modal, TextField } from "@/components/ui";
import { CAR_NUMBER_RE, cleanTeam, TEAM_NAME_MAX, type Entry } from "@/lib/net/entry-list";

export type EntryResult = "ok" | "taken" | "none";

export interface EntryDialogProps {
  /** The driver, with their entry now; null: closed */
  driver: { peerId: string; name: string; number?: string; team?: string } | null;
  /** Who else in the room has a number (to name the one that has it) */
  numberHolder: (peerId: string, number: string) => string | undefined;
  onSave: (peerId: string, entry: Entry) => EntryResult;
  onClose: () => void;
}

export const EntryDialog: React.FC<EntryDialogProps> = ({ driver, numberHolder, onSave, onClose }) => {
  const tx = useTranslations("hud.multiplayerPanel.entry");
  const [number, setNumber] = useState("");
  const [team, setTeam] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setNumber(driver?.number ?? "");
    setTeam(driver?.team ?? "");
    setError(null);
  }, [driver]);

  const save = () => {
    if (!driver) return;
    const n = number.trim().replace(/^#/, "");
    if (n && !CAR_NUMBER_RE.test(n)) {
      setError(tx("badNumber"));
      return;
    }
    const holder = n ? numberHolder(driver.peerId, n) : undefined;
    if (holder) {
      setError(tx("taken", { number: n, name: holder }));
      return;
    }
    const result = onSave(driver.peerId, { ...(n ? { number: n } : {}), ...(cleanTeam(team) ? { team: cleanTeam(team) } : {}) });
    if (result === "taken") setError(tx("taken", { number: n, name: numberHolder(driver.peerId, n) ?? "" }));
    else onClose();
  };

  return (
    <Modal
      open={driver !== null}
      onClose={onClose}
      size="md"
      title={tx("title", { name: driver?.name ?? "" })}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tx("cancel")}
          </Button>
          <Button variant="primary" onClick={save}>
            {tx("save")}
          </Button>
        </div>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <TextField
          label={tx("number")}
          value={number}
          onChange={(v) => {
            setNumber(v.replace(/[^0-9#]/g, "").slice(0, 4));
            setError(null);
          }}
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          hint={tx("numberHint")}
          error={error ?? undefined}
          className="max-w-[10rem]"
        />
        <TextField
          label={tx("team")}
          value={team}
          onChange={(v) => setTeam(v.slice(0, TEAM_NAME_MAX))}
          autoComplete="off"
          maxLength={TEAM_NAME_MAX}
          hint={tx("teamHint")}
        />
        <p className="lc-hint m-0">{tx("kept")}</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
};
