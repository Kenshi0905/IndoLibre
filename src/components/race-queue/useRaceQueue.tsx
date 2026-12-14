"use client";

/**
 * The simulator's side of a scheduled race entered while the player does something else (playtest 4 Dec 2026 #1 and
 * #13; the rules in lib/sim/race-queue.ts):
 *
 * - `guard(action, run)`: runs `run` at once when not entered, else asks "Leave the race queue?" first (Leave and
 *   continue / Stay entered). For starting a career drive, a race against the AI or a time trial, and for a car or a
 *   circuit the race doesn't run.
 * - Away (an AI race, its qualifying or a career drive under way): the queue is left, and said so, so the race's start
 *   never pulls the player out of it. `leaveIfAway()` is also for the lobby's and the start's own handlers, which run
 *   outside React.
 * - Practising while entered: "Grid in 30 s" half a minute before the race puts the car on its grid.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { getMultiplayerManager, type ScheduledRaceStatus } from "@/lib/sim/multiplayer-sync";
import { awayFromQueue, gridSoonAt, type QueueAction, type QueueAway } from "@/lib/sim/race-queue";

export interface RaceQueueDeps {
  /** The entry as the manager last said it */
  entry: ScheduledRaceStatus;
  /** Out on track, and in practice (not in any race) */
  practising: boolean;
  /** What the player is doing now that the entry must not pull them out of (read when asked, outside React too) */
  away: () => QueueAway;
  /** Re-run the away check when one of these changes (the session's race kind, qualifying, the career drive) */
  awayKey: string;
  /** A short notice at the top of the screen */
  notify: (text: string) => void;
}

interface Asked {
  action: QueueAction;
  run: () => void;
}

export function useRaceQueue(d: RaceQueueDeps) {
  const tx = useTranslations("game.raceQueue");
  const [asked, setAsked] = useState<Asked | null>(null);
  const awayRef = useRef(d.away);
  awayRef.current = d.away;
  const notifyRef = useRef(d.notify);
  notifyRef.current = d.notify;

  /** Leaves the race entered (its lobby, or the entry under way) */
  const leave = useCallback(() => getMultiplayerManager().leaveScheduledRace(), []);

  /** Runs `run` now, or once the player has chosen to leave the race entered */
  const guard = useCallback((action: QueueAction, run: () => void) => {
    if (!getMultiplayerManager().inScheduledRace) {
      run();
      return;
    }
    setAsked({ action, run });
  }, []);

  /**
   * Entered while busy with something the race must not pull the player out of: the queue is left and that said.
   * True when it was (the caller then leaves the lobby or the start alone)
   */
  const leaveIfAway = useCallback((): boolean => {
    const now = awayRef.current();
    if (!getMultiplayerManager().inScheduledRace || !awayFromQueue(now)) return false;
    leave();
    notifyRef.current(tx(now.career ? "leftForCareer" : "leftForAi"));
    return true;
  }, [leave, tx]);

  // An AI race or a career drive started some other way while entered (the pause menu's AI field): out of the queue now,
  // rather than out of that race when the scheduled one starts
  const entered = d.entry.state === "joining" || d.entry.state === "joined";
  useEffect(() => {
    if (entered) leaveIfAway();
  }, [entered, d.awayKey, leaveIfAway]);

  // Practising while entered: said half a minute before the race moves the car to its grid, in the HUD's top-centre
  // column just above the clock to the lights (a toast up there would cover that clock)
  const startsMs = d.entry.state === "joined" ? d.entry.startsMs : null;
  const [gridSoon, setGridSoon] = useState(false);
  useEffect(() => {
    setGridSoon(false);
    if (!d.practising) return;
    const at = gridSoonAt(startsMs, Date.now());
    if (at === null) return;
    let hide = 0;
    const show = window.setTimeout(() => {
      if (getMultiplayerManager().raceStatus.state !== "joined") return;
      setGridSoon(true);
      hide = window.setTimeout(() => setGridSoon(false), GRID_SOON_SHOWN_MS);
    }, Math.max(0, at - Date.now()));
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [d.practising, startsMs]);

  const prompt = (
    <ConfirmDialog
      open={asked !== null}
      title={tx("title")}
      confirmLabel={tx("leave")}
      cancelLabel={tx("stay")}
      onConfirm={() => {
        const run = asked?.run;
        setAsked(null);
        leave();
        run?.();
      }}
      onCancel={() => setAsked(null)}
    >
      {asked ? tx(BODY[asked.action]) : null}
    </ConfirmDialog>
  );

  /** The "Grid in 30 s" line, while it shows (for the HUD's top-centre column) */
  const gridSoonBanner = gridSoon ? (
    <div role="status" aria-live="polite" className="lc-toast-in rounded-lc-tile border border-lc-line bg-lc-carbon/95 px-3 py-2 shadow-lc-pop">
      <p className="m-0 flex items-center gap-2 text-lc-ui-sm leading-snug font-semibold text-lc-chalk">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-lc-caution" />
        {tx("gridSoon")}
      </p>
    </div>
  ) : null;

  return { guard, leaveIfAway, leave, prompt, gridSoonBanner };
}

/** How long "Grid in 30 s" stays up (ms) */
const GRID_SOON_SHOWN_MS = 6_000;

const BODY = {
  career: "bodyCareer",
  raceAi: "bodyRaceAi",
  timeTrial: "bodyTimeTrial",
  car: "bodyCar",
  circuit: "bodyCircuit",
} as const satisfies Record<QueueAction, string>;
