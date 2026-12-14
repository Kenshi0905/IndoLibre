"use client";

/**
 * The online career board: careers ranked by their career score, one board per discipline, with a drill-down into a
 * career's seasons and rounds. The data comes from src/lib/career/board-client.ts (server: cloudflare/api/career-board.ts).
 *
 * Mount it only when `useCareerBoardAvailable()` is true (the build flag NEXT_PUBLIC_CAREER_BOARD and the Worker's
 * switch): with either off it must not appear, and nothing here asks the network unless it is mounted.
 *
 * Props (CareerBoardProps):
 *   driver             The player as the lap boards know them ({ name, code }: the profile's), or null. Their best
 *                      career on the board is their row: highlighted in the list, pinned under it when off the page.
 *   initialDiscipline  The board shown first (the discipline of the career on screen). Default: the first in `disciplines`.
 *   disciplines        The boards to switch between, in order. Default: all four.
 *   runs               The careers in the player's save (read only). A career raced only under the old scoring says it
 *                      stays off the board; a mixed one says how many of its seasons don't count.
 *   source             A stand-in for the network (the kit). Default: fetchCareerBoard / fetchCareerDetail.
 *   onDiscipline       Called when the player switches board (the hub may remember it).
 *   className          Classes for the root.
 *
 * Input: the discipline switch is a Segmented row (left / right), the rows are buttons (up / down, A / Enter opens the
 * drill-down, B / Esc closes it); the hosting screen's useFocusNav does the moving. Root zone: `data-nav-zone="career-board"`.
 *
 * Also exported: useCareerBoardAvailable() and useCareerSubmitText() (the notice for submitCareerSeason's result).
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { Button, EmptyState, Modal, Segmented, Skeleton, cx } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { PlayerTag, PositionBadge } from "@/components/ui/badges";
import { Icon } from "@/components/ui/icons";
import { CURSOR_TILE, IDLE_TILE, MOTION } from "@/components/ui/styles";
import { focusOnHover } from "@/components/menu/useFocusNav";
import { CAREER_DISCIPLINES, seriesById, type CareerDisciplineId } from "@/lib/career/ladder";
import type { CareerRun } from "@/lib/career/career-state";
import { careerBoardPayload, type CareerBoardRow, type CareerBoardStatus } from "@/lib/career/board-payload";
import {
  careerBoardAvailable,
  fetchCareerBoard,
  fetchCareerDetail,
  type CareerBoardCareer,
  type CareerBoardPage,
  type CareerBoardRead,
  type CareerSubmitResult,
} from "@/lib/career/board-client";
import { hasSupporterBadge } from "@/lib/net/awards";
import { driverNameKey } from "@/lib/net/board-client";
import { TRACKS } from "@/lib/track-registry";
import { seriesName, trackLabel } from "./career-ui";
import { useLatched } from "./use-latched";
import { badgesFor, bringRowIntoView, useDriverBadges } from "@/components/board/board-table";

const PAGE = 20;

/** A circuit's name; one this build doesn't list (another player's newer build) reads from its id, never as another circuit */
function circuitName(trackId: string): string {
  if (TRACKS.some((t) => t.id === trackId)) return trackLabel(trackId).name;
  return trackId
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

/** Where the board's data comes from: the network by default, fixtures in the kit */
export interface CareerBoardSource {
  page: (discipline: CareerDisciplineId, opts: { name?: string; offset?: number; limit?: number }) => Promise<CareerBoardRead<CareerBoardPage>>;
  career: (careerId: string, name: string) => Promise<CareerBoardRead<CareerBoardCareer>>;
}

const NETWORK: CareerBoardSource = { page: fetchCareerBoard, career: fetchCareerDetail };

export interface CareerBoardProps {
  driver: { name: string; code: string } | null;
  initialDiscipline?: CareerDisciplineId;
  disciplines?: readonly CareerDisciplineId[];
  runs?: readonly CareerRun[];
  source?: CareerBoardSource;
  onDiscipline?: (discipline: CareerDisciplineId) => void;
  className?: string;
}

/** True once the build flag and the Worker's switch are both on; false until then (and on any failure) */
export function useCareerBoardAvailable(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void careerBoardAvailable().then((v) => live && setOn(v));
    return () => {
      live = false;
    };
  }, []);
  return on;
}

