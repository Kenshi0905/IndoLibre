"use client";

import React, { useMemo } from "react";
import { useTranslations } from "use-intl/react";
import type { RadarBlip } from "@/types/f1";
import { RADAR_CAR_L as CAR_L, RADAR_CAR_W as CAR_W, evaluateRadar, type EvaluatedRadarBlip } from "../third-party-data";

/**
 * The ACC-Like layout's proximity radar (the middle of the screen), laid out as a GT3 sim's race screen: the player's
 * car from above with a zone each side that shades in when a car is beside or near it there (caution as a car comes
 * alongside, loss once it overlaps), and the cars round it. The same readings as the game's own radar
 * (third-party-data.ts `evaluateRadar`); drawn only while a car is close, so a clear road costs nothing.
 */

export const RADAR_SIZE = 170;

/** Metres shown each way across (x) and along (z) the car */
const VIEW_X = 8;
const VIEW_Z = 11;
/** The radar's height at its default size */
export const RADAR_H = Math.round((RADAR_SIZE * VIEW_Z) / VIEW_X);
/** A side zone: from the car's flank out, as long as two cars */
const ZONE_IN = CAR_W / 2 + 0.35;
const ZONE_OUT = 6.5;
const ZONE_HALF_L = CAR_L;

/** The frame round the radar: corner ticks and the car's centre lines, drawn once */
const Frame = React.memo(() => (
  <g stroke="var(--color-lc-chalk)" strokeOpacity={0.22} strokeWidth={0.18} fill="none">
    {[-1, 1].map((sx) =>
      [-1, 1].map((sz) => (
        <path key={`${sx}${sz}`} d={`M ${sx * VIEW_X * 0.92} ${sz * (VIEW_Z * 0.92 - 1.8)} V ${sz * VIEW_Z * 0.92} H ${sx * (VIEW_X * 0.92 - 1.8)}`} />
      )),
    )}
    <line x1={0} y1={-VIEW_Z * 0.8} x2={0} y2={VIEW_Z * 0.8} strokeOpacity={0.08} />
    <line x1={-ZONE_OUT} y1={0} x2={ZONE_OUT} y2={0} strokeOpacity={0.08} />
  </g>
));
Frame.displayName = "GtSimRadarFrame";

/** One side's zone, shaded by how far the car there overlaps, with a bright edge on the player's flank */
const Zone: React.FC<{ side: -1 | 1; target: EvaluatedRadarBlip }> = ({ side, target }) => {
  const color = target.overlapLevel === 2 ? "var(--color-lc-loss)" : "var(--color-lc-caution)";
  const x0 = side < 0 ? -ZONE_OUT : ZONE_IN;
  // Where along the zone the car is: its band is drawn brighter
  const z = Math.max(-ZONE_HALF_L, Math.min(ZONE_HALF_L, -target.blip.z));
  return (
    <g>
      <rect x={x0} y={-ZONE_HALF_L} width={ZONE_OUT - ZONE_IN} height={ZONE_HALF_L * 2} fill={color} fillOpacity={target.overlapLevel === 2 ? 0.34 : 0.2} />
      <rect x={x0} y={z - CAR_L / 2} width={ZONE_OUT - ZONE_IN} height={CAR_L} fill={color} fillOpacity={target.overlapLevel === 2 ? 0.5 : 0.3} />
      <rect x={side < 0 ? -ZONE_IN - 0.35 : ZONE_IN} y={-ZONE_HALF_L} width={0.35} height={ZONE_HALF_L * 2} fill={color} />
    </g>
  );
};

export const GtSimRadar: React.FC<{ blips: RadarBlip[] | undefined; forceVisible?: boolean; size?: number }> = ({ blips, forceVisible = false, size = RADAR_SIZE }) => {
  const tx = useTranslations("hud.proximityRadar");
  const radar = evaluateRadar(blips ?? []);
  const count = radar.blips.length;
  const side = radar.leftCar && radar.rightCar ? "both" : radar.leftCar ? "left" : radar.rightCar ? "right" : "none";
  const label = useMemo(() => (count ? tx("carsClose", { count, side }) : tx("clear")), [tx, count, side]);
  if (count === 0 && !forceVisible) return null;
  const opacity = forceVisible ? Math.max(0.9, radar.opacity) : radar.opacity;
  return (
    <div role="img" aria-label={label} className="pointer-events-none" style={{ width: size, height: Math.round((size * VIEW_Z) / VIEW_X), opacity }}>
      <svg viewBox={`${-VIEW_X} ${-VIEW_Z} ${VIEW_X * 2} ${VIEW_Z * 2}`} preserveAspectRatio="xMidYMid meet" className="h-full w-full">
        <rect x={-VIEW_X} y={-VIEW_Z} width={VIEW_X * 2} height={VIEW_Z * 2} fill="var(--color-lc-void)" fillOpacity={0.42} />
        <Frame />
        {radar.leftCar ? <Zone side={-1} target={radar.leftCar} /> : null}
        {radar.rightCar ? <Zone side={1} target={radar.rightCar} /> : null}
        {radar.blips.map(({ blip: b, opacity: o, overlapLevel }, i) => (
          <rect
            key={i}
            x={-CAR_W / 2}
            y={-CAR_L / 2}
            width={CAR_W}
            height={CAR_L}
            fill={overlapLevel === 2 ? "var(--color-lc-loss)" : overlapLevel === 1 ? "var(--color-lc-caution)" : "var(--color-lc-fog)"}
            fillOpacity={Math.max(0.35, o)}
            stroke="var(--color-lc-void)"
            strokeWidth={0.3}
            transform={`translate(${b.x.toFixed(2)} ${(-b.z).toFixed(2)}) rotate(${((b.yaw * 180) / Math.PI).toFixed(1)})`}
          />
        ))}
        {/* The player's car: volt, with its nose marked */}
        <rect x={-CAR_W / 2} y={-CAR_L / 2} width={CAR_W} height={CAR_L} fill="var(--color-lc-volt)" stroke="var(--color-lc-void)" strokeWidth={0.3} />
        <rect x={-CAR_W / 2 + 0.3} y={-CAR_L / 2 + 0.5} width={CAR_W - 0.6} height={0.5} fill="var(--color-lc-void)" fillOpacity={0.55} />
      </svg>
    </div>
  );
};
