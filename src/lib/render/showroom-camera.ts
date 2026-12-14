import * as THREE from "three";
import type { PadLike } from "@/lib/input/device-input";
import { OVERLAY_LAYER } from "./layers";

/**
 * What the camera does in the garage: holds the angle for the menu that is open (the backdrop of the title screen and
 * its panels), films the car in timed cuts (the Showroom page, and the title screen left alone), or turns and zooms as
 * the player moves it (the car viewer)
 */
export type ShowroomShot = "backdrop" | "cinematic" | "viewer";

/** The angle the backdrop holds for each menu (the title screen's panels; `title` with none open) */
export type BackdropPreset =
  | "title"
  | "race"
  | "career"
  | "multiplayer"
  | "challenge"
  | "circuit"
  | "car"
  | "conditions"
  | "garage"
  | "leaderboard"
  | "other";

export interface ShowroomState {
  shot: ShowroomShot;
  /** The backdrop's angle (backdrop only) */
  preset?: BackdropPreset;
  /**
   * The part of the screen the car is framed in, clear of the menus: its centre across the screen (0 the middle,
   * -0.5 the left edge, 0.5 the right) and its width (0..1 of the screen's)
   */
  frameX: number;
  space: number;
}

/** The car as drawn: its root sits at road level, facing +Z */
export interface ShowroomCar {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  wheelbaseM: number;
  /** A front wheel's centre, world space (either side), when the model has one */
  frontWheel: THREE.Vector3 | null;
}

export interface ShowroomView {
  width: number;
  height: number;
  dt: number;
  /** Reduced motion: no spin, no sway, no cuts, one held frame */
  still: boolean;
}

/**
 * One backdrop angle. `yaw` round the car from its nose towards its left, `pitch` above level; `dist` times the distance
 * that fits the car in its space, or metres from a close subject; `focus` what the camera looks at
 */
interface BackdropAngle {
  yaw: number;
  pitch: number;
  dist: number;
  focus: "car" | "nose" | "wheel" | "tail";
  fov: number;
  /** A slow sway either side of `yaw` (rad), or `spin` all the way round (rad/s) */
  sway?: number;
  spin?: number;
}

const BACKDROP: Record<BackdropPreset, BackdropAngle> = {
  // The title screen: the front quarter, turning slowly all the way round
  title: { yaw: 0.8, pitch: 0.13, dist: 1, focus: "car", fov: 32, spin: 0.07 },
  // Racing: low and almost head on, as the car would come at you
  race: { yaw: 0.28, pitch: 0.04, dist: 0.95, focus: "car", fov: 36, sway: 0.1 },
  career: { yaw: 2.45, pitch: 0.2, dist: 1, focus: "car", fov: 36, sway: 0.12 },
  multiplayer: { yaw: Math.PI / 2, pitch: 0.07, dist: 1, focus: "car", fov: 36, sway: 0.14 },
  challenge: { yaw: 0.95, pitch: 0.4, dist: 1, focus: "car", fov: 36, sway: 0.12 },
  circuit: { yaw: -0.85, pitch: 0.28, dist: 1, focus: "car", fov: 36, sway: 0.12 },
  car: { yaw: -0.6, pitch: 0.12, dist: 1, focus: "car", fov: 36, sway: 0.15 },
  conditions: { yaw: Math.PI - 0.55, pitch: 0.03, dist: 1, focus: "tail", fov: 36, sway: 0.1 },
  // Car settings: the front wheel close, where the setup shows
  garage: { yaw: 0.55, pitch: 0.1, dist: 2.2, focus: "wheel", fov: 34, sway: 0.08 },
  leaderboard: { yaw: 0.42, pitch: 0.16, dist: 3.4, focus: "nose", fov: 32, sway: 0.08 },
  other: { yaw: -2.35, pitch: 0.3, dist: 1, focus: "car", fov: 36, sway: 0.15 },
};

