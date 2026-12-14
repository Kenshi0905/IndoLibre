/**
 * A steering wheel's force feedback in the simulation worker: the force worked out on the car the worker steps
 * (`FfbShaper`, as the page's client works it out) and sent either to the force-feedback bridge on the worker's own
 * socket (`connect`) or directly to a paired WebHID wheel (`hidConnect`, driven at 500 Hz / 2 ms via `worker-pacer.ts`),
 * so a frame the page takes long to draw leaves no gap in it.
 *
 * The page decides the route (bridge or WebHID), handles user-gesture pairing (`navigator.hid.requestDevice()`), reads
 * the rim from the wheel, and owns connection lifecycle (`wheel-ffb.ts`): it opens the bridge or WebHID device first on
 * the page, then hands it to the worker (`connect` / `hidConnect`). If the worker cannot open WebHID (`navigator.hid`
 * absent or `open()` fails), it posts `{ type: "ffb", hidFallback: true }` so the page cleanly reopens WebHID.
 *
 * The bridges see one connection and the same messages as from the page (scripts/ffb-bridge, launcher/ffbrelay.go):
 * nothing changes for them.
 */
import type { CarTelemetry } from "@/types/f1";
import {
  bridgeForcePacket,
  FFB_BRIDGE_URL,
  FfbShaper,
  type FfbShapeSettings,
  KERB_BUZZ_HZ,
  ZERO_FORCE_PACKET,
} from "@/lib/input/ffb-shaper";
import { WebHidFfb, type FfbDeps, type HidApiLike, type HidDeviceLike } from "@/lib/input/webhid-ffb";
import { revRangeFor } from "../rev-range";
import type { FfbCommand, FfbHidOptions, SimEvent, WorkerFfbMeter, WorkerFfbStatus } from "./sim-protocol";
import { createPacer, type PacedTimer } from "./worker-pacer";

/** The slice of a WebSocket this uses */
export interface FfbSocketLike {
  readonly readyState: number;
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}
export type OpenFfbSocket = (url: string) => FfbSocketLike;

/** Optional dependencies for `WorkerFfb` (WebHID API, SAB-paced timer, and test clock/deps) */
export interface WorkerFfbOptions {
  /** Worker-side WebHID API (`self.navigator?.hid`), or null when absent */
  hid?: HidApiLike | null;
  /** Paced timer for 500 Hz (2 ms) WebHID playback (upgraded via `setTimer()` when SAB arrives) */
  timer?: PacedTimer | null;
  /** Clock / timer deps forwarded to `WebHidFfb` (tests inject deterministic deps) */
  hidDeps?: FfbDeps;
  /** Monotonic clock (ms) for 500 Hz playback slots and watchdog */
  now?: () => number;
}

/** `WebSocket.OPEN` */
const OPEN = 1;

const OFF: WorkerFfbStatus = { connection: "off", device: null, error: null, code: null, host: null };
/** The page's frame times kept, newest last, for a frame that steps frames held back too (`foldFrames`) */
const RECENT_FRAMES = 64;
/** The longest frame time the page's client works the force out with (s, as `wheel-ffb.ts` caps one) */
const MAX_FRAME_DT_S = 0.1;

/** WebHID 500 Hz playback & vibration constants (matching `wheel-ffb.ts`) */
const HID_WATCHDOG_MS = 150;
const PHYSICS_SAMPLE_MS = 2;
const HID_KERB_AMPLITUDE = 0.12;
const HID_ABS_HZ = 25;
const HID_ABS_AMPLITUDE = 0.1;
const HID_SLIDE_HZ = 27;
const HID_SLIDE_AMPLITUDE = 0.08;
const HID_ROUGH_HZ = 18;
const HID_ROUGH_AMPLITUDE = 0.12;
const HID_SHIFT_HZ = 60;
const HID_SHIFT_AMPLITUDE = 0.1;

/** Direction test timing (matching `wheel-ffb.ts`) */
const TEST_PULL_S = 1.0;
const TEST_GAP_S = 0.3;
const TEST_LEVEL = 0.25;
const DIRECTION_TEST_S = 2 * TEST_PULL_S + TEST_GAP_S;
const TEST_STEP_MS = 10;

