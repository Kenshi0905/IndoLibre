/**
 * The LC26 as the rigid-body engine runs it: the car of `lc26-data.ts` with the values below in place of the data's.
 * `Lc26Config.ts` builds the data's car (the one `F1Physics2026` drives, kept for the side-by-side of the two
 * engines); this is the car a driver gets with the rigid-body engine.
 *
 * Why these: the data's chassis is sprung at the corners (200 / 185 kN/m) with light third springs, wheels of 13 and
 * 15 kg and dampers a tenth of critical in bump. A 2026 car carries its downforce on the third springs and their
 * packers and rolls on soft corner springs and the bars, on wheels of some 30 kg. What that changes on the road:
 *
 *  - the floor holds the car's CL·A at 5.0 to 5.5 from 150 to 300 km/h (was 5.2 at 250 and 4.7 at 300, the data's
 *    floor stalling under 33 mm) and runs its plank within a few mm of the road at speed (`FLOOR_HEIGHT_CL`,
 *    `RIDE_HEIGHT`)
 *  - the body rolls 0.28°/g (was 0.18) and a single wheel meets a kerb on half the spring
 *  - the wheels hop at 20 Hz (was 33), where the dampers can hold them
 *  - grip falls away with load above 4 kN, so the bars, the springs and the wing level move the balance
 *
 * The combustion engine is cut to the 2026 fuel-energy limit (400 kW at the wheels; the data's makes 500), the MGU-K,
 * the drag and the gears stay the data's: flat out with full deployment the car pulls 1.42 / 1.14 / 0.84 / 0.55 g at
 * 160 / 200 / 240 / 280 km/h against 1.50 / 1.25 / 0.86 / 0.53 g of 2026 qualifying laps, and its gears turn 34.3 rpm
 * per km/h in eighth against the 34.4 of those laps. An up-shift is managed (no kick to the rear wheels) and the
 * engine's torque follows the pedal over 80 ms.
 *
 *  - [rules]   the 2026 technical regulations
 *  - [ref]     in the range of reference data for 2026 cars
 *  - [tuned]   set here, by the measurement named
 */
import type { LutPoints } from '../lut';
import { Lut } from '../lut';
import { LC26_CHASSIS, LC26_ERS, type Lc26AxleSuspension, type Lc26TyreSpec } from '../lc26-data';
import { buildLc26Config, type Lc26Overrides } from './Lc26Config';

// ---------------------------------------------------------------------------
// Springs, third elements, bars
// ---------------------------------------------------------------------------

/** Wheel and upright, brake, half the links (kg) [ref: an 18 in wheel with its tyre is 17 to 20 kg of it] */
const UNSPRUNG_KG = { front: 30, rear: 34 };

/** Corner springs at the wheel (N/m): soft, for roll and the single wheel [ref] */
const WHEEL_RATE = { front: 110_000, rear: 75_000 };
/**
 * Third springs (N/m): with the corners they hold each axle at 420 / 380 kN/m, near the data's 460 / 420, so the car
 * sits where it did at rest and at 200 km/h [tuned: ride heights against speed]
 */
const HEAVE_RATE = { front: 200_000, rear: 230_000 };
/**
 * The third springs' packers: 3 and 4 mm away at rest, so from about 150 km/h the axles ride on them and only the
 * tyres give, two thirds of the floor's sink from 150 to 300 km/h. Their gaps and rates set the platform, the springs
 * under them barely: third springs at a 2026 reference's 293 / 360 kN/m, or soft enough for the axles to total it,
 * move the floor at 250 and 300 km/h by 1 mm or less [tuned: ride heights against speed, on flat ground]
 */
const PACKER = { gap: { front: 0.003, rear: 0.004 }, rate: 800_000 };
/**
 * Bars (N/m between the wheels): the front axle carries 59 % of the load transfer (the data's car: 55 %). More at the front costs grip
 * in slow corners; more at the rear lifts the inside rear on the throttle, and the car turns round on less pedal
 * [tuned: lateral g at 86 and 144 km/h against the slide on 40 % throttle in a 1.6 g corner at 100 km/h, held to
 * the data's car's 8.5°]
 */
