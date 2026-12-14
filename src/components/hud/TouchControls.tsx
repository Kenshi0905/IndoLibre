"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import {
  averageTiltDeg,
  clearTouchInputs,
  fingerStillOn,
  currentSensorFrameAngle,
  queueTouchShift,
  readScreenTilt,
  requestTiltPermission,
  resetTouchInput,
  screenTiltDeg,
  smoothTiltDeg,
  tiltNeedsPermission,
  tiltSteerValue,
  touchInput,
} from "@/lib/input/touch-input";
import { blockLongPressMenu } from "@/lib/input/touch-context-menu";
import {
  TOUCH_WHEEL_MIN_RADIUS_PX,
  TOUCH_WHEEL_VISUAL_MAX_DEG,
  stepWheelAngleDeg,
  wheelAngleToSteer,
  wheelLockDeg,
} from "@/lib/input/touch-wheel";
import { DEFAULT_TOUCH_SETTINGS, type TouchLayout } from "@/lib/settings/player-settings";
import { TOUCH_DRIVE_ATTR } from "@/lib/settings/hud-layouts";
import {
  TOUCH_CHROME,
  clampTouchPart,
  fitTouchLayouts,
  phoneHudKeepOuts,
  placeTouchParts,
  touchButtonItems,
  touchButtonPart,
  touchButtonSlots,
  touchClusters,
  touchMetrics,
  touchPartBoxes,
  touchPartFromFit,
  touchPartOf,
  touchPartSide,
  touchStackCollides,
  touchStackKeepsTop,
  type Box,
  type PlacedItem,
  type TouchFits,
  type TouchPartsContext,
} from "@/lib/input/touch-layout";
import {
  TOUCH_PART_IDS,
  isTouchButtonId,
  touchHiddenButtons,
  touchHideIdOf,
  touchOrientation,
  type TouchButtonId,
  type TouchParts,
} from "@/lib/settings/touch-parts";
import { hudPanelsKey, rememberHudPanels, setTouchEditTarget, useTouchFrame, type TouchEditTarget } from "./touch-frame";
import { Icon } from "@/components/ui/icons/Icon";
import { HUD_BRAKE, HUD_GAIN, HUD_INFO, HUD_THROTTLE, HUD_VOID, HUD_VOLT, HUD_WHITE } from "./hud-format";
import { useHudMode } from "./hud-mode";

/** A driving button hidden by the player, drawn in the layout editor so it can be shown again (as a hidden HUD panel) */
const HIDDEN_IN_EDITOR = 0.28;

/** Finger travel from the touch-down point that gives full steering lock, as a fraction of window width */
const STEER_SPAN_VW = 0.18;
/** With tilt on and no reading in this long, the device has no tilt sensor and the slider takes over (ms) */
const TILT_SILENT_MS = 2000;
/** Under this speed, once the car has driven off, an automatic gearbox offers reverse (km/h) */
const REVERSE_OFFER_KMH = 5;
/** The car counts as having driven off once past this speed (km/h): no reverse button on the grid */
const DRIVEN_OFF_KMH = 15;

type Analog = "steer" | "throttle" | "brake";
type Digital = "steerLeft" | "steerRight" | "throttleBtn" | "brakeBtn";
type TiltStatus = "off" | "asking" | "ready" | "denied" | "unsupported";
interface Visual {
  steer: number;
  throttle: number;
  brake: number;
  steerLeft: boolean;
  steerRight: boolean;
  throttleBtn: boolean;
  brakeBtn: boolean;
}

const ZERO_VISUAL: Visual = {
  steer: 0,
  throttle: 0,
  brake: 0,
  steerLeft: false,
  steerRight: false,
  throttleBtn: false,
  brakeBtn: false,
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Steering knob diameter (px) */
const KNOB = 52;
/**
 * The touch pads are drawn as bare outlines over the driving view, as bare as the Phone HUD's type: no wash, no card,
 * no blur, a bright ring with a dark edge that keeps it visible over a bright sky or a white kerb, lighting up only
 * under a finger
 */
const GHOST_BG = "transparent";
const GHOST_RING = "inset 0 0 0 2px rgb(255 255 255 / 0.72), 0 0 0 1px rgb(0 0 0 / 0.4)";
/** How much of its colour an idle pedal's ring carries (%): near full, with no wash behind it */
const PEDAL_RING = 90;
/** Mixes a CSS colour with transparency (the pedal colours are theme variables) */
const tint = (color: string, pct: number) => `color-mix(in srgb, ${color} ${pct}%, transparent)`;

interface SteerPadProps {
  /** Accessible name */
  label: string;
  /** At 100 %: the cluster's scale does the rest (touch-layout.ts) */
  width: number;
  height: number;
  value: number;
  onChange: (v: number) => void;
  /** Hidden under the pause menu or a replay: a finger still down is let go */
  suspended: boolean;
  /** Sensitivity multiplier (0.5..2.0, default 1): scales thumb travel proportionally to the pad's rendered width */
  sensitivity?: number;
}

/** Captures a pointer safely without aborting the press if WebKit rejects capture during rapid multi-touch (#372) */
function tryCapture(el: Element | null, id: number): boolean {
  if (!el?.setPointerCapture) return false;
  try {
    el.setPointerCapture(id);
    return true;
  } catch {
    return false;
  }
}

/** Releases pointer capture safely if the element still holds it (no-op if the browser already released it) */
function releaseCapture(el: Element | null, id: number): void {
  if (!el?.hasPointerCapture?.(id)) return;
  try {
    el.releasePointerCapture(id);
  } catch {
    // ignore if the browser already released capture
  }
}

/**
 * Window-level fallback for active pointers: if iOS Safari rejects setPointerCapture or drops capture mid-touch
 * (#372), the finger still tracks and releases cleanly, and blur/visibilitychange/pagehide never leave a stuck hold.
 */
function useWindowPointerLifecycle(opts: {
  onMove?: (e: PointerEvent) => void;
  onEnd: (pointerId: number) => void;
  onReset: () => void;
}): void {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  useEffect(() => {
    const onMove = (e: PointerEvent) => ref.current.onMove?.(e);
    const onEnd = (e: PointerEvent) => ref.current.onEnd(e.pointerId);
    const onReset = () => ref.current.onReset();
    const onVis = () => {
      if (document.hidden) ref.current.onReset();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onEnd, { passive: true });
    window.addEventListener("pointercancel", onEnd, { passive: true });
    window.addEventListener("blur", onReset);
    window.addEventListener("pagehide", onReset);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      window.removeEventListener("blur", onReset);
      window.removeEventListener("pagehide", onReset);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);
}

/** How long after a touch ends a control may still hold that finger: past this its lift was missed */
const LOST_LIFT_MS = 120;

/**
 * Lets a touch control go when its finger's lift never arrives (#287: on iOS Safari a slider pedal stayed pressed
 * until the next pause, about once in three laps; the cause is unconfirmed). After every touch end, a control still
 * held by a touch that no finger left on the screen started on is let go, checked a moment later so the same lift's
 * pointer events come first. `hold` names what the control holds (null when nothing); a `[touch]` note goes into the
 * next bug report.
 */
function useLostLiftGuard(
  ref: React.RefObject<Element | null>,
  hold: () => string | number | null,
  letGo: () => void,
  name: string,
): void {
  const holdRef = useRef(hold);
  const letGoRef = useRef(letGo);
  useEffect(() => {
    holdRef.current = hold;
    letGoRef.current = letGo;
  });
  useEffect(() => {
    let timer: number | undefined;
    const onEnd = (e: TouchEvent) => {
      const held = holdRef.current();
      const el = ref.current;
      if (held === null || !el || fingerStillOn(e.touches, (t) => t instanceof Node && el.contains(t))) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (holdRef.current() !== held) return;
        console.info(`[touch] ${name} let go: its finger's lift never arrived`);
        letGoRef.current();
      }, LOST_LIFT_MS);
    };
    window.addEventListener("touchend", onEnd, { capture: true, passive: true });
    window.addEventListener("touchcancel", onEnd, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("touchend", onEnd, { capture: true });
      window.removeEventListener("touchcancel", onEnd, { capture: true });
    };
  }, [ref, name]);
}

/** Horizontal steering slider: the finger's travel from its touch-down point maps to −1..1 */
const SteerPad: React.FC<SteerPadProps> = ({ label, width, height, value, onChange, suspended, sensitivity = 1 }) => {
  const pid = useRef<number | null>(null);
  const byTouch = useRef(false);
  const padRef = useRef<HTMLDivElement | null>(null);
  const origin = useRef(0);
  const spanRef = useRef(120);
  const measureSpan = () => {
    const r = padRef.current?.getBoundingClientRect();
    const base = r && r.width > 40 ? Math.max(40, (r.width - KNOB * 0.6) * 0.5) : Math.max(40, window.innerWidth * STEER_SPAN_VW);
    return Math.max(24, base / clamp(sensitivity, 0.5, 2));
  };
  useLostLiftGuard(
    padRef,
    () => (byTouch.current ? pid.current : null),
    () => {
      pid.current = null;
      onChange(0);
    },
    "steering",
  );

  const resetHold = useCallback(() => {
    if (pid.current === null) return;
    releaseCapture(padRef.current, pid.current);
    pid.current = null;
    onChange(0);
  }, [onChange]);

  useWindowPointerLifecycle({
    onMove: (e) => {
      if (e.pointerId !== pid.current) return;
      onChange(clamp((e.clientX - origin.current) / spanRef.current, -1, 1));
    },
    onEnd: (id) => {
      if (id !== pid.current) return;
      pid.current = null;
      onChange(0);
    },
    onReset: resetHold,
  });

  useEffect(() => {
    if (!suspended) return;
    resetHold();
    onChange(0);
  }, [suspended, resetHold, onChange]);
  useEffect(
    () => () => {
      if (pid.current !== null) onChange(0);
    },
    [onChange],
  );

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    // The newest finger takes the slider: one whose lift never arrived must not keep it (#287)
    const prev = pid.current;
    pid.current = e.pointerId;
    byTouch.current = e.pointerType === "touch";
    if (prev !== null && prev !== e.pointerId) releaseCapture(e.currentTarget, prev);
    origin.current = e.clientX;
    spanRef.current = measureSpan();
    onChange(0);
    tryCapture(e.currentTarget, e.pointerId);
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== pid.current) return;
    onChange(clamp((e.clientX - origin.current) / spanRef.current, -1, 1));
  };
  const release = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== pid.current) return;
    pid.current = null;
    onChange(0);
  };
  const lostCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    // Ignore spurious lostpointercapture on touch (WebKit fires it mid-hold; window pointerup/cancel + guard release)
    if (e.pointerType === "touch") return;
    release(e);
  };

  // Fill and knob move by transform only, so steering redraws without a layout every frame
  const frac = (value + 1) / 2;
  const travel = { left: KNOB / 2, right: KNOB / 2 };
  const held = value !== 0;

  return (
    <div
      ref={padRef}
      role="slider"
      aria-label={label}
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      className="pointer-events-auto touch-none relative rounded-full px-3"
      style={{ width, height, touchAction: "none", backgroundColor: GHOST_BG, boxShadow: GHOST_RING }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={lostCapture}
    >
      <div className="pointer-events-none relative h-full">
        {/* Track */}
        <span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/24" />
        {/* Fill from the centre to the knob: a half each way, slid in from the centre */}
        <span className="absolute inset-y-0" style={travel}>
          <span className="absolute top-1/2 left-1/2 h-1 w-1/2 -translate-y-1/2 overflow-hidden">
            <span
              className="block h-full rounded-e-full"
              style={{ backgroundColor: HUD_VOLT, transform: `translateX(${(Math.max(0, value) - 1) * 100}%)` }}
            />
          </span>
          <span className="absolute top-1/2 right-1/2 h-1 w-1/2 -translate-y-1/2 overflow-hidden">
            <span
              className="block h-full rounded-s-full"
              style={{ backgroundColor: HUD_VOLT, transform: `translateX(${(1 - Math.max(0, -value)) * 100}%)` }}
            />
          </span>
        </span>
        {/* Centre reference */}
        <span className="absolute top-1/2 left-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/40" />
        {/* Knob */}
        <span className="absolute inset-y-0" style={travel}>
          <span className="absolute inset-0" style={{ transform: `translateX(${frac * 100}%)` }}>
            <span
              className="absolute top-1/2 start-0 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] phone:scale-[0.82]"
              style={{
                width: KNOB,
                height: KNOB,
                borderColor: held ? HUD_VOLT : "rgb(255 255 255 / 0.7)",
                backgroundColor: tint(HUD_VOID, held ? 70 : 45),
              }}
            />
          </span>
        </span>
      </div>
    </div>
  );
};