/** Lines of the worker's WebHID event log kept for the page's Copy diagnostics (`hidDiagnose`) */
export const WORKER_HID_LOG_SIZE = 40;

/** Rev LEDs (matching `wheel-ffb.ts`) */
const REV_LED_COUNT = 5;
const REV_LED_BLINK_MS = 125;

const smoothStep = (e0: number, e1: number, x: number) => {
  const u = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return u * u * (3 - 2 * u);
};
const pull = (x: number) => smoothStep(0, 0.2, x) * (1 - smoothStep(0.8, 1, x));

function directionTestForce(tS: number, invert: boolean): number {
  const sign = invert ? -1 : 1;
  const second = TEST_PULL_S + TEST_GAP_S;
  if (tS < 0 || tS >= DIRECTION_TEST_S) return 0;
  if (tS < TEST_PULL_S) return sign * TEST_LEVEL * pull(tS / TEST_PULL_S);
  if (tS < second) return 0;
  return -sign * TEST_LEVEL * pull((tS - second) / TEST_PULL_S);
}

function revLedMask(rpm: number, range: readonly [number, number], nowMs: number): number {
  const [lo, hi] = range;
  if (!Number.isFinite(rpm) || rpm < lo || !(hi > lo)) return 0;
  if (rpm >= hi) return Math.floor(nowMs / REV_LED_BLINK_MS) % 2 === 0 ? (1 << REV_LED_COUNT) - 1 : 0;
  const lit = Math.min(REV_LED_COUNT, 1 + Math.floor(((rpm - lo) / (hi - lo)) * REV_LED_COUNT));
  return (1 << lit) - 1;
}

/**
 * Wraps `self.navigator.hid` so `WebHidFfb.connect()` finds the exact device already granted on the page via
 * `getDevices()` (no user-gesture prompt in a worker) and fails immediately on `open()` error instead of retrying.
 */
function matchedWorkerHidApi(
  base: HidApiLike,
  match: { vendorId?: number; productId?: number; productName?: string | null }
): HidApiLike {
  const pickMatching = async (): Promise<HidDeviceLike[]> => {
    const all = await base.getDevices();
    if (match.vendorId === undefined && match.productId === undefined && !match.productName) return all;
    const exact = all.filter(
      (d) =>
        (match.vendorId === undefined || d.vendorId === match.vendorId) &&
        (match.productId === undefined || d.productId === match.productId) &&
        (!match.productName || d.productName === match.productName)
    );
    if (exact.length > 0) return exact;
    if (match.vendorId !== undefined && match.productId !== undefined) {
      return all.filter((d) => d.vendorId === match.vendorId && d.productId === match.productId);
    }
    return [];
  };
  return {
    requestDevice: () => pickMatching(),
    getDevices: () => pickMatching(),
    addEventListener: (type, listener) => base.addEventListener(type, listener),
    removeEventListener: (type, listener) => base.removeEventListener(type, listener),
  };
}

export class WorkerFfb {
  private settings: FfbShapeSettings | null = null;
  private vehicle: string | undefined = undefined;
  private carLockDeg = 0;
  /** The force goes to the worker's output (bridge or worker-owned WebHID) */
  private drive = false;
  /** WebHID-specific wheel options (hardware friction/inertia, rev LEDs, rotation lock) */
  private hidOpts: Required<FfbHidOptions> = { rotationDeg: 900, ffbFriction: 0, ffbInertia: 0, revLeds: true };
  /** The page's last frame: it drives with the wheel, the rim's angle, the force feedback's time since its last frame */
  private active = false;
  private rimDeg: number | null = null;
  private frameDtS = 0;
  /** The frame's time is used by its first step: steps after it (the worker running on while the page is late) are their own */
  private frameDtUsed = false;
  /** The page's frame times as its `frame` messages gave them: a ring, `recentCount` of them, the newest at `recentNext - 1` */
  private readonly recentDtS = new Float64Array(RECENT_FRAMES);
  private recentNext = 0;
  private recentCount = 0;
  /** A stop (pause, hidden tab) holds the force at zero until the page drives with the wheel again */
  private stopped = false;
  private readonly shaper = new FfbShaper();
  private shaping = false;
  private meter: WorkerFfbMeter | null = null;

