"use client";

/**
 * A league's broadcast feed between races (broadcast-feed.ts): one full-screen card over whatever the game shows then
 * (the title, a circuit loading, the room between races), so a stream never shows a menu. The next race (its circuit
 * and length) and the room's state, then one table at a time: the last race's result and the entry list (with the
 * host's car numbers and teams) in turn, or qualifying's times while it runs. The room code is never shown. When the
 * room asks for a password, a field for it: typed once in OBS's Interact window.
 */
import React, { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, TextField } from "@/components/ui";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";
import { TRACKS } from "@/lib/track-registry";
import { maskRoomCodesInText } from "@/lib/net/invite-room";
import type { LobbyState } from "@/lib/net/wire";
import type { P2PConnectionStatus } from "@/lib/sim/multiplayer-sync";
import type { RaceResultEntry } from "@/types/f1";
import { formatGap, formatLapTime } from "./hud-format";

export interface BroadcastResult {
  trackId: string;
  rows: readonly RaceResultEntry[];
}

export interface BroadcastCardProps {
  lobby: LobbyState | null;
  connection: P2PConnectionStatus;
  /** The room the feed is for (masked wherever a line names it) */
  roomCode: string | null;
  /** The last race this feed watched to its final result */
  lastResult: BroadcastResult | null;
  /** The room asked for its password: join again with this one */
  onPassword: (password: string) => void;
}

/** A circuit's name, with the layout when the venue has more than one */
const circuitName = (id: string) => {
  const t = TRACKS.find((x) => x.id === id);
  if (!t) return id;
  return TRACKS.some((o) => o.id !== t.id && o.name === t.name) ? `${t.name} · ${t.layout}` : t.name;
};

/** Rows a column holds before the table goes on in the next one */
const COLUMN_ROWS = 12;
/** How long the last result and the entry list each stay up when both are there (ms) */
const PAGE_MS = 15_000;

interface Entry {
  key: string;
  code: string;
  name: string;
  color: string;
  number?: string;
  team?: string;
  ai?: boolean;
}