/** On-screen touch steering wheel: rotating a thumb around the rim steers −1..1 and recentres on lift (#330) */
const SteerWheel: React.FC<{
  label: string;
  size: number;
  value: number;
  onChange: (v: number) => void;
  suspended: boolean;
  sensitivity?: number;
}> = ({ label, size, value, onChange, suspended, sensitivity = 1 }) => {
  const pid = useRef<number | null>(null);
  const byTouch = useRef(false);
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const center = useRef({ x: 0, y: 0 });
  const lastRad = useRef<number | null>(null);
  const angleDeg = useRef(0);
  const lockDeg = useRef(wheelLockDeg(sensitivity));
  const [engaged, setEngaged] = useState(false);

  const resetHold = useCallback(() => {
    if (pid.current === null) return;
    releaseCapture(wheelRef.current, pid.current);
    pid.current = null;
    lastRad.current = null;
    angleDeg.current = 0;
    setEngaged(false);
    onChange(0);
  }, [onChange]);

  useLostLiftGuard(
    wheelRef,
    () => (byTouch.current ? pid.current : null),
    () => {
      pid.current = null;
      lastRad.current = null;
      angleDeg.current = 0;
      setEngaged(false);
      onChange(0);
    },
    "steering wheel",
  );

  const updatePointer = (clientX: number, clientY: number) => {
    const dx = clientX - center.current.x;
    const dy = clientY - center.current.y;
    if (Math.hypot(dx, dy) < TOUCH_WHEEL_MIN_RADIUS_PX) {
      lastRad.current = null;
      return;
    }
    const rad = Math.atan2(dy, dx);
    if (lastRad.current !== null) {
      angleDeg.current = stepWheelAngleDeg(angleDeg.current, lastRad.current, rad, lockDeg.current);
      onChange(wheelAngleToSteer(angleDeg.current, lockDeg.current));
    }
    lastRad.current = rad;
  };

  useWindowPointerLifecycle({
    onMove: (e) => {
      if (e.pointerId !== pid.current) return;
      updatePointer(e.clientX, e.clientY);
    },
    onEnd: (id) => {
      if (id !== pid.current) return;
      pid.current = null;
      lastRad.current = null;
      angleDeg.current = 0;
      setEngaged(false);
      onChange(0);
    },
    onReset: resetHold,
  });

  useEffect(() => {
    if (!suspended) return;
    resetHold();
    onChange(0);
  }, [suspended, resetHold, onChange]);

  useEffect(
    () => () => {
      if (pid.current !== null) onChange(0);
    },
    [onChange],
  );

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const prev = pid.current;
    pid.current = e.pointerId;
    byTouch.current = e.pointerType === "touch";
    if (prev !== null && prev !== e.pointerId) releaseCapture(e.currentTarget, prev);
    const r = e.currentTarget.getBoundingClientRect();
    center.current = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    lockDeg.current = wheelLockDeg(sensitivity);
    angleDeg.current = 0;
    const dx = e.clientX - center.current.x;
    const dy = e.clientY - center.current.y;
    lastRad.current = Math.hypot(dx, dy) >= TOUCH_WHEEL_MIN_RADIUS_PX ? Math.atan2(dy, dx) : null;
    setEngaged(true);
    onChange(0);
    tryCapture(e.currentTarget, e.pointerId);
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== pid.current) return;
    updatePointer(e.clientX, e.clientY);
  };
  const release = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== pid.current) return;
    pid.current = null;
    lastRad.current = null;
    angleDeg.current = 0;
    setEngaged(false);
    onChange(0);
  };
  const lostCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch") return;
    release(e);
  };

  const visualDeg = value * TOUCH_WHEEL_VISUAL_MAX_DEG;
  const active = engaged || value !== 0;

  return (
    <div
      ref={wheelRef}
      role="slider"
      aria-label={label}
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      className="pointer-events-auto touch-none relative flex items-center justify-center rounded-full"
      style={{
        width: size,
        height: size,
        touchAction: "none",
        backgroundColor: GHOST_BG,
        boxShadow: active
          ? `inset 0 0 0 1.5px ${tint(HUD_VOLT, 60)}, 0 0 0 1px rgb(0 0 0 / 0.18)`
          : GHOST_RING,
      }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={lostCapture}
    >
      {/* Fixed 12-o'clock reference tick */}
      <span className="pointer-events-none absolute top-1 left-1/2 h-2 w-0.5 -translate-x-1/2 rounded-full bg-white/45" />
      {/* Rotating motorsport steering rim (GPU transform only; smooth snap-back on lift) */}
      <svg
        viewBox="0 0 100 100"
        aria-hidden
        className={`pointer-events-none size-full ${engaged ? "" : "transition-transform duration-150 ease-out"}`}
        style={{ transform: `rotate(${visualDeg}deg)` }}
      >
        {/* Outer rim */}
        <circle
          cx="50"
          cy="50"
          r="39"
          fill="none"
          stroke={active ? HUD_VOLT : "rgb(255 255 255 / 0.65)"}
          strokeWidth="7.5"
          strokeOpacity={active ? 0.88 : 0.72}
        />
        {/* 9 and 3 o'clock grip bolsters */}
        <path
          d="M 11.5 41 A 39 39 0 0 0 11.5 59 M 88.5 41 A 39 39 0 0 1 88.5 59"
          fill="none"
          stroke={active ? HUD_WHITE : "rgb(255 255 255 / 0.85)"}
          strokeWidth="9"
          strokeLinecap="round"
          strokeOpacity={active ? 0.55 : 0.35}
        />
        {/* 12 o'clock centre marker */}
        <line x1="50" y1="6.5" x2="50" y2="15.5" stroke={HUD_VOLT} strokeWidth="4" strokeLinecap="round" />
        {/* Three spokes */}
        <line x1="15" y1="50" x2="36" y2="50" stroke="rgb(255 255 255 / 0.55)" strokeWidth="5.5" strokeLinecap="round" />
        <line x1="64" y1="50" x2="85" y2="50" stroke="rgb(255 255 255 / 0.55)" strokeWidth="5.5" strokeLinecap="round" />
        <line x1="50" y1="64" x2="50" y2="85" stroke="rgb(255 255 255 / 0.55)" strokeWidth="5.5" strokeLinecap="round" />
        {/* Centre hub */}
        <circle
          cx="50"
          cy="50"
          r="13"
          fill={tint(HUD_VOID, 68)}
          stroke={active ? HUD_VOLT : "rgb(255 255 255 / 0.55)"}
          strokeWidth="2.5"
        />
      </svg>
    </div>
  );
};

/** Tilt steering's only readout while driving: a slim bar along the bottom edge, its tick where the steering is */
const TiltMeter: React.FC<{ value: number }> = ({ value }) => {
  // A half each way slid in from the centre (transform only, no layout every frame)
  return (
    <div aria-hidden className="relative h-1 w-[min(36vw,168px)] rounded-full bg-white/24 shadow-[0_0_0_1px_rgb(0_0_0/0.16)]">
      <span className="absolute inset-y-0 left-1/2 w-1/2 overflow-hidden">
        <span
          className="block h-full rounded-e-full"
          style={{ backgroundColor: HUD_VOLT, transform: `translateX(${(Math.max(0, value) - 1) * 100}%)` }}
        />
      </span>
      <span className="absolute inset-y-0 right-1/2 w-1/2 overflow-hidden">
        <span
          className="block h-full rounded-s-full"
          style={{ backgroundColor: HUD_VOLT, transform: `translateX(${(1 - Math.max(0, -value)) * 100}%)` }}
        />
      </span>
      <span className="absolute -inset-y-1 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-white/70" />
    </div>
  );
};

/** One line about tilt while it is not steering: off, being asked for, refused or missing */
const TiltNote: React.FC<{ children: React.ReactNode; onRetry?: () => void; maxWidth: number }> = ({ children, onRetry, maxWidth }) => {
  // Capped to the room it has (between the pedals, or over the slider short of the pedals: touch-layout.ts)
  const cls = "inline-flex h-8 items-center gap-2 whitespace-nowrap rounded-full bg-lc-void/62 pe-3.5 ps-2.5 text-[12px] font-bold text-lc-chalk";
  const body = (
    <>
      <Icon name="tilt" size="xs" />
      <span className="truncate">{children}</span>
    </>
  );
  // A retry asks for permission as the finger lifts: iOS takes a pointerup as a user gesture, not a pointerdown
  return onRetry ? (
    <button type="button" className={`${cls} pointer-events-auto relative touch-none before:absolute before:inset-x-0 before:-inset-y-1.5 active:scale-95`} style={{ maxWidth, touchAction: "none" }} onPointerUp={onRetry}>
      {body}
    </button>
  ) : (
    <span role="status" className={cls} style={{ maxWidth }}>
      {body}
    </span>
  );
};

