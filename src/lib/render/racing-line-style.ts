/**
 * How the racing line is drawn (racing-line-visual.ts), as the player sets it (Settings > Driving > Assists, under the
 * racing line), and the arithmetic of drawing it: how much of the line is drawn ahead, the colour of a dash for a
 * braking urgency, which dashes "braking zones only" keeps. Plain data and numbers, no three.js: the settings and the
 * verify script read it too.
 *
 * The defaults draw the line exactly as it was before these options: the whole lap, dashes, green / amber / red at the
 * same thresholds, 0.88 opaque.
 */

/** Everything (the line as it always was) or only where to lift and brake, with a short lead-in */
export type RacingLineShows = "full" | "zones";
/** How far ahead the line is drawn: a short stretch, more, a long way, or the whole lap (as it always was) */
export type RacingLineLength = "short" | "medium" | "long" | "lap";
/** Green / amber / red, or one colour whose brightness shows the braking */
export type RacingLineColour = "braking" | "single";
export type RacingLineShape = "dashes" | "chevrons" | "ribbon";
/** How early the amber comes and how quickly the red builds (the colours only: the braking guide is the same) */
export type RacingLineWarning = "early" | "normal" | "late";
/** The track-edge lines: white, or the racing line's braking colour at that point */
export type EdgeLineColour = "white" | "braking";

export interface RacingLineStyle {
  shows: RacingLineShows;
  /** Braking points follow the grip the car has now (live-braking-guide.ts) */
  followsGrip: boolean;
  length: RacingLineLength;
  /** The line's opacity (0.25..1) */
  opacity: number;
  colour: RacingLineColour;
  shape: RacingLineShape;
  warning: RacingLineWarning;
  /** Thin glowing lines along both edges of the road, close ahead of the car */
  edges: boolean;
  edgeColour: EdgeLineColour;
}

export const RACING_LINE_SHOWS: readonly RacingLineShows[] = ["full", "zones"];
export const RACING_LINE_LENGTHS: readonly RacingLineLength[] = ["short", "medium", "long", "lap"];
export const RACING_LINE_COLOURS: readonly RacingLineColour[] = ["braking", "single"];
export const RACING_LINE_SHAPES: readonly RacingLineShape[] = ["dashes", "chevrons", "ribbon"];
export const RACING_LINE_WARNINGS: readonly RacingLineWarning[] = ["early", "normal", "late"];
export const EDGE_LINE_COLOURS: readonly EdgeLineColour[] = ["white", "braking"];
export const RACING_LINE_OPACITY_MIN = 0.25;
export const RACING_LINE_OPACITY_MAX = 1;

export const DEFAULT_RACING_LINE_STYLE: RacingLineStyle = {
  shows: "full",
  followsGrip: true,
  length: "lap",
  opacity: 0.88,
  colour: "braking",
  shape: "dashes",
  warning: "normal",
  edges: false,
  edgeColour: "white",
};

const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  typeof v === "string" && (options as readonly string[]).includes(v) ? (v as T) : fallback;

/** A saved style, checked: unknown or invalid fields take their defaults */
export function parseRacingLineStyle(raw: unknown): RacingLineStyle {
  const d = DEFAULT_RACING_LINE_STYLE;
  if (!raw || typeof raw !== "object") return { ...d };
  const r = raw as Record<string, unknown>;
  const opacity = typeof r.opacity === "number" && Number.isFinite(r.opacity) ? r.opacity : d.opacity;
  return {
    shows: oneOf(r.shows, RACING_LINE_SHOWS, d.shows),
    followsGrip: typeof r.followsGrip === "boolean" ? r.followsGrip : d.followsGrip,
    length: oneOf(r.length, RACING_LINE_LENGTHS, d.length),
    opacity: Math.min(RACING_LINE_OPACITY_MAX, Math.max(RACING_LINE_OPACITY_MIN, opacity)),
    colour: oneOf(r.colour, RACING_LINE_COLOURS, d.colour),
    shape: oneOf(r.shape, RACING_LINE_SHAPES, d.shape),
    warning: oneOf(r.warning, RACING_LINE_WARNINGS, d.warning),
    edges: typeof r.edges === "boolean" ? r.edges : d.edges,
    edgeColour: oneOf(r.edgeColour, EDGE_LINE_COLOURS, d.edgeColour),
  };
}

