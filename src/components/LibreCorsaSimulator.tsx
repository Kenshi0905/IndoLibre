"use client";

import { careerStartPending, useCareerDrive } from "@/components/career/useCareerDrive";
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { t as tr } from "@/i18n/runtime";
import { sendReport } from "@/lib/net/report-client";
import type { ReportProps } from "@/components/hud/ReportDriverDialog";
import { ACTIVE_TRACK_ID, DEFAULT_TRACK_ID, TURN_METADATA, getActivePointToPoint, getActiveTrackData, resolveLivery } from "@/lib/track-data";
import { FfbPairPrompt } from "@/components/hud/FfbPairPrompt";
import { DualSensePairPrompt } from "@/components/hud/DualSensePairPrompt";
import { FfbBrowserNotice } from "@/components/hud/FfbBrowserNotice";
import { OverheadNameplates } from "@/components/hud/OverheadNameplates";
import type { OverheadNameplatesSink } from "@/lib/render/overhead-nameplates";
import { carTyreCompounds, isVehicleModelId, vehicleModelsFor } from "@/lib/cars/vehicle-models";
import { CARS, carById, carClass, carForVehicle, carsForClassRule, isCarId, listedVehiclesForClassRule, type CarId } from "@/lib/cars/car-registry";
import { parseModContentId } from "@/lib/mods/mod-manifest";
import { alignGhostToTrack } from "@/lib/sim/ghost-align";
import { carPhysics, carTakesPhysicsSwitch, subscribeF1ModPhysics } from "@/lib/cars/f1-mod-physics";
import { type ChassisSetup, DEFAULT_CHASSIS_SETUP, saveChassisSetup } from "@/lib/sim/car-setup";
import { TrackEnvironment } from "@/lib/sim/track-environment";
import { presetChosen } from "@/lib/sim/player-aids";
import { installErrorLog } from "@/lib/diagnostics/error-log";
import { collectReportFacts } from "@/lib/diagnostics/report-facts";
import type { ReportFacts } from "@/lib/diagnostics/report-details";
import { carMaker, circuitMaker } from "@/lib/modders";
import { isStoreBuild } from "@/lib/store-mode";
import { isRegular, markShown, markThanked, OWN_KEY, OWN_MAKER, promptFor, readPromptState, recordDriveDay, writePromptState, type PromptItem } from "@/lib/support-prompt";
import { cardModders, offerCard, type CardModder } from "@/lib/support-card";
import { askSupporter, cardStorage, type SupportCardOffer } from "@/components/support/SupportCard";
import { withBasePath } from "@/lib/base-path";
import {
  getMultiplayerManager,
  isVehicleAllowed,
  isVehicleRestricted,
  vehicleClassOf,
  type CarClassRule,
  type LobbySettings,
  type LobbyState,
  type PeerNetStats,
  type RaceStartInfo,
  type RoomSessionInfo,
  type ScheduledRaceStatus,
  type VehicleRule,
} from "@/lib/sim/multiplayer-sync";
import { boardStateOf, watchOnlineConfig, type BoardState } from "@/lib/net/online-config";
import type { ScheduledRaceInfo } from "@/lib/net/race-results";
import { DEFAULT_RACE_SLOT_S, RACE_COUNTDOWN_MS } from "@/lib/net/race-schedule";
import { RaceRulesBanner } from "@/components/hud/RaceRulesBadges";
import { CalibrationChip } from "@/components/hud/CalibrationChip";
import { weeklyRaceTerms } from "@/lib/sim/session-race-setup";
import { MultiplayerRace, watchesMpRace } from "@/lib/sim/race-session";
import { buildResultsFile } from "@/lib/net/results-export";
import { entryFields, type Entry } from "@/lib/net/entry-list";
import type { ResultsExporter } from "@/components/hud/ResultsExportDialog";
import type { RaceDirectorProps } from "@/components/hud/RaceDirectorDialog";
import { pageBuild } from "@/lib/build-id";
import { PHYSICS_VERSION } from "@/lib/sim/lap-types";
import { GhostPlayer } from "@/lib/sim/lap-recorder";
import { currentBoardBase, lapBoardClass, lapConditionsNow, lapGoesOnBoards, lapHasModContent, lapModCar, UNNAMED_MOD_CAR, type LapConditions, type LapRecording, type LapSummaryData, type LeaderboardEntry } from "@/lib/sim/lap-types";
import { WALL_HIT_OFF_BOARDS } from "@/lib/sim/wall-hit";
import { exportLapFile, importLapFile, listBestLaps, loadBestLap, loadLatestLap, saveBestLapIfFaster, saveLatestLap } from "@/lib/sim/ghost-store";
import { recordDrivingTime, recordLapDistance } from "@/lib/sim/driver-stats";
import { sectorSplitsFromSamples, selectCarBestLap, type SessionLapEntry } from "@/lib/sim/lap-analysis";
import {
  boardKeyOf,
  boardStatusOf,
  fetchRemoteBoard,
  fetchRemoteGhost,
  lapToEntry,
  loadBoardBest,
  loadChallengeBest,
  localLeaderboard,
  lookupDriverByKey,
  renameOnBoard,
  saveBoardMiss,
  MOD_LAP,
  type SubmitResult,
} from "@/lib/net/leaderboard";
import { boardWords } from "@/lib/net/board-words";
import { challengeOf, flushQueuedLaps, postLap, type PostedBy } from "@/lib/net/board-queue";
import { takeNewMadeUpName } from "@/lib/net/made-up-name";
import { applyImportedDriverIdentity, exportDriverKeyFile, exportProfileFile, importDriverKeyFile, resolveImportedDriverName } from "@/lib/net/driver-key";
import {
  MIDDLE_GEAR_CHALLENGE,
  challengeAt,
  challengeById,
  isPermanentChallenge,
  isPermanentChallengeId,
  timeTrialEventById,
  type TimeTrialEvent,
} from "@/lib/net/weekly-challenge";
import { countUsageLap, useUsageCounter } from "@/lib/net/use-usage-counter"; // polish:E
import { timeTrialRulesFor, type TimeTrialRules } from "@/lib/sim/time-trial";
import { timeTrialLockOf } from "@/lib/sim/time-trial-lock";
import { careerOverlay, holdDriveRules, holdRulesOverlay, overlayAfterOwnEdit, scheduledEntryOverlay, scheduledRaceOverlay, trialOverlay, withRulesOverlay, type RulesOverlay } from "@/lib/sim/session-rules";
import { holdRoomRacingLine, racingLineHeld, roomRacingLineRule, withRoomRacingLine } from "@/lib/sim/room-racing-line";
import { enterRaceConditions, scheduledRaceRules, type RaceRulesSummary } from "@/lib/sim/race-entry";
import { withRaceAids } from "@/lib/sim/race-aids";
import { leavesRaceQueue } from "@/lib/sim/race-queue";
import { useRaceQueue } from "@/components/race-queue/useRaceQueue";
import { raceSetupLock } from "@/lib/sim/race-fixed-setup";
import { challengeTarget, type ChallengeTarget } from "@/lib/net/challenge-target";
import { TRIAL_BOARD_OFF, targetAfterUpload, trialLapMiss, trialLapSkipped, trialOfLap, trialUploadOf, type TrialUploadState } from "@/lib/net/challenge-upload";
import { flyingLapKeyLabel } from "@/lib/input/flying-lap-key";
import { isTouchDevice, resetTouchInput } from "@/lib/input/touch-input";
import { parseTiltZero } from "@/lib/input/tilt-steer";
import { isFatalHidStatus } from "@/lib/input/webhid-ffb";
import { SIM_REALISM_FLAGS, type SimRealism } from "@/lib/sim/sim-realism";
import { applyConditionsChoice, effectiveConditions, resolveTimeOfDay, type RoomConditionsOverride, type SessionConditions } from "@/lib/sim/weather";
import { getTrackInfo, LISTED_TRACKS, trackDefaultTimeOfDay, TRACKS } from "@/lib/track-registry";
import { roomTrackStatus } from "@/lib/mods/room-content";
import { isRoomAiId, roomAiCapFor, type StewardCall } from "@/lib/net/wire";
import { racePresenceOf, raceRosterOf } from "@/lib/sim/room-ai-roster";
import type { RaceKind } from "@/lib/sim/race-history";
import { requestShellSync } from "@/lib/service-worker";
import { loadStreamerMode, roomFromUrl, stripInviteRoomFromUrl } from "@/lib/net/invite-room";
import { inviteJoinsAtOnce } from "@/lib/net/invite-join";
import { shouldAskMpName } from "@/lib/settings/mp-name-prompt";
import { isBroadcastFeed } from "@/lib/net/broadcast-feed";
import { BroadcastCard, type BroadcastResult } from "./hud/BroadcastCard";
import { hasDriveLink, takeCareerLink, takeDriveLink } from "@/lib/home/drive-link";
import { CAMERA_MODES, DEFAULT_DRIVING_CAMERA, nextCameraMode } from "@/lib/render/camera-modes";
import { clampTyreSetup, saveTyreSetup } from "@/lib/sim/tyre-setup";
import { garageTunerFrom, resolveSetupForCar, summarizeSharedSetup } from "@/lib/sim/setup-share";
import { LoadingScreen } from "@/components/menu/LoadingScreen";
import { padPressTracker } from "@/components/menu/useMenuNav";
import { enterFullscreenOnTouch } from "@/lib/install-app";
import { TitleMenu, resumeTitleOnRace } from "@/components/menu/TitleMenu";
import type { ShowroomState } from "@/lib/render/showroom-camera";
import { useUpdateAutoReload } from "@/components/menu/UpdateReady";
import { carBoardTag } from "@/components/menu/menu-content-ui";
import type { WizardMode, WizardStepId } from "@/components/menu/FirstRunWizard";
import type { SettingsCategory } from "@/components/settings/SettingsScreen";
import type { RendererStatus, SettingsEnv } from "@/components/settings/env";
import { applyInterfaceSettings } from "@/lib/settings/ui-prefs";
import { keyLabel, padButtonLabel, pressPedalText } from "@/lib/input/bindings";
import { neutralWords } from "@/lib/input/neutral-control";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import {
  autoConfigureWheel,
  browserAxesByUsage,
  connectedPads,
  DocumentedPedalBinder,
  inputWithWheel,
  PEDAL_TARGETS,
} from "@/lib/input/device-input";
import { armFirstInputUnlock, canUnlockNow, pageActivation } from "@/lib/audio/first-input-unlock";
import { dualSenseHid } from "@/lib/input/webhid-dualsense";
import { dualShock4Hid } from "@/lib/input/webhid-dualshock4";
import { webHidFfb, wheelFfb } from "@/lib/input/wheel-ffb";
import { nameProblem } from "@/lib/net/name-filter";
import { loadCarChoice, saveCarChoice } from "@/lib/settings/car-choice";
import { clampFov, codeFromName, confirmDriverProfileName, DEFAULT_PLAYER_SETTINGS, loadOnboarded, loadPlayerSettings, loadRumble, needsDriverNamePrompt, parsePlayerSettings, pushLibraryRecent, saveOnboarded, toggleLibraryFavorite, type LibraryKind, sanitizeDriverName, savePlayerSettings, saveRumble, type BoardWidgetMode, type PlayerSettings } from "@/lib/settings/player-settings";
import { signalBoardLap } from "@/components/hud/board-data";
import type { AeroSetupPreset, AssistPreset, CameraMode, LiveTunerPatch, LiveryConfig, PitStrategyState, RaceResultEntry, RaceStatus, TireCompound, TyreSetup, VehicleModelId } from "@/types/f1";
import { backToLobbyAfterKeptReplay } from "@/lib/sim/replay-buffer";
import { aiFieldOf, autoCompoundFor, DEFAULT_AERO_PRESET, DriveSession, idleDriveSnapshot, mpRaceOf, WebGLUnavailableError, type AppPhase, type RunResetReason, type SessionRace } from "@/lib/drive-session";
import { prepareWebGPURenderer, rendererFor, rendererOverride, wantsHdrOutput, webgpuHeldBackInFirefox, type PreparedRenderer, type RendererRequest } from "@/lib/render/webgpu-renderer";
import { probeWebGPU } from "@/lib/render/webgpu-support";
import { noteUsageRecovery } from "@/lib/net/usage-render";
import { mobileClassGpu } from "@/lib/vr/headset";
import { notify } from "@/components/ui/notifications";
import type { NotificationOver } from "@/components/ui/NotificationCentre";
import { ShellNotificationCentre, SoundOnInputPrompt, wrapping } from "@/components/ShellNotifications";
import { UiSound } from "@/components/ui/sound/UiSound";
import { GpuLostNotice } from "@/components/menu/GpuLostNotice";
import { BrowserAdviceNotice } from "@/components/menu/BrowserAdviceNotice";
import { markAdviceSaid } from "@/lib/render/browser-advice";
import { noteLoadMilestone, noteShell, noteSimulatorMounted } from "@/lib/render/load-profiler";
import { NowPlayingToast } from "@/components/hud/NowPlayingToast";
import { useQualityNotice } from "@/components/hud/QualityNotice";
import {
  browserStore,
  clearWebGPUFailure,
  finishTrackLoad,
  lostRecently,
  probeRenderer,
  readWebGPUFailure,
  recordWebGPUFailure,
  settleLoss,
  takeWebGPUFailureNotice,
} from "@/lib/render/gpu-health";
import { raceStartKindOf, startAiRace, type RaceSetup } from "@/lib/sim/race-setup";
import type { PodiumUi } from "@/lib/render/podium-shot";
import { idleShowUi } from "@/lib/render/pre-race-show";
import { useRaceHistory } from "@/components/hud/useRaceHistory";
import { isNudgeView, markSeatHintSeen, nudgeOf, seatHintSeen, stepNudge, type CameraNudge, type NudgeView } from "@/lib/settings/camera-nudges";
import { dashViewFovDeg } from "@/lib/render/onboard-views";
import { SeatPanel } from "@/components/hud/SeatPanel";
import { TripleScreenPrompt } from "@/components/hud/TripleScreenPrompt";
import { markSeatPromptSeen, SeatPrompt, seatKeyLabel } from "@/components/hud/SeatPrompt";
import { StallPrompt } from "@/components/hud/StallPrompt";
import { centreFrame, setUiFrame, UI_FRAME_ID, ultrawideFrame, type UiFrame } from "@/lib/display/ui-frame";
import { physicalVerticalFovDeg, screenRig, tripleFits } from "@/lib/display/screen-layout";
import { accountActions, getAccountState, useAccountState } from "@/lib/account/account-store";

let telemetryHudModule: Promise<{ default: typeof import("@/components/F1TelemetryHud").F1TelemetryHud }> | null = null;
/** Loads the driving HUD chunk once; warmed in idle time on the title screen so entering driving has no wait */
const loadTelemetryHud = () =>
  (telemetryHudModule ??= import("@/components/F1TelemetryHud").then((m) => ({ default: m.F1TelemetryHud })));
const F1TelemetryHud = lazy(loadTelemetryHud);
const CareerScreen = lazy(() => import("@/components/career/CareerScreen").then((m) => ({ default: m.CareerScreen })));
const SettingsScreen = lazy(() => import("@/components/settings/SettingsScreen").then((m) => ({ default: m.SettingsScreen })));
const FirstRunWizard = lazy(() => import("@/components/menu/FirstRunWizard").then((m) => ({ default: m.FirstRunWizard })));
const LapTelemetryModal = lazy(() => import("@/components/hud/LapTelemetryModal").then((m) => ({ default: m.LapTelemetryModal })));

const DEFAULT_ASSIST_PRESET: AssistPreset = DEFAULT_PLAYER_SETTINGS.assistPreset;
/** A lap record's car: records are per vehicle model, named after its first car */
// The rigid-body model's board holds the laps of every ported F1 car on it, and the model has no car of its own
/**
 * A room race as the race history keeps it: a room race, or an AI race when every rival on the grid was a room's AI
 * driver (a host alone with them wins no room race). From the race's own status, the snapshot its results come in
 */
function roomRaceKind(race: RaceStatus | undefined): RaceKind {
  return race?.aiRivalsOnly ? "ai_race" : "room_race";
}

const vehicleLabel = (id: string) =>
  id === "f12026-car" ? tr("game.simulator.formulaTeamCars") : isVehicleModelId(id) ? carForVehicle(id).title : id;
/**
 * The name a mod car's saved laps are listed under (lap-types.ts `lapModCar`): the car's own while its package is
 * installed, else its id in the package. A lap saved before laps named their mod car is the vehicle model's car's name,
 * marked as a mod car's
 */
const modCarLabel = (modCar: string, vehicle: VehicleModelId): string =>
  modCar === UNNAMED_MOD_CAR
    ? tr("game.simulator.unnamedModCar", { car: vehicleLabel(vehicle) })
    : isCarId(modCar)
      ? carById(modCar).title
      : (parseModContentId(modCar)?.localId ?? modCar);
/** Every personal best in this browser (Lap times switches circuit and car without reloading the scene) */
const loadAllLocalLaps = () => listBestLaps().then((laps) => laps.map((lap) => lapToEntry(lap, "local")));
/** The place an upload's answer gives the lap on its board (and on the week's challenge); null when it failed or said none */
const placeOf = (res: SubmitResult): { rank: number; total: number | null; challengeRank: number | null } | null =>
  res.ok && res.rank !== undefined ? { rank: res.rank, total: res.total ?? null, challengeRank: res.eventRank ?? null } : null;
/** The car a week's challenge or its races are driven in: the one it names when this copy lists it, else the vehicle's */
const weekCar = (rules: { vehicle: VehicleModelId; car?: string }) => CARS.find((c) => c.id === rules.car && c.physics === rules.vehicle) ?? carForVehicle(rules.vehicle);
/** A race's circuit, car and laps: a scheduled race's as its server said them (race-results.ts ScheduledRaceInfo) */
type RaceSpec = Pick<ScheduledRaceInfo, "trackId" | "vehicle" | "car" | "laps" | "raceMinutes" | "fixedSetup">;
/** The scheduled race being joined, as the Races card had it from the server, until its own welcome says it */
let joiningRace: Pick<ScheduledRaceInfo, "trackId" | "vehicle" | "car" | "week" | "fixedSetup"> | null = null;
/** A scheduled race's rules (race-entry.ts), at its circuit's own time of day where it has one (a night race) */
const raceRulesOf = (race: Pick<ScheduledRaceInfo, "trackId" | "week" | "fixedSetup"> | null | undefined): RaceRulesSummary =>
  scheduledRaceRules(race, Date.now(), race ? trackDefaultTimeOfDay(race.trackId) : undefined);
/**
 * The car to take for a race in `vehicle`: in a scheduled race the one its server named (the race's `car`), the
 * vehicle's in any other. Never worked out from this device's clock
 */
const raceCarFor = (vehicle: VehicleModelId, scheduled: boolean) => {
  const race = scheduled ? (getMultiplayerManager().scheduledRace ?? joiningRace) : null;
  return race && race.vehicle === vehicle ? weekCar(race) : carForVehicle(vehicle);
};
/**
 * The car to take for a room's rule: null when the one driven is allowed, else the race's one car or the first listed
 * car the class lets in (null too when this copy lists none)
 */
const roomCarSwitch = (rule: { vehicle?: VehicleModelId; carClass: CarClassRule }, current: VehicleModelId): VehicleModelId | null => {
  if (rule.vehicle) return current === rule.vehicle ? null : rule.vehicle;
  if (vehicleModelsFor(rule.carClass).includes(current)) return null;
  return listedVehiclesForClassRule(rule.carClass)[0] ?? null;
};
/**
 * The game's own car to race in place of a mod car, or null when the car may race: the others see a car by its
 * vehicle model only, so no mod car runs in a scheduled race (an official result), and none with physics of its own
 * runs in any room
 */
const modCarSwap = (car: CarId, scheduled: boolean): CarId | null => {
  const def = carById(car);
  return def.mod && (scheduled || def.simProfile) ? raceCarFor(def.physics, scheduled).id : null;
};
/**
 * The mod car whose laps a car keeps (lap-types.ts `lapModCar`): a mod car's own id, null for the game's own cars. A mod
 * car shares its vehicle model's id, so its saved bests, latest lap and ghost are found by this too
 */
const lapModCarOf = (car: CarId): string | null => (carById(car).mod ? car : null);
/** Human-readable name for a room's car class or spec vehicle lock */
const vehicleRuleLabel = (rule: VehicleRule): string => {
  if (rule.vehicle) return vehicleLabel(rule.vehicle);
  return rule.carClass === "any" ? tr("hud.multiplayerPanel.anyCar") : carClass(rule.carClass).title;
};
/** The listed cars a room's class rule lets in, as the lobby offers them */
const classCars = (rule: CarClassRule) => carsForClassRule(rule).map((c) => ({ id: c.id, title: c.title }));
/** The lap card's upload state for a board answer: sent, nothing to show, waiting for the board, or turned down */
const cardStateOf = (res: SubmitResult, quietNotFaster: boolean): "idle" | "sent" | "error" | "waiting" =>
  res.ok ? "sent" : res.notFaster && quietNotFaster ? "idle" : res.unreachable ? "waiting" : "error";
// A lap on a circuit this build no longer lists keeps its id as its name (getTrackInfo would name it after another)
const trackNameOf = (id: string) => TRACKS.find((t) => t.id === id)?.name ?? id;
/** A circuit's name for the weekly challenge and its races, with the layout when the venue has more than one */
const challengeTrackName = (id: string) => {
  const t = getTrackInfo(id);
  return TRACKS.some((o) => o.id !== t.id && o.name === t.name) ? `${t.name} · ${t.layout}` : t.name;
};
/** Every listed circuit for the online board's picker, by name (the panel puts the loaded one first) */
const BOARD_CIRCUITS = LISTED_TRACKS.map((t) => ({ id: t.id, label: challengeTrackName(t.id) })).sort((a, b) => a.label.localeCompare(b.label));
/** The snapshot store before the session exists: nothing to subscribe to */
const noSubscribe = () => () => {};

// The bug report's error log starts with the game's page, before anything on it can fail
installErrorLog();
// polish:B the podium shot's view before the drive exists
const IDLE_PODIUM: PodiumUi = { stage: "idle", rows: [] };
const idlePodium = () => IDLE_PODIUM;
const idleShow = () => idleShowUi;
const noShowTime = () => 0;
/** A race the host started before this circuit was loaded (or on another one): picked up once the scene has loaded */
/** A career round's car and lap are its own: the pause menu's car picker and corner jumps do nothing in one */
const noCarChange = () => {};
const noTurnJump = () => {};
let pendingRaceStart: RaceStartInfo | null = null;
/** Private-room qualifying started before this circuit loaded (or while on another circuit) */
let pendingQualifying: { id: string; trackId: string } | null = null;
/**
 * The weekly challenge to go out on once its circuit has loaded (asked for from another circuit's menu): its id, and
 * whether as a race against the AI (a scheduled race nobody else entered) rather than practice
 */
let pendingChallenge: { id: string; race: RaceSpec | null } | null = null;
/** The grid's rules banner stays at least this long (ms), however late the car got to the grid */
const GRID_RULES_MIN_MS = 6000;
/**
 * An older build kept the player's own assists, realism and weather here while a challenge, a scheduled race or a
 * career round had its own written into the saved settings, and put them back on leaving. A tab closed mid-drive on that
 * build left them behind: the first start of this one puts them back (`takeLegacyOwnRules`). Nothing writes the key now:
 * a drive's rules lie over the saved settings for the drive only (session-rules.ts)
 */
const OWN_RULES_KEY = "librecorsa.ownRules";
/** The player's own rules a closed tab of an older build left in storage, and forgets them */
function takeLegacyOwnRules(): Pick<PlayerSettings, "assistPreset" | "realism" | "conditions"> | null {
  try {
    const raw = localStorage.getItem(OWN_RULES_KEY);
    if (raw === null) return null;
    localStorage.removeItem(OWN_RULES_KEY);
    return JSON.parse(raw) as Pick<PlayerSettings, "assistPreset" | "realism" | "conditions"> | null;
  } catch {
    // Unreadable: nothing to put back
    return null;
  }
}
/** The circuit the simulator was last mounted on: a host's room follows the next circuit's own time of day from it */
let lastMountedTrackId: string | null = null;

export interface LibreCorsaSimulatorProps {
  /** Active circuit (already set with `setActiveTrack`; the gate remounts this component on a change) */
  trackId?: string;
  /** Title menu circuit picker */
  /** Switches circuit: settles once the load lands (the scene remounts) or fails (the old circuit stays) */
  /** `remember: false`: the circuit is for this drive only (a career round), not the one the game opens on next */
  onSelectTrack?: (id: string, opts?: { remember?: boolean }) => void | Promise<void>;
  /** Mounts the circuit again from scratch (a new canvas and WebGL context), after the GPU context was lost */
  onRestart?: () => void;
}

