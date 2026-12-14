/**
 * Wheel force feedback through the local bridge.
 *
 * A browser cannot play DirectInput force feedback, so `npm run ffb` runs a small bridge on the PC
 * (scripts/ffb-bridge/ffb-bridge.ts → FfbHelper.exe) that owns the wheel's constant-force effect, as a native sim does. This
 * client streams one packet per frame over a localhost WebSocket: the shaped rim force (the physics' steering torque
 * with the player's gain, minimum force and the soft lock past the car's steering lock), the frame's 500 Hz physics
 * samples, plus kerb / ABS vibration levels. The helper plays the samples out at 500 Hz, synthesises the vibrations,
 * rate-limits, and fades to zero by itself when packets stop (paused tab, closed sim).
 *
 * In-browser WebHID force feedback does the same here: each frame's samples are played out to the wheel over the next
 * frame on a 2 ms timer (as fast as the browser's timers and the wheel's writes allow), with the vibrations
 * synthesised on that clock rather than at the frame rate.
 *
 * With the simulation worker driving a steering wheel's car (`sim/runtime/worker-ffb.ts`), the worker works the force
 * out on its car, with the same code (`ffb-shaper.ts`), and sends it to the bridge on a socket of its own, so a page
 * that stalls leaves no gap in it. The page still reaches the bridge first (the browser asks the player there before a
 * page may reach this computer's ports) and then hands the socket to the worker; its own messages (the zero force in
 * the menus, the direction test, telemetry) go on the worker's socket, and the worker's status comes back here. A
 * worker that cannot open it leaves the socket with the page, which then sends what the worker works out.
 */
import type { CarTelemetry } from "@/types/f1";
import type { FfbCommand, FfbHidOptions, InlineFfbFrame, SimEvent, WorkerFfbMeter } from "@/lib/sim/runtime/sim-protocol";
import type { SharedSimMemory } from "@/lib/sim/runtime/sim-shared";
import {
  CAR_WHEEL_LOCK_DEG,
  carWheelLockDeg,
  DEFAULT_WHEEL_SETTINGS,
  findPad,
  type PadLike,
  wheelRimAngleDeg,
  type WheelSettings,
} from "./device-input";
import { revRangeFor } from "@/lib/sim/rev-range";
import {
  applyFfbCurve,
  bridgeForcePacket,
  FFB_BRIDGE_PORT,
  FFB_BRIDGE_URL,
  FFB_SHAPE_KEYS,
  FfbShaper,
  type FfbShapeSettings,
  ffbStrengthFor,
  KERB_BUZZ_HZ,
  shapeFfbForce,
  softLockAt,
  unapplyFfbCurve,
  unapplyFfbKnee,
} from "./ffb-shaper";
import { WebHidFfb, type HidDeviceLike, type WebHidFfbStatus } from "./webhid-ffb";
import { isThrustmasterPidWheel } from "./wheel-support";

export { FFB_BRIDGE_PORT };
const RECONNECT_MS = 5000;

/** "replaced": another tab took the bridge over; this one stays off it until FFB is switched off and on again */
export type FfbConnection = "off" | "connecting" | "connected" | "unreachable" | "replaced";

/**
 * The bridge's own word for the wheel's state (scripts/ffb-bridge/bridge-core.ts BridgeCode), which the setup screen
 * puts in the player's language; null from a bridge too old to send one (its English `error` is shown then)
 */
export type FfbBridgeCode = "driving" | "waiting" | "opening" | "telemetryOnly" | "busy" | "noWheel" | "refused" | "lost" | "stopped";
const BRIDGE_CODES: readonly FfbBridgeCode[] = ["driving", "waiting", "opening", "telemetryOnly", "busy", "noWheel", "refused", "lost", "stopped"];

export interface FfbStatus {
  connection: FfbConnection;
  /** Wheel the bridge drives, once it reports one */
  device: string | null;
  /** Bridge-side problem (no force-feedback wheel, another program owns it, …), in English as the bridge sent it */
  error: string | null;
  /** The bridge's code for the state, when it sends one */
  code?: FfbBridgeCode | null;
  /** Which bridge answered: `npm run ffb` ("node") or the desktop app's own relay ("launcher") */
  host?: "node" | "launcher" | null;
}

/**
 * Whether the direction test can be sent: the browser's own driver is the force output, or a bridge is connected that
 * can drive a wheel (it opens the wheel for the test itself, so no force from a drive is needed first)
 */
export function canTestDirection(status: FfbStatus, hidActive: boolean): boolean {
  return hidActive || (status.connection === "connected" && status.code !== "telemetryOnly");
}

export { applyFfbCurve, ffbStrengthFor, shapeFfbForce, unapplyFfbCurve };

/** Soft-lock spring (+ = right) once the rim turns past the car's steering lock: the end stop a real rack has */
export function softLockForce(rimDeg: number, carLockDeg: number = CAR_WHEEL_LOCK_DEG): number {
  return softLockAt(rimDeg, carLockDeg > 0 ? carLockDeg : CAR_WHEEL_LOCK_DEG);
}

/** Direction test, as the bridge helper plays it: a held pull each way (s, s between, share of full force) */
const TEST_PULL_S = 1.0;
const TEST_GAP_S = 0.3;
const TEST_LEVEL = 0.25;
export const DIRECTION_TEST_S = 2 * TEST_PULL_S + TEST_GAP_S;
const smoothStep = (e0: number, e1: number, x: number) => {
  const u = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return u * u * (3 - 2 * u);
};
const pull = (x: number) => smoothStep(0, 0.2, x) * (1 - smoothStep(0.8, 1, x));

/**
 * Direction-test force (+ = right) `tS` seconds in: right then left, the other way round when inverted (as the game's
 * forces will be). Zero before the start and once {@link DIRECTION_TEST_S} has passed.
 */
export function directionTestForce(tS: number, invert: boolean): number {
  const sign = invert ? -1 : 1;
  const second = TEST_PULL_S + TEST_GAP_S;
  if (tS < 0 || tS >= DIRECTION_TEST_S) return 0;
  if (tS < TEST_PULL_S) return sign * TEST_LEVEL * pull(tS / TEST_PULL_S);
  if (tS < second) return 0;
  return -sign * TEST_LEVEL * pull((tS - second) / TEST_PULL_S);
}
const TEST_STEP_MS = 10;
/** Rev LEDs on a wheel that has them (Logitech G27 / G29 / G923 for PlayStation) */
export const REV_LED_COUNT = 5;
/** Half-period of the all-lit flash at the shift point (ms) */
const REV_LED_BLINK_MS = 125;

