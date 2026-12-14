/**
 * Racecraft for the AI field: the judgements a racing driver makes about the cars around, layered on the field's
 * traffic planner (`AiOpponentField.planTraffic`):
 *
 *  - overlap, with hysteresis so "alongside" doesn't flicker as the cars swap a few centimetres
 *  - who owns the corner at turn-in: the car on the inside with its nose at least at the other car's middle; the
 *    other leaves it a car's width (the outside car of a pair yields only when it doesn't own the corner)
 *  - one defensive move per straight, never started under braking or against a car already alongside
 *  - no lunge that can't get alongside by the turn-in: a pass is started only if, at the closing speed, the car
 *    draws alongside before the corner's braking ends
 *  - hazards: a car spun, stopped or crawling on the road ahead is passed on the side with room, slowly if there is
 *    little, never followed into
 *  - yellow flags (a hazard within the zone ahead): lift, and no overtaking
 *  - blue flags: a car about to be lapped gives up the inside and doesn't defend
 *
 * Distances along the track (m), lateral offsets + right. The numbers are tuning values, not regulations.
 */

/** Alongside starts when the centres are within 0.85 car lengths, ends past 1.1 (hysteresis) */
const OVERLAP_IN_L = 0.85;
const OVERLAP_OUT_L = 1.1;

/** Whether two cars are alongside now, from the last frame's answer */
export function overlapNow(wasAlongside: boolean, dsM: number, dLatM: number, carLenM: number, carWidM: number): boolean {
  const ds = Math.abs(dsM);
  const lat = Math.abs(dLatM);
  if (wasAlongside) return ds < OVERLAP_OUT_L * carLenM && lat < carWidM + 2.4;
  return ds < OVERLAP_IN_L * carLenM && lat < carWidM + 1.6;
}

/**
 * The corner belongs to me when I'm on its inside with my nose at least at the other car's middle: `dsOtherMinusMe`
 * (centre to centre, + the other car ahead) at most half a car length. `insideSign` is the side of the corner's
 * inside (+ right), `myLatM` / `otherLatM` the offsets.
 */
export function ownsCorner(dsOtherMinusMe: number, myLatM: number, otherLatM: number, insideSign: number, carLenM: number): boolean {
  const onInside = Math.sign(myLatM - otherLatM) === Math.sign(insideSign) && insideSign !== 0;
  return onInside && dsOtherMinusMe <= 0.5 * carLenM;
}

/** Braking distance from `vMs` to `vCornerMs` at a mean deceleration (m) */
export function brakingDistanceM(vMs: number, vCornerMs: number, decelMs2: number): number {
  if (vCornerMs >= vMs) return 0;
  return (vMs * vMs - vCornerMs * vCornerMs) / (2 * Math.max(1, decelMs2));
}

/**
 * Whether a pass started now can draw alongside (the passing car's centre level with the other's) before the corner
 * ahead: what the closing speed makes up until this car's braking point, and what braking later than the other car
 * makes up in `brakingShare` of its braking zone (`brakeGainM`: how much shorter this car's braking zone is). A pass
 * completed on the brakes is fair; one started too late to get there is a lunge. The closing speed stops at the braking
 * point: a car carrying more speed from a tow brakes earlier, and counted on into the braking zone it dived down the
 * inside a few metres short. Without the later braking, a quicker car 10 m behind at the end of a straight never
 * tried. `distToCornerM` Infinity: no corner in sight.
 */
export function passFeasible(opts: {
  gapM: number;
  closingMs: number;
  speedMs: number;
  distToCornerM: number;
  brakingZoneM: number;
  brakingShare?: number;
  brakeGainM?: number;
}): boolean {
  if (!Number.isFinite(opts.distToCornerM)) return true;
  const share = opts.brakingShare ?? 0.5;
  const toBraking = Math.max(0, opts.distToCornerM - opts.brakingZoneM);
  const closing = opts.closingMs > 0.2 ? opts.closingMs : 0;
  const madeUp = (closing * toBraking) / Math.max(1, opts.speedMs) + share * Math.max(0, opts.brakeGainM ?? 0);
  return madeUp > Math.max(0, opts.gapM) && madeUp > 0;
}

/** Crawling: under this share of the car's own speed (`hazardPaceProfile`) wherever it is… */
const HAZARD_PACE_SHARE = 0.35;
/** …or, in a slow corner, under this speed (m/s), but never more than this share of its own speed there */
const HAZARD_FLOOR_MS = 8;
export const HAZARD_FLOOR_SHARE = 0.55;
/** A car braking into a corner at this share of its braking is still racing (lap 1, a queue braking early) */
const HAZARD_EASY_BRAKING = 0.35;

