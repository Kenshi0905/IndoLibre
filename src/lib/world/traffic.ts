// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  type Scene,
} from 'three';
import type { XYZ } from './geo-projection';

interface TrafficGraph {
  nodes: Record<string, XYZ>;
  edges: { a: string; b: string; oneway: boolean; width: number }[];
}

const LIMIT = 18;
const RANGE = 410;
const CELL = 256;

/** Three small original silhouettes. The nose points down local -Z. Bake the
 * tyres, trim, lights and glass into the same vertex-coloured mesh as the body. */
function vehicle(kind: number) {
  const xyz: number[] = [],
    rgb: number[] = [];
  const tint = new Color();
  const box = new BoxGeometry().toNonIndexed();
  const wheel = new CylinderGeometry(0.29, 0.29, 0.2, 8).rotateZ(Math.PI / 2).toNonIndexed();
  function part(colour: number, x: number, y: number, z: number, w = 1, h = 1, l = 1, taper = 1, shape = box) {
    tint.setHex(colour);
    const p = shape.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const scale = p.getY(i) > 0 ? taper : 1;
      xyz.push(x + w * p.getX(i) * scale, y + h * p.getY(i), z + l * p.getZ(i) * scale);
      rgb.push(tint.r, tint.g, tint.b);
    }
  }
  const auto = kind === 2,
    sedan = kind === 1;
  const width = auto ? 1.38 : 1.74,
    length = auto ? 2.6 : sedan ? 4.35 : 3.68;
  const colour = auto ? 0x247464 : sedan ? 0x9c3633 : 0xeeeeeb;
  const cabin = auto ? 2.37 : sedan ? 2.75 : 2.87;
  const roof = auto ? 1.77 : sedan ? 1.4 : 1.52;
  const taper = auto ? 0.92 : sedan ? 0.7 : 0.8;
  part(colour, 0, 0.59, 0, width, 0.72, length);
  part(0x223b4a, 0, (roof + 0.94) / 2, auto ? 0 : 0.21, width * 0.96, roof - 0.94, cabin, taper);
  part(auto ? 0xffbe34 : colour, 0, roof, auto ? 0 : 0.21, width * taper, auto ? 0.19 : 0.1, cabin * taper + 0.05);
  part(0x1f2227, 0, 0.49, -length / 2, width * 0.52, 0.2, 0.04);
  for (const side of [-1, 1]) {
    const x = side * width * 0.37;
    part(0xfff5ce, x, 0.76, -length / 2, 0.31, 0.14, 0.04);
    part(0xe53024, x, 0.78, length / 2, 0.29, 0.16, 0.04);
    part(0x191c20, side * width * 0.46, 0.29, length * 0.31, 1, 1, 1, 1, wheel);
    if (!auto || side === 1)
      part(0x191c20, auto ? 0 : side * width * 0.46, 0.29, -length * 0.32, 1, 1, 1, 1, wheel);
  }
  box.dispose();
  wheel.dispose();
  const result = new BufferGeometry();
  result.setAttribute('position', new Float32BufferAttribute(xyz, 3));
  result.setAttribute('color', new Float32BufferAttribute(rgb, 3));
  result.computeVertexNormals();
  return result;
}

interface Lane {
  start: XYZ;
  end: XYZ;
  from: string;
  to: string;
  dx: number;
  dz: number;
  slope: number;
  length: number;
  offset: number;
}
interface Slot {
  lane: Lane;
  distance: number;
  key: number;
}
interface Actor extends XYZ {
  lane: Lane;
  distance: number;
  previous: Lane;
  next?: Lane;
  kind: number;
  speed: number;
  dx: number;
  dz: number;
}

function lanesFor(graph: TrafficGraph) {
  const exits = new Map<string, Lane[]>(),
    grid = new Map<number, Slot[]>();
  function add(from: string, to: string, offset: number) {
    const start = graph.nodes[from],
      end = graph.nodes[to];
    if (!start || !end) return;
    const x = end.x - start.x,
      z = end.z - start.z,
      length = Math.hypot(x, z);
    if (!(length >= 0.5)) return;
    const lane = {
      start,
      end,
      from,
      to,
      length,
      offset,
      dx: x / length,
      dz: z / length,
      slope: (end.y - start.y) / length,
    };
    if (!exits.has(from)) exits.set(from, []);
    exits.get(from)!.push(lane);
    const n = Math.ceil(length / 65);
    for (let i = 0; i < n; i++) {
      const distance = ((i + 0.5) * length) / n;
      const sx = start.x + distance * lane.dx,
        sz = start.z + distance * lane.dz;
      const cell = Math.floor(sx / CELL) * 65536 + Math.floor(sz / CELL);
      if (!grid.has(cell)) grid.set(cell, []);
      const key =
        (Math.imul(Math.round(sx * 10), 73856093) ^
          Math.imul(Math.round(sz * 10), 19349663) ^
          (to < from ? 0x596d29fa : 0)) >>>
        0;
      grid.get(cell)!.push({ lane, distance, key });
    }
  }
  for (const { a, b, width, oneway } of graph.edges) {
    if (width < (oneway ? 3.5 : 5)) continue;
    const offset = oneway && width < 6 ? 0 : Math.min(width / 4, 2.25);
    add(a, b, offset);
    if (!oneway) add(b, a, offset);
  }
  function onward(lane: Lane) {
    let best: Lane | undefined,
      score = -0.65;
    for (const candidate of exits.get(lane.to) ?? []) {
      const dot = lane.dx * candidate.dx + lane.dz * candidate.dz;
      if (candidate.to !== lane.from && dot > score) {
        score = dot;
        best = candidate;
      }
    }
    return best;
  }
  return { grid, onward };
}

