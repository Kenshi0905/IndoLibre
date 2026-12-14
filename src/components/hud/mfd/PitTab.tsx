"use client";

/*
 * The Pit tab: the next stop. A plan sets the tyres and the repair at once, so a stop is pick the plan, call the box;
 * the rows under it change the plan picked. The foot says what the stop will be and how long the crew will take.
 */
import React from "react";
import { Icon } from "@/components/ui/icons";
import type { PitTelemetry } from "@/types/f1";
import { matchingPlan, PIT_ROWS, TYPICAL_TYRE_CHANGE_S, type PitPlan, type PitRow } from "@/lib/input/mfd-tabs";
import { PIT_COMPOUNDS } from "@/lib/input/mfd-input";
import { repairS } from "@/lib/sim/pit/pit-stop";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { COMPOUNDS } from "@/components/ui/badges/compounds";
import type { MfdLook } from "./look";
import type { MfdText } from "./text";

const LETTERS = ["A", "B", "C"];
/** Damage under this is not repaired (pit-stop.ts `repairS`) */
const DAMAGE_MIN = 0.03;

export const PitTab: React.FC<{
  pit: PitTelemetry;
  plans: readonly PitPlan[];
  row: number;
  /** The crew takes orders (a session's own pit stops) */
  live: boolean;
  look: MfdLook;
  text: MfdText;
  onRow: (row: number) => void;
  onStep: (row: PitRow, dir: -1 | 1) => void;
}> = ({ pit, plans, row, live, look, text, onRow, onStep }) => {
  const s = pit.strategy;
  const compounds = pit.compounds ?? PIT_COMPOUNDS;
  const at = matchingPlan(plans, s);
  const damaged = pit.damage >= DAMAGE_MIN;
  const repair = damaged ? repairS(pit.damage, 0) : 0;
  const crewS = Math.max(TYPICAL_TYRE_CHANGE_S, s.repairDamage ? repair : 0);
  const planName = (i: number) => text.tx("pit.planName", { letter: LETTERS[i] ?? String(i + 1) });

  const value = (r: PitRow): React.ReactNode => {
    if (r === "plan") return <span className={`lc-data text-[13px] ${at >= 0 ? look.ink : look.dim}`}>{at >= 0 ? planName(at) : text.pit.custom}</span>;
    if (r === "box")
      return (
        <span
          className={`lc-chip-text inline-flex h-5 -skew-x-12 items-center px-2 text-[10px] ${
            s.boxRequested ? "bg-lc-volt text-lc-void" : look.skinned ? look.box : "bg-lc-titanium text-lc-slate"
          }`}
        >
          <span className="skew-x-12">{s.boxRequested ? text.pit.boxing : text.pit.stayOut}</span>
        </span>
      );
    if (r === "tyres")
      return (
        <span className="flex items-center gap-1">
          {compounds.map((c) => (
            <span
              key={c}
              title={COMPOUNDS[c].name}
              className={`flex size-5.5 items-center justify-center ${c === s.nextCompound ? "bg-lc-line inset-ring-1 inset-ring-white/60" : "opacity-45"}`}
            >
              <CompoundGlyph compound={c} size={16} />
            </span>
          ))}
        </span>
      );
    return (
      <span className={`lc-data text-[13px] ${s.repairDamage && damaged ? look.ink : look.dim}`}>
        {s.repairDamage ? `${text.pit.on}${damaged ? ` +${repair.toFixed(1)} s` : ""}` : text.pit.off}
      </span>
    );
  };
  const title: Record<PitRow, string> = { plan: text.pit.plan, box: text.pit.box, tyres: text.pit.tyres, repair: text.pit.repair };

  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex flex-col gap-0.75">
        {PIT_ROWS.map((r, i) => {
          const selected = live && i === row;
          return (
            <div
              key={r}
              className={`flex h-7.5 cursor-pointer items-center gap-1.5 px-2 ${selected ? look.cursor : look.row}`}
              onClick={() => onRow(i)}
            >
              <span className={`min-w-0 flex-1 truncate text-[12px] font-semibold ${look.ink}`}>{title[r]}</span>
              {selected ? (
                <button
                  type="button"
                  className={`inline-flex items-center px-0.5 ${look.dim}`}
                  aria-label={`${title[r]} −`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onStep(r, -1);
                  }}
                >
                  <Icon name="previous" size="xs" className="size-3" />
                </button>
              ) : null}
              {value(r)}
              {selected ? (
                <button
                  type="button"
                  className={`inline-flex items-center px-0.5 ${look.dim}`}
                  aria-label={`${title[r]} +`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onStep(r, 1);
                  }}
                >
                  <Icon name="next" size="xs" className="size-3" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* The plans, the one picked outlined */}
      <div className="flex flex-col gap-0.5">
        <span className="flex items-end gap-2 px-1 pt-1">
          <span className={`flex-1 ${look.label} ${look.faint}`}>{text.pit.plans}</span>
          {pit.twoDryCompoundsRequired ? (
            <span
              className={`lc-chip-text text-[9px] ${pit.twoDryCompoundsSatisfied ? look.gain : look.caution}`}
              title={pit.twoDryCompoundsSatisfied ? text.pit.twoCompoundsDone : text.pit.twoCompoundsNeeded}
            >
              {text.pit.twoCompoundsTag}
            </span>
          ) : null}
          <span className={`lc-data text-[10px] ${pit.stopsRequired > pit.stopsMade ? look.caution : look.dim}`}>
            {pit.stopsRequired > 0
              ? text.tx("pit.stops", { made: pit.stopsMade, required: pit.stopsRequired })
              : text.tx("pit.stopsShort", { made: pit.stopsMade })}
          </span>
        </span>
        {plans.map((p, i) => (
          <div
            key={i}
            className={`lc-data flex h-5.5 items-center gap-2 px-2 text-[11px] ${
              i === at ? (look.skinned ? look.cursor : "bg-lc-line text-lc-chalk inset-ring-1 inset-ring-white/50") : `${look.row} ${look.soft}`
            }`}
          >
            <span className="shrink-0 whitespace-nowrap pe-1">{planName(i)}</span>
            <CompoundGlyph compound={p.compound} size={14} />
            <span className="min-w-0 flex-1 truncate">{COMPOUNDS[p.compound].name}</span>
            <span className={p.repair ? "" : look.faint}>{p.repair ? text.pit.withRepair : text.pit.noRepair}</span>
          </div>
        ))}
        <span className={`lc-data px-1 pt-0.5 text-[10px] ${look.dim}`}>
          {damaged ? text.tx("pit.damage", { damage: Math.round(pit.damage * 100), seconds: repair.toFixed(1) }) : text.pit.noDamage}
        </span>
      </div>

      {/* The stop in one line: the tyres, the repair, how long the crew takes */}
      <div className={`mt-auto flex min-h-8.5 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1 ${look.foot}`}>
        <CompoundGlyph compound={s.nextCompound} size={16} />
        <span className={`lc-data min-w-0 grow basis-auto truncate text-[12px] ${look.ink}`}>
          {COMPOUNDS[s.nextCompound].name}
          {s.repairDamage && damaged ? ` ${text.pit.withRepair}` : ""}
          {" · "}
          {text.tx("pit.stopTime", { seconds: `≈${crewS.toFixed(1)}` })}
        </span>
      </div>
    </div>
  );
};