export const LibreCorsaSimulator: React.FC<LibreCorsaSimulatorProps> = ({ trackId = DEFAULT_TRACK_ID, onSelectTrack, onRestart }) => {
  const tx = useTranslations("game.simulator");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nameplatesRef = useRef<OverheadNameplatesSink | null>(null);
  /** The drive on the mounted circuit: the scene, the car and the frame loop (created once the container exists) */
  const [session, setSession] = useState<DriveSession | null>(null);
  const sessionRef = useRef<DriveSession | null>(null);
  sessionRef.current = session;
  /** The browser gave this page no WebGL context: only a page reload (or a browser restart) can bring it back */
  const [webglRefused, setWebglRefused] = useState(false);

  const track = useMemo(() => getActiveTrackData(1200), []);
  /** The chosen car, and the vehicle model it drives on */
  const [carId, setCarId] = useState<CarId>(loadCarChoice);
  const carIdRef = useRef(carId);
  const [vehicleModel, setVehicleModel] = useState<VehicleModelId>(() => carPhysics(carId));
  const vehicleModelRef = useRef(vehicleModel);
  /** The kind of session on track (practice, an AI race or an online race), for the menus; the session sets it */
  const [raceKind, setRaceKind] = useState<SessionRace["kind"]>("practice");
  /** Track evolution and aero wake for every car on the circuit (the player's in every mode); an AI field shares it */
  const trackEnvRef = useRef<TrackEnvironment | null>(null);
  /**
   * The player's own conditions on this circuit: a night circuit starts at night until they pick a time of day
   * themselves (`resolveTimeOfDay`). Everything that reads their conditions reads these; the saved ones stay as picked
   */
  const trackTimeOfDay = useMemo(() => trackDefaultTimeOfDay(trackId), [trackId]);
  const ownConditionsNow = useCallback(
    () => resolveTimeOfDay(settingsRef.current.conditions, settingsRef.current.timeOfDayChosen, trackTimeOfDay),
    [trackTimeOfDay]
  );
  const getTrackEnv = useCallback(
    () => (trackEnvRef.current ??= new TrackEnvironment(track, ownConditionsNow())),
    [track, ownConditionsNow]
  );

  /** What the drive shows the UI (telemetry, replay bar, weather, the car's setup …): one subscription to the session */
  const [idleSnapshot] = useState(() => idleDriveSnapshot(track));
  const {
    telemetry,
    replay: replayUi,
    watch: watchUi,
    steerLockDeg,
    carCockpitFovDeg: carCockpitFov,
    carPanels,
    virtualMirror: virtualMirrorOn,
    weather: weatherHud,
    assetsReady,
    menuReady,
    circuitWarming,
    p2pStatus,
    vr: vrState,
    muted,
    paused,
    pauseNotice,
    preparingLights,
    preparingCar,
    preparingGraphics,
    seatPanel,
    boostLatch,
    mousePedalsWaiting,
    tireCompound,
    tyreSetup,
    defaultTyreSetup,
    chassisSetup,
    timeTrial,
    raceFixedSetup,
    autoQualityLowered,
    qualityNotice,
    browserAdvice,
    gpuLost,
    nowPlaying,
    cameraOverride,
    replayAvailable,
    keptReplay,
    qualifying,
  } = useSyncExternalStore(session?.subscribe ?? noSubscribe, session?.getSnapshot ?? (() => idleSnapshot), () => idleSnapshot);

  const [aeroPreset, setAeroPreset] =
    useState<AeroSetupPreset>(DEFAULT_AERO_PRESET);
  /**
   * What the time trial driven now holds (time-trial-lock.ts): the menus grey it out, and the handlers below refuse it,
   * so a lap never misses the challenge's rules unseen
   */
  const trialLock = useMemo(
    () => timeTrialLockOf(timeTrial, vehicleModel, raceKind, Boolean(timeTrial?.eventId && !isPermanentChallengeId(timeTrial.eventId))),
    [timeTrial, vehicleModel, raceKind]
  );
  const trialLockRef = useRef(trialLock);
  trialLockRef.current = trialLock;
  /**
   * What holds the garage's setup now: the time trial's lock, else a race run on the car's own setup
   * (race-fixed-setup.ts), which holds the setup and aero package but leaves the tyre, assists and conditions alone
   */
  const setupLock = useMemo(() => trialLock ?? (raceFixedSetup ? raceSetupLock() : null), [trialLock, raceFixedSetup]);
  const setupLockRef = useRef(setupLock);
  setupLockRef.current = setupLock;
  const [gamepadRumble, setGamepadRumble] = useState<boolean>(loadRumble);
  useEffect(() => {
    session?.setRumble(gamepadRumble);
  }, [session, gamepadRumble]);

  const [phase, setPhaseState] = useState<AppPhase>("loading");
  const phaseRef = useRef<AppPhase>("loading");
  const setPhase = useCallback(
    (next: AppPhase) => {
      phaseRef.current = next;
      setPhaseState(next);
      session?.setPhase(next);
    },
    [session]
  );
  // The session takes the phase on once it exists too (setPhase above tells it of every change at once)
  useEffect(() => {
    session?.setPhase(phaseRef.current);
  }, [session]);
  /** The loading screen stays mounted while it fades out over the title menu */
  const [loadingVisible, setLoadingVisible] = useState(true);
  // `?perf=1`: the load report's milestones, each loading screen and phase as it shows (render/load-profiler.ts;
  // without `?perf=1` these return at once)
  useEffect(() => noteSimulatorMounted(), []);
  useEffect(() => noteShell(phase, loadingVisible, trackId, carId), [phase, loadingVisible, trackId, carId]);
  /**
   * The menus show in the garage as soon as the car is in, while the circuit still loads behind them. A drive asked for
   * before the circuit is ready brings the loading screen back (where its warm-up runs) and goes out once it is done
   */
  const pendingDriveRef = useRef<(() => void) | null>(null);
  const [drivePending, setDrivePending] = useState(false);
  /** An online start parked in a module variable (pendingRaceStart, pendingQualifying): renders again to read it */
  const [, setStartWaiting] = useState(0);
  /** Opened by the home page's Drive (lib/home/drive-link.ts): the loading screen goes straight out on track */
  const [driveLink, setDriveLink] = useState(false);
  const whenCircuitReady = useCallback(
    (run: () => void) => {
      if (!session || session.getSnapshot().assetsReady) {
        run();
        return;
      }
      noteLoadMilestone("driveWaitsForCircuit");
      pendingDriveRef.current = run;
      setDrivePending(true);
      setLoadingVisible(true);
      session.setPreferMenu(false);
      setPhase("loading");
    },
    [session, setPhase]
  );
  // Nothing is waiting to go out on the circuit: the loading screen may hand over to the menus once the car is in
  const nothingWaiting =
    !driveLink &&
    !drivePending &&
    pendingChallenge === null &&
    pendingRaceStart === null &&
    pendingQualifying === null &&
    !careerStartPending();
  /**
   * The menus, once offered, stay offered: a circuit that finishes downloading meanwhile warms up behind the ready
   * screen (a press cuts that short) rather than taking the offer back. A drive asked for, or a new circuit, starts over
   */
  const [menuOffered, setMenuOffered] = useState(false);
  const offerMenu = menuReady && nothingWaiting && (menuOffered || !circuitWarming);
  if (offerMenu !== menuOffered) setMenuOffered(offerMenu);
  /**
   * The loading screen raised for a renderer swap: ready only once a session other than the one going reports ready
   * (the outgoing one's `assetsReady` is still true in the commit that raises it, and let it go at once)
   */
  const [swapCover, setSwapCover] = useState<{ from: DriveSession | null } | null>(null);
  /**
   * Heading for the menus/showroom rather than straight onto the track: prioritize the car download and hand over to
   * the garage once it is ready without letting a fast/cached circuit hijack the loading screen with circuitWarming
   */
  const preferMenu = nothingWaiting && swapCover === null;
  const preferMenuRef = useRef(preferMenu);
  preferMenuRef.current = preferMenu;
  useEffect(() => {
    session?.setPreferMenu(preferMenu);
  }, [session, preferMenu]);
  /**
   * The player's own settings: the only ones saved, and the ones every edit changes (`setSettings`). A drive on rules of
   * its own (a scheduled race, a time trial, a career round) lays them over these for the drive only (`rulesOverlay`,
   * session-rules.ts); `settings` is what the game drives on, the two together
   */
  const [ownSettings, setOwnSettings] = useState<PlayerSettings>(DEFAULT_PLAYER_SETTINGS);
  const ownSettingsRef = useRef(ownSettings);
  ownSettingsRef.current = ownSettings;
  const [rulesOverlay, setRulesOverlayState] = useState<RulesOverlay | null>(null);
  const rulesOverlayRef = useRef(rulesOverlay);
  rulesOverlayRef.current = rulesOverlay;
  // ---- Multiplayer lobby and races
  const [lobby, setLobby] = useState<LobbyState | null>(null);
  /**
   * A private room's racing line rule (room-racing-line.ts): the host's, over the player's own line for as long as they
   * are in the room, never saved; 'player' out of one and in an open race
   */
  const racingLineRule = roomRacingLineRule(lobby);
  const racingLineRuleRef = useRef(racingLineRule);
  racingLineRuleRef.current = racingLineRule;
  /** Lays a drive's rules over the player's own (null: none); returns the settings they make, for a caller that needs them now */
  const setRulesOverlay = useCallback((next: RulesOverlay | null | ((prev: RulesOverlay | null) => RulesOverlay | null)) => {
    const value = typeof next === "function" ? next(rulesOverlayRef.current) : next;
    rulesOverlayRef.current = value;
    setRulesOverlayState(value);
    return withRoomRacingLine(withRulesOverlay(ownSettingsRef.current, value), racingLineRuleRef.current);
  }, []);
  const settings = useMemo(
    () => withRoomRacingLine(withRulesOverlay(ownSettings, rulesOverlay), racingLineRule),
    [ownSettings, rulesOverlay, racingLineRule]
  );
  /**
   * A race holds the rules it lays over the player's own: a scheduled online race while entered or racing, the week's
   * race against the AI while it runs. The menus grey those rows out and the handlers refuse edits to them, so the
   * saved settings stay as they were (a time trial's are held by `trialLock`)
   */
  const rulesHeld = rulesOverlay?.source === "online" || (rulesOverlay?.source === "weekly" && raceKind === "ai");
  const rulesHeldRef = useRef(rulesHeld);
  rulesHeldRef.current = rulesHeld;
  /**
   * Every edit of the player's own settings, from any menu, key or button: what a race holds (its rules:
   * session-rules.ts `holdRulesOverlay`) stays as it was; the driving aids stay the player's to switch. The car's own
   * dials (TC and ABS levels, brake bias, engine map) are no settings: they go to the car (`handleChangeLiveTuner`), free
   * in any session
   */
  const setSettings = useCallback((update: PlayerSettings | ((prev: PlayerSettings) => PlayerSettings)) => {
    setOwnSettings((prev) => {
      const next = typeof update === "function" ? update(prev) : update;
      const held = rulesHeldRef.current ? holdRulesOverlay(prev, next, rulesOverlayRef.current) : next;
      // The racing line's switch and what it shows are the room's while its rule holds them: the player's stay as they were
      return holdRoomRacingLine(prev, held, racingLineRuleRef.current);
    });
  }, []);
  // Key names in hints follow the keyboard layout (AZERTY's KeyW is "Z"): re-render once it is read
  useKeyLayout();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // The preferences the game applies to the car and the camera: `settings` is their only copy
  const assistPreset = settings.assistPreset;
  const showRacingLine = settings.racingLine;
  const gamepadAssist = settings.gamepadAssist;
  const autoGearbox = settings.autoGearbox;
  const mouseSteerEnabled = settings.mouseSteer;
  // The pointer's height or the buttons: the HUD says the mouse drives and shows the pedals under its steering
  const mousePedalsEnabled = settings.mouseSteer && settings.mousePedals.mode !== "off";
  const selectedLivery = useMemo(
    () => resolveLivery(settings.liveryId, settings.customLivery, carId),
    [settings.liveryId, settings.customLivery, carId]
  );
  const cameraMode: CameraMode = settings.camera ?? DEFAULT_DRIVING_CAMERA;
  const activeCameraMode: CameraMode = cameraOverride ?? cameraMode;
  const setPreference = useCallback(<K extends keyof PlayerSettings>(key: K, value: PlayerSettings[K]) => {
    setSettings((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
  }, []);
  const setCameraMode = useCallback((mode: CameraMode) => {
    if (mode === "free") {
      sessionRef.current?.setCameraOverride("free");
      return;
    }
    sessionRef.current?.setCameraOverride(null);
    setPreference("camera", mode);
  }, [setPreference]);
  const toggleFreeCamera = useCallback(() => {
    sessionRef.current?.toggleFreeCamera();
  }, []);
  const toggleTvCamera = useCallback(() => {
    sessionRef.current?.toggleTvCamera();
  }, []);
  /** Whether applying `next` to `s` would cross a renderer boundary (a swap is pending or about to start) */
  const holdQualityForSwapRef = useRef<(s: DriveSession, next: PlayerSettings) => boolean>(() => false);
  /** Saved settings have been read and applied (saving before that would overwrite them with defaults) */
  const [settingsHydrated, setSettingsHydrated] = useState(false);
  const [onboarded, setOnboarded] = useState(false);
  const [wizardMode, setWizardMode] = useState<WizardMode>("first-run");
  /** Where the controls setup returns to */
  const wizardReturnRef = useRef<"title" | "pause">("title");
  /** First-run setup started from "Race AI" rather than "Drive" */
  const pendingRaceRef = useRef(false);
  const [launchHint, setLaunchHint] = useState(false);
  const [inviteRoom, setInviteRoom] = useState<string | null>(null);
  /**
   * A league's broadcast feed (broadcast-feed.ts): the room it watches, from its link (null: an ordinary page). Only the
   * race and, between races, its card show
   */
  const [broadcastRoom, setBroadcastRoom] = useState<string | null>(null);
  const broadcast = broadcastRoom !== null;
  /** The last race the broadcast feed watched to its final result, for its card between races */
  const [broadcastResult, setBroadcastResult] = useState<BroadcastResult | null>(null);

  const [peerStats, setPeerStats] = useState<PeerNetStats[]>([]);
  /**
   * The toast shown when joining a class-locked lobby auto-switches the player's car or blocks a mismatched pick (and
   * the session's other notes on the race's rules): one at a time, the newest in its place (its time starting again).
   * Under the loading screen it waits (the centre is covered there), its 4.5 s starting once the screen has gone
   */
  const showMpCarNotice = useCallback((text: string) => {
    notify({ id: "mp-car", tone: "caution", title: wrapping(text), announce: text, duration: 4500 });
  }, []);
  /** A scheduled race's rules, in a banner from the grid until its lights (playtest #7) */
  const [gridRules, setGridRules] = useState<{ seq: number; rules: RaceRulesSummary; untilMs: number } | null>(null);
  useEffect(() => {
    if (!gridRules) return;
    const timer = window.setTimeout(() => setGridRules(null), Math.max(0, gridRules.untilMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [gridRules]);
  // Gone with the race (a scheduled race's, or the race against the AI that stands in for one)
  useEffect(() => {
    if (raceKind === "practice") setGridRules(null);
  }, [raceKind]);
  // A time trial ends when a multiplayer race or its car takes over: its fuel and the trial's own dials go with it, and
  // the player's garage setup comes back. Said plainly, so the 22 kg of a race's fuel is no surprise (playtest #7)
  const trialBeforeRef = useRef(timeTrial);
  useEffect(() => {
    const was = trialBeforeRef.current;
    trialBeforeRef.current = timeTrial;
    const mp = getMultiplayerManager();
    if (!was || timeTrial || !(mp.inScheduledRace || mp.lobby)) return;
    // A scheduled race on the car's own setup puts that on instead of the garage's
    showMpCarNotice(tr(mp.inScheduledRace && mp.scheduledRace?.fixedSetup ? "game.simulator.trialEndedForFixedRace" : "game.simulator.trialEndedForRace"));
  }, [timeTrial, showMpCarNotice]);
  /** The results card was closed for this race */
  const [resultsClosed, setResultsClosed] = useState(false);
  /** Incremented whenever a fresh session or race begins so HUD lap counters reset cleanly to Lap 1 */
  const [sessionSeq, setSessionSeq] = useState(0);

  // ---- Laps, ghosts, leaderboards
  const [lapSummary, setLapSummary] = useState<{ summary: LapSummaryData; recording: LapRecording } | null>(null);
  const [sessionLaps, setSessionLaps] = useState<SessionLapEntry[]>([]);
  const [allTimeBestLap, setAllTimeBestLap] = useState<LapRecording | null>(null);
  const [latestLap, setLatestLap] = useState<LapRecording | null>(null);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  /** The lap analysis has opened once: its chunk is in, and it stays mounted to leave with its motion */
  const [analysisLoaded, setAnalysisLoaded] = useState(false);
  if (analysisOpen && !analysisLoaded) setAnalysisLoaded(true);
  const trackTurns = useMemo(() => [...TURN_METADATA], [track]);
  const trackSectorSplitsM = useMemo(
    () => sectorSplitsFromSamples(track.samples, track.pointToPoint?.finishS ?? track.totalLengthM),
    [track],
  );
  const [submitState, setSubmitState] = useState<"idle" | "sending" | "sent" | "error" | "waiting">("idle");
  /** Place of the uploaded lap on its board, and how many drivers that board has */
  const [submitRank, setSubmitRank] = useState<ReturnType<typeof placeOf>>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  /** A name the board turned down (taken by another driver): laps under it are not sent again until it changes */
  const refusedNameRef = useRef<{ name: string; error: string } | null>(null);
  /** The uploads on their way, which a rename waits for (so their laps move with the rest) */
  const uploadingRef = useRef<Promise<unknown> | null>(null);
  /** Adds an upload or a flush to what a rename waits for, without dropping one still in flight */
  const trackUpload = (p: Promise<unknown>) => {
    const prev = uploadingRef.current;
    const all: Promise<unknown> = prev ? Promise.allSettled([prev, p]) : p;
    uploadingRef.current = all;
    const clear = () => {
      if (uploadingRef.current === all) uploadingRef.current = null;
    };
    all.then(clear, clear);
  };
  /** Bumped by every new or closed lap card and every upload: only the upload of the card still shown may land on it */
  const submitReqRef = useRef(0);
  /** The time trial being driven (set where it is worked out, below), for the lap-end upload */
  const activeTrialRef = useRef<TimeTrialEvent | null>(null);
  /**
   * What became of the last time trial lap's upload (challenge-upload.ts), for the HUD's time trial panel: the lap,
   * the trial it was for and the state. From the upload's own answer: no read of the board after it
   */
  const [trialUpload, setTrialUpload] = useState<{ eventId: string; rec: LapRecording; upload: TrialUploadState } | null>(null);
  const trialUploadRef = useRef(trialUpload);
  trialUploadRef.current = trialUpload;
  /** polish:A — the time trial's target on the HUD: the active trial's board, read when the trial starts, then kept from the uploads' answers */
  const [challengeTargetNow, setChallengeTargetNow] = useState<ChallengeTarget | null>(null);
  /** Shows a trial lap's upload state, unless a later lap's has taken its place */
  const showTrialUpload = useCallback((eventId: string, rec: LapRecording, upload: TrialUploadState) => {
    setTrialUpload((prev) => (prev && prev.rec.recordedAt > rec.recordedAt ? prev : { eventId, rec, upload }));
  }, []);
  /** The board's answer to a trial lap: the panel's line, and the target's best and place from it */
  const noteTrialAnswer = useCallback(
    (trial: TimeTrialEvent, rec: LapRecording, res: SubmitResult) => {
      const upload = trialUploadOf(res, trial.id);
      showTrialUpload(trial.id, rec, upload);
      if (upload.state === "uploaded" && upload.place !== null) {
        const place = upload.place;
        setChallengeTargetNow((prev) => targetAfterUpload(prev, rec.lapTimeMs, place, isPermanentChallenge(trial)));
      }
    },
    [showTrialUpload]
  );
  /**
   * An answer from a hand upload (the lap card) or the queue: news for the time trial panel when it is about the lap
   * the panel shows. `trial`: null to take the panel's
   */
  const noteTrialAnswerRef = useRef<(trial: TimeTrialEvent | null, rec: LapRecording, res: SubmitResult) => void>(() => {});
  noteTrialAnswerRef.current = (trial, rec, res) => {
    const shown = trialUploadRef.current;
    if (!shown || shown.rec.recordedAt !== rec.recordedAt) return;
    const event = trial ?? timeTrialEventById(shown.eventId);
    if (event && res.event === event.id) noteTrialAnswer(event, rec, res);
  };
  /** The card's lap while it waits for the board (and the card's request then): sent later, its answer lands there */
  const waitingCardRef = useRef<{ req: number; recordedAt: number } | null>(null);
  const [driverKeyNotice, setDriverKeyNotice] = useState<string | null>(null);
  /** Bumped on every key import so a slower lookup from an earlier file never overwrites a newer import */
  const keyImportReqRef = useRef(0);
  const ghostSourceRef = useRef<"pb" | "other">("pb");
  /** Bumped by every ghost choice, so a slower PB load cannot replace a ghost picked after it started */
  const ghostReqRef = useRef(0);
  /** Bumped by every leaderboard refresh; only the latest one updates the panel */
  const leaderboardReqRef = useRef(0);
  /** This car's best laps on this circuit, saved in this browser */
  const [localLaps, setLocalLaps] = useState<LeaderboardEntry[]>([]);
  /** Bumped when the online board may have changed (a lap went up), so the panel reads it again */
  const [boardVersion, setBoardVersion] = useState(0);
  /**
   * The online lap board: on, turned off, or not reached yet (null before the first answer). Followed, not asked once:
   * a read that failed at start used to keep lap posting off for the whole session (issue #122)
   */
  const [boardState, setBoardState] = useState<BoardState | null>(null);
  const boardStateRef = useRef<BoardState | null>(null);
  const boardOn = boardState === "on";
  /** Scheduled races run on this site, and how often (seconds) */
  const [races, setRaces] = useState<{ on: boolean; slotS: number }>({ on: false, slotS: DEFAULT_RACE_SLOT_S });
  /** This player's entry in the next scheduled race */
  const [raceEntry, setRaceEntry] = useState<ScheduledRaceStatus>({ state: "idle", startsMs: null, text: "" });
  /** Sends the laps that couldn't reach the board (set below, once what it needs is there) */
  const flushQueuedRef = useRef<(as?: { name: string; code: string }) => void>(() => {});
  /** The new made-up name taken for one another driver holds (`takeNewName`): one for every refusal of that name */
  const newNameRef = useRef<{ taken: string; next: Promise<{ name: string; code: string } | null> } | null>(null);
  /**
   * A made-up name another driver already holds on the board (made-up-name.ts): this driver takes a new made-up one
   * there, so their laps go up under it, and a note says so. Uploads refused together share the one new name. The new
   * name and code, or null (a name the player typed stays as it is, and its laps stay refused)
   */
  const takeNewNameRef = useRef<(taken: { name: string; code: string }) => Promise<{ name: string; code: string } | null>>(async () => null);
  takeNewNameRef.current = (taken) => {
    const running = newNameRef.current;
    if (running && running.taken === taken.name) return running.next;
    const next = (async () => {
      if (boardStateRef.current !== "on" || settingsRef.current.profile.name !== taken.name) return null;
      const won = await takeNewMadeUpName(taken, { rename: renameOnBoard });
      if (!won) return null;
      setSettings((s) => (s.profile.name === taken.name ? { ...s, profile: { ...s.profile, name: won.name, code: won.code } } : s));
      refusedNameRef.current = null;
      setBoardVersion((v) => v + 1);
      showMpCarNotice(tx("madeUpNameTaken", { taken: taken.name, name: won.name }));
      return won;
    })();
    newNameRef.current = { taken: taken.name, next };
    // One that didn't work out (the board out of reach meanwhile) is tried again at the next refusal
    void next.then((won) => {
      if (!won && newNameRef.current?.next === next) newNameRef.current = null;
    });
    return next;
  };
  /** postLap, and once more under a new made-up name when the board says another driver holds this one */
  const postLapAs = useCallback(async (rec: LapRecording, as: { name: string; code: string }, by: PostedBy, opts: { event?: string } = {}) => {
    const res = await postLap(rec, as, by, opts);
    if (!res.taken) return res;
    const next = await takeNewNameRef.current({ name: as.name, code: as.code });
    return next ? postLap(rec, next, by, opts) : res;
  }, []);
  useEffect(
    () =>
      watchOnlineConfig((online) => {
        const board = boardStateOf(online);
        boardStateRef.current = board;
        setBoardState(board);
        setRaces({ on: online.config.races, slotS: online.config.raceSlotS });
        // The board answers, at start or after it was out of reach: the laps waiting for it go up
        if (online.reach === "ok" && board === "on") flushQueuedRef.current();
      }),
    []
  );

  // ---- VR, FFB meter
  const [vrSupported, setVrSupported] = useState(false);
  const [ffbMeter, setFfbMeter] = useState(wheelFfb.meter);
  const [touchVisible, setTouchVisible] = useState(false);

  /** The next view in the camera cycle, from the key, the pad, the touch pads and the menus alike */
  const cycleCamera = useCallback(() => {
    const snap = sessionRef.current?.getSnapshot();
    if (snap?.replay.active) {
      // Replay camera cycling is transient and never overwrites the player's saved driving camera
      const cur = snap.cameraOverride ?? settingsRef.current.camera ?? DEFAULT_DRIVING_CAMERA;
      sessionRef.current?.setCameraOverride(cur === "free" ? (settingsRef.current.camera ?? DEFAULT_DRIVING_CAMERA) : nextCameraMode(cur));
      return;
    }
    if (snap && snap.cameraOverride !== null) {
      sessionRef.current?.setCameraOverride(null);
      return;
    }
    setSettings((prev) => ({ ...prev, camera: nextCameraMode(prev.camera ?? DEFAULT_DRIVING_CAMERA) }));
  }, []);

  // ---- Session and run: the one place that starts, restarts and leaves what is on track (the session resets the run)
  /** When replay was launched from RaceResults, exiting replay restores the results overlay */
  const returnToResultsRef = useRef(false);
  /** The last race's kept replay was watched from the lobby (the title's Multiplayer panel): leaving it goes back there */
  const keptFromLobbyRef = useRef(false);
  /** Back to the lobby after the kept replay (set below, once leaving the session can be done) */
  const backToLobbyRef = useRef<(() => void) | null>(null);
  const prevReplayActiveRef = useRef(false);
  useEffect(() => {
    const wasActive = prevReplayActiveRef.current;
    prevReplayActiveRef.current = replayUi.active;
    if (wasActive && !replayUi.active && returnToResultsRef.current) {
      returnToResultsRef.current = false;
      setResultsClosed(false);
    }
    if (wasActive && !replayUi.active && keptFromLobbyRef.current) {
      keptFromLobbyRef.current = false;
      // Not when a race started meanwhile (its start closed the replay): that race is not to be left
      const raceKind = sessionRef.current?.race.kind ?? "practice";
      if (backToLobbyAfterKeptReplay({ openedFromLobby: true, raceKind })) backToLobbyRef.current?.();
    }
  }, [replayUi.active]);
  const handleWatchRaceReplay = useCallback(() => {
    if (!sessionRef.current) return;
    if (sessionRef.current.openReplay({ fromStart: true, play: true })) {
      returnToResultsRef.current = true;
      setResultsClosed(true);
    }
  }, []);
  const handleOpenPauseReplay = useCallback(() => {
    const sess = sessionRef.current;
    if (!sess) return;
    // If already watching a replay, unpausing returns to the exact scrubbed position instead of resetting to the end
    if (sess.getSnapshot().replay.active) return;
    sess.openReplay({ fromStart: false, play: false });
  }, []);
  /**
   * The race setup the race on track runs on, read at each run reset (a race's start and restart are one, its setup read
   * right after): the pause menu marks rows changed since as waiting for a restart
   */
  const [appliedRaceSetup, setAppliedRaceSetup] = useState<RaceSetup | null>(null);
  /**
   * A new run re-opens the race results card. A race's start or restart also takes down the lap card left from before
   * it (a practice lap's could stay up seconds into the race); a practice flying-lap restart keeps its own, with its
   * rank and its upload
   */
  const onRunReset = useCallback((reason: RunResetReason) => {
    returnToResultsRef.current = false;
    setResultsClosed(false);
    const setup = sessionRef.current?.raceSetup();
    setAppliedRaceSetup(setup ? { ...setup } : null);
    if (reason === "race" || (reason === "restart" && sessionRef.current?.race.kind !== "practice")) {
      submitReqRef.current++;
      setLapSummary(null);
      setSubmitState("idle");
      setSubmitRank(null);
      setSubmitError(null);
    }
  }, []);

  /** What belongs to a whole session: the lap card and its upload, the pause and its notice, the boost latch, the hint */
  const clearSessionState = useCallback(() => {
    submitReqRef.current++;
    setLapSummary(null);
    setSubmitState("idle");
    setSubmitRank(null);
    setSubmitError(null);
    setLaunchHint(false);
    session?.endPause();
    session?.setBoostLatch(false);
  }, [session]);

  /**
   * A session starts on track: practice, a race against the AI field, or a multiplayer race. The caller places the
   * car (and starts the field) afterwards.
   */
  const startSession = useCallback(
    (race: SessionRace) => {
      // A race starting is never left for the lobby when the kept replay it closes was watched from there
      if (race.kind === "mp") keptFromLobbyRef.current = false;
      session?.resetRun("session");
      session?.setRace(race);
      // A fresh session on a fresh track: baseline rubber, no marbles, the weather from its start (an AI race's start
      // and restarts reset it again, as the field always has)
      getTrackEnv().reset();
      clearSessionState();
      setSessionSeq((n) => n + 1);
      setPhase("driving");
    },
    [session, getTrackEnv, clearSessionState, setPhase]
  );

  /**
   * The multiplayer race ends here: the host aborted it (the manager already knows), or the player left it
   * (`tellManager`). Driving goes on, alone.
   */
  const endMpRace = useCallback(
    (tellManager: boolean) => {
      if (session?.race.kind !== "mp") return;
      // A host who has taken the flag leaves the others to finish: their race goes on, only this client steps out.
      // A host leaving mid-race (or once everyone is classified) ends it for all, as an abort.
      const race = session.car.telemetry.race;
      const othersStillRacing = race?.phase === "finished" && !race.resultsFinal;
      const leaveForAll = tellManager && !(isMpHostRef.current && othersStillRacing);
      // A host stepping out while others race keeps the result book going until the result is final
      const kept = mpRaceOf(session.race);
      if (!leaveForAll && isMpHostRef.current && kept) session.keepRaceBook(kept);
      // Off the race before the manager hears: a host's leave comes back as an abort, which must find nothing to end
      session.setRace({ kind: "practice" });
      if (leaveForAll) getMultiplayerManager().leaveRace();
      session.resetRun("race");
    },
    [session]
  );

  /** Leaves the car for the title menu: out of any race (the multiplayer one properly), the car back on the grid */
  const leaveSession = useCallback(() => {
    endMpRace(true);
    // The drive's own rules were for that drive only: the player's own assists, realism and weather are back
    setRulesOverlay(null);
    session?.resetRun("session");
    session?.setRace({ kind: "practice" });
    clearSessionState();
    session?.car.resetToStartGrid(false);
    setPhase("title");
    accountActions.pushSoon();
  }, [session, endMpRace, clearSessionState, setPhase, setRulesOverlay]);



  const handleAeroPresetChange = useCallback((preset: AeroSetupPreset) => {
    if (setupLockRef.current?.aero) return;
    setAeroPreset(preset);
    if (session) session.car.aeroPreset = preset;
  }, [session]);

  // The preferences only change the settings: the session applies them to the car and the scene
  const handleAssistPresetChange = useCallback((preset: AssistPreset) => {
    if (trialLockRef.current || rulesHeldRef.current) return;
    // A new preset puts its own TC and ABS on the car, also the next time it is made (player-aids.ts)
    presetChosen(vehicleModelRef.current, settingsRef.current.assistPreset, preset);
    setPreference("assistPreset", preset);
  }, [setPreference]);

  const handleToggleGamepadAssist = useCallback(() => {
    setSettings((prev) => ({ ...prev, gamepadAssist: !prev.gamepadAssist }));
  }, []);

  const handleToggleGamepadRumble = useCallback(() => {
    const next = !gamepadRumble;
    setGamepadRumble(next);
    saveRumble(next);
  }, [gamepadRumble]);

  /** The player's own tyre pick (pause menu, Garage): it stays on through restarts until other conditions are picked */
  const handleTireCompoundChange = useCallback((compound: TireCompound) => {
    if (!trialLockRef.current) session?.pickTireCompound(compound);
  }, [session]);
  const handlePitStrategy = useCallback((patch: Partial<PitStrategyState>) => session?.setPitStrategy(patch), [session]);

  const handleChangeTyreSetup = useCallback((next: TyreSetup) => {
    if (setupLockRef.current?.setup) return;
    session?.setTyreSetup(next);
    saveTyreSetup(vehicleModelRef.current, next);
  }, [session]);

  const handleChangeChassisSetup = useCallback((next: ChassisSetup) => {
    if (setupLockRef.current?.setup) return;
    session?.setChassisSetup(next);
    saveChassisSetup(vehicleModelRef.current, next);
  }, [session]);

  /** Swaps the player's car (the run starts over with it); the player's own pick goes through handleChangeCar */
  const changeCar = useCallback(
    (next: CarId, opts?: { remember?: boolean }) => {
      session?.unlockAudio();
      if (next === carIdRef.current) return;
      carIdRef.current = next;
      setCarId(next);
      vehicleModelRef.current = carPhysics(next);
      setVehicleModel(vehicleModelRef.current);
      setSetupBoardNotice(null);
      // A career round's car is the round's: the player's own choice stays saved
      if (opts?.remember !== false) saveCarChoice(next);
      session?.setCar(next);
    },
    [session]
  );
  // `?profile`: the switches the player makes from the menus, for the perf harness to time (a circuit, a car, the
  // settings: conditions, graphics)
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("profile")) return;
    (window as unknown as { __lcSim?: unknown }).__lcSim = {
      session,
      selectTrack: (id: string) => onSelectTrack?.(id, { remember: false }),
      changeCar: (id: CarId) => changeCar(id, { remember: false }),
      patchSettings: (fn: (prev: PlayerSettings) => PlayerSettings) => setSettings(fn),
      // What the switches changed, so the harness can check each took effect
      state: () => ({
        car: carIdRef.current,
        conditions: trackEnvRef.current?.weather.conditions ?? null,
        webgpu: session?.onWebGPU ?? null,
        quality: settingsRef.current.graphics.quality,
        // The session's loading warm-up is done (a renderer swap rebuilds the session in place, with no loading screen)
        assetsReady: session?.getSnapshot().assetsReady ?? false,
      }),
    };
  }, [session, onSelectTrack, changeCar]);
  /** Auto-switches the player into an allowed car for a class/spec-locked lobby and shows a clear banner */
  const enforceLobbyCar = useCallback(
    (rule: VehicleRule, scheduled: boolean): boolean => {
      if (!isVehicleRestricted(rule)) return false;
      const switchTo = roomCarSwitch(rule, vehicleModelRef.current);
      if (!switchTo) return false;
      const target = raceCarFor(switchTo, scheduled);
      changeCar(target.id);
      showMpCarNotice(tr("game.simulator.carAutoSwitched", { car: target.title, rule: vehicleRuleLabel(rule) }));
      return true;
    },
    [changeCar, showMpCarNotice]
  );


  /** The career: its save, its screen and the rounds driven for it (career/useCareerDrive.ts) */
  const career = useCareerDrive({
    session,
    trackId,
    assetsReady,
    race: telemetry.race,
    pit: telemetry.pit,
    raceIsAi: raceKind === "ai",
    settingsRef,
    realism: settings.realism,
    carIdRef,
    changeCar,
    startSession,
    leaveSession,
    onSelectTrack,
    whenCircuitReady,
    leaveLoading: () => {
      if (phaseRef.current !== "loading") return;
      session?.unlockAudio();
      setLoadingVisible(false);
    },
    setLaunchHint,
    // The round's weather and time of day over the player's own, for the drive only (gone on leaving: leaveSession)
    applyConditions: (c) => {
      setRulesOverlay(careerOverlay(c));
    },
  });
  /**
   * A scheduled race entered while the player does something else (race-queue.ts): starting what leaves it asks first,
   * and an AI race, its qualifying or a career drive is never pulled out of by it (playtest 4 Dec 2026 #1)
   */
  const raceQueue = useRaceQueue({
    entry: raceEntry,
    practising: phase === "driving" && raceKind === "practice" && !qualifying,
    away: () => ({
      aiRace: sessionRef.current?.race.kind === "ai",
      aiQualifying: sessionRef.current?.getSnapshot().qualifying === true,
      career: career.driving || careerStartPending(),
    }),
    awayKey: `${raceKind}|${qualifying}|${career.driving}`,
    notify: showMpCarNotice,
  });
  const queueGuard = raceQueue.guard;
  const leaveQueueIfAway = raceQueue.leaveIfAway;
  /** The car picker: fixed for a multiplayer race, and restricted to the lobby's car class/spec while in a locked room */
  const handleChangeCar = useCallback(
    (next: CarId) => {
      if (session?.race.kind === "mp") return;
      const mp = getMultiplayerManager();
      const activeSettings = mp.lobby?.settings;
      if (activeSettings && isVehicleRestricted(activeSettings) && !isVehicleAllowed(carPhysics(next), activeSettings)) {
        // A scheduled race's car: another one leaves the race, asked first
        if (mp.inScheduledRace) return queueGuard("car", () => changeCar(next));
        showMpCarNotice(tr("game.simulator.carBlockedByLobby", { rule: vehicleRuleLabel(activeSettings) }));
        return;
      }
      changeCar(next);
    },
    [session, changeCar, showMpCarNotice, queueGuard]
  );

  // The car picker's physics switch: a ported F1 car moves onto the other vehicle model, in place (body kept)
  useEffect(
    () =>
      subscribeF1ModPhysics(() => {
        const car = carIdRef.current;
        if (!carTakesPhysicsSwitch(car)) return;
        const vehicle = carPhysics(car);
        if (vehicle === vehicleModelRef.current) return;
        vehicleModelRef.current = vehicle;
        setVehicleModel(vehicle);
        session?.setCar(car);
      }),
    [session]
  );

  const handleLiveryChange = useCallback((livery: LiveryConfig) => {
    if (livery.id === "custom") {
      setSettings((prev) => ({
        ...prev,
        liveryId: "custom",
        // Keep the user's saved custom colours when switching back to Custom from a preset;
        // overwrite them only while editing the colour pickers on Custom.
        customLivery:
          prev.liveryId === "custom"
            ? { primary: livery.primary, secondary: livery.secondary, accent: livery.accent }
            : prev.customLivery,
      }));
      return;
    }
    setPreference("liveryId", livery.id);
  }, [setPreference]);

  /** The racing line key, its pad button and the pause menu's switch: while a private room's host holds the line, a notice says so */
  const handleToggleRacingLine = useCallback(() => {
    if (racingLineHeld(racingLineRuleRef.current)) {
      showMpCarNotice(tr("game.simulator.racingLineHeld"));
      return;
    }
    setSettings((prev) => ({ ...prev, racingLine: !prev.racingLine }));
  }, [showMpCarNotice]);

  const handleToggleMute = useCallback(() => session?.toggleMute(), [session]);
  // The music alone: a press also unlocks the audio, so the first press on a silent menu starts the music
  const handleToggleMusicMute = useCallback(() => {
    session?.unlockAudio();
    setSettings((prev) => ({ ...prev, audio: { ...prev.audio, musicMuted: !prev.audio.musicMuted } }));
  }, [session]);

  const handleToggleAiAutopilot = useCallback(() => {
    session?.unlockAudio();
    session?.toggleAutopilot();
  }, [session]);

  // The on-screen aero button sends the same input as the key, pad and touch button (the car toggles on it)
  const handleToggleXMode = useCallback(() => {
    session?.unlockAudio();
    session?.runAction("aero");
  }, [session]);

  const handleToggleBoostLatch = useCallback(() => {
    session?.unlockAudio();
    session?.runAction("boostLatch");
  }, [session]);

  const handleOvertake = useCallback(() => {
    session?.unlockAudio();
    session?.runAction("overtake");
  }, [session]);

  const handleChangeLiveTuner = useCallback((patch: LiveTunerPatch) => session?.setLiveTuner(patch), [session]);

  const handleToggleMouseSteer = useCallback(() => {
    session?.unlockAudio();
    setSettings((prev) => ({ ...prev, mouseSteer: !prev.mouseSteer }));
  }, [session]);

  /** This client hosts the multiplayer lobby (the one derivation: the lobby's host is us) */
  const isMpHostRef = useRef(false);

  const handleResetCar = useCallback(
    (flyingStart: boolean) => {
      session?.unlockAudio();
      if (!session) return;
      // In a multiplayer race only the host can restart it (for everyone); others keep their place
      const race = session.race;
      if (race.kind === "mp") {
        if (isMpHostRef.current && !flyingStart && !getActivePointToPoint()) getMultiplayerManager().startRace();
        return;
      }
      // polish:A — a flying restart outside a race puts the time trial's conditions on first
      if (race.kind === "practice" && flyingStart) return session.restartFlyingLap();
      const physics = session.car;
      if (race.kind === "ai" && !session.allowRestart()) return;
      session.resetRun("restart");
      // A restart from the menu uses the race's own start; the flying-lap key always gives a rolling one
      if (race.kind === "ai") startAiRace(race.field, session.raceSetup(), settingsRef.current.profile, flyingStart ? false : undefined, settingsRef.current.autoGearbox);
      else physics.resetToStartGrid(flyingStart);
    },
    [session]
  );

  const handleToggleAiOpponents = useCallback(() => {
    session?.unlockAudio();
    // Not in a multiplayer race: the AI field would run alongside it. Not on a hill climb: one car at a time
    if (!session || session.race.kind === "mp" || getActivePointToPoint()) return;
    session.resetRun("race");
    setSessionSeq((n) => n + 1);
    if (session.race.kind === "ai") {
      session.setRace({ kind: "practice" });
      return;
    }
    const field = session.takeAiField();
    session.setRace({ kind: "ai", field });
    startAiRace(field, settingsRef.current.race, settingsRef.current.profile, undefined, settingsRef.current.autoGearbox);
  }, [session]);

  const handleSelectTurn = useCallback(
    (turnNumber: number) => {
      session?.unlockAudio();
      if (!session || session.race.kind === "mp") return;
      session.resetRun("teleport");
      // Corner practice leaves the race: the field would otherwise lose track of the player's distance
      if (session.race.kind === "ai") session.setRace({ kind: "practice" });
      session.car.teleportToTurn(turnNumber);
    },
    [session]
  );

  // The page's one multiplayer manager (it outlives this component across circuit switches)
  /** Host-only temporary weather/time override edited in the MP lobby (never mutates saved SP settings) */
  const [roomConditions, setRoomConditions] = useState<RoomConditionsOverride | null>(() => {
    const mp = getMultiplayerManager();
    if (!mp.isHost || mp.inScheduledRace || !mp.lobby) return null;
    const { weather, timeOfDay, timeScale } = mp.lobby.settings;
    return weather !== undefined || timeOfDay !== undefined || timeScale !== undefined
      ? { weather, timeOfDay, timeScale }
      : null;
  });
  /** True when a guest's TrackEnvironment was synced to a host's weather/time, so leaving restores SP conditions */
  const guestWeatherSyncedRef = useRef(false);
  const restoreOwnConditionsNow = useCallback(() => {
    const env = getTrackEnv();
    const own = ownConditionsNow();
    env.setConditions(own);
    session?.fitRecommendedTyre(true);
  }, [getTrackEnv, ownConditionsNow, session]);
  const syncHostConditionsToLobby = useCallback(() => {
    setRoomConditions(null);
    if (guestWeatherSyncedRef.current) {
      guestWeatherSyncedRef.current = false;
      restoreOwnConditionsNow();
    }
    const c = ownConditionsNow();
    getMultiplayerManager().setLobbySettings({ weather: c.weather, timeOfDay: c.timeOfDay, timeScale: c.timeScale });
  }, [restoreOwnConditionsNow, ownConditionsNow]);
  const handleHostP2PRoom = useCallback(
    (options?: { code?: string; password?: string }) => {
      const code = getMultiplayerManager().hostRoom(options?.code, options?.password);
      syncHostConditionsToLobby();
      return code;
    },
    [syncHostConditionsToLobby]
  );
  const handleJoinP2PRoom = useCallback((roomCode: string, password?: string) => getMultiplayerManager().joinRoom(roomCode, password), []);
  const handleCreateManualOffer = useCallback(() => {
    const offer = getMultiplayerManager().createManualOffer();
    syncHostConditionsToLobby();
    return offer;
  }, [syncHostConditionsToLobby]);
  const handleAcceptManualOffer = useCallback(
    (offerToken: string) => getMultiplayerManager().acceptManualOfferAndCreateAnswer(offerToken),
    []
  );
  const handleAcceptManualAnswer = useCallback(async (answerToken: string) => {
    await getMultiplayerManager().acceptManualAnswer(answerToken);
    return true;
  }, []);

  const handleHostLocal = useCallback(() => {
    getMultiplayerManager().hostLocal();
    syncHostConditionsToLobby();
  }, [syncHostConditionsToLobby]);
  const handleSetLobbySettings = useCallback((patch: Partial<LobbySettings>) => {
    const mp = getMultiplayerManager();
    mp.setLobbySettings(patch);
    const updated = mp.lobby?.settings;
    if (updated && (patch.carClass !== undefined || patch.vehicle !== undefined)) {
      enforceLobbyCar(updated, mp.inScheduledRace);
    }
    if (patch.weather !== undefined || patch.timeOfDay !== undefined || patch.timeScale !== undefined) {
      setRoomConditions((prev) => ({
        ...prev,
        ...(patch.weather !== undefined ? { weather: patch.weather } : {}),
        ...(patch.timeOfDay !== undefined ? { timeOfDay: patch.timeOfDay } : {}),
        ...(patch.timeScale !== undefined ? { timeScale: patch.timeScale } : {}),
      }));
    }
  }, [enforceLobbyCar]);
  const handleSetReady = useCallback((ready: boolean) => getMultiplayerManager().setReady(ready), []);
  const handleStartMpRace = useCallback(() => {
    // A hill climb has no races: one car at a time, start to finish
    if (getActivePointToPoint()) return;
    getMultiplayerManager().startSession();
  }, []);
  const handleAbortMpRace = useCallback(() => getMultiplayerManager().abortRace(), []);
  const handleKickPlayer = useCallback((peerId: string) => void getMultiplayerManager().kickPeer(peerId), []);
  /** Watching the room's races rather than driving them (a spectator; a host running them from outside) */
  const [watchingRoom, setWatchingRoom] = useState(() => getMultiplayerManager().watching);
  const handleSetWatching = useCallback((on: boolean) => {
    const mp = getMultiplayerManager();
    mp.setWatching(on);
    setWatchingRoom(mp.watching);
  }, []);
  const handleSetDirector = useCallback((peerId: string, on: boolean) => void getMultiplayerManager().setDirector(peerId, on), []);
  const handleSetEntry = useCallback((peerId: string, entry: Entry) => getMultiplayerManager().setEntry(peerId, entry), []);

  /** Esc / pad Menu: open or close the pause menu, releasing every held key */
  const togglePause = useCallback(() => session?.togglePause(), [session]);

  const setRacingLineVisible = useCallback((visible: boolean) => setPreference("racingLine", visible), [setPreference]);
  const setGamepadAssistEnabled = useCallback((enabled: boolean) => setPreference("gamepadAssist", enabled), [setPreference]);
  const setAutoGearbox = useCallback((enabled: boolean) => setPreference("autoGearbox", enabled), [setPreference]);
  const setMouseSteer = useCallback((enabled: boolean) => setPreference("mouseSteer", enabled), [setPreference]);

  const handleChangeSettings = useCallback((update: (prev: PlayerSettings) => PlayerSettings) => {
    setSettings((prev) => holdDriveRules(prev, update(prev), trialLockRef.current, rulesHeldRef.current ? rulesOverlayRef.current : null));
  }, []);

  /** Recentre tilt (the touch controls' button, the pause menu): the screen's tilt as straight ahead, kept on the device */
  const calibrateTilt = useCallback((zeroDeg: number) => {
    setSettings((prev) => ({ ...prev, touch: { ...prev.touch, tiltZeroDeg: parseTiltZero(zeroDeg) } }));
  }, []);

  /** Car and circuit browsers: stars, saved with the settings */
  const handleToggleFavorite = useCallback((kind: LibraryKind, ids: readonly string[]) => {
    setSettings((prev) => ({ ...prev, library: toggleLibraryFavorite(prev.library, kind, ids) }));
  }, []);
  const library = useMemo(() => ({ library: settings.library, onToggleFavorite: handleToggleFavorite }), [settings.library, handleToggleFavorite]);

  /** AI opponents' level: saved, and a running field drives to it at once */
  const handleChangeAiSkill = useCallback((aiSkill: number) => {
    setSettings((prev) => ({ ...prev, aiSkill }));
    if (session) aiFieldOf(session.race)?.setSkill(aiSkill);
  }, [session]);

  /**
   * The race setup: saved, and used from the next start. The session builds a field of the new size, and restarts a
   * race running from the lights with it
   */
  const handleChangeRaceSetup = useCallback((patch: Partial<RaceSetup>) => {
    setSettings((prev) => ({ ...prev, race: { ...prev.race, ...patch } }));
  }, []);

  /** Weather and time of day: saved, and the session on track switches to them (the weather starts over) */
  const handleChangeConditions = useCallback((conditions: SessionConditions) => {
    // The panel shows the circuit's own time of day until the player picks one: only that pick is saved as theirs
    setSettings((prev) => {
      const next = {
        ...prev,
        ...applyConditionsChoice(
          prev.conditions,
          prev.timeOfDayChosen,
          resolveTimeOfDay(prev.conditions, prev.timeOfDayChosen, trackTimeOfDay),
          conditions,
          trackTimeOfDay
        ),
      };
      // A time trial keeps its dry track, a race its own conditions
      return holdDriveRules(prev, next, trialLockRef.current, rulesHeldRef.current ? rulesOverlayRef.current : null);
    });
    // If currently hosting a private room, propagate updated own conditions to the lobby so start.weather stays in sync
    const mp = getMultiplayerManager();
    if (mp.isHost && !mp.inScheduledRace) {
      setRoomConditions(null);
      mp.setLobbySettings({ weather: conditions.weather, timeOfDay: conditions.timeOfDay, timeScale: conditions.timeScale });
    }
  }, [trackTimeOfDay]);
  /** Simulation realism: saved, and every car on track takes it on its next step */
  const handleChangeRealism = useCallback((realism: SimRealism) => {
    if (!trialLockRef.current && !rulesHeldRef.current) setSettings((prev) => ({ ...prev, realism }));
  }, []);
  const ownConditions = useMemo(
    () => resolveTimeOfDay(settings.conditions, settings.timeOfDayChosen, trackTimeOfDay),
    [settings.conditions, settings.timeOfDayChosen, trackTimeOfDay]
  );
  const activeConditions = useMemo(
    () => effectiveConditions(ownConditions, roomConditions),
    [ownConditions, roomConditions]
  );
  const activeConditionsRef = useRef(activeConditions);
  activeConditionsRef.current = activeConditions;
  // A host's room that was on the last circuit's own time of day moves to this circuit's: picking a night circuit for
  // the room makes it a night race, and going back makes it a day one. A time the host set for the room stays
  const cameFromTrackRef = useRef<{ to: string; from: string | null } | null>(null);
  useEffect(() => {
    // Noted once per circuit (the effect runs again when the saved settings arrive, which it waits for)
    if (cameFromTrackRef.current?.to !== trackId) {
      cameFromTrackRef.current = { to: trackId, from: lastMountedTrackId };
      lastMountedTrackId = trackId;
    }
    const previous = cameFromTrackRef.current.from;
    if (!settingsHydrated || previous === null || previous === trackId) return;
    cameFromTrackRef.current = { to: trackId, from: null };
    const mp = getMultiplayerManager();
    if (!mp.isHost || mp.inScheduledRace || !mp.lobby) return;
    const { conditions, timeOfDayChosen } = settingsRef.current;
    const before = resolveTimeOfDay(conditions, timeOfDayChosen, trackDefaultTimeOfDay(previous)).timeOfDay;
    const now = ownConditionsNow().timeOfDay;
    if (before === now || mp.lobby.settings.timeOfDay !== before) return;
    setRoomConditions((prev) => (prev ? { ...prev, timeOfDay: undefined } : prev));
    mp.setLobbySettings({ timeOfDay: now });
  }, [settingsHydrated, trackId, ownConditionsNow]);
  const conditionsKey = JSON.stringify(activeConditions);
  useEffect(() => {
    if (guestWeatherSyncedRef.current) return;
    const env = getTrackEnv();
    const next = activeConditionsRef.current;
    if (JSON.stringify(env.weather.conditions) !== JSON.stringify(next)) env.setConditions(next);
    // New conditions picked (or a drive's own put on): the tyre they call for goes on, a pick of the player's own
    // included, whether or not the road had them already (an entry to a race can put them on first)
    session?.fitRecommendedTyre(true);
  }, [conditionsKey, getTrackEnv, session]);
  useEffect(() => {
    getTrackEnv().setSimRealism(SIM_REALISM_FLAGS[settings.realism]);
  }, [settings.realism, getTrackEnv]);

  const handleOffTrackGlow = useCallback((on: boolean) => session?.setOffTrackGlow(on), [session]);
  /** The race results are up: the session quiets the drive and films the car from outside behind them */
  const handleResultsShown = useCallback((on: boolean) => sessionRef.current?.setResultsShown(on), []);

  /** null returns to the car's own FOV */
  const handleCockpitFovChange = useCallback((fovDeg: number | null) => {
    setSettings((prev) => ({
      ...prev,
      cockpitFovDeg: fovDeg === null ? null : Math.round(clampFov(fovDeg)),
      // Picking a field of view by hand on three screens leaves the true one the screens give
      screens: prev.screens.mode === "triple" && prev.screens.physicalFov ? { ...prev.screens, physicalFov: false } : prev.screens,
    }));
  }, []);

  /** The seat panel's view: the one on screen (the panel switches to the cockpit from any other) */
  const seatView: NudgeView = isNudgeView(cameraMode) ? cameraMode : "cockpit";
  /** The seat panel: moves that view for the car being driven a step, or puts it back where the car puts it */
  const handleSeatStep = useCallback(
    (step: Partial<CameraNudge> | null) => {
      setSettings((prev) => ({ ...prev, cameraNudges: stepNudge(prev.cameraNudges, carId, seatView, step) }));
    },
    [carId, seatView]
  );

  /** Leaves the menus for the car: a practice run from the grid, or a race against the AI field */
  const startDriving = useCallback(
    (race: boolean) => {
      // A hill climb has no races: one car at a time, start to finish
      if (getActivePointToPoint()) race = false;
      const field = race && session ? (aiFieldOf(session.race) ?? session.takeAiField()) : null;
      // Qualifying first when the race setup asks for it: the player alone on a flying lap, the field waiting
      const qualifyingMin = settingsRef.current.race.qualifying;
      startSession(field && !qualifyingMin ? { kind: "ai", field } : { kind: "practice" });
      if (field && qualifyingMin) session?.startQualifying(field, qualifyingMin);
      else if (field) startAiRace(field, settingsRef.current.race, settingsRef.current.profile, undefined, settingsRef.current.autoGearbox);
      else session?.car.resetToStartGrid(false);
      setLaunchHint(true);
    },
    [session, startSession]
  );

  // In the menus (after loading, after a race): have the next race's AI field ready (a car swap asks for its own).
  // Not before the loading screen has gone: the press that leaves it shows the menus first
  useEffect(() => {
    if (phase === "loading" || phase === "driving" || !assetsReady || loadingVisible) return;
    session?.prepareAiField();
  }, [session, phase, assetsReady, loadingVisible]);

  /**
   * A scheduled race's rules over the player's own, for the race only (session-rules.ts): the week's assists and
   * realism, the week as its server named it (a device whose clock is off still drives its rules), at midday on a dry
   * track (D5). Returns the settings they make, for a caller that puts them on the car before React's next render (the
   * race's grid)
   */
  const applyScheduledRaceRules = useCallback(
    () => setRulesOverlay(scheduledRaceOverlay(raceRulesOf(getMultiplayerManager().scheduledRace ?? joiningRace))),
    [setRulesOverlay]
  );

  /**
   * A race on rules of its own (a scheduled race, or the week's race against the AI it becomes when nobody else
   * entered): `next`'s assists and realism on the car, and the road and tyre its dry track calls for, now, before the
   * car switch and the grid (race-entry.ts)
   */
  const enterRaceNow = useCallback(
    (next: PlayerSettings) => {
      session?.applySettings(next, { holdQuality: holdQualityForSwapRef.current(session, next) });
      enterRaceConditions(
        {
          env: getTrackEnv(),
          car: session?.car,
          // The session's own change (the menu's is refused while the time trial driven a moment ago still shows)
          setCompound: (c) => session?.setTireCompound(c),
          compoundFor: autoCompoundFor,
        },
        resolveTimeOfDay(next.conditions, next.timeOfDayChosen, trackTimeOfDay),
        SIM_REALISM_FLAGS[next.realism]
      );
    },
    [session, getTrackEnv, trackTimeOfDay]
  );

  /** Race control's calls in the room race under way, its own and the race director's (RaceDirectorDialog, WatchHud) */
  const [directorCalls, setDirectorCalls] = useState<StewardCall[]>([]);

  /** The drivers of the multiplayer race under way and their cars, for its results file */
  const raceDriversRef = useRef<{ raceId: string; drivers: Map<string, { code: string; name: string; car?: string; ai?: boolean; number?: string; team?: string }> } | null>(null);

  /**
   * A multiplayer race was started (by us as host, or by the host): line up in our grid slot behind the lights. Taken
   * up after its start with a car on its grid (the page was reloaded), the car comes back from its pit box once the
   * host says where it had got to. `watch`: watched instead (a car that can't come back)
   */
  const startMpRace = useCallback(
    (start: RaceStartInfo, watch = false) => {
      const mp = getMultiplayerManager();
      // The lobby's players, and a room's AI drivers
      const roster = raceRosterOf(mp.lobby);
      const profile = settingsRef.current.profile;
      // A race this host stepped out of earlier is over for it now
      session?.keepRaceBook(null);
      setDirectorCalls([]);
      // Not on its grid: watching it (a spectator, a host running it from outside, a member who came in after the start,
      // a scheduled race's car its server made the grid without)
      const spectating = watchesMpRace(start, mp.localPeerId, watch);
      const race = new MultiplayerRace(start, track.totalLengthM, mp.localPeerId, profile, roster, { spectating, pitLane: track.pitLane != null });
      race.setRaceFlag(mp.lobby?.raceFlag);
      // Taken up after the lights (a reload, or a spectator coming in late): race control's calls so far come again,
      // and a car on the grid waits off the road for the host's record of it (onRaceResume)
      const late = !mp.isHost && !mp.inScheduledRace && race.underWay(mp.raceNowMs());
      if (late && !spectating) race.beginRejoin();
      if (late && !watch) mp.requestRejoin(start.id, !spectating);
      if (watch || (mp.inScheduledRace && spectating)) race.announceInfo(tr("game.raceControl.noRejoin"), tr("game.raceControl.noRejoinDetail"));
      // The car's own penalties under the race director's flag go to the host, which calls them
      race.onFlagPenalty = ({ n, why }) => void mp.sendFlagPenalty(n, why);
      // Who raced what, for the results file: the lobby as the lights came on (players may leave before the flag), with
      // the room's entry list (number, team)
      const playerOf = new Map((mp.lobby?.players ?? []).map((p) => [p.peerId, p] as const));
      raceDriversRef.current = {
        raceId: start.id,
        drivers: new Map(
          roster.map((p) => {
            const lp = playerOf.get(p.peerId);
            return [p.peerId, { code: p.code, name: p.name, car: lp?.vehicle ?? start.vehicle, ai: isRoomAiId(p.peerId), ...entryFields(lp) }];
          })
        ),
      };
      // The official result: the finish goes to the race server or the host; a room's host keeps the book itself
      race.onFinish = (finish) => mp.sendRaceFinish(finish);
      if (mp.isHost && !mp.inScheduledRace) {
        race.collectResults((result) => mp.sendRaceResult(result));
        // The room's race control, when its host switched it on: run here, its calls to every guest
        // (its AI cars judged but never called: their ids from this host's own start)
        if (start.rules?.stewards) race.runStewards((call) => mp.sendSteward({ type: "steward", id: start.id, call }), start.grid.filter(isRoomAiId));
        // The host is race director too, race control on or off: its calls by hand go to everyone the same way
        race.runDirector((call) => mp.sendSteward({ type: "steward", id: start.id, call }));
      }
      // A scheduled race the server runs on the car's own setup: on before the car switch and the grid, the player's
      // own back when the session leaves the race (race-fixed-setup.ts)
      startSession({ kind: "mp", race, ...(mp.inScheduledRace && mp.scheduledRace?.fixedSetup ? { fixedSetup: true as const } : {}) });
      // A scheduled race is driven to the week's rules: its assists and realism, a dry track. On the car and the road
      // now, before the car switch and the grid (race-entry.ts): React's render would bring them only after the
      // placement, with practice's rain, tyres and TC/ABS still on the car held on the grid
      if (mp.inScheduledRace) {
        // Said on the grid too, until the lights (the clock not yet measured: the grid's usual half minute)
        const toLightsMs = mp.clockSynced ? start.lightsStartHostMs - mp.raceNowMs() : RACE_COUNTDOWN_MS;
        setGridRules((prev) => ({
          seq: (prev?.seq ?? 0) + 1,
          rules: withRaceAids(raceRulesOf(mp.scheduledRace), start.vehicle ?? mp.scheduledRace?.vehicle),
          untilMs: Date.now() + Math.min(RACE_COUNTDOWN_MS, Math.max(GRID_RULES_MIN_MS, toLightsMs)),
        }));
        const next = applyScheduledRaceRules();
        // No room's weather carries into the race server's race: a room's host or guest left for it
        guestWeatherSyncedRef.current = false;
        setRoomConditions(null);
        enterRaceNow(next);
      }
      // The class may rule out the current car, or the race names one car for everyone (a scheduled race): take it,
      // or the first allowed one (after the session reset, so the swap finds no replay or AI field to carry over)
      const switchTo = spectating ? null : roomCarSwitch(start, vehicleModelRef.current);
      const modSwap = switchTo || spectating ? null : modCarSwap(carIdRef.current, mp.inScheduledRace);
      if (switchTo) changeCar(raceCarFor(switchTo, mp.inScheduledRace).id);
      else if (modSwap) changeCar(modSwap);
      if (!mp.inScheduledRace && !mp.isHost && !guestWeatherSyncedRef.current && (start.weather || start.timeOfDay || start.timeScale !== undefined)) {
        // Fallback for guests if the host did not send a live WeatherSyncState snapshot before race start
        const env = getTrackEnv();
        const cur = env.weather.conditions;
        const nextCond = effectiveConditions(cur, {
          weather: start.weather,
          timeOfDay: start.timeOfDay,
          timeScale: start.timeScale,
        });
        if (nextCond.weather !== cur.weather || nextCond.timeOfDay !== cur.timeOfDay || nextCond.timeScale !== cur.timeScale) {
          guestWeatherSyncedRef.current = true;
          env.setConditions(nextCond);
        }
      }
      const physics = session?.car;
      if (physics && !race.rejoinWaiting) {
        const rolling = start.startType === "rolling";
        physics.resetToStartGrid(rolling, race.gridSlot, rolling ? start.grid.length : undefined, true);
        race.lapClock.reset(physics.sMeters);
        if (rolling) race.startRollingFormation(physics.vxMs, track.pitLane?.limitKmh);
      }
    },
    [session, track, changeCar, startSession, applyScheduledRaceRules, enterRaceNow]
  );
  const startMpRaceRef = useRef(startMpRace);
  startMpRaceRef.current = startMpRace;

  /**
   * Takes up a race the host started on this circuit. Before the circuit has loaded it waits (the scene picks it up
   * once ready); loaded but still on the loading screen, it starts straight away from there.
   */
  const takeRaceStart = useCallback(
    (start: RaceStartInfo) => {
      // Not loaded yet (the menus can show before the circuit has): the loading screen comes back until it is
      if (!session?.getSnapshot().assetsReady) {
        pendingRaceStart = start;
        // The loading screen may be offering the menus: it waits for the circuit instead
        setStartWaiting((n) => n + 1);
        session?.setPreferMenu(false);
        if (session && phaseRef.current !== "loading") {
          setLoadingVisible(true);
          setPhase("loading");
        }
        return;
      }
      if (phaseRef.current === "loading") {
        session.unlockAudio();
        setLoadingVisible(false);
      }
      startMpRaceRef.current(start);
    },
    [session, setPhase]
  );

  /**
   * Enters private-room qualifying on this circuit. If the circuit is still loading, parks the qualifying session id
   * so it starts as soon as `assetsReady` becomes true (mirroring `takeRaceStart`).
   */
  const takeQualifyingStart = useCallback(
    (quali: RoomSessionInfo, expectedTrackId: string) => {
      // Not loaded yet (the menus can show before the circuit has): the loading screen comes back until it is
      if (!session?.getSnapshot().assetsReady) {
        pendingQualifying = { id: quali.id, trackId: expectedTrackId };
        setStartWaiting((n) => n + 1);
        session?.setPreferMenu(false);
        if (session && phaseRef.current !== "loading") {
          setLoadingVisible(true);
          setPhase("loading");
        }
        return;
      }
      if (phaseRef.current === "loading") {
        session.unlockAudio();
        setLoadingVisible(false);
      }
      const mp = getMultiplayerManager();
      const lobbyNow = mp.lobby;
      if (lobbyNow) {
        // The race's rules hold in qualifying too: the class's car, and no mod car with physics of its own
        const switchTo = roomCarSwitch(lobbyNow.settings, vehicleModelRef.current);
        const modSwap = switchTo ? null : modCarSwap(carIdRef.current, mp.inScheduledRace);
        if (switchTo) changeCar(raceCarFor(switchTo, mp.inScheduledRace).id);
        else if (modSwap) changeCar(modSwap);
      }
      startSession({ kind: "practice" });
      session.car.resetToStartGrid(true);
    },
    [session, changeCar, startSession, setPhase]
  );

  // ---- Laps, ghosts, leaderboards
  /** The board for what the player drives with now: their assists and realism, today's surface, this physics revision */
  const currentBoard = useCallback(
    (): LapConditions =>
      lapConditionsNow({
        assists: session?.car.assistPreset ?? DEFAULT_ASSIST_PRESET,
        compound: session?.car.tireCompound ?? "soft",
        lineWaterMm: getTrackEnv().weather.lineWaterMm,
        realism: settingsRef.current.realism,
        vehicle: vehicleModelRef.current,
        trackId,
      }),
    [session, getTrackEnv, trackId]
  );
  const refreshLeaderboard = useCallback(async () => {
    // Several refreshes can overlap (car change, a saved lap): only the latest may land
    const req = ++leaderboardReqRef.current;
    const vehicleNow = vehicleModelRef.current;
    // A mod car's bests are its own, never its vehicle model's own car's (nor the other way round)
    const modCarNow = lapModCarOf(carIdRef.current);
    const [local, all] = await Promise.all([
      localLeaderboard(trackId, vehicleNow, modCarNow).catch((): LeaderboardEntry[] => []),
      listBestLaps().catch((): LapRecording[] => []),
    ]);
    if (req !== leaderboardReqRef.current) return;
    setLocalLaps(local);
    setBoardVersion((v) => v + 1);
    setAllTimeBestLap(selectCarBestLap(all, trackId, vehicleNow, modCarNow));
  }, [trackId]);

  /** Races the personal best of this car as the ghost, replacing whichever lap was chosen */
  const loadPbGhost = useCallback(async () => {
    // A ghost picked (or another car's PB requested) while this one loads wins over it
    const req = ++ghostReqRef.current;
    // The best on the board the player is driving now (an assisted best is not their pro reference), of this very car: a
    // mod car's own, never its vehicle model's own car's
    const rec = await loadBestLap(trackId, vehicleModelRef.current, lapBoardClass(currentBoard()), lapModCarOf(carIdRef.current)).catch(() => null);
    if (req !== ghostReqRef.current) return;
    ghostSourceRef.current = "pb";
    // A best from an earlier version of the circuit is moved onto this one
    session?.setGhost(rec ? new GhostPlayer(alignGhostToTrack(rec, track).recording) : null);
    session?.lapRecorder.setContext({ personalBestMs: rec?.lapTimeMs ?? null });
  }, [session, trackId, currentBoard, track]);

  // The latest lap is this car's: a mod car's own, apart from its vehicle model's own car's
  const latestModCar = lapModCarOf(carId);
  useEffect(() => {
    // This visit's laps are compared with this car's on this circuit only
    setSessionLaps([]);
    let cancelled = false;
    setAnalysisOpen(false);
    void loadLatestLap(trackId, vehicleModel, latestModCar)
      .then((rec) => {
        if (!cancelled) setLatestLap(rec);
      })
      .catch(() => {
        if (!cancelled) setLatestLap(null);
      });
    return () => {
      cancelled = true;
    };
  }, [trackId, vehicleModel, latestModCar]);

  /**
   * The support card's view of the session on track (support-card.ts): laps driven, a personal best among them, and a
   * race already counted at its flag. Starts again with each session.
   */
  const cardSession = useRef({ laps: 0, pb: false, raced: false });
  useEffect(() => {
    cardSession.current = { laps: 0, pb: false, raced: false };
  }, [sessionSeq]);

  const onLapCompleted = useCallback(
    (summary: LapSummaryData, recording: LapRecording) => {
      cardSession.current.laps++;
      if (summary.isPersonalBest && summary.valid && !summary.autopilot) cardSession.current.pb = true;
      // Any lap can be analysed, a cut one too; the reference best is the saved one (refreshLeaderboard, after a save)
      if (recording.data.length > 0) {
        // The driver's totals (driver-stats.ts): the lap's distance
        recordLapDistance(recording.trackLengthM ?? 0);
        const valid = summary.valid && !summary.autopilot;
        setSessionLaps((prev) => [{ recording, valid, lapNumber: summary.lapNumber }, ...prev].slice(0, 20));
        setLatestLap(recording);
        // A mod car's laps name it (LapRecording.modCar): they are kept as its own, apart from its vehicle model's
        if (valid) setAllTimeBestLap((prev) => (!prev || recording.lapTimeMs < prev.lapTimeMs ? recording : prev));
        void saveLatestLap(recording);
      }
      if (settingsRef.current.hud.lapSummary) {
        // A new card: an upload still out for the last one must not land on it
        submitReqRef.current++;
        setLapSummary({ summary, recording });
        setSubmitState("idle");
        setSubmitRank(null);
        setSubmitError(null);
      }
      // A new lap of the time trial: the last one's upload line has said its piece (a faster lap brings its own)
      if (activeTrialRef.current) setTrialUpload(null);
      // A lap of the time trial that is never sent says why on its panel (#9)
      const lapTrial = trialOfLap(activeTrialRef.current, recording);
      const skipped = lapTrial ? trialLapSkipped(summary, Boolean(carById(carIdRef.current).mod) || !lapGoesOnBoards(recording)) : null;
      if (lapTrial && skipped) showTrialUpload(lapTrial.id, recording, skipped);
      // Every lap the player drove counts towards the circuit's laps driven, a cut one too
      if (!summary.autopilot) countUsageLap();
      if (!summary.valid || summary.autopilot) return;
      // The lap board opens at a lap's end (its setting allowing) and shows the new place once the upload answers
      signalBoardLap({ kind: "lap" });
      // A ghost chosen (or another car's best requested) while this saves wins over it
      const ghostReq = ghostReqRef.current;
      // The upload this lap's card may show the result of (a later card, or a manual upload, takes over)
      const submitReq = submitReqRef.current;
      // A mod car shares its vehicle model's id, but its laps name it (LapRecording.modCar): its best and ghost are saved
      // as its own, never in place of the model's own car's (ghost-store.ts). A mod circuit's laps keep their own id
      void saveBestLapIfFaster(recording)
        .then((saved) => {
          if (saved) {
            if (
              ghostSourceRef.current === "pb" &&
              ghostReq === ghostReqRef.current &&
              recording.vehicle === vehicleModelRef.current &&
              lapModCar(recording) === lapModCarOf(carIdRef.current)
            ) {
              // Newer than any best still loading from before this lap
              ghostReqRef.current++;
              session?.setGhost(new GhostPlayer(recording));
            }
            void refreshLeaderboard();
            accountActions.pushSoon();
          }
          // A lap faster than this browser's lap on its online board goes up by itself, and so does the best lap of
          // this week's challenge (which an older, faster lap of the same kind doesn't stand in for), under the
          // player's name, the one the game picked included, unless they turned this off. Measured against the board,
          // not the local personal best: a best set before the board began never went up, and a returning driver's
          // slower laps still belong on it. A failure offers a retry on the lap card; a board out of reach is asked
          // again now, and if it still doesn't answer the lap waits and goes up once it does
          // A lap with mod content is the player's own: nothing goes up, and the card doesn't offer it
          if (!lapGoesOnBoards(recording)) return;
          const preferredEvent = session?.getSnapshot().timeTrial?.eventId;
          // A lap of the time trial being driven: the time trial panel says what became of it. One that missed the
          // trial's rules says which (the board's own check), and still goes up on the open board as any lap does
          const forTrial = lapTrial;
          const trialMiss = forTrial ? trialLapMiss(recording, forTrial, Date.now()) : null;
          const tell = forTrial && !trialMiss ? (upload: TrialUploadState) => showTrialUpload(forTrial.id, recording, upload) : null;
          if (forTrial && trialMiss) showTrialUpload(forTrial.id, recording, { state: "notEligible", reason: trialMiss });
          const week = challengeOf(recording, Date.now(), preferredEvent);
          const weekBest = week ? loadChallengeBest(week, recording.conditions?.physicsVersion) : null;
          const board = boardKeyOf(recording);
          const boardBest = board ? loadBoardBest(board) : null;
          const beatsBoard = board !== null && (boardBest === null || recording.lapTimeMs < boardBest);
          if (!beatsBoard && !(week && (weekBest === null || recording.lapTimeMs < weekBest))) return tell?.({ state: "notFaster" });
          const profile = settingsRef.current.profile;
          // Only a board that said it is off keeps a lap here; one that hasn't answered yet is tried
          if (boardStateRef.current === "off") return tell?.({ state: "failed", reason: TRIAL_BOARD_OFF, waiting: false });
          // Automatic posting off is the player's choice, not a rule the lap missed: the panel offers Post
          if (!profile.autoUpload) return tell?.({ state: "autoOff" });
          const shown = () => submitReq === submitReqRef.current;
          // A name the board won't take is not sent again lap after lap: the card says why and offers another
          const refused = nameProblem(profile.name) ?? (refusedNameRef.current?.name === profile.name ? refusedNameRef.current.error : null);
          if (refused) {
            if (shown()) {
              setSubmitState("error");
              setSubmitError(refused);
            }
            tell?.({ state: "failed", reason: refused, waiting: false });
            return;
          }
          if (shown()) setSubmitState("sending");
          tell?.({ state: "sending" });
          const upload = postLapAs(recording, profile, "auto", { event: preferredEvent });
          trackUpload(upload);
          return upload.then((res) => {
            if (forTrial && !trialMiss) noteTrialAnswer(forTrial, recording, res);
            if (res.ok) setBoardVersion((v) => v + 1);
            if (res.ok && res.rank !== undefined) signalBoardLap({ kind: "result", rank: res.rank, total: res.total ?? null, realism: recording.conditions?.realism });
            if (res.taken) refusedNameRef.current = { name: profile.name, error: res.error ?? "This name is taken" };
            if (!shown()) return;
            // The board holding a faster lap of this driver's (from another device) is no failure: nothing to show
            setSubmitState(cardStateOf(res, true));
            setSubmitRank(placeOf(res));
            setSubmitError(res.ok || res.notFaster ? null : (res.error ?? null));
            waitingCardRef.current = res.unreachable ? { req: submitReq, recordedAt: recording.recordedAt } : null;
          });
        })
        .catch(() => {
          if (lapTrial && !skipped) showTrialUpload(lapTrial.id, recording, { state: "failed", reason: null, waiting: false });
        });
    },
    [session, refreshLeaderboard, postLapAs, showTrialUpload, noteTrialAnswer]
  );
  useEffect(() => session?.onLapCompleted(onLapCompleted), [session, onLapCompleted]);

  /**
   * Uploads the shown lap: by hand with automatic posting off, or again after an upload failed. `driver`: the name
   * just changed to (the settings don't show it until the next render)
   */
  const handleSubmitLap = useCallback(async (driver?: { name: string; code: string }) => {
    const rec = lapSummary?.recording;
    if (!rec || !lapGoesOnBoards(rec)) return;
    const as = driver ?? settingsRef.current.profile;
    const req = ++submitReqRef.current;
    const problem = nameProblem(as.name);
    if (problem) {
      setSubmitState("error");
      setSubmitError(problem);
      return;
    }
    setSubmitState("sending");
    const upload = postLapAs(rec, as, "hand", { event: session?.getSnapshot().timeTrial?.eventId });
    trackUpload(upload);
    const res = await upload;
    noteTrialAnswerRef.current(null, rec, res);
    if (res.ok) setBoardVersion((v) => v + 1);
    if (res.ok && res.rank !== undefined) signalBoardLap({ kind: "result", rank: res.rank, total: res.total ?? null, realism: rec.conditions?.realism });
    if (res.taken) refusedNameRef.current = { name: as.name, error: res.error ?? "This name is taken" };
    // The card was closed or replaced by another lap meanwhile: this answer is not about the one shown
    if (req !== submitReqRef.current) return;
    setSubmitState(cardStateOf(res, false));
    setSubmitRank(placeOf(res));
    setSubmitError(res.ok ? null : (res.error ?? null));
    waitingCardRef.current = res.unreachable ? { req, recordedAt: rec.recordedAt } : null;
  }, [lapSummary, postLapAs]);
  /**
   * Posts a saved best that isn't on its online board (Your best laps): one whose upload failed, set while posting was
   * off, or set before the board began. Resolves with the board's answer; a refusal is remembered with its reason
   */
  const handlePostBest = useCallback(async (entry: LeaderboardEntry): Promise<SubmitResult> => {
    const rec = entry.conditions ? await loadBestLap(entry.trackId, entry.vehicle, lapBoardClass(entry.conditions), lapModCar(entry)).catch(() => null) : null;
    // A faster lap saved meanwhile replaced this one: the list reloads with it
    if (!rec || rec.lapTimeMs !== entry.lapTimeMs || rec.recordedAt !== entry.recordedAt) return { ok: false, error: tx("lapNoLongerSaved") };
    const as = settingsRef.current.profile;
    const refused = nameProblem(as.name) ?? (refusedNameRef.current?.name === as.name ? refusedNameRef.current.error : null);
    if (refused) {
      saveBoardMiss(rec, refused);
      return { ok: false, error: refused };
    }
    const res = await postLapAs(rec, as, "hand");
    if (res.ok) setBoardVersion((v) => v + 1);
    if (res.taken) refusedNameRef.current = { name: as.name, error: res.error ?? "This name is taken" };
    return res;
  }, [tx, postLapAs]);
  /**
   * Sends the laps that couldn't reach the board (board-queue.ts), when it answers again or the name changes. A lap the
   * card still shows gets the board's answer there. `as`: a name just taken (the settings don't show it until the next
   * render)
   */
  const flushQueued = useCallback((as?: { name: string; code: string }) => {
    const flush = flushQueuedLaps({
      driver: () => {
        const p = as ?? settingsRef.current.profile;
        return nameProblem(p.name) || refusedNameRef.current?.name === p.name ? null : { name: p.name, code: p.code };
      },
      autoUpload: () => settingsRef.current.profile.autoUpload,
      loadBest: (trackId, vehicle, board) => loadBestLap(trackId, vehicle, board),
      onPosted: (rec, res) => {
        noteTrialAnswerRef.current(null, rec, res);
        if (res.ok) setBoardVersion((v) => v + 1);
        if (res.taken) {
          const taken = settingsRef.current.profile;
          refusedNameRef.current = { name: taken.name, error: res.error ?? "This name is taken" };
          // A made-up name another driver holds: the laps still waiting go up under a new one
          void takeNewNameRef.current({ name: taken.name, code: taken.code }).then((next) => {
            if (next) flushQueuedRef.current(next);
          });
        }
        const card = waitingCardRef.current;
        if (!card || card.recordedAt !== rec.recordedAt || card.req !== submitReqRef.current) return;
        if (!res.unreachable) waitingCardRef.current = null;
        setSubmitState(cardStateOf(res, true));
        setSubmitRank(placeOf(res));
        setSubmitError(res.ok || res.notFaster ? null : (res.error ?? null));
      },
    });
    // A rename waits for these too, so their laps move with the rest (and still for an upload already on its way)
    trackUpload(flush);
  }, []);
  flushQueuedRef.current = flushQueued;
  /**
   * A new driver name, from the Display settings or the lap card: checked, then claimed on the online board, where the
   * laps and race results under the old name move with it. The name and code once it has taken, else why it didn't.
   * Nothing changes here until the board has said yes.
   */
  const confirmDriverName = useCallback(() => {
    setSettings((s) => {
      const next = confirmDriverProfileName(s.profile);
      return next === s.profile ? s : { ...s, profile: next };
    });
  }, []);
  const renameDriver = useCallback(async (raw: string): Promise<{ error: string } | { name: string; code: string }> => {
    const name = sanitizeDriverName(raw);
    const prev = settingsRef.current.profile;
    if (name === prev.name) {
      if (prev.generated) confirmDriverName();
      return { name, code: prev.code };
    }
    const problem = nameProblem(name);
    if (problem) return { error: problem };
    // A code the game derived from its own made-up name follows the new name; one the player set stays
    const code = prev.generated ? codeFromName(name) : prev.code;
    // An upload still on its way goes up under the old name first, so its lap moves with the rest
    await uploadingRef.current?.catch(() => {});
    // A board that hasn't answered is asked now: the name doesn't change while it is out of reach (renameOnBoard)
    if (boardStateRef.current !== "off") {
      const res = await renameOnBoard(prev.name, name, code);
      if (!res.ok) return { error: res.error ?? tx("nameNotChanged") };
    }
    setSettings((s) => ({ ...s, profile: { ...s.profile, name, code, generated: false } }));
    refusedNameRef.current = null;
    // The boards (the challenge box among them) are read again under the new name, and laps held back by the old one go
    // up (under the new name: the settings don't show it until the next render)
    setBoardVersion((v) => v + 1);
    if (boardStateRef.current === "on") flushQueued({ name, code });
    return { name, code };
  }, [confirmDriverName, flushQueued, tx]);
  const renameFromSettings = useCallback(async (raw: string) => {
    const res = await renameDriver(raw);
    return "error" in res ? boardWords(res.error) : null;
  }, [renameDriver]);

  const closeLapSummary = useCallback(() => {
    submitReqRef.current++;
    setLapSummary(null);
  }, []);

  /** Uses a lap from the leaderboard (or a file) as the ghost */
  const raceGhost = useCallback((rec: LapRecording | null) => {
    if (!rec) return;
    ghostReqRef.current++;
    // A lap from another version of the circuit (a downloaded or older file) is moved onto this one
    session?.setGhost(new GhostPlayer(alignGhostToTrack(rec, track).recording));
    ghostSourceRef.current = "other";
    setSettings((prev) => (prev.ghost ? prev : { ...prev, ghost: true }));
  }, [session, track]);

  const [setupBoardNotice, setSetupBoardNotice] = useState<{ text: string; vehicle: VehicleModelId; undo?: () => void } | null>(null);
  useEffect(() => {
    setSetupBoardNotice(null);
  }, [trackId, vehicleModel, session]);
  const handleApplyLeaderboardSetup = useCallback(
    async (entry: LeaderboardEntry) => {
      const targetVehicle = vehicleModelRef.current;
      const startSession = sessionRef.current;
      let fetchFailed = false;
      let rec = null;
      if (!entry.setup) {
        if (entry.source === "remote" && entry.id) {
          try {
            rec = await fetchRemoteGhost(entry.id);
            if (!rec) fetchFailed = true;
          } catch {
            fetchFailed = true;
          }
        } else {
          rec = await loadBestLap(entry.trackId, entry.vehicle, entry.conditions ? lapBoardClass(entry.conditions) : null, lapModCar(entry)).catch(() => null);
        }
      }
      // Drop stale result if the player switched cars or sessions while downloading
      if (vehicleModelRef.current !== targetVehicle || sessionRef.current !== startSession) return;
      // A fixed-setup time trial or race runs the car's own setup: another driver's waits until it is over
      const held = setupLockRef.current;
      if (held?.setup) {
        setSetupBoardNotice({ text: tx(held.race ? "setupFixedRace" : held.weekly ? "setupFixedWeekly" : "setupFixedTrial"), vehicle: targetVehicle });
        return;
      }
      const setup = entry.setup ?? rec?.setup ?? null;
      if (!setup) {
        setSetupBoardNotice({
          text: fetchFailed ? tx("setupLoadFailed", { driver: entry.name }) : tx("setupMissing", { driver: entry.name }),
          vehicle: targetVehicle,
        });
        return;
      }
      const snap = sessionRef.current?.getSnapshot();
      const prevChassis = snap?.chassisSetup ?? chassisSetup;
      const prevTyre = snap?.tyreSetup ?? tyreSetup;
      const prevCompound = snap?.tireCompound ?? tireCompound;
      const prevAero = aeroPreset;
      const prevTuner = garageTunerFrom(snap?.telemetry.liveTuner ?? telemetry.liveTuner);
      const resolved = resolveSetupForCar(
        setup,
        targetVehicle,
        prevTyre,
        (t) => clampTyreSetup(targetVehicle, t),
        prevCompound,
        prevAero,
        prevTuner,
        prevChassis.fuelDeltaKg,
        settingsRef.current.assistPreset,
      );
      const keepChallengeCompound = snap?.timeTrial?.vehicle === targetVehicle;
      handleChangeChassisSetup(resolved.chassis);
      handleChangeTyreSetup(resolved.tyre);
      if (!keepChallengeCompound) handleTireCompoundChange(resolved.compound);
      handleAeroPresetChange(resolved.aero);
      handleChangeLiveTuner(resolved.tuner);
      setSetupBoardNotice({
        text: tx("setupApplied", { driver: entry.name, summary: summarizeSharedSetup(setup) }),
        vehicle: targetVehicle,
        undo: () => {
          if (vehicleModelRef.current !== targetVehicle || sessionRef.current !== startSession) return;
          handleChangeChassisSetup(prevChassis);
          handleChangeTyreSetup(prevTyre);
          if (!keepChallengeCompound) handleTireCompoundChange(prevCompound);
          handleAeroPresetChange(prevAero);
          handleChangeLiveTuner(prevTuner);
        },
      });
    },
    [
      aeroPreset,
      chassisSetup,
      defaultTyreSetup,
      handleAeroPresetChange,
      handleChangeChassisSetup,
      handleChangeLiveTuner,
      handleChangeTyreSetup,
      handleTireCompoundChange,
      telemetry.liveTuner,
      tireCompound,
      tx,
      tyreSetup,
    ],
  );

  const handleRaceGhostEntry = useCallback(
    async (entry: LeaderboardEntry) => {
      const rec =
        entry.source === "remote" && entry.id
          ? await fetchRemoteGhost(entry.id).catch(() => null)
          : await loadBestLap(entry.trackId, entry.vehicle, entry.conditions ? lapBoardClass(entry.conditions) : null, lapModCar(entry)).catch(() => null);
      raceGhost(rec);
    },
    [raceGhost]
  );

  const handleImportGhost = useCallback(
    async (file: File) => {
      const rec = await importLapFile(file).catch(() => null);
      if (rec && rec.trackId === trackId) raceGhost(rec);
    },
    [raceGhost, trackId]
  );

  const handleExportDriverKey = useCallback(() => {
    const { name, code } = settingsRef.current.profile;
    setDriverKeyNotice(
      exportDriverKeyFile(name, code)
        ? tx("keySaved")
        : tx("noKeyYet")
    );
  }, [tx]);

  const handleExportProfile = useCallback(() => {
    const { name, code } = settingsRef.current.profile;
    setDriverKeyNotice(exportProfileFile(name, code) ? tx("saveAllSaved") : tx("saveAllBlocked"));
  }, [tx]);

  const handleImportDriverKey = useCallback(async (file: File, keyOnly = false) => {
    const req = ++keyImportReqRef.current;
    const res = await importDriverKeyFile(file, keyOnly);
    if (req !== keyImportReqRef.current) return;
    if (!res.ok) {
      setDriverKeyNotice(res.error);
      return;
    }
    // A Save all file wrote the settings and progress: the page starts again on them, before anything here saves over
    if (res.restored) {
      window.location.reload();
      return;
    }
    // A previous "this name is taken" refusal was for the old key: clear it now that this browser holds the imported one
    refusedNameRef.current = null;
    const before = settingsRef.current.profile;
    const fileIdentity = { name: res.name, code: res.code };
    const fromFile = applyImportedDriverIdentity(before, fileIdentity);
    if (fromFile !== before) {
      setSettings((s) => ({ ...s, profile: applyImportedDriverIdentity(s.profile, fileIdentity) }));
    }
    const fileNoticeName = resolveImportedDriverName(fileIdentity);
    setDriverKeyNotice(fileNoticeName ? tx("keyImportedFor", { name: fileNoticeName }) : tx("keyImported"));
    setBoardVersion((v) => v + 1);

    let flushAs: { name: string; code: string } | undefined =
      fromFile !== before ? { name: fromFile.name, code: fromFile.code } : undefined;
    if (boardStateRef.current !== "off") {
      const looked = await lookupDriverByKey(res.name || undefined).catch(() => null);
      if (req !== keyImportReqRef.current) return;
      const cur = settingsRef.current.profile;
      const untouched =
        (cur.name === fromFile.name && cur.code === fromFile.code) ||
        (cur === before);
      if (!untouched) {
        flushAs = undefined;
      } else if (looked && (looked.name || looked.nameKey || looked.code)) {
        const resolved = applyImportedDriverIdentity(before, looked, fileIdentity);
        flushAs = { name: resolved.name, code: resolved.code };
        if (resolved.name !== fromFile.name || resolved.code !== fromFile.code || resolved.generated !== fromFile.generated) {
          setSettings((s) =>
            s.profile.name === fromFile.name && s.profile.code === fromFile.code
              ? { ...s, profile: { ...s.profile, name: resolved.name, code: resolved.code, generated: resolved.generated } }
              : s
          );
          if (resolved.name !== fromFile.name) setBoardVersion((v) => v + 1);
        }
        const resolvedNoticeName = resolveImportedDriverName(looked, fileIdentity);
        if (resolvedNoticeName) setDriverKeyNotice(tx("keyImportedFor", { name: resolvedNoticeName }));
      }
    }
    if (boardStateRef.current === "on") flushQueued(flushAs);
  }, [flushQueued, tx]);

  const handleExportBest = useCallback(async () => {
    const rec = await loadBestLap(trackId, vehicleModelRef.current, lapBoardClass(currentBoard()), lapModCarOf(carIdRef.current)).catch(() => null);
    if (rec) exportLapFile(rec);
  }, [trackId, currentBoard]);

  // ---- Wheel force meter
  const handleApplySuggestedGain = useCallback(() => {
    const gain = wheelFfb.meter.suggestedGain;
    if (gain === null) return;
    const vehicle = vehicleModelRef.current;
    setSettings((prev) => ({
      ...prev,
      wheel: {
        ...prev.wheel,
        ffbPerCar: {
          ...prev.wheel.ffbPerCar,
          [vehicle]: { gain, minForce: prev.wheel.ffbPerCar?.[vehicle]?.minForce ?? prev.wheel.ffbMinForce },
        },
      },
    }));
    wheelFfb.resetMeter();
  }, []);

  const [localPeerId, setLocalPeerId] = useState("");
  /** The title menu's panel on its next visit (back to the lobby after a race); used up once the title is left */
  const [titleInitialPanel, setTitleInitialPanel] = useState<"multiplayer" | null>(null);
  /** The career's keep racing links: the lap board or the race setup, opened on the title menu under the career screen */
  const [titleOpenRequest, setTitleOpenRequest] = useState<React.ComponentProps<typeof TitleMenu>["openRequest"]>(null);
  const handleBackToLobby = useCallback(() => {
    // The room's lobby, or after a scheduled race the open races: both are on the Multiplayer panel
    setTitleInitialPanel("multiplayer");
    leaveSession();
  }, [leaveSession]);
  backToLobbyRef.current = handleBackToLobby;
  /**
   * The last online race's kept replay: from the lobby (the title's Multiplayer panel) the car goes on track for it,
   * parked on the grid, and comes back to the lobby when it closes; on track (the pause menu) it opens at once
   */
  const handleWatchLastRace = useCallback(() => {
    const sess = sessionRef.current;
    if (!sess) return;
    if (phaseRef.current === "title") {
      whenCircuitReady(() => {
        startSession({ kind: "practice" });
        sess.car.resetToStartGrid(false);
        if (sess.openKeptReplay({ fromStart: true, play: true })) keptFromLobbyRef.current = true;
        else handleBackToLobby();
      });
      return;
    }
    sess.endPause();
    sess.openKeptReplay({ fromStart: true, play: true });
  }, [whenCircuitReady, startSession, handleBackToLobby]);

  /** The Settings screen, over the title menu or the pause menu, and where it opens */
  const [settingsOpen, setSettingsOpen] = useState<{ from: "title" | "pause"; category?: SettingsCategory; tab?: string } | null>(null);
  // Settings > Display > HUD > Edit layout: the live HUD's layout editor stands in for Settings until Done or Cancel
  const [hudEditing, setHudEditing] = useState(false);
  useEffect(() => {
    if (phase !== "title" && phase !== "driving") setHudEditing(false);
  }, [phase]);
  const openSettings = useCallback(
    (from: "title" | "pause", category?: SettingsCategory, tab?: string) => {
      // Opened from the car (the HUD's "pedals not set up"): the session pauses under it, as from the pause menu
      if (from === "pause" && !session?.getSnapshot().paused) session?.togglePause();
      setSettingsOpen({ from, category, tab });
    },
    [session]
  );
  const closeSettings = useCallback(() => setSettingsOpen(null), []);
  // Signed out with accounts on: the Lap times panel and the first lap on a board offer Settings > Account
  const signedOut = useAccountState().phase === "signed-out";
  // Every way out of the pause (the touch pause button, a wheel's pause button, a race restart) closes it too
  const wasPausedRef = useRef(paused);
  useEffect(() => {
    const resumed = wasPausedRef.current && !paused;
    wasPausedRef.current = paused;
    if (settingsOpen?.from === "pause" && (resumed || phase !== "driving")) setSettingsOpen(null);
    if (settingsOpen?.from === "title" && phase !== "title") setSettingsOpen(null);
  }, [settingsOpen, paused, phase]);

  /** First-run setup again, from Settings > Controls > Device: back where Settings was opened from when done */
  const runSetupAgain = useCallback(() => {
    const from = settingsOpen?.from ?? "title";
    setSettingsOpen(null);
    wizardReturnRef.current = from;
    setWizardMode("again");
    setPhase("wizard");
  }, [settingsOpen, setPhase]);

  /** Warm the driving HUD chunk once the initial loading cover clears so clicking Drive shows the HUD immediately */
  useEffect(() => {
    if (loadingVisible) return;
    let idle = 0;
    let timer = 0;
    const warm = () => {
      void loadTelemetryHud();
    };
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const cancelRic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
    if (ric) idle = ric(warm, { timeout: 2000 });
    else timer = window.setTimeout(warm, 200);
    return () => {
      if (idle && cancelRic) cancelRic(idle);
      if (timer) window.clearTimeout(timer);
    };
  }, [loadingVisible]);

  /** Title "Drive" / "Race AI": the first time through, the setup comes first */
  const handleTitleStart = useCallback(
    (race: boolean) => {
      noteLoadMilestone("driveClicked");
      void loadTelemetryHud();
      if (onboarded) {
        whenCircuitReady(() => startDriving(race));
        return;
      }
      pendingRaceRef.current = race;
      wizardReturnRef.current = "title";
      setWizardMode("first-run");
      setPhase("wizard");
    },
    [onboarded, startDriving, setPhase, whenCircuitReady]
  );

  const leaveWizard = useCallback(() => {
    // Setup run again from pause goes back to it (still paused)
    setPhase(wizardReturnRef.current === "pause" ? "driving" : "title");
  }, [setPhase]);

  const finishWizard = useCallback(() => {
    if (wizardMode === "first-run") {
      noteLoadMilestone("wizardFinished");
      saveOnboarded();
      setOnboarded(true);
      const race = pendingRaceRef.current;
      whenCircuitReady(() => startDriving(race));
    } else {
      leaveWizard();
    }
  }, [wizardMode, startDriving, leaveWizard, whenCircuitReady]);

  const handleWizardStep = useCallback((step: WizardStepId) => session?.setWizardStep(step), [session]);
  // The showroom films the car on the title screen (render/showroom-camera.ts)
  const handleShowroomCamera = useCallback((state: ShowroomState | null) => sessionRef.current?.setShowroom(state), []);
  const handleShowroomNudge = useCallback((yaw: number, pitch: number, zoom: number) => sessionRef.current?.nudgeShowroom(yaw, pitch, zoom), []);
  const handleShowroomPanels = useCallback((open: boolean) => sessionRef.current?.setCarPanels(open), []);

  /**
   * The loading screen going on by itself, loaded (no key to press): the sound starts at once where the page has had a
   * user gesture already, else with the first key, click, tap or controller button anywhere (the effect below); then the
   * title, and an invite's room joined, as the press did
   */
  const handleLoadingStart = useCallback(() => {
    // (a broadcast feed tries at once: OBS's browser source plays sound with no press, and nobody presses one there)
    const now = canUnlockNow(pageActivation()) || broadcast;
    if (now) session?.unlockAudio();
    setSoundOnInput({ session, hint: !now, done: false });
    // A race taken up from the loading screen has already left it: never send that session to the title
    if (phaseRef.current !== "loading") return;
    // Opened by the home page's Drive, the picks made there: out on track (a first run sets up the controls first)
    if (driveLink && !inviteRoom) {
      setDriveLink(false);
      handleTitleStart(false);
      return;
    }
    setPhase("title");
    // A driver still on the game's made-up name is asked for one first: the title opens on the Multiplayer panel with
    // the invite's code in its field (initialPanel, initialRoomCode), the panel asks, and the player presses Join
    // (net/invite-join.ts; before, the room was joined before the panel could ask)
    const streamer = loadStreamerMode();
    if (inviteRoom && inviteJoinsAtOnce({ askName: shouldAskMpName(settingsRef.current.profile), streamer, broadcast })) {
      getMultiplayerManager().joinRoom(inviteRoom);
      // In streamer mode the invite's code leaves the address bar once it is joined
      if (streamer) stripInviteRoomFromUrl();
    }
  }, [session, setPhase, inviteRoom, driveLink, handleTitleStart, broadcast]);
  const handleLoadingDone = useCallback(() => {
    setLoadingVisible(false);
    setSwapCover(null);
  }, []);
  /**
   * After the loading screen went on by itself: the session whose sound the first input starts (inside that input, the
   * gesture a browser asks for), and whether the title says so meanwhile (the page had no gesture yet)
   */
  const [soundOnInput, setSoundOnInput] = useState<{ session: DriveSession | null; hint: boolean; done: boolean } | null>(null);
  const gpuNoticeRef = useRef<string | null>(null);
  const soundArmedFor = soundOnInput && !soundOnInput.done ? soundOnInput.session : null;
  useEffect(() => {
    const armedFor = soundArmedFor;
    if (!armedFor || armedFor !== session) return;
    return armFirstInputUnlock({
      target: window,
      unlock: () => armedFor.unlockAudio(),
      // A phone or tablet tab goes full screen on its first tap, after the sound (a fullscreen request uses up the
      // tap's user activation, starting the sound does not), as the loading screen's "Tap to continue" did
      onTap: enterFullscreenOnTouch,
      // Not on the GPU notice: that session is about to go, and a sound bank loading then lands on its closed context
      ignore: () => gpuNoticeRef.current !== null,
      pads: connectedPads,
      padPressed: padPressTracker(),
      onUnlocked: () => setSoundOnInput((s) => (s && s.session === armedFor ? { ...s, hint: false, done: true } : s)),
    });
  }, [soundArmedFor, session]);

  // The title opens on the lobby by itself once (back to the lobby, or a ?room= invite): used up when the title is left
  const prevPhaseRef = useRef(phase);
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = phase;
    if (prev === "title" && phase !== "title") {
      setTitleInitialPanel(null);
      setTitleOpenRequest(null);
      setInviteRoom(null);
    }
  }, [phase]);

  // The first-drive hint clears once the car is moving (or after a while)
  useEffect(() => {
    if (!launchHint) return;
    const id = window.setTimeout(() => setLaunchHint(false), 15_000);
    return () => window.clearTimeout(id);
  }, [launchHint]);
  useEffect(() => {
    if (!launchHint || !session) return;
    if (session.getTelemetry().speedKmh > 15) {
      setLaunchHint(false);
      return;
    }
    return session.subscribeTelemetry(() => {
      if (session.getTelemetry().speedKmh > 15) setLaunchHint(false);
    });
  }, [launchHint, session]);
  // A car's first drive also names the seat panel in the launch hint; once it has shown (or the panel opened), not again
  const [seatHintOn, setSeatHintOn] = useState(false);
  const showsSeatHint = settings.device === "wheel" || settings.device === "controller";
  useEffect(() => {
    if (launchHint && showsSeatHint) {
      setSeatHintOn(!seatHintSeen(carId));
      return;
    }
    setSeatHintOn((on) => {
      if (on) markSeatHintSeen(carId);
      return false;
    });
  }, [launchHint, carId, showsSeatHint]);
  useEffect(() => {
    if (!seatPanel) return;
    markSeatHintSeen(carId);
    markSeatPromptSeen();
    setSeatHintOn(false);
  }, [seatPanel, carId]);

  // Silence the pad rumble and FFB as soon as the pause menu opens or the car is left for the menus (the car audio
  // follows the frame loop, which pauses it on every frame the car is not driven, in every phase)
  useEffect(() => {
    const silence = paused || phase !== "driving";
    if (silence) session?.silenceFeedback();
  }, [session, paused, phase]);

  // The GPU context is gone: an online race goes on without this car, as when the player leaves it (a guest drops out,
  // a host ends it for everyone rather than leave them waiting on a car that no longer moves)
  useEffect(() => {
    if (gpuLost) {
      getMultiplayerManager().reportLeft({ why: "graphics" });
      endMpRace(true);
    }
  }, [gpuLost, endMpRace]);
  /**
   * The way back from a lost context: the circuit mounts again on a new canvas, with Low saved first when asked. A
   * browser that refuses WebGL to the page after a reset would only fail again: then the notice asks for a page reload.
   */
  const restartAfterGpuLoss = useCallback(
    (lower: boolean) => {
      if (probeRenderer() === null) {
        setWebglRefused(true);
        return;
      }
      // The player chose: the next start does not switch the preset by itself
      settleLoss(browserStore(), Date.now());
      // The circuit loads again on the title menu: the player's own settings, never a drive's rules over them
      const s = ownSettingsRef.current;
      savePlayerSettings(lower ? { ...s, graphics: { ...s.graphics, quality: "low" } } : s);
      if (onRestart) onRestart();
      else window.location.reload();
    },
    [onRestart]
  );
  // A lost WebGPU device outside the car needs no notice: the session rebuilds on WebGL High by itself (below)
  const webgpuLossInMenus = Boolean(gpuLost?.webgpu && phase !== "driving" && !rendererOverride());
  const gpuNoticeKind = webglRefused
    ? lostRecently()
      ? "blocked"
      : "unavailable"
    : gpuLost && !webgpuLossInMenus
      ? gpuLost.hidden
        ? "background"
        : "lost"
      : null;
  gpuNoticeRef.current = gpuNoticeKind;

  /**
   * The renderer the session runs on. WebGL for everyone, as before; WebGPU for the Ultra preset (beta) on a desktop,
   * unless WebGPU failed there lately; `?renderer=` overrides both for testing. The first choice comes from the save
   * itself (the state still holds the prerendered defaults at mount), so an Ultra player's page builds one session,
   * not a WebGL one and then a WebGPU one.
   */
  const rendererWanted = (quality: string): RendererRequest =>
    rendererFor(quality, {
      override: rendererOverride(),
      touch: mobileClassGpu(),
      webgpuFailedRecently: readWebGPUFailure(browserStore(), Date.now()) !== null,
      firefox: webgpuHeldBackInFirefox(),
    });
  const [rendererChoice, setRendererChoice] = useState<RendererRequest>(() =>
    typeof window === "undefined" ? "webgl" : rendererWanted(loadPlayerSettings().graphics.quality)
  );
  /** A switch to or from Ultra waiting for the player to leave the car or the online room */
  const [rendererSwapPending, setRendererSwapPending] = useState(false);
  /** Ultra can be offered: a desktop browser with a WebGPU adapter (asked once) whose WebGPU hasn't failed lately */
  const [webgpuAdapter, setWebgpuAdapter] = useState(false);
  useEffect(() => {
    let live = true;
    void probeWebGPU().then((ok) => {
      if (live) setWebgpuAdapter(ok);
    });
    return () => {
      live = false;
    };
  }, []);
  const quality = settings.graphics.quality;
  /** The preset the session is built for: the save's until it has been read, then the live one */
  const qualityRef = useRef<string | null>(null);
  if (settingsHydrated) qualityRef.current = quality;
  /** Try again (the Graphics tab, Ultra on WebGL after a failure): the failure memory is cleared, and the swap looks again */
  const [webgpuRetry, setWebgpuRetry] = useState(0);
  const retryWebGPU = useCallback(() => {
    clearWebGPUFailure(browserStore());
    setWebgpuRetry((n) => n + 1);
  }, []);
  // Picking Ultra by hand (from another preset, not the save being read) tries WebGPU again after a failure
  const pickedQualityRef = useRef<string | null>(null);
  useEffect(() => {
    if (!settingsHydrated) return;
    const before = pickedQualityRef.current;
    pickedQualityRef.current = quality;
    if (before !== null && before !== "ultra" && quality === "ultra") clearWebGPUFailure(browserStore());
  }, [settingsHydrated, quality]);
  holdQualityForSwapRef.current = (s, next) =>
    rendererWanted(next.graphics.quality) !== (s.onWebGPU ? "webgpu" : "webgl");
  // The session takes the settings on whenever they change, and once it exists (whichever comes first). Runs after the
  // failure-memory clear above so picking Ultra holds the outgoing WebGL session's quality instead of recompiling High
  // right before the renderer swap.
  useEffect(() => {
    if (!session) return;
    session.applySettings(settings, { holdQuality: holdQualityForSwapRef.current(session, settings) });
    // rendererWanted reads the address and the failure memory; webgpuRetry re-checks after "Try again"
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, settings, webgpuRetry]);
  const ultraAvailable = webgpuAdapter && (quality === "ultra" || readWebGPUFailure(browserStore(), Date.now()) === null);
  /**
   * A renderer swap (Ultra picked or left in the menus, a switch that waited for the player to leave the car, a WebGPU
   * device lost outside the car, Switch now from the car) builds the session again behind the loading screen
   * (swapCover)
   */
  const coverRendererSwap = useCallback(() => {
    setSwapCover({ from: sessionRef.current });
    setLoadingVisible(true);
  }, []);
  // Moving to or from Ultra swaps the renderer: the session is built again on the other one, in place, so the player
  // stays where they are in the menus. A car on track (or an online room) keeps its session until the player leaves
  // it, as the race would be lost with it; the Quality row says so meanwhile. A WebGPU device lost outside the car
  // rebuilds on WebGL at once (the loss is remembered, so the wanted renderer is WebGL now).
  useEffect(() => {
    if (!settingsHydrated) return;
    const want = rendererWanted(quality);
    if (want === rendererChoice) {
      setRendererSwapPending(false);
      return;
    }
    // A lost WebGPU device outside the car can't wait (nothing draws): the same predicate as the notice's above
    if (!webgpuLossInMenus && (phase === "driving" || phase === "loading" || lobby)) {
      if (!rendererSwapPending) console.info(`[gpu] renderer swap waits: ${rendererChoice} -> ${want} (graphics ${quality}, ${lobby ? "online room" : phase})`);
      setRendererSwapPending(true);
      return;
    }
    setRendererSwapPending(false);
    console.info(`[gpu] renderer swap: ${rendererChoice} -> ${want} (graphics ${quality})`);
    // The session is built again behind the loading screen, as a first load is: its canvas goes at once and the new
    // one shows nothing until its warm-up is done (seconds of empty page on Windows, then the warm-up's own frames)
    coverRendererSwap();
    setRendererChoice(want);
    // rendererWanted reads the address and the failure memory: the effect follows the choices that move them
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsHydrated, quality, phase, lobby, rendererChoice, gpuLost, webgpuLossInMenus, webgpuRetry, rendererSwapPending]);

  // Ultra fell back to WebGL (WebGPU wouldn't start, or its device was lost): told once per failure, once the circuit
  // is on screen so the loading screen doesn't hide it
  const showGpuToast = useCallback(
    (text: string) => notify({ key: "webgpu-fallback", tone: "caution", title: wrapping(text), announce: text, duration: 8000 }),
    [],
  );
  /** The car the car browser was left on, taken (below): a done thing the player asked for, on the notification centre */
  const showCarChangedToast = useCallback(
    (text: string) => notify({ id: "car-changed", tone: "success", title: wrapping(text), announce: text, duration: 8000 }),
    [],
  );
  /**
   * The title's car browser left with another car picked and Choose car never pressed (menu/browser-leave.ts): the car
   * is changed as the button would have, and a toast says so. Said only when it did change (an online race or a
   * scheduled race's question can refuse it)
   */
  const handleLeaveWithCar = useCallback(
    (next: CarId) => {
      // (a career round's car is the round's: the menus' own car change is off there too)
      if (career.driving) return;
      handleChangeCar(next);
      if (carIdRef.current !== next) return;
      showCarChangedToast(tr("game.simulator.carChangedTo", { name: carById(next).title }));
    },
    [handleChangeCar, showCarChangedToast, career.driving]
  );
  /**
   * The browser is why it runs slowly (browser-advice.ts): said once per device, in the title menu or the pause menu,
   * never while driving. Drawing on the CPU is said over the loading screen already: that load alone can take many
   * minutes. Marked as said when it shows
   */
  const [adviceClosed, setAdviceClosed] = useState<object | null>(null);
  const adviceShown =
    browserAdvice !== null &&
    adviceClosed !== browserAdvice &&
    !gpuLost &&
    ((browserAdvice.kind === "software" && loadingVisible) ||
      (assetsReady && !loadingVisible && (phase === "title" || (phase === "driving" && paused))))
      ? browserAdvice
      : null;
  useEffect(() => {
    if (adviceShown) markAdviceSaid(browserStore(), adviceShown.kind, Date.now());
  }, [adviceShown]);
  const closeAdvice = useCallback(() => setAdviceClosed(browserAdvice), [browserAdvice]);
  const firefoxUltraToldRef = useRef(false);
  useEffect(() => {
    if (!session || !assetsReady || loadingVisible) return;
    if (takeWebGPUFailureNotice(browserStore(), Date.now())) showGpuToast(tx("webgpuFallback"));
    // Ultra chosen in Firefox, which draws it on WebGL for now (webgpuHeldBackInFirefox): said once per page
    else if (quality === "ultra" && !firefoxUltraToldRef.current && webgpuHeldBackInFirefox() && rendererOverride() === null) {
      firefoxUltraToldRef.current = true;
      showGpuToast(tx("webgpuFirefox"));
    }
  }, [session, assetsReady, loadingVisible, showGpuToast, tx, quality]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // The session is built again anyway (a new circuit model, a GPU loss): a switch to or from Ultra still waiting
    // comes with it, rather than another rebuild once the player leaves the car
    const wanted = rendererWanted(qualityRef.current ?? loadPlayerSettings().graphics.quality);
    if (wanted !== rendererChoice) {
      console.info(`[gpu] renderer swap: ${rendererChoice} -> ${wanted} (with the session's rebuild)`);
      setRendererChoice(wanted);
      return;
    }
    let session: DriveSession | null = null;
    let cancelled = false;
    const start = (prepared: PreparedRenderer | null) => {
      const preferMenuAtStart = preferMenuRef.current && !hasDriveLink();
      try {
        session = new DriveSession(container, {
          prepared,
          car: carIdRef.current,
          cycleCamera,
          getTrackEnv,
          handleToggleRacingLine,
          setSettings,
          setRaceKind,
          onRunReset,
          track,
          trackId,
          // The save itself, read here as well as below: the state still holds the prerendered defaults at this point
          settings: loadPlayerSettings(),
          nameplatesRef,
          deferTrackModel: preferMenuAtStart,
          preferMenu: preferMenuAtStart,
        });
      } catch (err) {
        // No WebGL for this page (switched off, or refused after a GPU reset): say so rather than the error screen
        if (!(err instanceof WebGLUnavailableError)) throw err;
        console.warn("[gpu]", err.message);
        setWebglRefused(true);
        return;
      }
      setSession(session);
    };
    // WebGL (everyone): made at once, as before. WebGPU (Ultra, `?renderer=webgpu`): the WebGPU renderer is made and
    // initialised first (it can't be made synchronously), and the session starts on it. When it can't be had, an
    // Ultra session falls back to WebGL High through the choice (the failure is remembered, so Ultra isn't tried at
    // every load, and the player is told once); a `?renderer=` test starts on WebGL at once, as before.
    const request = rendererChoice;
    if (request === "webgl") start(null);
    else
      void prepareWebGPURenderer(request, {
        reversedDepthBuffer: new URLSearchParams(window.location.search).get("depth") !== "standard",
        hdr: wantsHdrOutput(),
      }).then((prepared) => {
        // Not needed after all: back to be kept for the next session (or disposed)
        if (cancelled) prepared?.release();
        else if (prepared || rendererOverride()) start(prepared);
        else {
          recordWebGPUFailure(browserStore(), Date.now(), "init");
          noteUsageRecovery("webgpu_fail");
          setRendererChoice("webgl");
        }
      });
    return () => {
      cancelled = true;
      if (!session) return;
      session.dispose();
      session = null;
      setSession(null);
    };
  }, [track, getTrackEnv, handleToggleRacingLine, onRunReset, rendererChoice]);

  // Saved settings and the first-run flag are read after mount (the page is prerendered without storage); the
  // session takes the settings on through applySettings, whether it exists yet or not
  useEffect(() => {
    // A drive on its own rules that never came back to the menus on an older build, which saved them as the settings
    // (the tab closed, the circuit reloaded): the player's own come back, checked as a save is
    let loaded = loadPlayerSettings();
    const own = takeLegacyOwnRules();
    if (own) {
      const fixed = parsePlayerSettings({ ...loaded, ...own });
      loaded = { ...loaded, assistPreset: fixed.assistPreset, realism: fixed.realism, conditions: fixed.conditions };
      // Saved at once: the stored copy is gone, so a second run of this effect must read them from the save
      savePlayerSettings(loaded);
    }
    setSettings(loaded);
    setOnboarded(loadOnboarded());
    setInviteRoom(roomFromUrl());
    // A broadcast feed joins its room as a spectator, and the page shows no cursor
    if (isBroadcastFeed()) {
      setBroadcastRoom(roomFromUrl());
      getMultiplayerManager().setWatching(true);
      setWatchingRoom(true);
      document.documentElement.dataset.lcBroadcast = "";
    }
    // Only ever set here: a second run of this effect finds the mark already taken off the address
    if (takeDriveLink()) setDriveLink(true);
    // The home page's Career tile: the career screen is up when the title menu shows (it renders over the title only)
    if (takeCareerLink()) career.openScreen();
    setSettingsHydrated(true);
  }, []);

  // Only the player's own: a drive's rules over them are never saved
  useEffect(() => {
    if (!settingsHydrated) return;
    savePlayerSettings(ownSettings);
  }, [settingsHydrated, ownSettings]);
  /**
   * An edit of a field a drive's rules lie over, with nothing holding them (the time trial left for another car, the
   * career round over): the player's own value is what they see from then on
   */
  const ownBeforeEditRef = useRef(ownSettings);
  useEffect(() => {
    const before = ownBeforeEditRef.current;
    ownBeforeEditRef.current = ownSettings;
    if (rulesHeldRef.current || trialLockRef.current) return;
    setRulesOverlay((prev) => overlayAfterOwnEdit(prev, before, ownSettings));
  }, [ownSettings, setRulesOverlay]);
  // Entered in a scheduled race: its rules over the player's own while entered (practice on the race's circuit) and in
  // the race, gone once out of both (session-rules.ts `scheduledEntryOverlay`)
  const enteredScheduledRace = raceEntry.state === "joining" || raceEntry.state === "joined";
  useEffect(() => {
    setRulesOverlay((prev) =>
      scheduledEntryOverlay(prev, { entered: enteredScheduledRace, inMpRace: raceKind === "mp", inAiRace: raceKind === "ai" }, () =>
        scheduledRaceOverlay(raceRulesOf(getMultiplayerManager().scheduledRace ?? joiningRace))
      )
    );
  }, [enteredScheduledRace, raceEntry, raceKind, setRulesOverlay]);

  // Units, interface size and the colour-blind palette: once at start-up (the defaults, then the save) and on change
  useEffect(() => {
    applyInterfaceSettings(settings.ui);
  }, [settings.ui]);

  // Recently driven / raced, for the browsers: the car and circuit in use once the save is read, then every change
  useEffect(() => {
    if (!settingsHydrated) return;
    setSettings((prev) => {
      const next = pushLibraryRecent(pushLibraryRecent(prev.library, "cars", carId), "circuits", trackId);
      return next === prev.library ? prev : { ...prev, library: next };
    });
  }, [settingsHydrated, carId, trackId]);

  // Multiplayer: lobby, race start / abort from the host, link quality
  useEffect(() => {
    const mp = getMultiplayerManager();
    setLocalPeerId(mp.localPeerId);
    setLobby(mp.lobby);
    // A room's AI drivers run on its host's device: fewer on a phone-class one; none in the host's own livery
    mp.roomAiCap = roomAiCapFor(mobileClassGpu());
    mp.roomAiHostLivery = () => settingsRef.current.liveryId ?? null;
    /**
     * Enforces the room's car class/spec lock immediately on join (in menus or while driving) with a clear toast,
     * and in the menus also follows the host's circuit automatically.
     */
    const follow = (l: LobbyState | null) => {
      if (!l) return;
      // Never into the middle of an AI race or a career drive (or its circuit loading): the queue is left instead
      if (mp.inScheduledRace && leaveQueueIfAway()) return;
      const switched = isVehicleRestricted(l.settings) && enforceLobbyCar(l.settings, mp.inScheduledRace);
      if (l.hostId === mp.localPeerId || (phaseRef.current !== "title" && phaseRef.current !== "loading")) return;
      if (l.settings.trackId !== trackId) {
        if (onSelectTrack && roomTrackStatus(l.settings.trackId, l.settings.trackMod) === "ok") onSelectTrack(l.settings.trackId);
        return;
      }
      if (!switched) {
        const modSwap = modCarSwap(carIdRef.current, mp.inScheduledRace);
        if (modSwap) changeCar(modSwap);
      }
    };
    mp.onRoomCarRule = (rule) => {
      enforceLobbyCar(rule, mp.inScheduledRace);
    };
    // The race server named its race's car in the welcome: taken now, before its lobby comes
    mp.onScheduledRace = (race) => {
      enforceLobbyCar({ carClass: vehicleClassOf(race.vehicle), vehicle: race.vehicle }, true);
    };
    mp.onLobbyChange = (l) => {
      setLobby(l ? { ...l, players: [...l.players] } : null);
      // (a guest takes its tab's id from the rooms it joined before)
      setLocalPeerId(mp.localPeerId);
      // Who is still in the race is the lobby's word, the same on every screen
      if (l && session) {
        const { present, retired } = racePresenceOf(l);
        mpRaceOf(session.race)?.setPresent(present, retired);
        session.keptRaceBook()?.setPresent(present, retired);
        // The race director's flag over the race (the host's own is set as it shows it)
        mpRaceOf(session.race)?.setRaceFlag(l.raceFlag);
      }
      if (!l) {
        setRoomConditions(null);
        if (guestWeatherSyncedRef.current) {
          guestWeatherSyncedRef.current = false;
          restoreOwnConditionsNow();
        }
      } else if (l.hostId !== mp.localPeerId && l.settings.trackId === trackId) {
        // Guests follow the host's full WeatherSyncState (weatherNodes, seed, surface preset, live clock & water)
        // directly without touching `roomConditions` so the React conditions effect never fights `applyWeatherSync`.
        if (l.weather) {
          guestWeatherSyncedRef.current = true;
          trackEnvRef.current?.applyWeatherSync(l.weather);
        }
      }
      follow(l);
    };
    // The lobby already here counts too: the scene that just loaded for its circuit still has its car to take
    follow(mp.lobby);
    setRaceEntry(mp.raceStatus);
    mp.onRaceStatusChange = setRaceEntry;
    mp.weatherProvider = () => trackEnvRef.current?.weather.snapshot() ?? null;
    mp.onQualifyingStart = (quali) => {
      const targetTrack = mp.lobby?.settings.trackId ?? trackId;
      // A mod circuit this copy hasn't got, or has in another version (another road): it sits this one out
      if (roomTrackStatus(targetTrack, mp.lobby?.settings.trackMod) !== "ok") return;
      if (targetTrack !== trackId && onSelectTrack) {
        pendingQualifying = { id: quali.id, trackId: targetTrack };
        onSelectTrack(targetTrack);
        return;
      }
      if (targetTrack !== trackId) return;
      takeQualifyingStart(quali, targetTrack);
    };
    mp.onQualifyingEnd = (id) => {
      if (pendingQualifying?.id === id) pendingQualifying = null;
    };
    mp.onRaceStart = (start) => {
      pendingQualifying = null;
      // A scheduled race never pulls the player out of an AI race or a career drive: they leave its queue instead
      if (mp.inScheduledRace && leaveQueueIfAway()) return;
      // A scheduled race nobody else entered: out of it, and the same race against the AI instead
      if (mp.inScheduledRace && start.grid.length <= 1) {
        // The race as its server said it (the welcome), else as its start does
        const said = mp.scheduledRace;
        const race =
          said ??
          (start.trackId && start.vehicle
            ? { trackId: start.trackId, vehicle: start.vehicle, laps: start.laps, ...(start.raceMinutes !== undefined ? { raceMinutes: start.raceMinutes } : {}), week: challengeAt(Date.now()).id }
            : null);
        mp.leaveScheduledRace();
        if (race) soloRaceRef.current(race);
        return;
      }
      // A mod circuit this copy hasn't got, or has in another version (another road): it sits this race out
      const lobbyTrack = mp.lobby?.settings;
      if (start.trackId && roomTrackStatus(start.trackId, lobbyTrack?.trackId === start.trackId ? lobbyTrack.trackMod : undefined) !== "ok") return;
      // A race on another circuit: switch to it, and pick the race up once that scene has loaded
      if (start.trackId && start.trackId !== trackId && onSelectTrack) {
        pendingRaceStart = start;
        onSelectTrack(start.trackId);
        return;
      }
      takeRaceStart(start);
    };
    /** The race a message is for: the one on track, or one this host stepped out of and still keeps the book for */
    const raceFor = (id: string | undefined) => {
      if (!session) return null;
      const onTrack = mpRaceOf(session.race);
      if (onTrack && (id === undefined || onTrack.start.id === id)) return onTrack;
      const kept = session.keptRaceBook();
      return kept && (id === undefined || kept.start.id === id) ? kept : null;
    };
    mp.onRaceAbort = (id) => {
      // Aborted before it could start here (this circuit still loading): it never starts
      if (pendingRaceStart?.id === id) pendingRaceStart = null;
      if (session?.keptRaceBook()?.start.id === id) session.keepRaceBook(null);
      if (session && mpRaceOf(session.race)?.start.id === id) endMpRace(false);
    };
    mp.onRaceFinish = (peerId, finish) => {
      raceFor(finish.id)?.takeFinish(peerId, finish);
    };
    mp.onRaceResult = (result) => {
      if (session) mpRaceOf(session.race)?.applyResult(result);
    };
    // Taken out of the room by its host: said at once where the player is, and the Multiplayer panel (whose dialog
    // says why and what to do, `status.left`) is where the title menu opens next
    mp.onKicked = () => {
      showMpCarNotice(tr("game.connection.kickedByHost"));
      setTitleInitialPanel("multiplayer");
    };
    mp.onSteward = (msg) => {
      const race = raceFor(msg.id);
      if (!race) return;
      race.applyStewardCall(msg.call, msg.replay === true);
      setDirectorCalls(race.allCalls());
    };
    // A race director who is not the host: its calls and flags, made here (multiplayer-sync.ts lets only directors in)
    mp.onDirectorCall = (_from, msg) => {
      const race = raceFor(msg.id);
      if (!race?.directorHost) return;
      if (race.directorCall(msg.peer, msg.action)) setDirectorCalls(race.allCalls());
    };
    mp.onFlagRequest = (_from, msg) => {
      const race = raceFor(msg.id);
      const next = race?.directorHost ? race.showFlag(msg.flag) : null;
      if (next) mp.setRaceFlag(next);
    };
    // A car's own penalty under the flag, made race control's call here (so a race director can take it back)
    mp.onFlagPenalty = (from, msg) => {
      const race = raceFor(msg.id);
      if (race?.directorHost && race.flagCall(from, msg.why, msg.n)) setDirectorCalls(race.allCalls());
    };
    // A member took the race up after its start (its page reloaded, or a spectator coming in): its car back from the
    // pits when it is on the grid, and race control's calls so far for its log
    mp.onRejoin = (from, msg) => {
      const race = raceFor(msg.id);
      if (!race?.directorHost) return;
      if (race.start.grid.includes(from)) mp.sendResume(from, msg.id, race.rejoinRecord(from));
      for (const call of race.allCalls()) mp.sendSteward({ type: "steward", id: msg.id, call, replay: true }, from);
    };
    // Back in the race: the car goes to its pit box (drive-session.ts), or, out of it, the race is watched instead
    mp.onRaceResume = (msg) => {
      const race = raceFor(msg.id);
      if (!race || !race.rejoinWaiting) return;
      if (msg.car) race.takeRejoinRecord(msg.car);
      else startMpRaceRef.current(race.start, true);
    };
    mp.onContactReport = (peerId, msg) => {
      const race = raceFor(msg.id);
      if (race?.stewardHost) race.stewardContact(peerId, msg.other, msg.t, msg.closing, mp.hostNowMs());
    };
    mp.onPeerState = (pkt, hostMs) => {
      const race = pkt.race ? raceFor(pkt.race.id) : null;
      if (race?.stewardHost) race.stewardIngest(pkt.peerId, pkt, hostMs);
    };
    const timer = window.setInterval(() => setPeerStats(mp.getPeerStats()), 1000);
    return () => {
      mp.onLobbyChange = undefined;
      mp.onRoomCarRule = undefined;
      mp.onScheduledRace = undefined;
      mp.onRaceStatusChange = undefined;
      mp.weatherProvider = undefined;
      mp.onQualifyingStart = undefined;
      mp.onQualifyingEnd = undefined;
      mp.onRaceStart = undefined;
      mp.onRaceAbort = undefined;
      mp.onRaceFinish = undefined;
      mp.onRaceResult = undefined;
      mp.onKicked = undefined;
      mp.onSteward = undefined;
      mp.onDirectorCall = undefined;
      mp.onFlagRequest = undefined;
      mp.onFlagPenalty = undefined;
      mp.onRejoin = undefined;
      mp.onRaceResume = undefined;
      mp.onContactReport = undefined;
      mp.onPeerState = undefined;
      window.clearInterval(timer);
    };
  }, [session, trackId, onSelectTrack, takeRaceStart, takeQualifyingStart, endMpRace, changeCar, enforceLobbyCar, restoreOwnConditionsNow, leaveQueueIfAway]);

  // ---- Time trials (Weekly Time Trial + permanent Middle Gear Lap Board)
  // The week is read when the menus open (it only turns on Monday)
  const challengeWeek = challengeAt(Date.now()).id;
  const challenge = useMemo(() => challengeAt(Date.now()), [challengeWeek]);
  const challengeAvailable = TRACKS.some((t) => t.id === challenge.trackId) && CARS.some((c) => c.physics === challenge.vehicle);
  const middleGearAvailable =
    TRACKS.some((t) => t.id === MIDDLE_GEAR_CHALLENGE.trackId) && CARS.some((c) => c.physics === MIDDLE_GEAR_CHALLENGE.vehicle);
  // The week's races can be on another circuit and car than its time trial
  const racesAvailable = TRACKS.some((t) => t.id === challenge.race.trackId) && CARS.some((c) => c.physics === challenge.race.vehicle);
  /** A scheduled race this copy can run: its circuit and its car's vehicle are here */
  const raceAvailable = useCallback(
    (race: Pick<ScheduledRaceInfo, "trackId" | "vehicle">) => TRACKS.some((t) => t.id === race.trackId) && CARS.some((c) => c.physics === race.vehicle),
    []
  );
  /**
   * Any time trial's board: the one laps go on now (the time trial's target), or an older one the panel picked, by its
   * base revision
   */
  const loadTrialBoard = useCallback(
    (trial: TimeTrialEvent, version: number = currentBoardBase(trial.trackId)) =>
      fetchRemoteBoard(trial.trackId, trial.vehicle, { event: trial.id, name: settingsRef.current.profile.name, limit: 20, version }).catch(() => null),
    []
  );
  const loadWeeklyBoard = useCallback((version?: number) => loadTrialBoard(challenge, version), [loadTrialBoard, challenge]);
  const loadMiddleGearBoard = useCallback((version?: number) => loadTrialBoard(MIDDLE_GEAR_CHALLENGE, version), [loadTrialBoard]);

  // Which active time trial is currently being driven on track (for the HUD target card and diagnostics)
  const activeTrial: TimeTrialEvent | null = useMemo(() => {
    if (!timeTrial) return null;
    const byId = timeTrial.eventId ? timeTrialEventById(timeTrial.eventId) : null;
    if (byId && byId.trackId === trackId && byId.vehicle === timeTrial.vehicle) return byId;
    if (challenge.trackId === trackId && challenge.vehicle === timeTrial.vehicle) return challenge;
    if (MIDDLE_GEAR_CHALLENGE.trackId === trackId && MIDDLE_GEAR_CHALLENGE.vehicle === timeTrial.vehicle) return MIDDLE_GEAR_CHALLENGE;
    return null;
  }, [timeTrial, trackId, challenge]);

  activeTrialRef.current = activeTrial;
  // polish:A — the time trial's target on the HUD: the active trial's board, read when the trial (or the name) starts;
  // after that each upload's own answer moves it (noteTrialAnswer), so a lap costs the board no read. Not without a board
  const targetShown = activeTrial !== null && boardOn;
  useEffect(() => {
    if (!activeTrial || !boardOn) return setChallengeTargetNow(null);
    let live = true;
    void loadTrialBoard(activeTrial).then((board) => {
      if (live && board) setChallengeTargetNow(challengeTarget(board, { permanent: isPermanentChallenge(activeTrial) }));
    });
    return () => {
      live = false;
    };
  }, [activeTrial, boardOn, loadTrialBoard, settings.profile.name]);
  // Another trial, or none: the last one's upload line goes with it
  const activeTrialId = activeTrial?.id ?? null;
  useEffect(() => {
    setTrialUpload((prev) => (prev && prev.eventId === activeTrialId ? prev : null));
  }, [activeTrialId]);
  /** Retry on the time trial panel (or Post with automatic posting off): the lap it shows, sent by hand */
  const postTrialLapAgain = useCallback(async () => {
    const shown = trialUploadRef.current;
    const trial = shown ? timeTrialEventById(shown.eventId) : null;
    if (!shown || !trial) return;
    const as = settingsRef.current.profile;
    const refused = nameProblem(as.name) ?? (refusedNameRef.current?.name === as.name ? refusedNameRef.current.error : null);
    if (refused) return showTrialUpload(trial.id, shown.rec, { state: "failed", reason: refused, waiting: false });
    showTrialUpload(trial.id, shown.rec, { state: "sending" });
    const upload = postLapAs(shown.rec, as, "hand", { event: trial.id });
    trackUpload(upload);
    const res = await upload;
    noteTrialAnswer(trial, shown.rec, res);
    if (res.ok) setBoardVersion((v) => v + 1);
    if (res.ok && res.rank !== undefined) signalBoardLap({ kind: "result", rank: res.rank, total: res.total ?? null, realism: shown.rec.conditions?.realism });
    if (res.taken) refusedNameRef.current = { name: as.name, error: res.error ?? "This name is taken" };
  }, [postLapAs, showTrialUpload, noteTrialAnswer]);
  /**
   * Out on track to a time trial's rules: its car, assists and realism, a dry track. `race`: against the AI in a
   * scheduled race's car and over its distance (a weekly challenge's rules only; else time trial practice).
   */
  const driveChallenge = useCallback(
    (trial: TimeTrialEvent, race: RaceSpec | null) => {
      const weeklyRace = race && !isPermanentChallenge(trial) ? race : null;
      // The time trial's own rules (a fixed-setup week's time of day among them): none for the week's race
      const trialRules = weeklyRace ? null : timeTrialRulesFor(trial, trackDefaultTimeOfDay(trial.trackId));
      // The week's race: the scheduled race's rules it stands in for, on its circuit (a night race's night, else midday)
      const weekRules = weeklyRace ? raceRulesOf({ trackId: weeklyRace.trackId, week: trial.id, fixedSetup: weeklyRace.fixedSetup }) : null;
      // Its rules over the player's own for this drive: the time trial's, or the week's race's (a scheduled race's, D5)
      const next = setRulesOverlay(weekRules ? scheduledRaceOverlay(weekRules, "weekly") : trialOverlay(trial, trialRules));
      startSession({ kind: "practice" });
      // The week's race: its rules, road and tyre on before the grid, as a scheduled race's (it is one when nobody else
      // entered); React's render would bring them after the placement, practice's rain tyres and TC/ABS still on
      if (weeklyRace) enterRaceNow(next);
      // After the session reset, so the swap finds no replay or AI field to carry over (as a multiplayer race's)
      const rules = weeklyRace ?? trial;
      // A mod car is never a challenge car, whatever its vehicle model
      if (vehicleModelRef.current !== rules.vehicle || rules.car !== undefined || carById(carIdRef.current).mod) changeCar(weekCar(rules).id);
      if (weeklyRace && weekRules && session) {
        // The field for the car now on track, over the week's race distance
        const field = session.takeAiField();
        // The same rules for everyone: the car class's, with track limits on. And the week's terms, kept on the race so
        // its restarts run them too: its distance, no damage, and its start (rolling for a GT3 or a prototype)
        // On the car's own setup when the scheduled race it stands in for runs that (put on before the grid)
        session.setRace({
          kind: "ai",
          field,
          rules: { rulePreset: "auto", trackLimits: "auto" },
          setup: weeklyRaceTerms(weeklyRace),
          ...(weeklyRace.fixedSetup ? { fixedSetup: true as const } : {}),
        });
        startAiRace(field, session.raceSetup(), settingsRef.current.profile, undefined, settingsRef.current.autoGearbox);
        // Its rules said on the grid too, as the scheduled race's it stands in for (until about the lights)
        setGridRules((prev) => ({
          seq: (prev?.seq ?? 0) + 1,
          rules: withRaceAids(weekRules, weeklyRace.vehicle),
          untilMs: Date.now() + GRID_RULES_MIN_MS,
        }));
      } else {
        // polish:A — the time trial: its fixed tyre, fuel (and the fixed setup where it has one) and road, from a flying start
        if (trialRules) session?.setTimeTrial(trialRules);
        session?.restartFlyingLap();
        return;
      }
      setLaunchHint(true);
    },
    [session, startSession, changeCar, setRulesOverlay, enterRaceNow]
  );
  /**
   * A time trial (`race`: the week's race) from any circuit: on another one the scene loads the right one first,
   * then goes out
   */
  const goChallenge = useCallback(
    (trial: TimeTrialEvent, race: RaceSpec | null) => {
      const circuit = race && !isPermanentChallenge(trial) ? race.trackId : trial.trackId;
      if (circuit !== trackId) {
        if (!onSelectTrack) return;
        pendingChallenge = { id: trial.id, race };
        void onSelectTrack(circuit);
        return;
      }
      whenCircuitReady(() => driveChallenge(trial, race));
    },
    [trackId, onSelectTrack, driveChallenge, whenCircuitReady]
  );
  const handleDriveWeekly = useCallback(() => goChallenge(challengeAt(Date.now()), null), [goChallenge]);
  const handleDriveMiddleGear = useCallback(() => goChallenge(MIDDLE_GEAR_CHALLENGE, null), [goChallenge]);
  /** The scheduled race nobody else entered, as the same race against the AI, to its week's rules */
  const soloRaceRef = useRef((_race: RaceSpec & { week: string }) => {});
  soloRaceRef.current = (race) => goChallenge(challengeById(race.week) ?? challengeAt(Date.now()), race);
  const handleJoinRace = useCallback(
    (race: ScheduledRaceInfo | null) => {
      session?.unlockAudio();
      // Into the car the server named for the race (e.g. the LC-LMDH) before connecting, so hello already carries it;
      // the race's own welcome and lobby say it again
      joiningRace = race;
      if (race) enforceLobbyCar({ carClass: vehicleClassOf(race.vehicle), vehicle: race.vehicle }, true);
      getMultiplayerManager().joinScheduledRace();
    },
    [session, enforceLobbyCar]
  );
  const handleLeaveRace = useCallback(() => getMultiplayerManager().leaveScheduledRace(), []);
  /** The title's circuit picker: a circuit other than the race entered leaves that race, asked first */
  const titleSelectTrack = useMemo(
    () =>
      onSelectTrack
        ? (id: string) => {
            const mp = getMultiplayerManager();
            const raceTrackId = mp.lobby?.settings.trackId ?? mp.scheduledRace?.trackId ?? null;
            if (leavesRaceQueue("circuit", mp.inScheduledRace, { trackId: id, raceTrackId })) {
              queueGuard("circuit", () => void onSelectTrack(id));
              return;
            }
            return onSelectTrack(id);
          }
        : undefined,
    [onSelectTrack, queueGuard]
  );
  // The time trial asked for from another circuit, now that this one has loaded
  useEffect(() => {
    if (!assetsReady || !pendingChallenge) return;
    const asked = pendingChallenge;
    pendingChallenge = null;
    const trial = timeTrialEventById(asked.id);
    // A race against the AI keeps the week its server said; a time trial is this week's only
    if (!trial || (!isPermanentChallenge(trial) && !asked.race && trial.id !== challengeAt(Date.now()).id)) return;
    const expectedTrack = asked.race && !isPermanentChallenge(trial) ? asked.race.trackId : trial.trackId;
    if (expectedTrack !== trackId) return;
    if (phaseRef.current === "loading") {
      session?.unlockAudio();
      setLoadingVisible(false);
    }
    driveChallenge(trial, asked.race);
  }, [assetsReady, trackId, session, driveChallenge]);

  // The first circuit is in: clear the crash-loop guard and let the offline copy download
  useEffect(() => {
    if (!assetsReady) return;
    finishTrackLoad(browserStore(), trackId);
    requestShellSync();
  }, [assetsReady, trackId]);

  // The drive asked for before the circuit was ready (whenCircuitReady): out on track now that it is
  useEffect(() => {
    if (!assetsReady || !pendingDriveRef.current) return;
    const run = pendingDriveRef.current;
    pendingDriveRef.current = null;
    setDrivePending(false);
    session?.unlockAudio();
    setLoadingVisible(false);
    run();
  }, [assetsReady, session]);

  // The race the host started before this circuit loaded
  useEffect(() => {
    if (!assetsReady || !pendingRaceStart) return;
    const start = pendingRaceStart;
    pendingRaceStart = null;
    if (start.trackId && start.trackId !== trackId) return;
    takeRaceStart(start);
  }, [assetsReady, trackId, takeRaceStart]);

  // Private-room qualifying started before this circuit finished loading (or while switching circuits)
  useEffect(() => {
    if (!assetsReady || !pendingQualifying) return;
    const asked = pendingQualifying;
    pendingQualifying = null;
    if (asked.trackId !== trackId) return;
    const active = getMultiplayerManager().activeQualifying;
    if (!active || active.id !== asked.id) return;
    takeQualifyingStart(active, trackId);
  }, [assetsReady, trackId, takeQualifyingStart]);

  // Name, code, colour and car as other players see them
  useEffect(() => {
    getMultiplayerManager().setIdentity(settings.profile, vehicleModel, trackId);
    session?.lapRecorder.setContext({ driverName: settings.profile.name, driverCode: settings.profile.code });
  }, [session, settings.profile, vehicleModel, trackId]);

  // A car change brings back that car's personal-best ghost and leaderboard. Bests are kept per vehicle model, so the
  // model's cars share one; a mod car keeps its own (lapModCarOf)
  const pbOwner = lapModCarOf(carId) ?? vehicleModel;
  useEffect(() => {
    void loadPbGhost();
    void refreshLeaderboard();
    wheelFfb.resetMeter();
  }, [pbOwner, loadPbGhost, refreshLeaderboard]);

  // The force meter only with a force-feedback wheel in use: the browser's WebHID driver ready, or the bridge driving a
  // wheel (as the force feedback settings read it). Without one the layout puts something else in its place (Blade: the
  // driver's inputs)
  const ffbBridge = useSyncExternalStore(wheelFfb.subscribe, wheelFfb.getStatus, wheelFfb.getStatus);

  // Three screens: the menus and the HUD keep to the centre one (the 3D view spans all three); a 32:9 screen keeps
  // them to a centred 2.4:1 frame; a headset has its own
  const [windowSize, setWindowSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const read = () => setWindowSize({ w: window.innerWidth, h: window.innerHeight });
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  const tripleFrameRect: UiFrame | null = useMemo(
    () =>
      settings.screens.mode === "triple" && vrState !== "on" && windowSize && tripleFits(windowSize.w, windowSize.h)
        ? centreFrame(windowSize.w, windowSize.h)
        : null,
    [settings.screens.mode, vrState, windowSize]
  );
  const uiFrameRect: UiFrame | null = useMemo(
    () => tripleFrameRect ?? (vrState !== "on" && windowSize ? ultrawideFrame(windowSize.w, windowSize.h) : null),
    [tripleFrameRect, vrState, windowSize]
  );
  useEffect(() => {
    setUiFrame(uiFrameRect);
    return () => setUiFrame(null);
  }, [uiFrameRect]);
  /** On three screens with the true field of view: the driver's-eye field of view the screens give (degrees) */
  const trueFovDeg = useMemo(
    () =>
      tripleFrameRect && windowSize && settings.screens.physicalFov
        ? physicalVerticalFovDeg(screenRig(settings.screens, tripleFrameRect.w / Math.max(1, windowSize.h)))
        : null,
    [tripleFrameRect, windowSize, settings.screens]
  );
  /** The driver's-eye field of view in use: the screens' true one, the player's own, or null for the car's own */
  const cockpitFovInUse = trueFovDeg !== null ? Math.round(clampFov(trueFovDeg)) : settings.cockpitFovDeg;
  const ffbHid = useSyncExternalStore(webHidFfb.subscribe, webHidFfb.getStatus, webHidFfb.getStatus);
  const ffbLive =
    (settings.wheel.hidFfb && ffbHid.state === "ready") ||
    (ffbBridge.connection === "connected" && ffbBridge.device !== null && ffbBridge.error === null);
  const ffbMeterOn = phase === "driving" && settings.device === "wheel" && settings.wheel.ffbEnabled && ffbLive;
  useEffect(() => {
    if (!ffbMeterOn) return;
    const id = window.setInterval(() => setFfbMeter({ ...wheelFfb.meter }), 100);
    return () => window.clearInterval(id);
  }, [ffbMeterOn]);

  useEffect(() => {
    const mode = settings.touch.mode;
    const visible = mode === "on" || (mode === "auto" && isTouchDevice());
    setTouchVisible(visible);
    if (!visible) resetTouchInput();
  }, [settings.touch.mode]);

  useEffect(() => {
    const xr = (navigator as Navigator & { xr?: Partial<Pick<XRSystem, "isSessionSupported" | "addEventListener" | "removeEventListener">> }).xr;
    const supported = xr?.isSessionSupported?.bind(xr);
    if (!supported) return;
    let live = true;
    const check = () => {
      supported("immersive-vr").then(
        (on) => live && setVrSupported(on),
        () => live && setVrSupported(false)
      );
    };
    check();
    // A PC headset's runtime (SteamVR, the headset's PC app) started after the page: the browser says so here
    xr?.addEventListener?.("devicechange", check);
    return () => {
      live = false;
      xr?.removeEventListener?.("devicechange", check);
    };
  }, []);

  // WebHID force feedback (HID PID wheels, listed Logitech wheels) instead of the bridge, while switched on. Only a
  // wheel granted before reopens here: pairing needs requestDevice inside a click, which the wheel setup's toggle /
  // Connect does. A fatal driver error (unsupported wheel, failed setup, writes failing) stops it for this visit only:
  // the force goes back to the bridge and the wheel setup shows the reason, while the saved choice stays as the player
  // set it, so the next load tries again (playtest 4 Dec 2026, #3a). Connect tries again now.
  const hidFfbWanted = settings.wheel.ffbEnabled && settings.wheel.hidFfb && !isFatalHidStatus(ffbHid);
  // Before the reconnect below: a classic Logitech wheel is set to this rotation as it connects
  useEffect(() => webHidFfb.setRotationDeg(settings.wheel.rotationDeg), [settings.wheel.rotationDeg]);
  // Also before it: friction / inertia switched on are set up with the wheel (a running one is set up again for them)
  const wantFriction = settings.wheel.ffbFriction > 0;
  const wantInertia = settings.wheel.ffbInertia > 0;
  useEffect(() => webHidFfb.setWantedConditions({ friction: wantFriction, inertia: wantInertia }), [wantFriction, wantInertia]);
  useEffect(() => {
    if (!hidFfbWanted) {
      void webHidFfb.dispose();
      return;
    }
    void webHidFfb.reconnect();
  }, [hidFfbWanted]);
  // A DualSense paired on an earlier visit opens again without a prompt (adaptive triggers, rumble, lights), and so
  // does a DualShock 4 connected for gyro steering
  useEffect(() => {
    void dualSenseHid.restore();
    void dualShock4Hid.restore();
  }, []);
  // A recognised wheel with no steering bound (the wizard's wheel step skipped, or plugged in later) is set up as a
  // wheel straight away; otherwise it drives as a gamepad, through the stick steering assist
  useEffect(() => {
    const bindWheel = () =>
      setSettings((prev) => {
        if (prev.wheel.steer) return prev;
        const patch = autoConfigureWheel(connectedPads(), prev.wheel);
        return patch ? { ...prev, device: inputWithWheel(prev.device), wheel: { ...prev.wheel, ...patch } } : prev;
      });
    bindWheel();
    window.addEventListener("gamepadconnected", bindWheel);
    return () => window.removeEventListener("gamepadconnected", bindWheel);
  }, []);
  // Pedals on axes their maker documents (a MOZA base or pedal set) bind the first time each is pressed, so they work
  // without Calibrate pedals; watched only while the wheel steers and a pedal is unbound
  const wheelSteerBound = settings.wheel.steer !== null;
  const pedalsAllBound = settings.wheel.throttle !== null && settings.wheel.brake !== null && settings.wheel.clutch !== null;
  useEffect(() => {
    const axesByUsage = browserAxesByUsage();
    if (!wheelSteerBound || pedalsAllBound || !axesByUsage) return;
    const binder = new DocumentedPedalBinder();
    const timer = window.setInterval(() => {
      const pads = connectedPads();
      if (!binder.watches(pads, axesByUsage)) return;
      const patch = binder.step(pads, settingsRef.current.wheel, axesByUsage);
      if (!patch) return;
      setSettings((prev) => {
        // Only what is still unbound: a calibration may have landed since the look
        const fresh = PEDAL_TARGETS.filter((k) => patch[k] && !prev.wheel[k]);
        if (!prev.wheel.steer || fresh.length === 0) return prev;
        return { ...prev, wheel: { ...prev.wheel, ...Object.fromEntries(fresh.map((k) => [k, patch[k]])) } };
      });
    }, 50);
    return () => window.clearInterval(timer);
  }, [wheelSteerBound, pedalsAllBound]);

  const keyNames = useMemo(() => {
    const first = (codes: string[]) => (codes[0] ? keyLabel(codes[0]) : "—");
    const k = settings.keys;
    return {
      camera: first(k.camera),
      freeCamera: first(k.freeCamera),
      tvCamera: first(k.tvCamera),
      racingLine: first(k.racingLine),
      mute: first(k.mute),
      mouseSteer: first(k.mouseSteer),
      autopilot: first(k.autopilot),
      restart: first(k.restart),
      shiftUp: first(k.shiftUp),
      shiftDown: first(k.shiftDown),
      board: first(k.board),
      headlights: first(k.headlights),
      pitLimiter: first(k.pitLimiter),
    };
  }, [settings.keys]);
  /** The free camera's button on the controller and on the wheel, for the HUD's notice while it is on (none by default) */
  const freeCameraButtons = useMemo(() => {
    const pad = settings.padButtons.freeCamera;
    const wheel = settings.wheel.buttons.freeCamera;
    return {
      controller: pad === null || pad === undefined ? null : padButtonLabel(pad),
      wheel: wheel ? neutralWords().wheelButton(wheel) : null,
    };
  }, [settings.padButtons.freeCamera, settings.wheel.buttons.freeCamera]);
  /** The replay bar's HUD switch: the followed car's readout, kept with the HUD settings */
  const handleToggleReplayHud = useCallback(
    () => handleChangeSettings((prev) => ({ ...prev, hud: { ...prev.hud, replayHud: !prev.hud.replayHud } })),
    [handleChangeSettings]
  );
  /** The lap board's gear sets when it opens: the same HUD setting as in Settings */
  const handleChangeBoardWidget = useCallback(
    (mode: BoardWidgetMode) => handleChangeSettings((prev) => ({ ...prev, hud: { ...prev.hud, boardWidget: mode } })),
    [handleChangeSettings]
  );

  // With the touch pads up and no wheel or controller picked, the pads are what the player drives with
  const launchHintText =
    settings.device === "wheel"
      ? seatHintOn
        ? tx("launchWheelSeat")
        : tx("launchWheel")
      : settings.device === "controller"
        ? seatHintOn
          ? tx("launchPadSeat", { press: pressPedalText(settings.padTuning.pedalSources.throttle), button: padButtonLabel(settings.padButtons.camera) })
          : tx("launchPad", { press: pressPedalText(settings.padTuning.pedalSources.throttle) })
        : touchVisible && vrState !== "on"
          ? tx("launchTouch")
          : tx("launchKey", { key: keyLabel(settings.keys.throttle[0]) });

  // The one derivation of hosting: the lobby names this client as its host
  /** Entered in a scheduled race: its lobby is the race server's, shown on the Races card, not as a room */
  const inScheduledRace = raceEntry.state === "joining" || raceEntry.state === "joined";
  const roomLobby = inScheduledRace ? null : lobby;
  const isMpHost = roomLobby !== null && roomLobby.hostId === localPeerId;
  isMpHostRef.current = isMpHost;
  // The broadcast feed shows the race while it watches one; everything else (menus, loading, the room between races)
  // goes under its card
  const broadcastLive = broadcast && phase === "driving" && watchUi !== null && raceKind === "mp" && telemetry.race !== undefined && !loadingVisible;
  // It keeps the last race it watched to its final result, for the card between races. From the live telemetry: the
  // snapshot's race status only changes with its shape
  useEffect(() => {
    if (!broadcast || !session || raceKind !== "mp") return;
    let kept: readonly RaceResultEntry[] | null = null;
    const take = () => {
      const race = session.getTelemetry().race;
      const rows = race?.resultsFinal ? race.results : undefined;
      if (!rows?.length) return;
      // (the same result again: no render for it)
      if (
        kept &&
        kept.length === rows.length &&
        kept.every((r, i) => r.driverCode === rows[i].driverCode && r.position === rows[i].position && r.penaltyS === rows[i].penaltyS && r.dnf === rows[i].dnf)
      )
        return;
      kept = rows;
      setBroadcastResult({ trackId, rows });
    };
    take();
    return session.subscribeTelemetry(take);
  }, [broadcast, session, raceKind, trackId]);
  // polish:E the anonymous usage counter: what is driven, where, in which mode, for how long (nothing per player)
  useUsageCounter({
    driving: phase === "driving",
    paused,
    trackId,
    vehicle: vehicleModel,
    race: raceKind,
    scheduledRace: inScheduledRace,
    assists: assistPreset,
    realism: settings.realism,
    lineWaterMm: trackEnvRef.current?.weather.lineWaterMm ?? 0,
    raceOver: telemetry.race?.phase === "finished",
    input: settings.device === "keyboard" && touchVisible ? "touch" : settings.device,
    enabled: settings.profile.anonymousUsage,
  });
  // A newer build out while the game is open: the menus offer the reload (UpdateReady). It happens by itself only on
  // the first loading screen, or on the title screen with nothing open while the tab is out of view (build-update.ts)
  useUpdateAutoReload(
    phase === "loading" ? "loading" : phase === "title" && !settingsOpen && lobby === null && !inScheduledRace ? "idle" : "busy"
  );

  // polish:B after the flag: the podium shot, the race kept in this browser, the next open race
  const podiumUi = useSyncExternalStore(session?.podium.subscribe ?? noSubscribe, session?.podium.getSnapshot ?? idlePodium, idlePodium);
  // The career's pre-race show: its scenes as the drive plays them, and its three buttons
  const showUi = useSyncExternalStore(session?.preRaceShow.subscribe ?? noSubscribe, session?.preRaceShow.getSnapshot ?? idleShow, idleShow);
  const preRaceShow = useMemo(
    () => ({
      ui: showUi,
      timeS: session?.preRaceShow.timeS ?? noShowTime,
      onNext: () => session?.preRaceShow.next(),
      onSkip: () => session?.preRaceShow.skip(),
      onStart: () => session?.preRaceShow.startNow(),
    }),
    [showUi, session]
  );
  /**
   * The menus own the input (the interface sound's condition, docs/DESIGN.md §12): not on track, Settings open, or the
   * pause menu up (a replay pauses the drive but keeps the pad's driving keys). Otherwise the drive is on, and the
   * notification centre is quiet
   */
  const menusUp = phase !== "driving" || Boolean(settingsOpen) || (paused && !replayUi.active);
  /** The screen the notifications sit over: one step above it, so nothing counts down where it can't be seen */
  const noticesOver: NotificationOver | null =
    settingsOpen || hudEditing || phase === "wizard" || (career.open && phase === "title")
      ? "menu"
      : phase === "title" || (phase === "driving" && paused && !replayUi.active)
        ? "shell"
        : phase === "driving" &&
            (podiumUi.stage === "playing" ||
              podiumUi.stage === "board" ||
              showUi.stage === "playing" ||
              (Boolean(telemetry.race?.results) && !resultsClosed && podiumUi.stage !== "waiting"))
          ? "results"
          : null;
  // The automatic quality's notes; the low frame rate one offers the 30 fps cap once the drive is paused
  useQualityNotice(qualityNotice, {
    fpsCap: settings.graphics.fpsCap,
    onCapTo30: () => handleChangeSettings((s) => ({ ...s, graphics: { ...s.graphics, fpsCap: 30 } })),
    driving: !menusUp,
  });
  const raceHistory = useRaceHistory(telemetry.race, telemetry.runId, {
    trackId,
    carId,
    kind: raceKind === "ai" ? "ai_race" : raceKind === "mp" ? (inScheduledRace ? "open_race" : roomRaceKind(telemetry.race)) : null,
  });
  /**
   * Out of this open race (the others finish without this player) and into the next one, waited for on the title's
   * Multiplayer panel, where its entry counts down
   */
  /** An online race's results: report another driver, with a minute of the replay (cloudflare/api/reports.ts) */
  const reportProps = useMemo<ReportProps | undefined>(() => {
    if (raceKind !== "mp" || !session) return undefined;
    return {
      moments: () => session.reportMoments(),
      send: (draft) => {
        const race = mpRaceOf(session.race);
        if (!race) return Promise.resolve(tr("game.report.failed"));
        return sendReport({
          start: race.start,
          open: getMultiplayerManager().inScheduledRace,
          reporter: { name: settingsRef.current.profile.name, code: settingsRef.current.profile.code },
          accused: draft.accused,
          reason: draft.reason,
          text: draft.text,
          atS: draft.moment?.raceS ?? null,
          clip: session.reportClip(draft.moment?.replayS ?? null),
        });
      },
    };
  }, [raceKind, session]);

  /** An online race's results as a file for a league (results-export.ts): JSON, CSV or a Discord post */
  const exportResults = useMemo<ResultsExporter | undefined>(() => {
    if (raceKind !== "mp" || !session) return undefined;
    return () => {
      const race = mpRaceOf(session.race);
      if (!race) return null;
      const log = race.exportLog();
      if (!log.results) return null;
      const known = raceDriversRef.current?.raceId === race.start.id ? raceDriversRef.current.drivers : new Map();
      return buildResultsFile({
        generatedAt: new Date(),
        build: pageBuild() || undefined,
        physics: PHYSICS_VERSION,
        kind: getMultiplayerManager().inScheduledRace ? "open" : "room",
        start: race.start,
        track: { id: trackId, name: getTrackInfo(trackId).name, lengthM: track.totalLengthM },
        totalLaps: log.results.totalLaps,
        official: log.results.official,
        final: log.results.final,
        results: log.results.results,
        drivers: known,
        laps: log.laps,
        calls: log.calls,
        incidents: log.incidents,
      });
    };
  }, [raceKind, session, trackId, track]);

  /**
   * A private room's race director during its race: its host, or a member the host made one (whose calls and flags go
   * through the host). Race control by hand (race-session.ts directorCall), its flags (race-flags.ts), a restart
   */
  const roomDirector = roomLobby !== null && (isMpHost || roomLobby.players.some((p) => p.peerId === localPeerId && p.director === true));
  const raceDirector = useMemo<RaceDirectorProps | undefined>(() => {
    if (raceKind !== "mp" || !session || !roomDirector) return undefined;
    const mp = getMultiplayerManager();
    const raceNow = () => mpRaceOf(session.race) ?? session.keptRaceBook();
    return {
      call: (peerId, action) => {
        const race = raceNow();
        if (!race) return false;
        if (!isMpHost) return mp.sendDirectorCall(peerId, action);
        if (!race.directorHost) return false;
        const made = race.directorCall(peerId, action);
        if (made) setDirectorCalls(race.allCalls());
        return made !== null;
      },
      flag: (request) => {
        if (!isMpHost) return mp.sendFlagRequest(request);
        const next = raceNow()?.showFlag(request) ?? null;
        if (next) mp.setRaceFlag(next);
        return next !== null;
      },
      restart: isMpHost
        ? (fromOrder) => {
            const race = raceNow();
            if (!race) return false;
            // From the order the cars ran in (a red flag), or as the lobby lines them up
            return mp.restartRace(fromOrder ? race.runningOrder() : undefined) !== null;
          }
        : undefined,
      clearable: (peerId) => raceNow()?.clearable(peerId) ?? [],
      toServe: () => raceNow()?.toServe() ?? new Map(),
      raceFlag: () => raceNow()?.raceFlag ?? null,
      raceTimeS: () => raceNow()?.raceTimeS ?? 0,
      calls: directorCalls,
    };
  }, [raceKind, session, roomDirector, isMpHost, directorCalls]);

  const handleJoinNextRace = useCallback(() => {
    handleBackToLobby();
    handleJoinRace(null);
  }, [handleBackToLobby, handleJoinRace]);

  /**
   * The support card (support-card.ts): on the results of a race finished at the flag (an online race's once every car
   * is classified), or on the title menu after a session with a personal best. A session's id carries when this page
   * opened, so a race on another visit with the same run number is another session.
   */
  const cardPage = useRef(Date.now().toString(36));
  const [supportCard, setSupportCard] = useState<{ id: string; modders: CardModder[]; where: "results" | "title" } | null>(null);
  const closeSupportCard = useCallback(() => setSupportCard(null), []);
  const supportCardOffer = useMemo<SupportCardOffer | null>(
    () => (supportCard ? { id: supportCard.id, modders: supportCard.modders, onClose: closeSupportCard } : null),
    [supportCard, closeSupportCard]
  );
  const flagRace = raceKind === "practice" ? undefined : telemetry.race;
  const flagResult = flagRace?.results?.find((r) => r.isPlayer);
  const atFlag = Boolean(flagResult && !flagResult.dnf && !flagResult.dq && flagResult.finishTimeS !== null);
  // An online race is still running until every car is classified: the card waits for that
  const raceOver = raceKind === "mp" || flagRace?.multiplayer ? flagRace?.resultsFinal === true : true;
  const raceCardKey = atFlag ? `${cardPage.current}-r${telemetry.runId ?? 0}|${raceOver ? "over" : "running"}` : null;
  useEffect(() => {
    if (!raceCardKey) {
      // The results are gone (a restart, a new race, leaving it): so is their card
      setSupportCard((c) => (c?.where === "results" ? null : c));
      return;
    }
    const [sessionId, over] = raceCardKey.split("|");
    cardSession.current.raced = true;
    const modders = cardModders([carMaker(carId), circuitMaker(trackId)]);
    let live = true;
    void offerCard({ store: cardStorage(), sessionId, happy: over === "over", now: Date.now(), storeBuild: isStoreBuild(), askSupporter }).then(
      (show) => {
        if (live && show) setSupportCard({ id: sessionId, modders, where: "results" });
      }
    );
    return () => {
      live = false;
    };
    // Asked once per race and once more when an online race is over, with the car and circuit of that moment
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raceCardKey]);

  // The note after a drive (support-prompt.ts): how long this circuit and car were driven, and, back on the main
  // menu after a real drive, who made them, for the makers who take donations
  const [supportNote, setSupportNote] = useState<PromptItem[] | null>(null);
  const driveTime = useRef<{ pair: string; ms: number; since: number | null }>({ pair: "", ms: 0, since: null });
  const lastPhase = useRef(phase);
  useEffect(() => {
    const pair = `${trackId}|${carId}`;
    const d = driveTime.current;
    const now = performance.now();
    if (d.since !== null) {
      const sliceMs = now - d.since;
      d.ms += sliceMs;
      // And to the driver's totals (driver-stats.ts), in the car and circuit it was driven in
      const [drivenTrack, drivenCar] = d.pair.split("|");
      recordDrivingTime(sliceMs / 1000, drivenCar || carId, drivenTrack || trackId);
    }
    d.since = phase === "driving" && !paused ? now : null;
    if (d.pair !== pair) {
      d.pair = pair;
      d.ms = 0;
    }
  }, [phase, paused, trackId, carId]);
  useEffect(() => {
    const was = lastPhase.current;
    lastPhase.current = phase;
    if (phase === "driving") {
      setSupportNote(null);
      setSupportCard(null);
    }
    if (phase !== "title" || was !== "driving" || isStoreBuild()) return;
    // A room or a race entry takes the title's place: a note written as shown there would never have been seen
    if (roomLobby !== null || inScheduledRace) return;
    const items: PromptItem[] = [];
    const circuit = circuitMaker(trackId);
    const track = getTrackInfo(trackId);
    if (circuit?.support) items.push({ key: `circuit:${track.name}`, kind: "circuit", title: track.name, maker: circuit.name, role: circuit.role, support: circuit.support });
    const car = carMaker(carId);
    if (car.support) items.push({ key: `car:${carId}`, kind: "car", title: carById(carId).title, maker: car.name, role: car.role, support: car.support });
    let store: Storage | null = null;
    try {
      store = window.localStorage;
    } catch {
      store = null;
    }
    const now = Date.now();
    const read = readPromptState(store);
    const state = recordDriveDay(read, driveTime.current.ms, now);
    // My own line, under the modders', for regular players (support-prompt.ts): it opens the support page
    const own: PromptItem | null = isRegular(state, getAccountState().account !== null)
      ? { key: OWN_KEY, kind: "game", title: OWN_MAKER, maker: OWN_MAKER, role: "Game", support: { url: withBasePath("/support"), via: OWN_MAKER } }
      : null;
    const note = promptFor(items, driveTime.current.ms, state, now, own);
    const showNote = () => {
      if (!note) {
        if (state !== read) writePromptState(store, state);
        return;
      }
      writePromptState(store, markShown(state, note, now));
      setSupportNote(note);
    };
    // The support card (support-card.ts): a session with a lap in it counts towards it (a race already counted at its
    // flag), and one with a personal best may bring it here, in the note's place: it names the same modders
    const drove = cardSession.current;
    if (drove.raced || drove.laps === 0) {
      showNote();
      return;
    }
    const sessionId = `${cardPage.current}-s${sessionSeq}`;
    const modders = cardModders([car, circuit]);
    void offerCard({ store, sessionId, happy: drove.pb, now, storeBuild: false, askSupporter }).then((show) => {
      // Driven off again while the supporter side was asked: the next drive has its own say
      if (phaseRef.current !== "title") return;
      if (!show) {
        showNote();
        return;
      }
      if (state !== read) writePromptState(store, state);
      setSupportCard({ id: sessionId, modders, where: "title" });
    });
    // Read when the phase changes, with the circuit and car of that moment
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);
  const closeSupportNote = useCallback(() => setSupportNote(null), []);
  const supportThanked = useCallback((maker: string) => {
    try {
      writePromptState(window.localStorage, markThanked(readPromptState(window.localStorage), maker));
    } catch {
      // Storage blocked: the maker may be named again some week
    }
  }, []);

  /** The bug report's facts, read when it opens; from the pause menu with where the car is (`fromDrive`) */
  const reportFacts = (fromDrive: boolean): ReportFacts => {
    const snap = session?.getSnapshot();
    const mode =
      raceKind === "ai"
        ? "Race against AI"
        : raceKind === "mp"
          ? inScheduledRace
            ? "Open race"
            : "Room race"
          : activeTrial
            ? isPermanentChallenge(activeTrial)
              ? "Middle Gear Lap Board"
              : "Weekly challenge"
            : "Practice";
    return collectReportFacts({
      settings: settingsRef.current,
      touchVisible,
      lastLapInput: lapSummary?.recording.conditions?.input ?? null,
      boardState: boardStateRef.current,
      drive:
        fromDrive && snap
          ? { telemetry: session?.getTelemetry() ?? snap.telemetry, mode, replay: snap.replay.active, waterMm: trackEnvRef.current?.weather.lineWaterMm ?? 0 }
          : null,
    });
  };

  const telemetrySource = useMemo(
    () => (session ? { subscribe: session.subscribeTelemetry, getSnapshot: session.getTelemetry } : undefined),
    [session]
  );

  /** The words for what the time trial holds ("Fixed for the Weekly Challenge"); null without one */
  const trialLockHint = trialLock ? tx(trialLock.weekly ? "fixedWeekly" : "fixedTrial") : null;
  /** The rows a race holds (its assists, realism, weather and time of day: `rulesHeld`), greyed with why ("Fixed for this race") */
  const rulesFixedHint = trialLockHint ?? (rulesHeld ? tx("fixedRace") : null);
  /** The same for the garage's setup, which a race on the car's own setup holds too ("Fixed for this race") */
  const setupLockHint = setupLock?.race ? tx("fixedRace") : trialLockHint;
  /**
   * Switch now (the pause menu, the Graphics tab): a switch to or from Ultra picked in the car happens at once, as a
   * restart from the grid on the same car, circuit and conditions (the week's time trial again, if that was the drive).
   * The session is built again on the other renderer behind the loading screen, and the drive starts once it has
   * loaded. Not online, not in a race (AI, scheduled or a career round) or its qualifying: those would be lost with it.
   */
  const switchResumeRef = useRef<{ from: DriveSession | null } | null>(null);
  const canSwitchRendererNow =
    rendererSwapPending &&
    phase === "driving" &&
    raceKind === "practice" &&
    !qualifying &&
    !career.driving &&
    !inScheduledRace &&
    lobby === null &&
    p2pStatus.state !== "connected" &&
    p2pStatus.roomCode.length === 0;
  const switchRendererNow = useCallback(() => {
    const want = rendererWanted(settingsRef.current.graphics.quality);
    if (want === rendererChoice) return;
    console.info(`[gpu] renderer swap: ${rendererChoice} -> ${want} (Switch now, graphics ${settingsRef.current.graphics.quality})`);
    // The week's time trial starts again through its own path once the circuit is in (as from another circuit's menu)
    if (activeTrial) pendingChallenge = { id: activeTrial.id, race: null };
    switchResumeRef.current = activeTrial ? null : { from: session };
    clearSessionState();
    setSettingsOpen(null);
    // Ready once the new session is: the outgoing one's assetsReady let the screen go at once, over the title menu,
    // and the drive never restarted
    coverRendererSwap();
    setPhase("loading");
    setRendererSwapPending(false);
    setRendererChoice(want);
    // rendererWanted reads the address and the failure memory, not state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rendererChoice, activeTrial, session, clearSessionState, setPhase, coverRendererSwap]);
  // The drive Switch now restarts: on the new session (a WebGPU one that wouldn't start falls back to WebGL and is
  // still a new session), once its circuit is in
  useEffect(() => {
    const resume = switchResumeRef.current;
    if (!resume || !session || session === resume.from || !assetsReady) return;
    switchResumeRef.current = null;
    if (phaseRef.current !== "loading") return;
    session.unlockAudio();
    setLoadingVisible(false);
    setSwapCover(null);
    startDriving(false);
  }, [session, assetsReady, startDriving]);
  const rendererSwitch = canSwitchRendererNow ? { toUltra: rendererWanted(quality) !== "webgl", run: switchRendererNow } : undefined;
  /** What the Graphics tab says about the renderer: a switch waiting, or Ultra drawn on WebGL after a failure */
  const rendererStatus: RendererStatus | null = rendererSwapPending
    ? { kind: rendererWanted(quality) !== "webgl" ? "toUltra" : "fromUltra", onSwitchNow: rendererSwitch?.run }
    : quality === "ultra" && webgpuAdapter && rendererChoice === "webgl" && !rendererOverride() && readWebGPUFailure(browserStore(), Date.now()) !== null
      ? { kind: "ultraOnWebGL", onTryAgain: retryWebGPU }
      : null;

  const menuProps = {
    telemetry,
    lastRaceReplay: keptReplay ? { ...keptReplay, onWatch: handleWatchLastRace } : null,
    settings,
    onChangeSettings: handleChangeSettings,
    steerLockDeg,
    pauseNotice,
    // A fixed-setup time trial's or race's garage shows what is on the car: the car's own setup
    aeroPreset: setupLock?.aero ? DEFAULT_AERO_PRESET : aeroPreset,
    trialLock: setupLock && setupLockHint ? { ...setupLock, hint: setupLockHint } : null,
    assistPreset,
    cameraMode: activeCameraMode,
    onSelectCamera: setCameraMode,
    onToggleFreeCamera: toggleFreeCamera,
    onToggleTvCamera: toggleTvCamera,
    tireCompound,
    selectedLivery,
    showRacingLine,
    isMuted: muted,
    mouseSteerEnabled,
    mousePedalsEnabled,
    mousePedalsWaiting,
    gamepadAssist,
    autoGearbox,
    onSetAutoGearbox: setAutoGearbox,
    gamepadRumble,
    aiOpponents: raceKind === "ai",
    // A career round is raced on its own terms: its field, skill, setup and car are not the pause menu's to change
    onToggleAiOpponents: career.driving ? undefined : handleToggleAiOpponents,
    aiSkill: settings.aiSkill,
    onChangeAiSkill: career.driving ? undefined : handleChangeAiSkill,
    raceSetup: settings.race,
    // Only for the player's own race: a career round runs on its own setup, the weekly race on the week's (its rules)
    appliedRaceSetup: career.driving || (session?.race.kind === "ai" && session.race.rules) ? null : appliedRaceSetup,
    // The weekly race restarts on the week's start, not the session tab's
    restartStart: session?.race.kind === "ai" && session.race.setup ? raceStartKindOf(session.raceSetup()) : undefined,
    onChangeRaceSetup: career.driving ? undefined : handleChangeRaceSetup,
    carId,
    vehicleModel,
    onChangeCar: career.driving ? noCarChange : handleChangeCar,
    onToggleGamepadAssist: handleToggleGamepadAssist,
    onToggleGamepadRumble: handleToggleGamepadRumble,
    p2pStatus,
    onChangeAeroPreset: handleAeroPresetChange,
    onChangeAssistPreset: handleAssistPresetChange,
    onChangeTireCompound: handleTireCompoundChange,
    onChangePitStrategy: handlePitStrategy,
    tyreSetup: setupLock?.setup ? defaultTyreSetup : tyreSetup,
    defaultTyreSetup,
    onChangeTyreSetup: handleChangeTyreSetup,
    chassisSetup: setupLock?.setup ? DEFAULT_CHASSIS_SETUP : chassisSetup,
    onChangeChassisSetup: handleChangeChassisSetup,
    onChangeLiveTuner: handleChangeLiveTuner,
    onChangeLivery: handleLiveryChange,
    onToggleRacingLine: handleToggleRacingLine,
    onToggleMute: handleToggleMute,
    nowPlaying,
    onSkipTrack: session ? session.nextTrack : undefined,
    musicMuted: settings.audio.musicMuted,
    onToggleMusicMute: handleToggleMusicMute,
    onToggleAiAutopilot: handleToggleAiAutopilot,
    onToggleMouseSteer: handleToggleMouseSteer,
    onResetCar: handleResetCar,
    rendererSwitch,
    // An AI race's qualifying (a career round's or the player's own race's): the pause menu ends it as the clock would
    onEndQualifying: qualifying && session ? session.finishQualifyingNow : undefined,
    challengeTarget: targetShown ? challengeTargetNow : null,
    // The time trial panel's upload line and flying restart, while one is driven
    trialPanel: activeTrial
      ? {
          upload: trialUpload?.eventId === activeTrial.id ? trialUpload.upload : null,
          onPostAgain: () => void postTrialLapAgain(),
          onFlyingLap: () => handleResetCar(true),
          flyingLapKey: flyingLapKeyLabel(settings),
          permanent: isPermanentChallenge(activeTrial),
        }
      : null,
    // A round is raced from the lights; a test day is practice, round the circuit as the player likes
    onSelectTurn: career.racing ? noTurnJump : handleSelectTurn,
    careerRound: career.racing
      ? { restartNote: career.canRestart ? tx("restartMulligan", { count: career.mulligansLeft }) : null, live: career.livePanel }
      : undefined,
    careerDrive: career.driving,
    onHostP2PRoom: handleHostP2PRoom,
    onJoinP2PRoom: handleJoinP2PRoom,
    // The Multiplayer panel's own (both menus spread these props onto it): the name it asks for before hosting or
    // joining, named here rather than left to `displayPanel.onRenameDriver`; `carId` above is the car its lobby's
    // Change car list starts on
    onRenameDriver: renameFromSettings,
    onCreateManualOffer: handleCreateManualOffer,
    onAcceptManualOffer: handleAcceptManualOffer,
    onAcceptManualAnswer: handleAcceptManualAnswer,
    onTogglePause: togglePause,
    // `?perf=1`: the pause menu copies or saves the session's performance report
    perfReport: session?.perfReport ?? null,
    // The bug report: what the game knows when it opens, and a picture of the scene from the pause menu
    reportFacts,
    captureScreen: session ? session.captureFrame : undefined,
    keyNames,
    // The lap board while driving, with an online board only
    onChangeBoardWidget: boardOn ? handleChangeBoardWidget : undefined,
    lobby: roomLobby,
    localPeerId,
    isHost: isMpHost,
    peerStats,
    profile: settings.profile,
    currentTrackId: trackId,
    currentVehicle: vehicleModel,
    vehicleLabel,
    vehiclesForClass: vehicleModelsFor,
    carsForClass: classCars,
    raceRunning: raceKind === "mp",
    startBlocked: getActivePointToPoint() ? tx("noRacesOnHillClimb") : undefined,
    onHostLocal: handleHostLocal,
    onSetLobbySettings: handleSetLobbySettings,
    onSetReady: handleSetReady,
    onStartRace: handleStartMpRace,
    onAbortRace: handleAbortMpRace,
    onKickPlayer: handleKickPlayer,
    raceDirector,
    watching: watchingRoom,
    onSetWatching: handleSetWatching,
    onSetDirector: handleSetDirector,
    onSetEntry: handleSetEntry,
    onSwitchTrack: onSelectTrack,
    onSwitchCar: (id: string) => handleChangeCar(id as CarId),
    displayPanel: {
      settings,
      onChangeSettings: handleChangeSettings,
      onRenameDriver: renameFromSettings,
      // VR stays on WebGL: a session on WebGPU (Ultra) offers none
      vrSupported: vrSupported && !session?.onWebGPU,
      vrActive: vrState === "on",
      onEnterVr: () => session?.enterVr(),
      onOpenSeatPanel: phase === "driving" ? () => session?.openSeatPanel() : undefined,
    },
    // Weather, time of day and the track's grip: the title's Conditions panel and the pause menu's Conditions tab
    conditionsPanel: {
      conditions: ownConditions,
      trackTimeOfDay,
      realism: settings.realism,
      onChangeConditions: handleChangeConditions,
      onChangeRealism: handleChangeRealism,
      hostControlled: roomLobby !== null && !isMpHost,
      // A career round's weather, time of day and grip are the round's own (its seed), not changed mid-round
      roundControlled: career.racing,
      // A time trial's dry track, grip and realism are its own, and a fixed-setup week's time of day
      trialControlled: rulesFixedHint ?? undefined,
      // A scheduled race's time of day is held too: midday for everyone (D5)
      trialTimeControlled: Boolean(trialLock?.timeOfDay) || rulesHeld,
      readout: weatherHud,
    },
    library,
    leaderboardPanel: {
      trackName: getTrackInfo(trackId).name,
      trackId,
      trackNameOf,
      circuits: BOARD_CIRCUITS,
      loadAllLocal: loadAllLocalLaps,
      vehicleLabel,
      modCarLabel,
      carTag: carBoardTag,
      local: localLaps,
      sessionLaps,
      allTimeBestLap,
      latestLap,
      turns: trackTurns,
      sectorSplitsM: trackSectorSplitsM,
      remoteEnabled: boardOn,
      remoteStatus: boardState === null ? ("unknown" as const) : boardState === "unreachable" ? ("unreachable" as const) : ("off" as const),
      boardVersion,
      vehicle: vehicleModel,
      modCar: lapModCarOf(carId),
      driverName: settings.profile.name,
      onRaceGhost: (entry: LeaderboardEntry) => void handleRaceGhostEntry(entry),
      onApplySetup: handleApplyLeaderboardSetup,
      setupNotice: setupBoardNotice,
      onDismissSetupNotice: () => setSetupBoardNotice(null),
      boardStatus: boardStatusOf,
      onPostLap: handlePostBest,
      onImportGhost: (file: File) => void handleImportGhost(file),
      onExportBest: () => void handleExportBest(),
      onExportDriverKey: handleExportDriverKey,
      onImportDriverKey: (file: File) => void handleImportDriverKey(file, true),
      driverKeyNotice,
      onSignIn: signedOut ? () => openSettings(phase === "title" ? "title" : "pause", "profile", "account") : undefined,
    },
  };

  /** What the Settings screen reads and changes (the same rows first-run setup draws) */
  const settingsEnv: SettingsEnv = {
    settings,
    update: handleChangeSettings,
    rulesFixed: rulesFixedHint,
    racingLineRule,
    rumble: gamepadRumble,
    onToggleRumble: handleToggleGamepadRumble,
    steerLockDeg,
    carId,
    vehicleModel,
    vehicleLabel,
    carFovDeg: carCockpitFov,
    vrSupported,
    vrNeedsWebGL: Boolean(session?.onWebGPU),
    vrActive: vrState === "on",
    onEnterVr: () => session?.enterVr(),
    ultraAvailable,
    rendererStatus,
    autoQualityLowered,
    onRenameDriver: renameFromSettings,
    onOpenSeatPanel:
      phase === "driving"
        ? () => {
            setSettingsOpen(null);
            session?.openSeatPanel();
          }
        : undefined,
    // The live HUD's layout editor, over the title scene or the paused race: Settings comes back on its HUD tab after
    onEditHudLayout:
      phase === "title" || phase === "driving"
        ? (back?: { category: SettingsCategory; tab: string }) => {
            setSettingsOpen((open) => (open ? { ...open, category: back?.category ?? "display", tab: back?.tab ?? "hud" } : open));
            setHudEditing(true);
          }
        : undefined,
    onRunSetup: runSetupAgain,
    driverKey: {
      onExport: handleExportDriverKey,
      onExportAll: handleExportProfile,
      onImport: (file: File) => void handleImportDriverKey(file),
      notice: driverKeyNotice,
    },
  };

  return (
    <div
      className="relative h-screen w-screen overflow-hidden bg-lc-void supports-[height:100dvh]:h-dvh"
      onPointerDown={() => {
        // Not for a press on the GPU notice: that session is about to go, and a sound bank loading then lands on its
        // closed audio context
        if (phaseRef.current !== "loading" && !gpuNoticeKind) session?.unlockAudio();
      }}
    >
      <div ref={containerRef} className="h-full w-full touch-none" />
      <OverheadNameplates overlayRef={nameplatesRef} />

      {/* Everything else: the whole window (no box of its own), or the centre screen of three. There its layout
          containment makes it the box the fixed layers inside place themselves in (and clips them to it), and as a
          size container their cqw widths measure it */}
      <div
        id={UI_FRAME_ID}
        className={uiFrameRect ? "absolute inset-y-0" : "contents"}
        style={
          uiFrameRect
            ? {
                left: uiFrameRect.x,
                width: uiFrameRect.w,
                containerType: "size",
                contain: "layout paint",
                // On a 32:9 screen a menu's scrim stops at the frame: the sides go dark with it (the frame's own shadow,
                // which its paint containment doesn't clip), and the scene comes back full width on track and in a
                // replay (whose controls are the pause menu's)
                boxShadow:
                  !tripleFrameRect && (phase !== "driving" || settingsOpen || (paused && !replayUi.active))
                    ? "0 0 0 100vmax color-mix(in srgb, var(--color-lc-void) 95%, transparent)"
                    : undefined,
              }
            : undefined
        }
      >

      {phase === "driving" && seatPanel ? (
        <SeatPanel
          carTitle={carById(carId).title}
          view={seatView}
          nudge={nudgeOf(settings.cameraNudges, carId, seatView)}
          fovDeg={clampFov(
            (seatView === "dash" ? dashViewFovDeg(carId) : carCockpitFov) +
              (cockpitFovInUse === null ? 0 : cockpitFovInUse - carCockpitFov) +
              nudgeOf(settings.cameraNudges, carId, seatView).fovDeg
          )}
          onStep={handleSeatStep}
          onSetView={setCameraMode}
          onClose={() => session?.closeSeatPanel()}
          cameraKeys={settings.keys.camera}
          cameraButton={settings.padButtons.camera}
        />
      ) : null}

      {phase === "driving" || hudEditing ? (
        <Suspense fallback={null}>
          <F1TelemetryHud
          {...menuProps}
          settingsEnv={settingsEnv}
          tyreCompounds={carTyreCompounds(menuProps.vehicleModel)}
          telemetrySource={telemetrySource}
          hudEditor={hudEditing ? { onClose: () => setHudEditing(false) } : null}
          seatPanel={seatPanel}
          track={track}
          weather={weatherHud}
          boostLatch={boostLatch}
          showLaunchHint={launchHint}
          launchHintText={launchHintText}
          hudToggleButton={settings.padButtons.hud === null ? undefined : padButtonLabel(settings.padButtons.hud)}
          freeCameraButtons={freeCameraButtons}
          wheelUncalibrated={
            // Whatever the input set up says (#276: steering bound by itself, the input left on Keyboard): the HUD shows
            // it only while the wheel is what drives
            settings.wheel.steer !== null && (!settings.wheel.throttle || !settings.wheel.brake)
          }
          onCycleCamera={cycleCamera}
          onOffTrackGlow={handleOffTrackGlow}
          onResultsShown={handleResultsShown}
          inviteRoom={inviteRoom}
          cockpitFovDeg={cockpitFovInUse}
          cockpitFovDefaultDeg={carCockpitFov}
          onChangeCockpitFov={handleCockpitFovChange}
          onToggleXMode={handleToggleXMode}
          onToggleBoostLatch={handleToggleBoostLatch}
          onOvertake={handleOvertake}
          onChangeLiveTuner={handleChangeLiveTuner}
          paused={paused}
          pauseMenuCovered={settingsOpen?.from === "pause"}
          onOpenControls={() =>
            // A wheel whose pedals are not set up yet opens on its calibration (the HUD's "pedals not set up" too)
            settings.wheel.steer !== null && (!settings.wheel.throttle || !settings.wheel.brake)
              ? openSettings("pause", "controls", "wheel")
              : openSettings("pause")
          }
          onExitToTitle={career.driving ? career.backToCareer : leaveSession}
          onOpenSettings={(category?: SettingsCategory, tab?: string) => openSettings("pause", category, tab)}
          hud={settings.hud}
          virtualMirror={virtualMirrorOn}
          gridRulesBanner={gridRules ? <RaceRulesBanner key={gridRules.seq} rules={gridRules.rules} /> : raceQueue.gridSoonBanner}
          careerChip={career.testChip ? <CalibrationChip state={career.testChip} /> : null}
          ffbMeter={
            ffbMeterOn
              ? {
                  force: ffbMeter.force,
                  clipping: ffbMeter.clipping,
                  peak: ffbMeter.peak,
                  suggestedGain: ffbMeter.suggestedGain,
                  onApplySuggestedGain: handleApplySuggestedGain,
                }
              : null
          }
          lapSummary={
            lapSummary
              ? {
                  summary: lapSummary.summary,
                  onClose: closeLapSummary,
                  onSaveGhost: () => exportLapFile(lapSummary.recording),
                  onAnalyze: sessionLaps.length > 0 || allTimeBestLap || latestLap ? () => setAnalysisOpen(true) : undefined,
                  // Laps post themselves: the button is there with that turned off, or to retry a failed upload (a board
                  // that hasn't answered yet is asked again by the press)
                  onSubmit:
                    (boardState === "on" || boardState === "unreachable") &&
                    lapGoesOnBoards(lapSummary.recording) &&
                    lapSummary.summary.valid &&
                    !lapSummary.summary.autopilot &&
                    (!settings.profile.autoUpload || submitState === "error" || submitState === "waiting")
                      ? () => void handleSubmitLap()
                      : undefined,
                  submitState,
                  submitRank,
                  // The boards answer in English: shown in the player's language
                  submitError: boardWords(submitError),
                  // A lap with a mod car or on a mod circuit, or with a hard barrier hit, never goes up: the card says so
                  // where Post would be. A preview car's (no board yet) has no Post and no note
                  offBoards:
                    boardState === "on" || boardState === "unreachable"
                      ? lapHasModContent(lapSummary.recording)
                        ? boardWords(MOD_LAP)
                        : lapSummary.recording.wallHit && lapSummary.summary.valid && !lapSummary.summary.autopilot
                          ? boardWords(WALL_HIT_OFF_BOARDS)
                          : undefined
                      : undefined,
                  driverName: settings.profile.name,
                  // A name changed from the card: the lap the card couldn't post goes up again under it
                  onRename: boardOn
                    ? async (raw: string) => {
                        const res = await renameDriver(raw);
                        if ("error" in res) return boardWords(res.error);
                        if (submitState === "error") void handleSubmitLap(res);
                        return null;
                      }
                    : undefined,
                  // Settings pauses the session under it, which an online race can't do
                  onSignIn: signedOut && raceKind !== "mp" ? () => openSettings("pause", "profile", "account") : undefined,
                }
              : null
          }
          sessionSeq={sessionSeq}
          resultsClosed={resultsClosed}
          onCloseResults={() => setResultsClosed(true)}
          onRestartRace={
            (raceKind === "mp" && !isMpHost) || !career.canRestart ? undefined : () => handleResetCar(false)
          }
          onBackToLobby={raceKind === "mp" ? handleBackToLobby : career.driving ? career.backToCareer : leaveSession}
          backToLobbyLabel={
            inScheduledRace
              ? tx("backToRaces")
              : raceKind === "mp"
                ? undefined
                : career.driving
                  ? tx("backToCareer")
                  : tr("hud.raceResults.continue")
          }
          preRaceShow={preRaceShow}
          raceEnd={{
            podium: podiumUi,
            onSkipPodium: () => session?.podium.skip(),
            podiumTimeS: session?.podium.boardTimeS,
            history: raceHistory,
            nextRace: raceKind === "mp" && inScheduledRace && races.on ? { slotS: races.slotS, onJoin: handleJoinNextRace } : undefined,
            report: reportProps,
            exportResults,
            support: supportCard?.where === "results" ? supportCardOffer : null,
          }}
          // An online race's replay from its results card only (the card is up once the race is over for the player);
          // offline, never while in an online room
          onWatchReplay={
            replayAvailable && (raceKind === "mp" || (p2pStatus.state !== "connected" && p2pStatus.roomCode.length === 0))
              ? handleWatchRaceReplay
              : undefined
          }
          onOpenReplay={raceKind !== "mp" && p2pStatus.state !== "connected" && p2pStatus.roomCode.length === 0 && replayAvailable ? handleOpenPauseReplay : undefined}
          replayView={replayUi.active ? (replayUi.view ?? null) : null}
          watch={
            watchUi
              ? {
                  watch: watchUi,
                  race: raceKind === "mp" ? telemetry.race : undefined,
                  lobby: roomLobby,
                  selfPeerId: localPeerId,
                  calls: raceKind === "mp" ? directorCalls : [],
                  director: raceDirector,
                  onFollow: (peerId: string | null) => session?.watchFocus(peerId),
                  onCycle: (dir: 1 | -1) => session?.watchCycle(dir),
                  onCamera: cycleCamera,
                  onMenu: togglePause,
                  broadcast,
                }
              : null
          }
          replay={
            replayUi.active
              ? {
                  timeS: replayUi.timeS,
                  startS: replayUi.startS,
                  endS: replayUi.endS,
                  playing: replayUi.playing,
                  speed: replayUi.speed,
                  cameraMode: activeCameraMode,
                  cameraLabel: CAMERA_MODES[activeCameraMode].label,
                  focusedCarId: replayUi.focusedCarId,
                  cars: replayUi.cars,
                  lapMarkers: replayUi.lapMarkers,
                  kept: replayUi.kept,
                  windowMinutes: replayUi.windowMinutes,
                  hudShown: settings.hud.replayHud,
                  onToggleHud: handleToggleReplayHud,
                  highlights: replayUi.highlights,
                  reel: replayUi.reel,
                  onPlayHighlights: () => session?.replayPlayHighlights(),
                  onSkipHighlight: () => session?.replaySkipHighlight(),
                  onStopHighlights: () => session?.replayStopHighlights(),
                  onTogglePlay: () => session?.replayTogglePlay(),
                  onSeek: (timeS: number) => session?.replaySeek(timeS),
                  onSpeed: (speed: number) => session?.replaySpeed(speed),
                  onStepFrame: (dir: 1 | -1) => session?.replayStepFrame(dir),
                  onSelectCamera: (mode: CameraMode) => session?.setCameraOverride(mode),
                  onCycleCamera: cycleCamera,
                  onCycleCar: replayUi.cars.length > 1 ? (dir: 1 | -1) => session?.replayCycleCar(dir) : undefined,
                  onExit: () => session?.exitReplay(),
                  onFlashback: replayUi.canFlashback ? () => { session?.flashbackReplay(); } : undefined,
                  exitKeyLabel: settings.keys.replay[0] ? keyLabel(settings.keys.replay[0]) : "T",
                  clip: session ? { record: session.recordClip, drawHeight: session.drawHeight, soundRate: session.clipSoundRate, trackId: ACTIVE_TRACK_ID } : undefined,
                }
              : null
          }
          touchControls={
            touchVisible && vrState !== "on"
              ? {
                  layout: settings.touch.layout,
                  tiltSteer: settings.touch.tiltSteer,
                  tiltRangeDeg: settings.touch.tiltRangeDeg,
                  tiltLinearity: settings.touch.tiltLinearity,
                  tiltDeadZoneDeg: settings.touch.tiltDeadZoneDeg,
                  tiltInvert: settings.touch.tiltInvert,
                  steerSensitivity: settings.touch.steerSensitivity,
                  tiltZeroDeg: settings.touch.tiltZeroDeg,
                  onCalibrateTilt: calibrateTilt,
                  size: settings.touch.size,
                  inset: settings.touch.inset,
                  lift: settings.touch.lift,
                  opacity: settings.touch.opacity,
                  parts: settings.touch.parts,
                  autoGearbox,
                  autoThrottle: settings.touch.autoThrottle,
                  autoBrake: settings.touch.autoBrake !== "off",
                  onPause: togglePause,
                  onCycleCamera: cycleCamera,
                  showHeadlights: Boolean(
                    weatherHud?.headlightsAutoOn ||
                      weatherHud?.headlightsOn ||
                      (weatherHud?.headlightMode && weatherHud.headlightMode !== "auto"),
                  ),
                  headlightsOn: Boolean(weatherHud?.headlightsOn),
                  onToggleHeadlights: () => session?.runAction("headlights"),
                }
              : null
          }
          />
        </Suspense>
      ) : null}

      {phase === "title" && !hudEditing ? (
        <TitleMenu
          {...menuProps}
          // The note after a drive: on the main menu only, never over a room or a race entry
          supportNote={roomLobby === null && !inScheduledRace ? supportNote : null}
          onCloseSupportNote={closeSupportNote}
          // The support card, in the note's place: not under the career screen, where it would never be seen
          supportCard={supportCard?.where === "title" && roomLobby === null && !inScheduledRace && !career.open ? supportCardOffer : null}
          onSupportThanked={supportThanked}
          onCycleCamera={cycleCamera}
          onShowroomCamera={handleShowroomCamera}
          onShowroomNudge={handleShowroomNudge}
          showroomPanels={carPanels}
          onShowroomPanels={handleShowroomPanels}
          initialRoomCode={inviteRoom ?? ""}
          onLeaveWithCar={handleLeaveWithCar}
          // The scheduled race's car rule: its lobby is not passed as a room's, but its car browser refuses the same cars
          carRule={inScheduledRace ? (lobby?.settings ?? null) : null}
          // Back where the player was when a race entry or a room moved the game to another circuit (the scene reloads)
          initialPanel={titleInitialPanel ?? (inScheduledRace || inviteRoom || (roomLobby && !isMpHost) ? "multiplayer" : null)}
          openRequest={titleOpenRequest}
          firstRun={!onboarded}
          onDrive={() => handleTitleStart(false)}
          onRaceAi={() => queueGuard("raceAi", () => handleTitleStart(true))}
          onControls={() => openSettings("title")}
          onOpenSettings={(category?: SettingsCategory) => openSettings("title", category)}
          onOpenCareer={career.openScreen}
          careerStatus={career.status}
          trackId={trackId}
          onSelectTrack={titleSelectTrack}
          challengePanel={
            boardOn
              ? {
                  trials: [
                    {
                      event: challenge,
                      title: tr("menu.challenge.weeklyTitle"),
                      trackName: challengeTrackName(challenge.trackId),
                      carTitle: weekCar(challenge).title,
                      available: challengeAvailable,
                      loadBoard: loadWeeklyBoard,
                      onDrive: () => queueGuard("timeTrial", handleDriveWeekly),
                      hasRaces: races.on && racesAvailable,
                    },
                    {
                      event: MIDDLE_GEAR_CHALLENGE,
                      title: tr("menu.challenge.middleGearTitle"),
                      trackName: challengeTrackName(MIDDLE_GEAR_CHALLENGE.trackId),
                      carTitle: weekCar(MIDDLE_GEAR_CHALLENGE).title,
                      available: middleGearAvailable,
                      loadBoard: loadMiddleGearBoard,
                      onDrive: () => queueGuard("timeTrial", handleDriveMiddleGear),
                    },
                  ],
                  boardVersion,
                  driverName: settings.profile.name,
                  driverNameGenerated: needsDriverNamePrompt(settings.profile),
                  onRenameDriver: renameFromSettings,
                  onConfirmDriverName: confirmDriverName,
                }
              : undefined
          }
          races={
            races.on
              ? {
                  trackName: challengeTrackName,
                  carTitle: (race) => weekCar(race).title,
                  available: raceAvailable,
                  slotS: races.slotS,
                  entry: raceEntry,
                  joined: inScheduledRace ? getMultiplayerManager().scheduledRace : null,
                  entrants: inScheduledRace ? (lobby?.players ?? []).map((p) => ({ id: p.peerId, name: p.name, code: p.code, me: p.peerId === localPeerId })) : [],
                  split: inScheduledRace ? lobby?.split : undefined,
                  seats: inScheduledRace ? lobby?.seats : undefined,
                  rulesOf: (race) => withRaceAids(raceRulesOf(race), race?.vehicle),
                  driverName: settings.profile.name,
                  onJoin: handleJoinRace,
                  onLeave: handleLeaveRace,
                  // Out on the race's circuit (once the title has moved to it) in its car, until the start takes the
                  // car to the grid
                  onPractise:
                    raceEntry.state === "joined" && (lobby?.settings.trackId ?? getMultiplayerManager().scheduledRace?.trackId) === trackId
                      ? () => handleTitleStart(false)
                      : undefined,
                }
              : undefined
          }
        />
      ) : null}

      {phase === "wizard" ? (
        <Suspense fallback={null}>
          <FirstRunWizard
            mode={wizardMode}
            settings={settings}
            onChangeSettings={handleChangeSettings}
            steerLockDeg={steerLockDeg}
            carId={carId}
            vehicleModel={vehicleModel}
            onChangeCar={handleChangeCar}
            selectedLivery={selectedLivery}
            onChangeLivery={handleLiveryChange}
            assistPreset={assistPreset}
            onChangeAssistPreset={handleAssistPresetChange}
            showRacingLine={showRacingLine}
            onSetRacingLine={setRacingLineVisible}
            gamepadAssist={gamepadAssist}
            onSetGamepadAssist={setGamepadAssistEnabled}
            autoGearbox={autoGearbox}
            onSetAutoGearbox={setAutoGearbox}
            gamepadRumble={gamepadRumble}
            onToggleGamepadRumble={handleToggleGamepadRumble}
            mouseSteerEnabled={mouseSteerEnabled}
            onSetMouseSteer={setMouseSteer}
            cameraMode={cameraMode}
            onChangeCameraMode={setCameraMode}
            onRenameDriver={renameFromSettings}
            onConfirmDriverName={confirmDriverName}
            onFinish={finishWizard}
            onExit={leaveWizard}
            onSkip={wizardMode === "first-run" ? finishWizard : undefined}
            onLoadSave={wizardMode === "first-run" ? (file: File) => void handleImportDriverKey(file) : undefined}
            loadSaveNotice={driverKeyNotice}
            onStepChange={handleWizardStep}
          />
        </Suspense>
      ) : null}

      {career.open && phase === "title" && !hudEditing ? (
        <Suspense fallback={null}>
          <CareerScreen
            save={career.save}
            content={career.content}
            playerCode={settings.profile.code}
            playerName={settings.profile.name}
            onSave={career.commit}
            onClose={career.closeScreen}
            onRaceNext={(runId: string) => queueGuard("career", () => career.raceNext(runId))}
            onTestDay={(runId: string) => queueGuard("career", () => career.testDay(runId))}
            summaries={career.summaries}
            onCloseSummary={career.closeSummary}
            unfinished={career.unfinished}
            onResolveUnfinished={career.resolveUnfinished}
            retryOffer={career.retryOffer}
            onRetryRound={career.retryRound}
            driveRefused={career.driveRefused}
            onClearDriveRefused={career.clearDriveRefused}
            onKeepRacing={(target) => {
              career.closeScreen();
              const seq = (titleOpenRequest?.seq ?? 0) + 1;
              if (target.kind === "board") {
                setTitleOpenRequest({ panel: "leaderboard", board: { trackId: target.trackId, vehicle: carPhysics(target.car) }, seq });
                return;
              }
              // Through the race queue's guard, like the career's own races: leaving a queued race is asked first
              queueGuard("career", () => {
                if (target.car !== carId) handleChangeCar(target.car);
                if (target.trackId !== trackId && titleSelectTrack) {
                  // Loading the circuit reloads the scene: the menu opens the race setup once it is up
                  resumeTitleOnRace(target.trackId);
                  void titleSelectTrack(target.trackId);
                  return;
                }
                setTitleOpenRequest({ panel: "race", seq });
              });
            }}
          />
        </Suspense>
      ) : null}

      {settingsOpen && !hudEditing ? (
        <Suspense fallback={null}>
          <SettingsScreen
            env={settingsEnv}
            initialCategory={settingsOpen.category}
            initialTab={settingsOpen.tab}
            onClose={closeSettings}
          />
        </Suspense>
      ) : null}

      {/* The menus' interface sound (docs/DESIGN.md §12): on in Settings > Audio, it sounds in every menu, never on track */}
      <UiSound enabled={menusUp} audio={settings.audio} />

      {/* Every message outside a dialog (docs/DESIGN.md §11): over the screen open now, quiet on track, held under the
          loading screen. A broadcast feed shows nothing over the race but its own graphics */}
      {broadcast ? null : (
        <ShellNotificationCentre
          over={noticesOver}
          quiet={!menusUp}
          covered={loadingVisible || preparingLights || preparingCar || preparingGraphics}
          padJump={menusUp && !loadingVisible}
        />
      )}

      {/* Wheel force feedback over WebHID waits for one pairing click: offered on the title and the pause menu (not over
          Settings, which offers it itself), never mid-lap; driving off unpaired gets a short notice pointing there */}
      <FfbPairPrompt
        wanted={hidFfbWanted && settings.wheel.steer !== null && !settingsOpen && (phase === "title" || (phase === "driving" && paused))}
        driving={hidFfbWanted && settings.wheel.steer !== null && !settingsOpen && phase === "driving" && !paused}
      />
      <DualSensePairPrompt wanted={phase === "title" && !settingsOpen && !(hidFfbWanted && settings.wheel.steer !== null)} />
      {/* A wheel in a browser that can't give it force feedback: once per device, on the title screen */}
      <FfbBrowserNotice wanted={phase === "title" && !settingsOpen} />
      {/* The first drive in a cockpit view: where the seat and the field of view are set (#21). Not in a race, where it
          would sit on the start lights and then show in traffic. Kept through the pause, where its buttons are (on track
          it is a compact line with nothing to press); not over a replay */}
      <SeatPrompt
        wanted={phase === "driving" && raceKind === "practice" && !(paused && replayUi.active) && !settingsOpen && !seatPanel && !seatHintOn && vrState !== "on" && isNudgeView(activeCameraMode)}
        holdLabel={seatKeyLabel(settings)}
        onAdjust={() => session?.openSeatPanel()}
      />
      {/* The second stall of a drive on the manual clutch: Auto clutch would have stopped it. Shown once, its buttons in
          the pause menu */}
      <StallPrompt
        source={telemetrySource}
        driving={phase === "driving"}
        wanted={phase === "driving" && !settings.autoClutch && !(paused && replayUi.active) && !settingsOpen && vrState !== "on"}
        onTurnOn={() => setPreference("autoClutch", true)}
      />
      <TripleScreenPrompt
        wanted={phase === "title" && !settingsOpen && settings.screens.mode === "single" && vrState !== "on"}
        onSetUp={() => openSettings("title", "display", "screens")}
      />
      {/* The loading screen went on by itself before the page had a user gesture: the sound waits for the first input */}
      <SoundOnInputPrompt
        shown={Boolean(soundOnInput?.hint && soundOnInput.session === session && phase === "title" && !settingsOpen && !loadingVisible)}
        text={tx("soundOnFirstInput")}
      />

      {/* Under the GPU notice it takes no press: the notice's own buttons would start it too. Taken down, it fades out
          over the session in its own time */}
      <LoadingScreen
        visible={loadingVisible}
        // What it waits for: the menus while nothing waits to go out on the circuit (its words), else the track
        waitingFor={preferMenu ? "menus" : "track"}
        newSession={swapCover !== null}
        track={track}
        carId={carId}
        // Ready once the circuit is, or (nothing waiting to go out on it) once the car is in: the menus then show in the
        // garage while the circuit finishes loading behind them. Over a renderer swap (swapCover), only once the new
        // session's circuit is warmed up: the menus' early offer would show its empty canvas while the shaders build
        ready={
          !gpuNoticeKind &&
          (swapCover === null ? assetsReady || offerMenu : assetsReady && session !== null && session !== swapCover.from)
        }
        cameraKey={settings.keys.camera[0]}
        freeCameraKey={settings.keys.freeCamera[0]}
        tvCameraKey={settings.keys.tvCamera[0]}
        lineKey={settings.keys.racingLine[0]}
        onStart={handleLoadingStart}
        onDone={handleLoadingDone}
      />

      {/* A broadcast feed: nothing over the race but its own graphics, the card between races */}
      {broadcast ? null : (
        <>
          <NowPlayingToast nowPlaying={nowPlaying} />
          {raceQueue.prompt}
        </>
      )}
      {broadcast && !broadcastLive ? (
        <BroadcastCard
          lobby={roomLobby}
          connection={p2pStatus}
          roomCode={broadcastRoom}
          lastResult={broadcastResult}
          onPassword={(password) => getMultiplayerManager().joinRoom(p2pStatus.passwordRoom ?? broadcastRoom ?? "", password)}
        />
      ) : null}

      {/* Night or rain picked mid-session: the new lights are compiled before the drive goes on (drive-session.ts) */}
      {/* ...and a car switched to, still compiling once the drive is under way (WebGL), and a graphics preset picked */}
      {preparingLights || preparingCar || preparingGraphics ? (
        <div role="status" aria-live="polite" className="fixed inset-0 z-(--z-lc-menu) flex items-center justify-center bg-lc-void/70 px-4 backdrop-blur-sm">
          <p className="m-0 text-center text-[15px] font-semibold text-lc-chalk">
            {tx(preparingLights ? "preparingLights" : preparingGraphics ? "preparingGraphics" : "preparingCar")}
          </p>
        </div>
      ) : null}

      {/* Mounted for good, so it leaves with its motion */}
      <BrowserAdviceNotice advice={adviceShown && !gpuNoticeKind && !broadcast ? adviceShown : null} onDismiss={closeAdvice} />

      {/* Mounted for good, so it leaves with its motion once the picture is back */}
      <GpuLostNotice
        kind={gpuNoticeKind}
        canLower={settings.graphics.quality !== "low"}
        onLower={() => restartAfterGpuLoss(true)}
        onRetry={() => restartAfterGpuLoss(false)}
        onReloadPage={() => window.location.reload()}
      />
      {/* Loaded the first time it opens, then kept mounted, so it leaves with its motion */}
      {analysisLoaded ? (
        <Suspense fallback={null}>
          <LapTelemetryModal
            open={analysisOpen && (sessionLaps.length > 0 || Boolean(allTimeBestLap) || Boolean(latestLap))}
            sessionLaps={sessionLaps}
            bestLap={allTimeBestLap}
            latestLap={latestLap}
            turns={trackTurns}
            sectorSplitsM={trackSectorSplitsM}
            trackName={getTrackInfo(trackId).name}
            onClose={() => setAnalysisOpen(false)}
          />
        </Suspense>
      ) : null}
      </div>
    </div>
  );
};
