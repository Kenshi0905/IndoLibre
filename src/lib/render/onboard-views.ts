import * as THREE from "three";
import type { CameraMode } from "@/types/f1";
import type { CarId } from "@/lib/cars/car-registry";
import type { Lc26CameraAnchor, Lc26ModelInstance } from "@/lib/lc26-car-model";
import { CAMERA_MODES } from "./camera-modes";
import { isNudgeView, isZeroNudge, nudgeOf, type CameraNudges } from "@/lib/settings/camera-nudges";

/**
 * Where the dash view sits in each car: from the driver's eye (the car's cockpit anchor, in the chassis' axes: +X left,
 * +Y up, +Z forward), with its pitch and field of view. Placed from each model and checked in the car. In the closed cars
 * the camera sits just past the front of the steering wheel, under the windscreen, looking nearly level, so the dash
 * fills about the bottom quarter of the screen and a player's own wheel stands in for the car's (measured on each GLB:
 * the rim's front, the windscreen 5-16 cm above the lens, the dash and bonnet the rays down the view meet). The 2026
 * Prototype, whose screen is on its wheel, keeps the view over the rim.
 */
interface OverWheelView {
  fromEye: readonly [number, number, number];
  pitchDeg: number;
  fovDeg: number;
}

const OVER_WHEEL: Readonly<Record<CarId, OverWheelView>> = {
  lc26: { fromEye: [0, -0.03, 0.18], pitchDeg: -14, fovDeg: 58 },
  lc25: { fromEye: [0, -0.03, 0.18], pitchDeg: -14, fovDeg: 58 },
  // Both GT3 cameras sit ahead of everything the wheel sweeps (the near plane is 12 cm), so no grip crosses the lens
  "amg-gt3": { fromEye: [0, 0.02, 0.56], pitchDeg: -4, fovDeg: 58 },
  "bmw-m4-gt3": { fromEye: [0, 0.02, 0.62], pitchDeg: -7, fovDeg: 58 },
  // Its wheel's rim reaches 0.54 m ahead of the eye
  "bmw-m6-gt3": { fromEye: [0, 0, 0.62], pitchDeg: -5, fovDeg: 58 },
  // Past its wheel, under the windscreen's top edge [est, checked in the car]
  "mx5-gt4": { fromEye: [0, 0.02, 0.7], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel (whose rim reaches 0.58 m ahead of the eye), 13 cm under the roof's front edge; the dash top 14 cm
  // below the lens takes about a third of the picture
  "aston-vantage-gte": { fromEye: [0, 0.02, 0.62], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel, as the M6's [est]
  "porsche-911-rsr": { fromEye: [0, 0, 0.62], pitchDeg: -5, fovDeg: 58 },
  // Past its wheel (whose rim reaches 0.67 m ahead of the eye), 10 cm under the windscreen; the dash's LED bar, 9 cm
  // further on and 13 cm down, stays under the view
  "ferrari-488-gte": { fromEye: [0, 0, 0.7], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel (whose rim reaches 0.46 m ahead of the eye), 5 cm under the windscreen, the dash top 12 cm below the
  // lens [measured on nissan-gtr-gt1.glb]
  "nissan-gtr-gt1": { fromEye: [0, 0.02, 0.52], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel (whose paddles reach 0.42 m ahead of the eye) and over the dash cowl, which stays just under the
  // view, the windscreen 7 cm above the lens: its dash runs 0.35 m out to the screen's foot, a third of the picture
  "lc-gt3": { fromEye: [0, -0.03, 0.56], pitchDeg: -5, fovDeg: 58 },
  // Just past its wheel (whose screen and paddles reach 0.70 m ahead of the eye), 5 cm under the windscreen
  "mtr-496r": { fromEye: [0, -0.05, 0.7], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel (whose rim reaches 0.59 m ahead of the eye) and 5 cm under the windscreen's top edge: its dash runs
  // 0.6 m out under the raked screen, so the lens sits over the eye to keep it to the bottom third
  "zonda-c12r": { fromEye: [0, 0.04, 0.7], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel (whose rim reaches 0.52 m ahead of the eye), 9 cm under the windscreen, with nothing below the lens
  // until the dash 0.15 m further on
  "ligier-jsp4": { fromEye: [0, 0.04, 0.6], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel (whose rim reaches 0.48 m ahead of the eye), 9 cm under the roof's front edge, where the windscreen
  // starts 0.72 m ahead of the eye; the dash top is 19 cm below the lens
  "audi-r8-hit": { fromEye: [0, 0.04, 0.56], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel (whose rim reaches 0.46 m ahead of the eye), 6 cm under the windscreen, which slopes down from 0.38 m
  // ahead of the eye; the dash top is 14 cm below the lens
  "oreca-07": { fromEye: [0, 0, 0.55], pitchDeg: -4, fovDeg: 58 },
  // Past its wheel (whose rim reaches 0.45 m ahead of the eye), under the windscreen, which runs from over the eye to
  // 1.09 m ahead of it; the wheel's top is 7 cm below the lens
  "vanwall-680": { fromEye: [0, 0.04, 0.53], pitchDeg: -4, fovDeg: 58 },
  // Framed over the wheel rim with clear sightline under the low prototype windscreen
  "lc-lmdh": { fromEye: [0, -0.02, 0.15], pitchDeg: -5, fovDeg: 58 },
  liana: { fromEye: [0, 0, 0.61], pitchDeg: -6, fovDeg: 58 },
  "nissan-r33-jgtc": { fromEye: [0, 0.03, 0.53], pitchDeg: -3, fovDeg: 58 },
  "nissan-r32-jtcc": { fromEye: [0, 0.02, 0.56], pitchDeg: -3, fovDeg: 58 },
  // Its wheel hub 0.63 m ahead of the eye: the reach of a mid-engined car
  "bmw-m1-procar": { fromEye: [0, -0.04, 0.72], pitchDeg: -4, fovDeg: 58 },
  "vw-scirocco-gtx": { fromEye: [0, -0.02, 0.6], pitchDeg: -5, fovDeg: 58 },
  // Their wheel hub 0.48 m ahead of the eye, the gauges just beyond
  "chaparral-2d": { fromEye: [0, -0.04, 0.58], pitchDeg: -4, fovDeg: 58 },
  "chaparral-2d-67": { fromEye: [0, -0.04, 0.58], pitchDeg: -4, fovDeg: 58 },
  // Its wheel hub 0.55 m ahead of the eye, the gauges just beyond
  "porsche-934-rsr": { fromEye: [0, -0.03, 0.62], pitchDeg: -4, fovDeg: 58 },
  // Its wheel's rim reaches 0.72 m ahead of the eye, the windscreen's top edge 0.92 m: the lens just past the rim
  "copa-montana": { fromEye: [0, 0, 0.76], pitchDeg: -4, fovDeg: 58 },
  // As the other F1 cars' [est]
  "f1-2007": { fromEye: [0, -0.03, 0.18], pitchDeg: -14, fovDeg: 58 },
  // Just past a kart's wheel, which sits low and about 0.45 m ahead of the upright driver's eye, over the nose [est:
  // to be placed on the body once it is in]
  ka100: { fromEye: [0, -0.1, 0.55], pitchDeg: -8, fovDeg: 58 },
  // Just past its small wheel, over the short nose [est: placed on the body]
  cat04: { fromEye: [0, -0.04, 0.3], pitchDeg: -8, fovDeg: 58 },
};

/** A car not in the table: a little ahead of and below the eye */
const FALLBACK: OverWheelView = { fromEye: [0, -0.05, 0.25], pitchDeg: -8, fovDeg: 58 };

/**
 * How far ahead of the driver's eye the cockpit view sits in each car (m, along the chassis' +Z), and the helmet cam with
 * it (which moves the head about the cockpit view's eye): 10 cm closer to the wheel and the dash (the Copa Montana's, from
 * a drive in it on 9 Dec 2026), less where the nearest part of the wheel (its rim, paddles or screen) would come within
 * 0.40 m of the eye, the near end of a real driver's reach. Measured from each GLB's eye to its STEER's nearest vertex;
 * the near plane (12 cm), and the helmet cam's head 6 cm further forward under braking, clear the wheel and the body in
 * every car. The model's eye stays where it is: the driver's helmet and figure, the mirrors, the rain on the glass and
 * the dash view are placed from it. Not moved: the cars already within 0.40 m of their wheel (the F1 2007 0.32, the
 * LC-GT3 0.39, the Audi R8 Hypercar 0.36, the LC-LMDH 0.26, the R33 0.39), and the kart, whose eye sits inside its
 * driver's helmet, 10 cm behind its front, with its wheel out of shot below.
 */
const COCKPIT_FORWARD_M: Readonly<Partial<Record<CarId, number>>> = {
  lc26: 0.02,
  lc25: 0.02,
  cat04: 0.1,
  "amg-gt3": 0.1,
  "bmw-m4-gt3": 0.1,
  "bmw-m6-gt3": 0.1,
  "mx5-gt4": 0.08,
  "mtr-496r": 0.06,
  "zonda-c12r": 0.1,
  "ligier-jsp4": 0.09,
  liana: 0.1,
  "nissan-r32-jtcc": 0.03,
  "bmw-m1-procar": 0.1,
  "vw-scirocco-gtx": 0.03,
  "chaparral-2d": 0.1,
  "chaparral-2d-67": 0.1,
  "porsche-934-rsr": 0.1,
  "copa-montana": 0.1,
};

/** How far ahead of the driver's eye a car's cockpit view sits off a headset (m) */
export const cockpitForwardM = (car: CarId): number => COCKPIT_FORWARD_M[car] ?? 0;

/** The dash view's own field of view in a car (before the base FOV and the player's seat) */
export const dashViewFovDeg = (car: CarId): number => (OVER_WHEEL[car] ?? FALLBACK).fovDeg;

/**
 * The anchor a view's camera sits on this frame: the model's own, or the dash view placed from the eye, moved (and its
 * FOV widened or narrowed) by the player's seat for that car and view. Returns scratch objects (or the model's own
 * anchors, never changed): read them this frame only.
 */
export class OnboardViews {
  private readonly overWheel: Lc26CameraAnchor = { pos: new THREE.Vector3(), pitchRad: 0, fovDeg: 58 };
  private readonly seat: Lc26CameraAnchor = { pos: new THREE.Vector3(), pitchRad: 0, fovDeg: 58 };
  private readonly nudged: Lc26CameraAnchor = { pos: new THREE.Vector3(), pitchRad: 0, fovDeg: 58 };

  /** `inVr`: in a headset the cockpit view stays at the driver's eye, where the player's own head is the head */
  resolve(
    anchors: Lc26ModelInstance["cameraAnchors"] | null,
    mode: CameraMode,
    car: CarId,
    nudges: CameraNudges | undefined,
    inVr = false
  ): Lc26CameraAnchor | null {
    const view = CAMERA_MODES[mode];
    if (!anchors || !view.anchor) return null;
    let base: Lc26CameraAnchor;
    if (view.anchor === "overWheel") {
      // From the eye before the player's cockpit nudge: moving one view leaves the other where it was
      const spec = OVER_WHEEL[car] ?? FALLBACK;
      base = this.overWheel;
      const eye = anchors.cockpit.pos;
      base.pos.set(eye.x + spec.fromEye[0], eye.y + spec.fromEye[1], eye.z + spec.fromEye[2]);
      base.pitchRad = spec.pitchDeg * THREE.MathUtils.DEG2RAD;
      base.fovDeg = spec.fovDeg;
    } else if (view.anchor === "cockpit" && !inVr && cockpitForwardM(car) !== 0) {
      // Ahead of the eye, closer to the wheel and the dash
      const eye = anchors.cockpit;
      base = this.seat;
      base.pos.set(eye.pos.x, eye.pos.y, eye.pos.z + cockpitForwardM(car));
      base.pitchRad = eye.pitchRad;
      base.fovDeg = eye.fovDeg;
    } else {
      base = anchors[view.anchor];
    }
    if (!isNudgeView(mode)) return base;
    const n = nudgeOf(nudges, car, mode);
    if (isZeroNudge(n)) return base;
    const out = this.nudged;
    out.pos.set(base.pos.x - n.right, base.pos.y + n.up, base.pos.z + n.fwd);
    out.pitchRad = base.pitchRad + n.tiltDeg * THREE.MathUtils.DEG2RAD;
    // The base FOV every car shares shifts this again in the camera rig
    out.fovDeg = base.fovDeg + n.fovDeg;
    return out;
  }
}