const BAR = { front: 58_000, rear: 25_000 };
/**
 * Static heights at the axles, on the floor's plane: low at the front and raked, as 2026 cars run (a reference's:
 * about 30 and 80 mm). At 300 km/h on flat ground the plank's leading edge runs within 1 mm of the road, its tail 34 mm
 * off it; on a lap it touches at speed, over bumps and dips and into the stops from top speed, a strike at a time, and
 * the car runs on its tyres. The garage's ride heights trade the floor's last few per cent of lift against the plank on
 * the road: over a lap of the Red Bull Ring after the first, 0.05 s on it at these heights, 2.5 s 5 mm lower and 43 s
 * at the lowest, where it costs 0.8 s. With the battery held level the lap is quickest at these heights there and at
 * Sebring (5 mm lower: 0.04 and 0.13 s slower); with it as run, 5 mm lower is 0.08 to 0.28 s quicker at all five
 * circuits measured. A hot lap's first, on a full store and some 35 km/h faster at the end of the straights, has more
 * of it on the road at these heights: 1.2 s at the Red Bull Ring, 0.8 s at Sebring, 2.9 s at Rwanda (0.05, 0.2 and
 * 1.4 s on the laps after); the lower heights were measured on the laps after the first only [ref; tuned: the plank's
 * contact over laps of the Red Bull Ring, Sebring and Rwanda, and the lap time against the garage's heights there;
 * measured again with the 2026 drag at the Red Bull Ring, Sebring, Las Vegas, Monaco and Rwanda]
 */
const RIDE_HEIGHT = { front: 0.024, rear: 0.073 };

/**
 * Corner dampers from damping ratios: against a wheel's rate in roll (its spring and the bar), `zeta` of critical in
 * slow bump, 1.45 times that in slow rebound, and 55 % of each past the knee, where a kerb's speed would otherwise
 * lift the car [tuned: 0.4 in bump, 0.58 in rebound; wheel hop at a third of critical with the tyre's own damping]
 */
function cornerDamper(axle: 'front' | 'rear', zeta: number): Lc26AxleSuspension['damper'] {
  const sprungKg = LC26_CHASSIS.totalMassKg - 2 * (UNSPRUNG_KG.front + UNSPRUNG_KG.rear);
  const cornerKg = (sprungKg * (axle === 'front' ? LC26_CHASSIS.frontWeightFraction : 1 - LC26_CHASSIS.frontWeightFraction)) / 2;
  const critical = 2 * Math.sqrt((WHEEL_RATE[axle] + 2 * BAR[axle]) * cornerKg);
  const round = (c: number) => Math.round(c / 100) * 100;
  const bump = round(zeta * critical);
  const rebound = round(1.45 * zeta * critical);
  return { bumpSlow: bump, bumpFast: round(0.55 * bump), reboundSlow: rebound, reboundFast: round(0.55 * rebound), bumpThreshold: 0.05, reboundThreshold: 0.05 };
}

const axle = (a: 'front' | 'rear'): Partial<Lc26AxleSuspension> => ({
  springRate: WHEEL_RATE[a],
  heaveRate: HEAVE_RATE[a],
  heavePackerTravel: PACKER.gap[a],
  heavePackerRate: PACKER.rate,
  arbRate: BAR[a],
  unsprungMassKg: UNSPRUNG_KG[a],
  damper: cornerDamper(a, 0.4),
  staticRideHeight: RIDE_HEIGHT[a],
});

// ---------------------------------------------------------------------------
// Floor
// ---------------------------------------------------------------------------

/**
 * The floor's lift against the mean of the axles' heights (m), in place of the data's, which peaks at 33 mm and stalls
 * under it: half its lift gone at 20 mm, all of it at the road. A 2026 floor keeps its lift down to the plank. With the
 * front wing and the diffuser as the data has them, the car's CL·A against its front and rear heights follows a 2026
 * car's ride-height map, re-derived here: within 1.3 % rms and 3.1 % at worst over 0 to 32 mm at the front and 9 to
 * 90 mm at the rear, highest with the front 4 to 8 mm off the road, 94 % of that with both axles on it [ref; tuned:
 * the map's shape at 1.02 times its level, for CL·A 5.0 or more from 150 to 250 km/h]
 */
