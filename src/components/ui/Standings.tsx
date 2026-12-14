"use client";

import React, { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { PlayerTag } from "./badges/PlayerTag";
import { Icon } from "./icons/Icon";
import type { IconName } from "./icons/registry";
import { Trend } from "./icons/Trend";
import { CountingNumber, RollingText } from "./NumberMotion";
import { cx, DURATION_MS } from "./styles";
import { useChangedSinceMount } from "./use-changed";

/**
 * The game's standings and rewards, drawn the way a timing screen draws them: a leaderboard row with the places it
 * moved, a podium medal, an achievement with its progress, a streak of sessions. Colour carries meaning here (gain,
 * loss, best, the podium's metals, the player's volt) but never alone: each also has a shape or a word, seen and
 * heard. Every number is tabular, so a column of times lines up digit for digit. A list of them comes in with
 * `Stagger`.
 */

export type Podium = 1 | 2 | 3;

const PODIUM_FILL: Record<Podium, string> = {
  1: "bg-lc-podium-gold",
  2: "bg-lc-podium-silver",
  3: "bg-lc-podium-bronze",
};

const PODIUM_BAR: Record<Podium, string> = {
  1: "before:bg-lc-podium-gold",
  2: "before:bg-lc-podium-silver",
  3: "before:bg-lc-podium-bronze",
};

const isPodium = (n: number): n is Podium => n === 1 || n === 2 || n === 3;

export interface PositionChangeProps {
  /** Places moved: gained above 0, lost below, held at 0 */
  change: number;
  className?: string;
}

/** The places a driver moved: a green arrow up, a red one down, or a level bar, with the count beside it */
export function PositionChange({ change, className }: PositionChangeProps) {
  const tx = useTranslations("common.standings");
  const places = Math.abs(change);
  const label =
    change > 0 ? tx("placesGained", { places }) : change < 0 ? tx("placesLost", { places }) : tx("placesHeld");
  const moved = useChangedSinceMount(change);
  return (
    <span
      role="img"
      aria-label={label}
      className={cx(
        "lc-data inline-flex min-w-8 items-center justify-center gap-0.5 text-lc-caption leading-none",
        change > 0 ? "text-lc-gain" : change < 0 ? "text-lc-loss" : "text-lc-slate",
        moved ? "lc-pop-spring" : undefined,
        className,
      )}
    >
      <Trend direction={change > 0 ? "up" : change < 0 ? "down" : "level"} size={9} />
      {places > 0 ? <span aria-hidden>{places}</span> : null}
    </span>
  );
}

export interface LeaderboardRowProps {
  position: number;
  name: React.ReactNode;
  /** Under the name: the car, the team, the country */
  detail?: React.ReactNode;
  /** The time or score, already formatted ("1:42.318", "12 450") */
  time?: React.ReactNode;
  /** The gap to the leader or the car ahead ("+0.412", "+1 lap") */
  gap?: React.ReactNode;
  /** Places moved since the last update; leave it out where it means nothing */
  change?: number;
  /** The player's own line: volt place, a volt hairline and a "You" tag after the name */
  player?: boolean;
  /** Holds the fastest time: the time in purple, as on every timing screen, after a stopwatch named "Fastest lap" */
  fastest?: boolean;
  /** `li` for a line of a list: then the element around the lines must be a `ul` or `ol` (`Stagger as="ul"`) */
  as?: "div" | "li";
  className?: string;
}

/**
 * One line of a timing tower: the place (the podium's three marked by a thin metal bar at the leading edge), the
 * places moved, the name over its detail, then the time and the gap in tabular figures. The player's line is volt and
 * tagged "You"; the fastest time is purple behind a stopwatch. A new place rolls in digit by digit.
 */
export function LeaderboardRow({
  position,
  name,
  detail,
  time,
  gap,
  change,
  player,
  fastest,
  as: Tag = "div",
  className,
}: LeaderboardRowProps) {
  const tx = useTranslations("common.badges");
  const ts = useTranslations("common.standings");
  return (
    <Tag
      className={cx(
        "relative flex min-h-11 min-w-0 items-center gap-3 rounded-lc-row ps-2 pe-3 py-1.5",
        // The podium's metal, a thin bar at the leading edge (inside the row, so nothing moves)
        isPodium(position) ? cx("before:absolute before:inset-y-2 before:start-0 before:w-0.75 before:rounded-full", PODIUM_BAR[position]) : undefined,
        player ? "bg-lc-volt/6 inset-ring inset-ring-lc-volt/45" : "odd:bg-white/2",
        className,
      )}
    >
      <span
        aria-label={tx("position", { position: String(position) })}
        role="img"
        className={cx(
          "lc-data inline-flex h-7 min-w-8 shrink-0 items-center justify-center rounded-lc-nub px-1 text-lc-ui leading-none",
          player ? "bg-lc-volt text-lc-void" : "text-lc-chalk",
        )}
      >
        <RollingText text={String(position)} value={-position} decorative />
      </span>
      {change !== undefined ? <PositionChange change={change} className="shrink-0" /> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cx("truncate text-lc-ui leading-tight font-semibold", player ? "text-lc-chalk" : "text-lc-fog")}>{name}</span>
          {player ? <PlayerTag size="sm" className="shrink-0" /> : null}
        </span>
        {detail ? <span className="truncate text-lc-caption leading-snug text-lc-slate">{detail}</span> : null}
      </span>
      {time !== undefined ? (
        <span
          className={cx(
            "lc-data inline-flex shrink-0 items-center justify-end gap-1 text-end text-lc-ui leading-none",
            fastest ? "text-lc-best-ink" : "text-lc-chalk",
          )}
        >
          {fastest ? <Icon name="lapTimes" size="xs" label={ts("fastestLap")} /> : null}
          {time}
        </span>
      ) : null}
      {gap !== undefined ? <span className="lc-data w-16 shrink-0 text-end text-lc-caption leading-none text-lc-slate">{gap}</span> : null}
    </Tag>
  );
}

export interface MedalBadgeProps {
  place: Podium;
  /** `sm` 24 px, `md` 32, `lg` 48 */
  size?: "sm" | "md" | "lg";
  /** Not earned yet: a slate outline with the place in it */
  locked?: boolean;
  /** Just earned: it springs in */
  fresh?: boolean;
  className?: string;
}

// ui-allow: text-arbitrary a medal's place is a display numeral sized to its disc; the text roles stop at 14 px
const MEDAL_SIZE = { sm: "size-6 text-lc-micro", md: "size-8 text-lc-ui-sm", lg: "size-12 text-[18px]" } as const;

/**
 * A podium medal: the place on a disc of its metal (gold, silver, bronze), with a lit rim. Locked, it is an empty
 * outline. It takes the knob's radius role (`rounded-lc-knob`).
 */
export function MedalBadge({ place, size = "md", locked, fresh, className }: MedalBadgeProps) {
  const tx = useTranslations("common.standings");
  return (
    <span
      role="img"
      aria-label={tx(locked ? "medalLocked" : "medal", { place: String(place) })}
      className={cx(
        "lc-data inline-flex shrink-0 items-center justify-center rounded-lc-knob leading-none",
        MEDAL_SIZE[size],
        locked
          ? "bg-lc-well text-lc-slate inset-ring inset-ring-lc-line inset-shadow-lc-groove"
          : cx(PODIUM_FILL[place], "text-lc-void inset-ring-2 inset-ring-white/30 inset-shadow-lc-volt-edge"),
        fresh && !locked ? "lc-pop-spring" : undefined,
        className,
      )}
    >
      <span aria-hidden>{place}</span>
    </span>
  );
}

export interface AchievementTileProps {
  icon: IconName;
  title: React.ReactNode;
  /** What it takes, in one line */
  description?: React.ReactNode;
  /** Earned: the icon on its metal; otherwise a slate silhouette with the progress under it */
  unlocked?: boolean;
  /** How far along a locked one is */
  progress?: { done: number; total: number };
  /** The metal of an earned one (default gold) */
  metal?: Podium;
  /** Under the title of an earned one: when ("Earned 12 March") */
  detail?: React.ReactNode;
  className?: string;
}

/**
 * An achievement (a milestone): an icon disc, the title and what it takes; earned, the disc wears its metal and the
 * line says when; locked, the disc is a slate silhouette and a thin bar shows how far along it is, the count rolling
 * up as it moves.
 */
export function AchievementTile({ icon, title, description, unlocked, progress, metal = 1, detail, className }: AchievementTileProps) {
  const tx = useTranslations("common.standings");
  const share = progress && progress.total > 0 ? Math.max(0, Math.min(1, progress.done / progress.total)) : 0;
  return (
    <div
      className={cx(
        "flex min-w-0 items-start gap-3 rounded-lc-tile border-[1.5px] p-3 inset-shadow-lc-edge",
        unlocked ? "border-lc-chalk/25 bg-white/4" : "border-lc-line bg-transparent",
        className,
      )}
    >
      <span
        aria-hidden
        className={cx(
          "inline-flex size-11 shrink-0 items-center justify-center rounded-lc-knob [&_svg]:size-5.5",
          unlocked
            ? cx(PODIUM_FILL[metal], "text-lc-void inset-ring-2 inset-ring-white/30 inset-shadow-lc-volt-edge")
            : "bg-lc-well text-lc-slate inset-ring inset-ring-lc-line inset-shadow-lc-groove",
        )}
      >
        <Icon name={unlocked ? icon : "locked"} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cx("text-lc-ui leading-tight font-semibold", unlocked ? "text-lc-chalk" : "text-lc-fog")}>
          {unlocked ? title : tx.rich("achievementLocked", { title: () => title, sr: (words) => <span className="sr-only">{words}</span> })}
        </span>
        {description ? <span className="text-lc-caption leading-snug text-lc-slate">{description}</span> : null}
        {unlocked && detail ? <span className="text-lc-caption leading-snug text-lc-fog">{detail}</span> : null}
        {!unlocked && progress ? (
          <span className="mt-1.5 flex items-center gap-2.5">
            <span aria-hidden className="relative block h-1.5 min-w-0 flex-1 overflow-hidden rounded-lc-nub bg-lc-titanium [&:dir(rtl)]:-scale-x-100">
              <span
                className="absolute inset-0 rounded-lc-nub bg-lc-fog transition-transform duration-lc-slow ease-lc motion-reduce:transition-none"
                style={{ transform: `translateX(${(share - 1) * 100}%)` }}
              />
            </span>
            <span className="lc-data shrink-0 text-lc-caption leading-none text-lc-fog">
              {/* The count rolls; the words are said once, whole */}
              <span aria-hidden>
                <CountingNumber value={progress.done} decorative />/{progress.total}
              </span>
              <span className="sr-only">{tx("progress", { done: progress.done, total: progress.total })}</span>
            </span>
          </span>
        ) : null}
      </span>
    </div>
  );
}