/**
 * A car on the road the others must treat as an obstacle, not as a car racing: spun, stopped, rejoining slowly, or
 * crawling, well under `ownSpeedMs`, the speed this car is expected to carry here (`hazardPaceProfile`). Its own, not
 * the circuit's (the LC26's): a road car at its normal pace up a climb sat under a third of that and through a hairpin
 * under 8 m/s, and was flagged lap after lap
 */
export function isHazardSpeed(speedMs: number, ownSpeedMs: number): boolean {
  return speedMs < Math.max(HAZARD_PACE_SHARE * ownSpeedMs, Math.min(HAZARD_FLOOR_MS, HAZARD_FLOOR_SHARE * ownSpeedMs));
}

/**
 * The speeds `isHazardSpeed` judges a car by round the lap: its expected speeds (m/s, every `ds` m of a closed lap),
 * with the braking zones eased to `HAZARD_EASY_BRAKING` of its braking at a speed (`brakingMs2`, m/s²). Its expected
 * speeds brake at the limit, at the last moment: a queue braking early into a corner sat under a third of them
 */
export function hazardPaceProfile(expectedMs: ArrayLike<number>, ds: number, brakingMs2: (speedMs: number) => number): Float64Array {
  const n = expectedMs.length;
  const v = Float64Array.from(expectedMs);
  // Backward pass, twice round the lap so the wrap is consistent
  for (let pass = 0; pass < 2 * n; pass++) {
    const i = n - 1 - (pass % n);
    const vj = v[(i + 1) % n];
    v[i] = Math.min(v[i], Math.sqrt(vj * vj + 2 * HAZARD_EASY_BRAKING * brakingMs2(vj) * ds));
  }
  return v;
}

/** Half-width a hazard takes across the road (m): a car sideways is near its length wide */
export function hazardHalfWidthM(headingErrRad: number, carLenM: number, carWidM: number): number {
  const a = Math.abs(Math.sin(headingErrRad));
  return 0.5 * (carWidM * (1 - a) + carLenM * a) + 0.4;
}

/**
 * Where to pass a hazard at `hazLatM` (half-width `hazHalfM`) on a road ±`halfRoadM`: the side with more room, and
 * how much room that is (m of free road beside it); null when neither side has room for the car. The line is the
 * car's own (`lineLatM`) wherever that already clears the hazard: a car stopped off the road needs no move toward it
 * (cars were steered at the gravel to pass "beside" a car stranded there, and ran into it one after another)
 */
export function hazardLine(
  hazLatM: number,
  hazHalfM: number,
  halfRoadM: number,
  carWidM: number,
  lineLatM = 0
): { latM: number; roomM: number } | null {
  const roomRight = halfRoadM - (hazLatM + hazHalfM);
  const roomLeft = hazLatM - hazHalfM + halfRoadM;
  const right = roomRight >= roomLeft;
  const room = Math.min(2 * halfRoadM, right ? roomRight : roomLeft);
  if (room < carWidM + 0.3) return null;
  const clear = 0.5 * carWidM + Math.min(0.8, 0.5 * (room - carWidM));
  const lat = right ? Math.max(lineLatM, hazLatM + hazHalfM + clear) : Math.min(lineLatM, hazLatM - hazHalfM - clear);
  return { latM: Math.max(-halfRoadM, Math.min(halfRoadM, lat)), roomM: room };
}

/** A hazard's stretch of the road's width: its centre's offset and half-width (m, `hazardHalfWidthM`) */
export interface HazardSpan {
  latM: number;
  halfM: number;
}

/**
 * `hazardLine` for hazards abreast of one another (two cars stopped side by side, a spun car beside a stranded one):
 * the widest free stretch of road between them and the edges, the line through it and its width; null when none has
 * room for the car. One hazard is `hazardLine`'s answer exactly. A car that looked at the nearest hazard alone passed it
 * on the side with more room, into the one stopped there
 */
