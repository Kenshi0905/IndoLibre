"use client";

import React, { useSyncExternalStore } from "react";
import { DEFAULT_GT_SIM_HUD, GT_SIM_RADAR_SCALE, gtSimOwnsNotices } from "@/lib/settings/gt-sim-hud";
import { onUiViewportChange, uiViewportWidth } from "@/lib/display/ui-frame";
import { DamageWidget } from "../DamageWidget";
import { GT_SIM_BLOCKS, gtSimEdge, gtSimFit, gtSimRadarLift, gtSimTopClearance } from "../gt-sim-data";
import { PitStopOverlay } from "../PitStopOverlay";
import { carClassCode } from "./game-style-parts";
import { anchor, hudPartDrawn, type HudDesignProps, type HudStyleOptions } from "./hud-style-parts";
import { EDGE, scaleOf, useBladeFit } from "./BladeParts";
import { HARD, useGtSimWords } from "./GtSimParts";
import { SessionBar, TimingPlate } from "./GtSimTiming";
import { RelativeList } from "./GtSimRelative";
import { BANNER_W, RaceBanner } from "./GtSimBanner";
import { GtSimRadar, RADAR_SIZE } from "./GtSimRadar";
import { Cluster } from "./GtSimCluster";
import { TyreWidget } from "./GtSimTyres";

/**
 * ACC-Like (layout id "gt-sim"): the HUD laid out as a GT3 sim's race screen, drawn in the game's own hard plates.
 * Top left the timing plate (position, the running lap with its delta box, best, last and predicted laps) over the
 * relative list (or the standings); top centre the session bar with the race-message banner under it; the proximity
 * radar in the middle; bottom right the tyres beside the instrument cluster; bottom left the MFD (opening upwards),
 * the pit-lane panel, the damage and a wheel's force meter; top right the weather. Every element has its own switch
 * (Settings > Display > HUD, gt-sim-hud.ts); one that is off is not drawn at all. With the race-message banner off its
 * messages and the pit stop go to the shared notices the other layouts use (`gtSimOwnsNotices`).
 */
export const GT_SIM_STYLE: HudStyleOptions = {
  bottomClearance: 24,
  ownsBottomLeft: true,
  mfdFolded: true,
  // The session bar and the banner as switched (gt-sim-data.ts `gtSimTopClearance`), both on by default; switched
  // off, the shared notices move up to what is left there
  topClearance: gtSimTopClearance(DEFAULT_GT_SIM_HUD.show),
  topClearanceFor: (hud) => gtSimTopClearance((hud?.gtSim ?? DEFAULT_GT_SIM_HUD).show),
  // Under the start lights the top centre is theirs: the bar and the banner wait
  topClearanceInLights: 0,
  ownDeltaBar: true,
  ownRadar: true,
  ownDamage: true,
  ownSplits: true,
  // Its banner's calls and the pit stop, while the banner is on; off, the shared notices show them
  ownRaceControl: gtSimOwnsNotices,
  ownPit: gtSimOwnsNotices,
};

// The window (or the centre screen of three), in steps of 16 px so dragging its edge re-renders the HUD a few times
const frameW = () => Math.round(Math.min(uiViewportWidth(), window.innerHeight * 2.4) / 16) * 16;
const frameH = () => Math.round(window.innerHeight / 16) * 16;
const noFrameW = () => 1920;
const noFrameH = () => 1080;

/** Pit phases that are in the lane: the pit panel shows there only (the box call before it is the banner's) */
const IN_LANE = new Set(["lane", "box", "servicing", "released"]);