/**
 * Rev LED mask (bit 0 = the first to light … bit 4 = the last) for `rpm` over the car's shift-light range: the first
 * LED at the range's start, one more every fifth of it, and all five flashing from the shift point on
 */
export function revLedMask(rpm: number, range: readonly [number, number], nowMs: number): number {
  const [lo, hi] = range;
  if (!Number.isFinite(rpm) || rpm < lo || !(hi > lo)) return 0;
  if (rpm >= hi) return Math.floor(nowMs / REV_LED_BLINK_MS) % 2 === 0 ? (1 << REV_LED_COUNT) - 1 : 0;
  const lit = Math.min(REV_LED_COUNT, 1 + Math.floor(((rpm - lo) / (hi - lo)) * REV_LED_COUNT));
  return (1 << lit) - 1;
}

/** If WebHID frame updates stop arriving (hidden tab, stalled loop), zero the wheel's constant-force effect after 150 ms */
export const HID_WATCHDOG_MS = 150;
/** WebHID playback timer (ms); the physics samples it plays are 2 ms apart */
const HID_TICK_MS = 2;
const PHYSICS_SAMPLE_MS = 2;
/**
 * Vibrations mixed into the WebHID force (no separate channel): kerb buzz, ABS pulse, tyre slide, grass rumble and
 * the shift warning, Hz and share of full force
 */
const HID_KERB_AMPLITUDE = 0.12;
const HID_ABS_HZ = 25;
const HID_ABS_AMPLITUDE = 0.1;
const HID_SLIDE_HZ = 27;
const HID_SLIDE_AMPLITUDE = 0.08;
const HID_ROUGH_HZ = 18;
const HID_ROUGH_AMPLITUDE = 0.12;
const HID_SHIFT_HZ = 60;
const HID_SHIFT_AMPLITUDE = 0.1;
const clockMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * How long the page waits for the worker to report the handed-over WebHID wheel set up (`hidReady`) or refused
 * (`hidFallback`) before it takes the wheel back itself (ms): a setup takes well under a second
 */
export const HID_HANDOVER_TIMEOUT_MS = 4000;
/** How long Copy diagnostics waits for the worker's half of the report (ms) */
const WORKER_DIAGNOSE_TIMEOUT_MS = 2000;
/** Lines of the page's WebHID handover log kept for Copy diagnostics */
const HID_ROUTE_LOG_SIZE = 30;

/** `?hidffb=page` / `?hidffb=worker` in the page's address: where WebHID force feedback runs (none: the default) */
export type HidFfbHostFlag = "page" | "worker" | null;

export function hidFfbHostFlag(search: string | null = typeof window !== "undefined" ? window.location.search : null): HidFfbHostFlag {
  if (!search) return null;
  const v = new URLSearchParams(search).get("hidffb");
  return v === "page" || v === "worker" ? v : null;
}

/**
 * Whether a paired WebHID wheel is handed to the simulation worker, and why. The Thrustmaster T150 and TMX stay on the
 * page (#144): handed to the worker, a T150 was left limp, with the worker setting it up again right after the page's
 * teardown, while every force the page has sent it shows in Copy diagnostics. `?hidffb=page` keeps any wheel on the
 * page, `?hidffb=worker` hands any wheel over (the T150 too, to compare)
 */
export function hidWorkerRoute(
  vendorId: number | undefined,
  productId: number | undefined,
  flag: HidFfbHostFlag = hidFfbHostFlag()
): { worker: boolean; reason: string } {
  if (flag === "page") return { worker: false, reason: "?hidffb=page" };
  if (flag === "worker") return { worker: true, reason: "?hidffb=worker" };
  if (vendorId !== undefined && productId !== undefined && isThrustmasterPidWheel(vendorId, productId)) {
    return { worker: false, reason: "Thrustmaster T150 / TMX stay on the page (#144)" };
  }
  return { worker: true, reason: "default" };
}

/** Force history for the gain suggestion: about a lap at 60 fps */
const METER_WINDOW = 4800;
/** Histogram bins for the meter's percentile: 0.01 wide, the last one catching everything from 2 up */
const METER_BINS = 201;

/** The simulation worker as the force feedback reaches it (`sim/runtime/worker-sim-host.ts`'s transport) */
export interface FfbWorkerLink {
  post(command: FfbCommand): void;
  /** Calls `listener` with every event from the worker; returns the unsubscribe */
  listen(listener: (event: SimEvent) => void): () => void;
  /** Zero-copy shared memory when SAB hot path is active (for reading `ffbMeter` without cloning) */
  readonly sharedMemory?: SharedSimMemory | null;
}

/** `WebSocket.OPEN`, readable where there is no WebSocket */
const SOCKET_OPEN = 1;

export interface FfbMeterState {
  /** Force sent this frame, before the bridge's clip (+ = right) */
  force: number;
  clipping: boolean;
  /** Decaying peak of |force| */
  peak: number;
  /** Gain that would put the 98th-percentile force at 90 % for this car; null when the current gain is fine or no data */
  suggestedGain: number | null;
  /** Collision protection strength on the force (0 = off, 1 = full) */
  collisionGuard?: number;
  /** Downforce compensation multiplier on the physics torque (1 = none) */
  downforceMult?: number;
}

export class WheelFfbClient {
  /** Alternative force output (the WebHID driver); when set and WebHID FFB is on, forces go there instead of the bridge */
  hidSink: ((force: number) => void) | null = null;
  /** Linked WebHID driver (for hardware damper forwarding) */
  hidDriver: WebHidFfb | null = null;
  meter: FfbMeterState = { force: 0, clipping: false, peak: 0, suggestedGain: null };
  /** The force worked out from the car, and the state it keeps between frames (`ffb-shaper.ts`) */
  private readonly shaper = new FfbShaper();
  /** Takes the front aero load back out of the physics torque (`ffbDownforceComp`) */
  get downforceComp() {
    return this.shaper.downforceComp;
  }
  /** Slew-limits the force through a collision (`ffbCollisionGuard`) */
  get collisionGuard() {
    return this.shaper.collisionGuard;
  }
  /** Compensation the meter's history was taken with: a change makes the gain suggestion start over */
  private meterDownforceComp = 0;
  private lastUpdateMs = 0;
  private history = new Float32Array(METER_WINDOW);
  private meterBins = new Uint32Array(METER_BINS);
  private historyCount = 0;
  private historyIdx = 0;
  private lastSuggestMs = 0;
  /** WebHID playback: the frame's samples still to play, the force held once they run out, vibration levels */
  private hidQueue: number[] = [];
  private hidHold = 0;
  private hidActiveDriving = false;
  private hidKerb = 0;
  /** The kerb buzz's rate (Hz), its running phase (rad) and when it last advanced (ms) */
  private hidKerbHz = KERB_BUZZ_HZ;
  private hidKerbPhase = 0;
  private hidKerbLastMs = 0;
  private hidAbs = 0;
  private hidSlide = 0;
  private hidRough = 0;
  private hidShift = 0;
  private hidNoise = 0;
  private hidPlayer: ReturnType<typeof setInterval> | null = null;
  /** Clock (ms) of the last played sample slot and of the last frame update */
  private hidSlotMs = 0;
  private hidPushMs = 0;
  /** WebHID direction test in progress: it owns the force until it ends */
  private hidTest: { timer: ReturnType<typeof setInterval> } | null = null;
  /** `hidFfb` as the last update() saw it (the default until the first): with {@link hidSink}, decides the route */
  private hidFfbOn = DEFAULT_WHEEL_SETTINGS.hidFfb;
  /**
   * Whether the last update() sent its force to the bridge: only then does {@link stop} send it a zero (a force opens
   * the wheel there, which must not happen while WebHID drives it and the bridge only carries telemetry)
   */
  private bridgeDrives = false;