export function hazardGapLine(spans: readonly HazardSpan[], halfRoadM: number, carWidM: number, lineLatM = 0): { latM: number; roomM: number } | null {
  if (spans.length === 0) return null;
  if (spans.length === 1) return hazardLine(spans[0].latM, spans[0].halfM, halfRoadM, carWidM, lineLatM);
  const sorted = [...spans].sort((a, b) => a.latM - a.halfM - (b.latM - b.halfM));
  // The free stretches, left to right: `lo`/`hi` the road's edge or a hazard's side (`loEdge`/`hiEdge`: which)
  let best: { lo: number; hi: number; loEdge: boolean; hiEdge: boolean } | null = null;
  let from = -halfRoadM;
  let fromEdge = true;
  const offer = (lo: number, hi: number, loEdge: boolean, hiEdge: boolean) => {
    if (hi - lo > (best ? best.hi - best.lo : 0)) best = { lo, hi, loEdge, hiEdge };
  };
  for (const s of sorted) {
    const lo = s.latM - s.halfM;
    const hi = s.latM + s.halfM;
    if (lo > from) offer(from, Math.min(lo, halfRoadM), fromEdge, false);
    if (hi > from) {
      from = hi;
      fromEdge = false;
    }
  }
  if (from < halfRoadM) offer(from, halfRoadM, fromEdge, true);
  const gap = best as { lo: number; hi: number; loEdge: boolean; hiEdge: boolean } | null;
  if (!gap) return null;
  const room = gap.hi - gap.lo;
  if (room < carWidM + 0.3) return null;
  const clear = 0.5 * carWidM + Math.min(0.8, 0.5 * (room - carWidM));
  // Clear of a hazard's side by `clear`; at the road's edge as `hazardLine` has it (the car's own line may run there)
  const lo = gap.loEdge ? gap.lo : gap.lo + clear;
  const hi = gap.hiEdge ? gap.hi : gap.hi - clear;
  return { latM: Math.max(lo, Math.min(hi, lineLatM)), roomM: room };
}

/**
 * Distance covered in `tS` from `vMs` at a steady acceleration `aMs2` (m), stopping at rest rather than reversing: the
 * path check's guess of where a car will be, from what it is doing now
 */
export function travelM(vMs: number, aMs2: number, tS: number): number {
  const v = Math.max(0, vMs);
  if (aMs2 < 0 && v + aMs2 * tS < 0) return (v * v) / (2 * -aMs2);
  return v * tS + 0.5 * aMs2 * tS * tS;
}

/** Yellow flag zone around an incident: from this far before it to this far past it (m) */
export const YELLOW_BEFORE_M = 350;
export const YELLOW_AFTER_M = 40;

/** Whether lap distance `s` is inside the yellow zone of an incident at `incidentS` (lap length `L`) */
export function inYellowZone(s: number, incidentS: number, L: number): boolean {
  const d = (((incidentS - s) % L) + L * 1.5) % L - L / 2;
  return d <= YELLOW_BEFORE_M && d >= -YELLOW_AFTER_M;
}

/**
 * Picks which side (+1 right, -1 left) an attacking car should pass on:
 *  - Approaching a corner (`insideSign !== 0` within `brakingZoneM + 240 m`), prefer the INSIDE whenever there is
 *    clean passing room (`passSpacingM + 0.4 m`) so the attacker owns the apex at turn-in.
 *  - When the defender closes the inside door, take the OUTSIDE if it has room (around-the-outside / switchback).
 *  - On a straight with no corner nearby, keep the current side if already offset and clear, else pick the wider side.
 */
export function chooseAttackSide(opts: {
  roomLeftM: number;
  roomRightM: number;
  passSpacingM: number;
  insideSign: number;
  distToCornerM: number;
  brakingZoneM: number;
  myLatM: number;
  aheadLatM: number;
}): 1 | -1 {
  const { roomLeftM, roomRightM, passSpacingM, insideSign, distToCornerM, brakingZoneM, myLatM, aheadLatM } = opts;
  const cornerNear = insideSign !== 0 && Number.isFinite(distToCornerM) && distToCornerM < brakingZoneM + 240;
  if (cornerNear) {
    const inside: 1 | -1 = insideSign > 0 ? 1 : -1;
    const outside: 1 | -1 = inside === 1 ? -1 : 1;
    const insideRoom = inside > 0 ? roomRightM : roomLeftM;
    const outsideRoom = outside > 0 ? roomRightM : roomLeftM;
    if (insideRoom >= passSpacingM + 0.4) return inside;
    if (outsideRoom >= passSpacingM) return outside;
    return insideRoom >= outsideRoom ? inside : outside;
  }
  const dLat = myLatM - aheadLatM;
  if (Math.abs(dLat) > 0.7) {
    const cur: 1 | -1 = dLat > 0 ? 1 : -1;
    const curRoom = cur > 0 ? roomRightM : roomLeftM;
    if (curRoom >= passSpacingM + 1.0) return cur;
  }
  return roomRightM >= roomLeftM ? 1 : -1;
}

