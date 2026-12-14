"use client";

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { Button, ConfirmDialog, EmptyState, StatusBanner, Toggle, Well, cx, notify } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import { LauncherImports } from "@/components/menu/LauncherImports";
import { launcherHas, launcherPresence, openLauncherFolder, putInImportFolder, readImports, type LauncherJob, type LauncherPresence } from "@/lib/mods/launcher-imports";
import { DOCS_URL } from "@/lib/site";
import { modDefinitions } from "@/lib/mods/mod-content";
import { modsState, modsSwitchedOff, readPackages, type LoadedPackage } from "@/lib/mods/mod-loader";
import {
  filesSource,
  holdModsStore,
  installPackage,
  modsStorageAvailable,
  modsStoreHeld,
  onModsStoreHold,
  removePackage,
  setPackageEnabled,
  zipSource,
  type ForeignContent,
  type PackageSource,
} from "@/lib/mods/mod-store";
import { ZipError } from "@/lib/mods/zip-reader";
import { ModCatalogue, ProgressLine } from "./ModCatalogue";
import { Clipped } from "@/components/board/Clipped";

/** What the last import said */
type ImportNote = { tone: "good" | "bad"; text: string; errors?: string[] };
/**
 * A zip picked to import that is no package: another game's circuit or car (or an archive of them), or a 7z or RAR
 * archive, which the launcher's converter takes instead. The file stays at hand to put in its import folder.
 */
type Foreign = { file: File; kind: ForeignContent | "7z" | "rar" };
/** An import under way: which button started it, and the package's file or folder name */
type Busy = { kind: "zip" | "folder"; name: string };

/** How many of a list of problems are shown before "and N more" */
const SHOWN_ERRORS = 8;

/** The page again, with mods back on when `?mods=off` switched them off for this visit */
const restart = () => {
  const url = new URL(window.location.href);
  if (url.searchParams.get("mods") !== "off") {
    window.location.reload();
    return;
  }
  url.searchParams.delete("mods");
  window.location.assign(url.href);
};

const ErrorList: React.FC<{ errors: readonly string[]; more: (count: number) => string }> = ({ errors, more }) => (
  <ul className="lc-hint m-0 list-disc ps-5">
    {errors.slice(0, SHOWN_ERRORS).map((e, i) => (
      <li key={i} className="break-words">
        {e}
      </li>
    ))}
    {errors.length > SHOWN_ERRORS ? <li>{more(errors.length - SHOWN_ERRORS)}</li> : null}
  </ul>
);

