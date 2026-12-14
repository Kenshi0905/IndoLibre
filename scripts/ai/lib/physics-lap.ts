/**
 * A flying lap of the AI car on the full physics, tracking a supplied line with its speed plan (the D1 tracker),
 * timed on its second lap from a flying start; on a point-to-point course (a hill climb) the run from the grid, timed
 * from the start line to the finish. Reports the lap time, the frames spent off the track, the barrier hits
 * and the worst distance from the line. `line` names the car: the F1 line is driven by the f12026-car, or by the LC26
 * (`lc26`, its own physics and limits on the same line), on the rigid-body engine it ships on; any other car by its
 * vehicle id, on the offsets given (`physicsLapLine` says which line the game gives it).
 *
 * `{ plan: false }` drives the same car on its own driver instead (`autopilotProfile`, F12026CarSim.ts): what the field
 * races with where a car has no checked plan, at the field's pace cap for it (0.999).
 */
import { getActiveTrackMetadata, type BuiltTrackData } from '../../../src/lib/track-data';
import { F12026CarSim } from '../../../src/lib/sim/f12026-car/F12026CarSim';
import { createAmgGt3Sim } from '../../../src/lib/sim/gt3/AmgGt3Sim';
import { createLc26Sim } from '../../../src/lib/sim/f12026-car/Lc26Sim';
import { createLc25Sim } from '../../../src/lib/sim/f12025-car/Lc25Sim';
import { createSuzukiLianaSim } from '../../../src/lib/sim/road/SuzukiLianaSim';
import { createMtr496rSim } from '../../../src/lib/sim/proto/Mtr496rSim';
import { createZondaC12rSim } from '../../../src/lib/sim/proto/ZondaC12rSim';
import { createLigierJsp4Sim } from '../../../src/lib/sim/proto/LigierJsp4Sim';
import { createAudiR8HitSim } from '../../../src/lib/sim/proto/AudiR8HitSim';
import { createOreca07Sim } from '../../../src/lib/sim/proto/Oreca07Sim';
import { createVanwall680Sim } from '../../../src/lib/sim/proto/Vanwall680Sim';
import { createLcLmdhSim } from '../../../src/lib/sim/proto/LcLmdhSim';
import { createNissanR33Sim } from '../../../src/lib/sim/classic/NissanR33Sim';
import { createNissanR32Sim } from '../../../src/lib/sim/classic/NissanR32Sim';
import { createBmwM1ProcarSim } from '../../../src/lib/sim/classic/BmwM1ProcarSim';
import { createChaparral2d67Sim, createChaparral2dSim } from '../../../src/lib/sim/classic/Chaparral2dSim';
import { createPorsche934RsrSim } from '../../../src/lib/sim/classic/Porsche934RsrSim';
import { createCopaMontanaSim } from '../../../src/lib/sim/stock/CopaMontanaSim';
import { createBmwM6Gt3Sim } from '../../../src/lib/sim/gt3/BmwM6Gt3Sim';
import { createMx5Gt4Sim } from '../../../src/lib/sim/gt3/Mx5Gt4Sim';
import { createAstonVantageGteSim } from '../../../src/lib/sim/gt3/AstonVantageGteSim';
import { createPorsche911RsrSim } from '../../../src/lib/sim/gt3/Porsche911RsrSim';
import { createFerrari488GteSim } from '../../../src/lib/sim/gt3/Ferrari488GteSim';
import { createNissanGtrGt1Sim } from '../../../src/lib/sim/gt3/NissanGtrGt1Sim';
import { createF12007Sim } from '../../../src/lib/sim/f1-2007/F12007Sim';
import { createCat04Sim } from '../../../src/lib/sim/fs/Cat04Sim';
import { createVwSciroccoSim } from '../../../src/lib/sim/road/VwSciroccoSim';
import type { RacingLineId, VehicleModelId } from '../../../src/types/f1';
import { VEHICLE_MODELS } from '../../../src/lib/cars/vehicle-models';
import { aiTrackFor } from '../../../src/lib/sim/ai/ai-track';
import { carLimitsFor } from '../../../src/lib/sim/ai/ggv';
import { makeDrivePlan, type AiDrivePlan } from '../../../src/lib/sim/ai/drive-plan';
import { tracksOwnPlanChecks } from '../../../src/lib/sim/ai/plan-tracking';
import type { SimulatorCar } from '../../../src/lib/sim/simulator-car';
import type * as THREE from 'three';

