"use client";

/**
 * Watching a private room's race with no car of its own on the road: a spectator, or the room's host (or a member it
 * made race director) running the race from outside it. The cars come from the host over WebRTC, as a driver's do.
 *
 *  - the timing tower: every car's place, gap, pit lane and penalties; a car picked follows it, and a race director
 *    calls it from there (RaceDirectorDialog)
 *  - the car followed: its driver, speed, gear and pedals, with the cameras and the cars to cycle through, or the
 *    camera picking the closest fight itself
 *  - race control's calls as they come, and the flag over the race
 *  - a race director's race control: the flags, a message to everyone, a restart (RaceControlConsole)
 *  - the classification once it is final
 *
 * As a league's broadcast feed (broadcast-feed.ts), the same without a control: no buttons, nothing to click, the lap
 * and the flag up top and no word of a delay.
 */
import React, { useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, IconButton } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { FlagBadge } from "@/components/ui/badges/FlagBadge";
import type { LobbyState, StewardCall } from "@/lib/net/wire";
import type { RaceStatus } from "@/types/f1";
import type { WatchUi } from "@/lib/drive-session";
import { formatGap, formatLapTime, HUD_GLASS } from "./hud-format";
import { RaceDirectorDialog, useCallLabel, type RaceDirectorProps } from "./RaceDirectorDialog";
import { FLAG_DRAWN, RaceControlConsole, useFlagWords } from "./RaceControlConsole";

export interface WatchHudProps {
  watch: WatchUi;
  /** The race watched (absent in the lobby, between races) */
  race?: RaceStatus;
  lobby: LobbyState | null;
  selfPeerId: string;
  /** Race control's calls this race */
  calls: readonly StewardCall[];
  /** A race director's calls and flags */
  director?: RaceDirectorProps;
  onFollow: (peerId: string | null) => void;
  onCycle: (dir: 1 | -1) => void;
  onCamera: () => void;
  /** The pause menu (the room, settings, leaving) */
  onMenu: () => void;
  /** A league's broadcast feed: the race and its graphics only, no controls (broadcast-feed.ts) */
  broadcast?: boolean;
}

/** Race control's calls shown at once */
const LOG_ROWS = 6;

