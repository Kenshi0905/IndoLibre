"use client";

import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl/react";
import {
  adjacentTab,
  AdvancedPresenceProvider,
  Button,
  NavList,
  NotificationSlot,
  notifications,
  notify,
  ScreenTransition,
  Segmented,
  SettingsDetailProvider,
  Tabs,
} from "@/components/ui";
import { Icon, type IconName } from "@/components/ui/icons";
import { KeyCap, PadGlyph, PromptBar, type Prompt } from "@/components/ui/prompts";
import { keyLabel } from "@/lib/input/bindings";
import { useBackGesture } from "@/lib/back-gesture";
import { useTouchShortScreen } from "@/lib/touch-ui";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { focusables, scrollPast, tabStops, useFocusNav, useMoveHandler } from "@/components/menu/useFocusNav";
import { isMenuNavSuspended } from "@/components/menu/useMenuNav";
import { useInputMode } from "@/components/menu/input-mode";
import { t } from "@/i18n/runtime";
import { SettingsEnvProvider, type SettingsEnv } from "./env";
import { AdvancedOnly } from "./fields";
import { AssistsTab, SteeringHelpTab } from "./panes/DrivingPane";
import { ControllerTab, DeviceTab, KeyboardTab, TouchTab, WheelTab } from "./panes/ControlsPane";
import { CameraTab, GraphicsTab, HudTab, InterfaceTab, ScreensTab } from "./panes/DisplayPane";
import { AudioPane } from "./panes/AudioPane";
import { DataTab, DriverTab } from "./panes/ProfilePane";
import { AccountPanel } from "@/components/account/AccountPanel";
import { accountActions, useAccountState } from "@/lib/account/account-store";
import { ForceFeedbackSetup } from "@/components/menu/steps/WheelStep";

export type SettingsCategory = "driving" | "controls" | "ffb" | "display" | "audio" | "profile";

interface TabDef {
  id: string;
  label: string;
  /** Every row on it is advanced: Simple shows one line and the switch instead */
  advancedOnly?: string;
  /** Shown only while accounts are on (src/lib/account): with them off, nothing about accounts appears */
  accounts?: boolean;
  render: () => React.ReactNode;
}

interface CategoryDef {
  id: SettingsCategory;
  label: string;
  icon: IconName;
  tabs: readonly TabDef[];
}

/**
 * The six categories of settings-tree.md (Tree A), each with its tabs; a category of one page has one tab, not shown.
 * Names are getters, read in the current language each time the screen draws.
 */
const CATEGORIES: readonly CategoryDef[] = [
  {
    id: "driving",
    get label() { return t("settings.screen.categories.driving"); },
    icon: "assists",
    tabs: [
      { id: "assists", get label() { return t("settings.screen.tabs.driving.assists"); }, render: () => <AssistsTab /> },
      {
        id: "steering",
        get label() { return t("settings.screen.tabs.driving.steering"); },
        get advancedOnly() { return t("settings.screen.steeringInAdvanced"); },
        render: () => <SteeringHelpTab />,
      },
    ],
  },
  {
    id: "controls",
    get label() { return t("settings.screen.categories.controls"); },
    icon: "controls",
    tabs: [
      { id: "device", get label() { return t("settings.screen.tabs.controls.device"); }, render: () => <DeviceTab /> },
      { id: "keyboard", get label() { return t("settings.screen.tabs.controls.keyboard"); }, render: () => <KeyboardTab /> },
      { id: "controller", get label() { return t("settings.screen.tabs.controls.controller"); }, render: () => <ControllerTab /> },
      { id: "wheel", get label() { return t("settings.screen.tabs.controls.wheel"); }, render: () => <WheelTab /> },
      { id: "touch", get label() { return t("settings.screen.tabs.controls.touch"); }, render: () => <TouchTab /> },
    ],
  },
  {
    id: "ffb",
    get label() { return t("settings.screen.categories.ffb"); },
    icon: "forceFeedback",
    tabs: [{ id: "main", get label() { return t("settings.screen.tabs.ffb.main"); }, render: () => <ForceFeedbackSetup first /> }],
  },
  {
    id: "display",
    get label() { return t("settings.screen.categories.display"); },
    icon: "display",
    tabs: [
      { id: "graphics", get label() { return t("settings.screen.tabs.display.graphics"); }, render: () => <GraphicsTab /> },
      { id: "hud", get label() { return t("settings.screen.tabs.display.hud"); }, render: () => <HudTab /> },
      { id: "camera", get label() { return t("settings.screen.tabs.display.camera"); }, render: () => <CameraTab /> },
      { id: "screens", get label() { return t("settings.screen.tabs.display.screens"); }, render: () => <ScreensTab /> },
      { id: "interface", get label() { return t("settings.screen.tabs.display.interface"); }, render: () => <InterfaceTab /> },
    ],
  },
  {
    id: "audio",
    get label() { return t("settings.screen.categories.audio"); },
    icon: "audio",
    tabs: [{ id: "main", get label() { return t("settings.screen.tabs.audio.main"); }, render: () => <AudioPane /> }],
  },
  {
    id: "profile",
    get label() { return t("settings.screen.categories.profile"); },
    icon: "profile",
    tabs: [
      { id: "driver", get label() { return t("settings.screen.tabs.profile.driver"); }, render: () => <DriverTab /> },
      { id: "account", get label() { return t("settings.screen.tabs.profile.account"); }, accounts: true, render: () => <AccountPanel where="settings" /> },
      { id: "data", get label() { return t("settings.screen.tabs.profile.data"); }, render: () => <DataTab /> },
    ],
  },
];