export interface PhysicsLap {
  lapS: number;
  offTrackFrames: number;
  maxErrM: number;
  meanErrM: number;
  /** Barrier impacts over the timed lap (above 2 m/s; on the LC26, decelerations no brake can give) */
  wallHits: number;
  /** The hardest barrier impact over the timed lap: its speed into the wall (m/s; 0 without one, or on a car that reports none) */
  maxWallImpactMs: number;
  /**
   * Barrier contact while moving over the timed lap: the rise of the car's `wallContactS` channel, what race control
   * judges (s; 0 on a car that reports none), and where each touch began (lap distance, m; offset from the centreline,
   * m; speed, m/s), a touch being contact after half a second clear of the wall
   */
  wallContactS: number;
  wallTouches: { s: number; n: number; speedMs: number }[];
  plan: AiDrivePlan;
  /** The lap was cut short (past its wall-clock `deadline`, or a hill climb's car that never left the grid): its time is Infinity */
  timedOut?: boolean;
  /** Driven lateral offset and speed per AI grid point (NaN where not visited) */
  n: Float64Array;
  v: Float64Array;
  /** Time since the timed lap's start at each AI grid point (s; NaN where not visited) */
  t: Float64Array;
  /** Gear at each AI grid point (NaN where not visited) */
  gear: Float64Array;
}

/**
 * Called after every step of a physics lap with the car and the laps it has completed (0 on the run to the line, 1 on
 * the timed lap): a suite following the car frame by frame, as the game's race control does
 */
export type PhysicsLapFrame = (car: SimulatorCar, laps: number, dtS: number) => void;

/** Who drives a physics lap: `f1` is the f12026-car and `gt3` the AMG (the cars each line was made for), or any car by id */
export type PhysicsLapCar = 'f1' | 'gt3' | VehicleModelId;

export const physicsLapVehicle = (car: PhysicsLapCar): VehicleModelId => {
  const vehicle = car === 'f1' ? 'f12026-car' : car === 'gt3' ? 'amg-gt3' : car;
  // An unknown id would be driven as the f12026-car (simFor's default) and its check written under the wrong car
  if (!(vehicle in VEHICLE_MODELS)) throw new Error(`unknown car "${car}" (a vehicle model id, or f1 / gt3)`);
  return vehicle;
};

/** The racing line the game gives this car on the circuit (its profile's `racingLine`, as its sim resolves it) */
export function physicsLapLine(car: PhysicsLapCar, track: BuiltTrackData): RacingLineId {
  return simFor(physicsLapVehicle(car), track, null).racingLineId ?? 'f1';
}

/** The line slot a car's profile names (`road` for the road cars, which drive the GT3's where a circuit has no road line for them) */
export function physicsLapProfileLine(car: PhysicsLapCar, track: BuiltTrackData): RacingLineId {
  const sim = simFor(physicsLapVehicle(car), track, null) as SimulatorCar & { profile?: { racingLine?: RacingLineId } };
  return sim.profile?.racingLine ?? sim.racingLineId ?? 'f1';
}

/** A car of this model on the circuit, as the physics laps drive it (the rigid-body LC26, whatever the game's default) */
export function simFor(vehicle: VehicleModelId, track: BuiltTrackData, root: THREE.Object3D | null): SimulatorCar {
  switch (vehicle) {
    case 'amg-gt3':
      return createAmgGt3Sim(track, root);
    case 'lc26':
      return createLc26Sim(track, root);
    case 'lc25':
      return createLc25Sim(track, root);
    case 'liana':
      return createSuzukiLianaSim(track, root);
    case 'mtr-496r':
      return createMtr496rSim(track, root);
    case 'zonda-c12r':
      return createZondaC12rSim(track, root);
    case 'ligier-jsp4':
      return createLigierJsp4Sim(track, root);
    case 'audi-r8-hit':
      return createAudiR8HitSim(track, root);
    case 'oreca-07':
      return createOreca07Sim(track, root);
    case 'vanwall-680':
      return createVanwall680Sim(track, root);
    case 'lc-lmdh':
      return createLcLmdhSim(track, root);
    case 'nissan-r33-jgtc':
      return createNissanR33Sim(track, root);
    case 'nissan-r32-jtcc':
      return createNissanR32Sim(track, root);
    case 'bmw-m1-procar':
      return createBmwM1ProcarSim(track, root);
    case 'vw-scirocco-gtx':
      return createVwSciroccoSim(track, root);
    case 'chaparral-2d':
      return createChaparral2dSim(track, root);
    case 'chaparral-2d-67':
      return createChaparral2d67Sim(track, root);
    case 'porsche-934-rsr':
      return createPorsche934RsrSim(track, root);
    case 'copa-montana':
      return createCopaMontanaSim(track, root);
    case 'bmw-m6-gt3':
      return createBmwM6Gt3Sim(track, root);
    case 'mx5-gt4':
      return createMx5Gt4Sim(track, root);
    case 'aston-vantage-gte':
      return createAstonVantageGteSim(track, root);
    case 'porsche-911-rsr':
      return createPorsche911RsrSim(track, root);
    case 'ferrari-488-gte':
      return createFerrari488GteSim(track, root);
    case 'nissan-gtr-gt1':
      return createNissanGtrGt1Sim(track, root);
    case 'f1-2007':
      return createF12007Sim(track, root);
    case 'cat04':
      return createCat04Sim(track, root);
    default:
      return new F12026CarSim(track, root);
  }
}