export const WatchHud: React.FC<WatchHudProps> = ({ watch, race, lobby, selfPeerId, calls, director: directorProp, onFollow, onCycle, onCamera, onMenu, broadcast = false }) => {
  const tx = useTranslations("hud.watch");
  const label = useCallLabel();
  const flagWords = useFlagWords();
  // (a broadcast feed calls nothing, whoever it is)
  const director = broadcast ? undefined : directorProp;
  const clickable = broadcast ? "" : "pointer-events-auto";
  const [directing, setDirecting] = useState<{ peerId: string; code: string; name: string } | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const standings = race?.standings ?? [];
  const leader = standings[0];
  const raceTimeS = race?.raceTimeS ?? 0;
  const codeOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of lobby?.players ?? []) m.set(p.peerId, p.code);
    for (const a of lobby?.ai ?? []) m.set(a.id, a.code);
    for (const s of standings) if (s.peerId) m.set(s.peerId, s.driverCode);
    return m;
  }, [lobby, standings]);
  // A private room's entry list: car numbers on the running order, when the host gave any
  const numberOf = useMemo(() => new Map((lobby?.players ?? []).flatMap((p) => (p.number && !p.spectator ? [[p.peerId, p.number] as const] : []))), [lobby]);
  const log = useMemo(
    () => calls.filter((c) => c.kind !== "investigation" && c.kind !== "ghost").slice(-LOG_ROWS).reverse(),
    [calls]
  );
  const finalRows = race?.resultsFinal && race.results ? race.results : null;
  const focus = watch.focus;
  const flag = race?.raceFlag;
  const lapText = race
    ? race.totalLaps !== undefined
      ? tx("lapOf", { lap: Math.min(leader?.lap ?? 1, race.totalLaps), laps: race.totalLaps })
      : race.timeLeftS !== undefined
        ? tx("timeLeft", { time: formatGap(race.timeLeftS) })
        : tx("lap", { lap: leader?.lap ?? 1 })
    : null;
  const watchers = lobby?.players.filter((p) => p.spectator && !p.isHost).length ?? 0;
  // A spectator who isn't a race director sees the room late when the host says so (the host sends it all late)
  const me = lobby?.players.find((p) => p.peerId === selfPeerId);
  const delayS = me?.spectator && !me.director && !me.isHost ? (lobby?.settings.watchDelayS ?? 0) : 0;

  return (
    <div dir="ltr" className="lc-safe-frame pointer-events-none fixed z-20 select-none p-3 sm:p-4">
      {/* The session: watching, the lap or time, the flag over the race */}
      <div className="absolute top-3 left-1/2 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2 sm:top-4">
        {broadcast ? (
          lapText ? (
            <div role="status" className={`inline-flex h-10 items-center rounded-full px-5 text-lc-chalk ${HUD_GLASS}`}>
              <span className="lc-data text-[17px]">{lapText}</span>
            </div>
          ) : null
        ) : (
          <div role="status" className={`inline-flex h-9 items-center gap-2.5 rounded-full ps-3 pe-4 text-lc-chalk ${HUD_GLASS}`}>
            <span className={`size-2 rounded-full ${delayS > 0 ? "bg-lc-caution" : "bg-lc-loss"}`} aria-hidden />
            <span className="lc-disp text-[15px]">{delayS > 0 ? tx("delayed", { seconds: delayS }) : race ? tx("live") : tx("watchingLobby")}</span>
            {lapText ? <span className="lc-data text-[14px] text-lc-slate">{lapText}</span> : null}
            {watchers > 0 ? (
              <span className="lc-data inline-flex items-center gap-1 text-[13px] text-lc-slate" title={tx("watchers", { count: watchers })}>
                <Icon name="show" size="xs" />
                {watchers}
              </span>
            ) : null}
          </div>
        )}
        {flag ? (
          <FlagBadge flag={FLAG_DRAWN[flag.kind]} size="md" variant="solid">
            {flagWords(
              {
                id: "",
                kind: flag.kind,
                n: 0,
                atS: 0,
                limitKmh: flag.limitKmh,
                laps: flag.laps,
                ...(flag.ending ? { greenAtS: raceTimeS + (flag.greenInS ?? 0) } : {}),
              },
              raceTimeS
            )}
          </FlagBadge>
        ) : null}
        {broadcast ? null : (
          <div className="pointer-events-auto flex items-center gap-1.5">
            {director && race ? (
              <Button size="sm" variant="primary" icon={<Icon name="penalty" />} onClick={() => setConsoleOpen(true)}>
                {tx("raceControl")}
              </Button>
            ) : null}
            <IconButton size="sm" variant="secondary" icon={<Icon name="menu" />} aria-label={tx("menu")} onClick={onMenu} />
          </div>
        )}
      </div>

      {/* The timing tower */}
      {standings.length > 0 ? (
        <ol
          aria-label={tx("tower")}
          className={`${clickable} absolute top-16 left-3 m-0 flex max-h-[calc(100%-180px)] w-[min(290px,46vw)] list-none flex-col overflow-y-auto rounded-lc-row p-1 sm:left-4 ${HUD_GLASS}`}
        >
          {standings.map((s, i) => {
            const id = s.peerId;
            const followed = id !== undefined && id === watch.focusId;
            const pending = id ? director?.toServe?.().get(id) : undefined;
            return (
              <li key={id ?? s.driverCode} className="flex items-stretch">
                <button
                  type="button"
                  disabled={!id}
                  tabIndex={broadcast ? -1 : undefined}
                  onClick={() => id && onFollow(id)}
                  aria-current={followed || undefined}
                  title={tx("follow", { name: s.name ?? s.driverCode })}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-[6px] px-2 py-1 text-start ${followed ? "bg-white/12" : broadcast ? "" : "hover:bg-white/6"}`}
                >
                  <span className="lc-data w-5 text-end text-[13px] text-lc-slate">{i + 1}</span>
                  <span className="h-4 w-1 rounded-full" style={{ background: s.teamColorHex }} aria-hidden />
                  {numberOf.size > 0 ? <span className="lc-data w-7 text-end text-[12px] text-lc-fog">{id ? numberOf.get(id) : ""}</span> : null}
                  <span className="lc-mono w-10 text-[14px] font-bold text-lc-chalk">{s.driverCode}</span>
                  <span className="lc-data min-w-0 flex-1 truncate text-end text-[13px] text-lc-chalk">
                    {s.retired ? (s.dq ? tx("dq") : tx("out")) : s.finished ? tx("flag") : i === 0 ? tx("leader") : `+${formatGap(s.gapToLeaderS)}`}
                  </span>
                  {s.inPit ? <span className="lc-data rounded bg-lc-azure/25 px-1 text-[11px] text-lc-chalk">{tx("pit")}</span> : null}
                  {pending && pending.length > 0 ? (
                    <span className="lc-data rounded bg-lc-caution/25 px-1 text-[11px] text-lc-chalk" title={tx("toServe")}>
                      {pending[0].kind === "drive_through" ? tx("dt") : tx("sg", { seconds: pending[0].seconds })}
                    </span>
                  ) : null}
                  {s.penaltyS ? <span className="lc-data text-[11px] text-lc-loss">+{Math.round(s.penaltyS)}</span> : null}
                </button>
                {director && id ? (
                  <IconButton
                    size="sm"
                    variant="ghost"
                    icon={<Icon name="penalty" size="xs" />}
                    aria-label={tx("callDriver", { name: s.name ?? s.driverCode })}
                    onClick={() => setDirecting({ peerId: id, code: s.driverCode, name: s.name ?? s.driverCode })}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}

      {/* Race control's calls as they come */}
      {log.length > 0 ? (
        <ul aria-label={tx("raceControlLog")} className={`absolute top-16 right-3 m-0 flex w-[min(320px,44vw)] list-none flex-col gap-1 rounded-lc-row p-2 sm:right-4 ${HUD_GLASS}`}>
          {log.map((c) => (
            <li key={c.n} className="flex items-baseline gap-2 text-[13px] text-lc-chalk">
              <span className="lc-mono w-12 shrink-0 text-lc-slate">{formatLapTime(Math.round(Math.max(0, c.atS) * 1000)).replace(/\.\d+$/, "")}</span>
              <span className="lc-mono shrink-0 font-bold">{c.all ? tx("all") : (codeOf.get(c.peer) ?? "—")}</span>
              <span className="min-w-0 truncate">{label(c)}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {/* The classification once final */}
      {finalRows ? (
        <div className={`${clickable} absolute top-1/2 left-1/2 w-[min(520px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-lc-row p-4 ${HUD_GLASS}`}>
          <h2 className="lc-disp m-0 mb-3 flex items-center gap-2 text-[20px] text-lc-chalk">
            <Icon name="chequered" />
            {tx("result")}
          </h2>
          <ol className="m-0 flex list-none flex-col gap-1 p-0">
            {finalRows.map((r) => (
              <li key={r.driverCode} className="flex items-center gap-3 text-[14px] text-lc-chalk">
                <span className="lc-data w-6 text-end text-lc-slate">{r.dnf ? "—" : r.position}</span>
                <span className="h-4 w-1 rounded-full" style={{ background: r.teamColorHex }} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{r.name ?? r.driverCode}</span>
                <span className="lc-data text-lc-slate">
                  {r.dq
                    ? tx("dq")
                    : r.dnf
                      ? tx("out")
                      : r.lapsDown > 0
                        ? tx("lapsDown", { laps: r.lapsDown })
                        : r.gapS === null || r.gapS <= 0
                          ? formatLapTime(Math.round((r.finishTimeS ?? 0) * 1000))
                          : `+${formatGap(r.gapS)}`}
                </span>
                {r.penaltyS ? <span className="lc-data text-[12px] text-lc-loss">+{Math.round(r.penaltyS)} s</span> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {/* The car followed, and the cameras */}
      <div className="absolute bottom-3 left-1/2 flex w-[min(640px,94vw)] -translate-x-1/2 flex-col items-center gap-2 sm:bottom-4">
        {focus ? (
          <div className={`flex w-full items-center gap-3 rounded-lc-row px-3 py-2 text-lc-chalk ${HUD_GLASS}`}>
            <span className="h-9 w-1.5 rounded-full" style={{ background: focus.color }} aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="lc-disp truncate text-[18px]">{focus.name}</span>
              <span className="lc-mono text-[12px] text-lc-slate">
                {focus.code}
                {focus.inPit ? ` · ${tx("inPitLane")}` : ""}
              </span>
            </div>
            <div className="flex items-baseline gap-1">
              <span className="lc-data text-[24px] tabular-nums">{Math.round(focus.speedKmh)}</span>
              <span className="lc-hud-lbl text-[11px] text-lc-slate">km/h</span>
            </div>
            <span className="lc-data w-6 text-center text-[22px]">{focus.gear === null ? "–" : focus.gear <= 0 ? (focus.gear === 0 ? "N" : "R") : focus.gear}</span>
            <div className="flex h-9 items-end gap-1" aria-hidden>
              <span className="w-2 rounded-sm bg-lc-gain" style={{ height: `${Math.round(Math.max(0.06, focus.throttle) * 100)}%` }} />
              <span className="w-2 rounded-sm bg-lc-loss" style={{ height: `${Math.round(Math.max(0.06, focus.brake) * 100)}%` }} />
            </div>
          </div>
        ) : (
          <div role="status" className={`rounded-lc-row px-4 py-2 text-[14px] text-lc-chalk ${HUD_GLASS}`}>
            {tx("noCars")}
          </div>
        )}
        {broadcast ? null : (
          <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-1.5">
            <IconButton size="sm" variant="secondary" icon={<Icon name="previous" />} aria-label={tx("previousCar")} onClick={() => onCycle(-1)} />
            <Button size="sm" variant={watch.auto ? "primary" : "secondary"} onClick={() => onFollow(null)} aria-pressed={watch.auto}>
              {tx("auto")}
            </Button>
            <IconButton size="sm" variant="secondary" icon={<Icon name="next" />} aria-label={tx("nextCar")} onClick={() => onCycle(1)} />
            <Button size="sm" variant="secondary" icon={<Icon name="camera" />} onClick={onCamera}>
              {tx("camera")}
            </Button>
          </div>
        )}
      </div>

      {director ? (
        <>
          <RaceDirectorDialog driver={directing} onClose={() => setDirecting(null)} director={director} />
          <RaceControlConsole open={consoleOpen} onClose={() => setConsoleOpen(false)} director={director} raceTimeS={raceTimeS} selfPeerId={selfPeerId} />
        </>
      ) : null}
    </div>
  );
};
