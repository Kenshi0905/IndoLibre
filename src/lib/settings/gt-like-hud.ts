/**
 * The GT-Like layout's own settings (`hud.gtLike`): each of its parts on or off, and the choices only it has. A part
 * switched off is not drawn at all (and costs no frame time). Every part is on by default except the tyre pressures
 * and the braking cue (#340: the cue flashing on every straight read as noise).
 */

/** The cluster's rev counter: Auto gives road cars and classics a round dial, race cars the digital bar */
export type RevCounterSetting = "auto" | "digital" | "analog";
export const REV_COUNTER_SETTINGS: readonly RevCounterSetting[] = ["auto", "digital", "analog"];

/** The damage diagram: while the car is damaged, always, or never */
export type GtLikeDamageMode = "auto" | "always" | "off";
export const GT_LIKE_DAMAGE_MODES: readonly GtLikeDamageMode[] = ["auto", "always", "off"];

export interface GtLikeSettings {
  /** The position plate and the running order (top three and the cars round the player, with gaps and trends) */
  order: boolean;
  /** The lap timer with its sector segments */
  timer: boolean;
  /** A short chime for a fastest sector or lap */
  chimes: boolean;
  /** The circuit map */
  map: boolean;
  /** The list of the last laps */
  lapList: boolean;
  /** The speed, gear and rev cluster at the bottom centre */
  cluster: boolean;
  revCounter: RevCounterSetting;
  /** The pedal bars beside the cluster */
  pedals: boolean;
  /** The tyre card: each tyre's inner, middle and outer temperatures and wear */
  tyres: boolean;
  /** The tyre pressures on the tyre card */
  tyrePressure: boolean;
  damage: GtLikeDamageMode;
  /** The row of driving-aid and warning lamps */
  aids: boolean;
  /** Arcs at the screen's sides while a car is alongside */
  blindSpot: boolean;
  /** A radar page in the MFD */
  mfdRadar: boolean;
  /** A card naming the car just passed */
  overtake: boolean;
  /** A camera round the car while the grid waits for the start */
  startCamera: boolean;
  /** The start countdown ring */
  countdown: boolean;
  /** The countdown's beeps */
  countdownBeeps: boolean;
  /** The pit-lane panel (limiter, speed against the limit, distance to the box, the stop) */
  pitPanel: boolean;
  /** The session clock, time of day and weather */
  session: boolean;
  /** "Brake" flashing ahead of the braking points */
  brakeCue: boolean;
}

export const DEFAULT_GT_LIKE_SETTINGS: GtLikeSettings = {
  order: true,
  timer: true,
  chimes: true,
  map: true,
  lapList: true,
  cluster: true,
  revCounter: "auto",
  pedals: true,
  tyres: true,
  tyrePressure: false,
  damage: "auto",
  aids: true,
  blindSpot: true,
  mfdRadar: true,
  overtake: true,
  startCamera: true,
  countdown: true,
  countdownBeeps: true,
  pitPanel: true,
  session: true,
  brakeCue: false,
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);
const oneOf = <T extends string>(v: unknown, all: readonly T[], d: T): T => (all.includes(v as T) ? (v as T) : d);

/** A save's `hud.gtLike` (missing or partial in saves from before it) */
export function parseGtLikeSettings(v: unknown): GtLikeSettings {
  const d = DEFAULT_GT_LIKE_SETTINGS;
  if (!isObj(v)) return { ...d };
  return {
    order: bool(v.order, d.order),
    timer: bool(v.timer, d.timer),
    chimes: bool(v.chimes, d.chimes),
    map: bool(v.map, d.map),
    lapList: bool(v.lapList, d.lapList),
    cluster: bool(v.cluster, d.cluster),
    revCounter: oneOf(v.revCounter, REV_COUNTER_SETTINGS, d.revCounter),
    pedals: bool(v.pedals, d.pedals),
    tyres: bool(v.tyres, d.tyres),
    tyrePressure: bool(v.tyrePressure, d.tyrePressure),
    damage: oneOf(v.damage, GT_LIKE_DAMAGE_MODES, d.damage),
    aids: bool(v.aids, d.aids),
    blindSpot: bool(v.blindSpot, d.blindSpot),
    mfdRadar: bool(v.mfdRadar, d.mfdRadar),
    overtake: bool(v.overtake, d.overtake),
    startCamera: bool(v.startCamera, d.startCamera),
    countdown: bool(v.countdown, d.countdown),
    countdownBeeps: bool(v.countdownBeeps, d.countdownBeeps),
    pitPanel: bool(v.pitPanel, d.pitPanel),
    session: bool(v.session, d.session),
    brakeCue: bool(v.brakeCue, d.brakeCue),
  };
}
