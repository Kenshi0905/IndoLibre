// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';

type Kind = 'tree' | 'shrub' | 'palm';
// Authored by the tile compiler, in tile-local metres. Never move a surveyed
// centre or enlarge its collision-tested crown to introduce visual variety.
type Plant = [number, number, number, number, number, Kind, number, string?, number?];
const models = new Map<string, { geometry: T.BufferGeometry; material: T.MeshStandardMaterial; users: number }>();

/** Normalized to a unit cylinder centred on the trunk. The crown, secondary
 * limbs and fronds are all inside the compiler's tested footprint. */
function model(kind: Kind, far: boolean) {
  const vertices: number[] = [], colors: number[] = [];
  const bark = new T.Color(0x795339), green = new T.Color(0x5e8538);
  const p = new T.Vector3(), axis = new T.Vector3(0, 1, 0);
  function vertex(pos: T.Vector3, color: T.Color, value: number) {
    vertices.push(pos.x, pos.y, pos.z);
    colors.push(color.r * value, color.g * value, color.b * value);
  }
  const stem = new T.CylinderGeometry(0.035, 0.066, 1, far ? 4 : 6, 1, true);
  const foliage = new T.IcosahedronGeometry(1, 0);

  function limb(from: T.Vector3, to: T.Vector3, thickness: number) {
    const direction = to.clone().sub(from);
    const size = direction.length();
    const rotation = new T.Quaternion().setFromUnitVectors(axis, direction.normalize());
    const mid = from.clone().lerp(to, 0.5);
    const points = stem.getAttribute('position');
    for (const i of stem.index!.array) {
      p.fromBufferAttribute(points, i);
      p.set(p.x * thickness, p.y * size, p.z * thickness).applyQuaternion(rotation).add(mid);
      vertex(p, bark, 0.76 + 0.24 * p.y);
    }
  }
  function crown(x: number, y: number, z: number, r: number, h: number, tone: number) {
    const points = foliage.getAttribute('position');
    for (let i = 0; i < points.count; i++) {
      p.fromBufferAttribute(points, i);
      const variation = tone * (0.76 + p.y * 0.28 + 0.26 * y + 0.11 * p.x);
      p.set(x + r * p.x, y + h * p.y, z + r * p.z);
      vertex(p, green, variation);
    }
  }

  if (kind === 'palm') {
    limb(new T.Vector3(0, -0.035, 0), new T.Vector3(0, 0.84, 0), 0.74);
    if (far) crown(0, 0.82, 0, 0.95, 0.18, 1.1);
    else for (let i = 0; i < 10; ++i) {
      const angle = i * Math.PI / 5, x = Math.cos(angle), z = Math.sin(angle);
      const high = i % 2 === 0;
      const end = high ? 0.8 : 0.98, arch = high ? 1 : 0.87;
      const a = new T.Vector3(0, 0.82, 0);
      const b = new T.Vector3(0.45*x - 0.17*z, arch - 0.045, 0.45*z + 0.17*x);
      const c = new T.Vector3(x*end, high ? 0.89 : 0.65, z*end);
      const d = new T.Vector3(0.45*x + 0.17*z, arch - 0.045, 0.45*z - 0.17*x);
      const ridge = new T.Vector3(0.45*x, arch, 0.45*z);
      for (const point of [a,b,ridge, b,c,ridge, c,d,ridge, d,a,ridge])
        vertex(point, green, point === ridge ? 1.3 : high ? 0.97 : 0.72);
    }
  } else {
    const shrub = kind === 'shrub';
    if (!shrub) limb(new T.Vector3(0, -0.05, 0), new T.Vector3(0, 0.67, 0), 1);
    if (far) crown(0, shrub ? 0.46 : 0.66, 0, 1, shrub ? 0.5 : 0.34, 1);
    else {
      // Staggered lobes break up the skyline. AO darkens the lower leaves.
      crown(0.06, shrub ? 0.55 : 0.77, -0.03, 0.74, shrub ? 0.45 : 0.23, 1.15);
      const n = shrub ? 3 : 5;
      for (let i = 0; i < n; i++) {
        const a = i * 2 * Math.PI/n;
        const offset = i%2 ? 0.44 : 0.5;
        const x = Math.cos(a)*offset, z = Math.sin(a)*offset;
        const y = (shrub ? 0.31 : 0.56) + (i % 3)*0.05;
        if (!shrub) limb(new T.Vector3(0, 0.32, 0), new T.Vector3(x, y, z), 0.46);
        crown(x, y, z, 0.99 - offset, shrub ? 0.39 : 0.20, 0.8 + 0.09 * (i%4));
      }
    }
  }
  stem.dispose();
  foliage.dispose();
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const material = new T.MeshStandardMaterial({
    roughness: 0.95, vertexColors: true, side: kind === 'palm' ? T.DoubleSide : T.FrontSide,
  });
  material.name = 'Foliage_' + kind;
  return { geometry, material, users: 0 };
}

