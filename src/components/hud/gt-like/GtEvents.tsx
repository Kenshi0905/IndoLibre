"use client";

/**
 * GT-Like, the parts that come and go: the blind-spot arcs at the screen's sides, the overtake card, the start
 * countdown ring with its beeps, and the pit-lane panel.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import type { CarTelemetry } from "@/types/f1";
import { CompoundGlyph } from "@/components/ui/badges/CompoundBadge";
import { Icon } from "@/components/ui/icons/Icon";
import { CARS, anyCarById, carThumbUrl, type CarDefinition, type CarId } from "@/lib/cars/car-registry";
import { withBasePath } from "@/lib/base-path";
import { playHudCue } from "@/lib/audio/hud-cues";
import { useUnits } from "@/lib/settings/ui-prefs";
import { HEIGHT_LABEL, SPEED_LABEL, heightIn, speedIn } from "@/lib/settings/units";
import { HUD_LOSS } from "../hud-format";
import { driverLabel } from "../third-party-data";
import { LBL, LBL_TYPE, PLATE } from "../styles/BladeParts";
import { arcBand, blindSpotSteps, type ArcBand, type BlindSpot, type BlindSpotStep, type ScreenBox } from "./blind-spot";
import { countdownCue, countdownView, type CountdownView } from "./countdown";
import { OvertakeDetector, OvertakeQueue, type OvertakeEvent } from "./overtake";
import { LIMIT_AT, limitBarFraction, stopEstimate } from "./pit-panel";
import type { GtWords } from "./words";

const MONO = "lc-mono leading-none font-semibold whitespace-nowrap";

/* ------------------------------------------------------------------------------------------------------------------ */
/* Blind spot                                                                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

/* Three nested arcs per side (our own shapes), the inner one lit first */
const ARC_PATHS = [
  "M 30 20 Q 6 120 30 220",
  "M 44 34 Q 22 120 44 206",
  "M 58 48 Q 38 120 58 192",
] as const;
const STEP_COLOR = ["", "var(--color-lc-caution)", "var(--color-lc-hot)", HUD_LOSS] as const;

const ARC_W = 64;
const ARC_H = 240;
/** The arcs' distance from the screen's side (px, as `clamp(6px,0.8cqw,16px)` at most) */
const ARC_SIDE = 16;
/** While a car stays alongside, the panels are measured again this often at most (ms); a panel resized (the MFD opened
 * or closed, the lap list grown) is measured on the next frame */
const MEASURE_MS = 250;

/** `band`: where to draw (undefined: not measured yet, centred; null: no clear stretch on this side, not drawn) */
const Arcs: React.FC<{ step: BlindSpotStep; side: "left" | "right"; s: number; band: ArcBand | null | undefined }> = ({ step, side, s, band }) => {
  if (band === null) return null;
  const h = band ? band.height : ARC_H * s;
  return (
    <svg
      viewBox={`0 0 ${ARC_W} ${ARC_H}`}
      aria-hidden
      className={band ? "absolute" : "absolute top-1/2"}
      style={{
        width: (h * ARC_W) / ARC_H,
        height: h,
        top: band ? band.top : undefined,
        [side]: "clamp(6px,0.8cqw,16px)",
        transform: `${band ? "" : "translateY(-50%)"}${side === "right" ? " scaleX(-1)" : ""}` || undefined,
        opacity: step ? 1 : 0,
        transition: "opacity 120ms linear",
      }}
    >
      {ARC_PATHS.map((d, i) => (
        // The outermost arc is the first step: a car only just reaching the player's rear wheels
        <path key={i} d={d} fill="none" stroke={step > 2 - i ? STEP_COLOR[step] : "var(--color-lc-chalk)"} strokeOpacity={step > 2 - i ? 0.95 : 0.12} strokeWidth={7} />
      ))}
    </svg>
  );
};

interface ArcBands {
  left: ArcBand | null;
  right: ArcBand | null;
}

