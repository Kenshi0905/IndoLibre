// Decode the emitted assets, independently of the Python mesh builder.
// Usage: node scripts/world/audit_tiles.mjs public/world/cuttack --real [--json report.json]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MeshoptDecoder } from 'meshoptimizer';
import { sceneryAudit } from './audit_scenery.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { real: { type: 'boolean' }, json: { type: 'string' } },
});
assert.equal(positionals.length, 1, 'Pass the folder containing world_manifest.json and road_graph.json');
const root = positionals[0];
const read = (file) => readFileSync(join(root, file));
const hash = (data) => createHash('sha256').update(data).digest('hex');
const source = read('road_graph.json');
const manifest = read('world_manifest.json');
const graph = JSON.parse(source),
  m = JSON.parse(manifest);
const size = 500,
  ext = 'EXT_meshopt_compression';
const kinds = ['lod0', 'lod1', 'collider'];
const tileName = (x, z) => 'tile_' + x + '_' + z;
const tiles = Object.entries(m.tiles).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
const budgets = { lod0: 2 << 20, lod1: 256 << 10, collider: 1 << 20 };
assert.ok(tiles.length && m.version === 1 && m.tileSizeM === size);
assert.equal(m.synthetic, graph.synthetic);
assert.deepEqual(m.origin, graph.origin);
assert.equal(m.attribution, graph.attribution);
if (m.roadGraphSha256 || values.real) assert.equal(m.roadGraphSha256, hash(source), 'Stale graph in tile build');
const landmarks = m.landmarks ?? {};
const riverRequests = new Map();
const riverCoverage = {
  pointsPerLod: { Mahanadi: 0, Kathajodi: 0, Birupa: 0 },
  maxSpacingM: 10,
  clearanceM: 0.035,
  toleranceM: 0.002,
  checked: 0,
  maxHeightErrorM: 0,
};
if (values.real) {
  for (const flag of ['synthetic', 'estimatedElevation', 'estimatedScenery']) {
    assert.equal(m[flag], false, 'Real map required, check ' + flag);
  }
  assert.equal(graph.estimatedElevation, false);
  assert.equal(graph.estimatedNodeIds, false);
  assert.deepEqual(m.landmarks, graph.landmarks);
  assert.deepEqual(m.bounds, graph.bounds);
  assert.deepEqual(m.sha256, graph.sha256);
  assert.deepEqual(m.osmSource, graph.osmSource);
  assert.deepEqual(m.demAudit, graph.demAudit);
  assert.equal(m.geometry?.invalidPolygons, 0, 'Unresolved geometry: ' + JSON.stringify(m.geometry?.rejectedIds));
  assert.equal(m.demAudit.emptyNeighborhoods, 0);
  assert.ok(m.demAudit.checkedNeighborhoods > 0);
  assert.equal(m.demAudit.sha256, m.sha256.dem);
  for (const k of ['osm', 'dem']) assert.match(m.sha256[k], /^[a-f0-9]{64}$/);
  assert.match(m.attribution, /OpenStreetMap contributors/);
  assert.match(m.attribution, /ODbL/);
  assert.match(m.attribution, /SRTM|Mapzen|Skadi/);
  const full = m.bounds[0] === 20.42;
  assert.deepEqual(m.bounds, full ? [20.42, 85.8, 20.515, 85.945] : [20.465, 85.854, 20.487, 85.882]);
  for (const k of ['barabati_stadium', 'mahanadi_ring_road', ...(full ? ['badambadi'] : [])]) {
    assert.ok(landmarks[k], 'Missing launch landmark ' + k);
  }
  assert.ok(!graph.features.some((f) => f.estimated), 'Found estimated scenery in real build');
  if (full) {
    // The graph stores each open OSM river segment as a four-point strip.
    // Recover the original centreline from opposite corners on each end.
    for (const { kind, name, points, tags, id } of graph.features) {
      if (kind !== 'water' || tags.waterway !== 'river' || !Object.hasOwn(riverCoverage.pointsPerLod, name)) continue;
      assert.equal(points.length, 4, 'Expected centreline strip on ' + id);
      const [a, b, c, d] = points;
      const x = (a[0] + d[0]) / 2, z = (a[2] + d[2]) / 2;
      const dx = (b[0] + c[0]) / 2 - x, dz = (b[2] + c[2]) / 2 - z;
      const count = Math.ceil(Math.hypot(dx, dz) / riverCoverage.maxSpacingM);
      for (let k = 0; k < count; k++) {
        const t = (k + 0.5) / count, u = x + t * dx, v = z + t * dz;
        const i = Math.floor(u / size), j = Math.floor(v / size), tile = tileName(i, j);
        assert.ok(m.tiles[tile], name + ' outside tile coverage at ' + tile);
        if (!riverRequests.has(tile)) riverRequests.set(tile, []);
        riverRequests.get(tile).push({ x: u - i * size, z: v - j * size, name });
      }
      riverCoverage.pointsPerLod[name] += count;
    }
    for (const [name, n] of Object.entries(riverCoverage.pointsPerLod))
      assert.ok(n > 0, 'Missing mapped river centreline: ' + name);
  }
}

