import * as THREE from "three";
import type { InterpolatedPeerState } from "@/lib/sim/multiplayer-sync";
import { exhaustPopEvents } from "@/lib/sim/lc26-audio";
import { fxTest } from "./fx-test";
import { newSpawn, type GpuParticleSink, type GpuParticlesGpu } from "./gpu-particles-gpu";
import type { TyreSpray } from "./tyre-spray";
import type { FloorSparks } from "./floor-sparks";
import { GpuDebrisSink, WheelDebris, type DebrisWheel } from "./offtrack-debris";
import { SURFACE_CODE } from "@/lib/sim/tyre-slide-fx";

/**
 * Ultra's particles (rung `particles`): hands the CPU systems' spawns to the GPU (gpu-particles-gpu.ts) and adds what
 * only Ultra throws:
 * - exhaust flames on the overrun, as the car's sound plays its pops and backfires (lc26-audio.ts `exhaustPopEvents`)
 * - brake steam off hot brakes on a wet road
 * - the other cars' smoke, dust and gravel, from the surface and the slide under each of their wheels (the field
 *   frame's `wheelFx`)
 * - the sparks' glow on the road under the plank
 * Visual only: it reads the cars, changes nothing they do.
 */

/** The player's car as Ultra's extras read it (the session's physics) */
export interface UltraPlayerCar {
  readonly worldPosition: THREE.Vector3;
  readonly worldQuaternion: THREE.Quaternion;
  readonly vxMs: number;
  readonly telemetry: { readonly throttle: number; readonly rpm: number; readonly brakeTempsC: readonly number[] };
  /** FR, FL, RR, RL */
  readonly wheels: readonly { readonly worldPos: { readonly x: number; readonly z: number }; readonly zRoad: number }[];
}

/** The CPU systems that hand their spawns over */
export interface UltraParticleTargets {
  spray: TyreSpray;
  fx: { gpuSink: GpuParticleSink | null; readonly roadWetness: number };
  sparks: FloorSparks;
}

/**
 * Where the exhaust sits behind the rear axle and above the road (m): an open-wheeler's or a GT's tailpipe, near
 * enough. An opponent's comes from its origin (on the road, as its rig is placed)
 */
const EXHAUST_BEHIND_AXLE_M = 0.6;
const EXHAUST_UP_M = 0.55;
/** An opponent's wheels round its origin (m), as visual-fx.ts places its spray */
const AXLE_FRONT_M = 1.75;
const AXLE_REAR_M = 1.65;
const HALF_TRACK_M = 0.8;
/** The other cars throw smoke and dirt within this distance (m) of the player */
const FIELD_REACH_M = 160;
/** The other cars' share of the player's debris rates */
const FIELD_DEBRIS_SHARE = 0.6;
/** Brakes past this (°C) steam on a wet road, fully by STEAM_FULL_C */
const STEAM_FROM_C = 180;
const STEAM_FULL_C = 520;
/** physics.wheels (FR, FL, RR, RL) → telemetry.brakeTempsC (FL, FR, RL, RR) */
const BRAKE_OF_WHEEL = [1, 0, 3, 2] as const;

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _cam = new THREE.Vector3();
const _camStep = new THREE.Vector3();
/** The camera moving faster than this (m/s) between two frames has cut to another view: no motion is seen across it */
const CAMERA_CUT_MS = 120;
/** The camera's velocity follows its frame-to-frame motion with this time constant (s), smoothing a chase camera's jitter */
const CAMERA_VEL_TAU_S = 0.05;

interface FieldOwed {
  smoke: number[];
  debris: WheelDebris[];
  seen: number;
}

export class UltraParticles {
  private on = false;
  private readonly sink: GpuParticleSink;
  private readonly s = newSpawn();
  /** Pops waiting on their delay (s, counting down), with their gain */
  private readonly pops: { at: number; gain: number }[] = [];
  private readonly opponentPops: { id: string; gain: number }[] = [];
  private readonly owed = new Map<string, FieldOwed>();
  private readonly gpuDebris: GpuDebrisSink;
  private readonly debrisWheel: DebrisWheel = { x: 0, z: 0, ground: 0, code: 0, vx: 0, vz: 0, fx: 0, fz: 1, slide: 0, spin: 0 };
  private readonly steamOwed = [0, 0, 0, 0];
  private frameNo = 0;
  private testPopS = 0;
  private sparkGlow = 0;
  private readonly peersById = new Map<string, InterpolatedPeerState>();
  private readonly onPlayerPop = (gain: number, delayS: number) => void this.pops.push({ at: delayS, gain });
  private readonly onOpponentPop = (id: string, gain: number) => void this.opponentPops.push({ id, gain });