/** The notice for a season end's send, or null when there is nothing to say (board off, already up to date) */
export function useCareerSubmitText(): (result: CareerSubmitResult) => string | null {
  const tx = useTranslations("board.career.send");
  return useCallback(
    (result: CareerSubmitResult) => {
      if (result.rank && result.total) return tx("placed", { rank: result.rank, total: result.total });
      switch (result.problem) {
        case "offline":
        case "limited":
        case "error":
          return tx("later");
        case "taken":
          return tx("taken");
        case "name":
          return tx("name");
        case "banned":
          return tx("banned");
        case "refused":
          return tx("refused");
        default:
          return null;
      }
    },
    [tx],
  );
}

type View =
  | { kind: "loading" }
  | { kind: "ready"; page: CareerBoardPage; more: boolean }
  | { kind: "problem"; problem: "off" | "offline" | "error" };

export const CareerBoard: React.FC<CareerBoardProps> = ({ driver, initialDiscipline, disciplines = CAREER_DISCIPLINES, runs = [], source = NETWORK, onDiscipline, className }) => {
  const tx = useTranslations("board.career");
  const txCareer = useTranslations("menu.career");
  const format = useFormatter();
  const [discipline, setDiscipline] = useState<CareerDisciplineId>(initialDiscipline && disciplines.includes(initialDiscipline) ? initialDiscipline : disciplines[0]);
  const [view, setView] = useState<View>({ kind: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<CareerBoardRow | null>(null);
  const [attempt, setAttempt] = useState(0);
  const asked = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  /** After Show more: the first new row takes the focus (Show more itself is gone on the last page) */
  const [focusRow, setFocusRow] = useState<number | null>(null);
  const name = driver?.name.trim() || undefined;

  useEffect(() => {
    const id = ++asked.current;
    setView({ kind: "loading" });
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setView({ kind: "problem", problem: "offline" });
      return;
    }
    void source
      .page(discipline, { name, limit: PAGE })
      .catch((): CareerBoardRead<CareerBoardPage> => ({ ok: false, problem: "error" }))
      .then((res) => {
        if (id !== asked.current) return;
        setView(res.ok ? { kind: "ready", page: res.value, more: res.value.rows.length < res.value.total && res.value.rows.length >= PAGE } : { kind: "problem", problem: res.problem });
      });
  }, [discipline, name, source, attempt]);

  // Back online: ask again
  useEffect(() => {
    if (view.kind !== "problem" || view.problem !== "offline") return;
    const again = () => setAttempt((n) => n + 1);
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [view]);

  useEffect(() => {
    if (focusRow === null) return;
    list.current?.querySelectorAll<HTMLElement>('[role="listitem"]')[focusRow]?.focus();
    setFocusRow(null);
  }, [focusRow]);

  const loadMore = async () => {
    if (view.kind !== "ready" || loadingMore) return;
    const id = asked.current;
    const had = view.page.rows.length;
    setLoadingMore(true);
    const res = await source.page(discipline, { name, offset: view.page.rows.length, limit: PAGE }).catch(() => null);
    setLoadingMore(false);
    if (id !== asked.current || !res?.ok) return;
    const rows = [...view.page.rows, ...res.value.rows.filter((r) => !view.page.rows.some((x) => x.careerId === r.careerId))];
    setView({ kind: "ready", page: { ...view.page, rows, total: res.value.total, me: res.value.me ?? view.page.me }, more: res.value.rows.length >= PAGE && rows.length < res.value.total });
    if (rows.length > had) setFocusRow(had);
  };

  const choose = (d: CareerDisciplineId) => {
    setDiscipline(d);
    onDiscipline?.(d);
  };

  // What the player's own careers in this discipline say about the board
  const notes = useMemo(() => {
    const here = runs.filter((r) => r.discipline === discipline && r.history.length > 0);
    return { oldOnly: here.some((r) => careerBoardPayload(r) === null) };
  }, [runs, discipline]);

  const disciplineName = (d: CareerDisciplineId) => txCareer(`discipline.${d}`);
  const me = view.kind === "ready" ? view.page.me : null;
  const meKey = name ? driverNameKey(name) : "";
  const isMine = (r: CareerBoardRow) => (me ? r.careerId === me.careerId && r.rank === me.rank : meKey !== "" && driverNameKey(r.name) === meKey);
  // Its own id: the board can be drawn twice for a moment while a tab change slides
  const titleId = useId();
  const meInList = view.kind === "ready" && me !== null && view.page.rows.some((r) => r.careerId === me.careerId);
  const badgeNames = source === NETWORK && view.kind === "ready" ? [...view.page.rows.map((r) => r.name), ...(me ? [me.name] : [])] : [];
  const fetchedBadges = useDriverBadges(badgeNames);
  const isSupporter = (driverName: string) => hasSupporterBadge(badgesFor(fetchedBadges, driverName));
  // The player's row, in the list, brought into sight once a discipline's board arrives (never again on "more")
  const shownMine = useRef<string | null>(null);
  const ready = view.kind === "ready";
  useEffect(() => {
    if (!ready || shownMine.current === discipline) return;
    const row = list.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!row) return;
    shownMine.current = discipline;
    bringRowIntoView(row);
  }, [ready, discipline]);

  return (
    <section className={cx("flex min-w-0 flex-col gap-3 short:gap-2", className)} data-nav-zone="career-board" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id={titleId} className="lc-h3 m-0">
          {tx("title")}
        </h2>
        {view.kind === "ready" ? <span className="lc-hint">{tx("total", { count: view.page.total })}</span> : null}
      </div>
      <Segmented
        aria-label={tx("disciplineLabel")}
        options={disciplines.map((d) => ({ id: d, label: disciplineName(d) }))}
        value={discipline}
        onChange={choose}
        size="sm"
        fill
        className="phone:w-full"
      />

      {view.kind === "loading" ? (
        // Rows in the rows' own shape: the place, the name over its line, the status and the points
        <div role="status" aria-busy="true" aria-label={tx("loading")} className="flex flex-col gap-1.5">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} aria-hidden className="flex min-h-13 items-center gap-3 rounded-lc-row border-[1.5px] border-lc-line px-3 py-2 phone:gap-2 short:min-h-11 short:py-1.5">
              <Skeleton className="h-6 w-10 shrink-0 rounded-lc-nub" />
              <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton shape="line" className={["w-2/5", "w-1/3", "w-1/2"][i % 3]} />
                <Skeleton shape="line" className="h-2 w-1/4 short:hidden" />
              </span>
              <Skeleton shape="line" className="h-4 w-16 phone:hidden" />
              <Skeleton shape="line" className="h-3.5 w-14" />
            </span>
          ))}
        </div>
      ) : null}

      {view.kind === "problem" ? (
        <EmptyState
          icon={<Icon name={view.problem === "offline" ? "offline" : view.problem === "off" ? "locked" : "error"} />}
          action={
            view.problem === "off" ? undefined : (
              <Button variant="secondary" size="md" icon={<Icon name="refresh" />} onClick={() => setAttempt((n) => n + 1)} data-nav-default="">
                {tx("retry")}
              </Button>
            )
          }
        >
          {view.problem === "offline" ? tx("offline") : view.problem === "off" ? tx("closed") : tx("error")}
        </EmptyState>
      ) : null}

      {view.kind === "ready" ? (
        <>
          {me && me.oldSeasons > 0 ? <p className="lc-hint m-0">{tx("oldSeasonsLeftOut", { count: me.oldSeasons })}</p> : null}
          {!me && name && runs.some((r) => r.discipline === discipline && careerBoardPayload(r) !== null) ? <p className="lc-hint m-0">{tx("notOnBoard")}</p> : null}
          {notes.oldOnly ? <p className="lc-hint m-0">{tx("oldCareerOff")}</p> : null}
          {view.page.rows.length === 0 ? (
            <EmptyState icon={<Icon name="podium" />}>{tx("empty")}</EmptyState>
          ) : (
            <div ref={list} role="list" aria-label={tx("listLabel", { discipline: disciplineName(discipline) })} className="flex flex-col gap-1.5">
              {view.page.rows.map((r, i) => (
                <BoardRow key={`${r.careerId}-${r.rank}`} row={r} mine={isMine(r)} supporter={isSupporter(r.name)} navDefault={i === 0} onOpen={() => setOpen(r)} />
              ))}
            </div>
          )}
          {view.more ? (
            <div className="flex justify-center">
              <Button variant="ghost" size="sm" loading={loadingMore} icon={<Icon name="expand" />} onClick={() => void loadMore()}>
                {tx("more")}
              </Button>
            </div>
          ) : null}
          {me && !meInList ? (
            <div className="sticky bottom-0 z-1 bg-lc-carbon pt-1.5 pb-0.5 shadow-[0_-12px_12px_-6px_var(--color-lc-carbon)]">
              <BoardRow row={me} mine supporter={isSupporter(me.name)} onOpen={() => setOpen(me)} />
            </div>
          ) : null}
        </>
      ) : null}

      <CareerDetailDialog row={open} mine={open ? isMine(open) : false} supporter={open ? isSupporter(open.name) : false} source={source} format={format} onClose={() => setOpen(null)} />
    </section>
  );
};

