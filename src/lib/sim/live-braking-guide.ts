/**
 * The braking guide shown to the player, following the grip and the mass the car has now.
 *
 * A car's braking guide (`brakingGuideFor`) is solved once for its planning model: new tyres in their window, the
 * model's fuel, and (from the car itself, in 5 % steps) the water on the racing line. What the player is shown (the
 * line's colours, the braking urgency, the HUD's target speed and its braking cue) follows the car as it is now: its
 * tyres' own grip (temperature, pressure, wear, graining, dirt), the rubber and marbles under them, and the fuel it
 * carries, read from the physics each frame (`CarTelemetry.guideGrip` / `guideMassKg`).
 *
 * It is advisory only. Nothing that drives a car reads it: the AI plans on its own profiles, race control measures
 * course cuts on the car's own guide (`SimulatorCar.brakingGuide`), and the physics never sees it.
 *
 * Cheap by design: the reading is smoothed (`GUIDE_GRIP_TAU_S`), and the guide is solved again only when the smoothed
 * grip or mass has moved by `GUIDE_RESOLVE_STEP`, at most every `GUIDE_RESOLVE_MIN_S`, into arrays it keeps. A solve
 * is one backward and one forward pass over the guide's samples (no profile): the cached guide's own braking envelope
 * gives the deceleration it was solved with on each step, split into the tyres' share (scaled by the grip, the
 * downforce at the new speed and the mass), the drag's (scaled by the mass) and the grade's (as it is), and the corner
 * speeds scale by the lateral grip the same way.
 */
import { type BrakingGuide, gradeBrakingZones, plannedDownforceCoef, plannedMu, type SpeedProfileCarModel } from './speed-profile';

const G = 9.81;

/** Time constant the grip and mass readings are smoothed over (s): a corner's heat spike or a kerb never moves the line */
export const GUIDE_GRIP_TAU_S = 3;
/** The guide is solved again once the smoothed grip or mass ratio has moved this much since its last solve */
export const GUIDE_RESOLVE_STEP = 0.004;
/** ... and at most this often (s) */
export const GUIDE_RESOLVE_MIN_S = 0.25;
/** The grip and the mass ratio the guide follows: readings outside are clamped, non-finite ones ignored */
const GRIP_MIN = 0.4;
const GRIP_MAX = 1.2;
const MASS_RATIO_MIN = 0.6;
const MASS_RATIO_MAX = 1.6;

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

/** The grip and mass ratio the guide follows, smoothed */
export class GuideConditionFilter {
  grip = 1;
  massRatio = 1;
  private primed = false;

  constructor(private readonly tauS = GUIDE_GRIP_TAU_S) {}

  /** Forgets the readings: the next one is taken as it is (a new car, a restart) */
  reset(): void {
    this.primed = false;
    this.grip = 1;
    this.massRatio = 1;
  }

  /** A frame's reading (`undefined` or non-finite: none this frame) over `dtS` seconds */
  update(grip: number | undefined, massRatio: number | undefined, dtS: number): void {
    const g = grip !== undefined && Number.isFinite(grip) ? clamp(grip, GRIP_MIN, GRIP_MAX) : null;
    const r = massRatio !== undefined && Number.isFinite(massRatio) ? clamp(massRatio, MASS_RATIO_MIN, MASS_RATIO_MAX) : null;
    if (!this.primed) {
      if (g === null && r === null) return;
      this.primed = true;
      if (g !== null) this.grip = g;
      if (r !== null) this.massRatio = r;
      return;
    }
    const a = 1 - Math.exp(-Math.max(0, dtS) / this.tauS);
    if (g !== null) this.grip += (g - this.grip) * a;
    if (r !== null) this.massRatio += (r - this.massRatio) * a;
  }
}

/** The tyres' braking deceleration a car can make at speed v (m/s²), before the cornering's share: grip × load, or the brakes' limit */
function tyreDecel(car: SpeedProfileCarModel, v: number, grip: number, massRatio: number): number {
  const m = car.massKg * massRatio;
  return Math.min(grip * plannedMu(car, car.muLong, v) * (G + (plannedDownforceCoef(car, v) * v * v) / m), car.maxBrakeForceN / m);
}

