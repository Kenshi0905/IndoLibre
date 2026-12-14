"use client";

import { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { CarDialId, MfdSheet, MfdTab } from "@/lib/input/mfd-tabs";

const DIALS: readonly CarDialId[] = [
  "bias",
  "tc",
  "abs",
  "ers",
  "drive",
  "deploy",
  "map",
  "tcCut",
  "tcSlip",
  "regen",
  "diffEntry",
  "diffMid",
  "diffExit",
  "mps",
];

export interface DialWords {
  title: string;
  short: string;
  low: string;
  high: string;
}

/** The MFD's fixed words in the current language, resolved once per language: the MFD redraws with every telemetry tick */
export function useMfdText() {
  const tx = useTranslations("hud.mfd");
  return useMemo(() => {
    const dials = Object.fromEntries(
      DIALS.map((id) => [
        id,
        { title: tx(`car.dials.${id}.title`), short: tx(`car.dials.${id}.short`), low: tx(`car.dials.${id}.low`), high: tx(`car.dials.${id}.high`) },
      ])
    ) as Record<CarDialId, DialWords>;
    return {
      tx,
      tabs: { car: tx("tabs.car"), pit: tx("tabs.pit"), info: tx("tabs.info") } satisfies Record<MfdTab, string>,
      sheets: { rel: tx("sheets.rel"), stnd: tx("sheets.stnd"), tyre: tx("sheets.tyre"), energy: tx("sheets.energy"), radar: tx("sheets.radar") } satisfies Record<MfdSheet, string>,
      tabsLabel: tx("tabsLabel"),
      open: tx("open"),
      close: tx("close"),
      prompts: {
        select: tx("prompts.select"),
        adjust: tx("prompts.adjust"),
        sheet: tx("prompts.sheet"),
        scroll: tx("prompts.scroll"),
        nextTab: tx("prompts.nextTab"),
        holdClose: tx("prompts.holdClose"),
        close: tx("prompts.close"),
      },
      dials,
      lessOften: tx("car.lessOften"),
      off: tx("car.off"),
      custom: tx("car.custom"),
      engineMaps: [tx("car.engineMaps.quali"), tx("car.engineMaps.race"), tx("car.engineMaps.smooth"), tx("car.engineMaps.lean"), tx("car.engineMaps.wet")],
      ersModes: {
        CHR: tx("car.ersModes.charge"),
        LIC: tx("car.ersModes.lowSpeed"),
        BAL: tx("car.ersModes.balanced"),
        RAC: tx("car.ersModes.race"),
        PSH: tx("car.ersModes.attack"),
      } as Record<string, string>,
      tcOff: tx("car.chips.tcOff"),
      absOff: tx("car.chips.absOff"),
      pit: {
        plan: tx("pit.plan"),
        custom: tx("pit.custom"),
        plans: tx("pit.plans"),
        box: tx("pit.box"),
        boxing: tx("pit.boxing"),
        stayOut: tx("pit.stayOut"),
        tyres: tx("pit.tyres"),
        repair: tx("pit.repair"),
        on: tx("pit.on"),
        off: tx("pit.off"),
        withRepair: tx("pit.withRepair"),
        noRepair: tx("pit.noRepair"),
        noDamage: tx("pit.noDamage"),
        twoCompoundsTag: tx("pit.twoCompoundsTag"),
        twoCompoundsDone: tx("pit.twoCompoundsDone"),
        twoCompoundsNeeded: tx("pit.twoCompoundsNeeded"),
      },
      rel: {
        label: tx("rel.label"),
        noCars: tx("rel.noCars"),
        onRoad: tx("rel.onRoad"),
        gap: tx("rel.gap"),
        perLap: tx("rel.perLap"),
        pit: tx("rel.pit"),
        ahead: tx("rel.ahead"),
        behind: tx("rel.behind"),
        clear: tx("rel.clear"),
        you: tx("rel.you"),
      },
      stnd: {
        label: tx("stnd.label"),
        best: tx("stnd.best"),
        interval: tx("stnd.interval"),
        lead: tx("stnd.lead"),
        fastest: tx("stnd.fastest"),
        fastestLap: tx("stnd.fastestLap"),
        lapTimes: tx("stnd.lapTimes"),
        noLaps: tx("stnd.noLaps"),
      },
      tyre: {
        label: tx("tyre.label"),
        cold: tx("tyre.cold"),
        in: tx("tyre.in"),
        hot: tx("tyre.hot"),
        allIn: tx("tyre.allIn"),
        corners: [tx("tyre.corners.fl"), tx("tyre.corners.fr"), tx("tyre.corners.rl"), tx("tyre.corners.rr")],
      },
      energy: {
        battery: tx("energy.battery"),
        rechargeLeft: tx("energy.rechargeLeft"),
        deployLeft: tx("energy.deployLeft"),
        mode: tx("energy.mode"),
        perLap: tx("energy.perLap"),
        setOnCar: tx("energy.setOnCar"),
        afterLap: tx("energy.afterLap"),
        lasts: tx("energy.lasts"),
        lowerMode: tx("energy.lowerMode"),
        fuel: tx("energy.fuel"),
        fuelPerLap: tx("energy.fuelPerLap"),
        fuelOk: tx("energy.fuelOk"),
      },
    };
  }, [tx]);
}

export type MfdText = ReturnType<typeof useMfdText>;
