"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { t } from "@/i18n/runtime";
import { PAD_ACTIONS, type PadAction } from "@/lib/input/bindings";
import {
  autoConfigureWheel,
  CAR_WHEEL_LOCKS_DEG,
  clearWheelButton,
  connectedPads,
  emptyWheelButtons,
  findPad,
  HAT_ARROW,
  inputWithWheel,
  isLikelyWheel,
  padDisplayName,
  pedalLockStep,
  pedalReleased,
  pedalValue,
  snapshotAxes,
  STEER_LOCK_MIN_DEG,
  strongestAxisChange,
  WHEEL_ROTATION_PRESETS,
  wheelSteerValue,
  type AxisBinding,
  type AxisSnapshot,
  type ButtonBinding,
  type PedalBinding,
  type PedalHold,
  type WheelSettings,
  type WheelType,
} from "@/lib/input/device-input";
import { canTestDirection, diagnoseWheelFfb, type FfbStatus, webHidFfb, wheelFfb } from "@/lib/input/wheel-ffb";
import { BRIDGE_SHELLS, bridgeCommands, type BridgeShell, defaultBridgeShell, NODE_DOWNLOAD_URL, PROJECT_ZIP_URL } from "@/lib/input/bridge-commands";
import { launcherRunsFfb } from "@/lib/mods/launcher-imports";
import { captureWheelButton, parseRotation, ROTATION_MAX_DEG, ROTATION_MIN_DEG, wheelNotInOwnMode, wheelTypePatch } from "@/lib/input/wheel-setup";
import { DISCONNECTED_MESSAGE, isFatalHidStatus, NONE_SELECTED_MESSAGE, PAIR_MESSAGE, type WebHidFfbStatus } from "@/lib/input/webhid-ffb";
import { bridgeDrivesWheel, hidPlatform, isHidOpenRefusal, udevCommands, type HidPlatform } from "@/lib/input/hid-platform";
import { SUPPORT_LABEL, type SupportLevel, WHEEL_SUPPORT, WHEEL_SUPPORT_SUMMARY } from "@/lib/input/wheel-support";
import { DEFAULT_PLAYER_SETTINGS } from "@/lib/settings/player-settings";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button, IconButton, Segmented, SettingRow, Slider, TextField, useSettingsDetail } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { useSettingsEnv, type SettingsEnv } from "@/components/settings/env";
import { choice, pct, SettingField, SettingsCard, slider, toggle, wheel, type RowDef } from "@/components/settings/fields";
import {
  collisionGuard,
  ffbEffects,
  ffbFineTuning,
  ffbFriction,
  ffbInertia,
  ffbOn,
  ffbStrength,
  revLights,
  wheelBrakeCurve,
  wheelSteerFilters,
} from "@/components/settings/defs";
import { focusOnHover } from "../useFocusNav";
import { padPressTracker, suspendMenuNav, useGamepads, type PadState } from "../useMenuNav";
import { RetiredAppNotice } from "../RetiredAppNotice";
import { useFfbBrowserBlock } from "../useFfbBrowserBlock";
import { CAPTURE_TIMEOUT_S, useButtonCapture } from "./button-capture";
import { Hint, LISTENING, LISTENING_ROW, StatusPill, TrackMeter } from "./setup-ui";
import { WheelSupportLine } from "@/components/support/WheelSupportLine";

type CalTarget = "steer" | "throttle" | "brake" | "clutch" | "handbrake";
type PedalTarget = Exclude<CalTarget, "steer">;

const STEER_DETECT = 0.12;

type WheelText = ReturnType<typeof useTranslations<"setup.wheel">>;

/**
 * Guided axis detection: a resting snapshot, then the axis that moves furthest. Steering records the
 * centre and direction; pedals record released and fully-pressed values (so inverted and combined-axis
 * pedals just work).
 */
const AxisCalibrator: React.FC<{
  target: CalTarget;
  exclude: { padId: string; axis: number }[];
  onSteer: (b: AxisBinding) => void;
  onPedal: (target: PedalTarget, b: PedalBinding) => void;
  onCancel: () => void;
}> = ({ target, exclude, onSteer, onPedal, onCancel }) => {
  // rest: waiting for Continue · act: watching for the axis that moves · locked: a pedal's axis found, followed to its
  // peak (Save offered). The locked axis itself stays in a ref: the frame loop updates its peak every frame.
  const [stage, setStage] = useState<"rest" | "act" | "locked">("rest");
  const [meter, setMeter] = useState(0);
  const baseline = useRef<AxisSnapshot | null>(null);
  const locked = useRef<{ padId: string; axis: number; base: number; peak: number } | null>(null);
  // Reports once: a frame can still run after the result, before this calibrator unmounts
  const reported = useRef(false);
  const heldSince = useRef(0);
  const pedalHold = useRef<PedalHold | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const measuring = stage !== "rest";
  // Worded once per step: the meter re-renders this every frame while measuring
  const tx = useTranslations("setup.calibration");
  const text = useMemo(
    () => ({
      prompt: tx(`${target}.${stage === "rest" ? "rest" : "act"}`),
      continue: tx("continue"),
      save: tx("save"),
      cancel: tx("cancel"),
    }),
    [tx, target, stage],
  );

  useEffect(() => {
    if (!measuring) return;
    // The wheel and pedals are moving: neither they nor a pad may drive the menus meanwhile (a stick or LB / RB would
    // move the focus or change the tab, ending this). Esc and a controller's B still cancel.
    const resume = suspendMenuNav();
    const backPressed = padPressTracker([1]);
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onCancelRef.current();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    let raf = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      const pads = connectedPads();
      if (backPressed(pads.filter((p) => p.mapping === "standard")) && !reported.current) {
        onCancelRef.current();
        return;
      }
      const base = baseline.current;
      if (!base || reported.current) return;
      const excluded = (padId: string, axis: number) => exclude.some((e) => e.padId === padId && e.axis === axis);

      if (target === "steer") {
        const best = strongestAxisChange(base, pads, excluded);
        if (!best) return;
        setMeter(Math.min(1, Math.abs(best.delta) / STEER_DETECT));
        if (Math.abs(best.delta) < STEER_DETECT) {
          heldSince.current = 0;
          return;
        }
        if (!heldSince.current) heldSince.current = t;
        if (t - heldSince.current > 250) {
          reported.current = true;
          onSteer({ padId: best.padId, axis: best.axis, center: best.base, invert: best.delta > 0 });
        }
        return;
      }

      // Pedals: lock onto the first axis that clearly moves (or moves a little and holds), follow it to its peak and back
      if (!locked.current) {
        const found = strongestAxisChange(base, pads, excluded);
        const step = pedalLockStep(found, pedalHold.current, t);
        pedalHold.current = step.hold;
        if (found && step.lock) {
          locked.current = { padId: found.padId, axis: found.axis, base: found.base, peak: found.value };
          setStage("locked");
        }
        setMeter(found ? Math.min(1, Math.abs(found.delta) / 1.2) : 0);
        return;
      }
      const l = locked.current;
      const value = findPad(pads, l.padId)?.axes[l.axis] ?? l.base;
      if (Math.abs(value - l.base) > Math.abs(l.peak - l.base)) l.peak = value;
      const peakDelta = Math.abs(l.peak - l.base);
      setMeter(Math.min(1, Math.abs(value - l.base) / Math.max(0.35, peakDelta)));
      if (pedalReleased(l.base, l.peak, value)) {
        reported.current = true;
        onPedal(target, { padId: l.padId, axis: l.axis, idle: l.base, full: l.peak });
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey, { capture: true });
      resume();
    };
  }, [measuring, target, exclude, onSteer, onPedal]);

  return (
    <div role="status" className="flex flex-col gap-2.5 rounded-lc-row border border-lc-info/50 bg-lc-info/8 p-3.5">
      <p className="lc-row-label m-0">{text.prompt}</p>
      {measuring ? (
        <span className="block h-1.5 overflow-hidden rounded-full bg-lc-void">
          <span className="block h-full origin-left rounded-full bg-lc-info" style={{ transform: `scaleX(${meter})` }} />
        </span>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {stage === "rest" ? (
          <Button
            size="sm"
            variant="primary"
            data-nav-default=""
            onClick={() => {
              baseline.current = snapshotAxes(connectedPads());
              locked.current = null;
              heldSince.current = 0;
              pedalHold.current = null;
              setStage("act");
            }}
          >
            {text.continue}
          </Button>
        ) : stage === "locked" && target !== "steer" ? (
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              const l = locked.current;
              if (!l || reported.current) return;
              reported.current = true;
              onPedal(target, { padId: l.padId, axis: l.axis, idle: l.base, full: l.peak });
            }}
          >
            {text.save}
          </Button>
        ) : null}
        <Button size="sm" variant="secondary" onClick={onCancel}>
          {text.cancel}
        </Button>
      </div>
    </div>
  );
};

