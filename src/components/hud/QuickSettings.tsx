"use client";

import React, { useCallback, useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import type { CameraMode } from "@/types/f1";
import { Button, Card, Select, SettingRow, Toggle } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import type { IconName } from "@/components/ui/icons/registry";
import { SettingsEnvProvider, useSettingsEnv, type SettingsEnv } from "@/components/settings/env";
import { asKind, Fields, SettingField, type ChoiceDef, type RowDef } from "@/components/settings/fields";
import {
  ffbStrength,
  fieldOfView,
  masterVolume,
  mirror,
  mousePedals,
  mouseSteer,
  phoneTilt,
  quality,
  raceMusic,
  raceMusicOn,
  racingLine,
  spotterOn,
  tiltSteer,
  touchAutoBrake,
  touchAutoThrottle,
  touchLayout,
  touchPreset,
  vibration,
} from "@/components/settings/defs";
import type { SettingsCategory } from "@/components/settings/SettingsScreen";
import { steeringFeel } from "@/components/menu/steps/ControllerStep";
import { CAMERA_MODES, DEFAULT_DRIVING_CAMERA, DRIVING_CAMERA_MODES } from "@/lib/render/camera-modes";
import { isNudgeView } from "@/lib/settings/camera-nudges";
import { HUD_LAYOUTS, type HudPreset } from "@/lib/settings/hud-layouts";
import { captureTiltZero, isTouchDevice } from "@/lib/input/touch-input";
import { parseTiltZero } from "@/lib/input/tilt-steer";
import { fullscreenAvailable, keyboardLockSupported, toggleFullscreen, useFullscreen } from "@/lib/fullscreen";
import type { NowPlaying } from "@/lib/audio/bgm-controller";
import { notePauseUse } from "@/lib/net/use-usage-counter";
import type { PauseUse } from "@/lib/net/usage-modes";

/** A Settings row whose changes here are also noted for the anonymous usage counter (PAUSE_USES) */
function counted<D extends RowDef>(def: D, use: PauseUse): D {
  const write = (env: SettingsEnv, value: never) => {
    notePauseUse(use);
    (def.write as (env: SettingsEnv, value: never) => void).call(def, env, value);
  };
  return Object.defineProperties({} as D, { ...Object.getOwnPropertyDescriptors(def), write: { value: write, enumerable: true } });
}

/** A row drawn only while `hidden` says no (the race music's volume only with the music on) */
const shownWhen = <D extends RowDef>(def: D, hidden: (env: SettingsEnv) => boolean): D =>
  Object.defineProperties({} as D, { ...Object.getOwnPropertyDescriptors(def), hidden: { value: hidden, enumerable: true } });

/** The rows as drawn here, each counted under its own name */
const ROWS = {
  mirror: counted(mirror, "mirror"),
  racingLine: counted(racingLine, "racing_line"),
  fieldOfView: counted(fieldOfView, "fov"),
  masterVolume: counted(masterVolume, "volume"),
  raceMusicOn: counted(raceMusicOn, "race_music"),
  raceMusic: counted(shownWhen(raceMusic, (env) => !env.settings.audio.raceMusicOn), "race_music"),
  spotterOn: counted(spotterOn, "spotter"),
  ffbStrength: counted(ffbStrength, "ffb_strength"),
  vibration: counted(vibration, "rumble"),
  mouseSteer: counted(mouseSteer, "mouse_steer"),
  mousePedals: counted(mousePedals, "mouse_pedals"),
  touchPreset: counted(touchPreset, "touch_layout"),
  touchLayout: counted(touchLayout, "touch_layout"),
  tiltSteer: counted(tiltSteer, "tilt_steer"),
  // The controller's phone tilt is tilt steering too, counted with it
  phoneTilt: counted(phoneTilt, "tilt_steer"),
  touchAutoThrottle: counted(touchAutoThrottle, "auto_accelerate"),
  touchAutoBrake: counted(touchAutoBrake, "auto_brake"),
  // The preset as a list that changes once, on A / Enter / click (a row that changed as the cursor moved would
  // rebuild the scene at every step)
  quality: counted(asKind(quality, "select"), "quality"),
};

/** The Settings page a card's button opens, as the usage counter names it */
const LINK_USE: Record<SettingsCategory, PauseUse> = {
  display: "link_graphics",
  controls: "link_controls",
  ffb: "link_ffb",
  audio: "link_audio",
  driving: "link_controls",
  profile: "link_controls",
};
const linkUse = (category: SettingsCategory, tab: string): PauseUse =>
  category === "display" ? (tab === "camera" ? "link_camera" : tab === "hud" ? "link_hud" : "link_graphics") : LINK_USE[category];

/** What the car is driven with: the input card follows it */
export type QuickInput = "wheel" | "controller" | "keyboard" | "touch";

export interface QuickSettingsProps {
  /** The Settings screen's rows read and change the saved settings through this, here as there */
  env: SettingsEnv;
  /** The camera on screen now (free while the free camera flies) */
  cameraMode: CameraMode;
  keyNames?: Partial<Record<"camera" | "freeCamera" | "tvCamera" | "autopilot", string>>;
  onSelectCamera?: (mode: CameraMode) => void;
  onToggleFreeCamera?: () => void;
  onToggleTvCamera?: () => void;
  autopilot: boolean;
  onToggleAutopilot: () => void;
  /** The HUD layout row: not on a phone, which always drives with the Phone HUD */
  hudLayout: boolean;
  nowPlaying?: NowPlaying | null;
  onSkipTrack?: () => void;
  /** The on-screen controls are up: a keyboard setting driven by touch gets the touch card */
  touchInput: boolean;
  /** Tilt steering is on: Recentre tilt saves how the screen is held now as straight ahead */
  onCalibrateTilt?: (zeroDeg: number) => void;
  vrActive?: boolean;
  onOpenSettings?: (category?: SettingsCategory, tab?: string) => void;
  /** Closes the menu: the free and TV cameras start as the drive resumes */
  onResume: () => void;
}

/**
 * The pause menu's first tab: the settings a driver changes mid-session, each card one press from its whole page in
 * Settings. Camera and view on the left; the input card (wheel, controller, keyboard and mouse, or touch, by what the
 * car is driven with), sound and graphics on the right. The rows are the Settings screen's own (defs.ts), so a setting
 * has one label, one control and one reset everywhere.
 */
export const QuickSettings: React.FC<QuickSettingsProps> = (p) => {
  const tx = useTranslations("hud.pauseMenu.quick");
  const sx = useTranslations("settings.screen");
  const { settings } = p.env;
  const input: QuickInput = settings.device === "keyboard" && p.touchInput ? "touch" : settings.device;
  // The controller's phone tilt on a touch screen: Recentre tilt under whichever input card is up, unless the touch card
  // has it already
  const [touchScreen] = useState(isTouchDevice);
  const padTiltRecentre = touchScreen && settings.padTuning.phoneTilt && !(input === "touch" && p.onCalibrateTilt);
  const savePadTiltZero = useCallback(
    (zeroDeg: number) => p.env.update((s) => ({ ...s, touch: { ...s.touch, tiltZeroDeg: parseTiltZero(zeroDeg) } })),
    [p.env],
  );

  const link = (category: SettingsCategory, tab: string, label: string, icon: IconName = "settings") =>
    p.onOpenSettings ? (
      <Button
        key={`${category}.${tab}`}
        variant="ghost"
        size="sm"
        icon={<Icon name={icon} />}
        onClick={() => {
          notePauseUse(linkUse(category, tab));
          p.onOpenSettings?.(category, tab);
        }}
      >
        {label}
      </Button>
    ) : null;

  const inputCard: Record<QuickInput, { title: string; rows: React.ReactNode; links: React.ReactNode }> = {
    wheel: {
      title: sx("tabs.controls.wheel"),
      rows: <SettingField def={ROWS.ffbStrength} />,
      links: (
        <>
          {link("ffb", "main", sx("categories.ffb"), "forceFeedback")}
          {link("controls", "wheel", sx("categories.controls"), "controls")}
        </>
      ),
    },
    controller: {
      title: sx("tabs.controls.controller"),
      rows: <ControllerRows />,
      links: link("controls", "controller", sx("categories.controls"), "controls"),
    },
    keyboard: {
      title: tx("keyboardMouse"),
      // The pedals only with mouse steering, as in Settings
      rows: <Fields rows={[ROWS.mouseSteer, ROWS.mousePedals]} />,
      links: link("controls", "keyboard", sx("categories.controls"), "controls"),
    },
    touch: {
      title: sx("tabs.controls.touch"),
      rows: (
        <>
          <Fields rows={[ROWS.touchPreset, ROWS.touchLayout, ROWS.tiltSteer, ROWS.touchAutoThrottle, ROWS.touchAutoBrake]} />
          {p.onCalibrateTilt ? <RecentreTilt onCalibrate={p.onCalibrateTilt} /> : null}
        </>
      ),
      links: link("controls", "touch", sx("categories.controls"), "controls"),
    },
  };
  const device = inputCard[input];

  return (
    <SettingsEnvProvider value={p.env}>
      <div className="@container">
        {/* Two columns once there is room; up / down read down the left column, then the right (menu-shell) */}
        <div data-nav-columns="" className="grid grid-cols-1 items-start gap-3 @min-[760px]:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-3">
            <CameraCard {...p} link={link("display", "camera", tx("cameraSettings"), "camera")} />
            <Card title={tx("view")} action={link("display", "hud", tx("hudSettings"), "hud")}>
              <SettingField def={ROWS.mirror} first />
              <SettingField def={ROWS.racingLine} />
              {p.hudLayout ? <HudLayoutRow /> : null}
              <SettingRow label={tx("autopilot")} hint={tx("key", { key: p.keyNames?.autopilot ?? "P" })}>
                <Toggle
                  checked={p.autopilot}
                  onChange={() => {
                    notePauseUse("autopilot");
                    p.onToggleAutopilot();
                  }}
                />
              </SettingRow>
            </Card>
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <Card title={device.title} action={device.links}>
              {device.rows}
              {padTiltRecentre ? <RecentreTilt onCalibrate={savePadTiltZero} /> : null}
            </Card>
            <Card title={sx("categories.audio")} action={link("audio", "main", tx("audioSettings"), "audio")}>
              <Fields rows={[ROWS.masterVolume, ROWS.raceMusicOn, ROWS.raceMusic]} />
              {p.nowPlaying && p.onSkipTrack ? (
                <SettingRow label={tx("nowPlaying")} hint={tx("track", { title: p.nowPlaying.title, composer: p.nowPlaying.composer })}>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Icon name="skip" size="sm" />}
                    onClick={() => {
                      notePauseUse("skip_track");
                      p.onSkipTrack?.();
                    }}
                  >
                    {tx("skipTrack")}
                  </Button>
                </SettingRow>
              ) : null}
              <SettingField def={ROWS.spotterOn} />
            </Card>
            <Card title={sx("tabs.display.graphics")} action={link("display", "graphics", tx("graphicsSettings"), "graphics")}>
              <SettingField def={ROWS.quality} />
              <FullScreenRow vrActive={p.vrActive} />
            </Card>
          </div>
        </div>
      </div>
    </SettingsEnvProvider>
  );
};