/** How long each filmed shot runs before the cut (s) */
const SHOT_S = 6.5;
const SHOT_COUNT = 6;
/** The viewer's spin once left alone (rad/s), and how long it waits first (s) */
const VIEWER_IDLE_RATE = 0.06;
const VIEWER_RESUME_S = 10;
/** How fast the backdrop moves to a new angle (1/s: about 0.4 s to cover most of the way) */
const BACKDROP_EASE = 2.4;
const STICK_DEAD = 0.15;
/** How high above the floor the camera may go in the garage (m): under its roof bars at 6.9 m */
const ROOF_CLEAR_M = 5.9;
/** The hall's half width, less a margin (m): the camera never leaves it */
const HALL_REACH_M = 15.5;

const clamp = THREE.MathUtils.clamp;
const ease = (x: number) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const angleTo = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/**
 * The camera in the garage (showroom-garage.ts): it takes the view from the menus' orbit while the title screen is up,
 * as the pre-race show and the podium do. Framed from the car's own size (its wheelbase), so a road hatchback and an F1
 * car fill the shot alike, kept inside the hall and in the hall's own plane, and offset to the part of the screen the
 * menus leave clear.
 */
export class ShowroomDirector {
  private state: ShowroomState | null = null;
  private placing = false;
  /** The title screen left alone: the backdrop plays the filmed cuts until the next input */
  private attract = false;
  /** Orbit about the car: yaw from its nose towards its left, pitch above level, distance (m) */
  private yaw = 0.8;
  private pitch = 0.13;
  private radius = -1;
  private zoom = 1;
  private yawVel = 0;
  private pitchVel = 0;
  private pendingYaw = 0;
  private pendingPitch = 0;
  private pendingZoom = 0;
  /** The title screen's slow turn (rad), and the clock for the sway (s) */
  private spin = 0;
  private clock = 0;
  /** Where the car sits across the screen, eased as the menus open and close */
  private frameX = 0;
  private framed = false;
  /** Since the player last turned the camera (s) */
  private idleS = 99;
  /** Into the current filmed shot (s), and which */
  private shotS = 0;
  private shot = 0;
  private readonly fwd = new THREE.Vector3();
  /** The car's up: the hall stands on the road's slope as the car does (showroom-garage.ts place) */
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly left = new THREE.Vector3();
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  /** The backdrop's eased aim */
  private readonly aim = new THREE.Vector3();
  private aimSet = false;
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private fov = 30;

  get active(): boolean {
    return this.state !== null;
  }

  setState(next: ShowroomState | null): void {
    const was = this.state;
    if (next && (!was || was.shot !== next.shot)) {
      this.shotS = 0;
      this.shot = 0;
      this.idleS = next.shot === "viewer" ? 0 : 99;
      this.yawVel = 0;
      this.pitchVel = 0;
      if (next.shot === "viewer") this.zoom = 1;
    }
    // Back from the filmed cuts to the menus: a cut straight to their angle, as a broadcast cuts
    if (next?.shot === "backdrop" && was?.shot === "cinematic") this.radius = -1;
    if (!next) {
      this.radius = -1;
      this.aimSet = false;
      this.framed = false;
    }
    this.state = next;
  }

  /** The title screen left alone (any input ends it): the backdrop plays the filmed cuts */
  setAttract(on: boolean): void {
    if (on === this.attract) return;
    this.attract = on;
    this.shotS = 0;
    this.shot = 0;
    // Out of the cuts: straight to the menu's angle
    if (!on) this.radius = -1;
  }

  /** The player turned (rad), tilted (rad) or zoomed (log scale: +0.1 is 10 % further) the camera */
  nudge(yaw: number, pitch: number, zoom: number): void {
    this.pendingYaw += yaw;
    this.pendingPitch += pitch;
    this.pendingZoom += zoom;
    this.idleS = 0;
  }

  /** In the car viewer the right stick turns and tilts, the triggers zoom (read once a frame) */
  padInput(pads: readonly PadLike[], dt: number): void {
    if (this.state?.shot !== "viewer") return;
    for (const p of pads) {
      const x = p.axes[2] ?? 0;
      const y = p.axes[3] ?? 0;
      const lt = p.buttons[6]?.value ?? 0;
      const rt = p.buttons[7]?.value ?? 0;
      const sx = Math.abs(x) > STICK_DEAD ? x : 0;
      const sy = Math.abs(y) > STICK_DEAD ? y : 0;
      const z = (lt > 0.1 ? lt : 0) - (rt > 0.1 ? rt : 0);
      if (sx || sy || z) this.nudge(-sx * 2.2 * dt, sy * 1.3 * dt, z * 1.2 * dt);
    }
  }