  /** The open (or opening) bridge socket; null while off, unreachable between retries, and once replaced */
  private ws: WebSocket | null = null;
  /**
   * The simulation worker, when the session has one: once the page has reached the bridge it hands the socket over
   * (`owner` "worker"), unless the worker could not open one (`workerBlocked`: the page keeps it for the session)
   */
  private worker: FfbWorkerLink | null = null;
  private unlistenWorker: (() => void) | null = null;
  private owner: "page" | "worker" = "page";
  private workerBlocked = false;
  /** Worker-side WebHID ownership: mirrors bridge handover, falling back cleanly to the page on `hidFallback` */
  private hidLinked: WebHidFfb | null = null;
  private hidOwner: "page" | "worker" = "page";
  private hidWorkerBlocked = false;
  private hidWorkerDevice: string | null = null;
  private hidWorkerStatusCache: WebHidFfbStatus | null = null;
  private hidHandingOver = false;
  private lastRotationDeg: number | undefined = undefined;
  /** The worker has answered the current handover (`hidReady` or `hidFallback`); until then the timeout may take it back */
  private hidHandoverAnswered = false;
  private hidHandoverTimer: ReturnType<typeof setTimeout> | null = null;
  /** {@link HID_HANDOVER_TIMEOUT_MS}, shorter in the checks */
  hidHandoverTimeoutMs = HID_HANDOVER_TIMEOUT_MS;
  /** Where the WebHID wheel went and why (handover, route kept on the page, fallbacks, timeouts), for Copy diagnostics */
  private readonly hidRouteLog: string[] = [];
  private nextDiagnoseId = 1;
  private readonly diagnoseWaits = new Map<number, (report: string) => void>();
  private lastWantedConditions = { friction: false, inertia: false };
  /** What the worker was last told to work the force out with (`config`), as a key */
  private workerConfigKey = "";
  private workerConfigOf: WheelSettings | null = null;
  /** The force the worker worked out last, until a frame's update takes it for the meter */
  private workerMeter: WorkerFfbMeter | null = null;
  private lastAttemptMs = -Infinity;
  private listeners = new Set<() => void>();
  status: FfbStatus = { connection: "off", device: null, error: null };
  /** Force sent this frame (+ = right; |v| > 1 is clipped by the bridge) */
  force = 0;

  /** True ONLY when WebHID FFB is actively playing on the page rather than handed off to the worker */
  get hidOnPage(): boolean {
    return this.hidFfbOn && this.hidSink !== null && this.hidOwner === "page";
  }

  /** Cached UI status reported via `webHidFfb.getStatus()` while the worker owns the WebHID device */
  hidWorkerStatus(): WebHidFfbStatus | null {
    return this.hidOwner === "worker" ? this.hidWorkerStatusCache : null;
  }

  /** Called by `linkHidSink` whenever the page-side `WebHidFfb` driver's status changes */
  onHidLinkedState(hid: WebHidFfb): void {
    this.hidLinked = hid;
    if (this.hidOwner === "worker") {
      // During handover we called `hid.dispose()` on the page: keep page sink clear while the worker drives WebHID.
      if (this.hidHandingOver) return;
      // If the user explicitly paired a new wheel on the page while the worker owns WebHID, hand the new one over.
      if (hid.status.state === "ready" && this.worker && !this.hidWorkerBlocked && this.hidFfbOn) {
        void this.handOverHid(hid);
      }
      return;
    }
    const ready = hid.status.state === "ready";
    this.hidDriver = ready ? hid : null;
    this.hidSink = ready ? (f) => hid.setForce(-f) : null;
    if (ready && this.worker && !this.hidWorkerBlocked && this.hidFfbOn) {
      void this.handOverHid(hid);
    }
  }

  /** Clears the `linkHidSink` reference when unlinked */
  onHidUnlinked(hid: WebHidFfb): void {
    if (this.hidLinked === hid) this.hidLinked = null;
  }