// Hash only for ordering and tint. Quality changes expose a stable subset
// across the entire polygon, rather than clear-cutting one side of the tile.
function rank(plant: Plant) {
  let n = plant[6] >>> 0;
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function instances(kind: Kind, plants: Plant[], far: boolean) {
  const key = kind + (far ? '_far' : '_near');
  let source = models.get(key);
  if (!source) {
    source = model(kind, far);
    models.set(key, source);
  }
  source.users++;
  const mesh = new T.InstancedMesh(source.geometry, source.material, plants.length);
  mesh.name = 'Vegetation_' + key;
  mesh.userData.vegetationKind = kind;
  mesh.userData.vegetationCount = plants.length;
  mesh.userData.pinnedCount = plants.filter(row => row[8]).length;
  mesh.castShadow = !far;
  mesh.receiveShadow = true;
  plants.sort((a,b) => ((b[8] ?? 0) - (a[8] ?? 0)) || (rank(a) - rank(b)));
  const matrix = new T.Matrix4(), scale = new T.Vector3(), tint = new T.Color();
  for (let i = 0; i < plants.length; ++i) {
    const plant = plants[i];
    const [x,y,z,height,radius] = plant;
    const phase = rank(plant);
    matrix.makeRotationY(phase * 2 * Math.PI).scale(scale.set(radius, height, radius)).setPosition(x,y,z);
    mesh.setMatrixAt(i, matrix);
    const hue = (phase * 171) % 1, exposure = 0.77 + ((phase * 73) % 1) * 0.55;
    tint.setRGB(0.67 + 0.74 * hue, 1.02 - 0.11 * hue, 1.3 - 0.56 * hue).multiplyScalar(exposure);
    mesh.setColorAt(i, tint);
  }
  // Compute once at full density. A later increase in .count must never leave
  // the new plants out of the mesh's frustum bounds.
  mesh.computeBoundingSphere();
  function release() {
    mesh.removeEventListener('dispose', release);
    if (source && --source.users === 0) {
      models.delete(key);
      source.geometry.dispose();
      source.material.dispose();
    }
  }
  mesh.addEventListener('dispose', release);
  return mesh;
}

export function plantVegetation(root: T.Object3D, far: boolean) {
  const rows: Plant[] | undefined = root.userData.vegetation;
  if (!rows?.length) return;
  const batches = new Map<Kind, Plant[]>();
  for (const row of rows) {
    const kind = row[5] === 'shrub' || row[5] === 'palm' ? row[5] : 'tree';
    const batch = batches.get(kind) ?? [];
    batch.push(row);
    batches.set(kind, batch);
  }
  for (const [kind, plants] of batches) root.add(instances(kind, plants, far));
  // Keep the compact GPU attributes only once this tile is ready to render.
  delete root.userData.vegetation;
}
