import * as THREE from "three";
import type { BuiltTrackData } from "@/lib/track-data";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";

/*
 * Where the marshals stand round a circuit, found in its model: its marshal posts, huts and boxes (merged chunks, one
 * mesh per material across the lap, so their triangles are clustered into posts), or, on a circuit with none, points
 * along the lap behind the barriers on the colliders' ground. The crowd puts its marshals there (crowds.ts) and the
 * trackside flag panels hang there (flag-panels.ts).
 */

/** Marshal posts, huts and boxes */
export const POST_RE = /marshal.?(post|hut|box|orange)|marshbox|^marshh$|^marsh stand$|marshalhutt|v\d+b_marshal/i;

export function materialNames(mesh: THREE.Mesh): string[] {
  const m = mesh.material;
  return (Array.isArray(m) ? m : [m]).map((x) => x?.name ?? "");
}

/** Calls `cb` for every world-space triangle of `mesh` (instanced meshes once per instance) */
export function forEachWorldTriangle(
  mesh: THREE.Mesh,
  cb: (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, flip: boolean) => void
): void {
  const g = mesh.geometry;
  const p = g.getAttribute("position") as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  if (!p) return;
  const index = g.index;
  const tris = Math.floor((index ? index.count : p.count) / 3);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const mats: THREE.Matrix4[] = [];
  const inst = mesh as THREE.InstancedMesh;
  if (inst.isInstancedMesh) {
    const m = new THREE.Matrix4();
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, m);
      mats.push(new THREE.Matrix4().multiplyMatrices(mesh.matrixWorld, m));
    }
  } else mats.push(mesh.matrixWorld);
  for (const mw of mats) {
    const flip = mw.determinant() < 0;
    for (let t = 0; t < tris; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      // fromBufferAttribute reads quantised (normalised int16) positions as their floats
      a.fromBufferAttribute(p, i0).applyMatrix4(mw);
      b.fromBufferAttribute(p, i1).applyMatrix4(mw);
      c.fromBufferAttribute(p, i2).applyMatrix4(mw);
      cb(a, b, c, flip);
    }
  }
}

/** One cluster of a model's triangles: its centre on the ground plan, its lowest and highest point */
export interface TriangleCluster {
  x: number;
  z: number;
  minY: number;
  maxY: number;
  /** The triangles in it, in the order `forEachWorldTriangle` gave them, per mesh (mesh index, triangle index) */
  tris: [number, number][];
}

/** Clusters the meshes' triangles on a `cellM` grid, neighbouring cells flooded into one cluster */
export function clusterTriangles(meshes: readonly THREE.Mesh[], cellM: number): TriangleCluster[] {
  const grid = new Map<string, { x: number; z: number; minY: number; maxY: number; n: number; tris: [number, number][] }>();
  meshes.forEach((mesh, mi) => {
    let ti = 0;
    forEachWorldTriangle(mesh, (a, b, c) => {
      const x = (a.x + b.x + c.x) / 3, z = (a.z + b.z + c.z) / 3;
      const key = `${Math.floor(x / cellM)},${Math.floor(z / cellM)}`;
      const g = grid.get(key);
      const minY = Math.min(a.y, b.y, c.y);
      const maxY = Math.max(a.y, b.y, c.y);
      if (g) {
        g.x += x; g.z += z; g.n++;
        g.minY = Math.min(g.minY, minY);
        g.maxY = Math.max(g.maxY, maxY);
        g.tris.push([mi, ti]);
      } else grid.set(key, { x, z, minY, maxY, n: 1, tris: [[mi, ti]] });
      ti++;
    });
  });
  const out: TriangleCluster[] = [];
  const seen = new Set<string>();
  for (const key of grid.keys()) {
    if (seen.has(key)) continue;
    const stack = [key];
    seen.add(key);
    let sx = 0, sz = 0, sn = 0, minY = Infinity, maxY = -Infinity;
    const tris: [number, number][] = [];
    while (stack.length) {
      const k = stack.pop()!;
      const g = grid.get(k)!;
      sx += g.x; sz += g.z; sn += g.n;
      minY = Math.min(minY, g.minY);
      maxY = Math.max(maxY, g.maxY);
      for (const t of g.tris) tris.push(t);
      const [ix, iz] = k.split(",").map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const nk = `${ix + dx},${iz + dz}`;
        if (!seen.has(nk) && grid.has(nk)) { seen.add(nk); stack.push(nk); }
      }
    }
    out.push({ x: sx / sn, z: sz / sn, minY, maxY, tris });
  }
  return out;
}