  /** The camera's world position last frame (null: not yet seen), and its velocity (m/s) */
  private cameraLast: THREE.Vector3 | null = null;
  private readonly cameraVel = new THREE.Vector3();

  /** `camera`: the view the scene is drawn from, whose own motion the sparks' trails are seen against */
  constructor(
    private readonly gpu: GpuParticlesGpu,
    private readonly targets: UltraParticleTargets,
    private readonly camera: THREE.Object3D | null = null
  ) {
    this.sink = { spawn: (g, s) => gpu.spawn(g, s), thicken: { smoke: 2, spray: 2, dust: 2, sparks: 4 } };
    this.gpuDebris = new GpuDebrisSink(this.sink);
  }

  /** Particles thrown on the GPU a second, lately (`?profile`: window.__lcUltraParticles) */
  get gpuSpawnRate(): number {
    return Math.round(this.gpu.recentSpawns);
  }

  get enabled(): boolean {
    return this.on;
  }

  /** On: the CPU systems' new spawns go to the GPU; off: back to their own pools, the GPU's cleared */
  set enabled(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    const sink = on ? this.sink : null;
    this.targets.spray.gpuSink = sink;
    this.targets.fx.gpuSink = sink;
    this.targets.sparks.gpuSink = sink;
    // Another session may have taken the listeners since (an Ultra switch builds the new one first): only ours go
    if (on) {
      exhaustPopEvents.player = this.onPlayerPop;
      exhaustPopEvents.opponent = this.onOpponentPop;
    } else {
      if (exhaustPopEvents.player === this.onPlayerPop) exhaustPopEvents.player = null;
      if (exhaustPopEvents.opponent === this.onOpponentPop) exhaustPopEvents.opponent = null;
    }
    this.pops.length = 0;
    this.opponentPops.length = 0;
    this.gpu.object.visible = on;
    if (!on) {
      this.gpu.clear();
      this.setSparkGlow(0, null);
    }
  }

  /** Every particle gone (a jump back, a new session) */
  clear(): void {
    this.gpu.clear();
    this.pops.length = 0;
    this.opponentPops.length = 0;
  }