  /** Places the camera for this frame; false when there is nothing to film (the menus' orbit takes the car) */
  placeCamera(camera: THREE.PerspectiveCamera, car: ShowroomCar | null, view: ShowroomView): boolean {
    const state = this.state;
    if (!state || !car) {
      if (this.placing) {
        this.placing = false;
        camera.layers.enable(OVERLAY_LAYER);
        camera.clearViewOffset();
        camera.updateProjectionMatrix();
      }
      return false;
    }
    this.placing = true;
    const dt = Math.min(0.1, Math.max(0, view.dt));
    this.idleS += dt;
    this.clock += dt;
    this.carAxes(car.quaternion);
    // Length from the wheelbase (bodies run about 1.6 wheelbases nose to tail)
    const length = clamp(car.wheelbaseM * 1.62, 3.2, 6.2);
    const aspect = view.width / Math.max(1, view.height);
    const k = 1 - Math.exp(-BACKDROP_EASE * dt);
    // The clear part of the screen, eased so the car slides over as a panel opens; jumps the first time
    const wantX = view.width >= 1024 || state.frameX < 0 ? state.frameX : 0;
    this.frameX = this.framed ? this.frameX + (wantX - this.frameX) * k : wantX;
    this.framed = true;
    const space = clamp(state.space, 0.15, 1);

    if (state.shot === "cinematic" || (state.shot === "backdrop" && this.attract)) this.filmed(car, length, dt, view.still);
    else if (state.shot === "viewer") this.orbit(car, length, aspect, space, dt, view.still);
    else this.backdrop(car, length, aspect, space, state.preset ?? "title", k, dt, view.still);

    camera.position.copy(this.pos);
    camera.up.copy(this.up);
    camera.lookAt(this.look);
    camera.fov = this.fov;
    camera.layers.disable(OVERLAY_LAYER);
    if (Math.abs(this.frameX) > 0.002) camera.setViewOffset(view.width, view.height, -this.frameX * view.width, 0, view.width, view.height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    return true;
  }

  /**
   * The distance that fits the car's length across most of its `space` (a share of the screen's width) at the camera's
   * lens. A strip too narrow for the whole car within the hall gets a part of it, close, which is the point there
   */
  private fitDistance(length: number, aspect: number, space: number): number {
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(this.fov / 2));
    const share = aspect < 1 ? 0.86 : clamp(space * 0.8, 0.2, 0.62);
    const fitW = (length * 0.5 + 0.5) / (tanHalfV * aspect * share);
    const fitH = 1.4 / tanHalfV;
    return Math.max(fitW, fitH, length * 0.9 + 1.6);
  }

  /** Keeps a camera `r` from a target `targetH` up off the floor between the floor and the roof */
  private pitchRange(r: number, targetH: number, max: number): [number, number] {
    const lo = Math.asin(clamp((0.22 - targetH) / r, -0.9, 0.9));
    const hi = Math.min(max, Math.asin(clamp((ROOF_CLEAR_M - targetH) / r, -0.9, 0.99)));
    return [lo, Math.max(lo, hi)];
  }