  /**
   * Every frame, menus included: keeps the bridge connection while FFB is on and sends the force (zero outside the
   * car, so the wheel goes limp in the menus as it does in a native sim).
   */
  update(
    telemetry: CarTelemetry,
    wheelSettings: WheelSettings,
    pads: readonly PadLike[],
    nowMs: number,
    driving: boolean,
    vehicle?: string,
    /** The simulation worker stepped the car this frame in lockstep (`beforeStep` told it the frame): it worked the force out */
    workerDrove = false
  ): void {
    this.hidFfbOn = wheelSettings.hidFfb;
    this.lastRotationDeg = wheelSettings.rotationDeg;
    this.lastWantedConditions = { friction: wheelSettings.ffbFriction > 0, inertia: wheelSettings.ffbInertia > 0 };
    if ((!wheelSettings.hidFfb || !wheelSettings.ffbEnabled) && this.hidOwner === "worker") {
      this.worker?.post({ type: "ffb", op: "hidDisconnect" });
      this.releaseHidFromWorker(false);
    }
    const useHidOnPage = this.usesHid();
    const useHidInWorker = this.hidFfbOn && this.hidOwner === "worker";
    const useHid = useHidOnPage || useHidInWorker;
    this.bridgeDrives = !useHid && wheelSettings.ffbEnabled;
    // The bridge also carries telemetry out; with WebHID force feedback it is only needed for that
    this.keepConnection((wheelSettings.ffbEnabled && !useHid) || wheelSettings.telemetryOut, nowMs);
    const wheel: WheelSettings = { ...wheelSettings, ...ffbStrengthFor(wheelSettings, vehicle) };
    if (wheel.ffbDownforceComp !== this.meterDownforceComp) {
      this.meterDownforceComp = wheel.ffbDownforceComp;
      this.historyCount = 0;
      this.historyIdx = 0;
    }
    const dtS = this.lastUpdateMs > 0 ? Math.min(0.1, Math.max(0, (nowMs - this.lastUpdateMs) / 1000)) : 0;
    this.lastUpdateMs = nowMs;
    const activeHid = useHidOnPage ? this.hidDriver : null;
    const hwDamper = useHidOnPage && activeHid !== null && activeHid.hasHardwareDamper();
    const hwLeds = useHidOnPage && activeHid !== null && activeHid.hasRevLeds();
    let force = 0;
    let kerb = 0;
    let kerbHz = KERB_BUZZ_HZ;
    let abs = 0;
    let rough = 0;
    let slide = 0;
    let shift = 0;
    let downforceMult = 1;
    let collisionGuard = 0;
    let subframes: number[] | undefined;
    /** The physics' part of the force this frame (`FfbShaped.shaped`), for the meter's clipping: 0 with none */
    let shapedNow = 0;
    // The worker worked this frame's force out and sent it (bridge or worker-side WebHID): the meter shows the latest it reported
    const workerShaped = workerDrove && this.worker !== null && (this.bridgeDrives || useHidInWorker);
    if (workerShaped) {
      this.resetDriving();
      const m = this.workerMeter;
      this.workerMeter = null;
      if (m) {
        force = m.force;
        downforceMult = m.downforceMult;
        collisionGuard = m.collisionGuard;
        shapedNow = m.shaped;
        if (driving) this.recordMeter(unapplyFfbCurve(unapplyFfbKnee(m.shaped, wheel.ffbGain), wheel.ffbCurve), wheel.ffbGain, nowMs);
      } else {
        force = this.force;
        downforceMult = this.meter.downforceMult ?? 1;
        collisionGuard = this.meter.collisionGuard ?? 0;
      }
    } else if (driving && wheel.ffbEnabled) {
      const steerPad = wheel.steer ? findPad(pads, wheel.steer.padId) : undefined;
      const out = this.shaper.shape({
        telemetry,
        wheel,
        dtS,
        rimDeg: wheel.steer && steerPad ? wheelRimAngleDeg(steerPad.axes[wheel.steer.axis] ?? wheel.steer.center, wheel.steer, wheel.rotationDeg) : null,
        carLockDeg: carWheelLockDeg(vehicle, wheel.steerLockPerCar),
        hwDamper,
        vehicle,
      });
      if (hwDamper) activeHid.setDamper(wheel.ffbDamping * (0.4 + 0.6 * out.gyroFactor));
      if (useHidOnPage && activeHid !== null) {
        if (activeHid.hasHardwareCondition("friction")) activeHid.setCondition("friction", wheel.ffbFriction);
        if (activeHid.hasHardwareCondition("inertia")) activeHid.setCondition("inertia", wheel.ffbInertia);
      }
      // The gain suggestion assumes the force scales with the gain: it is fed the force before the knee and the curve
      shapedNow = out.shaped;
      this.recordMeter(unapplyFfbCurve(unapplyFfbKnee(out.shaped, wheel.ffbGain), wheel.ffbCurve), wheel.ffbGain, nowMs);
      if (hwLeds) {
        const range = revRangeFor(telemetry.f12026?.carId ?? vehicle);
        activeHid.setRevLeds(wheel.revLeds ? revLedMask(telemetry.rpm, range, nowMs) : 0);
      }
      ({ force, kerb, kerbHz, abs, rough, slide, shift, downforceMult, collisionGuard, subframes } = out);
    } else {
      if (hwDamper) activeHid.setDamper(0);
      if (useHidOnPage && activeHid !== null) {
        if (activeHid.hasHardwareCondition("friction")) activeHid.setCondition("friction", 0);
        if (activeHid.hasHardwareCondition("inertia")) activeHid.setCondition("inertia", 0);
      }
      if (hwLeds) activeHid.setRevLeds(0);
      this.resetDriving();
    }
    this.force = force;
    this.meter = {
      ...this.meter,
      force,
      // Past full force: clipped by the wheel, or (above 100 % strength) eased into it by the soft knee, which is a
      // clip all the same for the strength the meter suggests
      clipping: Math.abs(force) > 1 || Math.abs(unapplyFfbKnee(shapedNow, wheel.ffbGain)) > 1,
      peak: Math.max(Math.abs(force), this.meter.peak * Math.exp(-dtS / 1.5)),
      downforceMult,
      collisionGuard,
    };
    if (useHidInWorker) {
      this.hidStopPlayer();
      return;
    }
    if (useHidOnPage) {
      if (this.hidTest) return;
      this.hidPlay(subframes, force, driving && wheel.ffbEnabled, kerb, kerbHz, abs, rough, slide, shift);
      return;
    }
    this.hidStopPlayer();
    // Forces go to the bridge only while force feedback is on: the bridge opens the wheel when they arrive and lets it
    // go once they stop, so a bridge kept for telemetry, or a wheel WebHID drives, is never held twice
    if (!wheelSettings.ffbEnabled || workerShaped) return;
    this.send(bridgeForcePacket(force, kerb, abs, subframes));
  }

  /**
   * Computes this frame's worker FFB payload and posts any changed `config` message without posting a separate
   * `ffb.frame` message, so the caller can coalesce `InlineFfbFrame` directly onto `inputs` (1 message per frame).
   */
  prepareStep(
    wheelSettings: WheelSettings,
    pads: readonly PadLike[],
    nowMs: number,
    driving: boolean,
    vehicle?: string
  ): InlineFfbFrame | null {
    const link = this.worker;
    if (!link) return null;
    const drive = wheelSettings.ffbEnabled && !(wheelSettings.hidFfb && this.hidSink !== null && this.hidOwner === "page");
    const carLockDeg = carWheelLockDeg(vehicle, wheelSettings.steerLockPerCar);
    const hidOpts: FfbHidOptions | undefined =
      this.hidOwner === "worker"
        ? {
            rotationDeg: wheelSettings.rotationDeg,
            ffbFriction: wheelSettings.ffbFriction,
            ffbInertia: wheelSettings.ffbInertia,
            revLeds: wheelSettings.revLeds,
          }
        : undefined;
    const prefix = `${drive}|${vehicle}|${carLockDeg}|${this.hidOwner}|`;
    if (wheelSettings !== this.workerConfigOf || !this.workerConfigKey.startsWith(prefix)) {
      this.workerConfigOf = wheelSettings;
      const wheel = { ...wheelSettings, ...ffbStrengthFor(wheelSettings, vehicle) };
      const settings = Object.fromEntries(FFB_SHAPE_KEYS.map((k) => [k, wheel[k]])) as FfbShapeSettings;
      const key = `${prefix}${JSON.stringify(settings)}|${hidOpts ? JSON.stringify(hidOpts) : ""}`;
      if (key !== this.workerConfigKey) {
        this.workerConfigKey = key;
        link.post({ type: "ffb", op: "config", settings, vehicle, carLockDeg, drive, ...(hidOpts ? { hidOpts } : {}) });
      }
    }
    const steerPad = wheelSettings.steer ? findPad(pads, wheelSettings.steer.padId) : undefined;
    const rimDeg =
      wheelSettings.steer && steerPad
        ? wheelRimAngleDeg(steerPad.axes[wheelSettings.steer.axis] ?? wheelSettings.steer.center, wheelSettings.steer, wheelSettings.rotationDeg)
        : null;
    const dtS = this.lastUpdateMs > 0 ? Math.min(0.1, Math.max(0, (nowMs - this.lastUpdateMs) / 1000)) : 0;
    return { active: driving, rimDeg, dtS };
  }

