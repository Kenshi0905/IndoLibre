// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import { toPhysical } from '../render/to-physical';
import type { WheelPoses } from './drive-protocol';

const skid = new T.Color(0x090b0c);

// The ground contact pattern is evaluated in vehicle metres. The four small
// tyre shadows stay under their actual axle centres even on the Low preset.
function tyreShadow(axles: T.Vector4) {
  const shadow = new T.Mesh(new T.PlaneGeometry(3.4, 5.8), new T.ShaderMaterial({
    uniforms: { axles: { value: axles }, shade: { value: skid }, road: { value: new T.Vector3() } },
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
    vertexShader: `varying vec2 p;
      uniform vec3 road;
      void main(){
        p = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, dot(road, vec3(p, 1.)), 1.);
      }`,
    fragmentShader: `varying vec2 p;
      uniform vec4 axles;
      uniform vec3 shade;
      void main(){
        vec2 q = abs(p);
        float halfTrack = p.y < 0. ? axles.x : axles.y;
        vec2 tyre = (q - vec2(halfTrack, axles.z)) / vec2(axles.w, 0.54);
        float footprint = exp(-2.2 * dot(tyre, tyre));
        vec2 halo = q / vec2(halfTrack + .67, 2.73);
        halo *= halo;
        float underside = .74*(1.-smoothstep(.043,1.,dot(halo,halo)));
        gl_FragColor = vec4(shade, mix(underside,.97,footprint));
        #include <colorspace_fragment>
      }`,
  }));
  shadow.name = 'Tyre ground contact';
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.026;
  return shadow;
}

// Small additive glow sprites, batched per light mesh. Depth testing keeps
// lamps behind buildings and the tail lights behind the car when facing it.
function haloes(positions: number[], color: number, diameter: number) {
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  const lights = new T.Points(geometry, new T.ShaderMaterial({
    uniforms: { tint: { value: new T.Color(color) }, diameter: { value: diameter } },
    transparent: true, blending: T.AdditiveBlending, depthWrite: false,
    vertexShader: `uniform float diameter;
      void main(){
        vec4 v = modelViewMatrix * vec4(position,1.);
        gl_Position = projectionMatrix * v;
        gl_PointSize = clamp(diameter / max(0.1,-v.z), 1.6, 64.);
      }`,
    fragmentShader: `uniform vec3 tint;
      void main() {
        vec2 p = gl_PointCoord * 2. - 1.;
        float r = dot(p,p);
        gl_FragColor = vec4(tint, exp(-r*7.)*.27 + exp(-r*85.)*.72);
        #include <colorspace_fragment>
      }`,
  }));
  lights.name = 'Optical glow';
  return lights;
}