const FLOOR_HEIGHT_CL: LutPoints = [
  [0, 0.901],
  [0.005, 0.875],
  [0.01, 0.87],
  [0.015, 0.845],
  [0.02, 0.826],
  [0.025, 0.799],
  [0.03, 0.77],
  [0.035, 0.747],
  [0.04, 0.722],
  [0.045, 0.693],
  [0.05, 0.655],
  [0.055, 0.601],
  [0.06, 0.526],
  [0.07, 0.336],
  [0.1, 0.3],
];
/**
 * ... and against the rake (degrees, the rear up), 1 at 0.5°: a nose-up car loses its floor, a raked one gains [ref, as
 * above]
 */
const FLOOR_RAKE_CL: LutPoints = [
  [-0.7, 0.212],
  [-0.5, 0.476],
  [-0.3, 0.678],
  [-0.1, 0.807],
  [0.1, 0.892],
  [0.3, 0.949],
  [0.5, 1],
  [0.7, 1.044],
  [0.9, 1.089],
  [1.1, 1.129],
  [1.3, 1.157],
  [1.5, 1.176],
  [1.7, 1.211],
];

// ---------------------------------------------------------------------------
// Tyres
// ---------------------------------------------------------------------------

/**
 * Grip against load, on the data's curve: as it is up to 4 kN (a corner's load at rest is 1.8 to 2.2 kN), then
 * falling away faster, to 94 % at 8 kN and 83 % at 12 kN. The data's curve keeps 89 % of its 4 kN grip at 12 kN, so
 * downforce was grip at no cost and load moved across an axle changed nothing [ref, tuned: 4.18 g at 248 km/h, was
 * 4.41 on less downforce]
 */
const LOAD_SHAPE: LutPoints = [
  [0, 1],
  [4000, 1],
  [6000, 0.975],
  [8000, 0.94],
  [10_000, 0.89],
  [12_000, 0.83],
  [16_000, 0.72],
];
/** Drive and brake grip over the data's: it stood 6 % over the cornering grip, a slick's is about level [ref] */
const LONGITUDINAL_SCALE = 0.95;

const loadShape = new Lut(LOAD_SHAPE);
function gripCurve(curve: LutPoints | undefined, ref: number, exponent: number, fz0: number, scale: number): LutPoints {
  const data = curve ? new Lut(curve) : null;
  const loads = [...new Set([...(curve ?? []).map(([fz]) => fz), 1000, 2000, 3000, 4000, 6000, 8000, 10_000, 12_000, 16_000])].sort((a, b) => a - b);
  return loads.map((fz) => {
    const mu = data ? data.evaluate(fz) : ref * Math.pow(fz / fz0, exponent - 1);
    return [fz, Number((mu * loadShape.evaluate(fz) * scale).toFixed(4))];
  });
}

/** The data's grip against temperature from 95 °C up; below, a slick off its blankets keeps more than the data's 90 % at 60 °C [ref] */
const COLD_SIDE: LutPoints = [
  [0, 0.85],
  [20, 0.885],
  [40, 0.915],
  [60, 0.948],
  [80, 0.985],
];

function tyre(spec: Lc26TyreSpec, a: 'front' | 'rear'): Lc26TyreSpec {
  const front = a === 'front';
  return {
    ...spec,
    // 2026 tyres: 25 mm narrower at the front and 30 mm at the rear, on 705 and 710 mm [rules]
    width: front ? 0.28 : 0.375,
    radius: front ? 0.3525 : 0.355,
    // The carcass at running pressure, 290 and 315 kN/m, and its own damping [ref]
    rate: Math.round(spec.rate * 0.87),
    damp: front ? 600 : 650,
    angularInertia: front ? 1.35 : 1.55,
    dyCurve: gripCurve(spec.dyCurve, spec.dyRef, spec.lsExpY, spec.fz0, 1),
    dxCurve: gripCurve(spec.dxCurve, spec.dxRef, spec.lsExpX, spec.fz0, LONGITUDINAL_SCALE),
    // No extra grip on the brakes: the pedal locks the wheel the load and the balance say it does [ref]
    brakeDxMod: 0,
    // The wide rear builds its force at a smaller angle than the front, which keeps the tail behind the nose [ref]
    frictionLimitAngleDeg: front ? spec.frictionLimitAngleDeg : 5.9,
    relaxationLength: front ? 0.1 : 0.12,
    // Past the peak the tyre keeps 86 % and gets there within twice the peak slip [ref]
    falloffLevel: 0.86,
    falloffSpeed: 4,
    thermalCurve: [...COLD_SIDE, ...spec.thermalCurve.filter(([c]) => c >= 95)],
  };
}