/** Cars that share a steering lock in the wheel setup: a class in words (`group`, translated) or by its name */
const STEER_LOCK_CLASSES = [
  { group: "formula", models: ["lc26", "lc25", "f12026-car"] },
  // The GT cars turn through different locks
  { name: "GT3", models: ["amg-gt3"] },
  { name: "BMW M6 GT3", models: ["bmw-m6-gt3"] },
  { name: "Mazda MX-5 NE GT4", models: ["mx5-gt4"] },
  { name: "Aston Martin V8 Vantage GTE", models: ["aston-vantage-gte"] },
  { name: "Porsche 911 RSR", models: ["porsche-911-rsr"] },
  { name: "Ferrari 488 GTE Evo", models: ["ferrari-488-gte"] },
  { name: "Nissan GT-R NISMO GT1", models: ["nissan-gtr-gt1"] },
  // The prototypes turn through different locks
  { group: "prototypes", models: ["mtr-496r"] },
  { name: "Pagani Zonda C12R", models: ["zonda-c12r"] },
  { name: "Ligier JS P4", models: ["ligier-jsp4"] },
  { name: "Audi R8 Hypercar", models: ["audi-r8-hit"] },
  { name: "Oreca 07", models: ["oreca-07"] },
  { name: "Vanwall Vandervell 680", models: ["vanwall-680"] },
  { group: "lmdh", models: ["lc-lmdh"] },
  // The classic class's cars turn through different locks
  { name: "JGTC GT500", models: ["nissan-r33-jgtc"] },
  { group: "groupA", models: ["nissan-r32-jtcc"] },
  { group: "group4", models: ["bmw-m1-procar"] },
  { name: "Chaparral 2D", models: ["chaparral-2d", "chaparral-2d-67"] },
  { name: "Porsche 934", models: ["porsche-934-rsr"] },
  { name: "Chevrolet Copa Montana", models: ["copa-montana"] },
  // The two road cars turn through different locks
  { name: "Suzuki Liana", models: ["liana"] },
  { name: "VW Scirocco", models: ["vw-scirocco-gtx"] },
  { name: "CAT04", models: ["cat04"] },
] as const;


function liveSteer(pads: PadState[], w: WheelSettings) {
  if (!w.steer) return null;
  const pad = pads.find((p) => p.id === w.steer!.padId);
  if (!pad) return null;
  const raw = pad.axes[w.steer.axis] ?? w.steer.center;
  const norm = wheelSteerValue(raw, w.steer, w.rotationDeg, w.steerDeadzone);
  const deg = Math.max(-1, Math.min(1, (raw - w.steer.center) * (w.steer.invert ? -1 : 1))) * (w.rotationDeg / 2);
  return { norm, deg };
}

function livePedal(pads: PadState[], b: PedalBinding | null, gamma = 1) {
  if (!b) return null;
  const pad = pads.find((p) => p.id === b.padId);
  return pad ? pedalValue(pad.axes[b.axis] ?? b.idle, b, gamma) : null;
}

/** This page's origin when it is not served from this PC (the bridge only accepts other origins it is told about) */
function useRemoteOrigin(): string | null {
  const [origin, setOrigin] = useState<string | null>(null);
  useEffect(() => {
    const { hostname, origin: o } = window.location;
    setOrigin(hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" ? null : o);
  }, []);
  return origin;
}

/** A status line: a badge for the state and one line of words */
const StatusLine: React.FC<{ tone: BadgeTone; state: string; children: React.ReactNode }> = ({ tone, state, children }) => (
  <p role="status" className="m-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
    <Badge tone={tone} dot size="sm">
      {state}
    </Badge>
    <span className="lc-hint text-lc-fog">{children}</span>
  </p>
);

/** The system this page runs on, as the wheel setup's hints need it (null until mounted: the server cannot tell) */
function useHidPlatform(): HidPlatform | null {
  const [platform, setPlatform] = useState<HidPlatform | null>(null);
  useEffect(() => setPlatform(hidPlatform(navigator.userAgent)), []);
  return platform;
}

/** Whether this page runs in a desktop app that runs the bridge itself (false until it has answered) */
function useAppRunsBridge(): boolean {
  const [inApp, setInApp] = useState(false);
  useEffect(() => {
    let live = true;
    void launcherRunsFfb().then((yes) => {
      if (live) setInApp(yes);
    });
    return () => {
      live = false;
    };
  }, []);
  return inApp;
}

const LINK = "text-lc-chalk underline decoration-lc-keyline underline-offset-2 hover:decoration-lc-chalk";
const linkTo = (href: string) => {
  const LinkChunks = (chunks: React.ReactNode) => (
    <a href={href} target="_blank" rel="noopener" onPointerEnter={focusOnHover} className={LINK}>
      {chunks}
    </a>
  );
  return LinkChunks;
};

/** How to start the bridge on Windows: the desktop app, or Node.js, the project and the lines for the player's terminal */
function BridgeSteps({ origin }: { origin: string | null }) {
  const tx = useTranslations("setup.bridge");
  const [open, setOpen] = useState(false);
  const [shell, setShell] = useState<BridgeShell>(() => defaultBridgeShell(true));
  const shells: Record<BridgeShell, string> = { powershell: tx("shellPowerShell"), cmd: tx("shellCmd"), unix: tx("shellUnix") };
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="lc-hint m-0 text-lc-fog">{tx.rich("desktopApp", { link: linkTo("/download") })}</p>
      <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? tx("stepsHide") : tx("stepsShow")}
      </Button>
      {open ? (
        <ol className="lc-hint m-0 flex w-full list-decimal flex-col gap-1.5 ps-5 text-lc-fog">
          <li>{tx.rich("stepNode", { link: linkTo(NODE_DOWNLOAD_URL) })}</li>
          <li>{tx.rich("stepProject", { link: linkTo(PROJECT_ZIP_URL) })}</li>
          <li>{tx("stepTerminal")}</li>
          <li>
            <div className="flex flex-col items-start gap-1.5">
              {tx("stepRun")}
              <Segmented
                size="sm"
                aria-label={tx("shell")}
                options={BRIDGE_SHELLS.map((id) => ({ id, label: shells[id] }))}
                value={shell}
                onChange={setShell}
              />
              <CopyCommands commands={bridgeCommands(shell, origin)} />
            </div>
          </li>
        </ol>
      ) : null}
    </div>
  );
}