export function finishCar(model: T.Group, id: 'liana' | 'lc-gt3') {
  const gt = id === 'lc-gt3';
  const fronts = new Set<T.MeshStandardMaterial>(), rears = new Set<T.MeshStandardMaterial>();
  const physical = new Map<T.Material, T.MeshPhysicalMaterial>();
  function upgrade(mat: T.Material) {
    if (!(mat instanceof T.MeshStandardMaterial) || mat instanceof T.MeshPhysicalMaterial ||
        (mat.name !== 'Window_Glass' && mat.name !== 'Carpaint')) return mat;
    if (!physical.has(mat)) physical.set(mat, toPhysical(mat));
    return physical.get(mat)!;
  }
  const front = model.getObjectByName('WHEEL_RF')!.position;
  const rear = model.getObjectByName('WHEEL_RR')!.position;
  const axles = new T.Vector4(Math.abs(front.x), Math.abs(rear.x), Math.abs(front.z), gt ? 0.34 : 0.26);
  model.traverse((part) => {
    if (!(part instanceof T.Mesh)) return;
    part.material = Array.isArray(part.material) ? part.material.map(upgrade) : upgrade(part.material);
    for (const mat of [part.material].flat()) {
      if (!(mat instanceof T.MeshStandardMaterial)) continue;
      if (mat.name === 'Carpaint' && mat instanceof T.MeshPhysicalMaterial) {
        mat.clearcoat = gt ? 0.67 : 0.58;
        mat.clearcoatRoughness = 0.14;
        mat.metalness = gt ? 0.26 : 0.21;
        mat.roughness = 0.29;
        // The underside of each arch receives little skylight. Apply a
        // soft ambient occlusion falloff in the baked body coordinate frame.
        const p = part.geometry.getAttribute('position');
        const c = new Float32Array(p.count * 3);
        for (let i = 0; i < p.count; i++) {
          const hub = p.getZ(i) < 0 ? rear : front;
          const radial = Math.hypot(p.getZ(i) - hub.z, p.getY(i) - hub.y);
          const outer = T.MathUtils.smoothstep(Math.abs(p.getX(i)), axles.x - 0.26, axles.x);
          const ao = 1 - 0.37 * outer * (1 - T.MathUtils.smoothstep(radial, hub.y, hub.y + 0.23));
          c.fill(ao, i * 3, i * 3 + 3);
        }
        part.geometry.setAttribute('color', new T.BufferAttribute(c, 3));
        mat.vertexColors = true;
        mat.needsUpdate = true;
      }
      if (mat.name === 'Window_Glass' && mat instanceof T.MeshPhysicalMaterial) {
        // Preserve the glTF tint and opacity. A dielectric Fresnel lobe
        // reflects the sky at grazing angles without a transmission pass.
        mat.metalness = 0;
        mat.ior = 1.49;
        mat.roughness = 0.075;
        mat.envMapIntensity = 1.1;
        mat.depthWrite = !mat.transparent;
      }
      if (mat.name === 'Brake_Disc') {
        mat.metalness = .86;
        mat.roughness = .34;
      }
      if (mat.name === 'Rim_Alloy') {
        mat.metalness = .76;
        mat.roughness = .24;
      }
      if (mat.name === 'Headlight' || mat.name === 'Taillight') part.layers.enable(13);
      if (mat.name === 'Headlight') fronts.add(mat);
      if (mat.name === 'Taillight') rears.add(mat);
    }
  });
  const nightRig = new T.Group();
  nightRig.name = 'Dipped beams';
  nightRig.visible = false;
  const tail: number[] = [];
  const tint: number[] = [];
  const beams: T.SpotLight[] = [];
  const beamY = gt ? 0.49 : 0.69;
  const offset = gt ? 0.62 : 0.52;
  for (const side of [-1, 1]) {
    const x = side * offset;
    const beam = new T.SpotLight(0xe4f0ff, 430, 43, 0.37, 0.75, 1.58);
    beam.position.set(x, beamY, gt ? 2.23 : 2.16);
    beam.target.position.set(x * 2, -0.25, 19);
    nightRig.add(beam, beam.target);
    beams.push(beam);
    tint.push(...beam.position.toArray());
    tail.push(side * (gt ? 0.56 : 0.47), gt ? 0.604 : 0.745, gt ? -2.121 : -2.271);
  }
  nightRig.add(haloes(tail, 0xff2414, 218), haloes(tint, 0xe4f0ff, 340));
  const shadow = tyreShadow(axles);
  const road = shadow.material.uniforms.road.value as T.Vector3;
  // Match the central GT lens and the two silver inserts in the road car's
  // lamp clusters. No extra light source or draw calls in forward gear.
  const reverse = new T.Group();
  reverse.name = 'Reverse lamps';
  const lens = new T.PlaneGeometry(gt ? .122 : .105, gt ? .027 : .047);
  const white = new T.MeshBasicMaterial({ color: 0xe8f6ff, toneMapped: false });
  for (const x of gt ? [0] : [-.591, .591]) {
    const lamp = new T.Mesh(lens, white);
    lamp.rotation.y = Math.PI;
    lamp.position.set(x, gt ? .587 : .699, gt ? -2.098 : -2.246);
    lamp.layers.enable(13);
    reverse.add(lamp);
  }
  reverse.visible = false;
  model.add(shadow, nightRig, reverse);
  let braking = false;
  return {
    get headlights() { return nightRig.visible && fronts.size > 0; },
    get brakeLights() { return braking && rears.size > 0; },
    update(night: boolean, brake: number, reduced = false, backing = false, wheels?: WheelPoses) {
      reverse.visible = backing;
      if (wheels) {
        // Fit a local road plane to four tyre heights. The shadow plane's
        // second axis points towards the rear after its -90° X rotation.
        const rf = wheels[0][2], lf = wheels[1][2], rr = wheels[2][2], lr = wheels[3][2];
        road.set(((lf - rf) / axles.x + (lr - rr) / axles.y) / 4,
          (rr + lr - rf - lf) / (4 * axles.z), (rf + lf + rr + lr) / 4);
      } else road.set(0, 0, 0);
      nightRig.visible = night;
      if (night) {
        // One wider beam on mobile. Keep both lenses illuminated.
        beams[1].visible = !reduced;
        beams[0].position.x = reduced ? 0 : -offset;
        beams[0].target.position.x = 2 * beams[0].position.x;
        beams[0].angle = reduced ? .43 : .37;
        beams[0].intensity = reduced ? 680 : 430;
      }
      braking = brake > .04;
      for (const light of fronts) light.emissiveIntensity = night ? 5 : 0.18;
      const intensity = braking ? 6 + 2 * Math.min(1, brake) : night ? 1.85 : .18;
      for (const light of rears) light.emissiveIntensity = intensity;
    },
  };
}

