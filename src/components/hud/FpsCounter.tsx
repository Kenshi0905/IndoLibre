"use client";

/**
 * The frame rate counter (Settings > Display > HUD, off by default, #21): frames the page drew in the last half
 * second, as frames per second, in the top-right corner. Its own animation frame loop counts them; the number is
 * written twice a second, so the HUD's per-frame renders pass it by.
 */
import React, { memo, useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";

/** How often the number changes (ms) */
const WINDOW_MS = 500;

/** Frames per second from `frames` drawn over `ms`, as a whole number */
export function fpsOf(frames: number, ms: number): number {
  return ms > 0 ? Math.round((frames * 1000) / ms) : 0;
}

const FpsCounterImpl: React.FC = () => {
  const tx = useTranslations("hud.fps");
  const [fps, setFps] = useState<number | null>(null);
  useEffect(() => {
    let raf = 0;
    let frames = 0;
    let from = performance.now();
    const tick = (now: number) => {
      frames++;
      if (now - from >= WINDOW_MS) {
        setFps(fpsOf(frames, now - from));
        frames = 0;
        from = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div
      role="status"
      aria-label={tx("label")}
      className="lc-data pointer-events-none fixed end-1.5 top-1.5 z-[60] rounded-lc-nub bg-lc-void/70 px-1.5 py-0.5 text-[11px] leading-none text-lc-chalk tabular-nums"
    >
      {fps === null ? "--" : tx("value", { fps: String(fps) })}
    </div>
  );
};

export const FpsCounter = memo(FpsCounterImpl);
