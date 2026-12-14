/**
 * The simulation worker as a transport for `sim-host.ts`: starts `sim-worker.ts` and passes messages to and from it,
 * and shares memory with it where the page is cross-origin isolated (`sim-shared.ts`: the desktop app).
 */
import { commandTransfer, type SimCommand, type SimEvent } from "./sim-protocol";
import type { SimTransport } from "./sim-host";
import { createSharedSimMemory, wakeWorker } from "./sim-shared";

export interface WorkerTransport extends SimTransport {
  /** Time for a message to reach the worker and its answer to come back (ms); rejects when the worker fails to start */
  ping(): Promise<number>;
}

/**
 * How long a worker has to say anything at all. One whose code throws as it loads (#357: a module that read `window`)
 * never answers, and the site's bundled worker does not raise an `error` event on the page for it either: without
 * this the game would wait on it for good, the grid of every AI race with it
 */
export const SIM_WORKER_START_TIMEOUT_MS = 20_000;

/** How long a closed worker is kept for its wheel stop to run when it does not answer (ms) */
const DISPOSE_STOP_WAIT_MS = 250;

/** `startTimeoutMs`: `SIM_WORKER_START_TIMEOUT_MS` but for the checks */
export function startSimWorker(opts: { startTimeoutMs?: number } = {}): WorkerTransport {
  // The bundler finds the worker's code by this exact `new Worker(new URL(...))` form and emits it as its own chunk
  const worker = new Worker(new URL("./sim-worker.ts", import.meta.url), { type: "module", name: "librecorsa-sim" });
  const listeners = new Set<(event: SimEvent) => void>();
  let failed: string | null = null;
  /** dispose() was called: nothing more is sent but the wheel stop */
  let closed = false;
  const waiting = new Map<number, { sentMs: number; done: (ms: number) => void; fail: (reason: unknown) => void }>();
  let nextId = 1;
  const deliver = (event: SimEvent) => {
    for (const listener of listeners) listener(event);
  };
  /** Runs until the worker's first message: then it has started */
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  worker.onmessage = (e: MessageEvent<SimEvent>) => {
    // (one given up on that answers after all is not listened to: the page drives from here on)
    if (failed !== null) return;
    if (startTimer !== null) {
      clearTimeout(startTimer);
      startTimer = null;
    }
    const event = e.data;
    if (event.type === "pong") {
      const w = waiting.get(event.id);
      waiting.delete(event.id);
      w?.done(performance.now() - w.sentMs);
    }
    if (event.type === "error") console.warn("[sim] worker:", event.message);
    deliver(event);
  };
  /** The worker is given up on: the game carries on with the page's own car */
  const fail = (message: string) => {
    if (failed !== null) return;
    failed = message;
    if (startTimer !== null) clearTimeout(startTimer);
    startTimer = null;
    worker.terminate();
    console.warn("[sim] worker:", message);
    for (const w of waiting.values()) w.fail(message);
    waiting.clear();
    deliver({ type: "error", message });
  };
  worker.onerror = (e) => fail(e.message || "The simulation worker failed");
  const timeoutMs = opts.startTimeoutMs ?? SIM_WORKER_START_TIMEOUT_MS;
  startTimer = setTimeout(() => fail(`The simulation worker did not start within ${timeoutMs / 1000} s`), timeoutMs);
  // Before any other message, so the worker has it from its first frame
  let sharedMemory = createSharedSimMemory();
  if (sharedMemory) {
    try {
      worker.postMessage({ type: "shared", words: sharedMemory.words, zeroCopy: true } satisfies SimCommand);
    } catch (error) {
      // Isolated, and still the memory could not be shared: messages alone, as on the website
      console.warn("[sim] no shared memory with the worker:", error);
      sharedMemory = null;
    }
  }
  const shared = sharedMemory?.words ?? null;
  if (shared) console.info("[sim] the worker shares memory with the page (zero-copy SAB)");
  // Answered as soon as the worker has loaded, whatever the game sends it first (id 0: no one waits on it)
  worker.postMessage({ type: "ping", id: 0 } satisfies SimCommand);
  if (shared) wakeWorker(shared);
  return {
    shared,
    sharedMemory,
    zeroCopy: sharedMemory !== null,
    get failed() {
      return failed;
    },
    post: (command: SimCommand) => {
      if (failed !== null || closed) return;
      try {
        // Handed-back pose arrays move to the worker instead of being copied
        const transfer = commandTransfer(command);
        if (transfer) worker.postMessage(command, transfer);
        else worker.postMessage(command);
        // (a worker waiting for its timer wakes for it: worker-pacer.ts)
        if (shared) wakeWorker(shared);
      } catch (error) {
        // Something in the command cannot cross to a worker
        fail(error instanceof Error ? error.message : String(error));
      }
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ping: () =>
      new Promise<number>((done, fail) => {
        if (failed !== null) return fail(failed);
        if (closed) return fail("The simulation worker was closed");
        const id = nextId++;
        waiting.set(id, { sentMs: performance.now(), done, fail });
        worker.postMessage({ type: "ping", id } satisfies SimCommand);
        if (shared) wakeWorker(shared);
      }),
    dispose: () => {
      if (startTimer !== null) clearTimeout(startTimer);
      startTimer = null;
      listeners.clear();
      for (const w of waiting.values()) w.fail("The simulation worker was closed");
      waiting.clear();
      // A second call while the first waits for the wheel stop leaves the ending to it
      if (closed) return;
      closed = true;
      if (failed !== null) {
        worker.terminate();
        return;
      }
      // A wheel driven from the worker keeps its last force unless the worker stops it: terminating at once would
      // drop the stop unrun (a terminated worker runs none of its queued messages). The worker answers the ping
      // after both commands, so it ends on that answer, or after DISPOSE_STOP_WAIT_MS if none comes
      let ended = false;
      const end = () => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        worker.terminate();
      };
      const timer = setTimeout(end, DISPOSE_STOP_WAIT_MS);
      try {
        worker.postMessage({ type: "ffb", op: "emergencyStop" } satisfies SimCommand);
        worker.postMessage({ type: "ffb", op: "hidDisconnect" } satisfies SimCommand);
        const id = nextId++;
        worker.onmessage = (e: MessageEvent<SimEvent>) => {
          if (e.data.type === "pong" && e.data.id === id) end();
        };
        worker.onerror = end;
        worker.postMessage({ type: "ping", id } satisfies SimCommand);
        if (shared) wakeWorker(shared);
      } catch {
        end();
      }
    },
  };
}
