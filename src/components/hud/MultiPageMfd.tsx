"use client";

/**
 * The car's multi-function display, laid out as tabs and worked as the F1 games work theirs (mfd-tabs.ts):
 *
 * - Car: this car's own dials (brake bias, TC, ABS where allowed, its power mode, the engine map; the rest under "Less
 *   often"). Pit: the next stop (a plan, the box call, the tyres, the repair). Info: read-only sheets (Relative,
 *   Standings, Tyres, and Energy on a car with a battery or with fuel use on).
 * - The MFD button (pad B, key I) opens the MFD and walks the tabs; held, it closes the MFD (key O and L3 too).
 * - Up / down pick a row, left / right change it, on every tab; on Info left / right switch the sheet and up / down
 *   scroll the standings. A press on a closed MFD only opens it.
 * - Every tab ends on one line that says what matters on it, and the prompts under it show the player's own buttons in
 *   their controller's glyphs (or the keys).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Trend } from "@/components/ui/icons";
import type { CarTelemetry, LiveTunerPatch, LiveTunerState, PitStrategyState, TireCompound } from "@/types/f1";
import type { LapDeltaTracker } from "@/lib/sim/lap-delta";
import { dialForCharacter, HUD_TOGGLE_EVENT, type MfdDialKey } from "@/lib/input/bindings";
import {
  carDials,
  dialStep,
  fitNav,
  fitPitPlans,
  mfdPress,
  mfdTabs,
  PIT_ROWS,
  pitStep,
  restingNav,
  standingsWindow,
  type MfdContext,
  type MfdNav,
  type MfdPress,
  type MfdSheet,
  type MfdTab,
  type PitPlan,
  type PitRow,
} from "@/lib/input/mfd-tabs";
import { PIT_COMPOUNDS } from "@/lib/input/mfd-input";
import {
  captureLiveTunerPreset,
  DEFAULT_LIVE_TUNER_PRESETS,
  matchingLiveTunerPresetIndex,
  resolveLiveTunerPresetPatch,
  type LiveTunerPreset,
} from "@/lib/sim/live-tuner-presets";
import { loadPlayerSettings, savePlayerSettings, subscribePlayerSettings } from "@/lib/settings/player-settings";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { useUnits } from "@/lib/settings/ui-prefs";
import { formatGap, formatTemp } from "./hud-format";
import { computeNearestRelatives, computeRelatives, fuelStrategy, useLapHistory, type LapRecord } from "./mfd-data";
import { useHudModeRef } from "./hud-mode";
import { useLiveTelemetry } from "./hot-hud";
import type { HotTelemetrySource } from "./hot-hud-writer";
import { SkinButton, SkinPanel, useHudSkin } from "./styles/third-party-skin";
import { mfdLook, MFD_BODY_H, MFD_W, type MfdLook } from "./mfd/look";
import { useMfdText, type MfdText } from "./mfd/text";
import { ControlGlyph, useCloseIsHold, useMfdBindings, type MfdControl } from "./mfd/MfdPrompts";
import { CarTab } from "./mfd/CarTab";
import { PitTab } from "./mfd/PitTab";
import { EnergySheet, RadarSheet, RelativeSheet, StandingsSheet, TyresSheet, useGapTrends, useGridOrder } from "./mfd/InfoSheets";

/** Opened by a press (not by the driver asking for the MFD), it closes again after this long without one (ms) */
const AUTO_FOLD_MS = 3500;
/** The tab and sheet last open, remembered across sessions */
const NAV_KEY = "lc.mfd";
const PLANS_KEY = "lc.mfdPitPlans";

const TAB_ICON: Record<MfdTab, IconName> = { car: "tractionControl", pit: "pitLane", info: "lapTimes" };
/** What each dial key does on the MFD (mfd-tabs.ts) */
const DIAL_PRESS: Record<MfdDialKey, MfdPress> = { mfdUp: "up", mfdDown: "down", mfdPrev: "left", mfdNext: "right" };

const FALLBACK_TUNER: LiveTunerState = {
  tcLevel: 5,
  tc2Level: 6,
  tcSlipAngleLevel: 0,
  hasTcSlipAngle: false,
  hasCockpitDiff: true,
  motorDeployKw: null,
  regenKw: null,
  motorDeployStepsKw: [],
  regenStepsKw: [],
  absAllowed: true,
  absLevel: 5,
  brakeBiasPct: 56.0,
  brakeMigrationPct: 2.5,
  diffEntry: 3,
  diffMid: 5,
  diffExit: 5,
  diffActivePhase: "MID",
  diffLockingTorqueNm: 0,
  engineMap: 2,
  ersMode: "RAC",
  hasErs: true,
  tcCutFraction: 0,
  absCutPerWheel: [0, 0, 0, 0],
  mgukGearClipFraction: 1,
};