interface PedalProps {
  label: string;
  /** At 100 %: the cluster's scale does the rest (touch-layout.ts) */
  width: number;
  height: number;
  /** A phone's tighter corner and padding */
  phone: boolean;
  color: string;
  icon: "brake" | "keyUp";
  value: number;
  onChange: (v: number) => void;
  /** Hidden under the pause menu or a replay: a finger still down is let go */
  suspended: boolean;
  /** Driving help (auto accelerate / auto brake) is driving this pedal automatically */
  auto?: boolean;
  autoLabel?: string;
}

/** Vertical pedal: the finger's height on the pedal (bottom 0 → top 1) is the input */
const Pedal: React.FC<PedalProps> = ({ label, width, height, phone, color, icon, value, onChange, suspended, auto, autoLabel }) => {
  const pid = useRef<number | null>(null);
  const byTouch = useRef(false);
  const pedalRef = useRef<HTMLDivElement | null>(null);
  // The pedal never moves while held: read its box once per press, not on every pointer move
  const box = useRef<DOMRect | null>(null);
  useLostLiftGuard(
    pedalRef,
    () => (byTouch.current ? pid.current : null),
    () => {
      pid.current = null;
      onChange(0);
    },
    icon === "brake" ? "brake" : "throttle",
  );

  const resetHold = useCallback(() => {
    if (pid.current === null) return;
    releaseCapture(pedalRef.current, pid.current);
    pid.current = null;
    onChange(0);
  }, [onChange]);

  const measureClientY = (clientY: number, fallbackEl?: HTMLElement | null) => {
    const r = box.current ?? fallbackEl?.getBoundingClientRect() ?? pedalRef.current?.getBoundingClientRect();
    if (!r) return 0;
    return clamp((r.bottom - clientY) / Math.max(1, r.height), 0, 1);
  };

  useWindowPointerLifecycle({
    onMove: (e) => {
      if (e.pointerId !== pid.current) return;
      onChange(measureClientY(e.clientY));
    },
    onEnd: (id) => {
      if (id !== pid.current) return;
      pid.current = null;
      onChange(0);
    },
    onReset: resetHold,
  });

  useEffect(() => {
    if (!suspended) return;
    resetHold();
    onChange(0);
  }, [suspended, resetHold, onChange]);

  useEffect(
    () => () => {
      if (pid.current !== null) onChange(0);
    },
    [onChange],
  );

  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    // The newest finger takes the pedal: one whose lift never arrived must not keep it pressed (#287)
    const prev = pid.current;
    pid.current = e.pointerId;
    byTouch.current = e.pointerType === "touch";
    if (prev !== null && prev !== e.pointerId) releaseCapture(e.currentTarget, prev);
    box.current = e.currentTarget.getBoundingClientRect();
    onChange(measureClientY(e.clientY, e.currentTarget));
    tryCapture(e.currentTarget, e.pointerId);
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== pid.current) return;
    onChange(measureClientY(e.clientY, e.currentTarget));
  };
  const release = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== pid.current) return;
    pid.current = null;
    onChange(0);
  };
  const lostCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch") return;
    release(e);
  };

  const pressed = value > 0;

  // The visible pedal is the whole hit area: the travel is measured over its height
  return (
    <div
      ref={pedalRef}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      className={`pointer-events-auto touch-none relative flex items-end justify-center overflow-hidden ${phone ? "rounded-lc-card pb-2.5" : "rounded-lc-sheet pb-3"}`}
      style={{
        width,
        height,
        touchAction: "none",
        backgroundColor: pressed ? tint(color, 14) : auto ? tint(color, 10) : GHOST_BG,
        boxShadow: `inset 0 0 0 1.5px ${tint(color, pressed ? 95 : auto ? 75 : PEDAL_RING)}, 0 0 0 1px rgb(0 0 0 / 0.16)`,
      }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={lostCapture}
    >
      {/* The pedal's travel, scaled from the bottom (transform only) */}
      <div
        className="pointer-events-none absolute inset-0 origin-bottom"
        style={{ transform: `scaleY(${value})`, backgroundColor: tint(color, 62) }}
      />
      {auto && autoLabel ? (
        <span
          className="pointer-events-none absolute top-2 rounded-full px-1.5 py-0.5 text-[9px] leading-none font-bold tracking-[0.06em] uppercase"
          style={{
            backgroundColor: tint(HUD_VOID, pressed ? 55 : 72),
            boxShadow: `inset 0 0 0 1px ${tint(pressed ? HUD_WHITE : color, pressed ? 45 : 50)}`,
            color: pressed ? HUD_WHITE : color,
          }}
        >
          {autoLabel}
        </span>
      ) : null}
      <span className="pointer-events-none relative" style={{ color: pressed ? HUD_WHITE : color }}>
        <Icon name={icon} size="md" />
      </span>
    </div>
  );
};

interface HoldButtonProps {
  label: string;
  color: string;
  icon: "keyLeft" | "keyRight" | "brake" | "keyUp";
  pressed: boolean;
  onChange: (down: boolean) => void;
  /** Hidden under the pause menu or a replay: a finger still down is let go */
  suspended: boolean;
  /** At 100 %: the cluster's scale does the rest (touch-layout.ts) */
  size: { w: number; h: number };
  /** A phone's tighter corner */
  phone: boolean;
  /** Driving help (auto accelerate / auto brake) is driving this button automatically */
  auto?: boolean;
  autoLabel?: string;
}

/**
 * Multi-touch hold button for the four-button mobile layout (left, right, brake, throttle).
 * Tracks its own pointerId so steering and pedals can be held together without interference.
 */
const HoldButton: React.FC<HoldButtonProps> = ({
  label,
  color,
  icon,
  pressed,
  onChange,
  suspended,
  size,
  phone,
  auto,
  autoLabel,
}) => {
  const pid = useRef<number | null>(null);
  const byTouch = useRef(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  useLostLiftGuard(
    btnRef,
    () => (byTouch.current ? pid.current : null),
    () => {
      pid.current = null;
      onChange(false);
    },
    icon,
  );

  const resetHold = useCallback(() => {
    if (pid.current === null) return;
    releaseCapture(btnRef.current, pid.current);
    pid.current = null;
    onChange(false);
  }, [onChange]);

  useWindowPointerLifecycle({
    onEnd: (id) => {
      if (id !== pid.current) return;
      pid.current = null;
      onChange(false);
    },
    onReset: resetHold,
  });

  useEffect(() => {
    if (!suspended) return;
    resetHold();
    onChange(false);
  }, [suspended, resetHold, onChange]);

  useEffect(
    () => () => {
      if (pid.current !== null) onChange(false);
    },
    [onChange],
  );

  const down = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    // The newest finger takes the button: one whose lift never arrived must not keep it held (#287)
    const prev = pid.current;
    pid.current = e.pointerId;
    byTouch.current = e.pointerType === "touch";
    if (prev !== null && prev !== e.pointerId) releaseCapture(e.currentTarget, prev);
    onChange(true);
    tryCapture(e.currentTarget, e.pointerId);
  };
  const release = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId !== pid.current) return;
    pid.current = null;
    onChange(false);
  };
  const lostCapture = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "touch") return;
    release(e);
  };

  return (
    <button
      ref={btnRef}
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      className={`pointer-events-auto touch-none relative flex items-center justify-center ${phone ? "rounded-lc-card" : "rounded-lc-sheet"}`}
      style={{
        width: size.w,
        height: size.h,
        touchAction: "none",
      }}
      onPointerDown={down}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={lostCapture}
    >
      <span
        className={`pointer-events-none relative flex size-full items-center justify-center transition-transform duration-75 ${phone ? "rounded-lc-card" : "rounded-lc-sheet"} ${pressed ? "scale-95" : ""}`}
        style={{
          backgroundColor: pressed ? tint(color, 55) : auto ? tint(color, 10) : GHOST_BG,
          boxShadow: pressed
            ? `inset 0 0 0 2px ${color}, 0 0 0 1px rgb(0 0 0 / 0.16)`
            : `inset 0 0 0 1.5px ${tint(color, auto ? 75 : PEDAL_RING)}, 0 0 0 1px rgb(0 0 0 / 0.16)`,
          color: pressed ? HUD_WHITE : color,
        }}
      >
        {auto && autoLabel ? (
          <span
            className="pointer-events-none absolute top-1.5 rounded-full px-1.5 py-0.5 text-[9px] leading-none font-bold tracking-[0.06em] uppercase"
            style={{
              backgroundColor: tint(HUD_VOID, pressed ? 55 : 72),
              boxShadow: `inset 0 0 0 1px ${tint(pressed ? HUD_WHITE : color, pressed ? 45 : 50)}`,
              color: pressed ? HUD_WHITE : color,
            }}
          >
            {autoLabel}
          </span>
        ) : null}
        <Icon name={icon} size="lg" />
      </span>
    </button>
  );
};

interface PairButtonSpec {
  label: string;
  color: string;
  icon: "keyLeft" | "keyRight" | "brake" | "keyUp";
  pressed: boolean;
  onChange: (down: boolean) => void;
  auto?: boolean;
  autoLabel?: string;
}

/**
 * Paired multi-touch hold buttons (Left/Right steering, or Brake/Throttle pedals).
 * Supports independent multi-touch fingers AND smooth thumb-rolling across the midline between the two buttons
 * without lifting, while tolerating slight thumb drift off the outer edges until pointer release.
 */
