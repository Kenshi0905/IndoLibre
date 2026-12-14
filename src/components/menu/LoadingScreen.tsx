"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { BASE_ALTITUDE_M, type BuiltTrackData, DEFAULT_TRACK_ID, TURN_METADATA } from "@/lib/track-data";
import { getTrackInfo } from "@/lib/track-registry";
import { formatMegabytes, useAssetProgress, type AssetTask, type ShaderWork } from "@/lib/loading/asset-progress";
import { keyLabel } from "@/lib/input/bindings";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { LiveRegion } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { exitDelay } from "@/components/ui/motion";
import { usePresence } from "@/components/ui/Presence";
import { cx } from "@/components/ui/styles";
import { useUnits } from "@/lib/settings/ui-prefs";
import { DISTANCE_LABEL, distanceIn } from "@/lib/settings/units";
import { carById, type CarId } from "@/lib/cars/car-registry";
import { supportLabel } from "@/lib/modder-support";
import { carMaker, circuitMaker, GAME_MAKER } from "@/lib/modders";
import { useStoreBuild } from "@/lib/use-store-build";
import { sealedContentProblem } from "@/lib/sealed-content";
import { LIGHTS, LOADING_ROOT, LoadingShell } from "./LoadingShell";

type LoadingTranslator = ReturnType<typeof useTranslations<"menu.loading">>;

/** The tips, naming the player's own camera and racing-line keys as printed on their keyboard */
const tipsFor = (tx: LoadingTranslator, camera: string, line: string, freeCamera: string, tvCamera: string) => [
  tx("tipMenu"),
  tx("tipBraking"),
  tx("tipCamera", { key: camera }),
  tx("tipFreeCamera", { freeKey: freeCamera, tvKey: tvCamera }),
  tx("tipLine", { key: line }),
  tx("tipBoost"),
];

/** A tip for a circuit high enough for the thin air to matter (to the nearest 50 m) */
const altitudeTip = (tx: LoadingTranslator, m: number) =>
  tx("tipAltitude", { altitude: (Math.round(m / 50) * 50).toLocaleString("en-US") });

const settledTask = (t: AssetTask) => t.status === "done" || t.status === "failed";

/** What is being waited for now: the task loading, or the next one */
const currentTask = (tasks: readonly AssetTask[]) => tasks.find((t) => t.status === "loading") ?? tasks.find((t) => t.status === "pending");

/** One task's line: what is arriving, with its size where it is known */
function taskLine(tx: LoadingTranslator, task: AssetTask): string {
  if (task.id === "shaders") return task.status === "loading" ? tx("preparingGraphics") : tx("shadersQueued");
  if (task.status === "pending") return tx("assetQueued", { asset: task.label });
  return task.totalBytes > 0
    ? tx("assetProgress", { asset: task.label, loaded: formatMegabytes(task.loadedBytes), total: formatMegabytes(task.totalBytes) })
    : `${task.label}`;
}

/**
 * The wait in words, for what this screen waits for: on the way to the menus, the car and then the garage (the circuit
 * may be coming in meanwhile, but the screen does not wait for it); on the way to the track, each task in turn
 */
function stageLine(tx: LoadingTranslator, tasks: readonly AssetTask[], waitingFor: "menus" | "track", ready: boolean, done: boolean): string {
  if (done) return tx("ready");
  // Going on to the menus with the circuit still to come
  if (ready) return tx("menusReady");
  if (tasks.every((t) => t.status === "pending" && t.loadedBytes === 0)) return tx("startingUp");
  if (waitingFor === "menus") {
    const car = tasks.find((t) => t.id === "car");
    return car && !settledTask(car) ? taskLine(tx, car) : tx("preparingGarage");
  }
  const now = currentTask(tasks);
  return now ? taskLine(tx, now) : tx("ready");
}

/** The figure beside the words while the graphics are prepared: the programs ready of those made, where they are counted */
const shaderDetail = (tx: LoadingTranslator, work: ShaderWork | null) =>
  work && work.total > 0 ? tx("preparingGraphicsCount", { done: String(work.done), total: String(work.total) }) : undefined;

/** How long the graphics step runs before the screen says what it is and that the next visit is quicker (ms) */
const GRAPHICS_NOTE_AFTER_MS = 1500;

