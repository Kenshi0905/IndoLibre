// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';

const skid = new T.Color(0x090b0c);

// The ground contact pattern is evaluated in vehicle metres. The four small
// tyre shadows stay under their actual axle centres even on the Low preset.
function tyreShadow(axles: T.Vector4) {
  const shadow = new T.Mesh(new T.PlaneGeometry(3.4, 5.8), new T.ShaderMaterial({
    uniforms: { axles: { value: axles }, shade: { value: skid } },
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
    vertexShader: `varying vec2 p;
      void main(){
        p = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `varying vec2 p;
      uniform vec4 axles;
      uniform vec3 shade;
      void main(){
        vec2 q = abs(p);
        float halfTrack = p.y < 0. ? axles.y : axles.x;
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
  const front = model.getObjectByName('WHEEL_RF')!.position;
  const rear = model.getObjectByName('WHEEL_RR')!.position;
  const axles = new T.Vector4(Math.abs(front.x), Math.abs(rear.x), Math.abs(front.z), gt ? 0.34 : 0.26);
  model.traverse((part) => {
    if (!(part instanceof T.Mesh)) return;
    for (const mat of [part.material].flat()) {
      if (!(mat instanceof T.MeshStandardMaterial)) continue;
      if (mat.name === 'Carpaint' && mat instanceof T.MeshPhysicalMaterial) {
        mat.clearcoat = gt ? 0.47 : 0.36;
        mat.clearcoatRoughness = 0.19;
        mat.metalness = gt ? 0.26 : 0.21;
        mat.roughness = 0.32;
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
      if (mat.name === 'Window_Glass') {
        mat.roughness = 0.12;
        mat.envMapIntensity = 0.78;
      }
      if (mat.name === 'Headlight') fronts.add(mat);
      if (mat.name === 'Taillight') rears.add(mat);
    }
  });
  const nightRig = new T.Group();
  nightRig.name = 'Dipped beams';
  nightRig.visible = false;
  const tail: number[] = [];
  const tint: number[] = [];
  const beamY = gt ? 0.49 : 0.69;
  for (const side of [-1, 1]) {
    const x = side * (gt ? 0.62 : 0.52);
    const beam = new T.SpotLight(0xe4f0ff, 430, 43, 0.37, 0.75, 1.58);
    beam.position.set(x, beamY, gt ? 2.23 : 2.16);
    beam.target.position.set(x * 2, -0.25, 19);
    nightRig.add(beam, beam.target);
    tint.push(...beam.position.toArray());
    tail.push(side * (gt ? 0.56 : 0.47), gt ? 0.604 : 0.745, gt ? -2.121 : -2.271);
  }
  nightRig.add(haloes(tail, 0xff2414, 218), haloes(tint, 0xe4f0ff, 340));
  model.add(tyreShadow(axles), nightRig);
  return {
    get headlights() { return nightRig.visible && fronts.size > 0; },
    update(night: boolean, brake: number) {
      nightRig.visible = night;
      for (const light of fronts) light.emissiveIntensity = night ? 5 : 0.18;
      for (const light of rears) light.emissiveIntensity = brake > 0.04 ? 4.4 : night ? 1.85 : 0.18;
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
  mesh.add(glow);
  return glow;
}

/** Two nearest luminaires create real light pools with a fixed shader budget. */
export class StreetLighting {
  private readonly glow = new WeakMap<T.Mesh, T.Points>();
  private readonly light = [new T.PointLight(0xffc589, 0, 25), new T.PointLight(0xffc589, 0, 25)];
  private readonly p = new T.Vector3();

  constructor(scene: T.Scene) {
    for (const bulb of this.light) {
      bulb.visible = false;
      scene.add(bulb);
    }
  }

  update(night: boolean, props: Map<T.Object3D, number>, car: T.Vector3) {
    let first = 625, second = 625;
    const [a, b] = this.light;
    if (!night && !a.visible) return;
    a.visible = b.visible = night;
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
      mesh.updateWorldMatrix(true, false);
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