const HoldButtonPair: React.FC<{
  left: PairButtonSpec;
  right: PairButtonSpec;
  suspended: boolean;
  /** Each button at 100 %, and the gap between the two */
  size: { w: number; h: number };
  gap: number;
  phone: boolean;
}> = ({ left, right, suspended, size, gap, phone }) => {
  const pointers = useRef(new Map<number, "left" | "right">());
  // Fingers among `pointers` (a mouse or pen never ends a touch)
  const touches = useRef(new Set<number>());
  const pairRef = useRef<HTMLDivElement | null>(null);
  const leftOnChange = left.onChange;
  const rightOnChange = right.onChange;

  const sync = useCallback(() => {
    let l = false;
    let r = false;
    for (const side of pointers.current.values()) {
      if (side === "left") l = true;
      else r = true;
    }
    leftOnChange(l);
    rightOnChange(r);
  }, [leftOnChange, rightOnChange]);

  const resetAll = useCallback(() => {
    if (pointers.current.size === 0) return;
    for (const id of pointers.current.keys()) releaseCapture(pairRef.current, id);
    pointers.current.clear();
    touches.current.clear();
    sync();
  }, [sync]);

  const sideForX = (clientX: number): "left" | "right" => {
    const rect = pairRef.current?.getBoundingClientRect();
    if (!rect) return "left";
    return clientX < rect.left + rect.width * 0.5 ? "left" : "right";
  };

  useWindowPointerLifecycle({
    onMove: (e) => {
      const prev = pointers.current.get(e.pointerId);
      if (!prev) return;
      const next = sideForX(e.clientX);
      if (next !== prev) {
        pointers.current.set(e.pointerId, next);
        sync();
      }
    },
    onEnd: (id) => {
      touches.current.delete(id);
      if (!pointers.current.delete(id)) return;
      sync();
    },
    onReset: resetAll,
  });

  useEffect(() => {
    if (!suspended) return;
    resetAll();
  }, [suspended, resetAll]);

  useEffect(
    () => () => {
      if (pointers.current.size > 0) {
        pointers.current.clear();
        touches.current.clear();
        leftOnChange(false);
        rightOnChange(false);
      }
    },
    [leftOnChange, rightOnChange],
  );

  const onDown = (side: "left" | "right") => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    pointers.current.set(e.pointerId, side);
    if (e.pointerType === "touch") touches.current.add(e.pointerId);
    sync();
    tryCapture(pairRef.current, e.pointerId);
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const next = sideForX(e.clientX);
    if (next !== prev) {
      pointers.current.set(e.pointerId, next);
      sync();
    }
  };

  const onRelease = (e: React.PointerEvent<HTMLDivElement>) => {
    touches.current.delete(e.pointerId);
    if (!pointers.current.delete(e.pointerId)) return;
    sync();
  };

  const onLostCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch") return;
    onRelease(e);
  };

  // With no finger left on the pair, every finger it still holds missed its lift (#287)
  useLostLiftGuard(
    pairRef,
    () => (touches.current.size > 0 ? [...touches.current].join(",") : null),
    () => {
      for (const id of touches.current) pointers.current.delete(id);
      touches.current.clear();
      sync();
    },
    `${left.icon}/${right.icon} buttons`,
  );

  const renderBtn = (spec: PairButtonSpec, side: "left" | "right") => (
    <button
      type="button"
      aria-label={spec.label}
      aria-pressed={spec.pressed}
      className={`pointer-events-auto touch-none relative flex items-center justify-center ${phone ? "rounded-lc-card" : "rounded-lc-sheet"}`}
      style={{
        width: size.w,
        height: size.h,
        touchAction: "none",
      }}
      onPointerDown={onDown(side)}
    >
      <span
        className={`pointer-events-none relative flex size-full items-center justify-center transition-transform duration-75 ${phone ? "rounded-lc-card" : "rounded-lc-sheet"} ${spec.pressed ? "scale-95" : ""}`}
        style={{
          backgroundColor: spec.pressed ? tint(spec.color, 55) : spec.auto ? tint(spec.color, 10) : GHOST_BG,
          boxShadow: spec.pressed
            ? `inset 0 0 0 2px ${spec.color}, 0 0 0 1px rgb(0 0 0 / 0.16)`
            : `inset 0 0 0 1.5px ${tint(spec.color, spec.auto ? 75 : PEDAL_RING)}, 0 0 0 1px rgb(0 0 0 / 0.16)`,
          color: spec.pressed ? HUD_WHITE : spec.color,
        }}
      >
        {spec.auto && spec.autoLabel ? (
          <span
            className="pointer-events-none absolute top-1.5 rounded-full px-1.5 py-0.5 text-[9px] leading-none font-bold tracking-[0.06em] uppercase"
            style={{
              backgroundColor: tint(HUD_VOID, spec.pressed ? 55 : 72),
              boxShadow: `inset 0 0 0 1px ${tint(spec.pressed ? HUD_WHITE : spec.color, spec.pressed ? 45 : 50)}`,
              color: spec.pressed ? HUD_WHITE : spec.color,
            }}
          >
            {spec.autoLabel}
          </span>
        ) : null}
        <Icon name={spec.icon} size="lg" />
      </span>
    </button>
  );

  return (
    <div
      ref={pairRef}
      className="pointer-events-auto touch-none flex"
      style={{ gap, touchAction: "none" }}
      onPointerMove={onMove}
      onPointerUp={onRelease}
      onPointerCancel={onRelease}
      onLostPointerCapture={onLostCapture}
    >
      {renderBtn(left, "left")}
      {renderBtn(right, "right")}
    </div>
  );
};

interface GhostButtonProps {
  /** Accessible name */
  label: string;
  /** Icon or glyph */
  children: React.ReactNode;
  onTap: () => void;
  /** A toggle that is on: filled */
  on?: boolean;
  /** Usable here (a DRS zone, say): a brighter ring */
  armed?: boolean;
  /** Not usable right now */
  dim?: boolean;
  /** Fill / ring colour when on or armed */
  tone?: string;
}

/** Round one-shot driving button (shift, boost, aero, reverse): fires on pointer down */
const GhostButton: React.FC<GhostButtonProps> = ({ label, children, onTap, on, armed, dim, tone = HUD_INFO }) => (
  <button
    type="button"
    aria-label={label}
    aria-pressed={on === undefined ? undefined : on}
    className={`pointer-events-auto touch-none flex size-(--lc-touch-button) items-center justify-center rounded-full [filter:drop-shadow(0_1px_2px_rgb(0_0_0/0.7))] active:scale-95 ${dim ? "opacity-45" : ""}`}
    style={{
      touchAction: "none",
      color: on ? HUD_VOID : HUD_WHITE,
      backgroundColor: on ? tone : GHOST_BG,
      boxShadow: on ? undefined : armed ? `inset 0 0 0 2px ${tone}, 0 0 0 1px rgb(0 0 0 / 0.16)` : GHOST_RING,
    }}
    onPointerDown={(e) => {
      e.preventDefault();
      e.stopPropagation();
      onTap();
    }}
  >
    <span className="pointer-events-none flex items-center justify-center">{children}</span>
  </button>
);

/**
 * A driving button the car could show but has not got up now, drawn in the layout editor (with its sign, where it has
 * one) so the row's full width shows and the button can be moved before it ever comes up
 */
const GhostSlot: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <span
    aria-hidden
    className="flex size-(--lc-touch-button) items-center justify-center rounded-full"
    style={{ backgroundColor: GHOST_BG, boxShadow: GHOST_RING, color: HUD_WHITE, opacity: 0.6 }}
  >
    {children}
  </span>
);

/** Small round icon button for the top corner (pause, camera, recentre): 44 px to the touch */
const ChromeButton: React.FC<{
  label: string;
  icon: "pause" | "camera" | "tilt";
  onTap: () => void;
}> = ({ label, icon, onTap }) => (
  <button
    type="button"
    aria-label={label}
    className="pointer-events-auto touch-none flex size-11 items-center justify-center rounded-full text-lc-chalk shadow-[inset_0_0_0_2px_rgb(255_255_255/0.72),0_0_0_1px_rgb(0_0_0/0.4)] active:scale-95"
    style={{ touchAction: "none" }}
    onPointerDown={(e) => {
      e.preventDefault();
      e.stopPropagation();
      onTap();
    }}
  >
    <span className="pointer-events-none flex items-center justify-center">
      <Icon name={icon} size="md" />
    </span>
  </button>
);

/** What the car can do right now, from its telemetry: which driving buttons to show and how lit */
export interface TouchCarState {
  hasErs: boolean;
  /** DRS / X-mode flaps (and rules that allow them) */
  hasAero: boolean;
  aeroOpen: boolean;
  aeroArmed: boolean;
  /** Boost / Overtake latched on */
  boostOn: boolean;
  /** Overtake not earned this lap (an older car's override under the 2026 rules in a race) */
  boostLocked: boolean;
  /** A 2026 F1 car's Overtake in a race (`ers-buttons.ts`): null outside one */
  overtake: "on" | "auto" | "available" | "locked" | "lowGrip" | null;
  gear: number;
  speedKmh: number;
  /** Changes on every restart */
  runId: number;
  /** Start lights are on */
  lights: boolean;
}

export interface TouchControlsProps {
  /** Sliders for analogue steering/pedals, or four hold buttons (left, right, brake, throttle) */
  layout?: TouchLayout;
  /** Steer from device tilt instead of the on-screen slider or steering buttons */
  tiltSteer: boolean;
  /** Tilt angle that gives full steering lock, in degrees */
  tiltRangeDeg: number;
  /** Tilt steering response curve (1 = linear, higher = finer micro-adjustments around straight ahead) */
  tiltLinearity?: number;
  /** Tilt either way of level that steers nothing, in degrees (default 2) */
  tiltDeadZoneDeg?: number;
  /** Tilt steering with left and right swapped */
  tiltInvert?: boolean;
  /** Sensitivity multiplier for on-screen analogue steering (slider and wheel, 0.5..2.0) */
  steerSensitivity?: number;
  /** The saved straight ahead (tilt-steer.ts screenTiltDeg); null or absent takes the tilt as each drive starts */
  tiltZeroDeg?: number | null;
  /** Recentre tilt: saves the screen's tilt now as straight ahead */
  onCalibrateTilt?: (zeroDeg: number) => void;
  /** Automatic gearbox: no shift buttons, only reverse (or drive) once the car has stopped */
  autoGearbox: boolean;
  /** Auto accelerate driving help is on: mark the throttle pedal as assisted */
  autoThrottle?: boolean;
  /** Auto brake driving help is on: mark the brake pedal as assisted */
  autoBrake?: boolean;
  onPause: () => void;
  onCycleCamera: () => void;
  /** Show the headlamp toggle in the driving button cluster (dark / night / heavy rain or manually toggled) */
  showHeadlights?: boolean;
  /** Player headlights are currently lit */
  headlightsOn?: boolean;
  onToggleHeadlights?: () => void;
  /** Size of the pedals, steering and driving buttons (Settings > Controls > Touch): TOUCH_SIZE_MIN..TOUCH_SIZE_MAX */
  size?: number;
  /** How far the clusters move in from the sides and up from the bottom, as shares of the room they have (0..1) */
  inset?: number;
  lift?: number;
  /** The HUD's layout and size (with the big-screen zoom), for the panels the controls keep clear of */
  hudLayout?: string;
  hudScale?: number;
  /** The Phone HUD is up: its panels are known by rule (touch-layout.ts); any other layout's are read off the page */
  phoneHud?: boolean;
  /** Clusters the player placed in the layout editor, per orientation (touch-parts.ts): a stable object, as saved */
  parts?: TouchParts;
  /**
   * How solid the steering, pedals, shift and driving buttons are drawn (Settings > Controls > Touch, 0.2..1); Pause,
   * Camera, Recentre and tilt's note stay solid. A press lands the same at any opacity.
   */
  opacity?: number;
  /** The layout editor is open: every driving button the car could show takes its place, and the editor is told where */
  editing?: boolean;
}