  private socket: FfbSocketLike | null = null;
  private opened = false;
  private status: WorkerFfbStatus = OFF;

  /** Worker-side WebHID driver, paced at 500 Hz (2 ms) via `hidTimer` */
  private readonly hidApi: HidApiLike | null;
  private readonly hidDeps: FfbDeps | undefined;
  private readonly now: () => number;
  private hidTimer: PacedTimer;
  private hidDriver: WebHidFfb | null = null;
  private hidReady = false;
  private hidReconfiguring = false;
  private hidStopped = false;
  private hidGen = 0;
  private hidQueue: number[] = [];
  private hidHold = 0;
  private hidActiveDriving = false;
  private hidKerb = 0;
  private hidKerbHz = KERB_BUZZ_HZ;
  private hidKerbPhase = 0;
  private hidKerbLastMs = 0;
  private hidAbs = 0;
  private hidSlide = 0;
  private hidRough = 0;
  private hidShift = 0;
  private hidNoise = 0;
  private hidSlotMs = 0;
  private hidPushMs = 0;
  private hidDueMs = 0;
  private hidPlaying = false;
  private hidTest: { startMs: number; invert: boolean } | null = null;
  /**
   * The worker's WebHID driver last created, kept after it is released or its setup failed, so Copy diagnostics can
   * show its setup traffic and stream writes (its own trace, `WebHidFfb.diagnose`)
   */
  private hidDiagDriver: WebHidFfb | null = null;
  /** What the worker did with the wheel (handover, setup result, tests, stops), newest last, for Copy diagnostics */
  private readonly hidLog: string[] = [];
  /** Forces sent to the worker's WebHID wheel by the 500 Hz player and the direction test, since its setup */
  private hidForceWrites = 0;
  private hidTestWrites = 0;
  private hidLastForce = 0;

  constructor(
    private readonly emit: (event: SimEvent) => void,
    private readonly openSocket: OpenFfbSocket | null,
    opts: WorkerFfbOptions = {}
  ) {
    this.hidApi = opts.hid ?? null;
    this.hidDeps = opts.hidDeps;
    this.now = opts.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
    this.hidTimer = opts.timer ?? createPacer(null).timer();
  }

  /** Upgrades the 500 Hz WebHID playback timer (e.g. to a SAB `Atomics.wait` pacer timer once shared memory attaches) */
  setTimer(timer: PacedTimer): void {
    const wasPlaying = this.hidPlaying;
    const test = this.hidTest;
    this.hidTimer.cancel();
    this.hidTimer = timer;
    if (test) {
      this.hidTimer.after(TEST_STEP_MS, () => this.stepHidTest());
    } else if (wasPlaying) {
      this.hidDueMs = this.now() + PHYSICS_SAMPLE_MS;
      this.hidTimer.at(this.hidDueMs, () => this.hidTick());
    }
  }

  /** Whether WebHID FFB is currently open and driving in this worker */
  get hidActive(): boolean {
    return this.hidReady && this.hidDriver !== null;
  }

