// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { base, dispose, glb, prepareCar, setPropDensity, updateNightSurfaces, updateCityMaterials } from './scene-assets';
import { aerialDensity, CitySky, sunlight, sunAt, type TimeOfDay } from './city-sky';
import { finishCar, StreetLighting } from './vehicle-lighting';
import type { DriveState } from './drive-protocol';
import type { WorldPlan } from './quality';
import { FloatingOrigin } from './geo-projection';
import { loopPmremGgx } from '../render/pmrem-loops';
import { cityCockpit } from '../render/city-cockpit';
import { updatePlantRange } from './vegetation';

/** Map extent in metres and filter width in texels. Keep a crisp contact
 * edge on the vehicle even when the adaptive ladder shrinks the map. */
export function sunShadow(plan: Readonly<WorldPlan>, shared = false) {
  if (plan.shadows === 'off') return { size: 0, extent: 0, radius: 0 };
  if (plan.shadows === 'half') return { size: 512, extent: 18, radius: .95 };
  if (plan.quality !== 'high') return { size: shared ? 768 : 1024, extent: 25, radius: 1.2 };
  return plan.ultra
    ? { size: 3072, extent: 60, radius: 1.65 }
    : { size: shared ? 1280 : 2048, extent: 43, radius: 1.4 };
}

// Bound the HDR scene and AO buffers on integrated graphics. The CSS HUD
// stays at display resolution. Ultra keeps the unrestricted drawing size.
export function cityPixelRatio(plan: Readonly<WorldPlan>, shared:boolean, w:number, h:number) {
  if (!shared || plan.ultra || w*h<=0) return plan.pixelRatio;
  // On shared-memory GPUs the vehicle worker and GPU compete for
  // bandwidth. Give Medium a smaller HDR scene while keeping the HTML
  // instruments and navigation at native resolution. High stays at 720p.
  const budget = plan.quality === "high" ? 1280*720 : 1024*576;
  return Math.min(plan.pixelRatio, Math.sqrt(budget/(w*h)));
}

const up = new T.Vector3(0, 1, 0);
const shadowAxes = [new T.Vector3(), new T.Vector3()];
/** Quantize the moving shadow frustum in absolute light space. This keeps
 * metre coordinates stable even when the render origin moves by 500 m. */
export function snapShadowTarget(target: T.Vector3, direction: T.Vector3, step: number) {
  shadowAxes[0].crossVectors(up, direction).normalize();
  shadowAxes[1].crossVectors(direction, shadowAxes[0]).normalize();
  for (const axis of shadowAxes) {
    const projection = target.dot(axis);
    target.addScaledVector(axis, Math.round(projection / step) * step - projection);
  }
}

/** The GLBs are authored nose along +Z with the driver on the right.
 * prepareCar turns them 180 degrees in the -Z driving rig. Apply the
 * same transform to the eye, including road pitch and suspension roll. */
export function cockpitSeat(model: T.Group) {
  const cockpit = model.getObjectByName('CAR')?.userData.cameras?.cockpit;
  const [x, y, z] = cockpit?.pos ?? [-.35, 1.2, -.28];
  const eye = new T.Vector3(-x, y, -z);
  const pitch = T.MathUtils.degToRad(cockpit?.pitchDeg ?? -3);
  return (camera: T.PerspectiveCamera, rig: T.Group) => {
    camera.position.copy(eye).applyQuaternion(rig.quaternion).add(rig.position);
    camera.quaternion.copy(rig.quaternion);
    camera.rotateX(pitch);
    camera.fov = cockpit?.fov ?? 72;
  };
}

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

