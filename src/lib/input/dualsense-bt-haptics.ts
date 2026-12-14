/**
 * DualSense HD haptics over Bluetooth: synthesizes the car's haptic cues at 3 kHz (32 interleaved stereo signed-8-bit
 * frames every ~10.67 ms) and streams them via HID output report 0x32 when the paired pad's Bluetooth descriptor
 * exposes it. Uses the same {@link HapticParams} cue model as the USB AudioWorklet synth, and goes silent cleanly when
 * no cue is active so idle pads do not flood Bluetooth or drain battery.
 */
import { DS_BT_HAPTICS_FRAMES, DS_BT_HAPTICS_RATE_HZ } from "./dualsense-protocol";
import { SILENT_HAPTICS, type HapticParams } from "./dualsense-audio-haptics";
import { dualSenseHid } from "./webhid-dualsense";

const TAU = Math.PI * 2;
const DT = 1 / DS_BT_HAPTICS_RATE_HZ;
const PERIOD_MS = (DS_BT_HAPTICS_FRAMES / DS_BT_HAPTICS_RATE_HZ) * 1000;
/** Keep streaming quiet frames this long (ms) after the last non-zero block, then pause 0x32 writes */
const QUIET_HOLD_MS = 300;
/** Maximum allowed timer drift (ms) before resyncing the deadline instead of bursting */
const MAX_LAG_MS = 80;

const KEYS: readonly (keyof HapticParams)[] = [
  "gain",
  "kerbL",
  "kerbR",
  "kerbHz",
  "bumpL",
  "bumpR",
  "roughL",
  "roughR",
  "lockL",
  "lockR",
  "spinL",
  "spinR",
  "scrub",
  "slide",
  "impact",
  "engine",
  "engineHz",
];

interface Pulse {
  side: "left" | "right" | "both";
  left: number;
  hz: number;
  amp: number;
  ph: number;
}

const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Pure 3 kHz stereo synthesizer for DualSense Bluetooth HD haptics. Renders {@link DS_BT_HAPTICS_FRAMES} stereo
 * signed-8-bit PCM frames into a 64-byte buffer (`[L0, R0, L1, R1, ...]`).
 */
export class DualSenseBtHapticsSynth {
  private readonly target: HapticParams = { ...SILENT_HAPTICS };
  private readonly cur: HapticParams = { ...SILENT_HAPTICS };
  private readonly ph = { kerbL: 0, kerbR: 0.37, strikeL: 0, strikeR: 0, clickL: 0, clickR: 0, bump: 0, lock: 0, spin: 0, thump: 0, eng: 0 };
  private knockL = 0;
  private knockR = 0;
  private clickL = 0;
  private clickR = 0;
  private kerbWasL = false;
  private kerbWasR = false;
  private readonly lp = new Float64Array(6);
  private readonly pulses: Pulse[] = [];
  private seed = 22222;

  setParams(params: HapticParams): void {
    Object.assign(this.target, params);
  }

  pulse(side: "left" | "right" | "both", seconds: number, hz: number, amp: number): void {
    const frames = Math.round(DS_BT_HAPTICS_RATE_HZ * Math.max(0, seconds));
    if (frames <= 0 || !(amp > 0)) return;
    this.pulses.push({ side, left: frames, hz, amp, ph: 0 });
  }

  reset(): void {
    Object.assign(this.target, SILENT_HAPTICS);
    Object.assign(this.cur, SILENT_HAPTICS);
    this.knockL = 0;
    this.knockR = 0;
    this.clickL = 0;
    this.clickR = 0;
    this.kerbWasL = false;
    this.kerbWasR = false;
    this.lp.fill(0);
    this.pulses.length = 0;
  }

  private noise(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2147483648 - 1;
  }