// Probe actual structural triangles, not the grass fallback on empty tiles.
// Both sides of every boundary crossing are checked in their own tile frame.
const requests = new Map(),
  counts = { starts: 0, roadMidpoints: 0, bridgeMidpoints: 0, seamSides: 0 };
function probe(key, x, y, z, label) {
  assert.ok([x, y, z].every(Number.isFinite), label + ' has invalid coordinates');
  const i = Math.floor(x / size),
    j = Math.floor(z / size),
    tile = tileName(i, j);
  assert.ok(m.tiles[tile], label + ' outside tile coverage at ' + tile);
  if (!requests.has(tile)) requests.set(tile, []);
  requests.get(tile).push({ x: x - i * size, y, z: z - j * size, label, hit: false });
  counts[key]++;
}
for (const [name, p] of Object.entries({ spawn: m.spawn, ...landmarks })) {
  const dx = Math.sin(p.heading),
    dz = -Math.cos(p.heading);
  for (const [along, across] of [
    [0, 0],
    [1.5, 1],
    [1.5, -1],
    [-1.5, 1],
    [-1.5, -1],
  ]) {
    probe('starts', p.x + dx * along - dz * across, p.y, p.z + dz * along + dx * across, name);
  }
}
const degree = new Map();
for (const { a, b } of graph.edges) {
  for (const node of [a, b]) degree.set(node, (degree.get(node) ?? 0) + 1);
}
const grades = {
  junctions: [...degree.values()].filter((d) => d >= 3).length,
  offPlaneApproaches: 0,
  overLimit: 0,
  maxSlope: 0,
  maxBridgeSlope: 0,
};
for (const e of graph.edges) {
  const a = graph.nodes[e.a],
    b = graph.nodes[e.b],
    label = 'way ' + e.way;
  const length = Math.hypot(a.x - b.x, a.z - b.z),
    rise = Math.abs(a.y - b.y);
  assert.ok(length > 0, 'Empty edge in ' + label);
  if (rise > length * 0.06 + 0.0010001) grades.overLimit++;
  if (rise && (degree.get(e.a) >= 3 || degree.get(e.b) >= 3)) grades.offPlaneApproaches++;
  grades.maxSlope = Math.max(grades.maxSlope, rise / length);
  if (e.bridge) grades.maxBridgeSlope = Math.max(grades.maxBridgeSlope, rise / length);
  const sample = (key, t) => probe(key, a.x + t * (b.x - a.x), a.y + t * (b.y - a.y), a.z + t * (b.z - a.z), label);
  sample(e.bridge ? 'bridgeMidpoints' : 'roadMidpoints', 0.5);
  for (const axis of ['x', 'z']) {
    const lo = Math.min(a[axis], b[axis]),
      hi = Math.max(a[axis], b[axis]);
    for (let boundary = size * Math.ceil(lo / size); hi > lo && boundary <= hi; boundary += size) {
      const t = (boundary - a[axis]) / (b[axis] - a[axis]),
        step = 0.025 / (hi - lo);
      if (t > 0) sample('seamSides', Math.max(t / 2, t - step));
      if (t < 1) sample('seamSides', Math.min((1 + t) / 2, t + step));
    }
  }
}

function sampleTriangle(points, a, b, c, probes, channel) {
  const x = points[a],
    z = points[a + 2],
    u = points[b],
    v = points[b + 2],
    s = points[c],
    t = points[c + 2];
  const minX = Math.min(x, u, s) - 0.0001,
    maxX = Math.max(x, u, s) + 0.0001;
  const minZ = Math.min(z, v, t) - 0.0001,
    maxZ = Math.max(z, v, t) + 0.0001;
  const det = (u - x) * (t - z) - (v - z) * (s - x);
  for (const p of probes) {
    if (p.hit || p.x < minX || p.x > maxX || p.z < minZ || p.z > maxZ) continue;
    const m = ((p.x - x) * (t - z) - (p.z - z) * (s - x)) / det;
    const n = ((p.z - z) * (u - x) - (p.x - x) * (v - z)) / det;
    if (m < -0.0001 || n < -0.0001 || m + n > 1.0001) continue;
    const y = points[a + 1] * (1 - m - n) + points[b + 1] * m + points[c + 1] * n;
    if (channel) p[channel] ??= y;
    else if (Math.abs(y - p.y) < 0.25) p.hit = true;
  }
}