  handle(command: FfbCommand): void {
    switch (command.op) {
      case "config": {
        this.settings = command.settings;
        this.vehicle = command.vehicle;
        this.carLockDeg = command.carLockDeg;
        if (command.hidOpts) {
          const prevRot = this.hidOpts.rotationDeg;
          const prevFric = this.hidOpts.ffbFriction > 0;
          const prevInert = this.hidOpts.ffbInertia > 0;
          if (command.hidOpts.rotationDeg !== undefined) this.hidOpts.rotationDeg = command.hidOpts.rotationDeg;
          if (command.hidOpts.ffbFriction !== undefined) this.hidOpts.ffbFriction = command.hidOpts.ffbFriction;
          if (command.hidOpts.ffbInertia !== undefined) this.hidOpts.ffbInertia = command.hidOpts.ffbInertia;
          if (command.hidOpts.revLeds !== undefined) this.hidOpts.revLeds = command.hidOpts.revLeds;
          if (this.hidDriver) {
            if (this.hidOpts.rotationDeg !== prevRot) this.hidDriver.setRotationDeg(this.hidOpts.rotationDeg);
            const wantFric = this.hidOpts.ffbFriction > 0;
            const wantInert = this.hidOpts.ffbInertia > 0;
            if (wantFric !== prevFric || wantInert !== prevInert) {
              // Setting wanted conditions on a PID wheel triggers an internal reconnect ("connecting" -> "ready");
              // mark reconfiguring so onStatus does not hand the same open device back to the page mid-setup.
              this.hidReconfiguring = true;
              this.hidDriver.setWantedConditions({ friction: wantFric, inertia: wantInert });
              if (this.hidDriver.status.state === "ready") this.hidReconfiguring = false;
            }
          }
        }
        if (this.drive && !command.drive) {
          if (this.hidActive) {
            this.hidStopPlayer();
            this.stopHidOnce();
          } else {
            this.output(ZERO_FORCE_PACKET);
          }
        }
        if (this.drive !== command.drive && (this.hidActive || this.hidLog.length > 0)) this.logHid(`drive ${command.drive ? "on" : "off"}`);
        this.drive = command.drive;
        if (!this.drive) this.resetShaping();
        return;
      }
      case "frame":
        this.active = command.active;
        this.rimDeg = command.rimDeg;
        this.frameDtS = command.dtS;
        this.frameDtUsed = false;
        if (command.active) this.stopped = false;
        this.recentDtS[this.recentNext] = command.dtS;
        this.recentNext = (this.recentNext + 1) % RECENT_FRAMES;
        this.recentCount = Math.min(RECENT_FRAMES, this.recentCount + 1);
        return;
      case "stop":
        if (this.hidActive && !this.stopped) this.logHid(`stop${this.hidTest ? " (ends the direction test)" : ""}`);
        this.stopped = true;
        this.resetShaping();
        this.cancelHidTest();
        this.hidStopPlayer();
        this.stopHidOnce();
        if (this.drive && !this.hidActive) this.output(ZERO_FORCE_PACKET);
        return;
      case "emergencyStop":
        if (this.hidActive) this.logHid("emergency stop (page hidden or closing)");
        this.stopped = true;
        this.resetShaping();
        this.cancelHidTest();
        this.hidStopPlayer();
        this.hidStopped = true;
        this.hidDriver?.emergencyStop();
        if (this.drive && !this.hidActive) this.output(ZERO_FORCE_PACKET);
        return;
      case "connect":
        this.connect(command.on);
        return;
      case "send":
        this.send(command.msg);
        return;
      case "hidConnect":
        void this.connectHid(command);
        return;
      case "hidDisconnect":
        this.disconnectHid();
        return;
      case "hidTest":
        this.startHidTest(command.invert);
        return;
      case "hidDiagnose": {
        const id = command.id;
        void this.diagnoseHid().then(
          (report) => this.emit({ type: "ffb", hidDiagnostics: report, id }),
          (e: unknown) => this.emit({ type: "ffb", hidDiagnostics: `worker diagnostics failed: ${String(e)}`, id })
        );
        return;
      }
    }
  }

