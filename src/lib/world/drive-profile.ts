// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DriveTiming } from './drive-protocol';

export const WORKER_INTERVAL_MS = 4;

// Fixed storage independent of drive duration. Report nearest-rank percentiles
// to 10 microseconds through 100 ms, then the maximum for the overflow bin.
class Durations {
  private readonly bins = new Uint32Array(10_001);
  count = 0;
  sum = 0;
  max = 0;

  add(ms: number) {
    this.count++;
    this.sum += ms;
    this.max = Math.max(this.max, ms);
    const bin = Math.round(ms * 100);
    if (bin < this.bins.length) this.bins[bin]++;
  }

  percentile(q: number): number {
    if (!this.count) return 0;
    let rank = Math.ceil(q * this.count);
    for (let i = 0; i < this.bins.length; i++) {
      rank -= this.bins[i];
      if (rank <= 0) return Math.min(i / 100, this.max);
    }
    return this.max;
  }
}

/** Timing is observational. No measured duration feeds the step size or the input path. */
export class DriveProfile {
  private readonly ticks = new Durations();
  private readonly jitter = new Durations();
  private elapsedMs = 0;
  private droppedMs = 0;
  private missedDeadlines = 0;
  private missedWakes = 0;
  private tileInstalls = 0;
  private tileMaxMs = 0;
  waitingMs = 0;
  pauseRemainderMs = 0;
  placementMs = 0;

  wake(elapsedMs: number, droppedMs: number) {
    this.elapsedMs += elapsedMs;
    this.droppedMs += droppedMs;
    this.jitter.add(Math.abs(elapsedMs - WORKER_INTERVAL_MS));
    this.missedWakes += Math.max(0, Math.floor(elapsedMs / WORKER_INTERVAL_MS) - 1);
  }

  tick(durationMs: number, budgetMs: number) {
    this.ticks.add(durationMs);
    if (durationMs > budgetMs + 1e-8) this.missedDeadlines++;
  }

  tile(durationMs: number) {
    this.tileInstalls++;
    this.tileMaxMs = Math.max(this.tileMaxMs, durationMs);
  }

  snapshot(): DriveTiming {
    const { ticks, jitter } = this;
    return {
      ticks: ticks.count,
      elapsedMs: this.elapsedMs,
      waitingMs: this.waitingMs,
      droppedMs: this.droppedMs,
      pauseRemainderMs: this.pauseRemainderMs,
      tickMeanMs: ticks.sum / (ticks.count || 1),
      tickP95Ms: ticks.percentile(0.95),
      tickP99Ms: ticks.percentile(0.99),
      tickMaxMs: ticks.max,
      missedDeadlines: this.missedDeadlines,
      wakes: jitter.count,
      jitterMeanMs: jitter.sum / (jitter.count || 1),
      jitterP95Ms: jitter.percentile(0.95),
      jitterMaxMs: jitter.max,
      missedWakes: this.missedWakes,
      tileInstalls: this.tileInstalls,
      tileMaxMs: this.tileMaxMs,
      placementMs: this.placementMs,
    };
  }
}
