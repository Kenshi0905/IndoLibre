"use client";

/**
 * A private room's race director, during a race: calls one driver by hand (race-session.ts `directorCall`). A
 * warning, a time penalty added at the flag, a drive-through or a stop-go to serve in the pit lane, back to the pits,
 * a disqualification, a message, or a penalty taken back. The calls reach every player as race control's own do, and
 * their penalties go into the official result. A director who is not the room's host sends them to the host, which
 * makes them.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, ConfirmDialog, Modal, Stepper, TextField } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { formatLapTime } from "./hud-format";
import { DIRECTOR_MESSAGE_MAX, STOP_GO_SECONDS, type RaceFlagRequest, type RaceFlagState, type StewardCall } from "@/lib/net/wire";
import { DIRECTOR_MAX_PENALTY_S, type DirectorAction } from "@/lib/sim/race-session";

/** A drive-through or stop-go a car still has to serve */
export interface ToServe {
  n: number;
  kind: "drive_through" | "stop_go";
  seconds: number;
  /** Laps left to serve it in (the host's count; null elsewhere) */
  lapsLeft: number | null;
}

export interface RaceDirectorProps {
  /** Calls a driver; false when the call can't be made (the result is final, the car not in the race) */
  call: (peerId: string, action: DirectorAction) => boolean;
  /** Race control's calls this race (its own and the race director's), in the order they came */
  calls: readonly StewardCall[];
  /** Shows a flag over the whole race (race-flags.ts); false when it changes nothing */
  flag?: (request: RaceFlagRequest) => boolean;
  /** The flag over the race now */
  raceFlag?: () => RaceFlagState | null;
  /** The room's host only: the race started again, from the order the cars ran in (`fromOrder`) or the lobby's grid */
  restart?: (fromOrder: boolean) => boolean;
  /** A driver's penalties the race director can take back */
  clearable?: (peerId: string) => StewardCall[];
  /** Drive-throughs and stop-gos still to serve, by car */
  toServe?: () => Map<string, ToServe[]>;
  /** Race time now (s) */
  raceTimeS?: () => number;
}

/** The penalty the custom stepper starts at (s) */
const CUSTOM_DEFAULT_S = 15;

/** A call in the log: what it was, in the race director's words */
export function useCallLabel() {
  const tx = useTranslations("hud.multiplayerPanel.raceDirector");
  return (c: StewardCall) => {
    switch (c.kind) {
      case "time_penalty":
        switch (c.reason) {
          case "unserved":
            return tx("logUnservedTime", { seconds: c.seconds ?? 0 });
          case "fcy":
          case "red_flag":
            return tx("logFlagSpeeding", { seconds: c.seconds ?? 0 });
          case "vsc":
            return tx("logVscDelta", { seconds: c.seconds ?? 0 });
          case "neutral_pass":
            return tx("logNeutralPass", { seconds: c.seconds ?? 0 });
          case "mandatory_stop":
            return tx("logMissedStop", { seconds: c.seconds ?? 0 });
          default:
            return tx("logPenalty", { seconds: c.seconds ?? 0 });
        }
      case "dq":
        return c.reason === "unserved" ? tx("logUnservedDq") : tx("logDq");
      case "pits":
        return tx("logPits");
      case "drive_through":
        return tx("logDriveThrough");
      case "stop_go":
        return tx("logStopGo", { seconds: c.seconds ?? 0 });
      case "served":
        return tx("logServed");
      case "cleared":
        return c.clears === undefined ? tx("logClearedAll") : tx("logCleared");
      case "message":
        return tx("logMessage", { text: c.text ?? "" });
      case "investigation":
        return tx("logInvestigation");
      case "nfa":
        return tx("logNfa");
      case "removed":
        return tx("logRemoved");
      case "ghost":
        return tx("logGhost", { seconds: c.ghostS ?? 0 });
      default:
        return tx("logWarning");
    }
  };
}

