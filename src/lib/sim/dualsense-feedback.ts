import type { CarTelemetry } from "@/types/f1";
import type { DualSenseSettings } from "@/lib/settings/player-settings";
import { slopeZones, TRIGGER_OFF, type DualSenseOutput, type LedBrightness, type MicLed, type TriggerEffect } from "@/lib/input/dualsense-protocol";
import { SILENT_HAPTICS, type HapticParams } from "@/lib/input/dualsense-audio-haptics";
import {
  createRumbleCues,
  createRumbleMixState,
  hapticMagnitudes,
  kerbHitRateHz,
  kerbSides,
  layerRumble,
  resetRumbleMixState,
  triggerCues,
} from "./gamepad-haptics";
import { revRangeFor } from "./rev-range";

/**
 * What the DualSense says about the car, frame by frame: the adaptive triggers, the rumble emulation, the HD haptics
 * (USB) and the lights. The cues are the ones the Gamepad API rumble uses (gamepad-haptics.ts); here each goes where
 * the DualSense can say it best.
 *
 * L2 is the brake pedal: a resistance that firms up through the travel, replaced by a vibration while ABS works or a
 * wheel locks, and by a light buzz as the tyres near their limit with ABS off. R2 is the throttle: a light resistance,
 * a buzz while the rears spin or traction control cuts, and a faint one nearing the limit with traction control off.
 * The HD haptics play each cue on the side it happens (left wheels in the left grip). The lightbar follows the revs
 * and the player LEDs are rev lights; the mic LED shows the overtake boost.
 */

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const level8 = (v: number) => Math.min(8, Math.max(1, Math.round(v)));

/** Trigger vibration rates (Hz): ABS, lock-up, TC cut, surface-aware wheelspin, redline, speed limiter, shifts, limit */
const ABS_TRIGGER_HZ = 20;
const LOCK_TRIGGER_HZ = 12;
const TC_TRIGGER_HZ = 18;
const SPIN_TRIGGER_HZ = 35;
const SPIN_GRASS_HZ = 16;
const SPIN_ROUGH_HZ = 24;
const SPIN_WET_HZ = 55;
const REV_LIMITER_TRIGGER_HZ = 50;
const SPEED_LIMITER_TRIGGER_HZ = 28;
const SHIFT_KICK_R2_HZ = 18;
const SHIFT_KICK_L2_HZ = 14;
const LIMIT_TRIGGER_HZ = 40;
/** Shift-light blink rate on the lightbar and LEDs past the shift point (ms per half period) */
const BLINK_MS = 125;
/** Discrete steps across the lightbar rev sweep, avoiding redundant HID writes on tiny RPM changes */
const LIGHTBAR_SWEEP_STEPS = 16;
/** A trigger vibration is held this long (s) after its cue drops, so a cue flickering for a frame does not flip modes */
const TRIGGER_HOLD_S = 0.15;
/** Crisp tactile trigger pulse duration (s) on gear change */
const SHIFT_KICK_S = 0.06;
/** Short hold (s) on the rev-limiter buzz so bouncing against the limiter stays steady */
const REV_BUZZ_HOLD_S = 0.09;
/**
 * Share of the kerb pulse also sent to the low motor. The pad's rumble emulation is light on the high motor alone, so
 * kerbs there were easy to miss
 */
const KERB_LOW_MOTOR = 0.85;
/** Nominal kerb ridge spacing (m) when the track uses painted/serrated kerbs without measured slot rate */
const KERB_RIDGE_SPACING_M = 0.65;
/** Minimum gap (s) between directional kerb entry/exit lip pulses on the same side */
const KERB_EDGE_COOLDOWN_S = 0.05;
/** Player 1's LED (the middle one), shown out of the car */
const IDLE_PLAYER_LEDS = 0b00100;

export interface DualSenseFrameInput {
  telemetry: CarTelemetry;
  dtS: number;
  /** In the car with the session running (not paused, not in the menus) */
  driving: boolean;
  /** The pad rumble switch: rumble and HD haptics */
  rumbleOn: boolean;
  settings: DualSenseSettings;
  /** Trigger limit buzz even with ABS / traction control on */
  triggerSlipAlwaysOn: boolean;
  /** False when the pedals are on the right stick: L2 / R2 shift gears then, so they get no resistance or buzz */
  triggerPedals?: boolean;
  /** The driver colour (#RRGGBB) */
  driverColor: string;
  /** The HD haptics synth is playing: the rumble emulation stays off so it does not take the actuators over */
  hdHaptics: boolean;
  /** The vehicle model, for the rev-light range when the telemetry names no car */
  vehicle?: string;
}

