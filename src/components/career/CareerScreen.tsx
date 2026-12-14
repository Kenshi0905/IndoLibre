"use client";

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl/react";
import {
  chooseSeries,
  driveBlockOf,
  newCareer,
  nextRound,
  startSeason,
  updateRaceSettings,
  updateSeasonSettings,
  withRun,
  withoutRun,
  type CareerRun,
  type RaceSettingsPatch,
  type SeasonSettings,
} from "@/lib/career/career-state";
import type { CareerDisciplineId } from "@/lib/career/ladder";
import { getTrackInfo } from "@/lib/track-registry";
import type { CareerScreenProps } from "./career-screen-types";
import { adjacentTab, Button, cx, IconButton, ScreenTransition, Tabs } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { KeyCap, PadGlyph, PromptBar, type Prompt } from "@/components/ui/prompts";
import { keyLabel } from "@/lib/input/bindings";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { focusables, tabStops, useFocusNav } from "@/components/menu/useFocusNav";
import { isMenuNavSuspended } from "@/components/menu/useMenuNav";
import { useInputMode } from "@/components/menu/input-mode";
import { CareerHub, StarterModal } from "./CareerHub";
import { careerHubTabs, type CareerHubTabId, type DisciplineOutline } from "./career-view";
import { CareerActiveView, type CareerTab } from "./CareerActiveView";
import { SeasonSummaryModal, UnfinishedRoundDialog } from "./CareerModals";
import type { SeasonView } from "./CareerSeasonTab";
import { useLatched } from "./use-latched";
import { CountedText } from "./career-ui";
import { liveDefault, useCursorFollowsLayer } from "./layer-focus";

const CAREER_TABS: readonly CareerTab[] = ["season", "ladder", "history"];

/**
 * Full-screen Career Mode overlay (same shell as SettingsScreen): Careers home, single-career hub (Season / Ladder /
 * History), and priority modals for race/season summaries and unfinished rounds.
 */