function studioLight(renderer: T.WebGLRenderer) {
  const pm = new T.PMREMGenerator(renderer);
  loopPmremGgx(pm);
  const room = new RoomEnvironment();
  try {
    return pm.fromScene(room, .035);
  } finally {
    room.dispose();
    pm.dispose();
  }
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
  get sharedMemory() { return this.atmosphere.postAA; }
  private clock: TimeOfDay = 'noon';
  private preset: WorldPlan['quality'] = 'medium';
  private plan?: Readonly<WorldPlan>;
  private keyDirection = new T.Vector3(-19, 27, 12);
  private ambient = new T.HemisphereLight(0xe2f6ff, 0xeab995, 1.3);
  private streets = new StreetLighting(this.scene);
  private finish?: ReturnType<typeof finishCar>;
  private rig = new T.Group();
  private light = new T.DirectionalLight(0xffdfb7, 2.6);
  private env: T.WebGLRenderTarget;
  private fog = new T.FogExp2(0xd0d4cb, 0.00165);
  private spin?: ReturnType<typeof prepareCar>;
  brake = 0;
  private car?: T.Group;
  private seat?: ReturnType<typeof cockpitSeat>;
  private cockpit?: ReturnType<typeof cityCockpit>;
  private previousView = 0;
  private modelAbort?: AbortController;
  private follow = new T.Vector3();
  private target = new T.Vector3();
  private tileBox = new T.Box3();
  private tileFrustum = new T.Frustum();
  private tileMatrix = new T.Matrix4();
  private shadowRefresh = -Infinity;
  private shadowCentre = new T.Vector3();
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
    // Three r187 removed PCFSoftShadowMap. Its hardware PCF path now uses
    // the per-light radius and a rotated Vogel disk for soft edges.
    r.shadowMap.type = T.PCFShadowMap;
    this.env = studioLight(r);
    this.scene.environment = this.env.texture;
    this.scene.environmentIntensity = 0.55;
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
    this.light.shadow.bias = -0.000095;
    this.light.shadow.normalBias = 0.022;
    Object.assign(this.light.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 0.5, far: 200 });
    this.light.shadow.camera.updateProjectionMatrix();
    this.atmosphere = new CitySky(this.scene, this.camera, r);
    canvas.addEventListener('webglcontextrestored', this.restoreLighting);
  }
  // GPU-generated data has no CPU image for Three to re-upload. Rebuild
  // the environment, atmosphere LUTs and post chain after Three restores.
  private readonly restoreLighting = () => {
    this.atmosphere.dispose();
    this.env.dispose();
    this.env = studioLight(this.renderer);
    this.scene.environment = this.env.texture;
    this.atmosphere = new CitySky(this.scene, this.camera, this.renderer);
    this.atmosphere.setTime(this.clock);
  };
  async setCar(id: 'liana' | 'lc-gt3') {
    this.modelAbort?.abort();
    this.modelAbort = new AbortController();
    const model = await glb(base + '/cars/' + id + '/model/' + id + '.glb', this.modelAbort.signal);
    this.spin = prepareCar(model);
    this.finish = finishCar(model, id);
    this.seat = cockpitSeat(model);
    this.cockpit = cityCockpit(model, id === 'lc-gt3');
    if (this.car) dispose(this.car);
    this.car = model;
    this.rig.add(model);
  }
  prepareSky(plan: Readonly<WorldPlan>, signal: AbortSignal) {
    return this.atmosphere.prepare(plan, signal);
  }
  compileCity() {
    return this.atmosphere.compileMaterials(this.world);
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
    this.cockpit?.(false);
    this.density = -1;
    this.setTimeOfDay(this.clock);
  }
  setTimeOfDay(time: TimeOfDay) {
    this.shadowRefresh = -Infinity;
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
    this.fog.density = aerialDensity(time, this.plan?.tileRadius ?? 3);
    this.keyDirection.set(-19, 27, 12);
    if (this.driving && !night) this.keyDirection.copy(sunAt(time));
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
      headlights: !!this.finish?.headlights, windows, lamps,
      ...this.atmosphere.report(), ultra: !!this.plan?.ultra,
      shadows: this.plan?.shadows ?? 'off', shadowSize: this.renderer.shadowMap.enabled ? this.light.shadow.mapSize.x : 0,
      fogDensity: this.fog.density, toneMapping: 'ACES', brakeLights: !!this.finish?.brakeLights };
  }

  private placeSun(t:number, plan: Readonly<WorldPlan>, pose?: DriveState) {
    const { size, extent, radius } = sunShadow(plan,this.atmosphere.postAA);
    const enabled = size > 0;
    this.renderer.shadowMap.enabled = enabled;
    const { shadow, target } = this.light;
    if ((!enabled && shadow.map) || (enabled && shadow.mapSize.x !== size)) {
      shadow.map?.dispose();
      shadow.map = null;
      if (enabled) shadow.mapSize.set(size, size);
    }
    if (enabled && shadow.camera.right !== extent) {
      Object.assign(shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent });
      shadow.camera.updateProjectionMatrix();
      shadow.radius = radius;
    }
    if (enabled && pose && this.driving) {
      const o = this.origin.offset;
      const lead = extent * .43;
      target.position.set(pose.x + lead * Math.sin(pose.heading), pose.y, pose.z - lead * Math.cos(pose.heading));
      snapShadowTarget(target.position, this.keyDirection, 2 * extent / size);
      target.position.x -= o.x;
      target.position.z -= o.z;
    } else target.position.copy(this.rig.position);
    this.light.position.copy(this.keyDirection).setLength(98).add(target.position);
    // Only one shadow render per displayed frame, even when bloom also
    // draws the scene. While stationary, refresh the swaying leaves at
    // 12 Hz. Motion, a new light direction or a new map forces an update.
    shadow.autoUpdate = false;
    if (enabled && (!shadow.map || !pose || pose.speedKmh>.1 ||
        this.shadowCentre.distanceToSquared(target.position)>.0004 || t-this.shadowRefresh>=1000/12)) {
      shadow.needsUpdate=true;
      this.shadowCentre.copy(target.position);
      this.shadowRefresh=t;
    }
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
    const ratio=cityPixelRatio(plan,this.driving && this.atmosphere.postAA,w,h);
    if (w !== this.w || h !== this.h || ratio !== r.getPixelRatio()) {
      r.setPixelRatio(ratio);
      r.setSize(w, h, false);
      this.atmosphere.resize(w, h);
      c.aspect = w / h;
      this.w = w;
      this.h = h;
    }
    this.plan = plan;
    const dt = Math.min(0.12, (t - this.previous) * 0.001);
    this.previous = t;
    if (this.driving) {
      if (!pose) return;
      const o = this.origin.offset;
      this.world.position.set(-o.x, 0, -o.z);
      rig.position.set(pose.x - o.x, pose.y, pose.z - o.z);
      rig.quaternion.fromArray(pose.quaternion);
      this.spin?.(pose.steer, pose.wheelSpin, this.brake, pose.wheels);
      this.cockpit?.(view === 1, pose.rpm, pose.speedKmh);
      const reduced = plan.quality === 'low' || plan.lodBias > 0;
      this.finish?.update(this.clock === 'night', this.brake, reduced, pose.gear < 0, pose.wheels);
      if (view === 1 && this.seat) {
        this.seat(c, rig);
      } else {
        const dx = Math.sin(pose.heading), dz = -Math.cos(pose.heading);
        const range = view === 2 ? 11 : 6.7, rise = view === 2 ? 5 : 2.65;
        this.follow.set(-dx * range, rise, -dz * range).add(rig.position);
        // Switching out of the cabin must not fly through the rear glass.
        const cut = this.snap || this.previousView !== view || c.position.distanceToSquared(this.follow) > 450;
        c.position.lerp(this.follow, cut ? 1 : 1 - Math.exp(-dt * 15));
        this.target.set(9 * dx, .46, 9 * dz).add(rig.position);
        c.fov = 60 + Math.min(11, pose.speedKmh / 23);
        c.lookAt(this.target);
      }
      this.previousView = view;
      this.snap = false;
      if (this.density !== plan.propDensity || this.priorCount !== this.props.size) {
        this.density = plan.propDensity;
        this.priorCount = this.props.size;
        setPropDensity(this.props, this.density);
      }
      this.streets.update(this.clock === 'night', this.props, rig.position, !reduced);
      updatePlantRange(this.props,pose.x,pose.z);
      const haze = aerialDensity(this.clock, plan.tileRadius);
      this.fog.density = Math.max(haze, T.MathUtils.damp(this.fog.density, haze, 3, dt));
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
    if(this.driving && pose) {
      // A group test also avoids submitting meshes with loose bounding
      // spheres behind the camera. Keep nearby shadow casters on both sides.
      c.updateMatrixWorld();
      this.tileFrustum.setFromProjectionMatrix(this.tileMatrix.multiplyMatrices(c.projectionMatrix,c.matrixWorldInverse));
      const limit=2.16/this.fog.density;
      for (const tile of this.world.children) {
        if(!tile.userData.cityTile) continue;
        const x=tile.position.x+this.world.position.x, z=tile.position.z+this.world.position.z;
        this.tileBox.min.set(x-24,-130,z-24);
        this.tileBox.max.set(x+524,200,z+524);
        const distance=this.tileBox.distanceToPoint(c.position);
        tile.visible=distance<200 || (distance<limit && this.tileFrustum.intersectsBox(this.tileBox));
        if(tile.visible) tile.userData.streetRange?.(c.position.x-x,c.position.z-z);
      }
    }
    this.sky.position.copy(c.position);
    this.placeSun(t,plan, pose);
    this.preset = plan.quality;
    r.info.reset();
    updateCityMaterials(t * .001, plan);
    this.atmosphere.render(this.driving, plan, t * 0.001, dt);
  }
  /** Requested by diagnostics only. Include visible car, vegetation, and
   * city geometry, including textures sampled by the batch shaders. */
  inspectMaterials() {
    const black: string[] = [], missing: string[] = [];
    const frustum = new T.Frustum().setFromProjectionMatrix(new T.Matrix4()
      .multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    let checked = 0;
    for (const group of [this.world, this.rig]) group.traverseVisible(obj => {
      if (!(obj instanceof T.Mesh) || !obj.layers.test(this.camera.layers) ||
          (obj.frustumCulled && !frustum.intersectsObject(obj))) return;
      for (const mat of [obj.material].flat()) {
        if (!mat.visible || !(mat.color instanceof T.Color)) continue;
        checked++;
        const key = obj.name + '/' + mat.name;
        if (Math.max(mat.color.r, mat.color.g, mat.color.b) <= .000001) black.push(key);
        if (mat.vertexColors) {
          const attr = obj.geometry.getAttribute('color');
          if (!attr) missing.push(key + ': palette');
          else if (!attr.array.some((value: number) => value > 0)) black.push(key + ': palette');
        }
        for (const tx of [mat.map, mat.normalMap, mat.emissiveMap, mat.roughnessMap, ...(mat.userData.detailMaps ?? [])]) {
          if (!tx) continue;
          if (!tx.image?.width || !tx.image?.height || (tx.name.startsWith('Cuttack/') && tx.image.width === 1))
            missing.push(key + '/' + tx.name);
        }
      }
    });
    return { checked, black, missing };
  }
  dispose() {
    this.modelAbort?.abort();
    this.canvas.removeEventListener('webglcontextrestored', this.restoreLighting);
    this.atmosphere.dispose();
    dispose(this.scene);
    this.env.dispose();
    this.light.shadow.dispose();
    this.renderer.dispose();
  }
}