export interface DualSenseFrame {
  output: DualSenseOutput;
  haptics: HapticParams;
  /** A gear change this frame: a short knock in the HD haptics */
  shift: boolean;
  /** Directional kerb climb/drop lip impulse on the left / right grip (0..1) */
  kerbEdgeL: number;
  kerbEdgeR: number;
}

export function hexColor(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [225, 6, 0];
  const v = parseInt(m[1] as string, 16);
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
}

/** Scale an RGB triplet by brightness (0..1), returning unmodified values at full brightness */
export function scaleLightbar(rgb: readonly [number, number, number], brightness: number): [number, number, number] {
  const k = clamp01(brightness);
  if (k >= 1) return [rgb[0], rgb[1], rgb[2]];
  return [Math.round(rgb[0] * k), Math.round(rgb[1] * k), Math.round(rgb[2] * k)];
}

/** Maps the 0..1 brightness slider to the pad's three hardware player-LED brightness levels */
export function playerLedBrightness(brightness: number): LedBrightness {
  const k = clamp01(brightness);
  return k > 0.66 ? "high" : k > 0.33 ? "medium" : "low";
}

/** Lightbar colour for the revs: green, through yellow to red across the rev-light range, blinking blue at the shift */
export function revLightbar(rpm: number, range: readonly [number, number], nowMs: number): [number, number, number] {
  const [lo, hi] = range;
  if (!Number.isFinite(rpm) || !(hi > lo)) return [0, 40, 10];
  if (rpm >= hi) return Math.floor(nowMs / BLINK_MS) % 2 === 0 ? [0, 60, 255] : [0, 0, 0];
  const f = (rpm - lo) / (hi - lo);
  if (f < 0) {
    const idleStep = Math.floor(clamp01(rpm / lo) * 8) / 8;
    return [0, 40 + Math.round(60 * idleStep), 10];
  }
  const q = Math.floor(f * LIGHTBAR_SWEEP_STEPS) / LIGHTBAR_SWEEP_STEPS;
  // Green → yellow over the first half, yellow → red over the second
  return q < 0.5 ? [Math.round(510 * q), 220, 0] : [255, Math.round(220 * (1 - (q - 0.5) * 2)), 0];
}

/** Five rev lights filling left to right across the range, all blinking past the shift point */
export function revPlayerLeds(rpm: number, range: readonly [number, number], nowMs: number): number {
  const [lo, hi] = range;
  if (!Number.isFinite(rpm) || rpm < lo || !(hi > lo)) return 0;
  if (rpm >= hi) return Math.floor(nowMs / BLINK_MS) % 2 === 0 ? 0b11111 : 0;
  const lit = Math.min(5, 1 + Math.floor(((rpm - lo) / (hi - lo)) * 5));
  return (1 << lit) - 1;
}

/** Brake trigger (L2) */
export function brakeTriggerEffect(
  t: CarTelemetry,
  strength: number,
  cues: ReturnType<typeof triggerCues>,
  options?: { thresholdWall?: boolean }
): TriggerEffect {
  const s = clamp01(strength);
  if (s <= 0) return TRIGGER_OFF;
  if (cues.locking) {
    const amplitude = level8(2 + 6 * s * (0.4 + 0.6 * cues.lockScale));
    return { mode: "vibration", position: 1, amplitude, frequencyHz: cues.absActive ? ABS_TRIGGER_HZ : LOCK_TRIGGER_HZ };
  }
  if (cues.brakeLimit > 0) {
    return { mode: "vibration", position: 1, amplitude: level8(1 + 3 * s * (cues.brakeLimit / 0.4)), frequencyHz: LIMIT_TRIGGER_HZ };
  }
  if (options?.thresholdWall) {
    // Progressive ramp up to zone 6, then a distinct firm threshold step from 70% travel onward for ABS-off modulation
    const preMax = Math.max(1, Math.round(1 + 3 * s));
    const wall = Math.min(8, Math.max(preMax + 2, Math.round(2 + 6 * s)));
    const zones = slopeZones(1, 6, 1 + s, preMax);
    zones[7] = wall;
    zones[8] = wall;
    zones[9] = Math.min(8, wall + 1);
    return { mode: "zones", strengths: zones };
  }
  // A pedal that firms up: free over the first tenth, then a ramp to its stiffest from about 70 % travel
  return { mode: "zones", strengths: slopeZones(1, 7, 1 + 2 * s, 2 + 6 * s) };
}