export const GtSimHud: React.FC<HudDesignProps> = ({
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
  towerGaps,
  leftExtra,
  rightExtra,
  weather,
  showRadar,
  hudSettings,
  ffbGain,
  limiterKey,
}) => {
  const w = useGtSimWords();
  const { s: asked } = useBladeFit(scale);
  const W = useSyncExternalStore(onUiViewportChange, frameW, noFrameW);
  const H = useSyncExternalStore(onUiViewportChange, frameH, noFrameH);
  const cfg = hudSettings?.gtSim ?? DEFAULT_GT_SIM_HUD;
  const show = cfg.show;
  // The radar's own size (small, medium, large) on top of the HUD size
  const radarScale = GT_SIM_RADAR_SCALE[cfg.radarSize];
  // The HUD size, less where the blocks would run into each other on this screen (gt-sim-data.ts `gtSimFit`). The
  // radar counts while switched on, drawn or not (it shows only with a car close), so the size never jumps for it
  const s = gtSimFit(asked, W, H, !touch && Boolean(ffb), show.radar ? radarScale : 0);
  const atTopLeft = anchor(s, "top left");
  const atTopCenter = anchor(s, "top center");
  const atTopRight = anchor(s, "top right");
  const atCentre = anchor(s, "center");
  const atBottomLeft = anchor(s, "bottom left");
  const atBottomRight = anchor(s, "bottom right");
  const race = t.race;
  const lights = race?.phase === "lights";
  const carClass = carClassCode(t);
  const damage = race?.damage ?? t.practiceDamage;
  const inLane = Boolean(t.pit && IN_LANE.has(t.pit.phase));

  const topLeft = hudPartDrawn("top left");
  const topCenter = hudPartDrawn("top center") && !lights && (show.session || show.banner);
  const topRight = hudPartDrawn("top right") && Boolean(rightExtra || channels);
  const centre = hudPartDrawn("center") && show.radar && showRadar !== false && !lights;
  const bottomRight = hudPartDrawn("bottom right") && (show.cluster || show.tyres);
  // With the banner off the shared pit pill has the whole stop, as in the other layouts (`gtSimOwnsNotices`)
  const pitShown = !touch && show.pit && show.banner && inLane && race?.phase !== "finished";
  const damageShown = !touch && show.damage && Boolean(damage);
  const ffbShown = !touch && Boolean(ffb);
  const bottomLeft = hudPartDrawn("bottom left") && (Boolean(mfd) || pitShown || damageShown || ffbShown);
  // On a narrow screen at a large HUD size the banner narrows to the room beside the timing column (its words
  // truncate) rather than running under it
  const b = GT_SIM_BLOCKS;
  const sideW = gtSimEdge(W) + b.leftW * scaleOf(atTopLeft) + b.gap;
  const bannerMaxW = Math.max(b.bannerMinW, Math.min(BANNER_W, Math.floor((W - 2 * sideW) / scaleOf(atTopCenter))));
  // The radar sits mid-screen, lifted where the bottom row reaches in under it and would meet it (a short screen, a
  // large HUD or radar size)
  const radarLift = bottomRight ? gtSimRadarLift(W, scaleOf(atBottomRight), scaleOf(atCentre) * radarScale) : null;
  const radarTop = radarLift !== null ? `min(50%, calc(100% - ${EDGE} - ${radarLift}px))` : "50%";

  return (
    <div className="pointer-events-none absolute inset-0 select-none">
      {/* Top left: timing, the relative list (a race's), then the shared panels (the lap board, a challenge's target) */}
      {topLeft ? (
        <div className="absolute flex w-[340px] flex-col items-start gap-2.5" style={{ top: EDGE, left: EDGE, ...atTopLeft }}>
          {show.timing ? <TimingPlate t={t} deltaS={deltaS} lapInvalid={lapInvalid} w={w} /> : null}
          {show.relative && race ? (
            <RelativeList t={t} lengthM={map.lengthM} mode={cfg.list} gaps={towerGaps === "leader" ? "leader" : "interval"} carClass={carClass} w={w} />
          ) : null}
          {leftExtra ? <div className={`flex w-full flex-col gap-2 ${HARD}`}>{leftExtra}</div> : null}
        </div>
      ) : null}

      {/* Top centre: the session bar, the race-message banner under it */}
      {topCenter ? (
        <div className="absolute left-1/2 flex -translate-x-1/2 flex-col items-center gap-2" style={{ top: topInset ?? EDGE, ...atTopCenter }}>
          {show.session ? <SessionBar t={t} weather={weather} w={w} /> : null}
          {show.banner ? <RaceBanner t={t} w={w} limiterKey={limiterKey} maxW={bannerMaxW} /> : null}
        </div>
      ) : null}

      {/* Top right: the weather, the engineering channels */}
      {topRight ? (
        <div className={`absolute flex flex-col items-end gap-2 ${HARD}`} style={{ top: EDGE, right: EDGE, ...atTopRight }}>
          {rightExtra}
          {channels}
        </div>
      ) : null}

      {/* The middle: the proximity radar, drawn only while a car is close */}
      {centre ? (
        <div className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2" style={{ top: radarTop, ...atCentre }}>
          <GtSimRadar blips={t.radar} size={Math.round(RADAR_SIZE * radarScale)} />
        </div>
      ) : null}

      {/* Bottom left: the MFD (folded to its status line, opening upwards), the pit-lane panel (in the lane only), the
          damage once something is broken, a wheel's force meter */}
      {bottomLeft ? (
        <div className={`absolute flex flex-col items-start gap-2 ${HARD}`} style={{ bottom: EDGE, left: EDGE, ...atBottomLeft }}>
          {mfd}
          {pitShown ? <PitStopOverlay telemetry={t} /> : null}
          {/* On a compact screen the shared layer puts the damage under the list itself (leftExtra) */}
          {damageShown ? (
            <div className="compact:hidden">
              <DamageWidget damage={damage} carClass={carClass} />
            </div>
          ) : null}
          {ffbShown ? ffb : null}
        </div>
      ) : null}

      {/* Bottom right: the tyres beside the cluster */}
      {bottomRight ? (
        <div className="absolute flex items-end gap-2" style={{ bottom: EDGE, right: EDGE, ...atBottomRight }}>
          {show.tyres ? <TyreWidget t={t} compound={compound} w={w} /> : null}
          {show.cluster ? <Cluster t={t} revRange={revRange} ffbGain={ffbGain} w={w} /> : null}
        </div>
      ) : null}
    </div>
  );
};
