import React from "react";
import type { HudPreviewDraw } from "../hud-preview";
import { Lines, RevRow } from "../hud-preview";

/** The layout's hard plates: square, dark, faintly edged */
const PLATE = { fill: "var(--color-lc-void)", fillOpacity: 0.85, stroke: "var(--color-lc-chalk)", strokeOpacity: 0.1, strokeWidth: 0.4 } as const;
const CHALK = "var(--color-lc-chalk)";
const VOLT = "var(--color-lc-volt)";
const BANDS = ["var(--color-lc-cold)", "var(--color-lc-ideal)", "var(--color-lc-ideal)", "var(--color-lc-ideal)", "var(--color-lc-caution)", "var(--color-lc-ideal)"] as const;

/**
 * ACC-Like, laid out as a GT3 sim's race screen: timing plate and relative list top left, session bar and message
 * banner top centre, the radar in the middle, tyres beside the round-dialled cluster bottom right
 */
export const draw: HudPreviewDraw = () => (
  <g>
    {/* Timing plate: the position block, the running lap, its green delta box */}
    <rect x={4} y={4} width={32} height={13} {...PLATE} />
    <rect x={4} y={4} width={8} height={5} fill={CHALK} />
    <Lines x={14} y={5.6} w={14} n={1} h={2.2} ragged={false} opacity={0.9} />
    <rect x={29.5} y={5} width={5.5} height={3.2} fill="var(--color-lc-gain)" />
    <Lines x={6} y={11.5} w={28} n={2} gap={2.4} h={0.8} opacity={0.6} />
    {/* Relative list: class-coloured position boxes, the player's row in the middle */}
    <rect x={4} y={19} width={32} height={26} {...PLATE} />
    {Array.from({ length: 7 }, (_, i) => (
      <g key={i}>
        <rect x={5} y={20.5 + i * 3.4} width={3} height={2.4} fill={i === 3 ? VOLT : "var(--color-lc-amber)"} fillOpacity={i === 3 ? 1 : 0.8} />
        <rect x={9.5} y={21.2 + i * 3.4} width={i === 3 ? 14 : 11 + (i % 3)} height={1} fill={i === 3 ? VOLT : CHALK} fillOpacity={i === 3 ? 0.9 : 0.55} />
        <rect x={29} y={21.2 + i * 3.4} width={5} height={1} fill={i < 3 ? "var(--color-lc-loss)" : i > 3 ? "var(--color-lc-gain)" : CHALK} fillOpacity={i === 3 ? 0 : 0.85} />
      </g>
    ))}
    {/* Session bar and the race-message banner under it */}
    <rect x={62} y={3} width={36} height={5} {...PLATE} />
    <Lines x={65} y={4.9} w={30} n={1} h={1.1} ragged={false} opacity={0.7} />
    <rect x={58} y={9.5} width={44} height={5.5} {...PLATE} />
    <path d="M58 9.5 H69 L68 15 H58 Z" fill="var(--color-lc-caution)" />
    <Lines x={71} y={11.7} w={26} n={1} h={1.1} ragged={false} opacity={0.8} />
    {/* Radar: the player's car, a car alongside on the right and its shaded zone */}
    <rect x={70} y={34} width={20} height={26} fill="var(--color-lc-void)" fillOpacity={0.4} />
    <rect x={81.5} y={41} width={6.5} height={12} fill="var(--color-lc-caution)" fillOpacity={0.3} />
    <rect x={78.6} y={43.5} width={2.8} height={6.5} fill={VOLT} />
    <rect x={83.2} y={45} width={2.8} height={6.5} fill="var(--color-lc-caution)" />
    {/* Tyres: three heat bands per tyre, the brake bar inside */}
    <rect x={104} y={63} width={23} height={24} {...PLATE} />
    {[0, 1, 2, 3].map((i) => {
      const x = 106.5 + (i % 2) * 10.5;
      const y = 66 + Math.floor(i / 2) * 10;
      return (
        <g key={i}>
          {[0, 1, 2].map((b) => (
            <rect key={b} x={x + b * 2.1} y={y} width={1.8} height={6} fill={BANDS[(i + b) % BANDS.length]} />
          ))}
          <rect x={i % 2 ? x - 1.4 : x + 6.6} y={y + 1.5} width={0.8} height={4.5} fill="var(--color-lc-caution)" />
        </g>
      );
    })}
    {/* Cluster: shift lights, the rev arc round the gear, pedal bars and the fuel line */}
    <rect x={129} y={59} width={27} height={28} {...PLATE} />
    <RevRow x={131} y={60.5} w={23} n={10} lit={6} h={0.9} />
    <path d="M135.6 77.5 A7.5 7.5 0 1 1 149.4 77.5" fill="none" stroke="var(--color-lc-titanium)" strokeWidth={1.2} />
    <path d="M135.6 77.5 A7.5 7.5 0 0 1 145.5 67.4" fill="none" stroke={CHALK} strokeWidth={1.2} />
    <path d="M147.5 69.2 A7.5 7.5 0 0 1 149.4 77.5" fill="none" stroke="var(--color-lc-loss)" strokeWidth={1.2} />
    <rect x={139.5} y={70} width={6} height={7} fill={VOLT} />
    <rect x={131} y={80} width={1.4} height={5} fill="var(--color-lc-gain)" />
    <rect x={133.2} y={82.5} width={1.4} height={2.5} fill="var(--color-lc-loss)" />
    <Lines x={137} y={81} w={17} n={2} gap={2.2} h={0.8} ragged={false} opacity={0.6} />
  </g>
);