/**
 * Computes the target lateral offset (m, + right) for a single FIA-style defensive move on a straight:
 *  - Into a corner (`insideSign !== 0`), decisively covers the INSIDE line (moving across from the outside racing
 *    line toward the inside door, scaled by `defendStrength`, and ignoring outside dummies).
 *  - On a pure straight or off a standing start (`insideSign === 0`), covers toward the side the attacker is stepping to.
 *  - Clamps inside `±(halfRoadM - 0.35)` so the car stays cleanly on the asphalt.
 */
export function chooseDefenseTarget(opts: {
  lineLatM: number;
  myLatM: number;
  attackerLatM: number;
  halfRoadM: number;
  insideSign: number;
  defendReachM: number;
  defendStrength: number;
  onStartLane: boolean;
}): number {
  const { lineLatM, myLatM, attackerLatM, halfRoadM, insideSign, defendReachM, defendStrength, onStartLane } = opts;
  const strength = Math.max(0, Math.min(1, defendStrength));
  const edge = Math.max(0.5, halfRoadM - 0.35);
  if (strength <= 0) return Math.max(-edge, Math.min(edge, onStartLane ? myLatM : lineLatM));

  const dLatAtt = attackerLatM - myLatM;
  const maxReach = defendReachM * strength;
  const from = onStartLane ? myLatM : lineLatM;
  if (insideSign !== 0 && !onStartLane) {
    // Cover the inside of the upcoming corner decisively (don't get baited to the outside by a dummy):
    // aim for the inside door (~1.1 m inboard of the usable edge so < 1 car width remains on the inside)
    const side = Math.sign(insideSign);
    const insideDoor = side * Math.max(0, edge - 1.1);
    const distToInside = Math.max(0, side * (insideDoor - from));
    const coverShare = 0.65 + 0.35 * strength;
    let reach = Math.min(distToInside, Math.max(maxReach, distToInside * coverShare));
    // If attacker is already moving inside, shut the inside door completely
    if (Math.sign(dLatAtt) === side && Math.abs(dLatAtt) > 0.6) {
      reach = Math.min(distToInside, Math.max(reach, Math.abs(dLatAtt) + 0.6));
    }
    return Math.max(-edge, Math.min(edge, from + side * reach));
  }
  const side = Math.abs(dLatAtt) > 0.8 ? Math.sign(dLatAtt) : insideSign || 1;
  const reach = Math.abs(dLatAtt) > 0.8 ? Math.min(Math.abs(dLatAtt), maxReach) : maxReach;
  return Math.max(-edge, Math.min(edge, from + side * reach));
}

/**
 * FIA-style single-move defensive initiation check:
 *  - At most one move per straight (`defendMoves < 1`)
 *  - Never initiated under braking (`brake < 0.05`)
 *  - Never initiated when another car is already alongside (`!anyAlongside`)
 *  - Requires safe longitudinal clearance ahead of the closing attacker (no late chop / brake test)
 */
export function canStartDefenseMove(opts: {
  alreadyDefending: boolean;
  defendMoves: number;
  brake: number;
  anyAlongside: boolean;
  attackerGapM: number;
  attackerClosingMs: number;
  carLenM: number;
  defendRoomS: number;
}): boolean {
  if (opts.alreadyDefending || opts.defendMoves >= 1 || opts.brake >= 0.05 || opts.anyAlongside) return false;
  const minClearM = 0.6 * opts.carLenM + opts.defendRoomS * Math.max(0, opts.attackerClosingMs);
  return opts.attackerGapM > minClearM;
}

/**
 * Effective grip share an AI driver plans on for cold tyres in the dry during a stint's opening laps (Lap 1 and pit
 * out-laps). Bounded by both the car's real tyre grip deficit and a warmup-lap envelope so tyres that naturally run
 * slightly below peak temperature never impose a permanent race-long penalty, while genuinely cold tyres off the grid
 * or out of the pits brake and corner with appropriate margin. Quantised in 0.01 steps so minor temperature ticks do
 * not churn drive plans.
 */
