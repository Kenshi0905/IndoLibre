"use client";

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl/react";
import type {
  AeroSetupPreset,
  CameraMode,
  CarTelemetry,
  DriverAssistPreset,
  LiveTunerPatch,
  LiveryConfig,
  TireCompound,
  TyreSetup,
  VehicleModelId,
} from "@/types/f1";
import {
  ACTIVE_TRACK_ID,
  TURN_METADATA,
  getActivePointToPoint,
  getActiveTimedLengthM,
  getTrackData,
  inDeadZone,
} from "@/lib/track-data";
import { getTrackInfo } from "@/lib/track-registry";
import { useBackGesture } from "@/lib/back-gesture";
import type { ChassisSetup } from "@/lib/sim/car-setup";
import { pendingRaceSetupKeys, raceStartKindOf, type RaceSetup, type RaceStartKind } from "@/lib/sim/race-setup";
import { EngineersGarage } from "@/components/menu/EngineersGarage";
import type { LibraryProps } from "@/components/menu/ContentBrowser";
import { ConditionsPanel, type ConditionsPanelProps } from "@/components/menu/ConditionsPanel";
import { useDisplayLap } from "./styles/third-party-parts";
import { RaceRules } from "@/components/menu/RaceRules";
import type { SettingsCategory } from "@/components/settings/SettingsScreen";
import { carById, type CarId } from "@/lib/cars/car-registry";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import { useUnits } from "@/lib/settings/ui-prefs";
import { SPEED_LABEL, speedIn } from "@/lib/settings/units";
import { MultiplayerPanel, type MultiplayerPanelProps } from "./MultiplayerPanel";
import { PerfReportCard } from "./PerfReportCard";
import { LeaderboardPanel, type LeaderboardPanelProps } from "./LeaderboardPanel";
import { focusables, focusInZone, focusOnHover, focusZone, useFocusNav } from "@/components/menu/useFocusNav";
import { useInputMode } from "@/components/menu/input-mode";
import { TrackQualityBadge } from "@/components/menu/menu-content-ui";
import { HeroAction, RailRow, RESET_ROW_PROMPT, ShellPrompts, usePanelReadingOrder, useRowResettable } from "@/components/menu/menu-shell";
import { Button, Card, ConfirmDialog, exitDelay, ScreenTransition, Tabs, Tooltip, useNotifications, usePresence } from "@/components/ui";
import { UI_FRAME_ID, uiFrame } from "@/lib/display/ui-frame";
import { Badge } from "@/components/ui/Badge";
import { usePhoneLayout } from "./styles/PhoneHud";
import { SessionBadge } from "@/components/ui/badges/SessionBadge";
import { Icon } from "@/components/ui/icons/Icon";
import type { NowPlaying } from "@/lib/audio/bgm-controller";
import type { IconName } from "@/components/ui/icons/registry";
import { KeyCap } from "@/components/ui/prompts/KeyCap";
import { PadGlyph } from "@/components/ui/prompts/PadGlyph";
import type { Prompt } from "@/components/ui/prompts/PromptBar";
import { CURSOR_PILL, cx, HOVER_PILL, MOTION, PRESSED_PILL } from "@/components/ui/styles";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";
import { UpdateReady } from "@/components/menu/UpdateReady";
import { feedbackContextOf, RequestPanel } from "@/components/menu/RequestPanel";
import type { ReportFacts } from "@/lib/diagnostics/report-details";
import { SourceChip } from "@/components/SourceChip";
import { carModelSource, trackModelSource } from "@/lib/model-source";
import type { SettingsEnv } from "@/components/settings/env";
import { QuickSettings } from "./QuickSettings";
import { CareerPausePanel } from "./CareerPausePanel";
import type { CareerLivePanel } from "@/lib/career/live-round";
import { notePauseUse } from "@/lib/net/use-usage-counter";
import type { PauseUse } from "@/lib/net/usage-modes";

import { raceClockText } from "@/components/hud/race-clock";
/**
 * What the HUD and the menus pass along as the player's settings (the old Display panel's props, whose rows now live
 * in the Settings screen): the title menu reads them for the profile button and the feedback form.
 */
export interface DisplayPanelProps {
  settings: PlayerSettings;
  onChangeSettings: (update: (prev: PlayerSettings) => PlayerSettings) => void;
  /** WebXR immersive-vr is available on this device */
  vrSupported: boolean;
  vrActive: boolean;
  onEnterVr: () => void;
  /** A new name, claimed on the online board: null once it has taken, else why not */
  onRenameDriver?: (name: string) => Promise<string | null>;
  /** Closes the menu onto the seat panel (only while driving) */
  onOpenSeatPanel?: () => void;
}