  /**
   * After the car was stepped (or held still) for `dtS`: the force for the step, to WebHID (when owned here) or to the
   * bridge. `telemetry` is the car's own (its 500 Hz samples those of this step); `stepped`: the car moved (one held on
   * the grid did not); `pageDt`: the step is the page's frame, on time (its force is worked out with the page's own
   * frame time, as the page's client would)
   */
  afterStep(telemetry: CarTelemetry, dtS: number, stepped: boolean, pageDt: boolean): void {
    if (!this.drive || !this.settings) return;
    const useHid = this.hidActive;
    if (!this.active || !stepped || this.stopped) {
      this.resetShaping();
      if (useHid) {
        if (!this.hidTest) {
          this.hidStopPlayer();
          this.stopHidOnce();
        }
      } else {
        this.output(ZERO_FORCE_PACKET);
      }
      return;
    }
    // The page's own time since its last frame for the frame's step (its client counts it so), the step's own after it
    const ffbDtS = pageDt && !this.frameDtUsed ? this.frameDtS : dtS;
    // The rim is read once a frame: the worker running on while the page is late sees it still
    const rimDeg = this.rimDeg;
    const hwDamper = useHid && this.hidDriver!.hasHardwareDamper();
    const out = this.shaper.shape({
      telemetry,
      wheel: this.settings,
      dtS: ffbDtS,
      rimDeg,
      carLockDeg: this.carLockDeg,
      hwDamper,
      vehicle: this.vehicle,
    });
    this.frameDtUsed = true;
    this.shaping = true;
    this.meter = { force: out.force, shaped: out.shaped, downforceMult: out.downforceMult, collisionGuard: out.collisionGuard };
    if (useHid) {
      const driver = this.hidDriver!;
      if (hwDamper) driver.setDamper(this.settings.ffbDamping * (0.4 + 0.6 * out.gyroFactor));
      if (driver.hasHardwareCondition("friction")) driver.setCondition("friction", this.hidOpts.ffbFriction);
      if (driver.hasHardwareCondition("inertia")) driver.setCondition("inertia", this.hidOpts.ffbInertia);
      if (driver.hasRevLeds()) {
        const range = revRangeFor(telemetry.f12026?.carId ?? this.vehicle);
        driver.setRevLeds(this.hidOpts.revLeds ? revLedMask(telemetry.rpm, range, this.now()) : 0);
      }
      if (!this.hidTest) {
        this.hidPlay(out.subframes, out.force, true, out.kerb, out.kerbHz, out.abs, out.rough, out.slide, out.shift);
      }
      return;
    }
    this.output(bridgeForcePacket(out.force, out.kerb, out.abs, out.subframes));
  }

  /**
   * The next frame steps the time of `frames` frames the page held back before it as well (`remote-car.ts`), each with
   * a `frame` message of its own before this one's: its force is worked out over all of their time, as the page's
   * client would at a frame rate that low
   */
  foldFrames(frames: number): void {
    const n = Math.min(frames + 1, this.recentCount);
    if (n <= 0) return;
    let dtS = 0;
    for (let i = 1; i <= n; i++) dtS += this.recentDtS[(this.recentNext - i + RECENT_FRAMES) % RECENT_FRAMES];
    this.frameDtS = Math.min(MAX_FRAME_DT_S, dtS);
  }

  /** The force worked out since the last call, for the page's meter (null: none) */
  takeMeter(): WorkerFfbMeter | null {
    const m = this.meter;
    this.meter = null;
    return m;
  }

  /** The worker's car stopped (a hold): the next step starts the driving state over */
  hold(): void {
    this.resetShaping();
    if (this.hidActive && !this.hidTest) {
      this.hidStopPlayer();
      this.stopHidOnce();
    }
  }

  private resetShaping(): void {
    if (!this.shaping) return;
    this.shaping = false;
    this.shaper.reset();
  }

  // ---- Worker-side WebHID ownership & 500 Hz playback ----

  private logHid(text: string): void {
    this.hidLog.push(`${(this.now() % 1e7).toFixed(0).padStart(7)} ms  ${text}`);
    if (this.hidLog.length > WORKER_HID_LOG_SIZE) this.hidLog.splice(0, this.hidLog.length - WORKER_HID_LOG_SIZE);
  }

