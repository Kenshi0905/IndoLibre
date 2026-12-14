/**
 * Progress of the startup assets (track GLB, car GLB, shader warm-up) for the loading screen.
 * A tiny external store: the loaders report into it and React reads it with `useAssetProgress()`.
 */
import { useSyncExternalStore } from "react";
import { text as tx } from "@/lib/text";

export type AssetTaskId = "track" | "car" | "opponents" | "shaders";
export type AssetTaskStatus = "pending" | "loading" | "done" | "failed";

export interface AssetTask {
  id: AssetTaskId;
  label: string;
  /** Share of the overall bar */
  weight: number;
  loadedBytes: number;
  totalBytes: number;
  status: AssetTaskStatus;
  /** performance.now() of the last progress event (stall detection) */
  lastProgressMs: number;
}

export interface AssetProgressSnapshot {
  tasks: readonly AssetTask[];
  /**
   * How far this load is on its way to driving, 0..1: weighted over its own tasks (failed ones count as complete; a task
   * finished before it began, the car kept on a circuit switch, is not part of it). It never runs back while the load
   * lasts (a fallback model starts its bytes again) and is 1 only once every task has settled
   */
  progress: number;
  /** Every task is done or failed */
  settled: boolean;
  /** Which load this is: a new one (reset, a new session) counts up, so a screen can tell its load from the last one's */
  loadId: number;
  anyFailed: boolean;
  /** A quiet line for the loading screen (browser-advice.ts): "slowShaders" when the shaders step runs long here */
  hint: AssetHint | null;
  /** The shaders step's countable work while it runs: graphics programs ready of those made (null: nothing counted now) */
  shaderWork: ShaderWork | null;
}

export interface ShaderWork {
  done: number;
  total: number;
}
let shaderWork: ShaderWork | null = null;

export type AssetHint = "slowShaders";
let hint: AssetHint | null = null;

/** Fallback sizes when the response carries no Content-Length (e.g. gzip on GitHub Pages) */
/** Tasks that never call progress(): only begin() and done() */
const NO_BYTE_PROGRESS: ReadonlySet<AssetTaskId> = new Set(["shaders"]);

const KNOWN_BYTES: Record<AssetTaskId, number> = {
  track: 20_225_944,
  car: 15_297_076,
  opponents: 15_297_076,
  shaders: 0,
};

// The graphics' preparation (shaders) is most of a first visit's wait on a fast connection (the downloads are most of
// it on a slow one): a quarter of the bar, moved by what is done (programs linked, materials drawn ahead, the warm-up's
// steps), so the number keeps moving through it
const INITIAL: Record<AssetTaskId, Omit<AssetTask, "lastProgressMs" | "label">> = {
  track: { id: "track", weight: 0.4, loadedBytes: 0, totalBytes: KNOWN_BYTES.track, status: "pending" },
  car: { id: "car", weight: 0.25, loadedBytes: 0, totalBytes: KNOWN_BYTES.car, status: "pending" },
  // The opponents' and ghost's car (its own download only when the player drives a different model)
  opponents: { id: "opponents", weight: 0.1, loadedBytes: 0, totalBytes: KNOWN_BYTES.opponents, status: "pending" },
  shaders: { id: "shaders", weight: 0.25, loadedBytes: 0, totalBytes: 0, status: "pending" },
};

const LABEL = {
  track: "game.loading.circuit",
  car: "game.loading.car",
  opponents: "game.loading.opponents",
  shaders: "game.loading.shaders",
} as const satisfies Record<AssetTaskId, string>;

/** The task with its label read in the current language, however often the task is copied */
const withLabel = (task: Omit<AssetTask, "label"> & { label?: string }): AssetTask =>
  Object.defineProperty(task, "label", { get: () => tx(LABEL[task.id]), enumerable: true, configurable: true }) as AssetTask;

const ORDER: readonly AssetTaskId[] = ["track", "car", "opponents", "shaders"];

const now = () => (typeof performance !== "undefined" ? performance.now() : 0);

let tasks: Record<AssetTaskId, AssetTask> = Object.fromEntries(
  ORDER.map((id) => [id, withLabel({ ...INITIAL[id], lastProgressMs: 0 })])
) as Record<AssetTaskId, AssetTask>;

const settledTask = (t: AssetTask) => t.status === "done" || t.status === "failed";

/** Tasks already finished when this load began (reset): the car kept across a circuit switch. Not part of its way */
let carried: ReadonlySet<AssetTaskId> = new Set();
/** The furthest this load has shown: a source going back (a model's fallback restarting its bytes) leaves it there */
let peak = 0;
let loadId = 0;
/** Short of the end until every task has settled: bytes all in, or the shaders' row full, are not yet the end */
const UNSETTLED_MAX = 0.99;