/** Where the force feedback bridge stands, and how to start it when it is not running */
function FfbBridgeStatus({ status }: { status: FfbStatus }) {
  const tx = useTranslations("setup.bridge");
  const tf = useTranslations("setup.forces");
  const tc = useTranslations("settings.screen.categories");
  const remoteOrigin = useRemoteOrigin();
  const platform = useHidPlatform();
  const inApp = useAppRunsBridge();
  const cmd = (chunks: React.ReactNode) => <code className="lc-mono break-all text-lc-chalk">{chunks}</code>;
  if (status.connection === "replaced") {
    return <StatusLine tone="warn" state={tx("takenOver")}>{tx("takenOverLine")}</StatusLine>;
  }
  // The bridge drives a wheel on Windows, and `npm run ffb` an RS50 / G PRO on macOS (#280): elsewhere (the desktop
  // app's own bridge on a Mac included), how to start it is no help
  const appBridge = inApp || status.host === "launcher";
  if (platform !== null && !bridgeDrivesWheel(platform, appBridge) && (status.connection === "unreachable" || status.code === "telemetryOnly")) {
    return <StatusLine tone="warn" state={tx("off")}>{tx("offLineNotWindows")}</StatusLine>;
  }
  if (status.connection === "unreachable") {
    if (inApp) return <StatusLine tone="warn" state={tx("off")}>{tx("appOff")}</StatusLine>;
    return (
      <div className="flex flex-col gap-2">
        {/* The page's origin goes in the lines to copy below, written for the player's shell */}
        <StatusLine tone="warn" state={tx("off")}>{tx.rich("offLine", { command: "npm run ffb", cmd })}</StatusLine>
        <BridgeSteps origin={remoteOrigin} />
      </div>
    );
  }
  if (status.connection !== "connected") return <StatusLine tone="neutral" state={tx("looking")}>{tx("lookingLine")}</StatusLine>;
  const driving = (device: string) =>
    status.host === "launcher" ? tx("drivingApp", { device }) : tx("driving", { device });
  switch (status.code) {
    case "driving":
      return status.device ? <StatusLine tone="good" state={tx("connected")}>{driving(status.device)}</StatusLine> : null;
    case "waiting":
      return <StatusLine tone="neutral" state={tx("bridge")}>{tx("waiting")}</StatusLine>;
    case "opening":
      return <StatusLine tone="neutral" state={tx("bridge")}>{tx("opening")}</StatusLine>;
    case "busy":
      return (
        <StatusLine tone="warn" state={tx("busy")}>
          {tx("busyLine", { path: `${tc("ffb")} › ${tf("connection")} › ${tf("browserConnection")}` })}
        </StatusLine>
      );
    case "noWheel":
    case "refused":
    case "lost":
      return <StatusLine tone="warn" state={tx("bridge")}>{tx(status.code)}</StatusLine>;
    case "telemetryOnly":
      return <StatusLine tone="warn" state={tx("bridge")}>{tx.rich("telemetryOnly", { flag: "--telemetry-only", cmd })}</StatusLine>;
    case "stopped":
      return <StatusLine tone="warn" state={tx("bridge")}>{tx("stopped", { reason: status.error ?? "" })}</StatusLine>;
    default:
      break;
  }
  // A bridge too old to send a code: its own English words
  if (status.error) return <StatusLine tone="warn" state={tx("bridge")}>{status.error}</StatusLine>;
  if (status.device) return <StatusLine tone="good" state={tx("connected")}>{driving(status.device)}</StatusLine>;
  return <StatusLine tone="neutral" state={tx("bridge")}>{tx("waiting")}</StatusLine>;
}

const SUPPORT_TONE: Record<SupportLevel, BadgeTone> = { tested: "good", expected: "neutral", unknown: "warn", no: "bad" };

/** What has been driven, and what each wheel family can expect from the two force feedback paths */
export function SupportedWheels() {
  const tx = useTranslations("setup.supportedWheels");
  const [open, setOpen] = useState(false);
  return (
    <SettingsCard title={tx("title")} description={tx("description", { summary: WHEEL_SUPPORT_SUMMARY })} advanced>
      <div className="flex">
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? tx("hide") : tx("show")}
        </Button>
      </div>
      {open ? (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {WHEEL_SUPPORT.map((row) => (
            <li key={row.wheel} className="flex flex-col gap-1.5 border-t border-lc-line pt-2.5">
              <span className="lc-row-label">{row.wheel}</span>
              <span className="flex flex-wrap gap-2">
                <Badge tone={SUPPORT_TONE[row.webHid]} size="sm">{tx("browser", { level: SUPPORT_LABEL[row.webHid] })}</Badge>
                <Badge tone={SUPPORT_TONE[row.bridge]} size="sm">{tx("bridge", { level: SUPPORT_LABEL[row.bridge] })}</Badge>
              </span>
              <Hint>{row.note}</Hint>
            </li>
          ))}
        </ul>
      ) : null}
    </SettingsCard>
  );
}

const connectHidWheel = () => {
  // requestDevice must run inside the click itself (it needs the click's user activation)
  void webHidFfb.connect();
};

/** Terminal lines to copy: shown in full (selectable by hand where the clipboard is refused), with a Copy button */
function CopyCommands({ commands }: { commands: string }) {
  const tx = useTranslations("setup.browserFfb");
  const tc = useTranslations("setup.diagnostics");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(id);
  }, [copied]);
  const copy = () => {
    navigator.clipboard.writeText(commands).then(
      () => setCopied(true),
      () => {
        // Refused: the lines stay on screen to select by hand
      }
    );
  };
  return (
    <div className="flex w-full flex-col items-start gap-1.5">
      <pre
        dir="ltr"
        className="lc-mono m-0 w-full overflow-x-auto whitespace-pre rounded-lc-nub border border-lc-line bg-lc-well p-2 text-lc-micro leading-snug text-lc-chalk select-all"
      >
        {commands}
      </pre>
      <Button size="sm" variant="ghost" onClick={copy}>
        <span aria-live="polite">{copied ? tc("copied") : tx("copyCommands")}</span>
      </Button>
    </div>
  );
}

/**
 * Copies the WebHID driver's diagnostics for a bug report. Where the clipboard is refused, the text is shown to copy
 * by hand.
 */
