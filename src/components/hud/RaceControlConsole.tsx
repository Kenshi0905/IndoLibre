"use client";

/**
 * A private room's race control over the whole race, for its race directors: the flags (a full-course yellow at a
 * speed limit, a virtual safety car, a red flag, green again, an early chequered flag; race-flags.ts), a message to
 * every driver, and for the room's host a restart, from the order the cars ran in or from the grid.
 *
 * Each car judges its own speed under a flag, as it judges its own jump start: nothing runs on a server.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, ConfirmDialog, Modal, Segmented, TextField } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { FlagBadge } from "@/components/ui/badges/FlagBadge";
import type { FlagKind } from "@/components/ui/badges/FlagIcon";
import { DIRECTOR_MESSAGE_MAX, FCY_LIMITS_KMH, type RaceFlagRequest, type RaceFlagState } from "@/lib/net/wire";
import { flagNow } from "@/lib/net/steward/race-flags";
import type { RaceDirectorProps } from "./RaceDirectorDialog";

type Confirm = "red" | "chequered" | "restartOrder" | "restartGrid" | null;

/** The flag a race flag is drawn as */
export const FLAG_DRAWN: Record<RaceFlagState["kind"], FlagKind> = {
  green: "green",
  fcy: "doubleYellow",
  vsc: "yellow",
  red: "red",
  chequered: "chequered",
};

/** The flag over the race, in words: its kind, a yellow's limit, green coming */
export function useFlagWords() {
  const tx = useTranslations("hud.raceControlConsole");
  return (flag: RaceFlagState | null, raceTimeS: number): string => {
    const now = flagNow(flag, raceTimeS);
    const base =
      now.kind === "fcy"
        ? tx("flagFcy", { kmh: now.limitKmh ?? FCY_LIMITS_KMH[1] })
        : now.kind === "vsc"
          ? tx("flagVsc")
          : now.kind === "red"
            ? tx("flagRed")
            : now.kind === "chequered"
              ? tx("flagChequered", { laps: flag?.laps ?? 0 })
              : tx("flagGreen");
    return now.ending ? tx("flagEnding", { flag: base, seconds: Math.ceil(now.greenInS ?? 0) }) : base;
  };
}

export function RaceControlConsole({
  open,
  onClose,
  director,
  raceTimeS,
  selfPeerId,
}: {
  open: boolean;
  onClose: () => void;
  director: RaceDirectorProps;
  /** Race time now (s), for a flag's green coming */
  raceTimeS: number;
  /** This client's peer id: a message to everyone goes under it */
  selfPeerId: string;
}) {
  const tx = useTranslations("hud.raceControlConsole");
  const flagWords = useFlagWords();
  const [limit, setLimit] = useState<string>(String(FCY_LIMITS_KMH[1]));
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [refused, setRefused] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRefused(false);
    setConfirm(null);
  }, [open]);

  const flag = director.raceFlag?.() ?? null;
  const now = flagNow(flag, raceTimeS);
  const show = (request: RaceFlagRequest) => setRefused(!(director.flag?.(request) ?? false));
  const neutral = now.kind === "fcy" || now.kind === "vsc" || now.kind === "red";
  const over = now.kind === "chequered";

  return (
    <>
      <Modal
        open={open && confirm === null}
        onClose={onClose}
        size="md"
        title={tx("title")}
        subtitle={
          <span className="inline-flex items-center gap-2">
            <FlagBadge flag={FLAG_DRAWN[now.kind]} size="sm">
              {flagWords(flag, raceTimeS)}
            </FlagBadge>
          </span>
        }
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
          {director.flag ? (
            <div className="flex flex-col gap-2.5">
              <span className="lc-field-label">{tx("flags")}</span>
              <div className="flex flex-wrap items-center gap-2">
                <Segmented
                  aria-label={tx("fcyLimit")}
                  size="sm"
                  options={FCY_LIMITS_KMH.map((kmh) => ({ id: String(kmh), label: tx("kmh", { kmh }) }))}
                  value={limit}
                  onChange={setLimit}
                />
                <Button variant="secondary" disabled={over} onClick={() => show({ kind: "fcy", limitKmh: Number(limit) })}>
                  {tx("fcy")}
                </Button>
                <Button variant="secondary" disabled={over} onClick={() => show({ kind: "vsc" })}>
                  {tx("vsc")}
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" disabled={!neutral || now.ending} onClick={() => show({ kind: "green" })}>
                  {tx("green")}
                </Button>
                <Button variant="danger" disabled={over || now.kind === "red"} onClick={() => setConfirm("red")}>
                  {tx("red")}
                </Button>
                <Button variant="secondary" icon={<Icon name="chequered" />} disabled={over} onClick={() => setConfirm("chequered")}>
                  {tx("chequered")}
                </Button>
              </div>
              <span className="lc-hint text-lc-slate">{tx("flagsHint")}</span>
            </div>
          ) : null}
          <form
            className="flex flex-col gap-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              const text = message.trim();
              if (!text) return;
              const ok = director.call(selfPeerId, { kind: "message", text, all: true });
              setRefused(!ok);
              if (ok) setMessage("");
            }}
          >
            <div className="flex flex-wrap items-end gap-2">
              <TextField
                className="min-w-0 flex-1"
                label={tx("messageAll")}
                value={message}
                onChange={(v) => setMessage(v.slice(0, DIRECTOR_MESSAGE_MAX))}
                hint={tx("messageAllHint")}
              />
              <Button type="submit" variant="secondary" disabled={!message.trim()}>
                {tx("send")}
              </Button>
            </div>
          </form>
          {director.restart ? (
            <div className="flex flex-col gap-2.5">
              <span className="lc-field-label">{tx("restart")}</span>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" icon={<Icon name="restart" />} onClick={() => setConfirm("restartOrder")}>
                  {tx("restartOrder")}
                </Button>
                <Button variant="secondary" icon={<Icon name="grid" />} onClick={() => setConfirm("restartGrid")}>
                  {tx("restartGrid")}
                </Button>
              </div>
              <span className="lc-hint text-lc-slate">{tx("restartHint")}</span>
            </div>
          ) : null}
          {refused ? (
            <p role="alert" className="lc-body m-0 flex items-start gap-2 text-lc-loss">
              <Icon name="error" className="mt-0.5 shrink-0" />
              {tx("refused")}
            </p>
          ) : null}
        </div>
      </Modal>
      <ConfirmDialog
        open={open && confirm !== null}
        title={
          confirm === "red"
            ? tx("confirmRed")
            : confirm === "chequered"
              ? tx("confirmChequered")
              : confirm === "restartOrder"
                ? tx("confirmRestartOrder")
                : tx("confirmRestartGrid")
        }
        confirmLabel={
          confirm === "red" ? tx("red") : confirm === "chequered" ? tx("chequered") : tx("confirmRestartButton")
        }
        cancelLabel={tx("cancel")}
        icon={<Icon name="warning" />}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const which = confirm;
          setConfirm(null);
          if (which === "red") show({ kind: "red" });
          else if (which === "chequered") show({ kind: "chequered" });
          else if (which === "restartOrder" || which === "restartGrid") {
            const ok = director.restart?.(which === "restartOrder") ?? false;
            setRefused(!ok);
            if (ok) onClose();
          }
        }}
      >
        {confirm === "red"
          ? tx("confirmRedBody")
          : confirm === "chequered"
            ? tx("confirmChequeredBody")
            : confirm === "restartOrder"
              ? tx("confirmRestartOrderBody")
              : tx("confirmRestartGridBody")}
      </ConfirmDialog>
    </>
  );
}
