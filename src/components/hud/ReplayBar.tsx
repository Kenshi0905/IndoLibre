"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "use-intl/react";
import type { CameraMode } from "@/types/f1";
import type { ReplayCarOption } from "@/lib/drive-session";
import type { ReplayLapMarker } from "@/lib/sim/replay-buffer";
import type { ReplayHighlight, ReplayHighlightKind } from "@/lib/sim/replay-highlights";
import { ALL_CAMERA_MODES, CAMERA_MODES } from "@/lib/render/camera-modes";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Icon } from "@/components/ui/icons/Icon";
import { ArrowKeys, KeyCap } from "@/components/ui/prompts";
import { useFocusNav } from "@/components/menu/useFocusNav";
import { ClipExportButton, type ClipExportProps } from "./ClipExport";
import { HUD_BEST, HUD_CAUTION, HUD_CYAN, HUD_GAIN, HUD_GLASS, HUD_LBL, HUD_LOSS, HUD_WHITE } from "./hud-format";
import { HUD_CHOSEN, HUD_CONTROL, HUD_IDLE } from "./styles/hud-style-parts";
import { usePhoneLayout } from "./styles/PhoneHud";

const SPEEDS = [-4, -2, -1, -0.5, -0.25, 0.25, 0.5, 1, 2, 4] as const;
const PHONE_SPEEDS = [-1, 0.5, 1, 2] as const;
/** Arrow-key seek step (s) */
const SEEK_STEP_S = 5;
/**
 * Each kind of highlight's mark on the timeline, six apart in either palette (the colour-blind one moves the semantic
 * colours: chalk and cyan stay put)
 */
const HIGHLIGHT_COLOR: Record<ReplayHighlightKind, string> = {
  contact: HUD_LOSS,
  wall: HUD_CAUTION,
  overtake: HUD_GAIN,
  offTrack: HUD_WHITE,
  slide: HUD_CYAN,
  fastestLap: HUD_BEST,
};
/** A small tag beside the replay clock (the kept race, the window's last minutes) */
const REPLAY_TAG = "lc-mono shrink-0 rounded-lc-nub border border-white/10 bg-lc-void/70 px-1.5 py-px text-[10px] font-semibold whitespace-nowrap text-lc-fog";

function formatReplayClock(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return mins > 0
    ? `${mins}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`
    : `${rem.toFixed(1)} s`;
}

export interface ReplayBarProps {
  timeS: number;
  startS: number;
  endS: number;
  playing: boolean;
  speed: number;
  cameraMode: CameraMode;
  cameraLabel: string;
  focusedCarId: string;
  cars: readonly ReplayCarOption[];
  lapMarkers?: readonly ReplayLapMarker[];
  onTogglePlay: () => void;
  onSeek: (tS: number) => void;
  onSpeed: (speed: number) => void;
  onStepFrame?: (dir: 1 | -1) => void;
  onSelectCamera?: (mode: CameraMode) => void;
  onCycleCamera: () => void;
  onCycleCar?: (dir: 1 | -1) => void;
  onExit: () => void;
  /** Resumes live driving from the scrubbed replay timestamp (Practice & AI races only; invalidates current lap) */
  onFlashback?: () => void;
  /** Label of the key that leaves the replay */
  exitKeyLabel?: string;
  /** Label of the key that toggles Free camera (e.g. "F7") */
  freeCameraKeyLabel?: string;
  /** Exporting a clip of the replay (ClipExport.tsx); the button shows only where the browser encodes video */
  clip?: Pick<ClipExportProps, "record" | "drawHeight" | "soundRate" | "trackId">;
  /** Watching the kept replay of the last online race */
  kept?: boolean;
  /** The run outlasted the replay's window: it holds the last this many minutes */
  windowMinutes?: number;
  /** The replay HUD (the followed car's speed, gear, place and inputs) is shown; with `onToggleHud`, its switch shows */
  hudShown?: boolean;
  onToggleHud?: () => void;
  /** The replay's highlights, marked on the timeline; with `onPlayHighlights`, the reel's button shows */
  highlights?: readonly ReplayHighlight[];
  /** The highlights reel playing: which one is on */
  reel?: { index: number; count: number } | null;
  onPlayHighlights?: () => void;
  onSkipHighlight?: () => void;
  onStopHighlights?: () => void;
}

