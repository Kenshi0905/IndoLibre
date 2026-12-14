"use client";

import { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { LiveryConfig, VehicleModelId } from "@/types/f1";
import {
  CARS,
  carById,
  carClass,
  carSkinSwatchBackground,
  carTakesLivery,
  compareCarsByClassAndYear,
  type CarDefinition,
  type CarId,
} from "@/lib/cars/car-registry";
import { setCarSkin, useCarSkinId } from "@/lib/cars/car-skins";
import { carPhysics } from "@/lib/cars/f1-mod-physics";
import { carSpecs, kwToHp, kwToPs } from "@/lib/cars/car-specs";
import { useI18nState } from "@/i18n/runtime";
import { liveriesForCar } from "@/lib/track-data";
import { formatLapTime } from "@/components/hud/hud-format";
import type { ShowroomState } from "@/lib/render/showroom-camera";

export interface ShowroomProps {
  carId: CarId;
  onChangeCar: (id: CarId) => void;
  selectedLivery: LiveryConfig;
  onChangeLivery: (livery: LiveryConfig) => void;
  /** The car can't change (an online race); why */
  lockedReason?: string;
  /** A room's car rule: only these vehicle models */
  allowedVehicles?: readonly VehicleModelId[] | null;
  /** This car's best on this circuit */
  pb: { lapTimeMs: number; legacyPhysics?: boolean } | null;
  trackName: string;
  onOpenCarBrowser: () => void;
  onDrive: () => void;
  onClose: () => void;
  onCamera: (state: ShowroomState | null) => void;
  onNudge: (yaw: number, pitch: number, zoom: number) => void;
  /** The car's doors, bonnet and boot (drive-session `carPanels`): whether it has any, and whether they stand open */
  panels?: { readonly available: boolean; readonly open: boolean };
  /** Opens or shuts them (the viewer's button) */
  onPanels?: (open: boolean) => void;
}

export interface ShowroomSpec {
  id: string;
  label: string;
  value: string;
  /** A figure that counts to its new value as the car changes: the number, and how it reads (`value` is it formatted) */
  amount?: number;
  format?: (n: number) => string;
  /** A second line: where in the rev range, the other unit */
  detail?: string;
}

export interface ShowroomLivery {
  name: string;
  /** CSS background of its swatch (the livery's own colours are data) */
  swatch: string;
  index: number;
  count: number;
  cycle: (step: number) => void;
}

export interface ShowroomModel {
  car: CarDefinition;
  classColor: string;
  specs: ShowroomSpec[];
  /** One line of what it is: year, drivetrain, engine */
  summary: string;
  livery: ShowroomLivery | null;
  /** Its place in the list LB / RB step through, and the step */
  index: number;
  count: number;
  cycleCar: ((step: number) => void) | null;
  pbText: string | null;
  pbOld: boolean;
  credit: string;
}

const rpmRound = (rpm: number) => Math.round(rpm / 50) * 50;

/**
 * The languages whose horsepower is the metric one (their menu.showroom.hp unit: PS, ch, CV, cv, BG, 마력, 匹); the
 * others' (hp, حصان, mã lực) is mechanical. A new language's translator notes say which it is
 */
const METRIC_HP_LOCALES = new Set(["de", "fr", "it", "es", "pt-BR", "tr", "ko", "zh-Hant", "zh-Hans"]);

/** Everything the layouts show of the car, in the player's language */
export function useShowroomModel(props: ShowroomProps): ShowroomModel {
  const tx = useTranslations("menu.showroom");
  const toHp = METRIC_HP_LOCALES.has(useI18nState().locale) ? kwToPs : kwToHp;
  const car = carById(props.carId);
  const skinId = useCarSkinId(props.carId);
  const specs = useMemo(() => carSpecs(props.carId), [props.carId]);
  const list = useMemo(() => {
    const allowed = props.allowedVehicles;
    return [...CARS].sort(compareCarsByClassAndYear).filter((c) => !allowed || allowed.includes(carPhysics(c.id)));
  }, [props.allowedVehicles]);
  const index = Math.max(0, list.findIndex((c) => c.id === props.carId));

  const rows: ShowroomSpec[] = [];
  if (specs.powerKw) {
    const hp = (n: number) => tx("hp", { value: Math.round(n) });
    rows.push({
      id: "power",
      // A hybrid's figure is its engine's alone, unless a regulated cap on both together is lower
      label: specs.hybrid && !specs.powerCapped ? tx("enginePower") : tx("power"),
      value: hp(toHp(specs.powerKw)),
      amount: Math.round(toHp(specs.powerKw)),
      format: hp,
      detail: tx("kwAtRpm", { kw: Math.round(specs.powerKw), rpm: rpmRound(specs.powerRpm ?? 0) }),
    });
  }
  if (specs.torqueNm) {
    const nm = (n: number) => tx("nm", { value: Math.round(n) });
    rows.push({
      id: "torque",
      label: tx("torque"),
      value: nm(specs.torqueNm),
      amount: Math.round(specs.torqueNm),
      format: nm,
      detail: tx("atRpm", { rpm: rpmRound(specs.torqueRpm ?? 0) }),
    });
  }
  if (specs.massKg) {
    const kg = (n: number) => tx("kg", { value: Math.round(n) });
    rows.push({
      id: "weight",
      label: tx("weight"),
      value: kg(specs.massKg),
      amount: Math.round(specs.massKg),
      format: kg,
      detail:
        specs.powerKw && specs.massKg ? tx("perTonne", { value: Math.round(toHp(specs.powerKw) / (specs.massKg / 1000)) }) : undefined,
    });
  }
  if (specs.frontPct) {
    // Front and rear count together, always adding up to 100
    const split = (n: number) => tx("balanceValue", { front: Math.round(n), rear: 100 - Math.round(n) });
    rows.push({
      id: "balance",
      label: tx("balance"),
      value: split(specs.frontPct),
      amount: Math.round(specs.frontPct),
      format: split,
    });
  }
  rows.push({ id: "drivetrain", label: tx("drivetrain"), value: tx(`drivetrain_${specs.drivetrain}`) });
  rows.push({
    id: "engine",
    label: tx("engine"),
    value: specs.hybrid ? tx("hybrid", { engine: tx(specs.turbo ? "turbo" : "na") }) : tx(specs.turbo ? "turbo" : "na"),
    detail: specs.limiterRpm ? tx("limiter", { rpm: rpmRound(specs.limiterRpm) }) : undefined,
  });

  let livery: ShowroomLivery | null = null;
  if (carTakesLivery(props.carId)) {
    const all = liveriesForCar(props.carId);
    const at = Math.max(0, all.findIndex((l) => l.id === props.selectedLivery.id));
    const l = all[at] ?? props.selectedLivery;
    livery = {
      name: l.name,
      swatch: `linear-gradient(135deg, ${l.primary} 0 50%, ${l.secondary} 50% 62%, ${l.accent} 62% 100%)`,
      index: at,
      count: all.length,
      cycle: (step) => {
        const next = all[(at + step + all.length) % all.length];
        if (next) props.onChangeLivery(next);
      },
    };
  } else if (car.skins?.length) {
    const skins = car.skins;
    const at = Math.max(0, skins.findIndex((s) => s.id === skinId));
    const s = skins[at];
    livery = {
      name: s.name,
      swatch: carSkinSwatchBackground(s),
      index: at,
      count: skins.length,
      cycle: (step) => {
        const next = skins[(at + step + skins.length) % skins.length];
        if (next) setCarSkin(props.carId, next.id);
      },
    };
  }

  const summary = [
    String(car.year),
    tx(`drivetrain_${specs.drivetrain}`),
    specs.hybrid ? tx("hybrid", { engine: tx(specs.turbo ? "turbo" : "na") }) : tx(specs.turbo ? "turbo" : "na"),
  ].join(" · ");

  return {
    car,
    classColor: carClass(car.classId).color,
    specs: rows,
    summary,
    livery,
    index,
    count: list.length,
    cycleCar:
      props.lockedReason || list.length < 2
        ? null
        : (step) => {
            const next = list[(index + step + list.length) % list.length];
            if (next && next.id !== props.carId) props.onChangeCar(next.id);
          },
    pbText: props.pb ? formatLapTime(props.pb.lapTimeMs) : null,
    pbOld: Boolean(props.pb?.legacyPhysics),
    credit: tx("modelBy", { author: (car.modelSource ?? car.credit).author }),
  };
}
