// SPDX-License-Identifier: AGPL-3.0-or-later
import * as THREE from 'three';
import {
  createGroundHit, GROUND_QUERY_MANY_MAX, TrackColliderQuery, TrackWallQuery, WALL_SEGMENT_STRIDE,
  type GroundHit, type GroundQuery, type WallQuery,
} from './TrackColliderQuery';
import { isTrackSurfaceKind } from '../track-surfaces';
import type { ColliderTile, RoadLayer } from '../../world/drive-protocol';

const SIZE = 500;

interface Chunk {
  id: string;
  x: number;
  z: number;
  ground?: TrackColliderQuery;
  wall?: TrackWallQuery;
  segmentOffset: number;
}

// Keep vertices and LibreCorsa's spatial grids in tile coordinates. A query at a
// negative coordinate retains the same sub-millimetre precision as one downtown.
function colliderMesh(name: string, triangles: Float32Array) {
  if (triangles.length % 9 !== 0) throw new Error('Incomplete collider triangle');
  for (let i = 0; i < triangles.length; i++) {
    const value = triangles[i];
    if (!Number.isFinite(value) || (i % 3 !== 1 && (value < -1 || value > SIZE + 1)))
      throw new Error('Expected finite, clipped tile-local collider coordinates');
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(triangles, 3));
  // CPU-only. No scene or WebGL context is needed to build the native index.
  const mesh = new THREE.Mesh(geom);
  mesh.name = name;
  return mesh;
}

function roadSource({ triangles, surface, grip, structural }: RoadLayer) {
  if (grip !== undefined && (!Number.isFinite(grip) || grip < 0)) throw new Error('Invalid collider grip');
  const kind = isTrackSurfaceKind(surface) ? surface : surface === 'dirt' ? 'gravel' : 'road';
  const object = colliderMesh('Track_Collider_Road', triangles);
  // Terrain beneath an elevated road must never win a tie against the road.
  if (kind === 'grass') object.userData.fallbackGround = true;
  return { object, surface: kind, grip, isRoadCollider: structural ?? (kind !== 'kerb' && kind !== 'sausage') };
}

/**
 * A mutable GroundQuery and WallQuery for free roam only. Both are the public
 * interfaces consumed by VehiclePhysics. Circuit mode continues to supply its
 * single TrackColliderQuery and TrackWallQuery unmodified.
 */
export class SpatialChunkColliderRegistry implements GroundQuery, WallQuery {
  readonly stateless = false; // Never memoize a settle across tile replacements.
  segments = new Float32Array(0);
  private readonly chunks: Chunk[] = [];
  private active?: Chunk;
  private readonly hit = createGroundHit();
  private readonly lx = new Float64Array(GROUND_QUERY_MANY_MAX);
  private readonly lz = new Float64Array(GROUND_QUERY_MANY_MAX);
  private ids = new Int32Array(256);
  /** During placement only, restrict the initial downward probe to the requested deck. */
  placementCeiling = Infinity;

  install(tile: ColliderTile): void {
    if (tile.x % SIZE !== 0 || tile.z % SIZE !== 0 || !tile.id) throw new Error('Bad collider origin or ID');
    // Build completely before replacing an active chunk. A corrupt update leaves the old one intact.
    const sources = tile.roads.filter(r => r.triangles.length > 0).map(roadSource);
    const chunk: Chunk = {
      id: tile.id, x: tile.x, z: tile.z, segmentOffset: 0,
      ground: sources.length ? new TrackColliderQuery(sources) : undefined,
      wall: tile.walls.length ? new TrackWallQuery([colliderMesh('Track_Collider_Wall', tile.walls)]) : undefined,
    };
    const existing = this.chunks.findIndex(t => t.id === tile.id || (t.x === tile.x && t.z === tile.z));
    if (existing >= 0) this.chunks[existing] = chunk;
    else this.chunks.push(chunk);
    // Equal-height seam hits must not depend on network completion order.
    this.chunks.sort((a, b) => b.x - a.x || b.z - a.z);
    this.active = undefined;
    this.indexWalls();
  }

  unload(id: string): void {
    const i = this.chunks.findIndex(t => t.id === id);
    if (i < 0) return;
    this.chunks.splice(i, 1);
    this.active = undefined;
    this.indexWalls();
  }

  private at(x: number, z: number): Chunk | undefined {
    // All probes in a contact patch and typically the following axles
    // share a chunk. The strict half-open test still handles every seam.
    const current = this.active;
    if (current && x >= current.x && x < current.x + SIZE && z >= current.z && z < current.z + SIZE)
      return current;
    for (let i = 0; i < this.chunks.length; i++) {
      const t = this.chunks[i];
      if (x >= t.x && x < t.x + SIZE && z >= t.z && z < t.z + SIZE) return this.active = t;
    }
  }