const formatSize = (bytes: number | undefined): string | null => {
  if (!bytes) return null;
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

/**
 * The Mods panel: the installed packages (imported here, or in the launcher's mods folder), switched on and off,
 * imported from a zip or a folder, and removed. What a package adds joins the game's lists when it starts
 * (mod-loader.ts), so a change asks for a restart rather than reshuffling the menus under the player.
 */
export const ModsPanel: React.FC = () => {
  const tx = useTranslations("menu.mods");
  const [packages, setPackages] = useState<LoadedPackage[]>(() => modsState().packages);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [note, setNoteShown] = useState<ImportNote | null>(null);
  // What went well is a notification (over the screen, gone by itself); what went wrong stays here, with its list of
  // problems to read and fix
  const setNote = useCallback((next: ImportNote | null) => {
    if (next?.tone === "good") {
      notify({ tone: "success", title: next.text });
      setNoteShown(null);
      return;
    }
    setNoteShown(next);
  }, []);
  const [changed, setChanged] = useState(false);
  const [removing, setRemoving] = useState<LoadedPackage | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [foreign, setForeign] = useState<Foreign | null>(null);
  /** Whether the launcher takes a file into its import folder from here (one released before couldn't) */
  const [uploads, setUploads] = useState<boolean | null>(null);
  const [putting, setPutting] = useState(false);
  /** Bumped when a file went into the import folder from here: the launcher's list below is read again */
  const [importSignal, setImportSignal] = useState(0);
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  // One import, removal or download at a time, held from the click (state alone lets a quick second click through),
  // and kept in mod-store.ts, so a panel closed and opened again while one runs keeps its buttons off too
  const held = useSyncExternalStore(onModsStoreHold, modsStoreHeld, () => false);
  // Only the latest list read may land, and none after the panel closes
  const listReq = useRef(0);
  const mounted = useRef(true);
  const storage = modsStorageAvailable();
  // Under the launcher, in its own window: the mods folder is the player's (Documents/LibreCorsa/mods), opened from here
  const [launcher, setLauncher] = useState<LauncherPresence>("none");
  useEffect(() => {
    void launcherPresence().then((p) => {
      if (mounted.current) setLauncher(p);
    });
  }, []);
  // A package in the launcher's mods folder can be tested there (a launcher with "test"): its cars driven and its
  // circuits lapped by the mod tool, the result shown with the converter's below
  const [testable, setTestable] = useState(false);
  const [testReq, setTestReq] = useState<{ packageId: string; nonce: number } | null>(null);
  const [launcherJob, setLauncherJob] = useState<LauncherJob | null>(null);
  useEffect(() => {
    if (launcher !== "session") return;
    void readImports()
      .then((s) => mounted.current && setTestable(launcherHas(s, "test") && s.converter.available))
      .catch(() => {});
  }, [launcher]);
  const jobRunning = launcherJob?.state === "running";
  const testPackage = (p: LoadedPackage) => setTestReq((r) => ({ packageId: p.id, nonce: (r?.nonce ?? 0) + 1 }));
  const openFolder = async () => {
    try {
      await openLauncherFolder("mods");
    } catch (err) {
      if (mounted.current) setNote({ tone: "bad", text: tx("openFailed"), errors: [err instanceof Error ? err.message : String(err)] });
    }
  };

  const refresh = useCallback(() => {
    const req = ++listReq.current;
    void readPackages()
      .then((list) => {
        if (mounted.current && req === listReq.current) setPackages(list);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The list when the panel opens, and again whenever the hold is let go: what a job started before the panel was last
  // closed changed shows up when it ends
  useEffect(() => {
    if (!held) refresh();
  }, [held, refresh]);

  // A download from a catalogue (ModCatalogue.tsx) takes the same hold as an import
  const claim = holdModsStore;
  const packageAdded = useCallback(() => {
    setChanged(true);
    refresh();
  }, [refresh]);

  /** A file that is no package but the launcher's converter takes: said so, with the way to the converter */
  const showForeign = (found: Foreign) => {
    setForeign(found);
    setNote(null);
    if (launcher !== "session") return;
    setUploads(null);
    void readImports()
      .then((s) => mounted.current && setUploads(launcherHas(s, "upload")))
      .catch(() => mounted.current && setUploads(false));
  };

  const install = async (next: Busy, source: () => PackageSource | Promise<PackageSource>, file?: File) => {
    const release = holdModsStore();
    if (!release) return;
    setBusy(next);
    setNote(null);
    setForeign(null);
    const name = next.name;
    try {
      const result = await installPackage(await source(), modDefinitions());
      if (result.ok) {
        const values = { name: result.manifest.name, version: result.manifest.version };
        setNote({ tone: "good", text: tx(result.replaced ? "replaced" : "imported", values) });
        setChanged(true);
      } else if (result.foreign && file) {
        showForeign({ file, kind: result.foreign });
      } else {
        setNote({ tone: "bad", text: tx("importFailed", { name }), errors: result.errors });
      }
    } catch (err) {
      if (err instanceof ZipError && err.format && file) showForeign({ file, kind: err.format });
      else setNote({ tone: "bad", text: tx("importFailed", { name }), errors: [err instanceof ZipError || err instanceof Error ? err.message : String(err)] });
    } finally {
      release();
      if (mounted.current) setBusy(null);
      refresh();
    }
  };

  const onZip = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Cleared, so the same file can be picked again (after fixing it)
    e.target.value = "";
    if (!file) return;
    // Read from the file a piece at a time (zip-reader.ts), never whole
    void install({ kind: "zip", name: file.name }, () => zipSource(file), file);
  };

  /** Puts the picked file in the launcher's import folder, where its converter lists what is in it */
  const putInImport = async (found: Foreign) => {
    if (putting) return;
    setPutting(true);
    try {
      const placed = await putInImportFolder(found.file);
      if (!mounted.current) return;
      setForeign(null);
      setNote({ tone: "good", text: tx("putDone", { name: placed }) });
      setImportSignal((n) => n + 1);
    } catch (err) {
      if (mounted.current) setNote({ tone: "bad", text: tx("putFailed", { name: found.file.name }), errors: [err instanceof Error ? err.message : String(err)] });
    } finally {
      if (mounted.current) setPutting(false);
    }
  };

  const foreignTitle = (f: Foreign): string => {
    const name = f.file.name;
    switch (f.kind) {
      case "ac-car":
        return tx("foreignAcCar", { name });
      case "ac-track":
        return tx("foreignAcTrack", { name });
      case "sd":
        return tx("foreignSd", { name });
      case "7z":
        return tx("foreign7z", { name });
      case "rar":
        return tx("foreignRar", { name });
      default:
        return tx("foreignArchive", { name });
    }
  };

  const onFolder = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? [...e.target.files] : [];
    e.target.value = "";
    if (!files.length) return;
    const name = files[0].webkitRelativePath.split("/")[0] || files[0].name;
    void install({ kind: "folder", name }, () => filesSource(files));
  };

  const toggle = (p: LoadedPackage, on: boolean) => {
    setPackageEnabled(p.id, on);
    setPackages((list) => list.map((x) => (x.id === p.id ? { ...x, enabled: on } : x)));
    setChanged(true);
  };

  const remove = async (p: LoadedPackage) => {
    const release = holdModsStore();
    if (!release) return;
    setRemoveBusy(true);
    try {
      await removePackage(p.id);
      setChanged(true);
      // Gone from the list before the dialog closes, so the focus it hands back lands on a row that stays
      if (mounted.current) setPackages((list) => list.filter((x) => x.id !== p.id));
    } catch (err) {
      if (mounted.current) setNote({ tone: "bad", text: tx("removeFailed", { name: p.name }), errors: [err instanceof Error ? err.message : String(err)] });
    } finally {
      release();
      if (mounted.current) {
        setRemoveBusy(false);
        setRemoving(null);
      }
      refresh();
    }
  };

  const counts = (p: LoadedPackage): string => {
    const m = p.manifest;
    if (!m) return "";
    const parts: string[] = [];
    if (m.tracks?.length) parts.push(tx("circuits", { count: m.tracks.length }));
    if (m.cars?.length) parts.push(tx("cars", { count: m.cars.length }));
    if (m.skins?.length) parts.push(tx("liveries", { count: m.skins.length }));
    return parts.join(" · ");
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="lc-body m-0 max-w-[70ch]">{tx("intro")}</p>

      {storage ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            icon={<Icon name="mods" />}
            loading={busy?.kind === "zip"}
            disabled={held}
            onClick={() => zipInput.current?.click()}
          >
            {tx(launcher === "session" ? "importArchive" : "importZip")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={busy?.kind === "folder"}
            disabled={held}
            onClick={() => folderInput.current?.click()}
          >
            {tx("importFolder")}
          </Button>
          <a href={`${DOCS_URL}/modding/`} target="_blank" rel="noreferrer" className="lc-hint ms-auto underline underline-offset-2">
            {tx("howTo")}
          </a>
          {/* Under the launcher, a 7z or RAR download too: it goes on to the launcher's converter */}
          <input ref={zipInput} type="file" accept={launcher === "session" ? ".zip,application/zip,.7z,.rar" : ".zip,application/zip"} hidden onChange={onZip} />
          <input
            ref={folderInput}
            type="file"
            hidden
            onChange={onFolder}
            // Not in React's typings; every browser the game runs in reads it
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          />
        </div>
      ) : (
        <Well className="px-3.5 py-2.5">
          <p className="lc-body m-0 text-lc-caution">{tx("storageUnavailable")}</p>
        </Well>
      )}

      {/* An import has no measure until it ends: the bar runs without one */}
      {busy ? (
        <div role="status">
          <span className="sr-only">{tx("importing", { name: busy.name })}</span>
          <ProgressLine label={tx("importing", { name: busy.name })} value="indeterminate" />
        </div>
      ) : null}
      {note ? (
        <Well className="flex flex-col gap-1.5 px-3.5 py-2.5" role={note.tone === "bad" ? "alert" : "status"}>
          <p className={cx("lc-body m-0 font-medium", note.tone === "bad" ? "text-lc-caution" : "text-lc-chalk")}>{note.text}</p>
          {note.errors?.length ? <ErrorList errors={note.errors} more={(count) => tx("moreProblems", { count })} /> : null}
        </Well>
      ) : null}
      {foreign ? (
        <Well className="flex flex-col gap-2 px-3.5 py-2.5" role="alert">
          <p className="lc-body m-0 font-medium text-lc-caution">{foreignTitle(foreign)}</p>
          {launcher === "session" ? (
            uploads === false ? (
              <p className="lc-body m-0">{tx("foreignCopy")}</p>
            ) : (
              <>
                <p className="lc-body m-0">{tx("foreignLauncher")}</p>
                <span>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Icon name="browse" />}
                    loading={putting || uploads === null}
                    disabled={putting || uploads === null}
                    onClick={() => void putInImport(foreign)}
                  >
                    {tx("putInImport")}
                  </Button>
                </span>
              </>
            )
          ) : (
            <p className="lc-body m-0">
              {tx("foreignNoLauncher")}{" "}
              <a href={`${DOCS_URL}/modding/importing/`} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                {tx("foreignHowTo")}
              </a>
            </p>
          )}
        </Well>
      ) : null}

      <StatusBanner
        tone={changed ? "info" : "warn"}
        politeness="polite"
        emptyClassName="-mt-4"
        action={
          <Button size="sm" variant="secondary" onClick={restart}>
            {tx("restart")}
          </Button>
        }
      >
        {changed ? tx("restartNeeded") : modsSwitchedOff() ? tx("switchedOff") : null}
      </StatusBanner>

      {packages.length === 0 ? (
        <EmptyState icon={<Icon name="mods" />}>{tx("empty")}</EmptyState>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {packages.map((p) => (
            <li key={p.id} className="flex flex-col gap-1.5 border-t border-lc-line py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="flex min-w-0 flex-1 flex-col">
                  {/* A long name is cut short, never its version */}
                  <span className="flex min-w-0 items-baseline gap-1.5 font-semibold text-lc-chalk">
                    <Clipped text={p.name} className="truncate" />
                    {p.version ? <span className="max-w-[45%] shrink-0 truncate font-normal text-lc-slate">{p.version}</span> : null}
                  </span>
                  <span className="lc-hint truncate">
                    {[p.manifest?.credit.author, p.id, counts(p), formatSize(p.bytes)].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Badge size="sm" tone="neutral" variant="outline">
                  {tx(p.source === "browser" ? "sourceBrowser" : "sourceFolder")}
                </Badge>
                {p.manifest ? (
                  <Toggle checked={p.enabled} onChange={(on) => toggle(p, on)} aria-label={tx("use", { name: p.name })} />
                ) : null}
                {testable && p.source === "folder" && p.manifest ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Icon name="play" />}
                    aria-label={tx("testNamed", { name: p.name })}
                    loading={jobRunning && launcherJob?.type === "test" && launcherJob.package === p.id}
                    disabled={jobRunning}
                    onClick={() => testPackage(p)}
                  >
                    {tx("test")}
                  </Button>
                ) : null}
                {p.source === "browser" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Icon name="delete" />}
                    aria-label={tx("removeNamed", { name: p.name })}
                    disabled={held}
                    onClick={() => setRemoving(p)}
                  >
                    {tx("remove")}
                  </Button>
                ) : null}
              </div>
              {p.errors?.length ? (
                <div className="flex flex-col gap-1">
                  <span className="lc-hint font-medium text-lc-caution">{tx("broken")}</span>
                  <ErrorList errors={p.errors} more={(count) => tx("moreProblems", { count })} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {launcher === "session" ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p className="lc-hint m-0 max-w-[70ch]">{tx("launcherFolderNote")}</p>
          <Button size="sm" variant="secondary" icon={<Icon name="browse" />} onClick={() => void openFolder()}>
            {tx("openFolder")}
          </Button>
        </div>
      ) : packages.some((p) => p.source === "folder") ? (
        <>
          <p className="lc-hint m-0">{tx("folderNote")}</p>
          {/* A clone's dev server has no launcher to run the tools: the command that tests a package there */}
          <p className="lc-hint m-0">
            {tx.rich("testCommand", { command: "npm run mod -- test public/mods/<id>", code: (chunks) => <code className="lc-mono text-lc-caption text-lc-chalk">{chunks}</code> })}
          </p>
        </>
      ) : null}

      <ModCatalogue installed={packages} claim={claim} blocked={held} onInstalled={packageAdded} />
      <LauncherImports onConverted={packageAdded} onRestart={restart} refreshSignal={importSignal} test={testReq} onJob={setLauncherJob} />

      <ConfirmDialog
        open={removing !== null}
        title={tx("removeTitle", { name: removing?.name ?? "" })}
        confirmLabel={tx("remove")}
        busy={removeBusy}
        onConfirm={() => removing && void remove(removing)}
        onCancel={() => setRemoving(null)}
      >
        {tx("removeBody")}
      </ConfirmDialog>
    </div>
  );
};