  /**
   * Before a driving frame's step, with the simulation worker attached: what the worker works this frame's force out
   * with (the settings when they changed, the rim as read now, the time since the last frame as `update` counts it).
   * `driving` as for `update`. The worker uses it only when it steps the car in lockstep; sent every frame regardless
   */
  beforeStep(wheelSettings: WheelSettings, pads: readonly PadLike[], nowMs: number, driving: boolean, vehicle?: string): void {
    const f = this.prepareStep(wheelSettings, pads, nowMs, driving, vehicle);
    if (f && this.worker) this.worker.post({ type: "ffb", op: "frame", ...f });
  }

  /**
   * The session's simulation worker (null: none, or it is gone). While one is attached, the bridge connection and
   * paired WebHID wheel the page opens are handed to it once ready.
   */
  attachWorker(link: FfbWorkerLink | null): void {
    if (this.worker === link) return;
    this.unlistenWorker?.();
    this.unlistenWorker = null;
    if (this.owner === "worker") {
      this.worker?.post({ type: "ffb", op: "connect", on: false });
      this.releaseFromWorker(false);
    }
    if (this.hidOwner === "worker") {
      this.worker?.post({ type: "ffb", op: "hidDisconnect" });
      this.releaseHidFromWorker(true);
    }
    this.worker = link;
    this.workerBlocked = false;
    this.hidWorkerBlocked = false;
    this.workerConfigKey = "";
    this.workerConfigOf = null;
    this.workerMeter = null;
    if (!link) return;
    this.unlistenWorker = link.listen((event) => this.onWorkerEvent(event));
    // Already connected from the page: the worker takes it now
    const ws = this.ws;
    if (ws && ws.readyState === SOCKET_OPEN) this.handOver(ws);
    if (this.hidLinked && this.hidLinked.status.state === "ready" && this.hidFfbOn) {
      void this.handOverHid(this.hidLinked);
    }
  }

  private onWorkerEvent(event: SimEvent): void {
    if (event.type === "state") {
      if (event.ffbMeter) this.workerMeter = event.ffbMeter;
    } else if (event.type === "sabState") {
      if (event.hasMeter && this.worker?.sharedMemory) {
        const m = this.worker.sharedMemory.readFfbMeter();
        if (m) this.workerMeter = m;
      }
    } else if (event.type === "error") {
      // The worker failed: the page keeps the bridge and WebHID from here on (the session's car is the page's again)
      this.workerBlocked = true;
      this.hidWorkerBlocked = true;
      if (this.owner === "worker") this.releaseFromWorker(true);
      if (this.hidOwner === "worker") this.releaseHidFromWorker(true);
    } else if (event.type === "ffb") {
      if ("out" in event) {
        // The worker's force, while the page's socket is the open one
        if (this.owner === "page") this.pageSend(event.out);
        return;
      }
      if ("hidDiagnostics" in event) {
        const done = this.diagnoseWaits.get(event.id);
        if (done) {
          this.diagnoseWaits.delete(event.id);
          done(event.hidDiagnostics);
        }
        return;
      }
      if ("hidFallback" in event) {
        this.logRoute(`worker handed the wheel back: ${event.reason ?? "no reason given"}`);
        this.answerHandover();
        this.hidWorkerBlocked = true;
        this.releaseHidFromWorker(true);
        return;
      }
      if ("hidReady" in event) {
        if (event.hidReady && this.hidOwner === "worker") {
          this.logRoute(`worker set the wheel up: ${event.device ?? "?"}`);
          this.answerHandover();
          this.hidWorkerDevice = event.device ?? this.hidWorkerDevice;
          this.hidWorkerStatusCache = { state: "ready", device: this.hidWorkerDevice, message: null };
        }
        return;
      }
      if (this.owner !== "worker") return;
      const s = event.status;
      if (s.connection === "connected") {
        const code = BRIDGE_CODES.includes(s.code as FfbBridgeCode) ? (s.code as FfbBridgeCode) : null;
        const host = s.host === "node" || s.host === "launcher" ? s.host : null;
        this.setStatus({ connection: "connected", device: s.device, error: s.error, code, host });
      } else if (s.connection === "replaced") {
        this.owner = "page";
        this.setStatus({ connection: "replaced", device: null, error: null });
      } else if (s.connection === "unreachable") {
        // Never opened: the worker cannot reach the bridge the page could (the browser let only the page): the page
        // keeps it for the session, at once. Opened, then closed: the bridge went, and the page looks for it again
        if (!event.opened) this.workerBlocked = true;
        this.releaseFromWorker(!event.opened);
      }
    }
  }