  /** Renders one 32-frame stereo block into `out` (64 bytes, s8 stored as u8); returns peak magnitude (0..127) */
  renderBlock(out: Uint8Array): number {
    const glide = 1 - Math.exp(-DT / 0.015);
    const aLow = 1 - Math.exp(-TAU * 60 * DT);
    const aMid = 1 - Math.exp(-TAU * 180 * DT);
    const t = this.target;
    const c = this.cur;
    const ph = this.ph;
    let peak = 0;

    for (let i = 0; i < DS_BT_HAPTICS_FRAMES; i++) {
      for (const k of KEYS) c[k] += (t[k] - c[k]) * glide;

      // Broadband phase-locked kerb ridges: immediate onset strike + adaptive decay so fast kerbs stay crisp
      const kHz = Math.max(6, c.kerbHz);
      const kr = kHz * DT;
      const onL = c.kerbL > 0.01;
      const onR = c.kerbR > 0.01;
      ph.kerbL += kr;
      if ((onL && !this.kerbWasL) || ph.kerbL >= 1) {
        if (ph.kerbL >= 1) ph.kerbL -= 1;
        if (onL) {
          this.knockL = 1;
          this.clickL = 1;
          ph.strikeL = 0;
          ph.clickL = 0;
        }
      }
      ph.kerbR += kr;
      if ((onR && !this.kerbWasR) || ph.kerbR >= 1) {
        if (ph.kerbR >= 1) ph.kerbR -= 1;
        if (onR) {
          this.knockR = 1;
          this.clickR = 1;
          ph.strikeR = 0;
          ph.clickR = 0;
        }
      }
      this.kerbWasL = onL;
      this.kerbWasR = onR;
      const periodS = 1 / kHz;
      const bodyDecay = Math.exp(-DT / Math.min(0.026, Math.max(0.009, periodS * 0.42)));
      const clickDecay = Math.exp(-DT / Math.min(0.007, Math.max(0.003, periodS * 0.14)));
      this.knockL *= bodyDecay;
      this.knockR *= bodyDecay;
      this.clickL *= clickDecay;
      this.clickR *= clickDecay;
      ph.strikeL = (ph.strikeL + (52 + 63 * this.knockL) * DT) % 1;
      ph.strikeR = (ph.strikeR + (52 + 63 * this.knockR) * DT) % 1;
      ph.clickL = (ph.clickL + 215 * DT) % 1;
      ph.clickR = (ph.clickR + 215 * DT) % 1;
      const kerbSigL =
        this.knockL * Math.sin(TAU * ph.strikeL) * 2.35 +
        this.clickL * (Math.sin(TAU * ph.clickL) + 0.35 * Math.sin(TAU * 2 * ph.clickL)) * 1.35;
      const kerbSigR =
        this.knockR * Math.sin(TAU * ph.strikeR) * 2.35 +
        this.clickR * (Math.sin(TAU * ph.clickR) + 0.35 * Math.sin(TAU * 2 * ph.clickR)) * 1.35;
      ph.bump = (ph.bump + 58 * DT) % 1;
      const bumpW = Math.sin(TAU * ph.bump) * 0.95;

      // White noise passed through 60 Hz / 180 Hz one-pole filters; gain scaled for 3 kHz bandwidth (1/4 of 48 kHz)
      const wn1 = this.noise();
      const wn2 = this.noise();
      this.lp[0] += (wn1 - this.lp[0]) * aLow;
      this.lp[1] += (this.lp[0] - this.lp[1]) * aLow;
      this.lp[2] += (wn2 - this.lp[2]) * aLow;
      this.lp[3] += (this.lp[2] - this.lp[3]) * aLow;
      this.lp[4] += (wn1 - this.lp[4]) * aMid;
      this.lp[5] += (wn2 - this.lp[5]) * aMid;
      const roughNL = this.lp[1] * 3;
      const roughNR = this.lp[3] * 3;
      const bandL = (this.lp[4] - this.lp[1]) * 1.75;
      const bandR = (this.lp[5] - this.lp[3]) * 1.75;

      ph.lock = (ph.lock + 55 * DT) % 1;
      const lockW = ph.lock < 0.5 ? 0.5 : -0.5;
      ph.spin = (ph.spin + 85 * DT) % 1;
      const spinW = (2 * ph.spin - 1) * 0.8;
      ph.thump = (ph.thump + 40 * DT) % 1;
      const thump = Math.sin(TAU * ph.thump);
      ph.eng = (ph.eng + Math.max(10, c.engineHz) * DT) % 1;
      const eng = Math.sin(TAU * ph.eng) * 0.7 + Math.sin(TAU * 2 * ph.eng) * 0.3;

      const common = c.impact * thump + c.engine * eng;
      const g = c.gain;
      let l =
        g *
        (common +
          c.kerbL * kerbSigL +
          c.bumpL * bumpW +
          c.roughL * roughNL +
          c.lockL * lockW +
          c.spinL * spinW +
          (c.scrub * 0.6 + c.slide) * bandL);
      let r =
        g *
        (common +
          c.kerbR * kerbSigR +
          c.bumpR * bumpW +
          c.roughR * roughNR +
          c.lockR * lockW +
          c.spinR * spinW +
          (c.scrub * 0.6 + c.slide) * bandR);

      for (let p = this.pulses.length - 1; p >= 0; p--) {
        const pu = this.pulses[p]!;
        pu.ph = (pu.ph + pu.hz * DT) % 1;
        const v = Math.sin(TAU * pu.ph) * pu.amp;
        if (pu.side !== "right") l += v;
        if (pu.side !== "left") r += v;
        if (--pu.left <= 0) this.pulses.splice(p, 1);
      }

      const sl = Math.max(-127, Math.min(127, Math.round(Math.tanh(l * 1.2) * 0.95 * 127)));
      const sr = Math.max(-127, Math.min(127, Math.round(Math.tanh(r * 1.2) * 0.95 * 127)));
      const absMax = Math.max(Math.abs(sl), Math.abs(sr));
      if (absMax > peak) peak = absMax;
      out[2 * i] = sl & 0xff;
      out[2 * i + 1] = sr & 0xff;
    }
    return peak;
  }
}