export interface StreakTileProps {
  /** The streak: sessions or days in a row */
  value: number;
  /** What it counts, under the number ("days in a row") */
  label: React.ReactNode;
  /** The recent run, oldest first: true for a day or session that kept it, false for one that broke it */
  history: readonly boolean[];
  /** A line under the strip ("Best 12") */
  detail?: React.ReactNode;
  className?: string;
}

/**
 * A streak: the count in display type (it counts up when it first shows), what it counts, and the recent run as a strip
 * of slanted pips like a rev light, green for each kept, a dark slot for each missed, the latest outlined. A screen
 * reader hears the run as a count ("Kept 11 of the last 12").
 */
export function StreakTile({ value, label, history, detail, className }: StreakTileProps) {
  const tx = useTranslations("common.standings");
  const kept = history.filter(Boolean).length;
  return (
    <div className={cx("flex min-w-0 flex-col gap-2 rounded-lc-tile border-[1.5px] border-lc-line p-3.5 inset-shadow-lc-edge", className)}>
      <span className="flex items-baseline gap-2.5">
        {/* ui-allow: text-arbitrary the streak's count is a display numeral, as a results screen's; the text roles stop at 14 px */}
        <CountingNumber value={value} from={0} duration="scene" className="lc-disp text-[36px] leading-none text-lc-chalk" />
        <span className="text-lc-ui-sm font-semibold text-lc-fog">{label}</span>
      </span>
      <span aria-hidden className="lc-stagger flex gap-1">
        {history.map((kept, i) => (
          <span
            key={i}
            className={cx(
              "h-2.5 min-w-0 flex-1 -skew-x-12 rounded-xs rtl:skew-x-12",
              kept ? "bg-lc-gain" : "bg-lc-titanium",
              i === history.length - 1 ? "outline outline-offset-1 outline-lc-chalk/70" : undefined,
            )}
          />
        ))}
      </span>
      {history.length > 0 ? <span className="sr-only">{tx("streakHistory", { kept, total: history.length })}</span> : null}
      {detail ? <span className="text-lc-caption text-lc-slate">{detail}</span> : null}
    </div>
  );
}