const STATUS_TONE: Record<CareerBoardStatus, "info" | "best" | "neutral"> = { active: "info", complete: "best", over: "neutral" };

const BoardRow: React.FC<{ row: CareerBoardRow; mine: boolean; supporter?: boolean; navDefault?: boolean; onOpen: () => void }> = ({ row, mine, supporter = false, navDefault, onOpen }) => {
  const tx = useTranslations("board.career");
  const txCareer = useTranslations("menu.career");
  const format = useFormatter();
  const series = seriesById(row.topSeries);
  return (
    <button
      type="button"
      role="listitem"
      data-own-ring=""
      data-nav-default={navDefault ? "" : undefined}
      aria-current={mine ? "true" : undefined}
      aria-label={tx("openCareer", { name: row.name })}
      onPointerEnter={focusOnHover}
      onClick={onOpen}
      className={cx(
        "group flex min-h-13 w-full cursor-pointer items-center gap-3 phone:gap-2 rounded-lc-row border-[1.5px] px-3 py-2 text-start short:min-h-11 short:py-1.5",
        MOTION,
        IDLE_TILE,
        mine && "border-s-lc-volt bg-lc-volt/8",
        CURSOR_TILE,
      )}
    >
      <PositionBadge position={row.rank} player={mine} size="sm" className="min-w-10 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className={`min-w-0 truncate text-lc-ui font-semibold ${supporter ? "text-lc-green" : "text-lc-chalk"}`}>{row.name}</span>
          <span className="lc-mono shrink-0 text-lc-micro font-bold text-lc-slate">{row.code}</span>
          {mine ? <PlayerTag size="sm" /> : null}
        </span>
        <span className="lc-hint flex min-w-0 items-center gap-2 short:hidden">
          <span className="min-w-0 truncate phone:hidden">{tx("topSeries", { series: series ? seriesName(series, txCareer) : row.topSeries })}</span>
          <span className="shrink-0">{tx("seasons", { count: row.seasons })}</span>
        </span>
      </span>
      <Badge tone={STATUS_TONE[row.status]} size="sm" className="shrink-0 phone:hidden">
        {tx(`status.${row.status}`)}
      </Badge>
      {/* ui-allow: text-arbitrary a figure sized as a stat value; the text roles stop at 14 px */}
      <span className="lc-data shrink-0 text-end text-[15px] text-lc-chalk phone:text-lc-ui-sm">{tx("points", { score: format.number(row.score) })}</span>
      <Icon name="next" size="xs" className="shrink-0 text-lc-slate group-hover:text-lc-chalk group-focus:text-lc-chalk phone:hidden rtl:-scale-x-100" />
    </button>
  );
};