export function physicsLap(
  track: BuiltTrackData,
  root: THREE.Object3D | null,
  line: PhysicsLapCar,
  offsets: ArrayLike<number>,
  gripScale = 0.95,
  maxS?: number,
  opts: { plan?: boolean; line?: RacingLineId; progress?: (done: number) => void; deadline?: number; onFrame?: PhysicsLapFrame } = {}
): PhysicsLap {
  if (!opts.line) return driveLap(track, root, line, offsets, gripScale, maxS, opts.plan !== false, opts.progress, opts.deadline, opts.onFrame);
  // The car on the line its offsets are, in everything it reads off its line (its own driver, its flying start, its
  // recovery): a road car takes the road line from the circuit's checks (`racingLineFor`), so for this lap its check
  // there reads as passed for the road line and failed for any other, then goes back to what it was
  const vehicle = physicsLapVehicle(line);
  const meta = getActiveTrackMetadata();
  const hadByLine = meta.aiPlansByLine !== undefined;
  const road = ((meta.aiPlansByLine ??= {}).road ??= {});
  const had = Object.prototype.hasOwnProperty.call(road, vehicle);
  const was = road[vehicle];
  road[vehicle] = { ok: opts.line === 'road', physicsLapS: 0, planLapS: 0, wallHits: 0, offTrackFrames: 0, maxErrM: 0, checked: '' };
  try {
    return driveLap(track, root, line, offsets, gripScale, maxS, opts.plan !== false, opts.progress, opts.deadline, opts.onFrame);
  } finally {
    if (had) road[vehicle] = was;
    else delete road[vehicle];
    if (!hadByLine) delete meta.aiPlansByLine;
    else if (!Object.keys(road).length) delete meta.aiPlansByLine?.road;
  }
}