export interface StaggerProps {
  /** The element around the list (default `div`) */
  as?: "div" | "ul" | "ol";
  children: React.ReactNode;
  className?: string;
  /**
   * Plays on mount only: once the entries are in, an entry that comes back later (a filter showing it again, a row
   * added) is simply there, with no rise of its own (`data-settled` on the list, which a list using the class itself
   * can set too)
   */
  once?: boolean;
  /** Anything else for the list element (its role, its label) */
  [key: `aria-${string}`]: string | undefined;
  role?: string;
}

/** The last entry's reveal is over: the seventh's delay (six quarters of instant), its own base, and an instant's grace */
const STAGGER_DONE_MS = DURATION_MS.base + (6 * DURATION_MS.instant) / 4 + DURATION_MS.instant;

/**
 * A list whose entries come in one after another when it mounts (`.lc-stagger`): each rises 6 px and fades, 25 ms
 * after the one before, capped at the seventh, so a long list is no slower. The entry holding the focus shows at once.
 * Give it a new `key` to play it again on new content; `once` keeps an entry that comes back later from playing again. A fade under reduced motion; at once on iOS.
 */
export function Stagger({ as: Tag = "div", children, className, once = false, ...rest }: StaggerProps) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!once) return;
    const t = window.setTimeout(() => setSettled(true), STAGGER_DONE_MS);
    return () => window.clearTimeout(t);
  }, [once]);
  return (
    <Tag {...rest} data-settled={once && settled ? "" : undefined} className={cx("lc-stagger", className)}>
      {children}
    </Tag>
  );
}
