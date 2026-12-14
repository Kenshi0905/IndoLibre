// SPDX-License-Identifier: AGPL-3.0-or-later
import { Matrix4, Vector3, type Mesh, type Object3D } from 'three';
import type { ColliderTile, RoadLayer } from './drive-protocol';

const SIZE = 500;
const FOOTPRINT = 4; // Must cover SpatialChunkColliderRegistry.covers().
type Tag = Omit<RoadLayer, 'triangles'>;
type Layer = Tag & { triangles: number[] };
type Bucket = { x: number; z: number; id: string; walls: number[]; roads: Map<string, Layer> };

/** Clip before subtracting the tile origin so both sides use the same edge interpolation. */
function clip(poly: Vector3[], axis: 'x' | 'z', edge: number, sign: 1 | -1): Vector3[] {
  const out: Vector3[] = [];
  let a = poly.at(-1)!;
  for (const b of poly) {
    const da = sign * (a[axis] - edge),
      db = sign * (b[axis] - edge);
    if (da * db < 0) {
      const p = a.clone().lerp(b, da / (da - db));
      p[axis] = edge;
      out.push(p);
    }
    if (db >= 0) out.push(b);
    a = b;
  }
  return out;
}

function append(bucket: Bucket, a: Vector3, b: Vector3, c: Vector3, tag?: Tag) {
  const { x, z } = bucket;
  let poly = clip([a, b, c], 'x', x, 1);
  poly = clip(poly, 'x', x + SIZE, -1);
  poly = clip(poly, 'z', z, 1);
  poly = clip(poly, 'z', z + SIZE, -1);
  if (poly.length < 3) return;
  // A wall exactly on a seam belongs to only one chunk. Both neighbouring
  // chunks participate in wall queries, so duplicating it doubles the impulse.
  if (poly.every((p) => p.x === x + SIZE) || poly.every((p) => p.z === z + SIZE)) return;
  let dst = bucket.walls;
  if (tag) {
    const key = [tag.structural, tag.surface, tag.grip].join('/');
    let layer = bucket.roads.get(key);
    if (!layer) {
      layer = { ...tag, triangles: [] };
      bucket.roads.set(key, layer);
    }
    dst = layer.triangles;
  }
  // A sliver left by clipping at a corner can collapse when the worker's
  // Float32Array rounds local positions. Test the exact transmitted geometry.
  const local = poly.map((p) => new Vector3(Math.fround(p.x-x), Math.fround(p.y), Math.fround(p.z-z)));
  const p = local[0];
  for (let i = 2; i < poly.length; i++) {
    const q = local[i - 1], r = local[i];
    // Roads need a nonzero XZ footprint. Vertical wall triangles need 3D area.
    const normal = q.clone().sub(p).cross(r.clone().sub(p));
    if (tag ? normal.y === 0 : normal.lengthSq() === 0) continue;
    dst.push(p.x, p.y, p.z, q.x, q.y, q.z, r.x, r.y, r.z);
  }
}

function transform(obj: Object3D, parent: Matrix4): Matrix4 {
  if (!obj.matrixWorldAutoUpdate) return obj.matrixWorld;
  const local = obj.matrixAutoUpdate ? new Matrix4().compose(obj.position, obj.quaternion, obj.scale) : obj.matrix;
  return new Matrix4().multiplyMatrices(parent, local);
}

/**
 * Split an already loaded circuit for the portable time-trial worker.
 * Never changes the scene, discards its index buffers, or rewrites the
 * native circuit. Each returned typed array may be transferred independently.
 */
export function circuitChunks(root: Object3D): ColliderTile[] {
  const tiles = new Map<string, Bucket>();
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();

  function collect(mesh: Mesh, world: Matrix4, tag?: Tag) {
    const positions = mesh.geometry.getAttribute('position');
    if (!positions) return;
    const index = mesh.geometry.index;
    const count = index ? index.count : positions.count;
    if (count % 3 !== 0) throw new Error('Incomplete circuit triangle in ' + mesh.name);
    const read = (v: Vector3, i: number) =>
      v.fromBufferAttribute(positions, index ? index.getX(i) : i).applyMatrix4(world);
    for (let i = 0; i < count; i += 3) {
      read(a, i);
      read(b, i + 1);
      read(c, i + 2);
      if (!Number.isFinite(a.x + a.y + a.z + b.x + b.y + b.z + c.x + c.y + c.z))
        throw new Error('Non-finite circuit vertex in ' + mesh.name);
      const minX = Math.floor((Math.min(a.x, b.x, c.x) - FOOTPRINT) / SIZE);
      const minZ = Math.floor((Math.min(a.z, b.z, c.z) - FOOTPRINT) / SIZE);
      const maxX = Math.floor((Math.max(a.x, b.x, c.x) + FOOTPRINT) / SIZE);
      const maxZ = Math.floor((Math.max(a.z, b.z, c.z) + FOOTPRINT) / SIZE);
      for (let tx = minX; tx <= maxX; tx++) {
        for (let tz = minZ; tz <= maxZ; tz++) {
          const id = 'tile_' + tx + '_' + tz;
          let tile = tiles.get(id);
          if (!tile) {
            // Empty neighbours are deliberate. An unrepresented outer edge
            // would otherwise pause the car before its wheel reached a wall.
            tile = { id, x: tx * SIZE, z: tz * SIZE, roads: new Map(), walls: [] };
            tiles.set(id, tile);
          }
          append(tile, a, b, c, tag);
        }
      }
    }
  }

  function walk(obj: Object3D, parent: Matrix4, inherited?: Tag | 'wall') {
    const world = transform(obj, parent);
    const { collider, surface, grip } = obj.userData;
    let tag = inherited;
    if (collider === 'wall' || obj.name.startsWith('Track_Collider_Wall')) tag = 'wall';
    else if (collider === 'road' || obj.name === 'Track_Collider_Road')
      tag = { surface: 'road', structural: true };
    else if (typeof surface === 'string')
      tag = { surface, grip: typeof grip === 'number' ? grip : undefined, structural: false };
    if ((obj as Mesh).isMesh && tag) collect(obj as Mesh, world, tag === 'wall' ? undefined : tag);
    for (const child of obj.children) walk(child, world, tag);
  }
  const chain = [];
  for (let obj = root.parent; obj; obj = obj.parent) chain.push(obj);
  walk(
    root,
    chain.reverse().reduce((parent, obj) => transform(obj, parent), new Matrix4()),
  );
  return Array.from(tiles.values(), (tile) => ({
    id: tile.id,
    x: tile.x,
    z: tile.z,
    walls: Float32Array.from(tile.walls),
    roads: Array.from(tile.roads.values()).filter((layer) => layer.triangles.length).map((layer) => ({
      ...layer,
      triangles: Float32Array.from(layer.triangles),
    })),
  }));
}