/** Surface-aware wheelspin feel on R2: chunky on grass, textured on run-off/kerb, light and sharp in wet, crisp on dry asphalt */
function wheelspinProfile(t: CarTelemetry): { frequencyHz: number; ampScale: number } {
  const rl = t.wheelSurfaces?.[2];
  const rr = t.wheelSurfaces?.[3];
  if (rl === "grass" || rr === "grass") return { frequencyHz: SPIN_GRASS_HZ, ampScale: 1.15 };
  if (rl === "runoff" || rr === "runoff" || rl === "kerb" || rr === "kerb") return { frequencyHz: SPIN_ROUGH_HZ, ampScale: 1 };
  if (t.lowGrip) return { frequencyHz: SPIN_WET_HZ, ampScale: 0.7 };
  return { frequencyHz: SPIN_TRIGGER_HZ, ampScale: 1 };
}

/** Throttle trigger (R2) */
export function throttleTriggerEffect(
  t: CarTelemetry,
  strength: number,
  cues: ReturnType<typeof triggerCues>,
  options?: { revLimiter?: boolean; speedLimiter?: boolean }
): TriggerEffect {
  const s = clamp01(strength);
  if (s <= 0) return TRIGGER_OFF;
  if (cues.spinning) {
    if (cues.tcActive) {
      const amplitude = level8(1 + 7 * s * (0.3 + 0.7 * cues.spinScale));
      return { mode: "vibration", position: 1, amplitude, frequencyHz: TC_TRIGGER_HZ };
    }
    const { frequencyHz, ampScale } = wheelspinProfile(t);
    const amplitude = level8(1 + 7 * s * ampScale * (0.3 + 0.7 * cues.spinScale));
    return { mode: "vibration", position: 1, amplitude, frequencyHz };
  }
  if (options?.revLimiter) {
    return { mode: "vibration", position: 1, amplitude: level8(2 + 4 * s), frequencyHz: REV_LIMITER_TRIGGER_HZ };
  }
  if (options?.speedLimiter) {
    return { mode: "vibration", position: 2, amplitude: level8(1 + 2 * s), frequencyHz: SPEED_LIMITER_TRIGGER_HZ };
  }
  if (cues.throttleLimit > 0) {
    return { mode: "vibration", position: 1, amplitude: level8(1 + 2 * s * (cues.throttleLimit / 0.4)), frequencyHz: LIMIT_TRIGGER_HZ };
  }
  // Light: free over the first 30 % of travel, then the faintest resistance, a touch more near the end
  return { mode: "zones", strengths: slopeZones(3, 9, 1, 1 + 2 * s) };
}

/** Per-wheel kerb contact flags (FL, FR, RL, RR) from wheelSurfaces or side flags */
function wheelOnKerb(t: CarTelemetry, i: number): boolean {
  if (t.wheelSurfaces?.[i] === "kerb") return true;
  return i === 0 || i === 2 ? Boolean(t.onKerbLeft) : Boolean(t.onKerbRight);
}

/** Per-side suspension shock bump (0..1) from loaded wheel damper velocity, for kerb edges and road steps */
function sideSuspensionBump(t: CarTelemetry, frontIdx: number, rearIdx: number): number {
  const vel = t.suspensionVelocityMs;
  if (!vel) return 0;
  const loads = t.wheelLoadsN;
  const wheelBump = (i: number) => {
    const load = loads ? (loads[i] ?? 0) : 2000;
    const gate = smoothstep(200, 1000, load);
    return gate * smoothstep(0.14, 0.75, Math.abs(vel[i] ?? 0));
  };
  return Math.max(wheelBump(frontIdx), wheelBump(rearIdx));
}

export class DualSenseFeedback {
  private timeS = 0;
  private readonly mix = createRumbleMixState();
  private readonly cues = createRumbleCues();
  private lastGear = NaN;
  private shiftKickUntilS = 0;
  private shiftKickDown = false;
  private revBuzzUntilS = 0;
  private readonly prevWheelKerb: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private kerbEdgeNextL = 0;
  private kerbEdgeNextR = 0;
  private readonly held = { left: { effect: null as TriggerEffect | null, untilS: 0 }, right: { effect: null as TriggerEffect | null, untilS: 0 } };

  reset(): void {
    resetRumbleMixState(this.mix);
    this.lastGear = NaN;
    this.shiftKickUntilS = 0;
    this.shiftKickDown = false;
    this.revBuzzUntilS = 0;
    this.prevWheelKerb.fill(false);
    this.kerbEdgeNextL = 0;
    this.kerbEdgeNextR = 0;
    this.held.left.effect = null;
    this.held.right.effect = null;
  }