  /**
   * The worker's half of Copy diagnostics: its WebHID state, its event log, and its driver's own report (setup and
   * teardown traffic, stream writes), which the page's driver cannot see once the wheel was handed over
   */
  async diagnoseHid(): Promise<string> {
    const out: string[] = ["Simulation worker WebHID:"];
    out.push(`  navigator.hid in the worker: ${this.hidApi ? "available" : "unavailable"}`);
    out.push(
      `  owns the wheel: ${this.hidActive ? "yes" : "no"}; drive ${this.drive ? "on" : "off"}; settings ${this.settings ? "received" : "none"}; ` +
        `page frame ${this.active ? "driving" : "not driving"}${this.stopped ? ", stopped" : ""}`
    );
    out.push(
      `  forces sent: ${this.hidForceWrites} by the player, ${this.hidTestWrites} by the direction test (last ${this.hidLastForce.toFixed(3)}); ` +
        `player ${this.hidPlaying ? "running" : "idle"}`
    );
    out.push(`  Event log (last ${WORKER_HID_LOG_SIZE} lines):`);
    out.push(...(this.hidLog.length > 0 ? this.hidLog.map((l) => `    ${l}`) : ["    (none yet)"]));
    const driver = this.hidDriver ?? this.hidDiagDriver;
    if (driver) {
      let report: string;
      try {
        report = await driver.diagnose();
      } catch (e) {
        report = `diagnose() failed: ${e instanceof Error ? e.message : String(e)}`;
      }
      // The device and its descriptor are in the page's half of the report already: the worker's status, session and
      // traffic are what the page cannot see
      const lines = report.split("\n");
      const from = lines.findIndex((l) => l.startsWith("Granted devices"));
      const to = lines.findIndex((l) => l.startsWith("Setup and teardown traffic"));
      const kept = from >= 0 && to > from ? [...lines.slice(0, from), "(devices and descriptors: see the page's report above)", "", ...lines.slice(to)] : lines;
      out.push("", `Worker driver${this.hidDriver ? "" : " (released)"}:`, ...kept.map((l) => `  ${l}`));
    } else {
      out.push("", "Worker driver: none created (the wheel was never handed to the worker)");
    }
    return out.join("\n");
  }

  private async connectHid(command: Extract<FfbCommand, { op: "hidConnect" }>): Promise<void> {
    const gen = ++this.hidGen;
    this.releaseHidDriver();
    const hex4 = (n: number | undefined) => (n === undefined ? "????" : n.toString(16).padStart(4, "0"));
    this.logHid(`hidConnect: ${command.productName ?? "?"} [${hex4(command.vendorId)}:${hex4(command.productId)}]`);
    if (!this.hidApi) {
      this.logHid("no navigator.hid in the worker: handing the wheel back to the page");
      this.emit({ type: "ffb", hidFallback: true, reason: "WebHID is unavailable in this worker" });
      return;
    }
    const filtered = matchedWorkerHidApi(this.hidApi, {
      vendorId: command.vendorId,
      productId: command.productId,
      productName: command.productName,
    });
    const driver = new WebHidFfb(filtered, this.hidDeps);
    this.hidDiagDriver = driver;
    this.hidForceWrites = 0;
    this.hidTestWrites = 0;
    if (command.rotationDeg !== undefined) {
      this.hidOpts.rotationDeg = command.rotationDeg;
      driver.setRotationDeg(command.rotationDeg);
    }
    if (command.wantedConditions) {
      driver.setWantedConditions(command.wantedConditions);
    }
    let name: string | null = null;
    try {
      name = await driver.connect();
    } catch (e) {
      this.logHid(`connect() threw: ${e instanceof Error ? e.message : String(e)}`);
      name = null;
    }
    if (gen !== this.hidGen) {
      this.logHid("superseded by a later hidConnect / hidDisconnect");
      void driver.dispose();
      return;
    }
    if (!name || driver.status.state !== "ready") {
      const reason = driver.status.message ?? "WebHID open failed in worker";
      this.logHid(`setup failed (${driver.status.state}): ${reason}; handing the wheel back to the page`);
      void driver.dispose();
      this.emit({ type: "ffb", hidFallback: true, reason });
      return;
    }
    this.hidDriver = driver;
    this.hidReady = true;
    this.hidReconfiguring = false;
    this.hidStopped = false;
    this.logHid(`ready: ${name}${driver.hasHardwareDamper() ? ", hardware damper" : ""}`);
    driver.onStatus = (s) => {
      if (this.hidDriver !== driver) return;
      this.logHid(`driver status ${s.state}${s.message ? `: ${s.message}` : ""}`);
      if (s.state === "ready") {
        this.hidReconfiguring = false;
        this.hidReady = true;
        return;
      }
      // Worker-initiated condition re-setup briefly reports "connecting"; stay owned here until it finishes or fails.
      if (s.state === "connecting" && this.hidReconfiguring) return;
      // Release & dispose the worker's driver BEFORE emitting hidFallback so the page and worker can never both
      // hold/reset or listen for replugs on the same HIDDevice.
      this.hidGen++;
      this.releaseHidDriver();
      this.emit({ type: "ffb", hidFallback: true, reason: s.message ?? "WebHID device disconnected" });
    };
    this.emit({
      type: "ffb",
      hidReady: true,
      device: name,
      hasDamper: driver.hasHardwareDamper(),
      hasRevLeds: driver.hasRevLeds(),
    });
  }

