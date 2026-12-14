/**
 * The covered-places probe grid's bake (probe-grid.ts) off the main thread: a second or several of ray tests on a
 * street circuit, which idle slices alone don't get through while the frame loop keeps the main thread busy. With
 * `keep` (the session's clock runs), the worker stays with the circuit's index and the bake's ray hits, and bakes the
 * sun's bounce again whenever the sun has moved (one shadow ray per sunlit hit).
 */
import { bounceSteps, runProbeBake, type BounceBaker, type ProbeWorkerReply, type ProbeWorkerRequest } from "./probe-grid";

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<ProbeWorkerRequest>) => void) | null;
  postMessage(message: ProbeWorkerReply, transfer?: Transferable[]): void;
};

/**
 * Work slice (ms) and breather (ms) between slices on the bake worker: keeps a long bake (tens of seconds on a 4-core
 * laptop, #381) from pinning a core continuously and starving the simulation worker or compositor.
 */
const WORKER_SLICE_MS = 12;
const WORKER_YIELD_MS = 4;

let baker: BounceBaker | null = null;
let jobId = 0;

function runChunked<T>(gen: Generator<void, T, void>, myJob: number, onDone: (value: T) => void): void {
  const step = () => {
    if (myJob !== jobId) return;
    try {
      const until = performance.now() + WORKER_SLICE_MS;
      let r = gen.next();
      while (!r.done && performance.now() < until) r = gen.next();
      if (!r.done) {
        setTimeout(step, WORKER_YIELD_MS);
        return;
      }
      onDone(r.value);
    } catch (e) {
      workerScope.postMessage({ kind: "error", error: String((e as Error)?.stack ?? e) });
    }
  };
  step();
}

workerScope.onmessage = (ev: MessageEvent<ProbeWorkerRequest>) => {
  const msg = ev.data;
  const myJob = ++jobId;
  try {
    if (msg.kind === "bounce") {
      if (!baker) throw new Error("no bake kept for a bounce re-bake");
      const t0 = performance.now();
      runChunked(bounceSteps(baker, msg.sun), myJob, (bounce) => {
        workerScope.postMessage({ kind: "bounce", bounce, sun: msg.sun, ms: performance.now() - t0 }, [bounce.buffer]);
      });
      return;
    }
    const keep: { baker?: BounceBaker } = {};
    const run = runProbeBake(msg.job, msg.keep ? keep : undefined);
    runChunked(run, myJob, (out) => {
      baker = keep.baker ?? null;
      workerScope.postMessage({ kind: "bake", ...out }, [out.a.buffer, out.b.buffer, out.aHalf.buffer, out.bHalf.buffer]);
    });
  } catch (e) {
    workerScope.postMessage({ kind: "error", error: String((e as Error)?.stack ?? e) });
  }
};