// Extract the centre of each emitted lamp face once, then keep its halo
// parented to the same LOD group so density and unload stay in sync.
function lampCentres(mesh: T.Mesh) {
  const attr = mesh.geometry.getAttribute('position');
  const index = mesh.geometry.index;
  const centres: number[] = [];
  const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3();
  const seen = new Set<string>();
  for (let i = 0; i + 2 < (index?.count ?? attr.count); i += 3) {
    a.fromBufferAttribute(attr, index ? index.getX(i) : i);
    b.fromBufferAttribute(attr, index ? index.getX(i + 1) : i + 1);
    c.fromBufferAttribute(attr, index ? index.getX(i + 2) : i + 2);
    // Both triangles of the rectangular lens share their longest edge.
    // Its midpoint gives a single light, independent of meshopt's ordering.
    const ab = a.distanceToSquared(b), bc = b.distanceToSquared(c), ca = c.distanceToSquared(a);
    if (bc > ab && bc > ca) a.addVectors(b, c);
    else a.add(ca > ab ? c : b);
    a.multiplyScalar(0.5);
    const key = a.toArray().join('/');
    if (seen.has(key)) continue;
    seen.add(key);
    centres.push(a.x, a.y - 0.04, a.z);
  }
  const glow = haloes(centres, 0xffbe6f, 1160);
  glow.geometry.computeBoundingSphere();
  mesh.add(glow);
  return glow;
}

/** Two nearest luminaires create real light pools with a fixed shader budget. */
export class StreetLighting {
  private readonly glow = new WeakMap<T.Mesh, T.Points>();
  private readonly light = [new T.PointLight(0xffc589, 0, 25), new T.PointLight(0xffc589, 0, 25)];
  private readonly p = new T.Vector3();
  private readonly bounds = new T.Sphere();
  private active = false;

  constructor(scene: T.Scene) {
    for (const bulb of this.light) {
      bulb.visible = false;
      scene.add(bulb);
    }
  }

  update(night: boolean, props: Map<T.Object3D, number>, car: T.Vector3, pools = true) {
    let first = 625, second = 625;
    const [a, b] = this.light;
    if (!night && !this.active) return;
    this.active = night;
    a.visible = b.visible = night && pools;
    for (const mesh of props.keys()) {
      if (!(mesh instanceof T.Mesh) || !/^Prop_\d_Light/.test(mesh.name)) continue;
      let sprites = this.glow.get(mesh);
      if (!night) {
        if (sprites) sprites.visible = false;
        continue;
      }
      if (!mesh.visible) continue;
      if (!sprites) {
        sprites = lampCentres(mesh);
        this.glow.set(mesh, sprites);
      }
      sprites.visible = true;
      if (!pools) continue;
      mesh.updateWorldMatrix(true, false);
      this.bounds.copy(sprites.geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld);
      if (this.bounds.distanceToPoint(car) > 25) continue;
      const attr = sprites.geometry.getAttribute('position');
      for (let i = 0; i < attr.count; i++) {
        this.p.fromBufferAttribute(attr, i).applyMatrix4(mesh.matrixWorld);
        const d = this.p.distanceToSquared(car);
        if (d >= second) continue;
        if (d < first) {
          second = first;
          b.position.copy(a.position);
          first = d;
          a.position.copy(this.p);
        } else {
          second = d;
          b.position.copy(this.p);
        }
      }
    }
    a.intensity = 185 * (1 - T.MathUtils.smoothstep(first, 260, 625));
    b.intensity = 185 * (1 - T.MathUtils.smoothstep(second, 260, 625));
  }
}