export function coldTyrePlanShare(opts: {
  tyreGrip: number;
  stintLaps: number;
  warmupLaps?: number;
  maxColdCut?: number;
  warmThreshold?: number;
}): number {
  const warmupLaps = opts.warmupLaps ?? 1.8;
  if (!Number.isFinite(opts.stintLaps) || opts.stintLaps >= warmupLaps) return 1;
  const grip = Number.isFinite(opts.tyreGrip) ? opts.tyreGrip : 1;
  const warmThreshold = opts.warmThreshold ?? 0.96;
  if (grip >= warmThreshold) return 1;
  const lapRem = Math.max(0, Math.min(1, 1 - Math.max(0, opts.stintLaps) / Math.max(0.1, warmupLaps)));
  const deficit = Math.max(0, Math.min(0.5, 1 - grip));
  const maxCut = opts.maxColdCut ?? 0.14;
  const cut = Math.min(deficit, maxCut * lapRem);
  return Math.round(Math.max(0.5, 1 - cut) * 100) / 100;
}

/** Visible flavours of human driving error */
export type AiMistakeKind = 'lockup' | 'missed_apex' | 'exit_snap';

export interface AiMistakeEvent {
  kind: AiMistakeKind;
  startedAtS: number;
  durationS: number;
  /** 0..1 amplitude (already scaled for vehicle downforce class) */
  severity: number;
  /** Inside sign (+1 right, -1 left) of the corner where the error occurred */
  cornerSide: number;
}

/**
 * Pressure felt from a chasing rival on the same lap (0..1). Rises smoothly inside 24 m behind and increases slightly
 * when the chaser is closing; returns 0 when clear or the car behind is dropping back rapidly.
 */
export function pressureFactor(rivalGapBehindM: number, closingMs: number): number {
  if (!Number.isFinite(rivalGapBehindM) || rivalGapBehindM <= 0 || rivalGapBehindM >= 24) return 0;
  if (closingMs < -2.5) return 0;
  const prox = Math.max(0, Math.min(1, 1 - rivalGapBehindM / 24));
  const rateBoost = Math.max(0.65, Math.min(1.25, 0.65 + 0.12 * Math.max(0, closingMs)));
  return Math.max(0, Math.min(1, prox * rateBoost));
}

/**
 * Rolls whether a driver commits a visible, recoverable mistake under close racing pressure this step.
 * Scales with pressure × (1 − consistency) × skill headroom (vanishes for Alien-level drivers so high-skill runs stay
 * crisp) and picks a contextually appropriate flavour (braking lockup, mid-corner missed apex, or exit snap-and-lift)
 * with gentler amplitudes on high-downforce open-wheelers.
 */
export function rollPressureMistake(opts: {
  dt: number;
  nowS: number;
  pressure: number;
  consistency: number;
  skill: number;
  inCorner: boolean;
  approachingCorner: boolean;
  braking: boolean;
  acceleratingExit: boolean;
  speedMs: number;
  highDownforce: boolean;
  insideSign: number;
  rng: () => number;
}): AiMistakeEvent | null {
  const { dt, nowS, pressure, consistency, skill, inCorner, approachingCorner, braking, acceleratingExit, speedMs, highDownforce, insideSign, rng } = opts;
  if (dt <= 0 || pressure <= 0.15 || speedMs < 16) return null;
  const skillFactor = Math.max(0, Math.min(1.4, (95 - skill) / 65));
  if (skillFactor <= 0) return null;
  const nerves = Math.max(0.05, 1 - Math.max(0, Math.min(1, consistency)));
  const lambda = 0.045 * pressure * nerves * skillFactor;
  const p = 1 - Math.exp(-lambda * dt);
  if (rng() >= p) return null;

  let kind: AiMistakeKind | null = null;
  if (braking && approachingCorner && speedMs > 28 && insideSign !== 0) {
    kind = 'lockup';
  } else if (inCorner && insideSign !== 0) {
    kind = 'missed_apex';
  } else if (acceleratingExit && speedMs > 18) {
    kind = 'exit_snap';
  }
  if (!kind) return null;

  const classScale = highDownforce ? 0.65 : 1.0;
  const severity = Math.max(0.25, Math.min(1.0, (0.45 + 0.55 * rng()) * classScale * (0.7 + 0.3 * pressure)));
  const durationS =
    kind === 'lockup' ? 1.1 + 0.6 * rng() : kind === 'missed_apex' ? 0.9 + 0.5 * rng() : 0.45 + 0.3 * rng();
  const cornerSide = insideSign !== 0 ? Math.sign(insideSign) : rng() < 0.5 ? 1 : -1;
  return { kind, startedAtS: nowS, durationS, severity, cornerSide };
}