function readNav(folded: boolean): MfdNav {
  const nav = restingNav(folded);
  try {
    const raw = JSON.parse(window.localStorage.getItem(NAV_KEY) ?? "null") as { tab?: string; sheet?: string } | null;
    if (raw && (raw.tab === "car" || raw.tab === "pit" || raw.tab === "info")) nav.tab = raw.tab;
    if (raw && (raw.sheet === "rel" || raw.sheet === "stnd" || raw.sheet === "tyre" || raw.sheet === "energy" || raw.sheet === "radar")) nav.sheet = raw.sheet;
  } catch {
    // Storage blocked: start at rest
  }
  return nav;
}

function readPlans(): PitPlan[] | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PLANS_KEY) ?? "null");
    return Array.isArray(raw) ? (raw as PitPlan[]) : null;
  } catch {
    return null;
  }
}

/**
 * Fuel is being burnt: every car carries its garage load, but fuel use is off at every realism level (sim-realism.ts),
 * so the MFD shows fuel only once the load has gone down in this run
 */
function useFuelInUse(t: CarTelemetry): boolean {
  const [on, setOn] = useState(false);
  const first = useRef<{ runId: number; kg: number } | null>(null);
  const runId = t.runId ?? 0;
  useEffect(() => {
    if (!first.current || first.current.runId !== runId) {
      first.current = { runId, kg: t.fuelKg };
      setOn(false);
    } else if (first.current.kg - t.fuelKg > 0.05) setOn(true);
  }, [runId, t.fuelKg]);
  return on;
}

/** The car runs from a battery: an F1 car's ERS, a hybrid's or an electric car's own (`F12026Channels.hasBattery`) */
function hasBattery(t: CarTelemetry, tuner: LiveTunerState): boolean {
  if (t.f12026) return t.f12026.hasBattery ?? t.f12026.hasErs;
  return tuner.hasErs || (tuner.driveModes?.length ?? 0) > 1 || tuner.motorDeployKw !== null;
}

export interface MultiPageMfdProps {
  telemetry: CarTelemetry;
  onChangeTuner?: (patch: LiveTunerPatch) => void;
  tracker: LapDeltaTracker | null;
  trackLengthM: number;
  compound: TireCompound;
  /** The player's driver code, for the relative outside a race (a race's standing carries its own) */
  playerCode?: string;
  /** Start closed, as the one-line pill */
  defaultFolded?: boolean;
  /** Close again 3.5 s after the last press when a press opened it */
  autoFold?: boolean;
  /** The Pit tab's choices (pit/pit-stop.ts) */
  onChangePitStrategy?: (patch: Partial<PitStrategyState>) => void;
  /** An Info sheet with the proximity radar (a layout that draws none on the screen) */
  radarSheet?: boolean;
  /** Told whether the Radar sheet is on screen (open, on it), so the layout's own radar can step aside meanwhile */
  onRadarShown?: (shown: boolean) => void;
  /**
   * The telemetry store, where the HUD runs the hot writer (hot-hud.tsx): the layer around this panel then renders
   * only on a structural change, so the panel follows the car itself. Everything it shows moves, so it renders on
   * every commit as it always did -- only its own subtree now, instead of the whole HUD's.
   */
  source?: HotTelemetrySource | null;
}

const EMPTY_RELATIVES: readonly import("./mfd-data").RelativeRow[] = [];

function hasRelativeTargets(t: CarTelemetry): boolean {
  const standings = t.race?.standings;
  if (standings) {
    for (let i = 0; i < standings.length; i++) {
      if (!standings[i].isPlayer && standings[i].trackS !== undefined) return true;
    }
  }
  return Boolean(t.peers && t.peers.length > 0);
}