/**
 * The camera in one card: the view as a list, the free and TV cameras as two buttons on one row, and the field of view
 * only in the views it applies to (cockpit and dash)
 */
const CameraCard: React.FC<QuickSettingsProps & { link: React.ReactNode }> = (p) => {
  const tx = useTranslations("hud.pauseMenu.quick");
  const cameraOptions = useMemo(
    () => DRIVING_CAMERA_MODES.map((id) => ({ id, label: CAMERA_MODES[id].label, detail: CAMERA_MODES[id].blurb })),
    []
  );
  const saved: CameraMode = p.cameraMode === "free" ? (p.env.settings.camera ?? DEFAULT_DRIVING_CAMERA) : p.cameraMode;
  if (!p.onSelectCamera && !p.onToggleFreeCamera && !p.onToggleTvCamera) return null;
  // A free or TV camera starts once the drive resumes: the menu closes onto it
  const thenResume = (use: PauseUse, toggle?: () => void) => () => {
    notePauseUse(use);
    toggle?.();
    p.onResume();
  };
  const touchOnly = p.env.settings.device === "keyboard" && Boolean(p.touchInput);
  return (
    <Card title={tx("camera")} action={p.link}>
      {p.onSelectCamera ? (
        <SettingRow label={tx("cameraView")} hint={touchOnly ? undefined : tx("cycle", { key: p.keyNames?.camera ?? "C" })}>
          <Select
            aria-label={tx("cameraView")}
            options={cameraOptions}
            value={saved}
            onChange={(mode) => {
              notePauseUse("camera_view");
              p.onSelectCamera?.(mode);
            }}
          />
        </SettingRow>
      ) : null}
      {p.onToggleFreeCamera || p.onToggleTvCamera ? (
        <SettingRow
          label={tx("otherCameras")}
          hint={touchOnly ? undefined : tx("otherCamerasHint", { free: p.keyNames?.freeCamera ?? "F7", tv: p.keyNames?.tvCamera ?? "F8" })}
          // Two buttons are a wide control: under the label they keep their words in every language, where beside it
          // they squeezed the label to a word a line
          stacked
        >
          {p.onToggleFreeCamera ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon name="camera" size="sm" />}
              onClick={thenResume("free_camera", p.onToggleFreeCamera)}
            >
              {p.cameraMode === "free" ? tx("exitFreeCamera") : tx("freeCamera")}
            </Button>
          ) : null}
          {p.onToggleTvCamera ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon name="camera" size="sm" />}
              onClick={thenResume("tv_camera", p.onToggleTvCamera)}
            >
              {p.cameraMode === "tv_side" ? tx("exitTv") : tx("tv")}
            </Button>
          ) : null}
        </SettingRow>
      ) : null}
      {isNudgeView(saved) ? <SettingField def={ROWS.fieldOfView} /> : null}
    </Card>
  );
};