export interface PauseMenuProps extends MultiplayerPanelProps {
  telemetry: CarTelemetry;
  /**
   * What the time trial driven now holds (time-trial-lock.ts), and the words for it: the Garage greys out the setup
   * (and on a fixed-setup week the aero package; the electronics stay the player's), the tyre and the assists, and the
   * Conditions tab the weather (and on a fixed-setup week the time of day)
   */
  trialLock?: (import("@/lib/sim/time-trial-lock").TimeTrialLock & { hint: string }) | null;
  settings?: PlayerSettings;
  onChangeSettings?: (update: (prev: PlayerSettings) => PlayerSettings) => void;
  /** The current car's steering lock (road-wheel degrees), for the countersteer slider */
  steerLockDeg?: number;
  aeroPreset: AeroSetupPreset;
  assistPreset: DriverAssistPreset;
  cameraMode: CameraMode;
  /** Player's driver's-eye field of view (vertical °); null = the car's own */
  cockpitFovDeg?: number | null;
  /** The current car's own driver's-eye field of view */
  cockpitFovDefaultDeg?: number;
  /** null returns to the car's own field of view */
  onChangeCockpitFov?: (fovDeg: number | null) => void;
  tireCompound: TireCompound;
  tyreSetup: TyreSetup;
  defaultTyreSetup: TyreSetup;
  selectedLivery: LiveryConfig;
  showRacingLine: boolean;
  isMuted: boolean;
  mouseSteerEnabled: boolean;
  gamepadAssist: boolean;
  autoGearbox?: boolean;
  onSetAutoGearbox?: (enabled: boolean) => void;
  gamepadRumble: boolean;
  aiOpponents: boolean;
  /** AI opponents' skill (0 Rookie … 100 Alien) and its setter */
  aiSkill?: number;
  onChangeAiSkill?: (skill: number) => void;
  /** AI race setup (laps, field, grid, damage, start) and its setter; applies from the next start */
  raceSetup?: RaceSetup;
  /**
   * The setup the player's own AI race on track was started with, to mark rows changed since as waiting for a restart;
   * absent where the race runs on another setup (a career round, the weekly race)
   */
  appliedRaceSetup?: RaceSetup | null;
  /** The start Restart race gives when the race on track has its own (the weekly race's); absent: the race setup's */
  restartStart?: RaceStartKind;
  onChangeRaceSetup?: (patch: Partial<RaceSetup>) => void;
  /** The chosen car, and the vehicle model it drives on (setups and records are per vehicle model) */
  carId: CarId;
  vehicleModel: VehicleModelId;
  onChangeCar: (car: CarId) => void;
  openMultiplayer?: boolean;
  /** Why the game paused itself (a wheel unplugged), shown under the heading */
  pauseNotice?: string | null;
  /** Absent where the field is not the menu's to switch (online, a hill climb, a career round) */
  onToggleAiOpponents?: () => void;
  onToggleGamepadAssist?: () => void;
  onToggleGamepadRumble: () => void;
  onChangeAeroPreset: (preset: AeroSetupPreset) => void;
  onChangeAssistPreset: (preset: DriverAssistPreset) => void;
  onCycleCamera: () => void;
  onSelectCamera?: (mode: CameraMode) => void;
  onToggleFreeCamera?: () => void;
  onToggleTvCamera?: () => void;
  onChangeTireCompound: (compound: TireCompound) => void;
  onChangeTyreSetup: (setup: TyreSetup) => void;
  /** Engineer's garage: chassis offsets from the car's baseline, and the electronics' dials */
  chassisSetup?: ChassisSetup;
  onChangeChassisSetup?: (setup: ChassisSetup) => void;
  onChangeLiveTuner?: (patch: LiveTunerPatch) => void;
  onChangeLivery: (livery: LiveryConfig) => void;
  onToggleRacingLine: () => void;
  onToggleMute: () => void;
  onToggleAiAutopilot: () => void;
  onToggleMouseSteer?: () => void;
  onResetCar: (flyingStart: boolean) => void;
  /**
   * The Graphics preset picked in the car asks for the other renderer (to or from Ultra): restarts this drive on it, as a
   * grid start does. Absent where the drive can't restart (online, a race under way, a career round)
   */
  rendererSwitch?: { toUltra: boolean; run: () => void };
  onOpenReplay?: () => void;
  /**
   * Qualifying for an AI race is under way: ends it now, as its clock running out would (the best lap so far stands,
   * the race lines up). Settles once the race has lined up. Absent outside such a session
   */
  onEndQualifying?: () => Promise<unknown>;
  onSelectTurn: (turnNumber: number) => void;
  /**
   * A career round (career/useCareerDrive.ts): no rolling restart and no jumping round the circuit; the restart is a
   * mulligan, `restartNote` says so (null: none left, no restart). `live`: the round as it stands for the career panel
   * under the rail's actions (its objectives, the championship against the promotion places, the stops)
   */
  careerRound?: { restartNote: string | null; live?: CareerLivePanel | null };
  /**
   * Driving for the career (a round or a test day): the season's car (the garage can't change it) and no online play
   * from here (a room joined mid-round would leave the round unfinished)
   */
  careerDrive?: boolean;
  onTogglePause: () => void;
  /** Opens the controls setup (keyboard / controller / wheel) */
  onOpenControls?: () => void;
  /** Opens the Settings screen over this menu, on a category and a tab in it (the links from Conditions, the Garage and the HUD tab) */
  onOpenSettings?: (category?: SettingsCategory, tab?: string) => void;
  /** Weather, time of day and the track's grip: applies live, so pause offers it too */
  conditionsPanel?: ConditionsPanelProps;
  /** Leaves the session for the title menu */
  onExitToTitle?: () => void;
  /** The music playing (none while it is held, before the lights) and the skip to the next track */
  nowPlaying?: NowPlaying | null;
  onSkipTrack?: () => void;
  /** The music alone switched off (the title screen's music button), and its switch */
  musicMuted?: boolean;
  onToggleMusicMute?: () => void;
  /** Key names for the hints on the toggles (defaults: the original layout) */
  keyNames?: Partial<Record<"camera" | "freeCamera" | "tvCamera" | "racingLine" | "mute" | "mouseSteer" | "autopilot" | "restart" | "shiftUp" | "shiftDown", string>>;
  /** HUD layout, graphics, touch controls and VR */
  displayPanel?: DisplayPanelProps;
  /** Lap times, ghosts and the online board */
  leaderboardPanel?: LeaderboardPanelProps;
  /** Favourite and recent cars / circuits for the content browsers */
  library?: LibraryProps;
  /**
   * Settings is open over the menu. On iOS the menu is then not drawn (.lc-menu-covered in globals.css), as its layers
   * under Settings cost about 70 MB in the iOS simulator (#110); it keeps its tab, scroll and the row Settings hands
   * the focus back to.
   */
  covered?: boolean;
  /** `?perf=1`: the session's performance report as text, which the Quick settings tab copies or saves */
  perfReport?: (() => string) | null;
  /** The bug report's facts, read when it opens (`fromDrive`: from the pause menu, with where the car is) */
  reportFacts?: (fromDrive: boolean) => ReportFacts;
  /** The scene's next frame as a picture for a bug report */
  captureScreen?: (maxWidth?: number) => Promise<Blob | null>;
  /** Tilt steering is on: Recentre tilt saves how the screen is held now as straight ahead (touch-input.ts) */
  onCalibrateTilt?: (zeroDeg: number) => void;
  /** What the Settings screen's rows read and change: the Quick settings tab draws the same rows */
  settingsEnv?: SettingsEnv;
  /** The on-screen controls are up (a keyboard setting driven by touch) */
  touchInput?: boolean;
}

/**
 * The tabs, and the race's own panel: an AI race's field and rules, opened from the rail (Race the AI in practice, Race
 * settings in the race) rather than a tab, so the first tab is the same quick settings in every session
 */
type Panel = "settings" | "race" | "conditions" | "setup" | "corners" | "multiplayer" | "leaderboard" | "report";

/** A tab as the anonymous usage counter names it (the race's panel is counted by its rail row) */
const TAB_USE: Record<Exclude<Panel, "race">, PauseUse> = {
  settings: "tab_quick",
  conditions: "tab_conditions",
  setup: "tab_garage",
  corners: "tab_corners",
  multiplayer: "tab_multiplayer",
  leaderboard: "tab_lap_times",
  report: "tab_feedback",
};