const sameBand = (a: ArcBand | null, b: ArcBand | null) =>
  a === b || (a !== null && b !== null && Math.abs(a.top - b.top) < 1 && Math.abs(a.height - b.height) < 1);

/** Each side's band, from the panels drawn in `root` (those marked `data-gt-block`); `watch`, when given, follows them */
function measureBands(root: HTMLElement, want: number, watch: ResizeObserver | null): ArcBands {
  const frame = root.getBoundingClientRect();
  const boxes: ScreenBox[] = [];
  root.querySelectorAll<HTMLElement>("[data-gt-block]").forEach((el) => {
    const r = el.getBoundingClientRect();
    boxes.push({ left: r.left - frame.left, right: r.right - frame.left, top: r.top - frame.top, bottom: r.bottom - frame.top });
    watch?.observe(el);
  });
  const reach = ARC_SIDE + (want * ARC_W) / ARC_H;
  return {
    left: arcBand(boxes, 0, reach, frame.height, want),
    right: arcBand(boxes, frame.width - reach, frame.width, frame.height, want),
  };
}

/**
 * The blind-spot arcs at the screen's sides. Each side's arcs keep to the band between the panels over and under them
 * (the running order, the lap list, the bottom corners with the MFD), measured as a car comes alongside, on the next
 * frame after a panel grows or shrinks (the MFD opened, a lap added to the list) while one stays, and a few times a
 * second meanwhile; a side with no clear band shows none. Nothing is measured or watched while the arcs are dark.
 */