/** Smooth lateral offset (m, + right) and pace multiplier for an active human driving mistake */
export function mistakeModifiersAt(ev: AiMistakeEvent, nowS: number): { paceMult: number; latOffsetM: number; active: boolean } {
  const u = (nowS - ev.startedAtS) / Math.max(0.1, ev.durationS);
  if (u < 0 || u >= 1) return { paceMult: 1, latOffsetM: 0, active: false };
  const env = Math.sin(Math.PI * u);
  if (ev.kind === 'lockup') {
    return {
      paceMult: 1 - (0.03 + 0.04 * ev.severity) * env,
      latOffsetM: -ev.cornerSide * (0.85 + 0.75 * ev.severity) * env,
      active: true,
    };
  }
  if (ev.kind === 'missed_apex') {
    return {
      paceMult: 1 - (0.02 + 0.03 * ev.severity) * env,
      latOffsetM: -ev.cornerSide * (0.65 + 0.65 * ev.severity) * env,
      active: true,
    };
  }
  // exit_snap: brief counter-steer wiggle and throttle lift to gather the rear
  return {
    paceMult: 1 - (0.05 + 0.06 * ev.severity) * env,
    latOffsetM: ev.cornerSide * (0.25 + 0.35 * ev.severity) * Math.sin(Math.PI * 2 * u) * (1 - u),
    active: true,
  };
}

/**
 * Narrow-corridor tightness score (0..1) combining road width with low speed / tight curvature.
 * Wide circuits (>= 13 m wide) return 0 so normal tracks are unaffected; narrow street-circuit bottlenecks
 * (<= 7.2 m wide through slow corners or chicanes) approach 1 so AI widens time-based following gaps and
 * avoids futile off-line lunges or defensive darts where two cars cannot fit cleanly.
 */
export function tightCorridorFactor(opts: {
  halfWidthM: number;
  curvatureAbs: number;
  refSpeedMs: number;
}): number {
  const narrow = Math.max(0, Math.min(1, (6.5 - opts.halfWidthM) / (6.5 - 3.6)));
  if (narrow <= 0) return 0;
  const slow = Math.max(0, Math.min(1, (38 - opts.refSpeedMs) / (38 - 16)));
  const tightTurn = Math.max(0, Math.min(1, (opts.curvatureAbs - 1 / 110) / (1 / 35 - 1 / 110)));
  return narrow * Math.max(slow, tightTurn);
}

/**
 * Session-level decaying incident heat tracker. Temporarily nudges field caution upward after a cluster of
 * spins, contacts, or retirements, then relaxes smoothly back to normal once racing settles. Never persisted
 * across sessions so a single messy race does not permanently slow a track.
 */
export class SessionCalmTracker {
  private heat = 0;

  public reset(): void {
    this.heat = 0;
  }

  public noteIncident(weight = 1): void {
    if (!Number.isFinite(weight) || weight <= 0) return;
    this.heat = Math.min(6, this.heat + weight);
  }

  public update(dt: number): void {
    if (dt <= 0 || this.heat <= 0) return;
    this.heat *= Math.exp(-dt / 90);
    if (this.heat < 1e-4) this.heat = 0;
  }

  /** Normalized calming level 0..1 */
  public level(): number {
    return Math.max(0, Math.min(1, this.heat / 4.5));
  }

  /** Extra overtake caution added while recent incidents are active; reduced for an isolated car */
  public cautionBoost(isolated = false): number {
    return 0.16 * this.level() * (isolated ? 0.35 : 1);
  }
}

/** Class-specific racecraft tendencies (tow patience, braking dive willingness, switchbacks, defense) */
export interface RacecraftClassStyle {
  /** Multiplier on straight-line pull-out distance (< 1 waits deeper in the slipstream) */
  pullOutScale: number;
  /** Additive adjustment to braking-zone pass feasibility share (+ = more assertive on the brakes) */
  brakingShareAdd: number;
  /** Willingness to execute wide-entry / inside-exit switchback moves */
  switchbackBias: number;
  /** Multiplier on defensive inside-cover strength */
  defendScale: number;
}

const PROTOTYPE_IDS = new Set(['lc-lmdh', 'mtr-496r', 'zonda-c12r', 'ligier-jsp4', 'audi-r8-hit', 'oreca-07', 'vanwall-680', 'chaparral-2d', 'chaparral-2d-67']);
const OPEN_WHEEL_IDS = new Set(['lc26', 'lc25', 'f12026-car', 'f1-2007', 'cat04']);
const GT_TOURING_IDS = new Set(['amg-gt3', 'lc-gt3', 'bmw-m6-gt3', 'mx5-gt4', 'aston-vantage-gte', 'porsche-911-rsr', 'ferrari-488-gte', 'nissan-gtr-gt1', 'nissan-r33-jgtc', 'nissan-r32-jtcc', 'bmw-m1-procar', 'porsche-934-rsr', 'copa-montana']);

