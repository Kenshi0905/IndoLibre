/**
 * The racing-line optimiser's progress for the player (the launcher's Mods panel reads it, launcher/jobs.go):
 * `progress: NN% <what>, about N min left` every couple of seconds while it runs.
 *
 * The work is a set of tasks (searches, physics laps), each weighed by an estimate of its time on one core and
 * reporting the share of it done; several run at once on worker threads. The time left is the work left at the pace
 * the work has gone so far, so it holds on a slower machine or with fewer workers as well.
 */
export interface ProgressTask {
  /** Share of this task done, 0 to 1 */
  set(done: number): void;
  finish(): void;
  /** A task that will not run after all (a read-back when nothing is written) */
  drop(): void;
}

export class LineProgress {
  private readonly tasks: { weight: number; done: number; dropped: boolean }[] = [];
  private lastPrint = 0;
  private lastPct = -1;
  private phase = '';
  private armed = false;
  private readonly started = Date.now();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    /** What is being worked out, for the player: "racing line (F1)" */
    private readonly what: string,
    private readonly print: (line: string) => void = (l) => console.log(l),
    private readonly everyMs = 2000
  ) {
    // While the main thread waits on the workers: the line still comes every couple of seconds
    this.timer = setInterval(() => this.tick(true), everyMs);
    this.timer.unref();
  }

  /** A task of `weight` (seconds of work on one core, roughly) */
  task(weight: number): ProgressTask {
    const t = { weight: Math.max(1e-3, weight), done: 0, dropped: false };
    this.tasks.push(t);
    return {
      set: (d: number) => {
        t.done = Math.max(t.done, Math.min(1, d));
        this.tick();
      },
      finish: () => {
        t.done = 1;
        this.tick();
      },
      drop: () => {
        t.dropped = true;
        this.tick();
      },
    };
  }

  /** Starts printing, once the work ahead is all in (a figure before that would be a share of too little) */
  arm() {
    this.armed = true;
    this.tick(true);
  }

  /** What the optimiser is doing now ("searching", "test-driving the lines") */
  setPhase(phase: string) {
    this.phase = phase;
    this.tick(true);
  }

  /** Share of the work done */
  get fraction(): number {
    let all = 0, done = 0;
    for (const t of this.tasks) {
      if (t.dropped) continue;
      all += t.weight;
      done += t.weight * t.done;
    }
    return all > 0 ? done / all : 0;
  }

  /** Prints the line if it is due (`force`: due on the timer, if a couple of seconds have passed) */
  tick(force = false) {
    const now = Date.now();
    if (!this.armed || now - this.lastPrint < (force ? this.everyMs - 100 : this.everyMs)) return;
    this.lastPrint = now;
    const f = this.fraction;
    // Never back: work found on the way (a task added late) holds the figure rather than lowering it
    const pct = Math.max(this.lastPct, Math.min(99, Math.floor(100 * f)));
    this.lastPct = pct;
    this.print(`progress: ${pct}% ${this.what}${this.phase ? `, ${this.phase}` : ''}${this.timeLeft(f, now)}`);
  }

  /** The last line: done */
  finish() {
    clearInterval(this.timer);
    if (this.lastPct < 100) this.print(`progress: 100% ${this.what}, done in ${minutes((Date.now() - this.started) / 1000)}`);
    this.lastPct = 100;
  }

  private timeLeft(f: number, now: number): string {
    const elapsed = (now - this.started) / 1000;
    // Too early to tell: a few seconds in, or hardly any work done
    if (f < 0.03 || elapsed < 4) return '';
    const left = (elapsed * (1 - f)) / f;
    return `, about ${minutes(left)} left`;
  }
}

/** A duration as a player reads it: "40 s", "3 min" */
function minutes(s: number): string {
  if (s < 50) return `${Math.max(5, Math.round(s / 5) * 5)} s`;
  if (s < 90) return '1 min';
  return `${Math.round(s / 60)} min`;
}
