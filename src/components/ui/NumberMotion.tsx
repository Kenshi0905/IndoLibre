"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocale } from "use-intl/react";
import { motionMode } from "./motion";
import { cx, DURATION_MS, type DurationToken } from "./styles";

/**
 * Two ways a changing number moves (docs/DESIGN.md §10). Both draw with tabular numerals, so the width holds while the
 * digits change, and a screen reader hears only the value it ends on.
 *
 * - `RollingText`: each character that changed rolls in on its own (up when the value rose, down when it fell), the
 *   others stand still. For a value stepped one notch at a time: a stepper, a slider's read-out, a position, a lap.
 * - `CountingNumber`: the number counts from the old value to the new one. For a total that jumps: credits earned,
 *   points, a percentage filling up.
 *
 * Reduced motion: the roll fades and the count jumps. iOS, or motion off: both just change. A value that changes faster
 * than a roll lasts (a held stepper, a dragged slider) just changes: a roll that restarted every step would keep the
 * digit faded out.
 */

interface Rolled {
  text: string;
  /** Per character, counted from the end, how many times it has changed (its key: a new one replays the roll) */
  turns: number[];
  /**
   * Per character, counted from the end, whether its last change rolled: decided when it changes and kept until it
   * changes again, so a character that stands still never starts a roll
   */
  rolls: boolean[];
  /**
   * Per character, counted from the end, the way its last change went: kept with `rolls`, so one standing still keeps
   * its way while another rolls the other way (its roll, perhaps still in flight, never turns round)
   */
  dirs: ("up" | "down")[];
  /** False until the first change, so a mount never rolls */
  moved: boolean;
  /** When the text last changed (performance.now()) */
  at: number;
}

function roll(prev: Rolled, text: string, dir: "up" | "down", at: number): Rolled {
  // A change sooner after the last than a roll lasts (a held stepper, a dragged slider) shows at once
  const quick = at - prev.at < DURATION_MS.fast;
  const turns: number[] = [];
  const rolls: boolean[] = [];
  const dirs: ("up" | "down")[] = [];
  for (let r = 0; r < text.length; r += 1) {
    const changed = text[text.length - 1 - r] !== prev.text[prev.text.length - 1 - r];
    turns.push((prev.turns[r] ?? 0) + (changed ? 1 : 0));
    rolls.push(changed ? !quick : (prev.rolls[r] ?? false));
    dirs.push(changed ? dir : (prev.dirs[r] ?? dir));
  }
  return { text, turns, rolls, dirs, moved: true, at };
}

export interface RollingTextProps {
  /** What to show: the formatted value ("12", "1:23.456", "P3") */
  text: string;
  /** The value behind it, so the roll knows its way (rising rolls up); or give `dir` */
  value?: number;
  dir?: "up" | "down";
  /** Hidden from screen readers (where the control already speaks the value, as a slider's read-out) */
  decorative?: boolean;
  className?: string;
}

/**
 * The characters of a value, each that changes rolling in; aligned from the end, so units and decimals line up. A value
 * reads left to right in every language (digits, a time, a unit), so the characters keep that order right to left too.
 */
export function RollingText({ text, value, dir, decorative, className }: RollingTextProps) {
  const [state, setState] = useState<Rolled>({
    text,
    turns: Array.from(text, () => 0),
    rolls: Array.from(text, () => false),
    dirs: Array.from(text, () => "up" as const),
    moved: false,
    at: -Infinity,
  });
  const lastValue = useRef(value);
  if (state.text !== text) {
    const way = dir ?? (value !== undefined && lastValue.current !== undefined && value < lastValue.current ? "down" : "up");
    setState(roll(state, text, way, performance.now()));
  }
  useEffect(() => {
    lastValue.current = value;
  }, [value]);

  const chars = Array.from(state.text);
  return (
    <span className={cx("inline-flex tabular-nums", className)}>
      <span aria-hidden dir="ltr" className="inline-flex">
        {chars.map((c, i) => {
          const r = chars.length - 1 - i;
          const turn = state.turns[r] ?? 0;
          return (
            <span key={`${r}:${turn}`} className="lc-roll-slot whitespace-pre">
              <span className={state.moved && state.rolls[r] ? "lc-roll-in" : "inline-block"} data-dir={state.dirs[r] ?? "up"}>
                {c}
              </span>
            </span>
          );
        })}
      </span>
      {decorative ? null : <span className="sr-only">{text}</span>}
    </span>
  );
}

export interface CountingNumberProps {
  value: number;
  /** Turns the number in flight into text (default: the game's language, `decimals` places) */
  format?: (value: number) => string;
  decimals?: number;
  /**
   * Where it counts from when it mounts (a total earned counts up from 0); by default it shows the value at once. Only
   * with full motion, and not in the page's own HTML: those show the value from the first paint.
   */
  from?: number;
  /** How long a count takes (default `slow`, 300 ms; `scene` for a results total) */
  duration?: DurationToken;
  /** Hidden from screen readers (where the words around it already say the value) */
  decorative?: boolean;
  className?: string;
}

/** The house curve's shape for a count: fast off the mark, settling into the value */
const easeOut = (t: number) => 1 - (1 - t) ** 3;

const noSubscribe = () => () => undefined;

/**
 * A number that counts to its new value. It writes straight to the page while it counts (no render per frame) and
 * stops the moment it lands: nothing runs while the value stands still.
 */
export function CountingNumber({ value, format, decimals = 0, from, duration = "slow", decorative, className }: CountingNumberProps) {
  // The provider's locale is the game's language with Latin digits (i18n/catalogs.ts formatLocale)
  const locale = useLocale();
  const number = useMemo(
    () => new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }),
    [locale, decimals],
  );
  const show = (n: number) => (format ? format(n) : number.format(n));
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  const frame = useRef(0);
  const fmt = useRef(show);
  fmt.current = show;
  // True while React hydrates the page's own HTML (and on the server): that number is already on screen
  const hydrating = useSyncExternalStore(noSubscribe, () => false, () => true);
  const [fromHtml] = useState(hydrating);
  // React renders the first text only and never touches it again; the count rewrites that same text node. The first
  // paint, the server's too, shows the value itself, so a still page (reduced motion, iOS, the static HTML) never
  // shows where a count would have started.
  const [initial] = useState(() => show(value));
  const write = (n: number) => {
    const node = ref.current?.firstChild;
    if (node) node.nodeValue = fmt.current(n);
  };

  // With full motion, a number mounting on the client starts from `from`, before the first paint, and counts up
  useLayoutEffect(() => {
    if (from === undefined || from === value || fromHtml || motionMode() !== "full") return;
    shown.current = from;
    write(from);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on mount only
  }, []);

  // A new format (the language changed) redraws the number where it stands
  useEffect(() => {
    if (!frame.current) write(shown.current);
  });

  useEffect(() => {
    const start = shown.current;
    const target = value;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (start === target || motionMode() !== "full") {
      shown.current = target;
      write(target);
      return;
    }
    const ms = DURATION_MS[duration];
    let t0 = 0;
    const tick = (now: number) => {
      if (!t0) t0 = now;
      const t = Math.min(1, (now - t0) / ms);
      const n = t >= 1 ? target : start + (target - start) * easeOut(t);
      shown.current = n;
      write(n);
      frame.current = t < 1 ? requestAnimationFrame(tick) : 0;
    };
    frame.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `write` reads refs only
  }, [value, duration]);

  return (
    <span className={cx("tabular-nums", className)}>
      <span ref={ref} aria-hidden>
        {initial}
      </span>
      {decorative ? null : <span className="sr-only">{show(value)}</span>}
    </span>
  );
}