function CopyHidDiagnostics() {
  const tx = useTranslations("setup.diagnostics");
  const [state, setState] = useState<{ kind: "idle" | "busy" | "copied" } | { kind: "failed"; report: string }>({ kind: "idle" });
  // The awaits below can outlive this button (WebHID switched off, the tab left)
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (state.kind !== "copied") return;
    const t = setTimeout(() => setState({ kind: "idle" }), 2500);
    return () => clearTimeout(t);
  }, [state]);
  const copy = async () => {
    setState({ kind: "busy" });
    let report: string;
    try {
      report = await diagnoseWheelFfb();
    } catch (e) {
      // The report goes into a bug report: it stays in English
      report = `LibreCorsa WebHID diagnostics failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (!alive.current) return;
    try {
      await navigator.clipboard.writeText(report);
      if (alive.current) setState({ kind: "copied" });
    } catch {
      if (alive.current) setState({ kind: "failed", report });
    }
  };
  return (
    <>
      <Button size="sm" variant="ghost" loading={state.kind === "busy"} onClick={() => void copy()}>
        <span aria-live="polite">{state.kind === "copied" ? tx("copied") : tx("copy")}</span>
      </Button>
      {state.kind === "failed" ? (
        <div className="flex w-full flex-col gap-1">
          <Hint>{tx("refused")}</Hint>
          <textarea
            readOnly
            value={state.report}
            rows={8}
            aria-label={tx("text")}
            onFocus={(e) => e.currentTarget.select()}
            className="lc-mono w-full resize-y rounded-lc-nub border border-lc-line bg-lc-well p-2 text-lc-micro leading-snug text-lc-fog"
          />
        </div>
      ) : null}
    </>
  );
}

/** Where the browser's own force feedback driver stands: pairing, the wheel it drives, or why it stopped */
function HidFfbStatusLine({ status, on }: { status: WebHidFfbStatus; on: boolean }) {
  const tx = useTranslations("setup.browserFfb");
  const platform = useHidPlatform();
  const fatal = isFatalHidStatus(status);
  if (!on && !fatal) return null;
  const browserUnsupported = status.state === "unsupported" && status.device === null;
  // Linux keeps the browser from the wheel until a udev rule allows it (#280)
  const linuxVendor = fatal && platform === "linux" && isHidOpenRefusal(status.message) ? webHidFfb.lastVendorId() : null;
  const line =
    linuxVendor !== null ? (
      <div className="flex w-full flex-col items-start gap-2">
        <StatusLine tone="bad" state={tx("stopped")}>
          {status.device ? tx("linuxAccessDevice", { device: status.device }) : tx("linuxAccess")}
        </StatusLine>
        <CopyCommands commands={udevCommands(linuxVendor)} />
      </div>
    ) : status.state === "ready" ? (
      <StatusLine tone="good" state={tx("connected")}>
        {status.device !== null ? tx("driving", { device: status.device }) : tx("drivingWheel")}
      </StatusLine>
    ) : status.state === "connecting" ? (
      <StatusLine tone="neutral" state={tx("connecting")}>
        {status.device ? tx("connectingTo", { device: status.device }) : tx("connectingLine")}
      </StatusLine>
    ) : fatal ? (
      <StatusLine tone="bad" state={tx("stopped")}>
        {status.device
          ? tx("stoppedDevice", { device: status.device, reason: status.message ?? tx("failed") })
          : tx("stoppedLine", { reason: status.message ?? tx("failed") })}
        {/* The stop is this visit's only: the saved switch stays as the player set it (playtest 4 Dec 2026, #3a) */}
        {on ? <> {tx("stoppedForNow")}</> : null}
      </StatusLine>
    ) : (
      <StatusLine tone="warn" state={tx("notPaired")}>
        {/* The driver's own messages are English: the ones it gives while unpaired are said in the player's language */}
        {status.message === null || status.message === PAIR_MESSAGE
          ? tx("notPairedLine")
          : status.message === NONE_SELECTED_MESSAGE
            ? tx("noneSelected")
            : status.message === DISCONNECTED_MESSAGE
              ? tx("disconnected")
              : status.message}
      </StatusLine>
    );
  const canConnect = !browserUnsupported && status.state !== "ready" && status.state !== "connecting";
  return (
    <div className="flex flex-col items-start gap-2 py-1">
      {line}
      <div className="flex flex-wrap items-center gap-2">
        {on && canConnect ? (
          <Button size="sm" variant="primary" onClick={connectHidWheel}>
            {tx("connect")}
          </Button>
        ) : null}
        {browserUnsupported ? null : <CopyHidDiagnostics />}
      </div>
    </div>
  );
}

/**
 * What the wheel setup is waiting on: nothing, an axis being calibrated (`all`: steering, throttle then brake in one
 * go), or a button press to bind. One at a time, so a rim button pressed during a calibration is never bound.
 */
type WheelMode =
  | { kind: "idle" }
  | { kind: "calibrating"; target: CalTarget; all: boolean }
  | { kind: "capturing"; action: PadAction };
const IDLE: WheelMode = { kind: "idle" };

const wheelTypeRow = (tx: WheelText) => choice("tiles", {
  id: "wheelType",
  label: tx("type"),
  columns: 2,
  options: [
    { id: "direct_drive", label: tx("directDrive"), detail: tx("directDriveDetail") },
    { id: "belt_gear", label: tx("beltGear"), detail: tx("beltGearDetail") },
  ],
  read: (env) => env.settings.wheel.type,
  // A type brings its own filter and dead zone, and its rotation unless the player set one (#11)
  write: (env, id) => env.update((s) => ({ ...s, wheel: { ...s.wheel, ...wheelTypePatch(s.wheel, id as WheelType) } })),
  initial: () => DEFAULT_PLAYER_SETTINGS.wheel.type,
});

/** Steering lock per car class: the real car's lock, or a smaller one for a quicker rack (advanced) */
const steerLockRows = (tx: WheelText): RowDef[] => STEER_LOCK_CLASSES.map((c) => {
  const real = CAR_WHEEL_LOCKS_DEG[c.models[0]];
  return slider({
    id: `lock-${c.models[0]}`,
    label: tx("steerLock", { cars: "group" in c ? tx(`lockClass.${c.group}`) : c.name }),
    hint: tx("steerLockHint"),
    advanced: true,
    min: STEER_LOCK_MIN_DEG,
    max: real,
    step: 20,
    format: (v) => (v >= real ? tx("steerLockReal", { deg: Math.round(v) }) : `${Math.round(v)}°`),
    read: (env) => {
      const own = env.settings.wheel.steerLockPerCar?.[c.models[0]];
      return typeof own === "number" && own < real ? own : real;
    },
    write: (env, v) =>
      env.update((s) => {
        const next = { ...s.wheel.steerLockPerCar };
        for (const m of c.models) {
          if (v >= real) delete next[m];
          else next[m] = v;
        }
        return { ...s, wheel: { ...s.wheel, steerLockPerCar: next } };
      }),
    initial: () => real,
  });
});

/** Settings > Controls > Wheel, and the wheel half of first-run setup: type, calibration, rotation, buttons */
export function WheelSetup({ first }: { first?: boolean }) {
  const env = useSettingsEnv();
  const { settings, update } = env;
  const tx = useTranslations("setup.wheel");
  const tp = useTranslations("setup.pedals");
  const tb = useTranslations("setup.wheelButtons");
  const rows = useMemo(() => ({ wheelType: wheelTypeRow(tx), steerLock: steerLockRows(tx) }), [tx]);
  const pads = useGamepads();
  const w = settings.wheel;
  const [mode, setModeState] = useState<WheelMode>(IDLE);
  // "Btn 3 moved from Pause menu" / "D-pad ↑ moved from MFD value +": a button taken from another action says so
  const [buttonNotice, setButtonNotice] = useState<{ binding: ButtonBinding; from: PadAction } | null>(null);
  // A gear paddle pressed while binding Neutral: it stays on its gear, and the capture says so and keeps listening
  const [paddleRefused, setPaddleRefused] = useState(false);
  // Read by the calibrator and capture callbacks, which a late frame can still call after the mode has moved on
  const modeRef = useRef(mode);
  const setMode = useCallback((next: WheelMode) => {
    modeRef.current = next;
    setModeState(next);
  }, []);
  const calibrating = mode.kind === "calibrating" ? mode.target : null;
  const capturing = mode.kind === "capturing" ? mode.action : null;
  const [customRotation, setCustomRotation] = useState(false);
  // What each row says while no wheel is there (the card says the rest once)
  const noWheel = pads.length === 0 ? tx("needsWheel") : null;

  const setWheel = useCallback(
    (patch: Partial<WheelSettings>) => update((s) => ({ ...s, wheel: { ...s.wheel, ...patch } })),
    [update],
  );
  /** Binds steering or a pedal: the input set up turns from the keyboard to the wheel with it (#276) */
  const bindWheel = useCallback(
    (patch: Partial<WheelSettings>) => update((s) => ({ ...s, device: inputWithWheel(s.device), wheel: { ...s.wheel, ...patch } })),
    [update],
  );

  // A recognised wheel base with no steering bound yet: bind its first axis and the type's defaults (calibrate to refine)
  useEffect(() => {
    if (w.steer || pads.length === 0) return;
    const patch = autoConfigureWheel(connectedPads(), w);
    if (patch) bindWheel(patch);
  }, [pads.length, w, bindWheel]);

  const onSteer = useCallback(
    (steer: AxisBinding) => {
      const m = modeRef.current;
      if (m.kind !== "calibrating" || m.target !== "steer") return;
      bindWheel({ steer });
      setMode(m.all ? { kind: "calibrating", target: "throttle", all: true } : IDLE);
    },
    [bindWheel, setMode],
  );
  const onPedal = useCallback(
    (target: PedalTarget, b: PedalBinding) => {
      // The result belongs to the calibrator that measured it: a late frame from the throttle step must never land on
      // the brake once the setup has moved on (that bound both pedals to the throttle's axis)
      const m = modeRef.current;
      if (m.kind !== "calibrating" || m.target !== target) return;
      if (target === "throttle") {
        bindWheel({ throttle: b });
        setMode(m.all ? { kind: "calibrating", target: "brake", all: true } : IDLE);
        return;
      }
      // The clutch and the handbrake are not part of Calibrate all: a pedal set may have neither
      bindWheel(target === "clutch" ? { clutch: b } : target === "handbrake" ? { handbrake: b } : { brake: b });
      setMode(IDLE);
    },
    [bindWheel, setMode],
  );
  const onCancelCal = useCallback(() => {
    if (modeRef.current.kind === "calibrating") setMode(IDLE);
  }, [setMode]);

  const onButton = useCallback(
    (b: ButtonBinding) => {
      const m = modeRef.current;
      if (m.kind !== "capturing") return;
      const result = captureWheelButton(w.buttons, m.action, b);
      if (result.kind === "paddleForNeutral") {
        setPaddleRefused(true);
        return;
      }
      setPaddleRefused(false);
      setButtonNotice(result.movedFrom ? { binding: b, from: result.movedFrom } : null);
      update((s) => {
        const again = captureWheelButton(s.wheel.buttons, m.action, b);
        return again.kind === "bound" ? { ...s, wheel: { ...s.wheel, buttons: again.buttons } } : s;
      });
      setMode(IDLE);
    },
    [update, setMode, w.buttons],
  );
  const onCancelCapture = useCallback(() => {
    if (modeRef.current.kind === "capturing") setMode(IDLE);
    setPaddleRefused(false);
  }, [setMode]);
  // A button box's D-pad or joystick the browser reports as an axis binds too; the steering and the pedals never do
  const boundAxes = useMemo(
    () => [w.steer, w.throttle, w.brake, w.clutch, w.handbrake].filter((b): b is AxisBinding | PedalBinding => Boolean(b)),
    [w.steer, w.throttle, w.brake, w.clutch, w.handbrake],
  );
  const captureAxes = useMemo(
    () => ({ exclude: (padId: string, axis: number) => boundAxes.some((b) => b.padId === padId && b.axis === axis) }),
    [boundAxes],
  );
  useButtonCapture(capturing, onButton, onCancelCapture, { axes: captureAxes });

  // Axes already taken, so the next calibration ignores them
  const excludeFor = useCallback(
    (target: CalTarget) =>
      [
        target !== "steer" ? w.steer : null,
        target !== "throttle" ? w.throttle : null,
        target !== "brake" ? w.brake : null,
        target !== "clutch" ? w.clutch : null,
        target !== "handbrake" ? w.handbrake : null,
      ]
        .filter((b): b is AxisBinding | PedalBinding => Boolean(b))
        .map((b) => ({ padId: b.padId, axis: b.axis })),
    [w.steer, w.throttle, w.brake, w.clutch, w.handbrake],
  );
  const exclude = React.useMemo(() => (calibrating ? excludeFor(calibrating) : []), [calibrating, excludeFor]);

  const steer = liveSteer(pads, w);
  const throttle = livePedal(pads, w.throttle);
  const brake = livePedal(pads, w.brake, w.brakeGamma);
  const clutch = livePedal(pads, w.clutch);
  const handbrake = livePedal(pads, w.handbrake);

  const calRow = (
    target: CalTarget,
    label: string,
    bound: AxisBinding | PedalBinding | null,
    live: React.ReactNode,
    nav?: boolean,
    opts: { unboundHint?: string; extra?: React.ReactNode } = {},
  ) => (
    <div className="flex flex-col gap-2">
      <SettingRow
        label={label}
        hint={bound ? tx("axisBound", { device: padDisplayName(bound.padId), axis: bound.axis }) : (opts.unboundHint ?? tx("notCalibrated"))}
        disabled={noWheel !== null}
        disabledReason={noWheel ?? undefined}
      >
        <Button
          size="sm"
          variant="secondary"
          className={calibrating === target ? LISTENING : undefined}
          data-nav-default={nav ? "" : undefined}
          disabledReason={noWheel ?? undefined}
          disabled={capturing !== null || (calibrating !== null && calibrating !== target)}
          onClick={() => setMode(calibrating === target ? IDLE : { kind: "calibrating", target, all: false })}
        >
          {calibrating === target ? tx("calibrating") : bound ? tx("recalibrate") : tx("calibrate")}
        </Button>
        {opts.extra}
      </SettingRow>
      {calibrating === target ? (
        <AxisCalibrator key={target} target={target} exclude={exclude} onSteer={onSteer} onPedal={onPedal} onCancel={onCancelCal} />
      ) : bound && live ? (
        <div className="px-2 pb-1">{live}</div>
      ) : null}
    </div>
  );

  const presetRotation = (WHEEL_ROTATION_PRESETS as readonly number[]).includes(w.rotationDeg);
  const customActive = customRotation || !presetRotation;
  const anyButton = PAD_ACTIONS.some(({ id }) => w.buttons[id]);
  // The steering device, or any wheel plugged in, still on the id it shows before its driver switches it (#337)
  const startupWheel = (w.steer ? wheelNotInOwnMode(w.steer.padId) : null) ?? pads.map((p) => wheelNotInOwnMode(p.id)).find((m) => m !== null) ?? null;

  return (
    <>
      <SettingsCard
        title={tx("title")}
        description={
          pads.length === 0
            ? tx("noWheel")
            : !w.throttle || !w.brake
              ? tx("pedalsNotCalibrated")
              : undefined
        }
        rows={[rows.wheelType]}
        first={first}
        extraReset={{
          changed: w.rotationDeg !== DEFAULT_PLAYER_SETTINGS.wheel.rotationDeg,
          reset: () => setWheel({ rotationDeg: DEFAULT_PLAYER_SETTINGS.wheel.rotationDeg }),
        }}
      >
        <SettingRow label={tx("allAxes")} hint={tx("allAxesHint")} disabled={noWheel !== null} disabledReason={noWheel ?? undefined}>
          <Button
            size="sm"
            variant="secondary"
            disabledReason={noWheel ?? undefined}
            disabled={mode.kind !== "idle"}
            onClick={() => setMode({ kind: "calibrating", target: "steer", all: true })}
          >
            {tx("calibrateAll")}
          </Button>
        </SettingRow>
        {startupWheel ? (
          <div className="px-2 pb-1" data-wheel-mode={startupWheel.mode}>
            <StatusLine tone="warn" state={tx("startupMode")}>
              {tx("startupModeLine", { device: startupWheel.name })}
            </StatusLine>
          </div>
        ) : null}
        {calRow(
          "steer",
          tx("steering"),
          w.steer,
          steer ? (
            <TrackMeter compact centered label={tx("steeringMeter")} value={steer.norm} color="var(--color-lc-info)" detail={`${steer.deg >= 0 ? "" : "-"}${Math.abs(Math.round(steer.deg))}°`} />
          ) : null,
        )}
        <SettingRow
          label={tx("rotation")}
          hint={tx("rotationHint", { f1: CAR_WHEEL_LOCKS_DEG.lc26, gt3: CAR_WHEEL_LOCKS_DEG["amg-gt3"], road: CAR_WHEEL_LOCKS_DEG.liana })}
          changed={w.rotationDeg !== DEFAULT_PLAYER_SETTINGS.wheel.rotationDeg}
          onReset={() => {
            setCustomRotation(false);
            setWheel({ rotationDeg: DEFAULT_PLAYER_SETTINGS.wheel.rotationDeg });
          }}
          stacked
        >
          <ChoiceRotation
            value={customActive ? "custom" : String(w.rotationDeg)}
            onChange={(id) => {
              if (id === "custom") return setCustomRotation(true);
              setCustomRotation(false);
              setWheel({ rotationDeg: Number(id) });
            }}
          />
        </SettingRow>
        {customActive ? (
          <SettingRow label={tx("customRotation")} hint={tx("customRotationHint")} stacked>
            <div className="flex w-full flex-wrap items-end gap-3">
              {/* One degree a step (held: ten); the field takes the exact number from the wheel's own software */}
              <Slider
                value={w.rotationDeg}
                min={ROTATION_MIN_DEG}
                max={ROTATION_MAX_DEG}
                step={1}
                bigStep={10}
                format={(v) => `${Math.round(v)}°`}
                onChange={(v) => setWheel({ rotationDeg: v })}
              />
              <RotationField value={w.rotationDeg} onCommit={(v) => setWheel({ rotationDeg: v })} />
            </div>
          </SettingRow>
        ) : null}
      </SettingsCard>

      <SettingsCard title={tp("title")}>
        {calRow("throttle", tp("throttle"), w.throttle, throttle !== null ? <TrackMeter compact label={tp("throttleMeter")} value={throttle} color="var(--lc-sem-throttle)" /> : null)}
        {calRow("brake", tp("brake"), w.brake, brake !== null ? <TrackMeter compact label={tp("brakeMeter")} value={brake} color="var(--lc-sem-brake)" /> : null)}
        {calRow(
          "clutch",
          tp("clutch"),
          w.clutch,
          clutch !== null ? <TrackMeter compact label={tp("clutchMeter")} value={clutch} color="var(--color-lc-azure)" /> : null,
          false,
          {
            unboundHint: tp("clutchOptional"),
            extra: w.clutch ? (
              <Button size="sm" variant="ghost" disabled={calibrating !== null || capturing !== null} onClick={() => setWheel({ clutch: null })}>
                {tp("remove")}
              </Button>
            ) : null,
          },
        )}
        {/* A handbrake on an axis (a USB handbrake); one on a button binds under Buttons */}
        {calRow(
          "handbrake",
          tp("handbrake"),
          w.handbrake,
          handbrake !== null ? <TrackMeter compact label={tp("handbrakeMeter")} value={handbrake} color="var(--lc-sem-brake)" /> : null,
          false,
          {
            unboundHint: tp("handbrakeOptional"),
            extra: w.handbrake ? (
              <Button size="sm" variant="ghost" disabled={calibrating !== null || capturing !== null} onClick={() => setWheel({ handbrake: null })}>
                {tp("remove")}
              </Button>
            ) : null,
          },
        )}
        <SettingField def={wheelBrakeCurve} />
        {/* Once ever, with the wheel and pedals set up: a line about supporting the game */}
        <WheelSupportLine ready={pads.length > 0 && Boolean(w.steer && w.throttle && w.brake)} />
      </SettingsCard>

      <SettingsCard title={tx("steeringFilters")} rows={[...rows.steerLock, ...wheelSteerFilters]} />

      <SettingsCard
        title={tb("title")}
        description={tb("description")}
        extraReset={{ changed: anyButton, reset: () => setWheel({ buttons: emptyWheelButtons() }) }}
        resetWhat={tb("resetWhat")}
      >
        <div className="grid gap-x-8 gap-y-1 xl:grid-cols-2">
        {PAD_ACTIONS.map(({ id, label }) => {
          const listening = capturing === id;
          const b = w.buttons[id];
          return (
            <SettingRow
              key={id}
              label={label}
              // Listening, the row says what it waits for (a live hint), instead of a box appearing under the table
              hint={
                listening
                  ? capturing === "neutral" && paddleRefused
                    ? tb("paddleForNeutral")
                    : tb("capturing", { seconds: CAPTURE_TIMEOUT_S })
                  : id === "neutral" && !b
                    ? tb("neutralPaddles")
                    : undefined
              }
              hintLive="polite"
              className={listening ? LISTENING_ROW : undefined}
              disabled={noWheel !== null && !b}
              disabledReason={noWheel !== null && !b ? noWheel : undefined}
            >
              <Button
                size="sm"
                variant={listening ? "primary" : "secondary"}
                className={listening ? `min-w-28 ${LISTENING}` : "min-w-28"}
                disabledReason={noWheel ?? undefined}
                disabled={calibrating !== null}
                aria-label={
                  listening
                    ? tb("pressFor", { action: label })
                    : b
                      ? b.hat
                        ? tb("boundHatAria", { action: label, dir: HAT_ARROW[b.hat.dir] })
                        : b.axisPress
                          ? tb("boundAxisAria", { action: label, axis: b.axisPress.axis, value: axisPressValue(b.axisPress.value) })
                          : tb("boundAria", { action: label, button: b.button })
                      : tb("unboundAria", { action: label })
                }
                onClick={() => setMode(listening ? IDLE : { kind: "capturing", action: id })}
              >
                {listening
                  ? tb("pressButton")
                  : b
                    ? b.hat
                      ? tb("boundHat", { dir: HAT_ARROW[b.hat.dir] })
                      : b.axisPress
                        ? tb("boundAxis", { axis: b.axisPress.axis, value: axisPressValue(b.axisPress.value) })
                        : tb("bound", { button: b.button })
                    : tb("add")}
              </Button>
              {b && !listening ? (
                <IconButton
                  size="sm"
                  variant="ghost"
                  disabled={calibrating !== null}
                  aria-label={
                    b.hat
                      ? tb("unbindHat", { dir: HAT_ARROW[b.hat.dir], action: label })
                      : b.axisPress
                        ? tb("unbindAxis", { axis: b.axisPress.axis, value: axisPressValue(b.axisPress.value), action: label })
                        : tb("unbind", { button: b.button, action: label })
                  }
                  icon={<Icon name="close" />}
                  onClick={() => {
                    setButtonNotice(null);
                    update((s) => ({ ...s, wheel: { ...s.wheel, buttons: clearWheelButton(s.wheel.buttons, id) } }));
                  }}
                />
              ) : null}
            </SettingRow>
          );
        })}
        </div>
        {!capturing && buttonNotice ? (
          <div className="pt-2">
            <StatusPill>
              {buttonNotice.binding.hat
                ? tb("movedHat", {
                    dir: HAT_ARROW[buttonNotice.binding.hat.dir],
                    action: PAD_ACTIONS.find((a) => a.id === buttonNotice.from)?.label ?? buttonNotice.from,
                  })
                : buttonNotice.binding.axisPress
                  ? tb("movedAxis", {
                      axis: buttonNotice.binding.axisPress.axis,
                      value: axisPressValue(buttonNotice.binding.axisPress.value),
                      action: PAD_ACTIONS.find((a) => a.id === buttonNotice.from)?.label ?? buttonNotice.from,
                    })
                  : tb("moved", {
                    button: buttonNotice.binding.button,
                    action: PAD_ACTIONS.find((a) => a.id === buttonNotice.from)?.label ?? buttonNotice.from,
                  })}
            </StatusPill>
          </div>
        ) : null}
      </SettingsCard>
    </>
  );
}

/** An axis position as the button reads it: "+0.43", "−1.00" */
const axisPressValue = (v: number) => `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(2)}`;

/** The exact rotation, typed in: kept on Enter or on leaving the field, whole degrees in range (#11) */
function RotationField({ value, onCommit }: { value: number; onCommit: (deg: number) => void }) {
  const tx = useTranslations("setup.wheel");
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const deg = parseRotation(draft);
    if (deg !== null && deg !== value) onCommit(deg);
    setDraft(null);
  };
  return (
    <TextField
      label={tx("rotationExact")}
      className="w-32"
      inputMode="numeric"
      value={draft ?? String(value)}
      onChange={setDraft}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
      trailing={<span className="lc-data text-lc-ui-sm text-lc-slate">°</span>}
    />
  );
}

function ChoiceRotation({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const tx = useTranslations("setup.wheel");
  const options = useMemo(
    () => [...WHEEL_ROTATION_PRESETS.map((d) => ({ id: String(d), label: `${d}°` })), { id: "custom", label: tx("rotationCustom") }],
    [tx],
  );
  // Segmented: a cheap setting, it changes as the cursor moves
  return <Segmented size="sm" options={options} value={value} onChange={onChange} aria-label={tx("rotation")} />;
}

const needsFfb = (env: SettingsEnv) => (env.settings.wheel.ffbEnabled ? null : t("setup.forces.needsFfb"));
const withFfb = (row: RowDef): RowDef => ({ ...row, off: (env) => needsFfb(env) ?? row.off?.(env) ?? null });
/**
 * The Forces card says once, under its title, that its rows need force feedback on: there each row is greyed out but
 * keeps its own hint (an empty reason disables the row without replacing the hint), so the line is not repeated.
 */
const offQuietly = (env: SettingsEnv) => (env.settings.wheel.ffbEnabled ? null : "");
const inForces = (row: RowDef): RowDef => ({ ...row, off: (env) => offQuietly(env) ?? row.off?.(env) ?? null });

const invertRow = (label: string, hint: string) => toggle({
  id: "ffbInvert",
  label,
  hint,
  off: offQuietly,
  ...wheel("ffbInvert"),
});

/** The browser's own force feedback driver (WebHID): switching it on pairs the wheel inside the click */
function useHidRow(): RowDef {
  const tx = useTranslations("setup.forces");
  const hid = useSyncExternalStore(webHidFfb.subscribe, webHidFfb.getStatus, webHidFfb.getStatus);
  const unsupported = hid.state === "unsupported" && hid.device === null;
  return toggle({
    id: "hidFfb",
    label: tx("browserConnection"),
    hint: tx("browserConnectionHint"),
    advanced: true,
    off: (env) => needsFfb(env) ?? (unsupported ? (hid.message ?? tx("browserCantTalk")) : null),
    read: (env) => env.settings.wheel.hidFfb && !unsupported,
    write: (env, on) => {
      if (on) connectHidWheel();
      env.update((s) => ({ ...s, wheel: { ...s.wheel, hidFfb: on } }));
    },
    initial: () => DEFAULT_PLAYER_SETTINGS.wheel.hidFfb,
  });
}

/**
 * The cars with their own strength from the force meter (bug F01): shown beside Strength, each one clearable. The car
 * being driven comes first: Strength and Minimum force above edit its own values, and Use global puts it back on theirs
 */
function PerCarStrength() {
  const env = useSettingsEnv();
  const tx = useTranslations("setup.perCar");
  const list = Object.entries(env.settings.wheel.ffbPerCar ?? {})
    .flatMap(([v, own]) => (own ? [[v, own] as const] : []))
    .sort(([a], [b]) => Number(b === env.vehicleModel) - Number(a === env.vehicleModel));
  const clear = (vehicle?: string) =>
    env.update((s) => {
      if (!vehicle) return { ...s, wheel: { ...s.wheel, ffbPerCar: {} } };
      const next = { ...s.wheel.ffbPerCar };
      delete next[vehicle];
      return { ...s, wheel: { ...s.wheel, ffbPerCar: next } };
    });
  if (list.length === 0) {
    return (
      <SettingRow label={tx("label")} hint={tx("noneHint")}>
        <span className="lc-hint">{tx("none")}</span>
      </SettingRow>
    );
  }
  return (
    <>
      {list.map(([vehicle, own]) => {
        const thisCar = vehicle === env.vehicleModel;
        return (
          <SettingRow
            key={vehicle}
            label={tx("carLabel", { car: env.vehicleLabel?.(vehicle) ?? vehicle })}
            hint={tx(thisCar ? "hintEditing" : "hint", { strength: pct(own.gain), minForce: pct(own.minForce) })}
          >
            <Button size="sm" variant="secondary" onClick={() => clear(vehicle)}>
              {tx(thisCar ? "useGlobal" : "clear")}
            </Button>
          </SettingRow>
        );
      })}
      {list.length > 1 ? (
        <SettingRow label={tx("clearAllLabel")}>
          <Button size="sm" variant="secondary" onClick={() => clear()}>
            {tx("clearAll")}
          </Button>
        </SettingRow>
      ) : null}
    </>
  );
}

/**
 * First-run setup's wheel step, above everything else: the one click browser force feedback needs. Inside the force
 * feedback card it was missed, and players finished setup and drove whole sessions without force feedback. Shown
 * while browser force feedback is wanted, a wheel is there and none is paired.
 */
function PairWheelCard() {
  const tx = useTranslations("setup.browserFfb");
  const w = useSettingsEnv().settings.wheel;
  const hid = useSyncExternalStore(webHidFfb.subscribe, webHidFfb.getStatus, webHidFfb.getStatus);
  const bridge = useSyncExternalStore(wheelFfb.subscribe, wheelFfb.getStatus, wheelFfb.getStatus);
  const browserUnsupported = hid.state === "unsupported" && hid.device === null;
  // The native bridge already drives the wheel: nothing to pair
  const bridgeDriving = bridge.connection === "connected" && bridge.device !== null && bridge.error === null;
  // Stopped for this visit (a fatal driver error): the wheel's Forces card says why; nothing to pair
  if (!w.ffbEnabled || !w.hidFfb || browserUnsupported || hid.state === "ready" || bridgeDriving || isFatalHidStatus(hid)) return null;
  return (
    // Across both columns of the step
    <div className="flex min-w-0 flex-col gap-3 lg:col-span-2">
      <SettingsCard title={tx("pairTitle")} description={tx("pairDescription")}>
        <HidFfbStatusLine status={hid} on />
      </SettingsCard>
    </div>
  );
}

/**
 * At the top of Forces when this browser can't give force feedback (no WebHID, or an insecure page, and no bridge):
 * the one thing to do, before any bridge help. Steering and pedals still work, so it says that too.
 */
function FfbBrowserBlockLine() {
  const tx = useTranslations("setup.ffbBrowser");
  const info = useFfbBrowserBlock();
  if (!info) return null;
  const line =
    info.block === "insecure"
      ? tx("insecure")
      : info.browser
        ? tx("noWebHidNamed", { browser: info.browser })
        : tx("noWebHid");
  return (
    <div data-ffb-browser-block={info.block}>
      <StatusLine tone="warn" state={tx("state")}>
        {line}
      </StatusLine>
    </div>
  );
}

/**
 * Settings > Force feedback, and the force feedback half of the wheel step in first-run setup. `pairedAbove`: the step
 * shows the pairing above (PairWheelCard), so this card doesn't repeat it.
 */
export function ForceFeedbackSetup({ first, pairedAbove = false }: { first?: boolean; pairedAbove?: boolean }) {
  const env = useSettingsEnv();
  const tx = useTranslations("setup.forces");
  const invert = useMemo(() => invertRow(tx("invert"), tx("invertHint")), [tx]);
  const w = env.settings.wheel;
  const ffb = useSyncExternalStore(wheelFfb.subscribe, wheelFfb.getStatus, wheelFfb.getStatus);
  const hid = useSyncExternalStore(webHidFfb.subscribe, webHidFfb.getStatus, webHidFfb.getStatus);
  const hidRow = useHidRow();
  const detail = useSettingsDetail();
  const hidBrowserUnsupported = hid.state === "unsupported" && hid.device === null;
  // The browser drives the wheel only while it is switched on and ready; otherwise the bridge does
  const hidActive = w.hidFfb && hid.state === "ready";
  const extras: RowDef[] = [
    ...(w.hidFfb && webHidFfb.offersCondition("friction") ? [ffbFriction] : []),
    ...(w.hidFfb && webHidFfb.offersCondition("inertia") ? [ffbInertia] : []),
  ];
  // Off, the card's description already says why (an empty reason keeps the row's own hint)
  // The bridge opens the wheel for the test itself: any bridge that can drive one will do, no drive needed first
  const testOff = !w.ffbEnabled ? "" : canTestDirection(ffb, hidActive) ? null : tx("needsWheel");
  const browserBlock = useFfbBrowserBlock();
  const platform = useHidPlatform();
  const inApp = useAppRunsBridge();
  // Blocked where the bridge drives no wheel, it can't help either: the line at the top of Forces says all there is
  const bridgeHelps = !browserBlock || (platform !== null && bridgeDrivesWheel(platform, inApp));
  return (
    <>
      {/* The retired Electron app only, in Simple and Advanced and with force feedback off: its WebHID doesn't work */}
      <RetiredAppNotice spot="ffb" />
      <SettingsCard
        title={tx("title")}
        rows={[ffbOn, inForces(ffbStrength)]}
        first={first}
        before={<FfbBrowserBlockLine />}
      >
        {/* Pairing needs one click: offered here too, so Simple and first-run setup can connect the wheel */}
        {!pairedAbove && detail === "simple" && w.ffbEnabled && w.hidFfb && !hidBrowserUnsupported && hid.state !== "ready" ? (
          <HidFfbStatusLine status={hid} on />
        ) : null}
        <PerCarStrength />
        <SettingField def={invert} />
        <SettingRow label={tx("testDirection")} hint={tx("testDirectionHint")} disabled={testOff !== null} disabledReason={testOff || undefined}>
          <Button size="sm" variant="secondary" disabled={testOff !== null} onClick={() => wheelFfb.test(w.ffbInvert)}>
            {tx("test")}
          </Button>
        </SettingRow>
      </SettingsCard>
      {/* Off, the connection and the effects have nothing to say: they come back with the switch */}
      {w.ffbEnabled ? (
        <>
      <SettingsCard title={tx("connection")} rows={[hidRow, ...(hidActive && webHidFfb.hasRevLeds() ? [withFfb(revLights)] : [])]}>
        {hidBrowserUnsupported ? null : <HidFfbStatusLine status={hid} on={w.hidFfb} />}
        {bridgeHelps && (!w.hidFfb || hidBrowserUnsupported || isFatalHidStatus(hid) || ffb.connection === "connected") ? <FfbBridgeStatus status={ffb} /> : null}
      </SettingsCard>
      <SettingsCard
        title={tx("effects")}
        description={tx("effectsDescription")}
        rows={ffbEffects.map(withFfb)}
      />
      <SettingsCard title={tx("fineTuning")} rows={[...ffbFineTuning, ...extras, collisionGuard].map(withFfb)} />
        </>
      ) : null}
    </>
  );
}

/** First-run setup's wheel step: the wheel and its force feedback side by side */
export const WheelStep: React.FC = () => {
  const pads = useGamepads();
  const wheels = pads.filter(isLikelyWheel);
  const steer = useSettingsEnv().settings.wheel.steer;
  // A wheel the browser sees, or one set up already (a direct drive base the name check doesn't know)
  const wheelThere = wheels.length > 0 || steer !== null;
  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      {wheelThere ? <PairWheelCard /> : null}
      <div className="flex min-w-0 flex-col gap-3">
        <WheelSetup first />
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <ForceFeedbackSetup pairedAbove={wheelThere} />
        <SupportedWheels />
      </div>
    </div>
  );
};