// ---- How much is drawn

/** Metres drawn ahead of the car for each length (the lap: all of it) */
export const LENGTH_AHEAD_M: Record<RacingLineLength, number> = { short: 150, medium: 350, long: 700, lap: Infinity };
/** Behind the car, a short length still draws a little (the chase view looks over it) (m) */
export const LENGTH_BEHIND_M = 12;
/** The whole lap is drawn, and recoloured live from this far behind to this far ahead (m), as it always was */
export const LAP_LIVE_BEHIND_M = 65;
export const LAP_LIVE_AHEAD_M = 350;
/** A drawn length fades out over its last share */
export const LENGTH_FADE_SHARE = 0.25;
/** The track-edge lines: drawn this far ahead at most (m), and a little behind */
export const EDGE_AHEAD_M = 180;
export const EDGE_BEHIND_M = 6;

export interface LineWindow {
  /** Samples drawn (and recoloured each frame) behind and ahead of the car's sample */
  behind: number;
  ahead: number;
  /** The whole lap is drawn (only `behind`..`ahead` is recoloured live) */
  wholeLap: boolean;
}

/**
 * The samples a length draws and recolours each frame on a lap of `n` samples, `totalLengthM` long. The lap: all of it
 * drawn and the window that always was recoloured; a length: only what it draws, so a shorter line costs less
 */
export function lineWindow(length: RacingLineLength, n: number, totalLengthM: number): LineWindow {
  const stepM = Math.max(0.5, totalLengthM / Math.max(1, n));
  if (length === "lap") {
    return {
      behind: Math.max(6, Math.ceil(LAP_LIVE_BEHIND_M / stepM)),
      ahead: Math.max(40, Math.min(n >> 1, Math.ceil(LAP_LIVE_AHEAD_M / stepM))),
      wholeLap: true,
    };
  }
  const behind = Math.max(1, Math.ceil(LENGTH_BEHIND_M / stepM));
  const ahead = Math.max(4, Math.min(n - behind - 1, Math.ceil(LENGTH_AHEAD_M[length] / stepM)));
  return { behind, ahead, wholeLap: false };
}

/** The edge lines' window: close ahead of the car, never further than the racing line's length */
export function edgeWindow(length: RacingLineLength, n: number, totalLengthM: number): LineWindow {
  const stepM = Math.max(0.5, totalLengthM / Math.max(1, n));
  const aheadM = Math.min(EDGE_AHEAD_M, LENGTH_AHEAD_M[length]);
  const behind = Math.max(1, Math.ceil(EDGE_BEHIND_M / stepM));
  return { behind, ahead: Math.max(4, Math.min(n - behind - 1, Math.ceil(aheadM / stepM))), wholeLap: false };
}

/** Alpha of the sample `offset` samples ahead in a drawn length of `ahead` samples: the last share fades out */
export function lengthFade(offset: number, ahead: number): number {
  const fadeFrom = ahead * (1 - LENGTH_FADE_SHARE);
  if (offset <= fadeFrom) return 1;
  return Math.max(0, (ahead - offset) / Math.max(1, ahead - fadeFrom));
}

// ---- Colours

export interface WarningThresholds {
  /** The warning lead before the last braking point that the line's own urgency allows (s) */
  leadS: number;
  /** Urgency where amber starts and where red starts building */
  amberAt: number;
  redAt: number;
}

/** Normal is the line as it always was: 0.65 s of warning, amber from 0.25, red from 0.62 */
export const WARNING_THRESHOLDS: Record<RacingLineWarning, WarningThresholds> = {
  early: { leadS: 1.0, amberAt: 0.2, redAt: 0.5 },
  normal: { leadS: 0.65, amberAt: 0.25, redAt: 0.62 },
  late: { leadS: 0.4, amberAt: 0.3, redAt: 0.78 },
};

/**
 * The one colour of a single-colour line (a cold white), and how bright it is on throttle, lifting and braking. On the
 * throttle it is still lighter than the asphalt (at a third it read as a dark stripe on grey tarmac)
 */