const PANE = "settings-pane";
/** The notice that the Simple / Advanced switch changed nothing on this page: one at a time, replaced in place */
const DETAIL_NOTICE = "settings-detail";
/** How long that notice stays (the time it ran under the old toasts) */
const DETAIL_NOTICE_MS = 2600;
const TABS = "settings-tabs";
const NAV = "settings-nav";

const isTextEntry = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && !["range", "checkbox", "radio", "button", "submit", "color"].includes(el.type));

export interface SettingsScreenProps {
  env: SettingsEnv;
  /** The category (and tab) it opens on */
  initialCategory?: SettingsCategory;
  initialTab?: string;
  onClose: () => void;
}

/**
 * The one Settings screen, the same from the title menu and from pause: categories on the left, the category's tabs
 * and rows on the right, a Simple / Advanced switch in the header. B / Esc steps back one level (row, tabs, category
 * list, close); it takes Esc before anything else hears it, since in a session Esc is also the pause key.
 */
export function SettingsScreen({ env, initialCategory = "driving", initialTab, onClose }: SettingsScreenProps) {
  // The Q / E and Y caps name physical keys as printed on this keyboard
  useKeyLayout();
  const touchShort = useTouchShortScreen();
  // A touch screen's system Back closes Settings instead of leaving the game
  useBackGesture(true, onClose);
  // Also what draws the screen again in a new language (the category and tab names are read from the messages)
  const tx = useTranslations("settings.screen");
  const rootRef = useRef<HTMLDivElement | null>(null);
  // Closing Settings is a save point: what changed here goes to the account's cloud save shortly after. Its own
  // notices go with it, or the store would keep one for the next time Settings opens
  useEffect(
    () => () => {
      accountActions.pushSoon();
      notifications.dismissAll("settings");
    },
    [],
  );
  const paneId = useId();
  const [category, setCategory] = useState<SettingsCategory>(initialCategory);
  const [tabFor, setTabFor] = useState<Partial<Record<SettingsCategory, string>>>(() =>
    initialTab ? { [initialCategory]: initialTab } : {},
  );
  const accountsOn = useAccountState().phase !== "off";
  const found = CATEGORIES.find((c) => c.id === category) ?? CATEGORIES[0];
  const cat = { ...found, tabs: found.tabs.filter((t) => !t.accounts || accountsOn) };
  const tab = cat.tabs.find((t) => t.id === tabFor[category]) ?? cat.tabs[0];
  const hasTabs = cat.tabs.length > 1;
  const detail = env.settings.ui.detail;
  const { mode, family } = useInputMode();
  const pad = mode === "pad";

  // The page shown: its key is what the pane's transition follows
  const pageKey = `${category}/${tab.id}`;
  // How the page last changed: a new category rises in with its cards one after another, a tab slides from its side
  const [changedBy, setChangedBy] = useState<"category" | "tab">("tab");
  const chooseCategory = (id: SettingsCategory) => {
    setChangedBy("category");
    setCategory(id);
  };
  const chooseTab = (id: string) => {
    setChangedBy("tab");
    setTabFor((m) => ({ ...m, [category]: id }));
  };

  // How many settings (or cards of them) on each page only Advanced shows: reported by the rows themselves, in either
  // mode, so the switch can always show what it did. Counted per page: while a page leaves (ScreenTransition keeps it
  // for a moment) its rows still count for it, not for the page coming in
  const [advancedOn, setAdvancedOn] = useState<Record<string, number>>({});
  const reporters = useRef(new Map<string, () => () => void>());
  const reporterFor = (key: string) => {
    let report = reporters.current.get(key);
    if (!report) {
      report = () => {
        setAdvancedOn((m) => ({ ...m, [key]: (m[key] ?? 0) + 1 }));
        return () => setAdvancedOn((m) => ({ ...m, [key]: (m[key] ?? 1) - 1 }));
      };
      reporters.current.set(key, report);
    }
    return report;
  };
  const advancedHere = advancedOn[pageKey] ?? 0;
  const hasAdvanced = advancedHere > 0 || Boolean(tab.advancedOnly);
  const hasAdvancedRef = useRef(hasAdvanced);
  useEffect(() => {
    hasAdvancedRef.current = hasAdvanced;
  }, [hasAdvanced]);

  const setDetail = useCallback(
    (next: "simple" | "advanced") => {
      if (env.settings.ui.detail === next) return;
      env.update((s) => (s.ui.detail === next ? s : { ...s, ui: { ...s.ui, detail: next } }));
      // Nothing on this page changes with the switch: say so, or it looks broken (in Settings' own slot, one at a time)
      if (hasAdvancedRef.current) notifications.dismiss(DETAIL_NOTICE);
      else notify({ id: DETAIL_NOTICE, slot: "settings", title: tx("noAdvancedHere"), duration: DETAIL_NOTICE_MS });
      requestAnimationFrame(() => {
        // A row that Simple hides took the cursor with it: back onto the pane's first row
        if (!rootRef.current?.contains(document.activeElement)) enterPaneRef.current();
        // The rows Advanced adds may be below the fold: bring the first one into view
        if (next !== "advanced") return;
        const row = rootRef.current?.querySelector<HTMLElement>(`[data-nav-zone="${PANE}"] [data-advanced]`);
        const view = rootRef.current?.getBoundingClientRect();
        const box = row?.getBoundingClientRect();
        if (!row || !view || !box || (box.top >= view.top && box.bottom <= view.bottom)) return;
        const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        row.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
      });
    },
    [env, tx],
  );
  const toggleDetail = () => setDetail(detail === "simple" ? "advanced" : "simple");

  const zone = (name: string) => rootRef.current?.querySelector<HTMLElement>(`[data-nav-zone="${name}"]`) ?? null;
  const inZone = (name: string) => {
    const z = zone(name);
    return Boolean(z && document.activeElement && z.contains(document.activeElement));
  };
  const focusEl = (el: HTMLElement | null | undefined) => {
    if (!el) return false;
    (el.focus as (o?: object) => void)({ preventScroll: true, focusVisible: true });
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  };
  const focusNav = () => focusEl(zone(NAV)?.querySelector<HTMLElement>('[aria-selected="true"]'));
  const focusTabs = () => focusEl(zone(TABS)?.querySelector<HTMLElement>('[aria-selected="true"]'));
  /** Into the pane on its first row (never a card's Reset); a choice row on the option it is set to */
  const enterPane = (): boolean => {
    const pane = zone(PANE);
    if (!pane) return false;
    const items = focusables(pane).filter((el) => !el.closest("[data-card-reset]"));
    const first = items.find((el) => el.hasAttribute("data-nav-default")) ?? items[0];
    const checked = first?.closest('[role="radiogroup"]')?.querySelector<HTMLElement>('[aria-checked="true"]');
    return focusEl(checked ?? first);
  };

  const enterPaneRef = useRef(enterPane);
  enterPaneRef.current = enterPane;

  /**
   * Up / down inside the pane stay inside it (row by row, never across to the category list beside it); up from the
   * top row goes to the tab strip
   */
  const moveInPane = (dir: "up" | "down"): boolean => {
    const pane = zone(PANE);
    const from = document.activeElement as HTMLElement | null;
    if (!pane || !from) return false;
    // A control alone in its row is seen as the row; a row of several (tiles, a key's slots) keeps each one's own box
    const boxOf = (el: HTMLElement) => {
      const row = el.closest("[data-setting-row]");
      return (row && focusables(row).length === 1 ? row : el).getBoundingClientRect();
    };
    const a = boxOf(from);
    const ax = a.left + a.width / 2;
    let best: HTMLElement | null = null;
    let bestScore = Infinity;
    for (const el of focusables(pane)) {
      if (el === from || el.closest("[data-card-reset]")) continue;
      const b = boxOf(el);
      const ahead = dir === "down" ? b.top - (a.bottom - 4) : a.top + 4 - b.bottom;
      if (ahead < 0) continue;
      const side = Math.max(0, b.left - a.right, a.left - b.right) || Math.abs(b.left + b.width / 2 - ax) * 0.05;
      const score = ahead + side * 2.5;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    if (best) {
      // A choice row is entered on the option it is set to
      const group = best.closest('[role="radiogroup"]');
      const checked = group && !group.contains(from) ? group.querySelector<HTMLElement>('[aria-checked="true"]') : null;
      return focusEl(checked ?? best);
    }
    if (dir === "up" && hasTabs) return focusTabs();
    // Nothing further that way in the pane: it scrolls on instead, so a card below the last control (Fixed keys) still
    // comes into view, and the cursor stays in the pane
    scrollPast(from, dir);
    return true;
  };

  // Right from the category list enters the pane at its first row; up / down in the pane stay in it
  useMoveHandler((dir) => {
    if (dir === "right" && inZone(NAV)) return enterPane();
    if ((dir === "up" || dir === "down") && inZone(PANE)) return moveInPane(dir);
    return false;
  });

  /** One level per press: row, tab strip, category list, close */
  const back = () => {
    if (inZone(PANE)) return void (hasTabs ? focusTabs() : focusNav());
    if (inZone(TABS)) return void focusNav();
    if (inZone(NAV)) return onClose();
    // The header (the switch, Close) or nowhere: to the categories first, if the cursor is not already there
    if (rootRef.current?.contains(document.activeElement) && focusNav()) return;
    onClose();
  };

  const switchTab = (dir: 1 | -1) => {
    if (!hasTabs) return;
    const wasInPane = inZone(PANE) || !rootRef.current?.contains(document.activeElement);
    flushSync(() => chooseTab(adjacentTab(cat.tabs, tab.id, dir)));
    // From a row, the new tab starts on its first row; from the strip, the strip follows the choice itself
    if (wasInPane) enterPane();
  };

  useFocusNav(rootRef, {
    onBack: back,
    onPrevTab: () => switchTab(-1),
    onNextTab: () => switchTab(1),
    onAlt: toggleDetail,
    keyboardBack: false,
    autoFocus: false,
    // Delete / pad X reset the focused row here, and only here (the prompt bar shows it when the row can)
    rowReset: true,
  });

  // Esc, before anything else hears it: a dialog, a list or a key capture of this screen takes it first (they listen
  // on window, which comes before document); the pause key behind this screen never sees it
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" && !isMenuNavSuspended()) {
        // An open list took it already (it closes and keeps the focus on its control), or something modal over
        // Settings holds the focus (a confirm dialog, a list): theirs, not ours
        const holder = document.activeElement;
        if (e.defaultPrevented || (holder && holder !== document.body && !rootRef.current?.contains(holder))) return;
        // Tab stays inside Settings: past its ends it would reach the menu behind, where Enter starts a drive. Only
        // what Tab itself stops on (a roving option or tab at -1 is not), and every press is ours, so no end leaks
        const items = tabStops(rootRef.current ?? document.body);
        if (!items.length) return;
        e.preventDefault();
        const active = holder;
        let i = items.indexOf(active as HTMLElement);
        // Focus on a part Tab skips (a roving option): count from where it sits
        if (i === -1 && active && rootRef.current?.contains(active)) {
          const after = items.findIndex((el) => active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
          i = after === -1 ? items.length : after;
          if (!e.shiftKey) i -= 1;
        }
        const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === -1 || i >= items.length - 1 ? 0 : i + 1;
        items[next].focus();
        return;
      }
      if (e.key !== "Escape" || isMenuNavSuspended()) return;
      e.preventDefault();
      e.stopPropagation();
      const target = e.target as Element | null;
      if (isTextEntry(target)) {
        // Out of the field, onto the next control in the pane
        const list = focusables(rootRef.current ?? document.body);
        const next = list.slice(list.indexOf(target as HTMLElement) + 1).find((x) => !isTextEntry(x));
        (target as HTMLElement).blur();
        focusEl(next);
        return;
      }
      backRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  // Opens on the category list; closing hands the focus back to where the player was. While open, <html> carries
  // data-settings-open: the title menu under it is not drawn, as its bright parts glowed through the scrim. Set before
  // the first paint, and cleared before the focus goes back, so the menu is drawn again when its entry takes it
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const root = document.documentElement;
    root.setAttribute("data-settings-open", "");
    requestAnimationFrame(() => focusNav());
    return () => {
      root.removeAttribute("data-settings-open");
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
    // Mount only
  }, []);

  // Whether the focused row can be reset (Delete / X): the prompt bar says so
  const [rowResettable, setRowResettable] = useState(false);
  useEffect(() => {
    const check = () =>
      setRowResettable(Boolean(document.activeElement?.closest("[data-setting-row]")?.querySelector("[data-row-reset]")));
    check();
    document.addEventListener("focusin", check);
    return () => document.removeEventListener("focusin", check);
  }, [env.settings]);

  const prompts: Prompt[] = [
    { action: "move", label: tx("prompts.move") },
    { action: "adjust", label: tx("prompts.change") },
    ...(hasTabs ? [{ action: "tabs" as const, label: tx("prompts.tabs") }] : []),
    ...(rowResettable ? [{ action: "select" as const, label: tx("prompts.resetRow"), key: "Delete", pad: "x" as const }] : []),
    { action: "select", label: detail === "simple" ? tx("prompts.showAdvanced") : tx("prompts.showSimple"), key: "Y", pad: "y" },
    { action: "back", label: tx("prompts.back") },
  ];

  const advancedOnly = detail === "simple" && tab.advancedOnly;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={tx("dialogLabel")}
      className="lc-menu-screen lc-ui-zoom pointer-events-auto fixed inset-0 z-(--z-lc-menu) flex flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges] lc-scrim-menu pt-[max(1.5rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] sm:pr-[max(2.5rem,env(safe-area-inset-right))] sm:pl-[max(2.5rem,env(safe-area-inset-left))] short:pt-[max(0.75rem,env(safe-area-inset-top))] pointer-coarse:short:overflow-hidden pointer-coarse:short:pr-[max(1rem,env(safe-area-inset-right))] pointer-coarse:short:pl-[max(1rem,env(safe-area-inset-left))]"
    >
      <SettingsEnvProvider value={env}>
        <SettingsDetailProvider value={detail}>
          <div className="mx-auto flex w-full max-w-[1240px] flex-1 flex-col gap-5 short:gap-3 pointer-coarse:short:min-h-0">
            <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-lc-line pb-4 short:pb-2.5 pointer-coarse:short:pb-2">
              <div className="flex min-w-0 items-baseline gap-2">
                <h2 className="lc-h1 m-0">{tx("title")}</h2>
                {touchShort ? (
                  <span className="truncate text-lc-ui font-semibold text-lc-fog">· {cat.label}</span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-2.5">
                  <span aria-hidden className="inline-flex pointer-coarse:hidden">
                    {pad ? <PadGlyph button="y" family={family} /> : <KeyCap>{keyLabel("KeyY")}</KeyCap>}
                  </span>
                  <Segmented
                    size="sm"
                    aria-label={tx("detailLabel")}
                    options={[
                      { id: "simple", label: tx("simple") },
                      { id: "advanced", label: tx("advanced") },
                    ]}
                    value={detail}
                    onChange={setDetail}
                  />
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Icon name="close" />}
                  prompt={pad ? <PadGlyph button="b" family={family} /> : <KeyCap>Esc</KeyCap>}
                  onClick={onClose}
                >
                  {tx("close")}
                </Button>
              </div>
            </header>

            {/* A phone on its side: the categories as a column of icons beside the pane, and only the pane scrolls, so
                Close and the tabs stay in view (touch-ui.ts) */}
            <div className="grid flex-1 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(220px,260px)_minmax(0,1fr)] short:gap-3 pointer-coarse:short:min-h-0 pointer-coarse:short:grid-cols-[auto_minmax(0,1fr)] pointer-coarse:short:items-stretch">
              <div
                className="lg:sticky lg:top-0 pointer-coarse:short:min-h-0 pointer-coarse:short:overflow-y-auto pointer-coarse:short:overscroll-contain"
                onClickCapture={(e) => {
                  // A or Enter on a category goes into its pane (a click with the mouse just picks the category)
                  if (e.detail === 0 && (e.target as Element).closest('[role="tab"]')) requestAnimationFrame(() => enterPane());
                }}
              >
                <NavList
                  aria-label={tx("categoriesLabel")}
                  navZone={NAV}
                  panelId={paneId}
                  value={category}
                  onChange={chooseCategory}
                  items={CATEGORIES.map((c) => ({ id: c.id, label: c.label, icon: <Icon name={c.icon} size="md" /> }))}
                  iconRail={touchShort}
                />
              </div>

              <div className="flex min-w-0 flex-col gap-3.5 pointer-coarse:short:min-h-0">
                {hasTabs ? (
                  <Tabs
                    aria-label={tx("sectionsLabel", { category: cat.label })}
                    navZone={TABS}
                    panelId={paneId}
                    tabs={cat.tabs.map((t) => ({ id: t.id, label: t.label }))}
                    value={tab.id}
                    onChange={chooseTab}
                    prevPrompt={pad ? <PadGlyph button="lb" family={family} /> : <KeyCap>{keyLabel("KeyQ")}</KeyCap>}
                    nextPrompt={pad ? <PadGlyph button="rb" family={family} /> : <KeyCap>{keyLabel("KeyE")}</KeyCap>}
                  />
                ) : null}
                <section
                  id={paneId}
                  role="tabpanel"
                  aria-label={hasTabs ? tx("paneLabel", { category: cat.label, tab: tab.label }) : cat.label}
                  data-nav-zone={PANE}
                  className="flex min-w-0 flex-col gap-3 pointer-coarse:short:min-h-0 pointer-coarse:short:flex-1 pointer-coarse:short:overflow-y-auto pointer-coarse:short:overscroll-contain pointer-coarse:short:pb-3"
                >
                  {/* The page changes in place: the new one is there at once (the cursor with it), the old fades over it.
                      A tab slides in from its side; a category rises, its cards one after another. The pane's id stays
                      on the section, outside, so it is never in the page twice */}
                  <ScreenTransition
                    id={pageKey}
                    direction={changedBy === "category" ? "rise" : "lateral"}
                    index={cat.tabs.indexOf(tab)}
                    stagger={changedBy === "category"}
                    className="min-w-0"
                    layerClassName="flex min-w-0 flex-col gap-3"
                  >
                    <AdvancedPresenceProvider value={reporterFor(pageKey)}>
                      {advancedOnly ? <AdvancedOnly what={tab.advancedOnly!} onShowAdvanced={() => setDetail("advanced")} /> : tab.render()}
                      {detail === "simple" && !advancedOnly && advancedHere > 0 ? (
                        <AdvancedOnly more what={tx("moreInAdvanced")} onShowAdvanced={() => setDetail("advanced")} />
                      ) : null}
                    </AdvancedPresenceProvider>
                  </ScreenTransition>
                </section>
              </div>
            </div>

            <PromptBar prompts={prompts} className="phone:hidden" />
          </div>
          {/* Settings' own place for messages (notify({ slot: "settings" })): the screen scrolls as a whole and blurs
              what is behind it, so a fixed region would scroll with it; this one sticks to the bottom of the scroll
              box. Its announcer is always mounted, so the first notice is read out */}
          <div className="pointer-events-none sticky bottom-16 z-10 flex h-0 flex-col justify-end phone:bottom-4">
            <NotificationSlot slot="settings" edge="bottom" max={1} />
          </div>
        </SettingsDetailProvider>
      </SettingsEnvProvider>
    </div>
  );
}
