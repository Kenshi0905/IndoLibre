/**
 * The Zero-React hot-value HUD writer: the driving numbers (speed, gear, rpm and its lights, the pedals, tyres,
 * brakes, fuel, energy, the lap clock and the delta) written straight into the HUD's leaf nodes at the telemetry's
 * 20-30 Hz, with no React render behind them.
 *
 * Why: the HUD used to re-render its whole tree on every commit — a few hundred nodes reconciled so that a dozen leaves
 * could change their text. The writer keeps the last value it wrote for every field and touches the DOM only where one
 * moved, so a tick that changes nothing costs nothing.
 *
 * Two rules the layouts must keep (both measured, see docs/PERFORMANCE.md):
 *  - a hot field writes a **leaf** node only. Never a custom property (`--x`) and never a shared ancestor: a custom
 *    property set above the HUD makes the browser re-resolve every rule under it, which cost far more than the writes
 *    themselves. `assertHotTarget` throws on a custom property so a wrong field never reaches a build.
 *  - a field's `read` is pure and returns a primitive: the dirty check is `Object.is` on what it returns.
 *
 * No React and no DOM at import: scripts/verify/verify-hud-hot-writer.ts drives it headlessly over fake nodes.
 */
import type { CarTelemetry } from "@/types/f1";
import type { LapDeltaTracker } from "@/lib/sim/lap-delta";
import { ersStateOf, type ErsState } from "./styles/game-style-parts";

/** What a hot field reads: the live telemetry and the few live readings the layouts derive from it */
export interface HotCtx {
  /** The newest telemetry commit (never the HUD's held, structural copy) */
  t: CarTelemetry;
  /** Delta to the session's best lap (s, + = slower); null until there is one, and on an out-lap */
  deltaS: number | null;
  /** The running lap's track-limits verdict */
  lapInvalid: boolean;
  /** What the energy store is doing, held for a moment so one frame between two states never flickers the word */
  ersState: ErsState;
}

/** Where a field writes on its node: its text, its class, one style property (kebab-case) or one attribute */
export type HotTarget = "text" | "class" | `style:${string}` | `attr:${string}`;

/** What a field reads; `null` and `undefined` clear the target (empty text, no attribute, no style property) */
export type HotValue = string | number | null | undefined;

/** One value of one leaf node: what it writes, and how to read it from the tick */
export interface HotField {
  readonly to: HotTarget;
  readonly read: (c: HotCtx) => HotValue;
}

/** What the writer needs of a node: `HTMLElement` and `SVGElement` both are one, and so is a test's stand-in */
export interface HotNode {
  textContent: string | null;
  readonly style: { setProperty(property: string, value: string): void; removeProperty(property: string): void };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** A field's target, split once (the writer never parses a target on a tick) */
interface HotPlan {
  kind: 0 | 1 | 2 | 3;
  name: string;
}
const TEXT = 0 as const;
const CLASS = 1 as const;
const STYLE = 2 as const;
const ATTR = 3 as const;

/**
 * Checks a field's target and splits it. Throws on a CSS custom property: a hot write must land on a leaf's own
 * property, never on a variable other rules read.
 */
export function assertHotTarget(to: HotTarget): HotPlan {
  if (to === "text") return { kind: TEXT, name: "" };
  if (to === "class") return { kind: CLASS, name: "" };
  if (to.startsWith("style:")) {
    const name = to.slice(6);
    if (name.startsWith("--")) throw new Error(`hot HUD field writes the custom property ${name}: write the leaf's own property instead`);
    if (name.length === 0) throw new Error("hot HUD field has no style property");
    return { kind: STYLE, name };
  }
  if (to.startsWith("attr:")) {
    const name = to.slice(5);
    if (name.length === 0) throw new Error("hot HUD field has no attribute name");
    if (name === "style" || name === "class") throw new Error(`hot HUD field writes ${name} through attr:: use "${name === "class" ? "class" : "style:…"}"`);
    return { kind: ATTR, name };
  }
  throw new Error(`hot HUD field has an unknown target: ${String(to)}`);
}

/** The text a value writes (a cleared value writes nothing, as React renders `null`) */
export function hotText(value: HotValue): string {
  return value === null || value === undefined ? "" : String(value);
}

/** Writes one value onto one leaf node */
export function applyHotField(node: HotNode, plan: HotPlan, value: HotValue): void {
  switch (plan.kind) {
    case TEXT:
      node.textContent = hotText(value);
      return;
    case CLASS:
      node.setAttribute("class", hotText(value));
      return;
    case STYLE:
      if (value === null || value === undefined || value === "") node.style.removeProperty(plan.name);
      else node.style.setProperty(plan.name, String(value));
      return;
    default:
      if (value === null || value === undefined) node.removeAttribute(plan.name);
      else node.setAttribute(plan.name, String(value));
  }
}

/** Each target string is split once for the whole page: the set of them is small and fixed by the layouts' code */
const planCache = new Map<string, HotPlan>();

/** The split target, cached */
export function hotPlanOf(to: HotTarget): HotPlan {
  let plan = planCache.get(to);
  if (plan === undefined) {
    plan = assertHotTarget(to);
    planCache.set(to, plan);
  }
  return plan;
}

/** Nothing has been written yet (a value of its own, so `undefined` is a value like any other) */
const UNSET = Symbol("unset");

interface HotBinding {
  node: HotNode;
  /** The element's fields, read through a ref so a re-render never re-binds */
  fields: { current: readonly HotField[] };
  last: (HotValue | typeof UNSET)[];
  index: number;
}

/** A part of a layout that still renders, because what changes there is its shape, not a value: an icon's direction,
 *  a badge's tone, a row appearing. It renders when its own readings move, never on a tick that left them alone. */
interface HotWatcher {
  keys: { current: (c: HotCtx) => readonly unknown[] };
  notify: () => void;
  prev: unknown[] | null;
  index: number;
}

/** What a writer did, for the verification suite and the perf bench */
export interface HotHudStats {
  /** Telemetry commits the writer ran over */
  ticks: number;
  /** Fields read */
  reads: number;
  /** DOM properties actually written */
  writes: number;
  /** Renders the writer asked React for (a watched part's readings moved) */
  renders: number;
}

/** The telemetry store the HUD subscribes to (the same shape `F1TelemetryHud` takes) */
export interface HotTelemetrySource {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => CarTelemetry;
}

/**
 * The live readings a layout needs that are not plain telemetry fields: the delta to the best lap, the running lap's
 * track-limits verdict and the held energy state. Kept here, not in React state, so they move on every commit whether
 * or not anything renders. The same object drives the layouts with the writer off (the HUD test page), so both paths
 * read one implementation.
 */
export class HudLiveDerived {
  deltaS: number | null = null;
  lapInvalid = false;
  ersState: ErsState = "neutral";
  private tracker: LapDeltaTracker | null = null;
  /** The lap the player cut, as `useLapInvalid` keeps it */
  private cut: { runId: number; lap: number; atMs: number } | null = null;
  private ersRaw: ErsState = "neutral";
  private ersSinceMs = 0;
  private primed = false;