/** Returns class-appropriate racecraft style for a vehicle/class pair */
export function racecraftStyleFor(classId: string, vehicleId?: string): RacecraftClassStyle {
  if ((vehicleId && OPEN_WHEEL_IDS.has(vehicleId)) || (!vehicleId && classId === 'f1-2026')) {
    return { pullOutScale: 1.0, brakingShareAdd: 0, switchbackBias: 1.15, defendScale: 1.0 };
  }
  if (vehicleId && PROTOTYPE_IDS.has(vehicleId)) {
    return { pullOutScale: 1.0, brakingShareAdd: 0, switchbackBias: 1.1, defendScale: 1.0 };
  }
  if ((vehicleId && GT_TOURING_IDS.has(vehicleId)) || (!vehicleId && classId === 'gt3')) {
    return { pullOutScale: 1.06, brakingShareAdd: 0.06, switchbackBias: 1.0, defendScale: 1.08 };
  }
  return { pullOutScale: 1.02, brakingShareAdd: 0.04, switchbackBias: 0.85, defendScale: 0.92 };
}

export type SwitchbackPhase = 'wide' | 'cutback';

/**
 * Whether an attacker should set up an over-under (switchback) manoeuvre into an upcoming slow/medium corner
 * where the defender has compromised entry by closing the inside door.
 */
export function shouldStartSwitchback(opts: {
  insideSign: number;
  distToCornerM: number;
  brakingZoneM: number;
  cornerSpeedMs: number;
  insideRoomM: number;
  outsideRoomM: number;
  passSpacingM: number;
  aheadGapM: number;
  carLenM: number;
  skill: number;
  switchbackBias: number;
}): boolean {
  if (opts.insideSign === 0 || !Number.isFinite(opts.distToCornerM)) return false;
  if (opts.distToCornerM <= 15 || opts.distToCornerM > opts.brakingZoneM + 140) return false;
  if (opts.cornerSpeedMs >= 44) return false;
  if (opts.insideRoomM >= opts.passSpacingM + 0.4) return false;
  if (opts.outsideRoomM < opts.passSpacingM) return false;
  if (opts.aheadGapM <= opts.carLenM * 1.1 || opts.aheadGapM >= 22) return false;
  return opts.skill >= 55 && opts.switchbackBias > 0.5;
}

/**
 * Computes lateral aim and pace trim for an active over-under (switchback) move:
 *  - 'wide': open up the corner entry on the outside with controlled entry speed
 *  - 'cutback': cross back toward the inside late apex with an exit drive push
 */
export function switchbackTarget(opts: {
  phase: SwitchbackPhase;
  insideSign: number;
  halfRoadM: number;
  aheadLatM: number;
  aheadGapM: number;
  carLenM: number;
  passSpacingM: number;
  inCorner: boolean;
  distToCornerM: number;
}): { targetLatM: number; paceMult: number; phase: SwitchbackPhase } {
  const edge = Math.max(0.5, opts.halfRoadM - 0.5);
  const inside = opts.insideSign >= 0 ? 1 : -1;
  const outside = -inside;
  let phase: SwitchbackPhase = opts.phase;
  if (phase === 'wide' && (opts.inCorner || opts.distToCornerM <= 25)) {
    phase = 'cutback';
  }
  if (phase === 'wide') {
    const wideDoor = outside * Math.max(0, opts.halfRoadM - 1.1);
    const clearOutside = opts.aheadLatM + outside * Math.max(opts.passSpacingM, 2.6);
    const pick = outside > 0 ? Math.max(wideDoor, clearOutside) : Math.min(wideDoor, clearOutside);
    return {
      targetLatM: Math.max(-edge, Math.min(edge, pick)),
      paceMult: 0.985,
      phase,
    };
  }
  // cutback: aim back toward the inside late-apex while respecting clearance if the defender hasn't drifted wide yet
  let target = inside * Math.max(0, opts.halfRoadM - 1.4);
  if (opts.aheadGapM < opts.carLenM * 1.4 && Math.abs(target - opts.aheadLatM) < opts.passSpacingM) {
    const clearInside = opts.aheadLatM + inside * opts.passSpacingM;
    if (Math.abs(clearInside) <= edge) target = clearInside;
  }
  return {
    targetLatM: Math.max(-edge, Math.min(edge, target)),
    paceMult: 1.025,
    phase,
  };
}