export const MultiPageMfd: React.FC<MultiPageMfdProps> = ({
  telemetry,
  onChangeTuner,
  tracker,
  trackLengthM,
  compound,
  playerCode,
  defaultFolded = false,
  autoFold = true,
  onChangePitStrategy,
  radarSheet = false,
  onRadarShown,
  source,
}) => {
  const t = useLiveTelemetry(source, telemetry);
  const skin = useHudSkin();
  const look = mfdLook(skin !== null);
  const text = useMfdText();
  const hudModeRef = useHudModeRef();
  const tuner = t.liveTuner ?? FALLBACK_TUNER;
  const laps = useLapHistory(t);
  const battery = hasBattery(t, tuner);
  const fuelInUse = useFuelInUse(t);

  // MPS presets: a row on the Car tab while there are any
  const [presets, setPresets] = useState<readonly LiveTunerPreset[]>(DEFAULT_LIVE_TUNER_PRESETS);
  useEffect(() => {
    setPresets(loadPlayerSettings().tunerPresets);
    return subscribePlayerSettings((next) => setPresets(next.tunerPresets));
  }, []);
  const dials = useMemo(() => carDials(tuner, presets.length), [tuner, presets.length]);

  const sheets = useMemo<MfdSheet[]>(() => {
    const list: MfdSheet[] = battery || fuelInUse ? ["rel", "stnd", "tyre", "energy"] : ["rel", "stnd", "tyre"];
    if (radarSheet) list.push("radar");
    return list;
  }, [battery, fuelInUse, radarSheet]);
  const standings = t.race?.standings;
  const me = standings ? Math.max(0, standings.findIndex((s) => s.isPlayer)) : 0;
  const win = standingsWindow(standings?.length ?? 0, me, 0);
  const ctx: MfdContext = { pit: Boolean(t.pit), sheets, carRows: dials.length, scrollMin: win.min, scrollMax: win.max };
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const [navState, setNav] = useState<MfdNav>(() => readNav(defaultFolded));
  const nav = fitNav(navState, ctx);
  const navRef = useRef(nav);
  navRef.current = nav;
  // The Radar sheet on screen, told as it opens and closes (and closed when the MFD goes)
  const radarOnScreen = !nav.folded && nav.tab === "info" && nav.sheet === "radar";
  const onRadarShownRef = useRef(onRadarShown);
  onRadarShownRef.current = onRadarShown;
  useEffect(() => {
    onRadarShownRef.current?.(radarOnScreen);
  }, [radarOnScreen]);
  useEffect(
    () => () => {
      onRadarShownRef.current?.(false);
    },
    []
  );
  // The tab and sheet are remembered across sessions
  useEffect(() => {
    try {
      window.localStorage.setItem(NAV_KEY, JSON.stringify({ tab: nav.tab, sheet: nav.sheet }));
    } catch {
      // Not remembered
    }
  }, [nav.tab, nav.sheet]);

  const compounds = t.pit?.compounds ?? PIT_COMPOUNDS;
  const [storedPlans, setStoredPlans] = useState<PitPlan[] | null>(null);
  useEffect(() => setStoredPlans(readPlans()), []);
  const plans = useMemo(() => fitPitPlans(storedPlans, compounds), [storedPlans, compounds]);
  const savePlans = useCallback((next: PitPlan[]) => {
    setStoredPlans(next);
    try {
      window.localStorage.setItem(PLANS_KEY, JSON.stringify(next));
    } catch {
      // Kept for this session only
    }
  }, []);

  // What a press does to the car or the crew
  const live = useRef({ t, tuner, dials, presets, plans, compounds, onChangeTuner, onChangePitStrategy, savePlans });
  live.current = { t, tuner, dials, presets, plans, compounds, onChangeTuner, onChangePitStrategy, savePlans };
  const stepDial = useCallback((row: number, dir: -1 | 1) => {
    const L = live.current;
    const dial = L.dials[row];
    if (!dial) return;
    if (dial.id === "mps") {
      if (!L.presets.length) return;
      const presetAt = matchingLiveTunerPresetIndex(L.presets, L.t.liveTuner);
      const from = presetAt >= 0 ? presetAt : dir > 0 ? -1 : L.presets.length;
      const at = Math.max(0, Math.min(L.presets.length - 1, from + dir));
      if (at === presetAt) return;
      const preset = L.presets[at];
      const patch = resolveLiveTunerPresetPatch(preset, L.t.liveTuner);
      if (Object.keys(patch).length > 0) L.onChangeTuner?.(patch);
      window.dispatchEvent(new CustomEvent("lc:mps-preset", { detail: { name: preset.name, saved: false } }));
      return;
    }
    const patch = dialStep(L.tuner, dial.id, dir);
    if (patch) L.onChangeTuner?.(patch);
  }, []);
  const stepPit = useCallback((row: PitRow, dir: -1 | 1) => {
    const L = live.current;
    if (!L.t.pit || !L.onChangePitStrategy) return;
    const { patch, plans: nextPlans } = pitStep(row, dir, L.t.pit.strategy, L.plans, L.compounds);
    if (nextPlans) L.savePlans(nextPlans);
    if (patch) L.onChangePitStrategy(patch);
  }, []);
  const savePreset = useCallback(() => {
    const L = live.current;
    const at = matchingLiveTunerPresetIndex(L.presets, L.t.liveTuner);
    if (at < 0 || !L.t.liveTuner) return;
    const settings = loadPlayerSettings();
    const tunerPresets = settings.tunerPresets.map((p, i) => (i === at ? captureLiveTunerPreset(L.t.liveTuner!, p) : p));
    savePlayerSettings({ ...settings, tunerPresets });
    window.dispatchEvent(new CustomEvent("lc:mps-preset", { detail: { name: L.presets[at].name, saved: true } }));
  }, []);

  // Opened by a press, it closes again on its own (when the HUD setting asks for it)
  const foldTimer = useRef<number | null>(null);
  const pressOpened = useRef(false);
  const clearFold = useCallback(() => {
    if (foldTimer.current !== null) window.clearTimeout(foldTimer.current);
    foldTimer.current = null;
  }, []);
  useEffect(() => clearFold, [clearFold]);
  useEffect(() => {
    if (!autoFold) clearFold();
  }, [autoFold, clearFold]);

  const press = useCallback(
    (p: MfdPress) => {
      const before = navRef.current;
      const { nav: next, effect } = mfdPress(before, p, ctxRef.current);
      if (p === "toggle") {
        pressOpened.current = false;
        clearFold();
      } else if (before.folded && !next.folded) {
        pressOpened.current = true;
      }
      navRef.current = next;
      if (next !== before) setNav(next);
      if (effect?.kind === "dial") stepDial(effect.row, effect.dir);
      else if (effect?.kind === "pit") stepPit(effect.row, effect.dir);
      if (pressOpened.current && autoFold && !next.folded) {
        clearFold();
        foldTimer.current = window.setTimeout(() => {
          foldTimer.current = null;
          pressOpened.current = false;
          setNav((n) => ({ ...n, folded: true }));
        }, AUTO_FOLD_MS);
      }
    },
    [autoFold, clearFold, stepDial, stepPit]
  );

  // The pad's D-pad, the MFD buttons and the dial keys (drive-session dispatches them by binding); and a dial still on
  // its original key (− = , .), read here by the character typed as it always was (dialForCharacter)
  const { keys } = useMfdBindings();
  const keysRef = useRef(keys);
  keysRef.current = keys;
  useEffect(() => {
    const dpad = (p: MfdPress) => () => {
      if (hudModeRef.current === "live") press(p);
    };
    const handlers: [string, () => void][] = [
      [HUD_TOGGLE_EVENT.mfdUp, dpad("up")],
      [HUD_TOGGLE_EVENT.mfdDown, dpad("down")],
      [HUD_TOGGLE_EVENT.mfdPrev, dpad("left")],
      [HUD_TOGGLE_EVENT.mfdNext, dpad("right")],
      // Not under the results card: B is the MFD button and also closes the card, and one press must do one thing
      [HUD_TOGGLE_EVENT.mfdPage, dpad("page")],
      // Open / close: anything but the pause menu or a replay
      [
        HUD_TOGGLE_EVENT.mfd,
        () => {
          if (hudModeRef.current !== "hidden") press("toggle");
        },
      ],
    ];
    for (const [name, fn] of handlers) window.addEventListener(name, fn);
    const onKey = (e: KeyboardEvent) => {
      // With Alt held these keys move the camera instead (drive-session)
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || hudModeRef.current !== "live" || e.altKey) return;
      const dial = dialForCharacter(keysRef.current, e.key, e.code);
      if (!dial) return;
      e.preventDefault();
      press(DIAL_PRESS[dial]);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      for (const [name, fn] of handlers) window.removeEventListener(name, fn);
      window.removeEventListener("keydown", onKey);
    };
  }, [hudModeRef, press]);

  // The pointer goes where it points, without the auto-close
  const point = useCallback(
    (patch: Partial<MfdNav>) => {
      pressOpened.current = false;
      clearFold();
      setNav((n) => ({ ...fitNav(n, ctxRef.current), ...patch }));
    },
    [clearFold]
  );

  const code = playerCode ?? text.rel.you;
  const relArgsRef = useRef({ t, tracker, trackLengthM, compound, code });
  relArgsRef.current = { t, tracker, trackLengthM, compound, code };
  const getRelativesOnLap = useCallback(() => {
    const a = relArgsRef.current;
    return hasRelativeTargets(a.t) ? computeRelatives(a.t, a.tracker, a.trackLengthM, a.compound, a.code) : EMPTY_RELATIVES;
  }, []);
  const trends = useGapTrends(getRelativesOnLap, t.lapCount, t.runId ?? 0);
  const grid = useGridOrder(t);
  const tabs = mfdTabs(ctx.pit);
  const tabName = nav.tab === "info" ? `${text.tabs.info} · ${text.sheets[nav.sheet]}` : text.tabs[nav.tab];

  if (nav.folded) {
    const inner = (
      <div className="flex w-full items-center gap-2">
        <span className="lc-chip-text inline-flex h-5 -skew-x-12 items-center bg-lc-volt px-2 text-[10px] text-lc-void">
          <span className="skew-x-12">MFD</span>
        </span>
        <span className={`${look.label} ${look.dim}`}>{nav.tab === "info" ? text.sheets[nav.sheet] : text.tabs[nav.tab]}</span>
        <span className="flex min-w-0 flex-1 overflow-hidden">
          <PillSummary
            t={t}
            nav={nav}
            tuner={tuner}
            tracker={tracker}
            trackLengthM={trackLengthM}
            look={look}
            text={text}
            laps={laps.length}
            fuelInUse={fuelInUse}
          />
        </span>
        <button type="button" onClick={() => point({ folded: false })} className="flex shrink-0 items-center gap-1" title={text.open} aria-label={text.open}>
          <ControlGlyph control="page" />
        </button>
      </div>
    );
    return skin !== null ? (
      <SkinPanel cut="sm" className="pointer-events-auto w-max min-w-[300px] select-none" innerClassName="flex items-center gap-2 px-2 py-1.5" aria-label={text.tx("panel", { page: tabName })}>
        {inner}
      </SkinPanel>
    ) : (
      <div
        className="pointer-events-auto flex w-max min-w-[300px] items-center bg-lc-void/90 px-2.5 py-1.5 select-none [clip-path:polygon(10px_0,100%_0,100%_100%,0_100%,0_10px)]"
        aria-label={text.tx("panel", { page: tabName })}
      >
        {inner}
      </div>
    );
  }

  return (
    <MfdExpandedBody
      t={t}
      tuner={tuner}
      nav={nav}
      tabs={tabs}
      tabName={tabName}
      sheets={sheets}
      dials={dials}
      presets={presets}
      plans={plans}
      laps={laps}
      trends={trends}
      grid={grid}
      battery={battery}
      fuelInUse={fuelInUse}
      tracker={tracker}
      trackLengthM={trackLengthM}
      compound={compound}
      code={code}
      livePit={Boolean(onChangePitStrategy)}
      skin={skin !== null}
      look={look}
      text={text}
      onPoint={point}
      onStepDial={stepDial}
      onStepPit={stepPit}
      onSavePreset={savePreset}
    />
  );
};