  /** The HUD's one lap-delta tracker (shared with the MFD), set by whoever owns it */
  useTracker(tracker: LapDeltaTracker | null): void {
    this.tracker = tracker;
  }

  /** Takes a commit: updates the trace, the verdict and the energy word, and the readings above */
  update(t: CarTelemetry, nowMs: number, holdMs = 220): void {
    const outLap = Boolean(t.outLap);
    const tracker = this.tracker;
    if (tracker && !outLap) tracker.update(t);
    this.deltaS = tracker && !outLap ? tracker.delta(t) : null;
    this.lapInvalid = this.readLapInvalid(t);
    const raw = ersStateOf(t);
    if (!this.primed) {
      // As `useErsState` starts: the first reading shows at once, the hold is for the changes after it
      this.primed = true;
      this.ersState = raw;
      this.ersRaw = raw;
    } else if (raw === this.ersState) {
      this.ersRaw = raw;
    } else if (raw !== this.ersRaw) {
      this.ersRaw = raw;
      this.ersSinceMs = nowMs;
    } else if (nowMs - this.ersSinceMs >= holdMs) {
      this.ersState = raw;
    }
  }

  /**
   * The running lap's verdict, as `useLapInvalid` gives it: the physics' own where it judges track limits, else the
   * cut that is still standing. The verdict is read from the cut as it stood, then the cut is moved on, so this
   * matches the hook (whose state lands an effect later) tick for tick.
   */
  private readLapInvalid(t: CarTelemetry): boolean {
    const runId = t.runId ?? 0;
    const cut = this.cut;
    const stale = cut !== null && (runId !== cut.runId || t.lapCount !== cut.lap || t.currentLapTimeMs < cut.atMs);
    const judged = t.lapInvalid !== undefined && t.trackLimits !== undefined;
    const value = judged ? Boolean(t.lapInvalid) : t.offTrack || (cut !== null && !stale);
    if (judged) this.cut = null;
    else if (t.offTrack && (cut === null || stale)) this.cut = { runId, lap: t.lapCount, atMs: t.currentLapTimeMs };
    else if (stale) this.cut = null;
    return value;
  }

  /** The run started again (a restart, a new car): the cut and the energy word start clean */
  reset(): void {
    this.cut = null;
    this.primed = false;
    this.ersState = "neutral";
    this.ersRaw = "neutral";
  }
}

const now = (): number => (typeof performance === "undefined" ? Date.now() : performance.now());

/**
 * The writer itself: leaf nodes register their fields, it subscribes to the telemetry store, and every commit it reads
 * each field and writes only the ones that moved.
 */
export class HotHudWriter {
  readonly ctx: HotCtx;
  readonly derived: HudLiveDerived;
  readonly stats: HotHudStats = { ticks: 0, reads: 0, writes: 0, renders: 0 };
  private bindings: HotBinding[] = [];
  private watchers: HotWatcher[] = [];
  private onTicks: ((c: HotCtx) => void)[] = [];
  private source: HotTelemetrySource | null = null;
  private off: (() => void) | null = null;