export const CareerScreen: React.FC<CareerScreenProps> = ({
  save,
  content,
  playerCode,
  playerName,
  onSave,
  onClose,
  onRaceNext,
  onTestDay,
  summaries,
  onCloseSummary,
  unfinished,
  onResolveUnfinished,
  onRetryRound,
  retryOffer,
  driveRefused,
  onClearDriveRefused,
  onKeepRacing,
  initialView,
}) => {
  useKeyLayout();
  const tx = useTranslations("menu.career");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const { mode, family } = useInputMode();
  const pad = mode === "pad";

  // Open on the active career if save.activeId resolves, otherwise Careers home
  const initialRunId = useMemo(() => {
    if (initialView?.runId !== undefined) return initialView.runId && save.runs.some((r) => r.id === initialView.runId) ? initialView.runId : null;
    if (unfinished && save.runs.some((r) => r.id === unfinished.runId)) return unfinished.runId;
    if (summaries[0] && save.runs.some((r) => r.id === summaries[0].runId)) return summaries[0].runId;
    if (save.activeId && save.runs.some((r) => r.id === save.activeId)) return save.activeId;
    return null;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [selectedId, setSelectedId] = useState<string | null>(initialRunId);
  const [tab, setTab] = useState<CareerTab>(initialView?.tab ?? "season");
  const [seasonView, setSeasonView] = useState<SeasonView>(initialView?.season ?? "next");
  const [hubTab, setHubTab] = useState<CareerHubTabId>(initialView?.hub ?? "careers");
  const hubTabs = useMemo(() => careerHubTabs({ pastCount: save.runs.filter((r) => r.status !== "active").length }), [save.runs]);
  const [revealRunId, setRevealRunId] = useState<string | null>(null);
  // The discipline whose starting series is being chosen (StarterModal, over the screen)
  const [picking, setPicking] = useState<DisciplineOutline | null>(null);
  /** Open for a pick now: the modal's tiles, drawn as they were while it leaves, start one career per opening */
  const pickOpen = useRef(false);
  pickOpen.current = picking !== null;

  const activeRun = useMemo(
    () => (selectedId ? save.runs.find((r) => r.id === selectedId) ?? null : null),
    [save.runs, selectedId],
  );
  const heading = activeRun ? tx(`discipline.${activeRun.discipline}`) : tx("title");

  // Keep selectedId valid if the active career was removed externally
  useEffect(() => {
    if (selectedId && !activeRun) setSelectedId(null);
  }, [selectedId, activeRun]);

  // If a summary or unfinished round arrives for a specific career, bring that career into view behind it
  // Once per arrival: a later save (another career opened, a setting changed) must not pull the view back to it
  const priorityRunId = unfinished?.runId ?? summaries[0]?.runId ?? null;
  const priorityShown = useRef<string | null>(null);
  useEffect(() => {
    if (!priorityRunId) {
      priorityShown.current = null;
      return;
    }
    if (priorityShown.current === priorityRunId || !save.runs.some((r) => r.id === priorityRunId)) return;
    priorityShown.current = priorityRunId;
    setSelectedId(priorityRunId);
    setTab("season");
    setSeasonView("next");
  }, [priorityRunId, save.runs]);

  const topSummary = summaries[0] ?? null;
  // One close per summary: a button and a pad press in the same frame must not also close the one behind it
  const closedSummary = useRef<unknown>(null);
  const closeTopSummary = useCallback(() => {
    if (!topSummary || closedSummary.current === topSummary) return;
    closedSummary.current = topSummary;
    onCloseSummary();
  }, [topSummary, onCloseSummary]);
  // The race just run is the Next race card's race-done state (not a dialog); a season's end is a dialog over the screen
  const raceDone = topSummary?.kind === "race" && activeRun && topSummary.runId === activeRun.id ? topSummary : null;
  const seasonEnd = topSummary?.kind === "season" ? topSummary : null;
  // Drawn as it was while it leaves
  const shownSeasonEnd = useLatched(seasonEnd);
  const hasOverlayModal = Boolean(unfinished || seasonEnd);

  // Set <html data-career-open> while mounted and restore prior focus on unmount
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const root = document.documentElement;
    root.setAttribute("data-career-open", "");
    requestAnimationFrame(() => {
      liveDefault(rootRef.current, "career-main")?.focus({ preventScroll: true });
    });
    return () => {
      root.removeAttribute("data-career-open");
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const handleBack = useCallback(() => {
    if (activeRun) {
      setSelectedId(null);
      // The hub comes in while the career leaves: its default, never the leaving copy
      requestAnimationFrame(() => {
        liveDefault(rootRef.current, "career-main")?.focus({ preventScroll: true });
      });
      return;
    }
    onClose();
  }, [activeRun, onClose]);

  const switchTab = useCallback(
    (dir: 1 | -1) => {
      if (!activeRun) {
        flushSync(() => setHubTab((cur) => adjacentTab(hubTabs, cur, dir)));
        return;
      }
      flushSync(() => setTab((cur) => adjacentTab(CAREER_TABS.map((id) => ({ id })), cur, dir)));
    },
    [activeRun, hubTabs],
  );

  const canRaceNow = Boolean(
    activeRun &&
      !raceDone &&
      tab === "season" &&
      activeRun.season &&
      activeRun.season.started &&
      nextRound(activeRun.season) !== null &&
      // A season whose car this build lacks is never raced (the race week says so; useCareerDrive.ts refuses it too)
      !driveBlockOf(activeRun, content),
  );

  // The game's refusal shows for the run it was about, until the player moves to another career or tab (not on
  // opening: a refusal at the circuit's load brings this screen back to say it)
  const refused = driveRefused && activeRun && driveRefused.runId === activeRun.id ? driveRefused : null;
  const refusedAt = useRef(`${activeRun?.id}:${tab}`);
  useEffect(() => {
    const at = `${activeRun?.id}:${tab}`;
    if (at === refusedAt.current) return;
    refusedAt.current = at;
    onClearDriveRefused?.();
  }, [activeRun?.id, tab, onClearDriveRefused]);

  // A swap the cursor was inside of (a tab, a view, the hub and a career) puts it on the new one's default
  useCursorFollowsLayer(rootRef, `${activeRun?.id ?? "hub"}:${activeRun ? tab : hubTab}:${seasonView}:${raceDone ? "done" : ""}`, "career-main");

  useFocusNav(rootRef, {
    enabled: !hasOverlayModal,
    onBack: handleBack,
    onPrevTab: () => switchTab(-1),
    onNextTab: () => switchTab(1),
    onStart: raceDone && tab === "season" ? closeTopSummary : canRaceNow && activeRun ? () => onRaceNext(activeRun.id) : undefined,
    keyboardBack: false,
    autoFocus: false,
  });

  // Esc and Tab trap, mirroring SettingsScreen (respecting any portalled modal/dialog above us)
  const backRef = useRef(handleBack);
  backRef.current = handleBack;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isMenuNavSuspended()) return;
      const holder = document.activeElement;
      if (e.key === "Tab") {
        if (e.defaultPrevented || (holder && holder !== document.body && !rootRef.current?.contains(holder))) return;
        const items = tabStops(rootRef.current ?? document.body);
        if (!items.length) return;
        e.preventDefault();
        let i = items.indexOf(holder as HTMLElement);
        if (i === -1 && holder && rootRef.current?.contains(holder)) {
          const after = items.findIndex((el) => holder.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
          i = after === -1 ? items.length : after;
          if (!e.shiftKey) i -= 1;
        }
        const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === -1 || i >= items.length - 1 ? 0 : i + 1;
        items[next].focus();
        return;
      }
      if (e.key !== "Escape") return;
      // Leave Escape to any portalled dialog/modal/listbox mounted above this screen
      const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
      if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== rootRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      backRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  // State mutations strictly via career-state.ts functions -> onSave
  const handleOpenRun = useCallback(
    (run: CareerRun) => {
      setSelectedId(run.id);
      setTab("season");
      setSeasonView("next");
      onSave(withRun(save, run));
    },
    [onSave, save],
  );

  const handleStartCareer = useCallback(
    (discipline: CareerDisciplineId, seriesId: string) => {
      const created = newCareer(discipline, seriesId, content);
      if (!created) return;
      setSelectedId(created.id);
      setTab("season");
      setSeasonView("next");
      onSave(withRun(save, created));
    },
    [content, onSave, save],
  );

  const handleDeleteRun = useCallback(
    (id: string) => {
      if (selectedId === id) setSelectedId(null);
      onSave(withoutRun(save, id));
    },
    [onSave, save, selectedId],
  );

  const handleUpdateSeasonSettings = useCallback(
    (patch: Partial<SeasonSettings>) => {
      if (!activeRun) return;
      onSave(withRun(save, updateSeasonSettings(activeRun, patch, content)));
    },
    [activeRun, content, onSave, save],
  );

  const handleUpdateRaceSettings = useCallback(
    (patch: RaceSettingsPatch) => {
      if (!activeRun) return;
      onSave(withRun(save, updateRaceSettings(activeRun, patch)));
    },
    [activeRun, onSave, save],
  );

  const handleStartSeason = useCallback(() => {
    if (!activeRun) return;
    onSave(withRun(save, startSeason(activeRun, (id) => getTrackInfo(id).lengthM)));
    setRevealRunId(activeRun.id);
  }, [activeRun, onSave, save]);

  const handleChooseSeries = useCallback(
    (seriesId: string) => {
      if (!activeRun) return;
      onSave(withRun(save, chooseSeries(activeRun, seriesId, content)));
    },
    [activeRun, content, onSave, save],
  );

  const prompts: Prompt[] = [
    { action: "move", label: tx("prompts.move") },
    { action: "select", label: tx("prompts.select") },
    { action: "tabs" as const, label: tx("prompts.tabs") },
    ...(canRaceNow && pad ? [{ action: "start" as const, label: tx("prompts.race") }] : []),
    ...(raceDone && tab === "season" && pad ? [{ action: "start" as const, label: tx("advance") }] : []),
    { action: "back", label: tx("prompts.back") },
  ];

  const unfinishedRun = unfinished ? save.runs.find((r) => r.id === unfinished.runId) : undefined;
  const unfinishedMulligansLeft = unfinishedRun?.season
    ? Math.max(0, unfinishedRun.season.settings.mulligans - unfinishedRun.season.mulligansUsed)
    : 0;

  const summaryRun = topSummary ? save.runs.find((r) => r.id === topSummary.runId) : undefined;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={tx("dialogLabel")}
      className="lc-menu-screen lc-ui-zoom pointer-events-auto fixed inset-0 z-(--z-lc-menu) flex flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges] bg-lc-void/90 pt-[max(1.5rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] backdrop-blur-md sm:pr-[max(2.5rem,env(safe-area-inset-right))] sm:pl-[max(2.5rem,env(safe-area-inset-left))] short:pt-[max(0.5rem,env(safe-area-inset-top))] short:pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <div className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-5 short:gap-2">
        {/* One row once the screen is at its widest (1536 px up) in every language: a long discipline name takes a smaller size or a second line. Narrower, the row wraps */}
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-lc-line pb-4 2xl:flex-nowrap short:flex-nowrap short:gap-2 short:pb-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 short:flex-nowrap short:gap-2">
            {activeRun ? (
              <>
                <span className="inline-flex max-sm:hidden short:hidden">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Icon name="back" />}
                    onClick={() => setSelectedId(null)}
                  >
                    {tx("backToCareers")}
                  </Button>
                </span>
                <span className="hidden max-sm:inline-flex short:inline-flex">
                  <IconButton
                    size="sm"
                    variant="ghost"
                    icon={<Icon name="back" />}
                    aria-label={tx("backToCareers")}
                    onClick={() => setSelectedId(null)}
                  />
                </span>
              </>
            ) : null}
            <h1
              className={cx(
                // ui-allow: text-arbitrary a display heading stepped down for a short screen or a long name
                "lc-h1 m-0 min-w-0 break-words max-sm:text-[30px] short:truncate short:text-[20px] short:leading-none",
                // ui-allow: text-arbitrary a display heading stepped down for a short screen or a long name
                heading.length > 16 ? "text-[34px] 2xl:line-clamp-2" : "truncate",
              )}
            >
              {heading}
            </h1>
            {activeRun ? (
              <Badge tone="info" size="md" className="short:h-5 short:px-2">
                <CountedText text={(score) => tx("careerScoreShort", { score })} value={activeRun.score} />
              </Badge>
            ) : null}
          </div>

          {/* A long language: the tab strip scrolls, Close stays in sight */}
          <div className="flex max-w-full min-w-0 items-center gap-3 short:gap-1.5">
            {!activeRun ? (
              <Tabs
                aria-label={tx("hubTabsLabel")}
                navZone="career-tabs"
                panelId={panelId}
                size="sm"
                tabs={hubTabs.map((t) => ({ id: t.id, label: tx(t.label) }))}
                value={hubTab}
                onChange={setHubTab}
                prevPrompt={
                  <span className="inline-flex short:hidden">
                    {pad ? <PadGlyph button="lb" family={family} /> : <KeyCap>{keyLabel("KeyQ")}</KeyCap>}
                  </span>
                }
                nextPrompt={
                  <span className="inline-flex short:hidden">
                    {pad ? <PadGlyph button="rb" family={family} /> : <KeyCap>{keyLabel("KeyE")}</KeyCap>}
                  </span>
                }
              />
            ) : null}
            {activeRun ? (
              <Tabs
                aria-label={tx("tabsLabel")}
                navZone="career-tabs"
                panelId={panelId}
                size="sm"
                tabs={[
                  { id: "season", label: tx("tabSeason") },
                  { id: "ladder", label: tx("tabLadder") },
                  { id: "history", label: tx("tabHistory") },
                ]}
                value={tab}
                onChange={setTab}
                prevPrompt={
                  <span className="inline-flex short:hidden">
                    {pad ? <PadGlyph button="lb" family={family} /> : <KeyCap>{keyLabel("KeyQ")}</KeyCap>}
                  </span>
                }
                nextPrompt={
                  <span className="inline-flex short:hidden">
                    {pad ? <PadGlyph button="rb" family={family} /> : <KeyCap>{keyLabel("KeyE")}</KeyCap>}
                  </span>
                }
              />
            ) : null}

            <span className="inline-flex shrink-0 max-sm:hidden short:hidden">
              <Button
                size="sm"
                variant="ghost"
                icon={<Icon name="close" />}
                prompt={pad ? <PadGlyph button="b" family={family} /> : <KeyCap>Esc</KeyCap>}
                onClick={onClose}
              >
                {tx("close")}
              </Button>
            </span>
            <span className="hidden shrink-0 max-sm:inline-flex short:inline-flex">
              <IconButton
                size="sm"
                variant="ghost"
                icon={<Icon name="close" />}
                aria-label={tx("close")}
                onClick={onClose}
              />
            </span>
          </div>
        </header>

        <main id={panelId} data-nav-zone="career-main" className="flex min-w-0 flex-1 flex-col">
          {/* Into a career it comes in from the end side, back to all careers from the start side */}
          <ScreenTransition
            id={activeRun ? `run:${activeRun.id}` : "hub"}
            direction={activeRun ? "forward" : "back"}
            className="flex min-w-0 flex-1 flex-col"
            layerClassName="flex min-w-0 flex-1 flex-col"
          >
            {activeRun ? (
              <CareerActiveView
                run={activeRun}
                tab={tab}
                view={seasonView}
                onView={setSeasonView}
                raceDone={raceDone}
                onAdvance={closeTopSummary}
                onRetryRound={onRetryRound ? () => onRetryRound(activeRun.id) : undefined}
                retryOffer={retryOffer}
                driveRefused={refused}
                onKeepRacing={onKeepRacing}
                content={content}
                playerName={playerName}
                playerCode={playerCode}
                objectivesReveal={revealRunId === activeRun.id}
                onDismissObjectivesReveal={() => setRevealRunId(null)}
                onUpdateSeasonSettings={handleUpdateSeasonSettings}
                onUpdateRaceSettings={handleUpdateRaceSettings}
                onStartSeason={handleStartSeason}
                onChooseSeries={handleChooseSeries}
                onRaceNext={() => onRaceNext(activeRun.id)}
                onTestDay={() => onTestDay(activeRun.id)}
                onGoToTab={setTab}
                onBackToHome={() => setSelectedId(null)}
              />
            ) : (
              <CareerHub
                tab={hubTab}
                runs={save.runs}
                content={content}
                playerName={playerName}
                playerCode={playerCode}
                onOpenRun={handleOpenRun}
                onPickDiscipline={setPicking}
                onDeleteRun={handleDeleteRun}
                onKeepRacing={onKeepRacing}
              />
            )}
          </ScreenTransition>
        </main>

        <PromptBar prompts={prompts} className="phone:hidden" />
      </div>

      {/* Over-everything modals: unfinished round first, else first queued summary. Mounted for good and opened with
          `open`, so each leaves with its motion */}
      <UnfinishedRoundDialog open={Boolean(unfinished)} mulligansLeft={unfinishedMulligansLeft} onResolve={onResolveUnfinished} />
      {shownSeasonEnd ? (
        <SeasonSummaryModal
          open={!unfinished && seasonEnd !== null}
          summary={shownSeasonEnd}
          run={summaryRun}
          content={content}
          playerName={playerName}
          playerCode={playerCode}
          onContinue={closeTopSummary}
          onKeepRacing={onKeepRacing}
        />
      ) : null}
      {/* Above the content, which changes to the new career as this closes */}
      <StarterModal
        outline={picking}
        content={content}
        onClose={() => setPicking(null)}
        onStart={(discipline, seriesId) => {
          // The Overlay is inert as it leaves; this holds even for two presses before it redraws
          if (!pickOpen.current) return;
          pickOpen.current = false;
          setPicking(null);
          handleStartCareer(discipline, seriesId);
        }}
      />
    </div>
  );
};