/** Expanded MFD body, mounted only when `nav.folded` is false so hidden tabs/sheets do zero per-tick work */
const MfdExpandedBody: React.FC<{
  t: CarTelemetry;
  tuner: LiveTunerState;
  nav: MfdNav;
  tabs: readonly MfdTab[];
  tabName: string;
  sheets: readonly MfdSheet[];
  dials: ReturnType<typeof carDials>;
  presets: readonly LiveTunerPreset[];
  plans: readonly PitPlan[];
  laps: LapRecord[];
  trends: ReadonlyMap<string, number>;
  grid: ReadonlyMap<string, number> | null;
  battery: boolean;
  fuelInUse: boolean;
  tracker: LapDeltaTracker | null;
  trackLengthM: number;
  compound: TireCompound;
  code: string;
  livePit: boolean;
  skin: boolean;
  look: MfdLook;
  text: MfdText;
  onPoint: (patch: Partial<MfdNav>) => void;
  onStepDial: (row: number, dir: -1 | 1) => void;
  onStepPit: (row: PitRow, dir: -1 | 1) => void;
  onSavePreset: () => void;
}> = ({
  t,
  tuner,
  nav,
  tabs,
  tabName,
  sheets,
  dials,
  presets,
  plans,
  laps,
  trends,
  grid,
  battery,
  fuelInUse,
  tracker,
  trackLengthM,
  compound,
  code,
  livePit,
  skin,
  look,
  text,
  onPoint,
  onStepDial,
  onStepPit,
  onSavePreset,
}) => {
  const body =
    nav.tab === "car" ? (
      <ExpandedCarTab
        t={t}
        tuner={tuner}
        dials={dials}
        presets={presets}
        row={nav.carRow}
        look={look}
        text={text}
        onRow={(carRow) => onPoint({ carRow })}
        onStep={(row, dir) => {
          onPoint({ carRow: row });
          onStepDial(row, dir);
        }}
        onSavePreset={onSavePreset}
      />
    ) : nav.tab === "pit" && t.pit ? (
      <PitTab
        pit={t.pit}
        plans={plans}
        row={nav.pitRow}
        live={livePit}
        look={look}
        text={text}
        onRow={(pitRow) => onPoint({ pitRow })}
        onStep={(row, dir) => {
          onPoint({ pitRow: PIT_ROWS.indexOf(row) });
          onStepPit(row, dir);
        }}
      />
    ) : (
      <div className="flex h-full flex-col gap-1.5">
        <SheetPicker sheets={sheets} sheet={nav.sheet} look={look} text={text} onSheet={(sheet) => onPoint({ sheet, scroll: 0 })} />
        <div className="min-h-0 flex-1">
          {nav.sheet === "rel" ? (
            <ExpandedRelativeSheet
              t={t}
              tracker={tracker}
              trackLengthM={trackLengthM}
              compound={compound}
              code={code}
              trends={trends}
              look={look}
              text={text}
            />
          ) : nav.sheet === "stnd" ? (
            <StandingsSheet t={t} laps={laps} scroll={nav.scroll} grid={grid} look={look} text={text} />
          ) : nav.sheet === "tyre" ? (
            <ExpandedTyresSheet t={t} laps={laps} trackLengthM={trackLengthM} look={look} text={text} />
          ) : nav.sheet === "radar" ? (
            <RadarSheet t={t} />
          ) : (
            <ExpandedEnergySheet
              t={t}
              tuner={tuner}
              laps={laps}
              trackLengthM={trackLengthM}
              battery={battery}
              fuelInUse={fuelInUse}
              look={look}
              text={text}
            />
          )}
        </div>
      </div>
    );

  const content = (
    <>
      <TabStrip
        tabs={tabs}
        tab={nav.tab}
        look={look}
        text={text}
        onTab={(tab) => onPoint({ tab })}
        onNext={() => onPoint({ tab: tabs[(tabs.indexOf(nav.tab) + 1) % tabs.length] })}
      />
      <div className={`${MFD_BODY_H} min-h-0`}>{body}</div>
      <Prompts tab={nav.tab} sheet={nav.sheet} look={look} text={text} onClose={() => onPoint({ folded: true })} />
    </>
  );

  return skin ? (
    <SkinPanel cut="md" className={`pointer-events-auto select-none ${MFD_W}`} innerClassName="flex flex-col gap-2 p-2.5" aria-label={text.tx("panel", { page: tabName })}>
      {content}
    </SkinPanel>
  ) : (
    <div
      className={`pointer-events-auto flex select-none flex-col gap-2 bg-lc-void/90 p-2.5 ${MFD_W} [clip-path:polygon(14px_0,100%_0,100%_100%,0_100%,0_14px)]`}
      aria-label={text.tx("panel", { page: tabName })}
    >
      {content}
    </div>
  );
};