/** The lateral grip a car has at speed v (m/s², flat road), as a ratio of the planned car's at speed `vBase` */
function lateralRatio(car: SpeedProfileCarModel, vBase: number, v: number, grip: number, massRatio: number): number {
  const base = plannedMu(car, car.muLat, vBase) * (G + (plannedDownforceCoef(car, vBase) * vBase * vBase) / car.massKg);
  const now = grip * plannedMu(car, car.muLat, v) * (G + (plannedDownforceCoef(car, v) * v * v) / (car.massKg * massRatio));
  return base > 1e-9 ? now / base : 1;
}

/** Where the live guide writes: arrays of the base guide's length */
export interface LiveGuideArrays {
  speedMs: Float64Array;
  brakeEnvelopeMs: Float64Array;
  brakingZone: Float32Array;
}

/**
 * The guide of a car on `grip` × its planned grip and `massRatio` × its planned mass, from its cached guide, into `out`.
 * Grip 1 and mass 1 give the cached guide back exactly. A guide solved without its planning data (`car`, `segLenM`)
 * is copied as it is
 */
export function rescaleBrakingGuide(base: BrakingGuide, grip: number, massRatio: number, out: LiveGuideArrays): void {
  const n = base.speedMs.length;
  const car = base.car;
  const seg = base.segLenM;
  if (!car || !seg || (grip === 1 && massRatio === 1)) {
    out.speedMs.set(base.speedMs);
    out.brakeEnvelopeMs.set(base.brakeEnvelopeMs);
    out.brakingZone.set(base.brakingZone);
    return;
  }
  const env = base.brakeEnvelopeMs;
  const slope = base.slopeSin;
  const vMax = car.vMaxMs;
  const live = out.brakeEnvelopeMs;
  const m = car.massKg;
  const mLive = m * massRatio;

  // 1. Corner speeds: where the envelope is not braking for what comes next it is the lateral limit (or the top
  // speed); it scales with the lateral grip at the new speed (fixed point: downforce grows with it)
  for (let i = 0; i < n; i++) {
    const e = env[i];
    const next = env[(i + 1) % n];
    if (e > next + 1e-9) {
      live[i] = vMax;
      continue;
    }
    if (e >= vMax - 1e-6) {
      live[i] = vMax;
      continue;
    }
    let v = e;
    for (let it = 0; it < 4; it++) v = e * Math.sqrt(Math.max(0, lateralRatio(car, e, v, grip, massRatio)));
    live[i] = Math.min(vMax, v);
  }

  // 2. Braking: backward from each corner, the deceleration of each step split into its parts. The tyres' share is the
  // cached guide's own (the cornering it brakes through, the crest it brakes over), scaled by the tyres' grip at the new
  // speed and mass; the drag's falls with the mass; the grade's is the grade's
  for (let pass = 0; pass < 2; pass++) {
    for (let step = 0; step < n; step++) {
      const i = n - 1 - step;
      const j = (i + 1) % n;
      const ds = seg[i];
      const vn = live[j];
      const e0 = env[i];
      const e1 = env[j];
      const gradeA = G * (slope ? slope[i] : 0);
      let share = 1;
      let vb = vn;
      if (e0 > e1 + 1e-9) {
        // The cached guide braked over this step at about vb: what it took, less the drag and the grade, is the tyres'
        vb = 0.5 * (e0 + e1);
        const taken = (e0 * e0 - e1 * e1) / (2 * Math.max(0.1, ds));
        const tyre = taken - (car.dragCoef * vb * vb) / m - gradeA;
        const full = tyreDecel(car, vb, 1, 1);
        share = full > 1e-6 ? clamp(tyre / full, 0, 1) : 1;
      }
      // The live speed over the step: from the next sample's, then once more from the estimate
      let vEst = vn;
      let vi = vn;
      for (let it = 0; it < 2; it++) {
        const u = 0.5 * (vn + vEst);
        const a = Math.max(0.5, share * tyreDecel(car, u, grip, massRatio) + (car.dragCoef * u * u) / mLive + gradeA);
        vi = Math.sqrt(vn * vn + 2 * a * ds);
        vEst = vi;
      }
      if (vi < live[i]) live[i] = vi;
    }
  }

  // 3. Target speed: forward from the slowest corner, the cached guide's own acceleration on each step (the mass's
  // share of the power), never over the live envelope
  const sp = base.speedMs;
  const outSpeed = out.speedMs;
  let start = 0;
  for (let i = 1; i < n; i++) if (live[i] < live[start]) start = i;
  outSpeed[start] = Math.min(live[start], sp[start] * Math.sqrt(Math.max(0, lateralRatio(car, sp[start], sp[start], grip, massRatio))));
  let lastAcc = 0;
  for (let step = 0; step < n; step++) {
    const i = (start + step) % n;
    const j = (i + 1) % n;
    const ds = seg[i];
    if (sp[j] > sp[i] + 1e-9) lastAcc = (sp[j] * sp[j] - sp[i] * sp[i]) / (2 * Math.max(0.1, ds));
    const acc = lastAcc / massRatio;
    const v = outSpeed[i];
    const reach = Math.sqrt(v * v + 2 * acc * ds);
    if (j === start) break;
    outSpeed[j] = Math.min(live[j], vMax, reach);
  }

  // 4. The braking zones of the live target speed, graded against what the car can brake with now
  gradeBrakingZones(outSpeed, seg, slope ?? new Float64Array(n), car, out.brakingZone, grip, massRatio);
}