export function RaceDirectorDialog({
  driver,
  onClose,
  director,
}: {
  /** The driver being called; null: closed */
  driver: { peerId: string; code: string; name: string } | null;
  onClose: () => void;
  director: RaceDirectorProps;
}) {
  const tx = useTranslations("hud.multiplayerPanel.raceDirector");
  const label = useCallLabel();
  const [custom, setCustom] = useState(CUSTOM_DEFAULT_S);
  const [message, setMessage] = useState("");
  const [confirmDq, setConfirmDq] = useState(false);
  const [refused, setRefused] = useState(false);
  const [sent, setSent] = useState(false);
  const open = driver !== null;

  useEffect(() => {
    if (!open) return;
    setRefused(false);
    setSent(false);
    setConfirmDq(false);
    setMessage("");
  }, [open, driver?.peerId]);

  const act = (action: DirectorAction) => {
    if (!driver) return;
    const ok = director.call(driver.peerId, action);
    setRefused(!ok);
    setSent(ok);
    if (ok && action.kind === "message") setMessage("");
  };
  const theirs = driver ? director.calls.filter((c) => c.peer === driver.peerId && !c.all) : [];
  const dq = theirs.some((c) => c.kind === "dq");
  const clearable = driver ? (director.clearable?.(driver.peerId) ?? []) : [];
  const clearableNs = new Set(clearable.map((c) => c.n));
  const toServe = driver ? (director.toServe?.().get(driver.peerId) ?? []) : [];
  const totalS = clearable.reduce((s, c) => s + (c.kind === "time_penalty" ? (c.seconds ?? 0) : 0), 0);

  return (
    <>
      <Modal
        open={open && !confirmDq}
        onClose={onClose}
        size="md"
        title={driver ? tx("title", { name: driver.name }) : ""}
        subtitle={driver ? <span className="lc-mono text-lc-slate">{driver.code}</span> : undefined}
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              {tx("done")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-5">
          <p className="lc-body m-0">{tx("body")}</p>
          {toServe.length > 0 ? (
            <p role="status" className="lc-body m-0 flex items-start gap-2 text-lc-caution">
              <Icon name="pitLane" className="mt-0.5 shrink-0" />
              {toServe
                .map((p) =>
                  p.kind === "drive_through"
                    ? tx("toServeDriveThrough", { laps: p.lapsLeft ?? "?" })
                    : tx("toServeStopGo", { seconds: p.seconds, laps: p.lapsLeft ?? "?" })
                )
                .join(" · ")}
            </p>
          ) : null}
          <div className="flex flex-col gap-2.5">
            <span className="lc-field-label">{tx("timePenalty")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={dq} onClick={() => act({ kind: "time_penalty", seconds: 5 })}>
                {tx("plusSeconds", { seconds: 5 })}
              </Button>
              <Button variant="secondary" disabled={dq} onClick={() => act({ kind: "time_penalty", seconds: 10 })}>
                {tx("plusSeconds", { seconds: 10 })}
              </Button>
              <Stepper
                aria-label={tx("customSeconds")}
                value={custom}
                onChange={setCustom}
                min={1}
                max={DIRECTOR_MAX_PENALTY_S}
                format={(v) => tx("seconds", { seconds: v })}
              />
              <Button variant="secondary" disabled={dq} onClick={() => act({ kind: "time_penalty", seconds: custom })}>
                {tx("give")}
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-2.5">
            <span className="lc-field-label">{tx("pitPenalty")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" icon={<Icon name="pitLane" />} disabled={dq} onClick={() => act({ kind: "drive_through" })}>
                {tx("driveThrough")}
              </Button>
              {STOP_GO_SECONDS.map((seconds) => (
                <Button key={seconds} variant="secondary" disabled={dq} onClick={() => act({ kind: "stop_go", seconds })}>
                  {tx("stopGo", { seconds })}
                </Button>
              ))}
            </div>
            <span className="lc-hint text-lc-slate">{tx("pitPenaltyHint")}</span>
          </div>
          <div className="flex flex-col gap-2.5">
            <span className="lc-field-label">{tx("other")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" icon={<Icon name="warning" />} disabled={dq} onClick={() => act({ kind: "warning" })}>
                {tx("warning")}
              </Button>
              <Button variant="secondary" disabled={dq} onClick={() => act({ kind: "pits" })}>
                {tx("pits")}
              </Button>
              <Button variant="danger" disabled={dq} onClick={() => setConfirmDq(true)}>
                {tx("dq")}
              </Button>
            </div>
          </div>
          <form
            className="flex flex-col gap-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (message.trim()) act({ kind: "message", text: message.trim() });
            }}
          >
            <div className="flex flex-wrap items-end gap-2">
              <TextField
                className="min-w-0 flex-1"
                label={tx("message")}
                value={message}
                onChange={(v) => setMessage(v.slice(0, DIRECTOR_MESSAGE_MAX))}
                hint={tx("messageHint")}
              />
              <Button type="submit" variant="secondary" disabled={!message.trim()}>
                {tx("send")}
              </Button>
            </div>
          </form>
          {refused ? (
            <p role="alert" className="lc-body m-0 flex items-start gap-2 text-lc-loss">
              <Icon name="error" className="mt-0.5 shrink-0" />
              {tx("refused")}
            </p>
          ) : sent ? (
            <p role="status" className="sr-only">
              {tx("sent")}
            </p>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="lc-field-label">{theirs.length > 0 ? tx("log", { seconds: totalS }) : tx("logEmpty")}</span>
              {clearable.length > 1 ? (
                <Button size="sm" variant="ghost" onClick={() => act({ kind: "clear" })}>
                  {tx("rescindAll")}
                </Button>
              ) : null}
            </div>
            {theirs.length > 0 ? (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {theirs.map((c) => (
                  <li key={c.n} className="lc-body flex items-center gap-3">
                    <span className="lc-mono w-[72px] shrink-0 text-lc-slate">{formatLapTime(Math.round(Math.max(0, c.atS) * 1000))}</span>
                    <span className="min-w-0 flex-1">{label(c)}</span>
                    {clearableNs.has(c.n) ? (
                      <Button size="sm" variant="ghost" onClick={() => act({ kind: "clear", n: c.n })}>
                        {tx("rescind")}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </Modal>
      <ConfirmDialog
        open={open && confirmDq}
        title={tx("confirmDq", { name: driver?.name ?? "" })}
        confirmLabel={tx("confirmDqButton")}
        cancelLabel={tx("keepRacing")}
        icon={<Icon name="warning" />}
        onCancel={() => setConfirmDq(false)}
        onConfirm={() => {
          setConfirmDq(false);
          act({ kind: "dq" });
        }}
      >
        {tx("confirmDqBody")}
      </ConfirmDialog>
    </>
  );
}