function buildSnapshot(): AssetProgressSnapshot {
  const list = ORDER.map((id) => tasks[id]);
  let progress = 0;
  let weight = 0;
  for (const t of list) {
    if (carried.has(t.id)) continue;
    const frac = settledTask(t) ? 1 : t.totalBytes > 0 ? Math.min(1, t.loadedBytes / t.totalBytes) : 0;
    progress += t.weight * frac;
    weight += t.weight;
  }
  const settled = list.every(settledTask);
  const now = settled ? 1 : Math.min(UNSETTLED_MAX, weight > 0 ? progress / weight : 0);
  peak = Math.max(peak, now);
  return {
    tasks: list,
    progress: peak,
    settled,
    loadId,
    anyFailed: list.some((t) => t.status === "failed"),
    hint,
    shaderWork,
  };
}

let snapshot = buildSnapshot();
const listeners = new Set<() => void>();

function update(id: AssetTaskId, patch: Partial<AssetTask>) {
  const prev = tasks[id];
  // A finished task stays finished (a second loader call, e.g. React StrictMode, reuses the cache)
  if ((prev.status === "done" || prev.status === "failed") && patch.status === "loading") return;
  tasks = { ...tasks, [id]: withLabel({ ...prev, ...patch }) };
  snapshot = buildSnapshot();
  for (const l of listeners) l();
}

export const assetProgress = {
  /**
   * Back to pending, for a simulator that mounts again (a circuit switch): the track and the warm-up run anew. The car
   * models are cached across mounts, so their tasks keep what they reached
   */
  reset(ids: readonly AssetTaskId[]) {
    // A new load: what is kept from the last one is not part of its way, and its progress starts from nothing
    carried = new Set(ORDER.filter((id) => !ids.includes(id) && settledTask(tasks[id])));
    peak = 0;
    loadId += 1;
    for (const id of ids) tasks = { ...tasks, [id]: withLabel({ ...INITIAL[id], lastProgressMs: 0 }) };
    hint = null;
    shaderWork = null;
    snapshot = buildSnapshot();
    for (const l of listeners) l();
  },
  /** The shaders step's count of work done (null: none to show now) */
  shaderWork(next: ShaderWork | null) {
    if (next === shaderWork || (next && shaderWork && next.done === shaderWork.done && next.total === shaderWork.total)) return;
    shaderWork = next;
    snapshot = buildSnapshot();
    for (const l of listeners) l();
  },
  /** The loading screen's quiet line (null: none) */
  setHint(next: AssetHint | null) {
    if (hint === next) return;
    hint = next;
    snapshot = buildSnapshot();
    for (const l of listeners) l();
  },
  begin(id: AssetTaskId) {
    update(id, { status: "loading", lastProgressMs: now() });
  },
  /** Byte progress from a loader's ProgressEvent */
  progress(id: AssetTaskId, event: { loaded: number; total: number; lengthComputable?: boolean }) {
    if (tasks[id].status !== "loading") return;
    const known = event.lengthComputable !== false && event.total > 0;
    // Without a Content-Length the size is a guess: keep the row short of full until done() says it is, rather than
    // pinning it at 100 % the moment the download passes the guess
    const total = known ? Math.max(event.total, event.loaded) : Math.max(KNOWN_BYTES[id], event.loaded / 0.95);
    update(id, { loadedBytes: event.loaded, totalBytes: total, lastProgressMs: now() });
  },
  done(id: AssetTaskId) {
    const t = tasks[id];
    if (id === "shaders") shaderWork = null;
    update(id, { status: "done", loadedBytes: t.totalBytes, lastProgressMs: now() });
  },
  fail(id: AssetTaskId) {
    if (tasks[id].status === "done") return;
    update(id, { status: "failed", lastProgressMs: now() });
  },
  /** Marks tasks that have been loading without progress for `stallMs` as failed; returns true if any */
  failStalled(stallMs: number): boolean {
    const t = now();
    let any = false;
    for (const id of ORDER) {
      const task = tasks[id];
      // The shader warm-up reports no byte progress, so silence there is not a stall: a slow GPU can compile for
      // longer than a download may sit idle. It still gets a (much longer) limit, so a hung compile cannot hold the
      // loading screen forever
      const limitMs = NO_BYTE_PROGRESS.has(id) ? stallMs * 4 : stallMs;
      if (task.status === "loading" && t - task.lastProgressMs > limitMs) {
        this.fail(id);
        any = true;
      }
    }
    return any;
  },
  get(): AssetProgressSnapshot {
    return snapshot;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useAssetProgress(): AssetProgressSnapshot {
  return useSyncExternalStore(assetProgress.subscribe, assetProgress.get, assetProgress.get);
}

export const formatMegabytes = (bytes: number) => (bytes / 1_048_576).toFixed(1);