const ExpandedCarTab: React.FC<{
  t: CarTelemetry;
  tuner: LiveTunerState;
  dials: ReturnType<typeof carDials>;
  presets: readonly LiveTunerPreset[];
  row: number;
  look: MfdLook;
  text: MfdText;
  onRow: (row: number) => void;
  onStep: (row: number, dir: -1 | 1) => void;
  onSavePreset: () => void;
}> = ({ t, tuner, dials, presets, row, look, text, onRow, onStep, onSavePreset }) => {
  const presetAt = matchingLiveTunerPresetIndex(presets, t.liveTuner);
  return (
    <CarTab
      t={t}
      tuner={tuner}
      dials={dials}
      row={row}
      preset={presetAt >= 0 ? presets[presetAt] : null}
      look={look}
      text={text}
      onRow={onRow}
      onStep={onStep}
      onSavePreset={onSavePreset}
    />
  );
};

const ExpandedRelativeSheet: React.FC<{
  t: CarTelemetry;
  tracker: LapDeltaTracker | null;
  trackLengthM: number;
  compound: TireCompound;
  code: string;
  trends: ReadonlyMap<string, number>;
  look: MfdLook;
  text: MfdText;
}> = ({ t, tracker, trackLengthM, compound, code, trends, look, text }) => {
  const standings = t.race?.standings;
  const rows = useMemo(() => computeRelatives(t, tracker, trackLengthM, compound, code), [t, tracker, trackLengthM, compound, code]);
  const inPit = useMemo(() => new Set((standings ?? []).filter((s) => s.inPit).map((s) => s.driverCode)), [standings]);
  return <RelativeSheet rows={rows} racing={Boolean(t.race)} inPit={inPit} trends={trends} look={look} text={text} />;
};