  /** A vibration goes out at once and outlasts its cue by {@link TRIGGER_HOLD_S}; a resistance waits for it */
  private hold(side: "left" | "right", effect: TriggerEffect): TriggerEffect {
    const h = this.held[side];
    if (effect.mode === "vibration") {
      h.effect = effect;
      h.untilS = this.timeS + TRIGGER_HOLD_S;
      return effect;
    }
    if (h.effect && this.timeS < h.untilS) return h.effect;
    h.effect = null;
    return effect;
  }

  frame(input: DualSenseFrameInput): DualSenseFrame {
    const { telemetry: t, settings } = input;
    this.timeS += Math.max(0, input.dtS);
    const nowMs = this.timeS * 1000;
    const brightness = settings.ledBrightness ?? 1;
    const ledBrightness = playerLedBrightness(brightness);
    const driverRgb = scaleLightbar(hexColor(input.driverColor), brightness);
    const idleLightbar = settings.lightbar === "off" ? ([0, 0, 0] as const) : driverRgb;

    if (!input.driving) {
      this.reset();
      return {
        output: {
          rumble: input.hdHaptics ? null : { low: 0, high: 0 },
          leftTrigger: TRIGGER_OFF,
          rightTrigger: TRIGGER_OFF,
          lightbar: idleLightbar,
          playerLeds: settings.revLeds ? IDLE_PLAYER_LEDS : 0,
          ledBrightness,
          micLed: "off",
        },
        haptics: SILENT_HAPTICS,
        shift: false,
        kerbEdgeL: 0,
        kerbEdgeR: 0,
      };
    }

    const range = revRangeFor(t.f12026?.carId ?? input.vehicle);
    const { weak, strong } = hapticMagnitudes(t, this.timeS, this.mix, this.cues);
    const tc = triggerCues(t, { triggerSlipAlwaysOn: input.triggerSlipAlwaysOn });

    // Directional kerb climb / drop lip impulses: even a brief 1-wheel apex clip kicks the grip on that side
    let kerbEdgeL = 0;
    let kerbEdgeR = 0;
    const edgeSpeed = smoothstep(12, 80, t.speedKmh);
    for (let i = 0; i < 4; i++) {
      const now = wheelOnKerb(t, i);
      const prev = this.prevWheelKerb[i]!;
      this.prevWheelKerb[i] = now;
      if (now !== prev && edgeSpeed > 0) {
        const strength = (now ? 0.9 : 0.55) * (0.45 + 0.55 * edgeSpeed);
        if (i === 0 || i === 2) {
          if (this.timeS >= this.kerbEdgeNextL) {
            kerbEdgeL = Math.max(kerbEdgeL, strength);
            this.kerbEdgeNextL = this.timeS + KERB_EDGE_COOLDOWN_S;
          }
        } else if (this.timeS >= this.kerbEdgeNextR) {
          kerbEdgeR = Math.max(kerbEdgeR, strength);
          this.kerbEdgeNextR = this.timeS + KERB_EDGE_COOLDOWN_S;
        }
      }
    }

    const rumbleGain = input.rumbleOn ? settings.rumbleStrength : 0;
    // The weak motor's kerb pulse, in step with it (hapticMagnitudes moved its phase on this frame)
    const kerbHit = this.cues.kerb > 0 && this.mix.kerbPhase < 0.5 ? this.cues.kerb : 0;
    const kerbEdgePeak = Math.max(kerbEdgeL, kerbEdgeR);
    const low = layerRumble(strong, Math.max(KERB_LOW_MOTOR * kerbHit, 0.7 * kerbEdgePeak));
    const rumble = input.hdHaptics ? null : { low: clamp01(low * rumbleGain), high: clamp01(weak * rumbleGain) };

    const gear = t.gear;
    const shift = Number.isFinite(this.lastGear) && gear !== this.lastGear && t.speedKmh > 2;
    if (shift && gear >= 1 && this.lastGear >= 1 && t.speedKmh > 10) {
      this.shiftKickUntilS = this.timeS + SHIFT_KICK_S;
      this.shiftKickDown = gear < this.lastGear;
    }
    this.lastGear = gear;

    if (t.throttle > 0.2 && gear >= 1 && t.rpm >= range[1]) {
      this.revBuzzUntilS = this.timeS + REV_BUZZ_HOLD_S;
    }
    const revLimiter = this.timeS < this.revBuzzUntilS && t.throttle > 0.15;
    const speedLimiter = Boolean(t.pit?.limiterOn) && t.throttle > 0.4 && t.speedKmh > 15;

    const triggers = settings.adaptiveTriggers && input.triggerPedals !== false;
    const s = clamp01(settings.triggerStrength);
    let leftTrigger: TriggerEffect = triggers
      ? this.hold("left", brakeTriggerEffect(t, s, tc, { thresholdWall: settings.brakeThresholdWall }))
      : TRIGGER_OFF;
    let rightTrigger: TriggerEffect = triggers
      ? this.hold("right", throttleTriggerEffect(t, s, tc, { revLimiter, speedLimiter }))
      : TRIGGER_OFF;

    // Crisp gear-shift impulse outside the 150 ms slip hold so it feels sharp and mechanical; never masks lock-up/wheelspin
    if (triggers && s > 0 && this.timeS < this.shiftKickUntilS) {
      if (!tc.spinning && t.throttle > 0.15) {
        rightTrigger = { mode: "vibration", position: 1, amplitude: level8(3 + 5 * s), frequencyHz: SHIFT_KICK_R2_HZ };
      }
      if (this.shiftKickDown && !tc.locking && t.brake > 0.15) {
        leftTrigger = { mode: "vibration", position: 1, amplitude: level8(2 + 4 * s), frequencyHz: SHIFT_KICK_L2_HZ };
      }
    }

    const lightbar =
      settings.lightbar === "revs"
        ? scaleLightbar(revLightbar(t.rpm, range, nowMs), brightness)
        : settings.lightbar === "driver"
          ? driverRgb
          : ([0, 0, 0] as const);
    const playerLeds = settings.revLeds ? revPlayerLeds(t.rpm, range, nowMs) : 0;
    const extraActive = t.ersBoostActive !== undefined ? Boolean(t.ersBoostActive || t.overtakeInUse) : Boolean(t.manualOverrideActive);
    const overtakeReady =
      t.ersBoostActive !== undefined
        ? Boolean(t.overtakeRace && !t.lowGrip && t.overtakeAvailable && !t.overtakeInUse)
        : Boolean(t.overtakeAvailable);
    const micLed: MicLed = extraActive ? "on" : overtakeReady ? "pulse" : "off";

    let haptics = SILENT_HAPTICS;
    if (input.hdHaptics && input.rumbleOn) {
      const c = this.cues;
      const slip = t.wheelSlipRatios;
      const lockAt = (i: number) => (t.speedKmh > 30 ? 0.8 * smoothstep(0.12, 0.45, -(slip[i] ?? 0)) : 0);
      const spinAt = (i: number) => 0.6 * smoothstep(0.12, 0.5, slip[i] ?? 0);
      const rough = c.roughWheels;
      const speedMs = Math.max(0, t.speedKmh / 3.6);
      const engineOn = t.rpm > 500 ? 1 : 0;
      // Each side's kerb strikes as hard as the kerb hits that side's tyres, one knock per ridge at real spacing
      const [shareL, shareR] = kerbSides(t);
      const shareTop = Math.max(shareL, shareR);
      const hitHz = kerbHitRateHz(t);
      haptics = {
        gain: settings.hapticStrength,
        kerbL: shareTop > 0 ? (c.kerb * shareL) / shareTop : 0,
        kerbR: shareTop > 0 ? (c.kerb * shareR) / shareTop : 0,
        kerbHz: Math.min(55, Math.max(6, hitHz > 0 ? hitHz : speedMs / KERB_RIDGE_SPACING_M)),
        bumpL: sideSuspensionBump(t, 0, 2),
        bumpR: sideSuspensionBump(t, 1, 3),
        roughL: clamp01(((rough[0] + rough[2]) / 2) * 1.5 + c.texture * 0.6),
        roughR: clamp01(((rough[1] + rough[3]) / 2) * 1.5 + c.texture * 0.6),
        lockL: lockAt(0),
        lockR: lockAt(1),
        spinL: spinAt(2),
        spinR: spinAt(3),
        scrub: c.scrub,
        slide: c.rearSlide,
        impact: c.impact,
        engine: engineOn * settings.engineHaptics * (0.05 + 0.12 * clamp01(t.throttle)),
        engineHz: Math.min(160, Math.max(20, t.rpm / 80)),
      };
    }

    const hdOn = input.hdHaptics && input.rumbleOn;
    return {
      output: { rumble, leftTrigger, rightTrigger, lightbar, playerLeds, ledBrightness, micLed },
      haptics,
      shift: shift && hdOn,
      kerbEdgeL: hdOn ? kerbEdgeL : 0,
      kerbEdgeR: hdOn ? kerbEdgeR : 0,
    };
  }
}