type DetailView = { kind: "loading" } | { kind: "ready"; career: CareerBoardCareer } | { kind: "problem"; problem: "gone" | "error" };

/** A career's page, kept mounted: closing it plays its exit, the career it showed drawn while it leaves */
const CareerDetailDialog: React.FC<Omit<React.ComponentProps<typeof CareerDetail>, "row" | "open"> & { row: CareerBoardRow | null }> = ({
  row: asked,
  ...rest
}) => {
  const row = useLatched(asked);
  return row ? <CareerDetail {...rest} row={row} open={asked !== null} /> : null;
};

const CareerDetail: React.FC<{
  row: CareerBoardRow;
  open: boolean;
  mine: boolean;
  supporter?: boolean;
  source: CareerBoardSource;
  format: ReturnType<typeof useFormatter>;
  onClose: () => void;
}> = ({ row, open, mine, supporter = false, source, format, onClose }) => {
  const tx = useTranslations("board.career.detail");
  const txBoard = useTranslations("board.career");
  const txCareer = useTranslations("menu.career");
  const [view, setView] = useState<DetailView>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setView({ kind: "loading" });
    void source
      .career(row.careerId, row.name)
      .catch((): CareerBoardRead<CareerBoardCareer> => ({ ok: false, problem: "error" }))
      .then((res) => {
        if (!live) return;
        setView(res.ok ? { kind: "ready", career: res.value } : { kind: "problem", problem: res.problem === "error" ? "gone" : "error" });
      });
    return () => {
      live = false;
    };
  }, [row, source, attempt]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      ariaLabel={row.name}
      title={<span className={supporter ? "text-lc-green" : undefined}>{row.name}</span>}
      subtitle={
        <span className="flex flex-wrap items-center gap-2">
          <PositionBadge position={row.rank} player={mine} size="sm" />
          <span className="lc-mono text-lc-caption font-bold text-lc-slate">{row.code}</span>
          <span className="lc-body">{tx("summary", { score: format.number(row.score), count: row.seasons })}</span>
          <Badge tone={STATUS_TONE[row.status]} size="sm">
            {txBoard(`status.${row.status}`)}
          </Badge>
        </span>
      }
    >
      {view.kind === "loading" ? (
        <div role="status" aria-busy="true" aria-label={tx("loading")} className="flex flex-col gap-2">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : null}
      {view.kind === "problem" ? (
        <EmptyState
          icon={<Icon name="error" />}
          action={
            view.problem === "error" ? (
              <Button variant="secondary" size="md" icon={<Icon name="refresh" />} onClick={() => setAttempt((n) => n + 1)}>
                {txBoard("retry")}
              </Button>
            ) : undefined
          }
        >
          {view.problem === "gone" ? tx("gone") : tx("error")}
        </EmptyState>
      ) : null}
      {view.kind === "ready" ? (
        <div className="flex flex-col gap-4">
          {view.career.detail.seasons.map((s, i) => {
            const series = seriesById(s.seriesId);
            const label = series ? seriesName(series, txCareer) : s.seriesId;
            return (
              <section key={`${s.seriesId}-${i}`} className="flex flex-col gap-2 rounded-lc-row border border-lc-line bg-lc-well p-3 phone:p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <h3 className="lc-h3 m-0">{tx("season", { n: i + 1, series: label })}</h3>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="lc-hint">{tx("attempt", { attempt: s.attempt })}</span>
                    <span className="lc-hint">{tx("place", { position: s.position, grid: s.gridSize })}</span>
                    {s.promoted ? (
                      <Badge tone="good" size="sm" icon="podium">
                        {tx("promoted")}
                      </Badge>
                    ) : null}
                    <span className="lc-data text-lc-ui text-lc-chalk">{txBoard("points", { score: format.number(s.score) })}</span>
                  </span>
                </div>
                <table className="w-full border-collapse text-lc-ui-sm" aria-label={tx("roundsLabel", { n: i + 1 })}>
                  <thead>
                    <tr className="border-b border-lc-line">
                      <th scope="col" className="lc-lbl py-1.5 pe-2 text-start">
                        {tx("round")}
                      </th>
                      <th scope="col" className="lc-lbl py-1.5 pe-2 text-start">
                        {tx("circuit")}
                      </th>
                      <th scope="col" className="lc-lbl py-1.5 pe-2 text-start">
                        {tx("finish")}
                      </th>
                      <th scope="col" className="lc-lbl py-1.5 pe-2 text-end phone:hidden">
                        {tx("multiplier")}
                      </th>
                      <th scope="col" className="lc-lbl py-1.5 text-end">
                        {tx("score")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rounds.map((r, k) => (
                      <tr key={k} className="border-b border-white/5 last:border-b-0">
                        <td className="lc-data py-1.5 pe-2 text-lc-slate">{k + 1}</td>
                        <td className="max-w-0 truncate py-1.5 pe-2 text-lc-fog">{circuitName(r.trackId)}</td>
                        <td className="py-1.5 pe-2">{r.dnf ? <Badge tone="bad" size="sm">{tx("dnf")}</Badge> : <PositionBadge position={r.position} player={mine} size="sm" />}</td>
                        <td className="lc-data py-1.5 pe-2 text-end text-lc-fog phone:hidden">{tx("mult", { mult: format.number(r.mult, { maximumFractionDigits: 2 }) })}</td>
                        <td className="lc-data py-1.5 text-end text-lc-chalk">{format.number(r.score)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            );
          })}
        </div>
      ) : null}
    </Modal>
  );
};