/** "Circuit by Mitja Bonca [Source]  Model by gregsediting [Source]", at the pause menu's bottom right */
const MadeBy: React.FC<{ trackSource: ReturnType<typeof trackModelSource>; carId: CarId }> = ({ trackSource, carId }) => {
  const tx = useTranslations("hud.pauseMenu.madeBy");
  const car = carById(carId);
  const carSource = carModelSource(car);
  // In the credit's own words: the Liana's is its physics
  const carLine: "physics" | "model" = car.credit.label === "Physics by" ? "physics" : "model";
  const items = [
    trackSource ? { key: "circuit", line: "circuit" as const, source: trackSource } : null,
    { key: "car", line: carLine, source: carSource },
  ].filter((i): i is NonNullable<typeof i> => i !== null);
  const name = (chunks: React.ReactNode) => <span className="font-semibold text-lc-fog">{chunks}</span>;
  return (
    <div className="mt-4 flex flex-wrap items-center justify-end gap-x-6 gap-y-2 short:mt-2">
      {items.map((i) => (
        <span key={i.key} className="inline-flex min-w-0 items-center gap-2 text-lc-ui-sm text-lc-slate">
          {/* The whole line under the pointer, where a long name is cut */}
          <Tooltip content={tx.markup(i.line, { author: i.source.author, name: (chunks) => chunks })} describe={false}>
            <span className="truncate">{tx.rich(i.line, { author: i.source.author, name })}</span>
          </Tooltip>
          <SourceChip source={i.source} />
        </span>
      ))}
    </div>
  );
};

/** Marks the scrim the menu leaves behind as it closes */
const VEIL = "data-lc-pause-veil";

/**
 * The menu's way out. It goes in the commit that resumes, so the drive never waits on it: what it leaves is its dim
 * alone (no blur over the moving scene, no content, nothing that takes input), which lifts over `fast` and is removed
 * on a timer. Nothing with motion off (iOS), where the menu simply goes.
 */
function liftVeil(): void {
  const ms = exitDelay("fast");
  if (ms === 0) return;
  // Where the menu was: the centre screen of three, else the window
  const parent = (uiFrame() ? document.getElementById(UI_FRAME_ID) : null) ?? document.body;
  const veil = document.createElement("div");
  veil.className = "lc-motion-fade pointer-events-none fixed inset-0 z-(--z-lc-shell) bg-(--lc-scrim-menu)";
  veil.setAttribute(VEIL, "");
  veil.setAttribute("aria-hidden", "true");
  veil.inert = true;
  parent.append(veil);
  // Its full dim is its first style, so the fade starts from where the menu was; the fade and its timer start with the
  // next frame, so a first frame of the drive that runs long does not use up the exit before it is drawn
  void getComputedStyle(veil).opacity;
  requestAnimationFrame(() => {
    veil.dataset.state = "exit";
    window.setTimeout(() => veil.remove(), ms);
  });
}

/**
 * How far up from the menu's foot the prompts in the notification centre's bottom slot reach (`ids`: the ones shown,
 * "" for none), in the menu's own px (its zoom taken out), or null until measured. Measured, not guessed: a seat or
 * stall prompt wraps its actions under its words on a wide screen too, and a long language wraps the words themselves.
 * Looked at again as the pill changes size, settles from its entrance, or the window changes.
 */
function usePromptRoom(rootRef: React.RefObject<HTMLDivElement | null>, ids: string): number | null {
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!ids || !root) return;
    const items = () => [...document.querySelectorAll<HTMLElement>('ol[data-n-edge="bottom"] > li:not([data-state="exit"])')];
    const watch = new ResizeObserver(() => measure());
    const watched = new Set<HTMLElement>();
    function measure() {
      const lis = items();
      for (const li of lis) {
        if (watched.has(li)) continue;
        watched.add(li);
        watch.observe(li);
      }
      if (!lis.length || !root) return false;
      const top = Math.min(...lis.map((li) => li.getBoundingClientRect().top));
      const box = root.getBoundingClientRect();
      const zoom = (root as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? (root.offsetHeight ? box.height / root.offsetHeight : 1);
      setRoom(Math.max(0, Math.ceil((box.bottom - top) / (zoom || 1))));
      return true;
    }
    // The centre draws the pill a frame or so after the store says it shows
    let raf = 0;
    let tries = 0;
    const find = () => {
      if (measure() || ++tries > 60) return;
      raf = requestAnimationFrame(find);
    };
    find();
    const settle = (e: TransitionEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches('ol[data-n-edge="bottom"] > li')) measure();
    };
    document.addEventListener("transitionend", settle, true);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      watch.disconnect();
      document.removeEventListener("transitionend", settle, true);
      window.removeEventListener("resize", measure);
    };
  }, [rootRef, ids]);
  return ids ? room : null;
}

/**
 * Esc / Menu: race actions in a rail on the left, the session's panels as tabs on the right.
 * A controller reaches every control; LB / RB switch tabs, B steps back (panel, tabs, rail, resume) and Menu resumes
 * from anywhere.
 */
