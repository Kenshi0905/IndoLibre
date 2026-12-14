"use client";

import React, { useRef } from "react";
import type { TireCompound } from "@/types/f1";
import { Icon } from "@/components/ui/icons/Icon";
import { DEFAULT_GT_LIKE_SETTINGS } from "@/lib/settings/gt-like-hud";
import { brakeNow, carClassCode } from "./game-style-parts";
import { anchor, hudPartDrawn, type HudDesignProps, type HudStyleOptions } from "./hud-style-parts";
import { CORNER_EDGE, EDGE, HARD, scaleOf, useBladeFit, useOwnWidth } from "./BladeParts";
import { cornerBeside } from "./corner-beside";
import { useGtWords } from "../gt-like/words";
import { GtPositionPlate, GtRunningOrder } from "../gt-like/GtOrder";
import { GtLapTimer } from "../gt-like/GtTimer";
import { GtLapList, GtMap, GtSessionStrip } from "../gt-like/GtSide";
import { CLUSTER_H, CLUSTER_W, DIAL_RISE, GtCluster } from "../gt-like/GtCluster";
import { GtDamage, GtLampRow, GtTyreCard, hasDamage, useGtLamps } from "../gt-like/GtCar";
import { GtBlindSpot, GtOvertakeCard, GtPitPanel, useOvertakeCard } from "../gt-like/GtEvents";
import { pitPanelShown } from "../gt-like/pit-panel";
import { revCounterKind } from "../gt-like/rev-counter";

/**
 * GT-Like: the race laid out the way a road-racing game lays it out, in LibreCorsa's own Blade look (hard plates, no
 * radius or blur, slanted cuts). Top left the place and the running order (gaps with bars and lap trends, online the
 * connections); top centre the segmented lap timer; top right the session strip, the circuit with its pit lane and the
 * last laps. Bottom centre the cluster (speed, gear, revs digital or analog, fuel E–F, boost or battery, pedals) under
 * its aid lamps, with the overtake card and the pit-lane panel over it; bottom left the tyres' three bands and the
 * damage diagram; bottom right the MFD. The blind-spot arcs sit at the screen's sides, between the panels over and
 * under them. The start countdown ring (GtCountdown) takes the start lights' place in the HUD's top-centre column
 * (F1TelemetryHud), so the grid and launch notices stack under it. Every part has its own switch (`hud.gtLike`); one
 * switched off is not drawn at all.
 */
export const GT_LIKE_STYLE: HudStyleOptions = {
  bottomClearance: 214,
  ownsBottomLeft: true,
  mfdFolded: true,
  topClearance: 96,
  topClearanceInLights: 0,
  ownDeltaBar: true,
  ownDamage: true,
  ownSplits: true,
  ownRadar: true,
};

const ORDER_W = 300;
const TIMER_W = 452;
const SIDE_W = 280;
const GAP = 16;
/** A bottom corner lifted off the cluster's side sits this far over it (px at 100 %): over the lamps and the dial */
const LIFT = CLUSTER_H + DIAL_RISE + 14;