const ExpandedTyresSheet: React.FC<{
  t: CarTelemetry;
  laps: LapRecord[];
  trackLengthM: number;
  look: MfdLook;
  text: MfdText;
}> = ({ t, laps, trackLengthM, look, text }) => {
  const fuel = fuelStrategy(t, laps, trackLengthM);
  return <TyresSheet t={t} fuel={fuel} look={look} text={text} />;
};

const ExpandedEnergySheet: React.FC<{
  t: CarTelemetry;
  tuner: LiveTunerState;
  laps: LapRecord[];
  trackLengthM: number;
  battery: boolean;
  fuelInUse: boolean;
  look: MfdLook;
  text: MfdText;
}> = ({ t, tuner, laps, trackLengthM, battery, fuelInUse, look, text }) => {
  const fuel = fuelStrategy(t, laps, trackLengthM);
  return <EnergySheet t={t} tuner={tuner} fuel={fuel} battery={battery} fuelInUse={fuelInUse} look={look} text={text} />;
};

/** The tabs along the top, as the F1 MFD's page strip: icon and name, the MFD button's glyph at the end */
const TabStrip: React.FC<{
  tabs: readonly MfdTab[];
  tab: MfdTab;
  look: MfdLook;
  text: MfdText;
  onTab: (tab: MfdTab) => void;
  onNext: () => void;
}> = ({ tabs, tab, look, text, onTab, onNext }) => (
  <div className="flex h-7 items-center gap-1.5">
    <div className="flex min-w-0 flex-1 gap-1" role="tablist" aria-label={text.tabsLabel}>
      {tabs.map((id) =>
        look.skinned ? (
          <SkinButton
            key={id}
            role="tab"
            aria-selected={id === tab}
            active={id === tab}
            onClick={() => onTab(id)}
            className="flex h-7 min-w-0 grow basis-auto items-center justify-center gap-1.5 px-2 text-[11px] font-bold tracking-[0.08em] whitespace-nowrap uppercase"
          >
            <Icon name={TAB_ICON[id]} size="xs" />
            {text.tabs[id]}
          </SkinButton>
        ) : (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={id === tab}
            onClick={() => onTab(id)}
            className={`lc-chip-text flex h-7 min-w-0 grow basis-auto -skew-x-12 cursor-pointer items-center justify-center px-2 text-[11px] whitespace-nowrap ${
              id === tab ? "bg-lc-line text-lc-chalk inset-ring-1 inset-ring-white/55" : "bg-lc-titanium text-lc-slate hover:text-lc-chalk"
            }`}
          >
            <span className="flex skew-x-12 items-center gap-1.5">
              <Icon name={TAB_ICON[id]} size="xs" />
              {text.tabs[id]}
            </span>
          </button>
        )
      )}
    </div>
    <button type="button" onClick={onNext} className="flex shrink-0 items-center" title={text.prompts.nextTab} aria-label={text.prompts.nextTab}>
      <ControlGlyph control="page" />
    </button>
  </div>
);