export const BroadcastCard: React.FC<BroadcastCardProps> = ({ lobby, connection, roomCode, lastResult, onPassword }) => {
  const tx = useTranslations("hud.watch.broadcast");
  const tw = useTranslations("hud.watch");
  const [password, setPassword] = useState("");
  const settings = lobby?.settings;
  const qualifying = lobby?.session?.phase === "qualifying" ? lobby.session : null;

  const entries = useMemo<Entry[]>(() => {
    if (!lobby) return [];
    const drivers: Entry[] = lobby.players
      .filter((p) => !p.spectator)
      .map((p) => ({ key: p.peerId, code: p.code, name: p.name, color: p.color, number: p.number, team: p.team }));
    // Numbered cars first, by number; then the rest by name
    drivers.sort((a, b) =>
      a.number && b.number ? Number(a.number) - Number(b.number) || a.number.localeCompare(b.number) : a.number ? -1 : b.number ? 1 : a.name.localeCompare(b.name)
    );
    const ai: Entry[] = (lobby.ai ?? []).map((a) => ({ key: a.id, code: a.code, name: a.name, color: a.color, ai: true }));
    return [...drivers, ...ai];
  }, [lobby]);
  const byPeer = useMemo(() => new Map(entries.map((e) => [e.key, e])), [entries]);

  // The last result and the entry list take turns
  const hasResult = lastResult !== null && lastResult.rows.length > 0;
  const [resultUp, setResultUp] = useState(true);
  useEffect(() => {
    if (!hasResult) return;
    setResultUp(true);
    const id = window.setInterval(() => setResultUp((r) => !r), PAGE_MS);
    return () => window.clearInterval(id);
  }, [hasResult, lastResult]);

  const status: { text: string; tone: "live" | "wait" | "error" } = (() => {
    if (connection.passwordRefused) return { text: connection.passwordRefused === "wrong" ? tx("passwordWrong") : tx("passwordTitle"), tone: "error" };
    if (connection.state === "error") return { text: maskRoomCodesInText(connection.statusText || tx("unreachable"), [roomCode, connection.roomCode], true), tone: "error" };
    if (!lobby) return { text: tx("joining"), tone: "wait" };
    if (qualifying) return { text: tx("qualifying"), tone: "live" };
    if (lobby.race) return { text: tx("raceStarting"), tone: "live" };
    return { text: tx("waiting"), tone: "wait" };
  })();

  const length = settings ? (settings.raceMinutes ? tx("minutes", { count: settings.raceMinutes }) : tx("laps", { count: settings.laps })) : null;
  const heading = "lc-hud-lbl m-0 text-[clamp(12px,1.1vw,20px)] tracking-[0.16em] text-lc-slate uppercase";

  let table: React.ReactNode;
  if (qualifying) {
    table = (
      <section className="flex min-w-0 flex-col gap-2">
        <h2 className={heading}>{tx("qualifying")}</h2>
        <Columns
          rows={(qualifying.times ?? []).map((q, i) => {
            const e = byPeer.get(q.peer);
            return {
              key: q.peer,
              lead: String(i + 1),
              color: e?.color ?? "#888",
              number: e?.number,
              code: e?.code ?? "—",
              name: e?.name ?? "",
              trail: q.ms !== null ? formatLapTime(q.ms) : tx("noTime"),
            };
          })}
        />
      </section>
    );
  } else if (hasResult && resultUp) {
    table = (
      <section className="flex min-w-0 flex-col gap-2">
        <h2 className={heading}>{tx("lastRace", { circuit: circuitName(lastResult.trackId) })}</h2>
        <Columns
          rows={lastResult.rows.map((r) => ({
            key: r.id ?? r.driverCode,
            lead: r.dnf ? "—" : String(r.position),
            color: r.teamColorHex,
            number: r.id ? byPeer.get(r.id)?.number : undefined,
            code: r.driverCode,
            name: r.name,
            trail: r.dq
              ? tw("dq")
              : r.dnf
                ? tw("out")
                : r.lapsDown > 0
                  ? tw("lapsDown", { laps: r.lapsDown })
                  : r.gapS === null || r.gapS <= 0
                    ? formatLapTime(Math.round((r.finishTimeS ?? 0) * 1000))
                    : `+${formatGap(r.gapS)}`,
          }))}
        />
      </section>
    );
  } else {
    table = (
      <section className="flex min-w-0 flex-col gap-2">
        <h2 className={heading}>{tx("entryList")}</h2>
        {entries.length > 0 ? (
          <Columns
            rows={entries.map((e) => ({
              key: e.key,
              color: e.color,
              number: e.number,
              code: e.code,
              name: e.name,
              trail: e.ai ? tx("ai") : (e.team ?? ""),
              plain: !e.ai,
            }))}
          />
        ) : (
          <p className="m-0 text-[clamp(14px,1.2vw,22px)] text-lc-slate">{tx("noEntries")}</p>
        )}
      </section>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-0 z-(--z-lc-broadcast) flex flex-col overflow-hidden bg-[radial-gradient(120%_90%_at_20%_0%,rgb(255_255_255/0.06),transparent_60%)] bg-lc-void text-lc-chalk"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-[3vh] px-[5vw] py-[6vh]">
        {/* The next race */}
        <header className="flex flex-col gap-2">
          <span className="lc-hud-lbl text-[clamp(13px,1.4vw,22px)] tracking-[0.18em] text-lc-slate uppercase">{qualifying ? tx("qualifying") : tx("nextRace")}</span>
          <h1 className="lc-disp m-0 text-[clamp(32px,4.6vw,84px)] leading-[0.95]">{settings ? circuitName(settings.trackId) : " "}</h1>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[clamp(14px,1.3vw,24px)]">
            {length ? <span className="lc-data text-lc-chalk">{length}</span> : null}
            <span className={`inline-flex items-center gap-2 ${status.tone === "error" ? "text-lc-loss" : status.tone === "live" ? "text-lc-chalk" : "text-lc-slate"}`}>
              <span aria-hidden className={`size-[0.55em] rounded-full ${status.tone === "error" ? "bg-lc-loss" : status.tone === "live" ? "bg-lc-gain" : "bg-lc-slate"}`} />
              {status.text}
            </span>
          </div>
        </header>

        {connection.passwordRefused ? (
          <form
            className="flex max-w-[440px] flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (password) onPassword(password);
            }}
          >
            <TextField
              id="lc-broadcast-password"
              type="password"
              label={tx("password")}
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              hint={tx("passwordHint")}
            />
            <Button type="submit" variant="primary" disabled={!password}>
              {tx("join")}
            </Button>
          </form>
        ) : null}

        <div className="min-h-0 flex-1">{table}</div>
      </div>
      <footer className="px-[5vw] pb-[4vh]">
        <LibreCorsaLogo variant="compact" size="sm" />
      </footer>
    </div>
  );
};

interface Row {
  key: string;
  /** The place (none on an entry list) */
  lead?: string;
  color: string;
  number?: string;
  code: string;
  name: string;
  trail: string;
  /** The trail is words (a team), not a time */
  plain?: boolean;
}

/** Rows in hard plates, in columns of COLUMN_ROWS */
const Columns: React.FC<{ rows: readonly Row[] }> = ({ rows }) => {
  const columns: Row[][] = [];
  for (let i = 0; i < rows.length; i += COLUMN_ROWS) columns.push(rows.slice(i, i + COLUMN_ROWS));
  const numbered = rows.some((r) => r.number);
  const placed = rows.some((r) => r.lead !== undefined);
  return (
    <div className="flex flex-wrap gap-x-[2vw] gap-y-2">
      {columns.map((col, c) => (
        <ol key={c} className="m-0 flex w-[clamp(300px,34vw,660px)] list-none flex-col gap-[3px] p-0">
          {col.map((r) => (
            <li key={r.key} className="flex h-[clamp(28px,3.4vh,44px)] items-center gap-3 rounded-[3px] bg-white/[0.06] pe-3 text-[clamp(13px,1.05vw,20px)]">
              <span className="h-full w-[5px] shrink-0 rounded-s-[3px]" style={{ background: r.color }} aria-hidden />
              {placed ? <span className="lc-data w-[2.2em] shrink-0 text-end text-lc-slate">{r.lead}</span> : null}
              {numbered ? <span className="lc-data w-[2.6em] shrink-0 text-end text-lc-fog">{r.number ? `#${r.number}` : ""}</span> : null}
              <span className="lc-mono w-[3.2em] shrink-0 font-bold">{r.code}</span>
              <span className="min-w-0 flex-1 truncate">{r.name}</span>
              <span className={`max-w-[42%] shrink-0 truncate text-end text-lc-slate ${r.plain ? "" : "lc-data"}`}>{r.trail}</span>
            </li>
          ))}
        </ol>
      ))}
    </div>
  );
};