/** The HUD layout as a list: the game's own, then the credited ones with their author (Settings > Display > HUD shows each) */
const HudLayoutRow: React.FC = () => {
  const tx = useTranslations("hud.pauseMenu.quick");
  const hx = useTranslations("settings.hudPicker");
  const env = useSettingsEnv();
  const options = useMemo(
    () =>
      HUD_LAYOUTS.map((l) => ({
        id: l.id,
        label: l.label,
        detail: l.credit ? hx("description", { detail: l.detail, author: l.credit.author }) : l.detail,
      })),
    [hx]
  );
  return (
    <SettingRow label={tx("hudLayout")}>
      <Select
        aria-label={tx("hudLayout")}
        options={options}
        value={env.settings.hud.preset}
        onChange={(id: HudPreset) => {
          notePauseUse("hud_layout");
          env.update((s) => ({ ...s, hud: { ...s.hud, preset: id } }));
        }}
      />
    </SettingRow>
  );
};

/** The controller's steering feel, compact, and its vibration */
const ControllerRows: React.FC = () => {
  const fx = useTranslations("setup.steeringFeel");
  const feel = useMemo(() => counted(asKind(steeringFeel(fx("feel")) as ChoiceDef, "segmented"), "steering_feel"), [fx]);
  // Phone tilt only where there is a phone to tilt
  const [touchScreen] = useState(isTouchDevice);
  return (
    <>
      <SettingField def={feel} />
      <SettingField def={ROWS.vibration} />
      {touchScreen ? <SettingField def={ROWS.phoneTilt} /> : null}
    </>
  );
};