/**
 * Bottom-centre cinema transport bar for instant & full-race replays.
 * Supports reverse / slow-mo / fast-forward playback, frame stepping, lap markers,
 * car focus switching, and direct selection of every camera angle including Free camera.
 */
export const ReplayBar: React.FC<ReplayBarProps> = ({
  timeS,
  startS,
  endS,
  playing,
  speed,
  cameraMode,
  cameraLabel,
  focusedCarId,
  cars,
  lapMarkers = [],
  onTogglePlay,
  onSeek,
  onSpeed,
  onStepFrame,
  onSelectCamera,
  onCycleCamera,
  onCycleCar,
  onExit,
  onFlashback,
  exitKeyLabel = "T",
  freeCameraKeyLabel = "F7",
  clip,
  kept = false,
  windowMinutes,
  hudShown = false,
  onToggleHud,
  highlights = [],
  reel = null,
  onPlayHighlights,
  onSkipHighlight,
  onStopHighlights,
}) => {
  // The clip dialog is open: the bar's keys (play, seek, step, car) stand aside, the replay waits under it
  const [clipOpen, setClipOpen] = React.useState(false);
  // Collapses the transport bar to a minimal corner pill so the track and car stay completely unobstructed (especially on phones)
  const [controlsHidden, setControlsHidden] = React.useState(false);
  const phone = usePhoneLayout();
  const shown = Math.min(endS, Math.max(startS, timeS));
  const durationS = Math.max(0, endS - startS);
  const elapsedS = Math.max(0, shown - startS);
  const inFreeCam = cameraMode === "free";
  // The bar re-renders with the replay clock: its words are resolved once per language
  const tx = useTranslations("hud.replayBar");
  const L = useMemo(
    () => ({
      region: tx("region"),
      hideControls: tx("hideControls"),
      showControls: tx("showControls"),
      transport: tx("transport"),
      previousFrame: tx("previousFrame"),
      previousFrameTitle: tx("previousFrameTitle", { key: "," }),
      pause: tx("pause"),
      play: tx("play"),
      playPauseTitle: tx("playPauseTitle"),
      playPauseTitleKey: tx("playPauseTitleKey", { key: "Space" }),
      nextFrame: tx("nextFrame"),
      nextFrameTitle: tx("nextFrameTitle", { key: "." }),
      timeline: tx("timeline"),
      playbackSpeed: tx("playbackSpeed"),
      focusedCar: tx("focusedCar"),
      previousCar: tx("previousCar"),
      previousCarTitle: tx("previousCarTitle", { key: "Shift+Tab" }),
      switchCarTitle: tx("switchCarTitle", { key: "Tab" }),
      nextCar: tx("nextCar"),
      nextCarTitle: tx("nextCarTitle", { key: "Tab" }),
      cameraAngle: tx("cameraAngle"),
      cycleCamera: tx("cycleCamera"),
      flashbackTitle: tx("flashbackTitle", { key: "F" }),
      flashback: tx("flashback"),
      exit: tx("exit"),
      hintFreeCam: tx("hints.freeCam"),
      hintPlayPause: tx("hints.playPause"),
      hintSeek: tx("hints.seek", { seconds: SEEK_STEP_S }),
      hintStep: tx("hints.step"),
      hintSwitchCar: tx("hints.switchCar"),
      hintFreeCamKey: tx("hints.freeCamKey"),
      hintFlashback: tx("hints.flashback"),
      lastRace: tx("lastRace"),
      showHud: tx("showHud"),
      hideHud: tx("hideHud"),
      highlights: tx("highlights"),
      skipHighlight: tx("skipHighlight"),
      skipHighlightTitle: tx("skipHighlightTitle", { key: "N" }),
      stopHighlights: tx("stopHighlights"),
      stopHighlightsTitle: tx("stopHighlightsTitle"),
    }),
    [tx]
  );
  const windowText = windowMinutes !== undefined ? tx("lastMinutes", { minutes: windowMinutes }) : null;
  const markers = useMemo(
    () => lapMarkers.slice(0, 8).map((m) => ({ ...m, title: tx("jumpToLap", { lap: m.lap }), text: tx("lapMarker", { lap: m.lap }) })),
    [lapMarkers, tx]
  );

  const highlightsTitle = useMemo(() => tx("highlightsTitle", { count: highlights.length }), [tx, highlights.length]);
  // The highlight on in the reel, in words: who did what
  const reelCaption = useMemo(() => {
    if (!reel) return null;
    const h = highlights[reel.index];
    if (!h) return null;
    const name = (id: string | undefined) => cars.find((c) => c.id === id)?.label ?? "";
    const what = h.kind === "contact" && !h.otherId ? "contactAlone" : h.kind;
    return `${tx("highlightCount", { index: reel.index + 1, count: reel.count })} · ${tx(`highlightKind.${what}`, { car: name(h.carId), other: name(h.otherId) })}`;
  }, [reel, highlights, cars, tx]);

  const cameraOptions = useMemo(
    () => ALL_CAMERA_MODES.map((id) => ({ id, label: CAMERA_MODES[id].label, detail: CAMERA_MODES[id].blurb })),
    []
  );

  const focusedCar = useMemo(
    () => cars.find((c) => c.id === focusedCarId) ?? cars[0] ?? null,
    [cars, focusedCarId]
  );

  const barRef = useRef<HTMLElement>(null);
  // Enable gamepad / keyboard menu navigation inside ReplayBar (keyboardBack: false keeps Esc on the shell pause handler)
  useFocusNav(barRef, { onBack: onExit, enabled: !inFreeCam && !clipOpen, keyboardBack: false });

  // The key listeners read the latest clock and callbacks from here, so they are added once
  const canCycleCar = Boolean(onCycleCar && cars.length > 1);
  const onSkip = reel ? onSkipHighlight : undefined;
  const latest = useRef({ timeS, startS, endS, inFreeCam, canCycleCar, onTogglePlay, onSeek, onStepFrame, onCycleCar, onFlashback, clipOpen, onSkip });
  latest.current = { timeS, startS, endS, inFreeCam, canCycleCar, onTogglePlay, onSeek, onStepFrame, onCycleCar, onFlashback, clipOpen, onSkip };

  useEffect(() => {
    const clamp = (t: number) => Math.min(latest.current.endS, Math.max(latest.current.startS, t));
    let spaceHandled = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || latest.current.clipOpen) return;
      const { timeS, inFreeCam, canCycleCar, onTogglePlay, onSeek, onStepFrame, onCycleCar, onFlashback, onSkip } = latest.current;
      const target = e.target as HTMLElement | null;
      const isRangeInput = target instanceof HTMLInputElement && target.type === "range";
      const inMenuPopup = Boolean(target?.closest('[role="listbox"], [role="menu"]'));
      if (
        inMenuPopup ||
        (target &&
          !isRangeInput &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable))
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // While flying Free camera, Space and Arrow keys move the camera instead of controlling playback
      if (!inFreeCam && (e.code === "Space" || e.key === " ")) {
        e.preventDefault();
        spaceHandled = true;
        onTogglePlay();
      } else if (!inFreeCam && e.key === "ArrowLeft") {
        e.preventDefault();
        onSeek(clamp(timeS - SEEK_STEP_S));
      } else if (!inFreeCam && e.key === "ArrowRight") {
        e.preventDefault();
        onSeek(clamp(timeS + SEEK_STEP_S));
      } else if (onStepFrame && (e.code === "Comma" || e.key === ",")) {
        e.preventDefault();
        onStepFrame(-1);
      } else if (onStepFrame && (e.code === "Period" || e.key === ".")) {
        e.preventDefault();
        onStepFrame(1);
      } else if (canCycleCar && onCycleCar && e.code === "Tab") {
        e.preventDefault();
        onCycleCar(e.shiftKey ? -1 : 1);
      } else if (onFlashback && (e.code === "KeyF" || e.key === "f" || e.key === "F")) {
        e.preventDefault();
        onFlashback();
      } else if (onSkip && !inFreeCam && e.code === "KeyN") {
        e.preventDefault();
        onSkip();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!spaceHandled || (e.code !== "Space" && e.key !== " ")) return;
      spaceHandled = false;
      e.preventDefault();
    };
    // Capture phase so replay transport shortcuts (←/→ seek) consume keys before useFocusNav's bubble listener
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);

  const fill = durationS > 0 ? (elapsedS / durationS) * 100 : 100;
  const speedText = (s: number) => (s < 0 ? `\u2212${Math.abs(s)}×` : `${s}×`);
  const visibleSpeeds = phone ? PHONE_SPEEDS : SPEEDS;
  const btnSize = phone ? "xs" : "sm";

  return (
    <>
      {/* Cinema letterbox while the replay runs (hidden on short phone screens so the viewport stays clear) */}
      <div aria-hidden className="lc-ui-zoom pointer-events-none fixed inset-x-0 top-0 z-[-1] h-10 bg-black sm:h-14 short:hidden" />
      <div aria-hidden className="lc-ui-zoom pointer-events-none fixed inset-x-0 bottom-0 z-[-1] h-10 bg-black sm:h-14 short:hidden" />

      {controlsHidden ? (
        <div
          role="toolbar"
          aria-label={L.region}
          className={`lc-ui-zoom pointer-events-auto fixed bottom-[calc(env(safe-area-inset-bottom,0px)+0.5rem)] right-[max(0.75rem,env(safe-area-inset-right))] z-(--z-lc-overlay) inline-flex items-center gap-1.5 rounded-full p-1 text-lc-chalk ${HUD_GLASS}`}
        >
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={playing ? L.pause : L.play}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-lc-volt text-lc-void shadow-lc-focus"
          >
            <Icon name={playing ? "pause" : "play"} size="sm" />
          </button>
          <button
            type="button"
            onClick={() => setControlsHidden(false)}
            aria-label={L.showControls}
            title={L.showControls}
            className={`inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-lc-line bg-lc-void text-lc-fog hover:text-lc-chalk ${HUD_CONTROL}`}
          >
            <Icon name="show" size="sm" />
          </button>
          <Button variant="secondary" size="xs" onClick={onExit}>
            {L.exit}
          </Button>
        </div>
      ) : (
      <section
        ref={barRef}
        role="toolbar"
        aria-label={L.region}
        className={`lc-ui-zoom pointer-events-auto fixed left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] mx-auto z-(--z-lc-overlay) flex max-w-240 flex-col rounded-lc-tile text-lc-chalk ${HUD_GLASS} ${
          phone
            ? "bottom-[calc(env(safe-area-inset-bottom,0px)+0.5rem)] gap-1.5 px-2.5 py-1.5"
            : "bottom-[calc(env(safe-area-inset-bottom,0px)+3.5rem)] gap-2.5 px-3.5 py-3 sm:bottom-[calc(env(safe-area-inset-bottom,0px)+76px)] short:bottom-[calc(env(safe-area-inset-bottom,0px)+0.5rem)] short:gap-1.5 short:py-1.5"
        }`}
      >
        <div className={`flex items-center ${phone ? "gap-2" : "gap-2.5 sm:gap-3"}`}>
          <div role="group" aria-label={L.transport} className={`flex shrink-0 items-center ${phone ? "gap-1" : "gap-1.5"}`}>
            {onStepFrame ? (
              <button
                type="button"
                onClick={() => onStepFrame(-1)}
                aria-label={L.previousFrame}
                title={L.previousFrameTitle}
                className={`inline-flex cursor-pointer items-center justify-center rounded-lc-row border border-lc-line bg-lc-void text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-9"}`}
              >
                <Icon name="previous" size={phone ? "xs" : "sm"} />
              </button>
            ) : null}
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={playing ? L.pause : L.play}
              title={inFreeCam ? L.playPauseTitle : L.playPauseTitleKey}
              className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lc-row bg-lc-volt text-lc-void shadow-lc-focus transition-[background-color,transform,scale] duration-150 hover:bg-lc-volt-hi active:scale-[0.97] active:bg-lc-volt-dim motion-reduce:active:scale-100 ${phone ? "size-8" : "size-10 sm:size-11"}`}
            >
              <Icon name={playing ? "pause" : "play"} size={phone ? "sm" : "md"} />
            </button>
            {onStepFrame ? (
              <button
                type="button"
                onClick={() => onStepFrame(1)}
                aria-label={L.nextFrame}
                title={L.nextFrameTitle}
                className={`inline-flex cursor-pointer items-center justify-center rounded-lc-row border border-lc-line bg-lc-void text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-9"}`}
              >
                <Icon name="next" size={phone ? "xs" : "sm"} />
              </button>
            ) : null}
          </div>

          <div className={`flex min-w-30 flex-1 flex-col ${phone ? "gap-0.5" : "gap-1.5"}`}>
            <div className={`flex items-center justify-between gap-2 ${HUD_LBL}`}>
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <span>{formatReplayClock(elapsedS)}</span>
                {kept ? <span className={REPLAY_TAG}>{L.lastRace}</span> : null}
                {windowText && !reelCaption ? <span className={REPLAY_TAG}>{windowText}</span> : null}
                {reelCaption ? (
                  <span role="status" className={`${REPLAY_TAG} min-w-0 truncate`}>
                    {reelCaption}
                  </span>
                ) : null}
              </span>
              {!phone && !reelCaption && lapMarkers.length > 1 ? (
                <div className="hidden items-center gap-1 sm:flex">
                  {markers.map((m) => (
                    <button
                      key={`lap-${m.lap}-${m.timeS}`}
                      type="button"
                      onClick={() => onSeek(m.timeS)}
                      className="lc-mono cursor-pointer rounded-lc-nub border border-white/10 bg-lc-void/70 px-1.5 py-0.5 text-[10px] font-semibold text-lc-fog transition-colors hover:border-white/25 hover:text-lc-chalk"
                      title={m.title}
                    >
                      {m.text}
                    </button>
                  ))}
                </div>
              ) : null}
              <span>{formatReplayClock(durationS)}</span>
            </div>
            <div className="relative flex items-center">
              {durationS > 0 && highlights.length > 0 ? (
                <div aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2">
                  {highlights.map((h, i) => {
                    const at = ((h.tS - startS) / durationS) * 100;
                    if (at < 0 || at > 100) return null;
                    const on = reel !== null && reel.index === i;
                    return (
                      <span
                        key={`${h.kind}-${h.tS}`}
                        className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-lc-void/80 ${phone ? "h-3.5 w-1" : "h-4 w-1"} ${on ? "scale-y-150" : ""}`}
                        style={{ left: `${at.toFixed(2)}%`, backgroundColor: HIGHLIGHT_COLOR[h.kind] }}
                      />
                    );
                  })}
                </div>
              ) : null}
              <input
                type="range"
                aria-label={L.timeline}
                aria-valuetext={tx("timelineValue", { elapsed: formatReplayClock(elapsedS), duration: formatReplayClock(durationS) })}
                min={startS}
                max={endS}
                step={0.01}
                value={shown}
                onChange={(e) => onSeek(Number(e.target.value))}
                onPointerUp={(e) => e.currentTarget.blur()}
                className={`lc-range w-full ${phone ? "-my-1 h-5 [--lc-track:6px]" : "-my-2 h-6 [--lc-track:8px]"}`}
                style={{ "--lc-fill": `${fill.toFixed(2)}%` } as React.CSSProperties}
              />
            </div>
          </div>

          {onToggleHud ? (
            <button
              type="button"
              onClick={onToggleHud}
              aria-pressed={hudShown}
              aria-label={hudShown ? L.hideHud : L.showHud}
              title={hudShown ? L.hideHud : L.showHud}
              className={`inline-flex shrink-0 items-center justify-center rounded-lc-row border border-lc-line bg-lc-void ${HUD_CONTROL} ${
                hudShown ? HUD_CHOSEN : HUD_IDLE
              } ${phone ? "size-7" : "size-9"}`}
            >
              <Icon name="hud" size={phone ? "xs" : "sm"} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setControlsHidden(true)}
            aria-label={L.hideControls}
            title={L.hideControls}
            className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lc-row border border-lc-line bg-lc-void text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-9"}`}
          >
            <Icon name="hide" size={phone ? "xs" : "sm"} />
          </button>
        </div>

        <div className={`flex items-center justify-between ${phone ? "flex-nowrap gap-1.5 overflow-x-auto" : "flex-wrap gap-2"}`}>
          <div
            role="group"
            aria-label={L.playbackSpeed}
            className={`flex shrink-0 rounded-lc-row border border-lc-line bg-lc-void ${phone ? "p-0.5" : "p-1"}`}
          >
            {visibleSpeeds.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onSpeed(s)}
                aria-pressed={speed === s}
                className={`lc-data rounded-lc-nub ${HUD_CONTROL} ${
                  phone
                    ? "inline-flex h-7 min-w-8 items-center justify-center px-1.5 text-[11px]"
                    : `h-8 min-w-9.5 px-2 text-[12px] ${Math.abs(s) === 4 ? "hidden sm:inline-flex items-center justify-center" : "inline-flex items-center justify-center"}`
                } ${speed === s ? HUD_CHOSEN : HUD_IDLE}`}
              >
                {speedText(s)}
              </button>
            ))}
          </div>

          <div className={`flex items-center ${phone ? "shrink-0 flex-nowrap gap-1.5" : "flex-wrap gap-2"}`}>
            {cars.length > 1 && focusedCar && onCycleCar ? (
              <div
                role="group"
                aria-label={L.focusedCar}
                className="inline-flex shrink-0 items-center rounded-lc-row border border-lc-line bg-lc-void p-0.5"
              >
                <button
                  type="button"
                  onClick={() => onCycleCar(-1)}
                  aria-label={L.previousCar}
                  title={L.previousCarTitle}
                  className={`inline-flex cursor-pointer items-center justify-center rounded-lc-nub text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-8"}`}
                >
                  <Icon name="previous" size="xs" />
                </button>
                <button
                  type="button"
                  onClick={() => onCycleCar(1)}
                  title={L.switchCarTitle}
                  className={`inline-flex cursor-pointer items-center justify-center gap-1.5 font-semibold text-lc-chalk ${phone ? "h-7 min-w-12 px-1.5 text-[11px]" : "h-8 min-w-16 px-2 text-[12px]"}`}
                >
                  <span
                    aria-hidden
                    className="h-3 w-1 shrink-0 rounded-full"
                    style={{ backgroundColor: focusedCar.color }}
                  />
                  <span className="lc-mono tracking-[0.06em]">{focusedCar.label}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCycleCar(1)}
                  aria-label={L.nextCar}
                  title={L.nextCarTitle}
                  className={`inline-flex cursor-pointer items-center justify-center rounded-lc-nub text-lc-fog hover:text-lc-chalk ${HUD_CONTROL} ${phone ? "size-7" : "size-8"}`}
                >
                  <Icon name="next" size="xs" />
                </button>
              </div>
            ) : null}

            {onSelectCamera ? (
              <Select
                aria-label={L.cameraAngle}
                options={cameraOptions}
                value={cameraMode}
                onChange={onSelectCamera}
                compact={phone}
                className={phone ? "min-w-26 shrink-0" : "h-9 min-w-34 text-[12px]"}
              />
            ) : (
              <Button variant="secondary" size={btnSize} icon={<Icon name="camera" />} onClick={onCycleCamera} title={L.cycleCamera} className="shrink-0">
                {cameraLabel}
              </Button>
            )}

            {reel && onSkipHighlight ? (
              <>
                <Button variant="primary" size={btnSize} icon={<Icon name="skip" />} prompt={phone ? undefined : <KeyCap tone="ink">N</KeyCap>} onClick={onSkipHighlight} title={L.skipHighlightTitle} className="shrink-0">
                  {L.skipHighlight}
                </Button>
                {onStopHighlights ? (
                  <Button variant="secondary" size={btnSize} icon={<Icon name="close" />} onClick={onStopHighlights} title={L.stopHighlightsTitle} className="shrink-0">
                    {L.stopHighlights}
                  </Button>
                ) : null}
              </>
            ) : onPlayHighlights && highlights.length > 0 ? (
              <Button variant="secondary" size={btnSize} icon={<Icon name="flyingLap" />} onClick={onPlayHighlights} title={highlightsTitle} className="shrink-0">
                {L.highlights}
              </Button>
            ) : null}

            {onFlashback ? (
              <Button
                variant="primary"
                size={btnSize}
                icon={<Icon name="restart" />}
                prompt={<KeyCap tone="ink">F</KeyCap>}
                onClick={onFlashback}
                title={L.flashbackTitle}
                className="shrink-0"
              >
                {L.flashback}
              </Button>
            ) : null}

            {clip ? <ClipExportButton startS={startS} timeS={shown} record={clip.record} drawHeight={clip.drawHeight} soundRate={clip.soundRate} trackId={clip.trackId} compact={phone} onOpenChange={setClipOpen} /> : null}

            <Button variant="secondary" size={btnSize} prompt={<KeyCap>{exitKeyLabel}</KeyCap>} onClick={onExit} className="shrink-0">
              {L.exit}
            </Button>
          </div>
        </div>
      </section>
      )}

      <div
        aria-hidden
        className="lc-ui-zoom pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom,0px)+18px)] left-1/2 z-(--z-lc-overlay) hidden -translate-x-1/2 items-center gap-5 text-[13px] font-semibold whitespace-nowrap text-lc-fog sm:flex pointer-coarse:hidden short:hidden"
      >
        {inFreeCam ? (
          <span className="lc-mono text-[12px] text-lc-fog">
            {L.hintFreeCam}
          </span>
        ) : (
          <>
            <span className="inline-flex items-center gap-2">
              <KeyCap>Space</KeyCap>
              {L.hintPlayPause}
            </span>
            <span className="inline-flex items-center gap-2">
              <ArrowKeys set="horizontal" />
              {L.hintSeek}
            </span>
            <span className="inline-flex items-center gap-2">
              <KeyCap>,</KeyCap>
              <KeyCap>.</KeyCap>
              {L.hintStep}
            </span>
            {cars.length > 1 ? (
              <span className="inline-flex items-center gap-2">
                <KeyCap>Tab</KeyCap>
                {L.hintSwitchCar}
              </span>
            ) : null}
            {freeCameraKeyLabel && freeCameraKeyLabel !== "—" ? (
              <span className="inline-flex items-center gap-2">
                <KeyCap>{freeCameraKeyLabel}</KeyCap>
                {L.hintFreeCamKey}
              </span>
            ) : null}
            {onFlashback ? (
              <span className="inline-flex items-center gap-2">
                <KeyCap>F</KeyCap>
                {L.hintFlashback}
              </span>
            ) : null}
          </>
        )}
      </div>
    </>
  );
};