export const PauseMenu: React.FC<PauseMenuProps> = (props) => {
  const { telemetry, onTogglePause, onResetCar, onOpenReplay, lastRaceReplay, aiOpponents, onOpenControls, onExitToTitle, leaderboardPanel, conditionsPanel, displayPanel } = props;
  const phoneScreen = usePhoneLayout();
  // A touch screen's system Back resumes (Settings over the menu closes first: it took the Back after this)
  useBackGesture(true, onTogglePause);
  // Online: the host restarts the race for everyone and nobody has a flying lap; a guest in a lobby restarts nothing
  // (racing or not). The shell guards the same handlers.
  const mpRace = telemetry.race?.multiplayer === true || props.raceRunning === true;
  const guest = (mpRace || Boolean(props.lobby)) && props.isHost !== true;
  const career = props.careerRound;
  // A career round's qualifying is practice against the clock: its restart is a flying lap at the car's own pace, free,
  // as the restart key's is (a mulligan is the race's restart, and the grid start has no place in qualifying)
  const careerQualifying = Boolean(career && props.onEndQualifying);
  const canRestart = !guest && !careerQualifying && (!career || career.restartNote !== null);
  // The player's own race against the AI: one Restart race, by the start chosen in its race settings (no second rolling
  // restart beside it)
  const ownAiRace = aiOpponents && !mpRace && !career;
  const canFly = !mpRace && !guest && (!career || careerQualifying) && !ownAiRace;
  // Rows changed since the race started wait for a restart: Restart race becomes Apply & restart race
  const { appliedRaceSetup, raceSetup } = props;
  const pendingRestart = useMemo(
    () => ownAiRace && canRestart && pendingRaceSetupKeys(appliedRaceSetup, raceSetup).length > 0,
    [ownAiRace, canRestart, appliedRaceSetup, raceSetup]
  );
  const [chosenPanel, setPanel] = useState<Panel>(props.openMultiplayer ? "multiplayer" : "settings");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { mode, family } = useInputMode();
  // Restart, then close the menu, unless the restart already did: an online host's restart resumes everyone itself,
  // and toggling after it would pause again. By the next frame React has rendered the reset, so a menu still mounted
  // means the game is still paused.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    notePauseUse("opened");
    return () => {
      mounted.current = false;
    };
  }, []);
  // In: the menu fades up over the already paused scene, taking input from its first frame (timer-backed: "enter" turns
  // "open" after `base`). Out: the scrim lifts behind it (liftVeil). Not when it goes for the title (the session ends
  // with it) or from under Settings, nor at StrictMode's rehearsal unmount, which leaves the menu in the page
  const { state: presence } = usePresence(true);
  const covered = useRef(false);
  covered.current = Boolean(props.covered);
  const quitting = useRef(false);
  useLayoutEffect(() => {
    const root = rootRef.current;
    // (A menu opened again while the last one's scrim still lifts fades up as it fades out: the dim holds)
    return () => {
      if (covered.current || quitting.current) return;
      queueMicrotask(() => {
        if (root?.isConnected || !document.querySelector("[data-hud-root]")) return;
        liftVeil();
      });
    };
  }, []);
  const restartAndResume = useCallback(
    (flyingStart: boolean) => {
      onResetCar(flyingStart);
      requestAnimationFrame(() => {
        if (mounted.current) onTogglePause();
      });
    },
    [onResetCar, onTogglePause]
  );
  // Ending qualifying lines the race up (a moment's work when the AI cars' reference lap is still on track), then the
  // menu closes on the grid
  const { onEndQualifying } = props;
  const [endingQualifying, setEndingQualifying] = useState(false);
  const endQualifyingAndResume = useCallback(() => {
    if (!onEndQualifying || endingQualifying) return;
    setEndingQualifying(true);
    void onEndQualifying().finally(() => {
      if (!mounted.current) return;
      setEndingQualifying(false);
      onTogglePause();
    });
  }, [onEndQualifying, endingQualifying, onTogglePause]);
  // Restarting a race and leaving for the title lose what is under way: each asks first, with the safe choice under the
  // cursor (ConfirmDialog). A practice grid start or flying lap loses no more than its key does while driving: at once
  const [asking, setAsking] = useState<"restart" | "quit" | null>(null);
  const restartAsks = aiOpponents || mpRace || Boolean(career);
  const panelRef = useRef<HTMLElement | null>(null);
  const panelId = useId();
  const trackInfo = getTrackInfo(ACTIVE_TRACK_ID);
  const tx = useTranslations("hud.pauseMenu");

  const tabs = useMemo(
    () =>
      [
        // What a driver changes mid-session: camera, mirror, HUD, the input's own rows, sound and graphics
        { id: "settings" as const, label: tx("tabs.quick"), icon: "options" as const },
        ...(conditionsPanel ? [{ id: "conditions" as const, label: tx("tabs.conditions"), icon: "conditions" as const }] : []),
        { id: "setup" as const, label: tx("tabs.garage"), icon: "garage" as const },
        // No jumping round the circuit in an online race
        ...(mpRace || career ? [] : [{ id: "corners" as const, label: tx("tabs.corners"), icon: "corners" as const }]),
        ...(props.careerDrive ? [] : [{ id: "multiplayer" as const, label: tx("tabs.multiplayer"), icon: "multiplayer" as const }]),
        ...(leaderboardPanel ? [{ id: "leaderboard" as const, label: tx("tabs.lapTimes"), icon: "lapTimes" as const }] : []),
        // A bug report from where it happened: the car's place on the circuit and a picture of the scene go with it. The
        // title menu's name for the same form
        ...(props.reportFacts ? [{ id: "report" as const, label: tx("tabs.feedback"), icon: "feedback" as const }] : []),
      ] satisfies { id: Panel; label: string; icon: IconName }[],
    [leaderboardPanel, mpRace, career, props.careerDrive, conditionsPanel, props.reportFacts, tx]
  );
  // The race's field and rules, where this session has them to change: not a career round, and in practice not on a
  // hill climb (one car on the road at a time: there is no race to start)
  const raceRules = Boolean(props.onChangeRaceSetup) && (aiOpponents || mpRace || !getActivePointToPoint());
  // Practice with the switch to a race at hand: the rail offers the race itself
  const raceOffered = raceRules && !aiOpponents && !mpRace && Boolean(props.onToggleAiOpponents);
  const raceLabel = raceOffered ? tx("actions.raceTheAi") : tx("actions.raceSettings");
  // Race the AI / Race settings: the race's panel beside the rail, the cursor on its first row
  const openRace = useCallback(() => {
    flushSync(() => setPanel("race"));
    const root = rootRef.current;
    // Its first row, the field: a zone's usual entry would be the first switch that is set, further down
    const zone = root?.querySelector('[data-nav-zone="panel"]');
    const first = zone ? focusables(zone)[0] : undefined;
    if (first) first.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    else focusZone(root, "panel");
    // Below lg the panel sits under the rail: bring it up
    if (!window.matchMedia("(min-width: 64rem)").matches) {
      root?.querySelector('[data-nav-zone="panel"]')?.scrollIntoView({ block: "start" });
    }
  }, []);

  const restartKind = props.restartStart ?? (raceSetup ? raceStartKindOf(raceSetup) : "standing");
  const startWord = restartKind === "rolling" ? tx("actions.rollingStart") : tx("actions.standingStart");
  const actions: { id: string; use: PauseUse; label: string; detail?: string; highlight?: boolean; icon: IconName; run: () => void }[] = useMemo(
    () => [
      ...(canRestart
        ? [
            {
              id: "grid",
              use: "restart" as const,
              label: pendingRestart ? tx("actions.applyAndRestart") : aiOpponents || mpRace ? tx("actions.restartRace") : tx("actions.gridStart"),
              detail:
                career?.restartNote ??
                (ownAiRace ? (pendingRestart ? tx("actions.applyAndRestartDetail", { start: startWord }) : startWord) : undefined),
              highlight: pendingRestart,
              icon: "restart" as const,
              run: () => (restartAsks ? setAsking("restart") : restartAndResume(false)),
            },
          ]
        : []),
      ...(canFly
        ? [
            {
              id: "flying",
              use: "flying_lap" as const,
              label: tx("actions.flyingLap"),
              icon: "flyingLap" as const,
              run: () => restartAndResume(true),
            },
          ]
        : []),
      ...(props.rendererSwitch
        ? [
            {
              id: "renderer",
              use: "renderer" as const,
              label: props.rendererSwitch.toUltra ? tx("actions.switchToUltra") : tx("actions.leaveUltra"),
              detail: tx("actions.switchRestarts"),
              icon: "restart" as const,
              run: props.rendererSwitch.run,
            },
          ]
        : []),
      ...(onEndQualifying
        ? [
            {
              id: "endQualifying",
              use: "end_qualifying" as const,
              label: tx("actions.endQualifying"),
              detail: endingQualifying ? tx("actions.endingQualifying") : undefined,
              icon: "chequered" as const,
              run: endQualifyingAndResume,
            },
          ]
        : []),
      ...(raceRules
        ? [
            {
              id: "race",
              use: "race" as const,
              label: raceLabel,
              icon: "grid" as const,
              run: openRace,
            },
          ]
        : []),
      // The last online race's replay, kept until the next one (the lobby's Last race card has it too)
      ...(!mpRace && lastRaceReplay && !lastRaceReplay.otherCar
        ? [
            {
              id: "lastRace",
              use: "replay" as const,
              label: tx("actions.watchLastRace"),
              icon: "replay" as const,
              run: lastRaceReplay.onWatch,
            },
          ]
        : []),
      ...(!mpRace && onOpenReplay
        ? [
            {
              id: "replay",
              use: "replay" as const,
              label: tx("actions.watchReplay"),
              icon: "replay" as const,
              run: () => {
                onTogglePause();
                onOpenReplay();
              },
            },
          ]
        : []),
      // A headset's browser: one press into VR from the pause menu (the headset's own HUD panel takes over there)
      ...(displayPanel?.vrSupported && !displayPanel.vrActive
        ? [{ id: "vr", use: "vr" as const, label: tx("actions.enterVr"), icon: "vr" as const, run: displayPanel.onEnterVr }]
        : []),
      ...(onOpenControls
        ? [{ id: "settings", use: "settings" as const, label: tx("actions.settings"), icon: "settings" as const, run: onOpenControls }]
        : []),
      ...(onExitToTitle ? [{ id: "title", use: "main_menu" as const, label: tx("actions.mainMenu"), icon: "leave" as const, run: () => setAsking("quit") }] : []),
    ],
    [
      aiOpponents,
      mpRace,
      props.rendererSwitch,
      canRestart,
      restartAsks,
      canFly,
      career,
      ownAiRace,
      pendingRestart,
      startWord,
      restartAndResume,
      onEndQualifying,
      endingQualifying,
      endQualifyingAndResume,
      raceRules,
      raceLabel,
      openRace,
      onOpenReplay,
      lastRaceReplay,
      onTogglePause,
      onOpenControls,
      onExitToTitle,
      displayPanel,
      tx,
    ]
  );

  // A tab that went away while open (Corners when an online race starts) shows the Quick settings tab instead; so does
  // the race's panel once the session has no race rules to change
  const panel: Panel =
    chosenPanel === "race" ? (raceRules ? "race" : "settings") : tabs.some((t) => t.id === chosenPanel) ? chosenPanel : "settings";

  // A tab the player went to and stayed on a moment counts as used (not one passed on the way along the strip, nor the
  // tab the menu opens on until the player has been elsewhere)
  const openedOn = useRef(panel);
  const movedOff = useRef(false);
  useEffect(() => {
    if (panel !== openedOn.current) movedOff.current = true;
    if (panel === "race" || !movedOff.current) return;
    const id = window.setTimeout(() => notePauseUse(TAB_USE[panel]), 1500);
    return () => window.clearTimeout(id);
  }, [panel]);

  // Scrolled down a long panel, LB / RB or B still lands on a tab the player can see
  const focusActiveTab = () => {
    const tab = rootRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    tab?.focus({ preventScroll: true });
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Then the strip, whose scroll margin keeps the tab's ring clear of the top edge (the tab's own margin is lost to
    // the tab list it scrolls in)
    tab?.closest('[data-nav-zone="tabs"]')?.scrollIntoView({ block: "nearest" });
  };

  const selectTab = useCallback((next: Panel) => {
    setPanel(next);
    // Below lg the panel sits under the rail: bring the tabs to the top with the panel under them (the panel itself
    // at the top would push the focused tab off the screen)
    if (!window.matchMedia("(min-width: 64rem)").matches) {
      requestAnimationFrame(() => rootRef.current?.querySelector('[data-nav-zone="tabs"]')?.scrollIntoView({ block: "start" }));
    }
  }, []);

  const cycle = (step: number) => {
    const i = tabs.findIndex((t) => t.id === panel);
    // From the race's panel (no tab of its own): the first tab or the last
    const next = i < 0 ? tabs[step > 0 ? 0 : tabs.length - 1] : tabs[(i + step + tabs.length) % tabs.length];
    flushSync(() => setPanel(next.id));
    focusActiveTab();
  };

  const back = () => {
    const root = rootRef.current;
    if (focusInZone(root, "panel")) {
      // The race's panel was opened from the rail: back goes to its row there
      if (panel === "race") return void root?.querySelector<HTMLElement>('[data-nav-zone="rail"] [data-rail-id="race"]')?.focus();
      return void focusActiveTab();
    }
    if (focusInZone(root, "tabs")) return void focusZone(root, "rail");
    onTogglePause();
  };
  // Esc is the simulator's pause toggle; B steps back, Menu resumes
  useFocusNav(rootRef, {
    onBack: back,
    onStart: onTogglePause,
    onPrevTab: () => cycle(-1),
    onNextTab: () => cycle(1),
    keyboardBack: false,
    // The Garage's and the quick settings' rows have a reset each: Delete / X puts the row under the cursor back, and
    // the prompt bar says so
    rowReset: panel === "setup" || panel === "settings",
  });
  const rowResettable = useRowResettable(panel === "setup" || panel === "settings");
  // Up / down inside a panel follow reading order and never fall out to the rail
  usePanelReadingOrder(rootRef);

  const race = telemetry.race;
  const displayLap = useDisplayLap(telemetry);
  const place = trackInfo.city && trackInfo.city !== trackInfo.country ? `${trackInfo.city}, ${trackInfo.country}` : trackInfo.country;
  // The shoulder prompts show from `sm` up, as before
  const shoulder = (button: "lb" | "rb", key: string) => (
    <span className="hidden sm:inline-flex">{mode === "pad" ? <PadGlyph button={button} family={family} /> : <KeyCap>{key}</KeyCap>}</span>
  );

  const prompts: Prompt[] = [
    { action: "move", label: tx("prompts.move") },
    { action: "select", label: panel === "corners" ? tx("prompts.jumpThere") : tx("prompts.select") },
    ...(rowResettable ? [RESET_ROW_PROMPT] : []),
    { action: "tabs", label: tx("prompts.tabs") },
    ...(panel === "leaderboard" && leaderboardPanel?.remoteEnabled ? [{ action: "pages" as const, label: tx("prompts.page") }] : []),
    { action: "back", label: tx("prompts.back"), key: "Bksp" },
    { action: "start", label: tx("prompts.resume"), key: "Esc" },
  ];
  const phonePrompts = prompts.filter((p) => p.action !== "move" && p.action !== "tabs");

  // A prompt in the notification centre's bottom slot (a seat or stall tip waits for the pause) sits over the menu's
  // foot: the menu keeps clear of it, the slot's pill and its margin, while one shows. On a narrow screen the pill wraps
  // its actions under its words, about twice as tall
  const notices = useNotifications();
  const promptIds = notices.items
    .filter((n) => n.place === "bottom" && n.status === "shown")
    .map((n) => n.id)
    .join(" ");
  const promptBelow = promptIds !== "";
  const promptRoom = usePromptRoom(rootRef, promptIds);

  return (
    <div
      ref={rootRef}
      data-state={presence}
      className={cx(
        // The menu's own scrim (dim and blur) fades up with it, on its own surface
        "lc-menu-screen lc-ui-zoom lc-scrim-menu lc-motion-fade pointer-events-auto fixed inset-0 z-(--z-lc-shell) flex flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges] pt-[max(1.5rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))] sm:pr-[max(2.5rem,env(safe-area-inset-right))] sm:pl-[max(2.5rem,env(safe-area-inset-left))] short:pt-[max(0.75rem,env(safe-area-inset-top))]",
        promptBelow
          ? "pb-[max(6rem,calc(env(safe-area-inset-bottom)+5rem))] max-sm:pb-[max(9rem,calc(env(safe-area-inset-bottom)+8rem))]"
          : "pb-[max(1.125rem,env(safe-area-inset-bottom))]",
        // A phone on its side: the menu fits the screen, tighter side padding reclaims width, and each column scrolls on its own
        "pointer-coarse:short:overflow-hidden pointer-coarse:short:pr-[max(1rem,env(safe-area-inset-right))] pointer-coarse:short:pl-[max(1rem,env(safe-area-inset-left))]",
        props.covered && "lc-menu-covered",
      )}
      // Once measured, the prompt's own height in place of the guess above: a long one (a long language) wraps its words
      // too, even on a wide screen
      style={promptBelow && promptRoom !== null ? { paddingBottom: `calc(${promptRoom}px + 1rem)` } : undefined}
    >
      <div className="mx-auto flex w-full max-w-[1320px] flex-1 flex-col pointer-coarse:short:min-h-0">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-lc-line pb-4 short:pb-3 pointer-coarse:short:pb-2">
          <div className="flex min-w-0 flex-col gap-2.5 short:gap-1.5">
            <h2 className="lc-h1 text-lc-chalk">{trackInfo.name}</h2>
            {props.pauseNotice ? (
              <p role="alert" className="m-0 flex items-center gap-2 text-lc-ui font-semibold text-lc-caution">
                <Icon name="warning" />
                {props.pauseNotice}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <TrackQualityBadge track={trackInfo} size="sm" />
              <span className="lc-mono text-lc-caption font-semibold tracking-[0.04em] text-lc-fog">
                {place}
                <span aria-hidden className="mx-2 text-lc-dim">·</span>
                {raceClockText(race) !== null
                  ? `${tx("header.lap", { lap: displayLap })} · ${raceClockText(race)}`
                  : race?.totalLaps
                  ? tx("header.lapOf", { lap: displayLap, total: race.totalLaps })
                  : !race && getActivePointToPoint()
                    ? tx("header.run", { lap: displayLap })
                    : tx("header.lap", { lap: displayLap })}
                {race ? (
                  <>
                    <span aria-hidden className="mx-2 text-lc-dim">·</span>
                    <span className="text-lc-chalk">{tx("header.position", { position: race.position, field: race.fieldSize })}</span>
                  </>
                ) : null}
              </span>
              {mpRace ? <SessionBadge session="online" size="sm">{tx("header.online")}</SessionBadge> : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-x-5 gap-y-3">
            {/* A newer build is out: reloading from here ends what is under way, so it asks first */}
            <UpdateReady
              endsSession={mpRace ? tx("header.leavesRace") : props.lobby ? tx("header.leavesRoom") : tx("header.endsSession")}
            />
            {/* The phone's height goes to the menu: the logo is on the title screen */}
            <span className="contents pointer-coarse:short:hidden">
              <LibreCorsaLogo variant="compact" size="sm" />
            </span>
          </div>
        </header>

        <div className="mt-5 grid flex-1 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(240px,270px)_minmax(0,1fr)] short:mt-3 short:gap-4 pointer-coarse:short:mt-2 pointer-coarse:short:min-h-0 pointer-coarse:short:grid-cols-[minmax(196px,232px)_minmax(0,1fr)] pointer-coarse:short:items-stretch">
          <nav
            className="flex flex-col gap-0.5 pointer-coarse:short:min-h-0 pointer-coarse:short:overflow-y-auto pointer-coarse:short:overscroll-contain pointer-coarse:short:pb-2"
            data-nav-zone="rail"
            aria-label={tx("actions.label")}
          >
            <HeroAction
              id="resume"
              label={tx("actions.resume")}
              onClick={() => {
                notePauseUse("resume");
                onTogglePause();
              }}
              size="rail"
            />
            {actions.map((a) => (
              <RailRow
                key={a.id}
                id={a.id}
                label={a.label}
                detail={a.detail}
                icon={a.icon}
                onClick={() => {
                  notePauseUse(a.use);
                  a.run();
                }}
                // The race's panel open beside the rail: its row is the chosen one, as a tab would be
                chosen={a.id === "race" && panel === "race"}
                // An amber edge (and a faint fill away from the cursor, whose volt still wins) for the restart waiting
                className={a.highlight ? "my-1 inset-ring-2 inset-ring-lc-caution/75 not-focus:not-data-cursor:bg-lc-caution/12" : undefined}
              />
            ))}
            {career?.live ? <CareerPausePanel panel={career.live} className="mt-3 short:mt-2" /> : null}
          </nav>

          <div className="flex min-h-0 min-w-0 flex-col gap-3.5 pointer-coarse:short:overflow-y-auto pointer-coarse:short:overscroll-contain pointer-coarse:short:pb-2">
            {/* Up to eight sections on one row: the tabs share the width, their icons go in a window where only the
                labels fit, and a strip narrower still scrolls with its cut ends faded */}
            <Tabs
              aria-label={tx("tabs.label")}
              tabs={tabs.map((t) => ({ id: t.id, label: t.label, icon: <Icon name={t.icon} /> }))}
              value={panel}
              onChange={selectTab}
              prevPrompt={shoulder("lb", "Q")}
              nextPrompt={shoulder("rb", "E")}
              reselect
              squeeze
              panelId={panelId}
              className="scroll-mt-4 [&>[role=tablist]]:flex-1"
            />
            <section
              ref={panelRef}
              id={panelId}
              role="tabpanel"
              className="min-h-0 scroll-mt-4 pointer-coarse:short:shrink-0"
              data-nav-zone="panel"
              aria-label={panel === "race" ? raceLabel : tabs.find((t) => t.id === panel)?.label}
            >
              {/* A tab's content slides in from the side its tab is on (the race's panel, opened from the rail, from the
                  start), and the old one fades over it; the cursor stays where it was, or follows into the new content */}
              <ScreenTransition id={panel} index={tabs.findIndex((t) => t.id === panel)} direction="lateral">
                {panel === "settings" ? (
                  <div className="flex flex-col gap-3">
                    {props.perfReport ? <PerfReportCard report={props.perfReport} /> : null}
                    {props.settingsEnv ? (
                      <QuickSettings
                        env={props.settingsEnv}
                        cameraMode={props.cameraMode}
                        keyNames={props.keyNames}
                        onSelectCamera={props.onSelectCamera}
                        onToggleFreeCamera={props.onToggleFreeCamera}
                        onToggleTvCamera={props.onToggleTvCamera}
                        autopilot={telemetry.aiAutopilot}
                        onToggleAutopilot={props.onToggleAiAutopilot}
                        // Not on a phone, which always drives with the Phone HUD
                        hudLayout={Boolean(displayPanel) && !phoneScreen}
                        nowPlaying={props.nowPlaying}
                        onSkipTrack={props.onSkipTrack}
                        touchInput={Boolean(props.touchInput)}
                        onCalibrateTilt={props.onCalibrateTilt}
                        vrActive={displayPanel?.vrActive}
                        onOpenSettings={props.onOpenSettings}
                        onResume={onTogglePause}
                      />
                    ) : null}
                  </div>
                ) : null}
                {panel === "race" ? (
                  <div className="flex flex-col gap-3">
                    {pendingRestart ? (
                      <Card
                        role="status"
                        className="border-lc-caution/60"
                        title={tx("pending.title")}
                        description={tx("pending.body")}
                        action={
                          <>
                            {/* In the box, not the rail: the rail's row has no room for a tag beside its label */}
                            <Badge tone="warn" variant="solid" size="sm">
                              {tx("actions.pending")}
                            </Badge>
                            {/* Secondary: Resume stays the one volt action on the screen */}
                            <Button size="sm" variant="secondary" icon={<Icon name="restart" size="sm" />} onClick={() => setAsking("restart")}>
                              {tx("actions.applyAndRestart")}
                            </Button>
                          </>
                        }
                      />
                    ) : null}
                    <RaceRules
                      context="pause"
                      setup={raceSetup}
                      onChange={props.onChangeRaceSetup!}
                      aiSkill={props.aiSkill}
                      onChangeAiSkill={props.onChangeAiSkill}
                      aiOpponents={aiOpponents}
                      // An online race has no AI cars to add (the shell ignores the switch there too)
                      onToggleAiOpponents={mpRace ? undefined : props.onToggleAiOpponents}
                      // Opened from Race the AI: the race's rows are open and Start race is offered at once
                      setUp={raceOffered}
                      trackLengthM={getActiveTimedLengthM()}
                      autoGearbox={props.autoGearbox}
                    />
                  </div>
                ) : null}
                {panel === "conditions" && conditionsPanel ? (
                  <ConditionsPanel {...conditionsPanel} onOpenSettings={props.onOpenSettings} session />
                ) : null}
                {panel === "setup" ? <EngineersGarage {...props} onOpenSettings={props.onOpenSettings} /> : null}
                {panel === "corners" ? (
                  <CornersPanel
                    onSelect={(n) => {
                      props.onSelectTurn(n);
                      onTogglePause();
                    }}
                  />
                ) : null}
                {panel === "multiplayer" ? <MultiplayerPanel {...props} /> : null}
                {panel === "leaderboard" && leaderboardPanel ? <LeaderboardPanel {...leaderboardPanel} /> : null}
                {panel === "report" && props.reportFacts ? (
                  <RequestPanel
                    context={feedbackContextOf(trackInfo, carById(props.carId).title, props.settings)}
                    facts={() => props.reportFacts!(true)}
                    screenshot={props.captureScreen ? () => props.captureScreen!() : undefined}
                  />
                ) : null}
              </ScreenTransition>
            </section>
            {/* A phone on its side: the credits at the end of the panel's scroll, not under the screen's edge */}
            <div className="hidden pointer-coarse:short:block">
              <MadeBy trackSource={trackModelSource(trackInfo)} carId={props.carId} />
            </div>
          </div>
        </div>

        {/* Who made this circuit and this car, each with its Source button (the modder's donate link first): on
            touch screens too, where the key prompts below are hidden */}
        <div className="pointer-coarse:short:hidden">
          <MadeBy trackSource={trackModelSource(trackInfo)} carId={props.carId} />
        </div>

        {/* Touch screens have no keys to show: the footer comes back with a pad */}
        <footer className={`mt-5 flex items-center gap-3 border-t border-lc-line pt-3 short:mt-3 ${mode === "pad" ? "" : "pointer-coarse:hidden"}`}>
          <ShellPrompts prompts={prompts} phonePrompts={phonePrompts} />
        </footer>
      </div>

      {/* Esc or B closes either one with the game still paused; the next Esc resumes */}
      <ConfirmDialog
        open={asking === "restart"}
        title={tx("confirm.restartTitle")}
        confirmLabel={pendingRestart ? tx("actions.applyAndRestart") : tx("actions.restartRace")}
        cancelLabel={tx("confirm.keepDriving")}
        icon={<Icon name="restart" size="lg" />}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          setAsking(null);
          restartAndResume(false);
        }}
      >
        {mpRace ? tx("confirm.restartBodyOnline") : pendingRestart ? tx("confirm.restartBodyApply") : tx("confirm.restartBody")}
        {/* A career round's restart spends a mulligan: how many are left */}
        {career?.restartNote ? ` ${career.restartNote}` : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === "quit"}
        title={tx("confirm.quitTitle")}
        confirmLabel={tx("confirm.quit")}
        cancelLabel={tx("confirm.keepDriving")}
        icon={<Icon name="leave" size="lg" />}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          quitting.current = true;
          setAsking(null);
          onExitToTitle?.();
        }}
      >
        {mpRace ? tx("header.leavesRace") : props.lobby ? tx("header.leavesRoom") : tx("header.endsSession")}
      </ConfirmDialog>
    </div>
  );
};