/** Full screen in browsers supporting the Fullscreen API (desktop, Android browsers, iPad Safari; hidden in installed PWAs) */
const FullScreenRow: React.FC<{ vrActive?: boolean }> = ({ vrActive }) => {
  const tx = useTranslations("hud.pauseMenu.quick");
  const fullscreen = useFullscreen();
  const [available] = useState(fullscreenAvailable);
  const [escKept] = useState(keyboardLockSupported);
  if (!available || vrActive) return null;
  return (
    <SettingRow label={tx("fullScreen")} hint={fullscreen && escKept ? tx("fullScreenEsc") : undefined}>
      <Toggle
        checked={fullscreen}
        onChange={() => {
          notePauseUse("full_screen");
          toggleFullscreen();
        }}
      />
    </SettingRow>
  );
};

/** Recentre tilt: how the screen is held now becomes straight ahead, said under the row once saved */
const RecentreTilt: React.FC<{ onCalibrate: (zeroDeg: number) => void }> = ({ onCalibrate }) => {
  const tx = useTranslations("hud.pauseMenu.quick");
  const [recentred, setRecentred] = useState<"saved" | "failed" | null>(null);
  const recentre = useCallback(() => {
    notePauseUse("recentre_tilt");
    // Asks for motion access inside the tap (iOS prompts only then), before its first await
    void captureTiltZero().then((zero) => {
      if (zero !== null) onCalibrate(zero);
      setRecentred(zero === null ? "failed" : "saved");
    });
  }, [onCalibrate]);
  return (
    <SettingRow
      label={tx("recentreTilt")}
      hint={recentred === "saved" ? tx("recentred") : recentred === "failed" ? tx("noTilt") : tx("recentreTiltHint")}
    >
      <Button size="sm" variant="secondary" icon={<Icon name="tilt" size="sm" />} onClick={recentre}>
        {tx("recentreTilt")}
      </Button>
    </SettingRow>
  );
};