  private disconnectHid(): void {
    this.logHid("hidDisconnect");
    this.hidGen++;
    this.releaseHidDriver();
    this.emit({ type: "ffb", hidReady: false, device: null });
  }

  private releaseHidDriver(): void {
    this.hidReady = false;
    this.hidReconfiguring = false;
    this.hidStopped = false;
    this.cancelHidTest();
    this.hidStopPlayer();
    const old = this.hidDriver;
    this.hidDriver = null;
    if (old) {
      old.onStatus = undefined;
      void old.dispose();
    }
  }

  /** Edge-triggered `stop()` on the worker WebHID driver so inactive steps do not spam USB reports every frame */
  private stopHidOnce(): void {
    if (this.hidStopped || !this.hidDriver) return;
    this.hidStopped = true;
    this.hidDriver.stop();
  }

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
    const now = this.now();
    this.hidStopped = false;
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
    const keepRunning = activeDriving && (force !== 0 || this.hidQueue.length > 0 || hasBuzz);
    if (keepRunning && !this.hidPlaying) {
      this.hidPlaying = true;
      this.hidDueMs = now + PHYSICS_SAMPLE_MS;
      this.hidTimer.at(this.hidDueMs, () => this.hidTick());
    } else if (!keepRunning) {
      this.hidStopPlayer();
    }
  }

  private hidTick(): void {
    if (!this.hidPlaying || !this.hidActive) {
      this.hidStopPlayer();
      return;
    }
    const now = this.now();
    if (now - this.hidPushMs > HID_WATCHDOG_MS) {
      this.hidStopPlayer();
      this.stopHidOnce();
      return;
    }
    const slots = Math.floor((now - this.hidSlotMs) / PHYSICS_SAMPLE_MS);
    if (slots >= 1) {
      this.hidSlotMs += slots * PHYSICS_SAMPLE_MS;
      this.hidEmit(now, slots);
    }
    this.hidDueMs += PHYSICS_SAMPLE_MS;
    if (this.hidDueMs < now) this.hidDueMs = now + PHYSICS_SAMPLE_MS;
    this.hidTimer.at(this.hidDueMs, () => this.hidTick());
  }

  private hidEmit(nowMs: number, slots: number): void {
    let f = this.hidHold;
    if (this.hidQueue.length > 0) {
      const take = Math.min(slots, this.hidQueue.length);
      f = this.hidQueue[take - 1];
      this.hidQueue.splice(0, take);
    }
    const t = nowMs / 1000;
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
    const out = Math.max(-1, Math.min(1, f + (this.hidActiveDriving ? buzz : 0)));
    // Sign flip: game + = right, USB PID + = left
    if (this.hidDriver) {
      this.hidForceWrites++;
      this.hidLastForce = out;
      this.hidDriver.setForce(-out);
    }
  }

  private hidStopPlayer(): void {
    this.hidPlaying = false;
    if (!this.hidTest) this.hidTimer.cancel();
    this.hidQueue = [];
    this.hidActiveDriving = false;
  }

  private startHidTest(invert: boolean): void {
    if (!this.hidActive) {
      this.logHid("direction test asked for, but the worker holds no wheel: nothing played");
      return;
    }
    this.logHid(`direction test${invert ? " (inverted)" : ""}`);
    this.cancelHidTest();
    this.hidStopPlayer();
    this.hidStopped = false;
    const startMs = this.now();
    this.hidTest = { startMs, invert };
    this.hidTestWrites++;
    this.hidDriver!.setForce(-directionTestForce(0, invert));
    this.hidTimer.after(TEST_STEP_MS, () => this.stepHidTest());
  }

  private stepHidTest(): void {
    const test = this.hidTest;
    if (!test || !this.hidActive) {
      this.cancelHidTest();
      return;
    }
    const tS = (this.now() - test.startMs) / 1000;
    if (tS >= DIRECTION_TEST_S) {
      this.cancelHidTest();
      return;
    }
    const f = directionTestForce(tS, test.invert);
    this.hidTestWrites++;
    this.hidLastForce = f;
    this.hidDriver!.setForce(-f);
    this.hidTimer.after(TEST_STEP_MS, () => this.stepHidTest());
  }

  private cancelHidTest(): void {
    if (!this.hidTest) return;
    this.hidTest = null;
    this.hidTimer.cancel();
    this.hidDriver?.setForce(0);
  }

  // ---- WebSocket bridge ownership ----

  /** Sends on the worker's socket while it is open, else hands the message to the page's */
  private output(msg: object): void {
    if (!this.send(msg)) this.emit({ type: "ffb", out: msg });
  }

  private send(msg: object): boolean {
    const ws = this.socket;
    if (!ws || ws.readyState !== OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  private setStatus(next: WorkerFfbStatus): void {
    const s = this.status;
    if (s.connection === next.connection && s.device === next.device && s.error === next.error && s.code === next.code && s.host === next.host) return;
    this.status = next;
    this.emit({ type: "ffb", status: next, opened: this.opened });
  }

  /**
   * One attempt per `connect`, as the page's client makes them: a socket that closes (or never opens) is reported
   * `unreachable` and left so; a takeover by another tab is `replaced`. The page decides what follows
   */
  private connect(on: boolean): void {
    const old = this.socket;
    if (old) {
      this.socket = null;
      old.close();
    }
    this.opened = false;
    if (!on) {
      this.status = OFF;
      this.emit({ type: "ffb", status: OFF, opened: false });
      return;
    }
    let ws: FfbSocketLike;
    try {
      // (a worker with no WebSocket can never take the bridge: the page keeps it)
      if (!this.openSocket) throw new Error("no WebSocket in this worker");
      ws = this.openSocket(FFB_BRIDGE_URL);
    } catch {
      this.emit({ type: "ffb", status: (this.status = { ...OFF, connection: "unreachable" }), opened: false });
      return;
    }
    this.socket = ws;
    this.setStatus({ ...OFF, connection: "connecting" });
    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.opened = true;
      this.setStatus({ ...OFF, connection: "connected" });
    };
    ws.onmessage = (e) => {
      if (this.socket !== ws || typeof e.data !== "string") return;
      let m: { type?: string; ok?: boolean; device?: string | null; error?: string | null; code?: unknown; host?: unknown };
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === "replaced") {
        this.socket = null;
        ws.close();
        this.setStatus({ ...OFF, connection: "replaced" });
      } else if (m.type === "status") {
        const code = typeof m.code === "string" ? m.code : null;
        this.setStatus({
          connection: "connected",
          device: m.device ?? null,
          error: m.ok ? null : (m.error ?? (code === "waiting" ? null : "Wheel not ready")),
          code,
          host: typeof m.host === "string" ? m.host : null,
        });
      }
    };
    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.setStatus({ ...OFF, connection: "unreachable" });
    };
  }

  dispose(): void {
    this.hidGen++;
    this.releaseHidDriver();
    const ws = this.socket;
    this.socket = null;
    ws?.close();
  }
}
