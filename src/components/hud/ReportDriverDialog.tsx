"use client";

/**
 * Reporting another driver after an online race (cloudflare/api/reports.ts): who, what happened, and when, with a
 * minute of the cars around the player from the replay. The game's owner reviews it.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Modal, Select, TextField } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { REPORT_REASONS, type ReportReason } from "@/lib/net/report-clip";
import type { ReportMoment } from "@/lib/drive-session";
import { formatLapTime } from "./hud-format";

/** What the player filled in */
export interface ReportDraft {
  accused: { code: string; name: string };
  reason: ReportReason;
  text: string;
  /** The moment reported; null: the last minute of the player's race */
  moment: ReportMoment | null;
}

export interface ReportProps {
  /** The moments the player's car touched another in this race */
  moments: () => ReportMoment[];
  /** Sends the report: null when it went, else what went wrong */
  send: (draft: ReportDraft) => Promise<string | null>;
}

const LAST_MINUTE = "last";

export function ReportDriverDialog({
  open,
  onClose,
  drivers,
  report,
}: {
  open: boolean;
  onClose: () => void;
  drivers: readonly { code: string; name: string }[];
  report: ReportProps;
}) {
  const tx = useTranslations("hud.raceResults.report");
  const [accused, setAccused] = useState(drivers[0]?.code ?? "");
  const [reason, setReason] = useState<ReportReason>("punt");
  const [when, setWhen] = useState<string>(LAST_MINUTE);
  const [text, setText] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "sending" | "sent" } | { kind: "failed"; error: string }>({ kind: "idle" });

  useEffect(() => {
    if (!open) return;
    setState({ kind: "idle" });
    setText("");
    setWhen(LAST_MINUTE);
  }, [open]);
  // The results can fill in while the form is open (the others finishing): the driver picked stays while listed
  useEffect(() => {
    if (open) setAccused((cur) => (drivers.some((d) => d.code === cur) ? cur : (drivers[0]?.code ?? "")));
  }, [open, drivers]);

  // The contacts with the driver picked, newest first
  const moments = useMemo(() => (open ? report.moments().filter((m) => m.code === accused).reverse() : []), [open, report, accused]);
  useEffect(() => setWhen(moments.length > 0 ? "0" : LAST_MINUTE), [moments]);

  const driver = drivers.find((d) => d.code === accused);
  const momentOf = (id: string): ReportMoment | null => (id === LAST_MINUTE ? null : (moments[Number(id)] ?? null));
  const submit = async () => {
    if (!driver || state.kind === "sending") return;
    setState({ kind: "sending" });
    const error = await report.send({ accused: driver, reason, text: text.trim(), moment: momentOf(when) });
    setState(error === null ? { kind: "sent" } : { kind: "failed", error });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={tx("title")}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {state.kind === "sent" ? tx("done") : tx("cancel")}
          </Button>
          {state.kind !== "sent" ? (
            <Button variant="primary" icon={<Icon name="report" />} disabled={!driver || state.kind === "sending"} onClick={() => void submit()}>
              {state.kind === "sending" ? tx("sending") : tx("send")}
            </Button>
          ) : null}
        </div>
      }
    >
      {state.kind === "sent" ? (
        <p className="lc-body m-0 flex items-start gap-2">
          <Icon name="success" className="mt-0.5 text-lc-gain" />
          {tx("sent")}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="lc-field-label">{tx("driver")}</span>
              <Select
                aria-label={tx("driver")}
                className="w-full"
                value={accused}
                onChange={setAccused}
                options={drivers.map((d) => ({ id: d.code, label: `${d.code} · ${d.name}` }))}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="lc-field-label">{tx("what")}</span>
              <Select<ReportReason>
                aria-label={tx("what")}
                className="w-full"
                value={reason}
                onChange={setReason}
                options={REPORT_REASONS.map((id) => ({ id, label: tx(`reasons.${id}`) }))}
              />
            </label>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="lc-field-label">{tx("when")}</span>
            <Select
              aria-label={tx("when")}
              className="w-full"
              value={when}
              onChange={setWhen}
              options={[
                ...moments.map((m, i) => ({ id: String(i), label: tx("contactAt", { time: formatLapTime(m.raceS * 1000) }) })),
                { id: LAST_MINUTE, label: tx("lastMinute") },
              ]}
            />
          </label>
          <TextField label={tx("details")} placeholder={tx("detailsPlaceholder")} value={text} onChange={setText} maxLength={300} multiline rows={3} />
          <p className="lc-hint m-0">{tx("note")}</p>
          {state.kind === "failed" ? (
            <p role="alert" className="m-0 flex items-start gap-2 text-lc-ui font-medium text-lc-loss">
              <Icon name="error" className="mt-0.5" />
              {state.error}
            </p>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
