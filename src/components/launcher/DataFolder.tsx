"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { Button, SettingRow, TextField } from "@/components/ui";
import { cx } from "@/components/ui/styles";
import { Icon } from "@/components/ui/icons";
import { SettingsCard } from "@/components/settings/fields";
import {
  changeLauncherDataFolder,
  checkLauncherDataFolder,
  LauncherError,
  launcherPresence,
  openLauncherFolder,
  pickLauncherDataFolder,
  readLauncherDataFolder,
  type LauncherDataCheck,
  type LauncherDataFolder,
} from "@/lib/mods/launcher-imports";

/** The launcher's reasons a folder can't be used, or the data can't move there, with their own messages */
const PROBLEMS = {
  "not-absolute": "dataProblemNotAbsolute",
  same: "dataProblemSame",
  nested: "dataProblemNested",
  launcher: "dataProblemLauncher",
  "not-folder": "dataProblemNotFolder",
  "not-writable": "dataProblemNotWritable",
  "has-data": "dataProblemHasData",
  "not-empty": "dataProblemNotEmpty",
  "no-space": "dataProblemNoSpace",
} as const;

const isProblem = (code: string | undefined): code is keyof typeof PROBLEMS => code !== undefined && Object.hasOwn(PROBLEMS, code);

/**
 * Settings > Profile and data > Data, in the desktop app only: where the launcher keeps its data (the browser profile
 * with the saves, the circuits and cars it downloaded, the converter's tools), and moving it to another drive
 * (launcher/datafolder.go). Picking a folder shows the system's folder dialog (or takes a typed path where there is
 * none); the launcher checks it, the player moves the data there or starts on what it holds, and the launcher closes
 * the game, puts the change in place and opens the game again.
 */
export function DataFolder() {
  const tx = useTranslations("settings.profile.data");
  const format = useFormatter();
  const [info, setInfo] = useState<LauncherDataFolder | null>(null);
  const [check, setCheck] = useState<LauncherDataCheck | null>(null);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState<"pick" | "check" | "move" | "switch" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);

  const read = useCallback(async () => {
    if ((await launcherPresence()) !== "session") return null;
    // A launcher released before this has no data folder call (404): the card stays away
    return readLauncherDataFolder().catch(() => null);
  }, []);

  useEffect(() => {
    let live = true;
    void read().then((next) => {
      if (live && next) setInfo(next);
    });
    return () => {
      live = false;
    };
  }, [read]);

  if (!info) return null;

  const size = (bytes: number) =>
    bytes >= 1024 ** 3
      ? format.number(bytes / 1024 ** 3, { style: "unit", unit: "gigabyte", maximumFractionDigits: 1 })
      : format.number(Math.max(bytes, 0) / 1024 ** 2, { style: "unit", unit: "megabyte", maximumFractionDigits: 0 });

  const failed = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const pick = async () => {
    setBusy("pick");
    setError(null);
    setCheck(null);
    try {
      const res = await pickLauncherDataFolder();
      if (res.check) setCheck(res.check);
    } catch (err) {
      if (err instanceof LauncherError && err.code === "no-dialog") setTyping(true);
      else failed(err);
    }
    setBusy(null);
  };

  const checkTyped = async () => {
    setBusy("check");
    setError(null);
    try {
      setCheck(await checkLauncherDataFolder(typed.trim()));
    } catch (err) {
      failed(err);
    }
    setBusy(null);
  };

  const change = async (mode: "move" | "switch") => {
    if (!check) return;
    setBusy(mode);
    setError(null);
    try {
      await changeLauncherDataFolder(check.dir, mode);
      setRestarting(true);
    } catch (err) {
      failed(err);
      setBusy(null);
    }
  };

  const problem = (code: string | undefined, fallback: string | undefined, c: LauncherDataCheck) =>
    isProblem(code) ? tx(PROBLEMS[code], { dir: info.dir, free: size(Math.max(c.free, 0)), need: size(c.need) }) : (fallback ?? "");

  let hint: React.ReactNode = tx("dataFolderHint", { dir: info.dir, size: size(info.size) });
  let caution = false;
  if (restarting) {
    hint = tx("dataFolderRestarting");
  } else if (error) {
    hint = tx("dataFolderFailed", { error });
    caution = true;
  } else if (info.fixed) {
    hint = tx("dataFolderFixed", { dir: info.dir });
  } else if (info.lastError) {
    hint = tx("dataFolderLastError", { error: info.lastError });
    caution = true;
  }

  return (
    <SettingsCard title={tx("dataFolder")}>
      <SettingRow
        label={tx("dataFolderLabel")}
        hint={
          <span role={error || restarting ? (caution ? "alert" : "status") : undefined} className={cx("break-all", caution && "text-lc-caution")}>
            {hint}
            {info.profile && !info.profileHere ? (
              <>
                <br />
                {tx("dataFolderProfileHint", { dir: info.profile })}
              </>
            ) : null}
          </span>
        }
      >
        <Button size="sm" variant="ghost" icon={<Icon name="browse" />} onClick={() => void openLauncherFolder("data").catch(failed)}>
          {tx("dataFolderOpen")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          loading={busy === "pick"}
          disabled={info.fixed || busy !== null || restarting}
          onClick={() => (info.dialog && !typing ? void pick() : setTyping(true))}
        >
          {tx("dataFolderChange")}
        </Button>
      </SettingRow>
      {typing && !restarting ? (
        <SettingRow label={tx("dataFolderPath")} hint={tx("dataFolderPathHint")} stacked>
          <TextField label={tx("dataFolderPath")} hideLabel value={typed} onChange={setTyped} />
          <Button size="sm" variant="secondary" loading={busy === "check"} disabled={!typed.trim() || busy !== null} onClick={() => void checkTyped()}>
            {tx("dataFolderCheck")}
          </Button>
        </SettingRow>
      ) : null}
      {check && !restarting ? (
        <SettingRow
          label={tx("dataFolderNew")}
          stacked
          hint={
            <span className="break-all">
              {check.dir}
              <br />
              {check.problem ? (
                <span className="text-lc-caution">{problem(check.problem, check.message, check)}</span>
              ) : check.canMove ? (
                tx("dataFolderMoveHint", { size: size(check.need), dir: info.dir })
              ) : (
                problem(check.moveProblem, check.moveMessage, check)
              )}
            </span>
          }
        >
          {check.canMove ? (
            <Button size="sm" variant="primary" loading={busy === "move"} disabled={busy !== null} onClick={() => void change("move")}>
              {tx("dataFolderMove")}
            </Button>
          ) : null}
          {check.canSwitch ? (
            <Button size="sm" variant="secondary" loading={busy === "switch"} disabled={busy !== null} onClick={() => void change("switch")}>
              {tx(check.hasData ? "dataFolderUseThere" : "dataFolderFresh")}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setCheck(null)}>
            {tx("dataFolderCancel")}
          </Button>
        </SettingRow>
      ) : null}
    </SettingsCard>
  );
}