function edges(pos) {
  const sides = [new Set(), new Set(), new Set(), new Set()];
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i],
      y = pos[i + 1],
      z = pos[i + 2];
    if (x === 0) sides[0].add([z, y].join(','));
    if (x === size) sides[1].add([z, y].join(','));
    if (z === 0) sides[2].add([x, y].join(','));
    if (z === size) sides[3].add([x, y].join(','));
  }
  assert.ok(
    sides.every((s) => s.size === 26),
    'Missing 20 m terrain seam samples',
  );
  return sides.map((s) => hash([...s].sort().join('|')));
}

const stats = Object.fromEntries(
  kinds.map((k) => [
    k,
    {
      bytes: 0,
      maxBytes: 0,
      maxFile: '',
      triangles: 0,
      decodedBytes: 0,
      maxDecodedBytes: 0,
    },
  ]),
);
const digest = createHash('sha256'),
  featureCounts = {},
  exceeded = [];
const scenery = sceneryAudit(graph, m, degree);
await MeshoptDecoder.ready;
function inspect(file, kind, probes, riverPoints, tile) {
  // Keep the two visual LODs independent. A hit in one cannot mask a gap in the other.
  const water = kind === 'collider' ? [] : riverPoints.map((p) => ({ ...p }));
  const bytes = read(file),
    end = 20 + bytes.readUInt32LE(12);
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF', file);
  assert.equal(bytes.readUInt32LE(4), 2, file);
  assert.equal(bytes.readUInt32LE(8), bytes.length, file);
  assert.equal(bytes.readUInt32LE(end) + end + 8, bytes.length, file);
  const doc = JSON.parse(bytes.toString('utf8', 20, end)),
    binary = bytes.subarray(end + 8);
  assert.ok(doc.extensionsRequired.includes(ext), file + ' is uncompressed');
  digest.update(file + '\0' + hash(bytes) + '\n');
  const st = stats[kind],
    signatures = {},
    wallTriangles = [];
  st.bytes += bytes.length;
  if (bytes.length > st.maxBytes) {
    st.maxBytes = bytes.length;
    st.maxFile = file;
  }
  if (bytes.length > budgets[kind]) exceeded.push({ file, bytes: bytes.length });
  let decoded = 0,
    terrain,
    structural = false;
  const x0 = tile.x * size, z0 = tile.z * size;
  // The generator batches untransformed meshes at the scene root. Reject a
  // detached node or an unaccounted transform before using tile-local vertices.
  const rootsInScene = new Set(doc.scenes[doc.scene].nodes);
  assert.ok(doc.nodes.every((node, index) => rootsInScene.has(index) &&
    !node.matrix && !node.translation && !node.scale && !node.rotation), file + ' unreachable or transformed tile geometry');
  const plants = doc.scenes[doc.scene].extras?.vegetation ?? [];
  if (scenery) decoded += scenery.scene(file, kind, x0, z0, plants);
  const roots = plants.map(([x, y, z]) => ({ x, y, z }));
  function accessor(id) {
    const a = doc.accessors[id],
      view = doc.bufferViews[a.bufferView],
      meta = view.extensions[ext];
    const Type = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array }[a.componentType];
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
    const result = new Type(a.count * width);
    assert.equal(view.byteLength, result.byteLength, file);
    assert.equal(meta.count, a.count, file);
    assert.equal(meta.byteStride, width * Type.BYTES_PER_ELEMENT, file);
    const data = binary.subarray(meta.byteOffset, meta.byteOffset + meta.byteLength);
    assert.equal(data.length, meta.byteLength, file);
    MeshoptDecoder.decodeGltfBuffer(
      new Uint8Array(result.buffer),
      meta.count,
      meta.byteStride,
      data,
      meta.mode,
      meta.filter ?? 'NONE',
    );
    if (Type === Float32Array) assert.ok(result.every(Number.isFinite), file);
    decoded += result.byteLength;
    return result;
  }
  for (const image of doc.images ?? []) {
    const { byteOffset: o } = doc.bufferViews[image.bufferView];
    // Decoded PNG footprint, RGBA8 base level. No browser-specific mip/driver overhead.
    decoded += 4 * binary.readUInt32BE(o + 16) * binary.readUInt32BE(o + 20);
  }
  for (const { name, mesh, extras } of doc.nodes) {
    if (kind === 'lod0') featureCounts[name] = (featureCounts[name] ?? 0) + 1;
    const structuralRoad = name === 'Track_Collider_Road';
    if (structuralRoad) {
      assert.equal(extras.collider, 'road', file);
      structural = true;
    }
    for (const prim of doc.meshes[mesh].primitives) {
      const pos = accessor(prim.attributes.POSITION),
        ids = accessor(prim.indices);
      for (const [attr, id] of Object.entries(prim.attributes)) if (attr !== 'POSITION') accessor(id);
      assert.equal(prim.mode, 4, file);
      assert.ok(ids.length > 0 && ids.length % 3 === 0, file);
      assert.ok(
        ids.every((i) => i < pos.length / 3),
        file,
      );
      assert.ok(
        pos.every((v, i) => i % 3 === 1 || (v >= 0 && v <= size)),
        file + ' is not tile-local',
      );
      scenery?.mesh(file, kind, x0, z0, name, extras, pos, ids);
      const road = structuralRoad || name.startsWith('Track_Surface_');
      const wall =
        name === 'Track_Collider_Wall' ||
        name === 'Bridge_Parapet' ||
        name === 'Embankment' ||
        (!m.estimatedScenery && name.startsWith('Facade_'));
      if (name === 'Track_Collider_Wall') assert.equal(extras.collider, 'wall', file);
      if (name === 'Terrain') terrain = edges(pos);
      if (name === 'Terrain' || name.startsWith('Track_Surface_')) signatures[name] = hash(pos) + hash(ids);
      st.triangles += ids.length / 3;
      for (let i = 0; i < ids.length; i += 3) {
        const a = ids[i] * 3,
          b = ids[i + 1] * 3,
          c = ids[i + 2] * 3;
        const x = pos[b] - pos[a],
          y = pos[b + 1] - pos[a + 1],
          z = pos[b + 2] - pos[a + 2];
        const u = pos[c] - pos[a],
          v = pos[c + 1] - pos[a + 1],
          w = pos[c + 2] - pos[a + 2];
        const normalY = z * u - x * w;
        const area2 = Math.max(Math.abs(y * w - z * v), Math.abs(normalY), Math.abs(x * v - y * u));
        if (area2 <= 1e-8 || (road && normalY <= 1e-8))
          throw Error(file + ': degenerate or inverted triangle in ' + name + ' at index ' + i);
        if (structuralRoad && extras.surface !== 'grass') sampleTriangle(pos, a, b, c, probes);
        if (roots.length && name === 'Terrain') sampleTriangle(pos, a, b, c, roots, name);
        if (water.length && (name === 'Terrain' || name === 'Water'))
          sampleTriangle(pos, a, b, c, water, name);
        // Batching by facade material changes triangle order across the meshes.
        if (wall && kind !== 'lod1')
          wallTriangles.push(
            [a, b, c]
              .map((j) => pos[j] + ',' + pos[j + 1] + ',' + pos[j + 2])
              .sort()
              .join(';'),
          );
      }
    }
  }
  assert.ok(terrain, file + ' lacks terrain');
  for (const p of roots)
    assert.ok(Math.abs(p.y - p.Terrain) < 0.01, file + ' vegetation detached from terrain at ' + JSON.stringify(p));
  for (const p of water) {
    const label = file + ' ' + p.name + ' at (' + p.x + ', ' + p.z + ')';
    assert.ok(Number.isFinite(p.Water) && Number.isFinite(p.Terrain), 'Missing water or terrain in ' + label);
    const error = Math.abs(p.Water - p.Terrain - riverCoverage.clearanceM);
    assert.ok(error <= riverCoverage.toleranceM, 'Water height error ' + error + ' m in ' + label);
    riverCoverage.checked++;
    riverCoverage.maxHeightErrorM = Math.max(riverCoverage.maxHeightErrorM, error);
  }
  if (kind === 'collider') assert.ok(structural, file + ' lacks Track_Collider_Road');
  signatures.walls = hash(wallTriangles.sort().join('|'));
  st.decodedBytes += decoded;
  st.maxDecodedBytes = Math.max(st.maxDecodedBytes, decoded);
  return { terrain, signatures, decoded };
}