export class DualSenseBtHaptics {
  private readonly synth = new DualSenseBtHapticsSynth();
  private readonly block = new Uint8Array(2 * DS_BT_HAPTICS_FRAMES);
  private active = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextAtMs = 0;
  private lastAudibleMs = -Infinity;
  private seq = 0;

  running(): boolean {
    return this.active;
  }

  start(): boolean {
    if (this.active) return true;
    if (!dualSenseHid.supportsBtHaptics()) return false;
    this.active = true;
    this.seq = 0;
    this.lastAudibleMs = -Infinity;
    dualSenseHid.initBtHaptics();
    this.nextAtMs = nowMs();
    this.scheduleNext();
    return true;
  }

  stop(): void {
    this.active = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.synth.reset();
  }

  update(params: HapticParams): void {
    this.synth.setParams(params);
  }

  pulse(side: "left" | "right" | "both", seconds: number, hz: number, amp: number): void {
    this.synth.pulse(side, seconds, hz, amp);
  }

  silence(): void {
    this.synth.setParams(SILENT_HAPTICS);
  }

  private scheduleNext(): void {
    if (!this.active) return;
    const now = nowMs();
    this.nextAtMs += PERIOD_MS;
    if (now - this.nextAtMs > MAX_LAG_MS) this.nextAtMs = now + PERIOD_MS;
    const delay = Math.max(1, this.nextAtMs - now);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, delay);
  }

  private tick(): void {
    if (!this.active) return;
    if (!dualSenseHid.supportsBtHaptics()) {
      this.stop();
      return;
    }
    const peak = this.synth.renderBlock(this.block);
    const now = nowMs();
    if (peak >= 1) {
      this.lastAudibleMs = now;
      if (dualSenseHid.sendBtHaptics(this.seq, this.block)) this.seq = (this.seq + 1) & 0xff;
    } else if (now - this.lastAudibleMs <= QUIET_HOLD_MS) {
      if (dualSenseHid.sendBtHaptics(this.seq, this.block)) this.seq = (this.seq + 1) & 0xff;
    }
    this.scheduleNext();
  }
}

export const dualSenseBtHaptics = new DualSenseBtHaptics();