/**
 * Who made what is about to load: the circuit's modder, the car's (in its credit's words: the Liana's is its
 * physics), and the game. A maker who takes donations gets a direct link plus a reminder that their Source button
 * always carries it. Left out in the Android app (store-mode.ts).
 */
const MakersLines: React.FC<{ trackId: string; trackName: string; carId: CarId }> = ({ trackId, trackName, carId }) => {
  const store = useStoreBuild();
  const tx = useTranslations("menu.loading");
  const circuit = circuitMaker(trackId);
  const car = carMaker(carId);
  const carTitle = carById(carId).title;
  const name = (chunks: React.ReactNode) => <span className="font-semibold text-lc-chalk">{chunks}</span>;
  const lines = [
    circuit ? { key: "circuit", text: tx.rich("circuitBy", { circuit: trackName, maker: circuit.name, name }), maker: circuit } : null,
    {
      key: "car",
      // In the credit's own words: the Liana's is its physics
      text:
        car.role === "Model"
          ? tx.rich("carModelBy", { car: carTitle, maker: car.name, name })
          : car.role === "Physics"
            ? tx.rich("carPhysicsBy", { car: carTitle, maker: car.name, name })
            : tx.rich("carRoleBy", { car: carTitle, role: car.role.toLowerCase(), maker: car.name, name }),
      maker: car,
    },
    { key: "game", text: tx.rich("gameBy", { maker: GAME_MAKER.name, name }), maker: GAME_MAKER },
  ].filter((l): l is NonNullable<typeof l> => l !== null);
  const anySupport = !store && lines.some((l) => l.maker.support);
  return (
    <div className="flex flex-col gap-2 border-t border-lc-line pt-3.5 short:pt-2.5">
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-lc-ui leading-snug text-lc-slate short:text-lc-caption">
        {lines.map((l) => (
          <li key={l.key}>
            {l.text}
            {!store && l.maker.support ? (
              <>
                {" · "}
                <a
                  href={l.maker.support.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-lc-fog underline decoration-lc-keyline underline-offset-2 transition-colors hover:text-lc-volt"
                >
                  {supportLabel(l.maker.support)}
                </a>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {anySupport ? (
        <p className="m-0 flex items-start gap-1.5 text-lc-ui-sm leading-snug text-lc-fog short:hidden">
          <Icon name="support" className="mt-px shrink-0 text-lc-volt" />
          {tx("donateHint")}
        </p>
      ) : null}
    </div>
  );
};

export interface LoadingScreenProps {
  track: BuiltTrackData;
  /** The car about to drive, for its maker's line */
  carId: CarId;
  /** It goes on by itself: to the track, or to the menus with the circuit still loading behind them */
  ready: boolean;
  /**
   * Whether it is up (default true). Taken down, it fades out over the session in its own time (a timer: at once where
   * motion is off) and is inert meanwhile; up again, it starts afresh
   */
  visible?: boolean;
  /**
   * What it waits for: the menus (the car and the garage; the circuit may still be loading when it goes) or the track
   * (everything). Its words follow it; its number is always the whole way to driving, so a hand-over to the menus never
   * reads as finished
   */
  waitingFor?: "menus" | "track";
  /**
   * A new session is being built behind it (a renderer swap): the load the progress store holds is the old session's,
   * so it waits at nothing for the new one's rather than show the old figure and then fall back
   */
  newSession?: boolean;
  /** The camera and racing-line keys (KeyboardEvent.code) the tips name, as printed on this keyboard */
  cameraKey?: string;
  freeCameraKey?: string;
  tvCameraKey?: string;
  lineKey?: string;
  /** Called once, as it goes on by itself (loaded): not inside a user gesture */
  onStart: () => void;
  /** Called once its own fade-out has finished */
  onDone: () => void;
}

/**
 * Full-screen LibreCorsa loading screen (LoadingShell's layout): the circuit draws itself in Corsa Volt as the assets
 * arrive and the five start lights fill; once everything is ready the lights go out and it goes on by itself (no key to
 * press: the sound unlocks on the player's first input instead, first-input-unlock.ts). It leaves by fading over the
 * session, whether it goes on by itself or the game takes it down.
 */
export const LoadingScreen: React.FC<LoadingScreenProps> = ({ visible = true, ...props }) => {
  // Up again after it went (a drive asked for before the circuit was ready): a new screen, not the old one turning back
  const [shownAs, setShownAs] = useState({ visible, epoch: 0 });
  if (shownAs.visible !== visible) setShownAs({ visible, epoch: visible ? shownAs.epoch + 1 : shownAs.epoch });
  const { mounted, state } = usePresence(visible, { exit: "scene", appear: false });
  if (!mounted) return null;
  return <LoadingScreenBody key={shownAs.epoch} {...props} firstShowing={shownAs.epoch === 0} exiting={state === "exit"} />;
};

const LoadingScreenBody: React.FC<Omit<LoadingScreenProps, "visible"> & { exiting: boolean; firstShowing: boolean }> = ({
  track,
  carId,
  ready,
  waitingFor = "track",
  newSession = false,
  firstShowing,
  cameraKey,
  freeCameraKey,
  tvCameraKey,
  lineKey,
  onStart,
  onDone,
  exiting,
}) => {
  const progress = useAssetProgress();
  const units = useUnits();
  const layout = useKeyLayout();
  const tx = useTranslations("menu.loading");
  const tips = useMemo(() => {
    const base = tipsFor(
      tx,
      keyLabel(cameraKey ?? "KeyC"),
      keyLabel(lineKey ?? "KeyR"),
      keyLabel(freeCameraKey ?? "F7"),
      keyLabel(tvCameraKey ?? "F8"),
    );
    return BASE_ALTITUDE_M >= 1000 ? [altitudeTip(tx, BASE_ALTITUDE_M), ...base] : base;
    // Re-run when the layout is read (its identity changes): the key names follow it; and with the language
  }, [layout, cameraKey, freeCameraKey, tvCameraKey, lineKey, tx]);
  const [tip, setTip] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  // The fade's end; cleared only on unmount (the listeners' effect can re-run mid-fade and must not drop it)
  const doneTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (doneTimer.current !== null) window.clearTimeout(doneTimer.current);
    },
    []
  );
  // Up over a load that is not its own, it waits at nothing for the one it is for rather than show the other's figure and
  // then fall back: up with the game (its session is built after it, and a circuit switch or a restart remounts the
  // game over the last circuit's load, finished or not), over a new session (a renderer swap), or over a load that is
  // over and not ready for it
  const [staleLoad] = useState(() => (firstShowing || newSession || (progress.settled && !ready) ? progress.loadId : null));
  const fresh = staleLoad === null || progress.loadId !== staleLoad;
  const tasks = fresh ? progress.tasks : [];
  const failed = fresh && progress.anyFailed;
  const slowShaders = fresh && progress.hint === "slowShaders";
  // The whole way to driving: 100 % (and the lights out) only once all of it is in and the screen goes on. Going on to
  // the menus early, it shows how far the circuit has come, and goes on loading it behind them
  const done = ready && (waitingFor === "track" || progress.settled);
  const shown = done ? 1 : fresh ? progress.progress : 0;
  const percent = done ? 100 : Math.min(99, Math.floor(shown * 100));
  // The graphics step, once it has run a moment (a warm load's is over before then): said plainly, with the note
  const now = currentTask(tasks);
  const preparing = !ready && now?.id === "shaders" && now.status === "loading";
  const [graphicsNote, setGraphicsNote] = useState(false);
  useEffect(() => {
    if (!preparing) {
      setGraphicsNote(false);
      return;
    }
    const id = window.setTimeout(() => setGraphicsNote(true), GRAPHICS_NOTE_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [preparing]);
  const trackInfo = getTrackInfo(track.id ?? DEFAULT_TRACK_ID);

  const circuit = useMemo(() => {
    // A hill climb draws its run, from the start line to the finish, not the loop its data closes
    const finishS = track.pointToPoint?.finishS;
    const samples = finishS === undefined ? track.samples : track.samples.filter((s) => s.s <= finishS);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of samples) {
      minX = Math.min(minX, s.position.x);
      maxX = Math.max(maxX, s.position.x);
      minZ = Math.min(minZ, s.position.z);
      maxZ = Math.max(maxZ, s.position.z);
    }
    const size = Math.max(maxX - minX, maxZ - minZ);
    const ox = (size - (maxX - minX)) / 2;
    const oz = (size - (maxZ - minZ)) / 2;
    const pts = samples
      .filter((_, i) => i % 3 === 0)
      .map((s) => [((s.position.x - minX + ox) / size) * 100, ((s.position.z - minZ + oz) / size) * 100] as const);
    const d = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`).join(" ");
    return { d: finishS === undefined ? `${d} Z` : d, pts };
  }, [track]);
  const outline = circuit.d;
  // Start / finish marker across the first segment, and the dot at the drawing's leading edge
  const sf = useMemo(() => {
    const [a, b] = [circuit.pts[0], circuit.pts[1] ?? circuit.pts[0]];
    if (!a) return null;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / len;
    const ny = (b[0] - a[0]) / len;
    return { x: a[0], y: a[1], nx, ny };
  }, [circuit]);
  const comet = circuit.pts.length
    ? circuit.pts[Math.min(circuit.pts.length - 1, Math.floor(shown * circuit.pts.length))]
    : null;

  useEffect(() => {
    setTip(Math.floor(Math.random() * tips.length));
    const id = window.setInterval(() => setTip((t) => (t + 1) % tips.length), 5200);
    return () => window.clearInterval(id);
  }, [tips]);

  // Leaving: once only, and the screen always goes, whatever the start does. Not once the game has taken it down
  const start = useCallback(() => {
    if (!ready || exiting || leavingRef.current) return;
    leavingRef.current = true;
    try {
      onStart();
    } catch (err) {
      console.warn("Loading screen start failed; leaving it anyway", err);
    }
    setLeaving(true);
    doneTimer.current = window.setTimeout(onDone, exitDelay("scene"));
  }, [ready, exiting, onStart, onDone]);

  // Loaded: on by itself. A task after the commit that made it ready, so whatever takes the loading screen over in
  // that commit (a race the host started, a career round, a challenge, a renderer switch's drive) goes first; the
  // start then finds the phase moved on and only lets the screen go
  useEffect(() => {
    if (!ready || exiting) return;
    const id = window.setTimeout(start, 0);
    return () => window.clearTimeout(id);
  }, [ready, exiting, start]);

  const lit = done ? 0 : Math.min(LIGHTS, Math.floor(shown * LIGHTS + 0.001));
  const lengthKm = (track.pointToPoint?.finishS ?? track.totalLengthM) / 1000;
  const gone = leaving || exiting;
  const stage = stageLine(tx, tasks, waitingFor, ready, done);

  return (
    <div
      // The account side may reload the page for a newer cloud save while this is up and not yet gone on to the menus
      // (src/lib/account/account-store.ts)
      data-loading-screen={gone ? undefined : ""}
      // Leaving, it is only drawing: the screen under it takes the input at once
      inert={gone}
      aria-hidden={gone || undefined}
      className={cx(
        LOADING_ROOT,
        // The cross-fade into the session: opacity, and a slight push through it with full motion (a plain fade under
        // reduced motion, none on iOS: the dials are 0 there); compositor only, so a busy first frame doesn't stall it
        "transition-[opacity,scale] ease-lc-exit [transition-duration:calc(var(--transition-duration-lc-scene)*var(--lc-motion-time))]",
        gone ? "pointer-events-none scale-[calc(1+0.02*var(--lc-motion-travel))] opacity-0" : "pointer-events-auto opacity-100",
      )}
    >
      {/* The one thing a player waits for here, read out once: the track is ready, or the menus are and the circuit goes
          on loading behind them (not the percentage, which climbs); the screen goes on by itself from there */}
      <span className="sr-only" aria-live="polite">
        {done ? tx("readyAnnouncement") : ready ? tx("menusReady") : ""}
      </span>
      <LoadingShell
        value={shown}
        percent={percent}
        lit={lit}
        lightsOut={done}
        lightsLabel={done ? tx("lightsOut") : tx("lights", { lit: String(lit), total: String(LIGHTS) })}
        stage={stage}
        detail={preparing ? shaderDetail(tx, progress.shaderWork) : undefined}
        tone={done ? "good" : "info"}
        barKey={fresh ? progress.loadId : "waiting"}
        notes={
          <>
            <LiveRegion politeness="assertive" className={failed ? undefined : "-mt-2.5"}>
              {failed ? (
                <p className="m-0 flex items-start gap-2 text-lc-ui-sm leading-snug text-lc-caution">
                  <Icon name="warning" className="mt-px" />
                  {/* A build that can't open the sealed hosted models at all (no key, an older build) says so; one damaged file doesn't */}
                  {sealedContentProblem() && sealedContentProblem() !== "damaged" ? tx("contentLocked") : tx("assetsFailed")}
                </p>
              ) : null}
            </LiveRegion>
            {/* The graphics being prepared for this GPU, past a moment: what the wait is, and that it is shorter next time */}
            <LiveRegion politeness="polite" className={graphicsNote && preparing ? undefined : "-mt-2.5"}>
              {graphicsNote && preparing ? <p className="m-0 text-lc-ui-sm leading-snug text-lc-fog">{tx("preparingGraphicsNote")}</p> : null}
            </LiveRegion>
            {/* The shaders step running long without parallel compile (Firefox): said once, quietly */}
            <LiveRegion politeness="polite" className={slowShaders && !ready ? undefined : "-mt-2.5"}>
              {slowShaders && !ready ? <p className="m-0 text-lc-ui-sm leading-snug text-lc-fog">{tx("slowShaders")}</p> : null}
            </LiveRegion>
          </>
        }
        tip={
          <p key={tip} className="lc-body m-0 max-w-[60ch] sm:text-base">
            {tips[tip % tips.length]}
          </p>
        }
        makers={<MakersLines trackId={trackInfo.id} trackName={trackInfo.name} carId={carId} />}
        backdrop={
          // The circuit's own outline echoed in faint contour rings behind the drawing
          <svg
            aria-hidden
            viewBox="-60 -60 220 220"
            className="pointer-events-none fixed top-1/2 left-1/2 h-[170vmax] w-[170vmax] -translate-x-1/2 -translate-y-1/2 lg:start-[74%] lg:h-[150vmin] lg:w-[150vmin]"
          >
            <g fill="none" stroke="var(--color-lc-carbon)" strokeWidth="1">
              {[
                { k: 1.05, r: 8 },
                { k: 1.3, r: 4 },
                { k: 1.6, r: 0 },
              ].map(({ k, r }) => (
                <path
                  key={k}
                  d={outline}
                  vectorEffect="non-scaling-stroke"
                  transform={`translate(50 50) scale(${k}) rotate(${r}) translate(-50 -50)`}
                />
              ))}
            </g>
          </svg>
        }
        drawingLabel={tx("drawing", { circuit: trackInfo.name })}
        drawing={
          // The drawing follows each new value as it comes (no animation of its own: SVG is drawn on the main thread,
          // and the bar is what moves while that is busy)
          <g>
            <path d={outline} fill="none" stroke="var(--color-lc-carbon)" strokeWidth="5.6" strokeLinejoin="round" />
            <path d={outline} fill="none" stroke="var(--color-lc-titanium)" strokeWidth="1.6" strokeLinejoin="round" />
            <path
              d={outline}
              pathLength={1}
              fill="none"
              stroke="var(--color-lc-volt)"
              strokeWidth="1.6"
              strokeLinejoin="round"
              strokeLinecap="round"
              strokeDasharray="1 1"
              strokeDashoffset={1 - shown}
            />
            {!done && comet ? <circle cx={comet[0]} cy={comet[1]} r="1.6" fill="var(--color-lc-chalk)" /> : null}
            {sf ? (
              <line
                x1={sf.x - sf.nx * 3.4}
                y1={sf.y - sf.ny * 3.4}
                x2={sf.x + sf.nx * 3.4}
                y2={sf.y + sf.ny * 3.4}
                stroke="var(--color-lc-chalk)"
                strokeWidth="1.1"
                strokeLinecap="round"
              />
            ) : null}
          </g>
        }
        circuitName={trackInfo.name}
        circuitLine={tx("trackLine", {
          place: [trackInfo.layout, trackInfo.city].filter(Boolean).join(" · "),
          length: `${distanceIn(lengthKm, units.speed).toFixed(2)} ${DISTANCE_LABEL[units.speed]}`,
          turns: TURN_METADATA.length,
        })}
      />
    </div>
  );
};