const memory = new Map(),
  seams = new Map();
for (const [id, tile] of tiles) {
  assert.equal(id, tileName(tile.x, tile.z));
  const probes = requests.get(id) ?? [];
  const data = {};
  for (const kind of kinds) {
    assert.equal(tile[kind], id + '/' + (kind === 'collider' ? kind : 'visual_' + kind) + '.glb');
    data[kind] = inspect(tile[kind], kind, probes, riverRequests.get(id) ?? [], tile);
  }
  const missed = probes.find((p) => !p.hit);
  if (missed) throw Error(id + ': missing structural road at ' + JSON.stringify(missed));
  assert.deepEqual(data.lod0.signatures, data.collider.signatures, id + ' visual/collider mismatch');
  assert.deepEqual(data.lod0.terrain, data.lod1.terrain, id + ' near/far terrain seam mismatch');
  for (const [k, signature] of Object.entries(data.lod0.signatures)) {
    if (k.startsWith('Track_Surface_') && k !== 'Track_Surface_Kerb')
      assert.equal(data.lod1.signatures[k], signature, id + ' road shifted between visual LODs');
  }
  seams.set(id, data.lod0.terrain);
  memory.set(id, Object.fromEntries(kinds.map((k) => [k, data[k].decoded])));
}
let seamPairs = 0;
for (const [id, { x, z }] of tiles) {
  for (const [neighbor, side] of [
    [tileName(x + 1, z), 1],
    [tileName(x, z + 1), 3],
  ]) {
    if (!seams.has(neighbor)) continue;
    assert.equal(seams.get(id)[side], seams.get(neighbor)[side - 1], id + ' terrain gap to ' + neighbor);
    seamPairs++;
  }
}
if (values.real) {
  for (const key of ['Facade_', 'Water', scenery ? 'Green_' : 'Park']) {
    assert.ok(
      Object.keys(featureCounts).some((k) => k.startsWith(key)),
      'Missing emitted ' + key + ' geometry',
    );
  }
}

