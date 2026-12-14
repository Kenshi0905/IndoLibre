// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { base, dispose, glb, prepareCar, setPropDensity, updateNightSurfaces } from './scene-assets';
import { CitySky, sunlight, sunAt, type TimeOfDay } from './city-sky';
import { finishCar, StreetLighting } from './vehicle-lighting';
import type { DriveState } from './drive-protocol';
import type { WorldPlan } from './quality';
import { FloatingOrigin } from './geo-projection';

function garageSky() {
  return new T.Mesh(
    new T.SphereGeometry(2800, 48, 32),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      vertexShader: `varying vec3 ray;
    void main(){ray=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec3 ray;
    void main(){
      vec3 v=normalize(ray);
      float h=max(v.y,0.);
      vec3 horizon=vec3(.96,.39,.15);
      vec3 blue=vec3(.03,.095,.15);
      vec3 col=mix(horizon,blue,1.-exp(-h*6.5));
      vec3 sun=normalize(vec3(.22,.115,-1.));
      float d=length(v-sun);
      float size=.075;
      col+=vec3(1.,.58,.24)*(.27/(.3+5.*d)+3.*(1.-smoothstep(size,size+.001,d)));
      gl_FragColor=vec4(col,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
    }),
  );
}

function garageSet() {
  const g = new T.Group();
  const dark = new T.MeshStandardMaterial({ color: 0x17313a, roughness: 0.55, metalness: 0.28 });
  const plaster = new T.MeshStandardMaterial({ color: 0xb7b2a2 });
  const muted = new T.MeshBasicMaterial({ color: 0x394953, fog: false });
  const deck = new T.Mesh(new T.PlaneGeometry(240, 160), dark);
  deck.rotation.x = -Math.PI / 2;
  deck.receiveShadow = true;
  deck.position.y = -0.01;
  g.add(deck);
  const box = new T.BoxGeometry();
  function block(mat: T.Material, x: number, y: number, z: number, w: number, h: number, d: number) {
    const b = new T.Mesh(box, mat);
    b.scale.set(w, h, d);
    b.position.set(x, y, z);
    g.add(b);
    return b;
  }
  for (const z of [-2.1, -2.24, 1.95]) block(plaster, 0, 0, z, 40, 0.006, 0.055);
  for (let i = -12; i < 16; i++) block(plaster, 1.5 * i, 0, -3, 0.35, 0.008, 1).rotation.y = 0.65;
  // Silhouette of a long river crossing behind the paddock.
  for (let i = -14; i <= 14; i++) {
    const x = i * 6;
    block(muted, x, 1.8, -39, 0.52, 4.6, 1.4);
    block(muted, x, 4.1, -39, 6.12, 0.32, 2);
    block(muted, x, 4.78, -39, 0.06, 1.55, 0.06);
    const h = 2 + (((i + 15) * 31) % 13) * 0.23;
    block(muted, x * 1.6, h / 2, -62, 9, h, 5);
    block(muted, x * 1.6 + 1, h, -62, 3, h * 0.25, 4);
  }
  block(muted, 0, 4.59, -39, 200, 0.055, 0.08);
  for (const z of [-8, -8.4]) {
    block(dark, 0, 0.29, z, 60, 0.09, 0.12);
    block(dark, 0, 0.56, z, 60, 0.07, 0.12);
    for (let x = -20; x < 22; x += 2.5) block(dark, x, 0.3, z, 0.055, 0.65, 0.1);
  }
  return g;
}
export class WorldRenderer {
  readonly scene = new T.Scene();
  readonly camera = new T.PerspectiveCamera(50, 1, 0.08, 4200);
  readonly renderer: T.WebGLRenderer;
  readonly world = new T.Group();
  readonly origin = new FloatingOrigin();
  readonly props = new Map<T.Object3D, number>();
  private studio = garageSet();
  private sky = garageSky();
  private atmosphere: CitySky;
  private clock: TimeOfDay = 'noon';
  private preset: WorldPlan['quality'] = 'medium';
  private keyDirection = new T.Vector3(-19, 27, 12);
  private ambient = new T.HemisphereLight(0xe2f6ff, 0xeab995, 1.3);
  private streets = new StreetLighting(this.scene);
  private finish?: ReturnType<typeof finishCar>;
  private rig = new T.Group();
  private light = new T.DirectionalLight(0xffdfb7, 2.6);
  private env: T.WebGLRenderTarget;
  private fog = new T.FogExp2(0xd0d4cb, 0.00165);
  private spin?: (steer: number, angle: number, brake?: number) => void;
  brake = 0;
  private car?: T.Group;
  private modelAbort?: AbortController;
  private follow = new T.Vector3();
  private target = new T.Vector3();
  private driving = false;
  private w = 0;
  private h = 0;
  private previous = 0;
  private snap = true;
  private density = -1;
  private priorCount = -1;
  private canvas: HTMLCanvasElement;
  constructor(canvas: HTMLCanvasElement, touch: boolean) {
    this.canvas = canvas;
    const r = (this.renderer = new T.WebGLRenderer({
      canvas,
      antialias: !touch,
      powerPreference: 'high-performance',
    }));
    r.toneMapping = T.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.03;
    r.info.autoReset = false;
    r.shadowMap.type = T.PCFShadowMap;
    const pm = new T.PMREMGenerator(r);
    const room = new RoomEnvironment();
    this.env = pm.fromScene(room, 0.035);
    this.scene.environment = this.env.texture;
    this.scene.environmentIntensity = 0.55;
    room.dispose();
    pm.dispose();
    this.sky.renderOrder = -100;
    this.scene.add(
      this.rig,
      this.world,
      this.studio,
      this.sky,
      this.ambient,
      this.light,
      this.light.target,
    );
    this.light.castShadow = true;
    this.light.shadow.bias = -0.00022;
    this.light.shadow.normalBias = 0.022;
    Object.assign(this.light.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 0.5, far: 95 });
    this.light.shadow.camera.updateProjectionMatrix();
    this.atmosphere = new CitySky(this.scene, this.camera, r);
  }
  async setCar(id: 'liana' | 'lc-gt3') {
    this.modelAbort?.abort();
    this.modelAbort = new AbortController();
    const model = await glb(base + '/cars/' + id + '/model/' + id + '.glb', this.modelAbort.signal);
    this.spin = prepareCar(model);
    this.finish = finishCar(model, id);
    if (this.car) dispose(this.car);
    this.car = model;
    this.rig.add(model);
  }
  mode(drive: boolean) {
    this.driving = drive;
    this.studio.visible = !drive;
    this.world.visible = drive;
    this.sky.visible = !drive;
    this.scene.fog = drive ? this.fog : null;
    this.snap = true;
    this.rig.position.set(0, 0.015, 0);
    this.origin.offset = { x: 0, y: 0, z: 0 };
    this.world.position.set(0, 0, 0);
    this.spin?.(0, 0);
    this.density = -1;
    this.setTimeOfDay(this.clock);
  }
  setTimeOfDay(time: TimeOfDay) {
    this.clock = time;
    const day = sunlight[time], night = this.driving && time === 'night';
    this.atmosphere.setTime(time);
    this.light.color.setHex(this.driving ? day.sun : 0xffdfb7);
    this.light.intensity = this.driving ? day.energy : 2.6;
    this.ambient.color.setHex(this.driving ? day.sky : 0xe2f6ff);
    this.ambient.groundColor.setHex(this.driving ? day.bounce : 0xeab995);
    this.ambient.intensity = this.driving ? day.fill : 1.3;
    this.scene.environmentIntensity = this.driving ? day.ibl : 0.55;
    this.renderer.toneMappingExposure = this.driving ? day.exposure : 1.03;
    this.fog.color.setHex(day.fog);
    this.fog.density = day.haze;
    this.keyDirection.set(-19, 27, 12);
    if (this.driving && !night) this.keyDirection.copy(sunAt(time)).multiplyScalar(38);
    updateNightSurfaces(this.world, night);
    this.finish?.update(night, 0);
    this.streets.update(night, this.props, this.rig.position);
  }
  lightingReport() {
    let windows = 0, lamps = 0;
    if (this.clock === 'night') this.world.traverseVisible((obj) => {
      if (!(obj instanceof T.Mesh)) return;
      for (const m of [obj.material].flat()) {
        if (!m.userData.nightEmissive || !(m.emissiveIntensity > 0)) continue;
        if (/^Facade_/.test(obj.name)) windows++;
        if (/^Prop_\d_Light/.test(obj.name)) lamps++;
      }
    });
    return { timeOfDay: this.clock, sunElevation: sunlight[this.clock].elevation,
      physical: this.atmosphere.physical, preset: this.preset, clouds: this.atmosphere.clouds,
      headlights: !!this.finish?.headlights, windows, lamps };
  }
  /** Shift exactly once, before traffic, ghost and camera read the new frame.
   * Translate the smoothed camera too so a tile change cannot cause a snap. */
  rebase(pose: DriveState) {
    const old = this.origin.offset;
    if (!this.origin.update(pose)) return;
    this.camera.position.x += old.x - this.origin.offset.x;
    this.camera.position.z += old.z - this.origin.offset.z;
  }
  placement(pose: DriveState) {
    const o = this.origin.offset;
    return { x: o.x, z: o.z, errorM: Math.max(
      Math.hypot(this.rig.position.x + o.x - pose.x, this.rig.position.z + o.z - pose.z),
      Math.hypot(this.world.position.x + o.x, this.world.position.z + o.z),
    ) };
  }
  frame(t: number, plan: Readonly<WorldPlan>, pose: DriveState | undefined, view: number) {
    const r = this.renderer,
      c = this.camera,
      rig = this.rig;
    const w = this.canvas.clientWidth,
      h = this.canvas.clientHeight;
    if (!(w && h)) return;
    if (w !== this.w || h !== this.h || plan.pixelRatio !== r.getPixelRatio()) {
      r.setPixelRatio(plan.pixelRatio);
      r.setSize(w, h, false);
      this.atmosphere.resize(w, h);
      c.aspect = w / h;
      this.w = w;
      this.h = h;
    }
    r.shadowMap.enabled = plan.shadows !== 'off';
    const size = plan.shadows === 'full' ? 1024 : 512;
    if (this.light.shadow.mapSize.x !== size) {
      this.light.shadow.map?.dispose();
      this.light.shadow.map = null;
      this.light.shadow.mapSize.set(size, size);
    }
    const dt = Math.min(0.12, (t - this.previous) * 0.001);
    this.previous = t;
    if (this.driving) {
      if (!pose) return;
      const o = this.origin.offset;
      this.world.position.set(-o.x, 0, -o.z);
      rig.position.set(pose.x - o.x, pose.y + 0.012, pose.z - o.z);
      rig.quaternion.fromArray(pose.quaternion);
      this.spin?.(pose.steer, pose.wheelSpin, this.brake);
      this.finish?.update(this.clock === 'night', this.brake);
      const dx = Math.sin(pose.heading),
        dz = -Math.cos(pose.heading);
      const range = view === 1 ? -2.2 : view === 2 ? 11 : 6.7;
      const rise = view === 1 ? 0.97 : view === 2 ? 5 : 2.65;
      this.follow.set(-dx * range, rise, -dz * range).add(rig.position);
      c.position.lerp(
        this.follow,
        this.snap || view === 1 || c.position.distanceToSquared(this.follow) > 450 ? 1 : 1 - Math.exp(-dt * 15),
      );
      this.target.set(9 * dx, view === 1 ? 0.68 : 0.46, 9 * dz).add(rig.position);
      c.fov = (view === 1 ? 74 : 60) + Math.min(11, pose.speedKmh / 23);
      c.lookAt(this.target);
      this.snap = false;
      if (this.density !== plan.propDensity || this.priorCount !== this.props.size) {
        this.density = plan.propDensity;
        this.priorCount = this.props.size;
        setPropDensity(this.props, this.density);
      }
      this.streets.update(this.clock === 'night', this.props, rig.position);
    } else {
      const tall = w / h < 1.12;
      // Fixed horizon and a slow yaw reveal the front and one flank.
      rig.rotation.set(0, Math.PI - 0.94 + 0.13 * Math.sin(t * 0.00032), 0);
      c.fov = tall ? 46 : 39;
      const distance = tall ? Math.max(7, 6.55 / c.aspect) : Math.max(7.1, 11.6 / c.aspect);
      c.position.set(0, 1.42, distance);
      c.lookAt(0, tall ? -0.45 : 1.08, 0);
      rig.position.set(tall ? 0 : 0.123 * distance * c.aspect, 0.015, 0);
    }
    c.updateProjectionMatrix();
    this.sky.position.copy(c.position);
    this.light.target.position.copy(rig.position);
    this.light.position.copy(this.keyDirection).add(rig.position);
    this.preset = plan.quality;
    r.info.reset();
    this.atmosphere.render(this.driving, this.preset, t * 0.001, dt);
  }
  dispose() {
    this.modelAbort?.abort();
    this.atmosphere.dispose();
    dispose(this.scene);
    this.env.dispose();
    this.light.shadow.dispose();
    this.renderer.dispose();
  }
}
