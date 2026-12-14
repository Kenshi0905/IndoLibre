"use client";

/*
 * The Car tab: this car's own dials, the ones turned every few laps first and the rest under "Less often". Up / down
 * pick a row, left / right change it; the line at the foot says which way is which for the dial under the cursor.
 */
import React from "react";
import { Icon } from "@/components/ui/icons";
import type { CarTelemetry, LiveTunerState } from "@/types/f1";
import { dialFill, type CarDial, type CarDialId } from "@/lib/input/mfd-tabs";
import type { LiveTunerPreset } from "@/lib/sim/live-tuner-presets";
import { aidsActive } from "../hud-format";
import type { MfdLook } from "./look";
import type { MfdText } from "./text";

/** Row and label heights (px) and the gap between rows: the list scrolls by these */
const ROW_H = 28;
const LABEL_H = 18;
const GAP = 3;
/** The rows' window (px): the tab's height less the foot line */
const LIST_H = 240;

/** A dial's value as the MFD writes it */
export function dialText(id: CarDialId, tuner: LiveTunerState, text: MfdText, preset: LiveTunerPreset | null): string {
  switch (id) {
    case "bias":
      return tuner.brakeBiasPct.toFixed(1);
    case "tc":
      return tuner.tcLevel > 0 ? String(tuner.tcLevel) : text.off;
    case "abs":
      return tuner.absLevel > 0 ? String(tuner.absLevel) : text.off;
    case "tcSlip":
      return tuner.tcSlipAngleLevel > 0 ? String(tuner.tcSlipAngleLevel) : text.off;
    case "tcCut":
      return String(tuner.tc2Level);
    case "diffEntry":
      return String(tuner.diffEntry);
    case "diffMid":
      return String(tuner.diffMid);
    case "diffExit":
      return String(tuner.diffExit);
    case "map":
      return text.tx("car.map", { map: tuner.engineMap, name: text.engineMaps[tuner.engineMap - 1] ?? "" });
    case "ers":
      return text.ersModes[tuner.ersMode] ?? tuner.ersMode;
    case "drive": {
      const modes = tuner.driveModes ?? [];
      return modes[Math.max(0, Math.min(modes.length - 1, tuner.driveMode ?? 0))] ?? "";
    }
    case "deploy":
      return text.tx("car.kw", { kw: Math.round(tuner.motorDeployKw ?? 0) });
    case "regen":
      return text.tx("car.kw", { kw: Math.round(tuner.regenKw ?? 0) });
    case "mps":
      return preset ? preset.name : text.custom;
  }
}

const isOff = (id: CarDialId, t: LiveTunerState) =>
  (id === "tc" && t.tcLevel <= 0) || (id === "abs" && t.absLevel <= 0) || (id === "tcSlip" && t.tcSlipAngleLevel <= 0);

