// SPDX-License-Identifier: AGPL-3.0-or-later
import * as T from 'three';
import type { ColliderTile } from './drive-protocol';

/**
 * Draw the clipped triangle buffers that go to the physics worker. The GLB
 * contains separate art and collision geometry. Don't draw a second copy of the
 * artwork as a stand-in for the collider. Copies here survive worker transfer.
 */
export function showCircuitColliders(root: T.Object3D, tiles: ColliderTile[]) {
  const stats = {
    road: { triangles: 0, draws: 0, samples: 0, maxErrorM: 0 },
    wall: { triangles: 0, draws: 0, samples: 0, maxErrorM: 0 },
  };
  type Kind = keyof typeof stats;
  const layer = new T.Group();
  layer.name = 'Physics overlay';
  const material = (color: number) =>
    new T.MeshBasicMaterial({
      color,
      side: T.DoubleSide,
      toneMapped: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
  const materials = { road: material(0x00ffff), wall: material(0xff00bd) };
  for (const tile of tiles) {
    const add = (kind: Kind, data: Float32Array) => {
      if (!data.length) return;
      const geometry = new T.BufferGeometry();
      geometry.setAttribute('position', new T.BufferAttribute(data.slice(), 3));
      const mesh = new T.Mesh(geometry, materials[kind]);
      mesh.name = tile.id + '/' + kind;
      mesh.position.set(tile.x, 0, tile.z);
      mesh.renderOrder = kind === 'road' ? 2 : 3;
      mesh.onAfterRender = () => {
        stats[kind].draws++;
      };
      stats[kind].triangles += data.length / 9;
      layer.add(mesh);
    };
    for (const road of tile.roads) if (road.structural) add('road', road.triangles);
    add('wall', tile.walls);
  }

  // Compare visible pavement and barriers in world space against the worker's
  // triangles. Centroids use only referenced faces (pit walls have open ends).
  const point = new T.Vector3(),
    local = new T.Vector3(),
    nearest = new T.Vector3();
  const tri = new T.Triangle();
  function distance(kind: Kind) {
    let d = Infinity;
    for (const tile of tiles) {
      local.set(point.x - tile.x, point.y, point.z - tile.z);
      if (local.x < -1 || local.z < -1 || local.x > 501 || local.z > 501) continue;
      const blobs =
        kind === 'wall' ? [tile.walls] : tile.roads.filter((r) => r.structural).map((r) => r.triangles);
      for (const xyz of blobs) {
        for (let i = 0; i < xyz.length; i += 9) {
          tri.a.fromArray(xyz, i);
          tri.b.fromArray(xyz, i + 3);
          tri.c.fromArray(xyz, i + 6);
          d = Math.min(d, tri.closestPointToPoint(local, nearest).distanceTo(local));
        }
      }
    }
    return d;
  }
  root.updateMatrixWorld(true);
  root.traverseVisible((mesh) => {
    if (!(mesh instanceof T.Mesh)) return;
    const kind = /^Track_Surface_Road(_\d+)?$/.test(mesh.name)
      ? 'road'
      : /^Barrier_(Left|Right|Pit)$/.test(mesh.name)
        ? 'wall'
        : null;
    if (!kind) return;
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index;
    const faces = (index?.count ?? position.count) / 3;
    const read = (v: T.Vector3, i: number) => v.fromBufferAttribute(position, index ? index.getX(i) : i);
    for (let j = 0; j < faces; j += Math.ceil(faces / 64)) {
      read(tri.a, 3 * j);
      read(tri.b, 3 * j + 1);
      read(tri.c, 3 * j + 2);
      tri.getMidpoint(point).applyMatrix4(mesh.matrixWorld);
      stats[kind].samples++;
      stats[kind].maxErrorM = Math.max(stats[kind].maxErrorM, distance(kind));
    }
  });
  root.add(layer);
  return stats;
}