/** Info's sheets: the one open underlined, left / right walk them */
const SheetPicker: React.FC<{ sheets: readonly MfdSheet[]; sheet: MfdSheet; look: MfdLook; text: MfdText; onSheet: (s: MfdSheet) => void }> = ({
  sheets,
  sheet,
  look,
  text,
  onSheet,
}) => (
  <div className="flex h-6.5 shrink-0 items-center gap-1" role="tablist" aria-label={text.tabs.info}>
    <Icon name="previous" size="xs" className={`size-3 ${look.dim}`} />
    {sheets.map((s) => (
      <button
        key={s}
        type="button"
        role="tab"
        aria-selected={s === sheet}
        onClick={() => onSheet(s)}
        className={`lc-chip-text h-full min-w-0 flex-auto cursor-pointer truncate text-[10px] tracking-[0.08em] ${
          s === sheet ? `${look.ink} shadow-[inset_0_-2px_0_var(--color-lc-volt)]` : `${look.faint} shadow-[inset_0_-1px_0_var(--color-lc-line)]`
        }`}
      >
        {text.sheets[s]}
      </button>
    ))}
    <Icon name="next" size="xs" className={`size-3 ${look.dim}`} />
  </div>
);

/** The prompts a tab shows: what the D-pad does there, and closing (the next tab's glyph is on the tab strip, as the F1 MFD's is) */
function promptItems(tab: MfdTab, sheet: MfdSheet, text: MfdText, hold: boolean): [MfdControl, string][] {
  const items: [MfdControl, string][] =
    tab === "info"
      ? [["horizontal", text.prompts.sheet], ...(sheet === "stnd" ? ([["vertical", text.prompts.scroll]] as [MfdControl, string][]) : [])]
      : [
          ["vertical", text.prompts.select],
          ["horizontal", text.prompts.adjust],
        ];
  items.push(["toggle", hold ? text.prompts.holdClose : text.prompts.close]);
  return items;
}

/**
 * The buttons for this tab, in the player's own glyphs. A long language wraps them onto a second line: the row keeps
 * the height of the longest tab's prompts (drawn unseen in the same cell), so the panel's top edge never moves
 */
