/**
 * What a change of the player's settings restarts in a running session (drive-session.ts applySettings).
 *
 * The automatic quality's ladder starts over, and the whole render plan is applied again (pixel ratio, the sun's
 * shadows, the post chain), only when the player picks other graphics: the preset, the render scale, Ultra's
 * upscaling, automatic quality itself or its floor. Applying the plan again can switch the sun's shadow on or off,
 * which puts every lit material in for a new program: seconds of frozen page when nothing covers it.
 *
 * The two mirror settings (Graphics > Car mirrors, HUD > Virtual mirror) are not in that list. They used to be, by
 * way of "can any live mirror draw" (the mirrors rung leaves the ladder when none can), so switching Car mirrors with
 * the HUD mirror off reset the governor to the player's own level and re-applied the plan from there: a session the
 * governor had stepped down got its shadows and post chain back in one uncovered frame (playtest: the settings screen
 * hung when Mirrors was toggled). The mirror switches now change the mirrors and nothing else; whether the mirrors
 * rung is on the ladder is decided when the ladder starts over, not in between.
 *
 * No three.js and no DOM: the verify scripts import this file.
 */
export interface LadderGraphics {
  quality: string;
  renderScale: number;
  upscale: unknown;
  autoQuality: boolean;
  sharpLow: boolean;
  autoQualityMinScale: number;
}

/** The player picked other graphics: the automatic steps start over from them and the plan is applied again */
export function graphicsLadderRestarts(prev: LadderGraphics, next: LadderGraphics): boolean {
  return (
    next.quality !== prev.quality ||
    next.renderScale !== prev.renderScale ||
    next.upscale !== prev.upscale ||
    next.autoQuality !== prev.autoQuality ||
    next.sharpLow !== prev.sharpLow ||
    next.autoQualityMinScale !== prev.autoQualityMinScale
  );
}

/**
 * `fn` made safe against calling itself: a call made while one is running (a listener that reacts to what `fn`
 * published, by calling it again) waits until that one has returned, and only the latest waiting call runs. A chain
 * of calls that keeps queueing another stops after `maxChain` of them, with `onRunaway` told, so a feedback loop
 * can never hold the page
 */
export function serialized<A extends unknown[]>(fn: (...args: A) => void, maxChain = 8, onRunaway?: () => void): (...args: A) => void {
  let running = false;
  let queued: A | null = null;
  return (...args: A) => {
    if (running) {
      queued = args;
      return;
    }
    running = true;
    try {
      let next: A | null = args;
      for (let i = 0; next !== null; i++) {
        if (i > maxChain) {
          queued = null;
          onRunaway?.();
          break;
        }
        queued = null;
        fn(...next);
        next = queued;
      }
    } finally {
      running = false;
      queued = null;
    }
  };
}