/** A marshal station: where it stands, the lap distance it watches and which way it faces the track */
export interface MarshalStation {
  x: number;
  /** Ground under it (a post's lowest point, or the colliders' ground) */
  y: number;
  z: number;
  /** Its post's highest point (the ground for a station without one) */
  topY: number;
  /** Lap distance of the track point beside it (m) */
  s: number;
  /** Yaw facing the track point beside it */
  yaw: number;
  /** Distance from the centreline (m) */
  lateralM: number;
  /** Side of the road: +1 the binormal's, -1 the other */
  side: 1 | -1;
  /** From the model's own posts, or placed along the lap */
  own: boolean;
}

function stationAt(track: BuiltTrackData, x: number, y: number, z: number, topY: number, own: boolean): MarshalStation {
  const proj = track.projectWorldToTrack(x, z);
  const sp = proj.sample.position;
  return {
    x, y, z, topY,
    s: proj.s,
    yaw: Math.atan2(sp.x - x, sp.z - z),
    lateralM: Math.abs(proj.lateralOffset),
    side: proj.lateralOffset >= 0 ? 1 : -1,
    own,
  };
}

/** The model's marshal posts (POST_RE), clustered on a 6 m grid; posts further than 120 m from the track are left out */
export function ownMarshalPosts(root: THREE.Object3D, track: BuiltTrackData): MarshalStation[] {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry && materialNames(mesh).some((n) => POST_RE.test(n))) meshes.push(mesh);
  });
  return postsFromMeshes(meshes, track);
}

/** Posts from the meshes that are marshal posts (crowds.ts finds them in its own walk of the model) */
export function postsFromMeshes(meshes: readonly THREE.Mesh[], track: BuiltTrackData): MarshalStation[] {
  const out: MarshalStation[] = [];
  for (const c of clusterTriangles(meshes, 6)) {
    const st = stationAt(track, c.x, c.minY, c.z, c.maxY, true);
    if (st.lateralM > 120) continue;
    out.push(st);
  }
  return out;
}

/**
 * Stations along the lap for a circuit without posts: every `max(250 m, lap / 24)`, alternating sides, past the wall
 * or the run-off on the colliders' ground (never on the road or the flat stand-in ground)
 */
export function placedMarshalStations(track: BuiltTrackData, ground: GroundQuery): MarshalStation[] {
  const out: MarshalStation[] = [];
  const hit = createGroundHit();
  const step = Math.max(250, track.totalLengthM / 24);
  let side: 1 | -1 = 1;
  for (let s = step * 0.5; s < track.totalLengthM; s += step, side = side === 1 ? -1 : 1) {
    const sp = track.getSampleAtDistance(s);
    const wall = side > 0 ? sp.wallRightM : sp.wallLeftM;
    const runoff = side > 0 ? sp.runoffRightM : sp.runoffLeftM;
    const out_ = sp.width / 2 + (wall ?? runoff ?? 6) + 2.5;
    const x = sp.position.x + sp.binormal.x * out_ * side;
    const z = sp.position.z + sp.binormal.z * out_ * side;
    if (!ground.query(x, z, sp.position.y + 6, hit) || hit.source === "flat" || hit.surface === "road") continue;
    out.push({
      x, y: hit.height, z, topY: hit.height,
      s,
      yaw: Math.atan2(sp.position.x - x, sp.position.z - z),
      lateralM: out_,
      side,
      own: false,
    });
  }
  return out;
}
