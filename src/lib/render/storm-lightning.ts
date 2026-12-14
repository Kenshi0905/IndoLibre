import * as THREE from "three";
import { hash2, lightningAt, LIGHTNING, type LightningFlash } from "./lightning-schedule";
import type { SkyLightning } from "./golden-hour-environment";

/**
 * Ultra's lightning (the plan's `lightning`; WebGPU, visual only): what a flash does to the picture. The schedule
 * (lightning-schedule.ts) says when; here each flash
 *   - lifts the sky's fill light and the environment's light by `fill` and `env` times its level (the scene lit from
 *     above for a moment). Both are lights the session always has, so nothing recompiles; the environment's next
 *     setConditions sets them afresh (lightsReset), and the flash's share is added on top again
 *   - lights the clouds from inside (the physical sky's march; `inCloudM` above their base over the strike)
 *   - glows on the open sky toward the strike (the post chain's stage)
 *   - and, for `LIGHTNING.boltShare` of them, shows a bolt from the cloud base to the ground: a jagged ribbon of
 *     `segments` with up to `branches` side forks, `widthM` wide, `glow` times its level bright (it blooms), turned to
 *     the camera. It strikes `LIGHTNING.distanceM` away, within `spreadRad` either side of where the camera looked
 *     when the flash began (a flash behind the viewer still lights the sky and the scene)
 * No sound: there is no thunder asset, and none is added.
 */
const STORM = { fill: 1.1, env: 0.25, inCloudM: 450, segments: 26, branches: 3, widthM: 7, glow: 60, spreadRad: 1.1, cloudBaseM: 1400 } as const;

/** What the flash lights: the environment's lights and sky, the post chain's sky glow */
export interface StormTargets {
  fillLight: THREE.HemisphereLight;
  scene: THREE.Scene;
  setLightning(flash: SkyLightning | null): void;
  cloudBaseM: number | null;
  setSkyFlash?(level: number, toward: THREE.Vector3 | null): void;
}

/** The clock not moving for this long (ms) counts as stopped */
const STOPPED_MS = 250;
/** Where the idle bolt waits: beyond any camera's far plane */
const IDLE_Y = -1e5;
/** The most points a bolt's ribbons have (the main stroke and its forks of 9 each) */
const MAX_POINTS = STORM.segments + 1 + STORM.branches * 9 + 9;

export class StormLightning {
  readonly bolt: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private fillAdded = 0;
  private envAdded = 0;
  private flashId = -1;
  private readonly strike = new THREE.Vector3();
  private readonly toward = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly sky: SkyLightning = { position: new THREE.Vector3(), level: 0 };
  private readonly boltColor = new THREE.Color(0.8, 0.86, 1);
  private lit = false;
  /** The flash lit on the last frame, or null (`?profile`: the perf harness waits on it) */
  lastFlash: LightningFlash | null = null;
  /** `?profile` testing: a flash held lit in place of the schedule's (null: the schedule) */
  hold: LightningFlash | null = null;
  /** The clock last seen and when it last moved (a stopped clock, paused, lights nothing) */
  private lastTimeS = -1;
  private movedMs = 0;