/** Tactical battery / ERS deployment intent for an AI hybrid car */
export type AiErsIntent = 'conserve' | 'balanced' | 'attack';

/**
 * Chooses tactical ERS deployment intent with SoC hysteresis and a minimum hold timer so AI hybrids harvest under
 * yellow / low battery / clear air when depleted, and deploy aggressively when attacking or defending in battles.
 */
export function chooseAiErsIntent(opts: {
  soc: number;
  attacking: boolean;
  defending: boolean;
  isolated: boolean;
  yellow: boolean;
  prevIntent: AiErsIntent;
  holdElapsedS: number;
  minHoldS?: number;
  lowSoc?: number;
  recoverSoc?: number;
}): AiErsIntent {
  const soc = Number.isFinite(opts.soc) ? Math.max(0, Math.min(1, opts.soc)) : 1;
  const lowSoc = opts.lowSoc ?? 0.18;
  const recoverSoc = opts.recoverSoc ?? 0.28;
  const minHoldS = opts.minHoldS ?? 2.0;

  if (opts.yellow || soc <= lowSoc) return 'conserve';
  if (opts.prevIntent === 'conserve' && soc < recoverSoc) return 'conserve';

  let desired: AiErsIntent = 'balanced';
  if (opts.attacking || opts.defending) {
    desired = 'attack';
  } else if (opts.isolated && soc < (opts.prevIntent === 'conserve' ? 0.55 : 0.45)) {
    desired = 'conserve';
  }

  if (desired !== opts.prevIntent && opts.holdElapsedS < minHoldS) {
    return opts.prevIntent;
  }
  return desired;
}

/** Per AI car: what it remembers between frames for its racecraft */
export class RacecraftMemory {
  /** Alongside, per other car's id */
  public readonly alongside = new Map<string, boolean>();
  /** Defensive moves made on this straight */
  public defendMoves = 0;
  /**
   * Where the defensive move under way goes, fixed when it starts so it never mirrors the attacker or weaves under
   * braking: an absolute lateral offset from the road centre (`defendTargetLatM`) plus legacy relative fields
   */
  public defendLatM = 0;
  public defendTargetLatM = 0;
  public defendSide = 0;
  public defendOffLine = false;
  /** Committed to a side for a pass into the corner ahead (+1 right, −1 left, 0 none), and until where (lap m) */
  public commitSide = 0;
  public commitUntilS = 0;
  /** In a corner last frame (the straight's defence count starts again after it) */
  public wasInCorner = false;
  /** The car being passed (its id) and on which side (+1 right, −1 left): the move is held until it is done */
  public passTargetId: string | null = null;
  public passSide = 0;
  /** A pass called off with the car still out beside the other's gearbox: that car (its id), and the side we are out on */
  public backOffId: string | null = null;
  public backOffSide = 0;
  /** A pass called off: the car it was on (its id), and the race time a new try on it may start (passCooldownS) */
  public passRetryId: string | null = null;
  public passRetryAtS = 0;
  /** Active over-under (switchback) manoeuvre target, phase, corner side, and end distance */
  public switchbackTargetId: string | null = null;
  public switchbackPhase: SwitchbackPhase | null = null;
  public switchbackInsideSign = 0;
  public switchbackUntilS = 0;
  /** Last tactical ERS deployment intent and the race time it changed (anti-flicker hold) */
  public ersIntent: AiErsIntent = 'balanced';
  public ersChangedAtS = -Infinity;

  public reset(): void {
    this.alongside.clear();
    this.defendMoves = 0;
    this.defendLatM = 0;
    this.defendTargetLatM = 0;
    this.defendSide = 0;
    this.defendOffLine = false;
    this.commitSide = 0;
    this.commitUntilS = 0;
    this.wasInCorner = false;
    this.passTargetId = null;
    this.passSide = 0;
    this.backOffId = null;
    this.backOffSide = 0;
    this.passRetryId = null;
    this.passRetryAtS = 0;
    this.switchbackTargetId = null;
    this.switchbackPhase = null;
    this.switchbackInsideSign = 0;
    this.switchbackUntilS = 0;
    this.ersIntent = 'balanced';
    this.ersChangedAtS = -Infinity;
  }
}