function place(a: Actor) {
  const { lane, distance } = a;
  const start = distance < lane.length / 2;
  const other = start ? a.previous : (a.next ?? lane);
  const blend = 0.5 * Math.max(0, 1 - Math.min(distance, lane.length - distance) / Math.min(6, lane.length / 2));
  // In east/south coordinates the left normal is (dz, -dx). Blend each
  // junction from both sides, so crossing a vertex preserves position and yaw.
  const ox = lane.dz * lane.offset * (1 - blend) + other.dz * other.offset * blend;
  const oz = lane.dx * lane.offset * (1 - blend) + other.dx * other.offset * blend;
  a.x = lane.start.x + lane.dx * distance + ox;
  a.y = lane.start.y + lane.slope * distance + 0.04;
  a.z = lane.start.z + lane.dz * distance - oz;
  const dx = lane.dx * (1 - blend) + other.dx * blend;
  const dz = lane.dz * (1 - blend) + other.dz * blend;
  const length = Math.hypot(dx, dz);
  a.dx = dx / length;
  a.dz = dz / length;
}

/** Decorative traffic only. The driving worker receives no actors or controls. */
export function createTraffic(scene: Scene, graph: TrafficGraph) {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.48 });
  // Dither silhouettes out before they reach the playable foreground.
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <alphatest_fragment>',
      `
      #include <alphatest_fragment>
      float trafficD = length(vViewPosition);
      float coverage = smoothstep(13., 26., trafficD) * (1. - smoothstep(330., 400., trafficD));
      if (coverage <= fract(dot(gl_FragCoord.xy, vec2(.754877666, .569840296)))) discard;
    `,
    );
  };
  const meshes = [0, 1, 2].map((kind) => {
    const mesh = new InstancedMesh(vehicle(kind), material, LIMIT);
    mesh.name = ['Traffic_Hatch', 'Traffic_Sedan', 'Traffic_Auto'][kind];
    mesh.count = 0;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  });
  let network: ReturnType<typeof lanesFor> | undefined;
  const actors: Actor[] = [],
    matrix = new Matrix4();
  let last = NaN,
    spawnAt = 0,
    closed = false;

  function seed(player: XYZ, limit: number) {
    const candidates: Slot[] = [];
    const cx = Math.floor(player.x / CELL),
      cz = Math.floor(player.z / CELL);
    for (let x = cx - 2; x <= cx + 2; x++)
      for (let z = cz - 2; z <= cz + 2; z++) {
        const slots = network!.grid.get(x * 65536 + z);
        if (slots) for (const slot of slots) candidates.push(slot);
      }
    candidates.sort((a, b) => a.key - b.key);
    const near = actors.length ? 145 : 55;
    for (const { key, lane, distance } of candidates) {
      if (actors.length >= limit) break;
      const actor: Actor = {
        x: 0,
        y: 0,
        z: 0,
        dx: 0,
        dz: 0,
        lane,
        distance,
        previous: lane,
        next: network!.onward(lane),
        kind: key % 3,
        speed: 6.8 + (key % 38) / 10,
      };
      place(actor);
      const range = Math.hypot(actor.x - player.x, actor.z - player.z);
      if (range < near || range > RANGE - 40 || (!actor.next && lane.length - distance < 40)) continue;
      if (actors.some((a) => Math.hypot(a.x - actor.x, a.z - actor.z) < 32)) continue;
      actors.push(actor);
    }
  }

  return {
    update(timeMs: number, player: XYZ, origin: XYZ, density: number) {
      if (closed) return;
      for (const mesh of meshes) mesh.count = 0;
      const dt = Number.isFinite(last) ? Math.min(0.2, Math.max(0, (timeMs - last) / 1000)) : 0;
      last = timeMs;
      const limit = Math.round(LIMIT * Math.max(0, Math.min(1, density)));
      if (actors.length > limit) actors.length = limit;
      if (!limit) {
        spawnAt = 0;
        return;
      }
      network ??= lanesFor(graph);
      for (let i = actors.length - 1; i >= 0; i--) {
        const a = actors[i];
        const following = actors.some(
          (other) =>
            other !== a && other.lane === a.lane && other.distance > a.distance && other.distance - a.distance < 9,
        );
        if (!following) a.distance += a.speed * dt;
        while (a.distance >= a.lane.length && a.next) {
          a.distance -= a.lane.length;
          a.previous = a.lane;
          a.lane = a.next;
          a.next = network.onward(a.lane);
        }
        place(a);
        if (a.distance >= a.lane.length || Math.hypot(a.x - player.x, a.z - player.z) > RANGE) actors.splice(i, 1);
      }
      if (actors.length < limit && timeMs >= spawnAt) {
        seed(player, limit);
        spawnAt = timeMs + 1_000;
      }
      for (const a of actors) {
        const mesh = meshes[a.kind];
        const c = 1 / Math.hypot(1, a.lane.slope),
          s = a.lane.slope * c;
        matrix.set(
          -a.dz,
          -a.dx * s,
          -a.dx * c,
          a.x - origin.x,
          0,
          c,
          -s,
          a.y - origin.y,
          a.dx,
          -a.dz * s,
          -a.dz * c,
          a.z - origin.z,
          0,
          0,
          0,
          1,
        );
        mesh.setMatrixAt(mesh.count++, matrix);
      }
      for (const mesh of meshes) if (mesh.count) mesh.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      closed = true;
      actors.length = 0;
      network = undefined;
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.dispose();
        mesh.geometry.dispose();
      }
      material.dispose();
    },
  };
}