const Prompts: React.FC<{ tab: MfdTab; sheet: MfdSheet; look: MfdLook; text: MfdText; onClose: () => void }> = ({ tab, sheet, look, text, onClose }) => {
  const hold = useCloseIsHold();
  const row = (items: [MfdControl, string][], shown: boolean) => (
    <div className={`col-start-1 row-start-1 flex min-h-5.5 flex-wrap items-center gap-x-2.5 gap-y-1 ${shown ? "" : "invisible"}`} aria-hidden={!shown}>
      {items.map(([control, label]) =>
        control === "toggle" ? (
          // The pointer closes it here too
          <button key="toggle" type="button" onClick={onClose} title={text.close} className="flex shrink-0 cursor-pointer items-center gap-1">
            <ControlGlyph control={control} />
            <span className={`${look.label} text-[9px] tracking-[0.06em] ${look.dim}`}>{label}</span>
          </button>
        ) : (
          <span key={`${control}-${label}`} className="flex shrink-0 items-center gap-1">
            <ControlGlyph control={control} />
            <span className={`${look.label} text-[9px] tracking-[0.06em] ${look.dim}`}>{label}</span>
          </span>
        )
      )}
    </div>
  );
  return (
    <div className="grid">
      {row(promptItems("car", "rel", text, hold), false)}
      {row(promptItems("info", "stnd", text, hold), false)}
      {row(promptItems(tab, sheet, text, hold), true)}
    </div>
  );
};

/** The closed MFD's one line: what the tab it closed on says in a few characters */
const PillSummary: React.FC<{
  t: CarTelemetry;
  nav: MfdNav;
  tuner: LiveTunerState;
  tracker: LapDeltaTracker | null;
  trackLengthM: number;
  look: MfdLook;
  text: MfdText;
  laps: number;
  fuelInUse: boolean;
}> = ({ t, nav, tuner, tracker, trackLengthM, look, text, laps, fuelInUse }) => {
  const units = useUnits();
  const cls = `lc-data flex items-center gap-2 text-[11px] whitespace-nowrap ${look.ink}`;
  if (nav.tab === "car") {
    return (
      <span className={cls}>
        {/* Both TC dials named: "TC 10/6" read as 10 out of 6 (#21) */}
        <span>{tuner.tcLevel > 0 ? text.tx("car.chips.tcDials", { level: tuner.tcLevel, cut: tuner.tc2Level }) : text.tcOff}</span>
        {tuner.absAllowed || tuner.absLevel > 0 ? <span>{tuner.absLevel > 0 ? text.tx("car.chips.abs", { level: tuner.absLevel }) : text.absOff}</span> : null}
        <span>{text.tx("car.chips.bias", { bias: tuner.brakeBiasPct.toFixed(1) })}</span>
      </span>
    );
  }
  if (nav.tab === "pit" && t.pit) {
    return (
      <span className={cls}>
        <CompoundGlyph compound={t.pit.strategy.nextCompound} size={13} />
        {t.pit.strategy.boxRequested ? <span className={look.caution}>{text.pit.boxing}</span> : text.tx("pit.stopsShort", { made: t.pit.stopsMade })}
      </span>
    );
  }
  if (nav.sheet === "rel") {
    const { ahead, behind } = computeNearestRelatives(t, tracker, trackLengthM);
    return (
      <span className={cls}>
        {ahead ? <span className="inline-flex items-center gap-1"><Trend direction="up" />{ahead.code} {formatGap(ahead.gapS)}</span> : null}
        {behind ? <span className="inline-flex items-center gap-1"><Trend direction="down" />{behind.code} {formatGap(behind.gapS)}</span> : null}
        {!ahead && !behind ? <span className={look.dim}>{text.rel.clear}</span> : null}
      </span>
    );
  }
  if (nav.sheet === "tyre") {
    return (
      <span className={cls}>
        {formatTemp(Math.min(...t.tireTempsC), units)}–{formatTemp(Math.max(...t.tireTempsC), units, true)} · {Math.round(100 - Math.max(...t.tireWearPct))}%
      </span>
    );
  }
  if (nav.sheet === "energy") {
    return (
      <span className={cls}>
        {fuelInUse ? <span>{t.fuelKg.toFixed(1)} kg</span> : null}
        <span className={look.info}>{Math.round(t.ersBatteryPercent)}%</span>
      </span>
    );
  }
  return (
    <span className={cls}>
      {t.race ? text.tx("pill.position", { position: t.race.position, fieldSize: t.race.fieldSize }) : text.tx("pill.laps", { count: laps })}
    </span>
  );
};
