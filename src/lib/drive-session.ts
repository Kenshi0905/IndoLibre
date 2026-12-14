import { cloneHudTelemetry, createHudTelemetryCommit } from "@/lib/hud-telemetry";
import { TelemetryStructWatch } from "@/lib/sim/telemetry-struct";
import { StaticShadowCache } from "@/lib/render/static-shadow-cache";
import { staticShadowFrame, staticShadowRoots } from "@/lib/render/static-shadow-epoch";
import { setDriverBodyOutsideView, setDriverBodyShown } from "@/lib/render/driver-figure";
import * as THREE from "three";
import { SpotterEngine } from "@/lib/sim/spotter";
import { FlagCues } from "@/lib/sim/flag-cues";
import { text as tx } from "@/lib/text";
import { perLanguage } from "@/lib/per-language";
import { TURN_METADATA, inDeadZone, planCheckFor, resolveLivery, type BuiltTrackData } from "@/lib/track-data";
import { AUTOPILOT_REF_BASE, LINE_CHECK_REF_BASE, QualifyingSession } from "@/lib/sim/qualifying";
import { F1Physics2026, type ControlInputs } from "@/lib/f1-physics-2026";
import { trackColliders } from "@/lib/sim/track-colliders";
import { hotLapStartPoint, type SimulatorCar } from "@/lib/sim/simulator-car";
import { setCornerRigContext, setCornerRigRenderer, type WheelSeating } from "@/lib/render/corner-rig";
import { meanTyreLook, setFieldTyreLook, tyreLooksFromTelemetry, type TyreLook } from "@/lib/render/tyre-look";
import { F1AudioEngine2026 } from "@/lib/f1-audio-2026";
import { setHudCueSink } from "@/lib/audio/hud-cues";
import { createF1Car2026, type F1CarRig2026, type PortedSkin, type SimCarRig } from "@/lib/car-builder-2026";
import { LC25_MODEL_URL, LC26_MODEL_URL } from "@/lib/lc26-car-model";
import { createGt3CarRig, gt3RigCameraAnchors } from "@/lib/gt3-car-model";
import { disposeTree } from "@/lib/render/dispose-tree";
import { setKtx2Renderer } from "@/lib/render/ktx2";
import { Gt3DashDisplay, gt3MirrorPatches } from "@/lib/render/gt3-dash-display";
import { createPortedCarRig, lcLmdhCameraAnchors, placeholderBody } from "@/lib/ported-car-model";
import { defaultGtTyreBrand, resolveGtTyreBrand } from "@/lib/render/gt-tyre-sidewall";
import { drawnPlankOf, staticFloorOf } from "@/lib/render/body-floor";
import { FloorSparks } from "@/lib/render/floor-sparks";
import { UltraParticles } from "@/lib/render/ultra-particles";
import { queueCompile } from "@/lib/render/compile-queue";
import {
  CarHeadlights,
  canSessionGetDark,
  carHasHeadlights,
  headlightSpotCountFor,
  prepareHeadlightMaterialsUnder,
  resolveHeadlightStates,
  shouldHeadlightsBeOn,
  type HeadlightBeam,
  type HeadlightMode,
  type HeadlightSpotCount,
  type HeadlightSpotParams,
  HEADLIGHT_BEAM_DECAY,
} from "@/lib/render/car-headlights";
import { heldShadows } from "@/lib/render/shadow-hold";
import { darkOffscreen, forgetOffscreen } from "@/lib/render/offscreen-lights";
import { setCabinBacklight } from "@/lib/render/cabin-backlight";
import { carTyreCompounds, createVehicleSim, switchedCarCompound, vehicleModelSpec } from "@/lib/cars/vehicle-models";
import type { CarSoundSource } from "@/lib/sim/CarAudio";
import { nominalGearRpm, OpponentAudio } from "@/lib/sim/opponent-audio";
import { carById, carForVehicle, carOvertakingRules, portedSkinFor, type CarId } from "@/lib/cars/car-registry";
import { isModContentId } from "@/lib/mods/mod-manifest";
import { carSkinFor, subscribeCarSkins } from "@/lib/cars/car-skins";
import { trackGeometryKey } from "@/lib/sim/ghost-align";
import type { GuardBody } from "@/lib/sim/contact-guard";
import { LocalContactSafety, type LocalSafetyState } from "@/lib/sim/mp-contact";
import { HeldContacts, touchOtherPlayers } from "@/lib/sim/online-contacts";
import type { GroundHit } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { DEFAULT_SURFACE_TABLE } from "@/lib/sim/track-surfaces";
import { carPhysics } from "@/lib/cars/f1-mod-physics";
import { buildCircuitScene } from "@/lib/scene-builder";
import {
  applyGraphicsQuality,
  SUN_CASCADE_CAPACITY,
  configureRenderer,
  createGoldenHourEnvironment,
  createPostFx,
  nightShareOf,
  POST_LOOK,
  setHighSamples,
} from "@/lib/render/golden-hour-environment";
import { createVenueNightLighting, type VenueNightLighting } from "@/lib/render/venue-night-lighting";
import { createFloodLights, type FloodLights } from "@/lib/render/flood-lights";
import { BAKED_AO, FLOOD, PROBES, lightingOn } from "@/lib/render/lighting-look";
import { installVertexOcclusion } from "@/lib/render/vertex-occlusion";
import { installProbeGrid, type CorridorLine, type ProbeBakeJob } from "@/lib/render/probe-grid";
import { ProbeGrid } from "@/lib/render/probe-grid-host";
import { attachCircuitScreens, type CircuitScreens } from "@/lib/render/circuit-screens";
import { applyCircuitNightLights, circuitNightSpec } from "@/lib/render/circuit-night-lights";
import { createCrowds, crowdsRequested, type CrowdTier, type Crowds } from "@/lib/render/crowds";
import { createFlagPanels, flagPanelsRequested, type FlagCarPose, type FlagPanels } from "@/lib/render/flag-panels";
import { FlashTimer, HeadlightButton } from "@/lib/input/headlight-button";
import { floodPlayerOnly, lightCarByLamps, prepareCarForLamps } from "@/lib/render/car-lamp-light";
import { extFxOfRig } from "@/lib/render/car-ext-fx";
import { leverOn, leverOptIn } from "@/lib/render/shader-levers";
import { createDepthPrepass } from "@/lib/render/depth-prepass";
import { createOpponentBeams, MAX_BEAMS, type OpponentBeams } from "@/lib/render/opponent-beams";
import type { NightLightsGpu } from "@/lib/render/night-lights-gpu";
import { sameConditions, type SessionConditions } from "@/lib/sim/weather";
import { quantizeHudWaterMm } from "@/lib/sim/weather-hud";
import { F1WheelScreen } from "@/lib/render/simhub-dash/lazy-screen";
import { PortedWheelDash } from "@/lib/render/ported-wheel-dash";
import {
  matchingLiveTunerPresetIndex,
  resolveLiveTunerPresetPatch,
} from "@/lib/sim/live-tuner-presets";
import { revRangeFor, SHIFT_BEEP_BELOW_LIMITER_RPM } from "@/lib/sim/rev-range";
import { PlainMirrorGlass, WING_MIRROR_FAR_M, WING_MIRROR_HALF_FAR_M, WingMirrors } from "@/lib/render/wing-mirrors";
import { portedMirrorMeshes } from "@/lib/render/mirror-reflection";
import { VIRTUAL_MIRROR_FAR_M, VIRTUAL_MIRROR_HALF_FAR_M, VirtualMirror } from "@/lib/render/virtual-mirror";
import { virtualMirrorWanted } from "@/lib/render/virtual-mirror-auto";
import { mouseSteerFromPointer } from "@/lib/input/mouse-steer";
import { TripleViewRig } from "@/lib/render/triple-views";
import { physicalVerticalFovDeg, screenRig, tripleFits, tripleRects, type ScreenRect } from "@/lib/display/screen-layout";
import { MIRROR_EVERY_FRAME_BELOW_42FPS, MirrorClock } from "@/lib/render/mirror-clock";
import { type ChassisSetup, DEFAULT_CHASSIS_SETUP, loadChassisSetup } from "@/lib/sim/car-setup";
import { clampChassisToCarSheet } from "@/lib/sim/setup-sheet";
import { buildSharedSetup, garageTunerFrom } from "@/lib/sim/setup-share";
import { clampAidsForPreset, effectiveLapAssists } from "@/lib/sim/effective-assists";
import { CameraRig, type CameraRigCar } from "@/lib/render/camera-rig";
import { cameraFeelFrame, type CameraFeelFrame } from "@/lib/render/camera-feel";
import { setGamepadEvents } from "@/lib/input/gamepad-events";
import { DISPLAY_FRAMES_AHEAD, DISPLAY_FRAMES_AHEAD_LOW_LATENCY, displayLeadS, LedPlayer, leadPeers } from "@/lib/render/display-lead";
import { LapDeltaTracker } from "@/lib/sim/lap-delta";
import { finalCornerZoneStartS, LEGACY_TRACK_LIMITS, limitsJudged, TrackLimitsMonitor, type TrackLimitsRules } from "@/lib/sim/track-limits";
import { stretchTimeS } from "@/lib/sim/course-limits";
import { LiveBrakingGuide } from "@/lib/sim/live-braking-guide";
import { sampleProfile, type BrakingGuide } from "@/lib/sim/speed-profile";
import { evaluateDynamicBrakingUrgency } from "@/lib/sim/track-occupancy";
import { opponentLiveryOf, SimVisualFxManager } from "@/lib/sim/visual-fx";
import { AiOpponentField, aiDriversFor, type AiDriverDef } from "@/lib/sim/ai-opponents";
import { requiresTwoDryCompounds, resolveRaceRules } from "@/lib/sim/race-rules";
import { rulesForSetup, startAiRace, type RaceSetup } from "@/lib/sim/race-setup";
import { raceSetupFor } from "@/lib/sim/session-race-setup";
import { JumpStartWatch, launchAssisted, ReactionWatch, rollingAutoLimiterMs, RollingStartSpeedWatch } from "@/lib/sim/race-start";
import { peerWakeEmitters, TrackEnvironment } from "@/lib/sim/track-environment";
import type { WakeEmitterCar } from "@/lib/sim/aero-wake";
import { GamepadHaptics } from "@/lib/sim/gamepad-haptics";
import { DualSenseDriver } from "@/lib/input/dualsense-driver";
import { dualSenseHid } from "@/lib/input/webhid-dualsense";
import { getMultiplayerManager, type InterpolatedPeerState, type P2PConnectionStatus } from "@/lib/sim/multiplayer-sync";
import { RoomAiHost } from "@/lib/sim/room-ai";
import { RoomAiQualifying } from "@/lib/sim/room-ai-qualifying";
import { GridCallWatch, startLaunch, type StartNotice } from "@/lib/sim/start-reminder";
import { flagMultiplayerRace } from "@/lib/sim/mp-flags"; // polish:D
import { vehicleOwnSpeedMs } from "@/lib/sim/own-pace";
import { MultiplayerRace, placePeersWhereDrawn, type MultiplayerRaceFrame } from "@/lib/sim/race-session";
import { CarDamage } from "@/lib/sim/car-damage";
import { FrameGapGuard } from "@/lib/sim/frame-gap";
import { ImmobileCarDetector, RECOVERY_EVENT, type ImmobileState, type RecoveryAction } from "@/lib/sim/immobile-car";
import { RetireConfirm, TowToPit, towPlan } from "@/lib/sim/car-recovery";
import { followedCarOvertakingRules } from "@/lib/sim/replay-focus-rules";
import { damageStatusOf, PlayerDamageFeed, PLAYER_HALF_LENGTH_M, PLAYER_HALF_WIDTH_M, repairPlayerDamage } from "@/lib/sim/player-damage";
import { CoolDown } from "@/lib/sim/cool-down";
import { PodiumDirector, type PodiumView } from "@/lib/render/podium-shot";
import { racingLineShown } from "@/lib/render/racing-line-shown";
import { keepsOutgoingCar, outgoingCarReleased, showroomCarCoverEnds, showroomCarCoverOn, showroomCarCoverShows, switchDisposes } from "@/lib/render/car-swap-hold";
import { lightCarMemory } from "@/lib/render/car-memory";
import { graphicsLadderRestarts, serialized } from "@/lib/render/graphics-change";
import { CURSOR_KEEP_SELECTOR, cursorHidesNow, cursorRestartsOnResume } from "@/lib/input/cursor-hide";
import { PreRaceShowDirector, type ShowGridRow } from "@/lib/render/pre-race-show";
import { placeStartOrbit } from "@/lib/render/start-orbit";
import { placeResultsOrbit } from "@/lib/render/results-orbit";
import { resultsBackdropOn, resultsMixGain, resultsOrbitOn, stepResultsMix } from "@/lib/show/results-backdrop";
import { StartCameraPlan, type StartCameraShot } from "@/lib/show/start-camera";
import { NameplateBadgeCache, OverheadNameplateProjector, type OverheadNameplatesSink } from "@/lib/render/overhead-nameplates";
import { uiFrame } from "@/lib/display/ui-frame";
import type { BadgeContext } from "@/lib/net/awards";
import { isVehicleModelId } from "@/types/f1";
import { GhostPlayer, LapRecorder } from "@/lib/sim/lap-recorder";
import {
  applyReplayCarTelemetry,
  canFlashback,
  canOpenKeptReplay,
  canOpenReplay,
  dropsKeptReplay,
  keepsOnlineReplay,
  isInOnlineRoom,
  poseFromReplayCar,
  replayAudioState,
  recordsReplayFrame,
  ReplayBuffer,
  replayWindowS,
  sanitizeReplayTelemetry,
  type ReplayLapMarker,
} from "@/lib/sim/replay-buffer";
import { GHOST_CAR_COLOR, steerAngleOf, steerNormOf, wheelRpmAtSpeed, wheelRpmOf } from "@/lib/sim/car-pose";
import { nearestCarId, ReplayFramePool, ReplayMomentWatch } from "@/lib/sim/replay-record";
import { REPLAY_TRACE_MAX, REPLAY_TRACE_S, replayCarView, type ReplayCarView } from "@/lib/sim/replay-view";
import { findHighlights, highlightWindows, MAX_HIGHLIGHTS, MAX_HIGHLIGHTS_PHONE, nextReelIndex, type ReplayHighlight } from "@/lib/sim/replay-highlights";
import { drivingInputOf, LAP_SAMPLE_STRIDE, lapConditionsNow, type LapInput, type LapRecording, type LapSummaryData, type ReplayCarState, type ReplayFrame } from "@/lib/sim/lap-types";
import { MIN_QUALIFYING_LAP_MS } from "@/lib/net/wire";
import { buildNeutralTelemetryPacket, buildTelemetryPacket, TelemetryOutScheduler, type TelemetryOutPacket } from "@/lib/input/telemetry-out";
import { clearTouchInputs, touchInput } from "@/lib/input/touch-input";
import { autoBrakeDemand, autoThrottleHeld } from "@/lib/input/touch-drive-assist";
import { ScreenWakeLock } from "@/lib/screen-wake-lock";
import { restsInNeutral } from "@/lib/sim/neutral-spawn";
import { carHasClosedCockpit, cockpitRainVolumeFor, createRainFx, dryWindscreen, RAIN_BEAMS, RAIN_STREAK_LAMPS, type CockpitRainVolume, type RainLight } from "@/lib/render/rain-fx";
import { carHasOwnWiper, WindscreenWaterPass, type WaterMode } from "@/lib/render/windscreen-water";
import { HeadlightCones } from "@/lib/render/headlight-cones";
import { StormLightning } from "@/lib/render/storm-lightning";
import { DETAIL_LAYER, DRIVER_HEAD_LAYER, OVERLAY_LAYER, VR_HUD_LAYER } from "@/lib/render/layers";
import { KEY_BRAKE_FALL_S, KEY_THROTTLE_FALL_S, KeyboardPedalAssist, rampKeyPedal } from "@/lib/input/keyboard-pedals";
import { MousePedals, mouseOffsetOf } from "@/lib/input/mouse-pedals";
import { EXTRA_SWITCH_SLOT, panelsOpen, pressExtraSwitch, setPanels, shutPanelsWhenMoving } from "@/lib/input/extra-switches";
import { MouseButtons, mouseButtonUse } from "@/lib/input/mouse-buttons";
import {
  HELD_KEYS,
  heldActionsOf,
  isHeldKeyAction,
  isTextInputTarget,
  keyUpRelease,
  PhysicalKeys,
  type HeldKeyAction,
} from "@/lib/input/held-keys";
import { shapeStick } from "@/lib/input/stick-shape";
import { combineStickAndGyro, gyroSteerValue } from "@/lib/input/gyro-steer";
import { gyroSource } from "@/lib/input/gyro-source";
import { phoneTilt } from "@/lib/input/phone-tilt";
import type { TiltTrackerTuning } from "@/lib/input/tilt-steer";
import { advanceAsphaltRain, createRacingLineMask, setAsphaltStandingWater, setAsphaltWetness, setWetRoadProbe, standingWaterLevel, stateMapUniforms } from "@/lib/render/asphalt-sheen";
import { PuddleWakes, WAKE_LIFE_S, wakeUniforms } from "@/lib/render/wet-wakes";
import { MEDIUM_TRACK_STATE_QUALITY, TrackStateMap } from "@/lib/render/track-state-map";
import { OffroadMap } from "@/lib/render/offroad-map";
import { offroadUniforms } from "@/lib/render/offroad-uniforms";
import { GrassEdge, type GpuReadback } from "@/lib/render/grass-edge";
import { applyRetroreflection, retroUniforms, updateRetroBeams } from "@/lib/render/retroreflection";
import { setSceneryDensityScale, setSceneryReach, SHORT_SCENERY_DENSITY, SHORT_SCENERY_REACH, ULTRA_REACH } from "@/lib/render/scenery-instances";
import { setSurfaceDetailQuality, surfaceMotion, surfaceQuality } from "@/lib/render/surface-detail";
import { setAnisotropyQuality } from "@/lib/render/texture-anisotropy";
import { setTracksideWetness } from "@/lib/render/trackside-wet";
import { createGradeLut } from "@/lib/render/grade-lut";
import { applyNodePatch } from "@/lib/render/node-patches";
import { prepareCarSurfaceNow, resetCarSurface, setCarSurfaceRain, updateCarSurface } from "@/lib/render/car-surface";
import { circuitWaterCount, resetCircuitWater, setCircuitWater } from "@/lib/render/circuit-water";
import {
  isRainCompound,
  recommendedCompound,
  wetnessFromWater,
} from "@/lib/sim/wet-tyres";
import type { WeatherHudState } from "@/components/hud/WeatherBadge";
import { playerTyreFit } from "@/lib/sim/player-tyre-call";
import { cabinExposureFor, CAMERA_MODES, chaseOutsideMirrors, DEFAULT_DRIVING_CAMERA, FALLBACK_COCKPIT_FOV_DEG, isChaseCameraMode } from "@/lib/render/camera-modes";
import type { FreeCameraInput } from "@/lib/render/free-camera";
import { createGroundHit } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { OnboardViews } from "@/lib/render/onboard-views";
import { isNudgeView, NUDGE_FOV_STEP_DEG, nudgeStepForKey, stepNudge } from "@/lib/settings/camera-nudges";
import { phoneHudDrawn } from "@/lib/settings/hud-layouts";
import { loadTyreSetup } from "@/lib/sim/tyre-setup";
import { assetProgress } from "@/lib/loading/asset-progress";
import { prefetchSoundBank } from "@/lib/sim/lc26-audio";
import { CarReflectionProbe } from "@/lib/render/car-reflection-probe";
import { bareRequested, webgpuHeldBackInFirefox, type PreparedRenderer } from "@/lib/render/webgpu-renderer";
import type { WebGPUPostFx } from "@/lib/render/webgpu/post";
import { compileBusy, compileIdle, compileProgress, compileRunning, compileWaiting, frameDrawsBeside, precompile, setCompilePaused, targetMrt } from "@/lib/render/compile-queue";
import { opponentPoolsUnder } from "@/lib/render/opponent-instanced-pool";
import { resolveMaxVisibleCars } from "@/lib/render/visible-cars";
import { perCarCopiesMade } from "@/lib/render/car-pool-source";
import { carFxPoolsUnder } from "@/lib/render/car-fx-pool";
import { afterPaint, compileDrawn, compileShadowCasters, compileView, compilingDrawn, firstUsesAhead, hasParallelCompile, pipelinesBesideLinks, standInTarget, type LinkingProgram } from "@/lib/render/compile-slices";
import { createBarePostFx } from "@/lib/render/bare-post";
import { makeWetLamp, pickWetRoadBeams, pickWetRoadLamps, WET_BEAMS_BY_QUALITY, WET_LAMPS_BY_QUALITY, type WetLamp } from "@/lib/render/wet-road-lamps";
import { StartupMonitor } from "@/lib/render/startup-monitor";
import { PassMeter, setPassScope } from "@/lib/render/pass-meter";
import {
  browserStore,
  classifyRenderer,
  deviceGpuClass,
  noteRenderer,
  readLossMemory,
  recordContextLoss,
  recordWebGPUFailure,
  rendererName,
  safeStartPlan,
} from "@/lib/render/gpu-health";
import { adviceOpen, integratedGpu, laptopFromBattery, LOW_FPS, LowFpsWatch, markAdviceSaid, onWindows, readBattery, SLOW_SHADERS_MS, type BrowserAdvice } from "@/lib/render/browser-advice";
import { biggestFirst, nextRunBytes, partsByNewKeys, runEnd as uploadRunEnd, textureBytes, texturesOf } from "@/lib/render/gpu-pace";
import { setLiveryAtlasCap } from "@/lib/render/livery-atlas-size";
import { releaseLiveryTileUploader, setLiveryTileCap, setLiveryTileUploader, type LiveryTileUploader } from "@/lib/render/livery-sheet";
import { createGpuLayer } from "@/lib/render/gpu-layer";
import { checkShaderErrorsWanted, countContext } from "@/lib/render/gpu-counters";
import { retainWebGLPrograms } from "@/lib/render/program-retention";
import { SessionPerfMonitor, type PerfPhase } from "@/lib/render/session-perf";
import { markLoad, resetLoadTimeline } from "@/lib/render/load-timeline";
import { noteLoadStep } from "@/lib/render/load-profiler";
import { cpuPressure, msSinceHotPressure, startCpuPressure } from "@/lib/render/cpu-pressure";
import { FramePacer } from "@/lib/render/frame-pacer";
import {
  carriedLevel,
  carriedOrder,
  carriedWithoutResolution,
  resolutionStepRefused,
  DisplayRate,
  FrameWorkWindow,
  frameBudgetMs,
  hasHeadroom,
  isResolutionRung,
  stepBound,
  ladderFor,
  loweredSummary,
  orderForBound,
  resolutionLast,
  planAt,
  pixelRatioCap,
  presetPlan,
  type RenderPlan,
  QualityGovernor,
  renderQuality,
  rememberLevel,
  STEP_DOWN,
  weakGpuStartLevel,
  type GovernorEvent,
  type PlanOptions,
  type RungId,
  WEBGPU_UNBUILT_RUNGS,
} from "@/lib/render/adaptive-quality";
import { pageBuild } from "@/lib/build-id";
import { addContactShadow, seatContactShadow, setContactShadowUltra } from "@/lib/render/contact-shadow";
import {
  buildKeyLookup,
  HUD_TOGGLE_EVENT,
  isMfdDialKey,
  keyLabel,
  ORIGINAL_MFD_DIALS,
  PAD_BRAKE_BUTTON,
  PAD_PEDAL_LABELS,
  PAD_THROTTLE_BUTTON,
  pedalsOnTriggers,
  resolveActiveClutchBinding,
  type KeyAction,
} from "@/lib/input/bindings";
import { areBoundWheelDevicesPresent, carWheelLockDeg, connectedPads, DeviceInputReader } from "@/lib/input/device-input";
import { MenuIdleWatch } from "@/lib/input/menu-idle";
import {
  lookPad,
  RIGHT_STICK_X_AXIS,
  RIGHT_STICK_Y_AXIS,
  rightStickBusy,
  stickToLook,
  type FreeLookTuning,
  type LookAngles,
} from "@/lib/input/free-look";
import type { CameraRigHelmetCam } from "@/lib/render/camera-rig";
import { isMfdDialAction, MfdPageButton, MfdRepeatController } from "@/lib/input/mfd-input";
import { AERIAL_IDLE_MS } from "@/lib/render/menu-aerial";
import { ShowroomDirector, type ShowroomState } from "@/lib/render/showroom-camera";
import { ShowroomGarage } from "@/lib/render/showroom-garage";
import { webHidFfb, wheelFfb } from "@/lib/input/wheel-ffb";
import { simMode } from "@/lib/sim/runtime/sim-mode";
import { createSimHost } from "@/lib/sim/runtime/sim-host";
import { WorkerAiField } from "@/lib/sim/runtime/worker-ai-field";
import type { AiRace, FieldCarRestorePose } from "@/lib/sim/ai-race";
import { startSimWorker } from "@/lib/sim/runtime/worker-sim-host";
import { steeringAssistSettings } from "@/lib/sim/steering-assist";
import { applyTimeTrial, factoryTuner, lowestFuelSetup, putFactoryTuner, putFixedAero, runsFixedSetup, timeTrialRealism, weekTimeHeld, type TimeTrialRules } from "@/lib/sim/time-trial";
import { PlayerAidLevels } from "@/lib/sim/player-aids";
import { neutralControl, neutralWords } from "@/lib/input/neutral-control";
import { timeTrialConditions } from "@/lib/sim/time-trial-lock";
import { putOwnSetupBack, putRaceFixedSetup, raceHoldsFixedSetup } from "@/lib/sim/race-fixed-setup";
import { axleSlipFromTelemetry, createAxleSlipSample } from "@/lib/sim/tyre-slip";
import { carMirrorsOn, clampFov, DEFAULT_KEYBOARD_TUNING, type PlayerSettings } from "@/lib/settings/player-settings";
import { sharedMusic, type NowPlaying } from "@/lib/audio/bgm-controller";
import { isBroadcastFeed } from "@/lib/net/broadcast-feed";
import { MusicDirector } from "@/lib/audio/music-director";
import { noteDrivingFrame, noteDrivingInput, noteFrameGraphics } from "@/lib/render/frame-stats";
import { frameHoldOf, noteUsageAutoStep, noteUsagePressure, noteUsageQuality, noteUsageRecovery, noteUsageRender } from "@/lib/net/usage-render";
import { CLIP_SOUND_PREROLL_S, clipFrameCount, clipSampleCount, type ClipSink } from "@/lib/replay-clip/clip-sink";
import { ClipSampleWindow, mixTapAvailable, startMixTap, type MixTap } from "@/lib/replay-clip/clip-tap";
import { PitStopManager, repairS } from "@/lib/sim/pit/pit-stop";
import { withPlayerPit } from "@/lib/broadcast/player-pit";
import { pitBoxIndex } from "@/lib/sim/pit/ai-pit";
import { createPitBoxVisual } from "@/lib/render/pit-box-visual";
import { createPitGuideVisual } from "@/lib/render/pit-guide-visual";
import { pitGuideWanted } from "@/lib/sim/pit/pit-guide";
import { VrPresenter } from "@/lib/vr/vr-presenter";
import { isXboxBrowser } from "@/lib/browser-support";
import { isStandaloneHeadset, mobileClassGpu } from "@/lib/vr/headset";
import { driveModel as driveVrHud, headsetPanel, menuModel as menuVrHud, pausedModel as pausedVrHud } from "@/lib/vr/vr-hud";
import { headsetTookPress } from "@/lib/vr/xr-pad";
import { buildReportClip, type ReportClip } from "@/lib/net/report-clip";
import type {
  AeroSetupPreset,
  CameraMode,
  CarTelemetry,
  LiveTunerPatch,
  PitStrategyState,
  RaceStandingEntry,
  RaceStatus,
  RadarBlip,
  StartClutchControl,
  TireCompound,
  TyreSetup,
  VehicleModelId,
} from "@/types/f1";

/**
 * Ultra's mist (PostFx.setAtmosphere): the ground density (per metre) of a still, near-saturated morning and of full
 * rain, and how quickly each thins with height (m)
 */
const ULTRA_MIST = { morning: 0.0016, rain: 0.0012, mistHeightM: 18, rainHeightM: 60 } as const;

/**
 * Ultra's light in the air (PostAtmosphere `scatter`, webgpu/atmosphere.ts): how much the air itself scatters (per
 * metre), for the lamps' and headlights' beams and the low sun's rays. Clear night air a little (`clear`), more under
 * cloud (`cloud`, at full cover), in damp air (`damp`, at saturation), round dusk and dawn (`dusk`, the sun within a
 * few degrees of the horizon), most in rain (`rain`, at full intensity), and the morning mist's own density on top
 */
const AIR_SCATTER = { clear: 0.0012, cloud: 0.0002, damp: 0.0003, dusk: 0.0004, rain: 0.0006 } as const;

/** The onboard views: Ultra's motion blur stays off there (the eye follows the road) */
const ONBOARD_MODES: ReadonlySet<CameraMode> = new Set<CameraMode>(["cockpit", "cockpit_shoulder", "dash", "nose"]);
/**
 * Whether this browser gives a WebGL2 context the low-latency `desynchronized` path: asked of a throwaway context,
 * which is let go at once (Chrome on desktop does; headless Chromium and the other browsers don't)
 */
function lowLatencyCanvasSupported(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2", { desynchronized: true, alpha: false, preserveDrawingBuffer: true } as WebGLContextAttributes);
    const ok = Boolean((gl?.getContextAttributes() as { desynchronized?: boolean } | null)?.desynchronized);
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return ok;
  } catch {
    return false;
  }
}

/** Road detail blur: a camera that moved further than this in one drawn frame cut to another shot (m) */
const ROAD_BLUR_CUT_M = 12;
/**
 * Road detail blur: the share of a frame's travel the grain is blurred over, as a film camera's 180-degree shutter
 * (a whole frame's travel, about half a 2 m tile at 100 km/h, put the filter several mips down and the grain gone)
 */
const ROAD_BLUR_SHUTTER = 0.5;
/** The trackside and aerial TV views: on Ultra what stands between them and the car fades out */
const TV_MODES: ReadonlySet<CameraMode> = new Set<CameraMode>(["tv_side", "helicopter"]);

/** What the start cue names as the clutch when no clutch is bound: the controller's Gear up, a wheel's paddle */
const startClutchNames = perLanguage(() => ({ gearUp: tx("game.session.clutchGearUp"), paddle: tx("game.session.clutchPaddle") }));
/** The stall banner's name for neutral: both paddles, both gear controls, or a wheel button */
const stallNeutralWords = perLanguage(neutralWords);

/** Matches the aero package the track's target speeds / braking markers are computed for */
export const DEFAULT_AERO_PRESET: AeroSetupPreset = "balanced";
/** Longest frame (s) simulated in full; must not exceed the physics' own F1Physics2026.MAX_CATCH_UP_S */
const MAX_FRAME_CATCH_UP_S = F1Physics2026.MAX_CATCH_UP_S;

// Keyboard-only input shaping: a key press becomes a pedal squeeze, not a step
/** A moment this car touched another in an online race: the other car's code, on the replay's and the race's clocks */
export interface ReportMoment {
  raceId: string;
  code: string;
  replayS: number;
  raceS: number;
}
/** A car reports a contact with the same other car at most this often (ms): a scrape is one contact */
const CONTACT_REPORT_GAP_MS = 1500;
/** A replay opens this far before the present, paused (s) */
const REPLAY_OPEN_BACK_S = 3;
/** A frame this late in a clip's sound pass left the mix running ahead of the replay: the pass starts over (ms) */
const CLIP_SOUND_STALL_MS = 250;
/** ...at most this many times, then it goes on through the stalls */
const CLIP_SOUND_RESTARTS = 3;
/** A clip's sound that hasn't started by now never will (a suspended context, a worklet that never loaded) (ms) */
const CLIP_SOUND_START_TIMEOUT_MS = 5000;

/**
 * A replay clip being recorded (drive-session recordClip): its sink and stretch, the camera it keeps, its sound pass
 * (until the sound is in), the frames given and due, and the replay as it was
 */
interface ClipRun {
  sink: ClipSink;
  startS: number;
  endS: number;
  /** The camera both passes film from (the car followed can't change while a clip runs either) */
  cameraMode: CameraMode;
  sound: ClipSoundPass | null;
  index: number;
  total: number;
  saved: { timeS: number; speed: number };
}

/** A replay clip's sound pass (drive-session recordClip): the mix's tap and where the clip sits on the sound's clock */
interface ClipSoundPass {
  /** Played before the clip's start (s) */
  prerollS: number;
  tap: MixTap | null;
  /** The sound's clock as the replay set off from the pre-roll (s), null until then */
  g0: number | null;
  /** The clip's samples, cut from the tap's runs */
  window: ClipSampleWindow | null;
  /** The last frame's time, for the stall check (ms) */
  lastFrameMs: number;
  restarts: number;
  /** Stopped by a pause, a hidden page or a stall: starts over when the frames run again */
  held: boolean;
  /** When this try started (ms) */
  sinceMs: number;
}
const KB_THROTTLE_RISE_S = DEFAULT_KEYBOARD_TUNING.throttleRiseS;
const KB_BRAKE_RISE_S = DEFAULT_KEYBOARD_TUNING.brakeRiseS;
/** A clutch key presses the pedal at once and lets it out over this long: a launch on it slips, it doesn't dump */
const KB_CLUTCH_IN_S = 0.08;
const KB_CLUTCH_OUT_S = 0.4;
/** Holding the camera key or button this long opens the seat panel; a shorter press changes the view */
const SEAT_PANEL_HOLD_MS = 450;

/**
 * Session flow: assets loading → "press any key" → title menu → (first-run / controls setup) → driving.
 * Physics only runs while driving; the menus show the car idling on the grid under an orbiting camera.
 */
export type AppPhase = "loading" | "title" | "wizard" | "driving";

/** The race on track with the player: none (practice), the AI field, or a multiplayer race; never two at once */
/**
 * A race run on its own terms rather than the player's saved race setup (a career round, career-session.ts): its setup,
 * the field's skill and its drivers. Restarts, qualifying's race and a car change use it while it is set
 */
export interface RaceOverride {
  setup: RaceSetup;
  skill: number;
  drivers: AiDriverDef[];
  /** Asked before a restart: false and the race is not restarted (a career's restart costs a mulligan) */
  onRestart?: () => boolean;
}

export type SessionRace =
  | { kind: "practice" }
  /**
   * `rules`: sporting rules fixed for this race (the weekly challenge's), over the player's race setup. `setup`: rows
   * the race fixes for itself (the weekly challenge's laps, start and damage), its restarts too (session-race-setup.ts)
   */
  | { kind: "ai"; field: AiRace; rules?: Pick<RaceSetup, "rulePreset" | "trackLimits">; setup?: Partial<RaceSetup>; fixedSetup?: true }
  /** `fixedSetup` (both): every car on the car's own setup, the player's back after the race (race-fixed-setup.ts) */
  | { kind: "mp"; race: MultiplayerRace; fixedSetup?: true };
/** The AI field on track, when the session is a race against it */
export const aiFieldOf = (race: SessionRace): AiRace | null => (race.kind === "ai" ? race.field : null);
/** The multiplayer race on track, when the session is an online race */
export const mpRaceOf = (race: SessionRace): MultiplayerRace | null => (race.kind === "mp" ? race.race : null);

/**
 * Where a car's front-left wheel sits in its own frame, from its drawn bounds: a fifth of the length back from the
 * nose, a little in from the side, a tyre's radius up. Null for an empty model.
 */
function frontWheelInBounds(root: THREE.Object3D): THREE.Vector3 | null {
  const position = root.position.clone();
  const quaternion = root.quaternion.clone();
  root.position.set(0, 0, 0);
  root.quaternion.identity();
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  root.position.copy(position);
  root.quaternion.copy(quaternion);
  root.updateMatrixWorld(true);
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3());
  // Model +X is the car's left, +Z its nose
  return new THREE.Vector3(box.max.x - size.x * 0.1, box.min.y + Math.min(0.36, size.y * 0.25), box.max.z - size.z * 0.19);
}

/** The grid as the lights see it (pole first), with the qualifying laps when the grid came from a session */
function showGridOf(race: RaceStatus | undefined): ShowGridRow[] {
  const standings = race?.standings;
  if (!standings?.length) return [];
  const laps = new Map((race?.qualifying ?? []).map((q) => [q.code, q.lapMs]));
  return standings.map((s) => ({ code: s.driverCode, color: s.teamColorHex, isPlayer: s.isPlayer, lapMs: laps.get(s.driverCode) ?? null }));
}
/** Why the run on track starts over (see resetRun) */
export type RunResetReason = "session" | "restart" | "teleport" | "car" | "race";
/** The VR headset: off, being asked for a session, or presenting */
export type VrState = "off" | "requesting" | "on";

/** Held keys that take the car back from the autopilot (holding boost does not) */
const DRIVER_KEYS: ReadonlySet<HeldKeyAction> = new Set(["throttle", "brake", "steerLeft", "steerRight", "throttleHalf", "brakeHalf"]);

/** One-shot driving actions: the same whether they come from a key, a pad button or a touch pad */
export type DriveAction = Exclude<KeyAction, HeldKeyAction> | "mfd" | "hud";

/** A car its driver retired is still sent this long, so every screen hears it is out before it goes (s) */
const RETIRED_SAID_S = 3;

/** How long a car put out by damage in practice stays put before it starts a flying lap, repaired (s of driving) */
const PRACTICE_WRECK_HOLD_S = 1.5;

/** Telemetry-out rate (Hz) */
const TELEMETRY_OUT_HZ = 60;

/** A multiplayer race while this guest has not yet measured the host's clock: the grid is held, the lights off */
const MP_CLOCK_UNSYNCED_FRAME: MultiplayerRaceFrame = { phase: "countdown", lightsOn: 0, countdownS: 0, raceTimeS: 0 };

/** A loading task with no progress for this long is given up on (the procedural stand-in stays) */
const ASSET_STALL_MS = 25_000;
/**
 * The loading warm-up's texture uploads go to the GPU in runs, each finished before the next, biggest first: a texture
 * bigger than a run goes alone. One run of every texture (~80 MB on RISE with the GT3) was the owner's "textures
 * 2730 ms" on Windows (D3D11), in one task. The first run's budget: 32 MB on a desktop start, 8 MB on a gentle one (an
 * integrated GPU's shared memory). WebGL sizes the next ones by time (gpu-pace.ts nextRunBytes): a run done inside half
 * of WARMUP_RUN_MS doubles the budget, one over it halves it, down to WARMUP_UPLOAD_BYTES_MIN and up to the biggest
 * texture's size (no run puts up more than the biggest texture did alone). Fixed 32 MB runs waited on the GPU 11 times
 * on a Mac that uploads 171 MB in 35 ms (16 MB runs added 1-3 s to a load at a 4x CPU throttle there)
 */
const WARMUP_UPLOAD_BYTES = 32 * 1024 * 1024;
const WARMUP_UPLOAD_BYTES_GENTLE = 8 * 1024 * 1024;
const WARMUP_UPLOAD_BYTES_MIN = 4 * 1024 * 1024;
/** A warm-up upload run's time budget, its uploads and the GPU finishing them (ms) */
const WARMUP_RUN_MS = 50;
/** WebGPU (Ultra) keeps its runs as they were */
const WARMUP_UPLOAD_BYTES_WEBGPU = 96 * 1024 * 1024;
/**
 * WebGPU: how long after the warm-up the loading screen waits for the first frame to be drawn before going anyway (a
 * hidden tab draws none); once drawn, it waits for the GPU to finish that frame however long it takes
 */
const READY_FRAME_WAIT_MS = 4000;
const WARMUP_UPLOAD_BYTES_WEBGPU_GENTLE = 24 * 1024 * 1024;
/** A context loss heard of this soon after the page came back into view counts as one in the background (ms) */
const BACKGROUND_LOSS_GRACE_MS = 5000;
/** WebGL: how long the lights' compile for new conditions may hold the drive before the frames are left to do it (ms) */
const RELIGHT_GIVE_UP_MS = 45_000;
/** The longest the loading or a graphics cover waits for programs it made to link off the main thread (ms) */
const LINK_WAIT_MAX_MS = 30_000;
/**
 * The longest a graphics switch's cover waits for the physical sky it made to take over (ms): past it (a precompute
 * that failed or is crawling) the frames take the sky's programs as before
 */
const SKY_ARRIVAL_WAIT_MS = 15_000;
/**
 * The share of the loading screen's shaders row that the programs' links take (with parallel compile, where they are
 * counted) or the sliced compile's pieces (without); the warm-up's steps (its uploads, the probe's first turn, the
 * frame, the sky) move it the rest of the way
 */
const SHADER_LINK_SHARE = 0.6;
/** Where each warm-up step starts on the shaders row (its uploads run from SHADER_LINK_SHARE to the probe's) */
const WARMUP_STEP_AT: Record<string, number> = { probe: 0.7, "probe's map": 0.75, parts: 0.75, frame: 0.78, upscale: 0.9, ladder: 0.92, sky: 0.96 };
/**
 * The loading's draws ahead (compile-slices.ts pipelinesBesideLinks) go on past the links to every material when a
 * round drawn while they linked took longer than this per material: the GPU was building pipelines (a first visit;
 * a warm cache's draws take a fraction of it)
 */
const AHEAD_DRAIN_SLOWER_THAN_MS = 12;
/**
 * How long the loading draws ahead at most (ms); links still running then are waited for without drawing. A starved
 * machine took over 30 s to link (load average 75)
 */
const AHEAD_MAX_MS = 120_000;
/** The warm-up's programs' first uses ahead of its draws: one piece's time before the page gets a frame (ms) */
const FIRST_USES_BUDGET_MS = 24;
/** How long the warm-up waits for the physical sky's precompute after its own work is done (ms) */
const SKY_WARMUP_WAIT_MS = 1000;
/**
 * WebGPU Ultra: how long into the drive its transparency rung's pipelines start building beside the frames (the
 * materials' keys settled by then; nothing is judged for STEP_DOWN.startGraceMs anyway)
 */
const SEE_THROUGH_PREBUILD_AFTER_MS = 3000;
/**
 * The same without parallel shader compile (Firefox): the sliced compile holds the precompute back until it is done
 * (its own programs link after the last slice), and a sky ready after the loading compiled its ten programs (the sky,
 * the clouds and their shadow, the post chain's sky stage) on the first frame driven: a 3 s freeze on Windows
 */
const SKY_WARMUP_WAIT_SLOW_MS = 30_000;
/** The beams' sheen on the wet road by day against at night (wet-road-lamps.ts pickWetRoadBeams) */
const WET_BEAM_DAY_SHARE = 0.15;
/** WebGPU: how long after a car switch (or its model's last new part) the car is watched for parts to precompile (ms) */
const CAR_MODEL_WATCH_MS = 6000;
/** ...and at most this long for its model to come in at all (ms) */
const CAR_MODEL_WAIT_MS = 60_000;
/** On a gentle start the warm-up frame is drawn in parts first, each with this many materials' first draws at most */
const WARMUP_GENTLE_NEW_MATERIALS = 3;

/** The HUD says the graphics were lowered at most this often (ms); later steps in the meantime go by quietly */
const QUALITY_NOTICE_GAP_MS = 60_000;

/** Slicks or rain tyres for the line's water; a car on slicks keeps its own slick */
export const autoCompoundFor = (lineWaterMm: number, current: TireCompound | undefined): TireCompound =>
  recommendedCompound(lineWaterMm, current && !isRainCompound(current) ? current : "soft");

const approach = (value: number, target: number, maxStep: number) =>
  value + Math.max(-maxStep, Math.min(maxStep, target - value));

/** The sound bank each car plays (the F1 cars share one bank) */
/** The car's sound, or the picked livery's where it brings its own (an F1 2007 team's engine) */
const soundFor = (car: CarId): CarSoundSource => carSkinFor(car)?.sound ?? carById(car).sound;
/** A car's own physics (a mod car's physics file) while it drives on the model they were made for; else none */
const ownProfile = (car: CarId, vehicle: VehicleModelId) => {
  const def = carById(car);
  return def.physics === vehicle ? def.simProfile : undefined;
};
/**
 * Runs `fn` when the browser is idle (Safari has no requestIdleCallback: a timer instead, `fallbackDelayMs` from now,
 * a frame by default). Returns a cancel function that clears the scheduled idle callback or timer.
 */
export const scheduleIdle = (
  fn: (deadline?: IdleDeadline) => void,
  fallbackDelayMs = 16,
  timeoutMs: number | null = 500
): (() => void) => {
  if (typeof window.requestIdleCallback === "function") {
    const id = timeoutMs === null ? window.requestIdleCallback(fn) : window.requestIdleCallback(fn, { timeout: timeoutMs });
    return () => window.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(() => fn(), fallbackDelayMs);
  return () => window.clearTimeout(id);
};

/**
 * Polls a shader/asset compile for stalls up to `giveUpMs`, stopping early if `isDisposed()` becomes true or `stop()`
 * is called on teardown/completion.
 */
export function createCompileWatchdog(
  isDisposed: () => boolean,
  getLastProgressMs: () => number,
  giveUpMs: number,
  pollMs = 1000
): { promise: Promise<never>; stop: () => void } {
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  const promise = new Promise<never>((_, reject) => {
    timer = setInterval(() => {
      if (stopped) return;
      if (isDisposed()) {
        stop();
        reject(new Error("session disposed"));
        return;
      }
      if (performance.now() - getLastProgressMs() > giveUpMs) {
        stop();
        reject(new Error(`stuck for ${giveUpMs} ms`));
      }
    }, pollMs);
  });
  return { promise, stop };
}
/** Safari's wait between the spare AI field's build steps (a few frames for the menus between two AI cars) */
const AI_PREP_GAP_MS = 150;

/** What the drive shows the UI: one snapshot, replaced whenever any part changes (see DriveSession.subscribe) */
/** The car a spectator (or a room's host running the race from outside it) follows, for its HUD */
export interface WatchUi {
  /** The car followed now (null: none on the road yet) */
  focusId: string | null;
  /** The camera picks the car itself: the closest fight, else the leader */
  auto: boolean;
  focus: {
    peerId: string;
    code: string;
    name: string;
    color: string;
    speedKmh: number;
    gear: number | null;
    rpm: number | null;
    throttle: number;
    brake: number;
    inPit: boolean;
  } | null;
}

export interface DriveSnapshot {
  telemetry: CarTelemetry;
  replay: ReplayUi;
  /** Watching a room's race or its lobby without a car of its own; null when driving */
  watch: WatchUi | null;
  /** The car's steering lock (road-wheel degrees, after the garage's ratio), for the assist menus' countersteer slider */
  steerLockDeg: number | undefined;
  /** The current car's own driver's-eye FOV, for the FOV slider's default */
  carCockpitFovDeg: number;
  /** The current car has doors, a bonnet or a boot that open (extra-switches.ts), and whether any is open now */
  carPanels: { readonly available: boolean; readonly open: boolean };
  /** The virtual mirror strip is on screen */
  virtualMirror: boolean;
  /** Air / track temperature and wetness for the HUD badge and the conditions panel (sampled twice a second) */
  weather: WeatherHudState | null;
  /** Track, car and shaders are loaded (or given up on): the loading screen offers to continue */
  assetsReady: boolean;
  /**
   * The car is in and its garage compiled: the menus may show (in the garage) while the circuit still loads. Driving
   * waits for `assetsReady`, whose circuit warm-up runs only behind the loading screen
   */
  menuReady: boolean;
  /** The circuit's shader warm-up is under way behind the loading screen, which must stay up until it is done */
  circuitWarming: boolean;
  /**
   * WebGL: night or rain picked mid-session put lights on that every material is compiled again for, behind a cover
   * (the scene isn't drawn and the pause holds until they are in)
   */
  preparingLights: boolean;
  /** WebGL: a car switched to is being compiled with the drive under way (a cover, the pause held) */
  preparingCar: boolean;
  /**
   * WebGL: a graphics preset picked mid-session (High, Medium, Low) is being compiled, as the new lights are (a cover,
   * the pause held, nothing drawn until its programs are in)
   */
  preparingGraphics: boolean;
  p2pStatus: P2PConnectionStatus;
  /** The headset session; the render loop itself follows renderer.xr.isPresenting, which this tracks */
  vr: VrState;
  /** The car sounds are muted */
  muted: boolean;
  /** The pause menu is open, and why the game paused itself (cleared on resume) */
  paused: boolean;
  pauseNotice: string | null;
  /** The seat panel is open (hold the camera button): the car waits while the player moves the onboard view */
  seatPanel: boolean;
  /** The manual-override boost is latched on */
  boostLatch: boolean;
  /** The car's setup as the garage shows it */
  tireCompound: TireCompound;
  tyreSetup: TyreSetup;
  /** The car's own tyre setup, before the player's saved one */
  defaultTyreSetup: TyreSetup;
  chassisSetup: ChassisSetup;
  /** The time trial being driven (the weekly challenge's fixed conditions), or none */
  timeTrial: TimeTrialRules | null;
  /** The race on track runs the car's own setup: the garage's setup is kept for after it (race-fixed-setup.ts) */
  raceFixedSetup: boolean;
  /**
   * What the automatic quality has lowered on top of the player's graphics ("resolution 70%, car reflections off"),
   * or null with nothing lowered
   */
  autoQualityLowered: string | null;
  /**
   * The HUD's quiet note about it, a new `id` each time: "lowered" after a step down (at most one a minute), "floor"
   * once when every step is taken and the frames are still slow
   */
  qualityNotice: { id: number; kind: "lowered" | "floor" } | null;
  /**
   * The browser is why the game runs slowly (browser-advice.ts), said once per device by the menus: "software" (a CPU
   * rasteriser: graphics acceleration off), "integrated" (Windows on its integrated GPU under 40 fps; `laptop` when the
   * battery shows it is one), "held30" (the browser or the system holds the page near 30 fps, likely a battery saver;
   * `touch` on a phone or tablet)
   */
  browserAdvice: BrowserAdvice | null;
  /**
   * The browser took the WebGL context away (a GPU reset, a driver crash, or a phone reclaiming a background tab): the
   * drive is frozen and draws nothing until the component remounts it. `hidden`: it went while the page was hidden
   */
  gpuLost: GpuLoss | null;
  /** The music track playing, as last announced (the toast shows each new one, the pause menu names it) */
  nowPlaying: NowPlaying | null;
  /** Transient camera override (e.g. "free" fly camera) that does not overwrite the player's saved default camera */
  cameraOverride: CameraMode | null;
  /** True once at least 1 s of driving has been recorded in the replay buffer */
  replayAvailable: boolean;
  /** The last online race's replay, kept after it until the next online race starts (null: none kept) */
  keptReplay: KeptReplayInfo | null;
  /** An AI race's qualifying is under way (the pause menu offers to end it: `finishQualifyingNow`) */
  qualifying: boolean;
  /** The mouse pedals are on and wait for the pointer to come back to the middle of the window (mouse-pedals.ts) */
  mousePedalsWaiting: boolean;
}

/** A lost WebGL context: whether the page was hidden at the time, and where the player was */
export interface GpuLoss {
  hidden: boolean;
  phase: AppPhase;
  /** The WebGPU device went (Ultra): the page starts again on WebGL High instead of offering the WebGL notice */
  webgpu?: boolean;
}

/** The snapshot before the drive exists: a throwaway LC26's numbers, as the menus need something to show */
export function idleDriveSnapshot(track: BuiltTrackData): DriveSnapshot {
  const car = new F1Physics2026(track);
  return {
    telemetry: { ...car.telemetry },
    watch: null,
    replay: { active: false, timeS: 0, startS: 0, endS: 0, playing: true, speed: 1, canFlashback: false, focusedCarId: "player", cars: [], lapMarkers: [], highlights: [] },
    steerLockDeg: undefined,
    carCockpitFovDeg: FALLBACK_COCKPIT_FOV_DEG,
    carPanels: { available: false, open: false },
    virtualMirror: false,
    weather: null,
    assetsReady: false,
    menuReady: false,
    circuitWarming: false,
    preparingLights: false,
    preparingCar: false,
    preparingGraphics: false,
    p2pStatus: {
      mode: "local",
      roomCode: "",
      state: "idle",
      connectedWebRtcPeers: 0,
      get statusText() {
        return tx("game.connection.ready");
      },
    },
    vr: "off",
    muted: false,
    paused: false,
    pauseNotice: null,
    seatPanel: false,
    boostLatch: false,
    tireCompound: "soft",
    tyreSetup: car.getTyreSetup(),
    defaultTyreSetup: car.getTyreSetup(),
    chassisSetup: DEFAULT_CHASSIS_SETUP,
    timeTrial: null,
    raceFixedSetup: false,
    autoQualityLowered: null,
    qualityNotice: null,
    browserAdvice: null,
    gpuLost: null,
    nowPlaying: null,
    cameraOverride: null,
    replayAvailable: false,
    keptReplay: null,
    qualifying: false,
    mousePedalsWaiting: false,
  };
}

/** The browser gave no WebGL context: switched off, unsupported, or refused for the page after a GPU reset */
export class WebGLUnavailableError extends Error {
  constructor(reason: unknown) {
    super(`WebGL is not available: ${reason instanceof Error ? reason.message : String(reason)}`);
    this.name = "WebGLUnavailableError";
  }
}

/** A React state setter */
type SetState<T> = (value: T | ((prev: T) => T)) => void;

/** The driving keys held down, and the one-shot presses waiting for the next frame */
export interface DriveKeys {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  boostHold: boolean;
  /** The Overtake key pressed since the last frame */
  overtake: boolean;
  shiftUp: boolean;
  shiftDown: boolean;
  toggleX: boolean;
  half: boolean;
  /** The Half brake key */
  halfBrake: boolean;
  clutch: boolean;
  /** The handbrake key: pulled while it is held */
  handbrake: boolean;
  neutral: boolean;
  /** The Gear up key is down (it is one-shot, but a manual start holds it as the clutch) */
  gearUpHeld: boolean;
  /** The flash key: the high beam while it is held */
  headlightFlash: boolean;
}

/** How a recorded car is drawn in the replay (the frames only hold its pose), as it was last seen live */
interface ReplayCarLook {
  code: string;
  color: string;
  vehicle?: VehicleModelId;
  liveryId?: InterpolatedPeerState["liveryId"];
  customLivery?: InterpolatedPeerState["customLivery"];
  name?: string;
  isAiPeer: boolean;
}

/** A remote player's engine limiter (rpm), for the gear and rpm their packets leave out (`nominalGearRpm`) */
const REMOTE_FALLBACK_LIMITER_RPM = 12000;
const limiterRpmOf = (vehicle: VehicleModelId | undefined): number =>
  (vehicle ? (vehicleModelSpec(vehicle) as ReturnType<typeof vehicleModelSpec> | undefined)?.limiterRpm : undefined) ??
  REMOTE_FALLBACK_LIMITER_RPM;

/** The kept online race's replay, for the lobby and the pause menu */
export interface KeptReplayInfo {
  /** Minutes kept (rounded up) */
  minutes: number;
  /** The race ran longer than the window: the replay is its last `minutes` */
  windowFull: boolean;
  /** The car on track is another than the one raced: the replay opens back in that one */
  otherCar: boolean;
}

/** A car the replay camera can focus on */
export interface ReplayCarOption {
  id: string;
  label: string;
  color: string;
  isPlayer: boolean;
}

/** The instant replay: the recording, and where it is shown from while open */
export interface ReplayState {
  buffer: ReplayBuffer;
  active: boolean;
  playing: boolean;
  timeS: number;
  prevTimeS: number;
  speed: number;
  focusedCarId: string;
  wheelRotRad: number;
  cars: ReplayCarOption[];
  lapMarkers: ReplayLapMarker[];
  /** The recording's highlights, found when the replay opens */
  highlights: ReplayHighlight[];
}

/** The replay bar's view of the replay */
export interface ReplayUi {
  active: boolean;
  timeS: number;
  startS: number;
  endS: number;
  playing: boolean;
  speed: number;
  /** True only in solo Practice and active regular AI races (never online rooms, Weekly Challenge, or Qualifying) */
  canFlashback: boolean;
  /** Which car the replay camera is currently following ("player" or an AI/peer ID) */
  focusedCarId: string;
  /** Cars recorded in this replay, ordered with player first */
  cars: readonly ReplayCarOption[];
  /** Lap transition timestamps for timeline markers */
  lapMarkers: readonly ReplayLapMarker[];
  /** Watching the kept replay of the last online race (not the run on track) */
  kept?: boolean;
  /** The run outlasted the window: the replay is its last this many minutes (absent: the whole run) */
  windowMinutes?: number;
  /** The followed car at the replay's time, for the replay HUD (null: not in this frame) */
  view?: ReplayCarView | null;
  /** The recording's highlights (contacts, passes, trips off, slides, the fastest lap), for the timeline */
  highlights?: readonly ReplayHighlight[];
  /** The highlights reel playing: which of them is on */
  reel?: { index: number; count: number } | null;
}

/**
 * What the session needs from the component: the circuit, the car to start with, and the few callbacks it reports
 * back through (settings changes the keys ask for, the race kind, a new run). Everything else goes in through methods
 * and comes back out through the snapshot.
 */
export interface DriveSessionHost {
  /** The car to start with (setCar swaps it later) */
  car: CarId;
  /**
   * A WebGPURenderer made and initialised before the session (`?renderer=webgpu`, webgpu-renderer.ts). The session
   * then runs the bare scene on it; without one it makes its WebGLRenderer itself, synchronously, as always
   */
  prepared?: PreparedRenderer | null;
  cycleCamera: () => void;
  getTrackEnv: () => TrackEnvironment;
  handleToggleRacingLine: () => void;
  setSettings: SetState<PlayerSettings>;
  /** The session's kind changed (setRace), for the menus */
  setRaceKind: (kind: SessionRace["kind"]) => void;
  /** The run started over (resetRun), for what the component keeps per run */
  onRunReset: (reason: RunResetReason) => void;
  track: BuiltTrackData;
  trackId: string;
  /**
   * The player's saved settings at the start. The renderer, the sky and the warm-up are built for their graphics
   * preset: started on the defaults (High on a desktop) the physical sky's GPU precompute ran even on Low (issue #123)
   */
  settings: PlayerSettings;
  /** Optional ref to the DOM-pooled overhead nameplate overlay, updated directly in the render loop */
  nameplatesRef?: { readonly current: OverheadNameplatesSink | null };
  /** Defer fetching the circuit GLB until the car GLB settles so the showroom opens without bandwidth contention */
  deferTrackModel?: boolean;
  /** Heading for the menus/showroom rather than straight onto the track (fast/cached circuits won't hijack offerMenu) */
  preferMenu?: boolean;
}

/**
 * The drive: the renderer, the scene and the player's car, input, cameras, replay, race control, the weather's look,
 * audio cues and the HUD sync, run by one frame loop. The component creates one per mounted circuit.
 */
export class DriveSession {
  private readonly teardown: () => void;
  private snapshot: DriveSnapshot;
  private readonly listeners = new Set<() => void>();
  /** Calls `listener` whenever the snapshot changes (useSyncExternalStore's subscribe); returns the unsubscribe */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** What the drive shows the UI now: the same object until something in it changes */
  readonly getSnapshot = (): DriveSnapshot => this.snapshot;
  /** High-frequency driving telemetry channel so the HUD updates without re-rendering the root simulator component */
  private telemetrySnapshot: CarTelemetry;
  /** The rare structural fields the kept snapshot is published on (telemetry-struct.ts), as they were last commit */
  private readonly telemetryStruct = new TelemetryStructWatch();
  private readonly telemetryListeners = new Set<() => void>();
  readonly subscribeTelemetry = (listener: () => void): (() => void) => {
    this.telemetryListeners.add(listener);
    return () => this.telemetryListeners.delete(listener);
  };
  readonly getTelemetry = (): CarTelemetry => this.telemetrySnapshot;
  /** The race on track with the player: practice, the AI field or an online race (setRace is its only writer) */
  private currentRace: SessionRace = { kind: "practice" };
  /**
   * The run starts over: a new session, a restart or reset, a corner jump, a car change, AI opponents on or off. It
   * never moves the car: the caller places it afterwards, so leaving the replay (which puts the drawn car back where
   * the replay found it) comes first and can't undo the move.
   */
  readonly resetRun: (reason: RunResetReason) => void;
  /** Puts a race on track with the player (or none): the AI field and a multiplayer race never run together */
  readonly setRace: (next: SessionRace) => void;
  /**
   * A room's host who stepped out of its race after its own flag while others still race: the race keeps its result
   * book, race control and the result going from the frame loop until the result is final (MultiplayerRace.keepBook).
   * null lets it go
   */
  readonly keepRaceBook: (race: MultiplayerRace | null) => void;
  /** The race whose book is kept (keepRaceBook), until its result is final */
  readonly keptRaceBook: () => MultiplayerRace | null;
  /** The autopilot takes or hands back the player's car; never in a multiplayer race */
  readonly toggleAutopilot: () => void;
  /** The player's car: the LC26 (F1Physics2026) or the f12026-car (F12026CarSim); a car swap replaces it */
  get car(): SimulatorCar {
    return this.carNow();
  }
  private readonly carNow: () => SimulatorCar;
  /** Lap recording for the summary card, the personal-best ghost and the leaderboards */
  readonly lapRecorder: LapRecorder;
  /** The ghost raced in practice (the personal best or a chosen lap), or none */
  readonly setGhost: (ghost: GhostPlayer | null) => void;
  /** Calls `listener` with every lap completed in practice; returns the unsubscribe */
  readonly onLapCompleted: (listener: (summary: LapSummaryData, recording: LapRecording) => void) => () => void;
  /** Where the player is: loading, the title menu, the setup screens or driving (the menus film the car orbiting) */
  readonly setPhase: (phase: AppPhase) => void;
  /** Whether the loading screen is heading to the menus/showroom (true) or waiting to go straight out on track (false) */
  readonly setPreferMenu: (prefer: boolean) => void;
  /** The setup screen's step (the car-select step orbits closer) */
  readonly setWizardStep: (step: string) => void;
  /** The showroom's camera on the title screen (null: the menus' orbit) */
  readonly setShowroom: (state: ShowroomState | null) => void;
  /** The player turned (rad), tilted (rad) or zoomed (log scale) the showroom's camera */
  readonly nudgeShowroom: (yaw: number, pitch: number, zoom: number) => void;
  /** Opens or shuts the car's doors, bonnet and boot for the showroom (a car standing still on the title screen) */
  readonly setCarPanels: (open: boolean) => void;
  /** Pad rumble on or off */
  readonly setRumble: (on: boolean) => void;
  /** Stops the pad rumble and the wheel's force at once (the pause menu, the menus) */
  readonly silenceFeedback: () => void;
  /** Esc / pad Menu: opens or closes the pause menu, releasing every held key */
  readonly togglePause: () => void;
  /** Closes the pause menu and its notice (a new session) */
  readonly endPause: () => void;
  /** Opens the seat panel over the driver's view (a cockpit or dash view), the car waiting meanwhile */
  readonly openSeatPanel: () => void;
  readonly closeSeatPanel: () => void;
  readonly setBoostLatch: (on: boolean) => void;
  /** A one-shot driving action, as from a key, a pad button or a touch pad */
  readonly runAction: (action: DriveAction) => void;
  /** Creates and starts the car audio on a user gesture (the browser keeps audio locked until one) */
  readonly unlockAudio: () => void;
  readonly toggleMute: () => void;
  /** The next track of the music playing (the music key, the pause menu's Skip track) */
  readonly nextTrack: () => void;
  /** Builds the next race's AI field while the browser is idle in the menus (never while driving or loading) */
  readonly prepareAiField: () => void;
  /**
   * The AI field for a race: in the simulation worker when it can run one, else on the page (the one built ahead when
   * it was built for this car, or a new one)
   */
  readonly takeAiField: () => AiRace;
  /**
   * Qualifying for an AI race (qualifying.ts): the player drives alone, on a flying lap, for `minutes`; then the field
   * lines up from it and the race starts. Anything else that sets the session (another race, practice, a car change)
   * ends it
   */
  readonly startQualifying: (field: AiRace, minutes: number) => void;
  /**
   * The player ends qualifying now (the pause menu), as the clock running out would end it: their best clean lap so
   * far stands, the AI cars' times are made as at the flag, and the race lines up. The AI times come from a reference
   * lap that may still be being driven: it is driven to its end first, a slice at a time so the page stays responsive.
   * Resolves true once the race has lined up, false when there was no qualifying to end (or another session took over)
   */
  readonly finishQualifyingNow: () => Promise<boolean>;
  /**
   * The player's preferences: kept for the frame loop, and the ones that act on the car or the scene applied.
   * `holdQuality`: a renderer swap to or from Ultra is pending or starting, so this outgoing session keeps its
   * current graphics preset rather than recompiling shaders for a preset it is about to leave.
   */
  readonly applySettings: (settings: PlayerSettings, opts?: { holdQuality?: boolean }) => void;
  /** Puts the tyre compound on the car and its model */
  readonly setTireCompound: (compound: TireCompound) => void;
  /**
   * The race results are on screen (the HUD says so): behind them the drive's sound fades out and the camera orbits the
   * player's car in place of the driver's view, both handed back when they close (show/results-backdrop.ts)
   */
  readonly setResultsShown: (on: boolean) => void;
  /** The player's own tyre pick: kept through restarts until other conditions are picked (`fitRecommendedTyre`) */
  readonly pickTireCompound: (compound: TireCompound) => void;
  /**
   * The tyre the road calls for, on the car now (player-tyre-call.ts), unless the player picked one themselves;
   * `newConditions`: other conditions were just picked, which a pick of the player's own gives way to
   */
  readonly fitRecommendedTyre: (newConditions: boolean) => void;
  /** A career round's own race setup, skill and drivers (null: the player's own again) */
  readonly setRaceOverride: (override: RaceOverride | null) => void;
  /** The race setup the next start uses: the override's, else the player's */
  readonly raceSetup: () => RaceSetup;
  /** Whether the race may be restarted now (asks the override, which may spend something on it) */
  readonly allowRestart: () => boolean;
  /** What the crew does at the next stop, and the call to box (pit/pit-stop.ts) */
  readonly setPitStrategy: (patch: Partial<PitStrategyState>) => void;
  /** The Pit limiter key (outside the speed-limit zone, where it is on by itself) */
  readonly togglePitLimiter: () => void;
  /** The garage's tyre and chassis setup, and the live tuner, on the car */
  readonly setTyreSetup: (setup: TyreSetup) => void;
  readonly setChassisSetup: (setup: ChassisSetup) => void;
  readonly setLiveTuner: (patch: LiveTunerPatch) => void;
  /** Applies a Multi-Position Switch (MPS) live-tuner preset slot (0..3) and flashes wheel/HUD confirmation */
  readonly applyLiveTunerPreset: (index: number) => void;
  /**
   * The time trial's fixed conditions (tyre, lowest fuel, a road at full grip) on the car and the road from now and at
   * every flying restart, or none (null: the player's own back). A new race or session, or another car, ends it.
   */
  readonly setTimeTrial: (rules: TimeTrialRules | null) => void;
  /** Outside a race: the run starts over on a flying lap, under the time trial's conditions when one is driven */
  readonly restartFlyingLap: () => void;
  /**
   * A career drive's flying laps (its test day's) start at the car's own pace. Every flying lap now starts so
   * (`hotLapStartPoint`, simulator-car.ts), so this changes nothing; kept for its callers
   */
  readonly setFairFlyingStart: (on: boolean) => void;
  /**
   * The AI race's track-limits verdicts on the player so far, by the race's lap (its status's `lap`): each strike, and
   * each excursion judged (a strike or not), and each lap the autopilot drove some of. The career's clean laps,
   * incidents and the player's pace read them (career/round-tally.ts)
   */
  readonly raceLapMarks: () => { strikes: readonly number[]; offs: readonly number[]; autopilot: readonly number[] };
  /** The replay bar's play / pause (from the start again once at the end), seek, speed, frame step, and car focus */
  readonly replayTogglePlay: () => void;
  readonly replaySeek: (timeS: number) => void;
  readonly replaySpeed: (speed: number) => void;
  readonly replayStepFrame: (dir: 1 | -1) => void;
  readonly replayFocusCar: (carId: string) => void;
  readonly replayCycleCar: (dir: 1 | -1) => void;
  /** Watching: follows this car (null: the camera picks, `WatchUi.auto`), or the next one in the running order */
  readonly watchFocus: (peerId: string | null) => void;
  readonly watchCycle: (dir: 1 | -1) => void;
  /** The highlights reel: plays the replay's highlights back to back from the first; skips to the next; stops it */
  readonly replayPlayHighlights: () => void;
  readonly replaySkipHighlight: () => void;
  readonly replayStopHighlights: () => void;
  /** Opens the replay (optionally from the start of the race, playing immediately) */
  readonly openReplay: (opts?: { fromStart?: boolean; play?: boolean }) => boolean;
  /** Opens the last online race's kept replay (from its start, playing, unless told otherwise) */
  readonly openKeptReplay: (opts?: { fromStart?: boolean; play?: boolean }) => boolean;
  /** Swaps the player's car in the running scene (the run starts over with it) */
  readonly setCar: (car: CarId) => void;
  /** Applies the player's graphics to the running renderer, with what the automatic quality has lowered on top */
  readonly applyGraphics: () => void;
  /** The HUD's off-track edge glow, drawn in the last render pass in the HUD's loss colour (the palette's) */
  readonly setOffTrackGlow: (on: boolean) => void;
  /** `?perf=1`: the whole-session performance report as text, to copy or save; null without `?perf=1` */
  readonly perfReport: (() => string) | null;
  /**
   * The next drawn frame as a PNG, at most `maxWidth` pixels wide, for a bug report (the scene only: the HUD and the
   * menus are page elements on top of it). Null with no frame drawn within 1.5 s (a lost GPU context, a headset).
   */
  readonly captureFrame: (maxWidth?: number) => Promise<Blob | null>;
  /** Online race reports (cloudflare/api/reports.ts): the moments this car touched another in the race under way */
  readonly reportMoments: () => ReportMoment[];
  /** A clip of the replay around `markReplayS` (the replay's clock; the last minute when null), for a report */
  readonly reportClip: (markReplayS: number | null) => ReportClip | null;
  /**
   * The session draws on three's WebGPU renderer (Ultra, or `?renderer=webgpu`). VR stays on WebGL: such a session
   * offers no VR (the page says why), rather than rebuilding itself on WebGL first, which would outlast the click the
   * headset's request needs.
   */
  readonly onWebGPU: boolean;
  /** Asks the headset for a VR session (one request at a time; none on WebGPU) */
  readonly enterVr: () => void;
  /** Ends the headset session (the page's pause menu takes over) */
  readonly exitVr: () => void;
  /** Puts the head back on the driver's eye point, facing the nose */
  readonly recenterVr: () => void;
  /** Opens the instant replay a moment back, paused, or closes it */
  readonly toggleReplay: () => void;
  /** Leaves the replay: the drawn car goes back to the live pose */
  readonly exitReplay: () => void;
  /** Resumes driving from the scrubbed replay timestamp (Practice & regular AI races only; invalidates current lap) */
  readonly flashbackReplay: () => boolean;
  /**
   * Records a stretch of the open replay for a clip (replay-clip/): with `sink.sound`, first plays it at its own pace
   * taking the mix's sound; then plays it frame by frame, off the clock and muted, handing each drawn frame to `sink`.
   * The replay's transport, the camera and the car followed wait meanwhile; afterwards the replay is back where it
   * was, paused. Returns the way to stop it, or null when it can't start (no replay open, a headset, one already
   * running, sound asked for with no sound running)
   */
  readonly recordClip: (sink: ClipSink) => (() => void) | null;
  /** The drawing buffer's height (px): a clip is encoded no taller */
  readonly drawHeight: () => number;
  /** The sample rate a clip's sound would be taken at, or null when it can't be (no sound running, no AudioWorklet) */
  readonly clipSoundRate: () => number | null;
  /** Sets or clears a transient camera override (e.g. Free camera) without persisting to settings */
  readonly setCameraOverride: (mode: CameraMode | null) => void;
  /** Toggles Free camera on/off without altering the player's saved driving view */
  readonly toggleFreeCamera: () => void;
  /** Trackside TV in and out (its own key, out of the camera key's cycle), back to the driving view */
  readonly toggleTvCamera: () => void;
  /** Repositions Free camera near the currently focused car */
  readonly resetFreeCamera: () => void;
  /** polish:B the podium shot after a race, and the overlay's view of it */
  readonly podium: PodiumDirector;
  /** The career's pre-race show (armed by the career with its round), and the overlay's view of it */
  readonly preRaceShow: PreRaceShowDirector;

  constructor(container: HTMLDivElement, host: DriveSessionHost) {
    const {
      car: initialCar,
      cycleCamera,
      getTrackEnv,
      handleToggleRacingLine,
      setSettings,
      setRaceKind,
      onRunReset,
      track,
      trackId,
      settings: initialSettings,
    } = host;

    let disposed = false;
    const pendingIdle = new Set<() => void>();
    const scheduleSessionIdle = (
      fn: (deadline?: IdleDeadline) => void,
      fallbackDelayMs = 16,
      timeoutMs: number | null = 500
    ): (() => void) => {
      if (disposed) return () => {};
      let cancel = () => {};
      const wrapped = (deadline?: IdleDeadline) => {
        pendingIdle.delete(cancel);
        if (disposed) return;
        fn(deadline);
      };
      cancel = scheduleIdle(wrapped, fallbackDelayMs, timeoutMs);
      pendingIdle.add(cancel);
      return () => {
        pendingIdle.delete(cancel);
        cancel();
      };
    };
    // High-frequency telemetry goes to HUD subscribers only; the top-level snapshot updates only on structural changes
    const setTelemetry = (telemetry: CarTelemetry) => this.publishTelemetry(telemetry);
    // The HUD commit's copies of the per-wheel arrays, in two sets filled in turn (hud-telemetry.ts)
    const hudTelemetryCommit = createHudTelemetryCommit();
    const setReplayUi = (next: ReplayUi | ((prev: ReplayUi) => ReplayUi)) =>
      this.publish({ replay: typeof next === "function" ? next(this.snapshot.replay) : next });
    const setSteerLockDeg = (steerLockDeg: number) => this.publish({ steerLockDeg });
    const setCarCockpitFov = (carCockpitFovDeg: number) => this.publish({ carCockpitFovDeg });
    const setVirtualMirrorOn = (virtualMirror: boolean) => this.publish({ virtualMirror });
    const setWeatherHud = (weather: WeatherHudState) => this.publish({ weather });
    const setAssetsReady = (assetsReady: boolean) => this.publish({ assetsReady });
    const setMenuReady = (menuReady: boolean) => this.publish({ menuReady });
    const setCircuitWarming = (circuitWarming: boolean) => this.publish({ circuitWarming });
    /** Looks at the assets again (set once the loading code below exists): the circuit's warm-up waits for the loading screen */
    let recheckAssets = () => {};
    /** Starts the deferred circuit GLB download if it has not begun yet */
    let triggerTrackLoad = () => {};
    const setP2pStatus = (p2pStatus: P2PConnectionStatus) => this.publish({ p2pStatus });
    const setVrState = (vr: VrState) => this.publish({ vr });
    const setPauseNotice = (pauseNotice: string) => this.publish({ pauseNotice });
    /** The app phase, the setup screen's step and the rumble switch, as the component last set them */
    let appPhaseNow: AppPhase = "loading";
    let preferMenuNow = host.preferMenu ?? false;
    let wizardStep = "device";
    let rumbleEnabled = false;
    this.setPhase = (phase) => {
      appPhaseNow = phase;
      // Back behind the loading screen (a drive asked for before the circuit was ready): its warm-up may run now;
      // arriving on the title screen or the first-run setup (the garage behind both) may start the non-blocking
      // background circuit warm-up
      if (phase === "loading" || phase === "title" || phase === "wizard") recheckAssets();
    };
    this.setPreferMenu = (prefer) => {
      if (preferMenuNow === prefer) return;
      preferMenuNow = prefer;
      if (!prefer) {
        triggerTrackLoad();
        recheckAssets();
      }
    };
    this.setWizardStep = (step) => {
      wizardStep = step;
    };
    // The showroom films the car on the title screen while it is open (showroom-camera.ts)
    const showroom = new ShowroomDirector();
    this.setShowroom = (state) => showroom.setState(state);
    this.nudgeShowroom = (yaw, pitch, zoom) => showroom.nudge(yaw, pitch, zoom);
    this.setRumble = (on) => {
      rumbleEnabled = on;
    };
    /** The car being driven and the vehicle model it drives on (setCar changes both) */
    let carIdNow: CarId = initialCar;
    let vehicleNow: VehicleModelId = carPhysics(initialCar);
    let ghostPlayer: GhostPlayer | null = null;
    this.setGhost = (ghost) => {
      ghostPlayer = ghost;
    };
    const lapListeners = new Set<(summary: LapSummaryData, recording: LapRecording) => void>();
    this.onLapCompleted = (listener) => {
      lapListeners.add(listener);
      return () => lapListeners.delete(listener);
    };
    /** The player car's dry autopilot pace, which the weather scales each frame */
    let autopilotPace: { car: unknown; pace: number } = { car: null, pace: 1 };
    /**
     * A point-to-point course (a hill climb): how long the car has stood still past the finish, and a hold after
     * putting it back on the start line (the worker's car reports its new place a frame or two later)
     */
    const runEnd = { stoppedS: 0, holdS: 0 };
    // polish:B the cool-down lap after the player's flag: the autopilot has the car, the player's inputs are ignored
    const coolDown = new CoolDown();
    /** The boost latch, for the frame loop and the HUD at once */
    const setLatch = (boostLatch: boolean) => this.publish({ boostLatch });
    /** The latched boost has seen full throttle since it was latched: a lift from it lets the latch go */
    let latchSawFull = false;
    this.setBoostLatch = setLatch;

    /** The driving keys held down, and the one-shot presses waiting for the next frame */
    const heldKeys: DriveKeys = {
      up: false,
      down: false,
      left: false,
      right: false,
      boostHold: false,
      overtake: false,
      shiftUp: false,
      shiftDown: false,
      toggleX: false,
      half: false,
      halfBrake: false,
      clutch: false,
      handbrake: false,
      neutral: false,
      gearUpHeld: false,
      headlightFlash: false,
    };
    /** Ramped keyboard pedals 0..1 (the steering keys are shaped by the car's steering assist) */
    const kbInput = { throttle: 0, brake: 0, clutch: 0, padClutch: 0 };
    /** A manual start: the clutch watched through the lights, and Gear up held as the clutch when none is bound */
    const jumpWatch = new JumpStartWatch();
    /** Long frames, for the start's, the pit lane's and the limits' watches (frame-gap.ts) */
    const frameGapGuard = new FrameGapGuard();
    /** Why the car cannot move (immobile-car.ts), and the driver's own pedals of the frame it is judged on */
    const immobile = new ImmobileCarDetector();
    let immobileNow: ImmobileState | null = null;
    const driverPedals = { throttle: 0, brake: 0, clutch: 0, handbrake: 0 };
    /**
     * The tow to the pits (car-recovery.ts): its keys down, what the prompt's own buttons asked (RecoveryPrompt.tsx),
     * the tow under way (`pit`: the car stands in its box meanwhile; with no pit lane it waits where it is and goes to
     * the back of the grid at the end), and the move the car makes before its next step
     */
    const tow = new TowToPit();
    /** Retiring from the race, asked twice (car-recovery.ts): the tow's control with the brake held */
    const retireAsk = new RetireConfirm();
    const towKeysDown = new Set<string>();
    let recoveryAsked: RecoveryAction | null = null;
    let towOfferedLast = false;
    let padRestartHeldSinceMs: number | null = null;
    /** That hold of the Restart button asked to retire (the brake was down): letting go of it is not a tap */
    let padRestartRetireHold = false;
    let towUnder: { cause: ImmobileState["cause"]; reason: ImmobileState["reason"]; pit: boolean } | null = null;
    let towMove: "pit" | "grid" | null = null;
    let recoveryNow: CarTelemetry["recovery"] = undefined;
    const onRecoveryAsk = (e: Event) => {
      const asked = (e as CustomEvent<unknown>).detail;
      if (asked === "tow" || asked === "retire") recoveryAsked = asked;
    };
    window.addEventListener(RECOVERY_EVENT, onRecoveryAsk);
    /**
     * The towed car to its pit box, or (`toGrid`, a circuit with no pit lane) to the back of the start grid: stopped,
     * on the tyres it has. An online race's distance goes back to there, as when race control sends a car to the pits;
     * the others pass through it for a moment (the spawn ghost)
     */
    const moveTowedCar = (toGrid: boolean, mpRace: MultiplayerRace | null, raceTimeS: number, nowMs: number) => {
      const L = track.totalLengthM;
      const box = pitStop.box;
      const lane = pitStop.lane;
      const fromS = physics.sMeters;
      let toS: number;
      if (!toGrid && box && lane && physics.restorePose) {
        toS = lane.trackSAt(box.laneM);
        physics.restorePose({ x: box.x, z: box.z, yawRad: box.yawRad, speedMs: 0, s: toS, pitLane: true });
      } else {
        const slot = track.spawnGrid[track.spawnGrid.length - 1];
        if (slot && physics.restorePose) {
          toS = slot.s;
          physics.restorePose({ x: slot.position[0], z: slot.position[2], yawRad: slot.yawRad, speedMs: 0, s: slot.s });
        } else {
          toS = (((L - 12) % L) + L) % L;
          physics.teleportToDistance(toS, 0, 0, true);
        }
      }
      if (mpRace) {
        const back = (((fromS - toS) % L) + L) % L;
        mpRace.lapClock.rewindTo(toS, raceTimeS, mpRace.lapClock.distM - back);
        mpRace.lapClock.invalidateCurrentLap();
      }
      wheelFfb.stop();
      lapRecorder.invalidateCurrentLap();
      localContactSafety.armSpawnProtection(nowMs);
    };
    /** The page was hidden or lost the focus since the last frame: a gap in the frames then earns no grace */
    let pageAwaySinceFrame = false;
    /** The assisted launch's limiter holds the car to a rolling start's formation pace this frame (`rollingAutoLimiterMs`) */
    let rollingAutoLimiterOn = false;
    const rollingSpeedWatch = new RollingStartSpeedWatch();
    let wasRollingFormation = false;
    /** The reaction to the lights going out, for the HUD */
    const reactionWatch = new ReactionWatch();
    const startClutch = { active: false };
    let gridHeldLastFrame = false;
    /** The pip as the player is put on a multiplayer race's grid, once per race (start-reminder.ts) */
    const gridCall = new GridCallWatch();
    /** Last device that actually sent driving/clutch input; lets an idle plugged-in pad coexist with keyboard clutch. */
    let lastDrivingInput: LapInput | null = null;
    let prevSettingsDevice = initialSettings.device;
    /** Keeps the screen awake via `navigator.wakeLock` while actively driving (for tilt steering & Android TWA). */
    const wakeLock = new ScreenWakeLock();
    /** How far the player held the clutch in on the last step (0..1), for the start cue */
    let startClutchIn = 0;
    /** Slip help on the keyboard's pedals while the car's ABS / traction control is off */
    const kbPedalAssist = new KeyboardPedalAssist();
    /** The mouse's steering, -1..1, while mouse steering is on */
    let mouseSteerValue = 0;
    /** The mouse's throttle and brake while mouse steering and its pedals are on, and where the pointer last was */
    const mousePedals = new MousePedals();
    let mouseClientY = Number.NaN;
    /** The mouse's buttons as the pedals or the shifts, with mouse steering (mouse-buttons.ts) */
    const mouseButtons = new MouseButtons();
    /** Typed "/boost" so far */
    let slashCommandBuffer = "";
    /** Transient camera override (e.g. Free camera); never persisted to saved settings */
    let cameraOverride: CameraMode | null = null;
    const freeCamKeys = new Set<string>();
    let freeCamDrag: { id: number; x: number; y: number } | null = null;
    const freeCamInput: FreeCameraInput = { forward: 0, right: 0, up: 0, fast: false, slow: false, lookYawRate: 0, lookPitchRate: 0 };
    const freeCamGroundHit = createGroundHit();
    /** Where the right stick has the driver look, and the helmet cam's settings, handed to the camera each frame */
    const freeLookTarget: LookAngles = { yawRad: 0, pitchRad: 0 };
    const freeLookTuning: FreeLookTuning = { range: 1, invertY: false };
    const helmetCamFrame: CameraRigHelmetCam = { strength: 1, openCockpit: false };
    /** Whether the right stick is busy, worked out again only when the pedals, the wheel or the pad change */
    const freeLookBusy = { sources: null as unknown, wheel: null as unknown, padId: "", steer: "", busy: false };
    // ControlLeft/ControlRight intentionally omitted: Ctrl+W closes browser/Electron tabs and Ctrl+Arrows switches macOS desktops
    const FREE_CAM_MOVE_CODES = new Set([
      "KeyW", "KeyS", "KeyA", "KeyD",
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      "KeyQ", "KeyE", "Space",
      "ShiftLeft", "ShiftRight", "AltLeft", "AltRight",
    ]);
    /** Lets go of every held driving key: on pause, and when the window loses focus (its keyups never arrive) */
    const releaseHeldKeys = () => {
      for (const flag of Object.values(HELD_KEYS)) heldKeys[flag] = false;
      heldKeys.gearUpHeld = false;
      kbInput.throttle = 0;
      kbInput.brake = 0;
      kbInput.clutch = 0;
      kbInput.padClutch = 0;
      kbPedalAssist.reset();
      // The mouse pedals too: they wait for the pointer to come back to the middle, wherever it was left
      mousePedals.release();
      mouseButtons.release();
      freeCamKeys.clear();
      freeCamDrag = null;
    };
    /** The keys physically down, kept through the pause menu and the seat panel: the drive holds them again after */
    const physicalKeys = new PhysicalKeys();
    this.togglePause = () => {
      if (disposed) return;
      // Not back on track before the new lights are compiled (nothing is drawn meanwhile)
      if (this.snapshot.paused && (this.snapshot.preparingLights || this.snapshot.preparingCar || this.snapshot.preparingGraphics)) return;
      const paused = !this.snapshot.paused;
      // The snapshot's telemetry is only republished when its shape changes: the pause menu shows this moment's (its lap
      // header read a lap behind the timing tower after a lap was completed)
      this.publish(paused ? { paused, telemetry: cloneHudTelemetry(this.telemetrySnapshot) } : { paused, pauseNotice: null });
      if (paused) {
        wheelFfb.stop();
        releaseHeldKeys();
      }
    };
    this.endPause = () => {
      if (!this.snapshot.preparingLights && !this.snapshot.preparingCar && !this.snapshot.preparingGraphics) {
        this.publish({ paused: false, pauseNotice: null, seatPanel: false });
      }
    };
    this.openSeatPanel = () => {
      if (disposed || this.snapshot.seatPanel || appPhaseNow !== "driving") return;
      if (cameraOverride !== null) {
        cameraOverride = null;
        this.publish({ cameraOverride: null });
      }
      // The seat moves the views from the driver's seat: from any other view the panel starts in the cockpit
      if (!isNudgeView(settings.camera)) setSettings((prev) => ({ ...prev, camera: "cockpit" }));
      this.publish({ seatPanel: true, paused: false });
      wheelFfb.stop();
      releaseHeldKeys();
    };
    this.closeSeatPanel = () => {
      if (disposed || !this.snapshot.seatPanel) return;
      this.publish({ seatPanel: false });
    };

    /** The car sounds: created by the first unlockAudio, then paused and resumed by the frame loop alone */
    let audio: F1AudioEngine2026 | null = null;
    /** The HUD's tones (audio/hud-cues.ts) are heard only while the player drives: not in a replay, the menus or a pause */
    let hudCuesHeard = false;
    const stopHudCues = setHudCueSink((cue) => {
      if (hudCuesHeard) audio?.cue(`hud_${cue}`);
    });
    /**
     * The music: one player for the page (it plays on across circuits, which each get a new session), told each frame
     * what to play (music-director.ts); this session shows what it announces
     */
    const music = sharedMusic();
    const musicDirector = new MusicDirector();
    const applyMusicSettings = (s: PlayerSettings) => {
      const a = s.audio;
      music.setLevels({
        volume: a.volume,
        muted: a.muted,
        // A league's broadcast feed carries the race's sound, never the game's music
        musicMuted: a.musicMuted || isBroadcastFeed(),
        menu: a.menuMusic,
        race: a.raceMusicOn ? a.raceMusic : 0,
        results: a.replayMusic,
      });
      music.setDisabled(new Set(a.musicOff));
    };
    const stopNowPlaying = music.subscribe((nowPlaying) => this.publish({ nowPlaying }));
    this.nextTrack = () => music.playNextInPool();
    this.unlockAudio = () => {
      if (disposed) return;
      // The music unlocks on the same press, apart from the car audio (which a browser can refuse on its own)
      try {
        music.unlock();
        applyMusicSettings(settings);
      } catch (err) {
        console.warn("Music could not start", err);
      }
      // Called inside the press that leaves the loading screen or starts a race: a browser that refuses Web Audio
      // leaves the game silent, never stuck on that press
      try {
        if (!audio) {
          audio = new F1AudioEngine2026();
          audio.setCar(soundFor(carIdNow));
          // Created paused unless the car is being driven; from then on the frame loop alone pauses and resumes it
          audio.setPaused(this.snapshot.paused || appPhaseNow !== "driving");
        }
        if (!audio.isInitialized) {
          audio.init();
          // Master volume and mute are saved settings (Settings > Audio)
          audio.setMuted(settings.audio.muted);
          audio.setVolume(settings.audio.volume);
          audio.setKerbVolume(settings.audio.kerbs);
        } else {
          audio.resume();
        }
      } catch (err) {
        console.warn("Audio could not start; driving without sound", err);
      }
    };
    // The Mute key flips the saved mute; applySettings passes it to the sound and the snapshot
    this.toggleMute = () => {
      this.unlockAudio();
      setSettings((prev) => ({ ...prev, audio: { ...prev.audio, muted: !prev.audio.muted } }));
    };
    /**
     * Ultra is High drawn on the WebGPU renderer: a session on WebGL (WebGPU failed or was lost, `?renderer=webgl`, VR
     * on WebGL) draws High for it. Only the session's own copy changes; the save keeps Ultra.
     */
    const onWebGPU = Boolean(host.prepared);
    this.onWebGPU = onWebGPU;
    let rawSettings: PlayerSettings | null = null;
    let sessionCopy: PlayerSettings | null = null;
    const forSession = (s: PlayerSettings): PlayerSettings => {
      if (onWebGPU || s.graphics.quality !== "ultra") return s;
      if (s !== rawSettings) {
        rawSettings = s;
        sessionCopy = { ...s, graphics: { ...s.graphics, quality: "high" } };
      }
      return sessionCopy!;
    };
    /** The player's preferences (applySettings), and what the frame loop derives from them: the saved ones at first */
    let settings: PlayerSettings = forSession(initialSettings);
    // Controller input events where the browser has them (gamepad-events.ts), else polling as always
    setGamepadEvents(settings.gamepadEvents);
    let raceOverride: RaceOverride | null = null;
    const raceSetupNow = (): RaceSetup => raceSetupFor(raceOverride?.setup ?? settings.race, this.currentRace);
    const aiSkillNow = (): number => raceOverride?.skill ?? settings.aiSkill;
    const driversNow = (opponents: number): AiDriverDef[] => raceOverride?.drivers ?? aiDriversFor(opponents);
    this.setRaceOverride = (override) => {
      raceOverride = override;
      // The spare field was built for the player's own race
      aiFieldSpare = null;
      workerPrepared = null;
    };
    this.raceSetup = raceSetupNow;
    this.allowRestart = () => !raceOverride?.onRestart || raceOverride.onRestart();
    let keyLookup = buildKeyLookup(settings.keys);
    let assistSettings = steeringAssistSettings(settings.padTuning, settings.keyboardTuning);
    let livery = resolveLivery(settings.liveryId, settings.customLivery, carIdNow);
    const raceNow = (): SessionRace => this.currentRace;
    /**
     * Bumped whenever the run on track starts over (see resetRun) and written into the telemetry every frame, so
     * anything holding lap- or run-scoped state (race control's track limits) starts over with it.
     */
    let runId = 0;
    /** The instant / full-race replay: compact typed-array buffer, 20 min @ 20 Hz (an online race's whole length on a desktop) */
    const REPLAY_HZ = 20;
    const xboxBrowser = isXboxBrowser();
    const replayPhoneClass = mobileClassGpu() || xboxBrowser || deviceGpuClass() === "software";
    const replay: ReplayState = {
      buffer: new ReplayBuffer({ maxSeconds: replayWindowS({ online: false, phoneClass: replayPhoneClass }), hz: REPLAY_HZ }),
      active: false,
      playing: true,
      timeS: 0,
      prevTimeS: 0,
      speed: 1,
      focusedCarId: "player",
      wheelRotRad: 0,
      cars: [],
      lapMarkers: [],
      highlights: [],
    };
    /** Look of every car seen in the replay window (the frames only hold poses); a player who left keeps theirs */
    let replayNames = new Map<string, ReplayCarLook>();
    /** The recording on track holds an online race (scheduled or a room's): kept when its run ends */
    let replayHoldsOnlineRace = false;
    /**
     * The last online race's replay, kept until the next online race starts (dropsKeptReplay), the page reloads or the
     * circuit changes (a new session): its recording, its cars' looks and the car it was raced in
     */
    let keptReplay: { buffer: ReplayBuffer; names: Map<string, ReplayCarLook>; carId: CarId } | null = null;
    /** Watching the kept replay: the run's own recording and looks, put back when it closes */
    let keptAside: { buffer: ReplayBuffer; names: Map<string, ReplayCarLook> } | null = null;
    /** A new empty recording with the window the race on track wants (an online race's whole length on a desktop) */
    const fitReplayWindow = () => {
      if (keptAside || replay.buffer.frameCount > 0) return;
      const wanted = replayWindowS({ online: raceNow().kind === "mp", phoneClass: replayPhoneClass });
      if (replay.buffer.maxSeconds !== wanted) replay.buffer = new ReplayBuffer({ maxSeconds: wanted, hz: REPLAY_HZ });
    };
    const keptReplayInfo = (): KeptReplayInfo | null =>
      keptReplay
        ? {
            minutes: Math.max(1, Math.ceil(keptReplay.buffer.durationS / 60)),
            windowFull: keptReplay.buffer.windowFull,
            otherCar: keptReplay.carId !== carIdNow,
          }
        : null;
    const publishKeptReplay = () => {
      const next = keptReplayInfo();
      const prev = this.snapshot.keptReplay;
      if (next === prev || (next && prev && next.minutes === prev.minutes && next.windowFull === prev.windowFull && next.otherCar === prev.otherCar)) return;
      this.publish({ keptReplay: next });
    };
    /** The run's online race recording becomes the kept replay; the run records on into a new one */
    const keepOnlineReplay = () => {
      keptReplay = { buffer: replay.buffer, names: replayNames, carId: carIdNow };
      replay.buffer = new ReplayBuffer({ maxSeconds: replayWindowS({ online: false, phoneClass: replayPhoneClass }), hz: REPLAY_HZ });
      replayNames = new Map();
    };
    const dropKeptReplay = () => {
      if (!keptReplay) return;
      if (keptAside) exitReplay();
      keptReplay = null;
      publishKeptReplay();
    };
    /** The time trial being driven, and the tyre the player had on before it */
    let timeTrial: TimeTrialRules | null = null;
    let ownCompound: TireCompound | null = null;
    /** The aero package the player had on before a time trial held the car's own (`fixedAero`) */
    let ownAero: AeroSetupPreset | null = null;
    /** The time trial applies to this car, outside a race */
    const timeTrialOn = () => timeTrial !== null && timeTrial.vehicle === vehicleNow && raceNow().kind === "practice";
    /** The race on track runs the car's own setup (race-fixed-setup.ts); the garage keeps the player's */
    const raceFixedOn = () => raceHoldsFixedSetup(raceNow());
    /** The player's aero package, kept while such a race runs the car's own */
    let raceOwnAero: AeroSetupPreset | null = null;
    /** The time trial's or the race's chassis and tyre setup are the car's own (the garage keeps the player's) */
    const fixedSetupOn = () => (timeTrialOn() && timeTrial?.fixedSetup === true) || raceFixedOn();
    /**
     * The time trial's tyre, fuel, fixed setup (when locked), road and the week's time of day, before the car is placed.
     * `fresh`: the trial starts afresh, on the car's own electronics; a flying restart keeps the dials the driver chose
     */
    const putTimeTrialOn = (fresh: boolean) => {
      if (!timeTrial || !timeTrialOn()) return;
      const env = getTrackEnv();
      applyTimeTrial(physics, timeTrial, this.snapshot.chassisSetup, env.trackEvolution, this.setTireCompound);
      if (timeTrial.fixedSetup) physics.setTyreSetup(this.snapshot.defaultTyreSetup);
      // The week's time of day (the simulator puts it in the settings and holds it there): back on should anything have moved it
      if (!weekTimeHeld(timeTrial, env.weather)) env.setConditions(timeTrialConditions(env.weather.conditions, timeTrial));
      if (!timeTrial.fixedAero) return;
      ownAero ??= physics.aeroPreset;
      putFixedAero(physics, DEFAULT_AERO_PRESET);
      if (fresh) putFactoryTuner(physics, carDials);
    };
    /** The player's own setup, fuel and tyre back on the car, and the road free to evolve (from the next session's reset) */
    const endTimeTrial = () => {
      if (!timeTrial) return;
      const wasFixed = timeTrial.fixedSetup === true;
      timeTrial = null;
      getTrackEnv().trackEvolution.holdFullGrip(false);
      physics.applyChassisSetup?.(this.snapshot.chassisSetup);
      if (wasFixed) physics.setTyreSetup(this.snapshot.tyreSetup);
      if (ownAero) physics.aeroPreset = ownAero;
      ownAero = null;
      if (ownCompound && physics.tireCompound !== ownCompound) this.setTireCompound(ownCompound);
      ownCompound = null;
      this.publish({ timeTrial: null });
    };
    /**
     * The time trial burns no fuel: the car and the session realism it was last given that (the track environment
     * hands every car the session's realism again whenever that changes, so it is re-asserted after each update)
     */
    let fuelHeld: { car: SimulatorCar; flags: object } | null = null;
    /** The energy session last given the car (`setEnergySession`) */
    let energyHeld: { car: SimulatorCar | null; quali: boolean } = { car: null, quali: false };
    const holdTimeTrialFuel = () => {
      const flags = getTrackEnv().simRealism;
      if (!timeTrialOn() || !flags.fuelUse) {
        if (fuelHeld?.car === physics) physics.setSimRealism?.(flags);
        fuelHeld = null;
        return;
      }
      if (fuelHeld?.car === physics && fuelHeld.flags === flags) return;
      physics.setSimRealism?.(timeTrialRealism(flags));
      fuelHeld = { car: physics, flags };
    };
    /** Race control's session for a race on track (or practice) */
    /**
     * Qualifying before an AI race: the field waiting for its grid, the session's clock and laps, and the reference lap
     * the AI cars' times are taken from (a circuit's AI line check where it has one for this car, else a lone autopilot
     * lap of a copy of the car, driven a slice per frame while the player qualifies)
     */
    let quali: {
      field: AiRace;
      session: QualifyingSession;
      ref: { lapMs: number | null; base: number; car: SimulatorCar | null; lap0: number; simS: number };
      /** The player ended the session early: its reference lap is being driven to its end (`finishQualifyingNow`) */
      ending: Promise<boolean> | null;
    } | null = null;
    /** Page time per frame for the reference lap (ms), and the step it is driven at (s) */
    const QUALI_REF_BUDGET_MS = 1.5;
    const QUALI_REF_DT_S = 1 / 120;
    /** A reference lap that takes longer than this is given up (s of simulated time) */
    const QUALI_REF_GIVE_UP_S = 600;
    /** Page time the reference lap gets at the end of qualifying (ms): one not done by then is given up */
    const QUALI_REF_FINISH_MS = 200;
    /** Page time per slice for a reference lap driven to its end after the player ended qualifying early (ms) */
    const QUALI_REF_SLICE_MS = 24;
    /** Tells the UI whether a qualifying is under way (the pause menu offers to end one) */
    const publishQualifying = () => {
      const on = quali !== null;
      if (this.snapshot.qualifying !== on) this.publish({ qualifying: on });
    };
    const endQualifying = () => {
      quali = null;
      publishQualifying();
    };
    /** Drives the reference lap on for up to `budgetMs` of page time (Infinity: to its end) */
    const stepQualifyingRef = (budgetMs: number) => {
      const ref = quali?.ref;
      const car = ref?.car;
      if (!ref || !car) return;
      const until = performance.now() + budgetMs;
      while (performance.now() < until) {
        car.step(QUALI_REF_DT_S, {});
        ref.simS += QUALI_REF_DT_S;
        if (car.telemetry.lapCount > ref.lap0) {
          ref.lapMs = car.telemetry.lastLapTimeMs ?? null;
        } else if (ref.simS < QUALI_REF_GIVE_UP_S) {
          continue;
        }
        ref.car = null;
        return;
      }
    };
    const finishQualifying = () => {
      const q = quali;
      if (!q) return;
      // A reference lap not yet done is driven on now (the moment between qualifying and the grid), for a moment only:
      // one still not over the line gives no reference, and the race lines up as its setup says (the AI cars by pace)
      stepQualifyingRef(QUALI_REF_FINISH_MS);
      quali = null;
      publishQualifying();
      // In the rain the AI cars lap slower, as they race (the reference laps are dry)
      const weather = Math.max(0.5, getTrackEnv().weatherPaceScale(physics));
      q.field.qualifying = {
        playerMs: q.session.bestMs,
        refLapMs: q.ref.lapMs !== null ? Math.round(q.ref.lapMs / weather) : null,
        refBase: q.ref.base,
        // The career's grid show goes down the grid itself: no standing grid and table before the lights
        gridShown: settings.hud.preRaceShow && !mpRaceOf(raceNow()) && !renderer.xr.isPresenting && this.preRaceShow.gridShowNext,
      };
      this.resetRun("race");
      this.setRace({ kind: "ai", field: q.field });
      startAiRace(q.field, raceSetupNow(), settings.profile, undefined, settings.autoGearbox);
    };
    this.startQualifying = (field, minutes) => {
      if (disposed) return;
      this.setRace({ kind: "practice" });
      // The plan check on the line this car drives here (the road cars' own, where it passed theirs)
      const check = planCheckFor(vehicleNow, physics.racingLineId ?? "f1");
      let ref: NonNullable<typeof quali>["ref"];
      if (check?.ok && check.physicsLapS > 0) {
        ref = { lapMs: Math.round(check.physicsLapS * 1000), base: LINE_CHECK_REF_BASE, car: null, lap0: 0, simS: 0 };
      } else {
        // A copy of the car on the page, on its autopilot at full pace, alone on a flying lap
        const car = createVehicleSim(vehicleNow, track, trackRoot, carById(carIdNow).bodyPlan, ownProfile(carIdNow, vehicleNow));
        // From the fair start the player's laps take (the line check's lap starts at the car's own pace too)
        car.resetToStartGrid(true, 0, undefined, false, true);
        car.aiAutopilot = true;
        if (car.aiPaceScale !== undefined) car.aiPaceScale = 1;
        ref = { lapMs: null, base: AUTOPILOT_REF_BASE, car, lap0: car.telemetry.lapCount, simS: 0 };
      }
      quali = { field, session: new QualifyingSession(minutes * 60), ref, ending: null };
      publishQualifying();
      // Its laps never go on a board: a flying lap at the car's own pace, the first one as quick as the next
      physics.resetToStartGrid(true, 0, undefined, false, true);
    };
    this.finishQualifyingNow = () => {
      const q = quali;
      if (disposed || !q) return Promise.resolve(false);
      if (q.ending) return q.ending;
      // The flag now, for the player: the laps done count, the one under way does not
      q.session.end();
      // The AI cars' times are made as at the flag (their pace, not the time left): only their reference lap may still
      // be on track. It is driven to its end a slice at a time, the page answering in between, so the grid is the one
      // the full session would have drawn (at the flag a reference not done in a moment is given up instead)
      q.ending = new Promise<boolean>((resolve) => {
        const slice = () => {
          // Another session took over meanwhile (a car change, leaving the round): nothing to line up
          if (disposed || quali !== q) return resolve(false);
          stepQualifyingRef(QUALI_REF_SLICE_MS);
          if (q.ref.car) return void setTimeout(slice, 0);
          finishQualifying();
          resolve(true);
        };
        slice();
      });
      return q.ending;
    };
    const limitsSessionOf = (race: SessionRace) => (race.kind === "practice" ? "practice" : "race");
    /** The AI race's rules close the overtaking aids inside a yellow zone (set with the track-limits ladder) */
    let aidsLockInYellow = true;
    let twoDryCompoundsRule = false;
    /**
     * Race control's track-limits ladder: an AI race's from its rules (the player's car class and the race setup),
     * and a multiplayer race's from the room's wire rules (defaulting to the classic strike ladder for older hosts)
     */
    const limitsRulesOf = (race: SessionRace): TrackLimitsRules => {
      if (race.kind === "mp") {
        const r = race.race.start.rules;
        if (!r) return LEGACY_TRACK_LIMITS;
        if (r.penalties === false || r.trackLimits === "off") return { scoring: "disabled", pointsAllowed: 0 };
        if (r.preset === "classic") return LEGACY_TRACK_LIMITS;
        const resolved = resolveRaceRules(vehicleModelSpec(vehicleNow).classId, { rulePreset: r.preset, trackLimits: r.trackLimits });
        aidsLockInYellow = resolved.lockAidsInYellow;
        twoDryCompoundsRule = resolved.twoDryCompounds;
        return { scoring: resolved.trackLimits, pointsAllowed: resolved.pointsAllowed };
      }
      if (race.kind !== "ai") {
        twoDryCompoundsRule = false;
        return LEGACY_TRACK_LIMITS;
      }
      const rules = rulesForSetup(vehicleModelSpec(vehicleNow).classId, { ...raceSetupNow(), ...race.rules });
      aidsLockInYellow = rules.lockAidsInYellow;
      twoDryCompoundsRule = rules.twoDryCompounds;
      return { scoring: rules.trackLimits, pointsAllowed: rules.pointsAllowed };
    };
    /** MP qualifying & practice valid-lap tracking (broadcast in PeerRaceProgress.best and reported to room qualifying) */
    let mpQualiId: string | null = null;
    let mpQualiBestMs: number | null = null;
    let mpQualiSeenLap: number | null = null;
    let mpPracticeBestMs: number | null = null;
    let mpPracticeSeenLap: number | null = null;
    /**
     * The player's car damage judged on the page: barrier hits from the car's telemetry into an online race's damage
     * (the room's rules) or practice's (the Practice damage setting), each change handed to the car once
     */
    const damageFeed = new PlayerDamageFeed();
    /** Practice and time-trial damage, driven alone; repaired with every new run (resetRun) */
    const practiceDamage = new CarDamage(settings.practiceDamage, PLAYER_HALF_LENGTH_M, PLAYER_HALF_WIDTH_M);
    /** Driving time since a hit put the car out in practice (s): the car starts a flying lap, repaired, after a moment */
    let practiceWreckS = 0;
    this.setRace = (next) => {
      // A new session puts the car somewhere else: no force from the old one stays on the wheel (#5)
      wheelFfb.stop();
      endQualifying();
      endTimeTrial();
      const prev = this.currentRace;
      // A race the worker runs ends there when the session leaves it; release any grid-hold / lane-bias cap on the player
      if (prev.kind === "ai" && (next.kind !== "ai" || next.field !== prev.field)) {
        prev.field.dispose?.();
        physics.aiSpeedCapMs = Infinity;
        physics.aiLineBiasM = 0;
        // The race's fuel goes with it (race-fuel.ts): the garage's load back in, burning none, before any lap of the
        // practice that may follow can be timed
        physics.setRaceFuel?.(null);
      }
      this.currentRace = next;
      // A race on the car's own setup: on before its grid, the player's own back once the session leaves it
      const wasFixed = raceHoldsFixedSetup(prev);
      const fixed = raceHoldsFixedSetup(next);
      if (fixed && !wasFixed) raceOwnAero = putRaceFixedSetup(physics, this.snapshot.defaultTyreSetup, DEFAULT_AERO_PRESET);
      if (wasFixed && !fixed) {
        putOwnSetupBack(physics, { chassis: this.snapshot.chassisSetup, tyre: this.snapshot.tyreSetup, aero: raceOwnAero });
        raceOwnAero = null;
      }
      if (fixed !== wasFixed) this.publish({ raceFixedSetup: fixed });
      setRaceKind(next.kind);
      // The next online race starts: the last one's replay goes (its window is the new race's)
      if (dropsKeptReplay(next.kind)) dropKeptReplay();
      fitReplayWindow();
      trackLimits.reset(limitsSessionOf(next), limitsRulesOf(next));
      wallDeletedLaps.clear();
      lapMarks.strikes.length = 0;
      lapMarks.offs.length = 0;
      lapMarks.autopilot.length = 0;
      if (next.kind === "practice" && physics.telemetry.race !== undefined) {
        physics.telemetry.race = undefined;
        setTelemetry({ ...physics.telemetry });
      }
    };
    this.toggleAutopilot = () => {
      if (disposed || raceNow().kind === "mp" || coolDown.active) return;
      physics.aiAutopilot = !physics.aiAutopilot;
    };
    // A circuit switch remounts this component: its track and warm-up load again (the car models stay cached)
    assetProgress.reset(["track", "opponents", "shaders"]);
    // The engine sound downloads alongside (decoded once the first key press unlocks audio)
    prefetchSoundBank(soundFor(carIdNow).assetDir);
    /** The authored track once the GLB is loaded: the f12026-car drives on its Track_Collider_* meshes */
    let trackRoot: THREE.Object3D | null = null;

    /**
     * A car of the chosen model on the start grid, with the session's presets carried over from `prev`
     * (defaults for the first car) and that car's saved tyre setup
     */
    /**
     * The simulation worker (`sim-mode.ts`): it drives the player's car in practice and online and runs AI races,
     * through a stand-in the rest of the session uses as the car (`sim-host.ts`, `worker-ai-field.ts`), on every
     * device. A steering wheel's car, and every car online, runs there in lockstep with the frames, as the page would
     * step it, and a wheel's force feedback goes from there to the bridge (`worker-ffb.ts`); one whose force WebHID
     * plays stays on the page (`hidPlaysForce`). An online room's own work stays on the page, on the car as each frame
     * left it (`onlineTail`), and so does everything where a worker cannot be started.
     */
    let simWorker: ReturnType<typeof startSimWorker> | null = null;
    if (simMode() === "worker") {
      try {
        simWorker = startSimWorker();
      } catch (reason) {
        console.warn("[sim] worker unavailable, simulating on the page:", reason);
      }
    }
    // The time on the simulation's clock that the frame being made is drawn for: its animation-frame timestamp, not the
    // moment the frame's code reads the clock. The worker's cars are carried to it, so a frame whose callback starts a
    // few milliseconds late (other work on the page) draws them where they are at the frame's time, as the page's own
    // physics does (#160)
    let frameWallMs = performance.timeOrigin + performance.now();
    const simHost = simWorker ? createSimHost(simWorker, () => frameWallMs) : null;
    /** Lockstep frames held back while the worker was behind (`remote-car.ts`), as last said in the console, and when */
    let heldSaid = 0;
    let heldSaidAtMs = -Infinity;
    /**
     * A wheel whose force WebHID plays on the page (only when worker-side WebHID is unavailable / fell back): the page
     * plays it in the frame from the car it has just stepped. When WebHID is handed off to `sim-worker.ts`, `hidOnPage`
     * is false so WebHID wheel users stay in the worker for practice, AI races, and online.
     */
    const hidPlaysForce = (s: PlayerSettings) => s.device === "wheel" && s.wheel.ffbEnabled && s.wheel.hidFfb && wheelFfb.hidOnPage;
    // The wheel's force feedback reaches the bridge or WebHID wheel through the worker, once the page has paired/reached it
    const ffbWorker = simWorker;
    wheelFfb.attachWorker(
      ffbWorker
        ? {
            post: (command) => ffbWorker.post(command),
            listen: (listener) => ffbWorker.listen(listener),
            sharedMemory: ffbWorker.sharedMemory ?? null,
          }
        : null
    );
    simWorker?.ping().then(
      (ms) => console.info(`[sim] worker round trip ${ms.toFixed(1)} ms`),
      (reason) => console.warn("[sim] worker unavailable, simulating on the page:", reason)
    );
    /** The player's TC and ABS levels kept per car and preset, and the Intermediate preset's wet TC (player-aids.ts) */
    const playerAids = new PlayerAidLevels();
    const createCar = (vehicle: VehicleModelId, prev: SimulatorCar | null, carId: CarId = carIdNow): SimulatorCar => {
      // A body that is not its vehicle model's own brings its own outline for the barriers
      const bodyPlan = carById(carId).bodyPlan;
      const profile = ownProfile(carId, vehicle);
      const built = createVehicleSim(vehicle, track, trackRoot, bodyPlan, profile);
      const car = simHost ? simHost.adopt(built, vehicle, trackRoot, bodyPlan, profile) : built;
      // An F1 car's overtaking aids by its year, and race control for them while a race is on (free in practice);
      // other classes have none
      const rules = carOvertakingRules(carById(carId));
      if (rules !== undefined) car.setOvertakingRules?.(rules);
      if (car.overtakingRules) {
        const self = car;
        car.raceControl = {
          get racing() {
            const race = raceNow();
            return race.kind === "mp" ? race.race.raceRulesActive : race.kind === "ai" ? race.field.raceRulesActive : false;
          },
          earnedAtDetection: () => {
            const race = raceNow();
            return race.kind === "mp" ? race.race.detectionEarnedFor(self) : race.kind === "ai" ? race.field.detectionEarnedFor(self) : true;
          },
          get aidsLocked() {
            const race = raceNow();
            return race.kind === "ai" ? (race.field.aidsLockedFor?.(self) ?? false) : false;
          },
        };
      }
      car.aiAutopilot = false;
      // The player's preferences from their settings; the aero package and the tyre on from the car before
      const prefs = settings;
      car.assistPreset = prefs.assistPreset;
      playerAids.onCar(car, vehicle);
      car.gamepadAssistEnabled = prefs.gamepadAssist;
      car.autoGearbox = prefs.autoGearbox;
      car.autoOvertake = prefs.autoOvertake;
      car.autoClutch = prefs.autoClutch;
      car.restInNeutral = restsInNeutral(prefs);
      car.aeroPreset = prev?.aeroPreset ?? DEFAULT_AERO_PRESET;
      if (prev) {
        car.tireCompound = switchedCarCompound(prev.tireCompound, prev.tyreCompounds, car.tyreCompounds);
      } else {
        car.tireCompound = autoCompoundFor(getTrackEnv().weather.lineWaterMm, car.tireCompound);
      }
      car.resetToStartGrid(false);

      // Capture the car's defaults first, then apply its saved tyre setup (if any)
      const tyreDefaults = car.getTyreSetup();
      const initialTyreSetup = loadTyreSetup(vehicle) ?? tyreDefaults;
      car.setTyreSetup(initialTyreSetup);
      // and its garage chassis setup (clamped to this car's own setup sheet)
      const chassis = clampChassisToCarSheet(vehicle, loadChassisSetup(vehicle));
      car.applyChassisSetup?.(chassis);
      carSetup = { tireCompound: car.tireCompound, tyreSetup: initialTyreSetup, defaultTyreSetup: tyreDefaults, chassisSetup: chassis };
      carDials = factoryTuner(car.getLiveTunerState?.() ?? car.telemetry.liveTuner);
      return car;
    };
    /** The last car's setup as the garage shows it (createCar's) */
    let carSetup!: Pick<DriveSnapshot, "tireCompound" | "tyreSetup" | "defaultTyreSetup" | "chassisSetup">;
    /** The last car's live tuner dials as it came, which a fixed-setup time trial puts back (`factoryTuner`) */
    let carDials: LiveTunerPatch | null = null;

    let physics = createCar(vehicleNow, null);
    this.carNow = () => physics;
    const initialTelemetry: CarTelemetry = { ...physics.telemetry };
    this.telemetrySnapshot = initialTelemetry;
    this.telemetryStruct.prime(initialTelemetry);
    this.snapshot = {
      telemetry: initialTelemetry,
      watch: null,
      replay: { active: false, timeS: 0, startS: 0, endS: 0, playing: true, speed: 1, canFlashback: false, focusedCarId: "player", cars: [], lapMarkers: [], highlights: [] },
      steerLockDeg: undefined,
      carCockpitFovDeg: FALLBACK_COCKPIT_FOV_DEG,
      carPanels: { available: false, open: false },
      virtualMirror: false,
      weather: null,
      assetsReady: false,
      menuReady: false,
      circuitWarming: false,
      preparingLights: false,
      preparingCar: false,
      preparingGraphics: false,
      p2pStatus: getMultiplayerManager().status,
      vr: "off",
      muted: false,
      paused: false,
      pauseNotice: null,
      seatPanel: false,
      boostLatch: false,
      ...carSetup,
      timeTrial: null,
      raceFixedSetup: false,
      autoQualityLowered: null,
      qualityNotice: null,
      browserAdvice: null,
      gpuLost: null,
      nowPlaying: sharedMusic().current,
      cameraOverride: null,
      replayAvailable: false,
      keptReplay: null,
      qualifying: false,
      mousePedalsWaiting: false,
    };

    /**
     * An AI field built ahead, while the player is in the menus: building five AI cars (physics, autopilot plans) takes
     * a few hundred ms, which would otherwise be the first frame of the race. Only valid for the car and the field size
     * it was built for.
     */
    let aiFieldSpare: { field: AiOpponentField; physics: SimulatorCar; opponents: number } | null = null;
    /**
     * The AI cars of the next spare field, made one per idle slice before the field goes round them: each settles on
     * the grid as it is made (the first for real, the rest are given its settle, `settle-memo.ts`). Under `next dev` a
     * settle took half a second on Safari, so five in one task froze the menus for seconds
     */
    let sparePeers: { physics: SimulatorCar; cars: SimulatorCar[] } | null = null;
    /** The spare AI cars made for this car, used up */
    const takeSparePeers = (car: SimulatorCar) => {
      const peers = sparePeers?.physics === car ? sparePeers.cars : undefined;
      sparePeers = null;
      return peers;
    };
    /** A new AI field round the player's car, of the race setup's size, at the player's chosen skill */
    const buildAiField = (car: SimulatorCar) =>
      new AiOpponentField(track, car, driversNow(raceSetupNow().opponents), getTrackEnv(), {
        skill: aiSkillNow(),
        peers: takeSparePeers(car),
      });
    /**
     * The next race's grid slots, settled ahead on a throwaway AI car each, one per idle slice once the spare field is
     * built. A new field's AI cars are all alike, so the start then copies these settles (`settle-memo.ts`) instead of
     * running one per car at the click: only the player's own car still settles there
     */
    let gridWarm: { physics: SimulatorCar; key: string; next: number } | null = null;
    /** One build of the spare field at a time (each call while it runs would start another) */
    let aiPrepQueued = false;
    /**
     * The worker can run the next race: it has the car ready (on any device: a wheel's car runs there in lockstep with
     * the frames, its force feedback with it, unless WebHID plays the force)
     */
    const workerRaceLink = () => (simHost && !hidPlaysForce(settings) ? simHost.raceLink() : null);
    /** The car and field size the worker was last asked to build a spare field for */
    let workerPrepared: { physics: SimulatorCar; opponents: number } | null = null;
    this.prepareAiField = () => {
      if (aiPrepQueued) return;
      aiPrepQueued = true;
      const run = () => {
        aiPrepQueued = false;
        // Never while driving: the build would be a hitch on track instead; and not for a career round (built at its start)
        if (disposed || raceOverride || appPhaseNow === "driving" || appPhaseNow === "loading") return;
        const opponents = settings.race.opponents;
        // A race in the worker is built there, off this thread: only the request goes from here
        const link = workerRaceLink();
        if (link) {
          if (workerPrepared?.physics !== physics || workerPrepared.opponents !== opponents) {
            workerPrepared = { physics, opponents };
            link.post({ type: "race", op: "prepare", opponents: aiDriversFor(opponents).length, skill: settings.aiSkill });
          }
          return;
        }
        if (aiFieldSpare?.physics === physics && aiFieldSpare.opponents === opponents) {
          // The field, the player in it, on the race setup's start
          const cars = aiDriversFor(opponents).length + 1;
          const rolling = settings.race.startMode === "rolling";
          const key = `${cars}:${rolling}`;
          if (gridWarm?.physics !== physics || gridWarm.key !== key) gridWarm = { physics, key, next: 0 };
          if (!physics.createAiPeerCar || gridWarm.next >= cars) return;
          physics.createAiPeerCar().resetToStartGrid(rolling, gridWarm.next, rolling ? cars : undefined, true);
          gridWarm.next++;
          aiPrepQueued = true;
          scheduleSessionIdle(run, AI_PREP_GAP_MS);
          return;
        }
        if (sparePeers?.physics !== physics) sparePeers = { physics, cars: [] };
        if (physics.createAiPeerCar && sparePeers.cars.length < aiDriversFor(opponents).length) {
          sparePeers.cars.push(physics.createAiPeerCar());
          // A gap between the cars, for the menus to draw and take input (Safari has no idle callback to wait for)
          aiPrepQueued = true;
          scheduleSessionIdle(run, AI_PREP_GAP_MS);
          return;
        }
        aiFieldSpare = { field: buildAiField(physics), physics, opponents };
        // Then its grid slots
        aiPrepQueued = true;
        scheduleSessionIdle(run, AI_PREP_GAP_MS);
      };
      scheduleSessionIdle(run, AI_PREP_GAP_MS);
    };
    this.takeAiField = () => {
      const link = workerRaceLink();
      if (link) {
        // The worker's spare field goes with this race: the menus ask for another after it
        workerPrepared = null;
        aiFieldSpare = null;
        const car = physics;
        const drivers = driversNow(raceSetupNow().opponents);
        return new WorkerAiField(link, getTrackEnv(), car, drivers.length, aiSkillNow(), () => car.groundQuery ?? null, raceOverride?.drivers);
      }
      const spare = aiFieldSpare;
      aiFieldSpare = null;
      const skill = aiSkillNow();
      if (!raceOverride && spare && spare.physics === physics && spare.opponents === settings.race.opponents) {
        if (spare.field.skill !== skill) spare.field.setSkill(skill);
        return spare.field;
      }
      return buildAiField(physics);
    };

    this.setCar = (car) => {
      if (disposed) return;
      // The field waiting on qualifying was built round the old car
      endQualifying();
      const newCar = car !== carRigCar;
      endTimeTrial();
      // The run starts over before the old car goes: leaving the replay writes its saved pose into `physics`, which
      // must still be the old car then. The replay and the live delta belong to the old car.
      this.resetRun("car");
      const vehicle = carPhysics(car);
      carIdNow = car;
      // The kept replay opens only in the car it was raced in
      publishKeptReplay();
      vehicleNow = vehicle;
      physics = createCar(vehicle, physics, car);
      this.publish(carSetup);
      // The race's car (or a restart in another) on the car's own setup too: createCar put the player's saved one on
      if (raceFixedOn()) putRaceFixedSetup(physics, this.snapshot.defaultTyreSetup, DEFAULT_AERO_PRESET);
      swapCarRig(car);
      prefetchSoundBank(soundFor(car).assetDir);
      lapRecorder.setContext({ vehicle, modCar: carById(car).mod ? car : null });
      lapDelta.reset();
      // A running race restarts from the lights with the new car
      if (raceNow().kind === "ai") {
        const field = this.takeAiField();
        if (trackRoot) field.attachTrackRoot(trackRoot);
        this.setRace({ kind: "ai", field });
        // It has left the weekly race (rules, terms and fixed setup): setRace put the new car's own setup back on
        startAiRace(field, raceSetupNow(), settings.profile, undefined, settings.autoGearbox);
      }
      setTelemetry({ ...physics.telemetry });
      // In the menus, the next race's field is built for the new car
      this.prepareAiField();
      // Another car's sound (the physics switch keeps the car, and its sound)
      if (newCar) audio?.setCar(soundFor(car));
    };

    const haptics = new GamepadHaptics();
    const dualSense = new DualSenseDriver();
    const ownedByDualSense = (padId: string) => dualSenseHid.ownsPad(padId);
    this.silenceFeedback = () => {
      haptics.stop();
      dualSense.stop();
      wheelFfb.stop();
    };

    // The loading's stages for the `?perf=1` report (load-timeline.ts): this session's build starts here
    resetLoadTimeline();
    markLoad("session: renderer and scene");
    const scene = new THREE.Scene();
    // The scene root never moves: left to update its own matrix, it forced every object's world matrix to be
    // recomputed on every render call (static-scene.ts freezes the circuit itself)
    scene.matrixAutoUpdate = false;

    const camera = new THREE.PerspectiveCamera(
      FALLBACK_COCKPIT_FOV_DEG,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.12,
      5500
    );
    // The view camera also draws the driving aids (the racing line) and close-range details left out of probe/mirrors
    camera.layers.enable(OVERLAY_LAYER);
    camera.layers.enable(DETAIL_LAYER);
    const nameplateProjector = new OverheadNameplateProjector();
    const nameplateBadges = new NameplateBadgeCache();
    let latestRemotePeers: readonly InterpolatedPeerState[] = [];
    /** A room race the host stepped out of, whose result it still keeps (keepRaceBook) */
    let keptBook: MultiplayerRace | null = null;
    this.keepRaceBook = (race) => {
      keptBook = race;
    };
    this.keptRaceBook = () => keptBook;

    let renderer: THREE.WebGLRenderer;
    const prepared = host.prepared ?? null;
    // The wheels' WebGL-only seating shortcuts (corner-rig.ts): decided once, before anything is seated
    setCornerRigRenderer(prepared !== null);
    /**
     * The bare scene (webgpu-renderer.ts): no composer, physical sky, environment bake, probe, mirrors or WebGL fences.
     * Always on a prepared WebGPU renderer, and on WebGL with `?bare` to measure the two on the same scene
     */
    const bare = prepared !== null || bareRequested();
    /**
     * WebGPU with the parts ported so far (the post chain, the classic sky and its environment bake, the probe and the
     * mirrors); `?bare` strips them on WebGPU too
     */
    const webgpuKit = prepared && !bareRequested() ? prepared.kit : null;
    /**
     * The off-screen views (the cars' reflection probe, the wing mirrors, the HUD mirror): ported to WebGPU, so they run
     * on both renderers and only `?bare` strips them
     */
    const offscreenBare = bareRequested();
    /** The WebGL canvas is a low-latency (desynchronized) one: the frame skips the compositor */
    let lowLatencyActive = false;
    if (prepared) renderer = prepared.renderer;
    else try {
      const headset = isStandaloneHeadset();
      // A standalone headset's context is made XR compatible from the start: three makes it so only when the session
      // starts, which may lose the context, and a lost context is a black screen. three does not pass the flag on, so
      // the context is made here with three's own attributes. (On a desktop the flag can wake the PC's VR runtime.)
      // Low-latency canvas (Settings > Display > Graphics, off by default): Chrome's `desynchronized` context hands each
      // frame to the screen without waiting for the page's compositor. Chrome takes that path only for an opaque canvas
      // that keeps its drawing buffer (it then draws into the buffer on screen), so the context asks for both; the post
      // chain draws every pixel opaque. Made here, as three's own attributes plus those, and only where a throwaway
      // context shows the browser takes it (elsewhere three's own context, as always). Not on a standalone headset (its
      // frames go to the headset, not the page)
      const lowLatency = !headset && settings.graphics.lowLatencyCanvas && lowLatencyCanvasSupported();
      if (!headset && settings.graphics.lowLatencyCanvas && !lowLatency) console.info("[gpu] low-latency canvas: not supported, drawn as always");
      const canvas = headset || lowLatency ? document.createElement("canvas") : undefined;
      const context =
        (headset
          ? canvas?.getContext("webgl2", {
              alpha: true,
              depth: true,
              stencil: false,
              antialias: true,
              premultipliedAlpha: true,
              preserveDrawingBuffer: false,
              powerPreference: "high-performance",
              xrCompatible: true,
            } as WebGLContextAttributes)
          : canvas?.getContext("webgl2", {
              alpha: false,
              depth: true,
              stencil: false,
              antialias: false,
              premultipliedAlpha: true,
              preserveDrawingBuffer: true,
              powerPreference: "high-performance",
              desynchronized: true,
            } as WebGLContextAttributes)) ?? undefined;
      if (lowLatency) {
        lowLatencyActive = Boolean((context?.getContextAttributes() as { desynchronized?: boolean } | null)?.desynchronized);
        console.info(`[gpu] low-latency canvas: ${lowLatencyActive ? "desynchronized" : "asked for, not granted"}`);
      }
      renderer = new THREE.WebGLRenderer({
        ...(canvas && context ? { canvas, context } : {}),
        // MSAA happens in the post-processing composer's half-float target instead. A standalone headset asks for it
        // here: three gives the headset's eye buffers 4x MSAA only with it, and its tiled GPU resolves it on chip
        antialias: headset,
        stencil: false,
        powerPreference: "high-performance",
        // Float precision across the 0.12 m .. 5.5 km depth range (kerbs, lines and decals stop z-fighting at
        // distance). three falls back to the standard buffer without EXT_clip_control; ?depth=standard forces it.
        reversedDepthBuffer: new URLSearchParams(window.location.search).get("depth") !== "standard",
      });
    } catch (reason) {
      // No WebGL (switched off, or refused after a GPU reset): the worker started above goes with the session
      simHost?.dispose();
      throw new WebGLUnavailableError(reason);
    }
    /** WebGL: the shader programs the renderer has made so far (the loading's stages count them), null on WebGPU */
    const programCount = () => (renderer.info as unknown as { programs?: readonly unknown[] | null }).programs?.length ?? null;
    // The GPU for the bug form, read now: after a context loss the browser may refuse to tell
    const gpuName = prepared ? prepared.gpuName : rendererName(renderer.getContext());
    noteRenderer(gpuName);
    // The usage counter's coarse picture: the renderer, the preset, the GPU's maker only (net/usage-render.ts)
    noteUsageRender({
      webgpu: prepared?.backend === "webgpu",
      quality: settings.graphics.quality,
      wantsWebGPU: settings.graphics.quality === "ultra" && !webgpuHeldBackInFirefox(),
      gpuName,
    });
    // `?profile`: the programs it links from here on (a prepared renderer is counted where it was made)
    if (!prepared) countContext(renderer.getContext());
    // Each program's first use reads its info logs and link status back from the GPU process, a wait per program
    // (gpu-counters.ts): development and `?debug-shaders` only
    renderer.debug.checkShaderErrors = checkShaderErrorsWanted();
    /**
     * A gentle start on a CPU rasteriser, an older Intel HD / UHD chip, or within two weeks of a context loss: no
     * physical sky (its GPU precompute), and a loading warm-up of what the camera sees rather than the whole circuit
     */
    const gpuClass = classifyRenderer(gpuName);
    // The owner's option `?lever-msaa2=on` (shader-levers.ts): High's MSAA at 2x on an Apple GPU, WebGL only
    setHighSamples(!prepared && leverOptIn("msaa2") && /apple/i.test(gpuName ?? "") ? 2 : 4);
    const gentle = safeStartPlan(readLossMemory(browserStore(), Date.now()), gpuClass).gentle || xboxBrowser;
    console.info(`[gpu] ${gpuName ?? "renderer not named"} (${gpuClass})${gentle ? ": gentle start" : ""}`);
    // Drawn on the CPU (graphics acceleration off or blocked): the menus say so once, with where the switch is
    if (gpuClass === "software" && !mobileClassGpu() && adviceOpen(browserStore(), "software")) this.publish({ browserAdvice: { kind: "software" } });
    // WebGL: the AI field's livery sheet (livery-sheet.ts) puts a new livery's tile on the GPU alone instead of the
    // whole sheet again (50 MB with its mips on High, three times in a race's first seconds), and a weak GPU's sheet
    // takes 512 px tiles (as Low's and phones'): a quarter of the memory, for cars the pool draws (not the near ones).
    // WebGPU as it was
    // A weak GPU's livery atlases are 1024 px (livery-atlas-size.ts), as a phone's: set before the cars are built, and
    // kept for the page (the garage's cars on that GPU too)
    let liveryTileUploader: LiveryTileUploader | null = null;
    if (prepared) {
      setLiveryTileUploader(null);
      setLiveryTileCap(null);
      setLiveryAtlasCap(null);
    } else {
      const gl = renderer as THREE.WebGLRenderer;
      const at = new THREE.Vector2();
      liveryTileUploader = (tile, sheet, x, y) => {
        if (gpuLost || !gl.properties.has(sheet)) return false;
        gl.copyTextureToTexture(tile, sheet, null, at.set(x, y));
        return true;
      };
      setLiveryTileUploader(liveryTileUploader);
      const weak = !mobileClassGpu() && (gpuClass === "weak" || gpuClass === "software" || xboxBrowser);
      setLiveryTileCap(weak ? 512 : null);
      setLiveryAtlasCap(weak ? 1024 : null);
    }
    /** Windows on an integrated GPU: its frame rate after the warm-up, for the "High performance" advice (once) */
    const lowFps = !mobileClassGpu() && integratedGpu(gpuName) && onWindows() && adviceOpen(browserStore(), "integrated") ? new LowFpsWatch() : null;
    /** The browser or the system holding the page near 30 fps is still to be said on this device (once, past the warm-up) */
    let held30Open = adviceOpen(browserStore(), "held30");
    /**
     * The context is gone: the frame loop keeps the network and the menus going but draws nothing and moves nothing,
     * and the component offers to load the circuit again on a new context. The old one is never reused: the sky's
     * lookup tables, the environment bake, the probe and the post-processing targets exist only on the GPU, and no
     * library here rebuilds its own.
     */
    let gpuLost = false;
    /** When the page last came back into view (performance.now()): a suspended tab may only hear of its loss then */
    let shownAtMs = -Infinity;
    const onContextLost = (event: Event) => {
      // The browser may give the context back only when asked to (three asks too)
      event.preventDefault();
      if (disposed || gpuLost) return;
      gpuLost = true;
      // In a headset the notice (HTML) cannot be seen: back to the page, where it is
      void renderer.xr.getSession()?.end().catch(() => {});
      // Lost in the background (or heard of just after coming back): the browser reclaimed it, nothing to remember
      const hidden = document.visibilityState === "hidden" || performance.now() - shownAtMs < BACKGROUND_LOSS_GRACE_MS;
      // A lost WebGPU device says nothing of WebGL: it is remembered on its own, and Ultra is not tried again for a
      // while (gpu-health.ts); the WebGL loss memory (gentle start, Low) is left alone
      if (prepared) {
        recordWebGPUFailure(browserStore(), Date.now(), "lost");
        noteUsageRecovery("webgpu_fail");
      } else {
        recordContextLoss(browserStore(), Date.now(), hidden);
        if (!hidden) noteUsageRecovery("gl_lost");
      }
      console.warn(`[gpu] ${prepared ? "WebGPU device" : "WebGL context"} lost (${appPhaseNow}${hidden ? ", page hidden" : ""}): the drive is paused`);
      releaseHeldKeys();
      clearTouchInputs();
      this.silenceFeedback();
      this.publish({ gpuLost: { hidden, phase: appPhaseNow, ...(prepared ? { webgpu: true } : {}) } });
    };
    const onContextRestored = () => {
      if (!disposed) console.info("[gpu] WebGL context restored; the circuit loads again on a new one when the player asks");
    };
    /**
     * The GPU layer (gpu-layer.ts): the loss events, the loading's waits for the GPU, and the GPU timer for `?perf=1`
     * and, on WebGPU, for automatic quality on a desktop (it reads whether slow frames are the GPU's or the CPU's).
     * WebGL times only under `?perf=1`: its timer queries cost frames on a Mac (ANGLE over Metal: 115 fps, p90 9.3 ms
     * without, 93 fps, p90 16.8 ms with, on Rwanda High), so its players' step-down is as it was. Phones run no timer
     * unless `?perf=1` asks. `?gputimer=off` turns the timer off under `?perf=1` too, to measure its own cost.
     */
    const timerOff = new URLSearchParams(window.location.search).get("gputimer") === "off";
    const gpuLayer = createGpuLayer(renderer, prepared, {
      gpuName,
      timing: !timerOff && (SessionPerfMonitor.requested() || (Boolean(prepared) && !mobileClassGpu() && settings.graphics.autoQuality)),
    });
    // A WebGPU device that goes is a lost context too (no device comes back: the player reloads the circuit)
    gpuLayer.onLost(onContextLost);
    gpuLayer.onRestored(onContextRestored);
    // `?perf=inspector` (WebGPU): three's Inspector panel
    if (prepared?.kit.inspectorRequested()) void prepared.kit.openInspector(renderer).catch((reason) => console.warn("[gpu] Inspector unavailable:", reason));
    // The perf harness reads the renderer's own counters (draws, triangles) through this
    const profiling = new URLSearchParams(window.location.search).has("profile");
    if (profiling) {
      const w = window as unknown as { __lcRenderer?: unknown; __lcScene?: unknown; __lcGpuLayer?: unknown; __lcSurfaceQuality?: unknown };
      w.__lcRenderer = renderer;
      w.__lcScene = scene;
      // ...its GPU timer, and the surface detail's level, so a run can measure the detail on and off in one session
      w.__lcGpuLayer = gpuLayer;
      w.__lcSurfaceQuality = surfaceQuality;
    }
    /**
     * `?profile`: the first drawn frames once the loading's warm-up is done ([time, gap since the last drawn frame, the
     * draw call's own ms]), so the harness can see whether the first visible frames stall on pipelines the warm-up missed
     */
    const firstFrameLog: Array<[number, number, number]> | null = profiling ? [] : null;
    if (firstFrameLog) (window as unknown as { __lcFirstFrames?: unknown }).__lcFirstFrames = firstFrameLog;
    let lastDrawnAtMs = 0;
    // GT7 tone mapping, exposure, pixel ratio clamp and shadow type; set before the composer is created
    configureRenderer(renderer);
    // The GPU formats the circuit's KTX2 textures transcode to (render/ktx2.ts); High and Ultra take a 4K set where a
    // desktop circuit has one, Medium the standard one
    setKtx2Renderer(renderer, settings.graphics.quality === "high" || settings.graphics.quality === "ultra");
    renderer.setSize(container.clientWidth, container.clientHeight);

    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // Golden-hour sky dome, its baked PMREM environment, horizon fog and the cascaded sun shadow. On Medium and High
    // the physically based sky with volumetric clouds replaces the dome (physical-sky.ts); `?sky=classic` keeps the
    // dome on every preset, and so does a gentle start. It is built with the session's first frames on WebGL with
    // parallel compile, with the loading's shaders step elsewhere (startSkyForWarmUp)
    markLoad("session: environment and its bake", programCount());
    const env = createGoldenHourEnvironment(renderer, scene, {
      // On WebGPU too (its twin from the kit), but not with `?bare`
      physicalSky: (!bare || webgpuKit !== null) && !gentle && new URLSearchParams(window.location.search).get("sky") !== "classic",
      deferPhysicalSky: true,
      bare: bare && !webgpuKit,
      nodeSky: webgpuKit?.nodeSky,
      nodePhysicalSky: webgpuKit ? (r, onReady, look) => webgpuKit.createPhysicalSky(r, onReady, look, mobileClassGpu()) : undefined,
    });
    markLoad("session: lights, cars and effects", programCount());
    // WebGPU: the sun's shadow has room for Ultra's four cascades (it draws two until the plan asks for them)
    if (webgpuKit) webgpuKit.useSunCascades(env.sunLight, SUN_CASCADE_CAPACITY);
    // Ultra's night (the plan's `lamps`): the lamps and the other cars' headlights as real, clustered lights. Set up
    // when the session starts on Ultra and can get dark (the lighting is built into every lit material); the ladder
    // turns the lights off and the approximations back on, never the lighting itself
    /**
     * The largest drawing buffer this session's main view is likely to get (device px): the window full screen (or
     * spread over more than one screen) at the preset's pixel-ratio cap times the player's render scale. Ultra's light
     * grid is allocated for it up front (a grid that grows later rebuilds every lit material)
     */
    const largestViewSize = () => {
      const ratio = Math.min(Math.max(1, window.devicePixelRatio || 1), pixelRatioCap(presetPlan(settings.graphics.quality, 1))) * Math.max(1, settings.graphics.renderScale);
      const cssW = Math.max(window.screen?.width || 0, window.outerWidth || 0, container.clientWidth);
      const cssH = Math.max(window.screen?.height || 0, window.outerHeight || 0, container.clientHeight);
      return { width: Math.round(cssW * ratio), height: Math.round(cssH * ratio) };
    };
    const nightLights =
      webgpuKit && presetPlan(settings.graphics.quality, 1).lamps && canSessionGetDark(getTrackEnv().weather.conditions)
        ? (webgpuKit.installClusteredLighting(renderer, scene, largestViewSize()), webgpuKit.createNightLights(scene))
        : null;
    // Ultra's lightning in a storm (WebGPU, visual only): its bolt is in the scene from the start (built with the rest)
    const stormLightning = webgpuKit && presetPlan(settings.graphics.quality, 1).lightning ? new StormLightning(scene) : null;
    if (stormLightning && new URLSearchParams(window.location.search).has("profile")) {
      (window as unknown as { __lcStorm?: StormLightning }).__lcStorm = stormLightning;
    }
    if (nightLights && new URLSearchParams(window.location.search).has("profile")) {
      (window as unknown as { __lcNightLights?: NightLightsGpu }).__lcNightLights = nightLights;
    }
    /** The plan drawn now (applyGraphics) */
    let planNow: RenderPlan | null = null;
    // The sun's static shadow casters (the circuit) drawn into the cascades only when their fit moves, the cars over
    // them every frame: static-shadow-cache.ts on WebGL, the kit's sun shadow node on WebGPU (`?shadowcache=off` draws
    // everything every frame, for comparing)
    staticShadowRoots.clear();
    staticShadowFrame.enabled = new URLSearchParams(window.location.search).get("shadowcache") !== "off";
    const shadowCache = webgpuKit ? null : new StaticShadowCache(renderer, env.sunLight);
    if (new URLSearchParams(window.location.search).has("profile")) {
      (window as unknown as { __lcShadowCache?: unknown }).__lcShadowCache = {
        stats: () => (shadowCache ? shadowCache.stats() : webgpuKit?.sunShadowStats()),
        get enabled() {
          return staticShadowFrame.enabled;
        },
        set enabled(on: boolean) {
          staticShadowFrame.enabled = on;
        },
      };
    }
    // Rain streaks around the camera (one GPU-animated draw, hidden in the dry)
    // On WebGPU the raw-GLSL effects take the kit's node twins (`?bare` too: a ShaderMaterial cannot draw there)
    const effectsGpu = prepared?.kit.effects;
    const rainFx = createRainFx(scene, effectsGpu);
    // Headlight beams caught by the rain at night (one draw, hidden by day and in the dry)
    const headlightCones = new HeadlightCones({ gpu: effectsGpu });
    scene.add(headlightCones.mesh);
    // Scene render + one merged effect pass (mipmap bloom on High, then RCAS, GT7 tone mapping and edge glow);
    // applyGraphicsQuality puts the physical sky's clouds in front of it.
    // Read the phone profile once per session so MSAA, the reflection probe, the step-down order and the
    // HUD rate always agree (and phones never allocate a 4x MSAA renderbuffer at startup).
    const touchGraphics = mobileClassGpu();
    const tightMemory = touchGraphics || xboxBrowser || gpuClass === "software";
    markLoad("session: post chain", programCount());
    // The circuit and the player's car drawn depth-only first into High's multisampled scene buffer on an Apple GPU,
    // where ANGLE's multisampled draws shade every hidden layer (depth-prepass.ts; `?lever-prepass=off|on`,
    // shader-levers.ts). WebGL only
    const depthPrepass =
      !webgpuKit && !bare && !tightMemory && (leverOptIn("prepass") || (leverOn("prepass") && /apple/i.test(gpuName ?? ""))) ? createDepthPrepass(compilingDrawn) : null;
    const postFx = webgpuKit
      ? webgpuKit.createPostFx(renderer, scene, camera, { look: POST_LOOK, touch: touchGraphics, multisampling: tightMemory ? 0 : undefined })
      : bare
      ? createBarePostFx(renderer, scene, camera)
      : createPostFx(renderer, scene, camera, {
          multisampling: tightMemory ? 0 : undefined,
          depthPrepass,
        });
    // The colour grade's look for the weather, the time and the circuit (grade-lut.ts), baked as they change
    const gradeLut = createGradeLut();
    // The perf harness switches Ultra's extras on and off in one session through this
    if (profiling) Object.assign(window, { __lcPostFx: postFx, __lcGradeLut: gradeLut, __lcEnv: env });
    // Rain on the windscreen (closed cars) or the visor (open cars) in the onboard views, drawn on the frame's own glass
    const windscreenWater = new WindscreenWaterPass(scene, effectsGpu?.windscreen);
    postFx.addScenePass(windscreenWater);
    // The wiper capture harness reads the glass's water and sets the blade's phase through this
    if (profiling) Object.assign(window, { __lcWindscreen: { pass: windscreenWater, wipers: rainFx.windscreenState } });
    // The camera effects at speed: Ultra builds their stage now, before the loading warm-up makes its pipelines, rather
    // than on the first drawn frame (camera-feel.ts; nothing while both are off)
    postFx.setSpeedFx?.(0, 0, settings.cameraFeel.vignette > 0 || settings.cameraFeel.radialBlur > 0);
    // Live reflections of the world on the cars (High / Medium); Low keeps the sky's
    markLoad("session: reflection probe, circuit, HUD", programCount());
    // (the owner's look option `?lever-probe4x=on`: High's faces filmed at 4x, as the view draws: shader-levers.ts)
    const reflectionProbe = new CarReflectionProbe(renderer, scene, { mobile: tightMemory, gpu: webgpuKit?.nodeSky, msaaFaces: leverOptIn("probe4x") });
    let reflectionProbeActive = true;
    if (profiling) Object.assign(window, { __lcProbe: reflectionProbe });
    // `?perf=1`: a report of the first 30 s on track (startup-monitor.ts), and a line every 10 s for the whole session
    // (session-perf.ts) with the simulation worker's own timing in it
    // (both renderers; the GPU's own ms come from the GPU layer's timer where there is one)
    /** The preset picked and the renderer drawing it ("Ultra on WebGPU"; "Ultra on WebGL, drawn as High" after a failure) */
    const presetLine = (q: PlayerSettings["graphics"]["quality"] = settings.graphics.quality) => {
      const on = gpuLayer.backend === "webgl" ? "WebGL" : gpuLayer.backend === "webgpu" ? "WebGPU" : "WebGPU on WebGL2";
      return `${q[0].toUpperCase()}${q.slice(1)} on ${on}${q === "ultra" && !prepared ? ", drawn as High" : ""}`;
    };
    // (with the pass meter: each pass's CPU ms and draws, pass-meter.ts)
    const passMeter = StartupMonitor.requested() ? new PassMeter(renderer) : null;
    const startupMonitor = StartupMonitor.requested() ? new StartupMonitor(renderer, gpuLayer, presetLine, passMeter) : null;
    const sessionPerf = SessionPerfMonitor.requested() ? new SessionPerfMonitor(gpuLayer, passMeter) : null;
    if (startupMonitor || sessionPerf) {
      gpuLayer.onGpuFrame((frame, nowMs) => {
        startupMonitor?.gpu(frame, nowMs);
        sessionPerf?.gpu(frame);
      });
    }
    if (sessionPerf) {
      (window as unknown as { __lcPerfReport?: SessionPerfMonitor }).__lcPerfReport = sessionPerf;
      // The meter's running totals, for a headless check to diff per pass (draws and triangles each pass drew)
      (window as unknown as { __lcPassMeter?: PassMeter | null }).__lcPassMeter = passMeter;
      // The rain's own parts, for timing them on and off in one session
      (window as unknown as { __lcRain?: object }).__lcRain = { water: windscreenWater, rain: rainFx };
      simWorker?.listen((event) => {
        if (event.type === "perf") sessionPerf.worker(event.spanMs, event.busyMs, event.maxWakeMs);
      });
      simWorker?.post({ type: "perf", on: true });
    }
    this.perfReport = sessionPerf ? () => sessionPerf.report(pageBuild()) : null;
    /** A capture waiting for the next drawn frame: read in the same task as the draw (the buffer is not preserved) */
    let captureWaiting: ((source: HTMLCanvasElement) => void) | null = null;
    /** The capture under way: a second request meanwhile gets the same picture */
    let capturePending: Promise<Blob | null> | null = null;
    this.captureFrame = (maxWidth = 1280) => {
      if (disposed) return Promise.resolve(null);
      if (capturePending) return capturePending;
      capturePending = new Promise<Blob | null>((resolve) => {
        const timer = setTimeout(() => {
          captureWaiting = null;
          resolve(null);
        }, 1500);
        captureWaiting = (source) => {
          clearTimeout(timer);
          try {
            const scale = Math.min(1, maxWidth / Math.max(1, source.width));
            const out = document.createElement("canvas");
            out.width = Math.max(1, Math.round(source.width * scale));
            out.height = Math.max(1, Math.round(source.height * scale));
            const ctx = out.getContext("2d");
            if (!ctx) return resolve(null);
            ctx.drawImage(source, 0, 0, out.width, out.height);
            out.toBlob((blob) => resolve(blob), "image/png");
          } catch {
            resolve(null);
          }
        };
      }).finally(() => {
        capturePending = null;
      });
      return capturePending;
    };
    reflectionProbe.setSky(env.probeSky);
    // Top-centre virtual rear-view mirror for the views without wing mirrors in shot
    // The composite is needed on any WebGPU renderer, `?bare` included: its GLSL ShaderMaterial can't draw there
    const virtualMirror = new VirtualMirror(renderer, scene, prepared?.kit.virtualMirror);
    let virtualMirrorShown = false;
    // Live wing mirrors (created once a car's GLB attaches) and the mirror cadence clock (used by applyGraphics)
    let wingMirrors: WingMirrors | null = null;
    /** The authored mirror glass of a ported car that gets no live mirrors (none marked in its GLB): darkened while Car mirrors is off */
    let plainMirrors: PlainMirrorGlass | null = null;
    const mirrorClock = new MirrorClock(prepared ? true : MIRROR_EVERY_FRAME_BELOW_42FPS);

    // Three screens (Settings > Display > Screens): each screen draws its own view (TripleViewRig), turned and framed
    // for where it stands, through its own post-processing chain into its third of the canvas. The game camera stays
    // the one everything else reasons with; the centre screen's camera is it plus the eye's height.
    const tripleRig = new TripleViewRig();
    /** The screens drawn now (left, centre, right), or null while one picture fills the canvas (or a headset shows it) */
    let screensNow: { key: string; rects: [ScreenRect, ScreenRect, ScreenRect]; aspect: number } | null = null;
    /** The plan's TRAA on WebGPU (the post chain resolves it only while one picture fills the canvas, no headset) */
    let rainTaaWanted = false;
    /**
     * Lays the canvas out for one screen or three: on a resize, a change of the setting, the pixel ratio or the side
     * screens' resolution, and entering or leaving a headset. Cheap when nothing changed (every frame asks).
     */
    const layoutScreens = (force = false) => {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      if (settings.screens.mode !== "triple" || renderer.xr.isPresenting || !tripleFits(w, h)) {
        if (!screensNow) return;
        screensNow = null;
        postFx.setViews(null);
        if (renderer.xr.isPresenting) return;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        postFx.setSize(w, h);
        // One picture again: WebGPU Ultra's TAAU upscales again (adaptive-quality.ts renderSizes)
        if (onWebGPU) this.applyGraphics?.();
        return;
      }
      const pr = renderer.getPixelRatio();
      const scale = settings.screens.sideScale;
      const key = `${w}x${h}@${pr}/${scale}`;
      if (!force && screensNow?.key === key) return;
      const rects = tripleRects(w, h, pr);
      const wasOne = screensNow === null;
      screensNow = { key, rects, aspect: rects[1].w / h };
      const [left, centre, right] = tripleRig.cameras;
      postFx.setViews([
        { camera: left, rect: rects[0], scale },
        { camera: centre, rect: rects[1], scale: 1 },
        { camera: right, rect: rects[2], scale },
      ]);
      postFx.setSize(w, h);
      // The game camera frames the centre screen; the side screens add what lies beyond it
      camera.aspect = screensNow.aspect;
      camera.updateProjectionMatrix();
      // Three screens have no TAAU on WebGPU: the render scale shrinks the canvas again (adaptive-quality.ts renderSizes)
      if (wasOne && onWebGPU) this.applyGraphics?.();
    };
    /** The physical rig for this frame's screens (the settings' sizes, distance and angles), while there are three */
    const screenRigNow = () => (screensNow ? screenRig(settings.screens, screensNow.aspect) : null);

    const builtCircuit = buildCircuitScene(track, { deferModel: host.deferTrackModel });
    scene.add(builtCircuit.sceneGroup);
    // The showroom's garage, built the first time it is shown; the circuit is hidden for each draw while it is up
    const showroomGarage = new ShowroomGarage(scene, renderer, webgpuKit?.nodeSky.createPmrem);

    staticShadowRoots.add(builtCircuit.sceneGroup);
    /**
     * What the cars do to the road (skid marks, laid rubber, dirt, marbles, the drying line), drawn into a map the asphalt
     * reads, on both renderers; its size follows the preset (applyGraphics), off on Low and phones and with `?bare`
     */
    const trackState = new TrackStateMap(track, prepared !== null);
    /** Ultra on WebGPU: ruts in the gravel and flattened grass (offroad-map.ts), fed by the state map; built on first use */
    let offroadMap: OffroadMap | null = null;
    /** Ultra on WebGPU: grass blades along the road's edges that the cars flatten (grass-edge.ts) */
    let grassEdge: GrassEdge | null = null;
    let grassWanted = false;
    // Ultra's puddle wakes and splashes: where the road's look stands water (the asphalt's mask and water level)
    let puddleLevelNow = 0;
    let puddleLineLevelNow = 0;
    const puddleWakes = new PuddleWakes(createRacingLineMask(track), () => puddleLevelNow, () => puddleLineLevelNow);
    // Ultra's particles on the GPU (ultra-particles.ts): built once a plan first asks for them (after the sparks)
    let ultraParticles: UltraParticles | null = null;
    /** Ultra's GPU particles' meshes (shown for the loading's precompile: showHiddenParts) */
    let gpuParticlesRoot: THREE.Object3D | null = null;
    let particlesWanted = false;
    let syncUltraParticles = () => {};
    if (profiling) (window as unknown as { __lcTrackState?: unknown }).__lcTrackState = trackState;
    /**
     * The racing line is a driving aid: never drawn behind the title menu, the setup screens or Settings over them
     * (paused and in a replay the car is still being driven). Behind the opaque loading screen nothing is drawn, and it
     * stays on there so the shader warm-up compiles it (three's compile skips hidden meshes). The player's setting is
     * left as it is; each frame sets the line from it and the phase
     */
    /** A league's broadcast feed (broadcast-feed.ts): no driving aids drawn on the road, the race on the TV cameras */
    const broadcastFeed = isBroadcastFeed();
    // (never in a replay either: racing-line-shown.ts; the frame loop passes the replay's state, declared further down)
    const lineShown = (on: boolean, replaying = false) => racingLineShown({ on, broadcastFeed, phase: appPhaseNow, replaying });
    /** The last frame was a replay's: the frame that starts one takes the edge lines off, then the line is left alone */
    let lineReplayWas = false;
    builtCircuit.racingLineMesh.visible = lineShown(settings.racingLine);
    const styleLines = (style: PlayerSettings["racingLineStyle"]) => {
      builtCircuit.racingLine.setStyle(style);
      builtCircuit.trackEdges.setStyle({ length: style.length, warning: style.warning, colour: style.edgeColour });
    };
    styleLines(settings.racingLineStyle);
    /**
     * The braking guide the player is shown (the line's colours, the HUD's target speed and braking cue): the car's own,
     * following the grip and mass it has now while the option is on (live-braking-guide.ts). Advisory: nothing that
     * drives a car reads it (race control measures course cuts on the car's own guide)
     */
    const liveGuide = new LiveBrakingGuide();
    let shownGuide: BrakingGuide | null = null;
    /** The player's pit stops (pit/pit-stop.ts); a circuit without a pit lane has none */
    // The crew has the compounds of whichever car the player drives now
    const pitStop = new PitStopManager(track.pitLane ?? null, physics.tireCompound, () => carTyreCompounds(vehicleNow));
    /** The race's required stops were not made: called once per run, at the player's flag */
    let pitMissCalled = false;
    /** A room race: the player's own pit lane speeding calls (s), served at the flag with its other own penalties */
    let pitSpeedingS = 0;
    /** The player's box painted in the lane; it follows the box the race gives the player */
    let pitBoxVisual = pitStop.box ? createPitBoxVisual(pitStop.box) : null;
    let pitBoxShownIndex = pitStop.box?.index ?? -1;
    if (pitBoxVisual) scene.add(pitBoxVisual.group);
    /** The way into the player's box once the stop is called (pit-guide.ts), on its own setting; built on the first call */
    const pitGuide = createPitGuideVisual(track);
    scene.add(pitGuide.group);
    const pitGroundHit = createGroundHit();
    const seatPitBox = () => {
      const ground = physics.groundQuery;
      if (!pitBoxVisual || !ground) return;
      pitBoxVisual.seatOnGround((x, z) => (ground.query(x, z, (pitStop.box?.y ?? 0) + 4, pitGroundHit) ? pitGroundHit.height : null));
    };
    // A circuit raced under lights: its floodlit night (masts, lit tunnels, the model's glowing light sources),
    // or one whose own model has lamps (street lamps, light poles): they glow and light the ground round them
    let venueNight: VenueNightLighting | null = null;
    /** WebGL's nearest lamps as real lights on the cars (flood-lights.ts); Ultra lights them all instead */
    let floodLights: FloodLights | null = null;
    /** The circuit's video screens (circuit-screens.ts): set up once its model is in */
    let circuitScreens: CircuitScreens | null = null;
    const lampSpec = track.nightLighting ? null : circuitNightSpec(trackId);
    /**
     * WebGPU (Ultra): the night's material patches (the circuit lamps' map, the lamps' light on the cars, the other
     * cars' beams) go on at load on every session, day ones included. Put on later, the first rain or dusk patched
     * ~800 materials mid-session and rebuilt their pipelines (~45 on Monaco; on Windows each a WGSL -> HLSL -> DXC
     * compile); now it builds nothing. Their shaders skip the lamps' work while it is day (uniform-gated in
     * webgpu/world-patches.ts and webgpu/car-light.ts). WebGL keeps waiting for a session that can get dark: there the
     * floodlights are real lights, a cost on every lit pixel all day
     */
    const nightPatchesAtLoad = webgpuKit !== null;
    /**
     * The cars loaded with the circuit took the lamps' light before the probe grid's patch (ensureVenueNight runs
     * before buildProbeGrid): a car material made later (a per-car copy, a dash swapped in) takes the two in that same
     * order (patchCarsInOrder), or its program is not the one the warm-up built
     */
    let carLampsBeforeGrid = false;
    const nightPossible = () => nightPatchesAtLoad || canSessionGetDark(getTrackEnv().weather.conditions);
    /**
     * Sets the night lighting up once the circuit's model is in. A circuit with lamps of its own waits until its
     * session can get dark (but on WebGPU, nightPatchesAtLoad): the lighting costs a map, a texture read on every
     * circuit material and a shader compile of each, all wasted on a day that stays day
     */
    const ensureVenueNight = (root: THREE.Object3D) => {
      if (venueNight || disposed) return;
      if (!track.nightLighting && !(lampSpec && nightPossible())) return;
      const modelLamps = lampSpec ? applyCircuitNightLights(root, track, lampSpec) : [];
      const mode = lampSpec?.mode ?? "floodlit";
      // WebGL Medium / High: the nearest lamps as real lights on the cars (the count is fixed for the session)
      const startQuality = renderQuality(settings.graphics.quality);
      // (the owner's option `?lever-flood2=on`: High's two nearest lamps, shader-levers.ts)
      const floodCount = startQuality === "high" ? (leverOptIn("flood2") ? 2 : FLOOD.webglLightsHigh) : startQuality === "medium" ? FLOOD.webglLightsMedium : 0;
      const flood = !webgpuKit && nightLights === null && floodCount > 0 && !touchGraphics && lightingOn("flood");
      venueNight = createVenueNightLighting(root, track, track.nightLighting ?? {}, {
        mode,
        modelLamps,
        poolsSwitchable: nightLights !== null,
        poolHandoff: flood,
      });
      // The lamps' glow and glare points as sized sprites (WebGPU draws a point one pixel wide)
      webgpuKit?.pointsAsSprites(venueNight.group);
      if (flood) floodLights = createFloodLights(venueNight, floodCount);
      // `?profile`: the lamps on the cars, to switch on and off in one session (A/B frame times under the same load)
      if (profiling && floodLights) (window as unknown as { __lcFlood?: FloodLights }).__lcFlood = floodLights;
      nightLights?.setLamps(venueNight.lampLights);
      venueNight.setQuality(renderQuality(settings.graphics.quality));
      venueNight.setNight(nightShareOf(getTrackEnv().weather.sun.elevationDeg));
      scene.add(venueNight.group);
      if (mode === "floodlit") env.setFloodlitNight(venueNight.look);
      // the cars take the lamps' light too (car-lamp-light.ts): their materials compile for it now, not under a lamp
      if (mode === "lamps" || floodLights) {
        if (!probeGrid) carLampsBeforeGrid = true;
        prepareCarForLamps(carRig.root);
        visualFx.forEachRigRoot(prepareCarForLamps);
      }
    };
    // The other cars' headlights on the road (opponent-beams.ts): set up with the night, on every circuit
    let opponentBeams: OpponentBeams | null = null;
    const beamScratch: HeadlightBeam[] = [];
    /** The lamps a wet road could mirror this frame (wet-road-lamps.ts), reused frame to frame */
    const wetLampScratch: WetLamp[] = [];
    const ensureOpponentBeams = (root: THREE.Object3D) => {
      if (opponentBeams || disposed || !nightPossible()) return;
      opponentBeams = createOpponentBeams(root, MAX_BEAMS[settings.graphics.quality]);
    };
    // The grandstand crowd, the marshals and the camera flashes at night (crowds.ts): one draw in the main view
    let crowds: Crowds | null = null;
    // The marshal posts' flag panels (flag-panels.ts): what race control shows, at the posts it shows it at
    let flagPanels: FlagPanels | null = null;
    /**
     * The cars race control reads each frame, and the poses they are written into. A frame fills the pool's poses
     * again instead of building a new one per car: the flag posts read them within the call and keep nothing
     */
    const flagCarPoses: FlagCarPose[] = [];
    const flagCarPosePool: FlagCarPose[] = [];
    const blankFlagCarPose = (): FlagCarPose => ({ id: "", x: 0, z: 0, s: 0, speedMs: 0, vx: 0, vz: 0, racing: false, hazard: false });
    const crowdCars: THREE.Vector3[] = [];
    const crowdTier = (): CrowdTier => {
      const g = settings.graphics;
      if (g.quality === "low" || planNow?.shortScenery) return "off";
      if (g.quality === "ultra") return planNow?.crowds === false ? "high" : "ultra";
      return g.quality;
    };
    // Covered places (probe-grid.ts): Medium, High and Ultra off touch screens; `?light-probes=off` leaves it out. Its two
    // texture reads per lit pixel measured below the noise at 4K on WebGL High (29 Nov 2026), so Medium has it too
    let probeGrid: ProbeGrid | null = null;
    /** Bakes the grid again keeping what follows the sun (once: the grid asks, takeFollowRequest), or null */
    let followProbeSun: (() => void) | null = null;
    /** Cancels any in-flight probe prepare/bake when the player switches to Low mid-bake */
    let probeBakeGen = 0;
    let probeBakeState: "idle" | "baking" | "done" = "idle";
    let restartProbeBake: (() => void) | null = null;
    /**
     * The sky has had the session's conditions (the frame loop's first setConditions): before it the sun light still
     * points where the environment was built (a golden-hour sun), and a bake started then baked the bounce for that sun,
     * then baked the whole grid again for the real one as soon as it landed (a night circuit's second bake, its
     * main-thread slices running whenever the frames left idle time: after a car switch)
     */
    let skyConditionsSet = false;
    let probeCarSweep = 0;
    const probesOn = () => {
      const q = settings.graphics.quality;
      return q === "medium" || q === "high" || (q === "ultra" && planNow?.probes !== false);
    };
    /**
     * The cars take the grid's fill, lamps and bounce (their reflections are the live probe's). The patch changes a
     * material's shader, so it has to land before the material's first compile, or the material compiles twice (on
     * WebGPU, a car material's build is tens of ms, eleven opponents' worth at a race start): the cars are patched when
     * the grid is made, before the loading warm-up compiles them, and in the frame a car's tree gains a child (an
     * opponent, a model that swapped in), before it draws. A slow sweep catches a material swapped in place.
     */
    const carTreesWatched = new WeakSet<THREE.Object3D>();
    let carTreesChanged = true;
    /** The warm-up's stand-in model box (compileForComposer), under a parked rig while it compiles */
    let warmPlaceholder: THREE.Mesh | null = null;
    /** perCarCopiesMade() when the cars were last settled */
    let settledCopies = -1;
    const onCarChild = () => {
      carTreesChanged = true;
    };
    const patchCarsForProbes = (why: string) => {
      const grid = probeGrid;
      if (!grid) return;
      carTreesChanged = false;
      grid.timing.carSweeps++;
      let patched = 0;
      for (const carRoot of [carRig.root, visualFx.group]) {
        carRoot.traverse((obj) => {
          if (!carTreesWatched.has(obj)) {
            carTreesWatched.add(obj);
            obj.addEventListener("childadded", onCarChild);
          }
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (installProbeGrid(m, grid.uniforms, true)) patched++;
        });
      }
      if (patched > 0 && profiling) console.info(`[probes] ${patched} car materials patched (${why})`);
    };
    /** The cars take the circuit lamps' light (their materials are patched for it): set up as the warm-up does */
    const carsTakeLamps = () => nightPatchesAtLoad || venueNight?.mode === "lamps" || floodLights !== null;
    /** The grid's patch and the lamps' light on the cars under `roots`, in the order the circuit's own cars took them */
    const patchCarsInOrder = (why: string, roots: readonly THREE.Object3D[]) => {
      const lamps = carsTakeLamps();
      if (lamps && carLampsBeforeGrid) for (const r of roots) prepareCarForLamps(r);
      patchCarsForProbes(why);
      if (lamps && !carLampsBeforeGrid) for (const r of roots) prepareCarForLamps(r);
    };
    /**
     * A car raced from the grid (a rig built or handed out, a model attached, a per-car copy of a material made) takes
     * its patches in the frame it changes, before it draws, in the warm-up's order: its lamps' copies, the dirt, then
     * the grid and the lamps' light in the order the circuit's own cars took them (patchCarsInOrder). Left to the frames, each came with its own scan (the dirt's each second, the lamps' each
     * second, the grid's every 30 frames) in whatever order they fell, and each order is a program of its own: the
     * warm-up's were not the race's, and the cars built theirs in the first laps. The parked rigs (the warm-up's, a
     * car's spare look) too: the grid's sweep below reaches them as well, and before their dirt it put its patch first
     */
    const settleCars = (why: string) => {
      carTreesChanged = false;
      settledCopies = perCarCopiesMade();
      const roots: THREE.Object3D[] = [];
      visualFx.forEachRacingRigRoot((r) => roots.push(r));
      for (const carRoot of [carRig.root, visualFx.group]) {
        carRoot.traverse((obj) => {
          if (carTreesWatched.has(obj)) return;
          carTreesWatched.add(obj);
          obj.addEventListener("childadded", onCarChild);
        });
      }
      for (const r of roots) prepareHeadlightMaterialsUnder(r);
      for (const r of roots) prepareCarSurfaceNow(r);
      // the player's car too: its lamps' copies made in the race (a car extension's headlights remade) took the grid's
      // patch here and the lamps' light a frame later, an order the warm-up never built
      patchCarsInOrder(why, [carRig.root, ...roots]);
    };
    const buildProbeGrid = (root: THREE.Object3D) => {
      const q = settings.graphics.quality;
      if (disposed || touchGraphics || bareRequested() || !lightingOn("probes") || q === "low") return;
      if (probeGrid) {
        if (probeBakeState === "idle") restartProbeBake?.();
        return;
      }
      const lines: CorridorLine[] = [];
      const xyz: number[] = [];
      const hw: number[] = [];
      for (const p of track.samples) {
        xyz.push(p.position.x, p.position.y, p.position.z);
        hw.push((p.width ?? 12) / 2);
      }
      lines.push({ xyz, halfWidth: hw, marginM: PROBES.marginM });
      const pit = track.pitLane;
      if (pit) {
        const pxyz: number[] = [];
        for (let i = 0; i < pit.px.length; i++) pxyz.push(pit.px[i], pit.py[i], pit.pz[i]);
        lines.push({ xyz: pxyz, halfWidth: 6, marginM: PROBES.pitMarginM });
      }
      const grid = new ProbeGrid(lines);
      probeGrid = grid;
      const seen = new Set<THREE.Material>();
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if (seen.has(m)) continue;
          seen.add(m);
          installProbeGrid(m, grid.uniforms);
        }
      });
      patchCarsForProbes("grid made");
      const groundHit = createGroundHit();
      const query = physics.groundQuery;
      const groundAt = (x: number, z: number, nearY: number) => (query?.query(x, z, nearY + 6, groundHit) ? groundHit.height : null);
      // Gathered on this thread in idle slices (the model's triangles, the ground under each probe), baked on a worker.
      // `follow`: the bake's record is kept (the worker stays) to bake the sun's bounce again as the sun moves: with
      // the clock running, or once the sun has moved after a bake without it (takeFollowRequest; the bake runs again,
      // its bounce crossfaded in). Kept, it holds the circuit's triangles and their index (tens of MB on a big circuit)
      const bake = (follow: boolean) => {
        const myGen = ++probeBakeGen;
        probeBakeState = "baking";
        const prepare = grid.prepareSteps([root], groundAt);
        const started = performance.now();
        const report = () => {
          if (disposed || myGen !== probeBakeGen) return;
          probeBakeState = "done";
          grid.timing.bakeMs = performance.now() - started;
          const st = grid.stats;
          console.info(
            `[probes] ${grid.layout.nx}x${grid.layout.nz} @ ${grid.layout.cellM.toFixed(1)} m: ${st?.probed} probes, ${st?.covered} covered, ${st?.rays} rays; ` +
              `${grid.timing.slices} main-thread slices (longest ${grid.timing.maxSliceMs.toFixed(1)} ms), worker ${(grid.timing.workerMs / 1000).toFixed(1)} s, ready after ${(grid.timing.bakeMs / 1000).toFixed(1)} s`
          );
        };
        let fallback: Generator<"build" | "bake", unknown, void> | null = null;
        const slice = (deadline?: IdleDeadline) => {
          if (disposed || myGen !== probeBakeGen || settings.graphics.quality === "low") return;
          const driving = appPhaseNow === "driving";
          const idleMs = deadline?.timeRemaining() ?? 8;
          if (!driving || idleMs >= 3) {
            const t0 = performance.now();
            const until = t0 + (driving ? Math.min(idleMs, PROBES.sliceMs) : Math.max(4, Math.min(PROBES.loadingSliceMs, idleMs)));
            startupMonitor?.begin();
            try {
              if (fallback) {
                let r: IteratorResult<unknown, unknown>;
                do r = fallback.next();
                while (!r.done && performance.now() < until);
                if (r.done) {
                  report();
                  return;
                }
              } else {
                let r: IteratorResult<void, ProbeBakeJob>;
                do r = prepare.next();
                while (!r.done && performance.now() < until);
                if (r.done) {
                  const job = r.value;
                  // Spawn the worker on its own idle tick (never at the tail of an already-spent prepare slice)
                  const start = () => {
                    if (disposed || myGen !== probeBakeGen || settings.graphics.quality === "low") return;
                    if (!skyConditionsSet) {
                      scheduleSessionIdle(start);
                      return;
                    }
                    grid.bakeInWorker(job, env.sunLight.position.clone().normalize(), follow).then(report, (e) => {
                      if (disposed || myGen !== probeBakeGen || settings.graphics.quality === "low") return;
                      // No module worker here: the whole bake on this thread, in idle slices
                      console.warn("[probes] worker bake failed, baking on the main thread", e);
                      fallback = grid.bakeSteps([root], env.sunLight.position.clone().normalize(), groundAt, follow);
                      scheduleSessionIdle(slice);
                    });
                  };
                  scheduleSessionIdle(start);
                  return;
                }
              }
            } finally {
              grid.timing.slices++;
              grid.timing.maxSliceMs = Math.max(grid.timing.maxSliceMs, performance.now() - t0);
              startupMonitor?.end("idle");
            }
          }
          scheduleSessionIdle(slice, 16, driving ? null : 500);
        };
        scheduleSessionIdle(slice);
      };
      restartProbeBake = () => bake(getTrackEnv().weather.conditions.timeScale > 0);
      restartProbeBake();
      followProbeSun = () => bake(true);
      if (profiling) (window as unknown as { __lcProbes?: unknown }).__lcProbes = grid;
    };
    const lampLight = new THREE.Color();
    const lightOpponentByLamps = (root: THREE.Object3D) => {
      if (venueNight) lightCarByLamps(root, venueNight.lightAt(root.position.x, root.position.z, lampLight), performance.now());
    };
    const noLampLight = new THREE.Color(0, 0, 0);
    const darkOpponentForLamps = (root: THREE.Object3D) => lightCarByLamps(root, noLampLight, performance.now());
    // Track_Collider_Road / surface colliders and Track_Collider_Wall_* barriers for the f12026-car
    void builtCircuit.trackRoot.then((root) => {
      if (disposed) return;
      noteLoadStep("circuit in: the session takes it on");
      trackRoot = root;
      depthPrepass?.setRoot(root);
      // A circuit baked with occlusion (scripts/tracks/bake-ao.mjs) draws it; one without draws as before
      if (lightingOn("bakedao") && installVertexOcclusion([root], BAKED_AO.directShare)) console.info("[light] baked occlusion on the circuit");
      ensureVenueNight(root);
      ensureOpponentBeams(root);
      // before the shader warm-up: the screens' materials compile for their video texture
      circuitScreens = attachCircuitScreens(root, trackId, { quality: settings.graphics.quality, stillsOnly: touchGraphics });
      physics.attachTrackRoot?.(root);
      // After the attach: the probes stand on the colliders' ground
      buildProbeGrid(root);
      // Ultra on WebGPU: the trackside grass, planted on the colliders' grass near the camera as it goes
      const groundForGrass = physics.groundQuery;
      if (webgpuKit && GrassEdge.available() && settings.graphics.quality === "ultra" && !touchGraphics && !bareRequested() && groundForGrass?.stateless === true) {
        grassEdge = new GrassEdge(track, groundForGrass);
        grassEdge.takeColourFrom(root);
        // The verge's texture where the rays met it, read on the GPU (the blades keep a first guess until it lands)
        void grassEdge.measureColour(renderer as unknown as GpuReadback).catch((e) => console.warn("[grass] colour not measured", e));
        grassEdge.setEnabled(grassWanted);
        scene.add(grassEdge.group);
        if (profiling) (window as unknown as { __lcGrass?: unknown }).__lcGrass = grassEdge;
      }
      // After the attach: the marshals without posts stand on the colliders' ground
      if (!bareRequested() && crowdsRequested()) {
        crowds = createCrowds(root, track, physics.groundQuery ?? null, trackId.length * 7919 + trackId.charCodeAt(0));
        if (crowds) {
          crowds.setTier(crowdTier());
          scene.add(crowds.mesh);
          if (profiling) (window as unknown as { __lcCrowds?: unknown }).__lcCrowds = crowds.survey;
        }
      }
      if (!bareRequested() && flagPanelsRequested()) {
        flagPanels = createFlagPanels(root, track, physics.groundQuery ?? null);
        if (flagPanels) {
          scene.add(flagPanels.group);
          staticShadowRoots.add(flagPanels.group);
          if (profiling) (window as unknown as { __lcFlagPanels?: unknown }).__lcFlagPanels = flagPanels.survey;
        }
      }
      // Ultra on WebGPU: signs, marker boards and vests shine back in the headlights (`?ultra-retro=off` leaves it out)
      if (webgpuKit && settings.graphics.quality === "ultra" && presetPlan("ultra", 1).retro) {
        const retro = applyRetroreflection(root);
        if (profiling) console.info(`[retro] ${retro.length} materials: ${retro.join(", ")}`);
      }
      // Ultra on WebGPU: the circuit's materials take the TV cameras' see-through (switched by the rung, per frame)
      // (`?ultra-dither=off` leaves the patch out, so the A/B measures its standing cost too)
      if (webgpuKit && settings.graphics.quality === "ultra" && presetPlan("ultra", 1).dither) {
        const seen = new Set<THREE.Material>();
        root.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            if (seen.has(m)) continue;
            seen.add(m);
            applyNodePatch("occlusion-dither", m);
          }
        });
      }
      aiFieldOf(raceNow())?.attachTrackRoot(root);
      aiFieldSpare?.field.attachTrackRoot(root);
      for (const peer of sparePeers?.cars ?? []) peer.attachTrackRoot?.(root);
      // Move broadcast cameras that would film the inside of a grandstand: about a second of raycasts on a scan,
      // spread over idle slices so neither the loading screen nor the menus freeze (until done, the TV view uses
      // the stations as built)
      const occlusion = cameraRig.occlusionSteps(root);
      const occlusionSlice = (deadline?: IdleDeadline) => {
        if (disposed) return;
        // On track only true idle time counts: a slice the browser forces after its timeout would be a hitch
        const driving = appPhaseNow === "driving";
        const idleMs = deadline?.timeRemaining() ?? 8;
        if (!driving || idleMs >= 3) {
          const until = performance.now() + (driving ? Math.min(idleMs, 6) : Math.max(4, Math.min(12, idleMs)));
          startupMonitor?.begin();
          try {
            do {
              if (occlusion.next().done) return;
            } while (performance.now() < until);
          } finally {
            startupMonitor?.end("idle");
          }
        }
        scheduleSessionIdle(occlusionSlice, 16, driving ? null : 500);
      };
      scheduleSessionIdle(occlusionSlice);
      const ground = trackColliders(root).ground;
      if (ground) builtCircuit.seatRacingLine(ground);
      seatPitBox();
    });

    /**
     * The 3D car: a ported car's own GLB on the generic rig, else the vehicle model's own car
     */
    // The body follows the car's registry model, not `carPhysics`: a ported F1 car switched to the LC26 physics
    // keeps the geometry it was fitted to
    const rigModel = (car: CarId) => vehicleModelSpec(carById(car).physics);
    /** The livery the player picked for a car with its own (null: the paint its model was made in) */
    const skinFor = (car: CarId): PortedSkin | null => portedSkinFor(car, carSkinFor(car));
    // The body the player's rig was built with when its livery brings its own (a team's car of a season)
    let carRigBody: string | null = null;
    const createCarRig = (car: CarId): SimCarRig => {
      const def = carById(car);
      const model = rigModel(car);
      carRigBody = skinFor(car)?.modelUrl ?? null;
      const rig = def.modelUrl
        ? createPortedCarRig({
            url: def.modelUrl,
            chassis: model.rigConfig.chassis,
            // the rim on screen turns with the player's own (its lock is the player's when they set one)
            steerLockDeg: carWheelLockDeg(def.physics, settings.wheel.steerLockPerCar) / 2,
            floor: staticFloorOf(model.rigConfig),
            // every GT3 uses the AMG GT3's onboard and chase views, framed on its own steering wheel and front axle;
            // LC-LMDH uses an opened-up cockpit anchor clear of its low carbon roof visor
            cameraAnchors: model.gt3Cockpit ? gt3RigCameraAnchors : car === "lc-lmdh" ? lcLmdhCameraAnchors : undefined,
            // F1 cars from 2018 on wear the 2026 Pirelli sidewall (the SF71H on its 13" tyres too; the models' own are poor)
            pirelliSidewall: def.classId === "f1" && def.year >= 2018,
            // Closed-wheel racing cars wear sagatron918's GT sidewall packs (optional `?tyres=<brand>` override for testing)
            gtSidewall:
              def.classId === "f1" || def.classId === "fs" || def.classId === "road"
                ? null
                : (resolveGtTyreBrand(typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tyres") : null) ??
                  defaultGtTyreBrand(def.id, def.classId)),
            skin: skinFor(car),
            // WebGL: the rigid bodywork casts through one twin per face side (skipped on Low where sun shadows are off)
            shadowTwin: !prepared && settings.graphics.quality !== "low",
            // Its own wiper is swept by the windscreen pass, not turned by a guess of the extension's
            ownWiper: carHasOwnWiper(car),
          })
        : model.gt3Cockpit
          ? createGt3CarRig()
          : createF1Car2026(
              livery,
              physics.tireCompound,
              def.physics === "lc25" ? LC25_MODEL_URL : LC26_MODEL_URL,
              // WebGL: the model's rigid bodywork casts through a simplified twin, as a ported car's
              { ...(def.physics === "lc25" ? { chassis: model.rigConfig.chassis } : {}), shadowTwin: !prepared && settings.graphics.quality !== "low" }
            );
      rig.setLivery(livery);
      rig.setTireCompound(physics.tireCompound);
      reflectionProbe.track(rig.root);
      addContactShadow(rig.root, def.physics);
      scene.add(rig.root);
      depthPrepass?.setCar(rig.root);
      // (the owner's option `?lever-floodplayer=on`: the floodlights light this car alone)
      floodPlayerOnly.root = rig.root;
      return rig;
    };
    let carRig = createCarRig(carIdNow);
    let carRigCar: CarId = carIdNow;
    // The showroom opened the car's doors and bonnet: they shut again once the title screen is left
    let showroomPanels = false;
    this.setCarPanels = (open) => {
      const fx = carRig.getExtFx?.();
      if (!fx || appPhaseNow !== "title") return;
      setPanels(fx, open);
      showroomPanels = open;
    };
    const initialHeadlightConditions = canSessionGetDark(getTrackEnv().weather.conditions)
      ? getTrackEnv().weather.conditions
      : settings.conditions;
    let headlightMode: HeadlightMode = "auto";
    // (a car without headlights, an F1 car, has no beam to build)
    /**
     * Ultra's shaped, shadowed headlight (the plan's `beams`): one merged spot from the kit, for a session that starts
     * with it. The rung switches its shadow off and keeps the light (another light would rebuild every lit material)
     */
    let beamsSession: boolean | null = null;
    const shapedBeams = () => beamsSession === true;
    /**
     * WebGPU: the shaped headlight's spot, one per session, made once Ultra's first plan wants the beams on a session
     * that can get dark, whatever the car. three keys every lit material's shaders on the scene's lights by identity
     * (each light's id, its shadow): a spot made with a car and dropped with it rebuilt every lit material of the
     * circuit on the draw path when a car with headlights came in or left (seconds of frozen page on a switch to a GT3
     * from an F1 car at night). So it lives outside the car, in a holder that follows the player's chassis, kept dark
     * (its shadow not drawn) under a car without headlights, and every view of the scene has it: the reflection probe
     * and the mirrors, which leave the car out, see the same lights as the main view and share its shaders
     */
    let headlightSlot: THREE.SpotLight | null = null;
    const headlightHost = new THREE.Group();
    headlightHost.name = "PlayerHeadlightSpot";
    headlightHost.matrixAutoUpdate = false;
    const followChassis = () => {
      const chassis = carRig.chassisGroup;
      chassis.updateWorldMatrix(true, false);
      headlightHost.matrixWorld.copy(chassis.matrixWorld);
    };
    headlightHost.updateMatrixWorld = function (this: THREE.Group) {
      followChassis();
      for (const child of this.children) child.updateMatrixWorld(true);
    };
    headlightHost.updateWorldMatrix = function (this: THREE.Group, _updateParents: boolean, updateChildren: boolean) {
      followChassis();
      if (updateChildren) for (const child of this.children) child.updateWorldMatrix(false, true);
    };
    /** The session's spot for the shaped beam (made by the first call), set to the car's profile */
    const takeHeadlightSlot = (p: HeadlightSpotParams): THREE.SpotLight => {
      if (!headlightSlot) {
        headlightSlot = webgpuKit!.makeShapedHeadlight(p);
        headlightSlot.shadow.autoUpdate = false;
        // Off-screen views (the probe, the mirrors) see it too: they reuse the shadow the main view drew
        heldShadows.add(headlightSlot.shadow);
        if (!headlightHost.parent) scene.add(headlightHost);
      }
      const spot = headlightSlot;
      spot.color.set(p.color);
      spot.intensity = p.intensity;
      spot.distance = p.distance;
      spot.angle = p.angle;
      spot.penumbra = p.penumbra;
      spot.decay = p.decay;
      spot.shadow.camera.far = p.distance;
      spot.shadow.camera.updateProjectionMatrix();
      return spot;
    };
    /** The session's shaped spot while it draws a shadow, for the car precompiles' shadow passes (pass-precompile.ts) */
    const headlightShadowLights = (): THREE.Light[] => (headlightSlot?.castShadow ? [headlightSlot] : []);
    /** Makes the session's spot now, dark, before anything lit compiles so manual daytime toggles never rebuild pipelines */
    const ensureHeadlightSlot = () => {
      if (headlightSlot || !webgpuKit || !shapedBeams()) return;
      const spot = takeHeadlightSlot({ color: 0xffffff, intensity: 0, distance: 100, angle: 0.6, penumbra: 0.7, decay: HEADLIGHT_BEAM_DECAY });
      headlightHost.add(spot, spot.target);
    };
    const desiredHeadlightSpots = (): HeadlightSpotCount => {
      const n = carHasHeadlights(carRigCar)
        ? headlightSpotCountFor(getTrackEnv().weather.conditions, settings.graphics.quality, headlightMode === "on", touchGraphics)
        : 0;
      return n > 0 && shapedBeams() ? 1 : n;
    };
    /**
     * WebGL: the spots live in the holder too (hostAllSpots), counted but dark in the views that leave the car out (the
     * probe, the mirrors: offscreen-lights.ts). three's WebGL programs are keyed on the light counts: a view without
     * the car's spots compiled every lit material of the circuit and the cars once more (140 programs at a night start:
     * over half a minute of a Windows Firefox load, which has no parallel compile)
     */
    const hostSpots = !prepared;
    if (hostSpots) scene.add(headlightHost);
    /** The headlights' spots as the plan wants them (the kit's shaped one on Ultra), its shadow held by off-screen views */
    const makeHeadlights = (car: CarId, spotCount: HeadlightSpotCount): CarHeadlights => {
      const made = new CarHeadlights(car, {
        spotCount,
        spotFactory: spotCount === 1 && shapedBeams() ? takeHeadlightSlot : undefined,
        spotHost: headlightHost,
        hostAllSpots: hostSpots,
        shapeSpot: webgpuKit?.shapeHeadlightSpot,
      });
      made.group.traverse((o) => {
        const light = o as THREE.SpotLight;
        if (light.isSpotLight && light.castShadow) heldShadows.add(light.shadow);
      });
      if (hostSpots) for (const spot of made.spotLights) darkOffscreen(spot);
      return made;
    };
    const dropHeadlights = (h: CarHeadlights) => {
      h.group.traverse((o) => {
        const light = o as THREE.SpotLight;
        // (the session's own spot stays held: it outlives the car)
        if (light.isSpotLight && light !== headlightSlot) heldShadows.delete(light.shadow);
      });
      for (const spot of h.spotLights) forgetOffscreen(spot);
      h.dispose();
    };
    let carHeadlights = new CarHeadlights(carIdNow, {
      spotCount: headlightSpotCountFor(initialHeadlightConditions, settings.graphics.quality, false, touchGraphics),
      spotHost: headlightHost,
      hostAllSpots: hostSpots,
      shapeSpot: webgpuKit?.shapeHeadlightSpot,
    });
    if (hostSpots) for (const spot of carHeadlights.spotLights) darkOffscreen(spot);
    /**
     * WebGL: dark spots in the holder making up what the car's own headlights lack (an F1 car has none) for the count
     * the session's conditions want. The light counts are in every lit program: a night session started in an F1 car
     * compiled the circuit for no spots, and a switch to a GT3 linked every lit program again on its first frames (259
     * programs, an 8 s freeze here, 7 s on the owner's PC; Firefox for longer). Kept for any car, as WebGPU's session
     * spot is
     */
    const darkSpots: THREE.SpotLight[] = [];
    const fillDarkSpots = (conditions: SessionConditions) => {
      // (not on phones and tablets: a dark spot still costs every lit pixel its light, and they rarely switch cars)
      if (!hostSpots || touchGraphics) return;
      const want = headlightSpotCountFor(conditions, settings.graphics.quality, headlightMode === "on");
      const missing = Math.max(0, want - carHeadlights.spotCount);
      while (darkSpots.length > missing) {
        const spot = darkSpots.pop()!;
        forgetOffscreen(spot);
        spot.removeFromParent();
        spot.target.removeFromParent();
        spot.dispose();
      }
      while (darkSpots.length < missing) {
        const spot = new THREE.SpotLight(0xffffff, 0, 100, 0.6, 0.5, HEADLIGHT_BEAM_DECAY);
        spot.castShadow = false;
        spot.target.position.set(0, 0, 10);
        headlightHost.add(spot, spot.target);
        darkSpots.push(spot);
      }
    };
    fillDarkSpots(initialHeadlightConditions);
    carHeadlights.attach(carRig.chassisGroup);
    let extFxHeadlightsFor: object | null = null;
    const syncHeadlightSpots = () => {
      const wanted = desiredHeadlightSpots();
      if (wanted !== carHeadlights.spotCount || (wanted === 1 && carHeadlights.shaped !== shapedBeams())) {
        dropHeadlights(carHeadlights);
        carHeadlights = makeHeadlights(carRigCar, wanted);
        carHeadlights.attach(carRig.chassisGroup);
        // The new lamps take the car's extension lamp placements on the next frame
        extFxHeadlightsFor = null;
      }
      fillDarkSpots(getTrackEnv().weather.conditions);
    };
    // A livery with an engine of its own (an F1 2007 team's) is heard at once
    let liverySound = soundFor(carIdNow);
    // A livery picked in the menus goes onto the car at once; one on another body builds the car again, as another
    // car would be (its cockpit extras belong to the old body)
    const unsubscribeCarSkins = subscribeCarSkins(() => {
      const heard = soundFor(carIdNow);
      if (heard !== liverySound) {
        liverySound = heard;
        prefetchSoundBank(heard.assetDir);
        audio?.setCar(heard);
      }
      const next = skinFor(carRigCar);
      if ((next?.modelUrl ?? null) !== carRigBody) swapCarRig(carRigCar, true);
      else void carRig.setSkin?.(next);
    });
    /**
     * The car that was on screen when another was picked on the title screen: kept in the scene as it stood, the new
     * one hidden, until the new model is in (car-swap-hold.ts). Never more than this one beside the session's own
     */
    let outgoingRig: { rig: SimCarRig; untilMs: number } | null = null;
    /**
     * The page's "Preparing car" cover over the showroom, where the old car could not be kept (light car memory,
     * WebGPU): wanted from the switch, `shown` once it has taken long enough to be worth a cover
     */
    let showroomCarCover: { fromMs: number; untilMs: number; shown: boolean } | null = null;
    /**
     * The kept car goes and the new one takes its place, once its model is in (or the title was left, or it never came;
     * `force`: the session ends). Called before a frame's draw is decided: the new car is watched from here, its first
     * look queues its compile and holds the picture, which is still the old car's
     */
    const releaseOutgoingCar = (nowMs: number, force = false) => {
      const out = outgoingRig;
      if (!out) return;
      if (!force && !outgoingCarReleased({ modelIn: carRig.getCameraAnchors() !== null, phase: appPhaseNow, nowMs, untilMs: out.untilMs })) return;
      outgoingRig = null;
      out.rig.dispose();
      disposeTree(out.rig.root);
      out.rig.root.removeFromParent();
      if (force) return;
      carRig.root.visible = true;
      const now = performance.now();
      carModelWatch = { rig: carRig, meshes: -1, untilMs: now + CAR_MODEL_WATCH_MS, endMs: now + 3 * CAR_MODEL_WATCH_MS, modelByMs: now + CAR_MODEL_WAIT_MS, compiles: 0 };
    };
    const swapCarRig = (car: CarId, rebuild = false) => {
      if (car === carRigCar && !rebuild) return;
      const switchT0 = performance.now();
      const fromCar = carRigCar;
      // The cockpit extras belong to the old body
      wheelDisplay?.dispose();
      wheelDisplay = null;
      wingMirrors?.dispose();
      wingMirrors = null;
      plainMirrors?.dispose();
      plainMirrors = null;
      lc26ExtrasFor = null;
      portedMirrorsFor = null;
      gt3Dash?.dispose();
      gt3Dash = null;
      portedDash?.dispose();
      portedDash = null;
      dropHeadlights(carHeadlights);
      reflectionProbe.untrack(carRig.root);
      // On the title screen the car on screen stays up until the new one's model is in (car-swap-hold.ts); a car
      // picked while another is still loading replaces that one, which was never shown
      const keepNow = keepsOutgoingCar({ phase: appPhaseNow, lightMemory: lightCarMemory(), webgpu: prepared !== null, modelShown: carRig.getCameraAnchors() !== null });
      if (switchDisposes(outgoingRig !== null, keepNow) === "current") {
        carRig.dispose();
        // Free the old car's GPU memory: switching cars otherwise stacks every model's textures on the GPU
        disposeTree(carRig.root);
      } else {
        outgoingRig = { rig: carRig, untilMs: switchT0 + CAR_MODEL_WAIT_MS };
      }
      livery = resolveLivery(settings.liveryId, settings.customLivery, car);
      carRig = createCarRig(car);
      carRigCar = car;
      showroomPanels = false;
      carHeadlights = makeHeadlights(car, desiredHeadlightSpots());
      carHeadlights.attach(carRig.chassisGroup);
      fillDarkSpots(getTrackEnv().weather.conditions);
      extFxHeadlightsFor = null;
      // A different model for the opponents and the ghost: build and compile them now, not at the next race start
      const builtMs = performance.now() - switchT0;
      void visualFx.prewarm(carPhysics(car)).then(() => {
        if (disposed) return;
        const prewarmedMs = performance.now() - switchT0;
        void compileForComposer(visualFx.group).finally(() => {
          visualFx.hidePrewarmed();
          endPoolWarmUp();
          console.info(
            `[gpu] car switch ${fromCar} -> ${car}: rig built ${builtMs.toFixed(0)} ms, opponents' model in after ${prewarmedMs.toFixed(0)} ms, its compile done after ${(performance.now() - switchT0).toFixed(0)} ms`
          );
        });
      });
      // WebGPU: the model lands later (its file, then its parts), often after that compile: its pipelines were made on
      // the draw path then, the frame waiting for each (87 of 92 on a first switch to the GT3)
      if (prepared) {
        mirrorsAfterSwitch = true;
        liveMirrorsFrame = null;
      }
      if (outgoingRig) {
        carRig.root.visible = false;
        carModelWatch = null;
        // (hidden, and not watched for compiles, until the two change places: releaseOutgoingCar)
      } else {
        const now = performance.now();
        // (-1: the first look always precompiles it: a model from the cache is in at once, and no change shows then)
        carModelWatch = { rig: carRig, meshes: -1, untilMs: now + CAR_MODEL_WATCH_MS, endMs: now + 3 * CAR_MODEL_WATCH_MS, modelByMs: now + CAR_MODEL_WAIT_MS, compiles: 0 };
      }
      // Where the old car could not stay (light car memory, WebGPU), the page's cover goes up over the showroom until a
      // frame has drawn the new one (after a moment: the frame loop shows it)
      if (showroomCarCoverOn({ phase: appPhaseNow, lightMemory: lightCarMemory(), webgpu: prepared !== null })) {
        // (a cover already up from the switch before stays up)
        showroomCarCover = { fromMs: switchT0, untilMs: switchT0 + CAR_MODEL_WAIT_MS, shown: showroomCarCover?.shown ?? false };
      }
    };
    /**
     * WebGPU, after a car switch: the new car's meshes and materials checked each frame until the model has been in
     * for a while. When they change (a part comes in, a livery or a tyre swaps a material), that frame is not drawn and
     * the car alone is precompiled for the scene pass (its lights from the scene), Ultra's OIT pass and the sun's
     * shadow, so its pipelines are made by the queue, asynchronously, while the picture holds
     */
    let carModelWatch: { rig: SimCarRig; meshes: number; untilMs: number; endMs: number; modelByMs: number; compiles: number } | null = null;
    /** Precompiles one car switch may queue: a car whose materials kept changing must not hold the picture for long */
    const CAR_MODEL_MAX_COMPILES = 6;
    /** The car's meshes and the materials they wear, as one number: it moves when a part or a material comes in */
    const meshCount = (root: THREE.Object3D) => {
      let n = 0;
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        n += 1_000_003;
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) n += m.id;
      });
      return n;
    };
    /**
     * WebGL, a car come in after a switch: its programs compiled (and its textures put on the GPU) before a frame draws
     * it, the picture held meanwhile. Drawn first, every new program linked in the frame (60 at a switch to the GT3,
     * with its textures: seconds of frozen page on a Windows PC, much longer on Firefox). With parallel compile, three's
     * compileAsync; without (Firefox), in frame-sized pieces (compile-slices.ts). The sun's shadow takes its casters
     */
    let glCarCompile: Promise<void> | null = null;
    let stopGlCarCompileWatchdog: (() => void) | null = null;
    /**
     * Shown once the drive is under way with the car's compile still going (Drive pressed meanwhile): the cover and the
     * pause, as the lights' compile has them, rather than a held picture with the car moving under it
     */
    let glCarCover: () => void = () => {};
    const compileCarModelGl = (root: THREE.Object3D) => {
      const t0 = performance.now();
      let covered: { pausedHere: boolean } | null = null;
      glCarCover = () => {
        if (covered || appPhaseNow !== "driving") return;
        const pausedHere = !this.snapshot.paused && raceNow().kind !== "mp";
        if (pausedHere) this.togglePause();
        this.publish({ preparingCar: true });
        covered = { pausedHere };
      };
      let lastProgressMs = t0;
      const target = postFx.composer.inputBuffer;
      const stop = () => disposed || gpuLost || carRig.root !== root;
      const all = (camera as THREE.Object3D).clone(false) as typeof camera;
      all.layers.enableAll();
      const viewCompile = (): Promise<unknown> => {
        if (!hasParallelCompile(renderer)) return compileView(renderer, scene, all, { target, stop, only: root, progress: () => void (lastProgressMs = performance.now()) });
        const prev = renderer.getRenderTarget();
        renderer.setRenderTarget(target);
        try {
          return renderer.compileAsync(root, all, scene);
        } finally {
          renderer.setRenderTarget(prev);
        }
      };
      const textures = new Set<THREE.Texture>();
      root.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) for (const v of Object.values(m)) if (v instanceof THREE.Texture) textures.add(v);
      });
      let programs = renderer.info.programs?.length ?? 0;
      // One that stops getting anywhere is given up on (the frames compile what is left)
      stopGlCarCompileWatchdog?.();
      const watchdog = createCompileWatchdog(() => disposed, () => lastProgressMs, RELIGHT_GIVE_UP_MS);
      stopGlCarCompileWatchdog = watchdog.stop;
      const work = viewCompile()
        .then(() => (stop() ? undefined : compileShadowCasters(renderer, scene, all, { target, stop, only: root, progress: () => void (lastProgressMs = performance.now()) }, shadowDepthKeep)))
        .then(async () => {
          programs = (renderer.info.programs?.length ?? 0) - programs;
          // Its textures a few at a time, a frame between (each upload is the page's own time)
          let n = 0;
          for (const tex of textures) {
            if (stop()) return;
            renderer.initTexture(tex);
            lastProgressMs = performance.now();
            if (++n % 4 === 0) await afterPaint();
          }
        });
      glCarCompile = Promise.race([work, watchdog.promise])
        .catch((err) => {
          if (!disposed) console.warn("[gpu] the car's precompile failed (its first frames compile it)", err);
        })
        .finally(() => {
          watchdog.stop();
          if (stopGlCarCompileWatchdog === watchdog.stop) stopGlCarCompileWatchdog = null;
          glCarCompile = null;
          glCarCover = () => {};
          if (covered && !disposed) {
            this.publish({ preparingCar: false });
            if (covered.pausedHere && this.snapshot.paused && appPhaseNow === "driving") this.togglePause();
          }
          console.info(`[gpu] car model compiled: ${(performance.now() - t0).toFixed(0)} ms, ${programs} programs, ${textures.size} textures`);
        });
    };
    /** True when this frame must not draw: the watched car gained meshes and its precompile is queued */
    const precompileCarModel = (nowMs: number): boolean => {
      // WebGL: the picture holds while the car's programs compile (glCarCompile), behind a cover once driving
      if (glCarCompile) {
        glCarCover();
        return true;
      }
      const w = carModelWatch;
      if (!w) return false;
      if (w.rig !== carRig || disposed || gpuLost || w.compiles >= CAR_MODEL_MAX_COMPILES) {
        carModelWatch = null;
        return false;
      }
      // Looked at only while the queue is idle: the opponents' new model compiles first (swapCarRig) and can hold the
      // queue past the watch, so a change found late is still compiled; the watch ends on a look that finds none
      const n = meshCount(carRig.root);
      if (n === w.meshes) {
        // (not before its model is in: on a loaded PC it came after the watch, and its first frames built its pipelines)
        if (nowMs > w.untilMs && (w.rig.getCameraAnchors() !== null || nowMs > w.modelByMs)) {
          carModelWatch = null;
          console.info(`[gpu] car model watch over: ${w.compiles} precompile(s) of its parts queued`);
        }
        return false;
      }
      w.meshes = n;
      w.compiles++;
      // Its parts may come over a few frames (the body, the wheels, a livery): watched a while longer
      w.untilMs = Math.max(Math.min(w.endMs, nowMs + CAR_MODEL_WATCH_MS), nowMs + 1000);
      scene.updateMatrixWorld();
      reflectionProbe.applyNow(scene.environmentIntensity);
      // Its lamps' lens copies made now (made by the first switch of its headlights otherwise, and compiled there)
      prepareHeadlightMaterialsUnder(carRig.root);
      patchCarsInOrder("car model", [carRig.root]);
      if (!prepared) {
        compileCarModelGl(carRig.root);
        return true;
      }
      const target = postFx.composer.inputBuffer as THREE.RenderTarget | null;
      // (a new car's see-through parts: Ultra's transparency rung is built again after it, prebuildSeeThrough)
      seeThroughEpoch++;
      // Each waits its turn in the queue: one whose car has been switched away from by then is skipped
      const root = carRig.root;
      const stale = () => disposed || gpuLost || carRig.root !== root;
      // With its hidden parts shown (the wheels' blur discs, the lamps' flares, the mirrors' live glass): each was
      // built by its first draw otherwise, on the first frames driven
      let restoreParts = () => {};
      const parts = { prepare: () => void (restoreParts = showHiddenParts()), restore: () => restoreParts(), skip: stale };
      void precompile(renderer, root, camera, target, parts, "precompile car model", scene).catch(() => {});
      // Ultra's OIT pass and the sun's shadow draw it with pipelines of their own (three's compileAsync never builds
      // the shadow's: webgpu/pass-precompile.ts)
      if (webgpuKit) {
        for (const p of webgpuKit.carPassPrecompiles(renderer, postFx as WebGPUPostFx, scene, root, env.sunLight, camera, headlightShadowLights())) {
          let restorePassParts = () => {};
          const prepare = () => {
            restorePassParts = showHiddenParts();
            p.prepare();
          };
          const restore = () => {
            p.restore();
            restorePassParts();
          };
          void precompile(renderer, root, p.camera ?? camera, p.target, { prepare, restore, skip: stale }, p.label, scene).catch(() => {});
        }
      }
      return true;
    };

    // Persistent 4-Wheel Skidmarks, Instanced Tire Smoke/Gravel & Multiplayer/AI Opponent Renderer
    const visualFx = new SimVisualFxManager(effectsGpu);
    scene.add(visualFx.group);
    // Every render of the scene (view, mirrors, probe faces, headset) refills the opponents' shared shadow and flare
    // pools first: after three updates the world matrices, before anything is culled or drawn
    // The render's target height sizes the AI cars on it (their far level, car-far-lod.ts)
    if (new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcVisualFx?: unknown }).__lcVisualFx = visualFx;
    // WebGL: the probe's faces and the mirrors render without three's walk of the scene graph (the main render does it
    // after them), so the first of them that draws in a frame brings the opponents (AI, online players, ghost) to this
    // frame's poses; frames where none draws leave it to the main render
    let offscreenPosesFresh = false;
    scene.onBeforeRender = (renderer, _scene, cam, target) => {
      if (!prepared && !scene.matrixWorldAutoUpdate && !offscreenPosesFresh) {
        offscreenPosesFresh = true;
        visualFx.group.updateMatrixWorld();
      }
      visualFx.syncFxPool(cam, (target as unknown as THREE.RenderTarget | null)?.height ?? (renderer as { domElement?: HTMLCanvasElement }).domElement?.height ?? 0);
    };
    // The opponents and the ghost reflect the world too
    reflectionProbe.track(visualFx.group);
    void visualFx.prewarm(carPhysics(carIdNow));
    // One connection for the page: it survives a circuit switch (which remounts this component)
    const multiplayerSync = getMultiplayerManager();
    const syncNameplateBadges = () => {
      if (disposed) return;
      const lobbySettings = multiplayerSync.lobby?.settings;
      const badgeCtx: BadgeContext =
        lobbySettings?.vehicle && isVehicleModelId(lobbySettings.vehicle)
          ? { scope: "vehicle", vehicle: lobbySettings.vehicle }
          : lobbySettings?.carClass && lobbySettings.carClass !== "any"
            ? { scope: "class", classId: lobbySettings.carClass }
            : { scope: "all" };
      nameplateBadges.setContext(badgeCtx);
      if (latestRemotePeers.length > 0) void nameplateBadges.syncPeers(latestRemotePeers);
      const lobbyPlayers = multiplayerSync.lobby?.players;
      if (lobbyPlayers && lobbyPlayers.length > 0) {
        const localId = multiplayerSync.localPeerId;
        const others = lobbyPlayers.filter((p) => p.peerId !== localId);
        void nameplateBadges.syncNames(others.map((p) => p.name));
        // Their cars' models before the grid, not on it (each fetched once)
        visualFx.preloadOpponents(others);
        // An online race's field from its grid on: their rigs built ahead, the see-through ones too, which its launch
        // turns every car into (visual-fx.ts prewarmField)
        if (multiplayerSync.lobby?.race || raceNow().kind === "mp") visualFx.prewarmField(others, true);
      }
    };
    const nameplateBadgeTimer = window.setInterval(syncNameplateBadges, 1000);
    multiplayerSync.onStatusChange = (st) => {
      setP2pStatus(st);
      syncNameplateBadges();
    };
    setP2pStatus(multiplayerSync.status);
    syncNameplateBadges();

    // Lap recording for the summary card, the personal-best ghost and the leaderboards
    const lapRecorder = new LapRecorder({
      trackLengthM: track.totalLengthM,
      trackGeometry: trackGeometryKey(track),
      turns: TURN_METADATA.map((t) => ({ number: t.number, name: t.name, sApprox: t.sApprox })),
      trackId,
      vehicle: vehicleNow,
      driverName: settings.profile.name,
      driverCode: settings.profile.code,
      modCar: carById(carIdNow).mod ? carIdNow : null,
    });
    this.lapRecorder = lapRecorder;
    const finalCornerStartS = finalCornerZoneStartS(track.totalLengthM, TURN_METADATA, { pointToPoint: Boolean(track.pointToPoint) });
    // An out-lap's run from the hot-lap start: off anywhere on it, the car would carry what it gained to the line
    const hotLapStartS = track.pointToPoint ? Infinity : hotLapStartPoint(track).s;

    // Automatic quality (adaptive-quality.ts): steps down on top of the player's graphics while the frames stay slow on
    // track, never touching the saved settings or the simulation. The frame-rate cap (frame-pacer.ts) picks the
    // frames that draw; input, the simulation, the network and the laps run on every frame.
    const pacer = new FramePacer(settings.graphics.fpsCap);
    const displayRate = new DisplayRate();
    /** The rung order when the GPU timer moved it at a step (orderForBound); the default order until then */
    let rungOrder: readonly RungId[] | undefined;
    /**
     * A weak GPU on a desktop's WebGL (gpu-health.ts: an older Intel HD / UHD chip, a CPU rasteriser): the browser
     * stretches a scene drawn below the canvas, and with automatic quality on the session starts at its ladder's floor
     * (adaptive-quality.ts weakGpuStartLevel)
     */
    const weakGpu = !touchGraphics && !prepared && (gpuClass === "weak" || gpuClass === "software");
    /**
     * Whether a live mirror can draw at all: the HUD mirror on (auto or always) or the car's own (Graphics > Mirrors).
     * With neither, the mirrors rung would change nothing, a step spent for no frame time: it leaves the ladder
     */
    const liveMirrorsPossible = (g: PlayerSettings["graphics"], hud: PlayerSettings["hud"]) =>
      hud.virtualMirror !== "off" || carMirrorsOn(g, renderer.xr.isPresenting);
    /**
     * The mirrors rung is off the ladder: decided when the ladder starts (here, and at each graphics choice that starts
     * it over: applySettings), and held in between. Followed live, a switch of either mirror setting renumbered the
     * ladder under the governor's level, which had to be reset for it, and the plan applied again from the player's own
     * level: a stepped-down session got its shadows and post chain back in one uncovered frame (playtest: the settings
     * screen hung when Mirrors was toggled; graphics-change.ts). Held, a mirror switch changes the mirrors only: at
     * worst the rung stays on the ladder as a step that changes nothing, or off it, until the next graphics choice
     */
    let mirrorsRungOff = !liveMirrorsPossible(settings.graphics, settings.hud);
    const planOpts = (g: PlayerSettings["graphics"]): PlanOptions => {
      const mirrorsOff = mirrorsRungOff;
      // WebGPU's ladder leaves out the rungs whose pipelines nothing builds ahead of the step (they were built on the
      // draw path mid-drive)
      const skip: readonly RungId[] = [...(webgpuKit !== null ? WEBGPU_UNBUILT_RUNGS : []), ...(mirrorsOff ? (["mirrors"] as const) : [])];
      return {
        touch: touchGraphics,
        weakGpu,
        sharpLow: g.sharpLow,
        sharpen: g.sharpen,
        // The player's Lowest resolution: the resolution rungs stop there (the effects rungs still run)
        minScale: g.autoQualityMinScale,
        order: rungOrder,
        // Ultra's upscaling: WebGPU's temporal resolve upscales (WebGL has no Ultra)
        ...(webgpuKit !== null ? { upscale: g.upscale } : {}),
        ...(skip.length > 0 ? { skip } : {}),
      };
    };
    const autoQualityText = (g: PlayerSettings["graphics"]) =>
      g.autoQuality ? `auto quality on (lowest ${Math.round(g.autoQualityMinScale * 100)}%)` : "auto quality off";
    const ladderLength = (g: PlayerSettings["graphics"]) => ladderFor(g.quality, g.renderScale, planOpts(g)).length;
    /** Where the automatic steps start from the player's own graphics: the floor on a weak GPU (above Low), else none taken */
    const ownStartLevel = (g: PlayerSettings["graphics"]) => (g.autoQuality ? weakGpuStartLevel(g.quality, g.renderScale, planOpts(g)) : 0);
    // The CPU's pressure where the browser reports it (cpu-pressure.ts): hot lately, the session starts no higher than
    // the last one ended
    startCpuPressure();
    const pressureHot = msSinceHotPressure() < STEP_DOWN.pressureCoolMs;
    let startLevel = settings.graphics.autoQuality
      ? carriedLevel(settings.graphics.quality, settings.graphics.renderScale, performance.now(), planOpts(settings.graphics), pressureHot)
      : 0;
    // A carried level names the rungs in the order they were taken
    if (startLevel > 0) rungOrder = carriedOrder(settings.graphics.quality, settings.graphics.renderScale, performance.now(), planOpts(settings.graphics), pressureHot);
    // ...less its resolution rungs (desktop): this session starts sharp, and its own GPU-bound steps take them again
    if (startLevel > 0) {
      const carried = carriedWithoutResolution(settings.graphics.quality, settings.graphics.renderScale, startLevel, planOpts(settings.graphics));
      if (carried.level !== startLevel) console.info(`[quality] carried level ${startLevel} -> ${carried.level}: the resolution steps left out`);
      startLevel = carried.level;
      rungOrder = carried.order;
    }
    // A weak GPU starts at its floor (#278): the steps it would take one slow stretch at a time, taken at once
    const weakStart = ownStartLevel(settings.graphics);
    if (weakStart > startLevel) {
      console.info(`[quality] weak GPU: automatic quality starts at level ${weakStart} (${loweredSummary(settings.graphics.quality, settings.graphics.renderScale, weakStart, planOpts(settings.graphics))})`);
      startLevel = weakStart;
    }
    // Desktop steps back up when the frames are fine again (STEP_UP); a phone stays down within the session (its heat)
    const governor = new QualityGovernor(ladderLength(settings.graphics), startLevel, { recover: !touchGraphics });
    /** The page's own work per drawn frame (ms): the CPU's side where no GPU timer reads it (desktop WebGL) */
    const frameWork = new FrameWorkWindow();
    /** The headroom reading, refreshed once a second (hasHeadroom) */
    let headroomNow = true;
    let headroomAtMs = -Infinity;
    /**
     * When the resolution steps' grace started (ms; -1: at the next driving frame): driving's start in this session, or
     * the player's last change of graphics (STEP_DOWN.resolutionGraceMs)
     */
    let resolutionGraceFromMs = -1;
    const inResolutionGrace = (nowMs: number) =>
      !touchGraphics && (resolutionGraceFromMs < 0 || nowMs - resolutionGraceFromMs < STEP_DOWN.resolutionGraceMs);
    /** The reading a step is judged on: the GPU timer's, else the page's own work (CPU-bound only) */
    const readBound = (nowMs: number, budgetMs: number, frameMs: number) => {
      const gpuMs = gpuLayer.recentGpuMs(nowMs);
      const workMs = gpuMs === null ? frameWork.median(nowMs) : null;
      return { gpuMs, workMs, ...stepBound(gpuMs, workMs, budgetMs, frameMs) };
    };
    /** `?profile`: a ladder level set from the page (window.__lcQualityLevel), for testing the rungs; null: the governor's */
    let forcedQualityLevel: number | null = null;
    /** `?profile`: plan fields forced from the page (window.__lcPlanPatch), to switch one feature at a time for A/B timing */
    let planPatch: Partial<RenderPlan> = {};
    if (new URLSearchParams(window.location.search).has("profile")) {
      (window as unknown as { __lcQualityLevel?: (level: number | null) => string | null }).__lcQualityLevel = (level) => {
        forcedQualityLevel = level;
        this.applyGraphics();
        const g = settings.graphics;
        return level ? loweredSummary(g.quality, g.renderScale, level, planOpts(g)) : null;
      };
      (window as unknown as { __lcPlanPatch?: (patch: Partial<RenderPlan>) => RenderPlan | null }).__lcPlanPatch = (patch) => {
        planPatch = { ...patch };
        this.applyGraphics();
        return planNow;
      };
      // Switches for A/B frame times in one session: the depth pre-pass (depth-prepass.ts), with or without the car,
      // and the owner's look options (shader-levers.ts msaa2, floodplayer; flood2 through window.__lcFlood's count)
      (window as unknown as { __lcKnob?: unknown }).__lcKnob = {
        prepass: (on: boolean) => (depthPrepass ? (depthPrepass.enabled = on) : null),
        prepassCar: (on: boolean) => (depthPrepass ? (depthPrepass.withCar = on) : null),
        samples: (n: 2 | 4) => {
          setHighSamples(n);
          this.applyGraphics();
          return n;
        },
        floodPlayer: (on: boolean) => (floodPlayerOnly.on = on),
      };
    }
    // Carried in from the last session: this one ending without a step leaves the next one rung better again
    if (startLevel > 0) {
      rememberLevel(settings.graphics.quality, settings.graphics.renderScale, startLevel, performance.now(), planOpts(settings.graphics));
    }
    /** The session's first drawn driving frame (ms; -1 before it): the warm-up the usage counter's bands leave out */
    let firstDrivingFrameMs = -1;
    /**
     * Ultra's transparency rung on WebGPU (OIT off) draws every see-through surface in the scene pass, with pipelines
     * the OIT pass never needed. The loading's precompile builds them, but the materials' keys move by the time the
     * player drives (the lamp lenses, the rain streaks, the headlights' cones and the spray were each built by the
     * rung's first frame). So they are built again after Drive, in idle time beside the frames (prebuildSeeThrough),
     * and again after any later precompile (a car's, the scene's: `seeThroughEpoch`); the governor doesn't step onto
     * the rung until the build for the current epoch is done (capped short of it meanwhile: `pipelineCapped`)
     */
    let seeThroughEpoch = 0;
    let seeThroughBuilt = -1;
    let seeThroughQueued = -1;
    let pipelineCapped = false;
    /** Whether stepping onto `id` now would build its pipelines on the draw path (it waits for its build) */
    const pipelinesPending = (id: RungId | undefined) =>
      webgpuKit !== null && id === "oit" && (postFx as WebGPUPostFx).oitPass() !== null && seeThroughBuilt !== seeThroughEpoch;
    /** The governor was fed last frame (driving), so the frame that stops driving restarts its grace once */
    let governorFed = false;
    let qualityNoticeId = 0;
    let lastQualityNoticeMs = -Infinity;
    const graphicsLine = (g: PlayerSettings["graphics"], lowered: string | null) =>
      [
        presetLine(g.quality),
        `render ${Math.round(g.renderScale * 100)}%`,
        touchGraphics ? "phone profile" : "desktop profile",
        ...(g.quality === "low" && g.sharpLow ? ["Sharp Low"] : []),
        ...(g.quality === "ultra" && webgpuKit !== null ? [`upscaling ${planNow?.upscale ?? g.upscale}`] : []),
        `sharpen ${g.sharpen ? "on" : "off"}`,
        autoQualityText(g),
        g.fpsCap ? `${g.fpsCap} fps cap` : "no fps cap",
        `max visible cars ${g.maxVisibleCars}${g.maxVisibleCars === "auto" ? ` (${resolveMaxVisibleCars("auto", g.quality, touchGraphics) || "all"})` : ""}`,
        `lowered: ${lowered ?? "nothing"}`,
        `pixel ratio ${renderer.getPixelRatio().toFixed(2)}`,
        simWorker ? "sim worker" : "sim on the page",
      ].join(" · ");
    this.setOffTrackGlow = (on) => {
      if (disposed) return;
      // The colour-blind palettes move loss from crimson to tangerine on the page root (palette.css)
      postFx.setEdgeGlow(on ? getComputedStyle(document.documentElement).getPropertyValue("--lc-sem-loss") || "#ff2a3c" : null);
    };
    this.applyGraphics = () => {
      if (disposed) return;
      const g = settings.graphics;
      const opts = planOpts(g);
      const level = forcedQualityLevel ?? (g.autoQuality ? governor.level : 0);
      const plan = { ...(level > 0 ? planAt(g.quality, g.renderScale, level, opts) : presetPlan(g.quality, g.renderScale, opts)), ...planPatch };
      applyGraphicsQuality(renderer, postFx, env, plan);
      planNow = plan;
      // Ultra's shaped headlight: decided by the session's first plan
      if (beamsSession === null) {
        beamsSession = webgpuKit !== null && plan.beams === true;
        ensureHeadlightSlot();
        syncHeadlightSpots();
      }
      // Ultra draws High's look in the effects that have no Ultra of their own (the tables below have an Ultra entry)
      const drawn = renderQuality(g.quality);
      venueNight?.setQuality(drawn);
      circuitScreens?.setQuality(g.quality);
      // the lamps on the cars cost the cars' pixels only (no recompile either way): every rung but Low keeps them
      floodLights?.setEnabled(drawn !== "low");
      crowds?.setTier(crowdTier());
      visualFx.setGraphicsQuality(drawn);
      visualFx.setSimplerOpponents(Boolean(plan.farCars));
      visualFx.setMaxVisibleCars(resolveMaxVisibleCars(g.maxVisibleCars, g.quality, touchGraphics));
      const halfMirrors = Boolean(plan.halfMirrors);
      mirrorClock.setHalfRate(halfMirrors);
      virtualMirror.setBudget(halfMirrors ? VIRTUAL_MIRROR_HALF_FAR_M : VIRTUAL_MIRROR_FAR_M, halfMirrors ? 0.75 : 1);
      wingMirrors?.setFar(halfMirrors ? WING_MIRROR_HALF_FAR_M : WING_MIRROR_FAR_M);
      trackState.setQuality(
        touchGraphics || bareRequested() || g.quality === "low"
          ? "off"
          : g.quality === "ultra"
            ? "ultra"
            : drawn === "medium"
              ? MEDIUM_TRACK_STATE_QUALITY
              : "high"
      );
      visualFx.pavedMarksOnMap = trackState.enabled;
      // Ultra's ruts and trackside grass: the off-road map they read, while either rung is on
      const offroadWanted = webgpuKit !== null && trackState.enabled && g.quality === "ultra" && (plan.ruts === true || plan.grass === true);
      if (offroadWanted && !offroadMap) {
        offroadMap = new OffroadMap(track);
        trackState.offroad = offroadMap;
        if (profiling) (window as unknown as { __lcOffroad?: unknown }).__lcOffroad = offroadMap;
      }
      offroadMap?.setEnabled(offroadWanted);
      offroadUniforms.uRuts.value = offroadWanted && plan.ruts === true ? 1 : 0;
      offroadUniforms.uGrass.value = offroadWanted && plan.grass === true ? 1 : 0;
      grassWanted = offroadWanted && plan.grass === true;
      grassEdge?.setEnabled(grassWanted);
      // Ultra's trees keep their detail further out; the auto-quality `scenery` rung pulls reach and density in
      setSceneryReach(plan.shortScenery ? SHORT_SCENERY_REACH : webgpuKit !== null && g.quality === "ultra" && plan.reach === true ? ULTRA_REACH : 1);
      setSceneryDensityScale(plan.shortScenery ? SHORT_SCENERY_DENSITY : 1);
      // Ultra's moving water in the harbour, ponds and pools (WebGPU)
      setCircuitWater(webgpuKit !== null && plan.water === true);
      // Ultra's darker contact shadows under the cars (its sky fills the cars' shadows more)
      setContactShadowUltra(webgpuKit !== null && g.quality === "ultra");
      puddleWakes.enabled = webgpuKit !== null && plan.wakes === true;
      if (puddleWakes.enabled) puddleWakes.prime();
      visualFx.spray.puddles = puddleWakes.enabled ? puddleWakes : null;
      particlesWanted = webgpuKit !== null && plan.particles === true && !touchGraphics;
      syncUltraParticles();
      // Scanned surface detail: none on Low, parallax on Ultra while the governor keeps it at High
      setSurfaceDetailQuality(plan.quality === "high" && g.quality === "ultra" ? "ultra" : plan.quality, onWebGPU);
      // The circuit's textures' anisotropic filtering by the quality drawn (WebGL; Ultra keeps their own)
      setAnisotropyQuality(plan.quality, onWebGPU ? null : renderer);
      rainFx.setQuality(g.quality, plan.renderScale);
      rainTaaWanted = webgpuKit !== null && plan.traa === true;
      headlightCones.setQuality(drawn);
      // Phones keep Low's drop count and water map whatever the preset
      windscreenWater.setQuality(touchGraphics ? "low" : g.quality);
      // Ultra's rain on the glass (WebGPU): the GPU's drops and the glass's extras
      const glassKit = webgpuKit;
      windscreenWater.setUltraGlass(glassKit && plan.glass === true && !touchGraphics ? (opts) => glassKit.createRainGlass(renderer, opts) : null);
      const probeQuality = !offscreenBare && plan.reflections && drawn !== "low" ? drawn : "off";
      reflectionProbeActive = probeQuality !== "off";
      reflectionProbe.setQuality(probeQuality);
      if (!renderer.xr.isPresenting) postFx.setSize(container.clientWidth, container.clientHeight);
      const lowered = level > 0 ? loweredSummary(g.quality, g.renderScale, level, opts) : null;
      if (lowered !== this.snapshot.autoQualityLowered) this.publish({ autoQualityLowered: lowered });
      sessionPerf?.setRenderState({ settings: graphicsLine(g, lowered), level });
      noteFrameGraphics(graphicsLine(g, lowered));
    };
    this.applyGraphics();
    /** The governor's decision on a frame: take the step (and say so, quietly), or note that every step is taken */
    const onQualityEvent = (event: GovernorEvent, nowMs: number) => {
      const g = settings.graphics;
      const why = `90% of frames within ${event.p90Ms.toFixed(1)} ms against a ${event.budgetMs.toFixed(1)} ms budget`;
      if (event.kind === "up") {
        // A rung back: the frames were fine with room to spare for STEP_UP.holdMs (quietly, no note on screen)
        const opts = planOpts(g);
        rememberLevel(g.quality, g.renderScale, event.level, nowMs, opts);
        this.applyGraphics();
        const lowered = event.level > 0 ? loweredSummary(g.quality, g.renderScale, event.level, opts) : "nothing";
        console.info(`[quality] stepped back up (${event.level}/${governor.floor}): lowered now ${lowered}; ${why}`);
        sessionPerf?.note(nowMs, `stepped back up ${event.level}/${governor.floor}: lowered now ${lowered} (${why})`);
        return;
      }
      if (event.kind === "floor") {
        if (governor.capped && pipelineCapped) {
          // Capped short of a rung whose pipelines are still being built: free once they are
          if (pipelinesPending(ladderFor(g.quality, g.renderScale, planOpts(g))[governor.level]?.id)) governor.rearm();
          else {
            pipelineCapped = false;
            governor.uncap();
          }
          return;
        }
        // Capped short of the resolution rungs (below): taken again once a reading isn't CPU-bound and the start's grace
        // is over; still CPU-bound (or in it), asked again on the next slow windows (no floor notice: the rungs that help
        // the CPU are all taken, not all)
        if (governor.capped) {
          if (readBound(nowMs, event.budgetMs, event.p90Ms).bound !== "cpu" && !inResolutionGrace(nowMs)) governor.uncap();
          else governor.rearm();
          return;
        }
        sessionPerf?.note(nowMs, `still slow with every step taken (${why})`);
        // The one thing left is the player's: 30 fps
        if (g.fpsCap === 0 || g.fpsCap > 30) this.publish({ qualityNotice: { id: ++qualityNoticeId, kind: "floor" } });
        return;
      }
      // GPU-bound or CPU-bound (desktop: the GPU timer, else the page's own work per frame): the next rung is one that
      // helps that side
      const { gpuMs, workMs, bound, measured } = readBound(nowMs, event.budgetMs, event.p90Ms);
      const ordered = orderForBound(g.quality, g.renderScale, event.level - 1, bound, planOpts(g), measured);
      // While the start's grace holds the resolution rungs, a slow start takes the others first (resolutionLast; not
      // Ultra, whose upscaling steps keep their place among its extras)
      rungOrder = g.quality !== "ultra" && inResolutionGrace(nowMs) ? resolutionLast(ordered, event.level - 1) : ordered;
      // A resolution rung is not taken on a CPU-bound reading (desktop), nor in the first seconds of driving or after a
      // change of graphics: the ladder stops short of those rungs until a reading isn't CPU-bound and the grace is over
      const nextRung = ladderFor(g.quality, g.renderScale, planOpts(g))[event.level - 1]?.id;
      const reading = gpuMs !== null ? `GPU ${gpuMs.toFixed(1)} ms` : workMs !== null ? `page ${workMs.toFixed(1)} ms` : "no reading";
      if (pipelinesPending(nextRung)) {
        governor.capAt(event.level - 1);
        pipelineCapped = true;
        console.info(`[quality] not stepping to ${nextRung}: its pipelines are still being built (after Drive, beside the frames)`);
        sessionPerf?.note(nowMs, `step to ${nextRung} waits for its pipelines`);
        return;
      }
      const graceHeld = nextRung !== undefined && isResolutionRung(nextRung) && inResolutionGrace(nowMs);
      if (resolutionStepRefused(nextRung, bound, measured, touchGraphics) || graceHeld) {
        governor.capAt(event.level - 1);
        const until = graceHeld ? "the start's grace is over" : "the frames aren't CPU-bound";
        console.info(`[quality] not stepping to ${nextRung}: ${reading} a frame (${bound ?? "unclear"}), resolution steps wait until ${until}`);
        sessionPerf?.note(nowMs, `resolution step ${nextRung} refused (${reading}, ${bound ?? "unclear"}${graceHeld ? ", start grace" : ""})`);
        return;
      }
      const opts = planOpts(g);
      rememberLevel(g.quality, g.renderScale, event.level, nowMs, opts);
      this.applyGraphics();
      const lowered = loweredSummary(g.quality, g.renderScale, event.level, opts);
      const side = measured ? `; ${reading} a frame${bound ? `, ${bound.toUpperCase()}-bound` : ""}` : "";
      console.info(`[quality] stepped down (${event.level}/${governor.floor}): ${lowered}; ${why}${side}`);
      sessionPerf?.note(nowMs, `stepped down ${event.level}/${governor.floor}: ${lowered} (${why}${side})`);
      if (nowMs - lastQualityNoticeMs >= QUALITY_NOTICE_GAP_MS) {
        lastQualityNoticeMs = nowMs;
        this.publish({ qualityNotice: { id: ++qualityNoticeId, kind: "lowered" } });
      }
    };
    setDriverBodyShown(settings.graphics.driverBody);
    const applySettingsNow = (raw: PlayerSettings, opts?: { holdQuality?: boolean }) => {
      const prev = settings;
      const effectiveRaw = opts?.holdQuality && raw.graphics.quality !== prev.graphics.quality
        ? { ...raw, graphics: { ...raw.graphics, quality: prev.graphics.quality } }
        : raw;
      const next = forSession(effectiveRaw);
      if (disposed || next === prev) return;
      settings = next;
      if (next.gamepadEvents !== prev.gamepadEvents) setGamepadEvents(next.gamepadEvents);
      // From the next hit (switched off, the frame loop repairs the car)
      practiceDamage.level = next.practiceDamage;
      if (next.audio !== prev.audio) {
        if (next.audio.muted !== this.snapshot.muted) this.publish({ muted: next.audio.muted });
        audio?.setMuted(next.audio.muted);
        audio?.setVolume(next.audio.volume);
        audio?.setKerbVolume(next.audio.kerbs);
        applyMusicSettings(next);
      }
      if (next.keys !== prev.keys) keyLookup = buildKeyLookup(next.keys);
      if (next.padTuning !== prev.padTuning || next.keyboardTuning !== prev.keyboardTuning) {
        assistSettings = steeringAssistSettings(next.padTuning, next.keyboardTuning);
      }
      // The preferences the game applies to the car (a new car takes them in createCar)
      if (next.assistPreset !== prev.assistPreset) {
        physics.assistPreset = next.assistPreset;
        playerAids.onPreset(physics);
      }
      if (next.gamepadAssist !== prev.gamepadAssist) physics.gamepadAssistEnabled = next.gamepadAssist;
      if (next.autoGearbox !== prev.autoGearbox) physics.autoGearbox = next.autoGearbox;
      if (next.autoOvertake !== prev.autoOvertake) physics.autoOvertake = next.autoOvertake;
      if (next.autoClutch !== prev.autoClutch) physics.autoClutch = next.autoClutch;
      physics.restInNeutral = restsInNeutral(next);
      builtCircuit.racingLineMesh.visible = lineShown(next.racingLine, lineReplayWas);
      if (next.racingLineStyle !== prev.racingLineStyle) styleLines(next.racingLineStyle);
      if (prev.mouseSteer && !next.mouseSteer) mouseSteerValue = 0;
      // Switched on with the pointer anywhere, the mouse pedals wait for it to come back to the middle
      if (next.mouseSteer !== prev.mouseSteer || next.mousePedals.mode !== prev.mousePedals.mode) mousePedals.release();
      const customChanged =
        next.customLivery.primary !== prev.customLivery.primary ||
        next.customLivery.secondary !== prev.customLivery.secondary ||
        next.customLivery.accent !== prev.customLivery.accent;
      if (next.liveryId !== prev.liveryId || (next.liveryId === "custom" && customChanged)) {
        livery = resolveLivery(next.liveryId, next.customLivery, carRigCar);
        carRig.setLivery(livery);
      }
      const g = next.graphics;
      const pg = prev.graphics;
      // (not the mirror settings: they change the mirrors and nothing else, graphics-change.ts)
      if (graphicsLadderRestarts(pg, g)) {
        // The player's own choice: the automatic steps start over from it, in the default order
        rungOrder = undefined;
        // (with the mirrors rung on the new ladder only if a live mirror can draw: adaptive-quality.ts PlanOptions.skip)
        mirrorsRungOff = !liveMirrorsPossible(g, next.hud);
        // (a weak GPU's start at its floor included)
        const ownLevel = ownStartLevel(g);
        governor.reset(ladderLength(g), ownLevel);
        pipelineCapped = false;
        // (and the resolution steps wait again: the change may hitch)
        resolutionGraceFromMs = -1;
        rememberLevel(g.quality, g.renderScale, ownLevel, performance.now(), planOpts(g));
        this.applyGraphics();
        if (g.quality !== pg.quality) {
          syncHeadlightSpots();
          noteUsageQuality(g.quality);
          // WebGL, High / Medium / Low (and Ultra when WebGL is drawing it as High without a swap): the sun's shadows,
          // the car surfaces' detail and the post chain the preset changes put every lit material in for a new program.
          // Linked by the next frame, that was one frame of seconds (the owner's 4080: 2.2 s High to Medium, 5.7 s
          // Medium to Low; 5 s at 4x CPU throttle here, most of it waiting on the links). Compiled first instead, with
          // the picture held behind a cover and the page answering (pending swaps to or from Ultra hold `quality` above
          // so the outgoing session skips this compile)
          if (!prepared) {
            // Low to Medium or High: the covered places' grid is made now (its patch is in every lit material's
            // program), not by the frame loop's sweep up to 60 frames on, after the cover (43 circuit and car programs
            // in one frame). The cars' finishes and dirt (car-surface.ts, off on Low) patch the materials made since
            // now too, not in the frames' next scan
            if (g.quality === "low") {
              // Cancel any in-flight probe bake so switching to Low stops burning background CPU (#381)
              probeBakeGen++;
              probeGrid?.cancelWorker();
              if (probeBakeState === "baking") probeBakeState = "idle";
            } else {
              if (trackRoot) buildProbeGrid(trackRoot);
              if (!prepared) carRig.ensureShadowTwin?.();
            }
            prepareCarSurfaceNow(carRig.root);
            settleCars("graphics");
            compileForRelight("graphics");
          }
        }
        sessionPerf?.note(performance.now(), `graphics set to ${g.quality}, render ${Math.round(g.renderScale * 100)}%, ${autoQualityText(g)}`);
      } else if (g.sharpen !== pg.sharpen) {
        this.applyGraphics();
      }
      if (g.fpsCap !== pg.fpsCap) {
        pacer.setCap(g.fpsCap);
        // A new frame budget: judged afresh
        governor.interrupt();
        sessionPerf?.setRenderState({ settings: graphicsLine(g, this.snapshot.autoQualityLowered), level: g.autoQuality ? governor.level : 0 });
        sessionPerf?.note(performance.now(), g.fpsCap ? `frame rate capped at ${g.fpsCap} fps` : "frame rate cap off");
      }
      if (g.driverBody !== pg.driverBody) setDriverBodyShown(g.driverBody);
      // Another field size needs another field: a race running restarts from the lights with it
      if (next.race.opponents !== prev.race.opponents && !raceOverride) {
        aiFieldSpare = null;
        const race = raceNow();
        if (race.kind === "ai") {
          this.resetRun("race");
          const field = this.takeAiField();
          if (trackRoot) field.attachTrackRoot(trackRoot);
          // The same race (the weekly one keeps its rules and its own rows)
          this.setRace({ ...race, field });
          startAiRace(field, raceSetupFor(next.race, race), next.profile, undefined, next.autoGearbox);
        }
      }
    };
    // Never re-entered: what it publishes reaches the page, and a listener that answered by applying settings again
    // would run inside this call, on half-applied state. Such a call waits for this one to return (the latest wins), and
    // a chain that keeps feeding itself is cut
    this.applySettings = serialized(applySettingsNow, 8, () => console.warn("[settings] applySettings kept being called from inside itself: stopped"));
    /**
     * The tyres the car had on before the crew first changed them this run: the next run (a restart, the race left)
     * starts on them again, as the garage set them. Cleared when the driver picks a compound themselves
     */
    let preStopCompound: TireCompound | null = null;
    this.setTireCompound = (compound) => {
      // A time trial runs its one tyre
      if (disposed || (timeTrialOn() && compound !== timeTrial?.compound)) return;
      preStopCompound = null;
      physics.tireCompound = compound;
      carRig.setTireCompound(compound);
      this.publish({ tireCompound: compound });
    };
    /** The player picked the tyre themselves since the conditions were last picked: the road's call leaves it on */
    let tyrePicked = false;
    this.pickTireCompound = (compound) => {
      tyrePicked = true;
      this.setTireCompound(compound);
    };
    this.fitRecommendedTyre = (newConditions) => {
      if (disposed) return;
      if (newConditions) tyrePicked = false;
      if (tyrePicked) return;
      const fit = playerTyreFit(getTrackEnv().weather.lineWaterMm, physics.tireCompound, physics.tyreCompounds);
      if (fit) this.setTireCompound(fit);
    };
    this.setPitStrategy = (patch) => {
      if (!disposed) pitStop.setStrategy(patch);
    };
    this.togglePitLimiter = () => {
      if (!disposed) pitStop.toggleLimiter();
    };
    /**
     * The crew's work done: fresh tyres of the compound (another compound by the compound setter, which fits a new set;
     * the same one as a new set of it), and the repairs. A race's first stop keeps the tyres the car started on
     */
    const servicePitStop = (compound: TireCompound, repair: boolean) => {
      const own = preStopCompound ?? physics.tireCompound;
      if (compound === physics.tireCompound) physics.fitNewTyres?.();
      else this.setTireCompound(compound);
      physics.rechargeInPits?.();
      if (raceNow().kind === "ai") preStopCompound = own;
      if (!repair) return;
      repairCar();
    };
    /** The car as new: an AI race's damage (its field's), practice damage and an online race's (the room's rule) */
    const repairCar = () => {
      aiFieldOf(raceNow())?.repairPlayerDamage?.();
      repairPlayerDamage(physics, damageFeed, [practiceDamage, mpRaceOf(raceNow())?.damage]);
      practiceWreckS = 0;
    };
    this.setTyreSetup = (setup) => {
      if (disposed) return;
      // A fixed-setup time trial keeps factory tyre pressures & camber on the car while preserving the player's saved setup
      physics.setTyreSetup(fixedSetupOn() ? this.snapshot.defaultTyreSetup : setup);
      this.publish({ tyreSetup: setup });
    };
    this.setChassisSetup = (setup) => {
      if (disposed) return;
      const safe = clampChassisToCarSheet(vehicleNow, setup);
      // The garage keeps the player's own setup; the time trial's fuel (and baseline when fixedSetup) stays on the car
      physics.applyChassisSetup?.(timeTrialOn() ? lowestFuelSetup(timeTrial?.fixedSetup ? DEFAULT_CHASSIS_SETUP : safe) : raceFixedOn() ? DEFAULT_CHASSIS_SETUP : safe);
      this.publish({ chassisSetup: safe });
    };
    this.setTimeTrial = (rules) => {
      if (disposed) return;
      if (!rules) return endTimeTrial();
      if (!timeTrial) ownCompound = physics.tireCompound;
      timeTrial = rules;
      putTimeTrialOn(true);
      this.publish({ timeTrial: rules });
    };
    /** A career drive's flying laps start at the car's own pace (`setFairFlyingStart`) */
    let careerFairStart = false;
    this.setFairFlyingStart = (on) => {
      careerFairStart = on;
    };
    this.restartFlyingLap = () => {
      if (disposed || raceNow().kind !== "practice") return;
      // Out of a replay first (the reset does that), then the conditions, then the car moves
      this.resetRun("restart");
      putTimeTrialOn(false);
      // A solo lap from the boards' start; qualifying's and a career drive's at the car's own pace
      physics.resetToStartGrid(true, 0, undefined, false, careerFairStart || quali !== null);
    };
    this.setLiveTuner = (asked) => {
      // Every time trial leaves the electronics to the driver (a fixed-setup week only starts them at the car's own)
      if (disposed) return;
      const clamped = clampAidsForPreset(vehicleNow, physics.assistPreset, asked, {
        absAllowed: (physics.getLiveTunerState?.() ?? physics.telemetry.liveTuner)?.absAllowed,
      });
      physics.setLiveTuner?.(clamped);
      playerAids.onPlayer(physics, clamped);
      const updated = physics.getLiveTunerState?.() ?? physics.telemetry.liveTuner;
      if (updated) this.publish({ telemetry: { ...this.snapshot.telemetry, liveTuner: { ...updated } } });
    };
    let lastPresetSlot = -1;
    let presetNoticeSeq = 0;
    const notifyMpsPreset = (name: string, saved = false) => {
      displayExtra.presetNotice = { name, seq: ++presetNoticeSeq };
      window.dispatchEvent(new CustomEvent("lc:mps-preset", { detail: { name, saved } }));
    };
    this.applyLiveTunerPreset = (slotIndex) => {
      if (disposed) return;
      const presets = settings.tunerPresets;
      if (!presets.length) return;
      const idx = ((slotIndex % presets.length) + presets.length) % presets.length;
      const preset = presets[idx];
      const current = physics.getLiveTunerState?.() ?? physics.telemetry.liveTuner;
      const patch = resolveLiveTunerPresetPatch(preset, current);
      lastPresetSlot = idx;
      if (Object.keys(patch).length > 0) this.setLiveTuner(patch);
      notifyMpsPreset(preset.name, false);
    };

    // The headset (vr/vr-presenter.ts): its session, the seat on the driver's eye point, the HUD panel, the hand
    // controllers as a pad, and its frame. Off the headset nothing of it runs; gated off on WebGPU to avoid XR hooks.
    renderer.xr.enabled = !onWebGPU;
    const vr = new VrPresenter(renderer, {
      standalone: isStandaloneHeadset(),
      viewLayers: [OVERLAY_LAYER, DETAIL_LAYER],
      hudLayer: VR_HUD_LAYER,
      onPresenting: (on) => {
        if (disposed) return;
        if (on) clearCameraOverride();
        env.setHeadsetSky(on);
        setVrState(on ? "on" : "off");
        // Back on the page: its size and the graphics' pixel ratio, which the headset held while it presented
        if (!on) {
          onResize();
          this.applyGraphics();
        }
      },
      // Taken off, the system menu, or the session over: the drive waits in the pause menu (the page's, after VR)
      onInterrupted: () => {
        if (!disposed && appPhaseNow === "driving" && !this.snapshot.paused) this.togglePause();
      },
    });
    scene.add(vr.rig);
    this.enterVr = () => {
      // One request at a time: a second click while the headset is being asked does nothing
      if (disposed || this.snapshot.vr !== "off" || vr.busy) return;
      if (onWebGPU) {
        console.warn("[vr] VR runs on WebGL: choose High or lower to enter VR");
        return;
      }
      setVrState("requesting");
      void vr.enter(settings.graphics.renderScale).then((failed) => {
        if (!failed || vr.presenting || disposed) return;
        setVrState("off");
        // Said in the pause menu, where Enter VR was clicked: what a PC headset needs running first
        if (failed === "refused" && this.snapshot.paused) setPauseNotice(tx("game.vr.didNotStart"));
      });
    };
    this.exitVr = () => vr.exit();
    this.recenterVr = () => vr.recenter();

    // Sparks from under the floor of the cars that throw them
    const floorSparks = new FloorSparks(camera);
    scene.add(floorSparks.streaks);
    syncUltraParticles = () => {
      if (particlesWanted && !ultraParticles && webgpuKit) {
        const gpu = webgpuKit.createGpuParticles(renderer, { light: visualFx.spray.lightUniforms, daylight: visualFx.smokeDaylight, softEdges: new URLSearchParams(window.location.search).get("gpusoft") !== "off" });
        if (gpu) {
          gpu.object.traverse((o) => o.layers.set(DETAIL_LAYER));
          scene.add(gpu.object);
          gpuParticlesRoot = gpu.object;
          ultraParticles = new UltraParticles(gpu, { spray: visualFx.spray, fx: visualFx, sparks: floorSparks }, camera);
          if (profiling) (window as unknown as { __lcUltraParticles?: unknown }).__lcUltraParticles = ultraParticles;
          void queueCompile(renderer, () => gpu.warm(renderer), "gpu particles");
        }
      }
      if (ultraParticles) {
        ultraParticles.enabled = particlesWanted;
      }
    };
    syncUltraParticles();

    // Auto-hide the mouse cursor over the game canvas while actively driving: after 2 s at rest, or a moment with a
    // wheel or a pad driving (input/cursor-hide.ts)
    let cursorHidden = false;
    let cursorLastMoveMs = performance.now();
    let cursorEligibleLast = false;
    let cursorOverUi = false;
    let lastCursorX = Number.NaN;
    let lastCursorY = Number.NaN;
    const setCursorHidden = (hidden: boolean) => {
      if (cursorHidden === hidden) return;
      cursorHidden = hidden;
      const value = hidden ? "none" : "";
      renderer.domElement.style.cursor = value;
      container.style.cursor = value;
    };
    const onCursorPointerDown = (e: PointerEvent) => {
      cursorLastMoveMs = performance.now();
      cursorOverUi = e.target !== renderer.domElement && e.target !== container;
      setCursorHidden(false);
    };
    const onCursorLeave = () => {
      setCursorHidden(false);
    };

    const onMouseMove = (e: MouseEvent) => {
      // Ignore synthetic mousemove events fired at the same coordinates when HUD banners mount/unmount under a stationary pointer
      if (e.clientX !== lastCursorX || e.clientY !== lastCursorY) {
        lastCursorX = e.clientX;
        lastCursorY = e.clientY;
        cursorLastMoveMs = performance.now();
        cursorOverUi = e.target !== renderer.domElement && e.target !== container;
        setCursorHidden(false);
      }
      mouseClientY = e.clientY;
      if (!settings.mouseSteer) return;
      // Full lock at the player's travel from the middle of the window (65 % unless set: mouse-steer.ts)
      mouseSteerValue = mouseSteerFromPointer(e.clientX, window.innerWidth, settings.mouseSteerTravel);
    };

    // The pointer gone off the page: the game no longer sees where it is, so the mouse pedals lift until it is back
    const onMouseOut = (e: MouseEvent) => {
      if (e.relatedTarget === null) mouseClientY = Number.NaN;
    };

    /** Keys pressed with Alt to move the camera, until they are let go */
    const cameraNudgeCodes = new Set<string>();
    /** Alt keys held that the player bound to a control: while one is down, Alt moves no camera */
    const boundAltsHeld = new Set<string>();
    /** The camera key's hold timer (a hold opens the seat panel) and the pad camera button's press time */
    let cameraKeyHold: number | null = null;
    const clearCameraKeyState = () => {
      cameraNudgeCodes.clear();
      boundAltsHeld.clear();
      if (cameraKeyHold !== null) window.clearTimeout(cameraKeyHold);
      cameraKeyHold = null;
    };
    let padCameraHeldSinceMs: number | null = null;
    /** The controller's headlight button (a tap flashes, a hold switches the lights) and the flash's least length */
    const headlightButton = new HeadlightButton();
    const flashTimer = new FlashTimer();
    const mfdRepeat = new MfdRepeatController();
    // The pad's MFD button as in the F1 games: a tap walks the tabs, a hold opens or closes the MFD
    const mfdPageButton = new MfdPageButton();
    let playerFlashing = false;
    const clearCameraOverride = () => {
      if (cameraOverride === null) return;
      cameraOverride = null;
      freeCamKeys.clear();
      freeCamDrag = null;
      renderer.domElement.style.touchAction = "";
      this.publish({ cameraOverride: null });
    };
    this.setCameraOverride = (next: CameraMode | null) => {
      if (disposed) return;
      if (cameraOverride === next) return;
      if (next === null) {
        clearCameraOverride();
        return;
      }
      cameraOverride = next;
      if (next === "free") {
        cameraRig.freeCamera.reset();
        releaseHeldKeys();
        renderer.domElement.style.touchAction = "none";
      } else {
        freeCamKeys.clear();
        freeCamDrag = null;
        renderer.domElement.style.touchAction = "";
      }
      this.publish({ cameraOverride: next });
    };
    this.toggleFreeCamera = () => {
      if (disposed) return;
      this.setCameraOverride(cameraOverride === "free" ? null : "free");
    };
    this.toggleTvCamera = () => {
      if (disposed) return;
      this.setCameraOverride(cameraOverride === "tv_side" ? null : "tv_side");
    };
    this.resetFreeCamera = () => {
      if (!disposed) cameraRig.freeCamera.reset();
    };
    // `?profile`: the free camera put at a spot, looking at another (screenshots of a chosen place)
    if (profiling) {
      (window as unknown as { __lcPlaceCamera?: unknown }).__lcPlaceCamera = (x: number, y: number, z: number, tx: number, ty: number, tz: number) => {
        this.setCameraOverride("free");
        cameraRig.freeCamera.place(new THREE.Vector3(x, y, z), new THREE.Vector3(tx, ty, tz));
      };
      // ...and what the ground is at a spot, and the lap's samples, to find a gravel trap or a grass verge
      const probeHit = createGroundHit();
      (window as unknown as { __lcGroundAt?: unknown }).__lcGroundAt = (x: number, z: number) =>
        physics.groundQuery?.query(x, z, 500, probeHit) ? { height: probeHit.height, surface: probeHit.surface, source: probeHit.source } : null;
      (window as unknown as { __lcTrackSamples?: unknown }).__lcTrackSamples = () =>
        track.samples.map((p) => [p.position.x, p.position.y, p.position.z, p.binormal.x, p.binormal.z, p.width ?? 15]);
      // ...the player's car put at a distance along the lap (a chosen sign in its headlights), the retroreflection's
      // uniforms (its gain tuned live), and the graphics settings changed in place (a switch to Ultra mid-drive)
      (window as unknown as { __lcTeleport?: unknown }).__lcTeleport = (sM: number, lateralM?: number) => physics.teleportToDistance(sM, 0, lateralM);
      // ...and how deep the puddle drawn at a spot is (Ultra's wakes: 0 with the rung off or no standing water), and the
      // wakes' slots (a trail laid by hand, to see it without a car crossing a puddle on cue)
      (window as unknown as { __lcPuddleAt?: unknown }).__lcPuddleAt = (x: number, z: number) => puddleWakes.puddleAt(x, z);
      (window as unknown as { __lcWakes?: unknown }).__lcWakes = { uniforms: wakeUniforms, lifeS: WAKE_LIFE_S };
      // ...and a ghost parked beside the player's car (`aheadM` along it, `sideM` across), to see the ghost's look
      // without a saved best lap (autopilot laps never save one)
      (window as unknown as { __lcGhostHere?: unknown }).__lcGhostHere = (aheadM = 6, sideM = 0) => {
        const q = physics.worldQuaternion;
        const at = new THREE.Vector3(sideM, 0, aheadM).applyQuaternion(q).add(physics.worldPosition);
        const row = (t: number) => {
          const r = new Array<number>(LAP_SAMPLE_STRIDE).fill(0);
          r.splice(0, 9, t, physics.sMeters, at.x, at.y, at.z, q.x, q.y, q.z, q.w);
          return r;
        };
        this.setGhost(
          new GhostPlayer({
            version: 1,
            trackId: trackId ?? "",
            vehicle: vehicleNow,
            driverName: "Ghost",
            driverCode: "GST",
            lapTimeMs: 600_000,
            sectorTimesMs: [0, 0, 0],
            recordedAt: Date.now(),
            sampleHz: 10,
            data: [...row(0), ...row(600)],
          })
        );
      };
      (window as unknown as { __lcRetro?: unknown }).__lcRetro = retroUniforms;
      (window as unknown as { __lcApplyGraphics?: unknown }).__lcApplyGraphics = (patch: Partial<typeof settings.graphics>) => {
        this.applySettings({ ...settings, graphics: { ...settings.graphics, ...patch } });
        return settings.graphics.quality;
      };
    }

    const isFreeCamInteractive = () =>
      cameraOverride === "free" &&
      !renderer.xr.isPresenting &&
      appPhaseNow === "driving" &&
      !this.snapshot.paused &&
      !this.snapshot.seatPanel &&
      !podium.playing &&
      !preRaceShow.playing &&
      !startCamera.active;

    const onFreeCamPointerDown = (e: PointerEvent) => {
      if (!isFreeCamInteractive()) return;
      if (e.button !== 0 && e.button !== 2) return;
      freeCamDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try {
        renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic events
      }
    };
    const onFreeCamPointerMove = (e: PointerEvent) => {
      if (!freeCamDrag || e.pointerId !== freeCamDrag.id) return;
      if (!isFreeCamInteractive()) {
        freeCamDrag = null;
        return;
      }
      const dx = e.clientX - freeCamDrag.x;
      const dy = e.clientY - freeCamDrag.y;
      freeCamDrag.x = e.clientX;
      freeCamDrag.y = e.clientY;
      cameraRig.freeCamera.lookDelta(-dx * 0.0042, -dy * 0.0042);
    };
    const onFreeCamPointerUp = (e: PointerEvent) => {
      if (freeCamDrag && e.pointerId === freeCamDrag.id) freeCamDrag = null;
    };
    const onFreeCamWheel = (e: WheelEvent) => {
      if (!isFreeCamInteractive()) return;
      if (e.deltaY === 0) return;
      e.preventDefault();
      // Scale smoothly by deltaY so trackpad swipes don't jump straight to min/max
      const mag = Math.min(1.5, Math.abs(e.deltaY) / 100);
      const dir = Math.sign(e.deltaY);
      if (e.altKey) cameraRig.freeCamera.adjustFov(dir * 2 * Math.max(0.25, mag));
      else cameraRig.freeCamera.adjustSpeed(Math.pow(1.18, -dir * Math.max(0.2, mag)));
    };
    const onFreeCamContextMenu = (e: MouseEvent) => {
      if (isFreeCamInteractive() || freeCamDrag !== null) e.preventDefault();
    };
    renderer.domElement.addEventListener("pointerdown", onFreeCamPointerDown);
    renderer.domElement.addEventListener("pointermove", onFreeCamPointerMove);
    renderer.domElement.addEventListener("pointerup", onFreeCamPointerUp);
    renderer.domElement.addEventListener("pointercancel", onFreeCamPointerUp);
    renderer.domElement.addEventListener("wheel", onFreeCamWheel, { passive: false });
    window.addEventListener("contextmenu", onFreeCamContextMenu);

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTextInputTarget(e.target)) {
        return;
      }
      // Every key down is noted, the ones the screens below take too: a driving key held as they close drives at once
      physicalKeys.keyDown(
        e,
        this.snapshot.seatPanel
          ? "seatPanel"
          : appPhaseNow !== "driving" || this.snapshot.paused || gpuLost || preRaceShow.playing
            ? "menu"
            : "drive"
      );
      // The loading screen, title menu and setup own the keyboard outside the car
      if (appPhaseNow !== "driving") return;
      this.unlockAudio();
      // polish:B any key skips the podium shot (not a key held over the line) and does nothing else
      if (podium.playing) {
        if (!e.repeat) podium.skip();
        return;
      }
      // The pre-race show: Enter starts; Space or Backspace move it on a graphic, twice quickly to the start card (on
      // it, they start); Esc still pauses; nothing else drives under it
      if (preRaceShow.playing && !this.snapshot.paused && !this.snapshot.seatPanel && e.code !== "Escape") {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const start = e.code === "Enter" || e.code === "NumpadEnter";
        const skip = e.code === "Space" || e.code === "Backspace";
        if (start || skip) {
          e.preventDefault();
          if (!e.repeat) {
            if (start) preRaceShow.startNow();
            else preRaceShow.press();
          }
        }
        return;
      }
      // The seat panel owns the keyboard while it is open (SeatPanel.tsx)
      if (this.snapshot.seatPanel) return;
      const code = e.code;

      if (code === "Escape") {
        e.preventDefault();
        // A held Esc pauses once: its repeats would resume again, or unpause after closing a screen opened from pause
        if (!e.repeat) this.togglePause();
        return;
      }
      if (this.snapshot.paused) return;

      // Free camera mode: capture flight keys, R to reset near car, and [ / ] for FOV while keeping global hotkeys working
      if (isFreeCamInteractive()) {
        // Honour a rebound freeCamera toggle key (e.g. Q, R, or Space) before capturing flight keys
        if (keyLookup.get(code) === "freeCamera") {
          e.preventDefault();
          if (!e.repeat) this.toggleFreeCamera();
          return;
        }
        if (code === "KeyR") {
          e.preventDefault();
          if (!e.repeat) cameraRig.freeCamera.reset();
          return;
        }
        if (code === "BracketLeft" || code === "BracketRight") {
          e.preventDefault();
          cameraRig.freeCamera.adjustFov(code === "BracketLeft" ? -2 : 2);
          return;
        }
        if (FREE_CAM_MOVE_CODES.has(code)) {
          e.preventDefault();
          freeCamKeys.add(code);
          return;
        }
        // Alt is the slow-fly modifier in Free cam: never let Alt combos fall through to cockpit seat-nudge
        if (e.altKey) {
          e.preventDefault();
          return;
        }
      }

      // Alt + arrows, − / = (Page Up / Down) and [ / ] move the cockpit or dash view, saved for this car; Alt + 0 puts
      // it back. Nothing else sees a key pressed with Alt (the arrows don't drive, Alt + ← / → don't leave the page),
      // nor its repeats once Alt is let go before it. While an Alt key the player bound to a control is held, Alt is
      // that control and nothing else: it and the keys pressed with it drive as bound
      if ((code === "AltLeft" || code === "AltRight") && keyLookup.has(code)) boundAltsHeld.add(code);
      const altNudges = e.altKey && boundAltsHeld.size === 0;
      if (altNudges || cameraNudgeCodes.has(code)) {
        e.preventDefault();
        const step = altNudges ? nudgeStepForKey(code) : undefined;
        if (step !== undefined) {
          cameraNudgeCodes.add(code);
          const view = settings.camera;
          const car = carRigCar;
          if (isNudgeView(view)) setSettings((prev) => ({ ...prev, cameraNudges: stepNudge(prev.cameraNudges, car, view, step) }));
        }
        return;
      }

      // [ / ] narrow / widen the onboard FOV live, unless the player bound those keys to a control
      // In the cockpit and dash views they set this car's FOV for the view (the seat panel's FOV row); elsewhere the
      // base FOV every car shares
      if ((code === "BracketLeft" || code === "BracketRight") && !keyLookup.has(code)) {
        const step = code === "BracketLeft" ? -1 : 1;
        const view = settings.camera;
        const car = carRigCar;
        if (isNudgeView(view)) {
          setSettings((prev) => ({ ...prev, cameraNudges: stepNudge(prev.cameraNudges, car, view, { fovDeg: step * NUDGE_FOV_STEP_DEG }) }));
          return;
        }
        setSettings((prev) => {
          // On three screens with the true field of view, the step starts from it and leaves it for the player's own
          const trueFov = prev.screens.physicalFov ? screenRigNow() : null;
          const from = trueFov ? Math.round(physicalVerticalFovDeg(trueFov)) : (prev.cockpitFovDeg ?? this.snapshot.carCockpitFovDeg);
          return {
            ...prev,
            cockpitFovDeg: Math.round(clampFov(from + step)),
            screens: trueFov ? { ...prev.screens, physicalFov: false } : prev.screens,
          };
        });
        return;
      }

      // Support typing "/boost" anywhere to latch 350kW MGU-K + 425kW ICE Overboost ("/" starts it unless a control
      // is bound to that key)
      if (e.key && e.key.length === 1) {
        if (e.key === "/" && !keyLookup.has(code)) {
          slashCommandBuffer = "/";
          return;
        } else if (slashCommandBuffer.startsWith("/")) {
          slashCommandBuffer = (
            slashCommandBuffer + e.key.toLowerCase()
          ).slice(-6);
          if (slashCommandBuffer === "/boost") {
            // Latches on (never off), and only when the car grants the override
            if (physics.activateBoostOverride()) setLatch(true);
            slashCommandBuffer = "";
            return;
          }
          if ("/boost".startsWith(slashCommandBuffer)) {
            return;
          } else {
            slashCommandBuffer = "";
          }
        }
      }

      const action = keyLookup.get(code);
      if (!action) return;
      // The tow's key is held, not tapped (car-recovery.ts): the frame loop reads it while the prompt offers the tow
      if (action === "towToPit") {
        e.preventDefault();
        if (!replay.active) towKeysDown.add(code);
        return;
      }
      // Prevent browser built-in shortcuts (F7 caret browsing; Space or Enter activating a focused HUD button, Space
      // scrolling, Tab moving the focus, and arrows scrolling while actively driving — never intercepting ReplayBar,
      // RaceResults, or open dialogs/menus)
      const inOverlayNav =
        e.target instanceof Element && e.target.closest('[role="dialog"], [role="listbox"], [role="menu"]') !== null;
      if (
        action === "freeCamera" ||
        /^F\d+$/.test(code) ||
        (!replay.active &&
          !coolDown.active &&
          !inOverlayNav &&
          (code === "Space" || code === "Tab" || code === "Enter" || code.startsWith("Arrow")))
      ) {
        e.preventDefault();
      }
      // The MFD's dials (#561): each press, its repeats too, steps the MFD as a held D-pad does. A dial's original key
      // (− = , .) is the MFD's own to read, by the character typed (dialForCharacter in MultiPageMfd), as it always was
      if (isMfdDialKey(action)) {
        if (code !== ORIGINAL_MFD_DIALS[action].code) window.dispatchEvent(new Event(HUD_TOGGLE_EVENT[action]));
        return;
      }
      // The camera key: a tap changes the view (on release), held it opens the seat panel (no seat panel during replay)
      if (action === "camera") {
        if (replay.active) {
          if (!e.repeat) cycleCamera();
          return;
        }
        if (!e.repeat && cameraKeyHold === null) {
          cameraKeyHold = window.setTimeout(() => {
            cameraKeyHold = null;
            this.openSeatPanel();
          }, SEAT_PANEL_HOLD_MS);
        }
        return;
      }
      // Held controls ignore auto-repeat anyway; toggles must not flicker while a key is held
      if (isHeldKeyAction(action)) return holdKey(action);
      if (action === "shiftUp") heldKeys.gearUpHeld = true;
      // Held controls ignore auto-repeat anyway; one-shot actions must not flicker while a key is held
      if (e.repeat) return;
      runAction(action);
    };
    /** A held control's key is down */
    const holdKey = (action: HeldKeyAction) => {
      // During replay, driving keys (e.g. arrow keys used for timeline seek) must not steer or cancel autopilot
      if (replay.active) return;
      heldKeys[HELD_KEYS[action]] = true;
      if (DRIVER_KEYS.has(action) && physics.aiAutopilot && !coolDown.active) physics.aiAutopilot = false;
    };
    /**
     * The pause menu or the seat panel hands the car back: the keys still down hold again now, as their keydowns were
     * dropped while it was open and the browser repeats a held key only after the system's repeat delay (#171). Held
     * controls only, sorted as a keydown would: Free camera flies on its keys, Alt combos stay view nudges
     */
    const restoreHeldKeys = () => {
      const freeCam = isFreeCamInteractive();
      const driveCodes: string[] = [];
      for (const code of physicalKeys.restorable(keyLookup)) {
        if (cameraNudgeCodes.has(code)) continue;
        if (freeCam && FREE_CAM_MOVE_CODES.has(code)) freeCamKeys.add(code);
        else driveCodes.push(code);
      }
      const { actions, gearUpHeld } = heldActionsOf(driveCodes, keyLookup);
      for (const action of actions) holdKey(action);
      if (gearUpHeld) heldKeys.gearUpHeld = true;
    };

    this.runAction = (action) => {
      if (!disposed) runAction(action);
    };
    /** Every one-shot driving action, from the keyboard, a pad or the touch pads */
    const runAction = (action: DriveAction) => {
      switch (action) {
        case "shiftUp":
          heldKeys.shiftUp = true;
          break;
        case "shiftDown":
          heldKeys.shiftDown = true;
          break;
        case "neutral":
          heldKeys.neutral = true;
          break;
        case "aero":
          heldKeys.toggleX = true;
          break;
        case "boostLatch":
          setLatch(!this.snapshot.boostLatch);
          break;
        case "overtake":
          heldKeys.overtake = true;
          break;
        case "camera":
          cycleCamera();
          break;
        case "freeCamera":
          this.toggleFreeCamera();
          break;
        case "tvCamera":
          this.toggleTvCamera();
          break;
        case "racingLine":
          handleToggleRacingLine();
          break;
        case "restart":
          restartRun();
          break;
        case "flyingLap":
          this.restartFlyingLap();
          break;
        case "replay":
          this.toggleReplay();
          break;
        case "mouseSteer":
          setSettings((prev) => ({ ...prev, mouseSteer: !prev.mouseSteer }));
          break;
        case "mute":
          this.toggleMute();
          break;
        case "nextTrack":
          this.nextTrack();
          break;
        case "autopilot":
          this.toggleAutopilot();
          break;
        case "pitLimiter":
          pitStop.toggleLimiter();
          break;
        // Ultra: the visor's tear-off (open cars, from the driver's eye)
        case "tearOff":
          windscreenWater.tearOff();
          break;
        // The car's own extras (extra-switches.ts): the LC-GT3's doors and bonnet, which open only with the car stopped
        case "extraA":
        case "extraB": {
          const fx = carRig.getExtFx?.();
          if (fx && !replay.active) pressExtraSwitch(fx, EXTRA_SWITCH_SLOT[action], physics.telemetry.speedKmh);
          break;
        }
        case "driveMode": {
          // A hybrid's or an electric car's next mode (`ElectricDriveData`), round to the first again
          const tuner = physics.getLiveTunerState?.() ?? physics.telemetry.liveTuner;
          const modes = tuner?.driveModes?.length ?? 0;
          if (modes > 1) this.setLiveTuner({ driveMode: ((tuner?.driveMode ?? 0) + 1) % modes });
          break;
        }
        case "mpsPresetCycle": {
          const presets = settings.tunerPresets;
          if (presets.length > 0) {
            const tuner = physics.getLiveTunerState?.() ?? physics.telemetry.liveTuner;
            const matched = matchingLiveTunerPresetIndex(presets, tuner);
            const base = matched >= 0 ? matched : lastPresetSlot;
            this.applyLiveTunerPreset((base + 1) % presets.length);
          }
          break;
        }
        case "mpsPreset1":
          this.applyLiveTunerPreset(0);
          break;
        case "mpsPreset2":
          this.applyLiveTunerPreset(1);
          break;
        case "mpsPreset3":
          this.applyLiveTunerPreset(2);
          break;
        case "mpsPreset4":
          this.applyLiveTunerPreset(3);
          break;
        case "headlights": {
          const onNow = shouldHeadlightsBeOn(headlightMode, skyConditions.elevationDeg, getTrackEnv().weather.rainIntensity);
          headlightMode = onNow ? "off" : "on";
          syncHeadlightSpots();
          lastWeatherHudMs = -Infinity;
          break;
        }
        // The HUD owns these panels
        case "mfd":
        case "mfdPage":
        case "mfdUp":
        case "mfdDown":
        case "mfdPrev":
        case "mfdNext":
        case "hud":
        case "board":
        case "gtSimList":
          window.dispatchEvent(new Event(HUD_TOGGLE_EVENT[action]));
          break;
      }
    };

    const restartRun = () => {
      // A multiplayer race is restarted by the host, from the pause menu
      const race = raceNow();
      if (race.kind === "mp") return;
      if (race.kind === "practice") return this.restartFlyingLap();
      if (!this.allowRestart()) return;
      // Out of a replay first (the reset does that), then the car moves
      this.resetRun("restart");
      startAiRace(race.field, raceSetupNow(), settings.profile, undefined, settings.autoGearbox);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      physicalKeys.keyUp(e.code);
      const effect = keyUpRelease(e.code, e.target, keyLookup);
      towKeysDown.delete(e.code);
      if (effect.releaseAll) {
        towKeysDown.clear();
        releaseHeldKeys();
        clearCameraKeyState();
        return;
      }
      cameraNudgeCodes.delete(e.code);
      boundAltsHeld.delete(e.code);
      freeCamKeys.delete(e.code);
      if (effect.clearCameraHold && cameraKeyHold !== null) {
        window.clearTimeout(cameraKeyHold);
        cameraKeyHold = null;
        if (effect.allowCameraCycle && !this.snapshot.paused && !this.snapshot.seatPanel) cycleCamera();
      }
      if (effect.clearGearUpHeld) heldKeys.gearUpHeld = false;
      if (effect.heldFlag) heldKeys[effect.heldFlag] = false;
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseout", onMouseOut);
    const stopMouseButtons = mouseButtons.listen(window, document, (t) => t !== null && (t === renderer.domElement || t === container));
    window.addEventListener("pointerdown", onCursorPointerDown);
    document.addEventListener("mouseleave", onCursorLeave);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    let resizeRaf = 0;
    const onResize = () => {
      // The middle of the window moved under the pointer: the mouse pedals wait for it again
      mousePedals.release();
      // A headset fixes the canvas while it presents; the page is sized again when it ends
      if (!container || renderer.xr.isPresenting) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      renderer.setSize(w, h);
      if (screensNow) {
        layoutScreens(true);
        return;
      }
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      postFx.setSize(w, h);
    };
    const onViewportChange = () => {
      onResize();
      // Mobile browsers often finish laying out 100dvh a frame after orientationchange / fullscreenchange
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        onResize();
      });
    };
    const containerRo = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    containerRo?.observe(container);
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onViewportChange);
    document.addEventListener("fullscreenchange", onViewportChange);
    document.addEventListener("webkitfullscreenchange", onViewportChange);
    window.visualViewport?.addEventListener("resize", onResize);

    // A hidden tab stops the frame loop: zero the wheel rather than leave it holding the last force
    const onVisibilityChange = () => {
      // (the gap in the frames is the player's own doing: no grace for the start's and the limits' watches)
      pageAwaySinceFrame = true;
      if (!document.hidden) {
        shownAtMs = performance.now();
        return;
      }
      // A clip's sound pass: no frames run while hidden but the mix goes on (the tap's runs still come), so the
      // pass holds now and starts over when the page is back
      if (clipRun?.sound) holdClipSoundNow?.(clipRun);
      wheelFfb.stop();
      releaseHeldKeys();
      clearTouchInputs();
      physicalKeys.clear();
      clearCameraKeyState();
      // The first frames back are no measure of the frame rate
      governor.interrupt();
    };
    // Leaving the page: zero worker-side FFB (`{ type: "ffb", op: "stop" }` via `wheelFfb.stop()`) and send immediate
    // page-side WebHID stop commands (`emergencyStop`), as no later promise may run
    const onPageHide = () => {
      clearTouchInputs();
      wheelFfb.stop();
      simWorker?.post({ type: "ffb", op: "emergencyStop" });
      webHidFfb.emergencyStop();
    };
    // Back from the back/forward cache: the wheel was stopped on the way out
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) void webHidFfb.resume();
    };
    // Keys held while focus leaves the window (Cmd-Tab, a system dialog) never get their keyup
    const onWindowBlur = () => {
      setCursorHidden(false);
      // (its keyup goes to another window: a tow key left "held" would tow the car the next time it stands)
      towKeysDown.clear();
      releaseHeldKeys();
      clearTouchInputs();
      physicalKeys.clear();
      // Their keyups go to another window: the keys would stay swallowed, and a held camera key would open the panel
      clearCameraKeyState();
      // (a gap in the frames now is the player's own doing: frame-gap.ts)
      pageAwaySinceFrame = true;
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("blur", onWindowBlur);

    let lastTimeMs = performance.now();
    /** The frame-rate cap: when the scene was last drawn, and the time since that the next drawn frame shows */
    let lastDrawMs = lastTimeMs;
    let pendingDrawS = 0;
    /** A replay clip being recorded (recordClip) */
    let clipRun: ClipRun | null = null;
    /** The last frame that drew the scene (a frame can give up drawing after it began: a relight) */
    let clipDrawnMs = -1;
    /** Stops the clip under way (set once recordClip's helpers exist) */
    let endClipNow: ((finished: boolean) => void) | null = null;
    /** Holds a clip's sound pass (set with recordClip's helpers) */
    let holdClipSoundNow: ((run: ClipRun) => void) | null = null;
    /** `?perf=1`: the page's own simulation in this frame (ms) */
    let frameSimMs = 0;
    let lastHudSyncMs = 0;
    const telemetryOutScheduler = new TelemetryOutScheduler(TELEMETRY_OUT_HZ);
    /** The last live telemetry packet sent: the rest packet on leaving the track is built from it */
    let lastTelemetryOutPacket: TelemetryOutPacket | null = null;
    // Instant / full-race replay: session clock while driving, live pose saved while replaying, and camera target adapter
    let replayClockS = 0;
    let lastReplayPushS = -1;
    /** An online race: the replay clock at the player's flag (null before it), and whether a replay has been opened since */
    let replayFlagClockS: number | null = null;
    let replayOpenedOnline = false;
    /** A remote player's last estimated gear, so the recorded gear holds at a steady speed (their packets carry none) */
    const replayEstGear = new Map<string, number>();
    /** Each recorded frame's cars, filled into the same objects every time; the AI race's rows by code, for them */
    const replayFramePool = new ReplayFramePool();
    const replayRowByCode = new Map<string, RaceStandingEntry>();
    /** Contacts, wall hits and best laps seen between recorded frames, written as the replay's events */
    const replayMoments = new ReplayMomentWatch();
    const replaySaved = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
    /** What the others are sent while the replay plays: the car parked where it was left */
    const replayParkedVel = new THREE.Vector3();
    const replayPlayerVel = new THREE.Vector3();
    const replayFocusVel = new THREE.Vector3();
    let replayPlayerS = 0;
    let replayPlayerTelemetry: CarTelemetry = { ...physics.telemetry };
    let replayFocusTelemetry: CarTelemetry = { ...physics.telemetry };
    let replayFocusCarFrame: ReplayCarState | null = null;
    /**
     * Watching (no car of its own on the road): the car picked to follow (null: the camera picks), the camera's own
     * pick and when it took it, the car followed now, and the cars in running order (for cycling through them)
     */
    let watchPick: string | null = null;
    let watchAutoId: string | null = null;
    let watchAutoSinceMs = 0;
    let watchFollowing: string | null = null;
    let watchOrder: string[] = [];
    const watchTelemetry: CarTelemetry = { ...physics.telemetry };
    /** The camera's own pick holds at least this long before it cuts to another fight (ms) */
    const WATCH_AUTO_HOLD_MS = 10_000;
    /** Cars closer than this to the car ahead (s) are a fight worth following */
    const WATCH_FIGHT_S = 1.2;
    /**
     * Watching: the car to follow this frame among the cars drawn (in the race when there is one): the one picked, else
     * the closest fight, else the leader. Also keeps the running order for cycling
     */
    const watchTargetOf = (peers: readonly InterpolatedPeerState[], raceId: string | null, nowMs: number): InterpolatedPeerState | null => {
      // (in a race its cars, a room's AI cars among them; in the lobby whoever drives there)
      const cars = raceId ? peers.filter((p) => p.race?.id === raceId) : [...peers];
      cars.sort((a, b) => (b.race?.dist ?? b.trackS) - (a.race?.dist ?? a.trackS));
      watchOrder = cars.map((p) => p.peerId);
      if (cars.length === 0) return null;
      const picked = watchPick !== null ? cars.find((p) => p.peerId === watchPick) : undefined;
      if (picked) return picked;
      const held = watchAutoId !== null ? cars.find((p) => p.peerId === watchAutoId) : undefined;
      if (held && nowMs - watchAutoSinceMs < WATCH_AUTO_HOLD_MS) return held;
      let best: InterpolatedPeerState = cars[0];
      let bestGapS = Infinity;
      for (let i = 1; i < cars.length; i++) {
        const a = cars[i - 1];
        const b = cars[i];
        if (a.race?.fin != null || b.race?.fin != null || b.inPit) continue;
        const gapS = ((a.race?.dist ?? 0) - (b.race?.dist ?? 0)) / Math.max(10, b.speedKmh / 3.6);
        if (gapS < bestGapS) {
          bestGapS = gapS;
          best = b;
        }
      }
      const next = bestGapS <= WATCH_FIGHT_S ? best : cars[0];
      if (next.peerId !== watchAutoId) {
        watchAutoId = next.peerId;
        watchAutoSinceMs = nowMs;
      }
      return next;
    };
    /** The frame the replay last drew, and the followed car's last seconds of inputs, for the replay HUD */
    let replayFrameNow: ReplayFrame | null = null;
    const replayTrace = new Float32Array(4 * REPLAY_TRACE_MAX);
    /** Frames are being recorded (last frame's call): a contact between frames is one of the recording's moments */
    let replayRecordingNow = false;
    /** The highlights reel: where each highlight plays, and the one on (null: not playing them) */
    let replayReel: { windows: { fromS: number; toS: number }[]; index: number } | null = null;
    const replayCamCar: { -readonly [K in keyof CameraRigCar]: CameraRigCar[K] } = {
      telemetry: replayFocusTelemetry,
      worldPosition: new THREE.Vector3(),
      worldQuaternion: new THREE.Quaternion(),
      wheelbaseM: physics.wheelbaseM,
      cgHeightM: physics.cgHeightM,
      rideHeightOffsetM: 0,
      pitchRad: 0,
      rollRad: 0,
      yawRateRadS: 0,
      vxMs: 0,
      vyMs: 0,
      sMeters: 0,
      lateralOffsetM: 0,
    };
    const replayPeerState = (car: ReplayCarState, timeS: number, wheelDir: number): InterpolatedPeerState => {
      const vel = replay.buffer.velocityAt(timeS, car.id, new THREE.Vector3());
      const rpm = wheelDir === 0 ? 0 : wheelDir * wheelRpmAtSpeed(car.speedKmh);
      const look = replayNames.get(car.id);
      return {
        peerId: car.id,
        driverCode: look?.code ?? "",
        teamColorHex: look?.color ?? GHOST_CAR_COLOR,
        vehicle: look?.vehicle,
        // A remote player's own livery and name, as the live car had them (the rig is not repainted on the way in or out)
        ...(look?.liveryId !== undefined ? { liveryId: look.liveryId } : {}),
        ...(look?.customLivery ? { customLivery: look.customLivery } : {}),
        ...(look?.name ? { name: look.name } : {}),
        position: new THREE.Vector3(car.x, car.y, car.z),
        quaternion: new THREE.Quaternion(car.qx, car.qy, car.qz, car.qw),
        linearVelocity: vel,
        steerAngle: steerAngleOf(car.steer),
        wheelRPMs: [rpm, rpm, rpm, rpm],
        throttle: car.throttle,
        brake: car.brake,
        trackS: car.s ?? 0,
        speedKmh: car.speedKmh,
        gear: car.gear,
        rpm: car.rpm,
        isAiPeer: look?.isAiPeer ?? true,
        // The frames hold the body's pose: the rig rests the wheels on the road under each corner
        wheels: { ground: physics.groundQuery ?? null },
      };
    };
    /** The moments this car touched another online (for a report), newest last */
    const reportMoments: ReportMoment[] = [];
    this.reportMoments = () => {
      const raceId = mpRaceOf(raceNow())?.start.id;
      return raceId ? reportMoments.filter((m) => m.raceId === raceId) : [];
    };
    this.reportClip = (markReplayS) =>
      buildReportClip(replay.buffer, {
        markS: markReplayS,
        focusId: "player",
        labelOf: (id) => (id === "player" ? (settings.profile.code || "YOU").slice(0, 3).toUpperCase() : (replayNames.get(id)?.code ?? id.slice(0, 4))),
        centreline: track.samples.filter((_, i) => i % 2 === 0).map((p) => ({ x: p.position.x, z: p.position.z })),
      });
    const buildReplayCarOptions = (): ReplayCarOption[] => {
      const playerCode = (settings.profile.code || "YOU").slice(0, 3).toUpperCase();
      const playerColor = settings.profile.color || "#CCFF00";
      const cars = replay.buffer.carIds().map((id) => {
        if (id === "player") return { id, label: playerCode, color: playerColor, isPlayer: true };
        const info = replayNames.get(id);
        return {
          id,
          label: info?.code || id.slice(0, 3).toUpperCase(),
          color: info?.color ?? GHOST_CAR_COLOR,
          isPlayer: false,
        };
      });
      // The player first, then by driver code (an online player's id is random)
      return cars.sort((a, b) => (a.isPlayer ? -1 : b.isPlayer ? 1 : a.label.localeCompare(b.label)));
    };
    /** The followed car for the replay HUD: from the frame drawn, or (just opened, or moved while paused) the time's own */
    const replayViewNow = (): ReplayCarView | null => {
      const rp = replay;
      if (!rp.active) return null;
      const frame = replayFrameNow && replayFrameNow.t === rp.timeS ? replayFrameNow : rp.buffer.frameAt(rp.timeS);
      if (!frame) return null;
      const traceCount = rp.buffer.inputTrace(rp.focusedCarId, rp.timeS, REPLAY_TRACE_S, replayTrace);
      return replayCarView(frame, rp.focusedCarId, replayTrace, traceCount);
    };
    const publishReplayUi = () => {
      const rp = replay;
      setReplayUi({
        active: rp.active,
        timeS: rp.timeS,
        startS: rp.buffer.startS,
        endS: rp.buffer.endS,
        playing: rp.playing,
        speed: rp.speed,
        canFlashback: rp.active && canFlashbackNow(),
        focusedCarId: rp.focusedCarId,
        cars: rp.cars,
        lapMarkers: rp.lapMarkers,
        kept: keptAside !== null,
        ...(rp.buffer.windowFull ? { windowMinutes: Math.round(rp.buffer.maxSeconds / 60) } : {}),
        view: replayViewNow(),
        highlights: rp.highlights,
        reel: replayReel ? { index: replayReel.index, count: replayReel.windows.length } : null,
      });
    };
    /**
     * Plays highlight `index` of the reel (its car followed, from a few seconds before), or the next one the last didn't
     * already show; false past the last one
     */
    const reelGo = (from: number): boolean => {
      const rp = replay;
      const reel = replayReel;
      const index = reel ? nextReelIndex(reel.windows, from) : -1;
      if (!reel || index < 0) {
        replayReel = null;
        return false;
      }
      reel.index = index;
      rp.timeS = reel.windows[index].fromS;
      rp.prevTimeS = rp.timeS;
      rp.speed = 1;
      rp.playing = true;
      const h = rp.highlights[index];
      if (h && rp.focusedCarId !== h.carId && rp.cars.some((c) => c.id === h.carId)) rp.focusedCarId = h.carId;
      // A cut to another moment: the camera starts afresh there
      cameraRig.reset();
      audio?.resync();
      return true;
    };
    const canFlashbackNow = (): boolean => {
      // The kept replay is a race already over: nothing to drive on from
      if (keptAside) return false;
      const race = raceNow();
      return canFlashback({
        raceKind: race.kind,
        // A career round counts as the week's race does: no rewinding it (its redo is a mulligan)
        weeklyChallengeRace: race.kind === "ai" && (race.rules !== undefined || raceOverride !== null),
        timeTrialActive: timeTrial !== null,
        qualifyingActive: quali !== null || multiplayerSync.activeQualifying !== null,
        inOnlineRoom: isInOnlineRoom(multiplayerSync.status, peersOnTrack),
        aiRacePhase: race.kind === "ai" ? race.field.phase : undefined,
      });
    };
    const replayLastFocusPos = new THREE.Vector3();
    const replayLastFocusQuat = new THREE.Quaternion();
    let replayLastFocusId: string | null = null;
    /** Sound source id currently loaded on `audio` while a replay is focused on another car (null when player's own bank is active) */
    let replayAudioSoundId: string | null = null;
    const replayAudioPeersScratch: InterpolatedPeerState[] = [];
    const restorePlayerAudioSound = () => {
      if (replayAudioSoundId === null) return;
      const own = soundFor(carIdNow);
      if (replayAudioSoundId !== own.id) audio?.setCar(own);
      replayAudioSoundId = null;
    };
    const exitReplay = () => {
      const rp = replay;
      if (!rp.active) return;
      // A clip under way stops with the replay
      endClipNow?.(false);
      rp.active = false;
      rp.focusedCarId = "player";
      replayLastFocusId = null;
      replayFrameNow = null;
      replayReel = null;
      restorePlayerAudioSound();
      audio?.resync();
      clearCameraOverride();
      // The replay only moved the drawn car (the physics never left the live pose): put the drawing back
      physics.worldPosition.copy(replaySaved.pos);
      physics.worldQuaternion.copy(replaySaved.quat);
      // The kept replay closes: the run's own recording is the replay again
      if (keptAside) {
        replay.buffer = keptAside.buffer;
        replayNames = keptAside.names;
        keptAside = null;
      }
      cameraRig.reset();
      publishReplayUi();
    };
    const openReplay = (opts: { fromStart?: boolean; play?: boolean } = {}): boolean => {
      if (disposed) return false;
      const rp = replay;
      // Not in an online room's practice, nor in an online race until it is over for the player (canOpenReplay); in an
      // online race the others go on seeing the car parked where it was left (the frame's state sent to them)
      const race = raceNow();
      if (
        !canOpenReplay({
          raceKind: race.kind,
          inOnlineRoom: isInOnlineRoom(multiplayerSync.status, peersOnTrack),
          classified: race.kind === "mp" && physics.telemetry.runId === runId && physics.telemetry.race?.results !== undefined,
          // (the run's own recording, wherever the kept replay put it)
          recordedS: (keptAside?.buffer ?? rp.buffer).durationS,
          onTrack: appPhaseNow === "driving",
        })
      ) {
        return false;
      }
      if (race.kind === "mp") replayOpenedOnline = true;
      // The run's own replay over the kept one: the kept one closes first (its recording goes back aside)
      if (keptAside) exitReplay();
      return beginReplay(opts);
    };
    /** Opens the replay on `replay.buffer` as it is now (the run's, or the kept race's) */
    const beginReplay = (opts: { fromStart?: boolean; play?: boolean }): boolean => {
      const rp = replay;
      if (!rp.active) {
        replaySaved.pos.copy(physics.worldPosition);
        replaySaved.quat.copy(physics.worldQuaternion);
      }
      rp.active = true;
      rp.playing = opts.play ?? false;
      rp.speed = 1;
      rp.timeS = opts.fromStart
        ? rp.buffer.startS
        : Math.max(rp.buffer.startS, rp.buffer.endS - REPLAY_OPEN_BACK_S);
      rp.prevTimeS = rp.timeS;
      rp.wheelRotRad = physics.wheelRotationRad;
      rp.focusedCarId = "player";
      replayLastFocusId = null;
      replayAudioSoundId = soundFor(carIdNow).id;
      rp.cars = buildReplayCarOptions();
      rp.lapMarkers = rp.buffer.lapMarkers();
      rp.highlights = findHighlights(rp.buffer, replayPhoneClass ? MAX_HIGHLIGHTS_PHONE : MAX_HIGHLIGHTS);
      replayReel = null;
      // Neutralise live G-forces, surface/kerb/slip and stall flags so replay cameras and audio start clean
      replayPlayerTelemetry = sanitizeReplayTelemetry(physics.telemetry);
      replayFocusTelemetry = sanitizeReplayTelemetry(physics.telemetry);
      if (rp.playing) this.unlockAudio();
      audio?.resync();
      cameraRig.reset();
      publishReplayUi();
      return true;
    };
    /**
     * Opens the last online race's kept replay (canOpenKeptReplay: on track outside an online race, in the car raced):
     * the run's own recording waits aside, unrecorded to, until it closes. The car stays parked as for any replay
     */
    const openKeptReplay = (opts: { fromStart?: boolean; play?: boolean } = {}): boolean => {
      if (disposed || !keptReplay) return false;
      if (
        !canOpenKeptReplay({
          onTrack: appPhaseNow === "driving",
          inOnlineRace: raceNow().kind === "mp",
          sameCar: keptReplay.carId === carIdNow,
          recordedS: keptReplay.buffer.durationS,
        })
      ) {
        return false;
      }
      if (replay.active) {
        if (keptAside) return true;
        exitReplay();
      }
      keptAside = { buffer: replay.buffer, names: replayNames };
      replay.buffer = keptReplay.buffer;
      replayNames = keptReplay.names;
      return beginReplay({ fromStart: opts.fromStart ?? true, play: opts.play ?? true });
    };
    const flashbackReplay = (): boolean => {
      const rp = replay;
      if (!rp.active || !canFlashbackNow()) return false;
      const frame = rp.buffer.frameAt(rp.timeS);
      const car = frame?.cars.find((c) => c.id === "player");
      if (!car) return false;
      const rewindS = Math.max(0, replayClockS - rp.timeS);
      const prevLapCount = physics.telemetry.lapCount;
      const crossedLine = (car.lap !== undefined && car.lap < prevLapCount) || (Boolean(car.outLap) && !physics.telemetry.outLap);
      const targetS = car.s ?? physics.sMeters;
      const inLastSector = !track.pointToPoint && targetS >= finalCornerStartS;
      // Invalidate before and after restoring pose so both the worker's immediate placement report and local twin see it
      physics.invalidateLap?.();
      const playerPose = poseFromReplayCar(car);
      if (physics.restorePose) physics.restorePose(playerPose);
      else physics.teleportToDistance(targetS, playerPose.speedMs);
      wheelFfb.stop();
      physics.invalidateLap?.();
      // Invalidate the current lap in LapRecorder & reconcile TrackLimitsMonitor watches for the rewound window
      lapRecorder.invalidateCurrentLap();
      trackLimits.noteFlashback(performance.now(), rewindS, { crossedLine, inLastSector });
      // In an AI race, rewind every AI car and race clock together so there are no teleport glitches
      const field = aiFieldOf(raceNow());
      if (field?.restoreField && frame) {
        const poses: FieldCarRestorePose[] = [];
        for (const c of frame.cars) {
          const p = poseFromReplayCar(c);
          poses.push({
            id: c.id,
            x: c.x,
            y: c.y,
            z: c.z,
            qx: c.qx,
            qy: c.qy,
            qz: c.qz,
            qw: c.qw,
            yawRad: p.yawRad,
            speedMs: p.speedMs,
            ...(c.s !== undefined ? { s: c.s } : {}),
            ...(c.distM !== undefined ? { distM: c.distM } : {}),
            ...(c.pit ? { pitLane: true } : {}),
          });
        }
        field.restoreField(poses, rewindS);
      }
      // Practice damage goes back to what it was then (an AI race's field keeps the player's own)
      if (raceNow().kind === "practice") damageFeed.rewind(practiceDamage, rp.timeS);
      // Truncate the replay buffer from the flashback point forward so future replays stay coherent
      rp.buffer.truncateAfter(rp.timeS);
      // (the best laps and contacts seen since are gone with it: seen afresh from here)
      replayMoments.reset();
      replayClockS = rp.timeS;
      lastReplayPushS = rp.timeS;
      rp.active = false;
      rp.focusedCarId = "player";
      replayLastFocusId = null;
      replayFrameNow = null;
      replayReel = null;
      restorePlayerAudioSound();
      audio?.resync();
      clearCameraOverride();
      cameraRig.reset();
      physics.aiAutopilot = false;
      // Release any held keys (e.g. F = Flashback & half throttle) so resuming driving has no throttle blip
      releaseHeldKeys();
      publishReplayUi();
      return true;
    };
    this.exitReplay = () => {
      if (!disposed) exitReplay();
    };
    this.openReplay = (opts) => openReplay(opts);
    this.openKeptReplay = (opts) => openKeptReplay(opts);
    this.flashbackReplay = () => (disposed ? false : flashbackReplay());
    this.toggleReplay = () => {
      if (disposed) return;
      if (replay.active) return exitReplay();
      openReplay({ fromStart: false, play: false });
    };
    // A replay clip under way (replay-clip/): the replay runs at a fixed step from its start to its end
    const endClip = (finished: boolean) => {
      const run = clipRun;
      if (!run) return;
      clipRun = null;
      run.sound?.tap?.stop();
      const rp = replay;
      rp.timeS = THREE.MathUtils.clamp(run.saved.timeS, rp.buffer.startS, rp.buffer.endS);
      rp.prevTimeS = rp.timeS;
      rp.speed = run.saved.speed;
      rp.playing = false;
      pendingDrawS = 0;
      audio?.setMuted(settings.audio.muted);
      audio?.resync();
      publishReplayUi();
      if (finished) run.sink.done();
      else run.sink.aborted();
    };
    endClipNow = endClip;
    this.drawHeight = () => renderer.domElement.height;
    // The picture pass: the replay steps one frame of the clip per drawn frame, muted (its sound would run fast or slow)
    const startClipPicture = (run: ClipRun) => {
      const rp = replay;
      run.sound = null;
      // One step before the start: the first drawn frame steps onto it
      rp.timeS = run.startS - 1 / run.sink.fps;
      rp.prevTimeS = rp.timeS;
      rp.speed = 1;
      rp.playing = true;
      pendingDrawS = 0;
      audio?.setMuted(true);
      audio?.resync();
    };
    // The sound pass: the replay waits at the pre-roll until the mix is being taken, then keeps to the sound's clock
    // (the frame loop); the tap's runs are cut to the clip as they come
    const startClipSound = (run: ClipRun, restarts: number) => {
      const rp = replay;
      const ctx = audio?.context;
      const mix = audio?.mix;
      if (!ctx || !mix) return endClip(false);
      const pass: ClipSoundPass = {
        prerollS: Math.min(CLIP_SOUND_PREROLL_S, Math.max(0, run.startS - rp.buffer.startS)),
        tap: null,
        g0: null,
        window: null,
        lastFrameMs: -1,
        restarts,
        held: false,
        sinceMs: performance.now(),
      };
      run.sound = pass;
      rp.timeS = run.startS - pass.prerollS;
      rp.prevTimeS = rp.timeS;
      rp.speed = 1;
      rp.playing = false;
      audio?.setMuted(settings.audio.muted);
      audio?.resync();
      this.unlockAudio();
      void startMixTap(ctx, mix, (first, left, right) => {
        const w = pass.window;
        if (clipRun !== run || run.sound !== pass || pass.held || !w) return;
        w.take(first, left, right, (l, r) => run.sink.sound?.pcm(l, r));
        // (the sink may have stopped the clip: its encoder failed)
        if (clipRun !== run || !w.complete) return;
        pass.tap?.stop();
        try {
          run.sink.sound?.done();
        } catch {
          return endClip(false);
        }
        if (clipRun === run) startClipPicture(run);
      }).then(
        (tap) => {
          if (clipRun !== run || run.sound !== pass || pass.held) return tap?.stop();
          if (!tap) return endClip(false);
          pass.tap = tap;
          run.sink.sound?.begin(tap.sampleRate);
        },
        () => {
          if (clipRun === run && run.sound === pass) endClip(false);
        }
      );
    };
    // Paused, hidden or stalled under the sound pass: the mix went on without the replay. The tap stops and the pass
    // waits; it starts over once the frames run again
    const holdClipSound = (run: ClipRun) => {
      const pass = run.sound;
      if (!pass || pass.held) return;
      pass.tap?.stop();
      pass.tap = null;
      pass.g0 = null;
      pass.window = null;
      pass.held = true;
      replay.playing = false;
      replay.timeS = run.startS - pass.prerollS;
      replay.prevTimeS = replay.timeS;
    };
    holdClipSoundNow = holdClipSound;
    this.clipSoundRate = () => (audio?.context && audio.mix && mixTapAvailable() ? audio.context.sampleRate : null);
    this.recordClip = (sink) => {
      const rp = replay;
      if (disposed || !rp.active || clipRun || renderer.xr.isPresenting || !(sink.fps > 0)) return null;
      const startS = Math.max(rp.buffer.startS, Math.min(sink.startS, rp.buffer.endS));
      const endS = Math.min(rp.buffer.endS, Math.max(sink.endS, startS));
      if (endS - startS < 1 / sink.fps) return null;
      if (sink.sound && this.clipSoundRate() === null) return null;
      const run: ClipRun = {
        sink,
        startS,
        endS,
        // Both passes see the replay from the same camera and car: the sound's voices and panning follow them
        cameraMode: cameraOverride ?? settings.camera ?? DEFAULT_DRIVING_CAMERA,
        sound: null,
        index: 0,
        total: clipFrameCount(startS, endS, sink.fps),
        saved: { timeS: rp.timeS, speed: rp.speed },
      };
      clipRun = run;
      replayReel = null;
      if (sink.sound) startClipSound(run, 0);
      else startClipPicture(run);
      publishReplayUi();
      return () => {
        if (clipRun === run) endClip(false);
      };
    };

    this.resetRun = (reason) => {
      if (disposed) return;
      runId++;
      wheelFfb.stop();
      // The crew's tyres were for the run just ended: the car starts the next on the ones it had before its first stop
      if (preStopCompound !== null) {
        const own = preStopCompound;
        if (physics.tireCompound !== own) this.setTireCompound(own);
        preStopCompound = null;
      }
      // A restart from the pause menu during the pre-race show is a wish to race: the show hands over (it is not
      // played again for the same round)
      if (reason === "restart") this.preRaceShow?.startNow();
      exitReplay();
      clearCameraOverride();
      resetCarSurface(carRig.root);
      // A new run starts with the doors and bonnet shut
      const extFxReset = carRig.getExtFx?.();
      if (extFxReset) setPanels(extFxReset, false);
      // An online race's recording is kept for the lobby (until the next online race); any other run's goes
      if (keepsOnlineReplay({ onlineRace: replayHoldsOnlineRace, recordedS: replay.buffer.durationS })) keepOnlineReplay();
      else {
        replay.buffer.clear();
        replayNames.clear();
      }
      replayHoldsOnlineRace = false;
      fitReplayWindow();
      publishKeptReplay();
      replayEstGear.clear();
      replayMoments.reset();
      replayFlagClockS = null;
      replayOpenedOnline = false;
      if (this.snapshot.replayAvailable) this.publish({ replayAvailable: false });
      onRunReset(reason);
      if (reason === "race") localContactSafety.clearSpawnProtection();
      else localContactSafety.armSpawnProtection(performance.now());
      jumpWatch.reset();
      // (a tow under way ends with the run: `pitStop.reset` below lets the car go)
      immobile.reset();
      immobileNow = null;
      tow.cancel();
      retireAsk.reset();
      towUnder = null;
      towMove = null;
      recoveryNow = undefined;
      rollingSpeedWatch.reset();
      wasRollingFormation = false;
      reactionWatch.reset();
      startClutch.active = false;
      gridHeldLastFrame = false;
      startClutchIn = 0;
      kbInput.padClutch = 0;
      // Race control and the cameras start over with the run (the car is about to be put somewhere else)
      if (reason === "session") {
        mpPracticeBestMs = null;
        mpPracticeSeenLap = null;
      }
      // The car is repaired: practice's damage starts over, an online race's is handed to the car again next frame
      damageFeed.restart(physics.telemetry);
      physics.setDamageEffects?.(null);
      practiceDamage.reset();
      practiceWreckS = 0;
      trackLimits.reset(limitsSessionOf(raceNow()), limitsRulesOf(raceNow()));
      wallDeletedLaps.clear();
      lapMarks.strikes.length = 0;
      lapMarks.offs.length = 0;
      lapMarks.autopilot.length = 0;
      cameraRig.reset();
      lapRecorder.reset();
      physics.aiAutopilot = false;
      physics.aiSpeedCapMs = Infinity;
      physics.aiLineBiasM = 0;
      kbInput.throttle = 0;
      kbInput.brake = 0;
      kbInput.clutch = 0;
      kbPedalAssist.reset();
      // A standing start or a restart goes out on the tyre the road calls for (unless the player picked one)
      if (reason === "session" || reason === "restart" || reason === "race") this.fitRecommendedTyre(false);
      pitStop.reset(physics.tireCompound);
      pitMissCalled = false;
      pitSpeedingS = 0;
    };
    this.replayTogglePlay = () => {
      if (clipRun) return;
      if (!replay.playing) {
        if (replay.speed > 0 && replay.timeS >= replay.buffer.endS - 0.05) {
          replay.timeS = replay.buffer.startS;
          replay.prevTimeS = replay.timeS;
        } else if (replay.speed < 0 && replay.timeS <= replay.buffer.startS + 0.05) {
          replay.timeS = replay.buffer.endS;
          replay.prevTimeS = replay.timeS;
        }
        this.unlockAudio();
      }
      replay.playing = !replay.playing;
      audio?.resync();
      publishReplayUi();
    };
    this.replaySeek = (tS) => {
      if (clipRun) return;
      replayReel = null;
      replay.timeS = THREE.MathUtils.clamp(tS, replay.buffer.startS, replay.buffer.endS);
      audio?.resync();
      publishReplayUi();
    };
    this.replaySpeed = (speed) => {
      if (clipRun) return;
      replayReel = null;
      replay.speed = speed;
      // Shuttle behavior: picking a playback speed while paused starts playing unless already pinned at that boundary
      if (!replay.playing && ((speed < 0 && replay.timeS > replay.buffer.startS + 0.05) || (speed > 0 && replay.timeS < replay.buffer.endS - 0.05))) {
        replay.playing = true;
        this.unlockAudio();
      }
      audio?.resync();
      publishReplayUi();
    };
    this.replayStepFrame = (dir) => {
      if (clipRun) return;
      if (!replay.active) return;
      replayReel = null;
      replay.playing = false;
      replay.timeS = THREE.MathUtils.clamp(replay.timeS + dir / REPLAY_HZ, replay.buffer.startS, replay.buffer.endS);
      audio?.resync();
      publishReplayUi();
    };
    this.replayFocusCar = (carId) => {
      if (clipRun || !replay.active || replay.focusedCarId === carId) return;
      if (!replay.cars.some((c) => c.id === carId)) return;
      replay.focusedCarId = carId;
      audio?.resync();
      cameraRig.reset();
      publishReplayUi();
    };
    this.replayPlayHighlights = () => {
      if (clipRun || !replay.active || replay.highlights.length === 0) return;
      replayReel = { windows: highlightWindows(replay.highlights, replay.buffer.startS, replay.buffer.endS), index: 0 };
      this.unlockAudio();
      reelGo(0);
      publishReplayUi();
    };
    this.replaySkipHighlight = () => {
      if (clipRun || !replayReel) return;
      // Past the last one the reel ends where it is, paused
      if (!reelGo(replayReel.index + 1)) replay.playing = false;
      publishReplayUi();
    };
    this.replayStopHighlights = () => {
      if (!replayReel) return;
      replayReel = null;
      publishReplayUi();
    };
    this.replayCycleCar = (dir) => {
      if (!replay.active || replay.cars.length <= 1) return;
      const idx = Math.max(0, replay.cars.findIndex((c) => c.id === replay.focusedCarId));
      const next = replay.cars[(idx + dir + replay.cars.length) % replay.cars.length];
      if (next) this.replayFocusCar(next.id);
    };
    this.watchFocus = (peerId) => {
      if (watchPick === peerId) return;
      watchPick = peerId;
      watchAutoId = null;
      cameraRig.reset();
    };
    this.watchCycle = (dir) => {
      const order = watchOrder;
      if (order.length === 0) return;
      const at = order.indexOf(watchFollowing ?? "");
      const next = order[(at < 0 ? 0 : at + dir + order.length) % order.length];
      this.watchFocus(next);
    };

    // Horizon-Stabilized Sim Camera State
    /** The player car drawn at the frame time (its physics pose carried forward by the unstepped remainder) */
    const renderCarPos = new THREE.Vector3();
    /** The player car's tyres on its ground, at the pose it is drawn at (refreshed in place every frame) */
    const playerWheels: WheelSeating = { ground: null, position: renderCarPos, quaternion: new THREE.Quaternion() };
    // The player's tyres' wear and heat as they look, and the field's estimate from them (tyre-look.ts)
    const playerTyreLooks: TyreLook[] = [];
    const fieldLookScratch: TyreLook = { wear: 0, heat: 0, grain: 0, blister: 0, pickup: 0 };
    // Cockpit extras, created once the LC26 model has loaded: the wheel's LCD (live wing mirrors hoisted above applyGraphics)
    let wheelDisplay: F1WheelScreen | null = null;
    /**
     * WebGPU, a car switched to mid-session: its mirrors' first drawn frame shows their live glass (as the loading's
     * warm-up frame does, showLiveForWarmUp), so the sun's shadow pass builds the live glass's pipeline then, in the
     * menus, not on the first cockpit frame (three's compileAsync does not build the sun's cascaded shadow pipelines
     * the real pass uses: pass-precompile.ts's shadow job left it to that draw). The glass shows its unrendered rear view
     * for that one frame
     */
    let mirrorsAfterSwitch = false;
    let liveMirrorsFrame: WingMirrors | null = null;
    const armLiveMirrorsFrame = () => {
      wingMirrors?.setFar(planNow?.halfMirrors ? WING_MIRROR_HALF_FAR_M : WING_MIRROR_FAR_M);
      if (!mirrorsAfterSwitch || !wingMirrors) return;
      mirrorsAfterSwitch = false;
      liveMirrorsFrame = wingMirrors;
    };
    /** The target the main view draws the scene into, for the mirrors' glass precompile (both renderers) */
    const mirrorScreenTarget = () => postFx.composer.inputBuffer as THREE.RenderTarget | null;
    // The car's rear view leaves out the circuit meshes with nothing in its view, as the probe's faces do
    // (`?profile`: window.__lcMirrorReach.enabled switches it alone, to compare)
    const mirrorReachSwitch = { enabled: true };
    if (profiling) Object.assign(window, { __lcMirrorReach: mirrorReachSwitch });
    const mirrorReach = {
      hideOutside: (camera: THREE.Camera) => {
        if (mirrorReachSwitch.enabled) reflectionProbe.viewReach.hideOutside(camera);
      },
      restore: () => reflectionProbe.viewReach.restore(),
    };
    // (the HUD's virtual mirror too)
    virtualMirror.setReach(mirrorReach);
    /** The LC26 body the wheel display and mirrors above were built for */
    let lc26ExtrasFor: THREE.Object3D | null = null;
    /** The ported body (`PORTED_BODY`) whose mirrors.ini mirrors were looked for: a livery can bring another body */
    let portedMirrorsFor: THREE.Object3D | null = null;
    /** Whether a ported car's outside mirrors are on screen, for the HUD mirror: held a second after each change */
    let carMirrorsHeld = false;
    let carMirrorsHeldAtMs = -Infinity;
    // The AMG GT3 Evo body's dash screen, shift lights, mirrors and rear-view monitor, once its GLB has loaded
    let gt3Dash: Gt3DashDisplay | null = null;
    // A ported body's wheel screen and shift lights (the 496R's, LC-LMDH's), once its GLB has loaded under the rig
    let portedDash: PortedWheelDash | null = null;
    let portedProbeFrame = 0;
    const lapDelta = new LapDeltaTracker(track.totalLengthM);
    /** The run the delta's reference was last kept for: a race starts with none (`clearLapTimes`) */
    let lapDeltaRun = 0;
    // Race control measures what a course cut saved against this: the best lap, else the car's own speed profile
    const stretchRefS = (fromM: number, toM: number): number | null => {
      const best = lapDelta.referenceGapS(fromM, toM, track.totalLengthM);
      if (best !== null) return best;
      const guide = physics.brakingGuide?.speedMs;
      return guide ? stretchTimeS(guide, track.totalLengthM, fromM, toM) : null;
    };
    // The dash view's placement and the player's moves of the onboard views
    const onboardViews = new OnboardViews();
    // Race control: judges every excursion past the track limits (see TrackLimitsMonitor); resetRun and setRace start
    // its session over
    const trackLimits = new TrackLimitsMonitor();
    /** Laps race control deleted for barrier contact: the lap card says so */
    const wallDeletedLaps = new Set<number>();
    /**
     * The race's track-limits verdicts by lap, for the career's clean laps and incidents (`raceLapMarks`): every
     * excursion judged, and every strike among them, on the race's own lap count (the race status's `lap`); and the laps
     * the autopilot drove some of (not the player's driving: no clean lap, no pace). Kept beside the judging, never read
     * by it
     */
    const lapMarks: { strikes: number[]; offs: number[]; autopilot: number[] } = { strikes: [], offs: [], autopilot: [] };
    this.raceLapMarks = () => ({ strikes: [...lapMarks.strikes], offs: [...lapMarks.offs], autopilot: [...lapMarks.autopilot] });
    /** The wheel went while it could not pause the game (menus, loading): it pauses once the car is driven again */
    let wheelLostPending = false;
    /** The player drove last frame: gyro steering takes its centre again when the car is handed back */
    let gyroWasDriving = false;
    /** The same for the phone's tilt steering a controller: its straight ahead is taken again (unless one is saved) */
    let phoneTiltWasDriving = false;
    /** The touch tilt's settings as phone tilt reads them, rebuilt only when the touch settings change */
    let phoneTiltTouch: PlayerSettings["touch"] | null = null;
    let phoneTiltTuning: TiltTrackerTuning | null = null;
    const readPhoneTilt = () => (phoneTiltTuning ? (phoneTilt.steer(phoneTiltTuning) ?? undefined) : undefined);
    /** The pause menu, the seat panel or a lost GPU context held the car last frame */
    let frozenLastFrame = false;
    const displayExtra: { deltaMs: number | null; presetNotice: { name: string; seq: number } | null } = {
      deltaMs: null,
      presetNotice: null,
    };
    // The view camera: every view's placement, the menus' orbit and the driver's neck; told to start over when the
    // run does and when the replay moves the drawn car
    const cameraRig = new CameraRig(camera, track);
    // The title screen left alone this long tours the circuit from the air (menu-aerial.ts); reduced motion holds one frame
    const menuIdle = new MenuIdleWatch(window);
    const reducedMotion = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    const airSunDir = new THREE.Vector3(0, 1, 0);
    const airSunColor = new THREE.Color(0, 0, 0);
    const airSkyColor = new THREE.Color(0, 0, 0);
    const camFxPos = new THREE.Vector3();
    const camFxDir = new THREE.Vector3();
    const camFxTo = new THREE.Vector3();
    const camFxTarget = new THREE.Vector3();
    /** The player's camera effects at speed this frame (camera-feel.ts) */
    const camFeel: CameraFeelFrame = { fovAddDeg: 0, shake: 0, vignette: 0, radialBlur: 0 };
    /** Predict display time (display-lead.ts): the other cars' led positions, the player's effects' led view of the car */
    const leadPeerScratch: THREE.Vector3[] = [];
    const fxPeerScratch: InterpolatedPeerState[] = [];
    const ledPlayer = new LedPlayer();
    const leadOffset = new THREE.Vector3();
    /** Refreshes from the animation frame to the screen (one fewer with a low-latency canvas) */
    const displayFramesAhead = lowLatencyActive ? DISPLAY_FRAMES_AHEAD_LOW_LATENCY : DISPLAY_FRAMES_AHEAD;
    /** Road detail blur: where the camera was on the last drawn frame (null: start over) */
    let roadBlurLastCam: THREE.Vector3 | null = null;
    let aerialOverlayOff = false;
    // polish:B the podium shot takes the camera for a few seconds after a race; the drive's cameras start over after it
    const podium = new PodiumDirector(track, () => {
      cameraRig.reset();
      camera.layers.enable(OVERLAY_LAYER);
    });
    this.podium = podium;
    // How the full-screen podium's aerial is filmed (set each frame)
    const podiumView: PodiumView = { fogDensity: 0.00035, still: false };
    // The career's pre-race show takes the camera while it plays; the drive's cameras start over after it
    const preRaceShow = new PreRaceShowDirector(
      track,
      () => {
        cameraRig.reset();
        camera.layers.enable(OVERLAY_LAYER);
        showWheel = null;
      },
      // A press moved the show on: its cue goes there with it (the clock follows the music)
      (showTimeS) => music.jumpShow((preRaceShow.getSnapshot().timeline?.musicFromS ?? 0) + showTimeS)
    );
    this.preRaceShow = preRaceShow;
    // The GT-Like start camera: round the player's car while the grid waits, handed back before the lights (the
    // controls stay live); the drive's cameras start over after it, as after the show
    const startCamera = new StartCameraPlan();
    let startShot: StartCameraShot = { active: false, progress: 0, elapsedS: 0 };
    let startShotWas = false;
    // Behind the race results (show/results-backdrop.ts): the HUD's word that they are up, the drive's level under
    // them (1 as the player set it, 0 silent), and the orbit's clock
    let resultsShown = false;
    let resultsMix = 1;
    let resultsMixWas = 1;
    let resultsOrbitS = 0;
    let resultsOrbitWas = false;
    this.setResultsShown = (on) => {
      resultsShown = on;
    };
    const showWheelAt = new THREE.Vector3();
    /**
     * The drawn car's front wheel for the show's tyre shot: the model's own wheel node, looked up once per car, or
     * where the front wheel sits in the car's bounds (a model without wheel nodes)
     */
    let showWheel: { rig: SimCarRig; node: THREE.Object3D | null; local: THREE.Vector3 | null } | null = null;
    const showFrontWheel = (rig: SimCarRig): THREE.Vector3 | null => {
      if (showWheel?.rig !== rig) {
        const f1 = (rig as Partial<F1CarRig2026>).wheelMeshes?.[0];
        const node = rig.root.getObjectByName("WHEEL_LF") ?? rig.root.getObjectByName("WHEEL_RF") ?? f1 ?? null;
        showWheel = { rig, node, local: node ? null : frontWheelInBounds(rig.root) };
      }
      if (showWheel.node) return showWheel.node.getWorldPosition(showWheelAt);
      return showWheel.local ? showWheelAt.copy(showWheel.local).applyMatrix4(rig.root.matrixWorld) : null;
    };
    const deviceInput = new DeviceInputReader();
    /** Per-axle tyre slip read from the car's telemetry each frame, for the keyboard pedal help */
    const kbAxleSlip = createAxleSlipSample();
    // The other cars, heard where they are from the active camera
    const opponentAudio = new OpponentAudio();
    const opponentSound = (p: InterpolatedPeerState): CarSoundSource =>
      opponentLiveryOf(p)?.sound ?? carForVehicle(p.vehicle ?? "lc26").sound;
    const trackEnv = getTrackEnv();
    // Time of day / weather look: the sky follows the session's WeatherState at 10 Hz, the HUD badge at 2 Hz
    let lastSkyMs = -Infinity;
    let lastWeatherHudMs = -Infinity;
    /** The weather restart the windscreen's water belongs to (`TrackEnvironment.weatherRestarts`) */
    let glassRestarts = trackEnv.weatherRestarts;
    let weatherHudKey = "";
    const skyConditions = { elevationDeg: 14, azimuthDeg: 127, cloud: 0, rain: 0, windVxMs: 0, windVzMs: 0 };
    // Each session's clouds come from a seed of their own, new whenever the weather's conditions change. Only the look
    // depends on it, so it stays on this client. `?cloudseed=N` fixes it (and logs the cloud types each one picks)
    const cloudSeedParam = new URLSearchParams(window.location.search).get("cloudseed");
    const fixedCloudSeed = cloudSeedParam !== null && Number.isFinite(Number(cloudSeedParam)) ? Math.floor(Number(cloudSeedParam)) : null;
    let cloudConditions: SessionConditions | null = null;
    if (cloudSeedParam !== null) {
      (window as unknown as { __lcCloudSeed?: (seed: number) => string[] }).__lcCloudSeed = (seed) => {
        env.setCloudSeed(seed);
        env.setConditions(skyConditions);
        return env.cloudTypes;
      };
    }
    const rainCamPos = new THREE.Vector3();
    /** The beams lighting the rain (the player's first) and the order the others' are taken in */
    const rainBeams: HeadlightBeam[] = Array.from({ length: RAIN_BEAMS }, () => ({ pos: new THREE.Vector3(), dir: new THREE.Vector3(), intensity: 0, range: 1 }));
    const rainBeamOrder: number[] = [];
    /** Ultra's beams in the air: each lit lamp's own beam (the player's and the others'), and the list handed to the post chain */
    const volumeLampBeams: HeadlightBeam[] = [];
    const volumeBeams: HeadlightBeam[] = [];
    /** The beams whose pools shine on the wet road (wet-road-lamps.ts pickWetRoadBeams): the player's and the others' */
    const wetPlayerBeam: HeadlightBeam = { pos: new THREE.Vector3(), dir: new THREE.Vector3(), intensity: 0, range: 1 };
    const wetBeams: HeadlightBeam[] = [];
    /** `?profile`: the beams' sheen on and off, and its strength, within one session (A/B stills of the same moment) */
    const wetBeamDebug = { on: true, gain: 1 };
    if (profiling) (window as unknown as { __lcWetBeams?: typeof wetBeamDebug }).__lcWetBeams = wetBeamDebug;
    const rainLamp = new THREE.Color();
    /**
     * WebGPU: the street lamps nearest the camera, lighting the streaks under them (rain-fx.ts RainLight.lamps) as
     * their spot lights light the ground: each pool's whole light, whichever light paints the ground (as lightAt's media)
     */
    const rainStreakLamps = Array.from({ length: RAIN_STREAK_LAMPS }, () => ({
      pos: new THREE.Vector3(),
      color: new THREE.Color(),
      dir: new THREE.Vector3(),
      cosOuter: 0,
      cosInner: 0,
    }));
    const rainStreakPick: number[] = [];
    const rainStreakDist: number[] = [];
    const pickRainStreakLamps = (): number => {
      if (webgpuKit === null || venueNight?.mode !== "lamps") return 0;
      const lights = venueNight.lampLights;
      rainStreakPick.length = 0;
      for (let i = 0; i < lights.length; i++) {
        const d = Math.hypot(lights[i].x - rainCamPos.x, lights[i].z - rainCamPos.z);
        if (d > 55) continue;
        rainStreakDist[i] = d;
        rainStreakPick.push(i);
      }
      rainStreakPick.sort((a, b) => rainStreakDist[a] - rainStreakDist[b]);
      const n = Math.min(RAIN_STREAK_LAMPS, rainStreakPick.length);
      const night = nightShareOf(skyConditions.elevationDeg);
      for (let k = 0; k < n; k++) {
        const l = lights[rainStreakPick[k]];
        const out = rainStreakLamps[k];
        out.pos.set(l.x, l.y, l.z);
        out.dir.set(l.targetX - l.x, l.targetY - l.y, l.targetZ - l.z).normalize();
        out.color.copy(l.color).multiplyScalar(l.intensity * night);
        out.cosOuter = Math.cos(l.angle);
        out.cosInner = Math.cos(l.angle * (1 - l.penumbra));
      }
      return n;
    };
    const rainCamPrev = new THREE.Vector3();
    const rainCamVel = new THREE.Vector3();
    let rainCockpitCarId: CarId = carIdNow;
    let rainCockpitChassis: THREE.Object3D = carRig.chassisGroup;
    let rainCockpitEye: THREE.Vector3 | null = null;
    let cachedCockpitCarId: CarId | null = null;
    let cachedCockpitEyeX = NaN;
    let cachedCockpitEyeY = NaN;
    let cachedCockpitEyeZ = NaN;
    let cachedCockpitHasEye = false;
    let cachedCockpitVol: CockpitRainVolume | null = null;
    const soloCars: SimulatorCar[] = [];
    /** A private room's AI drivers, on its host, from the grid to the flag (room-ai.ts) */
    const roomAiHost = new RoomAiHost();
    /** Their qualifying times, made on the host from a reference lap (they never drive in qualifying) */
    const roomAiQualifying = new RoomAiQualifying();
    const roomCars: SimulatorCar[] = [];
    const remoteWake: WakeEmitterCar[] = [];
    /** Other players on this circuit last frame (a room's lobby included): the mirror's auto mode shows for them */
    let peersOnTrack = 0;
    const ghostPos = new THREE.Vector3();
    const guardSelf: GuardBody = { x: 0, z: 0, vx: 0, vz: 0 };
    /** Online race control: when this car last reported a contact with each other car (host clock, ms) */
    const contactReportedAt = new Map<string, number>();
    const localContactSafety = new LocalContactSafety();
    localContactSafety.armSpawnProtection(performance.now());
    /** Contact safety as last judged: its ghost goes out with the car's state (`onlineTail`: the last tail's, online) */
    let localSafety: LocalSafetyState = { ghost: false, reason: null };
    /**
     * Online, the worker steps the car in lockstep with the frames (every device: as the page would step it), and its
     * state after a frame's step reaches the page only after the frame. What a frame does with the car after its step
     * (the race's lap clock and standing, track limits, contact safety, race control's intake, the room's AI cars,
     * contact with the other cars and the damage it does) waits for that state: it runs at the start of the next frame,
     * before anything else reaches the car, on the frame's own data (its time, its race frame, the other cars as drawn
     * for it), and its contact pushes wait for the car's next step (`heldContacts`), as on the page. So the car, its
     * contacts and the race's results are the page's to the bit, a frame later (`verify-online-sim-worker.ts`).
     * Everything else does it in the frame, as before
     */
    let onlineTail: (() => void)[] = [];
    /** The car and the race the waiting tail is about: another car, or another session, drops it */
    let onlineTailOf: { car: SimulatorCar; race: SessionRace } | null = null;
    /** The room's AI cars as the last tail left them: drawn on the host until the next (`onlineTail`) */
    let roomAiDrawn: InterpolatedPeerState[] = [];
    /**
     * Online, contact pushes on the car (the other players' cars, a room's AI cars) wait for its next step, so the page
     * and the worker see the same car until then (`HeldContacts`)
     */
    const heldContacts = new HeldContacts();
    /**
     * The worker's state a tail reads is from after the frame by more than this (ms): the car ran on by the worker's
     * clock while the next frame was late (a stall). Its contacts that frame are skipped: the other cars are where they
     * were drawn before it. So are they for a state from before the frame (`tailStateAway`)
     */
    const TAIL_STATE_AHEAD_MAX_MS = 2;
    /** The frames' time (s) since track limits last judged the car: a tail with no state of its frame yet waits */
    let trackLimitsWaitS = 0;
    /** The other cars as drawn for a frame, kept for its tail online (their objects change as their packets arrive) */
    const keepPeers = (peers: readonly InterpolatedPeerState[]): InterpolatedPeerState[] =>
      peers.map((p) => ({
        ...p,
        position: p.position.clone(),
        quaternion: p.quaternion.clone(),
        linearVelocity: p.linearVelocity.clone(),
        ...(p.race ? { race: { ...p.race } } : {}),
      }));
    const runOnlineTail = () => {
      const blocks = onlineTail;
      const of = onlineTailOf;
      if (blocks.length === 0) return;
      onlineTail = [];
      onlineTailOf = null;
      if (!of || of.car !== physics || of.race !== raceNow()) return;
      for (const block of blocks) block();
    };
    const pitProbeHit: GroundHit = {
      height: 0,
      nx: 0,
      ny: 1,
      nz: 0,
      surface: "road",
      grip: 1,
      props: DEFAULT_SURFACE_TABLE.road,
      source: "",
    };
    const isInPitlaneAt = (x: number, z: number, y: number): boolean =>
      Boolean(physics.groundQuery?.query(x, z, y + 0.5, pitProbeHit) && pitProbeHit.surface === "pitlane");
    const radarInvQ = new THREE.Quaternion();
    // Audio cue edges: DRS available / open last frame, shift beep armed for this gear, rolling-start 3-2-1-GREEN
    const spotter = new SpotterEngine();
    const flagCues = new FlagCues();
    let cueDrsAvail = false;
    let cueDrsOpen = false;
    let cueShiftArmed = true;
    let cueGear = 0;
    let cueRollingRunId = -1;
    let cueRollingActive = false;
    let cueRollingCountdown: number | undefined = undefined;
    const radarRel = new THREE.Vector3();
    const radarFwd = new THREE.Vector3();
    const ghostQuat = new THREE.Quaternion();
    const ghostVel = new THREE.Vector3();
    const carVelWorldScratch = new THREE.Vector3();
    /** The car's velocity as a frame's tail reads it online (`onlineTail`) */
    const tailVelScratch = new THREE.Vector3();
    /**
     * What the HUD is told of the other cars, and the proximity radar's blips, with the pools they are written into.
     * A frame fills the pooled rows again instead of building one per car; the HUD commit (hud-telemetry.ts) copies
     * their values into its own rows, so what React is showing is never written into
     */
    const telemetryPeersScratch: NonNullable<CarTelemetry["peers"]> = [];
    const telemetryPeerPool: NonNullable<CarTelemetry["peers"]> = [];
    const blankPeerRow = () => ({ peerId: "", driverCode: "", teamColorHex: "", trackDistanceM: 0, speedKmh: 0, gapSeconds: 0, isAiPeer: false });
    const radarBlips: RadarBlip[] = [];
    const radarBlipPool: RadarBlip[] = [];
    const blankRadarBlip = (): RadarBlip => ({ x: 0, z: 0, yaw: 0, color: "" });

    // Loading: once both GLBs have settled (loaded or given up), compile every shader before the
    // first frame is drawn, then let the loading screen offer to continue
    const loadStartMs = performance.now();
    let warmupStarted = false;
    /** The warm-up has let the loading screen go: done, failed, or given up on by the watchdog */
    let warmupSettled = false;
    /** The physical sky was started with the warm-up (startSkyForWarmUp) */
    let skyStarted = false;
    /**
     * The physical sky (Medium, High, Ultra) starts with the warm-up, not after it. Started after, its precompute ran
     * on into the menus or the drive, and its materials and the post chain's sky stage compiled where it ended (5 to 17
     * programs mid-drive when Drive came first). On WebGPU it also sets the renderer's context node, which is in every
     * material's key: every material built its nodes again on the first frames after the warm-up
     */
    const startSkyForWarmUp = () => {
      if (skyStarted || gpuLost || disposed) return;
      skyStarted = true;
      env.startPhysicalSky();
      this.applyGraphics();
    };
    /** When the shaders' step began (ms), -1 before */
    let shadersStartMs = -1;
    const settleWarmup = () => {
      if (warmupSettled || disposed) return;
      warmupSettled = true;
      setMenuReady(true);
      setCircuitWarming(false);
      const nowMs = performance.now();
      console.info(
        `[gpu] session ready after ${(nowMs - loadStartMs).toFixed(0)} ms` +
          (shadersStartMs >= 0 ? ` (assets ${(shadersStartMs - loadStartMs).toFixed(0)} ms, shaders ${(nowMs - shadersStartMs).toFixed(0)} ms)` : "")
      );
      markLoad("ready", programCount());
      endPoolWarmUp();
      // WebGPU: ready once the first frame drawn after the warm-up is on screen (readyAfterFrame), not before it. That
      // frame is the first the loading screen leaves to show; drawn while it fades, any pipeline the warm-up missed
      // compiled behind a picture already gone (a renderer swap to Ultra on Windows: an empty page for seconds, then the
      // half-built frames). A frame that never comes (a hidden tab) lets it go after READY_FRAME_WAIT_MS
      if (prepared) {
        readyAfterFrame = true;
        readyFrameTimer = window.setTimeout(publishReady, READY_FRAME_WAIT_MS);
      } else setAssetsReady(true);
      // A warm-up given up on before it began: the sky starts now
      startSkyForWarmUp();
    };
    /** WebGPU: the next drawn frame lets the loading screen go once the GPU has finished it (settleWarmup) */
    let readyAfterFrame = false;
    let readyFrameTimer: number | undefined;
    const publishReady = () => {
      if (readyFrameTimer !== undefined) window.clearTimeout(readyFrameTimer);
      readyFrameTimer = undefined;
      readyAfterFrame = false;
      if (!disposed && !this.snapshot.assetsReady) setAssetsReady(true);
    };
    const readyOnFrameDone = () => {
      if (!readyAfterFrame) return;
      readyAfterFrame = false;
      // Drawn: the wait is the GPU's now, however long its pipelines take
      if (readyFrameTimer !== undefined) window.clearTimeout(readyFrameTimer);
      readyFrameTimer = undefined;
      void gpuLayer.finished().then(publishReady, publishReady);
    };
    let loggedFirstFrame = false;
    let trackLoadStarted = !host.deferTrackModel;
    let trackLoadStartedMs = trackLoadStarted ? loadStartMs : Infinity;
    triggerTrackLoad = () => {
      if (disposed || trackLoadStarted) return;
      trackLoadStarted = true;
      trackLoadStartedMs = performance.now();
      builtCircuit.startModelLoad();
    };
    /**
     * The menus' own warm-up: once the car has settled, ONLY the garage hall and the player's car (not the circuit,
     * opponents, track maps or circuit shadows) are compiled, on both WebGL and WebGPU, so the showroom opens quickly
     * while the circuit downloads and warms up behind it.
     */
    let menuWarmupStarted = false;
    let menuWarmupSettled = false;
    const startMenuWarmup = () => {
      menuWarmupStarted = true;
      noteLoadStep("menus: car and garage warm-up");
      // One frame later the car model has been swapped in by its own (earlier) listener
      requestAnimationFrame(() => {
        if (disposed || gpuLost) return;
        const prepareCarForShowroom = () => {
          scene.updateMatrixWorld();
          prepareHeadlightMaterialsUnder(carRig.root);
          prepareCarSurfaceNow(carRig.root);
          patchCarsInOrder("showroom", [carRig.root]);
        };
        let compiled: Promise<unknown>;
        if (prepared) {
          // WebGPU: wait for any in-flight precompile to clear, ensure the sky's contextNode and the garage's PMREM env
          // are built while idle, then precompile only the hall + car for the scene pass, probe and car passes.
          compiled = compileIdle(renderer).then(() => {
            if (disposed || gpuLost) return;
            startSkyForWarmUp();
            showroomGarage.ensureBuilt();
            prepareCarForShowroom();
            const target = postFx.composer.inputBuffer as THREE.RenderTarget | null;
            const skip = () => disposed || gpuLost || warmupSettled;
            const prepare = () => {
              showroomGarage.place(carRig.root.position, carRig.root.quaternion);
              showroomGarage.begin(carRig.root);
            };
            const restore = () => showroomGarage.end();
            const hooks = { prepare, restore, skip };
            const jobs: Promise<unknown>[] = [
              precompile(renderer, showroomGarage.root, camera, target, hooks, "precompile showroom hall", scene),
              precompile(renderer, carRig.root, camera, target, hooks, "precompile showroom car", scene),
            ];
            const probeView = reflectionProbe.filmingView();
            if (probeView) {
              jobs.push(precompile(renderer, showroomGarage.root, probeView.camera, probeView.target, hooks, "precompile showroom probe", scene));
            }
            if (webgpuKit) {
              for (const root of [showroomGarage.root, carRig.root]) {
                for (const p of webgpuKit.carPassPrecompiles(renderer, postFx as WebGPUPostFx, scene, root, env.sunLight, camera, headlightShadowLights())) {
                  jobs.push(
                    precompile(
                      renderer,
                      root,
                      p.camera ?? camera,
                      p.target,
                      {
                        prepare: () => {
                          prepare();
                          p.prepare();
                        },
                        restore: () => {
                          p.restore();
                          restore();
                        },
                        skip,
                      },
                      `${p.label.replace("car model", "showroom")}`,
                      scene
                    )
                  );
                }
              }
            }
            return Promise.all(jobs);
          });
        } else {
          // WebGL: compile ONLY the garage hall + car (compileView snapshots lights, fog and environment synchronously
          // before showroomGarage.end() runs, so even sliced Firefox passes compile with the hall's lighting).
          try {
            prepareCarForShowroom();
            showroomGarage.place(carRig.root.position, carRig.root.quaternion);
            showroomGarage.begin(carRig.root);
            const stop = () => disposed || gpuLost || warmupSettled;
            const target = postFx.composer.inputBuffer;
            const probeView = reflectionProbe.filmingView();
            const jobs: Promise<unknown>[] = [
              compileView(renderer, scene, camera, { target, only: showroomGarage.root, stop }),
              compileView(renderer, scene, camera, { target, only: carRig.root, stop }),
            ];
            if (probeView) {
              jobs.push(compileView(renderer, scene, probeView.camera, { target: probeView.target, only: showroomGarage.root, leaveOut: carRig.root, stop }));
            }
            compiled = Promise.all(jobs);
          } catch (err) {
            compiled = Promise.reject(err);
          } finally {
            showroomGarage.end();
          }
        }
        compiled
          .catch((err) => console.warn("Garage warm-up failed (its first frames will compile instead)", err))
          .finally(() => {
            if (!disposed) {
              menuWarmupSettled = true;
              setMenuReady(true);
              // An early circuit's parse waited for this (checkAssets)
              if (builtCircuit.modelBytesEarly) recheckAssets();
            }
          });
      });
    };
    /**
     * Background circuit warm-up while the player is in the showroom (`appPhase === "title"`, or the first-run setup
     * over the same garage: Drive's first press goes there, and its end brought a cold second loading screen):
     * compiles the circuit's shaders/pipelines in tiny non-blocking slices and trickle-uploads its textures so clicking
     * Drive hits a warm cache without hitching showroom frames. Stops immediately if the player hits Drive or leaves
     * the garage.
     */
    const BG_UPLOAD_BYTES = 4 * 1024 * 1024;
    let bgWarmupStarted = false;
    const bgUploadedTextures = new WeakSet<THREE.Texture>();
    /** The garage is up behind the menus (the title screen, the first-run setup): the background warm-up may run */
    const inGarage = () => appPhaseNow === "title" || appPhaseNow === "wizard";
    const startBackgroundCircuitWarmup = () => {
      if (bgWarmupStarted || warmupStarted || warmupSettled || disposed || gpuLost) return;
      bgWarmupStarted = true;
      noteLoadStep(`${appPhaseNow}: circuit warm-up in the background`);
      const bgStop = () => disposed || gpuLost || warmupStarted || warmupSettled || !inGarage();
      void (async () => {
        await afterPaint();
        await afterPaint();
        if (bgStop()) {
          bgWarmupStarted = false;
          return;
        }
        try {
          if (prepared) await compileIdle(renderer);
          if (bgStop()) return;
          await visualFx.renewPrewarmed();
          if (bgStop()) return;
          startSkyForWarmUp();
          scene.updateMatrixWorld();
          putNightLightsOn();
          const warmRigs = parkedRigRoots();
          for (const root of [carRig.root, ...warmRigs]) prepareHeadlightMaterialsUnder(root);
          for (const root of [carRig.root, ...warmRigs]) prepareCarSurfaceNow(root);
          const allRigs: THREE.Object3D[] = [carRig.root];
          visualFx.forEachRigRoot((r) => allRigs.push(r));
          patchCarsInOrder("bg-warm-up", allRigs);

          if (prepared) {
            const wxStart = getTrackEnv().weather;
            postFx.setReflective?.(wetnessFromWater(wxStart.waterMm) > 0.05 || circuitWaterCount() > 0);
            postFx.setRain?.(wxStart.rainIntensity, 0);
            const around = { prepare: () => {}, restore: () => {}, hold: false, skip: bgStop };
            for (const part of [...builtCircuit.sceneGroup.children]) {
              if (bgStop()) return;
              await precompileSceneViews("bg circuit", part, around);
            }
            if (!bgStop()) await compileTrackMaps(true, false, bgStop);
          } else {
            const target = postFx.composer.inputBuffer;
            const probeView = reflectionProbe.filmingView();
            await compileView(renderer, scene, camera, {
              target,
              only: builtCircuit.sceneGroup,
              budgetMs: 4,
              sliced: true,
              stop: bgStop,
            });
            if (bgStop()) return;
            if (probeView) {
              await compileView(renderer, scene, probeView.camera, {
                target: probeView.target,
                only: builtCircuit.sceneGroup,
                leaveOut: carRig.root,
                budgetMs: 4,
                sliced: true,
                stop: bgStop,
              });
            }
            if (bgStop()) return;
            await compileShadowCasters(
              renderer,
              scene,
              camera,
              {
                target,
                only: builtCircuit.sceneGroup,
                budgetMs: 4,
                sliced: true,
                stop: bgStop,
              },
              shadowDepthKeep
            );
          }

          if (bgStop()) return;
          const bgTextures = new Set<THREE.Texture>();
          const isTex = (v: unknown): v is THREE.Texture =>
            Boolean(v && typeof v === "object" && (v as THREE.Texture).isTexture && !(v as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture);
          builtCircuit.sceneGroup.traverse((o) => {
            const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
            if (!mat) return;
            for (const m of Array.isArray(mat) ? mat : [mat]) {
              for (const v of Object.values(m)) if (isTex(v) && !bgUploadedTextures.has(v)) bgTextures.add(v);
            }
          });
          const queue = [...bgTextures];
          for (let i = 0; i < queue.length; ) {
            if (bgStop()) return;
            let sliceBytes = 0;
            do {
              const tex = queue[i++];
              renderer.initTexture(tex);
              bgUploadedTextures.add(tex);
              sliceBytes += textureBytes(tex);
            } while (i < queue.length && sliceBytes < BG_UPLOAD_BYTES);
            await afterPaint();
          }
          if (!bgStop()) console.info(`[gpu] background circuit warm-up ready while in showroom (${queue.length} textures uploaded)`);
        } catch (err) {
          console.warn("[gpu] background circuit warm-up stopped early (Drive will finish it)", err);
        } finally {
          if (!warmupStarted && !warmupSettled && !inGarage()) bgWarmupStarted = false;
        }
      })();
    };
    const settledTask = (t: { status: string }) => t.status === "done" || t.status === "failed";
    /**
     * WebGL with parallel compile (Chrome, Edge): programs made ahead of a draw link off the main thread, and the
     * warm-up and the graphics cover wait for them (linksDone) instead of letting the draw's first use wait on the main
     * thread, where each link is an HLSL compile on Windows. Without it (Firefox) a program is ready as three reads it
     */
    const parallelLinks = !prepared && hasParallelCompile(renderer);
    /** The physical sky's state (its precompute ends on its own time, and what shows changes the frame's programs) */
    const skyKey = () => {
      const sky = env.physicalSky;
      return sky ? `${sky.ready}|${sky.showing}|${sky.cloudsActive}|${sky.aerialActive}` : "";
    };
    /** WebGL: the renderer's programs (none on WebGPU) */
    const programList = (): readonly LinkingProgram[] => (renderer.info as unknown as { programs?: readonly LinkingProgram[] | null }).programs ?? [];
    /**
     * `made` linked, waited for a frame at a time (parallel compile), for at most LINK_WAIT_MAX_MS: a link that never
     * reports itself done (a lost context) is left to its draw rather than holding the loading or a cover for ever
     */
    const linksDone = async (made: readonly LinkingProgram[], stop: () => boolean, eachFrame?: () => void): Promise<void> => {
      const until = performance.now() + LINK_WAIT_MAX_MS;
      while (made.some((p) => p.isReady && !p.isReady()) && !stop() && performance.now() < until) {
        eachFrame?.();
        await afterPaint();
      }
    };
    /** The shaders' row on the loading screen (0-1), never going back */
    let shaderBarAt = 0;
    const shaderBar = (frac: number) => {
      const f = Math.min(1, Math.max(shaderBarAt, frac));
      if (f <= shaderBarAt && shaderBarAt > 0) return;
      shaderBarAt = f;
      assetProgress.progress("shaders", { loaded: Math.round(f * 1000), total: 1000 });
    };
    /**
     * Parallel compile: the programs linked of those the loading's compile made, and the materials drawn ahead of those
     * compiled: the first SHADER_LINK_SHARE of the shaders' row, and the count the loading screen shows meanwhile (the
     * warm-up's steps are the rest)
     */
    const shaderLinks = (linked: number, total: number) => {
      if (total <= 0) return;
      shaderBar((SHADER_LINK_SHARE * linked) / total);
      assetProgress.shaderWork(linked < total ? { done: linked, total } : null);
    };
    /** A stage of the sliced compile as a span of the shaders' row (its materials done of its total) */
    const shaderSpan = (from: number, to: number) => (done: number, total: number) => {
      if (total > 0) shaderBar(from + ((to - from) * done) / total);
    };
    const checkAssets = () => {
      if (disposed) return;
      const tasks = assetProgress.get().tasks;
      // Early circuit bytes (modelBytesEarly) once the car's own are in: at low priority through the car's parse and the
      // garage's warm-up, never beside the car's download, which keeps the bandwidth to itself (2116269d7). A length
      // the server did not give waits for the car to settle
      const carBytesIn = tasks.some((t) => t.id === "car" && (settledTask(t) || (t.totalBytes > 0 && t.loadedBytes >= t.totalBytes)));
      if (builtCircuit.modelBytesEarly && carBytesIn) builtCircuit.startModelBytes();
      if (tasks.filter((t) => t.id === "car").every(settledTask)) {
        // Early bytes already coming in: heading for the menus, the circuit's parse waits for the garage's warm-up so the
        // two never share the main thread; else (or a drive waiting for it) it goes now, as the deferred download does
        if (!builtCircuit.modelBytesEarly || menuWarmupSettled || !preferMenuNow) triggerTrackLoad();
        if (!menuWarmupStarted) startMenuWarmup();
      }
      if (warmupStarted) return;
      const settled = tasks.filter((t) => t.id !== "shaders").every(settledTask);
      if (!settled) return;
      // Already in the showroom (the title screen, or the first-run setup over it): trickle-compile the circuit and
      // upload its textures in the background without stalling the showroom, so clicking Drive later hits a warm cache.
      if (inGarage()) {
        startBackgroundCircuitWarmup();
        return;
      }
      // The circuit's warm-up draws the whole circuit and stalls the GPU: only behind the opaque loading screen, never
      // under the menus. Left early for them, it waits for the drive that brings the loading screen back.
      if (appPhaseNow !== "loading") return;
      // Heading to the showroom/menus (not straight out on track): never let a fast or cached circuit flip
      // circuitWarming=true and block offerMenu before startMenuWarmup hands over to the showroom.
      if (preferMenuNow) return;
      warmupStarted = true;
      setCircuitWarming(true);
      shadersStartMs = performance.now();
      console.info(`[gpu] assets in after ${(shadersStartMs - loadStartMs).toFixed(0)} ms; compiling`);
      markLoad("shaders: assets in, opponents rebuilt", programCount());
      assetProgress.begin("shaders");
      // Programs linked on the main thread (no parallel compile: Firefox): a long shaders step says once, quietly, that
      // Chrome or Edge load faster (browser-advice.ts). Not on a CPU rasteriser: Chrome on SwiftShader has no parallel
      // compile either, and its own notice says what is wrong
      if (!prepared && !touchGraphics && gpuClass !== "software" && !hasParallelCompile(renderer) && adviceOpen(browserStore(), "shaders")) {
        window.setTimeout(() => {
          if (disposed || assetProgress.get().tasks.find((t) => t.id === "shaders")?.status !== "loading") return;
          assetProgress.setHint("slowShaders");
          markAdviceSaid(browserStore(), "shaders", Date.now());
        }, SLOW_SHADERS_MS);
      }
      // WebGPU: the precompiles' render objects built, out of those still to build (the waiting jobs' estimated),
      // move the shaders' bar (to 85 %: the warm-up's uploads and frame are the rest)
      if (prepared) {
        const doneBefore = compileProgress(renderer).done;
        const timer = setInterval(() => {
          if (disposed || warmupSettled) {
            clearInterval(timer);
            return;
          }
          const p = compileProgress(renderer);
          const total = p.total - doneBefore;
          if (total > 0) shaderBar((SHADER_LINK_SHARE * (p.done - doneBefore)) / total);
        }, 200);
      }
      // One frame later the car model has been swapped in by its own (earlier) listener
      requestAnimationFrame(() => {
        // No context to compile on: the circuit loads again on a new one (a compile started on a lost context polls
        // for programs that never finish)
        if (disposed || gpuLost) return;
        // The scene is drawn into the composer's half-float target (no tone mapping, linear output), and three keys
        // its programs on the bound target: compiled with none bound, every shader would be the wrong variant and
        // recompile on the first frame after the player presses start. The program build runs synchronously inside
        // compileAsync, so the target only has to be bound for the call itself.
        // The physical sky first (startSkyForWarmUp), once the precompiles queued so far are done: its graphics pass
        // rebuilds targets they may be compiling for (the wing mirrors' at the session's start)
        // The parked opponents built again first (visual-fx.ts renewPrewarmed), so they take the session's patches
        // in a raced car's order and compile what a car built mid-race draws
        const compiled: Promise<unknown> = (prepared ? compileIdle(renderer) : Promise.resolve())
          .then(() => {
            if (disposed || gpuLost) return;
            const t0 = performance.now();
            const renewed = visualFx.renewPrewarmed();
            const builtMs = performance.now() - t0;
            return renewed.then(() => {
              if (profiling) console.info(`[gpu] parked opponents built again: ${builtMs.toFixed(1)} ms building, ${(performance.now() - t0).toFixed(1)} ms with their models attached`);
            });
          })
          .then(() => {
            if (disposed || gpuLost) return;
            markLoad("shaders: physical sky started, scene compiled", programCount());
            startSkyForWarmUp();
            // The wheel's picked dash on its screen first (lazy-screen.ts): swapped in after this compile, its
            // material was built by its first draw after Drive
            return (wheelDisplay?.ready() ?? Promise.resolve()).then(() => (disposed || gpuLost ? undefined : compileForComposer()));
          });
        compiled
          .then(
            async () => {
              // Given up on already: the first frames compile what is left
              if (disposed || warmupSettled || gpuLost) return;
              shaderBar(SHADER_LINK_SHARE);
              assetProgress.shaderWork(null);
              await warmUpGpu();
              if (disposed) return;
              visualFx.hidePrewarmed();
              endPoolWarmUp();
              assetProgress.done("shaders");
            },
            (err) => {
              console.warn("Shader warm-up failed (the first frames will compile instead)", err);
              assetProgress.fail("shaders");
            }
          )
          .finally(settleWarmup);
      });
    };
    /**
     * WebGPU: the scene's pipelines for every pass that draws it, queued: the scene pass (hidden parts shown), the
     * off-screen views (the mirrors', the probe's: the same formats), Ultra's see-through (OIT) pass and the sun's
     * shadow (three's compileAsync builds neither of those two). Run again whenever something every material is keyed
     * on has changed since (the probe's map on the cars, the physical sky's environment): only what changed builds,
     * the rest comes from the cache, asynchronously either way. The warm-up's frames drew those on the draw path
     */
    function precompileSceneViews(why: string, root?: THREE.Object3D, around?: { prepare(): void; restore(): void; hold: boolean; skip(): boolean }): Promise<unknown> {
      if (!prepared) return Promise.resolve();
      // The keys may move with it: Ultra's transparency rung is built again after it (prebuildSeeThrough)
      seeThroughEpoch++;
      scene.updateMatrixWorld();
      // The cars with the probe's map they will be drawn with (a car or the opponents' model new since its last turn)
      reflectionProbe.applyNow(scene.environmentIntensity);
      const target = postFx.composer.inputBuffer as THREE.RenderTarget | null;
      const hold = around?.hold ?? true;
      const skip = around?.skip;
      let restoreParts = () => {};
      const parts = {
        prepare: () => {
          around?.prepare();
          restoreParts = showHiddenParts();
        },
        restore: () => {
          restoreParts();
          around?.restore();
        },
        hold,
        skip,
      };
      // The mirrors' view with the hidden parts shown as well (its own restore: each precompile runs on its own turn)
      let restoreMirrorParts = () => {};
      const mirrorParts = {
        prepare: () => {
          around?.prepare();
          restoreMirrorParts = showHiddenParts();
        },
        restore: () => {
          restoreMirrorParts();
          around?.restore();
        },
        hold,
        skip,
      };
      // `root`: that part of the scene only (a car switch's new opponents), lit by the scene
      const what = root ?? scene;
      const lightsFrom = root ? scene : undefined;
      const jobs: Promise<unknown>[] = [
        precompile(renderer, what, camera, target, parts, `precompile scene (${why})`, lightsFrom),
        offscreenBare ? Promise.resolve() : virtualMirror.prewarm(mirrorParts, root),
      ];
      if (webgpuKit) {
        for (const p of webgpuKit.carPassPrecompiles(renderer, postFx as WebGPUPostFx, scene, what, env.sunLight, camera, headlightShadowLights())) {
          let restorePassParts = () => {};
          const prepare = () => {
            around?.prepare();
            restorePassParts = showHiddenParts();
            p.prepare();
          };
          const restore = () => {
            p.restore();
            restorePassParts();
            around?.restore();
          };
          jobs.push(precompile(renderer, what, p.camera ?? camera, p.target, { prepare, restore, hold, skip }, `${p.label.replace("car model", "scene")} (${why})`, lightsFrom));
        }
      }
      return Promise.all(jobs.map((j) => j.catch((err) => console.warn(`[gpu] a precompile failed (${why})`, err))));
    }
    /**
     * WebGPU Ultra, driving with the automatic quality on: the scene's see-through surfaces compiled into the scene
     * pass's target as its transparency rung draws them (OIT off: every one in the scene pass, with its outputs), only
     * those (the opaque ones are the scene pass's already), with the frames drawn meanwhile and not held back by a solo
     * drive (setCompilePaused). Most come from the cache; what the keys moved builds asynchronously. The see-through
     * meshes hidden now are shown for the call (the headlights' cones and the tyre spray hide while they have nothing to
     * draw, and were built by their first frame with some)
     */
    const prebuildSeeThrough = (): void => {
      const epoch = seeThroughEpoch;
      seeThroughQueued = epoch;
      const target = postFx.composer.inputBuffer as THREE.RenderTarget | null;
      const r = renderer as unknown as { opaque: boolean; transparent: boolean };
      let ran = false;
      let restoreParts = () => {};
      const shown: THREE.Object3D[] = [];
      const startedMs = performance.now();
      const seeThrough = (o: THREE.Object3D) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (!m) return false;
        // (any blending: the headlights' additive cones too, drawn in the scene pass either way and built by their
        // first frame with a lit car in view otherwise)
        return (Array.isArray(m) ? m : [m]).some((x) => x.transparent);
      };
      const parts = {
        prepare: () => {
          ran = true;
          restoreParts = showHiddenParts();
          scene.traverse((o) => {
            if (o.visible || !seeThrough(o)) return;
            // (and its hidden parents: a hidden group's children are never listed)
            for (let q: THREE.Object3D | null = o; q && q !== scene; q = q.parent) {
              if (q.visible) continue;
              q.visible = true;
              shown.push(q);
            }
          });
          r.opaque = false;
          r.transparent = true;
        },
        restore: () => {
          r.opaque = true;
          for (const o of shown) o.visible = false;
          shown.length = 0;
          restoreParts();
        },
        skip: () => disposed || gpuLost || epoch !== seeThroughEpoch || (postFx as WebGPUPostFx).oitPass() === null,
        hold: false,
        unpaused: true,
      };
      void precompile(renderer, scene, camera, target, parts, "precompile scene, see-through without layering (automatic quality)")
        .catch((err) => console.warn("[gpu] the transparency rung's precompile failed", err))
        .then(() => {
          if (disposed || epoch !== seeThroughEpoch) return;
          // Skipped (the layering off by then): asked again while it matters
          if (!ran) {
            seeThroughQueued = -1;
            return;
          }
          seeThroughBuilt = epoch;
          console.info(`[quality] the transparency rung's pipelines are ready (${(performance.now() - startedMs).toFixed(0)} ms after its idle turn)`);
          if (pipelineCapped) {
            pipelineCapped = false;
            governor.uncap();
          }
        });
    };
    /**
     * WebGPU: the picture holds for the queue (compile-queue.ts compileBusy), and for a car switch's opponents' compile
     * too once opponents are out on track (a race started meanwhile draws them: each part not built yet would be made
     * on the draw path)
     */
    /** The drive under way (not paused, not in the menus) */
    const drivingNow = () => appPhaseNow === "driving" && !this.snapshot.paused;
    const compileHoldsPicture = (): boolean => {
      if (compileBusy(renderer)) return true;
      // (a drive's own small job, Ultra's transparency rung's, never holds it: prebuildSeeThrough)
      const running = compileRunning(renderer, false);
      if (!running && !compileWaiting(renderer, false)) return false;
      let out = false;
      visualFx.forEachOpponentRoot(() => void (out = true));
      // and the jobs held back while driving go now (opponents out need them), or wait while the player drives alone
      setCompilePaused(renderer, !out && appPhaseNow === "driving" && !this.snapshot.paused);
      return out;
    };
    /**
     * WebGPU, a car switch: the opponents' new model (the parked rigs, their pools' parts, the ghost) compiled while the
     * frames go on drawing: it took 20-35 s here, several times that on a Windows PC, and the picture held for it in
     * stretches of up to 2 s, the menus' backdrop stuck and a Drive meanwhile frozen. One job per part of the
     * opponents' group (a rig, a pool) and pass, so the player's car (its own precompile, which holds the picture and
     * goes ahead of these) waits for one part at most. The parked rigs and the pools' warm-up instances are shown for
     * each job's call only (three takes its render list then) and put away between, so no frame draws them before
     * they are built
     */
    function compileOpponentsBesideFrames(scope: THREE.Object3D): Promise<unknown> {
      // Parked (built out of sight, below the circuit: visual-fx.ts buildParked), not handed to a car on track
      const parked = (root: THREE.Object3D) => {
        if (root.position.y > -400) return false;
        let racing = false;
        visualFx.forEachOpponentRoot((r) => void (racing ||= r === root));
        return !racing;
      };
      const rigs: THREE.Object3D[] = [];
      visualFx.forEachRigRoot((root) => {
        if (root.visible && parked(root)) rigs.push(root);
      });
      const warmPools = () => {
        const warm = parkedRigRoots();
        const nowMs = performance.now();
        for (const pool of opponentPoolsUnder(visualFx.group)) pool.warmUp(warm, nowMs);
        for (const pool of carFxPoolsUnder(visualFx.group)) pool.warmUp(warm);
      };
      const around = {
        hold: false,
        // (waiting while the player drove, a session left meanwhile: nothing of it to build)
        skip: () => disposed,
        prepare: () => {
          for (const root of rigs) if (parked(root)) root.visible = true;
          warmPools();
        },
        restore: () => {
          endPoolWarmUp();
          for (const root of rigs) if (parked(root)) root.visible = false;
        },
      };
      // Put away now: the frames draw from here on
      around.restore();
      return Promise.all([...scope.children].map((part) => precompileSceneViews("new car", part, around)));
    }
    /** `scope`: a car switch compiles the opponents' new rigs and pools only (the circuit's are built already) */
    function compileForComposer(scope?: THREE.Object3D): Promise<unknown> {
      // WebGPU: three r187's compileAsync keeps one precompile state per renderer and breaks when the frame loop draws
      // while it yields, so it goes through the one queue, which holds the frame loop's drawing meanwhile. The scene's
      // pipelines for the post chain's scene pass, then for the off-screen views' half-float targets (the mirrors', the
      // probe's: the same formats) and the HUD mirror's composite. The post chain's own passes come with the warm-up's
      // full frame.
      scene.updateMatrixWorld();
      // The lights the session's conditions want, on before anything compiles: the frame loop matches them to the
      // weather only once the loading screen has gone, and every lit program is keyed on the light counts. Conditions
      // that reached the session after it was made (the saved ones, rain or night picked on the menus meanwhile) left
      // the headlights without their spots, and the whole circuit compiled again after the loading (~140 programs at a
      // RISE night start: on Firefox, with no parallel compile, a freeze of seconds; 20 s on a Windows PC)
      const lightsBefore = lightingKey();
      putNightLightsOn();
      if (lightingKey() !== lightsBefore) console.info(`[gpu] the night's lights put on before the warm-up compile (${lightsBefore} -> ${lightingKey()})`);
      // The parked opponents' lamp lenses swap to their own copies now, before the patches below reach them: raced,
      // each copy was made by the car's first lamp switch and patched in whatever order the frames got to it
      const warmRigs = parkedRigRoots();
      // and a model's stand-in box, which every car raced from the grid shows for a frame or two as its model attaches
      if (warmRigs.length && !warmPlaceholder) {
        warmPlaceholder = placeholderBody();
        warmRigs[0].add(warmPlaceholder);
      }
      // The cars' patches in the order a raced car takes them (settleCars): its lamps' copies, the dirt, then the grid
      // and the lamps' light in the circuit's order (patchCarsInOrder). Each patch changes a material's program: taken in another order, or after the warm-up, the
      // material built again in the race
      for (const root of [carRig.root, ...warmRigs]) prepareHeadlightMaterialsUnder(root);
      for (const root of [carRig.root, ...warmRigs]) prepareCarSurfaceNow(root);
      // The cars compile here with the grid's patch already on (patchCarsForProbes), and the lamps' light where the
      // circuit lights them (a car switched to was otherwise patched by the next frame's walk, after this compile). On
      // WebGPU every car takes the lamps' patch, lamps or not (a per-draw colour added: nothing by day), so a car's
      // shaders are the same text on every circuit and Dawn's disk cache has them from the last one
      const allRigs: THREE.Object3D[] = [carRig.root];
      visualFx.forEachRigRoot((r) => allRigs.push(r));
      patchCarsInOrder("warm-up", allRigs);
      // three's compile skips hidden meshes: the pools are shown once they hold the parked opponents' extras. Filled
      // after the patches above, so the pool's shared materials compile with the lamps' patch the race will want
      // (filled before them, the pool took the lamps on with the first race frame and rebuilt every part)
      // and every part of theirs through the pools, hidden ones (the blur discs) and unlit ones (the flares) too
      for (const pool of opponentPoolsUnder(visualFx.group)) pool.warmUp(warmRigs, performance.now());
      for (const pool of carFxPoolsUnder(visualFx.group)) pool.warmUp(warmRigs);
      visualFx.syncFxPool(camera);
      // The pools' shared materials made by that fill take the grid's patch now too, not with the race's first sweep
      patchCarsForProbes("warm-up pools");
      if (prepared) {
        // Ultra's wet reflections and rain splashes join the chain now, so the scene's pipelines are built for the
        // scene pass they will draw into (its outputs are part of each pipeline's key)
        const wxStart = getTrackEnv().weather;
        postFx.setReflective?.(wetnessFromWater(wxStart.waterMm) > 0.05 || circuitWaterCount() > 0);
        postFx.setRain?.(wxStart.rainIntensity, 0);
        return scope ? compileOpponentsBesideFrames(scope) : Promise.all([precompileSceneViews("scene"), compileTrackMaps()]);
      }
      // WebGL: the HUD mirror's composite (one small program, drawn onto the canvas)
      if (!offscreenBare) void virtualMirror.prewarm();
      // No parallel compile (Firefox): in frame-sized pieces, so the loading screen keeps moving (compile-slices.ts),
      // and the reflection probe's view too (the warm-up's probe turn compiled it in one go otherwise)
      if (!hasParallelCompile(renderer)) {
        // (a car switch's compile comes after the loading: it goes on to its end)
        // (a car switch's compile comes after the loading: it goes on in the menus, and stops once the drive is under
        // way: linked there, each piece is a hitch; what is left is linked where it first draws)
        const stop = scope ? () => disposed || gpuLost || drivingNow() : () => disposed || gpuLost || warmupSettled;
        // Each material is a step of the shaders' row (the loading screen moves with the compile, a program at a time)
        return compileView(renderer, scene, camera, { target: postFx.composer.inputBuffer, stop, progress: shaderSpan(0, SHADER_LINK_SHARE * 0.65) })
          .then(() => compileProbeView(stop, shaderSpan(SHADER_LINK_SHARE * 0.65, SHADER_LINK_SHARE * 0.82)))
          .then(() => compileShadowViews(camera, stop, shaderSpan(SHADER_LINK_SHARE * 0.82, SHADER_LINK_SHARE)))
          .then(() => compileTrackMaps());
      }
      const prevTarget = renderer.getRenderTarget();
      // The circuit loading's compile (not `startMenuWarmup` while the circuit still downloads, where `showroomGarage`
      // is already hidden again before async draws run, and not a gentle start's): every view's programs made and their
      // links started at once, then the linked ones' materials drawn ahead while the rest link
      // (compile-slices.ts pipelinesBesideLinks)
      if (!scope && !gentle && warmupStarted && !warmupSettled && leverOn("ahead")) {
        const before = new Set(programList());
        const stop = () => disposed || gpuLost;
        renderer.setRenderTarget(postFx.composer.inputBuffer);
        try {
          renderer.compile(scene, camera);
        } finally {
          renderer.setRenderTarget(prevTarget);
        }
        return Promise.all([compileProbeView(stop, undefined, false), compileTrackMaps(false), compileShadowViews(camera, stop, undefined, false)]).then(() =>
          drawAheadOfLinks(programList().filter((p) => !before.has(p)))
        );
      }
      renderer.setRenderTarget(postFx.composer.inputBuffer);
      try {
        // and the reflection probe's view, which films without the player's car (its spots): the parked rigs' own
        // materials are drawn there by the cars near the player's from the race's first seconds
        return Promise.all([
          renderer.compileAsync(scene, camera),
          compileProbeView(() => disposed || gpuLost),
          compileTrackMaps(),
          compileShadowViews(camera, () => disposed || gpuLost),
        ]);
      } finally {
        renderer.setRenderTarget(prevTarget);
      }
    }
    /**
     * The opponents' rigs built while loading (one per AI driver of the warm-up) and parked, shown for the compile:
     * racing ones only, and not the cars on track (a car change mid-session compiles again with a field out there),
     * nor rigs put away (a car's spare look, the warm-up's rigs once it is done)
     */
    function parkedRigRoots(): THREE.Object3D[] {
      const roots: THREE.Object3D[] = [];
      const onTrack = new Set<THREE.Object3D>();
      visualFx.forEachOpponentRoot((root) => onTrack.add(root));
      visualFx.forEachRigRoot((root) => {
        if (onTrack.has(root) || !root.visible) return;
        let ghost = false;
        root.traverse((o) => {
          const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
          if (m && (Array.isArray(m) ? m : [m]).some((x) => x.userData?.ghost)) ghost = true;
        });
        if (!ghost) roots.push(root);
      });
      return roots;
    }
    /** The pools draw only what races again once the warm-up is done with the parked rigs */
    function endPoolWarmUp(): void {
      warmPlaceholder?.removeFromParent();
      for (const pool of opponentPoolsUnder(visualFx.group)) pool.endWarmUp();
      for (const pool of carFxPoolsUnder(visualFx.group)) pool.endWarmUp();
    }
    /**
     * What is hidden now and shows later, shown for the loading's precompile and warm-up frame: three's WebGPU builds
     * pipelines for what is shown only, and each of these was built by its first draw mid-drive. The car's parts (the
     * wheels' blur discs at speed, a few seconds in, the lamps' flares, the mirrors' glass in the cockpit) and Ultra's
     * GPU particles (WebGPU; WebGL's compile takes hidden meshes too), and the windscreen's water (or the visor's) as a
     * cockpit frame in the rain draws it, whatever the conditions now: rain picked on the menus later wants the same
     * programs, which WebGL otherwise linked on the first cockpit frame in the rain, five at once (both renderers: its
     * glass is found and its water made only then; on Ultra its dirt and bugs show in the dry too). Returns the switch
     * back
     */
    function showHiddenParts(): () => void {
      const shown: THREE.Object3D[] = [];
      // The mirrors' live glass too (as the cockpit view has it). WebGL as well: its compile takes hidden meshes, but the
      // glass's material is on no mesh until the cockpit view swaps it in, and a mirror in view then linked its program
      const unlive = wingMirrors?.showLiveForWarmUp() ?? (() => {});
      if (prepared) {
        // (the parked opponents' too: their blur discs, as the cars near the player draw their own meshes; and the
        // physical sky's dome, hidden until its precompute is done)
        const sky = env.physicalSky?.mesh;
        if (sky && !sky.visible) {
          sky.visible = true;
          shown.push(sky);
        }
        for (const root of [carRig.root, gpuParticlesRoot, ...parkedRigRoots()]) {
          root?.traverse((o) => {
            // (and a ported model's own blurred rim, `WHEEL_xx_RIMBLUR`: a hidden group over visible meshes, which three
            // never reaches; on Ultra its pipelines were built at speed, half a minute in)
            if (o.visible || !((o as THREE.Mesh).isMesh || (o as THREE.Sprite).isSprite || o.name.endsWith("_RIMBLUR"))) return;
            o.visible = true;
            shown.push(o);
          });
        }
      }
      // The car extension effects' flames, particle pools and flares (each ported rig with an `extFx`), whatever the
      // renderer: WebGL's compile skips a mesh under a hidden group
      const hideExtFx = [carRig.root, ...parkedRigRoots()].map((root) => extFxOfRig(root)?.showForWarmUp() ?? null);
      // A car's placeholder box as a rig drawn with its own meshes shows it: a rig made at a race's start (a car near
      // the player) draws it for a frame before its model attaches, and only the AI pool's instanced one was compiled
      const standIn = placeholderBody();
      carRig.chassisGroup.add(standIn);
      const glassMode = carHasClosedCockpit(carIdNow) ? "windscreen" : "visor";
      const hideWater = windscreenWater.showForWarmUp(carRig.chassisGroup, carIdNow, carRig.getCameraAnchors()?.cockpit.pos ?? null, camera, glassMode);
      return () => {
        for (const o of shown) o.visible = false;
        for (const hide of hideExtFx) hide?.();
        standIn.removeFromParent();
        standIn.geometry.dispose();
        hideWater();
        unlive();
      };
    }
    /**
     * The track-state maps' programs (the rubber and marks atlas, Ultra's off-road one): drawn into only once marks are
     * laid, their stamp compiled a couple of seconds into the drive
     */
    function compileTrackMaps(wait = true, hold = true, skip?: () => boolean): Promise<unknown> {
      const jobs: Promise<unknown>[] = [];
      for (const map of [trackState, offroadMap]) {
        const v = map?.forCompile();
        if (!v) continue;
        if (prepared) {
          let restore = () => {};
          const hooks = { prepare: () => void (restore = v.showAll()), restore: () => restore(), hold, skip };
          jobs.push(precompile(renderer, v.scene, v.camera, v.target, hooks, "precompile track maps"));
        } else {
          jobs.push(compileView(renderer, v.scene, v.camera, { target: v.target, stop: () => disposed || gpuLost || Boolean(skip?.()), wait }));
        }
      }
      return Promise.all(jobs);
    }
    /**
     * WebGL: night or rain picked mid-session (the pause menu, a day session's conditions) puts on what every circuit
     * and car material is compiled again for: the headlights' spots and the lamps' lights (the light counts are in
     * every lit program), the lamps' map and the other cars' beams. Linked by the next drawn frames, that froze the
     * game for seconds (~50 programs, each linked on the spot: on Windows ANGLE compiles each through D3D; Firefox,
     * with no parallel compile, froze for 23 s). They are compiled here instead, for every layer the views draw, with
     * nothing drawn and the pause held meanwhile; the session shows a cover (preparingLights), painted before the
     * compile starts. Without parallel compile, in frame-sized pieces (compile-slices.ts). WebGPU builds its pipelines
     * asynchronously and has the night's patches on from the start
     */
    let relighting: Promise<void> | null = null;
    let stopRelightingWatchdog: (() => void) | null = null;
    /** A graphics switch's cover waited SKY_ARRIVAL_WAIT_MS for the physical sky in vain: later ones don't wait */
    let skyArrivalGivenUp = false;
    /**
     * WebGL: the programs of the reflection probe's view. It films without the player's car, so without its headlights'
     * spots: every circuit material has a program for it with a light fewer (a second set, compiled by its first turn)
     */
    /**
     * WebGL: the shadow maps' programs for every caster, hidden ones too (compile-slices.ts compileShadowCasters): a
     * caster compiled its shadow's program the first time it came into the sun's cascade (a forest half a lap in). Once
     * with the main view's lights, once as the views without the player's car see them
     */
    const shadowDepthKeep = new Map<string, THREE.MeshDepthMaterial>();
    const compileShadowViews = (view: THREE.Camera, stop: () => boolean, progress?: (done: number, total: number) => void, wait = true): Promise<void> => {
      if (prepared) return Promise.resolve();
      const target = postFx.composer.inputBuffer;
      return compileShadowCasters(renderer, scene, view, { target, stop, progress, wait }, shadowDepthKeep).then(() =>
        compileShadowCasters(renderer, scene, view, { target, stop, progress, leaveOut: carRig.root, wait }, shadowDepthKeep)
      );
    };
    const compileProbeView = (stop: () => boolean, progress?: (done: number, total: number) => void, wait = true): Promise<void> => {
      const view = reflectionProbe.filmingView();
      if (!view || prepared) return Promise.resolve();
      return compileView(renderer, scene, view.camera, { target: view.target, leaveOut: carRig.root, stop, progress, wait });
    };
    /**
     * WebGL with parallel compile, the loading's compile: waits for `made` to link while drawing the materials linked
     * so far into stand-ins of the view's and the probe's targets (compile-slices.ts pipelinesBesideLinks), so their
     * GPU pipelines are built beside the links. The views as the warm-up's frame and probe turn draw them: everything
     * shown, frustum culling off
     */
    const drawAheadOfLinks = async (made: readonly LinkingProgram[]): Promise<void> => {
      const t0 = performance.now();
      const viewTarget = standInTarget(postFx.composer.inputBuffer);
      const probe = reflectionProbe.filmingView();
      const probeTarget = probe ? standInTarget(probe.target) : null;
      const unculledShown = (draw: () => void) => {
        const restore = showHiddenParts();
        const objects: THREE.Object3D[] = [];
        scene.traverseVisible((o) => {
          if (!o.frustumCulled) return;
          o.frustumCulled = false;
          objects.push(o);
        });
        try {
          draw();
        } finally {
          for (const o of objects) o.frustumCulled = true;
          restore();
        }
      };
      const views = [
        () =>
          unculledShown(() => {
            renderer.setRenderTarget(viewTarget);
            renderer.render(scene, camera);
          }),
        ...(probeTarget ? [() => unculledShown(() => reflectionProbe.filmInto(probeTarget, carRig.root))] : []),
      ];
      try {
        const res = await pipelinesBesideLinks(renderer, {
          programs: made,
          root: scene,
          views,
          gpuDone: () => gpuLayer.finished(),
          stop: () => disposed || gpuLost || warmupSettled,
          progress: (linked, total, drawn, materials) => shaderLinks(linked + drawn, total + materials),
          maxMs: AHEAD_MAX_MS,
          drainSlowerThanMs: AHEAD_DRAIN_SLOWER_THAN_MS,
          uploadBytes: WARMUP_UPLOAD_BYTES,
          textureBytes,
        });
        // Still linking past that (a starved machine): waited for without drawing, as three's compileAsync did here, so
        // the warm-up's draws never wait on a link
        while (made.some((p) => p.isReady && !p.isReady()) && !disposed && !gpuLost && !warmupSettled) await afterPaint();
        markLoad("shaders: linked, drawn ahead", programCount());
        console.info(
          `[gpu] linked ${made.length} programs in ${res.linkedMs.toFixed(0)} ms; drawn ahead: ${res.drawn} materials (${res.drawnAfterLinks} after the links) in ${res.rounds} round(s), ` +
            `${(performance.now() - t0).toFixed(0)} ms, ${(res.uploadedBytes / 1e6).toFixed(0)} MB of textures${res.madeByDraws ? `, ${res.madeByDraws} programs made by those draws` : ""}`
        );
      } finally {
        viewTarget.dispose();
        probeTarget?.dispose();
      }
    };
    const lightingKey = () => `${carHeadlights.spotCount + darkSpots.length}|${venueNight ? 1 : 0}|${opponentBeams ? 1 : 0}|${floodLights ? 1 : 0}`;
    /** The headlights' spots, the circuit's lamps and the other cars' beams as the conditions want them */
    const putNightLightsOn = () => {
      syncHeadlightSpots();
      // a session that turns to night (or rain) on a circuit with lamps: they light up from now on
      if (trackRoot) {
        ensureVenueNight(trackRoot);
        ensureOpponentBeams(trackRoot);
      }
    };
    /** `what`: the new conditions' lights, or a graphics preset picked mid-session (its own line on the cover) */
    const compileForRelight = (what: "lights" | "graphics" = "lights") => {
      if (prepared || relighting || disposed || gpuLost || !warmupSettled) return;
      const cover = what === "lights" ? "preparingLights" : "preparingGraphics";
      // A drive under way waits for it (a time trial or a career round putting its night on as it starts): paused
      // here, and let go again once done. Not an online race, which goes on for the others: there only the cover shows
      const pausedHere = appPhaseNow === "driving" && !this.snapshot.paused && raceNow().kind !== "mp";
      if (pausedHere) this.togglePause();
      this.publish({ [cover]: true });
      const t0 = performance.now();
      const all = (camera as THREE.Object3D).clone(false) as typeof camera;
      all.layers.enableAll();
      let lastProgressMs = t0;
      const compiled = (async () => {
        // The cover painted first: the compile may hold the page for a while
        await afterPaint();
        await afterPaint();
        if (disposed || gpuLost) return;
        scene.updateMatrixWorld();
        const target = postFx.composer.inputBuffer;
        const stop = () => disposed || gpuLost;
        const progress = () => {
          lastProgressMs = performance.now();
        };
        const programsBefore = new Set(programList());
        await compileView(renderer, scene, all, { target, stop, progress });
        await compileProbeView(stop, progress);
        await compileShadowViews(all, stop, progress);
        // A preset that made the physical sky (the session's first Medium or High, from Low): it takes over once its
        // tables are computed and its environment bake has run, a second or more on. Waited for behind the cover, so
        // the sky and the post chain's passes for it (its clouds, their shadow, the merged effect pass) compile below
        // instead of in the frames after the cover. Left to those frames, a switch up from Low made 57-60 programs
        // after the cover with a 0.8 s frame on a Mac in Chrome (3-5 s in Firefox; 5-20 s on a loaded machine)
        if (what === "graphics" && !skyArrivalGivenUp) {
          const until = performance.now() + SKY_ARRIVAL_WAIT_MS;
          while (env.physicalSkyArriving && !stop()) {
            if (performance.now() > until) {
              // (once: a sky that never arrives doesn't hold every later switch as long)
              skyArrivalGivenUp = true;
              console.warn(`[gpu] the physical sky didn't take over within ${SKY_ARRIVAL_WAIT_MS} ms of the graphics switch`);
              break;
            }
            progress();
            await afterPaint();
          }
        }
        // The post chain's and the sky's passes too (their programs follow the preset: the AO, the clouds, the merged
        // effect pass): compiled as the next frame would draw them, then linked behind the cover, with parallel compile
        // waited for a frame at a time, without it (Firefox) one program a frame (each read links it), rather than in
        // the first frame after the cover (a 3.9 s frame there on a Medium to Low switch in Firefox)
        if (!prepared && !stop()) {
          const before = new Set(programList());
          env.update(physics.worldPosition, camera);
          compileDrawn(renderer, () => postFx.render(0));
          compileDrawn(renderer, () => postFx.render(0));
          const made = programList().filter((p) => !before.has(p));
          if (parallelLinks) await linksDone(made, stop, progress);
          else {
            for (const p of made) {
              if (stop()) break;
              p.getUniforms?.();
              progress();
              await afterPaint();
            }
          }
        }
        // Parallel compile: the new programs' first use too (three's uniforms' lookup, ~10-20 ms a big program on ANGLE
        // Metal), a frame-sized piece at a time behind the cover, rather than all 90-160 in the one frame below
        if (parallelLinks && !stop()) {
          const made = programList().filter((p) => !programsBefore.has(p) && p.getUniforms) as { getUniforms(): unknown; isReady?: () => boolean }[];
          await firstUsesAhead(made, () => new Set(programList()), stop, progress);
        }
        // ...and one frame drawn, every shown object's culling off: what a program's first draw costs beyond its link
        // and uniforms (ANGLE makes its GPU pipeline for the target's formats and the blend then) is paid under the
        // cover. Left to the first frame after it, a switch down to Low took 0.4-0.5 s on a Mac in Chrome with no
        // program made in it (10-30 ms with this frame)
        if (!prepared && !stop()) {
          env.update(physics.worldPosition, camera);
          const unculled: THREE.Object3D[] = [];
          scene.traverseVisible((o) => {
            if (!o.frustumCulled) return;
            o.frustumCulled = false;
            unculled.push(o);
          });
          try {
            postFx.render(0);
          } finally {
            for (const o of unculled) o.frustumCulled = true;
          }
          progress();
          await gpuLayer.finished();
        }
      })();
      // A compile that stops getting anywhere (a context lost meanwhile polls for ever) is given up on: the frames do
      // the rest. The pieces' compile counts from its last piece, the whole one from its start
      stopRelightingWatchdog?.();
      const watchdog = createCompileWatchdog(() => disposed, () => lastProgressMs, RELIGHT_GIVE_UP_MS);
      stopRelightingWatchdog = watchdog.stop;
      relighting = Promise.race([compiled, watchdog.promise])
        .then(
          () => console.info(`[gpu] ${what === "lights" ? "lights compiled for the new conditions" : "programs compiled for the new graphics"}: ${(performance.now() - t0).toFixed(0)} ms`),
          (err) => {
            if (!disposed) console.warn(`[gpu] compiling for the new ${what} failed (the next frames will)`, err);
          }
        )
        .finally(() => {
          watchdog.stop();
          if (stopRelightingWatchdog === watchdog.stop) stopRelightingWatchdog = null;
          relighting = null;
          if (disposed) return;
          this.publish({ [cover]: false });
          if (pausedHere && this.snapshot.paused && appPhaseNow === "driving") this.togglePause();
        });
    };
    /**
     * WebGL: the programs' first uses (three's uniforms' lookup) before the draws that need them, a frame-sized piece
     * at a time (compile-slices.ts firstUsesAhead), once their links are done (a program the frames made meanwhile, the
     * sky's, may still be linking). A first use waits for the GPU process to catch up: done in a draw, it waited there
     * for the GPU pipelines of the draws queued before it (2 s in one task on a first visit's probe turn)
     */
    const firstUsesBeforeDraws = async (programs: readonly LinkingProgram[], stop: () => boolean): Promise<void> => {
      if (prepared || !parallelLinks || !leverOn("firstuse")) return;
      await linksDone(programs, stop);
      const live = () => new Set<unknown>(programList());
      await firstUsesAhead(programs.filter((p): p is LinkingProgram & { getUniforms(): unknown } => typeof p.getUniforms === "function"), live, stop, undefined, FIRST_USES_BUDGET_MS);
    };
    /**
     * Behind the opaque loading screen: upload the textures of everything shown, give the reflection probe its first
     * turn, then draw one full frame through the composer, so the shadow-map and post-processing programs and every
     * vertex buffer are ready before the first visible frame instead of stalling it. Handed to the GPU in pieces, each
     * finished before the next goes (gpu-pace.ts): the textures in runs of WARMUP_UPLOAD_BYTES, then the probe, then
     * the frame. The probe and the frame have frustum culling off, the whole circuit at once, except on a gentle start:
     * there they draw what the camera sees, the frame in parts of a few materials each, and the rest comes in as it
     * shows. It stops where it is once the session goes, the context is lost or the loading screen was let go anyway.
     */
    const warmUpGpu = async (): Promise<void> => {
      const t0 = performance.now();
      // Each piece finished before the next goes: a WebGL fence, or the WebGPU queue's own signal
      const gpuDone = () => gpuLayer.finished();
      // WebGPU: no draw while a queued precompile runs (compile-queue.ts), the warm-up's own draws included. Others may
      // queue after the warm-up's (the car's mirrors as its body attaches, a model change's)
      const compilesDone = () => (prepared ? compileIdle(renderer) : Promise.resolve());
      // The menus took over the screen (a start pressed as the warm-up began): it stops drawing the circuit there, and
      // the first frames on track compile what is left
      const stop = () => disposed || gpuLost || warmupSettled || appPhaseNow !== "loading";
      /**
       * WebGL with parallel compile: `draw`'s programs made first without drawing (compileDrawn) and their links
       * waited for a frame at a time, so the draw that follows finds them linked instead of waiting on them in its task
       */
      const linkedFirst = async (draw: () => void) => {
        if (!parallelLinks) return;
        // Again when the physical sky changed while the links ran (its precompute ends on its own time)
        for (let round = 0; round < 3 && !stop(); round++) {
          const key = skyKey();
          // The sky's state as the frames set it (which sky shows), as the draw after will find it
          env.update(physics.worldPosition, camera);
          // Twice: a pass may change its material's defines in its first run (a post pass rebuilds its shader when an
          // effect's settings moved), which the second compiles
          const before = new Set(programList());
          compileDrawn(renderer, draw);
          compileDrawn(renderer, draw);
          const made = programList().filter((p) => !before.has(p));
          await linksDone(made, stop);
          await firstUsesBeforeDraws(made, stop);
          if (skyKey() === key) break;
        }
      };
      const textures = new Set<THREE.Texture>();
      const isTexture = (v: unknown): v is THREE.Texture => v instanceof THREE.Texture;
      // WebGL: the programs' own uniforms too (the scene is compiled by now), where the textures a shader patch adds
      // live (the liveries' atlases, the AI field's livery sheet, the rubber mask: ~170 MB the probe's first draw
      // uploaded in one task otherwise)
      const props = prepared ? null : (renderer as THREE.WebGLRenderer).properties;
      // What this frame draws: a hidden object (or one under a hidden parent) is left for the frame that shows it,
      // rather than putting its textures on the GPU for nothing
      scene.traverseVisible((o) => {
        const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) {
          // WebGPU: its own texture properties only, as before
          if (!props) {
            for (const v of Object.values(m)) if (isTexture(v)) textures.add(v);
            continue;
          }
          const programUniforms = props.has(m) ? (props.get(m) as { uniforms?: Parameters<typeof texturesOf>[2] }).uniforms : null;
          for (const t of texturesOf(m, isTexture, programUniforms)) textures.add(t);
        }
      });
      /** Runs `draw` with every shown object's frustum culling off (not on a gentle start) */
      const unculled = (draw: () => void) => {
        const objects: THREE.Object3D[] = [];
        if (!gentle) {
          scene.traverseVisible((o) => {
            if (!o.frustumCulled) return;
            o.frustumCulled = false;
            objects.push(o);
          });
        }
        try {
          draw();
        } finally {
          for (const o of objects) o.frustumCulled = true;
        }
      };
      // Render targets' textures are made by their target (and have no image to put up); skip any already trickle-uploaded in the showroom
      const uploads = prepared
        ? [...textures].filter((t) => !bgUploadedTextures.has(t))
        : biggestFirst(
            [...textures].filter((t) => !(t as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture && !bgUploadedTextures.has(t)),
            textureBytes
          );
      const firstRunBytes = prepared
        ? gentle ? WARMUP_UPLOAD_BYTES_WEBGPU_GENTLE : WARMUP_UPLOAD_BYTES_WEBGPU
        : gentle ? WARMUP_UPLOAD_BYTES_GENTLE : WARMUP_UPLOAD_BYTES;
      const uploadBytes = uploads.reduce((sum, t) => sum + textureBytes(t), 0);
      // (WebGPU's runs stay the size they start at)
      const maxRunBytes = prepared ? firstRunBytes : Math.max(firstRunBytes, uploads.length ? textureBytes(uploads[0]) : 0);
      let runs = 0;
      let biggestRunBytes = 0;
      let step = "textures";
      /** Each step's time (ms), for the line at the end: where a slow PC's warm-up went */
      const stepMs: string[] = [];
      let stepAt = performance.now();
      const enter = (next: string) => {
        const now = performance.now();
        stepMs.push(`${step} ${(now - stepAt).toFixed(0)}`);
        stepAt = now;
        step = next;
        // The shaders' row: where this step starts
        shaderBar(WARMUP_STEP_AT[next] ?? shaderBarAt);
        markLoad(`warm-up: ${next}`, programCount());
      };
      markLoad("warm-up: textures", programCount());
      try {
        let runBytes = firstRunBytes;
        let doneBytes = 0;
        for (let i = 0; i < uploads.length; ) {
          if (stop()) return;
          const end = uploadRunEnd(uploads, i, textureBytes, runBytes);
          const runStart = performance.now();
          let bytes = 0;
          for (; i < end; i++) {
            renderer.initTexture(uploads[i]);
            bytes += textureBytes(uploads[i]);
          }
          await gpuDone();
          runs++;
          biggestRunBytes = Math.max(biggestRunBytes, bytes);
          doneBytes += bytes;
          if (!prepared) {
            runBytes = nextRunBytes(runBytes, performance.now() - runStart, WARMUP_RUN_MS, WARMUP_UPLOAD_BYTES_MIN, maxRunBytes);
            // The bar moves with the bytes (SHADER_LINK_SHARE was where the warm-up started)
            shaderBar(SHADER_LINK_SHARE + (WARMUP_STEP_AT.probe - SHADER_LINK_SHARE) * (doneBytes / Math.max(1, uploadBytes)));
          }
        }
        if (stop()) return;
        // The reflection probe's first full turn and prefilter: their programs differ from the main view's (another
        // target), so they compile here, not on lap one
        enter("probe");
        await compilesDone();
        if (stop()) return;
        await firstUsesBeforeDraws(programList(), stop);
        if (stop()) return;
        // WebGPU: with the hidden parts shown (the parked opponents' blur discs: a car near the player's at speed
        // draws its own, and the probe's view built them in the race otherwise)
        {
          const unshow = prepared ? showHiddenParts() : () => {};
          try {
            unculled(() => reflectionProbe.update(physics.worldPosition, carRig.root, scene.environmentIntensity));
          } finally {
            unshow();
          }
        }
        await gpuDone();
        if (stop()) return;
        // WebGPU: the probe's map is on the tracked cars now (their materials' keys moved, not the circuit's):
        // precompile only those tracked roots ahead of the frame below instead of re-walking the entire scene
        if (prepared && reflectionProbe.texture) {
          enter("probe's map");
          for (const root of reflectionProbe.trackedRoots()) {
            await precompileSceneViews("the probe's map", root);
            if (stop()) return;
          }
        }
        // A gentle start draws the camera's view in parts first, each finished before the next: an object's first draw
        // with a material is the costly one (its shader specialised, its textures bound), so each part holds a few
        // materials' first draws at most rather than one submission holding them all
        if (gentle) {
          enter("parts");
          const drawn: THREE.Object3D[] = [];
          scene.traverseVisible((o) => {
            if ((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine) drawn.push(o);
          });
          const materialsOf = (o: THREE.Object3D) => {
            const m = (o as THREE.Mesh).material;
            return Array.isArray(m) ? m : m ? [m] : [];
          };
          for (const run of partsByNewKeys(drawn, materialsOf, WARMUP_GENTLE_NEW_MATERIALS)) {
            await compilesDone();
            if (stop()) return;
            const part = new Set(run);
            const hidden = drawn.filter((o) => !part.has(o));
            for (const o of hidden) o.visible = false;
            const prevTarget = renderer.getRenderTarget();
            // Ultra's scene pass draws velocity (and normals) beside its colour: its pipelines want those outputs
            const partsMrt = prepared ? targetMrt(postFx.composer.inputBuffer) : null;
            try {
              renderer.setRenderTarget(postFx.composer.inputBuffer);
              if (partsMrt) (renderer as unknown as { setMRT(m: unknown): void }).setMRT(partsMrt);
              renderer.render(scene, camera);
            } finally {
              if (partsMrt) (renderer as unknown as { setMRT(m: unknown): void }).setMRT(null);
              renderer.setRenderTarget(prevTarget);
              for (const o of hidden) o.visible = true;
            }
            await gpuDone();
          }
          if (stop()) return;
        }
        enter("frame");
        await compilesDone();
        if (stop()) return;
        // Reflect whether the physical sky is already ready before the warm-up frame draws (and toggle its mesh on
        // for that frame so WebGPU doesn't need a second full-scene pass in the sky step below)
        const skyReadyBeforeFrame = env.physicalSky?.ready === true;
        if (skyReadyBeforeFrame) env.update(physics.worldPosition, camera);
        await linkedFirst(() => {
          const restore = showHiddenParts();
          try {
            unculled(() => postFx.render(0));
          } finally {
            restore();
          }
        });
        if (stop()) return;
        // WebGPU Ultra: the stages switched off for now (the lamps' beams, the sun's rays, a replay's focus, the rain's
        // splashes) draw once too, so switching one on later builds nothing
        // (and what shows later shown, for its passes: the scene's, the see-through one, the shadow, its own)
        const restoreParts = showHiddenParts();
        try {
          if (postFx.warmStages) postFx.warmStages(() => unculled(() => postFx.render(0)));
          else unculled(() => postFx.render(0));
        } finally {
          restoreParts();
        }
        await gpuDone();
        // WebGL desktop Medium/High at 100 %: the same frame once more below the canvas (EASU), so the automatic
        // quality's first resolution step finds its targets and programs built (renderSizes: no upscale on Low, touch or a
        // weak GPU, whose browser stretches the image: RenderPlan.stretch). Not with the automatic quality off, as its
        // ladder's levels below: nothing steps the resolution then (0.5 s of a High start at 4x CPU throttle; a render
        // scale the player sets in the menu builds them then)
        const q = settings.graphics.quality;
        if (!prepared && !touchGraphics && !weakGpu && (q === "medium" || q === "high") && settings.graphics.autoQuality && postFx.warmUpscale) {
          enter("upscale");
          const warmUpscale = postFx.warmUpscale;
          await linkedFirst(() => warmUpscale(() => unculled(() => postFx.render(0))));
          if (stop()) return;
          postFx.warmUpscale(() => unculled(() => postFx.render(0)));
          await gpuDone();
        }
        // Automatic quality (on by default everywhere now): the levels of its ladder drawn once, so a step mid-drive
        // builds nothing (measured: WebGL's anti-aliasing rung linked the cut-out foliage's alpha-to-coverage variants
        // and FXAA's program; Ultra's transparency, moonlight and TRAA rungs made pipelines). The default order only:
        // a reading that moves the order mostly reorders the same independent switches. WebGL only (5-6 levels, 0.7 s):
        // on WebGPU all 41 of Ultra's took 12 s and the four whose rung builds still 9.6 s (the TRAA's chain rebuilt
        // there and back), and the lamp lenses without the transparency layering were still made mid-drive. Drawn
        // without warmStages' priming, which shows every stage on and so never the variants without one
        // Desktop Medium and High only (Low's and a phone's rungs build nothing), and not on a gentle start (a weak or
        // CPU-drawn GPU, a recent context loss): its whole-circuit frames are what that start avoids
        if (
          !prepared &&
          !touchGraphics &&
          !gentle &&
          (q === "medium" || q === "high") &&
          settings.graphics.autoQuality &&
          forcedQualityLevel === null &&
          governor.floor > 0
        ) {
          enter("ladder");
          const startedMs = performance.now();
          const g = settings.graphics;
          const rungs = ladderFor(g.quality, g.renderScale, planOpts(g)).map((r) => r.id);
          const levels = rungs.map((_id, i) => i + 1);
          try {
            for (const level of levels) {
              if (stop()) break;
              forcedQualityLevel = level;
              this.applyGraphics();
              const restoreLevel = showHiddenParts();
              try {
                unculled(() => postFx.render(0));
              } finally {
                restoreLevel();
              }
              await compilesDone();
              await gpuDone();
            }
          } finally {
            forcedQualityLevel = null;
            this.applyGraphics();
          }
          if (stop()) return;
          unculled(() => postFx.render(0));
          await gpuDone();
          console.info(`[gpu] automatic quality's levels ${levels.join(",")} of ${governor.floor} drawn in ${(performance.now() - startedMs).toFixed(0)} ms`);
        }
        // The physical sky's precompute ran beside the warm-up (startSkyForWarmUp): if it was already ready before the
        // warm-up frame above, that frame already drew with its mesh and sky stage active; otherwise give it a moment
        // more, then draw one more frame with it up (its clouds, the bake's sky, the post chain's sky stage)
        const sky = env.physicalSky;
        if (sky && !skyReadyBeforeFrame) {
          enter("sky");
          const until = performance.now() + (!prepared && !hasParallelCompile(renderer) ? SKY_WARMUP_WAIT_SLOW_MS : SKY_WARMUP_WAIT_MS);
          while (!sky.ready && performance.now() < until && !stop()) await new Promise((r) => setTimeout(r, 50));
          if (stop()) return;
          if (sky.ready) {
            env.update(physics.worldPosition, camera);
            // WebGPU: `scene.environment` is baked in place into the same texture and `renderer.contextNode` was set
            // by `startSkyForWarmUp` before `precompileSceneViews("scene")`, so only `sky.mesh` needs precompiling here
            await precompileSceneViews("the sky's environment", sky.mesh);
            await compilesDone();
            if (stop()) return;
            // WebGL: the sky, its clouds and the post chain's sky stage linked before their frame
            await linkedFirst(() => {
              const restore = showHiddenParts();
              try {
                unculled(() => postFx.render(0));
              } finally {
                restore();
              }
            });
            if (stop()) return;
            const restoreParts = showHiddenParts();
            try {
              if (postFx.warmStages) postFx.warmStages(() => unculled(() => postFx.render(0)));
              else unculled(() => postFx.render(0));
            } finally {
              restoreParts();
            }
            await gpuDone();
          } else console.info(`[gpu] the physical sky's precompute outlasted the warm-up (it compiles where it ends)`);
        }
      } catch (err) {
        console.warn(`GPU warm-up failed at the ${step} (the first frames will do it instead)`, err);
      }
      stepMs.push(`${step} ${(performance.now() - stepAt).toFixed(0)}`);
      console.info(
        `[gpu] warm-up: ${(performance.now() - t0).toFixed(0)} ms (${stepMs.join(", ")} ms), ${uploads.length} textures in ${runs} run(s) (the biggest ${(biggestRunBytes / 1e6).toFixed(0)} MB)${gentle ? ", camera's view only" : ""}`
      );
    };
    const unsubscribeAssets = assetProgress.subscribe(checkAssets);
    recheckAssets = checkAssets;
    const assetWatchdog = window.setInterval(() => {
      assetProgress.failStalled(ASSET_STALL_MS);
      // A load that never even started (no network request made) is given up on too (deferred track waits for trackLoadStartedMs)
      const nowMs = performance.now();
      for (const t of assetProgress.get().tasks) {
        if (t.id === "shaders" || t.status !== "pending") continue;
        const since = t.id === "track" ? trackLoadStartedMs : loadStartMs;
        if (nowMs - since > ASSET_STALL_MS) assetProgress.fail(t.id);
      }
      // A shader compile that never finishes (a lost GPU context polls forever) has been given up on: continue anyway
      if (warmupStarted && assetProgress.get().tasks.some((t) => t.id === "shaders" && t.status === "failed")) settleWarmup();
    }, 2000);
    checkAssets();
    // WebGL with parallel compile and WebGPU: the physical sky's precompute starts with the session, beside the
    // downloads, not at the shaders' step. On WebGL its programs link before the circuit's queue in ANGLE's workers and
    // its atmosphere tables run while the GPU waits on downloads; on WebGPU it sets `renderer.contextNode` and computes
    // its LUTs during the download so the sky is already ready before `precompileSceneViews` runs (skipped if a
    // precompile is already running; `compileForComposer` calls `startSkyForWarmUp` again after `compileIdle`).
    if ((parallelLinks || prepared) && !gentle) {
      requestAnimationFrame(() => {
        if (!prepared || !compileRunning(renderer)) startSkyForWarmUp();
      });
    }

    const animate = (nowMs: number) => {
      // Dev: a frame that took far longer than a frame is a stall worth knowing about (shader compiles, uploads, builds)
      if (process.env.NODE_ENV !== "production" && lastTimeMs > 0 && nowMs - lastTimeMs > 120 && appPhaseNow !== "loading") {
        console.info(`[load] long frame: ${(nowMs - lastTimeMs).toFixed(0)} ms (${appPhaseNow})`);
      }
      // A hitch (GC, shader compile, a slow commit) is caught up in full, up to a quarter second, so the car never
      // drops into slow motion; a longer stall (hidden tab, debugger) is not
      const rawDtSeconds = (nowMs - lastTimeMs) / 1000;
      const dtSeconds = Math.min(rawDtSeconds, MAX_FRAME_CATCH_UP_S);
      // The frame's raw time for the watches that time the driving (frame-gap.ts): a long frame is not the driver's.
      // Kept per frame: online, a frame's judging runs in the next (`afterStep`)
      const frameGap = frameGapGuard.update(rawDtSeconds, pageAwaySinceFrame);
      pageAwaySinceFrame = false;
      displayRate.add(nowMs - lastTimeMs);
      lastTimeMs = nowMs;
      // Pull the latest zero-copy SAB snapshot before `onlineTail` runs so high-Hz displays don't wait for `onmessage`
      simHost?.syncShared();
      // Online, the last frame's work on its car after the step, now the worker's state of it is here (`onlineTail`)
      runOnlineTail();
      frameWallMs = performance.timeOrigin + nowMs;
      // The frame-rate cap: this frame draws, or only runs input, the simulation, the network and the laps. The
      // drawing catches up with the time since the last drawn frame. Never in a headset, which sets its own rate. With
      // the GPU context lost nothing is drawn at all.
      // On WebGPU nothing is drawn while a pipeline precompile runs either (compile-queue.ts): three r187 can't draw
      // during one. The picture holds for it, the rest of the frame goes on
      // A replay clip's picture pass draws every frame it can, whatever the cap, and none while its encoder is behind
      // or the game is paused (the clip holds there). Its sound pass draws as the replay always does
      const clip = clipRun && !clipRun.sound ? clipRun : null;
      // A car switch on the title screen: the car kept on screen and the new one change places once its model is in
      releaseOutgoingCar(nowMs);
      let draw =
        !gpuLost &&
        relighting === null &&
        !(prepared ? compileHoldsPicture() || precompileCarModel(nowMs) : precompileCarModel(nowMs)) &&
        (clip ? !clip.sink.busy() && !this.snapshot.paused && !this.snapshot.seatPanel : renderer.xr.isPresenting || pacer.shouldDraw(nowMs));
      // The showroom's "Preparing car" cover (light car memory, WebGPU): up once the switch has taken a moment, down
      // with the first frame that draws the new car
      if (showroomCarCover) {
        const cover = showroomCarCover;
        if (showroomCarCoverEnds({ modelIn: carRig.getCameraAnchors() !== null, drew: draw, phase: appPhaseNow, nowMs, untilMs: showroomCarCover.untilMs })) {
          showroomCarCover = null;
          // (not from under the drive's own cover, up by now if the car still compiles in the car: glCarCover takes it
          // down itself when the compile ends)
          if (cover.shown && !(glCarCompile && appPhaseNow === "driving")) this.publish({ preparingCar: false });
        } else if (!cover.shown && showroomCarCoverShows(nowMs, cover.fromMs)) {
          cover.shown = true;
          this.publish({ preparingCar: true });
        }
      }
      // A precompile that lets the frames draw (a car switch's opponents) leaves its MRT outputs bound between turns
      if (draw && prepared) frameDrawsBeside(renderer);
      // ...and steps the replay and the drawing (cameras, effects) by exactly one of its frames per drawn frame, none
      // on a frame not drawn; everything else (input, the simulation, the network, the clocks) keeps the real time
      const clipStepS = clip ? (draw ? 1 / clip.sink.fps : 0) : null;
      pendingDrawS += clipStepS ?? dtSeconds;
      const drawDtS = draw ? pendingDrawS : 0;
      const drawIntervalMs = draw ? nowMs - lastDrawMs : 0;
      if (draw) {
        pendingDrawS = 0;
        lastDrawMs = nowMs;
      }
      if (appPhaseNow === "driving" && draw) startupMonitor?.frame(nowMs);

      // Optional Gamepad / Sim Racing Wheel Polling. Controllers with the standard mapping (Xbox,
      // DualShock, DualSense …) send the raw thumbstick through the physics' gamepad steering
      // assist every frame (also when centred: it self-aligns); other devices (wheels) drive the
      // rack directly.
      // Read every frame (also in menus / paused) so button edges never fire on a stale press
      const pads = connectedPads();
      // Gyro steering: the DualSense's or DualShock 4's lean, tracked at the pad's own report rate (gyro-source.ts). The
      // reader asks for the pad that steers, which gets its own lean, never another Sony pad's
      const gyroSettings = settings.dualSense;
      gyroSource.setMotionWanted(gyroSettings.gyroSteer);
      const gyroSteer = gyroSettings.gyroSteer
        ? (padId: string) => {
            const deg = gyroSource.steerDeg(padId);
            return deg === null ? undefined : gyroSteerValue(deg, gyroSettings.gyroLockDeg, gyroSettings.gyroSensitivity);
          }
        : undefined;
      // Phone tilt (phone-tilt.ts): a phone clamped in a controller steers it by its own tilt, with the touch tilt's
      // range, curve, dead zone, invert and straight ahead; the reader asks for it only while a controller drives
      const phoneTiltOn = settings.padTuning.phoneTilt && !renderer.xr.isPresenting;
      phoneTilt.setWanted(phoneTiltOn);
      if (phoneTiltOn && settings.touch !== phoneTiltTouch) {
        const t = settings.touch;
        phoneTiltTouch = t;
        phoneTiltTuning = {
          rangeDeg: t.tiltRangeDeg,
          linearity: t.tiltLinearity,
          deadZoneDeg: t.tiltDeadZoneDeg,
          invert: t.tiltInvert,
          savedZeroDeg: t.tiltZeroDeg,
        };
      }
      // The headset's hand controllers drive as a pad of their own, after any pad plugged in (vr/xr-pad.ts)
      const vrPad = vr.readPad();
      const device = deviceInput.read(
        vrPad ? [...pads, vrPad] : pads,
        settings,
        dtSeconds,
        vehicleNow,
        gyroSteer,
        phoneTiltOn ? readPhoneTilt : undefined,
      );
      const appPhase = appPhaseNow;
      const inMenu = appPhase !== "driving";
      // Only the title screen counts its idle time: back on it from anywhere else, the clock starts over
      const menuIdleMs = menuIdle.idleMs(nowMs, pads);
      if (appPhase !== "title") menuIdle.reset(nowMs);
      // Left alone, the title screen films the car in the garage in cuts; the aerial tour of the circuit is only for a
      // title screen with no garage behind it (none sets the garage's camera). Never in a headset: a climb of a hundred
      // metres is no backdrop there
      const menuIdleLong = appPhase === "title" && menuIdleMs >= AERIAL_IDLE_MS && !renderer.xr.isPresenting;
      showroom.setAttract(menuIdleLong);
      const menuAerial = menuIdleLong && !showroom.active;
      if (appPhase === "title") showroom.padInput(pads, dtSeconds);
      const rp = replay;
      if (rp.active && inMenu) exitReplay();
      const replaying = rp.active;
      const settingsNow = settings;
      // Off behind the title menu and the setup screens, and in a replay (racing-line-shown.ts); the player's setting is
      // left as it is
      builtCircuit.racingLineMesh.visible = lineShown(settingsNow.racingLine, replaying);
      // The wheel unplugged: pause rather than hand the car to whatever pad is left (no input this frame). In a replay
      // the replay pauses with it; in the menus it waits for the car, unless by then the wheel is back (or unbound) or
      // the player has picked another device to drive with.
      if (device.wheelLost) wheelLostPending = true;
      else if (wheelLostPending) {
        const w = settingsNow.wheel;
        const missing = w.steer !== null && !areBoundWheelDevicesPresent(pads, w);
        if (!missing || settingsNow.device !== "wheel") wheelLostPending = false;
      }
      if (wheelLostPending && !inMenu) {
        wheelLostPending = false;
        if (!this.snapshot.paused) this.togglePause();
        setPauseNotice(tx("game.session.wheelDisconnected"));
      }
      // The headset's own buttons (its pause menu is the HUD panel): a long B pauses; paused, or in the menus the page
      // alone shows, A or the throttle drives on, Y recentres and B leaves the headset for the page's menus
      if (vr.presenting && !gpuLost) {
        // A pad plugged in presses the paused panel too, in the drive's pause only: in the menus its B is the page's
        // Back, and the seat panel reads the pad itself
        const panelPads = !inMenu && !this.snapshot.seatPanel ? pads : [];
        const v = vr.pauseInput(nowMs, inMenu || this.snapshot.paused || this.snapshot.seatPanel, panelPads);
        if (v.pause && !inMenu) this.togglePause();
        if (v.resume && !inMenu) this.endPause();
        if (v.recenter) vr.recenter();
        if (v.leave) vr.exit();
        // The press was the headset's: the A that drove on must not also shift up as the car is handed back
        if (headsetTookPress(v)) device.pressed.clear();
      }
      // The pause menu, the seat panel or a lost GPU context: the car waits
      // The career's pre-race show holds the car too: the physics, the lights and the qualifying clock wait under it
      const showHold = preRaceShow.playing;
      const pauseHold = this.snapshot.paused || this.snapshot.seatPanel || gpuLost;
      const frozen = pauseHold || showHold;
      // Watching a room's race or its lobby with no car of its own on the road (a spectator, or a host running its race
      // from outside it): the car stays where it is, unseen and unsent, and the camera follows the others. So does a
      // car back in a race after a reload, until the host's record of it puts it in its pit box (below)
      const watchRace = mpRaceOf(raceNow());
      // ... and a driver who retired the car (the recovery prompt): out of the race, watching the rest of it
      const watching = watchRace ? watchRace.spectating || watchRace.rejoinWaiting || watchRace.selfRetired : multiplayerSync.watching && multiplayerSync.lobby !== null && !multiplayerSync.inScheduledRace;
      const driving = !inMenu && !frozen && !replaying && !watching && !device.wheelLost;
      // The broadcast feed films a race it watches from the trackside TV cameras
      if (broadcastFeed && watchRace && watching && cameraOverride === null) this.setCameraOverride("tv_side");
      hudCuesHeard = driving;
      // Handed back: the driving keys still down hold from this frame, not from the browser's first key repeat
      if (frozenLastFrame && !frozen && driving && !podium.playing) restoreHeldKeys();
      frozenLastFrame = frozen;
      const freeCamControl = !inMenu && !frozen && !podium.playing && !renderer.xr.isPresenting && cameraOverride === "free";
      const cursorEligible =
        driving &&
        !podium.playing &&
        !coolDown.active &&
        !freeCamControl &&
        !renderer.xr.isPresenting &&
        physics.telemetry.race?.phase !== "finished";
      if (!cursorEligible) {
        cursorEligibleLast = false;
        cursorOverUi = false;
        setCursorHidden(false);
      } else if (!cursorEligibleLast) {
        cursorEligibleLast = true;
        cursorOverUi = false;
        // (a drive resumed from the wheel or a pad: the mouse's own last move counts, so no cursor comes back with it)
        if (cursorRestartsOnResume(device.source)) cursorLastMoveMs = nowMs;
        setCursorHidden(false);
      } else if (!cursorHidden && cursorHidesNow({ nowMs, lastMoveMs: cursorLastMoveMs, overUi: cursorOverUi, source: device.source })) {
        // Something modal, an open menu or the HUD editor keeps it; a HUD card that only informs (the lap summary) does not
        const modalOpen = document.querySelector(CURSOR_KEEP_SELECTOR) !== null;
        if (!modalOpen) setCursorHidden(true);
        else cursorLastMoveMs = nowMs;
      }
      wakeLock.setDesired(driving || showHold);
      const padTuning = settingsNow.padTuning;
      const kbTuning = settingsNow.keyboardTuning;
      const isPad = device.source === "controller";
      const gamepadThrottle = driving && !freeCamControl ? (isPad ? Math.pow(device.throttle, padTuning.throttleGamma) : device.throttle) : 0;
      const gamepadBrake = driving && !freeCamControl ? (isPad ? Math.pow(device.brake, padTuning.brakeGamma) : device.brake) : 0;
      // Phone tilt takes its straight ahead from how the phone is held as the car is handed back, as gyro steering does.
      // While it steers a controller (device.analogSteer, straight to the rack like touch tilt), the touch overlay's own
      // tilt reads the same sensor from another zero and must not take turns with it
      const padTiltSteers = device.source === "controller" && device.analogSteer !== undefined;
      if (driving && !phoneTiltWasDriving) {
        phoneTilt.restart();
        // (read again: the straight ahead taken now steers this frame too)
        if (padTiltSteers) device.analogSteer = readPhoneTilt();
      }
      phoneTiltWasDriving = driving;
      const gamepadSteer = freeCamControl ? undefined : device.analogSteer;
      // The whole curve the setup screen previews (inner and outer dead zone, then linearity), here once: the assist
      // used to apply the inner dead zone after the curve, and without the assist it was never applied
      const padStick =
        freeCamControl || device.padSteer === undefined
          ? undefined
          : shapeStick(device.padSteer, padTuning.deadzone, padTuning.outerDeadzone, padTuning.linearity);
      // The gyro steers only while driving, added to the stick so either one (or both) steers through the same assist.
      // The pad's lean as the car is handed back (the start, unpausing, the seat panel closed) is straight ahead
      if (driving && !gyroWasDriving) gyroSource.recentre();
      const gyroStick = driving && !freeCamControl && gyroWasDriving ? device.gyroSteer : undefined;
      gyroWasDriving = driving;
      const gamepadStick = padStick === undefined ? undefined : combineStickAndGyro(padStick, gyroStick);
      const gamepadBoost = driving && !freeCamControl && device.boostHeld;
      // With the GPU lost the notice over the game has the buttons: the pad's Menu must not open the pause menu under it
      let lightsPressed = false;
      let mfdPagePressed = false;
      const towButtonBound = device.source === "wheel" ? settingsNow.wheel.buttons.towToPit != null : settingsNow.padButtons.towToPit != null;
      if (!inMenu && !gpuLost) {
        for (const action of device.pressed) {
          // polish:B any pad button skips the podium shot
          if (podium.playing) {
            podium.skip();
            break;
          }
          // The pre-race show: Menu still pauses; any other button moves it on a graphic, twice quickly to the start
          // card, and on it starts
          if (preRaceShow.playing && action !== "pause" && !this.snapshot.paused && !this.snapshot.seatPanel) {
            preRaceShow.press();
            break;
          }
          if (action === "pause") {
            // The seat panel's Menu closes it (its own buttons are read by SeatPanel.tsx)
            if (this.snapshot.seatPanel) this.closeSeatPanel();
            // Opening only: in the pause menu, B / Menu resume through the menu's own navigation
            else if (!this.snapshot.paused) this.togglePause();
            // In a headset the page's pause menu is not shown: a pad's or a wheel's Menu drives on again
            else if (vr.presenting) this.endPause();
            continue;
          }
          if (!driving) continue;
          // The Restart button while the recovery prompt offers a tow and the tow has no button of its own (no layout
          // has one free): a tap restarts as ever, on release; held for a second it tows the car
          if (action === "restart" && towOfferedLast && !towButtonBound) {
            padRestartHeldSinceMs = nowMs;
            padRestartRetireHold = false;
            continue;
          }
          // The camera button, like the key: a tap changes the view on release, held it opens the seat panel
          if (action === "camera") {
            padCameraHeldSinceMs = nowMs;
            continue;
          }
          // The MFD button, like the F1 games': a tap walks the tabs on release, held it opens or closes the MFD
          if (action === "mfdPage") {
            mfdPagePressed = true;
            continue;
          }
          // The headlight button carries both jobs (headlight-button.ts): a tap flashes, a hold switches the lights
          if (action === "headlights") {
            lightsPressed = true;
            continue;
          }
          // Boost, flash, the handbrake and MFD dial controls act via held / repeat handlers below; the MFD and HUD toggles
          // go to the HUD
          if (action !== "boost" && action !== "headlightFlash" && action !== "handbrake" && !isMfdDialAction(action)) runAction(action);
        }

        if (padRestartHeldSinceMs !== null && (!driving || !device.held?.has("restart"))) {
          // Let go before the tow began: the tap it was
          padRestartHeldSinceMs = null;
          // (not after a hold that asked to retire: between its two holds the button is let go, and that restarts nothing)
          const askedRetire = padRestartRetireHold;
          padRestartRetireHold = false;
          if (driving && !tow.towing && !askedRetire) runAction("restart");
        }
        if (padCameraHeldSinceMs !== null) {
          if (!driving) padCameraHeldSinceMs = null;
          else if (!device.held?.has("camera")) {
            padCameraHeldSinceMs = null;
            cycleCamera();
          } else if (nowMs - padCameraHeldSinceMs >= SEAT_PANEL_HOLD_MS) {
            padCameraHeldSinceMs = null;
            this.openSeatPanel();
          }
        }
      }

      // The flash: the high beam while the flash key or button is held, or the headlight button is still short of a
      // hold (which switches the lights instead); a tap still lights it for MIN_FLASH_MS
      const buttonsLive = driving && !inMenu && !gpuLost;
      for (const mfdAction of mfdRepeat.update(device.pressed, device.held, nowMs, buttonsLive)) {
        window.dispatchEvent(new Event(HUD_TOGGLE_EVENT[mfdAction]));
      }
      const mfdButton = mfdPageButton.update(mfdPagePressed, device.held?.has("mfdPage") === true, nowMs, buttonsLive);
      if (mfdButton === "page") runAction("mfdPage");
      else if (mfdButton === "toggle") runAction("mfd");
      const lightsButton = headlightButton.update(lightsPressed, device.held?.has("headlights") === true, nowMs, buttonsLive);
      if (lightsButton.toggle) runAction("headlights");
      // (an F1 car has no headlights to flash)
      const flashing = flashTimer.update(
        heldKeys.headlightFlash || device.held?.has("headlightFlash") === true || lightsButton.flash,
        nowMs,
        driving && carHasHeadlights(carRigCar)
      );
      if (flashing !== playerFlashing) {
        playerFlashing = flashing;
        // the HUD's headlight mark shows the flash at once
        lastWeatherHudMs = -Infinity;
      }

      // Keyboard-only input shaping: keys become ramped pedals, eased back while the tyres pass their grip when the
      // car's ABS / traction control is off. The steering keys' direction goes to the car's steering assist, which
      // ramps it to the front tyres' grip limit, self-aligns the car when they are let go and caps a countersteer.
      // Digital touch buttons (Touch style = Buttons) share this ramped/assisted path so tapping buttons feels smooth.
      // Wheel and mouse inputs are passed through untouched.
      const keys = heldKeys;
      const kb = kbInput;
      const touch = touchInput.active && driving && !freeCamControl ? touchInput : null;
      // The mouse's buttons as the pedals are keys, with their ramp and their pedal help (mouse-buttons.ts)
      const mouseButtonsLive = driving && !freeCamControl && !renderer.xr.isPresenting;
      const mouseBtn = mouseButtons.frame(mouseButtonUse(settingsNow.mouseSteer, settingsNow.mousePedals), mouseButtonsLive);
      // The touch controls' driving help (touch-drive-assist.ts): auto brake reads the braking guide the player is shown
      // (last frame's, following the grip), auto accelerate holds the throttle as a held button would, ramp and throttle
      // help included, and lifts for any brake
      const touchHelp = settingsNow.touch;
      const autoBrake = touch
        ? autoBrakeDemand({
            level: touchHelp.autoBrake,
            speedMs: physics.vxMs,
            sMeters: physics.sMeters,
            envelope: (shownGuide ?? physics.brakingGuide)?.brakeEnvelopeMs ?? null,
            totalLengthM: track.totalLengthM,
          })
        : 0;
      const autoThrottle =
        touch !== null &&
        autoThrottleHeld({
          on: touchHelp.autoThrottle,
          gear: physics.telemetry.gear,
          playerBraking: touch.brake > 0 || touch.brakeBtn,
          autoBrake,
        });
      // Half-throttle key: a fixed part throttle for wet-like traction or slow corners
      const kbThrottleTarget = keys.up || touch?.throttleBtn || autoThrottle || mouseBtn.throttle ? 1 : keys.half ? kbTuning.halfThrottle : 0;
      kb.throttle = rampKeyPedal(kb.throttle, kbThrottleTarget, dtSeconds, kbTuning.throttleRiseS || KB_THROTTLE_RISE_S, KEY_THROTTLE_FALL_S);
      // Half-brake key: a fixed part brake, for trail braking or a light lift
      const kbBrakeTarget = keys.down || touch?.brakeBtn || mouseBtn.brake ? 1 : keys.halfBrake ? kbTuning.halfBrake : 0;
      kb.brake = rampKeyPedal(kb.brake, kbBrakeTarget, dtSeconds, kbTuning.brakeRiseS || KB_BRAKE_RISE_S, KEY_BRAKE_FALL_S);
      kb.clutch = approach(kb.clutch, keys.clutch ? 1 : 0, dtSeconds / (keys.clutch ? KB_CLUTCH_IN_S : KB_CLUTCH_OUT_S));
      // The mouse pedals, with mouse steering: analogue like a pad's triggers, so no ramp and no pedal help. Up while
      // the car isn't being driven with them, and then they wait for the pointer to come back to the middle
      const mousePedalsOn = settingsNow.mouseSteer && settingsNow.mousePedals.mode === "height";
      const mousePedalsLive = mousePedalsOn && driving && !freeCamControl;
      const mousePedal = mousePedals.update(mouseOffsetOf(mouseClientY, window.innerHeight), settingsNow.mousePedals, mousePedalsLive);
      const mousePedalsWaiting = mousePedalsLive && mousePedals.waiting;
      if (mousePedalsWaiting !== this.snapshot.mousePedalsWaiting) this.publish({ mousePedalsWaiting });
      // What drives the car this frame (also checked before clutch resolution so an idle plugged-in gamepad never
      // disables a keyboard player's manual clutch, while actually driving on the pad switches to pad clutch rules)
      if (settingsNow.device !== prevSettingsDevice) {
        prevSettingsDevice = settingsNow.device;
        lastDrivingInput = null;
      }
      if (
        (lastDrivingInput === "touch" && !touchInput.active) ||
        ((lastDrivingInput === "controller" || lastDrivingInput === "wheel") && device.source === null)
      ) {
        lastDrivingInput = null;
      }
      const wheelClutchBound = settingsNow.wheel.clutch !== null && device.wheelClutchConnected === true;
      const legacyAsWheel = device.source === "legacy" && (settingsNow.device === "wheel" || wheelClutchBound);
      const inputNow = drivingInputOf({
        touch: touch && padTiltSteers && settingsNow.touch.tiltSteer ? { ...touch, steer: 0 } : touch,
        source: device.source,
        mouseSteer: settings.mouseSteer,
        keys: keys.left || keys.right || keys.up || keys.down || keys.half || keys.halfBrake,
        pad: { throttle: gamepadThrottle, brake: gamepadBrake, steer: gamepadStick ?? gamepadSteer ?? 0 },
        setting: legacyAsWheel ? "wheel" : settingsNow.device,
      });
      if (driving) {
        if (inputNow) {
          lastDrivingInput = inputNow;
          noteDrivingInput(inputNow);
        } else if (keys.clutch || heldKeys.gearUpHeld) {
          lastDrivingInput = "keyboard";
        } else if (
          device.source !== null &&
          (device.clutch > 0.05 || (device.held?.size ?? 0) > 0)
        ) {
          lastDrivingInput = device.source === "wheel" || legacyAsWheel ? "wheel" : "controller";
        }
      }
      // A manual start with no clutch bound: Gear up is the clutch from the lights until it is let go after them, as in
      // the F1 games, and its presses are not shifts meanwhile
      const padClutchSource = settingsNow.padTuning.pedalSources.clutch;
      const { bound: clutchBound, control: boundClutchControl, activeDevice: activeClutchDevice } =
        resolveActiveClutchBinding({
          deviceSource: device.source,
          touchActive: touchInput.active,
          keyClutchCodes: settingsNow.keys.clutch,
          padClutchSource,
          wheelClutchBound,
          settingsDevice: settingsNow.device,
          lastDrivingInput,
        });
      if (gridHeldLastFrame && !clutchBound) startClutch.active = true;
      // What the start cue (and stall recovery banner) tells the player to hold
      const padGearUp = settingsNow.padButtons.shiftUp;
      const startClutchControl: StartClutchControl =
        boundClutchControl ??
        (activeClutchDevice === "controller"
          ? padGearUp !== null
            ? { pad: padGearUp }
            : { name: startClutchNames().gearUp }
          : activeClutchDevice === "wheel"
            ? { name: startClutchNames().paddle }
            : { key: keyLabel(settingsNow.keys.shiftUp[0]) });
      const gearUpHeld = heldKeys.gearUpHeld || device.held?.has("shiftUp") === true;
      // A button as the clutch (a controller button other than a trigger, Gear up at a start) presses at once and lets
      // out over the key clutch's time: letting go slips the clutch, it does not dump it
      const digitalPadClutch =
        activeClutchDevice === "controller" &&
        device.source === "controller" &&
        padClutchSource?.kind === "button" &&
        padClutchSource.button !== PAD_THROTTLE_BUTTON &&
        padClutchSource.button !== PAD_BRAKE_BUTTON;
      const buttonClutchTarget = startClutch.active ? (gearUpHeld ? 1 : 0) : digitalPadClutch ? device.clutch : null;
      kb.padClutch =
        buttonClutchTarget === null
          ? 0
          : approach(kb.padClutch, buttonClutchTarget, dtSeconds / (buttonClutchTarget > kb.padClutch ? KB_CLUTCH_IN_S : KB_CLUTCH_OUT_S));
      if (startClutch.active && !gridHeldLastFrame && !gearUpHeld && kb.padClutch === 0) startClutch.active = false;
      // The clutch pedal from the key, a controller or the wheel's pedal set; none bound leaves the car's own clutch
      const clutchPedal = driving ? Math.max(kb.clutch, buttonClutchTarget === null ? device.clutch : kb.padClutch) : 0;
      // The handbrake from its key or a controller / wheel button (all or nothing), pulled straight away like a lever
      const handbrake = driving && !freeCamControl ? Math.max(keys.handbrake ? 1 : 0, device.handbrake) : 0;
      const carAids = physics.telemetry.liveTuner;
      const tyreSlip = axleSlipFromTelemetry(physics.telemetry, kbAxleSlip);
      const kbBrakeAssistAllowed = physics.assistPreset !== "pro" && driving && kbTuning.brakeAssist && carAids?.absLevel === 0;
      const kbExitAssistAllowed = physics.assistPreset !== "pro" && driving && kbTuning.exitAssist && carAids?.tcLevel === 0;
      const kbBrakeScale = kbPedalAssist.brakeScale(
        kbBrakeTarget > 0,
        kb.brake,
        tyreSlip.totalNdSlip,
        dtSeconds,
        kbBrakeAssistAllowed,
        kbTuning.pedalAssistStrength
      );
      const kbThrottleScale = kbPedalAssist.throttleScale(
        kbThrottleTarget > 0,
        kb.throttle,
        tyreSlip.rearNdSlip,
        Math.max(0, physics.vxMs),
        dtSeconds,
        kbExitAssistAllowed,
        kbTuning.pedalAssistStrength
      );
      const kbBrakeAssistActive = kbBrakeScale < 1;
      const kbExitAssistActive = kbThrottleScale < 1;
      const kbSteerDir = (keys.right || touch?.steerRight ? 1 : 0) - (keys.left || touch?.steerLeft ? 1 : 0);
      // On-screen controls: sliders, four hold buttons, or device tilt. Digital touch buttons steer via `kbSteer`
      // (speed-sensitive steering assist) instead of `analogSteer`, so `touchSteering` is only active when an analogue
      // steering control (slider or ready device tilt) owns `touch.steer` — including when tilt falls back to buttons.
      const touchSteering =
        touch !== null &&
        touch.analogSteerActive &&
        !touch.steerLeft &&
        !touch.steerRight &&
        !(padTiltSteers && settingsNow.touch.tiltSteer) &&
        ((gamepadStick === undefined && gamepadSteer === undefined) || Math.abs(touch.steer) > 0.01);
      // The automatic gearbox's Reverse and Drive buttons go straight to their gear, past neutral
      let selectGear: -1 | 1 | undefined;
      if (touchInput.active) {
        if (driving) {
          if (touchInput.shiftUp || touchInput.shiftUpCount > 0) {
            runAction("shiftUp");
            touchInput.shiftUp = false;
            if (touchInput.shiftUpCount > 0) touchInput.shiftUpCount--;
          }
          if (touchInput.shiftDown || touchInput.shiftDownCount > 0) {
            runAction("shiftDown");
            touchInput.shiftDown = false;
            if (touchInput.shiftDownCount > 0) touchInput.shiftDownCount--;
          }
          if (touchInput.aero) runAction("aero");
          if (touchInput.boost) runAction("boostLatch");
          if (touchInput.overtake) runAction("overtake");
          if (touchInput.reverse) selectGear = -1;
          else if (touchInput.drive) selectGear = 1;
        } else {
          touchInput.shiftUp = false;
          touchInput.shiftUpCount = 0;
          touchInput.shiftDown = false;
          touchInput.shiftDownCount = 0;
        }
        touchInput.aero = touchInput.boost = touchInput.overtake = false;
        touchInput.reverse = touchInput.drive = false;
      }
      if (mouseBtn.shiftUp) runAction("shiftUp");
      if (mouseBtn.shiftDown) runAction("shiftDown");
      // Wheel, mouse and touch steer the rack directly; the car's steering assist picks between them, the keys and the
      // stick (steering-assist.ts: a pressed key takes over, and hands back once its ramp is at centre)
      const directSteer = freeCamControl
        ? undefined
        : settings.mouseSteer
          ? mouseSteerValue
          : touchSteering
            ? touch.steer
            : gamepadSteer;

      const inputs: ControlInputs = {
        // Every device at once: the one pressing furthest wins
        throttle: Math.max(kb.throttle * kbThrottleScale, gamepadThrottle, touch?.throttle ?? 0, mousePedal.throttle),
        brake: Math.max(kb.brake * kbBrakeScale, gamepadBrake, touch?.brake ?? 0, autoBrake, mousePedal.brake),
        steerLeft: 0,
        steerRight: 0,
        analogSteer: directSteer,
        // A bound steering wheel's rim turns the rack at the speed of the driver's hands; a mouse, the touch pad and
        // an unbound device keep the car's limit on how fast the rack turns
        steerRim: device.source === "wheel" && !settings.mouseSteer && !touchSteering,
        kbSteer: kbSteerDir,
        padSteer: directSteer === undefined ? gamepadStick : undefined,
        manualOverride:
          heldKeys.boostHold || this.snapshot.boostLatch || gamepadBoost,
        overtake: heldKeys.overtake,
        toggleXMode: heldKeys.toggleX,
        shiftUp: heldKeys.shiftUp && !startClutch.active,
        shiftDown: heldKeys.shiftDown,
        neutral: heldKeys.neutral,
        selectGear,
        clutchBound,
      };
      // Set, never spread: `...(cond ? { x } : {})` built an empty object every frame for each of them
      if (clutchPedal > 0) inputs.clutch = clutchPedal;
      if (handbrake > 0) inputs.handbrake = handbrake;
      heldKeys.toggleX = false;
      heldKeys.overtake = false;
      heldKeys.shiftUp = false;
      heldKeys.shiftDown = false;
      heldKeys.neutral = false;
      // The driver takes the car back from the autopilot with any device (the keys do it on key down): a pedal, the
      // stick, the touch steering pad or touch buttons. Not the wheel's rim, which its force feedback turns on its own.
      if (driving && physics.aiAutopilot && !coolDown.active) {
        const pedal = Math.max(gamepadThrottle, gamepadBrake, touch?.throttle ?? 0, touch?.brake ?? 0);
        // The stick alone: a pad held at a slant would otherwise hand the car back as soon as the autopilot took it
        const stick = Math.abs(padStick ?? 0);
        const touchSteer = touchSteering && !settingsNow.touch.tiltSteer ? Math.abs(touch.steer) : 0;
        const touchBtn = Boolean(touch?.throttleBtn || touch?.brakeBtn || touch?.steerLeft || touch?.steerRight);
        if (pedal > 0.15 || stick > 0.3 || touchSteer > 0.2 || touchBtn || mouseBtn.pedalPressed) physics.aiAutopilot = false;
      }

      // The AI field holds the player on the grid until the lights go out, then runs its cars
      if (aiFieldOf(raceNow())?.worker?.failed) {
        // The worker stopped mid-race: the race starts over from the lights on the page, which drives the car now
        console.warn("[sim] the worker stopped: the race restarts on the page");
        const race = raceNow();
        const field = this.takeAiField();
        if (trackRoot) field.attachTrackRoot(trackRoot);
        this.setRace(race.kind === "ai" ? { ...race, field } : { kind: "ai", field });
        startAiRace(field, raceSetupNow(), settings.profile, undefined, settingsNow.autoGearbox);
      }
      const aiField = aiFieldOf(raceNow());
      /** The race runs in the worker, the player's car with it: this page only sends the controls and draws it */
      const raceInWorker = aiField?.worker !== undefined;
      if (physics.steeringAssist.settings !== assistSettings) {
        physics.steeringAssist.settings = assistSettings;
      }
      const lockDeg = Math.round(physics.maxSteerAngleRad * (1800 / Math.PI)) / 10;
      if (lockDeg !== this.snapshot.steerLockDeg) setSteerLockDeg(lockDeg);
      // A multiplayer race runs on the host's clock: the grid is held until the shared lights-out, and until this
      // guest has measured that clock (lights off, no countdown)
      const mpRace = mpRaceOf(raceNow());
      const mpFrame = mpRace
        ? multiplayerSync.clockSynced
          ? // (a late spectator's race runs behind the host's clock by its delay, as its cars and messages come)
            mpRace.frame(multiplayerSync.raceNowMs(nowMs))
          : MP_CLOCK_UNSYNCED_FRAME
        : null;
      const mpFrozen = mpFrame !== null && mpFrame.phase !== "racing";
      // Back in a race after a reload, with the host's record of the car: to its pit box, as race control's back to the
      // pits puts it, with its laps and penalties; sent and driven from the next frame
      const rejoinCar = mpRace && mpFrame?.phase === "racing" ? mpRace.takeRejoin() : null;
      if (mpRace && mpFrame && rejoinCar) {
        const box = pitStop.box;
        const lane = pitStop.lane;
        const L = track.totalLengthM;
        let boxS: number;
        if (box && lane && physics.restorePose) {
          boxS = lane.trackSAt(box.laneM);
          physics.restorePose({ x: box.x, z: box.z, yawRad: box.yawRad, speedMs: 0, s: boxS, pitLane: true });
        } else {
          // No pit lane here: on the road where it had got to, facing the right way, stopped
          boxS = ((rejoinCar.dist % L) + L) % L;
          physics.teleportToDistance(boxS, 0, 0, true);
        }
        mpRace.resumeAt(boxS, mpFrame.raceTimeS, rejoinCar);
        // The stops the host had counted (its count decides; this one is the HUD's)
        pitStop.resumeStops(rejoinCar.stops ?? 0);
        wheelFfb.stop();
        localContactSafety.armSpawnProtection(nowMs);
      }
      // A towed car goes to its box (or, with no pit lane, to the back of the grid once its time is up) before its step
      if (towMove) {
        moveTowedCar(towMove === "grid", mpRace, mpFrame?.raceTimeS ?? 0, nowMs);
        towMove = null;
      }
      /** Other players' cars can touch this one: an online race, or a room's practice and qualifying */
      const online = mpRace !== null || isInOnlineRoom(multiplayerSync.status, peersOnTrack);
      /** Whether the car is stepped this frame: one held still (a grid before the lights, an online session's wait) keeps its last telemetry */
      let carStepped = true;
      const roomAi = roomAiHost.sync(mpRace, mpFrame, {
        mp: multiplayerSync,
        track,
        // (its contact pushes wait for the car's next step)
        car: heldContacts.of(physics),
        environment: trackEnv,
        trackRoot,
        trackId,
        inPitlane: isInPitlaneAt,
      });
      roomAiQualifying.frame({ mp: multiplayerSync, carId: carIdNow, car: physics, trackId, weatherPaceScale: () => trackEnv.weatherPaceScale(physics) });
      // polish:B on the player's flag (last frame's status, of this run) the cool-down takes the car
      const coolStatus = physics.telemetry.runId === runId ? physics.telemetry.race : undefined;
      coolDown.update(
        physics,
        {
          finished: raceNow().kind !== "practice" && coolStatus?.phase === "finished",
          retired: coolStatus?.results?.find((r) => r.isPlayer)?.dnf === true,
          roadHalfWidthM: track.getSampleAtDistance(physics.sMeters).width / 2,
        },
        driving ? dtSeconds : 0
      );
      if (driving) {
        // The evolving road and the wake of the cars around: the player's car always, the AI field's too when racing,
        // with the remote players placed from last frame's interpolated poses
        soloCars[0] = physics;
        if (roomAi) {
          roomCars.length = 0;
          roomCars.push(physics, ...roomAi.sims());
        }
        trackEnv.update(dtSeconds, aiField ? aiField.sims() : roomAi ? roomCars : soloCars, remoteWake);
        holdTimeTrialFuel();
        // A 2026 F1 car's energy allowances: qualifying's in a time trial or a qualifying session, practice's otherwise
        // (a race's come from race control)
        const qualiEnergy = timeTrialOn() || quali !== null || multiplayerSync.activeQualifying !== null;
        if (energyHeld.car !== physics || energyHeld.quali !== qualiEnergy) {
          physics.setEnergySession?.(qualiEnergy);
          energyHeld = { car: physics, quali: qualiEnergy };
        }
        // The autopilot backs off for rain like the AI field does, from the car's own pace
        if (physics.aiPaceScale !== undefined) {
          const base = autopilotPace;
          if (base.car !== physics) autopilotPace = { car: physics, pace: physics.aiPaceScale };
          const autopilotWeatherPace = !physics.aiAutopilot
            ? 1
            : !physics.aiPlan && typeof physics.aiPlanGrip === "function"
              ? trackEnv.weatherPaceMargin(physics)
              : trackEnv.weatherPaceScale(physics);
          physics.aiPaceScale = autopilotPace.pace * autopilotWeatherPace * coolDown.paceScale;
        }
        startupMonitor?.begin();
        const simStartMs = sessionPerf ? performance.now() : 0;
        // A manual start holds the car on the grid through the lights with its engine live (a race in the worker holds
        // its car there: the controls go on, which keep its clock running); an assisted one stops it
        // (not while an AI race's grid stands before its lights, after qualifying: the car waits still)
        const mpManualStart = mpRace
          ? mpRace.start.startType !== "rolling" && !settingsNow.autoGearbox && (mpRace.start.manualStart ?? settingsNow.race.launch === "manual")
          : false;
        const gridHeld = raceInWorker
          ? aiField.playerFrozen && aiField.manualStart && !aiField.gridStanding
          : (aiField?.playerFrozen === true && aiField.manualStart && !aiField.gridStanding) ||
            (mpFrame?.phase === "lights" && mpManualStart);
        if (!raceInWorker) {
          physics.gridHold = gridHeld;
          // A race is on for the car whatever its class (its tyres keep a heat history), from the lights to its flag
          physics.inRace = mpRace ? mpRace.raceRulesActive : aiField ? aiField.raceRulesActive : false;
        }
        // A jump start: race control's call once the lights are out (+5 s, +10 s for a big one), into an AI race's
        // ledger and feed; an online race serves it with the player's own penalties below
        const startCall = jumpWatch.update(
          dtSeconds,
          gridHeld,
          physics.telemetry.speedMs,
          physics.telemetry.race?.position,
          physics.sMeters,
          track.totalLengthM,
          frameGap.speedHeld
        );
        if (startCall === "jump") console.info(`[race] jump start`);
        if (startCall === "verdict") {
          const detail = jumpWatch.big ? tx("game.session.bigJumpStart") : tx("game.session.jumpStart");
          console.info(`[race] jump start: +${jumpWatch.penaltyS} s at the flag`);
          aiField?.penalisePlayer(jumpWatch.penaltyS, "jump_start", detail);
          if (mpRace && mpRace.start.rules?.penalties !== false) {
            mpRace.announceLocalPenalty(jumpWatch.penaltyS, detail);
          }
        }
        gridHeldLastFrame = gridHeld;
        startClutchIn = inputs.clutch ?? 0;
        // The driver's own pedals, before the pit limiter and the crew take them (the recovery prompt's detector)
        driverPedals.throttle = inputs.throttle;
        driverPedals.brake = inputs.brake;
        driverPedals.clutch = inputs.clutch ?? 0;
        driverPedals.handbrake = inputs.handbrake ?? 0;
        // The pit lane: limiter, speeding calls and the crew, in every session. Online a private room's host judges its
        // mandatory stops (mandatory-stops.ts); a scheduled race's stops are free, in the hourly long race and, since
        // Dec 2026, in the 15-minute ones (they had no crew: no repair, no box to stop in, no limiter in the lane).
        // The manual pit speed limiter works on track everywhere (including rolling-start formation and pitless tracks).
        if (pitStop.lane) {
          pitStop.enabled = true;
          pitStop.stopsRequired = mpRace ? mpRace.pitStopsRequired : (aiField?.pitStopsRequired ?? 0);
          pitStop.twoDryCompoundsRequired = aiField && !mpRace ? requiresTwoDryCompounds(twoDryCompoundsRule, aiField.pitStopsRequired) : false;
          if (physics.telemetry.race?.phase === "racing") pitStop.noteCompound(physics.tireCompound);
          // The player's box: the one the field leaves the player (ai-pit.ts), or the middle one outside a race; in a
          // room race each car on the grid has its own, by grid slot
          const gridSlot = mpRace ? mpRace.start.grid.indexOf(mpRace.localPeerId) : -1;
          pitStop.boxIndex =
            gridSlot >= 0 && mpRace
              ? pitBoxIndex(pitStop.lane, gridSlot, mpRace.start.grid.length)
              : pitBoxIndex(pitStop.lane, 0, physics.telemetry.race?.fieldSize ?? 1);
          const dmg = physics.telemetry.race?.damage;
          const step = pitStop.update({
            dtS: dtSeconds,
            lane: physics.telemetry.pitLane,
            trackS: physics.sMeters,
            speedMs: Math.abs(physics.vxMs),
            damage: dmg?.overall ?? physics.telemetry.practiceDamage?.overall ?? 0,
            punctures: dmg?.punctured?.filter(Boolean).length ?? 0,
            canService: !coolDown.active && !aiField?.playerFrozen && physics.telemetry.race?.phase !== "finished",
            guarded: frameGap.speedHeld,
          });
          if (step.speeding) {
            const detail = tx("game.pit.speeding", { limit: pitStop.limitKmh });
            if (mpRace) {
              // Online the car judges its own speeding, as its jump start, and serves it at the flag
              if (mpRace.start.rules?.penalties !== false) {
                pitSpeedingS += 5;
                mpRace.announceLocalPenalty(5, detail);
              }
            } else aiField?.penalisePlayer(5, "pit_speeding", detail);
          }
          if (step.serviced) servicePitStop(step.serviced.compound, step.serviced.repair);
          physics.telemetry.pit = pitStop.enabled ? step.telemetry : undefined;
          // At the flag: a required stop not made is time added (30 s each); open-wheel dry races also require two dry compounds
          const status = physics.telemetry.race;
          const missing = pitStop.stopsRequired - step.telemetry.stopsMade;
          // (a room race's host judges its stops for every car)
          if (aiField && !mpRace && !pitMissCalled && status?.phase === "finished" && status.results?.some((r) => r.isPlayer)) {
            if (missing > 0) {
              pitMissCalled = true;
              aiField.penalisePlayer(30 * missing, "pit_stop_missed", tx("game.pit.stopMissed", { count: missing }));
            } else if (pitStop.twoDryCompoundsRequired && !step.telemetry.twoDryCompoundsSatisfied) {
              pitMissCalled = true;
              aiField.penalisePlayer(30, "compound_rule_missed", tx("game.pit.compoundRuleMissed"));
            }
          }
        }
        const rollingPaceMs =
          !physics.telemetry.pitLane && physics.telemetry.race?.phase === "racing"
            ? physics.telemetry.race.rollingFormation?.paceMs
            : undefined;
        // An assisted launch holds a rolling start's formation pace by itself, in an AI race and online (race-start.ts
        // `rollingAutoLimiterMs`); a manual launch leaves it to the driver and the Pit limiter key
        const rollingAutoMs = coolDown.active
          ? undefined
          : rollingAutoLimiterMs({
              paceMs: rollingPaceMs,
              assisted: launchAssisted({ autoGearbox: settingsNow.autoGearbox, ownLaunch: settingsNow.race.launch, roomManualStart: mpRace?.start.manualStart }),
              autopilot: physics.aiAutopilot,
            });
        const effectiveLimiterMs =
          !coolDown.active && pitStop.limiterOn
            ? rollingPaceMs !== undefined && rollingPaceMs > 0
              ? Math.min(pitStop.limitKmh / 3.6, rollingPaceMs)
              : pitStop.limitKmh / 3.6
            : rollingAutoMs;
        rollingAutoLimiterOn = rollingAutoMs !== undefined;
        if (!coolDown.active) pitStop.filterInputs(inputs, Math.abs(physics.vxMs), effectiveLimiterMs);
        physics.speedLimiterMs = effectiveLimiterMs;
        // (the worker steps a frozen car no more than the page does)
        carStepped = (!aiField?.playerFrozen && !mpFrozen) || gridHeld;
        // A steering wheel's car runs in the worker in lockstep with the frames: stepped by this frame's own time, as it
        // would be here, so its laps are the page's to the bit; its force feedback is worked out there, on the frame's
        // rim (`sim-runtime.ts`, `worker-ffb.ts`). Online every car does, whatever drives it: its contacts with the
        // other cars are worked out on the car as each frame left it (`onlineTail`), the page's to the bit too. An
        // online race's race control answers for its overtaking aids from here, as of the frame
        if (simHost) {
          simHost.lockstep = settingsNow.device === "wheel" || online;
          const racing = mpRace !== null && mpRace.raceRulesActive;
          simHost.raceControl =
            mpRace && physics.overtakingRules ? { racing, earned: racing && mpRace.detectionEarnedFor(physics), aidsLocked: false } : null;
        }
        if (simHost && simHost.remote && (raceInWorker || carStepped)) {
          // Coalesce FFB frame metadata onto the `inputs` command so wheel driving posts 1 message per frame instead of 2
          simHost.ffbFrame = wheelFfb.prepareStep(settingsNow.wheel, pads, nowMs, settingsNow.device === "wheel", vehicleNow);
        } else {
          if (simHost) simHost.ffbFrame = null;
          wheelFfb.beforeStep(settingsNow.wheel, pads, nowMs, settingsNow.device === "wheel", vehicleNow);
        }
        // Online, the last frame's contact pushes, now everything before the step has read the car
        heldContacts.release(physics);
        if (raceInWorker || carStepped) physics.step(dtSeconds, coolDown.active ? coolDown.inputs() : inputs);
        aiField?.update(dtSeconds);
        // (+=: online, the last frame's tail has added the room's AI cars already)
        if (sessionPerf) frameSimMs += performance.now() - simStartMs;
        startupMonitor?.end("sim");
        // A hill climb: off the end of its road, or stopped past the finish, the car goes back to the start line
        const p2p = track.pointToPoint;
        if (p2p && raceNow().kind === "practice") {
          runEnd.holdS = Math.max(0, runEnd.holdS - dtSeconds);
          const s = physics.sMeters;
          const pastFinish = s > p2p.finishS && s <= p2p.endS;
          runEnd.stoppedS = pastFinish && Math.abs(physics.vxMs) < 1 ? runEnd.stoppedS + dtSeconds : 0;
          if (runEnd.holdS === 0 && (inDeadZone(p2p, s) || runEnd.stoppedS > 2)) {
            runEnd.stoppedS = 0;
            runEnd.holdS = 1;
            queueMicrotask(() => this.restartFlyingLap());
          }
        }
      } else if (roomAi) {
        // The host's car waits (pause menu, seat panel), the room race and its AI cars don't: their road goes on
        trackEnv.update(dtSeconds, roomAi.sims(), remoteWake);
      }
      // (a car not driven this frame takes them all the same)
      heldContacts.release(physics);
      // The worker drives the car in practice, online and in an AI race it runs; another race (one qualifying ran on the
      // page for) steps it here, with the field around it
      if (simHost) {
        const was = simHost.remote;
        // On any device, a steering wheel included unless WebHID plays its force (a race that started in the worker
        // stays there)
        simHost.endFrame(raceInWorker || ((raceNow().kind === "practice" || mpRace !== null) && !hidPlaysForce(settingsNow)));
        if (simHost.remote !== was) console.info(simHost.remote ? "[sim] the worker drives the car" : "[sim] the page drives the car");
        // The worker fell behind the frames and some were held back: said at most every 10 s
        const held = simHost.lockstepFrames.held;
        if (held > heldSaid && nowMs - heldSaidAtMs > 10_000) {
          console.info(`[sim] the worker fell behind: ${held - heldSaid} lockstep frame(s) held back, their time stepped with the next`);
          heldSaid = held;
          heldSaidAtMs = nowMs;
        }
      }
      /** Online with the worker stepping the car: the frame's work on the car after its step waits for the next frame */
      const tailLater = online && simHost !== null && simHost.droveLastFrame;
      if (tailLater) onlineTailOf = { car: physics, race: raceNow() };
      /** The frame's work on its car after the step: now, or (`tailLater`) at the start of the next frame */
      const afterStep = (block: () => void) => {
        if (tailLater) onlineTail.push(block);
        else block();
      };
      /** The frame's own time, which its tail's states are stamped with in lockstep */
      const tailWallMs = frameWallMs;
      /**
       * In the tail: how far the worker's state is from after the frame (ms). Ahead: the car ran on by the worker's clock
       * while the next frame was late. Behind: the frame's own state is not here yet (the worker's message came after the
       * next frame began), the car is as an earlier step left it. Infinite while the page's own car is read (a placement
       * since the frame); 0 in the frame
       */
      const tailStateAheadMs = () => {
        if (!tailLater || !simHost) return 0;
        const at = simHost.stateWallMs;
        return at === null ? Infinity : at - tailWallMs;
      };
      /** In the tail: the car is not as the frame's step left it (from past the frame, from before it, or placed since) */
      const tailStateAway = () => {
        const aheadMs = tailStateAheadMs();
        return aheadMs < 0 || aheadMs > TAIL_STATE_AHEAD_MAX_MS;
      };
      // (a car back after a reload counts its laps from its pit box: none while it waits for the host's record)
      if (mpRace && mpFrame && mpFrame.phase === "racing" && !frozen && !mpRace.spectating && !mpRace.selfRetired && !mpRace.rejoinWaiting) {
        afterStep(() => {
          // (a car the worker ran on past the frame while the next was late, or one whose state of the frame is not here
          // yet: its lap clock at the time of its state, where a state already counted moves nothing)
          const aheadMs = tailStateAheadMs();
          const raceTimeS = Number.isFinite(aheadMs) ? mpFrame.raceTimeS + aheadMs / 1000 : mpFrame.raceTimeS;
          // (a timed race runs to no lap count until its time is up, race-length.ts)
          mpRace.lapClock.update(physics.sMeters, raceTimeS, mpRace.lapsToRun(raceTimeS), mpRace.flagOut);
        });
      }
      // With the pedals off the triggers (stick pedals) they shift gears: no ABS or wheelspin in them, no brake-pedal
      // resistance in L2
      const triggerPedals = pedalsOnTriggers(padTuning.pedalSources);
      haptics.update(physics.telemetry, dtSeconds, rumbleEnabled && driving, {
        triggerRumble: padTuning.triggerRumble && triggerPedals,
        triggerSlipAlwaysOn: padTuning.triggerSlipAlwaysOn,
        skipPad: ownedByDualSense,
      });
      dualSense.update(physics.telemetry, dtSeconds, {
        driving,
        rumbleOn: rumbleEnabled,
        settings: settingsNow.dualSense,
        triggerSlipAlwaysOn: padTuning.triggerSlipAlwaysOn,
        triggerPedals,
        driverColor: settingsNow.profile.color,
        vehicle: vehicleNow,
      });
      // Forces only while driving with the wheel: on a pad or the keyboard a plugged-in wheel stays limp, and so does it
      // while the car is held still (its telemetry is the last frame it moved: a corner's torque at 0 km/h, #5)
      wheelFfb.update(
        physics.telemetry,
        settingsNow.wheel,
        pads,
        nowMs,
        driving && carStepped && settingsNow.device === "wheel",
        vehicleNow,
        // (the worker worked this frame's force out itself, and sent it)
        simHost !== null && simHost.lockstep && simHost.droveLastFrame
      );
      // An AI race's standing, with the player's own pit stops on their line (the crew is the page's); an online race's,
      // with the start's watches on it, from the car as the frame's step left it (`afterStep`)
      const throttleIn = inputs.throttle;
      const clutchIn = inputs.clutch ?? 0;
      afterStep(() => {
        physics.telemetry.race = mpRace && mpFrame ? mpRace.status(mpFrame, physics.vxMs) : withPlayerPit(aiField?.status(), physics.telemetry.pit);
        const status = physics.telemetry.race;
        const rfNow = status?.phase === "racing" ? status.rollingFormation : undefined;
        if (rfNow && status) {
          // Reflect the driver's actual pit speed limiter on the rolling-start HUD gauge (never forced artificially)
          physics.telemetry.race = {
            ...status,
            rollingFormation: { ...rfNow, limiterActive: !physics.aiAutopilot && (pitStop.limiterOn || rollingAutoLimiterOn) },
          };
        }
        // Automatically release a manually engaged pit limiter when green flag drops on track (not in the pit lane)
        // (and the assisted launch's own limiter with it)
        if (wasRollingFormation && !rfNow && !physics.telemetry.pitLane && (pitStop.limiterOn || rollingAutoLimiterOn)) {
          pitStop.releaseManualLimiter();
          physics.speedLimiterMs = undefined;
          rollingAutoLimiterOn = false;
        }
        wasRollingFormation = Boolean(rfNow);
        const penaltiesEnabled = !mpRace || mpRace.start.rules?.penalties !== false;
        const rollingCall =
          driving && !physics.aiAutopilot && penaltiesEnabled
            ? rollingSpeedWatch.update(
                dtSeconds,
                Boolean(rfNow),
                physics.telemetry.speedKmh,
                rfNow?.paceMs ?? 0,
                status?.phase === "racing",
                frameGap.speedHeld
              )
            : null;
        if (rollingCall === "penalty") {
          const addS = rollingSpeedWatch.lastAddedS;
          const detail = rollingSpeedWatch.big ? tx("game.session.bigJumpStart") : tx("game.session.jumpStart");
          console.info(`[race] rolling start speeding: +${addS} s (total ${rollingSpeedWatch.penaltyS} s)`);
          aiField?.penalisePlayer(addS, "jump_start", detail);
          mpRace?.announceLocalPenalty(addS, detail);
        }
        // The reaction to the lights: from the frame they go out, as this frame's status has it (a rolling start has none)
        const lightsStatus = physics.telemetry.race;
        reactionWatch.update(
          driving ? dtSeconds : 0,
          lightsStatus?.phase === "lights" && !lightsStatus.rollingFormation,
          gridHeldLastFrame,
          throttleIn,
          clutchIn
        );
        // A jump start has no reaction to show (a clutch let out and pressed again before the lights went out)
        physics.telemetry.startReactionMs = jumpWatch.jumped ? undefined : (reactionWatch.ms ?? undefined);
      });
      // Qualifying: the clock, the reference lap behind it, and the race once the session is over (one the player ended
      // early lines up once its reference lap is done: `finishQualifyingNow`)
      if (quali && driving && !quali.ending) {
        const t = physics.telemetry;
        stepQualifyingRef(QUALI_REF_BUDGET_MS);
        const state = quali.session.update(dtSeconds, {
          lapCount: t.lapCount,
          lastLapTimeMs: t.lastLapTimeMs ?? null,
          lastLapValid: t.lastLapValid !== false,
          currentLapTimeMs: t.currentLapTimeMs,
          lapInvalid: t.lapInvalid === true,
          autopilot: physics.aiAutopilot,
        });
        if (state === "done") finishQualifying();
      }
      const mpQualiLobbyTrack = multiplayerSync.lobby?.settings.trackId;
      const mpQuali =
        !mpRace && !aiField && !quali && (!mpQualiLobbyTrack || mpQualiLobbyTrack === trackId)
          ? multiplayerSync.activeQualifying
          : null;
      if (mpQuali) {
        const t = physics.telemetry;
        if (mpQualiId !== mpQuali.id) {
          mpQualiId = mpQuali.id;
          mpQualiBestMs = null;
          mpQualiSeenLap = t.lapCount;
        }
        if (
          driving &&
          mpQualiSeenLap !== null &&
          t.lapCount > mpQualiSeenLap &&
          t.lastLapTimeMs !== null &&
          t.lastLapTimeMs !== undefined &&
          t.lastLapTimeMs >= MIN_QUALIFYING_LAP_MS &&
          t.lastLapValid !== false &&
          !physics.aiAutopilot
        ) {
          const lapMs = Math.round(t.lastLapTimeMs);
          if (mpQualiBestMs === null || lapMs < mpQualiBestMs) {
            mpQualiBestMs = lapMs;
            multiplayerSync.reportQualifyingLap(mpQualiBestMs);
          }
        }
        mpQualiSeenLap = t.lapCount;
      } else {
        mpQualiId = null;
        mpQualiBestMs = null;
        mpQualiSeenLap = null;
        if (driving && !mpRace && !aiField && !quali) {
          const t = physics.telemetry;
          if (
            mpPracticeSeenLap !== null &&
            t.lapCount > mpPracticeSeenLap &&
            t.lastLapTimeMs !== null &&
            t.lastLapTimeMs !== undefined &&
            t.lastLapTimeMs >= 1000 &&
            t.lastLapValid !== false &&
            !physics.aiAutopilot
          ) {
            const lapMs = Math.round(t.lastLapTimeMs);
            if (mpPracticeBestMs === null || lapMs < mpPracticeBestMs) mpPracticeBestMs = lapMs;
          }
          mpPracticeSeenLap = t.lapCount;
        }
      }
      physics.telemetry.timeTrial = timeTrialOn() || undefined;
      physics.telemetry.drivingInput = lastDrivingInput ?? undefined;
      physics.telemetry.qualifying = quali
        ? {
            remainingS: quali.session.remainingS,
            lastLap: quali.session.state === "last_lap",
            lapCounts: quali.session.lapCounts,
            bestMs: quali.session.bestMs,
          }
        : mpQuali
          ? {
              remainingS:
                mpQuali.endsAtHostMs !== undefined
                  ? Math.max(0, (mpQuali.endsAtHostMs - multiplayerSync.raceNowMs(nowMs)) / 1000)
                  : 0,
              lastLap: false,
              lapCounts: physics.telemetry.lapInvalid !== true && !physics.aiAutopilot,
              bestMs: mpQualiBestMs,
            }
          : undefined;
      physics.telemetry.runId = runId;
      playerAids.tick(physics, getTrackEnv().weather.lineWaterMm, nowMs);
      physics.telemetry.clutchControl = boundClutchControl;
      // Why the car cannot move, for the HUD's recovery prompt (immobile-car.ts): only while the car is the driver's
      // to drive in a session under way. A pause keeps what was found
      if (!pauseHold) {
        const raceSt = physics.telemetry.runId === runId ? physics.telemetry.race : undefined;
        const limiterMs = physics.speedLimiterMs;
        immobileNow = immobile.update({
          dtS: dtSeconds,
          eligible:
            driving &&
            !physics.aiAutopilot &&
            !coolDown.active &&
            !mpFrozen &&
            !gridHeldLastFrame &&
            !aiField?.playerFrozen &&
            !podium.playing &&
            physics.telemetry.pitLane == null &&
            !pitStop.controlsLocked &&
            (raceSt ? raceSt.phase === "racing" : raceNow().kind === "practice"),
          // (either way: the telemetry's km/h reads 0 for a car going backwards, which is not standing)
          speedKmh: Math.abs(physics.telemetry.speedMs) * 3.6,
          throttle: driverPedals.throttle,
          brake: driverPedals.brake,
          clutch: driverPedals.clutch,
          handbrake: driverPedals.handbrake,
          gear: physics.telemetry.gear,
          engineStalled: physics.telemetry.engineStalled === true,
          // An online race's damage: an AI race ends on the player's, practice repairs its own (`practiceWreckS`)
          terminal: mpRace?.damage?.terminal === true,
          terminalReason: mpRace?.damage?.terminalReason,
          fuelEmpty: aiField?.fuelUse === true && physics.telemetry.fuelKg <= 0,
          offTrack: physics.telemetry.offTrack,
          limiterHolds: limiterMs !== undefined && limiterMs !== null && limiterMs < 2,
        });
      }
      // The ways out (car-recovery.ts). A tow to the pits: its control held for a second, or the prompt's own button.
      // Not for an empty tank: no crew fuels a car here, so the tow would only move it
      if (!pauseHold) {
        const dmgSt = physics.telemetry.race?.damage;
        const towLane = pitStop.lane;
        const towBox = pitStop.box;
        const towPit = Boolean(towBox && towLane && physics.restorePose);
        const lastSlot = track.spawnGrid[track.spawnGrid.length - 1];
        const plan = towPlan({
          sM: physics.sMeters,
          boxS: towBox && towLane && towPit ? towLane.trackSAt(towBox.laneM) : (lastSlot?.s ?? track.totalLengthM - 12),
          lapLengthM: track.totalLengthM,
          repairS: repairS(dmgSt?.overall ?? physics.telemetry.practiceDamage?.overall ?? 0, dmgSt?.punctured?.filter(Boolean).length ?? 0),
          // An AI race's field counts the player's distance from the lap position alone, and is not the page's to rewind
          countsForward: Boolean(aiField) && !mpRace,
        });
        const towOffered = immobileNow?.actions === true && immobileNow.cause !== "fuel";
        const padTowHeld =
          device.held?.has("towToPit") === true || (padRestartHeldSinceMs !== null && device.held?.has("restart") === true);
        // The same control with the brake held asks to retire, so the two are never one slip apart
        const controlHeld = driving && (towKeysDown.size > 0 || padTowHeld);
        const brakeHeld = driverPedals.brake > 0.5;
        const towStep = tow.update({
          dtS: dtSeconds,
          offered: towOffered,
          held: controlHeld && !brakeHeld,
          asked: recoveryAsked === "tow",
          timeS: plan.timeS,
        });
        // Retiring: from an online race (said to the room, then watching it), or an AI race whose field can retire the
        // player. Not for a car that merely stands off the road, and not in practice, which has nothing to retire from
        const retireOffered =
          immobileNow?.actions === true &&
          immobileNow.cause !== "off_road" &&
          !tow.towing &&
          (mpRace ? !mpRace.spectating && !mpRace.selfRetired && mpFrame?.phase === "racing" : typeof aiField?.retirePlayer === "function");
        const retireStep = retireAsk.update({ dtS: dtSeconds, offered: retireOffered, held: controlHeld && brakeHeld, asked: recoveryAsked === "retire" });
        if (padRestartHeldSinceMs !== null && retireOffered && controlHeld && brakeHeld) padRestartRetireHold = true;
        if (retireStep.retire && immobileNow) {
          console.info(`[race] retired (${immobileNow.cause})`);
          padRestartHeldSinceMs = null;
          if (mpRace) mpRace.retire(immobileNow.reason ?? "damage");
          else aiField?.retirePlayer?.();
        }
        recoveryAsked = null;
        if (towStep.started && immobileNow) {
          console.info(`[race] tow to the pits: ${plan.timeS} s (${immobileNow.cause})`);
          padRestartHeldSinceMs = null;
          towUnder = { cause: immobileNow.cause, reason: immobileNow.reason, pit: towPit };
          if (towPit) towMove = "pit";
        }
        if (towStep.towing) pitStop.holdForTow(towStep.towing.leftS, towStep.towing.totalS);
        if (towStep.done) {
          // The car as new (an online race's damage too), its battery charged, and out through the pit exit on the
          // lane's limiter; with no pit lane, now to the back of the grid
          if (towUnder && !towUnder.pit) towMove = "grid";
          repairCar();
          physics.rechargeInPits?.();
          pitStop.endTow();
          towUnder = null;
        }
        // (a car out of fuel is offered no tow, only to retire: the Restart button is still the prompt's control then)
        towOfferedLast = (towOffered || retireOffered) && !tow.towing;
        if (towUnder && towStep.towing) {
          recoveryNow = { cause: towUnder.cause, reason: towUnder.reason, towing: { leftS: towStep.towing.leftS, totalS: towStep.towing.totalS, pit: towUnder.pit } };
        } else if (immobileNow) {
          let control: StartClutchControl | undefined;
          if ((towOffered || retireOffered) && activeClutchDevice !== "touch") {
            const towKey = settingsNow.keys.towToPit?.[0];
            const padButton = settingsNow.padButtons.towToPit ?? settingsNow.padButtons.restart;
            const wheelButton = settingsNow.wheel.buttons.towToPit ?? settingsNow.wheel.buttons.restart;
            control =
              activeClutchDevice === "controller" && padButton != null
                ? { pad: padButton }
                : activeClutchDevice === "wheel" && wheelButton
                  ? { name: stallNeutralWords().wheelButton(wheelButton) }
                  : towKey
                    ? { key: keyLabel(towKey) }
                    : undefined;
          }
          // The brake as the device has it: a key, a controller's trigger, a wheel's pedal
          let plus: StartClutchControl | undefined;
          if (retireOffered && control) {
            const brakeKey = settingsNow.keys.brake?.[0];
            const padBrake = settingsNow.padTuning.pedalSources.brake;
            plus =
              activeClutchDevice === "controller" && padBrake?.kind === "button"
                ? { pad: padBrake.button }
                : activeClutchDevice === "keyboard" && brakeKey
                  ? { key: keyLabel(brakeKey) }
                  : { name: PAD_PEDAL_LABELS.brake };
          }
          recoveryNow = {
            cause: immobileNow.cause,
            reason: immobileNow.reason,
            tow: towOffered ? { control, hold: towStep.hold, timeS: plan.timeS } : undefined,
            retire: retireOffered && !retireStep.retire ? { control, plus, hold: retireStep.hold, confirm: retireStep.confirm } : undefined,
          };
        } else recoveryNow = undefined;
      }
      physics.telemetry.recovery = recoveryNow;
      // The stall banner names the device's real way to neutral (`neutral-control.ts`)
      physics.telemetry.neutralControl = physics.telemetry.engineStalled
        ? neutralControl(
            { activeDevice: activeClutchDevice, neutralKeys: settingsNow.keys.neutral, padNeutral: settingsNow.padButtons.neutral, wheelNeutral: settingsNow.wheel.buttons.neutral, keyLabel },
            stallNeutralWords(),
          )
        : undefined;
      // The manual start's cue: what to hold as the clutch, and a jump start once there is one
      physics.telemetry.start =
        gridHeldLastFrame || jumpWatch.jumped || startClutch.active
          ? { held: gridHeldLastFrame, jumped: jumpWatch.jumped, penaltyS: jumpWatch.penaltyS, clutch: startClutchControl, clutchIn: startClutchIn }
          : undefined;
      // A race's start (issue #222): the clock to its lights while the player drives around waiting for a scheduled
      // race's grid to form; then the grid phase (an online race's, or an AI race's after qualifying), the player on their
      // slot with the countdown to the lights running, and the launch the start asks for, so the HUD gives its own tip
      // (a manual start never sees the assisted start's cue). The countdown pip as the player is put on an online grid
      {
        const entry = multiplayerSync.raceStatus;
        const own = { ownLaunch: settingsNow.race.launch, autoGearbox: settingsNow.autoGearbox };
        let notice: StartNotice | undefined;
        if (mpRace && mpFrame?.phase === "countdown") {
          notice = {
            leftS: mpFrame.countdownS,
            clock: false,
            grid: true,
            launch: startLaunch({ ...own, startType: mpRace.start.startType, manualStart: mpRace.start.manualStart }),
            penalties: mpRace.start.rules?.penalties !== false,
          };
        } else if (aiField?.gridStanding && physics.telemetry.race?.phase === "lights") {
          // An AI race's grid after qualifying, standing before its lights: a manual start gets its tip there too
          const launch = aiField.manualStart ? "manual" : "assisted";
          notice = { leftS: physics.telemetry.race.countdownS ?? 0, clock: false, grid: true, launch, penalties: true };
        } else if (!mpRace && entry.state === "joined" && entry.startsMs !== null) {
          // A scheduled race: its lights on this device's clock, its rules the same for everyone (penalties on)
          const leftS = (entry.startsMs - Date.now()) / 1000;
          if (leftS > 0) notice = { leftS, clock: true, grid: false, launch: startLaunch(own), penalties: true };
        }
        if (gridCall.update(notice?.grid && mpRace ? mpRace.start.id : null) && driving) audio?.cue("rolling_countdown");
        physics.telemetry.startNotice = notice;
      }

      // Track limits: in a race, race control judges each excursion once the car is back on the asphalt (warnings,
      // and every third one is a time penalty served at the flag). Any other driving is strict: off is a deleted lap.
      // A barrier touched while moving deletes the lap anywhere, and in a race it is a strike too (track-limits.ts)
      {
        const t = physics.telemetry;
        // Judged on the car as the frame's step left it (`afterStep`: online, the worker's state of it in the next frame)
        afterStep(() => {
          const t = physics.telemetry;
          const raceNow = t.race;
          physics.trackLimitsMode = trackLimits.mode === "race" ? "judged" : "strict";
          // (online, a state from before the frame is judged already or the frame before's: the frame's time waits for
          // the next state judged)
          const judged = driving && tailStateAheadMs() >= 0;
          if (!judged) trackLimitsWaitS = driving ? trackLimitsWaitS + dtSeconds : 0;
          if (judged) {
            const here = track.getSampleAtDistance(physics.sMeters);
            const waitedS = trackLimitsWaitS;
            trackLimitsWaitS = 0;
            const tlEvent = trackLimits.update({
              nowMs,
              dtS: dtSeconds + waitedS,
              lapCount: t.lapCount,
              lapTimeMs: t.currentLapTimeMs,
              sector: t.currentSector,
              finalCornerZone: !track.pointToPoint && (physics.sMeters >= finalCornerStartS || (t.outLap && physics.sMeters >= hotLapStartS)),
              distM: t.trackDistanceM,
              lapLengthM: track.totalLengthM,
              stretchRefS,
              offTrack: t.offTrack,
              throttle: t.throttle,
              brake: t.brake,
              lateralM: physics.lateralOffsetM,
              curvature: here.curvature,
              halfWidthM: here.width / 2,
              deltaS: lapDelta.delta(t),
              racePosition: raceNow?.position,
              speedMs: physics.vxMs,
              posX: physics.worldPosition.x,
              posZ: physics.worldPosition.z,
              // In the pit lane nothing is judged: off the racing surface by design, along its walls (the lap through it
              // does not count for a best lap: the car's own verdict, pit-lane.ts)
              active: limitsJudged({ autopilot: physics.aiAutopilot, frozen: mpFrozen, pitLane: t.pitLane != null, phase: raceNow?.phase }),
              // Barriers: any touch while moving deletes a circuit's lap, and a hill climb's run (judged up to its finish
              // line). The rigid-body cars count it; the LC26's older engine (`?lc26engine=classic`) reports none, so
              // nothing is judged on it
              wallContactS: t.f12026?.wallContactS,
              wallRule: !track.pointToPoint
                ? "lap"
                : physics.sMeters > track.pointToPoint.finishS && physics.sMeters <= track.pointToPoint.endS
                  ? undefined
                  : "run",
              longFrame: frameGap.long,
              freezeGrace: frameGap.freezeGrace,
            });
            // In an AI race, the verdict on the race's lap count (the car's own counts from its first crossing of the line,
            // the race's from the lights: the two move together, so the difference now carries the excursion's lap over)
            if (tlEvent && aiField && raceNow && raceNow.phase === "racing") {
              const lap = Math.max(1, tlEvent.lap + (raceNow.lap - t.lapCount));
              lapMarks.offs.push(lap);
              if (tlEvent.kind !== "cleared" && tlEvent.kind !== "no_advantage") lapMarks.strikes.push(lap);
            }
            // (not the cool-down lap's: the car is the autopilot's after the player's flag, while the status may say racing)
            if (physics.aiAutopilot && !coolDown.active && aiField && raceNow && raceNow.phase === "racing" && lapMarks.autopilot.at(-1) !== raceNow.lap)
              lapMarks.autopilot.push(raceNow.lap);
            // A strike also deletes the lap time (it never counts as a best lap), online in the race's own lap clock too
            if (tlEvent && tlEvent.kind !== "cleared" && tlEvent.kind !== "no_advantage" && tlEvent.lap === t.lapCount) {
              physics.invalidateLap?.();
              mpRace?.lapClock.invalidateCurrentLap();
              if (tlEvent.reason === "wall_contact") wallDeletedLaps.add(tlEvent.lap);
            }
          }
          physics.trackLimitsHold = trackLimits.judging;
          // The player's own calls, served at the flag: track limits, and online a jump start too (in an AI race race
          // control's calls, a jump start and a pass under yellow among them, are in the field's ledger)
          const startPenaltyS = jumpWatch.penaltyS + rollingSpeedWatch.penaltyS;
          if (aiField) {
            aiField.lockAidsInYellow = aidsLockInYellow;
            aiField.twoDryCompounds = twoDryCompoundsRule;
            aiField.playerPenaltyS = trackLimits.penaltyTotalS;
            if (trackLimits.disqualified) aiField.playerDisqualified = true;
          }
          if (mpRace) {
            const penaltiesOn = mpRace.start.rules?.penalties !== false;
            mpRace.penaltyS = penaltiesOn ? trackLimits.penaltyTotalS + startPenaltyS + pitSpeedingS : 0;
            // Its own track-limits judging: a disqualification and the strikes go with its finish (race control's rating)
            mpRace.selfDisqualified = penaltiesOn && trackLimits.disqualified;
            mpRace.trackLimitStrikes = trackLimits.strikes;
            // Race control sent this car back to the pits (auto-moderation): to its box, the distance back to it lost
            if (mpRace.stewards.takePitsOrder()) {
              const box = pitStop.box;
              const lane = pitStop.lane;
              const raceT = mpFrame?.raceTimeS ?? 0;
              if (box && lane && physics.restorePose) {
                const boxS = lane.trackSAt(box.laneM);
                const L = track.totalLengthM;
                const back = (((physics.sMeters - boxS) % L) + L) % L;
                physics.restorePose({ x: box.x, z: box.z, yawRad: box.yawRad, speedMs: 0, s: boxS, pitLane: true });
                mpRace.lapClock.rewindTo(boxS, raceT, mpRace.lapClock.distM - back);
              } else {
                // No pit lane here: back on the road where it is, facing the right way, stopped, on the tyres it had
                physics.teleportToDistance(physics.sMeters, 0, 0, true);
              }
              wheelFfb.stop();
              mpRace.lapClock.invalidateCurrentLap();
              localContactSafety.armSpawnProtection(nowMs);
            }
            mpRace.compound = physics.tireCompound;
          }
          t.trackLimits = trackLimits.snapshot(nowMs);
        });
        // The player's box: the race may have moved it (its field gives each car a box)
        if (pitStop.box && pitStop.box.index !== pitBoxShownIndex) {
          pitBoxVisual?.dispose();
          pitBoxVisual = createPitBoxVisual(pitStop.box);
          pitBoxShownIndex = pitStop.box.index;
          scene.add(pitBoxVisual.group);
          seatPitBox();
        }
        // Wherever the player can stop (`pitBoxShown`: the stop called, in the lane, or damage to repair)
        pitBoxVisual?.update(t.pit, pitStop.enabled, nowMs / 1000);
        pitGuide.update({
          wanted: settingsNow.pitGuide && pitStop.enabled && appPhaseNow === "driving" && pitGuideWanted(t.pit),
          lane: pitStop.lane,
          box: pitStop.box,
          line: physics.brakingGuide?.line ?? "f1",
          ground: physics.groundQuery,
        });
      }
      builtCircuit.setStartLights(
        mpFrame
          ? mpFrame.phase === "lights"
            ? mpFrame.lightsOn
            : null
          : aiField?.phase === "lights"
            ? aiField.lightsOn
            : null
      );

      // Practice damage (the player's setting) is judged in practice and time trials driven alone, not qualifying for an
      // AI race nor anything in an online room, where restarts are not the player's alone (as for Flashback)
      const soloDamageOn = (): boolean =>
        raceNow().kind === "practice" &&
        !quali &&
        !mpQuali &&
        !isInOnlineRoom(multiplayerSync.status, peersOnTrack) &&
        settingsNow.practiceDamage !== "off";
      // Laps: summary card, personal best (saved, and raced as the ghost) — practice only
      if (driving && !aiField && !mpRace && !quali) {
        // The pose the telemetry's lap time is from, not the one drawn this frame (`telemetryPose`)
        const lapPose = physics.telemetryPose;
        const liveTunerNow = physics.telemetry.liveTuner ?? physics.getLiveTunerState?.();
        const done = lapRecorder.update({
          telemetry: physics.telemetry,
          position: lapPose?.position ?? physics.worldPosition,
          quaternion: lapPose?.quaternion ?? physics.worldQuaternion,
          // Laps are ranked only against laps driven with the same assists, realism, surface and physics revision;
          // an autopilot lap never ranks
          conditions: {
            ...lapConditionsNow({
              assists: effectiveLapAssists({
                preset: physics.assistPreset,
                vehicle: vehicleNow,
                tcLevel: liveTunerNow?.tcLevel ?? 0,
                absLevel: liveTunerNow?.absLevel ?? 0,
                kbBrakeAssistActive,
                kbExitAssistActive,
                touchAutoBrake: touch !== null && touchHelp.autoBrake !== "off",
                touchAutoThrottle: touch !== null && touchHelp.autoThrottle,
              }),
              compound: physics.tireCompound,
              lineWaterMm: trackEnv.weather.lineWaterMm,
              realism: settingsNow.realism,
              trackId,
              fixedSetup: timeTrialOn() && runsFixedSetup(timeTrial, trackEnv.weather),
              // Shown with the lap on the boards: damage the car actually took, not the setting alone
              damage: soloDamageOn(),
            }),
            autopilot: physics.aiAutopilot,
          },
          input: inputNow,
          // A hard barrier hit keeps the lap off the online boards (wall-hit.ts), whatever the damage setting; the
          // autopilot's laps never go up anyway
          wallHardHits: physics.telemetry.f12026?.wallHardHits,
        });
        if (done) {
          if (!done.summary.valid && wallDeletedLaps.has(done.summary.lapNumber)) done.summary.wallContact = true;
          for (const lap of wallDeletedLaps) if (lap <= done.summary.lapNumber) wallDeletedLaps.delete(lap);
          // Omit fuel load (stint / time-trial strategy) so applying another player's lap setup never strands a receiver on low fuel
          done.recording.setup = buildSharedSetup({
            vehicle: vehicleNow,
            // A fixed-setup time trial's lap ran the car's own setup, not the garage's
            chassis: { ...(fixedSetupOn() ? DEFAULT_CHASSIS_SETUP : this.snapshot.chassisSetup), fuelDeltaKg: 0 },
            tyre: fixedSetupOn() ? this.snapshot.defaultTyreSetup : this.snapshot.tyreSetup,
            compound: this.snapshot.tireCompound,
            aero: physics.aeroPreset,
            tuner: garageTunerFrom(physics.telemetry.liveTuner),
          });
          for (const listener of lapListeners) listener(done.summary, done.recording);
        }
      }

      // The braking guide the player is shown, and the HUD's target speed and braking cue from it while it follows the
      // car's grip (the car's own are from its fixed guide; the HUD reads these fields only)
      {
        const t = physics.telemetry;
        const own = physics.brakingGuide ?? null;
        shownGuide = liveGuide.update(own, { grip: t.guideGrip, massKg: t.guideMassKg }, dtSeconds, settingsNow.racingLineStyle.followsGrip);
        if (shownGuide && shownGuide !== own && !replaying) {
          const L = track.totalLengthM;
          const s = physics.sMeters;
          t.brakingUrgency = evaluateDynamicBrakingUrgency(track, s, physics.vxMs, (s + 25) % L, shownGuide);
          if (!t.aiAutopilot) t.targetCornerSpeedKmh = Math.round(sampleProfile(shownGuide.speedMs, s, L) * 3.6);
        }
      }

      // Telemetry out (UDP via the bridge) for dashboards and motion rigs: live packets only while driving and stepped;
      // one rest packet when transitioning out of active driving so rigs and bass shakers return to rest: the last live
      // packet with its motion and haptic channels zeroed, so dashboards keep the gear, fuel, lap and lap times
      const telAction = telemetryOutScheduler.step(nowMs, settingsNow.wheel.telemetryOut, driving && carStepped);
      if (telAction === "live") {
        lastTelemetryOutPacket = buildTelemetryPacket(physics.telemetry, {
          car: vehicleNow,
          track: trackId,
          maxRpm: vehicleModelSpec(vehicleNow).telemetryMaxRpm,
          yawRateRadS: physics.yawRateRadS,
          pitchRad: physics.pitchRad,
          rollRad: physics.rollRad,
          nowMs,
        });
        wheelFfb.sendTelemetry(settingsNow.wheel.telemetryPort, lastTelemetryOutPacket);
      } else if (telAction === "neutral" && lastTelemetryOutPacket) {
        wheelFfb.sendTelemetry(settingsNow.wheel.telemetryPort, buildNeutralTelemetryPacket(lastTelemetryOutPacket, nowMs));
      }

      // Update 3D Dashed Dynamic Braking Line colors (green/yellow/red) ahead of the car (Reference Image 4)
      // The track-edge lines: on their setting while driving; in the pit lane only with the pit guide on
      const edgesShown = lineShown(settingsNow.racingLineStyle.edges, replaying) && (!physics.telemetry.pitLane || settingsNow.pitGuide);
      // A replay is footage: the line is hidden (above) and not fed the live car, which stands where the replay left it.
      // The frame that starts one takes the edge lines off the road
      if (!replaying) {
        builtCircuit.updateDynamicRacingLine(physics.sMeters, physics.vxMs, shownGuide, edgesShown);
      } else if (!lineReplayWas) {
        builtCircuit.updateDynamicRacingLine(physics.sMeters, physics.vxMs, shownGuide, false);
      }
      lineReplayWas = replaying;

      // Update 25 Hz BroadcastChannel + Cubic Hermite/Slerp Multiplayer & AI Opponents
      const carVelocityWorld = physics.worldVelocity
        ? carVelWorldScratch.copy(physics.worldVelocity)
        : carVelWorldScratch.set(physics.vyMs, 0, physics.vxMs).applyQuaternion(physics.worldQuaternion);
      // In a replay `physics.worldPosition` is the replayed car's (only the drawing moves; the physics waits): the
      // others, and the contact checks, see the car parked where the replay found it, standing still
      const livePos = replaying ? replaySaved.pos : physics.worldPosition;
      const liveQuat = replaying ? replaySaved.quat : physics.worldQuaternion;
      const liveVel = replaying ? replayParkedVel.set(0, 0, 0) : carVelocityWorld;
      // An open race's fair-play rule: this car judges itself a hazard and says so with its state
      const guard = mpRace && mpFrame?.phase === "racing" ? mpRace.guard : null;
      const localInPitlane = isInPitlaneAt(livePos.x, livePos.z, livePos.y);
      const pausedNow = this.snapshot.paused;
      // Judged on the car as the frame's step left it (`afterStep`: online, the worker's state of it in the next frame)
      afterStep(() => {
        const pos = tailLater && !replaying ? physics.worldPosition : livePos;
        guard?.self.update(dtSeconds, {
          speedMs: physics.telemetry.speedKmh / 3.6,
          trackS: physics.sMeters,
          lapLengthM: track.totalLengthM,
          offTrack: physics.telemetry.offTrack,
          // Standing judged by the car's own pace, as the others judge it from its model (own-pace.ts)
          ownMs: () => vehicleOwnSpeedMs(track, physics.vehicleId, physics.sMeters),
        });
        // Safety ghosting for local car: spawn protection, pitlane, paused/menu, or AFK (broadcast as `hz` so peers
        // also pass through cleanly instead of hitting a paused, spawning, or pitlane car)
        let nearestPeerDistM = Infinity;
        for (const p of latestRemotePeers) {
          if (p.isAiPeer) continue;
          const d = Math.hypot(p.position.x - pos.x, p.position.z - pos.z);
          if (d < nearestPeerDistM) nearestPeerDistM = d;
        }
        const localHasInput =
          Math.abs(physics.steerAngleNorm) > 0.05 ||
          physics.telemetry.throttle > 0.05 ||
          physics.telemetry.brake > 0.05;
        localSafety = localContactSafety.update({
          nowMs,
          dtS: dtSeconds,
          // Watching the replay the car is parked on track as when paused: the others pass through it
          paused: pausedNow || replaying,
          inMenu,
          inPitlane: tailLater ? isInPitlaneAt(pos.x, pos.z, pos.y) : localInPitlane,
          speedMs: physics.telemetry.speedKmh / 3.6,
          hasInput: localHasInput,
          gridHeld: mpFrozen || gridHeldLastFrame,
          nearestPeerDistM,
        });
      });
      const retiredAtS = mpRace?.retiredAtS ?? null;
      const retiredSaying = retiredAtS !== null && mpFrame !== null && mpFrame.raceTimeS - retiredAtS < RETIRED_SAID_S;
      // With the GPU lost no state goes out: the others see this car go, not parked where it stopped
      const interpolatedPeers = multiplayerSync.update(
        nowMs,
        // (a car its driver retired says so for a few seconds, as a ghost, then goes: `RETIRED_SAID_S`)
        gpuLost || (watching && !retiredSaying) ? null : {
          driverCode: settingsNow.profile.code,
          teamColorHex: settingsNow.profile.color,
          liveryId: isModContentId(settingsNow.liveryId) ? null : settingsNow.liveryId,
          ...(settingsNow.liveryId === "custom" ? { customLivery: settingsNow.customLivery } : {}),
          name: settingsNow.profile.name,
          race: mpRace
            ? mpRace.progress()
            : mpQuali
              ? { id: mpQuali.id, dist: Math.round(physics.sMeters * 10) / 10, fin: null, best: mpQualiBestMs, cmp: physics.tireCompound }
              : multiplayerSync.lobby
                ? { id: "practice", dist: Math.round(physics.sMeters * 10) / 10, fin: null, best: mpPracticeBestMs, cmp: physics.tireCompound }
                : undefined,
          hz: guard?.self.flag || localSafety.ghost || retiredSaying || undefined,
          fl: playerFlashing || undefined,
          pit: localInPitlane || undefined,
          off: physics.telemetry.offTrack || undefined,
          vehicle: vehicleNow,
          trackId,
          pos: [livePos.x, livePos.y, livePos.z],
          quat: [liveQuat.x, liveQuat.y, liveQuat.z, liveQuat.w],
          linVel: [liveVel.x, liveVel.y, liveVel.z],
          ...(replaying
            ? {
                angVel: [0, 0, 0] as [number, number, number],
                steerAngle: 0,
                wheelRPMs: [0, 0, 0, 0] as [number, number, number, number],
                throttle: 0,
                brake: 0,
                speedKmh: 0,
              }
            : {
                angVel: [0, physics.yawRateRadS, 0] as [number, number, number],
                steerAngle: steerAngleOf(physics.steerAngleNorm),
                wheelRPMs: [
                  wheelRpmOf(physics.wheels[0].spinVel),
                  wheelRpmOf(physics.wheels[1].spinVel),
                  wheelRpmOf(physics.wheels[2].spinVel),
                  wheelRpmOf(physics.wheels[3].spinVel),
                ] as [number, number, number, number],
                throttle: physics.telemetry.throttle,
                brake: physics.telemetry.brake,
                speedKmh: physics.telemetry.speedKmh,
              }),
          trackS: physics.sMeters,
        }
      );

      // A peer on another circuit has coordinates that mean nothing here; a room's AI car exists only in its race
      const samePeers = interpolatedPeers.filter((p) => (!p.trackId || p.trackId === trackId) && (!p.bot || (mpRace !== null && p.race?.id === mpRace.start.id)));
      peersOnTrack = samePeers.length;
      // On the lap where they are drawn, not where their newest packet put them (the tower, the relative, the gaps)
      placePeersWhereDrawn(samePeers, track.projectWorldToTrack, track.totalLengthM);
      peerWakeEmitters(track, samePeers, remoteWake);
      /** The host's clock for the frame: race control's stamps, the room's AI cars and the contact reports */
      const hostMs = multiplayerSync.hostNowMs();
      // A race this host stepped out of: its book, race control and result go on until the result is final
      if (keptBook && keptBook !== mpRace) {
        const id = keptBook.start.id;
        if (!keptBook.keepBook(hostMs, interpolatedPeers.filter((p) => p.race?.id === id))) keptBook = null;
      }
      const activeCollisionMode = mpRace
        ? mpRace.start.collisions
        : (multiplayerSync.lobby?.settings.collisions ?? "on");
      // Online race control judges contact from both cars' own states: once per contact, to whoever runs it (the race
      // server of an open race, a private room's host with its race control on)
      const contactsJudged = mpRace !== null && (multiplayerSync.inScheduledRace || mpRace.start.rules?.stewards === true);
      const replayS = replayClockS;
      /** The other players' cars for the frame's tail: as drawn now, kept as they are for a tail that waits */
      const tailPeers = tailLater ? keepPeers(samePeers) : samePeers;
      const playersDrawn = samePeers.length;
      afterStep(() => {
        // The car as the frame's step left it (online, the worker's state of the step, in the next frame), and as the
        // others see it (parked where a replay found it)
        const pos = physics.worldPosition;
        const vel = !tailLater
          ? carVelocityWorld
          : physics.worldVelocity
            ? tailVelScratch.copy(physics.worldVelocity)
            : tailVelScratch.set(physics.vyMs, 0, physics.vxMs).applyQuaternion(physics.worldQuaternion);
        const seenPos = tailLater && !replaying ? pos : livePos;
        const seenVel = tailLater && !replaying ? vel : liveVel;
        const inPitlane = tailLater ? isInPitlaneAt(seenPos.x, seenPos.z, seenPos.y) : localInPitlane;
        // A state from past the frame (the worker ran the car on while the next frame was late), from before it (the
        // frame's own not here yet), or none since a placement: the others were drawn for the frame, so nothing touches
        // the car in it
        const away = tailStateAway();
        // A private room's host running race control: its own car's state, then race control's work for this frame
        if (mpRace?.stewardHost && mpFrame?.phase === "racing") {
          if (!mpRace.spectating && !mpRace.selfRetired) mpRace.stewardIngest(
            multiplayerSync.localPeerId,
            {
              timestampMs: hostMs,
              pos: [pos.x, pos.y, pos.z],
              quat: [physics.worldQuaternion.x, physics.worldQuaternion.y, physics.worldQuaternion.z, physics.worldQuaternion.w],
              linVel: [vel.x, vel.y, vel.z],
              angVel: [0, physics.yawRateRadS, 0],
              speedKmh: physics.telemetry.speedKmh,
              brake: physics.telemetry.brake,
              throttle: physics.telemetry.throttle,
              trackS: physics.sMeters,
              race: mpRace.progress(),
              pit: inPitlane,
              off: physics.telemetry.offTrack,
            },
            hostMs,
          );
          mpRace.stewardTick(hostMs);
        }
        // The room's race director: drive-throughs and stop-gos served or not (penalty-serving.ts)
        if (mpRace?.directorHost && mpFrame?.phase === "racing") mpRace.directorTick(hostMs);
        latestRemotePeers = tailPeers;
        // The host's AI cars, once the players are drawn for this frame (their wake is the road's own: not in remoteWake)
        if (roomAi && mpRace && mpFrame) {
          roomAiDrawn = roomAiHost.frame(
            {
              dtS: dtSeconds,
              hostMs,
              frame: mpFrame,
              race: mpRace,
              players: tailPeers,
              // (not driven this frame: the pause menu, the seat panel, a replay; a ghost to everyone then)
              hostPaused: !driving,
              hostSafetyGhost: localSafety.ghost || away,
            },
            nowMs,
            multiplayerSync,
          );
          tailPeers.push(...roomAiDrawn);
          if (sessionPerf) frameSimMs += roomAiHost.lastUpdateMs;
        }
        if (mpRace && mpFrame) {
          mpRace.ingestPeers(tailPeers, mpFrame.phase === "racing" ? mpFrame.raceTimeS : 0);
          // (no blue flag in the pit lane)
          mpRace.playerInPit = inPitlane;
        }
        // Car-to-car contact with remote multiplayer players — active both in races AND in lobby practice/qualifying,
        // gated by ghost-mode lobbies, spawn protection, pitlane, paused/AFK, heavy lag/desync, and open-race ContactGuard
        guardSelf.x = seenPos.x;
        guardSelf.z = seenPos.z;
        guardSelf.vx = seenVel.x;
        guardSelf.vz = seenVel.z;
        guardSelf.brake = physics.telemetry.brake;
        touchOtherPlayers(
          heldContacts.of(physics),
          tailPeers,
          {
            dtS: dtSeconds,
            driving,
            collisionMode: activeCollisionMode,
            localSafetyGhost: localSafety.ghost || away || watching,
            race: mpRace,
            frame: mpFrame,
            guard,
            guardSelf,
            inPitlane: isInPitlaneAt,
          },
          vel,
          (p, closingMs) => {
            // A moment of the race's replay (its recording, never while a replay is open)
            if (mpRace && replayRecordingNow && !replay.active) replay.buffer.pushEvent(replayS, "contact", "player", p.peerId, closingMs);
            if (!mpRace || mpFrame?.phase !== "racing") return;
            if (mpRace.damage && closingMs > 2) mpRace.damage.registerImpact({ localX: 0, localZ: 2.0, speedMs: closingMs, source: "car" });
            if (!contactsJudged || p.race?.id !== mpRace.start.id) return;
            if (hostMs - (contactReportedAt.get(p.peerId) ?? -Infinity) <= CONTACT_REPORT_GAP_MS) return;
            contactReportedAt.set(p.peerId, hostMs);
            reportMoments.push({ raceId: mpRace.start.id, code: p.driverCode, replayS, raceS: mpFrame.raceTimeS });
            if (reportMoments.length > 40) reportMoments.splice(0, reportMoments.length - 40);
            if (mpRace.stewardHost) mpRace.stewardContact(multiplayerSync.localPeerId, p.peerId, hostMs, closingMs, hostMs);
            else multiplayerSync.sendContact({ type: "contact", id: mpRace.start.id, other: p.peerId, t: hostMs, closing: Math.round(closingMs * 100) / 100 });
          }
        );
        // (drawn see-through as the tail judged them)
        if (tailLater) for (let i = 0; i < playersDrawn; i++) samePeers[i].passThrough = tailPeers[i].passThrough;
        if (mpRace && mpFrame) {
          // Multiplayer car damage from walls and car contact when enabled by the room rules
          if (mpRace.damage && driving && mpFrame.phase === "racing") damageFeed.update(mpRace.damage, physics);
          // polish:D yellow flags: a car stopped, off or going the wrong way on the road ahead (mp-flags.ts)
          // The race director's flag over the race: the car's own speed under it (race-flags.ts)
          if (!mpRace.spectating && !mpRace.selfRetired && mpFrame.phase === "racing") {
            const ownMs = vehicleOwnSpeedMs(track, physics.vehicleId, physics.sMeters);
            mpRace.flagTick(dtSeconds, Math.abs(physics.vxMs), (ownMs ?? Math.max(30, Math.abs(physics.vxMs))) * 3.6, !mpRace.rejoinWaiting);
          }
          if (physics.telemetry.race && mpFrame.phase === "racing" && !mpRace.spectating && !mpRace.selfRetired) {
            flagMultiplayerRace(mpRace, physics.telemetry.race, track, tailPeers, dtSeconds, mpFrame.raceTimeS, physics.sMeters, (v, s) => vehicleOwnSpeedMs(track, v, s));
          }
        }
      });
      // A tail that waits has this frame's room AI cars: they are drawn as the last one left them
      if (tailLater && roomAi && mpRace && mpFrame) samePeers.push(...roomAiDrawn);
      // Practice damage (the player's setting): where `soloDamageOn` says it is judged
      const soloDamage = soloDamageOn() ? practiceDamage : null;
      if (soloDamage) {
        if (driving) {
          damageFeed.update(soloDamage, physics);
          damageFeed.record(soloDamage, replayClockS);
          // Put out (a big hit, a wheel torn off): a moment to see it, then a flying lap with the car repaired, as the
          // restart key gives in practice
          practiceWreckS = soloDamage.terminal ? practiceWreckS + dtSeconds : 0;
          if (practiceWreckS >= PRACTICE_WRECK_HOLD_S) {
            practiceWreckS = 0;
            queueMicrotask(() => this.restartFlyingLap());
          }
        }
      } else {
        // No damage judged here (an online race's is fed above): a hit now is never counted once damage is on
        if (!(mpRace?.damage && mpFrame?.phase === "racing")) damageFeed.skip(physics.telemetry);
        // Practice damage switched off, or the session turned into one it does not apply to: the car is repaired
        if (!practiceDamage.pristine && raceNow().kind === "practice") {
          practiceDamage.reset();
          practiceWreckS = 0;
          damageFeed.apply(practiceDamage, physics);
        }
      }
      physics.telemetry.practiceDamage = damageStatusOf(soloDamage);
      let renderPeers = aiField ? [...samePeers, ...aiField.peers()] : samePeers;
      if (flagPanels) {
        // The cars as drawn, the player's own with them (a spin of theirs is an incident too)
        const raceStatus = physics.telemetry.race;
        let poses = 0;
        const self = (flagCarPosePool[poses] ??= blankFlagCarPose());
        self.id = "player";
        self.x = physics.worldPosition.x;
        self.z = physics.worldPosition.z;
        self.s = physics.sMeters;
        self.speedMs = Math.hypot(carVelocityWorld.x, carVelocityWorld.z);
        self.vx = carVelocityWorld.x;
        self.vz = carVelocityWorld.z;
        self.racing = raceStatus?.phase === "racing";
        self.hazard = false;
        flagCarPoses[poses] = self;
        poses++;
        for (const p of renderPeers) {
          if (p.ghost) continue;
          const pose = (flagCarPosePool[poses] ??= blankFlagCarPose());
          pose.id = p.peerId;
          pose.x = p.position.x;
          pose.z = p.position.z;
          pose.s = p.trackS;
          pose.speedMs = p.speedKmh / 3.6;
          pose.vx = p.linearVelocity.x;
          pose.vz = p.linearVelocity.z;
          pose.racing = !p.race || p.race.fin === null;
          pose.hazard = p.hazard === true;
          flagCarPoses[poses] = pose;
          poses++;
        }
        flagCarPoses.length = poses;
        flagPanels.update(frozen ? 0 : dtSeconds, performance.now() / 1000, {
          racing: raceStatus?.phase === "racing" && !replaying,
          vsc: raceStatus?.vsc?.phase === "deployed",
          blue: Boolean(raceStatus?.blueFlag),
          playerS: physics.sMeters,
          cars: flagCarPoses,
        });
      }
      // polish:B the podium shot once the top three are known (this frame's race status, before the HUD sees it)
      podium.update({
        race: physics.telemetry.race,
        dt: frozen ? 0 : dtSeconds,
        allowed: !inMenu && !replaying && !renderer.xr.isPresenting,
        // The full-screen podium after it: offline AI races only (a career round's names from its show context)
        board: aiField !== null && mpRace === null && settingsNow.hud.fullPodium,
        context: preRaceShow.context,
        peers: renderPeers,
        ground: physics.groundQuery ?? null,
      });
      // The career's pre-race show: on its round's qualifying, or its grid at the lights (never online or in VR)
      {
        const raceStatus = physics.telemetry.race;
        // Any frame before lights out: a slow page (the race in the worker runs on while frames are seconds apart) may
        // never see the lights with none lit; under the show the lit ones simply wait
        const atLights = aiField !== null && raceStatus?.phase === "lights";
        const musicPos = music.showPositionS();
        const musicFromS = preRaceShow.getSnapshot().timeline?.musicFromS ?? 0;
        preRaceShow.update({
          dt: pauseHold ? 0 : dtSeconds,
          allowed: !inMenu && !replaying,
          suppressed: !settingsNow.hud.preRaceShow || renderer.xr.isPresenting || mpRace !== null,
          // Only as it forms: a session under way never gets the show
          qualifying: quali !== null && quali.session.elapsedS < 1,
          atLights,
          // A practice (the career's test day forms in one): its car standing, or under way
          practice: raceNow().kind === "practice" && quali === null ? (physics.telemetry.speedKmh < 3 ? "standing" : "moving") : undefined,
          grid: atLights && !preRaceShow.playing && preRaceShow.wantsGrid ? showGridOf(raceStatus) : [],
          playerS: physics.sMeters,
          musicS: musicPos === null ? null : musicPos - musicFromS,
          musicExpected: music.canPlay("show"),
        });
      }
      // The GT-Like start camera (show/start-camera.ts): standing starts offline only (an online grid's clock can jump
      // with the connection), never in a headset or under the Phone HUD (the GT-Like layout is not drawn there), and
      // never at a start the career's show plays at or is due to
      {
        const raceStatus = physics.telemetry.race;
        const notice = physics.telemetry.startNotice;
        const showDue = settingsNow.hud.preRaceShow && preRaceShow.wantsGrid && !renderer.xr.isPresenting && mpRace === null;
        startShot = startCamera.update({
          enabled:
            settingsNow.hud.preset === "touring" &&
            settingsNow.hud.gtLike.startCamera &&
            !inMenu &&
            !replaying &&
            !renderer.xr.isPresenting &&
            mpRace === null &&
            aiField !== null &&
            !phoneHudDrawn(),
          showPlaying: preRaceShow.playing || showDue,
          phase: raceStatus?.phase,
          lightsOn: raceStatus?.lightsOn ?? 0,
          toLightsS: notice?.grid ? notice.leftS : null,
          dtS: pauseHold ? 0 : dtSeconds,
        });
      }

      // Proximity radar: every car within 30 m in the player's frame (model +X is the car's left)
      {
        let blips = 0;
        radarInvQ.copy(physics.worldQuaternion).invert();
        for (const p of renderPeers) {
          if (p.ghost) continue;
          radarRel.copy(p.position).sub(physics.worldPosition);
          if (radarRel.lengthSq() > 900) continue;
          radarRel.applyQuaternion(radarInvQ);
          radarFwd.set(0, 0, 1).applyQuaternion(p.quaternion).applyQuaternion(radarInvQ);
          const blip = (radarBlipPool[blips] ??= blankRadarBlip());
          blip.x = -radarRel.x;
          blip.z = radarRel.z;
          blip.yaw = Math.atan2(-radarFwd.x, radarFwd.z);
          blip.color = p.teamColorHex;
          radarBlips[blips] = blip;
          blips++;
        }
        radarBlips.length = blips;
        physics.telemetry.radar = radarBlips;
      }

      // Predict display time (display-lead.ts): how far ahead of the frame's time the cars are drawn (s); 0 while it is
      // off, and paused, in a replay, the podium shot or a headset
      const displayLead = displayLeadS(
        settingsNow.graphics.displayTimePose && driving && !podium.playing && !renderer.xr.isPresenting,
        displayRate.intervalMs,
        displayFramesAhead
      );

      // Personal-best (or chosen) ghost, in practice only, timed against the lap in progress
      const ghost = ghostPlayer;
      if (ghost && settingsNow.ghost && !aiField && !mpRace && !replaying && !inMenu) {
        // At the lap time of the instant the car is drawn, so the two move together (with Predict display time, the
        // recording's own pose that much later: exact, where the other cars are carried by their velocity)
        const g = ghost.sampleAt((physics.drawLapTimeS ?? physics.telemetry.currentLapTimeMs / 1000) + displayLead);
        if (g) {
          const wheelRpm = wheelRpmAtSpeed(g.speedKmh);
          renderPeers = [
            ...renderPeers,
            {
              peerId: "ghost",
              driverCode: ghost.recording.driverCode,
              teamColorHex: GHOST_CAR_COLOR,
              vehicle: ghost.recording.vehicle,
              position: ghostPos.set(g.x, g.y, g.z),
              quaternion: ghostQuat.set(g.qx, g.qy, g.qz, g.qw),
              linearVelocity: ghostVel,
              steerAngle: steerAngleOf(g.steer),
              wheelRPMs: [wheelRpm, wheelRpm, wheelRpm, wheelRpm],
              throttle: g.throttle,
              brake: g.brake,
              trackS: g.s,
              speedKmh: g.speedKmh,
              isAiPeer: true,
              ghost: true,
            },
          ];
        }
      }

      // Instant / full-race replay: record the field while driving (offline never during the podium shot nor after the
      // player's flag; an online race through pauses and on after the flag for the others' finishes: recordsReplayFrame),
      // and reconstruct full vehicle telemetry, wheel spin, velocities, and focused-car targeting during playback
      if (mpRace && coolDown.active && replayFlagClockS === null) replayFlagClockS = replayClockS;
      // A room's practice beside a kept race replay is not recorded: it can't be watched in the room, and would hold a
      // second recording in memory next to the kept one
      const recordReplay = !(keptReplay !== null && mpRace === null && online) && recordsReplayFrame({
        driving,
        onTrack: !inMenu && !replaying,
        podium: podium.playing,
        coolDown: coolDown.active,
        online: mpRace
          ? {
              sinceFlagS: replayFlagClockS === null ? null : replayClockS - replayFlagClockS,
              resultsFinal: physics.telemetry.race?.resultsFinal === true,
              replayOpened: replayOpenedOnline,
            }
          : undefined,
      });
      replayRecordingNow = recordReplay;
      if (recordReplay) {
        replayClockS += dtSeconds;
        // The AI field's touch flag lasts a step: latched every frame for the next recorded one
        for (let i = 0; i < renderPeers.length; i++) if (renderPeers[i].contact) replayMoments.noteTouch(renderPeers[i].peerId);
        if (replayClockS - lastReplayPushS >= 1 / REPLAY_HZ) {
          lastReplayPushS = replayClockS;
          const rows = aiField ? physics.telemetry.race?.standings : undefined;
          // The AI race's rows by driver code, the player's apart (looked up once per car below)
          replayRowByCode.clear();
          let playerRow: RaceStandingEntry | undefined;
          if (rows) {
            for (let i = 0; i < rows.length; i++) {
              if (rows[i].isPlayer) playerRow = rows[i];
              // (the first row of a code, as a search of the rows would find)
              else if (!replayRowByCode.has(rows[i].driverCode)) replayRowByCode.set(rows[i].driverCode, rows[i]);
            }
          }
          const pool = replayFramePool;
          pool.begin();
          const t = physics.telemetry;
          const me = pool.next("player");
          me.x = physics.worldPosition.x;
          me.y = physics.worldPosition.y;
          me.z = physics.worldPosition.z;
          me.qx = physics.worldQuaternion.x;
          me.qy = physics.worldQuaternion.y;
          me.qz = physics.worldQuaternion.z;
          me.qw = physics.worldQuaternion.w;
          me.speedKmh = t.speedKmh;
          me.steer = physics.steerAngleNorm;
          me.throttle = t.throttle;
          me.brake = t.brake;
          me.gear = t.gear;
          me.rpm = t.rpm;
          me.s = physics.sMeters;
          me.lap = t.lapCount;
          if (t.outLap) me.outLap = true;
          // The race distance: the AI race's row, or an online race's own lap clock
          me.distM = mpRace ? mpRace.lapClock.distM : playerRow?.raceDistM;
          if (t.pitLane) me.pit = true;
          if (t.offTrack) me.offTrack = true;
          for (let i = 0; i < renderPeers.length; i++) {
            const p = renderPeers[i];
            if (p.ghost) continue;
            let look = replayNames.get(p.peerId);
            if (!look) {
              look = { code: p.driverCode, color: p.teamColorHex, isAiPeer: p.isAiPeer };
              replayNames.set(p.peerId, look);
            }
            look.code = p.driverCode;
            look.color = p.teamColorHex;
            look.vehicle = p.vehicle;
            look.liveryId = p.liveryId;
            look.customLivery = p.customLivery;
            look.name = p.name;
            look.isAiPeer = p.isAiPeer;
            const row = rows ? replayRowByCode.get(p.driverCode) : undefined;
            // An online race's car: its own reported distance, carried to where it is drawn
            const race = mpRace && p.race && p.race.id === mpRace.start.id ? p.race : undefined;
            const c = pool.next(p.peerId);
            c.x = p.position.x;
            c.y = p.position.y;
            c.z = p.position.z;
            c.qx = p.quaternion.x;
            c.qy = p.quaternion.y;
            c.qz = p.quaternion.z;
            c.qw = p.quaternion.w;
            c.speedKmh = p.speedKmh;
            c.steer = steerNormOf(p.steerAngle);
            c.throttle = p.throttle;
            c.brake = p.brake;
            c.s = p.trackS;
            // A remote player's packets carry no gear or rpm: estimated from its speed (the AI field reports its own)
            if (p.rpm === undefined) {
              const est = nominalGearRpm(p.speedKmh / 3.6, limiterRpmOf(p.vehicle), replayEstGear.get(p.peerId) ?? 1);
              replayEstGear.set(p.peerId, est.gear);
              c.gear = est.gear;
              c.rpm = est.rpm;
              c.gearEstimated = true;
            } else {
              c.gear = p.gear ?? 0;
              c.rpm = p.rpm;
            }
            if (row) {
              c.distM = row.raceDistM;
              if (row.inPit) c.pit = true;
              if (replayMoments.bestLap(p.peerId, row.bestLapMs)) rp.buffer.pushEvent(replayClockS, "best", p.peerId, undefined, row.bestLapMs ?? 0);
            } else if (race) {
              c.distM = race.dist + (p.aheadM ?? 0);
              if (p.inPit) c.pit = true;
              if (replayMoments.bestLap(p.peerId, race.best)) rp.buffer.pushEvent(replayClockS, "best", p.peerId, undefined, race.best ?? 0);
            }
            if (p.offTrack) c.offTrack = true;
          }
          rp.buffer.push(replayClockS, pool.cars, pool.count);
          if (mpRace) replayHoldsOnlineRace = true;
          // The moments since the last frame: the AI field's touches, the player's contacts and wall hits, best laps
          replayMoments.flushTouches(pool.cars, pool.count, rp.buffer, replayClockS);
          if (replayMoments.playerContact(t.carContact?.seq)) {
            rp.buffer.pushEvent(replayClockS, "contact", "player", nearestCarId(pool.cars, pool.count, me), t.carContact?.speedMs ?? 0);
          }
          const wall = t.f12026?.wallImpact;
          if (replayMoments.wallHit(wall?.atMs, wall?.speedMs ?? 0)) rp.buffer.pushEvent(replayClockS, "wall", "player", undefined, wall?.speedMs ?? 0);
          const ownBest = mpRace ? mpRace.lapClock.bestLapMs : (playerRow?.bestLapMs ?? t.bestLapTimeMs);
          if (replayMoments.bestLap("player", ownBest)) rp.buffer.pushEvent(replayClockS, "best", "player", undefined, ownBest ?? 0);
          rp.buffer.pushPlayerDamage(replayClockS, physics.telemetry.race?.damage ?? physics.telemetry.practiceDamage);
          if (!this.snapshot.replayAvailable && rp.buffer.durationS >= 1) {
            this.publish({ replayAvailable: true });
          }
        }
      } else if (replaying) {
        const soundPass = clipRun?.sound ?? null;
        const soundCtx = audio?.context ?? null;
        if (clipRun && soundPass) {
          // A clip's sound pass: once the mix is being taken (and the sound runs), the replay keeps to the sound's
          // clock, from the pre-roll on; the clip's first sample is the one rendered as the replay reaches its start
          if (soundPass.tap && soundCtx && soundCtx.state === "running" && !frozen && !soundPass.held) {
            if (soundPass.g0 === null) {
              soundPass.g0 = soundCtx.currentTime;
              const rate = soundPass.tap.sampleRate;
              soundPass.window = new ClipSampleWindow(Math.round((soundPass.g0 + soundPass.prerollS) * rate), clipSampleCount(clipRun.startS, clipRun.endS, rate));
              rp.playing = true;
            }
            rp.timeS = THREE.MathUtils.clamp(clipRun.startS - soundPass.prerollS + (soundCtx.currentTime - soundPass.g0), rp.buffer.startS, rp.buffer.endS);
          }
        } else if (rp.playing && !frozen) {
          rp.timeS = THREE.MathUtils.clamp(rp.timeS + (clipStepS ?? dtSeconds) * rp.speed, rp.buffer.startS, rp.buffer.endS);
          if (replayReel && rp.timeS >= replayReel.windows[replayReel.index].toS) {
            // The highlight is over: on to the next, or (the last one) stop there
            if (!reelGo(replayReel.index + 1)) rp.playing = false;
            publishReplayUi();
          } else if ((rp.speed > 0 && rp.timeS >= rp.buffer.endS) || (rp.speed < 0 && rp.timeS <= rp.buffer.startS)) {
            rp.playing = false;
          }
        }
        const replayDeltaT = rp.timeS - rp.prevTimeS;
        rp.prevTimeS = rp.timeS;
        const wheelDir = rp.playing && !frozen ? Math.sign(rp.speed) * Math.min(Math.abs(rp.speed), 4) : 0;
        const frame = rp.buffer.frameAt(rp.timeS);
        replayFrameNow = frame;
        replayFocusCarFrame = null;
        if (frame) {
          const peers: InterpolatedPeerState[] = [];
          for (const car of frame.cars) {
            if (car.id === rp.focusedCarId) replayFocusCarFrame = car;
            if (car.id === "player") {
              // Only the drawn pose: the car's physics stays where it is
              physics.worldPosition.set(car.x, car.y, car.z);
              physics.worldQuaternion.set(car.qx, car.qy, car.qz, car.qw);
              rp.buffer.velocityAt(rp.timeS, "player", replayPlayerVel);
              rp.wheelRotRad += ((car.speedKmh / 3.6) / 0.34) * replayDeltaT;
              replayPlayerS = car.s ?? physics.sMeters;
              applyReplayCarTelemetry(replayPlayerTelemetry, car);
              if (car.lap !== undefined) replayPlayerTelemetry.lapCount = car.lap;
              const replayDmg = rp.buffer.playerDamageAt(rp.timeS);
              replayPlayerTelemetry.practiceDamage = replayDmg;
              if (replayPlayerTelemetry.race) replayPlayerTelemetry.race.damage = replayDmg;
            } else {
              peers.push(replayPeerState(car, rp.timeS, wheelDir));
            }
          }
          renderPeers = peers;
        }
      }

      let peerRows = 0;
      for (let i = 0; i < renderPeers.length; i++) {
        const p = renderPeers[i];
        if (p.ghost) continue;
        let deltaS = p.trackS - physics.sMeters;
        if (deltaS > track.totalLengthM * 0.5) deltaS -= track.totalLengthM;
        if (deltaS < -track.totalLengthM * 0.5) deltaS += track.totalLengthM;
        const refSpeedMs = Math.max(25, physics.vxMs, p.speedKmh / 3.6);
        const gap = deltaS / refSpeedMs;
        const row = (telemetryPeerPool[peerRows] ??= blankPeerRow());
        row.peerId = p.peerId;
        row.driverCode = p.driverCode;
        row.teamColorHex = p.teamColorHex;
        row.trackDistanceM = p.trackS;
        row.speedKmh = p.speedKmh;
        // To a hundredth, away from zero, as the string Number(gap.toFixed(2)) built for every car on every frame
        row.gapSeconds = gap < 0 ? -(Math.round(-gap * 100) / 100) : Math.round(gap * 100) / 100;
        row.isAiPeer = p.isAiPeer;
        telemetryPeersScratch[peerRows] = row;
        peerRows++;
      }
      telemetryPeersScratch.length = peerRows;
      physics.telemetry.peers = telemetryPeersScratch;

      // While the keys steer, the mouse follows the steering, so it takes over (once the keys' ramp is at centre)
      // where the steering is instead of where the mouse was
      if (settings.mouseSteer && physics.steeringAssist.source === "keyboard") {
        mouseSteerValue = physics.steerAngleNorm;
      }

      // The latched boost lets go once the battery is empty (where the cars stop deploying it), and on the brake or a
      // lift from full throttle (iRacing's push-to-pass rule: a latch never stays on into the next straight unasked)
      if (!this.snapshot.boostLatch) latchSawFull = false;
      else {
        const t = physics.telemetry;
        if (t.throttle >= 0.9) latchSawFull = true;
        if (physics.ersEnergyJ <= 0 || (driving && (t.brake > 0.05 || (latchSawFull && t.throttle < 0.5)))) setLatch(false);
      }

      // The menus film the car from outside, whatever the player's camera is
      const inVr = renderer.xr.isPresenting;
      // In a headset always the driver's seat: a camera that moves the head for the player makes them sick
      // The race results are up over the drive: its sound fades, and outside a headset the car is filmed from outside
      const resultsBackdrop = resultsBackdropOn({ shown: resultsShown, driving: !inMenu, replaying, watching });
      const resultsOrbit = resultsOrbitOn(resultsBackdrop, inVr) && !podium.playing;
      const mode: CameraMode =
        inVr ? "cockpit" : inMenu || podium.playing || preRaceShow.playing || startShot.active || resultsOrbit ? "chase" : (clipRun?.cameraMode ?? cameraOverride ?? settings.camera ?? DEFAULT_DRIVING_CAMERA);
      const view = CAMERA_MODES[mode];
      const lc26Cams = carRig.getCameraAnchors();
      const carFovDeg = lc26Cams ? lc26Cams.cockpit.fovDeg : FALLBACK_COCKPIT_FOV_DEG;
      if (carFovDeg !== this.snapshot.carCockpitFovDeg) setCarCockpitFov(carFovDeg);
      layoutScreens();
      // On three screens the driver's eye sees what the screens frame from where the player sits (the true field of
      // view), unless they turned that off; the car's own and the player's own field of view otherwise
      const rigForFov = settings.screens.physicalFov ? screenRigNow() : null;
      const cockpitFovDeg = rigForFov ? physicalVerticalFovDeg(rigForFov) : settings.cockpitFovDeg;
      const onboardFovShift = cockpitFovDeg === null ? 0 : cockpitFovDeg - carFovDeg;
      // The procedural helmet goes once the LC26 model (with its own driver) has replaced the procedural car
      carRig.helmetGroup.visible = !lc26Cams;
      // From the driver's eye point the helmet would fill the view: the camera leaves its layer out, while the
      // sun's shadow camera keeps it so the head still shadows the cockpit
      if (view.driverEye) camera.layers.disable(DRIVER_HEAD_LAYER);
      else camera.layers.enable(DRIVER_HEAD_LAYER);
      setDriverBodyOutsideView(view.anchor === null);

      // A race times its own laps: the car's best lap went at its start (`clearLapTimes`), and the delta's reference
      // lap with it (in practice a new run keeps it: the same car, the same session)
      if (lapDeltaRun !== runId) {
        lapDeltaRun = runId;
        if (raceNow().kind !== "practice") lapDelta.reset();
      }
      lapDelta.update(physics.telemetry);
      // The cars as drawn this frame (the podium shot parks them); the opponents' engines play from where they are drawn
      // (carried forward to the predicted display time when that is on: copies, display-lead.ts)
      const shownPeers = podium.drawPeers(renderPeers);
      const drawnPeers = leadPeers(shownPeers, displayLead, leadPeerScratch);
      const watchTarget = watching ? watchTargetOf(drawnPeers, mpRace?.start.id ?? null, nowMs) : null;
      watchFollowing = watchTarget?.peerId ?? null;
      // ... and of them the ones Max visible cars draws, for what is drawn at a car (set once the cars are posed)
      let fxPeers: readonly InterpolatedPeerState[] = drawnPeers;

      // Everything from here to the cameras only moves what is drawn: a frame the cap skips leaves it for the next
      // drawn one, which moves it on by the time since the last (drawDtS)
      if (draw) {
        // The fixed-step physics leaves up to 2 ms unstepped each frame: draw the car (and the cameras on it) where it
        // is at the frame's time, the pose carried forward by its velocity over that remainder. During replay, use the
        // exact interpolated replay pose without physics lead extrapolation.
        if (replaying) {
          renderCarPos.copy(physics.worldPosition);
        } else {
          // (and on to the predicted display time when that is on: display-lead.ts)
          renderCarPos
            .copy(carVelocityWorld)
            .multiplyScalar((physics.renderLeadS ?? 0) + displayLead)
            .add(physics.worldPosition);
        }
        carRig.root.position.copy(renderCarPos);
        carRig.root.quaternion.copy(physics.worldQuaternion);
        // Watching: no car of its own on the road
        // (nor while the car it replaces is still up: releaseOutgoingCar)
        carRig.root.visible = !watching && !outgoingRig;
        carRig.chassisGroup.position.y = replaying ? 0 : physics.rideHeightOffsetM;
        if (physics.tyreVisuals) {
          playerWheels.tyres = physics.tyreVisuals;
          playerWheels.ground = physics.groundQuery ?? null;
          playerWheels.quaternion = physics.worldQuaternion;
          // The wheels on the physics' hubs while the car is drawn at its physics pose (carried forward by the same
          // lead); a replay draws a recorded pose the tyres' hubs are not from, and seats them on the road instead
          playerWheels.hubs = !replaying;
          playerWheels.leadS = replaying ? 0 : (physics.renderLeadS ?? 0) + displayLead;
          // (once a frame: a second view drawn in it keeps the frame's squash)
          playerWheels.timeS = performance.now() / 1000;
        }
        const drawPlayerTelemetry = replaying ? replayPlayerTelemetry : physics.telemetry;
        playerWheels.look = tyreLooksFromTelemetry(drawPlayerTelemetry, playerTyreLooks);
        setFieldTyreLook(meanTyreLook(playerTyreLooks, fieldLookScratch));
        // (the renderer again each frame too: a session disposed after this one was built must not leave it on WebGL)
        setCornerRigRenderer(prepared !== null);
        setCornerRigContext(renderCarPos);
        // Not while the podium's parked-cars shot is on: it poses the car at rest itself, and two poses a frame made
        // the parked wheels twitch
        if (!podium.shot) {
          carRig.updateFromTelemetry(
            drawPlayerTelemetry,
            replaying ? 0 : physics.pitchRad,
            replaying ? 0 : physics.rollRad,
            replaying ? rp.wheelRotRad : physics.wheelRotationRad,
            drawDtS,
            physics.tyreVisuals ? playerWheels : undefined
          );
          seatContactShadow(carRig.root, physics.tyreVisuals ? playerWheels : undefined);
        }
        // Dirt from the simulated tyre dirt (held, not gathered, while a replay plays)
        updateCarSurface(
          carRig.root,
          { tyreDirt: drawPlayerTelemetry.tireDirtyLevel, speedMs: drawPlayerTelemetry.speedMs, mud: visualFx.roadWetness },
          replaying ? 0 : drawDtS,
          nowMs
        );
        podium.drawPlayer(carRig, physics.telemetry, physics.groundQuery ?? null, drawDtS);

        const lc26Body = carRig.getLc26Body();
        // Built once per body (keyed on the body, not on the wheel display: a body without STEER_BASE has no display,
        // and keying on it rebuilt the mirrors' render target every frame)
        if (lc26Body && lc26ExtrasFor !== lc26Body) {
          lc26ExtrasFor = lc26Body;
          const steerBase = lc26Body.getObjectByName("STEER_BASE");
          if (steerBase) {
            const model = carById(carRigCar).physics;
            wheelDisplay = new F1WheelScreen(steerBase, { revRange: revRangeFor(model), maxRpm: vehicleModelSpec(model).telemetryMaxRpm });
            // The picked page now, not when the wheel is first in shot: the warm-up waits for a baked dash to be on the
            // screen (compileForComposer below), so its material is compiled with the loading
            wheelDisplay.setChoice(settings.hud.wheelScreen);
          }
          wingMirrors = new WingMirrors(renderer, scene, lc26Body, { screenTarget: mirrorScreenTarget, reach: mirrorReach });
          armLiveMirrorsFrame();
        }
        // Probe ported wheel and GT3 cockpit dashes as soon as the GLB attaches (anchors become non-null on load),
        // rather than waiting up to 30 frames with an uninitialized grey screen
        if (!lc26Body && carById(carRigCar).modelUrl) {
          const anchors = carRig.getCameraAnchors();
          if (!portedDash && (anchors || portedProbeFrame++ % 30 === 0)) {
            const model = carById(carRigCar).physics;
            portedDash = PortedWheelDash.from(carRig.chassisGroup, revRangeFor(model), carRigCar, vehicleModelSpec(model).telemetryMaxRpm);
          }
          if (!gt3Dash && anchors) {
            gt3Dash = new Gt3DashDisplay(carRig.chassisGroup, revRangeFor(carById(carRigCar).physics));
            const glassPatches = gt3MirrorPatches(carRig.chassisGroup);
            if (glassPatches.length) {
              wingMirrors = new WingMirrors(renderer, scene, carRig.chassisGroup, {
                materials: [],
                eyeInModel: anchors.cockpit.pos,
                glassPatches,
                screenTarget: mirrorScreenTarget,
                reach: mirrorReach,
              });
              armLiveMirrorsFrame();
            }
          }
          // A ported AC car's mirrors (its GLB's MIRROR_n, from mirrors.ini): each glass reflects from the driver's eye,
          // the whole car left out of the rear view (its wheels too, which hang off the rig's root)
          const portedBody = anchors ? (carRig.chassisGroup.getObjectByName("PORTED_BODY") ?? null) : null;
          if (anchors && portedBody && portedBody !== portedMirrorsFor) {
            portedMirrorsFor = portedBody;
            // The last body's (only these mirrors are `outside`)
            if (wingMirrors?.outside) {
              wingMirrors.dispose();
              wingMirrors = null;
            }
            plainMirrors?.dispose();
            plainMirrors = null;
            const glass = portedMirrorMeshes(portedBody);
            // No mirrors marked in this GLB and none built another way (the GT3's patches): its authored mirror finish
            // shows as it is, so it gets the off glass too while Car mirrors is off
            if (!glass.length && !wingMirrors) {
              const plain = new PlainMirrorGlass(portedBody);
              if (plain.found) plainMirrors = plain;
            }
            if (glass.length) {
              wingMirrors?.dispose();
              const extMirrorOverrides = carRig.getExtFx?.()?.getMirrorOverrides();
              wingMirrors = new WingMirrors(renderer, scene, carRig.chassisGroup, {
                materials: [],
                eyeInModel: anchors.cockpit.pos,
                reflecting: glass,
                hide: carRig.root,
                outside: true,
                screenTarget: mirrorScreenTarget,
                reach: mirrorReach,
                extMirrorOverrides,
              });
              armLiveMirrorsFrame();
            }
          }
        }
        // The wheel is only in shot from the onboard views; the display redraws itself at 30 Hz
        if (view.wheelInShot && (wheelDisplay || gt3Dash?.found || portedDash?.found)) {
          const delta = replaying ? null : lapDelta.delta(physics.telemetry);
          const deltaMs = delta === null ? null : delta * 1000;
          if (wheelDisplay) {
            wheelDisplay.setChoice(settings.hud.wheelScreen);
            displayExtra.deltaMs = deltaMs;
            wheelDisplay.update(drawPlayerTelemetry, nowMs, displayExtra);
          }
          if (gt3Dash?.found) gt3Dash.update(drawPlayerTelemetry, nowMs, { deltaMs });
          if (portedDash?.found) {
            displayExtra.deltaMs = deltaMs;
            portedDash.update(drawPlayerTelemetry, nowMs, displayExtra);
          }
        }

        // Update persistent 4-wheel skidmark ribbons, tire smoke/gravel/rooster-tail particles & opponent 3D cars
        // The player's car only lays skidmarks and throws smoke / spray while it is simulated: paused, in menus or in a
        // replay its wheel state is the last driven frame, which would keep emitting on the spot
        // With Predict display time the effects read the car carried forward with the drawn one, so they start under
        // its tyres (display-lead.ts); otherwise the car itself
        const fxCar = displayLead > 0 ? ledPlayer.from(physics, leadOffset.copy(carVelocityWorld).multiplyScalar(displayLead)) : physics;
        visualFx.update(
          drawDtS,
          physics.worldQuaternion,
          physics.vxMs,
          fxCar.wheels,
          drawnPeers,
          driving
        );
        fxPeers = visualFx.drawnOnly(drawnPeers, fxPeerScratch);
        // The same wheels' marks on the road itself, and every other car's (not while replaying: they were laid live)
        trackState.update(drawDtS, driving ? fxCar : null, drawnPeers, !replaying && !frozen && !podium.playing);

        {
          // From the drawn body's plank (the model the rig was fitted to), where the physics says it slides
          const rig = rigModel(carRigCar);
          floorSparks.update(drawDtS, driving && rig.floorSparks ? fxCar : null, drawnPlankOf(rig.rigConfig));
        }
        // Ultra's particles: its extras, then the GPU's step for everything thrown this frame
        ultraParticles?.frame(renderer, drawDtS, driving ? fxCar : null, fxPeers);

        let freeMinY: number | undefined;
        if (mode === "free") {
          if (freeCamControl) {
            let fwd = (freeCamKeys.has("KeyW") || freeCamKeys.has("ArrowUp") ? 1 : 0) - (freeCamKeys.has("KeyS") || freeCamKeys.has("ArrowDown") ? 1 : 0);
            let right = (freeCamKeys.has("KeyD") || freeCamKeys.has("ArrowRight") ? 1 : 0) - (freeCamKeys.has("KeyA") || freeCamKeys.has("ArrowLeft") ? 1 : 0);
            let up = (freeCamKeys.has("KeyE") || freeCamKeys.has("Space") ? 1 : 0) - (freeCamKeys.has("KeyQ") ? 1 : 0);
            let lookYaw = 0;
            let lookPitch = 0;
            // Only fly with a standard non-wheel controller when the player isn't using a steering wheel device
            const pad = lookPad(pads, settingsNow.device);
            if (pad) {
              const dz = (v: number) => (Math.abs(v) > 0.14 ? v : 0);
              right += dz(pad.axes[0] ?? 0);
              fwd -= dz(pad.axes[1] ?? 0);
              lookYaw -= dz(pad.axes[2] ?? 0) * 2.0;
              lookPitch -= dz(pad.axes[3] ?? 0) * 1.5;
              const rt = pad.buttons[7]?.value ?? 0;
              const lt = pad.buttons[6]?.value ?? 0;
              if (rt > 0.1) up += rt;
              if (lt > 0.1) up -= lt;
            }
            freeCamInput.forward = THREE.MathUtils.clamp(fwd, -1, 1);
            freeCamInput.right = THREE.MathUtils.clamp(right, -1, 1);
            freeCamInput.up = THREE.MathUtils.clamp(up, -1, 1);
            freeCamInput.fast = freeCamKeys.has("ShiftLeft") || freeCamKeys.has("ShiftRight");
            freeCamInput.slow = freeCamKeys.has("AltLeft") || freeCamKeys.has("AltRight");
            freeCamInput.lookYawRate = lookYaw;
            freeCamInput.lookPitchRate = lookPitch;
          } else {
            freeCamInput.forward = 0;
            freeCamInput.right = 0;
            freeCamInput.up = 0;
            freeCamInput.fast = false;
            freeCamInput.slow = false;
            freeCamInput.lookYawRate = 0;
            freeCamInput.lookPitchRate = 0;
          }
          if (cameraRig.freeCamera.initialised && physics.groundQuery) {
            const p = cameraRig.freeCamera.position;
            if (physics.groundQuery.query(p.x, p.z, p.y + 4, freeCamGroundHit)) {
              freeMinY = freeCamGroundHit.height + 0.35;
            }
          }
        }
        // Resolve camera target: during replay, allow focusing any car (player or AI opponent) with full camera switching
        let camCar: CameraRigCar = physics;
        let camCarPos: THREE.Vector3 = renderCarPos;
        let camCarVel: THREE.Vector3 = carVelocityWorld;
        let camChassis: THREE.Object3D = carRig.chassisGroup;
        let camAnchors = lc26Cams;
        let camCarId: CarId = carRigCar;
        let camNudges = settingsNow.cameraNudges;
        if (replaying) {
          const fc = replayFocusCarFrame;
          if (fc && fc.id !== "player") {
            const oppRig = visualFx.getOpponentRig(fc.id);
            const focusInfo = replayNames.get(fc.id);
            replayCamCar.worldPosition.set(fc.x, fc.y, fc.z);
            replayCamCar.worldQuaternion.set(fc.qx, fc.qy, fc.qz, fc.qw);
            replayLastFocusId = fc.id;
            replayLastFocusPos.copy(replayCamCar.worldPosition);
            replayLastFocusQuat.copy(replayCamCar.worldQuaternion);
            replayCamCar.sMeters = fc.s ?? 0;
            replayCamCar.vxMs = fc.speedKmh / 3.6;
            replayCamCar.vyMs = 0;
            replayCamCar.wheelbaseM = physics.wheelbaseM;
            replayCamCar.cgHeightM = physics.cgHeightM;
            applyReplayCarTelemetry(replayFocusTelemetry, fc);
            // Its own flaps, not the player's (the telemetry began as a copy of the player's car)
            replayFocusTelemetry.overtakingRules = followedCarOvertakingRules(focusInfo?.vehicle, { vehicle: vehicleNow, rules: replayPlayerTelemetry.overtakingRules });
            replayCamCar.telemetry = replayFocusTelemetry;
            rp.buffer.velocityAt(rp.timeS, fc.id, replayFocusVel);
            camCar = replayCamCar;
            camCarPos = replayCamCar.worldPosition;
            camCarVel = replayFocusVel;
            if (focusInfo?.vehicle) camCarId = carForVehicle(focusInfo.vehicle).id;
            camNudges = {};
            if (oppRig) {
              camChassis = oppRig.chassisGroup;
              camAnchors = oppRig.getCameraAnchors();
            } else {
              camAnchors = null;
            }
          } else if (rp.focusedCarId !== "player" && replayLastFocusId === rp.focusedCarId) {
            // Focused AI car retired or left this frame: hold its last pose cleanly instead of silently snapping to player
            replayCamCar.worldPosition.copy(replayLastFocusPos);
            replayCamCar.worldQuaternion.copy(replayLastFocusQuat);
            replayCamCar.vxMs = 0;
            replayCamCar.vyMs = 0;
            replayFocusVel.set(0, 0, 0);
            replayFocusTelemetry.speedKmh = 0;
            replayCamCar.telemetry = replayFocusTelemetry;
            camCar = replayCamCar;
            camCarPos = replayCamCar.worldPosition;
            camCarVel = replayFocusVel;
            const focusInfo = replayNames.get(rp.focusedCarId);
            if (focusInfo?.vehicle) camCarId = carForVehicle(focusInfo.vehicle).id;
            camNudges = {};
            camAnchors = null;
          } else {
            if (rp.focusedCarId !== "player") {
              // Scrubbed to a timestamp before this car existed: visibly switch focus back to player so UI matches camera
              rp.focusedCarId = "player";
              publishReplayUi();
            }
            replayCamCar.worldPosition.copy(physics.worldPosition);
            replayCamCar.worldQuaternion.copy(physics.worldQuaternion);
            replayCamCar.sMeters = replayPlayerS;
            replayCamCar.vxMs = replayPlayerTelemetry.speedKmh / 3.6;
            replayCamCar.vyMs = 0;
            replayCamCar.wheelbaseM = physics.wheelbaseM;
            replayCamCar.cgHeightM = physics.cgHeightM;
            replayCamCar.telemetry = replayPlayerTelemetry;
            camCar = replayCamCar;
            camCarPos = renderCarPos;
            camCarVel = replayPlayerVel;
          }
        }
        if (!replaying && watchTarget) {
          // Watching: the cameras on the car followed, as a replay's on the car it focuses
          const fp = watchTarget;
          const oppRig = visualFx.getOpponentRig(fp.peerId);
          replayCamCar.worldPosition.copy(fp.position);
          replayCamCar.worldQuaternion.copy(fp.quaternion);
          replayCamCar.sMeters = fp.trackS;
          replayCamCar.vxMs = fp.speedKmh / 3.6;
          replayCamCar.vyMs = 0;
          replayCamCar.yawRateRadS = fp.yawRateRadS ?? 0;
          replayCamCar.wheelbaseM = physics.wheelbaseM;
          replayCamCar.cgHeightM = physics.cgHeightM;
          watchTelemetry.speedKmh = fp.speedKmh;
          watchTelemetry.throttle = fp.throttle;
          watchTelemetry.brake = fp.brake;
          if (fp.rpm !== undefined) watchTelemetry.rpm = fp.rpm;
          if (fp.gear !== undefined) watchTelemetry.gear = fp.gear;
          replayCamCar.telemetry = watchTelemetry;
          camCar = replayCamCar;
          camCarPos = replayCamCar.worldPosition;
          camCarVel = fp.linearVelocity;
          if (fp.vehicle) camCarId = carForVehicle(fp.vehicle).id;
          camNudges = {};
          if (oppRig) {
            camChassis = oppRig.chassisGroup;
            camAnchors = oppRig.getCameraAnchors();
          } else camAnchors = null;
        }
        rainCockpitCarId = camCarId;
        rainCockpitChassis = camChassis;
        // Looking around with the right stick while driving, when it is on and no pedal (nor the steering) sits on the stick; the camera
        // keeps it to the onboard views (CameraModeSpec.freeLook)
        let freeLook: LookAngles | null = null;
        if (settingsNow.padTuning.freeLook && driving && !freeCamControl && !inVr) {
          const pad = lookPad(pads, settingsNow.device);
          if (pad) {
            const b = freeLookBusy;
            const steer = settingsNow.padTuning.phoneTilt ? "tilt" : settingsNow.padTuning.steerStick;
            if (b.sources !== settingsNow.padTuning.pedalSources || b.wheel !== settingsNow.wheel || b.padId !== pad.id || b.steer !== steer) {
              b.sources = settingsNow.padTuning.pedalSources;
              b.wheel = settingsNow.wheel;
              b.padId = pad.id;
              b.steer = steer;
              // The right stick steering (#342) is busy too (when phone tilt is not steering)
              b.busy = steer === "right" || rightStickBusy(settingsNow.padTuning.pedalSources, settingsNow.wheel, pad.id);
            }
            if (!b.busy) {
              freeLookTuning.range = settingsNow.padTuning.freeLookRange;
              freeLookTuning.invertY = settingsNow.padTuning.freeLookInvertY;
              freeLook = stickToLook(pad.axes[RIGHT_STICK_X_AXIS] ?? 0, pad.axes[RIGHT_STICK_Y_AXIS] ?? 0, freeLookTuning, freeLookTarget);
            }
          }
        }
        let helmetCam: CameraRigHelmetCam | null = null;
        if (settingsNow.hud.helmetCam) {
          helmetCamFrame.strength = settingsNow.hud.helmetCamStrength;
          helmetCamFrame.openCockpit = !carHasClosedCockpit(camCarId);
          helmetCam = helmetCamFrame;
        }
        rainCockpitEye = camAnchors?.cockpit.pos ?? null;
        // The pre-race show films the cars where they stand: the player's drawn car and the others by race code
        const placeShowCamera = (): boolean => {
          if (!preRaceShow.playing) return false;
          const playerCode = settingsNow.profile.code;
          return preRaceShow.placeCamera(camera, {
            player: { position: carRig.root.position, quaternion: carRig.root.quaternion },
            frontWheel: showFrontWheel(carRig),
            carOf: (code) => (code === playerCode ? carRig.root.position : (drawnPeers.find((p) => !p.ghost && p.driverCode === code)?.position ?? null)),
            fogDensity: scene.fog instanceof THREE.FogExp2 ? scene.fog.density : 0.00035,
            still: reducedMotion?.matches ?? false,
          });
        };
        podiumView.fogDensity = scene.fog instanceof THREE.FogExp2 ? scene.fog.density : 0.00035;
        podiumView.still = reducedMotion?.matches ?? false;
        // The showroom, on the title screen only (anywhere else it lets the camera go)
        const placeShowroom = (): boolean =>
          showroom.placeCamera(
            camera,
            appPhase === "title" && !renderer.xr.isPresenting
              ? {
                  position: carRig.root.position,
                  quaternion: carRig.root.quaternion,
                  wheelbaseM: physics.wheelbaseM,
                  frontWheel: showFrontWheel(carRig),
                }
              : null,
            {
              width: screensNow ? screensNow.rects[1].w : container.clientWidth,
              height: container.clientHeight,
              dt: drawDtS,
              still: reducedMotion?.matches ?? false,
            }
          );
        const startFilmed = !preRaceShow.playing && placeStartOrbit(camera, startShot, carRig.root, reducedMotion?.matches ?? false);
        // Handed back: the drive's camera starts over where the player sits, as after the show
        if (startShotWas && !startFilmed) cameraRig.reset();
        startShotWas = startFilmed;
        // Behind the results: a slow orbit of the player's car, on the orbit's own clock (it stands still under a pause)
        resultsOrbitS = resultsOrbit ? resultsOrbitS + drawDtS : 0;
        let resultsFilmed = false;
        const showCamera =
          placeShowCamera() ||
          startFilmed ||
          podium.placeCamera(camera, podiumView) ||
          (resultsFilmed = placeResultsOrbit(camera, resultsOrbit, resultsOrbitS, carRig.root, reducedMotion?.matches ?? false)) ||
          placeShowroom();
        // Handed back (the results closed, a restart, a replay): the player's camera starts over where they sit
        if (resultsOrbitWas && !resultsFilmed) cameraRig.reset();
        resultsOrbitWas = resultsFilmed;
        // The camera effects at speed: the views on the car (and the chase cameras if asked), never in a headset, on three
        // screens or in the shows; all zero leaves every view and the post chain as they were
        const feelSettings = settingsNow.cameraFeel;
        cameraFeelFrame(
          feelSettings,
          { mode, speedKmh: camCar.telemetry.speedKmh, inVr, triple: screensNow !== null, menu: inMenu || showCamera },
          camFeel
        );
        postFx.setSpeedFx?.(camFeel.vignette, camFeel.radialBlur, feelSettings.vignette > 0 || feelSettings.radialBlur > 0);
        if (!showCamera) cameraRig.update({
          dt: drawDtS,
          nowMs,
          mode,
          car: camCar,
          carPos: camCarPos,
          carVelocity: camCarVel,
          anchor: onboardViews.resolve(camAnchors, mode, camCarId, camNudges, inVr),
          chassis: camChassis,
          onboardFovShift,
          headMovement: settingsNow.hud.headMovement,
          driving,
          inVr,
          freeInput: mode === "free" ? freeCamInput : undefined,
          freeMinY,
          freeLook,
          helmetCam,
          feel: camFeel,
          menu: inMenu
            ? {
                close: appPhase === "wizard" && wizardStep === "car",
                // On three screens the menu is on the centre one: the car is framed beside it there
                width: screensNow ? screensNow.rects[1].w : container.clientWidth,
                height: container.clientHeight,
                aerial: menuAerial,
                still: reducedMotion?.matches ?? false,
                fogDensity: scene.fog instanceof THREE.FogExp2 ? scene.fog.density : undefined,
              }
            : null,
        });
        // Road detail blur (surface-detail.ts surfaceMotion): the camera's travel along the ground since the last drawn
        // frame; a cut (a camera change, a replay scrub) or the setting off draws the detail as always
        if (settingsNow.graphics.roadDetailBlur && !inMenu) {
          const last = (roadBlurLastCam ??= camera.position.clone());
          const mx = camera.position.x - last.x;
          const mz = camera.position.z - last.z;
          if (mx * mx + mz * mz < ROAD_BLUR_CUT_M * ROAD_BLUR_CUT_M) surfaceMotion.value.set(mx * ROAD_BLUR_SHUTTER, mz * ROAD_BLUR_SHUTTER);
          else surfaceMotion.value.set(0, 0);
          last.copy(camera.position);
        } else if (roadBlurLastCam) {
          roadBlurLastCam = null;
          surfaceMotion.value.set(0, 0);
        }
        // Ultra's camera effects (WebGPU): no motion blur onboard; the replay's focus on the car it follows
        if (postFx.setCameraFx) {
          camera.getWorldPosition(camFxPos);
          camera.getWorldDirection(camFxDir);
          postFx.setCameraFx({
            onboard: view.driverEye || ONBOARD_MODES.has(mode),
            replay: replaying,
            focusM: camFxTo.subVectors(camCarPos, camFxPos).dot(camFxDir),
            reducedMotion: reducedMotion?.matches ?? false,
            tv: TV_MODES.has(mode),
            eye: camFxPos,
            target: camFxTarget.copy(camCarPos).setY(camCarPos.y + 0.6),
          });
        }
        // The driving aids' overlay (the racing line) is not drawn from the air: the tour is a broadcast shot
        if (cameraRig.aerialUp !== aerialOverlayOff) {
          aerialOverlayOff = cameraRig.aerialUp;
          if (aerialOverlayOff) camera.layers.disable(OVERLAY_LAYER);
          else camera.layers.enable(OVERLAY_LAYER);
        }

        builtCircuit.updateEnvironment(nowMs * 0.001);
        // (a race in the worker lays its rubber there)
        const roadRubber = aiFieldOf(raceNow())?.worker?.rubber ?? getTrackEnv().trackEvolution.meanRacingLineRubber();
        builtCircuit.setGrooveRubber(roadRubber);
        trackState.setRubber(roadRubber);
      }
      const replayAud = replayAudioState({
        replaying,
        playing: rp.playing,
        frozen,
        speed: rp.speed,
        focusedCarId: rp.focusedCarId,
        hasFocusedFrame: replayFocusCarFrame !== null,
      });
      // When replaying an AI focus car, exclude it from opponentAudio (CarAudio plays its engine) and include the player car spatially
      let audioPeers: readonly InterpolatedPeerState[] = drawnPeers;
      if (replayAud.active && rp.focusedCarId !== "player") {
        replayAudioPeersScratch.length = 0;
        for (let i = 0; i < drawnPeers.length; i++) {
          if (drawnPeers[i].peerId !== rp.focusedCarId) replayAudioPeersScratch.push(drawnPeers[i]);
        }
        const playerWheelRpm = wheelRpmAtSpeed(replayPlayerTelemetry.speedKmh);
        replayAudioPeersScratch.push({
          peerId: "player",
          driverCode: settingsNow.profile.code,
          teamColorHex: settingsNow.profile.color,
          vehicle: vehicleNow,
          position: physics.worldPosition,
          quaternion: physics.worldQuaternion,
          linearVelocity: replayPlayerVel,
          steerAngle: steerAngleOf(replayPlayerTelemetry.steering),
          wheelRPMs: [playerWheelRpm, playerWheelRpm, playerWheelRpm, playerWheelRpm],
          throttle: replayPlayerTelemetry.throttle,
          brake: replayPlayerTelemetry.brake,
          trackS: replayPlayerS,
          speedKmh: replayPlayerTelemetry.speedKmh,
          gear: replayPlayerTelemetry.gear,
          rpm: replayPlayerTelemetry.rpm,
          isAiPeer: true,
        });
        audioPeers = replayAudioPeersScratch;
      }
      if (replaying && audio) {
        const focusSound =
          rp.focusedCarId === "player"
            ? soundFor(carIdNow)
            : (() => {
                const focusPeer = drawnPeers.find((p) => p.peerId === rp.focusedCarId);
                if (focusPeer) return opponentSound(focusPeer);
                const focusInfo = replayNames.get(rp.focusedCarId);
                return focusInfo?.vehicle ? carForVehicle(focusInfo.vehicle).sound : soundFor(carIdNow);
              })();
        if (replayAudioSoundId !== focusSound.id) {
          audio.setCar(focusSound);
          replayAudioSoundId = focusSound.id;
        }
      }
      opponentAudio.update({
        context: audio?.context ?? null,
        output: audio?.output ?? null,
        active: driving || replayAud.active || watching,
        camera,
        cameraMode: mode,
        peers: audioPeers,
        soundFor: opponentSound,
        dt: dtSeconds,
        lowQuality: settingsNow.graphics.quality === "low",
      });
      audio?.setCameraMode(mode);
      audio?.setPaused(!(driving || replayAud.focusEngine));
      // Behind the race results the whole drive (the engine, the other cars, the spotter) fades to silence on the
      // player's volume, after the mix a replay clip records; back up when they drive on, restart or open the replay
      resultsMix = stepResultsMix(resultsMix, resultsBackdrop, dtSeconds);
      if (resultsMix < 1 || resultsMixWas < 1) audio?.setVolume(settingsNow.audio.volume * resultsMixGain(resultsMix));
      resultsMixWas = resultsMix;
      if (replayAud.focusEngine) {
        audio?.update(rp.focusedCarId === "player" ? replayPlayerTelemetry : replayFocusTelemetry, dtSeconds);
      }
      // The music follows where the player is: the menus, the grid, the race, the flag, a replay, the pause menu
      if (music.unlocked) {
        music.setCue(
          musicDirector.cue({
            phase: appPhase,
            racePhase: physics.telemetry.race?.phase,
            replaying,
            frozen: pauseHold || Boolean(device.wheelLost),
            show: showHold,
            showFromS: (preRaceShow.getSnapshot().timeline?.musicFromS ?? 0) + preRaceShow.timeS(),
            speedMs: physics.vxMs,
            engineLoad:
              physics.telemetry.throttle * Math.min(1, physics.telemetry.rpm / vehicleModelSpec(vehicleNow).telemetryMaxRpm),
          }),
        );
      }
      // Paused, in a replay, the menus, the pre-race show or the podium shot (its cars are posed, not racing): the call
      // in progress is cut and the spotter starts from clear, so the time away never counts as time alongside (a
      // "still there" the moment the drive resumed)
      const spotterLive = driving && !podium.playing && settingsNow.audio.spotter;
      if (!spotterLive) spotter.reset();
      if (driving) {
        // The spotter speaks through the car audio's output: the master volume, mute and pause apply to it
        const spotterConfig = {
          enabled: true,
          volume: settingsNow.audio.spotterVolume,
          voice: settingsNow.audio.spotterVoice,
          radioFilter: settingsNow.audio.spotterRadio,
        };
        const spotterOut = { context: audio?.context ?? null, output: audio?.output ?? null };
        if (spotterLive) {
          spotter.update(
            nowMs,
            physics.worldPosition,
            physics.worldQuaternion,
            physics.vxMs,
            // Beside the car's own (not led) position: the cars as simulated, not led to the display time
            shownPeers,
            spotterConfig,
            spotterOut,
          );
        }
        audio?.update(physics.telemetry, dtSeconds);
        // Cues: DRS enabled (two-tone), flap open (chime; LC26: X-mode), shift point (150 rpm short of the limiter)
        const tc = physics.telemetry;
        const cues = settingsNow.hud;
        const drsAvail = Boolean(
          tc.f12026 ? tc.f12026.drsAvailable : track.getSampleAtDistance(physics.sMeters).drsZone
        );
        const drsOpen = tc.f12026 ? tc.f12026.CHANGED_DRS_OPEN : tc.activeAeroMode === "X_MODE";
        if (cues.drsBeep && !tc.aiAutopilot) {
          if (drsAvail && !cueDrsAvail) audio?.cue("drs_available");
          if (drsOpen && !cueDrsOpen) audio?.cue("drs_open");
        }
        if (cues.drsCloseBeep && !tc.aiAutopilot && !drsOpen && cueDrsOpen) {
          audio?.cue("drs_close");
        }
        cueDrsAvail = drsAvail;
        cueDrsOpen = drsOpen;
        // A mod car's physics file may move the limiter
        const limiter = carById(carIdNow).simProfile?.config.gearbox.gears.redline_rpm ?? vehicleModelSpec(vehicleNow).limiterRpm;
        if (tc.gear !== cueGear || tc.rpm < limiter - 600) {
          cueGear = tc.gear;
          cueShiftArmed = true;
        }
        if (cues.shiftBeep && cueShiftArmed && tc.gear > 0 && tc.rpm >= limiter - SHIFT_BEEP_BELOW_LIMITER_RPM) {
          audio?.cue("shift");
          cueShiftArmed = false;
        }
        // Rolling-start 3-2-1-GREEN audio cues (reset cleanly across restarts / new runs)
        const raceStatus = tc.race;
        const rolling = raceStatus?.phase === "racing" ? raceStatus.rollingFormation : undefined;
        if (cueRollingRunId !== runId || !raceStatus) {
          cueRollingRunId = runId;
          cueRollingActive = Boolean(rolling);
          cueRollingCountdown = rolling?.countdown;
        } else {
          if (rolling?.countdown !== undefined && rolling.countdown !== cueRollingCountdown) {
            audio?.cue("rolling_countdown");
          } else if (cueRollingActive && !rolling && raceStatus.phase === "racing") {
            audio?.cue("rolling_green");
          }
          cueRollingActive = Boolean(rolling);
          cueRollingCountdown = rolling?.countdown;
        }
        // A blue flag: a chime, and the spotter's call after it (flag-cues.ts)
        const blueCue = flagCues.update(nowMs / 1000, raceStatus?.phase === "racing" ? raceStatus.blueFlag : null, raceStatus?.blueFlagWarn);
        if (blueCue.chime) audio?.cue("blue_flag");
        if (blueCue.voice && spotterLive) spotter.say("blue_flag", spotterConfig, spotterOut, 0.4);
      }

      // Nothing to draw behind the opaque loading screen (the shaders are compiled separately), or with no GPU context
      if (appPhase === "loading" || gpuLost) return;

      // Weather: sun, sky, fill and fog, the wet look of the road, spray, and rain around the camera
      const wx = trackEnv.weather;
      // The weather started over (a new session, a race's own conditions): the glass and the wipers start over with it,
      // so no practice rain is left on the windscreen of a dry grid
      if (trackEnv.weatherRestarts !== glassRestarts) {
        glassRestarts = trackEnv.weatherRestarts;
        dryWindscreen(rainFx.windscreenState);
        windscreenWater.clearWater();
        // and the car takes the tyre the restarted road calls for (an online race's grid has its own, race-entry.ts)
        if (raceNow().kind !== "mp") this.fitRecommendedTyre(false);
      }
      // The sky updates at 10 Hz; the ripples' clock and the rain around the camera with each drawn frame, below
      if (nowMs - lastSkyMs > 100) {
        lastSkyMs = nowMs;
        const sun = wx.sun;
        skyConditions.elevationDeg = sun.elevationDeg;
        skyConditions.azimuthDeg = sun.azimuthDeg;
        skyConditions.cloud = wx.cloudCover;
        skyConditions.rain = wx.rainIntensity;
        skyConditions.windVxMs = wx.windVxMs;
        skyConditions.windVzMs = wx.windVzMs;
        if (!cloudConditions || !sameConditions(cloudConditions, wx.conditions)) {
          if (
            cloudConditions &&
            (cloudConditions.timeOfDay !== wx.conditions.timeOfDay || cloudConditions.weather !== wx.conditions.weather)
          ) {
            headlightMode = "auto";
            lastWeatherHudMs = -Infinity;
          }
          cloudConditions = { ...wx.conditions };
          const lightsBefore = lightingKey();
          putNightLightsOn();
          if (lightingKey() !== lightsBefore) compileForRelight();
          // Not this frame either: drawn with the new lights, it linked every lit program at once in one task (~60 on
          // Firefox at RISE, a 2 s freeze) before the cover could paint
          if (relighting !== null) draw = false;
          env.setCloudSeed(fixedCloudSeed ?? Math.floor(Math.random() * 2 ** 31));
        }
        env.setConditions(skyConditions);
        skyConditionsSet = true;
        // (the fill and the environment's light set afresh: a lit flash adds its share on top again)
        stormLightning?.lightsReset();
        const nightShare = nightShareOf(skyConditions.elevationDeg);
        venueNight?.setNight(nightShare);
        postFx.setNightShare(nightShare);
        // The weather's, the time's and the circuit's colour grade (a clear day at most circuits: today's look)
        if (gradeLut.update({ night: nightShare, elevationDeg: skyConditions.elevationDeg, cloud: wx.cloudCover, rain: wx.rainIntensity, trackId })) {
          postFx.setGradeLut(gradeLut.texture, gradeLut.mix);
        }
        // Ultra's mist (WebGPU): a morning's when the air is near saturation round sunrise, the rain's haze; clear air none
        if (postFx.setAtmosphere) {
          const el = skyConditions.elevationDeg;
          const morning = THREE.MathUtils.smoothstep(el, -4, 1) * (1 - THREE.MathUtils.smoothstep(el, 8, 16));
          const damp = THREE.MathUtils.smoothstep(wx.humidityPct, 70, 95);
          const calm = 1 - THREE.MathUtils.smoothstep(wx.windSpeedKmh, 10, 30);
          const density = ULTRA_MIST.morning * morning * damp * calm + ULTRA_MIST.rain * wx.rainIntensity;
          airSunDir.copy(env.sunLight.position).normalize();
          airSunColor.copy(env.sunLight.color).multiplyScalar(env.sunLight.intensity * THREE.MathUtils.smoothstep(el, -2, 3));
          if (scene.fog) airSkyColor.copy(scene.fog.color);
          const dusk = THREE.MathUtils.smoothstep(el, -8, -2) * (1 - THREE.MathUtils.smoothstep(el, 4, 10));
          const scatter =
            AIR_SCATTER.clear +
            AIR_SCATTER.cloud * wx.cloudCover +
            AIR_SCATTER.damp * THREE.MathUtils.smoothstep(wx.humidityPct, 60, 98) +
            AIR_SCATTER.dusk * dusk +
            AIR_SCATTER.rain * wx.rainIntensity +
            ULTRA_MIST.morning * morning * damp * calm;
          postFx.setAtmosphere({
            scatter,
            sunDir: airSunDir,
            sunColor: airSunColor,
            skyColor: airSkyColor,
            density,
            // the rain's haze stands taller than a morning's ground mist
            heightM: THREE.MathUtils.lerp(ULTRA_MIST.mistHeightM, ULTRA_MIST.rainHeightM, Math.min(1, wx.rainIntensity * 2)),
            groundY: carRig.root.position.y,
          });
        }
        setAsphaltWetness(wetnessFromWater(wx.waterMm), wetnessFromWater(wx.lineWaterMm), wx.rainIntensity);
        setTracksideWetness(wetnessFromWater(wx.waterMm));
        setCarSurfaceRain(wx.rainIntensity);
        setAsphaltStandingWater(wx.waterMm, wx.lineWaterMm);
        puddleLevelNow = standingWaterLevel(wx.waterMm);
        puddleLineLevelNow = standingWaterLevel(wx.lineWaterMm);
        // `?profile`: the water the road draws now, next to the sim's (time-lapse checks of puddles and the drying line)
        if (profiling) {
          (window as unknown as { __lcWater?: object }).__lcWater = {
            waterMm: wx.waterMm,
            lineWaterMm: wx.lineWaterMm,
            rain: wx.rainIntensity,
            level: puddleLevelNow,
            lineLevel: puddleLineLevelNow,
            drying: trackState.enabled ? stateMapUniforms.uStateDrying.value : null,
          };
        }
        // The water under the player's own wheels, not the lap's mean line water
        // (in a race the worker runs, its road under the car)
        const workerRace = aiFieldOf(raceNow())?.worker;
        visualFx.setWetness((workerRace ? workerRace.playerWetness : trackEnv.weatherSampleFor(physics)?.wetness) ?? wetnessFromWater(wx.lineWaterMm));
        visualFx.spray.setConditions(wx.waterMm, wx.windVxMs, wx.windVzMs);
      }
      if (nowMs - lastWeatherHudMs > 500) {
        lastWeatherHudMs = nowMs;
        const hudLights = resolveHeadlightStates(headlightMode, skyConditions.elevationDeg, wx.rainIntensity);
        const next: WeatherHudState = {
          airC: Math.round(wx.ambientC),
          trackC: Math.round(wx.trackTempC),
          waterMm: quantizeHudWaterMm(wx.lineWaterMm),
          rain: Math.round(wx.rainIntensity * 20) / 20,
          clockH: Math.round(wx.clockH * 60) / 60,
          timeMoving: wx.conditions.timeScale > 0, humidityPct: Math.round(wx.humidityPct), windSpeedMs: Math.round((wx.windSpeedKmh / 3.6) * 10) / 10, windDirection: ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round((((wx.windDirectionDeg % 360) + 360) % 360) / 45) % 8],
          headlightsOn: hudLights.player,
          headlightMode,
          headlightsAutoOn: hudLights.opponents,
          headlightFlash: playerFlashing,
        };
        const key = JSON.stringify(next);
        if (key !== weatherHudKey) {
          weatherHudKey = key;
          setWeatherHud(next);
        }
      }
      // The drawing itself (a frame the cap skips draws nothing)
      if (draw) {
        clipDrawnMs = nowMs;
        advanceAsphaltRain(drawDtS);
        puddleWakes.advance(drawDtS);
        camera.getWorldPosition(rainCamPos);
        if (drawDtS > 0) rainCamVel.subVectors(rainCamPos, rainCamPrev).divideScalar(drawDtS).clampLength(0, 110);
        rainCamPrev.copy(rainCamPos);
        // Spray thrown up by the cars ahead (the wake model's, from their speed, gap and the water)
        const workerRace = aiFieldOf(raceNow())?.worker;
        const sprayWake = workerRace ? workerRace.playerSpray : (trackEnv.weatherSampleFor(physics)?.sprayIntensity ?? 0);
        const skyLight = THREE.MathUtils.clamp((skyConditions.elevationDeg + 3) / 17, 0, 1) * (1 - 0.4 * wx.cloudCover);
        // Ultra's rain splashing on the ground, lit by the sky
        postFx.setRain?.(wx.rainIntensity, skyLight * scene.environmentIntensity);
        // (a switch up to High or Ultra mid-session builds it then)
        if (!probeGrid && trackRoot && probeCarSweep++ % 60 === 0) buildProbeGrid(trackRoot);
        // The cars' new materials, before they draw (settleCars)
        if (carTreesChanged || perCarCopiesMade() !== settledCopies) settleCars("car added");
        if (probeGrid) {
          probeGrid.setEnabled(probesOn());
          probeGrid.update(drawDtS, env.sunLight);
          // The sun moved after a bake that kept nothing to follow it with: bake again, keeping it this time
          if (followProbeSun && probeGrid.takeFollowRequest()) {
            const follow = followProbeSun;
            followProbeSun = null;
            follow();
          }
          // A material swapped in place (settleCars takes new cars and copies)
          if (++probeCarSweep % 30 === 0) patchCarsForProbes("sweep");
        }
        const headlights = resolveHeadlightStates(headlightMode, skyConditions.elevationDeg, wx.rainIntensity);
        // Onboard views (cockpit, dash, nose, shoulder, T-cam) sit on/behind the nose; hide the player's own front flares
        const playerBrakingNow = (replaying ? replayPlayerTelemetry.brake : physics.telemetry.brake) > 0.05;
        // Under a street lamp the cars are lit as the road is
        if (venueNight?.mode === "lamps") {
          const p = carRig.root.position;
          lightCarByLamps(carRig.root, venueNight.lightAt(p.x, p.z, lampLight), nowMs);
          visualFx.forEachOpponentRoot(lightOpponentByLamps);
        } else if (floodLights) {
          // a floodlit circuit's cars take no pool light (the key lights them), only the lamps: this keeps the meshes
          // a car loads later (a level of detail, a livery) patched for them
          lightCarByLamps(carRig.root, noLampLight, nowMs);
          visualFx.forEachOpponentRoot(darkOpponentForLamps);
        }
        // In the garage (the title screen, its showroom, the first-run setup) the car stands with its lamps lit, no beam
        const garageLensesLit = (appPhase === "title" || appPhase === "wizard") && !renderer.xr.isPresenting;
        // The cockpit's screens, dials and switch lamps dim at night (cabin-backlight.ts)
        setCabinBacklight(skyConditions.elevationDeg);
        const playerExtFx = carRig.getExtFx?.() ?? null;
        if (playerExtFx) {
          if (extFxHeadlightsFor !== playerExtFx) {
            carHeadlights.applyExtFx(playerExtFx.extFx, playerExtFx.bodyOffset);
            extFxHeadlightsFor = playerExtFx;
          }
          playerExtFx.setEnvironment({
            // A car with its own lamp setup (an AC port's lights.ini) lights its lenses through it
            headlightsOn: headlights.player || garageLensesLit,
            lensesLit: garageLensesLit && !headlights.player,
            highBeamOn: playerFlashing && !replaying,
            sunElevationDeg: skyConditions.elevationDeg,
            rainIntensity: wx.rainIntensity,
            wiperPhase: rainFx.windscreenState.wiperPhase,
            wiperActive: rainFx.windscreenState.wiperMode !== "off",
          });
          // Doors and bonnet (extra-switches.ts) shut once the car moves off, and when the showroom is left
          if (!replaying) shutPanelsWhenMoving(playerExtFx, physics.telemetry.speedKmh);
          if (showroomPanels && appPhaseNow !== "title") {
            setPanels(playerExtFx, false);
            showroomPanels = false;
          }
        }
        {
          const available = (playerExtFx?.panelSlots.length ?? 0) > 0;
          const open = playerExtFx !== null && panelsOpen(playerExtFx);
          const was = this.snapshot.carPanels;
          if (was.available !== available || was.open !== open) this.publish({ carPanels: { available, open } });
        }
        carHeadlights.setFlash(playerFlashing && !replaying);
        carHeadlights.setLensesLit(garageLensesLit);
        carHeadlights.setEnabled(headlights.player, playerBrakingNow, camera, view.anchor !== null && (!replaying || rp.focusedCarId === "player"));
        // Ultra's shaped headlight draws its shadow only while it shines, and not once the rung took it
        if (carHeadlights.shaped) {
          const shadowed = planNow?.beams === true;
          for (const spot of carHeadlights.spotLights) {
            spot.shadow.autoUpdate = shadowed && spot.intensity > 0;
            spot.shadow.intensity = shadowed ? 1 : 0;
          }
        }
        // Its rear lamps light its spray red: dim tail lamps by day, brighter with the lights on and braking
        visualFx.setPlayerLamps((headlights.player ? 1 : 0.3) + (playerBrakingNow ? 0.7 : 0));
        visualFx.setHeadlights(headlights.opponents, camera, skyConditions.elevationDeg, wx.rainIntensity);
        // Lamps in the wet road (wet-road-lamps.ts): the cars' rear lamps and headlights, the circuit's lamps at night
        const wetRoadNow = wetnessFromWater(wx.waterMm) > 0.05;
        // Ultra's wet reflections: traced once the road is wet, or from the start where the circuit has water
        postFx.setReflective?.(wetRoadNow || circuitWaterCount() > 0);
        // Every car's beams: the opponent beams, the rain they light (rain-fx.ts) and their lamps in the wet road
        const beamCount = visualFx.collectBeams(beamScratch);
        const opponentBeamCount = beamCount;
        // Ultra's real lights take over from the map's pools and the merged beams
        const realLamps = nightLights !== null && planNow?.lamps === true;
        venueNight?.setLampPools(!realLamps);
        nightLights?.update(nightShareOf(skyConditions.elevationDeg), beamScratch, beamCount, rainCamPos, realLamps);
        // Ultra's beams in the air: the player's headlights, every other car's, the circuit's lamps
        if (postFx.setVolumeLights && planNow?.volumetric === true) {
          // each lamp's own beam from its lens (the merged beams start half a metre above the lamps, between them:
          // right for the light on the road, wrong for a shaft in the air seen from the front)
          let lampBeams = 0;
          for (const side of [1, -1] as const) {
            const slot = (volumeLampBeams[lampBeams] ??= { pos: new THREE.Vector3(), dir: new THREE.Vector3(), intensity: 0, range: 1 });
            if (carHeadlights.lampBeam(slot, side)) lampBeams++;
          }
          lampBeams = visualFx.collectLampBeams(volumeLampBeams, lampBeams);
          volumeBeams.length = 0;
          for (let i = 0; i < lampBeams; i++) volumeBeams.push(volumeLampBeams[i]);
          postFx.setVolumeLights({
            lamps: venueNight?.lampLights ?? null,
            night: nightShareOf(skyConditions.elevationDeg),
            beams: volumeBeams,
            beamCount: volumeBeams.length,
          });
        }
        // Ultra's lightning: the weather's seed and clock say when (the same for every peer on the same clock)
        stormLightning?.update(planNow?.lightning === true, wx.conditions.seed, wx.weatherS / Math.max(1, wx.conditions.timeScale), wx.rainIntensity, camera, {
          fillLight: env.fillLight,
          scene,
          setLightning: (f) => env.setLightning(f),
          cloudBaseM: env.cloudBaseM,
          setSkyFlash: postFx.setLightningFlash ? (level, toward) => postFx.setLightningFlash!(level, toward) : undefined,
        });
        floodLights?.update(nightShareOf(skyConditions.elevationDeg), rainCamPos, drawDtS, view.anchor !== null ? FLOOD.onboardLamps : undefined);
        if (opponentBeams) opponentBeams.update(beamScratch, realLamps ? 0 : beamCount, rainCamPos);
        let wetLampCount = 0;
        if (wetRoadNow) {
          wetLampCount = carHeadlights.wetRoadLamps(wetLampScratch, 0);
          wetLampCount = visualFx.collectWetRoadLamps(wetLampScratch, wetLampCount, beamScratch, beamCount);
          const lampNight = venueNight ? nightShareOf(skyConditions.elevationDeg) : 0;
          if (venueNight && lampNight > 0.02) {
            for (const v of venueNight.wetLamps) {
              const dx = v.x - rainCamPos.x;
              const dz = v.z - rainCamPos.z;
              if (dx * dx + dz * dz > 150 * 150) continue;
              const lamp = (wetLampScratch[wetLampCount++] ??= makeWetLamp());
              lamp.pos.set(v.x, v.y, v.z);
              lamp.color.copy(v.color).multiplyScalar(lampNight);
              lamp.radiusM = v.radiusM;
              lamp.dir = null;
              lamp.coneCos = -2;
            }
          }
        }
        pickWetRoadLamps(wetLampScratch, wetLampCount, rainCamPos, WET_LAMPS_BY_QUALITY[settings.graphics.quality], wetRoadNow);
        // The beams' pools on the wet road: the player's beam and every other car's, the nearest few
        const wetBeamMax = wetBeamDebug.on ? WET_BEAMS_BY_QUALITY[settings.graphics.quality] : 0;
        wetBeams.length = 0;
        if (wetRoadNow && wetBeamMax > 0) {
          if (carHeadlights.beam(wetPlayerBeam)) wetBeams.push(wetPlayerBeam);
          for (let i = 0; i < beamCount; i++) wetBeams.push(beamScratch[i]);
        }
        // By day the sky's own sheen on the water drowns a beam's: a trace of it, full at night
        const wetBeamDay = WET_BEAM_DAY_SHARE + (1 - WET_BEAM_DAY_SHARE) * nightShareOf(skyConditions.elevationDeg);
        pickWetRoadBeams(wetBeams, wetBeams.length, rainCamPos, wetBeamMax, wetRoadNow, wetBeamDebug.gain * wetBeamDay);
        visualFx.setLightLevel(skyLight);
        const hasEye = rainCockpitEye !== null;
        if (
          rainCockpitCarId !== cachedCockpitCarId ||
          hasEye !== cachedCockpitHasEye ||
          (hasEye &&
            (rainCockpitEye!.x !== cachedCockpitEyeX ||
              rainCockpitEye!.y !== cachedCockpitEyeY ||
              rainCockpitEye!.z !== cachedCockpitEyeZ))
        ) {
          cachedCockpitCarId = rainCockpitCarId;
          cachedCockpitHasEye = hasEye;
          if (hasEye) {
            cachedCockpitEyeX = rainCockpitEye!.x;
            cachedCockpitEyeY = rainCockpitEye!.y;
            cachedCockpitEyeZ = rainCockpitEye!.z;
          }
          cachedCockpitVol = cockpitRainVolumeFor(rainCockpitCarId, rainCockpitEye);
        }
        if (cachedCockpitVol) {
          rainCockpitChassis.updateWorldMatrix(true, false);
          rainFx.setCockpitOcclusion(cachedCockpitVol, rainCockpitChassis.matrixWorld);
        } else {
          rainFx.setCockpitOcclusion(null, null);
        }
        // What lights the rain: the player's headlights, the three nearest other cars' beams, a street lamp over the
        // camera, the sun through the cloud
        let rainBeamCount = carHeadlights.beam(rainBeams[0]) ? 1 : 0;
        if (opponentBeamCount > 0) {
          rainBeamOrder.length = 0;
          for (let i = 0; i < opponentBeamCount; i++) rainBeamOrder.push(i);
          rainBeamOrder.sort((a, b) => beamScratch[a].pos.distanceToSquared(rainCamPos) - beamScratch[b].pos.distanceToSquared(rainCamPos));
          for (let k = 0; k < rainBeamOrder.length && rainBeamCount < RAIN_BEAMS; k++) {
            const from = beamScratch[rainBeamOrder[k]];
            const to = rainBeams[rainBeamCount++];
            to.pos.copy(from.pos);
            to.dir.copy(from.dir);
            to.intensity = from.intensity;
            to.range = from.range;
          }
        }
        const rainLight: RainLight = {
          beams: rainBeams,
          beamCount: rainBeamCount,
          lamp: venueNight?.mode === "lamps" ? venueNight.lightAt(rainCamPos.x, rainCamPos.z, rainLamp, true) : null,
          lamps: rainStreakLamps,
          lampCount: pickRainStreakLamps(),
          sunDir: env.sunDirection,
          sunShare: THREE.MathUtils.clamp(skyConditions.elevationDeg / 10, 0, 1) * (1 - wx.cloudCover) * (1 - 0.7 * wx.rainIntensity),
        };
        rainFx.setLight(rainLight);
        // (Ultra's beams in the air take over from the cones while they draw)
        headlightCones.update(rainBeams, postFx.volumetricActive ? 0 : rainBeamCount, wx.rainIntensity, skyLight);
        updateRetroBeams(rainBeams, rainBeamCount, webgpuKit !== null && planNow?.retro === true);
        grassEdge?.update(camera.position);
        if (crowds) {
          crowdCars.length = 0;
          crowdCars.push(carRig.root.position);
          visualFx.forEachOpponentRoot((r) => void crowdCars.push(r.position));
          crowds.update(nowMs, camera, crowdCars, nightShareOf(skyConditions.elevationDeg));
        }
        // The cars' spray takes the same lights (render/tyre-spray.ts)
        visualFx.spray.setLight(rainLight, skyLight);
        rainFx.setViewportHeight(renderer.domElement.height);
        rainFx.setTemporalAA(rainTaaWanted && screensNow === null && !renderer.xr.isPresenting);
        rainFx.update(
          drawDtS,
          wx.rainIntensity,
          camera,
          rainCamVel,
          skyLight,
          wx.windVxMs,
          wx.windVzMs,
          THREE.MathUtils.clamp(sprayWake, 0, 1)
        );
        // Water on the glass in front of the driver: the windscreen from the cockpit and over the wheel, the visor
        // from the driver's eye in an open car (never in VR, whose frame skips the post chain)
        const onboardGlass = !inVr && (view.driverEye || view.anchor === "overWheel");
        const waterMode: WaterMode = !onboardGlass
          ? "off"
          : carHasClosedCockpit(rainCockpitCarId)
            ? "windscreen"
            : view.driverEye
              ? "visor"
              : "off";
        // The three screens' cameras from where the game camera ended up this frame
        const rigNow = screenRigNow();
        if (rigNow) tripleRig.update(camera, rigNow);
        windscreenWater.update({
          dt: drawDtS,
          rain: wx.rainIntensity,
          spray: THREE.MathUtils.clamp(sprayWake, 0, 1),
          mode: waterMode,
          carId: rainCockpitCarId,
          chassis: rainCockpitChassis,
          eye: rainCockpitEye,
          // The water is on the centre screen's picture
          camera: rigNow ? tripleRig.cameras[1] : camera,
          wiperPhase: rainFx.windscreenState.wiperPhase,
          light: skyLight,
          has3dWiper: playerExtFx?.has3dWipers ?? false,
        });
        // A closed cabin is exposed brighter than the world outside it (camera-modes.ts cabinExposureFor)
        env.setViewExposure(cabinExposureFor(mode, carHasClosedCockpit(rainCockpitCarId)));
        env.update(physics.worldPosition, camera);
        postFx.setSunGlare(env.sunGlare);
        offscreenPosesFresh = false;
        circuitScreens?.update(camera, nowMs);
        startupMonitor?.begin();
        // Not in the aerial tour or while paused (once primed): reflections are static when the scene is frozen
        // The garage stands in for the circuit behind the menus (the title screen, its showroom and the first-run setup),
        // in the probe's film and in the frame, and nowhere else. Not in a headset, which keeps the circuit
        const garageUp = (appPhase === "title" || appPhase === "wizard") && !renderer.xr.isPresenting;
        if (garageUp) {
          showroomGarage.place(carRig.root.position, carRig.root.quaternion);
          showroomGarage.begin(carRig.root);
        }
        // WebGPU: not while a queued precompile yields either (three leaves its target and MRT outputs bound then);
        // once the showroom's own precompile is done, the garage draws behind the title/wizard while the circuit loads
        let probeStepped = false;
        if ((warmupSettled || !prepared || (garageUp && menuWarmupSettled)) && !cameraRig.aerialUp && (!frozen || showHold || reflectionProbe.texture === null) && !(prepared && compileHoldsPicture())) {
          setPassScope("probe");
          try {
            // In the garage the car takes the probe's film of the hall at its own strength, not the hall's
            const probeEnv = garageUp ? showroomGarage.carEnvIntensity : scene.environmentIntensity;
            reflectionProbe.update(podium.focus ?? preRaceShow.focus ?? physics.worldPosition, carRig.root, probeEnv, nowMs);
            probeStepped = reflectionProbeActive;
          } finally {
            setPassScope(null);
          }
        }
        showroomGarage.end();
        startupMonitor?.end("probe");
        // The wet road reflects what the probe filmed round the car (none on Low: the sky's environment map)
        setWetRoadProbe(reflectionProbe.texture, reflectionProbe.position, scene.environmentIntensity);
        // Virtual mirror: on its own in the views whose wing mirrors are off screen (or that have none), in the chase
        // views during a race, and in any of them when the player asked for it always (virtual-mirror-auto.ts)
        const vmSetting = settingsNow.hud.virtualMirror;
        // The car's own mirrors are live in the views that can have them in shot. A ported car's outside mirrors render
        // from the T-cam too, and from the chase views on High and Ultra (camera-modes.ts chaseOutsideMirrors; not the
        // menus' or the pre-race show's), while their glass is on screen (any
        // of three screens, or the headset's view: not judged there). A cockpit whose mirrors are out of frame (F1 2007's
        // Ferrari, at 70 degrees) or only at its edge keeps the HUD mirror: it gives way to glass whose centre is in the
        // frame, that held a second so a glance to the frame's edge doesn't flash it
        const outsideMirrorsLive =
          view.outsideMirrorsInShot &&
          (chaseOutsideMirrors(settingsNow.graphics.quality) || !isChaseCameraMode(mode)) &&
          !inMenu &&
          !preRaceShow.playing &&
          !startShot.active;
        const carMirrorsInShot = wingMirrors?.outside
          ? outsideMirrorsLive && (inVr || screensNow !== null || wingMirrors.inView(camera, container.clientHeight))
          : view.mirrorsInShot;
        const carMirrorsFramed = wingMirrors?.outside
          ? outsideMirrorsLive && (inVr || screensNow !== null || wingMirrors.inView(camera, container.clientHeight, true))
          : view.mirrorsInShot;
        if (carMirrorsFramed !== carMirrorsHeld && nowMs - carMirrorsHeldAtMs >= 1000) {
          carMirrorsHeld = carMirrorsFramed;
          carMirrorsHeldAtMs = nowMs;
        }
        const wingMirrorsActive = Boolean(wingMirrors?.found && wingMirrors.coversSides && (!wingMirrors.outside || carMirrorsHeld));
        const vmOn =
          driving &&
          !inVr &&
          !podium.playing &&
          container.clientWidth >= 640 &&
          virtualMirrorWanted({
            view: view.virtualMirror,
            setting: vmSetting,
            carMirrorsCoverSides: wingMirrorsActive,
            racing: raceNow().kind !== "practice",
            peersOnTrack,
          });
        // The mirrors render every second drawn frame (30 times a second at 60 fps), and every drawn frame once the game
        // draws under about 45 fps (the 30 fps cap included), so they never drop below about 25 Hz. Low's every fourth
        // frame showed a 7-10 Hz mirror on a 30-40 fps machine (#186)
        // (every second frame at any rate on automatic quality's mirrors rung: adaptive-quality.ts `mirrors`, applyGraphics)
        const mirrorRefresh = mirrorClock.tick(drawIntervalMs);
        const vmActive = vmOn && !offscreenBare && (warmupSettled || !prepared);
        // Graphics > Mirrors off (#323, Low's default; never in a headset unless the player chose it): no rear-view pass
        // for the car's own mirrors, their glass plain and dark. The HUD mirror's auto mode still takes the car's mirrors
        // as there (wingMirrorsActive above), so turning them off doesn't bring its pass in instead; Always shows it
        const wingActive =
          carMirrorsOn(settingsNow.graphics, inVr) &&
          !offscreenBare &&
          carMirrorsInShot &&
          !(planNow?.halfMirrors && vmOn && wingMirrors?.outside && !view.mirrorsInShot) &&
          !podium.playing &&
          (warmupSettled || !prepared);
        // Switched off by the player, in a view from the seat: the glass is dark, not the polished mirror the outside views
        // show (which, with no live picture, was a flat bright polygon in front of the driver: wing-mirrors.ts)
        const mirrorsOffInShot = view.mirrorsInShot && !carMirrorsOn(settingsNow.graphics, inVr);
        // On WebGL when the reflection probe is off (Low) or skipped, step ProbeReach once per frame so mirrors still cull
        if (!prepared && !probeStepped && mirrorReachSwitch.enabled && (vmActive || wingActive)) {
          reflectionProbe.viewReach.step();
        }
        setPassScope("mirrors");
        try {
          virtualMirror.update(mirrorRefresh, vmActive, carRig.chassisGroup, carRig.root);
        } finally {
          setPassScope(null);
        }
        if (vmOn !== virtualMirrorShown) {
          virtualMirrorShown = vmOn;
          setVirtualMirrorOn(vmOn);
        }
        // Single 256x128 rear-view pass for the car's own mirrors and dash monitor across cabin views (#204), in a headset
        // too, where they are the only rear view
        setPassScope("mirrors");
        try {
          wingMirrors?.update(mirrorRefresh, wingActive, carRig.chassisGroup, mirrorsOffInShot);
          plainMirrors?.setOff(mirrorsOffInShot);
        } finally {
          setPassScope(null);
        }
        // Max visible cars ranks the next frame's cars by their distance to this frame's view (in a headset, the eye point)
        visualFx.noteMainView(camera);
        if (inVr) {
          // The head's pose on top of the driver's eye point; the HUD panel shows what the page's HUD would
          const panel = headsetPanel({ inMenu, paused: this.snapshot.paused, seatPanel: this.snapshot.seatPanel });
          const hudModel =
            panel === "menu"
              ? menuVrHud()
              : panel === "paused"
                ? pausedVrHud()
                : driveVrHud(
                    physics.telemetry,
                    settingsNow.ui.units.speed,
                    vr.showingPauseHint(nowMs) ? tx("game.vr.pauseHint") : null,
                    Boolean(track.pointToPoint)
                  );
          vr.render(scene, camera.position, camera.quaternion, hudModel, nowMs);
        } else if (!warmupSettled && prepared && !(garageUp && menuWarmupSettled)) {
          // WebGPU: nothing is drawn behind the loading screen until the warm-up is done with it (settleWarmup): these
          // frames drew the whole scene before its patches and the warm-up's precompile, building every material on
          // the draw path (~100 node builds, seconds of frozen page on a switch to Ultra), all built again once
          // patched. The warm-up draws its own frames, each after a precompile. (WebGL keeps them: they give the
          // reflection probe its first turns, so the cars' programs compile with its map; without them the warm-up
          // compiled each car material twice, ~76 more programs on a Firefox start)
        } else {
          const t0 = loggedFirstFrame && !firstFrameLog ? 0 : performance.now();
          startupMonitor?.begin();
          // The sun's cached static shadows: this view (not triple screens) and the player's car, which casts only into
          // the cascades its shadow reaches (a trackside camera can see it far off)
          staticShadowFrame.armedFor = screensNow ? null : camera;
          staticShadowFrame.mover = carRig.root;
          trackState.render(renderer, drawDtS);
          offroadMap?.render(renderer, drawDtS);
          const liveMirrors = liveMirrorsFrame === wingMirrors ? liveMirrorsFrame : null;
          liveMirrorsFrame = null;
          const unlive = liveMirrors?.showLiveForWarmUp();
          if (garageUp) showroomGarage.begin(carRig.root);
          try {
            postFx.render(drawDtS);
          } finally {
            showroomGarage.end();
            unlive?.();
          }
          readyOnFrameDone();
          setPassScope("mirrors");
          try {
            // Top centre of the centre screen of three, or of the 32:9 frame the HUD sizes its bezel by
            virtualMirror.draw(screensNow ? screensNow.rects[1] : (uiFrame() ?? undefined));
          } finally {
            setPassScope(null);
          }
          startupMonitor?.end("render");
          if (captureWaiting) {
            const take = captureWaiting;
            captureWaiting = null;
            take(renderer.domElement);
          }
          if (firstFrameLog && warmupSettled && firstFrameLog.length < 900) {
            const doneMs = performance.now();
            firstFrameLog.push([Math.round(nowMs), lastDrawnAtMs ? Math.round(nowMs - lastDrawnAtMs) : 0, +(doneMs - t0).toFixed(1)]);
          }
          lastDrawnAtMs = nowMs;
          if (!loggedFirstFrame) {
            loggedFirstFrame = true;
            if (process.env.NODE_ENV !== "production") {
              // The frame right after the loading screen: it stalls when the warm-up missed something
              if (!prepared) renderer.getContext().finish();
              console.info(`[load] first visible frame: ${(performance.now() - t0).toFixed(0)} ms`);
            }
          }
        }
        const nameplates = host.nameplatesRef?.current;
        if (nameplates) {
          if (!inMenu && !inVr && !podium.playing && !preRaceShow.playing && settingsNow.hud.showPlayerNames && fxPeers.length > 0) {
            const localBestLapMs = physics.telemetry.qualifying ? physics.telemetry.qualifying.bestMs : physics.telemetry.bestLapTimeMs;
            nameplates.update(
              nameplateProjector.project(fxPeers, camera, container.clientWidth, container.clientHeight, {
                race: physics.telemetry.race,
                localBestLapMs,
                badgesByNameKey: nameplateBadges.map,
              },
              screensNow
                ? tripleRig.cameras.map((cam, i) => ({ camera: cam, x: screensNow!.rects[i].x, w: screensNow!.rects[i].w }))
                : undefined)
            );
          } else {
            nameplates.hideAll();
          }
        }
      }

      // Automatic quality: judged on the frames drawn while driving (not paused, in a menu or a replay)
      if (driving && settingsNow.graphics.autoQuality && !inVr) {
        governorFed = true;
        if (draw) {
          if (resolutionGraceFromMs < 0) resolutionGraceFromMs = nowMs;
          const budgetMs = frameBudgetMs(pacer.cap, displayRate.intervalMs);
          // Room for a rung to come back, read once a second (a sort of the recent frames)
          if (nowMs - headroomAtMs >= STEP_DOWN.windowMs) {
            headroomAtMs = nowMs;
            const gpuMs = gpuLayer.recentGpuMs(nowMs);
            headroomNow = hasHeadroom(gpuMs, gpuMs === null ? frameWork.median(nowMs) : null, budgetMs);
          }
          const event = governor.frame(nowMs, drawIntervalMs, budgetMs, cpuPressure(), headroomNow);
          if (event) onQualityEvent(event, nowMs);
          // Ultra's transparency rung built beside the frames (never holding the picture), a few seconds into the drive
          // (the keys settled) with nothing else compiling, in idle time (the start's grace is 20 s)
          if (
            webgpuKit !== null &&
            !gpuLost &&
            seeThroughQueued !== seeThroughEpoch &&
            firstDrivingFrameMs >= 0 &&
            nowMs - firstDrivingFrameMs >= SEE_THROUGH_PREBUILD_AFTER_MS &&
            // (not behind jobs held back by a solo drive: it goes ahead of them, compile-queue's `unpaused`)
            !compileRunning(renderer) &&
            !compileBusy(renderer) &&
            (postFx as WebGPUPostFx).oitPass() !== null
          ) {
            seeThroughQueued = seeThroughEpoch;
            scheduleSessionIdle(() => prebuildSeeThrough(), 0, 1000);
          }
        }
      } else if (governorFed) {
        governorFed = false;
        governor.interrupt();
      }
      // The bug report's frame rate: the same frames, whether or not the automatic quality is on
      if (driving && draw && !inVr) {
        if (firstDrivingFrameMs < 0) firstDrivingFrameMs = nowMs;
        if (lowFps?.frame(nowMs, nowMs - firstDrivingFrameMs, STEP_DOWN.startGraceMs, pacer.cap, displayRate.intervalMs)) {
          console.info(`[gpu] under ${LOW_FPS} fps on integrated graphics (${gpuName}): the menus suggest High performance`);
          void readBattery().then((battery) => {
            if (!disposed) this.publish({ browserAdvice: { kind: "integrated", laptop: laptopFromBattery(battery) === true } });
          });
        }
        // The usage counter's frame bands leave the session's warm-up out, as the automatic quality does; each frame
        // goes with what held it (the player's cap, or the browser or the system near 30 fps from the loading screen on)
        const warmFrame = nowMs - firstDrivingFrameMs >= STEP_DOWN.startGraceMs;
        const hold = frameHoldOf(pacer.cap, displayRate.intervalMs, displayRate.measured);
        noteDrivingFrame(drawIntervalMs, nowMs, warmFrame, hold);
        if (warmFrame) {
          if (settings.graphics.autoQuality) noteUsageAutoStep(governor.level, governor.floor);
          noteUsagePressure(cpuPressure());
        }
        // Held near 30 by the browser or the system, not the player's cap: the menus say once that a battery saver is
        // the likely cause (never over another notice still to be shown)
        if (held30Open && warmFrame && hold === "system30" && this.snapshot.browserAdvice === null) {
          held30Open = false;
          console.info(`[gpu] the page is held near 30 fps (${displayRate.intervalMs.toFixed(1)} ms): the menus suggest the battery saver`);
          this.publish({ browserAdvice: { kind: "held30", touch: touchGraphics } });
        }
      } else if (!driving) lowFps?.interrupt();

      // Paused or in menus: 4 Hz keeps remote players current without burning 30 Hz HUD commits.
      // Driving: 30 Hz on desktop, 20 Hz on touch devices to reduce mobile main-thread React overhead.
      const hudIntervalMs = frozen || inMenu ? 250 : touchGraphics ? 50 : 33;
      if (nowMs - lastHudSyncMs > hudIntervalMs) {
        lastHudSyncMs = nowMs;
        // What the player steered with against what the wheels did, for the input trace
        const steerSource = physics.steeringAssist.source;
        const steerInput = !driving
          ? undefined
          : steerSource === "keyboard"
            ? kbSteerDir
            : steerSource === "controller"
              ? (gamepadStick ?? 0)
              : (directSteer ?? 0);
        setTelemetry(
          hudTelemetryCommit(physics.telemetry, { steerInput, steerLockDeg: physics.maxSteerAngleRad * (180 / Math.PI) })
        );
        if (replaying) {
          publishReplayUi();
        }
        if (watching || this.snapshot.watch) {
          const fp = watching ? (drawnPeers.find((p) => p.peerId === watchFollowing) ?? null) : null;
          this.publish({
            watch: watching
              ? {
                  focusId: watchFollowing,
                  auto: watchPick === null,
                  focus: fp
                    ? {
                        peerId: fp.peerId,
                        code: fp.driverCode,
                        name: fp.name ?? fp.driverCode,
                        color: fp.teamColorHex,
                        speedKmh: fp.speedKmh,
                        gear: fp.gear ?? null,
                        rpm: fp.rpm ?? null,
                        throttle: fp.throttle,
                        brake: fp.brake,
                        inPit: fp.inPit === true,
                      }
                    : null,
                }
              : null,
          });
        }
      }
    };

    // `?perf=1`: each frame's own time on the page, whether it drew, and what the game was doing, for the report
    const timedAnimate = (nowMs: number) => {
      const startMs = performance.now();
      frameSimMs = 0;
      animate(nowMs);
      if (!sessionPerf) return;
      const phase: PerfPhase =
        appPhaseNow === "loading"
          ? "load"
          : appPhaseNow !== "driving"
            ? "menu"
            : replay.active
              ? "replay"
              : this.snapshot.paused || this.snapshot.seatPanel
                ? "pause"
                : "drive";
      sessionPerf.frame(nowMs, lastDrawMs === nowMs, phase, performance.now() - startMs, frameSimMs);
    };
    // With a GPU timer, each frame is bracketed for it (gpu-layer.ts)
    const frameLoop = sessionPerf ? timedAnimate : animate;
    const gpuTimedAnimate = (nowMs: number) => {
      gpuLayer.beginFrame();
      frameLoop(nowMs);
      gpuLayer.endFrame(lastDrawMs === nowMs);
    };
    // WebGL: programs outlive the materials that linked them (program-retention.ts; `?pipelines=release` as three)
    const programsKept = !prepared && new URLSearchParams(window.location.search).get("pipelines") !== "release" ? retainWebGLPrograms(renderer) : null;
    const drawLoop = gpuLayer.timer ? gpuTimedAnimate : frameLoop;
    // A replay clip being recorded: each drawn frame goes to its encoder while the canvas still holds it (this task),
    // and it stops when the replay closes, the game pauses or leaves the track, or the GPU goes
    const clipFrame = (nowMs: number) => {
      const run = clipRun;
      if (!run) return;
      if (disposed || !replay.active || appPhaseNow !== "driving") return endClip(false);
      const pass = run.sound;
      if (pass) {
        // The sound pass: a pause, a hidden page or a stalled frame (the replay stood while the mix went on) holds it
        // and it starts over when the frames run again; after a few stalls it goes on through them
        const stalled = pass.g0 !== null && pass.lastFrameMs >= 0 && nowMs - pass.lastFrameMs > CLIP_SOUND_STALL_MS && pass.restarts < CLIP_SOUND_RESTARTS;
        pass.lastFrameMs = nowMs;
        if (this.snapshot.paused || this.snapshot.seatPanel || document.hidden || stalled) {
          holdClipSound(run);
          return;
        }
        if (pass.held) return startClipSound(run, pass.restarts + 1);
        // The sound never started (the context stays suspended, the worklet never answered)
        if (pass.g0 === null && performance.now() - pass.sinceMs > CLIP_SOUND_START_TIMEOUT_MS) return endClip(false);
        return;
      }
      if (clipDrawnMs !== nowMs) {
        // Stepped but not drawn (a relight gave the frame up): the replay steps back, the frame comes again
        if (lastDrawMs === nowMs) replay.timeS -= 1 / run.sink.fps;
        return;
      }
      try {
        run.sink.frame(renderer.domElement, run.index);
      } catch {
        return endClip(false);
      }
      if (++run.index >= run.total) endClip(true);
    };
    const clipLoop = (nowMs: number) => {
      const workStartMs = performance.now();
      drawLoop(nowMs);
      // The page's own work on a drawn driving frame, for the automatic quality's CPU reading (desktop)
      if (lastDrawMs === nowMs && appPhaseNow === "driving" && !touchGraphics) frameWork.add(nowMs, performance.now() - workStartMs);
      clipFrame(nowMs);
    };
    markLoad("loading frames: assets coming in", programCount());
    // setAnimationLoop runs on window rAF normally and on the headset's frame loop in VR
    renderer.setAnimationLoop(
      programsKept
        ? (nowMs: number) => {
            clipLoop(nowMs);
            programsKept.tick();
          }
        : clipLoop
    );

    this.teardown = () => {
      if (disposed) return;
      endClipNow?.(false);
      disposed = true;
      for (const cancel of pendingIdle) cancel();
      pendingIdle.clear();
      stopGlCarCompileWatchdog?.();
      stopGlCarCompileWatchdog = null;
      stopRelightingWatchdog?.();
      stopRelightingWatchdog = null;
      // The sheet's uploader holds this session's renderer
      if (liveryTileUploader) releaseLiveryTileUploader(liveryTileUploader);
      // Its opponents' jobs waiting while the player drove go now (each skips: the session is gone); the renderer is
      // kept for the next session, whose loading waits for the queue
      if (prepared) setCompilePaused(renderer, false);
      setGamepadEvents(false);
      // Shared by every road material: the next session starts with the detail as always
      surfaceMotion.value.set(0, 0);
      // A context the browser gave back after a loss holds none of this session's GPU objects: let go of it first, and
      // the disposals below are no-ops instead of a WebGL warning each
      const gl = prepared ? null : renderer.getContext();
      if (gl && gpuLost && !gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
      unsubscribeAssets();
      window.clearInterval(assetWatchdog);
      renderer.setAnimationLoop(null);
      vr.dispose();
      wakeLock.dispose();
      haptics.stop();
      dualSense.stop();
      opponentAudio.dispose();
      spotter.dispose();
      menuIdle.dispose();
      wheelFfb.dispose();
      wheelFfb.attachWorker(null);
      simHost?.dispose();
      onlineTail = [];
      onlineTailOf = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      // Before the GPU layer: each puts back the shadow pass it wrapped, in the reverse order
      passMeter?.dispose();
      shadowCache?.dispose();
      // (only this session's: a session started meanwhile keeps its own)
      staticShadowRoots.delete(builtCircuit.sceneGroup);
      if (flagPanels) staticShadowRoots.delete(flagPanels.group);
      if (staticShadowFrame.armedFor === camera) staticShadowFrame.armedFor = null;
      if (staticShadowFrame.mover === carRig.root) staticShadowFrame.mover = null;
      for (const m of shadowDepthKeep.values()) m.dispose();
      shadowDepthKeep.clear();
      gpuLayer.dispose();
      renderer.domElement.removeEventListener("pointerdown", onFreeCamPointerDown);
      renderer.domElement.removeEventListener("pointermove", onFreeCamPointerMove);
      renderer.domElement.removeEventListener("pointerup", onFreeCamPointerUp);
      renderer.domElement.removeEventListener("pointercancel", onFreeCamPointerUp);
      renderer.domElement.removeEventListener("wheel", onFreeCamWheel);
      window.removeEventListener("contextmenu", onFreeCamContextMenu);
      renderer.domElement.style.touchAction = "";
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("mousemove", onMouseMove);
      stopMouseButtons();
      window.removeEventListener("mouseout", onMouseOut);
      window.removeEventListener("pointerdown", onCursorPointerDown);
      document.removeEventListener("mouseleave", onCursorLeave);
      setCursorHidden(false);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener(RECOVERY_EVENT, onRecoveryAsk);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      containerRo?.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onViewportChange);
      document.removeEventListener("fullscreenchange", onViewportChange);
      document.removeEventListener("webkitfullscreenchange", onViewportChange);
      window.visualViewport?.removeEventListener("resize", onResize);
      // The shared connection stays up (a circuit switch remounts this component)
      multiplayerSync.onStatusChange = undefined;
      wheelDisplay?.dispose();
      wingMirrors?.dispose();
      plainMirrors?.dispose();
      gt3Dash?.dispose();
      portedDash?.dispose();
      dropHeadlights(carHeadlights);
      reflectionProbe.untrack(carRig.root);
      releaseOutgoingCar(0, true);
      carRig.dispose();
      disposeTree(carRig.root);
      carRig.root.removeFromParent();
      visualFx.dispose();
      if ((window as unknown as { __lcVisualFx?: unknown }).__lcVisualFx === visualFx) {
        delete (window as unknown as { __lcVisualFx?: unknown }).__lcVisualFx;
      }
      trackState.dispose();
      setCornerRigContext(null);
      setCornerRigRenderer(false);
      offroadMap?.dispose();
      grassEdge?.dispose();
      offroadUniforms.uRuts.value = 0;
      offroadUniforms.uGrass.value = 0;
      puddleWakes.dispose();
      resetCircuitWater();
      headlightCones.dispose();
      unsubscribeCarSkins();
      showroomGarage.dispose();
      postFx.dispose();
      depthPrepass?.dispose();
      gradeLut.dispose();
      // The wet road's probe uniform is shared module state: it must not hand this renderer's map to the next session
      setWetRoadProbe(null, scene.position, 0);
      reflectionProbe.dispose();
      floodLights?.dispose();
      venueNight?.dispose();
      probeGrid?.dispose();
      crowds?.dispose();
      flagPanels?.dispose();
      nightLights?.dispose();
      for (const spot of darkSpots) {
        forgetOffscreen(spot);
        spot.removeFromParent();
        spot.target.removeFromParent();
        spot.dispose();
      }
      darkSpots.length = 0;
      headlightHost.removeFromParent();
      if (headlightSlot) {
        heldShadows.delete(headlightSlot.shadow);
        headlightSlot.dispose();
      }
      stormLightning?.dispose();
      circuitScreens?.dispose();
      opponentBeams?.dispose();
      env.dispose();
      rainFx.dispose();
      windscreenWater.dispose();
      virtualMirror.dispose();
      pitBoxVisual?.dispose();
      pitGuide.dispose();
      floorSparks.dispose();
      ultraParticles?.dispose();
      builtCircuit.dispose();
      scene.clear();
      setKtx2Renderer(null);
      // WebGPU: the renderer is kept for the next session with its device and pipelines (webgpu-renderer.ts), or
      // disposed when its device was lost; WebGL's context goes with the session, as always
      if (prepared) {
        prepared.release();
      } else {
        programsKept?.release();
        renderer.dispose();
        if (!gl?.isContextLost()) renderer.forceContextLoss();
        renderer.domElement.remove();
      }
      sessionPerf?.dispose();
      window.clearInterval(nameplateBadgeTimer);
      nameplateBadges.dispose();
      host.nameplatesRef?.current?.hideAll();
      stopHudCues();
      audio?.dispose();
      // The music plays on into the next circuit's session (or the menus)
      stopNowPlaying();
    };
  }

  private publish(patch: Partial<DriveSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private publishTelemetry(telemetry: CarTelemetry): void {
    this.telemetrySnapshot = telemetry;
    for (const listener of this.telemetryListeners) listener();
    if (this.telemetryStruct.changed(telemetry)) {
      // Kept past the next commit: its own arrays (the HUD commit's are filled again two commits on)
      this.publish({ telemetry: cloneHudTelemetry(telemetry) });
    }
  }

  /** The race on track with the player */
  get race(): SessionRace {
    return this.currentRace;
  }

  /** Stops the frame loop and frees the renderer, the scene and the listeners */
  dispose(): void {
    this.teardown();
  }
}
