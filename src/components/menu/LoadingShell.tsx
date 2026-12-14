import React from "react";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";
import { ProgressBar } from "@/components/ui/Progress";
import { cx } from "@/components/ui/styles";

/*
 * The loading screen's one layout (docs/DESIGN.md "Notifications and prompts", Wait): the route's placeholder before any
 * script (src/app/play/loading.tsx), TrackGate's wait for the circuit's data and the simulator's code, and the
 * simulator's own LoadingScreen all draw this, so one hands over to the next with nothing moving. No hooks and no
 * browser API: the placeholder renders on the server.
 *
 * Everything that moves on its own runs on the compositor, so it keeps going while the main thread compiles shaders or
 * parses a model: the bar's fill slides and creeps by `translate` (ProgressBar) and a faint band crosses it (`lc-sheen`).
 * The number, the lights and the drawing change only with a new value, and never animate.
 *
 * Its column starts at the top below `lg` and is a fixed height beside the drawing from `lg` (a longer one runs on below
 * it), so the lines that come later (the tip, the makers, a note) never move what is above them. The drawing's box is
 * there from the first paint, empty until the circuit is known.
 */

/** The cover's own box: over everything but dialogs, zoomed with the UI, scrolling when it does not fit */
export const LOADING_ROOT =
  "lc-ui-zoom fixed inset-0 z-(--z-lc-loading) flex flex-col overflow-y-auto bg-lc-void text-lc-chalk";

export const LIGHTS = 5;

/** One start-light column (two lamps) inside the gantry: real start lights, red as it fills, out (green here) when ready */
export function LightColumn({ lit, out }: { lit: boolean; out: boolean }) {
  const lamp = cx(
    "size-4.5 rounded-full sm:size-5.5 phone:size-4.5",
    out
      ? "bg-lc-gain shadow-[0_0_14px_var(--color-lc-gain)]"
      : lit
        ? "bg-lc-crimson shadow-[0_0_16px_var(--color-lc-crimson)]"
        : "bg-lc-titanium inset-shadow-sm inset-shadow-lc-void",
  );
  return (
    <span className="flex flex-col gap-1.5 rounded-lc-row bg-lc-void p-1.5">
      <span className={lamp} />
      <span className={lamp} />
    </span>
  );
}

export interface LoadingShellProps {
  /** The whole way's progress shown, 0..1: the bar (it eases and creeps on its own between values) */
  value: number;
  /** The number shown, 0..100 (the caller keeps it below 100 until the wait is over) */
  percent: number;
  /** Lamps lit (0..LIGHTS), and whether they are out (green: ready to go) */
  lit: number;
  lightsOut: boolean;
  /** The lights' name for screen readers */
  lightsLabel: string;
  /** What the wait is now, in words; it names the bar too */
  stage: string;
  /** A figure beside the words (the graphics' count while they are prepared) */
  detail?: string;
  /** The bar's tone: `info` while loading, `good` once ready */
  tone?: "info" | "good";
  /** The bar's read-out for screen readers (default the percentage) */
  valueText?: string;
  /** A new load's bar starts from nothing (the bar never goes back while it stays mounted) */
  barKey?: React.Key;
  /** The live lines under the bar (a failure, the graphics note) */
  notes?: React.ReactNode;
  /** A tip, in its fixed-height line */
  tip?: React.ReactNode;
  /** The makers' lines */
  makers?: React.ReactNode;
  /** After the makers: the placeholder's lines for a game that never starts */
  extra?: React.ReactNode;
  /** The circuit's drawing (the paths inside the 116-unit box), its name and line; the box is there without them */
  drawing?: React.ReactNode;
  drawingLabel?: string;
  circuitName?: React.ReactNode;
  circuitLine?: React.ReactNode;
  /** Drawn behind everything: the circuit's contour rings */
  backdrop?: React.ReactNode;
}