const cornerName = (name: string) => name.replace(/^Turn \d+\s*[—-]\s*/, "");

/** The active circuit's outline, start line and corner positions, fitted to an SVG viewBox */
function buildCornerMap() {
  const track = getTrackData();
  // A hill climb's road is open: no closing stretch (its dead zone has no road), as the minimap draws it
  const p2p = track.pointToPoint;
  const samples = p2p ? track.samples.filter((s) => !inDeadZone(p2p, s.s)) : track.samples;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const s of samples) {
    if (s.position.x < minX) minX = s.position.x;
    if (s.position.x > maxX) maxX = s.position.x;
    if (s.position.z < minZ) minZ = s.position.z;
    if (s.position.z > maxZ) maxZ = s.position.z;
  }
  const pad = 48;
  const scale = 704 / Math.max(maxX - minX, maxZ - minZ, 1);
  const width = (maxX - minX) * scale + pad * 2;
  const height = (maxZ - minZ) * scale + pad * 2;
  const pt = (x: number, z: number) => ({ x: (x - minX) * scale + pad, y: (z - minZ) * scale + pad });

  let d = "";
  for (let i = 0; i < samples.length; i += 2) {
    const p = pt(samples[i].position.x, samples[i].position.z);
    // A gap in the road (the dead zone's edges) starts a new stroke rather than a line across it
    const jump = i > 0 && !!p2p && Math.abs(samples[i].s - samples[i - 2].s) > 30;
    d += `${i === 0 || jump ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
  }
  if (!p2p) d += "Z";

  // Start / finish: a short bar across the track, perpendicular to the direction of travel
  const sf = track.getSampleAtDistance(0);
  const sfPt = pt(sf.position.x, sf.position.z);
  const tl = Math.hypot(sf.tangent.x, sf.tangent.z) || 1;
  const nx = -sf.tangent.z / tl;
  const ny = sf.tangent.x / tl;

  const turns = TURN_METADATA.map((t) => {
    const s = track.getSampleAtDistance(t.sApprox);
    return { number: t.number, ...pt(s.position.x, s.position.z) };
  });

  return {
    viewBox: `0 0 ${width.toFixed(0)} ${height.toFixed(0)}`,
    d,
    startLine: { x1: sfPt.x - nx * 28, y1: sfPt.y - ny * 28, x2: sfPt.x + nx * 28, y2: sfPt.y + ny * 28 },
    turns,
  };
}

const CornersPanel: React.FC<{ onSelect: (turn: number) => void }> = ({ onSelect }) => {
  const map = useMemo(buildCornerMap, []);
  const units = useUnits();
  const speedUnit = SPEED_LABEL[units.speed];
  // The corner under the pointer, else the focused one, lit on the map (kept apart, so leaving one row with the pointer
  // falls back to the focused row instead of clearing)
  const [hover, setHover] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const hot = hover ?? focused;
  const hotTurn = hot == null ? undefined : TURN_METADATA.find((t) => t.number === hot);
  const hotPoint = hot == null ? undefined : map.turns.find((t) => t.number === hot);
  const tx = useTranslations("hud.pauseMenu.corners");

  return (
    <Card title={tx("title")}>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-3.5">
        <div className="flex min-w-0 flex-col gap-2.5">
          <svg
            viewBox={map.viewBox}
            role="img"
            aria-label={tx("mapLabel", { count: TURN_METADATA.length })}
            className="hidden h-auto max-h-[400px] w-full sm:block short:max-h-[200px]"
          >
            <path d={map.d} fill="none" stroke="var(--color-lc-carbon)" strokeWidth={46} strokeLinejoin="round" />
            <path d={map.d} fill="none" stroke="var(--color-lc-keyline)" strokeWidth={10} strokeLinejoin="round" />
            <line {...map.startLine} stroke="var(--color-lc-chalk)" strokeWidth={8} />
            <g className="lc-mono" fontSize={20} fontWeight={800} textAnchor="middle">
              {map.turns.map((t) =>
                t.number === hot ? null : (
                  <g key={t.number}>
                    <circle cx={t.x} cy={t.y} r={22} fill="var(--color-lc-carbon)" stroke="var(--color-lc-dim)" strokeWidth={3} />
                    <text x={t.x} y={t.y + 7} fill="var(--color-lc-chalk)">
                      {t.number}
                    </text>
                  </g>
                )
              )}
              {/* The corner under the cursor wears the cursor's volt */}
              {hotPoint ? (
                <g>
                  <circle cx={hotPoint.x} cy={hotPoint.y} r={40} fill="var(--color-lc-volt)" opacity={0.22} />
                  <circle cx={hotPoint.x} cy={hotPoint.y} r={26} fill="var(--color-lc-volt)" stroke="var(--color-lc-void)" strokeWidth={4} />
                  <text x={hotPoint.x} y={hotPoint.y + 7} fill="var(--color-lc-void)">
                    {hotPoint.number}
                  </text>
                </g>
              ) : null}
            </g>
          </svg>
          <div className="hidden min-h-11 items-center gap-3 sm:flex">
            {hotTurn ? (
              <>
                {/* ui-allow: text-arbitrary a display numeral sized to its line; the roles step from 18 px (h3) to 34 (h2) */}
                <span className="lc-disp shrink-0 text-[24px] text-lc-chalk">{tx("turn", { turn: hotTurn.number })}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="lc-row-label truncate">{cornerName(hotTurn.name)}</span>
                  <span className="lc-hint truncate">{tx("detail", { complex: hotTurn.complexName, sector: hotTurn.sector })}</span>
                </span>
              </>
            ) : (
              <span className="lc-hint">{tx("pick")}</span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 content-start gap-1.5 min-[420px]:grid-cols-2">
          {TURN_METADATA.map((t) => {
            const apex = Math.round(speedIn(t.apexSpeedKmh, units.speed));
            return (
              <button
                key={t.number}
                type="button"
                onClick={() => onSelect(t.number)}
                onPointerEnter={(e) => {
                  setHover(t.number);
                  focusOnHover(e);
                }}
                onPointerLeave={() => setHover((h) => (h === t.number ? null : h))}
                onFocus={() => setFocused(t.number)}
                onBlur={() => setFocused((f) => (f === t.number ? null : f))}
                // Its name and complex: in the line under the map for the corner under the cursor (in the row itself on a
                // phone), and in its spoken name
                aria-label={tx("rowLabel", { turn: t.number, name: cornerName(t.name), complex: t.complexName, apex, unit: speedUnit, gear: t.gear })}
                className={cx(
                  "group grid min-h-11 cursor-pointer grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-lc-row bg-lc-well px-3 py-1 text-start text-lc-chalk inset-ring inset-ring-lc-line",
                  MOTION,
                  HOVER_PILL,
                  PRESSED_PILL,
                  CURSOR_PILL,
                )}
              >
                {/* ui-allow: text-arbitrary a display numeral sized to its row; the roles step from 18 px (h3) to 34 (h2) */}
                <span className="lc-disp text-[20px]">{tx("turn", { turn: t.number })}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="lc-data text-lc-ui-sm">
                    {apex}
                    <span className="lc-hint font-normal text-lc-slate group-focus:text-lc-void/70"> {speedUnit}</span>
                  </span>
                  <span className="truncate text-lc-micro text-lc-slate group-focus:text-lc-void/70 sm:hidden">{cornerName(t.name)}</span>
                </span>
                <span className="lc-hint text-lc-slate group-focus:text-lc-void/70">
                  {tx.rich("gear", { gear: t.gear, n: (chunks) => <span className="lc-data text-lc-ui-sm text-lc-chalk group-focus:text-lc-void">{chunks}</span> })}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Card>
  );
};