/** A HUD panel's visible extent: its shown children, as the layout editor frames it (a column can outgrow its panels) */
function panelBox(el: HTMLElement, origin: DOMRect): Box | null {
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  const take = (rect: DOMRect) => {
    if (rect.width < 4 || rect.height < 4) return;
    l = Math.min(l, rect.left);
    t = Math.min(t, rect.top);
    r = Math.max(r, rect.right);
    b = Math.max(b, rect.bottom);
  };
  for (const child of Array.from(el.children)) if (child instanceof HTMLElement) take(child.getBoundingClientRect());
  if (!Number.isFinite(l)) take(el.getBoundingClientRect());
  if (!Number.isFinite(l) || r - l < 8 || b - t < 8) return null;
  return { x: l - origin.left, y: t - origin.top, w: r - l, h: b - t };
}

const contains = (a: Box, b: Box) => a.x <= b.x + 1 && a.y <= b.y + 1 && a.x + a.w >= b.x + b.w - 1 && a.y + a.h >= b.y + b.h - 1;

/** Boxes seen so far plus the new ones none of them covers; the same array when nothing grew (no re-render) */
function grow(seen: Box[], found: Box[]): Box[] {
  let out = seen;
  for (const f of found) {
    if (out.some((s) => contains(s, f))) continue;
    out = [...out.filter((s) => !contains(f, s)), f];
  }
  // Something moving keeps adding boxes: start again from what is on screen now
  return out.length > 24 ? found : out;
}

const NO_BOXES: Box[] = [];

/**
 * The HUD's panels on screen (the corner groups `anchor()` tags, and what other overlays keep clear of), in the
 * overlay's frame, read once a second while driving. They are kept as they grow, never shrunk until the screen or the
 * layout changes, so a panel that comes and goes never moves the controls back and forth. A third-party layout on a
 * tablet is known only this way; the Phone HUD also through `phoneHudKeepOuts`, and this adds its moved panels.
 */
function useHudPanels(rootRef: React.RefObject<HTMLElement | null>, active: boolean, resetKey: string): Box[] {
  const [seen, setSeen] = useState<{ key: string; boxes: Box[] }>({ key: resetKey, boxes: NO_BOXES });
  const keyRef = useRef(resetKey);
  keyRef.current = resetKey;
  useEffect(() => {
    if (!active) return;
    const measure = () => {
      const root = rootRef.current;
      if (!root) return;
      const origin = root.getBoundingClientRect();
      const found: Box[] = [];
      for (const el of document.querySelectorAll<HTMLElement>("[style*='--lc-hud-part'], [data-hud-avoid]")) {
        if (el.closest("[data-touch-controls], [data-touch-ignore]")) continue;
        const st = getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden") continue;
        const box = panelBox(el, origin);
        if (box) found.push(box);
      }
      setSeen((prev) => {
        const key = keyRef.current;
        const base = prev.key === key ? prev.boxes : NO_BOXES;
        const boxes = grow(base, found);
        return boxes === base && prev.key === key ? prev : { key, boxes };
      });
    };
    measure();
    const id = window.setInterval(measure, 1000);
    return () => window.clearInterval(id);
  }, [active, rootRef]);
  return seen.key === resetKey ? seen.boxes : NO_BOXES;
}

/**
 * Phone touch overlay: steering (slider, left/right buttons, or tilt), brake and throttle pedals (sliders or buttons),
 * the driving buttons the car and gearbox use, plus pause and camera. With tilt steering the pedals split, brake under
 * the left thumb and throttle under the right. Writes into the `touchInput` singleton.
 */
