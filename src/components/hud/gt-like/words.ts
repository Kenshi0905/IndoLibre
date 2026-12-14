"use client";

import { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { TireCompound } from "@/types/f1";
import { formatOnce } from "../styles/hud-style-parts";

/** The GT-Like layout's words, read once per language (hudStyles.gtLike) */
export type GtWords = ReturnType<typeof useGtWords>;

export function useGtWords() {
  const tx = useTranslations("hudStyles.gtLike");
  const txCompound = useTranslations("common.compounds.short");
  // The pedal bars' tags: the Input trace's short pedal names, the same letters in every layout
  const tt = useTranslations("hud.inputTrace");
  return useMemo(
    () => ({
      brakeTag: tt("brake"),
      throttleTag: tt("throttle"),
      positionOf: formatOnce((position: number, total: number) => tx("positionOf", { position, total })),
      lap: tx("lap"),
      finalLap: tx("finalLap"),
      outLap: tx("outLap"),
      sessionLap: formatOnce((session: string, kind: string, lap: number) => tx("sessionLap", { session, kind, lap })),
      lapTimer: tx("lapTimer"),
      best: tx("best"),
      pb: tx("pb"),
      sector: formatOnce((sector: number) => tx("sector", { sector })),
      lapShort: tx("lapShort"),
      leader: tx("leader"),
      gapToLeader: tx("gapToLeader"),
      fastestLap: tx("fastestLap"),
      fastestLapShort: tx("fastestLapShort"),
      runningOrder: tx("runningOrder"),
      lapTimes: tx("lapTimes"),
      lapRow: formatOnce((lap: number) => tx("lapRow", { lap })),
      invalidLap: tx("invalidLap"),
      circuit: tx("circuit"),
      tyres: tx("tyres"),
      corners: [tx("cornerFL"), tx("cornerFR"), tx("cornerRL"), tx("cornerRR")] as const,
      tyreBands: formatOnce((corner: string, left: string, middle: string, right: string, worn: number) =>
        tx("tyreBands", { corner, left, middle, right, worn }),
      ),
      brake: tx("brake"),
      throttle: tx("throttle"),
      suggestedGear: formatOnce((gear: string) => tx("suggestedGear", { gear })),
      fuel: tx("fuel"),
      fuelE: tx("fuelE"),
      fuelF: tx("fuelF"),
      fuelLaps: formatOnce((laps: string) => tx("fuelLaps", { laps })),
      boost: tx("boost"),
      boostUnit: tx("boostUnit"),
      battery: tx("battery"),
      rpmUnit: tx("rpmUnit"),
      rpm: tx("rpm"),
      tachometer: tx("tachometer"),
      gear: formatOnce((gear: string) => tx("gear", { gear })),
      out: tx("out"),
      tc: tx("tc"),
      abs: tx("abs"),
      toBest: tx("toBest"),
      trend: { closing: tx("trendClosing"), opening: tx("trendOpening"), steady: tx("trendSteady") },
      connection: formatOnce((steps: number) => tx("connection", { steps })),
      measuring: tx("measuring"),
      damage: tx("damage"),
      damageParts: {
        front: tx("damageFront"),
        rear: tx("damageRear"),
        engine: tx("damageEngine"),
        suspension: tx("damageSuspension"),
        body: tx("damageBody"),
      },
      damageOf: formatOnce((part: string, pct: number) => tx("damageOf", { part, pct })),
      aids: tx("aids"),
      aid: formatOnce((aid: string, state: string) => tx("aidState", { aid, state })),
      steeringAssist: tx("steeringAssist"),
      headlights: tx("headlights"),
      engine: tx("engine"),
      limiter: tx("limiter"),
      rain: tx("rain"),
      device: formatOnce((device: string) => tx("device", { device })),
      passed: formatOnce((driver: string) => tx("passed", { driver })),
      passedTag: tx("passedTag"),
      countdown: tx("countdown"),
      go: tx("go"),
      pitLane: tx("pitLane"),
      limiterOn: tx("limiterOn"),
      limiterOff: tx("limiterOff"),
      limit: tx("limit"),
      box: formatOnce((box: number) => tx("box", { box })),
      inBox: tx("inBox"),
      stop: tx("stop"),
      repairs: tx("repairs"),
      noRepairs: tx("noRepairs"),
      stopTime: formatOnce((seconds: string, exact: string) => tx("stopTime", { seconds, exact })),
      crew: tx("crew"),
      speeding: tx("speeding"),
      session: tx("session"),
      timeOfDay: tx("timeOfDay"),
      air: tx("air"),
      track: tx("track"),
      compound: {
        supersoft: txCompound("supersoft"),
        soft: txCompound("soft"),
        medium: txCompound("medium"),
        hard: txCompound("hard"),
        intermediate: txCompound("intermediate"),
        wet: txCompound("wet"),
      } satisfies Record<TireCompound, string>,
    }),
    [tx, tt, txCompound],
  );
}