export const SINGLE_RGB = [0.62, 0.88, 1.0] as const;
const SINGLE_DIM = 0.55;
const SINGLE_LIFT = 0.78;

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** The same arithmetic as three.js's MathUtils.lerp, which the line always used: the default colours to the bit */
const lerp = (a: number, b: number, t: number) => (1 - t) * a + t * b;

/**
 * The colour of a dash at braking urgency `u` (0 throttle, 1 brake now) into `out`. Green / amber / red: the line's
 * own ramps, between the warning's thresholds; single: one colour, dim on the throttle, brighter through the lift and
 * full on the brakes. Alpha is left to the caller
 */
export function urgencyColour(u: number, colour: RacingLineColour, th: WarningThresholds, out: Rgba): Rgba {
  if (colour === "single") {
    let k = SINGLE_DIM;
    if (u >= th.redAt) k = lerp(SINGLE_LIFT, 1, Math.min(1, (u - th.redAt) / (1 - th.redAt)));
    else if (u >= th.amberAt) k = lerp(SINGLE_DIM, SINGLE_LIFT, (u - th.amberAt) / (th.redAt - th.amberAt));
    out.r = SINGLE_RGB[0] * k;
    out.g = SINGLE_RGB[1] * k;
    out.b = SINGLE_RGB[2] * k;
    return out;
  }
  out.r = 0.05;
  out.g = 0.92;
  out.b = 0.38;
  if (u >= th.redAt) {
    const t = Math.min(1, (u - th.redAt) / (1 - th.redAt));
    out.r = 0.98;
    out.g = lerp(0.45, 0.08, t);
    out.b = lerp(0.08, 0.16, t);
  } else if (u >= th.amberAt) {
    const t = (u - th.amberAt) / (th.redAt - th.amberAt);
    out.r = lerp(0.05, 0.98, t);
    out.g = lerp(0.92, 0.72, t);
    out.b = lerp(0.38, 0.06, t);
  }
  return out;
}

/**
 * The colour of a dash beyond the live window, from its static braking-zone level (0 throttle, 0.5 lift, 1 braking),
 * as the line always painted them; single: the same brightness steps
 */
export function zoneColour(level: number, colour: RacingLineColour, out: Rgba): Rgba {
  const band = level < 0.28 ? 0 : level < 0.62 ? 1 : 2;
  if (colour === "single") {
    const k = band === 0 ? SINGLE_DIM : band === 1 ? SINGLE_LIFT : 1;
    out.r = SINGLE_RGB[0] * k;
    out.g = SINGLE_RGB[1] * k;
    out.b = SINGLE_RGB[2] * k;
    return out;
  }
  if (band === 0) {
    out.r = 0.05;
    out.g = 0.92;
    out.b = 0.38;
  } else if (band === 1) {
    out.r = 0.98;
    out.g = 0.76;
    out.b = 0.08;
  } else {
    out.r = 0.98;
    out.g = 0.12;
    out.b = 0.18;
  }
  return out;
}

// ---- Braking zones only

/** The lead-in drawn before a braking zone when only the zones are shown (m), fading in */
export const ZONES_LEAD_IN_M = 30;

/**
 * Alpha of each sample when only the braking zones are shown, walking back from the far end: 1 where the urgency is
 * amber or red, fading in over `ZONES_LEAD_IN_M` before such a sample, 0 elsewhere. `urgency[k]` for k in 0..count-1
 * are the samples in driving order, `stepM` apart; `distToZoneAfter` is how far past the last one the next zone starts
 * (m, Infinity: none known)
 */
export function zonesOnlyAlpha(
  urgency: ArrayLike<number>,
  count: number,
  stepM: number,
  amberAt: number,
  distToZoneAfter: number,
  out: Float32Array
): void {
  let dist = distToZoneAfter;
  for (let k = count - 1; k >= 0; k--) {
    if (urgency[k] >= amberAt) {
      dist = 0;
      out[k] = 1;
    } else {
      dist += stepM;
      out[k] = dist <= ZONES_LEAD_IN_M ? 1 - dist / (ZONES_LEAD_IN_M + stepM) : 0;
    }
  }
}