const TouchControlsView: React.FC<TouchControlsProps & { car: TouchCarState }> = ({
  layout = "sliders",
  tiltSteer,
  tiltRangeDeg,
  tiltLinearity = DEFAULT_TOUCH_SETTINGS.tiltLinearity,
  tiltDeadZoneDeg = DEFAULT_TOUCH_SETTINGS.tiltDeadZoneDeg,
  tiltInvert = false,
  steerSensitivity = DEFAULT_TOUCH_SETTINGS.steerSensitivity,
  tiltZeroDeg = null,
  onCalibrateTilt,
  autoGearbox,
  autoThrottle = false,
  autoBrake = false,
  onPause,
  onCycleCamera,
  showHeadlights,
  headlightsOn,
  onToggleHeadlights,
  size = DEFAULT_TOUCH_SETTINGS.size,
  inset = DEFAULT_TOUCH_SETTINGS.inset,
  lift = DEFAULT_TOUCH_SETTINGS.lift,
  hudLayout = "",
  hudScale = 1,
  phoneHud = false,
  parts,
  opacity = DEFAULT_TOUCH_SETTINGS.opacity,
  editing = false,
  car,
}) => {
  const [vis, setVis] = useState<Visual>(ZERO_VISUAL);
  // The one source for tilt: the note shows it and the orientation listener only steers while it is "ready".
  // `statusRef` mirrors it for the same-event guard (a first tap on a retry reaches both tap handlers before a render)
  const [tiltStatus, setTiltStatusState] = useState<TiltStatus>("off");
  const statusRef = useRef<TiltStatus>("off");
  const setTiltStatus = useCallback((s: TiltStatus) => {
    statusRef.current = s;
    setTiltStatusState(s);
  }, []);
  // Paused or in a replay the overlay stays mounted (tilt keeps its permission) but drives nothing
  const suspended = useHudMode() === "hidden";
  const tx = useTranslations("hud.touchControls");
  // Redrawn with the steering and the car's state: the words are resolved once per language
  const lbl = useMemo(
    () => ({
      steering: tx("steering"),
      drive: tx("drive"),
      reverse: tx("reverse"),
      shiftDown: tx("shiftDown"),
      shiftUp: tx("shiftUp"),
      boost: tx("boost"),
      overtake: tx("overtake"),
      overtakeShort: tx("overtakeShort"),
      activeAero: tx("activeAero"),
      headlights: tx("headlights"),
      brake: tx("brake"),
      throttle: tx("throttle"),
      steerLeft: tx("steerLeft"),
      steerRight: tx("steerRight"),
      pause: tx("pause"),
      camera: tx("camera"),
      recentreTilt: tx("recentreTilt"),
      allowMotion: tx("allowMotion"),
      tapForTilt: tx("tapForTilt"),
      tiltBlocked: tx("tiltBlocked"),
      noTiltSensor: tx("noTiltSensor"),
      auto: tx("auto"),
    }),
    [tx],
  );

  const live = useRef<Visual>({ ...ZERO_VISUAL });
  const frame = useRef<number | null>(null);
  // Straight ahead (screenTiltDeg): the saved one, else the first reading after enabling or unpausing. The listener
  // reads the settings through refs, so changing them never takes a new zero mid-drive
  const tiltZero = useRef(tiltZeroDeg ?? 0);
  const tiltNeedsZero = useRef(true);
  const tiltTuning = useRef({
    rangeDeg: tiltRangeDeg,
    linearity: tiltLinearity,
    deadZoneDeg: tiltDeadZoneDeg,
    invert: tiltInvert,
    savedZero: tiltZeroDeg,
  });
  tiltTuning.current = {
    rangeDeg: tiltRangeDeg,
    linearity: tiltLinearity,
    deadZoneDeg: tiltDeadZoneDeg,
    invert: tiltInvert,
    savedZero: tiltZeroDeg,
  };
  useEffect(() => {
    if (tiltZeroDeg !== null) tiltZero.current = tiltZeroDeg;
  }, [tiltZeroDeg]);

  /** Coalesce visual updates into one React render per animation frame */
  const schedule = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const l = live.current;
      setVis((p) =>
        p.steer === l.steer &&
        p.throttle === l.throttle &&
        p.brake === l.brake &&
        p.steerLeft === l.steerLeft &&
        p.steerRight === l.steerRight &&
        p.throttleBtn === l.throttleBtn &&
        p.brakeBtn === l.brakeBtn
          ? p
          : { ...l },
      );
    });
  }, []);

  const write = useCallback(
    (key: Analog, value: number) => {
      live.current[key] = value;
      touchInput[key] = value;
      schedule();
    },
    [schedule],
  );

  const writeDigital = useCallback(
    (key: Digital, down: boolean) => {
      live.current[key] = down;
      touchInput[key] = down;
      schedule();
    },
    [schedule],
  );

  const setSteer = useCallback((v: number) => write("steer", v), [write]);
  const setThrottle = useCallback((v: number) => write("throttle", v), [write]);
  const setBrake = useCallback((v: number) => write("brake", v), [write]);
  const setSteerLeft = useCallback((d: boolean) => writeDigital("steerLeft", d), [writeDigital]);
  const setSteerRight = useCallback((d: boolean) => writeDigital("steerRight", d), [writeDigital]);
  const setThrottleBtn = useCallback((d: boolean) => writeDigital("throttleBtn", d), [writeDigital]);
  const setBrakeBtn = useCallback((d: boolean) => writeDigital("brakeBtn", d), [writeDigital]);

  /** Mark the overlay active for the game loop while it is shown; clear everything when hidden or unmounted */
  useEffect(() => {
    if (suspended) {
      live.current = { ...ZERO_VISUAL };
      resetTouchInput();
      schedule();
    } else {
      touchInput.active = true;
    }
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      resetTouchInput();
    };
  }, [suspended, schedule]);

  /** Clear live inputs if the tab loses focus or is hidden while driving (Control Center, app switch, alert) */
  useEffect(() => {
    const clear = () => {
      live.current = { ...ZERO_VISUAL };
      clearTouchInputs();
      schedule();
    };
    const onVis = () => {
      if (document.hidden) clear();
    };
    window.addEventListener("blur", clear);
    window.addEventListener("pagehide", clear);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("blur", clear);
      window.removeEventListener("pagehide", clear);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [schedule]);

  /** Switching between Sliders and Buttons clears any live input from the previous layout */
  useEffect(() => {
    live.current = { ...ZERO_VISUAL };
    touchInput.steer = 0;
    touchInput.throttle = 0;
    touchInput.brake = 0;
    touchInput.steerLeft = false;
    touchInput.steerRight = false;
    touchInput.throttleBtn = false;
    touchInput.brakeBtn = false;
    schedule();
  }, [layout, schedule]);

  /** Ask for tilt permission (iOS needs a user gesture); a request already under way, or granted, is not repeated */
  const enableTilt = useCallback(async () => {
    if (statusRef.current === "asking" || statusRef.current === "ready") return;
    if (typeof window === "undefined" || !("DeviceOrientationEvent" in window)) {
      setTiltStatus("unsupported");
      return;
    }
    setTiltStatus("asking");
    const ok = await requestTiltPermission();
    setTiltStatus(ok ? "ready" : "denied");
  }, [setTiltStatus]);

  /** Where no prompt is needed (Android), tilt is ready at once; with no sensor API it is unsupported */
  useEffect(() => {
    if (!tiltSteer || statusRef.current !== "off") return;
    if (!("DeviceOrientationEvent" in window)) setTiltStatus("unsupported");
    else if (!tiltNeedsPermission()) setTiltStatus("ready");
  }, [tiltSteer, setTiltStatus]);

  /**
   * Until tilt is enabled, the first tap anywhere requests permission (not taps on the pause menu), as the finger
   * lifts: iOS only shows its prompt to a request made inside a user gesture, and a touch's pointerdown is not one (its
   * pointerup is). Asked on the press, iOS refused it without asking and tilt never came on.
   */
  useEffect(() => {
    if (!tiltSteer || tiltStatus !== "off" || suspended) return;
    const onFirstTap = () => {
      void enableTilt();
    };
    window.addEventListener("pointerup", onFirstTap, { capture: true, once: true });
    return () => window.removeEventListener("pointerup", onFirstTap, { capture: true });
  }, [tiltSteer, tiltStatus, suspended, enableTilt]);

  /**
   * Tilt listener, only while tilt is ready and shown. Straight ahead is the one saved by Recentre; with none saved,
   * the first reading after enabling (or unpausing) becomes it. It is kept in the screen's own terms, so it still
   * holds after the screen flips to the other landscape (tilt-steer.ts). A browser with the API but no sensor (a
   * laptop, the iOS simulator, some tablets) sends nothing, or only empty readings: after a quiet spell the slider
   * takes over.
   */
  useEffect(() => {
    if (!tiltSteer || tiltStatus !== "ready" || suspended) return;
    tiltNeedsZero.current = tiltTuning.current.savedZero === null;
    let heard = false;
    let smoothedDeg: number | null = null;
    let lastTs = 0;
    let lastPortrait: boolean | null = null;
    const zeroSamples: number[] = [];
    const silent = window.setTimeout(() => {
      if (!heard) setTiltStatus("unsupported");
    }, TILT_SILENT_MS);
    const onOrientation = (ev: DeviceOrientationEvent) => {
      if (ev.beta === null && ev.gamma === null) return;
      heard = true;
      const frameAngle = currentSensorFrameAngle();
      const deg = screenTiltDeg(ev.beta, ev.gamma, frameAngle);
      if (deg === null) return;
      // Portrait uses a different angle scale than landscape: re-zero cleanly on portrait<->landscape switch
      const isPortrait = ((Math.round(frameAngle / 90) % 2) + 2) % 2 === 0;
      if (lastPortrait !== null && lastPortrait !== isPortrait) {
        smoothedDeg = null;
        if (tiltTuning.current.savedZero === null) {
          tiltNeedsZero.current = true;
          zeroSamples.length = 0;
        }
      }
      lastPortrait = isPortrait;
      if (tiltNeedsZero.current) {
        // Average the first few readings (~65 ms) so unpause tap jolt isn't locked in as straight ahead
        zeroSamples.push(deg);
        tiltZero.current = averageTiltDeg(zeroSamples) ?? deg;
        if (zeroSamples.length >= 4) {
          tiltNeedsZero.current = false;
          zeroSamples.length = 0;
        }
      }
      const now = performance.now();
      const dtSec = lastTs > 0 ? (now - lastTs) / 1000 : 0;
      lastTs = now;
      smoothedDeg = smoothTiltDeg(smoothedDeg, deg, dtSec);
      const { rangeDeg, linearity, deadZoneDeg, invert } = tiltTuning.current;
      setSteer(tiltSteerValue(smoothedDeg, rangeDeg, { zeroDeg: tiltZero.current, invert, deadZoneDeg, linearity }));
    };
    window.addEventListener("deviceorientation", onOrientation);
    return () => {
      window.clearTimeout(silent);
      window.removeEventListener("deviceorientation", onOrientation);
      setSteer(0);
    };
  }, [tiltSteer, tiltStatus, suspended, setSteer, setTiltStatus]);

  /** Taken for sensorless after a quiet start: a real reading arriving later still hands steering back to tilt */
  useEffect(() => {
    if (!tiltSteer || tiltStatus !== "unsupported" || suspended || !("DeviceOrientationEvent" in window)) return;
    const onOrientation = (ev: DeviceOrientationEvent) => {
      if (ev.beta !== null || ev.gamma !== null) setTiltStatus("ready");
    };
    window.addEventListener("deviceorientation", onOrientation);
    return () => window.removeEventListener("deviceorientation", onOrientation);
  }, [tiltSteer, tiltStatus, suspended, setTiltStatus]);

  // Recentre: the screen's tilt now (averaged over a moment, past the tap's jolt) becomes straight ahead, saved
  const recentring = useRef(false);
  const onRecentre = () => {
    if (recentring.current) return;
    recentring.current = true;
    void readScreenTilt().then((deg) => {
      recentring.current = false;
      if (deg === null) return;
      tiltZero.current = deg;
      tiltNeedsZero.current = false;
      onCalibrateTilt?.(deg);
    });
  };
  // On the release, like the first tap: the press is no user gesture to iOS
  const onRetryTilt = () => {
    if (statusRef.current === "off" || statusRef.current === "denied") void enableTilt();
  };

  // Tilt steers (or is about to): the pedals split. Refused or missing: the slider takes over, pedals on the right
  const tiltFallback = tiltSteer && (tiltStatus === "denied" || tiltStatus === "unsupported");
  const tilt = tiltSteer && !tiltFallback;

  // An automatic gearbox needs one gear button: reverse once the car has driven off and stopped (never on the grid),
  // or drive while in reverse. Downshifting from first at a standstill selects reverse in every car.
  const [drivenOffRun, setDrivenOffRun] = useState<number | null>(null);
  const speed = Math.abs(car.speedKmh);
  useEffect(() => {
    if (speed > DRIVEN_OFF_KMH && drivenOffRun !== car.runId) setDrivenOffRun(car.runId);
  }, [speed, car.runId, drivenOffRun]);
  const drivenOff = drivenOffRun === car.runId;
  const gearButton = !autoGearbox || car.lights ? null : car.gear < 0 ? (
    <GhostButton key="drive" label={lbl.drive} onTap={() => { touchInput.drive = true; }}>
      <span className="lc-disp text-[20px] leading-none">D</span>
    </GhostButton>
  ) : drivenOff && speed < REVERSE_OFFER_KMH ? (
    <GhostButton key="reverse" label={lbl.reverse} onTap={() => { touchInput.reverse = true; }}>
      <span className="lc-disp text-[20px] leading-none">R</span>
    </GhostButton>
  ) : null;

  const shiftDown = autoGearbox ? null : (
    <GhostButton key="down" label={lbl.shiftDown} onTap={() => queueTouchShift("down")}>
      <Icon name="shiftDown" size="md" />
    </GhostButton>
  );
  const shiftUp = autoGearbox ? null : (
    <GhostButton key="up" label={lbl.shiftUp} onTap={() => queueTouchShift("up")}>
      <Icon name="shiftUp" size="md" />
    </GhostButton>
  );
  const boost = car.hasErs ? (
    <GhostButton key="boost" label={lbl.boost} on={car.boostOn} dim={car.boostLocked} onTap={() => { touchInput.boost = true; }}>
      <Icon name="overtake" size="md" />
    </GhostButton>
  ) : null;
  // A 2026 F1 car's Overtake in a race: a press uses it for the rest of the lap once earned
  const overtake =
    car.hasErs && car.overtake !== null ? (
      <GhostButton
        key="overtake"
        label={lbl.overtake}
        on={car.overtake === "on" || car.overtake === "auto"}
        dim={car.overtake === "locked" || car.overtake === "lowGrip"}
        onTap={() => { touchInput.overtake = true; }}
      >
        <span className="text-[11px] font-semibold leading-none">{lbl.overtakeShort}</span>
      </GhostButton>
    ) : null;
  const aero = car.hasAero ? (
    <GhostButton
      key="aero"
      label={lbl.activeAero}
      on={car.aeroOpen}
      armed={car.aeroArmed}
      dim={!car.aeroOpen && !car.aeroArmed}
      onTap={() => { touchInput.aero = true; }}
    >
      <Icon name={car.aeroOpen ? "drsOpen" : "drsClosed"} size="md" />
    </GhostButton>
  ) : null;

  const headlights =
    onToggleHeadlights && (showHeadlights || headlightsOn) ? (
      <GhostButton
        key="headlights"
        label={lbl.headlights}
        on={Boolean(headlightsOn)}
        tone={HUD_GAIN}
        onTap={onToggleHeadlights}
      >
        <Icon name="headlights" size="md" />
      </GhostButton>
    ) : null;

  const buttonsMode = layout === "buttons";

  /** Tell the game loop whether an analogue steering source (slider or active tilt) currently owns `touchInput.steer` */
  useEffect(() => {
    touchInput.analogSteerActive = !suspended && (!buttonsMode || (tilt && tiltStatus === "ready"));
  }, [suspended, buttonsMode, tilt, tiltStatus]);

  // Where everything goes (touch-layout.ts): today's sizes for this screen, scaled and moved by the player's settings
  // as far as the room allows, reserving the widest button rows this car can show so none appearing moves anything
  const rootRef = useRef<HTMLDivElement | null>(null);
  // A long press opens no browser menu over a held control while driving (#324); under the pause menu and Settings,
  // where the controls stay mounted, a long press selects and copies as usual
  useEffect(() => (suspended ? undefined : blockLongPressMenu(window)), [suspended]);
  // The HUD's glass reads this off <html> and drops its backdrop blur while the controls are up, so no plate makes the
  // compositor re-blur the live road behind it every frame (`HUD_GLASS_FLAT`). A touch screen is a coarse pointer and
  // gets that from CSS alone; this is for the controls forced on where the pointer is not
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute(TOUCH_DRIVE_ATTR, "");
    return () => root.removeAttribute(TOUCH_DRIVE_ATTR);
  }, []);
  const screen = useTouchFrame(rootRef);
  const m = useMemo(() => touchMetrics(screen.width, screen.height), [screen.width, screen.height]);
  const hasErs = car.hasErs;
  const hasAero = car.hasAero;
  const lamps = Boolean(onToggleHeadlights);
  // The busiest this car could be (every driving button): a placed cluster is kept on screen at that width, and the
  // layout editor draws it, so a layout made in one car fits in another
  const widestSlots = useMemo(() => touchButtonSlots({ autoGearbox, hasErs: true, hasAero: true, headlights: true }, tilt), [autoGearbox, tilt]);
  const carSlots = useMemo(
    () => touchButtonSlots({ autoGearbox, hasErs, hasAero, headlights: lamps }, tilt),
    [autoGearbox, hasErs, hasAero, lamps, tilt],
  );
  const widestRows = useMemo(
    () => ({
      flat: touchClusters(m, { layout, tilt, tiltNote: tiltFallback, slots: widestSlots }),
      stacked: touchClusters(m, { layout, tilt, tiltNote: tiltFallback, slots: widestSlots, stack: true }),
    }),
    [m, layout, tilt, tiltFallback, widestSlots],
  );
  const panelsKey = hudPanelsKey(screen, hudLayout, hudScale);
  const seenPanels = useHudPanels(rootRef, !suspended, panelsKey);
  // Kept for the Settings preview, which draws the same panels while the drive is paused
  useEffect(() => rememberHudPanels(panelsKey, seenPanels), [panelsKey, seenPanels]);
  const ruledPanels = useMemo(
    () => (phoneHud ? phoneHudKeepOuts(screen.width, screen.height, screen.safe, hudScale) : NO_BOXES),
    [screen, phoneHud, hudScale],
  );
  const keepOuts = useMemo(() => [TOUCH_CHROME, ...ruledPanels, ...seenPanels], [ruledPanels, seenPanels]);
  const carRows = useMemo(
    () => ({
      flat: touchClusters(m, { layout, tilt, tiltNote: tiltFallback, slots: carSlots }),
      stacked: touchClusters(m, { layout, tilt, tiltNote: tiltFallback, slots: carSlots, stack: true }),
    }),
    [m, layout, tilt, tiltFallback, carSlots],
  );
  const rows = editing ? widestRows : carRows;
  // A panel first seen mid-drive moves the controls only if it would sit over them; another screen, HUD or setting
  // fits them again from the start. The fit says whether overtake and the headlamp stack over the other buttons, so a
  // panel that leaves the controls be leaves the rows be too.
  const lastFit = useRef<{ key: unknown[]; keepOuts: Box[]; fitted: { fits: TouchFits; keepOuts: Box[] } } | null>(null);
  const fitted = useMemo(() => {
    const key = [screen, rows, size, inset, lift, panelsKey, phoneHud];
    const prev = lastFit.current;
    if (prev && prev.key.every((v, i) => v === key[i])) {
      const added = keepOuts.filter((k) => !prev.keepOuts.includes(k));
      const items = [...prev.fitted.fits.flat.items, ...(prev.fitted.fits.stacked?.items ?? [])];
      const clear = added.every((k) => items.every((it) => !boxesTouch(it.box, k)));
      if (clear) {
        lastFit.current = { ...prev, keepOuts };
        return prev.fitted;
      }
    }
    const input = { width: screen.width, height: screen.height, safe: screen.safe, clusters: rows.flat, keepOuts, size, inset, lift };
    const next = { fits: fitTouchLayouts(input, rows.stacked), keepOuts };
    lastFit.current = { key, keepOuts, fitted: next };
    return next;
  }, [screen, rows, keepOuts, size, inset, lift, panelsKey, phoneHud]);
  // Then the clusters the player placed in the layout editor, for this orientation, where they put them; stacked
  // unless that runs the extra row into something they placed
  const orientation = touchOrientation(screen.width, screen.height);
  const layoutParts = parts?.[orientation];
  const legacyShifts = !parts?.split?.[orientation];
  const placedRows = useMemo(() => {
    const { fits } = fitted;
    const frame = fits.flat.frame;
    const flatCtx: TouchPartsContext = { clusters: rows.flat, widest: widestRows.flat, frame };
    const flat = { fit: fits.flat, ctx: flatCtx, shown: placeTouchParts(fits.flat, flatCtx, layoutParts, { legacyShifts }) };
    if (!fits.stacked || !touchStackKeepsTop(rows.stacked, layoutParts)) return { stack: false, clusters: rows.flat, widest: widestRows.flat, ...flat };
    const stackedCtx: TouchPartsContext = { clusters: rows.stacked, widest: widestRows.stacked, frame };
    const shownStacked = placeTouchParts(fits.stacked, stackedCtx, layoutParts, { legacyShifts });
    if (touchStackCollides(flat.shown, shownStacked, fitted.keepOuts)) return { stack: false, clusters: rows.flat, widest: widestRows.flat, ...flat };
    return { stack: true, clusters: rows.stacked, widest: widestRows.stacked, fit: fits.stacked, ctx: stackedCtx, shown: shownStacked };
  }, [fitted, rows, widestRows, layoutParts, legacyShifts]);
  const { clusters, fit, shown } = placedRows;
  const partsCtx = placedRows.ctx;
  // The driving buttons the player hid here: not drawn (the rest of the row closes up), and in the layout editor drawn
  // faint so they can be picked and shown again
  const hiddenButtons = useMemo(() => touchHiddenButtons(parts, orientation), [parts, orientation]);
  /** How solid a control is drawn: the player's opacity, faint for one hidden in the editor; null for one not drawn */
  const controlOpacity = (id: PlacedItem["id"], side: PlacedItem["side"]): number | null => {
    if (id === "note" || id === "centre") return 1;
    const part = touchPartOf(id, side);
    const hideId = part ? touchHideIdOf(part) : null;
    if (hideId && hiddenButtons.has(hideId)) return editing ? HIDDEN_IN_EDITOR : null;
    return opacity;
  };

  // The driving buttons still in the row, where they sit in it: the editor draws every one the row can hold
  const rowButtons = (up: ReadonlySet<TouchButtonId> | null) => touchButtonItems(shown, clusters, up);

  // While the layout editor is open it frames each cluster where it is drawn, and each driving button, and moves them
  // by this screen's rules
  useEffect(() => {
    if (!editing) return;
    const inRow = touchButtonItems(shown, clusters, null);
    const boxes = touchPartBoxes({ ...shown, items: [...shown.items, ...inRow] });
    // The row's frame is the buttons left in it, not all the room kept for them; with none left, it has none
    const rowPart = touchPartOf("buttons", "right");
    if (rowPart && clusters.right.some((it) => it.block)) {
      const left = inRow.filter((it) => it.side === "right").map((it) => it.box);
      if (left.length) {
        const x = Math.min(...left.map((b) => b.x));
        const y = Math.min(...left.map((b) => b.y));
        boxes[rowPart] = { x, y, w: Math.max(...left.map((b) => b.x + b.w)) - x, h: Math.max(...left.map((b) => b.y + b.h)) - y };
      } else delete boxes[rowPart];
    }
    const target: TouchEditTarget = {
      frame: screen,
      orientation,
      tilt,
      boxes: Object.fromEntries(
        Object.entries(boxes).map(([id, b]) => [id, { x: b.x + screen.safe.left, y: b.y + screen.safe.top, w: b.w, h: b.h }]),
      ),
      sides: Object.fromEntries(TOUCH_PART_IDS.flatMap((id) => {
        const side = touchPartSide(clusters, id);
        return side ? [[id, side]] : [];
      })),
      rowOf: Object.fromEntries(inRow.flatMap((it) => {
        const row = touchPartOf("buttons", it.side);
        return row ? [[it.id, row]] : [];
      })),
      partOf: (id) => {
        if (isTouchButtonId(id)) {
          const it = layoutParts?.[id] ? null : inRow.find((b) => b.id === id);
          return layoutParts?.[id] ?? (it ? touchButtonPart(partsCtx, it) : null);
        }
        const side = touchPartSide(clusters, id);
        return (
          layoutParts?.[id] ??
          (legacyShifts
            ? id === "shiftDown" && side === "left"
              ? layoutParts?.gearButtons
              : (id === "shiftUp" || id === "shiftDown") && side === "right"
                ? layoutParts?.buttons
                : undefined
            : undefined) ??
          touchPartFromFit(fit, partsCtx, id)
        );
      },
      clamp: (id, part) => clampTouchPart(partsCtx, id, part),
    };
    setTouchEditTarget(target);
    return () => setTouchEditTarget(null);
  }, [editing, shown, screen, orientation, tilt, clusters, layoutParts, legacyShifts, fit, partsCtx]);

  const pedalSize = { w: m.holdPedalW, h: m.holdPedalH };
  const steerSize = { w: m.holdSteerW, h: m.holdSteerH };
  /**
   * A control where the layout put it: drawn at its 100 % size and scaled from the corner nearest its side of the
   * screen, so its box is the layout's box. Nothing when the control is not up.
   */
  const placed = (id: PlacedItem["id"], side: "left" | "right", node: React.ReactNode) => {
    const it = shown.items.find((p) => p.id === id && p.side === side);
    const alpha = controlOpacity(id, side);
    if (!it || !node || alpha === null) return null;
    const b = it.box;
    return (
      <div
        className="absolute"
        style={{
          [side]: side === "left" ? b.x : shown.frame.W - b.x - b.w,
          bottom: shown.frame.H - b.y - b.h,
          ...(it.scale !== 1 ? { transform: `scale(${it.scale})`, transformOrigin: `bottom ${side}` } : null),
          ...(alpha < 1 ? { opacity: alpha } : null),
        }}
      >
        {node}
      </div>
    );
  };

  // When the player swapped or dragged the pedals to the left half of the screen, mirror the pedal order (throttle
  // outer-left, brake inboard); the driving buttons' row fills from that side too (touch-layout.ts `touchButtonItems`)
  const pedalsItem = shown.items.find((p) => p.id === "pedals");
  const pedalsOnLeft = Boolean(pedalsItem && pedalsItem.box.x + pedalsItem.box.w / 2 < shown.frame.W / 2);

  const brakeSpec: PairButtonSpec = { label: lbl.brake, color: HUD_BRAKE, icon: "brake", pressed: vis.brakeBtn, onChange: setBrakeBtn, auto: autoBrake, autoLabel: lbl.auto };
  const throttleSpec: PairButtonSpec = { label: lbl.throttle, color: HUD_THROTTLE, icon: "keyUp", pressed: vis.throttleBtn, onChange: setThrottleBtn, auto: autoThrottle, autoLabel: lbl.auto };

  const brakePedal = buttonsMode ? (
    <HoldButton
      label={lbl.brake}
      color={HUD_BRAKE}
      icon="brake"
      pressed={vis.brakeBtn}
      onChange={setBrakeBtn}
      suspended={suspended}
      size={pedalSize}
      phone={m.phone}
      auto={autoBrake}
      autoLabel={lbl.auto}
    />
  ) : (
    <Pedal
      label={lbl.brake}
      width={m.pedalW}
      height={m.pedalH}
      phone={m.phone}
      color={HUD_BRAKE}
      icon="brake"
      value={vis.brake}
      onChange={setBrake}
      suspended={suspended}
      auto={autoBrake}
      autoLabel={lbl.auto}
    />
  );
  const throttlePedal = buttonsMode ? (
    <HoldButton
      label={lbl.throttle}
      color={HUD_THROTTLE}
      icon="keyUp"
      pressed={vis.throttleBtn}
      onChange={setThrottleBtn}
      suspended={suspended}
      size={pedalSize}
      phone={m.phone}
      auto={autoThrottle}
      autoLabel={lbl.auto}
    />
  ) : (
    <Pedal
      label={lbl.throttle}
      width={m.pedalW}
      height={m.pedalH}
      phone={m.phone}
      color={HUD_THROTTLE}
      icon="keyUp"
      value={vis.throttle}
      onChange={setThrottle}
      suspended={suspended}
      auto={autoThrottle}
      autoLabel={lbl.auto}
    />
  );
  const pedalPair = buttonsMode ? (
    <HoldButtonPair
      left={pedalsOnLeft ? throttleSpec : brakeSpec}
      right={pedalsOnLeft ? brakeSpec : throttleSpec}
      suspended={suspended}
      size={pedalSize}
      gap={m.holdGap}
      phone={m.phone}
    />
  ) : (
    <div className="flex" style={{ gap: m.pedalGap }}>
      {pedalsOnLeft ? throttlePedal : brakePedal}
      {pedalsOnLeft ? brakePedal : throttlePedal}
    </div>
  );
  const steerControl = buttonsMode ? (
    <HoldButtonPair
      left={{ label: lbl.steerLeft, color: HUD_VOLT, icon: "keyLeft", pressed: vis.steerLeft, onChange: setSteerLeft }}
      right={{ label: lbl.steerRight, color: HUD_VOLT, icon: "keyRight", pressed: vis.steerRight, onChange: setSteerRight }}
      suspended={suspended}
      size={steerSize}
      gap={m.holdGap}
      phone={m.phone}
    />
  ) : layout === "wheel" ? (
    <SteerWheel
      label={lbl.steering}
      size={m.wheelSize}
      value={vis.steer}
      onChange={setSteer}
      suspended={suspended}
      sensitivity={steerSensitivity}
    />
  ) : (
    <SteerPad
      label={lbl.steering}
      width={m.padW}
      height={m.padH}
      value={vis.steer}
      onChange={setSteer}
      suspended={suspended}
      sensitivity={steerSensitivity}
    />
  );
  /**
   * Driving buttons over a pedal; nothing at all when the car and gearbox use none.
   * Right-aligned clusters (`align === "end"`) expect buttons in right-to-left priority order so `flex-row-reverse`
   * keeps the primary buttons anchored to the right edge and `flex-wrap-reverse` wraps overflow upward on narrow
   * portrait phones (three to a row) — keeping clear of `TiltNote` and never shifting existing buttons when
   * `Headlights` appears or disappears.
   */
  const editSlots = editing ? widestSlots : null;
  // In the layout editor a row is as long as it can get: the buttons up now, then a ring for each the car could add
  const withSlots = (buttons: React.ReactNode[], slots: number, key: string) => {
    const up = buttons.filter(Boolean);
    if (editSlots) for (let i = up.length; i < slots; i++) up.push(<GhostSlot key={`${key}-${i}`} />);
    return up;
  };
  const buttonRow = (buttons: React.ReactNode[], align: "start" | "end", slotSide: "left" | "right" = align === "end" ? "right" : "left") => {
    const up = withSlots(buttons, editSlots ? (slotSide === "right" ? editSlots.right : editSlots.left) : 0, "slot");
    if (!up.length) return null;
    if (align === "end") {
      const maxWidth = Number.isFinite(m.rowMax) ? m.rowMax * m.button + (m.rowMax - 1) * m.buttonGap : undefined;
      return (
        <div className="flex flex-row-reverse flex-wrap-reverse justify-start" style={{ gap: m.buttonGap, maxWidth }}>
          {up}
        </div>
      );
    }
    return <div className="flex justify-start" style={{ gap: m.buttonGap }}>{up}</div>;
  };
  /**
   * The right cluster's driving buttons, each where the layout put it: in their row (one, or overtake and the headlamp
   * over the rest), or where the player placed it on its own. The layout editor draws every one the row can hold, those
   * not up now as rings with their sign.
   */
  const buttonNodes: Record<TouchButtonId, React.ReactNode> = { aero, boost, overtake, reverse: tilt ? null : gearButton, headlights };
  const buttonSigns: Record<TouchButtonId, React.ReactNode> = {
    aero: <Icon name="drsClosed" size="md" />,
    boost: <Icon name="overtake" size="md" />,
    overtake: <span className="text-[11px] font-semibold leading-none">{lbl.overtakeShort}</span>,
    reverse: <span className="lc-disp text-[20px] leading-none">R</span>,
    headlights: <Icon name="headlights" size="md" />,
  };
  // A hidden button is as one not up: the rest of its row closes up
  const upButtons = new Set((Object.keys(buttonNodes) as TouchButtonId[]).filter((id) => buttonNodes[id] && !hiddenButtons.has(id)));
  const drivingButtons = [...shown.items.filter((it) => isTouchButtonId(it.id)), ...rowButtons(editing ? null : upButtons)].map((it) => {
    const id = it.id as TouchButtonId;
    const node = buttonNodes[id] ?? (editing ? <GhostSlot>{buttonSigns[id]}</GhostSlot> : null);
    const alpha = it.side === "centre" ? null : controlOpacity(id, it.side);
    if (!node || it.side === "centre" || alpha === null) return null;
    const b = it.box;
    return (
      <div
        key={`button-${id}`}
        className="absolute"
        style={{
          [it.side]: it.side === "left" ? b.x : shown.frame.W - b.x - b.w,
          bottom: shown.frame.H - b.y - b.h,
          ...(it.scale !== 1 ? { transform: `scale(${it.scale})`, transformOrigin: `bottom ${it.side}` } : null),
          ...(alpha < 1 ? { opacity: alpha } : null),
        }}
      >
        {node}
      </div>
    );
  });

  return (
    <div
      ref={rootRef}
      data-touch-controls=""
      className="lc-safe-frame pointer-events-none fixed z-30 touch-none select-none [-webkit-touch-callout:none]"
      style={{ "--lc-touch-button": `${m.button}px` } as React.CSSProperties}
    >
      {/* Top-left: pause, camera and (tilt steering) recentre — max 3 buttons (164 px) so it stays clear of PhoneHud */}
      <div className="absolute flex gap-2" style={{ top: TOUCH_CHROME.y, left: TOUCH_CHROME.x }}>
        <ChromeButton label={lbl.pause} icon="pause" onTap={onPause} />
        <ChromeButton label={lbl.camera} icon="camera" onTap={onCycleCamera} />
        {tilt && tiltStatus === "ready" ? <ChromeButton label={lbl.recentreTilt} icon="tilt" onTap={onRecentre} /> : null}
      </div>

      {tilt ? (
        <>
          {/* Bottom-left: brake under the left thumb, with shift-down (manual) or reverse/drive (auto) independently movable */}
          {placed("shiftDown", "left", shiftDown)}
          {placed("buttons", "left", buttonRow([gearButton], "start", "left"))}
          {placed("brake", "left", brakePedal)}
          {/* Bottom-centre: the steering readout, or why tilt is not steering yet */}
          <div className="absolute left-1/2 -translate-x-1/2" style={{ bottom: 18 }}>
            {tiltStatus === "ready" ? (
              <TiltMeter value={vis.steer} />
            ) : (
              <TiltNote maxWidth={shown.noteMaxW.centre}>{tiltStatus === "asking" ? lbl.allowMotion : lbl.tapForTilt}</TiltNote>
            )}
          </div>
          {/* Bottom-right: throttle under the right thumb, shift-up and auxiliary buttons above it */}
          {placed("shiftUp", "right", shiftUp)}
          {drivingButtons}
          {placed("throttle", "right", throttlePedal)}
        </>
      ) : (
        <>
          {/* Bottom-left: steering control (and why tilt is not steering, when it was chosen) */}
          {placed(
            "note",
            "left",
            tiltFallback ? (
              tiltStatus === "denied" ? (
                <TiltNote maxWidth={shown.noteMaxW.left} onRetry={onRetryTilt}>{lbl.tiltBlocked}</TiltNote>
              ) : (
                <TiltNote maxWidth={shown.noteMaxW.left}>{lbl.noTiltSensor}</TiltNote>
              )
            ) : null,
          )}
          {placed("steer", "left", steerControl)}
          {/* Over the steering: shift-down for the left thumb (a manual gearbox with the slider or the wheel, #396) */}
          {placed("shiftDown", "left", shiftDown)}
          {/* Bottom-right: shift-up at the row's inner end (both shifts over the pedals with the buttons layout),
              each independently movable, and the auxiliary driving buttons above the pedals */}
          {placed("shiftUp", "right", shiftUp)}
          {placed("shiftDown", "right", shiftDown)}
          {drivingButtons}
          {placed("pedals", "right", pedalPair)}
        </>
      )}
    </div>
  );
};

/** Two boxes closer than the layout's gap to a HUD panel */
const boxesTouch = (a: Box, b: Box) => a.x < b.x + b.w + 8 && b.x < a.x + a.w + 8 && a.y < b.y + b.h + 8 && b.y < a.y + a.h + 8;

export const TouchControls = React.memo(TouchControlsView);