  /** The menus' backdrop: the angle for the menu that is open, eased to as the menus change */
  private backdrop(car: ShowroomCar, length: number, aspect: number, space: number, preset: BackdropPreset, k: number, dt: number, still: boolean): void {
    const p = BACKDROP[preset];
    const L = length;
    const c = car.position;
    this.fov += (p.fov - this.fov) * k;
    if (!still && p.spin) this.spin += p.spin * dt;
    const sway = still || !p.sway ? 0 : Math.sin(this.clock * 0.28) * p.sway;
    const wantYaw = p.yaw + (p.spin ? this.spin : 0) + sway;
    // What the camera looks at
    const target = this.b;
    if (p.focus === "wheel" && car.frontWheel) {
      // The front wheel on the side the camera is on
      const lat = this.a.copy(car.frontWheel).sub(c).dot(this.left);
      target.copy(car.frontWheel);
      if (Math.sign(lat) !== Math.sign(Math.sin(wantYaw) || 1)) target.addScaledVector(this.left, -2 * lat);
    } else if (p.focus === "nose" || p.focus === "wheel") target.copy(c).addScaledVector(this.fwd, L * 0.36).addScaledVector(this.up, 0.3);
    else if (p.focus === "tail") target.copy(c).addScaledVector(this.fwd, -L * 0.2).addScaledVector(this.up, 0.45);
    else target.copy(c).addScaledVector(this.up, 0.5);
    const close = p.focus === "nose" || p.focus === "wheel";
    const wantR = Math.min(close ? p.dist : this.fitDistance(L, aspect, space) * p.dist, HALL_REACH_M);
    const targetH = this.a.copy(target).sub(c).dot(this.up);
    const [lo, hi] = this.pitchRange(wantR, targetH, 1.1);
    const wantPitch = clamp(p.pitch, lo, hi);
    if (this.radius < 0 || !this.aimSet) {
      // First frame (or out of the cuts): straight there
      this.yaw = wantYaw;
      this.pitch = wantPitch;
      this.radius = wantR;
      this.aim.copy(target);
      this.aimSet = true;
      this.fov = p.fov;
    } else {
      this.yaw += angleTo(this.yaw, wantYaw) * k;
      this.pitch += (wantPitch - this.pitch) * k;
      this.radius += (wantR - this.radius) * k;
      this.aim.lerp(target, k);
    }
    this.placeOrbit(this.aim, this.radius);
  }