export const CarTab: React.FC<{
  t: CarTelemetry;
  tuner: LiveTunerState;
  dials: readonly CarDial[];
  row: number;
  preset: LiveTunerPreset | null;
  look: MfdLook;
  text: MfdText;
  /** The pointer: put the cursor on a row, or change it */
  onRow: (row: number) => void;
  onStep: (row: number, dir: -1 | 1) => void;
  /** Shift+click on the preset row's value: keep the dials as they are now in that preset */
  onSavePreset?: () => void;
}> = ({ t, tuner, dials, row, preset, look, text, onRow, onStep, onSavePreset }) => {
  const aids = aidsActive(t);
  // Where each line sits, the "Less often" label before the first rare dial
  const lines: ({ kind: "label"; y: number } | { kind: "dial"; y: number; dial: CarDial; index: number })[] = [];
  let y = 0;
  dials.forEach((dial, index) => {
    if (dial.rare && (index === 0 || !dials[index - 1].rare)) {
      lines.push({ kind: "label", y });
      y += LABEL_H + GAP;
    }
    lines.push({ kind: "dial", y, dial, index });
    y += ROW_H + GAP;
  });
  const total = y - GAP;
  // A list longer than the window scrolls to keep the cursor's row in its middle
  const at = lines.find((l) => l.kind === "dial" && l.index === row);
  const offset = Math.max(0, Math.min(Math.max(0, total - LIST_H), at ? at.y + ROW_H / 2 - LIST_H / 2 : 0));
  const more = offset + LIST_H < total;
  const cur = dials[row];
  const words = cur ? text.dials[cur.id] : null;

  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="relative min-h-0 flex-1 overflow-hidden" style={{ height: LIST_H }}>
        <div className="absolute inset-x-0 top-0 transition-transform duration-150 ease-out" style={{ transform: `translateY(${-offset}px)` }}>
          {lines.map((l) =>
            l.kind === "label" ? (
              <div key="rare" className={`absolute inset-x-0 flex items-end px-2 ${look.label} ${look.faint}`} style={{ top: l.y, height: LABEL_H }}>
                {text.lessOften}
              </div>
            ) : (
              <DialRow
                key={l.dial.id}
                y={l.y}
                dial={l.dial}
                selected={l.index === row}
                value={dialText(l.dial.id, tuner, text, preset)}
                off={isOff(l.dial.id, tuner)}
                active={(l.dial.id === "tc" && aids.tc) || (l.dial.id === "abs" && aids.abs)}
                fill={dialFill(tuner, l.dial.id)}
                title={text.dials[l.dial.id].title}
                look={look}
                onRow={() => onRow(l.index)}
                onStep={(dir) => onStep(l.index, dir)}
                onSave={l.dial.id === "mps" ? onSavePreset : undefined}
              />
            )
          )}
        </div>
        {more ? (
          <span aria-hidden className={`absolute inset-x-0 bottom-0 flex h-3 items-end justify-center leading-none ${look.dim}`}>
            <Icon name="expand" size="xs" className="size-3" />
          </span>
        ) : null}
      </div>
      {words ? (
        <div className={`flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1 ${look.foot}`}>
          <span className={`lc-data flex min-w-0 flex-1 items-center gap-1 truncate text-[12px] ${look.soft}`}>
            <Icon name="previous" size="xs" className={`size-3 ${look.dim}`} />
            <span className="truncate">{words.low}</span>
          </span>
          <span className={`${look.label} ${look.dim}`}>{words.short}</span>
          <span className={`lc-data flex min-w-0 flex-1 items-center justify-end gap-1 truncate text-[12px] ${look.soft}`}>
            <span className="truncate">{words.high}</span>
            <Icon name="next" size="xs" className={`size-3 ${look.dim}`} />
          </span>
        </div>
      ) : null}
    </div>
  );
};

const DialRow: React.FC<{
  y: number;
  dial: CarDial;
  selected: boolean;
  value: string;
  off: boolean;
  /** TC or ABS intervening this moment */
  active: boolean;
  fill: { frac: number; segments: number };
  title: string;
  look: MfdLook;
  onRow: () => void;
  onStep: (dir: -1 | 1) => void;
  onSave?: () => void;
}> = ({ y, dial, selected, value, off, active, fill, title, look, onRow, onStep, onSave }) => {
  const filled = Math.round(fill.frac * fill.segments);
  return (
    <div
      className={`absolute inset-x-0 flex cursor-pointer flex-col justify-center gap-1 px-2 ${selected ? look.cursor : look.row}`}
      style={{ top: y, height: ROW_H }}
      onClick={onRow}
    >
      <div className="flex items-center gap-1.5">
        <span className={`min-w-0 flex-1 truncate text-[12px] font-semibold ${dial.rare ? look.soft : look.ink}`}>{title}</span>
        {selected ? (
          <button type="button" className={`inline-flex items-center px-0.5 ${look.dim}`} onClick={(e) => {
              e.stopPropagation();
              onStep(-1);
            }} aria-label={`${title} −`}>
            <Icon name="previous" size="xs" className="size-3" />
          </button>
        ) : null}
        <span
          className={`lc-data max-w-[132px] truncate text-end text-[13px] ${active ? look.caution : off ? look.dim : look.ink}`}
          onClick={
            onSave
              ? (e) => {
                  if (!e.shiftKey) return;
                  e.stopPropagation();
                  onSave();
                }
              : undefined
          }
        >
          {value}
        </span>
        {selected ? (
          <button type="button" className={`inline-flex items-center px-0.5 ${look.dim}`} onClick={(e) => {
              e.stopPropagation();
              onStep(1);
            }} aria-label={`${title} +`}>
            <Icon name="next" size="xs" className="size-3" />
          </button>
        ) : null}
      </div>
      {selected && fill.segments > 1 ? (
        <span aria-hidden className="flex h-0.75 gap-0.5">
          {Array.from({ length: fill.segments }, (_, k) => (
            <i key={k} className={`h-full flex-1 ${!off && k < filled ? look.fill : look.empty}`} />
          ))}
        </span>
      ) : null}
    </div>
  );
};
