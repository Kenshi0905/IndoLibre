/**
 * The anonymous usage counter: when a stretch of driving ends, one line (circuit, car, mode, minutes, laps completed,
 * and what it was driven with: input, kind of screen, weather, assists, build; and how it ran, in coarse bands:
 * renderer, preset, frame rate (also with the kind of screen), hitches, stutters, what held the frame rate, the GPU's
 * maker, usage-render.ts; and which of the pause menu's actions, tabs
 * and quick settings were used, PAUSE_USES) goes to the online side (POST <api>/usage, cloudflare/api/usage.ts), which
 * only adds it to the day's totals. No player id, no cookie, nothing kept in the browser that ties one stretch to another.
 */
import type { VehicleModelId } from "../../types/f1";
import { onlineUrl } from "./online-config";
import { MAX_USAGE_MINUTES, MIN_USAGE_MINUTES, type PauseUse, type UsageExtras, type UsageMode } from "./usage-modes";

export { isUsageMode, MAX_USAGE_MINUTES, MIN_USAGE_MINUTES, PAUSE_USES, USAGE_EXTRAS, USAGE_MODES, type PauseUse, type UsageExtras, type UsageMode } from "./usage-modes";

/** One stretch of driving: where, in what, how */
export interface UsageStretch {
  trackId: string;
  vehicle: VehicleModelId;
  mode: UsageMode;
}
/**
 * The line sent when a stretch ends: its minutes and the laps it completed; the extras (input, device, weather,
 * assists, build) are as they were at its end; `pause`, what its pause menu was used for (absent when unused)
 */
export type UsageLine = UsageStretch & { minutes: number; laps: number; pause?: PauseUse[] } & UsageExtras;

/**
 * Times stretches of driving. `set` says what is driven now (null: nothing) and whether the clock runs (not while
 * paused); a change of circuit, car, mode or `part` ends the stretch, and one of half a minute or more is reported
 * with the laps `lap` counted during it.
 */
export class UsageClock {
  private current: { key: string; stretch: UsageStretch; ms: number; since: number | null; laps: number; pause: Set<PauseUse> } | null =
    null;

  constructor(
    private readonly report: (line: UsageLine) => void,
    private readonly now: () => number = () => Date.now(),
    /** Every stretch's end, reported or not (after its report) */
    private readonly ended: () => void = () => {},
  ) {}

  set(stretch: UsageStretch | null, running: boolean, part = ""): void {
    const key = stretch ? `${stretch.trackId}|${stretch.vehicle}|${stretch.mode}|${part}` : null;
    if (this.current && this.current.key !== key) this.end();
    if (!stretch || key === null) return;
    const t = this.now();
    this.current ??= { key, stretch, ms: 0, since: null, laps: 0, pause: new Set() };
    if (running && this.current.since === null) this.current.since = t;
    if (!running && this.current.since !== null) {
      this.current.ms += t - this.current.since;
      this.current.since = null;
    }
  }

  /** A lap completed in the stretch under way (none under way: nothing to count it in) */
  lap(): void {
    if (this.current) this.current.laps++;
  }

  /** A use of the pause menu in the stretch under way: sent once, however often it was used */
  pauseUse(use: PauseUse): void {
    this.current?.pause.add(use);
  }

  /** Drops the stretch under way without reporting it */
  discard(): void {
    this.current = null;
  }

  /** Ends the stretch under way, reporting it when long enough */
  end(): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    const minutes = Math.min((c.ms + (c.since !== null ? this.now() - c.since : 0)) / 60_000, MAX_USAGE_MINUTES);
    if (minutes >= MIN_USAGE_MINUTES) {
      this.report({ ...c.stretch, minutes: Math.round(minutes * 10) / 10, laps: c.laps, ...(c.pause.size > 0 ? { pause: [...c.pause] } : {}) });
    }
    this.ended();
  }
}

/**
 * Sends one line in a request that outlives the page (a stretch often ends as it closes): no cookies, a plain-text
 * body so the browser needs no preflight, and nothing kept here.
 */
export function sendUsage(line: UsageLine, url = onlineUrl("/usage")): void {
  sendUsageBody(JSON.stringify(line), url);
}

/** Sends one or more buffered stretches in a single POST /api/usage request to reduce Worker & D1 writes */
export function sendUsageBatch(lines: readonly UsageLine[], url = onlineUrl("/usage")): void {
  if (lines.length === 0) return;
  const body = lines.length === 1 ? JSON.stringify(lines[0]) : JSON.stringify({ batch: lines });
  sendUsageBody(body, url);
}

function sendUsageBody(body: string, url: string | null): void {
  if (!url) return;
  try {
    void fetch(url, { method: "POST", body, keepalive: true, credentials: "omit", cache: "no-store" }).catch(() => {});
  } catch {
    // No fetch with keepalive here: a beacon also survives the page closing
    try {
      navigator.sendBeacon?.(url, body);
    } catch {
      // Not counted, and nothing to tell the player
    }
  }
}

/** Max stretches buffered client-side before flushing to POST /api/usage */
export const USAGE_BATCH_MAX = 12;
/** Max age (ms) a buffered stretch waits before flushing to POST /api/usage */
export const USAGE_FLUSH_MS = 5 * 60_000;

/**
 * Buffers completed usage stretches and flushes them in a single POST /api/usage batch on timer expiry, buffer fill,
 * page hide, or unmount — cutting usage HTTP requests and D1 write amplification 3x–10x per player session.
 */
export class UsageBatcher {
  private queue: UsageLine[] = [];
  private timer: unknown = null;

  constructor(
    private readonly send: (lines: readonly UsageLine[]) => void = (lines) => sendUsageBatch(lines),
    private readonly setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
    private readonly clearTimer: (id: unknown) => void = (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    private readonly flushMs = USAGE_FLUSH_MS,
    private readonly maxBatch = USAGE_BATCH_MAX,
  ) {}

  add(line: UsageLine): void {
    this.queue.push(line);
    if (this.queue.length >= this.maxBatch) {
      this.flush();
      return;
    }
    if (this.timer === null) {
      this.timer = this.setTimer(() => {
        this.timer = null;
        this.flush();
      }, this.flushMs);
    }
  }

  flush(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0);
    this.send(batch);
  }

  get pending(): number {
    return this.queue.length;
  }
}