export const GtBlindSpot: React.FC<{ t: CarTelemetry; s: number; root: React.RefObject<HTMLElement | null> }> = ({ t, s, root }) => {
  const kept = useRef<BlindSpot>({ left: 0, right: 0 });
  const steps = blindSpotSteps(t.radar, kept.current);
  const shown = steps.left > 0 || steps.right > 0;
  const [bands, setBands] = useState<ArcBands | null>(null);
  const measured = useRef({ at: -Infinity, shown: false, resized: false, watching: false });
  // A panel's height changing marks the next frame to measure again (widths change with the text, heights only when
  // a panel opens, closes or grows a row); the callback itself reads nothing from the page
  const watch = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const heights = new WeakMap<Element, number>();
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const h = e.contentRect.height;
        if (heights.get(e.target) === h) continue;
        heights.set(e.target, h);
        measured.current.resized = true;
      }
    });
    watch.current = ro;
    return () => {
      ro.disconnect();
      watch.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const m = measured.current;
    if (!shown) {
      if (m.watching) watch.current?.disconnect();
      m.watching = false;
      m.shown = false;
      return;
    }
    const now = performance.now();
    // As a car comes alongside, after a panel resized, then at most every MEASURE_MS while one stays
    const due = !m.shown || m.resized || now - m.at >= MEASURE_MS;
    m.shown = true;
    if (!due || !root.current) return;
    m.at = now;
    m.resized = false;
    const next = measureBands(root.current, ARC_H * s, m.watching ? null : watch.current);
    m.watching = watch.current !== null;
    setBands((b) => (b && sameBand(b.left, next.left) && sameBand(b.right, next.right) ? b : next));
  });
  return (
    <div className="pointer-events-none absolute inset-0">
      <Arcs step={steps.left} side="left" s={s} band={bands ? bands.left : undefined} />
      <Arcs step={steps.right} side="right" s={s} band={bands ? bands.right : undefined} />
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Overtake card                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

const carOfVehicle = new Map<string, CarDefinition | null>();

/** The car a vehicle model stands for: the player's own when it drives the same model, else the first listed */
function carFor(vehicle: string | undefined, playerCar: CarId | undefined): CarDefinition | null {
  if (!vehicle) return null;
  if (playerCar) {
    const mine = anyCarById(playerCar);
    if (mine && mine.physics === vehicle) return mine;
  }
  let car = carOfVehicle.get(vehicle);
  if (car === undefined) {
    car = CARS.find((c) => c.physics === vehicle) ?? null;
    carOfVehicle.set(vehicle, car);
  }
  return car;
}

/** A car's picture, drawn once per car (memoised on its id: the frames re-render the card, never the picture) */
const CarPicture: React.FC<{ id: CarId | null; title: string }> = React.memo(({ id, title }) => {
  const [failed, setFailed] = useState(false);
  if (!id || failed) {
    // Our own silhouette: a low closed car from the side
    return (
      <svg viewBox="0 0 120 60" aria-hidden className="h-[60px] w-[120px] text-lc-slate">
        <path d="M8 42 L14 32 L38 28 L52 18 L82 18 L98 30 L112 34 L114 42 Z" fill="currentColor" fillOpacity={0.35} />
        <circle cx={30} cy={44} r={8} fill="currentColor" />
        <circle cx={94} cy={44} r={8} fill="currentColor" />
      </svg>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={withBasePath(carThumbUrl(id))} alt={title} draggable={false} decoding="async" className="h-[60px] w-[120px] object-cover" onError={() => setFailed(true)} />
  );
});
CarPicture.displayName = "CarPicture";

/**
 * The overtake card up now, if any: the passes followed while `on` (the card switched on) in a race. Called by the
 * layout itself, so it knows when the card is drawn (a crowded corner gives way to it); switched off or out of a race
 * it starts over, as a card mounted afresh would
 */
export function useOvertakeCard(t: CarTelemetry, lapLengthM: number, on: boolean): OvertakeEvent | null {
  const detector = useRef<OvertakeDetector | null>(null);
  const queue = useRef<OvertakeQueue | null>(null);
  const seen = useRef<CarTelemetry | null>(null);
  const race = t.race;
  if (!on || !race) {
    detector.current = null;
    queue.current = null;
    seen.current = null;
    return null;
  }
  detector.current ??= new OvertakeDetector();
  queue.current ??= new OvertakeQueue();
  const now = performance.now();
  // Once per telemetry frame (a second render of the same frame passes no new cars)
  if (seen.current !== t) {
    seen.current = t;
    const racing = race.phase === "racing" && !race.rollingFormation;
    const passed = detector.current.update({ run: t.runId ?? 0, racing, standings: race.standings, lapLengthM });
    if (passed.length) queue.current.push(passed, now);
  }
  return queue.current.current(now);
}

/** The overtake card for the pass `e` (useOvertakeCard's) */
export const GtOvertakeCard: React.FC<{ e: OvertakeEvent; carId?: CarId; w: GtWords }> = ({ e, carId, w }) => {
  const car = carFor(e.vehicle, carId);
  const driver = driverLabel({ isPlayer: false, name: e.name, driverCode: e.code });
  return (
    <section role="status" aria-label={w.passed(driver)} className={`flex w-[380px] items-stretch text-lc-chalk ${PLATE}`}>
      <i aria-hidden className="w-1.5 shrink-0" style={{ backgroundColor: e.color }} />
      <span className="flex shrink-0 items-center bg-lc-void px-1.5">
        <CarPicture key={car?.id ?? "none"} id={car?.id ?? null} title={car?.title ?? ""} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-1.5 px-3.5 py-2">
        <span className={`${LBL_TYPE} text-lc-gain`}>{w.passedTag}</span>
        <b className={`${MONO} truncate text-[17px] font-bold uppercase`}>{driver}</b>
        {car ? (
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-[12px] font-semibold text-lc-fog">{car.title}</span>
          </span>
        ) : null}
      </span>
    </section>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Start countdown                                                                                                     */
/* ------------------------------------------------------------------------------------------------------------------ */

const RING_R = 58;
const RING_C = 70;

/** When the race got under way (lights out, or a rolling start's green), on the frame clock, for the "go" */
function useGoAt(t: CarTelemetry): number | null {
  const starting = t.race?.phase === "lights" || Boolean(t.race?.rollingFormation);
  const ref = useRef<{ starting: boolean; at: number | null; run: number }>({ starting, at: null, run: t.runId ?? 0 });
  const r = ref.current;
  if (r.run !== (t.runId ?? 0)) {
    r.run = t.runId ?? 0;
    r.at = null;
  }
  if (r.starting && !starting && t.race?.phase === "racing") r.at = performance.now();
  r.starting = starting;
  return r.at;
}

/**
 * The start countdown ring: the wait's last ten seconds, then the five lights filling it, then "go". Drawn in the HUD's
 * top-centre column in the start lights' place (scaled with it), the shared gantry stepping aside (`StartLights`'
 * `ownLightsS`)
 */
export const GtCountdown: React.FC<{ t: CarTelemetry; beeps: boolean }> = ({ t, beeps }) => {
  // Its own two words: it is drawn outside the layout, which holds the rest (useGtWords)
  const tx = useTranslations("hudStyles.gtLike");
  const w = useMemo(() => ({ countdown: tx("countdown"), go: tx("go") }), [tx]);
  const race = t.race;
  const goAt = useGoAt(t);
  const notice = t.startNotice;
  const view = countdownView({
    phase: race?.phase,
    lightsOn: race?.lightsOn ?? 0,
    toLightsS: notice?.grid ? notice.leftS : null,
    rollingStage: race?.rollingFormation?.stage ?? null,
    rollingCountdown: race?.rollingFormation?.countdown ?? null,
    sinceGoMs: goAt === null ? null : performance.now() - goAt,
  });
  const prev = useRef<CountdownView | null>(null);
  useEffect(() => {
    const cue = countdownCue(prev.current, view);
    prev.current = view;
    if (cue && beeps) playHudCue(cue === "go" ? "count_go" : "count_pip");
  });
  if (!view) return null;
  const go = view.kind === "go";
  return (
    <div role="timer" aria-label={w.countdown} className="flex flex-col items-center">
      <svg viewBox="0 0 140 140" className="size-[140px]" aria-hidden>
        <circle cx={RING_C} cy={RING_C} r={RING_R + 12} fill="var(--color-lc-void)" fillOpacity={0.82} />
        {Array.from({ length: view.ticks }, (_, i) => {
          // Ticks from the top, clockwise; the full ones are the seconds still to come, or the lights on
          const a = (i / view.ticks) * Math.PI * 2;
          const half = (Math.PI / view.ticks) * 0.72;
          const x0 = RING_C + RING_R * Math.sin(a - half);
          const y0 = RING_C - RING_R * Math.cos(a - half);
          const x1 = RING_C + RING_R * Math.sin(a + half);
          const y1 = RING_C - RING_R * Math.cos(a + half);
          const full = i < view.full;
          const color = view.kind === "lights" ? HUD_LOSS : "var(--color-lc-volt)";
          return (
            <path
              key={i}
              d={`M${x0.toFixed(2)} ${y0.toFixed(2)}A${RING_R} ${RING_R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`}
              fill="none"
              stroke={full ? color : "var(--color-lc-chalk)"}
              strokeOpacity={full ? 1 : 0.14}
              strokeWidth={9}
            />
          );
        })}
        {go ? <circle cx={RING_C} cy={RING_C} r={RING_R} fill="none" stroke="var(--color-lc-gain)" strokeWidth={9} /> : null}
        {view.number !== null ? (
          <text x={RING_C} y={RING_C + 20} textAnchor="middle" className="lc-disp" fontSize={58} fill="var(--color-lc-chalk)">
            {view.number}
          </text>
        ) : go ? (
          // A longer word for "go" in some languages: smaller, to stay inside the ring
          <text
            x={RING_C}
            y={RING_C + 14}
            textAnchor="middle"
            className="lc-disp"
            fontSize={w.go.length > 4 ? Math.max(24, Math.round(160 / w.go.length)) : 40}
            fill="var(--color-lc-gain)"
          >
            {w.go}
          </text>
        ) : null}
      </svg>
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Pit lane                                                                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

export const GtPitPanel: React.FC<{ t: CarTelemetry; w: GtWords }> = ({ t, w }) => {
  const units = useUnits();
  const pit = t.pit;
  if (!pit) return null;
  const speed = Math.round(speedIn(Math.abs(t.speedKmh), units.speed));
  const limit = Math.round(speedIn(pit.limitKmh, units.speed));
  const bar = limitBarFraction(t.speedKmh, pit.limitKmh);
  const est = stopEstimate(pit);
  const working = pit.phase === "servicing";
  const done = working && pit.serviceTotalS > 0 ? Math.max(0, Math.min(1, 1 - pit.serviceLeftS / pit.serviceTotalS)) : 0;
  const repairs = pit.strategy.repairDamage && pit.repairS > 0;
  const to = pit.toBoxM;
  return (
    <section role={pit.overLimit ? "alert" : "status"} aria-label={w.pitLane} className={`w-[380px] text-lc-chalk ${PLATE}`}>
      <header className="flex h-8 items-center gap-2.5 bg-lc-void/96 px-3">
        <Icon name="pitLane" size="xs" className="size-4 text-lc-fog" />
        <span className={LBL}>{w.pitLane}</span>
        <span
          className={`${LBL_TYPE} ml-auto px-1.5 py-1 ${pit.overLimit ? "bg-lc-loss text-lc-void" : pit.limiterOn ? "bg-lc-info text-lc-void" : "text-lc-slate inset-ring inset-ring-white/14"}`}
        >
          {pit.overLimit ? w.speeding : pit.limiterOn ? w.limiterOn : w.limiterOff}
        </span>
      </header>
      <div className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2.5 px-3 pt-2.5 pb-3">
        {/* The speed against the limit */}
        <span className="flex flex-col gap-1.5">
          <span className="flex items-baseline gap-1.5">
            <b className={`${MONO} text-[28px] ${pit.overLimit ? "text-lc-loss" : ""}`}>{speed}</b>
            <span className={LBL}>
              / {limit} {SPEED_LABEL[units.speed]}
            </span>
          </span>
          <span aria-hidden className="relative block h-[6px] bg-lc-titanium">
            <i className={`absolute inset-0 origin-left ${pit.overLimit ? "bg-lc-loss" : "bg-lc-info"}`} style={{ transform: `scaleX(${bar.toFixed(3)})` }} />
            <i className="absolute -top-1 h-[14px] w-0.5 bg-lc-chalk" style={{ left: `${LIMIT_AT * 100}%` }} />
          </span>
        </span>
        {/* The box: how far, or the crew at work */}
        <span className="flex flex-col items-end gap-1.5">
          <span className={LBL}>{w.box(pit.boxIndex + 1)}</span>
          <b className={`${MONO} text-[18px]`}>
            {working ? `${pit.serviceLeftS.toFixed(1)} s` : pit.phase === "box" ? w.inBox : to !== null && to > 0 ? `${Math.round(heightIn(to, units.speed))} ${HEIGHT_LABEL[units.speed]}` : "--"}
          </b>
        </span>
        {working ? (
          <span aria-hidden className="col-span-2 relative block h-1 bg-lc-titanium">
            <i className="absolute inset-0 origin-left bg-lc-loss" style={{ transform: `scaleX(${done.toFixed(3)})` }} />
          </span>
        ) : null}
        {/* The stop planned: tyres, repairs, how long */}
        <span className="col-span-2 flex items-center gap-3 border-t border-white/8 pt-2.5">
          <span className={LBL}>{working ? w.crew : w.stop}</span>
          <span className="flex items-center gap-1.5">
            <CompoundGlyph compound={pit.strategy.nextCompound} size={15} />
            <b className={`${MONO} text-[12px] font-bold uppercase`}>{w.compound[pit.strategy.nextCompound]}</b>
          </span>
          <span className={`${LBL_TYPE} ${repairs ? "text-lc-caution" : "text-lc-slate"}`}>{repairs ? w.repairs : w.noRepairs}</span>
          <b className={`${MONO} ml-auto text-[13px]`}>{w.stopTime(est.seconds.toFixed(1), est.exact ? "yes" : "no")}</b>
        </span>
      </div>
    </section>
  );
};