  /**
   * The frame's extras, then the GPU's step (after the CPU systems emitted, before the scene is drawn). `player` is
   * null while the player's car is not simulated (paused, a replay)
   */
  frame(renderer: unknown, dt: number, player: UltraPlayerCar | null, peers: readonly InterpolatedPeerState[]): void {
    if (!this.on) return;
    const d = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));
    this.frameNo++;
    this.peersById.clear();
    for (const p of peers) this.peersById.set(p.peerId, p);
    if (player && d > 0) {
      this.playerFlames(d, player);
      this.playerSteam(d, player);
      this.sparkGlowFrame(d);
    } else {
      this.pops.length = 0;
      this.setSparkGlow(0, null);
    }
    if (player && fxTest("debug")) this.debugMarkers(player);
    this.opponentFlames();
    if (d > 0) this.fieldDirt(d, player, peers);
    // The flames' streaks: as from a camera riding with the player's car (chase and onboard views)
    if (player) {
      _fwd.set(0, 0, 1).applyQuaternion(player.worldQuaternion).multiplyScalar(player.vxMs);
      this.gpu.setViewVelocity(_fwd.x, _fwd.y, _fwd.z);
    } else this.gpu.setViewVelocity(0, 0, 0);
    // The sparks' trails: as the camera itself moves (standing still for a trackside camera)
    this.followCamera(d);
    this.gpu.setCameraVelocity(this.cameraVel.x, this.cameraVel.y, this.cameraVel.z);
    this.gpu.setWind(this.targets.spray.windX, this.targets.spray.windZ);
    this.gpu.update(renderer, d);
  }

  /**
   * The camera's velocity from its motion since the last frame (its pose as last drawn, so a frame late): smoothed,
   * and held across a cut to another view
   */
  private followCamera(d: number): void {
    const cam = this.camera;
    if (!cam) return;
    cam.getWorldPosition(_cam);
    const last = this.cameraLast;
    if (last && d > 0) {
      _camStep.subVectors(_cam, last).divideScalar(d);
      if (_camStep.lengthSq() < CAMERA_CUT_MS * CAMERA_CUT_MS) this.cameraVel.lerp(_camStep, 1 - Math.exp(-d / CAMERA_VEL_TAU_S));
    }
    (this.cameraLast ??= new THREE.Vector3()).copy(_cam);
  }

  // -------------------------------------------------------------------------------------------------------------------

  /** An opponent's exhaust (and its forward axis left in _fwd) */
  private exhaustOf(pos: THREE.Vector3, quat: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
    _fwd.set(0, 0, 1).applyQuaternion(quat);
    out.copy(pos).addScaledVector(_fwd, -(AXLE_REAR_M + EXHAUST_BEHIND_AXLE_M));
    out.y += EXHAUST_UP_M;
    return out;
  }

  /** The player's exhaust, from its rear wheels on the road (and its forward axis left in _fwd) */
  private playerExhaust(car: UltraPlayerCar, out: THREE.Vector3): THREE.Vector3 {
    _fwd.set(0, 0, 1).applyQuaternion(car.worldQuaternion);
    const rr = car.wheels[2];
    const rl = car.wheels[3];
    out.set(0.5 * (rr.worldPos.x + rl.worldPos.x), 0.5 * (rr.zRoad + rl.zRoad) + EXHAUST_UP_M, 0.5 * (rr.worldPos.z + rl.worldPos.z));
    return out.addScaledVector(_fwd, -EXHAUST_BEHIND_AXLE_M);
  }

  /** A burst of flame out of the exhaust: a short, hot tongue blown back, carried along with the car */
  private flame(at: THREE.Vector3, fwd: THREE.Vector3, speedMs: number, gain: number): void {
    const s = this.s;
    const big = THREE.MathUtils.clamp(gain * 1.6, 0.5, 1.4);
    s.x = at.x;
    s.y = at.y;
    s.z = at.z;
    s.vx = fwd.x * (speedMs * 0.95 - 2.5);
    s.vy = 0.3;
    s.vz = fwd.z * (speedMs * 0.95 - 2.5);
    s.ground = at.y - 1;
    s.life = 0.06 + 0.06 * Math.random();
    s.size0 = 0.1 * big;
    s.size1 = 0.26 * big;
    s.alpha = 1;
    s.spin = 0;
    s.spinRate = 0;
    s.glow = 0;
    s.glowFade = 0;
    // Orange with a hot yellow core (linear, past 1: the bloom catches it)
    s.r = 7 * big;
    s.g = 3 * big;
    s.b = 0.8 * big;
    s.solidLight = 0;
    s.drag = 1.5;
    s.gravity = 0;
    s.rise = 0.5;
    s.bounce = 0;
    s.count = 6;
    s.posJitter = 0.05;
    s.velJitter = 1.4;
    s.sizeJitter = 0.4;
    this.gpu.spawn("glow", s);
  }

  private playerFlames(d: number, car: UltraPlayerCar): void {
    // `?fxtest=flames`: a pop every 0.12 s (fx-test.ts)
    if (fxTest("flames")) {
      this.testPopS -= d;
      if (this.testPopS <= 0) {
        this.testPopS = 0.12;
        this.pops.push({ at: 0, gain: 0.8 });
      }
    }
    if (this.pops.length === 0) return;
    const at = this.playerExhaust(car, _pos);
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i];
      p.at -= d;
      if (p.at > 0) continue;
      this.flame(at, _fwd, car.vxMs, p.gain);
      this.pops.splice(i, 1);
    }
  }

  private opponentFlames(): void {
    for (const pop of this.opponentPops) {
      const peer = this.peersById.get(pop.id);
      if (!peer || peer.ghost) continue;
      const at = this.exhaustOf(peer.position, peer.quaternion, _pos);
      this.flame(at, _fwd, peer.speedKmh / 3.6, pop.gain);
    }
    this.opponentPops.length = 0;
  }

  /** Steam off brakes hot enough to boil the water thrown on them */
  private playerSteam(d: number, car: UltraPlayerCar): void {
    const forced = fxTest("steam");
    const wet = forced ? 1 : THREE.MathUtils.smoothstep(this.targets.fx.roadWetness, 0.12, 0.5);
    if (wet <= 0) {
      this.steamOwed.fill(0);
      return;
    }
    const s = this.s;
    for (let i = 0; i < 4; i++) {
      const temp = car.telemetry.brakeTempsC[BRAKE_OF_WHEEL[i]] ?? 0;
      const level = wet * (forced ? 1 : THREE.MathUtils.smoothstep(temp, STEAM_FROM_C, STEAM_FULL_C));
      if (level < 0.03) {
        this.steamOwed[i] = 0;
        continue;
      }
      this.steamOwed[i] = Math.min(3, this.steamOwed[i] + d * 22 * level);
      const w = car.wheels[i];
      _fwd.set(0, 0, 1).applyQuaternion(car.worldQuaternion);
      for (; this.steamOwed[i] >= 1; this.steamOwed[i]--) {
        s.x = w.worldPos.x;
        s.y = w.zRoad + 0.32;
        s.z = w.worldPos.z;
        s.vx = _fwd.x * car.vxMs * 0.55;
        s.vy = 0.5 + Math.random() * 0.5;
        s.vz = _fwd.z * car.vxMs * 0.55;
        s.ground = w.zRoad;
        s.life = 0.9 + 0.5 * Math.random();
        s.size0 = 0.14;
        s.size1 = 0.75;
        s.alpha = 0.05 + 0.2 * level;
        s.spin = Math.random() * Math.PI * 2;
        s.spinRate = (Math.random() - 0.5) * 1.2;
        s.glow = 0;
        s.glowFade = 0;
        s.r = 0.93;
        s.g = 0.95;
        s.b = 0.97;
        s.solidLight = 1;
        s.drag = 2.6;
        s.gravity = 0;
        s.rise = 0.9;
        s.bounce = 0;
        s.count = 2;
        s.posJitter = 0.12;
        s.velJitter = 0.3;
        s.sizeJitter = 0.3;
        this.gpu.spawn("soft", s);
      }
    }
  }

  private setSparkGlow(level: number, at: { x: number; y: number; z: number } | null): void {
    this.gpu.setGroundGlow(0, { x: at?.x ?? 0, y: at?.y ?? 0, z: at?.z ?? 0, radius: 1.1, intensity: at ? level : 0 });
  }

  /** The plank's sparks light the road where it slides, flickering */
  private sparkGlowFrame(d: number): void {
    const sp = this.targets.sparks;
    const target = sp.scraping ? 1 : 0;
    this.sparkGlow += (target - this.sparkGlow) * (1 - Math.exp(-d / (target > this.sparkGlow ? 0.03 : 0.12)));
    if (this.sparkGlow < 0.02) {
      this.setSparkGlow(0, null);
      return;
    }
    const flicker = 0.7 + 0.6 * Math.random();
    this.setSparkGlow(1.8 * this.sparkGlow * flicker, { x: sp.contact.x, y: sp.contact.y, z: sp.contact.z });
  }

  /**
   * The other cars' smoke off a sliding tyre on the road (paved run-off too), and the debris off the gravel and the
   * grass (offtrack-debris.ts, the same as the player's at a share of its rates), from each wheel's slide and surface
   * in the field frame (`wheelFx`, tyre-slide-fx.ts SURFACE_CODE). `?fxtest=aigravel|aigrass` runs their wheels on that
   * ground (fx-test.ts)
   */
  private fieldDirt(d: number, player: UltraPlayerCar | null, peers: readonly InterpolatedPeerState[]): void {
    const wet = this.targets.fx.roadWetness;
    const dry = 1 - THREE.MathUtils.smoothstep(wet, 0.05, 0.2);
    const forced = fxTest("aigravel") ? SURFACE_CODE.gravel : fxTest("aigrass") ? SURFACE_CODE.grass : null;
    const dw = this.debrisWheel;
    for (const peer of peers) {
      const fx = peer.wheelFx;
      if (!fx || peer.ghost) continue;
      if (player && peer.position.distanceToSquared(player.worldPosition) > FIELD_REACH_M * FIELD_REACH_M) continue;
      const speedMs = peer.speedKmh / 3.6;
      let o = this.owed.get(peer.peerId);
      if (!o) this.owed.set(peer.peerId, (o = { smoke: [0, 0, 0, 0], debris: [new WheelDebris(), new WheelDebris(), new WheelDebris(), new WheelDebris()], seen: this.frameNo }));
      o.seen = this.frameNo;
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(peer.quaternion);
      const right = _right.crossVectors(fwd, THREE.Object3D.DEFAULT_UP).normalize();
      const flat = Math.hypot(fwd.x, fwd.z) || 1;
      for (let k = 0; k < 4; k++) {
        const surface = forced ?? fx.surface[k];
        const paved = surface === SURFACE_CODE.road || surface === SURFACE_CODE.kerb || surface === SURFACE_CODE.paved;
        const slide = paved ? dry * THREE.MathUtils.smoothstep(fx.mark[k], 0.25, 0.85) : 0;
        if (slide <= 0) o.smoke[k] = 0;
        const along = k < 2 ? AXLE_FRONT_M : -AXLE_REAR_M;
        const across = k % 2 === 0 ? HALF_TRACK_M : -HALF_TRACK_M;
        const wx = peer.position.x + fwd.x * along + right.x * across;
        const wz = peer.position.z + fwd.z * along + right.z * across;
        const gy = peer.position.y;
        if (slide > 0) {
          o.smoke[k] = Math.min(3, o.smoke[k] + d * 40 * slide);
          for (; o.smoke[k] >= 1; o.smoke[k]--) {
            this.puff(wx, gy + 0.15, wz, fwd.x * speedMs * 0.25, 0.5 + Math.random() * 0.9, fwd.z * speedMs * 0.25, gy, 0.35 + 0.25 * slide, 1.8 + 2.2 * slide, 0.8 + 1.2 * slide, 0.1 + 0.3 * slide, 0.875, 0.886, 0.898, 0.3, 3);
          }
        }
        dw.x = wx;
        dw.z = wz;
        dw.ground = gy;
        dw.code = speedMs > 2 ? surface : SURFACE_CODE.air;
        dw.vx = peer.linearVelocity.x;
        dw.vz = peer.linearVelocity.z;
        dw.fx = fwd.x / flat;
        dw.fz = fwd.z / flat;
        dw.slide = THREE.MathUtils.smoothstep(fx.mark[k], 0.2, 0.9);
        dw.spin = 0;
        o.debris[k].emit(dw, d, wet, FIELD_DEBRIS_SHARE, this.gpuDebris);
      }
    }
    if (this.frameNo % 240 === 0) for (const [id, o] of this.owed) if (this.frameNo - o.seen > 240) this.owed.delete(id);
  }

  /** `?fxtest=debug`: one still particle of each group in a row above the car (soft, glow, solid) */
  private debugMarkers(car: UltraPlayerCar): void {
    const at = this.playerExhaust(car, _pos);
    const s = this.s;
    const groups = ["soft", "glow", "solid"] as const;
    _right.crossVectors(_fwd, THREE.Object3D.DEFAULT_UP).normalize();
    for (let i = 0; i < groups.length; i++) {
      Object.assign(s, {
        x: at.x + _right.x * (i - 1) * 1.2, y: at.y + 1.6, z: at.z + _right.z * (i - 1) * 1.2, vx: 0, vy: 0, vz: 0,
        ground: at.y - 5, life: 0.2, size0: 0.8, size1: 0.8, alpha: 1, spin: 0, spinRate: 0, glow: 0, glowFade: 0,
        r: i === 1 ? 6 : 0.9, g: i === 1 ? 1 : 0.3, b: i === 1 ? 6 : 0.3, solidLight: 1, drag: 0, gravity: 0, rise: 0,
        bounce: 0, count: 1, posJitter: 0, velJitter: 0, sizeJitter: 0,
      });
      this.gpu.spawn(groups[i], s);
    }
  }

  private puff(
    x: number, y: number, z: number, vx: number, vy: number, vz: number, ground: number,
    size0: number, size1: number, life: number, alpha: number, r: number, g: number, b: number, rise: number, count: number
  ): void {
    const s = this.s;
    s.x = x + (Math.random() - 0.5) * 0.22;
    s.y = y;
    s.z = z + (Math.random() - 0.5) * 0.22;
    s.vx = vx + (Math.random() - 0.5) * 1.2;
    s.vy = vy;
    s.vz = vz + (Math.random() - 0.5) * 1.2;
    s.ground = ground;
    s.life = life * 1.3;
    s.size0 = size0;
    s.size1 = size1 * 1.15;
    s.alpha = alpha;
    s.spin = Math.random() * Math.PI * 2;
    s.spinRate = (Math.random() - 0.5) * 1.2;
    s.glow = 0;
    s.glowFade = 0;
    s.r = r;
    s.g = g;
    s.b = b;
    s.solidLight = 1;
    s.drag = 2.2;
    s.gravity = 0;
    s.rise = rise;
    s.bounce = 0;
    s.count = count;
    s.posJitter = 0.25;
    s.velJitter = 0.5;
    s.sizeJitter = 0.35;
    this.gpu.spawn("soft", s);
  }

  dispose(): void {
    this.enabled = false;
    this.gpu.dispose();
  }
}