function driveLap(
  track: BuiltTrackData,
  root: THREE.Object3D | null,
  line: PhysicsLapCar,
  offsets: ArrayLike<number>,
  gripScale: number,
  maxS: number | undefined,
  onPlan: boolean,
  progress?: (done: number) => void,
  /** Wall-clock time (Date.now()) the lap must end by, else it is cut short (the optimiser's `--time-limit`) */
  deadline?: number,
  onFrame?: PhysicsLapFrame
): PhysicsLap {
  const t = aiTrackFor(track);
  const vehicle = physicsLapVehicle(line);
  const plan = makeDrivePlan(t, offsets, carLimitsFor(vehicle, gripScale));
  // Room for the flying start and the timed lap, on its own driver too: a road car's two laps of Le Mans or RISE's
  // Grand Prix layout run past a fixed 400 s
  const limitS = maxS ?? Math.max(400, 2.6 * plan.lapS + 60);
  const car = simFor(vehicle, track, root);
  car.assistPreset = 'pro';
  car.aiAutopilot = true;
  // Its own driver: the field's cap for a car without a plan (ai-opponents.ts), on the line its profile names
  car.aiPaceScale = onPlan ? 1 : 0.999;
  // Shifting as the field's cars do: the road, classic and prototype cars kick down out of slow corners
  car.aiKickdown = tracksOwnPlanChecks(vehicle);
  car.aiPlan = onPlan ? plan : null;
  // A hill climb's run starts from rest on the grid, short of the start line
  const p2p = track.pointToPoint;
  if (p2p) car.resetToStartGrid(false, 0);
  else {
    car.resetToStartGrid(true, 0);
    // From the slowest corner of the lap's last 40 %, on the line being judged, at the speed the plan expects there:
    // the car reaches the line at its own pace. The game's flying start is the circuit's car's speed on the last
    // straight: a Liana handed RISE's at 188 km/h, where it does 90, spun and began its timed lap from a crawl, and
    // held to its plan's speed there it still crossed the line 40 km/h slow
    let i0 = Math.floor(0.6 * t.n);
    for (let i = i0; i < Math.floor(0.97 * t.n); i++) if (plan.vExpected[i] < plan.vExpected[i0]) i0 = i;
    car.teleportToDistance(i0 * t.ds, plan.vExpected[i0], plan.n[i0]);
  }
  const L = track.totalLengthM;
  const n = new Float64Array(t.n).fill(NaN), v = new Float64Array(t.n).fill(NaN), tAt = new Float64Array(t.n).fill(NaN);
  const gear = new Float64Array(t.n).fill(NaN);
  let laps = 0, prev = car.sMeters, lapStart = 0, time = 0, off = 0, maxErr = 0, sumErr = 0, cnt = 0;
  let walls = 0, lastWallMs = 0, prevVx = car.vxMs, inHit = false, maxImpact = 0;
  let contactS = 0, prevContactS = car.telemetry.f12026?.wallContactS, lastTouchT = -Infinity;
  const touches: PhysicsLap['wallTouches'] = [];
  let runS = Infinity;
  const dt = 1 / 120;
  // Progress for a caller reporting it (a long circuit's lap takes a while): the distance driven of the run in and
  // the timed lap, checked every simulated second
  const s0 = prev;
  const runIn = p2p ? 0 : (L - s0 + L) % L;
  let frame = 0;
  // Cut short, the lap's time is Infinity (a lap that never finished): past the wall-clock `deadline`, or, on a hill
  // climb, a car that has not moved 10 m in 60 s (one that never left the grid, put where the road is not, would
  // otherwise run its `limitS` of simulated time out: hours of real time on a long run). Checked every simulated second
  let timedOut = false, checks = 0, stallS = car.sMeters;
  while (laps < 2 && time < limitS) {
    car.step(dt, {});
    time += dt;
    const s = car.sMeters;
    if ((deadline !== undefined || p2p) && ++checks % 120 === 0) {
      if (deadline !== undefined && Date.now() > deadline) {
        timedOut = true;
        break;
      }
      if (p2p && checks % 7200 === 0) {
        if (Math.abs((((s - stallS + L / 2) % L) + L) % L - L / 2) < 10) {
          timedOut = true;
          break;
        }
        stallS = s;
      }
    }
    if (progress && ++frame % 120 === 0) {
      const driven = p2p ? (laps === 1 ? s : 0) : laps === 0 ? Math.max(0, Math.min(runIn, (s - s0 + L) % L)) : runIn + s;
      progress(Math.min(1, driven / ((p2p ? p2p.finishS : L) + runIn)));
    }
    if (s < prev - L / 2) {
      laps++;
      if (laps === 1) lapStart = time;
    }
    prev = s;
    onFrame?.(car, laps, dt);
    if (p2p && laps === 1 && s >= p2p.finishS) {
      runS = time - lapStart;
      break;
    }
    // Impacts: the rigid-body cars report theirs; on the LC26 one is a deceleration no brake can give, counted once
    const wall = car.telemetry.f12026?.wallImpact;
    const rigidHit = !!wall && wall.atMs !== lastWallMs && wall.speedMs > 2;
    const lastSeenWallMs = lastWallMs;
    lastWallMs = wall?.atMs ?? lastWallMs;
    const decelHit = !car.telemetry.f12026 && (car.vxMs - prevVx) / dt < -75;
    prevVx = car.vxMs;
    // Contact while moving, as race control reads it: the channel's rise (a drop is the car placed again)
    const cs = car.telemetry.f12026?.wallContactS;
    const touched = cs !== undefined && prevContactS !== undefined && cs > prevContactS;
    if (laps === 1 && touched) {
      contactS += cs - (prevContactS as number);
      if (time - lastTouchT > 0.5) touches.push({ s, n: car.lateralOffsetM, speedMs: car.vxMs });
    }
    if (touched) lastTouchT = time;
    prevContactS = cs;
    if (laps === 1) {
      if (wall && wall.atMs !== lastSeenWallMs) maxImpact = Math.max(maxImpact, wall.speedMs);
      const i = ((Math.round(s / t.ds) % t.n) + t.n) % t.n;
      n[i] = car.lateralOffsetM;
      v[i] = car.vxMs;
      if (!Number.isFinite(tAt[i])) tAt[i] = time - lapStart;
      gear[i] = car.telemetry.gear;
      if (car.telemetry.offTrack) off++;
      if (rigidHit || (decelHit && !inHit)) walls++;
      const e = Math.abs(car.lateralOffsetM - plan.n[i]);
      maxErr = Math.max(maxErr, e);
      sumErr += e;
      cnt++;
    }
    inHit = decelHit;
  }
  const lap: PhysicsLap = { lapS: p2p ? runS : laps >= 2 ? time - lapStart : Infinity, offTrackFrames: off, maxErrM: maxErr, meanErrM: cnt ? sumErr / cnt : NaN, wallHits: walls, maxWallImpactMs: maxImpact, wallContactS: contactS, wallTouches: touches, plan, n, v, t: tAt, gear };
  if (timedOut) {
    lap.lapS = Infinity;
    lap.timedOut = true;
  }
  return lap;
}