  constructor(firstTelemetry: CarTelemetry, derived = new HudLiveDerived()) {
    this.derived = derived;
    this.ctx = { t: firstTelemetry, deltaS: derived.deltaS, lapInvalid: derived.lapInvalid, ersState: derived.ersState };
  }

  /** Subscribes to a telemetry store (and leaves the one before it); `null` turns the writer off */
  attach(source: HotTelemetrySource | null): void {
    if (this.source === source) return;
    this.off?.();
    this.off = null;
    this.source = source;
    if (!source) return;
    this.off = source.subscribe(() => this.tick());
    this.tick();
  }

  /** Lets go of the store and every node */
  dispose(): void {
    this.off?.();
    this.off = null;
    this.source = null;
    this.bindings.length = 0;
    this.watchers.length = 0;
    this.onTicks.length = 0;
  }

  /** A leaf node's fields. The fields come through a ref, so a re-render of the element never re-binds it */
  bind(node: HotNode, fields: { current: readonly HotField[] }): () => void {
    const binding: HotBinding = { node, fields, last: [], index: this.bindings.length };
    this.bindings.push(binding);
    this.writeNode(binding);
    return () => {
      const at = binding.index;
      const last = this.bindings.pop();
      if (last && last !== binding) {
        this.bindings[at] = last;
        last.index = at;
      }
    };
  }

  /**
   * A part of the layout that renders when its own readings move. For what a hot field cannot carry: an icon that
   * turns round, a badge that changes tone, a row that comes and goes.
   */
  watch(keys: { current: (c: HotCtx) => readonly unknown[] }, notify: () => void): () => void {
    const watcher: HotWatcher = { keys, notify, prev: null, index: this.watchers.length };
    this.watchers.push(watcher);
    watcher.prev = keys.current(this.ctx).slice();
    return () => {
      const at = watcher.index;
      const last = this.watchers.pop();
      if (last && last !== watcher) {
        this.watchers[at] = last;
        last.index = at;
      }
    };
  }

  /**
   * Something that must see every commit but is not a render: the input trace's canvas, which keeps a buffer of its
   * own and draws from it each frame. It is called after the leaves are written.
   */
  onTick(listener: (c: HotCtx) => void): () => void {
    this.onTicks.push(listener);
    return () => {
      const at = this.onTicks.indexOf(listener);
      if (at >= 0) this.onTicks.splice(at, 1);
    };
  }

  /** Takes a commit from the store and writes what moved */
  tick(): void {
    const source = this.source;
    if (!source) return;
    const t = source.getSnapshot();
    this.derived.update(t, now());
    this.ctx.t = t;
    this.ctx.deltaS = this.derived.deltaS;
    this.ctx.lapInvalid = this.derived.lapInvalid;
    this.ctx.ersState = this.derived.ersState;
    this.stats.ticks++;
    this.flush();
    for (let i = 0; i < this.onTicks.length; i++) this.onTicks[i](this.ctx);
    this.notifyWatchers();
  }

  private notifyWatchers(): void {
    const watchers = this.watchers;
    for (let i = 0; i < watchers.length; i++) {
      const watcher = watchers[i];
      const next = watcher.keys.current(this.ctx);
      const prev = watcher.prev;
      let moved = prev === null || prev.length !== next.length;
      if (!moved && prev) {
        for (let j = 0; j < next.length; j++) {
          if (!Object.is(prev[j], next[j])) {
            moved = true;
            break;
          }
        }
      }
      if (!moved) continue;
      watcher.prev = next.slice();
      this.stats.renders++;
      watcher.notify();
    }
  }

  /**
   * Reads every bound field against the context as it stands and writes the ones that moved. Called on each commit,
   * and once after a React render, so a render that rebuilt a leaf's text from the held telemetry is put right.
   */
  flush(): void {
    const bindings = this.bindings;
    for (let i = 0; i < bindings.length; i++) this.writeNode(bindings[i]);
  }

  private writeNode(binding: HotBinding): void {
    const fields = binding.fields.current;
    const { last, node } = binding;
    if (last.length !== fields.length) {
      for (let i = last.length; i < fields.length; i++) last.push(UNSET);
      last.length = fields.length;
    }
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      const plan = hotPlanOf(field.to);
      const value = field.read(this.ctx);
      this.stats.reads++;
      if (last[i] !== UNSET && Object.is(last[i], value)) continue;
      applyHotField(node, plan, value);
      last[i] = value;
      this.stats.writes++;
    }
  }
}
