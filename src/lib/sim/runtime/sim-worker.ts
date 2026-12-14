/**
 * The simulation worker's entry: started by `worker-sim-host.ts`, it feeds the page's commands to a `SimRuntime` and
 * runs its clock. While the page is driving, the car advances on this thread's own timer (a wake every 4 ms, one
 * tick each, caught up by the clock when a wake is late), so a frame that takes long to draw does not stall it. A
 * steering wheel's car, and every car online, is stepped by each frame's controls as they arrive instead (lockstep,
 * `sim-runtime.ts`); the same timer runs it on only while the next frame is late.
 *
 * Where the page shares memory with the worker (`sim-shared.ts`), the lockstep wakes that run the car on through a
 * stalled frame wait with `Atomics.wait` (`worker-pacer.ts`): every 4 ms as asked, where `setTimeout` gives one about
 * every 4.8, so the car and its force feedback keep their pace. The wakes that only look whether the next frame is late
 * stay on `setTimeout`: a worker woken from a wait now and then gets the page's frame a millisecond late, where an idle
 * one gets it at once, and with the frames coming that would hold some back (`remote-car.ts`). So do the wakes of a car
 * on the worker's own clock (a pad's or the keyboard's, in practice and AI races): when they come decides which
 * controls each tick sees. The frames still step the car as they come, and a frame on time never waits on a wake.
 */
import type { HidApiLike } from "@/lib/input/webhid-ffb";
import { SIM_TICK_S, eventTransfer, type SimCommand, type SimEvent } from "./sim-protocol";
import { FIELD_TICKS, SimRuntime } from "./sim-runtime";
import type { FfbSocketLike } from "./worker-ffb";
import { createPacer, type PacedTimer, type Pacer } from "./worker-pacer";