  constructor(scene: THREE.Scene) {
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, side: THREE.DoubleSide });
    // Buffers of the largest bolt's size, rewritten in place for each new one (a geometry's buffers are never swapped
    // under the renderer). Drawn from the session's start, its pipeline built with the rest (no hitch on the first
    // strike), out past the far plane while no bolt shows
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX_POINTS * 2 * 3), 3));
    geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(MAX_POINTS * 6), 1));
    geometry.setDrawRange(0, 3);
    this.bolt = new THREE.Mesh(geometry, material);
    this.bolt.name = "LightningBolt";
    this.bolt.position.y = IDLE_Y;
    this.bolt.frustumCulled = false;
    this.bolt.matrixAutoUpdate = true;
    scene.add(this.bolt);
  }

  /** The environment set its lights again: the flash's share went with the old values */
  lightsReset(): void {
    this.fillAdded = 0;
    this.envAdded = 0;
  }

  /**
   * Each drawn frame. `on` false (the rung taken, not WebGPU Ultra) clears any flash; `seed` is the weather's
   * (sim/weather.ts) and `timeS` its clock in real seconds (the weather's clock over the session's time scale, so a
   * faster clock never strobes), `rain` its intensity. A clock that stopped moving (paused) lights nothing
   */
  update(on: boolean, seed: number, timeS: number, rain: number, camera: THREE.Camera, t: StormTargets): LightningFlash | null {
    const nowMs = performance.now();
    if (timeS !== this.lastTimeS) {
      this.lastTimeS = timeS;
      this.movedMs = nowMs;
    }
    const running = nowMs - this.movedMs < STOPPED_MS;
    const flash = on ? (this.hold ?? (running ? lightningAt(seed, timeS, rain) : null)) : null;
    this.lastFlash = flash;
    const level = flash?.level ?? 0;
    // the fill and the environment: the old share out, the new one in
    t.fillLight.intensity += STORM.fill * level - this.fillAdded;
    this.fillAdded = STORM.fill * level;
    t.scene.environmentIntensity += STORM.env * level - this.envAdded;
    this.envAdded = STORM.env * level;
    if (!flash) {
      if (this.lit) {
        this.lit = false;
        this.bolt.position.y = IDLE_Y;
        t.setLightning(null);
        t.setSkyFlash?.(0, null);
      }
      return null;
    }
    camera.getWorldPosition(this.camPos);
    const base = t.cloudBaseM ?? STORM.cloudBaseM;
    if (flash.id !== this.flashId) {
      // a new flash: where it strikes, from where the camera looks now
      this.flashId = flash.id;
      camera.getWorldDirection(this.look);
      const heading = Math.atan2(this.look.x, this.look.z) + (flash.bearing - 0.5) * 2 * STORM.spreadRad;
      const [d0, d1] = LIGHTNING.distanceM;
      const dist = d0 + (d1 - d0) * flash.reach;
      this.strike.set(this.camPos.x + Math.sin(heading) * dist, 0, this.camPos.z + Math.cos(heading) * dist);
      if (flash.bolt) this.buildBolt(flash.shape, Math.max(400, base));
    }
    this.lit = true;
    this.sky.position.set(this.strike.x, base + STORM.inCloudM, this.strike.z);
    this.sky.level = level;
    t.setLightning(this.sky);
    this.toward.set(this.strike.x - this.camPos.x, base - this.camPos.y, this.strike.z - this.camPos.z).normalize();
    t.setSkyFlash?.(level, this.toward);
    if (!flash.bolt) this.bolt.position.y = IDLE_Y;
    else {
      this.bolt.position.copy(this.strike);
      // the ribbon turned to the camera (about the vertical)
      this.bolt.rotation.set(0, Math.atan2(this.camPos.x - this.strike.x, this.camPos.z - this.strike.z), 0);
      this.bolt.material.color.copy(this.boltColor).multiplyScalar(STORM.glow * level);
    }
    return flash;
  }

  /** A jagged bolt from `topM` down to the ground (local: x across, y up), with a few forks; the shape from `shape` */
  private buildBolt(shape: number, topM: number): void {
    const positions: number[] = [];
    const indices: number[] = [];
    let k = 0;
    const rnd = () => hash2(shape, k++) - 0.5;
    const ribbon = (pts: THREE.Vector2[], width: number) => {
      const start = positions.length / 3;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(pts.length - 1, i + 1)];
        // across the line, in its plane
        const nx = -(b.y - a.y);
        const ny = b.x - a.x;
        const nl = Math.hypot(nx, ny) || 1;
        const w = (width * (1 - 0.6 * (i / pts.length))) / 2;
        positions.push(pts[i].x + (nx / nl) * w, pts[i].y + (ny / nl) * w, 0, pts[i].x - (nx / nl) * w, pts[i].y - (ny / nl) * w, 0);
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const v = start + i * 2;
        indices.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      }
    };
    const path = (from: THREE.Vector2, to: THREE.Vector2, n: number, jag: number) => {
      const pts = [from.clone()];
      for (let i = 1; i < n; i++) {
        const f = i / n;
        const p = from.clone().lerp(to, f);
        p.x += rnd() * jag * Math.sin(Math.PI * f) * 2 + rnd() * jag * 0.6;
        p.y += rnd() * jag * 0.4;
        pts.push(p);
      }
      pts.push(to.clone());
      return pts;
    };
    const main = path(new THREE.Vector2(0, topM), new THREE.Vector2(rnd() * topM * 0.3, 0), STORM.segments, topM * 0.06);
    ribbon(main, STORM.widthM);
    const forks = 1 + Math.floor((rnd() + 0.5) * STORM.branches);
    for (let f = 0; f < forks; f++) {
      const from = main[2 + Math.floor((rnd() + 0.5) * (main.length * 0.6))];
      const len = topM * (0.15 + (rnd() + 0.5) * 0.25);
      const to = new THREE.Vector2(from.x + rnd() * len * 1.4, Math.max(0, from.y - len));
      ribbon(path(from, to, 8, len * 0.12), STORM.widthM * 0.5);
    }
    const g = this.bolt.geometry;
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const index = g.getIndex()!;
    const nv = Math.min(positions.length, pos.array.length);
    (pos.array as Float32Array).set(positions.slice(0, nv));
    pos.needsUpdate = true;
    const ni = Math.min(indices.length, index.array.length);
    const maxVertex = nv / 3 - 1;
    const idx = index.array as Uint16Array;
    let used = 0;
    // whole triangles only, each within the vertices written
    for (let i = 0; i + 2 < ni; i += 3) {
      if (indices[i] > maxVertex || indices[i + 1] > maxVertex || indices[i + 2] > maxVertex) break;
      idx[used++] = indices[i];
      idx[used++] = indices[i + 1];
      idx[used++] = indices[i + 2];
    }
    index.needsUpdate = true;
    g.setDrawRange(0, used);
  }

  dispose(): void {
    this.bolt.removeFromParent();
    this.bolt.geometry.dispose();
    this.bolt.material.dispose();
  }
}