/** The content inside the cover's root (LOADING_ROOT): the caller owns the root, its state and its exit */
export function LoadingShell({
  value,
  percent,
  lit,
  lightsOut,
  lightsLabel,
  stage,
  detail,
  tone = "info",
  valueText,
  barKey,
  notes,
  tip,
  makers,
  extra,
  drawing,
  drawingLabel,
  circuitName,
  circuitLine,
  backdrop,
}: LoadingShellProps) {
  return (
    <>
      {backdrop}
      <div className="relative mx-auto flex w-full max-w-[1440px] flex-1 flex-col lg:min-h-0 short:min-h-auto pt-[max(clamp(28px,4.4vh,48px),env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1.5rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] sm:pr-[max(2.5rem,env(safe-area-inset-right))] sm:pl-[max(2.5rem,env(safe-area-inset-left))] lg:pr-[max(4rem,env(safe-area-inset-right))] lg:pl-[max(4rem,env(safe-area-inset-left))]">
        {/* Side by side, the one row is the height there is, never its content's: a text column taller than the window
            (a large interface size) runs on below it, and the drawing stays centred where it was, whatever the slots
            under the bar hold (the placeholder's are empty) */}
        <div className="grid flex-1 grid-cols-1 content-start items-start gap-8 lg:min-h-0 lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)] lg:content-stretch lg:items-center lg:gap-10 short:grid-cols-[minmax(0,1fr)_auto] short:min-h-auto short:grid-rows-none short:content-start short:items-start short:gap-6">
          <div className="order-2 flex max-w-[560px] min-w-0 flex-col gap-[clamp(20px,3.6vh,36px)] lg:order-1 lg:h-[min(42rem,100%)] short:order-1 short:h-auto">
            <LibreCorsaLogo variant="full" size="lg" />

            {/* The number and the start lights: the lights under the number, so "100%" never pushes them to another line
                (beside it on a landscape phone, where height is short, after room for "100%" so they never move) */}
            <div className="flex flex-col items-start gap-4 short:flex-row short:items-end short:gap-x-5">
              <span className="lc-disp text-[clamp(72px,12cqw,168px)] tracking-[-0.02em] text-lc-chalk tabular-nums phone:text-[48px] short:min-w-[4.4ch]">
                {percent}%
              </span>
              <div
                role="img"
                aria-label={lightsLabel}
                className="flex gap-2 rounded-lc-tile border border-lc-line bg-lc-carbon px-3 py-2.5 short:mb-2 phone:gap-1.5 phone:px-2 phone:py-2"
              >
                {Array.from({ length: LIGHTS }, (_, i) => (
                  <LightColumn key={i} lit={i < lit} out={lightsOut} />
                ))}
              </div>
            </div>

            {/* What the wait is now, and the bar for the whole way to driving */}
            <div className="flex flex-col gap-2.5">
              <div className="flex min-w-0 flex-col gap-1.5">
                <span aria-hidden className="flex min-w-0 items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-lc-ui leading-tight font-medium text-lc-chalk">{stage}</span>
                  {detail ? <span className="lc-data shrink-0 text-lc-caption text-lc-fog">{detail}</span> : null}
                </span>
                {/* The band over the bar marks the wait alive while no new value comes (still where motion is reduced) */}
                <span className="lc-sheen block rounded-lc-nub">
                  <ProgressBar key={barKey} value={value} label={stage} tone={tone} valueText={valueText ?? `${percent}%`} />
                </span>
              </div>
              {notes}
            </div>

            <div className="min-h-[60px]">{tip}</div>

            {makers}
            {extra}
          </div>

          {/* The circuit drawing itself as it loads, named under it: its box is there from the first paint */}
          <div className="order-1 mx-auto flex w-full max-w-[min(280px,32vh)] flex-col items-center justify-center gap-3 lg:order-2 lg:max-w-[min(640px,100%,calc(100dvh_-_14rem))] short:order-2 short:w-[min(220px,45vh)] short:max-w-none short:gap-1.5">
            <svg
              viewBox="-8 -8 116 116"
              className="aspect-square h-auto w-full overflow-visible"
              role={drawingLabel ? "img" : undefined}
              aria-hidden={drawingLabel ? undefined : true}
              aria-label={drawingLabel}
            >
              {drawing}
            </svg>
            <div className="flex flex-col items-center gap-0.5 text-center">
              <span className="lc-h3 text-balance text-lc-chalk short:text-lc-ui">{circuitName ?? " "}</span>
              <span className="lc-hint short:text-lc-micro">{circuitLine ?? " "}</span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