  /** The car viewer: the player's own orbit, flung on after a drag, turning by itself when left alone */
  private orbit(car: ShowroomCar, length: number, aspect: number, space: number, dt: number, still: boolean): void {
    if (dt > 0 && (this.pendingYaw !== 0 || this.pendingPitch !== 0)) {
      this.yawVel = THREE.MathUtils.lerp(this.yawVel, this.pendingYaw / dt, 0.5);
      this.pitchVel = THREE.MathUtils.lerp(this.pitchVel, this.pendingPitch / dt, 0.5);
      this.yaw += this.pendingYaw;
      this.pitch += this.pendingPitch;
    } else {
      const decay = Math.exp(-5 * dt);
      this.yawVel *= decay;
      this.pitchVel *= decay;
      this.yaw += this.yawVel * dt;
      this.pitch += this.pitchVel * dt;
    }
    this.zoom = clamp(this.zoom * Math.exp(this.pendingZoom), 0.42, 1.8);
    this.pendingYaw = 0;
    this.pendingPitch = 0;
    this.pendingZoom = 0;
    if (!still) this.yaw += VIEWER_IDLE_RATE * ease((this.idleS - VIEWER_RESUME_S) / 3) * dt;
    this.yaw = Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw));
    this.fov = 34;
    const r = clamp(this.fitDistance(length, aspect, space) * this.zoom, length * 0.5 + 1.1, HALL_REACH_M);
    const targetH = 0.5;
    const [lo, hi] = this.pitchRange(r, targetH, 1.25);
    this.pitch = clamp(this.pitch, lo, hi);
    if (this.pitch === lo || this.pitch === hi) this.pitchVel = 0;
    this.radius = r;
    this.aim.copy(car.position).addScaledVector(this.up, targetH);
    this.aimSet = true;
    this.placeOrbit(this.aim, r);
  }

  private placeOrbit(target: THREE.Vector3, r: number): void {
    const cp = Math.cos(this.pitch);
    this.look.copy(target);
    this.pos
      .copy(target)
      .addScaledVector(this.fwd, Math.cos(this.yaw) * r * cp)
      .addScaledVector(this.left, Math.sin(this.yaw) * r * cp)
      .addScaledVector(this.up, Math.sin(this.pitch) * r);
  }

  /** The filmed shots, cut one to the next */
  private filmed(car: ShowroomCar, length: number, dt: number, still: boolean): void {
    if (!still) {
      this.shotS += dt;
      if (this.shotS >= SHOT_S) {
        this.shotS -= SHOT_S;
        this.shot = (this.shot + 1) % SHOT_COUNT;
      }
    }
    const u = still ? 0 : this.shotS / SHOT_S;
    const c = car.position;
    const L = length;
    // The shots stand on alternate sides of the car
    const side = this.a.copy(this.left).multiplyScalar(this.shot % 2 === 0 ? 1 : -1);
    switch (this.shot) {
      case 0: {
        // Low on the front quarter, pushing in
        this.pos.copy(c).addScaledVector(this.fwd, L * 0.9 + 2.4 - 1.1 * u).addScaledVector(side, L * 0.55).addScaledVector(this.up, 0.42);
        this.look.copy(c).addScaledVector(this.fwd, L * 0.12).addScaledVector(this.up, 0.35);
        this.fov = 30;
        break;
      }
      case 1: {
        // Down the side in profile, tracking nose to tail
        this.pos.copy(c).addScaledVector(side, L * 1.6 + 2).addScaledVector(this.fwd, L * (0.4 - 0.8 * u)).addScaledVector(this.up, 0.62);
        this.look.copy(c).addScaledVector(this.fwd, L * (0.22 - 0.44 * u)).addScaledVector(this.up, 0.42);
        this.fov = 26;
        break;
      }
      case 2: {
        // The front wheel close, the camera sliding round to it
        const w = car.frontWheel;
        if (w) {
          const lat = this.b.copy(w).sub(c).dot(this.left);
          const wheel = this.b.copy(w);
          if (Math.sign(lat) !== (this.shot % 2 === 0 ? 1 : -1)) wheel.addScaledVector(this.left, -2 * lat);
          this.pos.copy(wheel).addScaledVector(side, 1.55 - 0.4 * u).addScaledVector(this.fwd, 1.7 - 1.3 * u).addScaledVector(this.up, 0.3);
          this.look.copy(wheel).addScaledVector(this.up, 0.04);
          this.fov = 32;
        } else {
          this.pos.copy(c).addScaledVector(this.fwd, L * 0.6 + 1.4).addScaledVector(side, 1.6).addScaledVector(this.up, 0.3);
          this.look.copy(c).addScaledVector(this.fwd, L * 0.3).addScaledVector(this.up, 0.25);
          this.fov = 30;
        }
        break;
      }
      case 3: {
        // The rear quarter, turning slowly round the tail
        const ang = Math.PI - 0.7 + 0.35 * u;
        const r = L * 1.0 + 2.6;
        this.pos.copy(c).addScaledVector(this.fwd, Math.cos(ang) * r).addScaledVector(side, Math.sin(ang) * r).addScaledVector(this.up, 0.95);
        this.look.copy(c).addScaledVector(this.fwd, -L * 0.1).addScaledVector(this.up, 0.4);
        this.fov = 30;
        break;
      }
      case 4: {
        // High above, the plan of the car turning under the camera
        const ang = 0.5 + 0.55 * u;
        const r = L * 0.55;
        this.pos.copy(c).addScaledVector(this.fwd, -Math.cos(ang) * r).addScaledVector(side, Math.sin(ang) * r).addScaledVector(this.up, ROOF_CLEAR_M);
        this.look.copy(c);
        // Under the roof the camera is low for a plan view: a wide lens keeps the whole car in it
        this.fov = 54;
        break;
      }
      default: {
        // Head on down a long lens, closing in
        this.pos.copy(c).addScaledVector(this.fwd, L * 2 + 4.5 - 2 * u).addScaledVector(side, 0.35).addScaledVector(this.up, 0.55);
        this.look.copy(c).addScaledVector(this.up, 0.38);
        this.fov = 18;
        break;
      }
    }
    // The road is never cut through, and the garage's roof never
    const h = this.b.copy(this.pos).sub(c).dot(this.up);
    if (h < 0.18) this.pos.addScaledVector(this.up, 0.18 - h);
    else if (h > ROOF_CLEAR_M) this.pos.addScaledVector(this.up, ROOF_CLEAR_M - h);
  }

  /** The car's axes: the hall is stood on the car's own plane (showroom-garage.ts place), the camera works in it */
  private carAxes(q: THREE.Quaternion): void {
    this.fwd.set(0, 0, 1).applyQuaternion(q).normalize();
    this.up.set(0, 1, 0).applyQuaternion(q).normalize();
    this.left.crossVectors(this.up, this.fwd).normalize();
  }
}
