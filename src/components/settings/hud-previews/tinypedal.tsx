import React from "react";
import { Lines, MiniTrack, type HudPreviewDraw } from "../hud-preview";
import palette from "@/components/hud/styles/tinypedal.module.css";

const TEAMS = ["#ff8800", "#00ccff", "#ff44aa", "#44dd44", "#4488ff", "#ff3344"];

/**
 * TinyPedal in miniature: purple/teal session bar + relative table with light-grey inverted player row
 * top-left, flat deltabest bar top-centre, white track map + weather top-right, colour-coded fuel grid
 * & thermal tyre cells bottom-left, and the iconic gear/RPM + trailing graph + 4 vertical pedals + wheel
 * cluster at bottom-centre.
 */
export const draw: HudPreviewDraw = () => (
  <g className={palette.palette}>
    {/* Top-left: session strip (dark, purple clock, teal lap, dark pos) */}
    <rect x={4} y={4} width={10} height={3} fill="var(--tpd-bg)" />
    <rect x={14.6} y={4} width={9.5} height={3} fill="var(--tpd-session-time)" />
    <rect x={24.7} y={4} width={8.5} height={3} fill="var(--tpd-session-laps)" />
    <rect x={33.8} y={4} width={7.2} height={3} fill="var(--tpd-bg-dark)" />

    {/* Relative table with inverted #CCCCCC/#DDDDDD player row and magenta nearest-gap highlight */}
    {TEAMS.map((c, i) => {
      const y = 8 + i * 3.8;
      const isMe = i === 3;
      const isNear = i === 2;
      return (
        <g key={i}>
          <rect x={4} y={y} width={4.2} height={3.2} fill={isMe ? "var(--tpd-player-pos)" : "var(--tpd-bg-dark)"} />
          <rect x={8.5} y={y} width={0.9} height={3.2} fill={c} />
          <rect x={9.7} y={y} width={12.5} height={3.2} fill={isMe ? "var(--tpd-player-bg)" : "var(--tpd-bg)"} />
          <rect
            x={22.6}
            y={y}
            width={8.4}
            height={3.2}
            fill={isMe ? "var(--tpd-player-bg)" : isNear ? "var(--tpd-nearest-bg)" : "var(--tpd-bg)"}
          />
          <rect x={31.4} y={y} width={9.6} height={3.2} fill={isMe ? "var(--tpd-player-alt)" : "var(--tpd-bg-alt)"} />
          <rect
            x={11}
            y={y + 1.15}
            width={9.5}
            height={0.9}
            fill={isMe ? "var(--tpd-player-ink)" : i === 0 ? "var(--tpd-laps-ahead)" : "var(--tpd-ink)"}
            fillOpacity={0.85}
          />
        </g>
      );
    })}

    {/* Top-centre: Deltabest bar + numeric delta box */}
    <rect x={58} y={4} width={44} height={2.4} fill="var(--tpd-bg)" />
    <rect x={68} y={4} width={12} height={2.4} fill="var(--color-lc-gain)" />
    <rect x={79.7} y={4} width={0.6} height={2.4} fill="#ffffff" fillOpacity={0.8} />
    <rect x={71} y={7.1} width={18} height={4.4} fill="var(--tpd-bg)" />
    <rect x={73.5} y={8.7} width={13} height={1.2} fill="var(--color-lc-gain)" />

    {/* Top-right: crisp white track map on subtle dark backing + weather cells */}
    <rect x={127} y={4} width={29} height={18} fill="rgb(34 34 34 / 0.62)" />
    <MiniTrack x={131} y={5.5} s={0.95} stroke="#ffffff" width={1.35} />
    <circle cx={143} cy={10} r={1.3} fill="var(--tpd-car-player)" stroke="#ffffff" strokeWidth={0.45} />
    <circle cx={136} cy={15} r={1} fill="var(--tpd-car-leader)" />
    <rect x={127} y={23} width={16.5} height={3.2} fill="var(--tpd-bg)" />
    <rect x={144.2} y={23} width={11.8} height={3.2} fill="var(--tpd-bg)" />
    <Lines x={129} y={24.2} w={12} n={1} h={0.85} ragged={false} fill="var(--tpd-ink)" opacity={0.8} />

    {/* Bottom-left: TinyPedal colour-coded fuel grid (green / white / grey + #777777 captions) + thermal tyres */}
    <rect x={4} y={54} width={30} height={1.8} fill="var(--tpd-caption-bg)" />
    <rect x={4} y={55.8} width={10} height={3.4} fill="var(--tpd-fuel-ok)" />
    <rect x={14} y={55.8} width={10} height={3.4} fill="var(--tpd-fuel-used-bg)" />
    <rect x={24} y={55.8} width={10} height={3.4} fill="var(--tpd-bg-muted)" />
    <rect x={4} y={59.2} width={30} height={1.2} fill="var(--tpd-bg)" />
    <rect x={4} y={59.2} width={19} height={1.2} fill="#ffffff" />
    <rect x={27} y={59.2} width={0.8} height={1.2} fill="var(--tpd-fuel-start-mark)" />
    <rect x={4} y={60.4} width={20} height={3.2} fill="var(--tpd-bg-dark)" />
    <rect x={24} y={60.4} width={10} height={3.2} fill="var(--tpd-bg-muted)" />
    <rect x={4} y={63.6} width={30} height={1.8} fill="var(--tpd-caption-bg)" />

    {/* 2x2 thermal I/M/O tyre cells + wear bar */}
    {[0, 1].map((row) =>
      [0, 1].map((col) => {
        const bx = 4 + col * 15.5;
        const by = 67.2 + row * 4.4;
        return (
          <g key={`${row}-${col}`}>
            <rect x={bx} y={by} width={4.2} height={3.6} fill={row === 0 && col === 1 ? "#ffff44" : "#44ff44"} />
            <rect x={bx + 4.5} y={by} width={4.2} height={3.6} fill="#88ff44" />
            <rect x={bx + 9} y={by} width={4.2} height={3.6} fill="#44ff88" />
          </g>
        );
      }),
    )}
    <rect x={4} y={76.8} width={30} height={1.8} fill="var(--tpd-caption-bg)" />
    <rect x={4} y={78.6} width={30} height={3.4} fill="var(--tpd-bg)" />
    <Lines x={6} y={79.9} w={26} n={1} h={0.95} ragged={false} fill="var(--tpd-wear-ok)" opacity={0.9} />
    <rect x={4} y={82.6} width={30} height={3.2} fill="#ff8844" />

    {/* Bottom-centre: Gear + Speed + Battery/RPM bar | Trailing graph | 4 vertical pedals | Wheel */}
    <rect x={41} y={66} width={23} height={11} fill="var(--tpd-bg)" />
    <rect x={43.5} y={68} width={5.5} height={7} fill="#ffffff" />
    <Lines x={51.5} y={69} w={10} n={2} gap={3.2} h={1.5} ragged={false} fill="#ffffff" opacity={0.85} />
    <rect x={41} y={77} width={23} height={1.1} fill="var(--tpd-bg-deep)" />
    <rect x={41} y={77} width={15} height={1.1} fill="var(--tpd-batt-deploy)" />
    <rect x={41} y={78.1} width={23} height={2.5} fill="var(--tpd-bg-deep)" />
    <rect x={41} y={78.1} width={17} height={2.5} fill="#ffffff" />

    {/* Trailing telemetry graph */}
    <rect x={65} y={66} width={32} height={14.6} fill="var(--tpd-bg-trace)" />
    <line x1={65} y1={73.3} x2={97} y2={73.3} stroke="#666666" strokeWidth={0.35} strokeDasharray="1.5 1.5" />
    <path d="M66 78 L72 78 L76 69 L84 68 L90 71 L96 68" stroke="var(--tpd-throttle)" strokeWidth={0.9} fill="none" />
    <path d="M66 71 L71 69 L75 79 L96 79" stroke="var(--tpd-brake)" strokeWidth={0.9} fill="none" />
    <path d="M69 70 L72 69" stroke="var(--tpd-wheel-lock)" strokeWidth={1.3} fill="none" />
    <path d="M66 75 L78 74 L86 76 L96 75" stroke="var(--tpd-ffb)" strokeWidth={0.55} fill="none" />

    {/* 4 vertical pedal bars: FFB | Clutch | Brake | Throttle */}
    <rect x={98} y={66} width={2.4} height={14.6} fill="var(--tpd-bg)" />
    <rect x={98} y={73} width={2.4} height={7.6} fill="var(--tpd-ffb)" />
    <rect x={101} y={66} width={2.4} height={14.6} fill="var(--tpd-bg)" />
    <rect x={101} y={77.5} width={2.4} height={3.1} fill="var(--tpd-clutch)" />
    <rect x={104} y={66} width={2.4} height={14.6} fill="var(--tpd-bg)" />
    <rect x={104} y={76} width={2.4} height={4.6} fill="var(--tpd-brake)" />
    <rect x={107} y={66} width={2.4} height={14.6} fill="var(--tpd-bg)" />
    <rect x={107} y={66} width={2.4} height={1.1} fill="var(--tpd-throttle)" />
    <rect x={107} y={68} width={2.4} height={12.6} fill="var(--tpd-throttle)" />

    {/* Compact steering wheel */}
    <circle cx={116.5} cy={73.3} r={6} fill="rgb(17 17 17 / 0.72)" />
    <circle cx={116.5} cy={73.3} r={4.3} fill="none" stroke="#dddddd" strokeWidth={1} />
    <rect x={115.9} y={68.2} width={1.2} height={1.7} fill="var(--tpd-steer-mark)" />

    {/* Onboard captioned cells strip under the cluster */}
    {[0, 1, 2, 3, 4].map((i) => (
      <g key={i}>
        <rect x={54 + i * 10.6} y={82.2} width={9.8} height={1.5} fill="var(--tpd-caption-bg)" />
        <rect
          x={54 + i * 10.6}
          y={83.7}
          width={9.8}
          height={2.8}
          fill={i === 3 ? "var(--tpd-ers-bg)" : i === 4 ? "var(--tpd-drs-open)" : "var(--tpd-bg)"}
        />
      </g>
    ))}
  </g>
);