// ---------------------------------------------------------------------------
// Brakes
// ---------------------------------------------------------------------------

/**
 * Carbon discs and pads grip by their temperature: all of it from 400 to 950 °C, 85 % at 250 °C and 70 % at 100 °C
 * on the way up, 92 % at 1150 °C and 75 % at 1300 °C on the way out [ref]. The engine's own carbon curve is whole
 * from 180 °C, so a disc at 250 °C bit as hard as one at 600 °C
 */
const PAD_GRIP: LutPoints = [
  [0, 0.6],
  [400, 1],
  [950, 1],
  [1150, 0.92],
  [1300, 0.75],
];

// ---------------------------------------------------------------------------
// The car
// ---------------------------------------------------------------------------

export const LC26_TUNE: Lc26Overrides = {
  front: axle('front'),
  rear: axle('rear'),
  tyre,
  // The combustion engine at the 2026 fuel-energy limit: 421 kW at the crank, 400 at the wheels. The data's curve peaks
  // at 527 kW, a 2025 engine's, and with the MGU-K the car out-pulled 2026 laps by 16 % at 240 km/h and 30 % at 280
  // [rules, ref; tuned: full-throttle g at 160 to 280 km/h against those laps]
  icePowerScale: 0.8,
  // Crank, flywheel and the MGU-K geared to it [ref]
  engineInertia: 0.08,
  // Overrun: 60 Nm at 15 000 rpm, a V6's pumping and friction; the data's 30 Nm left the car coasting on a lift [ref]
  coastScale: 2,
  // 5.2 g at 300 km/h on discs at their temperature, where the brakes and not the tyres set the limit [tuned]
  brakeTorqueNm: 6200,
  // The discs start at 250 °C, which is where the front pair arrives at the first corner of a flying lap (240 to
  // 445 °C at the pedal round Rwanda): the first stop from 300 km/h peaks at 4.7 g, one on discs at 400 °C at 5.2 g
  // and one at 100 °C at 4.2 g, over 6.6 m more road. The rear ducts pass a fifth of the front's air: the MGU-K does
  // most of the rear axle's braking, and on the front's airflow the rear discs ran at 60 to 90 °C, where these pads
  // have 69 % of their grip; on a fifth they run at 270 to 315 °C and have 91 % (the engine's own curve: 92 %)
  // [tuned: the rear discs at the pedal over a lap of Rwanda]
  brakes: { padMuCurve: PAD_GRIP, discStartTempC: 250, rearDuctShare: 0.2 },
  // Less lock under power than the data's 0.2: with the softer rear the inside wheel keeps its share [tuned: as the bars]
  diffPowerLock: 0.15,
  // An up-shift is the control unit's: the drive is off for 20 ms and the engine meets the next gear at the wheels'
  // speed. The data's closed clutch handed the engine's excess to the rear wheels at every change: 6 % slip became
  // 36 % on a shift at full throttle, 1 % became 20 % on a light pedal [ref: such cars cut for 40 to 50 ms and get
  // part of it back from the engine; tuned: the slip across a shift, and the jolt of one on a light pedal]
  upshiftCutS: 0.02,
  // The engine's torque follows the pedal in 80 ms and lets go in 50 (the data: 30 and 20), so the rear tyres load up
  // over a tenth of a second and not at once [ref]
  torqueResponseS: { rise: 0.08, fall: 0.05 },
  // A lift recovers energy in every gear, not in eighth alone, where it was a step in the car's deceleration between
  // seventh and eighth (0.19 g at 200 km/h in the lift-and-coast map). It is whole with the pedal shut and gone by the
  // 5 % where the deployment starts, in every gear alike (eighth harvested up to 15 %); the rear axle is never held
  // back by more than the data's 900 Nm, which is 0.33 g under 125 km/h [ref: recovery on a lift in every gear, easing
  // off with the pedal; data: the axle's ceiling; tuned: lift-off deceleration at 60 to 280 km/h in each gear]
  //
  // A hot lap's run-up is the out-lap's end: it deploys as any lap does and the lap starts with the store full. Left to
  // itself it spent 2.5 MJ of the 4 from 925 m out at the Red Bull Ring, the lap starting at 43 to 48 % [ref: a
  // qualifying lap begins with the store charged on the out-lap; measured, hot lap 1 at grip 1 with the store filled at
  // the line, against the motor idled to it: Red Bull Ring 69.08 s against 69.23 in practice and 69.18 against 69.41 in
  // a time trial, Sebring 93.71 against 94.11, Las Vegas 105.85 against 106.03, Monaco 77.83 against 77.95, Rwanda
  // 105.82 against 106.23; it crosses at its own pace (298 km/h at the Red Bull Ring, idled 259), where idled it was 34
  // to 52 km/h under it]
  ers: { liftThrottle: 0.05, liftHarvestEveryGear: { maxAxleTorqueNm: LC26_ERS.coastHarvestMaxAxleTorqueNm }, runUp: 'fill' },
  // The fuel cell is behind the driver: 0.15 m behind the centre of gravity of the car without fuel and 0.2 m above
  // it [ref]. With the fuel at that centre the weight split never moved with the load; from here a full 110 kg tank
  // takes 0.6 point off the front axle's share (45.65 % empty, 45.42 % with 40 kg, 45.07 % full) and the car gets it
  // back as the fuel burns [measured at rest on flat ground]
  fuelTank: { y: 0.2, z: -0.15 },
  // Inflation pressure is in the tyres' heat: an under-inflated tyre flexes more as it rolls (1.3 × the pressure it
  // is short of its best [ref]) and slides its tread harder, an over-inflated one runs on its crown (the sliding
  // heat and the crown's share as the 496R's [est]). The pressure moved the grip and the spring before, never the
  // temperature: after 60 s at 2 g the loaded front's carcass was at 87 °C whatever the pressure; now 93 °C set
  // 4 psi under and 86 °C set 4 psi over [measured on flat ground at 150 km/h]
  tyreHeat: { pressureHeat: { slipGain: 0.5, crownGain: 0.05 }, pressureRollingGain: 1.3 },
  // Every aero element drags at its own height [data: the rear wing 0.55 m over the centre of gravity and its flap
  // 0.59 m, the body 0.15 m, the front wing 0.09 m under it and the floor 0.23 m], not all of them at the 0.25 m they
  // give together at rest with the flaps shut. Shut, the drag still acts at 0.24 m. Open, the rear wing sheds its
  // drag and the line of action drops to 0.15 m: at 300 km/h the front axle carries 144 N more and the rear as much
  // less, 45.4 % of the load on the front (was 44.8 %) [measured on flat ground]
  dragAtElements: true,
  floor: { heightCl: FLOOR_HEIGHT_CL, rakeCl: FLOOR_RAKE_CL },
  // The plank pressed into the road at its own ends, where the floor sparks see it: on this raked car the axle line's
  // floor sits 5 mm under the plank's leading edge at speed, and held the car up where the plank itself was clear
  plankAtRulesSpan: true,
  // Lift square to the airflow, as the drag is along it. Along the body's up axis, the low raked platform's 0.7°
  // nose-down pitch at 300 km/h tipped 285 N of the downforce back against the car's travel (66 N at the old heights),
  // drag its CD·A never held: 0.067 m² more, 2 to 4 km/h off the top speed [measured on flat ground at 300 km/h]
  liftNormalToAir: true,
  // Less drag from the bodywork (0.5 in the data) and from the rear wing's flap (1.7), the flap's lift kept: at 300 km/h
  // on flat ground CD·A 1.50 m² with the flaps shut and 1.09 open (were 1.655 and 1.141), in the range a 2026 car's
  // reference aero gives, 1.46 to 1.52 and 1.05 to 1.12. The bodywork alone could not meet both: its cut is the same
  // shut and open, and the flap shed 0.40 m² where a reference sheds about 0.30 [ref; tuned: CD·A shut and open]
  elementCdGain: { BODY: 0.44, DRS: 1.27 },
};

export const LC26_TUNED_CONFIG = buildLc26Config(LC26_TUNE);