  /** Hands the page's already-paired WebHID device to the worker: closes page handle first, then asks worker to open */
  private async handOverHid(hid: WebHidFfb): Promise<void> {
    if (!this.worker || this.hidWorkerBlocked || this.hidHandingOver) return;
    const rawDev = (hid as unknown as { device?: HidDeviceLike | null }).device ?? null;
    const vendorId = rawDev?.vendorId ?? hid.lastVendorId() ?? undefined;
    const productId = rawDev?.productId ?? undefined;
    const route = hidWorkerRoute(vendorId, productId);
    if (!route.worker) {
      // Kept on the page for this worker: the page plays the force, as when the worker cannot open WebHID
      this.logRoute(`kept on the page: ${route.reason}`);
      this.hidWorkerBlocked = true;
      return;
    }
    const productName = rawDev?.productName ?? hid.status.device ?? null;
    const deviceLabel = hid.status.device ?? productName;
    this.hidHandingOver = true;
    this.hidOwner = "worker";
    this.hidWorkerDevice = deviceLabel;
    this.hidWorkerStatusCache = { state: "ready", device: deviceLabel, message: null };
    this.hidStopPlayer();
    this.cancelHidTest();
    this.hidDriver = null;
    this.hidSink = null;
    try {
      await hid.dispose();
    } finally {
      this.hidHandingOver = false;
    }
    if (!this.worker || this.hidOwner !== "worker") return;
    this.workerConfigKey = "";
    this.logRoute(`handed to the worker (${route.reason}): ${deviceLabel ?? "?"}`);
    this.armHandoverTimeout();
    this.worker.post({
      type: "ffb",
      op: "hidConnect",
      vendorId,
      productId,
      productName,
      ...(this.lastRotationDeg !== undefined ? { rotationDeg: this.lastRotationDeg } : {}),
      wantedConditions: { ...this.lastWantedConditions },
    });
  }

  /** Takes the wheel back if the worker has not answered the handover in {@link HID_HANDOVER_TIMEOUT_MS} */
  private armHandoverTimeout(): void {
    this.answerHandover();
    this.hidHandoverAnswered = false;
    const timer = setTimeout(() => {
      if (this.hidHandoverTimer !== timer) return;
      this.hidHandoverTimer = null;
      if (this.hidHandoverAnswered || this.hidOwner !== "worker") return;
      this.logRoute(`worker did not set the wheel up within ${this.hidHandoverTimeoutMs} ms: the page takes it back`);
      this.worker?.post({ type: "ffb", op: "hidDisconnect" });
      this.hidWorkerBlocked = true;
      this.releaseHidFromWorker(true);
    }, this.hidHandoverTimeoutMs);
    (timer as { unref?: () => void }).unref?.();
    this.hidHandoverTimer = timer;
  }

  private answerHandover(): void {
    this.hidHandoverAnswered = true;
    if (this.hidHandoverTimer !== null) {
      clearTimeout(this.hidHandoverTimer);
      this.hidHandoverTimer = null;
    }
  }

  private logRoute(text: string): void {
    this.hidRouteLog.push(`${(clockMs() % 1e7).toFixed(0).padStart(7)} ms  ${text}`);
    if (this.hidRouteLog.length > HID_ROUTE_LOG_SIZE) this.hidRouteLog.splice(0, this.hidRouteLog.length - HID_ROUTE_LOG_SIZE);
  }