// Match planTiles: independent 3x3 collider ring, then one visual LOD per tile.
// This is a decoded payload estimate, not a measurement of browser/GPU memory.
function worstWindow(radius, bias) {
  let bytes = 0,
    center;
  for (const [id, { x, z }] of tiles) {
    let total = 0;
    for (let i = -radius; i <= radius; i++)
      for (let j = -radius; j <= radius; j++) {
        const t = memory.get(tileName(x + i, z + j)),
          d = Math.max(Math.abs(i), Math.abs(j));
        if (t) total += (d <= 1 ? t.collider : 0) + (d <= 1 - bias ? t.lod0 : t.lod1);
      }
    if (total > bytes) {
      bytes = total;
      center = id;
    }
  }
  return { radius, bias, bytes, center };
}
const glbBytes = kinds.reduce((sum, k) => sum + stats[k].bytes, 0);
const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((item) => item.isFile());
const diskBytes = files.reduce((sum, item) => sum + statSync(join(item.parentPath, item.name)).size, 0);
const extraGlbs = files.filter((f) => f.name.endsWith('.glb')).length - tiles.length * 3;
const report = {
  synthetic: m.synthetic,
  estimatedElevation: m.estimatedElevation,
  estimatedScenery: m.estimatedScenery,
  sources: m.sha256,
  osmSource: m.osmSource,
  graphSha256: hash(source),
  manifestSha256: hash(manifest),
  glbsSha256: digest.digest('hex'),
  tiles: tiles.length,
  glbs: tiles.length * 3,
  glbBytes,
  totalBytes: glbBytes + manifest.length + source.length,
  diskBytes,
  extraGlbs,
  maxGlbBytes: Math.max(...kinds.map((k) => stats[k].maxBytes)),
  stats,
  budgets,
  exceeded,
  peakDecodedPayload: [worstWindow(1, 1), worstWindow(2, 1), worstWindow(2, 0), worstWindow(3, 0)],
  seamPairs,
  checkedProbes: counts,
  riverCoverage: riverRequests.size ? { ...riverCoverage, tiles: riverRequests.size } : undefined,
  grades,
  geometry: m.geometry,
  osmCounts: m.osmCounts,
  propPlacement: m.propPlacement,
  scenery: scenery?.finish(),
  lod0TileCounts: featureCounts,
};
const result = JSON.stringify(report, null, 2) + '\n';
if (values.json) writeFileSync(values.json, result);
process.stdout.write(result);
assert.equal(exceeded.length, 0, 'GLB budgets exceeded, inspect the report');
if (values.real) {
  assert.equal(extraGlbs, 0, 'Found stale GLBs outside the world manifest');
  assert.equal(grades.overLimit, 0, 'Grade exceeds 6% after allowing 1 mm coordinate rounding');
  assert.equal(grades.offPlaneApproaches, 0, 'Overlapping junction strips do not share one elevation');
}