/**
 * The live guide of the player's car: give it the car's own guide and the frame's reading, and it hands back the guide
 * to show. Following off (or a guide it cannot follow), it hands back the car's own guide itself: the line and the HUD
 * are then exactly as they were without it. The guide it hands back keeps its identity and arrays; `revision` goes up
 * each time their contents change
 */
export class LiveBrakingGuide {
  readonly filter = new GuideConditionFilter();
  /** Solves since it was made (the verify script checks they stay rare) */
  solves = 0;
  private base: BrakingGuide | null = null;
  private live: BrakingGuide | null = null;
  private solvedGrip = 1;
  private solvedMass = 1;
  private sinceSolveS = Infinity;

  /** The grip and mass ratio the shown guide was solved for */
  get grip(): number {
    return this.solvedGrip;
  }
  get massRatio(): number {
    return this.solvedMass;
  }

  /** A new car or a restart: the next reading is taken as it is */
  reset(): void {
    this.filter.reset();
    this.sinceSolveS = Infinity;
    this.base = null;
  }

  update(
    base: BrakingGuide | null | undefined,
    reading: { grip?: number; massKg?: number },
    dtS: number,
    follow: boolean
  ): BrakingGuide | null {
    if (!base) return null;
    const car = base.car;
    if (!follow || !car || !base.segLenM) {
      this.base = null;
      return base;
    }
    const massRatio = reading.massKg !== undefined && reading.massKg > 0 ? reading.massKg / car.massKg : undefined;
    this.filter.update(reading.grip, massRatio, dtS);
    this.sinceSolveS += Math.max(0, dtS);
    const n = base.speedMs.length;
    let live = this.live;
    const fresh = base !== this.base;
    if (!live || live.speedMs.length !== n) {
      live = this.live = {
        line: base.line,
        speedMs: new Float64Array(n),
        brakeEnvelopeMs: new Float64Array(n),
        brakingZone: new Float32Array(n),
        car,
        segLenM: base.segLenM,
        slopeSin: base.slopeSin,
        revision: 0,
      };
    }
    const g = this.filter.grip;
    const r = this.filter.massRatio;
    const moved = Math.abs(g - this.solvedGrip) >= GUIDE_RESOLVE_STEP || Math.abs(r - this.solvedMass) >= GUIDE_RESOLVE_STEP;
    if (fresh || (moved && this.sinceSolveS >= GUIDE_RESOLVE_MIN_S)) {
      this.base = base;
      live.line = base.line;
      live.car = car;
      live.segLenM = base.segLenM;
      live.slopeSin = base.slopeSin;
      // Within a step of the planned car it is the planned car: the line looks as it always did there
      const gs = Math.abs(g - 1) < GUIDE_RESOLVE_STEP ? 1 : g;
      const rs = Math.abs(r - 1) < GUIDE_RESOLVE_STEP ? 1 : r;
      rescaleBrakingGuide(base, gs, rs, live);
      this.solvedGrip = gs;
      this.solvedMass = rs;
      this.sinceSolveS = 0;
      live.revision = (live.revision ?? 0) + 1;
      this.solves++;
    }
    return live;
  }
}