  /**
   * The WebHID route for Copy diagnostics: who plays the force (page or worker), the handover log, and the worker's own
   * report (its event log and its driver's setup traffic and stream writes) when a worker is attached
   */
  async diagnoseHidRoute(): Promise<string> {
    const out: string[] = ["", "WebHID force-feedback route:"];
    const flag = hidFfbHostFlag();
    out.push(
      `  force played by: ${this.hidOwner}${this.hidOwner === "page" && this.hidWorkerBlocked ? " (kept there for this session)" : ""}; ` +
        `simulation worker ${this.worker ? "attached" : "none"}; Browser connection ${this.hidFfbOn ? "on" : "off"}` +
        (flag ? `; ?hidffb=${flag}` : "")
    );
    out.push(`  Handover log (last ${HID_ROUTE_LOG_SIZE} lines):`);
    out.push(...(this.hidRouteLog.length > 0 ? this.hidRouteLog.map((l) => `    ${l}`) : ["    (none yet)"]));
    const worker = this.worker;
    if (!worker) return out.join("\n");
    const id = this.nextDiagnoseId++;
    const report = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        this.diagnoseWaits.delete(id);
        resolve(`Simulation worker WebHID: no answer within ${WORKER_DIAGNOSE_TIMEOUT_MS} ms`);
      }, WORKER_DIAGNOSE_TIMEOUT_MS);
      this.diagnoseWaits.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      worker.post({ type: "ffb", op: "hidDiagnose", id });
    });
    out.push("", report);
    return out.join("\n");
  }

  /** Releases worker WebHID ownership and optionally reopens the granted device on the page */
  private releaseHidFromWorker(reopenOnPage: boolean): void {
    if (this.hidOwner !== "worker") return;
    this.answerHandover();
    this.hidOwner = "page";
    this.hidWorkerDevice = null;
    this.hidWorkerStatusCache = null;
    this.workerConfigKey = "";
    if (reopenOnPage && this.hidLinked && this.hidFfbOn) {
      void this.hidLinked.reconnect();
    }
  }

  /** The page's open socket to the worker: the page lets go of it, and the worker opens its own */
  private handOver(ws: WebSocket): void {
    if (!this.worker || this.workerBlocked) return;
    this.ws = null;
    ws.close();
    this.owner = "worker";
    this.worker.post({ type: "ffb", op: "connect", on: true });
  }

  /** The worker no longer holds the bridge: the page reconnects, at once (`now`) or on its usual retry */
  private releaseFromWorker(now: boolean): void {
    this.owner = "page";
    this.lastAttemptMs = now ? -Infinity : clockMs();
    if (this.status.connection !== "replaced" && this.status.connection !== "off") {
      this.setStatus({ connection: now ? "connecting" : "unreachable", device: null, error: null });
    }
  }

  /**
   * WebHID: queues this frame's 500 Hz samples (or just its force) and plays the first at once; the timer plays the
   * rest over the next frame, one per 2 ms slot, as the bridge helper does
   */
  private hidPlay(
    samples: number[] | undefined,
    force: number,
    activeDriving: boolean,
    kerb: number,
    kerbHz: number,
    abs: number,
    rough: number,
    slide: number,
    shift: number
  ): void {
    const now = clockMs();
    this.hidQueue = samples && samples.length > 0 ? samples.slice() : [];
    this.hidHold = this.hidQueue.length > 0 ? this.hidQueue[this.hidQueue.length - 1] : force;
    this.hidActiveDriving = activeDriving;
    this.hidKerb = kerb;
    this.hidKerbHz = kerbHz;
    this.hidAbs = abs;
    this.hidRough = rough;
    this.hidSlide = slide;
    this.hidShift = shift;
    this.hidPushMs = now;
    this.hidSlotMs = now;
    this.hidEmit(now, 1);
    const hasBuzz = kerb > 0 || abs > 0 || rough > 0 || slide > 0 || shift > 0;
    const active = activeDriving && (this.force !== 0 || this.hidQueue.length > 0 || hasBuzz);
    if (active && this.hidPlayer === null) {
      const timer = setInterval(() => this.hidTick(), HID_TICK_MS);
      (timer as { unref?: () => void }).unref?.();
      this.hidPlayer = timer;
    } else if (!active) {
      this.hidStopPlayer();
    }
  }

  /** Timer: plays the samples due since the last tick (the latest of them), or zeroes the wheel once frames stop */
  private hidTick(): void {
    const now = clockMs();
    if (now - this.hidPushMs > HID_WATCHDOG_MS) {
      // Frame updates stopped (hidden tab, stalled loop): let go of the wheel
      this.hidStopPlayer();
      this.zeroOutput();
      this.hidSink?.(0);
      return;
    }
    const slots = Math.floor((now - this.hidSlotMs) / PHYSICS_SAMPLE_MS);
    if (slots < 1) return;
    this.hidSlotMs += slots * PHYSICS_SAMPLE_MS;
    this.hidEmit(now, slots);
  }

  /** Advances `slots` samples and sends the force with the vibrations, synthesised on the real clock */
  private hidEmit(nowMs: number, slots: number): void {
    let f = this.hidHold;
    if (this.hidQueue.length > 0) {
      const take = Math.min(slots, this.hidQueue.length);
      f = this.hidQueue[take - 1];
      this.hidQueue.splice(0, take);
    }
    const t = nowMs / 1000;
    // The kerb buzz runs on its own phase, so a change of rate does not jump it
    const kerbDt = this.hidKerbLastMs > 0 ? Math.min(0.05, Math.max(0, (nowMs - this.hidKerbLastMs) / 1000)) : 0;
    this.hidKerbLastMs = nowMs;
    this.hidKerbPhase = (this.hidKerbPhase + 2 * Math.PI * this.hidKerbHz * kerbDt) % (2 * Math.PI);
    if (this.hidRough > 0) {
      this.hidNoise += (Math.random() * 2 - 1 - this.hidNoise) * 0.18;
    } else {
      this.hidNoise = 0;
    }
    const buzz =
      HID_KERB_AMPLITUDE * this.hidKerb * Math.sin(this.hidKerbPhase) +
      HID_ABS_AMPLITUDE * this.hidAbs * Math.sign(Math.sin(2 * Math.PI * HID_ABS_HZ * t)) +
      HID_SLIDE_AMPLITUDE * this.hidSlide * Math.sin(2 * Math.PI * HID_SLIDE_HZ * t) +
      HID_ROUGH_AMPLITUDE * this.hidRough * (0.65 * Math.sin(2 * Math.PI * HID_ROUGH_HZ * t) + 0.35 * this.hidNoise) +
      HID_SHIFT_AMPLITUDE * this.hidShift * Math.sin(2 * Math.PI * HID_SHIFT_HZ * t);
    this.hidSink?.(Math.max(-1, Math.min(1, f + (this.hidActiveDriving ? buzz : 0))));
  }

  private hidStopPlayer(): void {
    if (this.hidPlayer !== null) {
      clearInterval(this.hidPlayer);
      this.hidPlayer = null;
    }
    this.hidQueue = [];
    this.hidActiveDriving = false;
  }

  /**
   * Forgets the driving state the force is worked out from, out of the car and on {@link stop} alike: the next
   * driving frame starts over (no rim speed against an angle from before, no filter or guard carried over)
   */
  private resetDriving(): void {
    this.shaper.reset();
    this.hidShift = 0;
  }

  /** The force is zero outside update() (stop, the watchdog): the meter the shell polls says so too */
  private zeroOutput(): void {
    this.force = 0;
    if (this.meter.force !== 0 || this.meter.clipping) this.meter = { ...this.meter, force: 0, clipping: false };
  }

  /** Zero the wheel now (pause menu opened, hidden tab, blurred window) instead of waiting for the next frame */
  stop(): void {
    this.cancelHidTest();
    this.hidStopPlayer();
    this.resetDriving();
    this.zeroOutput();
    this.hidSink?.(0);
    // Straight to the wheel, past the writer's 2 ms spacing and any older queued value
    this.hidDriver?.stop();
    // The worker's own force goes to zero with the page's, and its filters start over
    this.worker?.post({ type: "ffb", op: "stop" });
    if (this.bridgeDrives) this.send({ t: "f", f: 0, k: 0, a: 0 });
  }

  /** Forwards a telemetry packet to the bridge, which sends it as one UDP datagram to 127.0.0.1:<port> */
  sendTelemetry(port: number, packet: object): void {
    this.send({ t: "tel", port, d: packet });
  }

  /** Forget the force history (car or gain changed) */
  resetMeter(): void {
    this.historyCount = 0;
    this.historyIdx = 0;
    this.downforceComp.reset();
    this.collisionGuard.reset();
    this.meter = { force: 0, clipping: false, peak: 0, suggestedGain: null };
  }

  /** Keeps |force| history and, once a second, works out a gain that uses the wheel's range without clipping */
  private recordMeter(shaped: number, gain: number, nowMs: number): void {
    this.history[this.historyIdx] = Math.abs(shaped);
    this.historyIdx = (this.historyIdx + 1) % METER_WINDOW;
    this.historyCount = Math.min(METER_WINDOW, this.historyCount + 1);
    if (nowMs - this.lastSuggestMs < 1000 || this.historyCount < 600 || gain <= 0) return;
    this.lastSuggestMs = nowMs;
    // 98th percentile of |force| from a histogram (0.01 bins up to 2): no copy and sort of the 4800-sample window
    const bins = this.meterBins.fill(0);
    for (let i = 0; i < this.historyCount; i++) bins[Math.min(METER_BINS - 1, Math.floor(this.history[i] * 100))]++;
    const rank = Math.floor(this.historyCount * 0.98);
    let seen = 0;
    let bin = 0;
    while (bin < METER_BINS - 1 && seen + bins[bin] <= rank) seen += bins[bin++];
    const p98 = (bin + 0.5) / 100;
    let suggested: number | null = null;
    if (p98 > 0.02 && (p98 > 1 || p98 < 0.55)) {
      suggested = Math.round(Math.min(2, Math.max(0.1, (gain * 0.9) / p98)) * 20) / 20;
      if (Math.abs(suggested - gain) < 0.05) suggested = null;
    }
    this.meter = { ...this.meter, suggestedGain: suggested };
  }

  /**
   * Plays the direction test: a held pull right, then left (left first when inverted, as the game's forces will be).
   * Through the WebHID wheel while it is the force output, otherwise the bridge's; false when neither is connected.
   */
  test(invert: boolean): boolean {
    if (this.hidFfbOn && this.hidOwner === "worker" && this.worker) {
      this.worker.post({ type: "ffb", op: "hidTest", invert });
      return true;
    }
    const sink = this.usesHid() ? this.hidSink : null;
    if (!sink) return this.send({ t: "test", inv: invert });
    this.cancelHidTest();
    this.hidStopPlayer();
    const start = Date.now();
    const timer = setInterval(() => {
      const tS = (Date.now() - start) / 1000;
      // Ends early once the WebHID wheel is no longer the force output (driver gone, or WebHID FFB switched off)
      if (tS >= DIRECTION_TEST_S || !this.usesHid() || !this.hidSink) {
        this.cancelHidTest();
        return;
      }
      this.hidSink(directionTestForce(tS, invert));
    }, TEST_STEP_MS);
    this.hidTest = { timer };
    sink(directionTestForce(0, invert));
    return true;
  }

  /** The route update() and test() share: the page-side WebHID wheel while WebHID FFB is on and its driver is ready */
  private usesHid(): boolean {
    return this.hidFfbOn && this.hidSink !== null && this.hidOwner === "page";
  }

  private cancelHidTest(): void {
    if (!this.hidTest) return;
    clearInterval(this.hidTest.timer);
    this.hidTest = null;
    this.hidSink?.(0);
  }

  /** useSyncExternalStore pair (bound, so they can be passed as they are) */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getStatus = (): FfbStatus => this.status;

  dispose(): void {
    this.stop();
    this.keepConnection(false, 0);
  }

  /** To the bridge, on whichever socket is open: the worker's once handed over, else the page's */
  private send(msg: object): boolean {
    if (this.owner === "worker" && this.worker) {
      this.worker.post({ type: "ffb", op: "send", msg });
      return this.status.connection === "connected";
    }
    return this.pageSend(msg);
  }

  private pageSend(msg: object): boolean {
    if (!this.ws || this.ws.readyState !== SOCKET_OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  private setStatus(next: FfbStatus) {
    const s = this.status;
    if (s.connection === next.connection && s.device === next.device && s.error === next.error && s.code === next.code && s.host === next.host) return;
    this.status = next;
    for (const l of this.listeners) l();
  }

  /**
   * The bridge connection, as one state (`status.connection`) with `ws` the socket of the attempt in progress:
   * - off → connecting: the first attempt once FFB (or telemetry out) is on
   * - connecting / connected → unreachable: the socket closed (or never opened); a retry every {@link RECONNECT_MS}
   *   stays "unreachable", so the setup screen keeps its how-to-start help instead of flashing, until a socket opens
   * - connecting / unreachable → connected: a socket opened (then the bridge's status messages fill in the wheel)
   * - any → replaced: another tab took the bridge; this socket is let go of at once, so nothing it still delivers (a
   *   late status, its close) changes the state, and no attempt is made until FFB is switched off and on again
   * - any → off: switched off
   * Events of a socket that is no longer `ws` are ignored.
   */
  private keepConnection(on: boolean, nowMs: number) {
    if (!on) {
      if (this.ws) {
        const ws = this.ws;
        this.ws = null;
        ws.close();
      }
      if (this.owner === "worker") {
        this.owner = "page";
        this.worker?.post({ type: "ffb", op: "connect", on: false });
      }
      this.lastAttemptMs = -Infinity;
      this.setStatus({ connection: "off", device: null, error: null });
      return;
    }
    // The worker holds the bridge: it reports its state, and hands it back when it loses it
    if (this.owner === "worker") return;
    if (this.status.connection === "replaced" || this.ws || typeof WebSocket === "undefined" || nowMs - this.lastAttemptMs < RECONNECT_MS) {
      return;
    }
    this.lastAttemptMs = nowMs;
    // Each failed attempt logs a connection error in the console; hence the slow retry, and only while FFB is on
    const ws = new WebSocket(FFB_BRIDGE_URL);
    this.ws = ws;
    if (this.status.connection === "off") this.setStatus({ connection: "connecting", device: null, error: null });
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.setStatus({ connection: "connected", device: null, error: null, code: null, host: null });
      // The page has reached the bridge (and the browser let it): the session's worker takes the socket over
      if (this.worker && !this.workerBlocked) this.handOver(ws);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws || typeof e.data !== "string") return;
      try {
        const m = JSON.parse(e.data) as { type?: string; ok?: boolean; device?: string | null; error?: string | null; code?: unknown; host?: unknown };
        if (m.type === "replaced") {
          this.ws = null;
          ws.close();
          this.setStatus({ connection: "replaced", device: null, error: null });
        } else if (m.type === "status") {
          const code = BRIDGE_CODES.includes(m.code as FfbBridgeCode) ? (m.code as FfbBridgeCode) : null;
          const host = m.host === "node" || m.host === "launcher" ? m.host : null;
          this.setStatus({
            connection: "connected",
            device: m.device ?? null,
            error: m.ok ? null : (m.error ?? (code === "waiting" ? null : "Wheel not ready")),
            code,
            host,
          });
        }
      } catch {
        // not ours
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.setStatus({ connection: "unreachable", device: null, error: null });
    };
  }
}