export const GtLikeHud: React.FC<HudDesignProps> = ({
  t,
  deltaS,
  map,
  compound = "soft",
  revRange,
  scale,
  mfd,
  channels,
  ffb,
  touch,
  topInset,
  lapInvalid,
  mapMode,
  leftExtra,
  rightExtra,
  weather,
  showDeltaBar,
  carId,
  gtLike,
  netStats,
}) => {
  const g = gtLike ?? DEFAULT_GT_LIKE_SETTINGS;
  const w = useGtWords();
  const { s, half } = useBladeFit(scale);
  const race = t.race;
  const lights = race?.phase === "lights";
  const lapLengthM = map.lengthM;

  // Placement: each corner group scales about its own corner, and the bottom corners give way to the cluster
  const topLeft = anchor(s, "top left");
  const topCentre = anchor(s, "top center");
  const topRight = anchor(s, "top right");
  const centre = anchor(s, "bottom center");
  const left = anchor(s, "bottom left");
  const right = anchor(s, "bottom right");
  const k = scaleOf(centre);
  const [leftRef, leftW] = useOwnWidth();
  const [rightRef, rightW] = useOwnWidth();
  const beside = useRef({ left: true, right: true });
  const rootRef = useRef<HTMLDivElement>(null);
  const fontsLoaded = typeof document === "undefined" || document.fonts?.status !== "loading";
  const besideCluster = (side: "left" | "right", width: number, style: React.CSSProperties): boolean => {
    const spare = half - (CLUSTER_W / 2) * (g.cluster ? k : 0) - width * scaleOf(style);
    const { beside: on, keep } = cornerBeside(beside.current[side], spare, fontsLoaded);
    beside.current[side] = keep;
    return on;
  };
  const leftBeside = besideCluster("left", leftW, left);
  const rightBeside = besideCluster("right", rightW, right);
  const lift = (on: boolean) => (on || !g.cluster ? EDGE : `calc(${EDGE} + ${Math.round(LIFT * k)}px)`);

  // The top: the timer in the middle where it clears the order on the left, else at the right edge, the side column
  // then left out (a narrow window)
  const frameW = half * 2;
  const leftEnd = g.order ? (ORDER_W + GAP) * scaleOf(topLeft) : 0;
  const timerHalf = (TIMER_W / 2) * scaleOf(topCentre);
  const timerCentred = frameW / 2 - timerHalf >= leftEnd + 24;
  const sideFits = timerCentred && frameW / 2 + timerHalf + GAP * s + SIDE_W * scaleOf(topRight) <= frameW - 24;
  const sideRoom = sideFits || !g.timer;
  const sideShown = (g.session || g.map || g.lapList) && sideRoom;
  // The shared weather panel, in the session strip's place when that is off: the same column, so left out with it
  const weatherShown = !g.session && Boolean(rightExtra) && sideRoom;

  // The bottom centre's cards: the overtake (while one is up) and, in the pit lane, the pit panel
  const overtake = useOvertakeCard(t, lapLengthM, g.overtake);
  const pitPanel = g.pitPanel && pitPanelShown(t);
  const damage = t.race?.damage ?? t.practiceDamage;
  const damageShown = g.damage === "always" || (g.damage === "auto" && hasDamage(damage));
  const analog = g.cluster && revCounterKind(g.revCounter, carClassCode(t)) === "analog";
  const lamps = useGtLamps(t, weather, w);
  // A lifted bottom-left corner on a narrow window would meet the cards over the cluster: it gives way to them
  const crowded = !leftBeside && frameW < 1000;

  return (
    <div ref={rootRef} className="pointer-events-none absolute inset-0 select-none">
      {/* Top left: the place and the running order, then the shared panels (lap board) */}
      {g.order || leftExtra ? (
        <div
          data-gt-block
          className="absolute flex flex-col items-start gap-1.5"
          style={{ top: touch ? `calc(${EDGE} + 64px)` : EDGE, left: EDGE, width: ORDER_W, ...topLeft }}
        >
          {g.order ? (
            <>
              <GtPositionPlate t={t} w={w} lapInvalid={lapInvalid} />
              <GtRunningOrder t={t} lapLengthM={lapLengthM} netStats={netStats} w={w} />
            </>
          ) : null}
          {leftExtra ? <div className={`mt-1.5 flex w-full flex-col gap-2 ${HARD}`}>{leftExtra}</div> : null}
        </div>
      ) : null}

      {/* Top centre: the lap timer (not under the start lights, which take the top centre) */}
      {g.timer && !lights && hudPartDrawn("top center") ? (
        <div
          data-gt-block
          className={timerCentred ? "absolute left-1/2 -translate-x-1/2" : "absolute"}
          style={timerCentred ? { top: topInset ?? EDGE, ...topCentre } : { top: topInset ?? EDGE, right: EDGE, ...topCentre, transformOrigin: "top right" }}
        >
          <GtLapTimer t={t} deltaS={deltaS} showDelta={showDeltaBar !== false} lapInvalid={lapInvalid} chimes={g.chimes} w={w} />
        </div>
      ) : null}

      {/* Top right: the session strip, the circuit, the last laps; the shared weather panel when the strip is off */}
      {sideShown || weatherShown ? (
        <div data-gt-block className="absolute flex flex-col items-end gap-1.5" style={{ top: EDGE, right: EDGE, width: SIDE_W, ...topRight }}>
          {sideShown && g.session ? <GtSessionStrip t={t} weather={weather} w={w} /> : null}
          {sideShown && g.map ? <GtMap map={map} t={t} local={mapMode === "local"} w={w} /> : null}
          {sideShown && g.lapList ? <GtLapList t={t} w={w} /> : null}
          {weatherShown ? <div className={`w-full ${HARD}`}>{rightExtra}</div> : null}
        </div>
      ) : null}

      {/* The braking cue (off unless the player wants it, #340) */}
      {g.brakeCue && !lights && brakeNow(t) ? (
        <div className="absolute top-[46%] left-1/2 -translate-x-1/2 -translate-y-1/2" style={anchor(s, "center")}>
          <div className="inline-flex h-9 items-center gap-2 bg-lc-loss px-4 text-lc-void [clip-path:polygon(8px_0,100%_0,calc(100%-8px)_100%,0_100%)]">
            <Icon name="brake" size="sm" />
            <span className="lc-disp text-[18px] leading-none tracking-[0.1em] uppercase">{w.brake}</span>
          </div>
        </div>
      ) : null}

      {/* The blind-spot arcs, at the screen's sides */}
      {g.blindSpot && !lights ? <GtBlindSpot t={t} s={s} root={rootRef} /> : null}

      {/* Bottom left: the tyres and the damage, the wheel's force meter over them; under the touch controls, none */}
      {!touch && (g.tyres || damageShown || ffb) && !(crowded && (pitPanel || overtake !== null)) ? (
        <div
          ref={leftRef}
          data-gt-block
          className={`absolute flex flex-col items-start gap-2 ${HARD}`}
          style={{ bottom: lift(leftBeside), left: CORNER_EDGE, ...left }}
        >
          {ffb}
          <div className={`flex gap-1.5 ${leftBeside ? "items-end" : "flex-col-reverse items-start"}`}>
            {g.tyres ? <GtTyreCard t={t} compound={compound as TireCompound} pressure={g.tyrePressure} w={w} /> : null}
            {damageShown && damage ? <GtDamage damage={damage} w={w} /> : null}
          </div>
        </div>
      ) : null}

      {/* Bottom centre: the cards, the lamps and the cluster */}
      <div data-gt-block className="absolute left-1/2 flex -translate-x-1/2 flex-col items-center" style={{ bottom: EDGE, ...centre }}>
        <div className="flex flex-col items-center gap-1.5" style={{ marginBottom: analog ? DIAL_RISE - 22 : 8 }}>
          {overtake ? <GtOvertakeCard e={overtake} carId={carId} w={w} /> : null}
          {pitPanel ? <GtPitPanel t={t} w={w} /> : null}
        </div>
        {g.aids ? (
          <div className="flex w-full justify-between px-5 pb-1.5" style={{ width: CLUSTER_W }}>
            <GtLampRow lamps={lamps.left} label={w.aids} />
            <GtLampRow lamps={lamps.right} label={w.aids} />
          </div>
        ) : null}
        {g.cluster ? <GtCluster t={t} revRange={revRange} revCounter={g.revCounter} pedals={g.pedals} w={w} /> : null}
      </div>

      {/* Bottom right: the MFD (folded to its status line until opened) and the engineering channels */}
      {mfd || channels ? (
        <div ref={rightRef} data-gt-block className={`absolute flex flex-col items-end gap-2 ${HARD}`} style={{ bottom: lift(rightBeside), right: CORNER_EDGE, ...right }}>
          {mfd}
          {channels}
        </div>
      ) : null}
    </div>
  );
};