  /** Pause before a wheel reaches a pending chunk, including diagonal crossings. */
  covers(x: number, z: number, radius = 4): boolean {
    const t = this.at(x, z);
    if (!t) return false;
    if (x - radius >= t.x && x + radius < t.x + SIZE && z - radius >= t.z && z + radius < t.z + SIZE)
      return true;
    return !!(this.at(x - radius, z - radius) && this.at(x - radius, z + radius)
      && this.at(x + radius, z - radius) && this.at(x + radius, z + radius));
  }

  query(x: number, z: number, probeY: number, out: GroundHit): boolean {
    return this.probe(x, z, probeY, out, false);
  }

  queryBase(x: number, z: number, probeY: number, out: GroundHit): boolean {
    return this.probe(x, z, probeY, out, true);
  }

  private probe(x: number, z: number, y: number, out: GroundHit, base: boolean): boolean {
    let found = false;
    y = Math.min(y, this.placementCeiling);
    for (let i = 0; i < this.chunks.length; i++) {
      const t = this.chunks[i];
      let u = x - t.x, v = z - t.z;
      if (u < 0 || v < 0 || u > SIZE || v > SIZE || !t.ground) continue;
      // The native 4 m acceleration grid is half-open. Probe one nanometre
      // inside its far edge to include a triangle ending exactly on a seam.
      const interior = u > 0 && v > 0 && u < SIZE && v < SIZE;
      if (u === SIZE) u -= 1e-9;
      if (v === SIZE) v -= 1e-9;
      const hit = found ? this.hit : out;
      const ok = base ? t.ground.queryBase(u, v, y, hit) : t.ground.query(u, v, y, hit);
      if (ok) {
        if (found && hit.height > out.height) Object.assign(out, hit);
        found = true;
      }
      if (interior) break;
    }
    return found;
  }

  queryMany(xs: ArrayLike<number>, zs: ArrayLike<number>, count: number, probeY: number,
            outs: readonly GroundHit[], fullCount = count): number {
    const n = Math.min(count, GROUND_QUERY_MANY_MAX);
    if (!n) return 0;
    const t = this.at(xs[0], zs[0]);
    if (t?.ground) {
      // Preserve the optimized upstream contact-patch path within a chunk.
      let i = 0;
      for (; i < n; i++) {
        const u = this.lx[i] = xs[i] - t.x;
        const v = this.lz[i] = zs[i] - t.z;
        if (u <= 0 || v <= 0 || u >= SIZE || v >= SIZE) break;
      }
      if (i === n) return t.ground.queryMany(this.lx, this.lz, n,
        Math.min(probeY, this.placementCeiling), outs, fullCount);
    }
    // A contact patch may overlap up to four tiles. Test every individual probe.
    let mask = 0;
    for (let i = 0; i < n; i++) if (this.query(xs[i], zs[i], probeY, outs[i])) mask |= 1 << i;
    return mask;
  }

  // Upstream wall sweeps dereference segment indices in a single world-space
  // buffer. Repack endpoints only on membership changes, never per substep.
  private indexWalls(): void {
    let length = 0;
    for (const t of this.chunks) {
      t.segmentOffset = length / WALL_SEGMENT_STRIDE;
      length += t.wall?.segments.length ?? 0;
    }
    const dst = new Float32Array(length);
    let p = 0;
    for (const t of this.chunks) {
      const src = t.wall?.segments;
      if (!src) continue;
      for (let i = 0; i < src.length; i += WALL_SEGMENT_STRIDE) {
        dst[p++] = src[i] + t.x;
        dst[p++] = src[i + 1] + t.z;
        dst[p++] = src[i + 2] + t.x;
        dst[p++] = src[i + 3] + t.z;
        dst[p++] = src[i + 4];
        dst[p++] = src[i + 5];
      }
    }
    this.segments = dst;
  }

  near(x: number, z: number, radius: number, out: Int32Array): number {
    if (this.ids.length < out.length) this.ids = new Int32Array(out.length);
    let n = 0;
    for (let i = 0; i < this.chunks.length && n < out.length; i++) {
      const t = this.chunks[i];
      const u = x - t.x, v = z - t.z;
      if (!t.wall || u < -radius || v < -radius || u > SIZE + radius || v > SIZE + radius) continue;
      const hits = t.wall.near(u, v, radius, this.ids);
      for (let j = 0; j < hits && n < out.length; j++) out[n++] = this.ids[j] + t.segmentOffset;
    }
    return n;
  }
}