/** The worker's global scope, as far as this file uses it (the DOM typings describe a window, not a worker) */
interface WorkerScope {
  onmessage: ((event: MessageEvent<SimCommand>) => void) | null;
  postMessage(message: SimEvent, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

/** With no controls from the page for this long the clock stops (ms): a hidden tab, a stalled frame loop */
const QUIET_PAGE_MS = 250;

const wallNowMs = () => performance.timeOrigin + performance.now();
/** Wall timestamp of the wake currently advancing (0 outside wake: immediate placement replies use wallNowMs()) */
let stepWallMs = 0;
const workerHid: HidApiLike | null =
  typeof navigator !== "undefined" && "hid" in navigator
    ? ((navigator as unknown as { hid?: HidApiLike }).hid ?? null)
    : null;
const runtime = new SimRuntime(
  (event) => {
    // (a lockstep state is stamped with the frame's own time)
    if ((event.type === "state" || event.type === "sabState") && event.wallMs === 0) {
      event.wallMs = stepWallMs > 0 ? stepWallMs : wallNowMs();
    }
    // An AI race's poses move to the page instead of being copied (the runtime does not keep them)
    const transfer = eventTransfer(event);
    if (transfer) scope.postMessage(event, transfer);
    else scope.postMessage(event);
  },
  // A steering wheel's force goes from here to the bridge (worker-ffb.ts)
  typeof WebSocket === "undefined" ? null : (url) => new WebSocket(url) as unknown as FfbSocketLike,
  {
    wallNowMs: () => (stepWallMs > 0 ? stepWallMs : wallNowMs()),
    ffb: { hid: workerHid },
  }
);

/** The clock's wakes, and in lockstep the ones through a stalled frame (one timer until the page shares memory) */
const tickTimer: PacedTimer = createPacer(null).timer();
let lockstepTimer: PacedTimer = tickTimer;
/** The pacer on the memory the page shares, once it has: counts the page's messages as they are handled */
let sharedPacer: Pacer | null = null;
const waking = () => tickTimer.pending || lockstepTimer.pending;
/** The lockstep wake's time on the shared-memory timer: wakes a tick apart, a late one not putting off the next */
let lockstepDueMs = 0;
let lastWakeMs = 0;
let lastInputsMs = 0;

/** `?perf=1` (the page's `perf` command): the work timed since the last report, sent about once a second */
const PERF_REPORT_MS = 1000;
let perf: { sinceMs: number; ticks: number; busyMs: number; maxWakeMs: number } | null = null;

function recordPerf(now: number, ticks: number, busy: number): void {
  if (!perf) return;
  perf.ticks += ticks;
  perf.busyMs += busy;
  perf.maxWakeMs = Math.max(perf.maxWakeMs, busy);
  if (now - perf.sinceMs >= PERF_REPORT_MS) {
    scope.postMessage({ type: "perf", spanMs: now - perf.sinceMs, ticks: perf.ticks, busyMs: perf.busyMs, maxWakeMs: perf.maxWakeMs });
    perf = { sinceMs: now, ticks: 0, busyMs: 0, maxWakeMs: 0 };
  }
}

function wake(): void {
  const now = performance.now();
  if (now - lastInputsMs > QUIET_PAGE_MS) runtime.hold(true);
  if (!runtime.running) return;
  let ticks: number;
  if (runtime.inLockstep) {
    // A steering wheel's car: the frames step it; the clock only while the next one is late
    ticks = runtime.coast(performance.timeOrigin + now);
  } else {
    // Stamp `wallMs` at the simulated instant `now` (before `advance()` runs) so heavy AI frames never skew timestamps forward
    stepWallMs = performance.timeOrigin + now;
    ticks = runtime.advance((now - lastWakeMs) / 1000);
    stepWallMs = 0;
  }
  lastWakeMs = now;
  const end = performance.now();
  const busy = end - now;
  recordPerf(end, ticks, busy);
  // In an AI race, align wakes to FIELD_TICKS (8 ms = 125 Hz) and compensate for busy work so player & AI stay phase-locked
  // with half the postMessage structured-clone load. In lockstep while frames arrive on time, sleep until coasting would
  // actually start instead of waking 250 times/s doing nothing (#381).
  const nextMs =
    runtime.inLockstep && !runtime.coastingNow
      ? Math.min(QUIET_PAGE_MS, runtime.nextCoastMs(performance.timeOrigin + end))
      : runtime.inRace && !runtime.inLockstep
        ? Math.max(1, FIELD_TICKS * SIM_TICK_S * 1000 - busy)
        : SIM_TICK_S * 1000;
  if (runtime.coastingNow && lockstepTimer !== tickTimer) {
    // The car running on through a stalled frame: wakes a tick apart on the shared memory (one that fell further
    // behind, or the first, from `setTimeout`, starts the ticks over from now)
    lockstepDueMs += nextMs;
    if (lockstepDueMs < end) lockstepDueMs = end + nextMs;
    lockstepTimer.at(lockstepDueMs, wake);
  } else tickTimer.after(nextMs, wake);
}

scope.onmessage = (event) => {
  const command = event.data;
  // Every message after the shared memory's own, as the page counts them (worker-pacer.ts)
  sharedPacer?.received();
  if (command.type === "perf") {
    perf = command.on ? { sinceMs: performance.now(), ticks: 0, busyMs: 0, maxWakeMs: 0 } : null;
    return;
  }
  // The memory the page shares (its first message, if any): the wakes through a stalled frame wait on it from here on
  if (command.type === "shared" && lockstepTimer === tickTimer) {
    const pacer = createPacer(command.words, {
      onGiveUp: () => console.info("[sim] the worker's waits overshoot: its wakes go back to setTimeout"),
    });
    if (pacer.precise) {
      sharedPacer = pacer;
      lockstepTimer = pacer.timer();
      // Drive worker-side WebHID 500 Hz (2 ms) playback on the SAB Atomics.wait pacer
      runtime.wheelFfb.setTimer(pacer.timer());
      console.info("[sim] the worker's wakes through a stalled frame wait on shared memory");
    }
  }
  // A lockstep frame steps the simulation here: timed with the clock's own steps for `?perf=1`
  const framed = perf !== null && command.type === "inputs" && command.frame !== undefined;
  const startMs = framed ? performance.now() : 0;
  try {
    runtime.handle(command);
  } catch (error) {
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
    return;
  }
  if (command.type === "inputs") {
    lastInputsMs = performance.now();
    const lockstepIdleDelay =
      runtime.inLockstep && !runtime.coastingNow ? Math.min(QUIET_PAGE_MS, runtime.nextCoastMs(performance.timeOrigin + lastInputsMs)) : SIM_TICK_S * 1000;
    // The clock starts with the first controls after a stop
    if (!waking() && runtime.running) {
      // `?perf=1`: the stop (a pause, a menu, a hidden tab) is no simulation time, so it is left out of the report's span
      const refMs = framed ? startMs : lastInputsMs;
      if (perf) perf.sinceMs = Math.min(refMs, perf.sinceMs + (refMs - lastWakeMs));
      lastWakeMs = lastInputsMs;
      tickTimer.after(lockstepIdleDelay, wake);
    } else if (lockstepTimer !== tickTimer && lockstepTimer.pending && !runtime.coastingNow) {
      // A frame that ends a stall: the wakes go back to `setTimeout` at once, the frames coming again
      lockstepTimer.cancel();
      tickTimer.after(lockstepIdleDelay, wake);
    } else if (runtime.inLockstep && !runtime.coastingNow && runtime.running) {
      // Push the coast watchdog out to this frame's deadline so steady lockstep frames wake zero timers
      tickTimer.after(lockstepIdleDelay, wake);
    }
    // Flush lockstep perf after excluding any preceding stop time from `perf.sinceMs`
    if (framed && perf) {
      recordPerf(lastInputsMs, 0, lastInputsMs - startMs);
    }
  }
};
