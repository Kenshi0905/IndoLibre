"use client";

/*
 * The lap board while driving: the player's place on the circuit's online board for the car they drive. Folded, one
 * line ("SACHSENRING  P14/312"); open, a timing tower: a white cap with the circuit and the place, the top three, a
 * gap, the two places above the player's, their row in volt and the two below, and the circuit's laps at the foot (in
 * the top five, a plain top of the board). The bound key (J) or a click opens and folds it; a small gear picks when it
 * opens (the HUD setting "Lap board"): for ten seconds after each lap, always, or never by itself.
 *
 * A leaf of the HUD with plain props, so the HUD's frame-by-frame renders pass it by; it reads the board itself, and
 * rarely: when it mounts, when it opens, at a lap's end, and every few minutes while it stays open. Never per frame.
 */
import React, { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import type { VehicleModelId } from "@/types/f1";
import type { SimRealism } from "@/lib/sim/sim-realism";
import type { BoardWidgetMode } from "@/lib/settings/player-settings";
import { HUD_TOGGLE_EVENT } from "@/lib/input/bindings";
import { fetchBoardPage, fetchCircuitTotals, formatCount, driverNameKey, type BoardPage, type CircuitTotals } from "@/lib/net/board-client";
import { lapPhysicsVersion } from "@/lib/sim/lap-types";
import { Icon } from "@/components/ui/icons/Icon";
import { PositionBadge } from "@/components/ui/badges/PositionBadge";
import { InputIcon } from "@/components/board/InputIcon";
import { LapFlagIcons } from "@/components/board/LapFlagIcons";
import { HUD_GLASS, HUD_LBL, formatLapTime } from "./hud-format";
import { BOARD_LAP_EVENT, CHROME_PX, NEAR, ROW_PX, signalBoardLap, TOP, towerLines, type BoardLapDetail } from "./board-data";
import { SkinButton, skinCss, SkinPanel, skinRootClass, SkinTag, useHudSkin } from "./styles/third-party-skin";

export { BOARD_LAP_EVENT, signalBoardLap, towerLines, type BoardLapDetail };

/** How long a lap's end keeps the board open (ms) */
const LAP_END_OPEN_MS = 10_000;
/** A board read this recently is shown as it is when the widget opens (ms) */
const FRESH_MS = 60_000;
/** While it stays open, it is read again this often (ms) */
const REFRESH_OPEN_MS = 4 * 60_000;
/**
 * A lap's end without a new best of the player's own (which reads the board at once) reads it again only when older
 * than this (ms): until then only other drivers' laps move the player's place, and a read for every lap of every
 * player kept the boards' database busy
 */
const LAP_END_FRESH_MS = 4 * 60_000;
/** After a lap, how long to wait for its upload's answer before reading the board anyway (ms) */
const RESULT_WAIT_MS = 4_000;

const MODES: readonly BoardWidgetMode[] = ["lapEnd", "open", "closed"];

/** What the widget last read for a board, kept across remounts (the HUD hides and comes back) */
interface Read {
  at: number;
  page: BoardPage | null;
  totals: CircuitTotals | null;
}
const reads = new Map<string, Read>();

export interface BoardWidgetProps {
  trackId: string;
  /** The circuit's name for the cap ("Sachsenring") */
  trackName: string;
  vehicle: VehicleModelId;
  driverName: string;
  /** Which realism leaderboard to show ("full" by default; casual/standard show their own board) */
  realism?: SimRealism;
  mode: BoardWidgetMode;
  onChangeMode: (mode: BoardWidgetMode) => void;
  /** The key that opens and folds it, as its cap reads ("J"); none when unbound */
  keyName?: string;
}

/** The cursor on the widget's controls, for the keys only (a click lets go of the focus at once, see `letGo`) */
const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-lc-volt";

/** Keeps a pressed HUD control from holding the focus: Space (boost) must never press it again */
const letGo = (e: React.SyntheticEvent<HTMLElement>) => e.currentTarget.blur();

/**
 * The circuit's name in the board's header: all of it, on up to two lines, a long single word broken where the line
 * ends. The board is 264 px wide and the folded row shares it with the place and two buttons, so one line with an
 * ellipsis cut "Bridgehampton" at "BRIDGEH…" (playtest); the header grows a line instead (`min-h-*`)
 */
const TITLE_WRAP = "min-w-0 flex-1 line-clamp-2 leading-[1.12] [overflow-wrap:anywhere]";

const BoardWidgetImpl: React.FC<BoardWidgetProps> = ({ trackId, trackName, vehicle, driverName, realism = "full", mode, onChangeMode, keyName }) => {
  const tx = useTranslations("hud.boardWidget");
  const tc = useTranslations("board.conditions");
  const skin = useHudSkin();
  const name = driverName.trim();
  const physics = lapPhysicsVersion(vehicle, trackId);
  const boardKey = `${trackId}|${vehicle}|${physics}|${realism}|${driverNameKey(name)}`;
  /** The board shown now: a read that answers after the car, circuit or name changed is cached, never shown */
  const shownKey = useRef(boardKey);
  useLayoutEffect(() => {
    shownKey.current = boardKey;
  }, [boardKey]);
  const [read, setRead] = useState<Read | null>(() => reads.get(boardKey) ?? null);
  /** The place an upload just gave the lap, shown at once while the board is read again */
  const [justSet, setJustSet] = useState<{ rank: number; total: number | null } | null>(null);

  // Open or folded: the mode's own state, which the key and a click turn over, and a lap's end opens for a while
  const [toggled, setToggled] = useState<{ mode: BoardWidgetMode; open: boolean } | null>(null);
  const [lapOpenUntil, setLapOpenUntil] = useState(0);
  const lapOpen = lapOpenUntil > 0;
  const open = toggled && toggled.mode === mode ? toggled.open : mode === "open" || (mode === "lapEnd" && lapOpen);
  /** Open because a lap ended, not because the player opened it: the opening reads the board as a lap's end does */
  const openedByLap = useRef(false);
  openedByLap.current = !(toggled && toggled.mode === mode) && mode === "lapEnd" && lapOpen;
  const [menu, setMenu] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  /**
   * Rows the open tower has room for: down to the HUD panels below it in its corner (`data-hud-floor`: the tyres, the
   * trace, the key hints), at the HUD's size. Measured when it opens and when the window changes, never per frame.
   */
  const [rowsRoom, setRowsRoom] = useState(99);
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const el = rootRef.current;
      if (!el) return;
      const box = el.getBoundingClientRect();
      const scale = el.offsetWidth > 0 ? box.width / el.offsetWidth : 1;
      let floor = window.innerHeight - 12;
      // The corner's own panels, and on a narrower window the centre pod or dash and the MFD where they reach under it
      for (const below of document.querySelectorAll<HTMLElement>("[data-hud-floor], [data-hud-avoid]")) {
        const b = below.getBoundingClientRect();
        if (b.height < 1 || b.right <= box.left || b.left >= box.right || b.top <= box.top) continue;
        floor = Math.min(floor, b.top - 10);
      }
      // What its own corner group holds under it (the Telemetry layout's lap analysis) moves down with it
      let group: HTMLElement | null = el.parentElement;
      while (group && getComputedStyle(group).position !== "absolute") group = group.parentElement;
      const under = group ? Math.max(0, group.getBoundingClientRect().bottom - box.bottom) : 0;
      setRowsRoom(Math.floor(((floor - box.top - under) / scale - CHROME_PX) / ROW_PX));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, read]);

  /** Reads the board, unless the last read is younger than `freshMs` (0: always) */
  const load = useCallback(
    async (freshMs: number) => {
      const known = reads.get(boardKey);
      if (freshMs > 0 && known && Date.now() - known.at < freshMs) {
        setRead(known);
        return;
      }
      const [page, totals] = await Promise.all([
        fetchBoardPage(trackId, vehicle, { physics, filter: { realism }, name: name || undefined, limit: TOP, near: name ? NEAR : undefined }).catch(() => null),
        fetchCircuitTotals(trackId, vehicle, physics, undefined, realism).catch(() => null),
      ]);
      // A failed read keeps what was shown; a first failed read shows nothing (the board may be off)
      const next: Read = { at: Date.now(), page: page ?? known?.page ?? null, totals: totals ?? known?.totals ?? null };
      reads.set(boardKey, next);
      if (shownKey.current !== boardKey) return;
      setRead(next);
      if (page) setJustSet(null);
    },
    [boardKey, trackId, vehicle, physics, realism, name],
  );

  // On mount, and for another circuit, car or name: the board as last read, read again when older than a few minutes
  useEffect(() => {
    const known = reads.get(boardKey);
    setRead(known ?? null);
    if (!known || Date.now() - known.at > REFRESH_OPEN_MS) void load(0);
  }, [boardKey, load]);

  // Opened: read again unless just read (a lap's end opening it: as a lap's end reads); while it stays open, every few
  // minutes
  useEffect(() => {
    if (!open) return;
    void load(openedByLap.current ? LAP_END_FRESH_MS : FRESH_MS);
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(0);
    }, REFRESH_OPEN_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void load(REFRESH_OPEN_MS);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [open, load]);

  // The bound key (or pad button): opens or folds it; folding a lap's-end opening ends it
  useEffect(() => {
    const onKey = () => {
      setLapOpenUntil(0);
      setToggled((t) => ({ mode, open: !(t && t.mode === mode ? t.open : mode === "open" || (mode === "lapEnd" && lapOpen)) }));
    };
    window.addEventListener(HUD_TOGGLE_EVENT.board, onKey);
    return () => window.removeEventListener(HUD_TOGGLE_EVENT.board, onKey);
  }, [mode, lapOpen]);

  // A lap's end: opens it for ten seconds (open at lap end), and reads the board once the upload has answered
  const resultTimer = useRef<number | null>(null);
  useEffect(() => {
    const onLap = (e: Event) => {
      const detail = (e as CustomEvent<BoardLapDetail>).detail;
      if (!detail) return;
      if (mode === "lapEnd") {
        setToggled(null);
        setLapOpenUntil(Date.now() + LAP_END_OPEN_MS);
      }
      if (resultTimer.current !== null) window.clearTimeout(resultTimer.current);
      resultTimer.current = null;
      if (detail.kind === "result") {
        if (!detail.realism || detail.realism === realism) {
          setJustSet({ rank: detail.rank, total: detail.total });
          void load(0);
        }
      } else {
        // No new place from an upload by the time it had to answer: read it then, if older than a few minutes
        resultTimer.current = window.setTimeout(() => void load(LAP_END_FRESH_MS), RESULT_WAIT_MS);
      }
    };
    window.addEventListener(BOARD_LAP_EVENT, onLap);
    return () => {
      window.removeEventListener(BOARD_LAP_EVENT, onLap);
      if (resultTimer.current !== null) window.clearTimeout(resultTimer.current);
    };
  }, [mode, realism, load]);

  // A lap's-end opening folds again after ten seconds
  useEffect(() => {
    if (!lapOpenUntil) return;
    const id = window.setTimeout(() => setLapOpenUntil(0), Math.max(0, lapOpenUntil - Date.now()));
    return () => window.clearTimeout(id);
  }, [lapOpenUntil]);

  // The gear's menu closes on a press anywhere else
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener("pointerdown", away, { capture: true });
    return () => window.removeEventListener("pointerdown", away, { capture: true });
  }, [menu]);

  const page = read?.page ?? null;
  // Nothing read (the board is off or out of reach): no widget rather than an empty one
  if (!page) return null;
  const me = page.me;
  const rank = justSet?.rank ?? me?.pos ?? null;
  const total = justSet?.total ?? page.total;
  const place = rank !== null ? tx("place", { rank, total: formatCount(total) }) : null;
  const lines = towerLines(page, driverNameKey(name), rowsRoom);
  // Wide enough for the longest place shown ("1284"), the same on every row so the codes line up
  const maxPos = lines.reduce((m, l) => ("pos" in l ? Math.max(m, l.pos) : m), 0);
  const posCol = { "--lc-pos-w": `max(26px, ${String(maxPos).length}ch)` } as React.CSSProperties;
  const laps = read?.totals?.laps ?? null;

  const toggle = () => {
    setLapOpenUntil(0);
    setToggled({ mode, open: !open });
  };
  const modeLabel = (m: BoardWidgetMode) => tx(`modes.${m}`);
  const foldLabel = keyName ? tx("foldKey", { key: keyName }) : tx("fold");
  const openLabel = keyName
    ? place
      ? tx("openKey", { key: keyName, circuit: trackName, place })
      : tx("openKeyNoTime", { key: keyName, circuit: trackName })
    : place
      ? tx("open", { circuit: trackName, place })
      : tx("openNoTime", { circuit: trackName });
  const drivers = tx("drivers", { total, count: formatCount(total) });

  if (skin !== null) {
    const gearButton = (
      <SkinButton
        aria-label={tx("gear")}
        aria-haspopup="menu"
        aria-expanded={menu}
        active={menu}
        soft
        title={tx("gear")}
        onClick={(e) => {
          letGo(e);
          setMenu((m) => !m);
        }}
        className="size-6.5 shrink-0"
      >
        <Icon name="settings" size="xs" className="size-3.5" />
      </SkinButton>
    );

    const dropdownMenu = menu ? (
      <SkinPanel
        cut="sm"
        role="menu"
        aria-label={tx("modeMenu")}
        className="absolute top-full end-0 z-20 mt-1.5 w-44"
        innerClassName="flex flex-col gap-0.5 p-1"
      >
        {MODES.map((m) => (
          <SkinButton
            key={m}
            role="menuitemradio"
            aria-checked={m === mode}
            active={m === mode}
            soft
            onClick={(e) => {
              letGo(e);
              setMenu(false);
              setToggled(null);
              setLapOpenUntil(0);
              onChangeMode(m);
            }}
            className="h-8 justify-start px-2.5 text-start text-[12px] font-semibold"
          >
            <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
              {m === mode ? <Icon name="check" size="xs" className="size-3.5" /> : null}
            </span>
            {modeLabel(m)}
          </SkinButton>
        ))}
      </SkinPanel>
    ) : null;

    return (
      <div ref={rootRef} className={`pointer-events-auto relative w-[264px] max-w-full ${skinRootClass(skin) ?? ""}`} data-hud-board>
        {open ? (
          <SkinPanel cut="md" role="region" aria-label={tx("region")}>
            <button
              type="button"
              onClick={(e) => {
                letGo(e);
                toggle();
              }}
              aria-expanded
              aria-label={foldLabel}
              title={trackName}
              className={`flex min-h-11 w-full cursor-pointer items-center gap-2.5 py-1.5 pe-2.5 ps-3 text-start ${skinCss.headerBar} ${skinCss.ink}`}
            >
              <span className={`${TITLE_WRAP} text-[15px] font-bold tracking-[0.04em] uppercase`}>{trackName}</span>
              {realism !== "full" ? (
                <SkinTag className="shrink-0 px-1.5 py-0.5 text-[10px] font-bold uppercase">
                  {tc(realism)}
                </SkinTag>
              ) : null}
              {rank !== null ? (
                <span className="inline-flex shrink-0 items-center gap-1">
                  <SkinTag tone="accent" filled className="px-1.5 py-0.5 text-[11px] font-bold">
                    P{rank}
                  </SkinTag>
                  <span className={`lc-data text-[11px] ${skinCss.inkDim}`}>/{formatCount(total)}</span>
                </span>
              ) : (
                <span className={`lc-data shrink-0 text-[11px] ${skinCss.inkDim}`}>{drivers}</span>
              )}
            </button>
            {lines.length === 0 ? (
              <p className={`lc-data m-0 px-3 py-3 text-[12px] ${skinCss.inkDim}`}>{tx("noTimes")}</p>
            ) : (
              <ol className="m-0 flex list-none flex-col gap-0.5 px-1.5 pt-1.5 pb-1.5">
                {lines.map((l) =>
                  "gap" in l ? (
                    <li key={l.key} aria-label={tx("placesBetween")} className={`flex h-5 items-center justify-center ${skinCss.inkDim}`}>
                      <Icon name="more" size="xs" className="size-3.5" />
                    </li>
                  ) : (
                    <li
                      key={`${l.pos}-${l.entry.code}`}
                      title={l.entry.name}
                      style={posCol}
                      aria-current={l.mine ? "true" : undefined}
                      className={`lc-data grid h-7 grid-cols-[var(--lc-pos-w,26px)_34px_minmax(0,1fr)_auto] items-center gap-1.5 pe-2.5 ps-2 text-[13px] ${skinCss.row} ${
                        l.mine ? `font-bold ${skinCss.playerRow}` : skinCss.ink
                      }`}
                    >
                      <span className={`text-center ${skinCss.pos} ${l.mine ? "" : skinCss.inkDim}`}>{l.pos}</span>
                      <span className="tracking-[0.1em]">{l.entry.code.slice(0, 3)}</span>
                      <span dir="auto" className={`truncate text-start font-sans text-[12px] ${l.mine ? "" : skinCss.inkSoft}`}>{l.entry.name}</span>
                      <span className="text-end text-[12px]">{formatLapTime(l.entry.lapTimeMs)}</span>
                    </li>
                  ),
                )}
              </ol>
            )}
            <div className={`flex h-8 items-center gap-2 border-t pe-1 ps-3 ${skinCss.divider}`}>
              <span className={`flex-1 ${skinCss.label}`}>{tx("lapsDriven")}</span>
              <span className={`lc-data text-[11px] ${skinCss.inkSoft}`}>{laps !== null ? formatCount(laps) : "--"}</span>
              {gearButton}
            </div>
          </SkinPanel>
        ) : (
          <SkinPanel cut="sm" innerClassName="flex min-h-9 items-center gap-1.5 py-1 pe-1.5 ps-3">
            <button
              type="button"
              onClick={(e) => {
                letGo(e);
                toggle();
              }}
              aria-expanded={false}
              aria-label={openLabel}
              title={trackName}
              className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-start ${skinCss.ink}`}
            >
              <span className={`${TITLE_WRAP} text-[13px] font-bold uppercase`}>{trackName}</span>
              {realism !== "full" ? (
                <SkinTag className="shrink-0 px-1.5 py-0.5 text-[10px] font-bold uppercase">
                  {tc(realism)}
                </SkinTag>
              ) : null}
              <span className={`lc-data shrink-0 text-[12px] ${skinCss.ink}`}>
                {place ?? <span className={skinCss.inkDim}>{tx("noTime")}</span>}
              </span>
              <Icon name="expand" size="xs" className={`size-3.5 shrink-0 ${skinCss.inkDim}`} />
            </button>
            {gearButton}
          </SkinPanel>
        )}
        {dropdownMenu}
      </div>
    );
  }

  const gear = (
    <div className="relative">
      <button
        type="button"
        aria-label={tx("gear")}
        aria-haspopup="menu"
        aria-expanded={menu}
        title={tx("gear")}
        onClick={(e) => {
          letGo(e);
          setMenu((m) => !m);
        }}
        className={`relative inline-flex size-7 items-center justify-center rounded-lc-nub text-lc-slate pointer-fine:after:absolute pointer-fine:after:-inset-1 transition-colors duration-150 ease-lc hover:bg-white/8 hover:text-lc-chalk aria-expanded:bg-white/8 aria-expanded:text-lc-chalk ${FOCUS}`}
      >
        <Icon name="settings" size="xs" className="size-3.5" />
      </button>
      {menu ? (
        <div role="menu" aria-label={tx("modeMenu")} className={`absolute top-full end-0 z-10 mt-1.5 flex w-44 flex-col rounded-lc-row p-1 ${HUD_GLASS}`}>
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={m === mode}
              onClick={(e) => {
                letGo(e);
                setMenu(false);
                setToggled(null);
                setLapOpenUntil(0);
                onChangeMode(m);
              }}
              className={`flex h-8 items-center gap-2 rounded-lc-nub px-2.5 text-start text-[12px] font-semibold text-lc-fog transition-colors duration-150 ease-lc hover:bg-white/8 hover:text-lc-chalk aria-checked:text-lc-chalk ${FOCUS}`}
            >
              <span className="inline-flex size-3.5 shrink-0 items-center justify-center">{m === mode ? <Icon name="check" size="xs" className="size-3.5" /> : null}</span>
              {modeLabel(m)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );

  return (
    <div ref={rootRef} className="pointer-events-auto w-[264px] max-w-full" data-hud-board>
      {open ? (
        <section aria-label={tx("region")} className={`overflow-visible rounded-lc-tile ${HUD_GLASS}`}>
          {/* The cap: the circuit and the place, white, as the timing tower's */}
          <button
            type="button"
            onClick={(e) => {
              letGo(e);
              toggle();
            }}
            aria-expanded
            aria-label={foldLabel}
            title={trackName}
            className={`flex min-h-11 w-full items-center gap-2.5 rounded-t-lc-tile rounded-b-lc-row bg-lc-chalk py-1.5 pe-2.5 ps-3 text-start text-lc-void ${FOCUS}`}
          >
            <span className={`lc-disp ${TITLE_WRAP} text-[17px]`}>{trackName}</span>
            {realism !== "full" ? (
              <span className="shrink-0 rounded bg-lc-void/12 px-1.5 py-0.5 text-[10px] font-bold tracking-[0.06em] uppercase text-lc-void/80">
                {tc(realism)}
              </span>
            ) : null}
            {rank !== null ? (
              <span className="inline-flex shrink-0 items-center gap-1">
                <PositionBadge position={rank} player size="sm" />
                <span className="lc-data text-[11px] text-lc-void/60">/{formatCount(total)}</span>
              </span>
            ) : (
              <span className="lc-data shrink-0 text-[11px] text-lc-void/60">{drivers}</span>
            )}
          </button>
          {lines.length === 0 ? (
            <p className="lc-data m-0 px-3 py-3 text-[12px] text-lc-slate">{tx("noTimes")}</p>
          ) : (
            <ol className="m-0 list-none pt-1.5 pb-1">
              {lines.map((l) =>
                "gap" in l ? (
                  <li key={l.key} aria-label={tx("placesBetween")} className="flex h-5 items-center justify-center text-lc-slate">
                    <Icon name="more" size="xs" className="size-3.5" />
                  </li>
                ) : (
                  <li
                    key={`${l.pos}-${l.entry.code}`}
                    title={l.entry.name}
                    style={posCol}
                    aria-current={l.mine ? "true" : undefined}
                    className={`lc-data grid h-7 grid-cols-[var(--lc-pos-w,26px)_34px_minmax(0,1fr)_auto] items-center gap-1.5 pe-2.5 ps-2 text-[13px] ${
                      l.mine ? "bg-lc-volt text-lc-void" : "text-lc-chalk"
                    }`}
                  >
                    <span className={`text-center ${l.mine ? "" : "text-lc-slate"}`}>{l.pos}</span>
                    <span className="tracking-[0.1em]">{l.entry.code.slice(0, 3)}</span>
                    <span className="flex min-w-0 items-center gap-1">
                      <span dir="auto" className={`truncate font-sans text-[12px] ${l.mine ? "" : "text-lc-fog"}`}>{l.entry.name}</span>
                      <InputIcon input={l.entry.conditions?.input} className={l.mine ? "" : "text-lc-slate"} />
                      <LapFlagIcons damage={l.entry.conditions?.damage} assists={l.entry.conditions?.assists} className={l.mine ? "" : "text-lc-slate"} />
                    </span>
                    <span className="text-end text-[12px]">{formatLapTime(l.entry.lapTimeMs)}</span>
                  </li>
                ),
              )}
            </ol>
          )}
          {/* The foot: how many laps the circuit has seen in this car, and the gear */}
          <div className="flex h-8 items-center gap-2 border-t border-white/7 pe-1 ps-3">
            <span className={`${HUD_LBL} flex-1`}>{tx("lapsDriven")}</span>
            <span className="lc-data text-[11px] text-lc-fog">{laps !== null ? formatCount(laps) : "--"}</span>
            {gear}
          </div>
        </section>
      ) : (
        <div className={`flex min-h-9 items-center gap-1 rounded-lc-row py-1 pe-1 ps-3 ${HUD_GLASS}`}>
          <button
            type="button"
            onClick={(e) => {
              letGo(e);
              toggle();
            }}
            aria-expanded={false}
            aria-label={openLabel}
            title={trackName}
            className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-lc-nub text-start text-lc-chalk ${FOCUS}`}
          >
            <span className={`lc-disp ${TITLE_WRAP} text-[14px]`}>{trackName}</span>
            {realism !== "full" ? (
              <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold tracking-[0.06em] uppercase text-lc-fog">
                {tc(realism)}
              </span>
            ) : null}
            <span className="lc-data shrink-0 text-[12px] text-lc-chalk">{place ?? <span className="text-lc-slate">{tx("noTime")}</span>}</span>
            <Icon name="expand" size="xs" className="size-3.5 shrink-0 text-lc-slate" />
          </button>
          {gear}
        </div>
      )}
    </div>
  );
};

/** The lap board while driving: passed over by the HUD's own renders while its props stay the same */
export const BoardWidget = memo(BoardWidgetImpl);

/**
 * A screen large enough for the board: at least 1280 × 720. Narrower, the top-centre column (the launch hint, race
 * control's notices) reaches over the top-left corner where the Wheel dash and Minimal layouts put the board
 */
const LARGE_QUERY = "(min-width: 80rem) and (min-height: 45rem)";
const subscribeLarge = (onChange: () => void) => {
  const query = window.matchMedia(LARGE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/** True on a screen large enough for the lap board: below it the board is not mounted at all (no reads, no key) */
export function useLargeScreen(): boolean {
  return useSyncExternalStore(subscribeLarge, () => window.matchMedia(LARGE_QUERY).matches, () => false);
}