/** One client for the app: the simulator loop streams through it, the wheel setup screen shows its status */
export const wheelFfb = new WheelFfbClient();

/**
 * The app's WebHID driver. Pairing (connect) runs from the wheel setup's click; on load the simulator only reopens a
 * wheel granted before (reconnect). While it is ready it is wheelFfb's force output; any other state hands the force
 * back to the bridge.
 */
export const webHidFfb = new WebHidFfb();
linkHidSink(wheelFfb, webHidFfb);

/** Copy diagnostics: the page's WebHID driver report, then where the force runs and the worker's own report */
export async function diagnoseWheelFfb(): Promise<string> {
  const page = await webHidFfb.diagnose();
  let route: string;
  try {
    route = await wheelFfb.diagnoseHidRoute();
  } catch (e) {
    route = `\nWebHID force-feedback route: diagnostics failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  return `${page}\n${route}`;
}

/**
 * Keeps `client.hidSink` pointing at `hid` exactly while it is ready; returns the unsubscribe. The client's forces are
 * + = right, a PID magnitude along +X is + = left (the direction a force comes from), so the sign flips here.
 */
export function linkHidSink(client: WheelFfbClient, hid: WebHidFfb): () => void {
  const rawGetStatus = hid.getStatus;
  hid.getStatus = () => client.hidWorkerStatus() ?? rawGetStatus();
  const sync = () => {
    client.onHidLinkedState(hid);
  };
  sync();
  const unsub = hid.subscribe(sync);
  return () => {
    unsub();
    hid.getStatus = rawGetStatus;
    client.onHidUnlinked(hid);
  };
}
