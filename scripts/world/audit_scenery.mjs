// Independent readback of the decoded, tile-local glTF, including invisible colliders.
// All distance and area checks below use the metre-based world XZ plane.
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';

const GRID = 16;
const SHOULDER = 1.5;
const EPS = 0.0001; // float32 positions have up to ~0.000015 m error over a 500 m tile
const sq = (v) => v * v;
const orient = (ax, az, bx, bz, x, z) => (bx - ax) * (z - az) - (bz - az) * (x - ax);

function segmentDistance2(x, z, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return sq(x - ax - dx * t) + sq(z - az - dz * t);
}

function triangleDistance2(x, z, [a, b, c, d, e, f]) {
  const ab = orient(a, b, c, d, x, z), bc = orient(c, d, e, f, x, z), ca = orient(e, f, a, b, x, z);
  if (Math.min(ab, bc, ca) >= 0 || Math.max(ab, bc, ca) <= 0) return 0;
  return Math.min(
    segmentDistance2(x, z, a, b, c, d),
    segmentDistance2(x, z, c, d, e, f),
    segmentDistance2(x, z, e, f, a, b),
  );
}

function boundaryDistance2(x, z, points, closed = true) {
  let d = Infinity;
  for (let i = closed ? 0 : 1; i < points.length; i++) {
    const a = points[i ? i - 1 : points.length - 1], b = points[i];
    d = Math.min(d, segmentDistance2(x, z, a[0], a[2], b[0], b[2]));
  }
  return d;
}

function inside(x, z, ring) {
  let hit = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i ? i - 1 : ring.length - 1], b = ring[i];
    if ((a[2] > z) !== (b[2] > z) && x < a[0] + (b[0] - a[0]) * (z - a[2]) / (b[2] - a[2])) hit = !hit;
  }
  return hit;
}

function footprint(f) {
  const rings = [f.points, ...(f.holes ?? [])];
  let area = 0, perimeter = 0, edges = 0;
  for (const ring of rings) {
    let twice = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i ? i - 1 : ring.length - 1], b = ring[i];
      twice += a[0] * b[2] - b[0] * a[2];
      perimeter += Math.hypot(a[0] - b[0], a[2] - b[2]);
      edges++;
    }
    area += (ring === f.points ? 0.5 : -0.5) * Math.abs(twice);
  }
  return { area, perimeter, edges, rings };
}

// Each luminous panel is connected, but can be split between four tiles.
// Count components in world space instead of counting near-LOD node batches.
function lampCount(props) {
  const neighbors = new Map();
  for (const { name, x0, z0, pos, ids } of props) {
    if (!name.endsWith('_Light')) continue;
    const key = (k) => (x0 + pos[k * 3]) + ',' + (z0 + pos[k * 3 + 2]);
    for (let i = 0; i < ids.length; i += 3) {
      const points = [key(ids[i]), key(ids[i + 1]), key(ids[i + 2])];
      for (const p of points) {
        if (!neighbors.has(p)) neighbors.set(p, []);
        neighbors.get(p).push(...points);
      }
    }
  }
  let count = 0;
  for (const start of neighbors.keys()) {
    const pending = [start];
    count++;
    while (pending.length) {
      const id = pending.pop();
      if (!neighbors.has(id)) continue;
      pending.push(...neighbors.get(id));
      neighbors.delete(id);
    }
  }
  return count;
}

// Check in one world-space grid so a canopy centred in one tile cannot
// intersect a road in another. Tile order and road direction are immaterial.
export class RoadClearance {
  cells = new Map();
  checks = { shoulderM: SHOULDER, roadTriangles: 0, junctions: 0, propVertices: 0, crowns: 0 };

  insert(left, top, right, bottom, item) {
    for (let i = Math.floor(left / GRID); i <= Math.floor(right / GRID); i++)
      for (let j = Math.floor(top / GRID); j <= Math.floor(bottom / GRID); j++) {
        const key = i + ',' + j;
        if (!this.cells.has(key)) this.cells.set(key, []);
        this.cells.get(key).push(item);
      }
  }

  junction(x, z, halfWidth) {
    const r = halfWidth + SHOULDER;
    this.insert(x - r, z - r, x + r, z + r, [x, z, r]);
    this.checks.junctions++;
  }

  road(pos, ids, x0, z0, structural) {
    const r = structural ? 0 : SHOULDER;
    for (let i = 0; i < ids.length; i += 3) {
      const a = ids[i] * 3, b = ids[i + 1] * 3, c = ids[i + 2] * 3;
      const ax = x0 + pos[a], az = z0 + pos[a + 2];
      const bx = x0 + pos[b], bz = z0 + pos[b + 2];
      const cx = x0 + pos[c], cz = z0 + pos[c + 2];
      this.insert(Math.min(ax, bx, cx) - r, Math.min(az, bz, cz) - r,
        Math.max(ax, bx, cx) + r, Math.max(az, bz, cz) + r,
        [ax, az, bx, bz, cx, cz, Math.max(pos[a+1], pos[b+1], pos[c+1]), r]);
      if (structural) this.checks.roadTriangles++;
    }
  }

  verify(x, z, radius, label, crownBase) {
    if (radius > 0) this.checks.crowns++;
    else this.checks.propVertices++;
    for (let i = Math.floor((x - radius) / GRID); i <= Math.floor((x + radius) / GRID); i++)
      for (let j = Math.floor((z - radius) / GRID); j <= Math.floor((z + radius) / GRID); j++) {
        for (const item of this.cells.get(i + ',' + j) ?? []) {
          const junction = item.length === 3;
          const dist2 = junction ? sq(x - item[0]) + sq(z - item[1]) : triangleDistance2(x, z, item);
          const pad = item.at(-1);
          // Only high-canopy instances have a narrow lower trunk. Check
          // every road triangle below the foliage, including bridge decks.
          const low = crownBase === undefined ? radius : .14 * radius;
          if (dist2 === 0 || dist2 < sq(Math.max(0, low + pad - EPS))) {
            const hit = junction ? 'junction' : pad ? '1.5 m road shoulder' : 'Track_Collider_Road';
            throw Error(label + ' intersects ' + hit + ' at XZ ' + [x, z] + ', clearance ' +
              (Math.sqrt(dist2) - low - pad).toFixed(4) + ' m');
          }
          if (!junction && crownBase !== undefined && dist2 < sq(radius))
            assert.ok(crownBase - item[6] >= 5.5, label + ' insufficient overhead clearance');
        }
      }
  }
}

export function sceneryAudit(graph, manifest, degree) {
  // Phase 1 fixtures have no source ranges or placement report.
  if (!manifest.propPlacement && !graph.osmCounts) return;
  const placement = manifest.propPlacement;
  assert.ok(placement, 'Missing propPlacement report');
  const clearance = new RoadClearance(), junctions = new Map();
  for (const e of graph.edges)
    for (const k of [e.a, e.b])
      if (degree.get(k) >= 3) junctions.set(k, Math.max(junctions.get(k) ?? 0, e.width / 2));
  for (const [k, r] of junctions) clearance.junction(graph.nodes[k].x, graph.nodes[k].z, r);
  const props = [], buildings = new Map(), vegetation = new Map(), greens = new Map();
  const land = new Map();
  const counts = { lod0: {}, lod1: {} };
  const lods = Object.keys(counts);
  for (const lod of lods) counts[lod] = { treeNodes: 0, treeRows: 0, polygonTrees: 0, shrubs: 0, totalVegetation: 0 };
  if (graph.landCover) for (const lod of lods)
    Object.assign(counts[lod], { coverTrees: 0, coverShrubs: 0, roadsideCanopies: 0 });
  const instances = { lod0: new Map(), lod1: new Map() };
  if (manifest.geometry?.landcover) {
    for (const f of [...graph.urbanParcels ?? [], ...graph.exclusionZones ?? []]) {
      const type = f.tags?.natural || f.tags?.landuse;
      if (!['residential','retail','industrial','commercial','sand','beach','wetland','urban','crop','barren'].includes(type)) continue;
      if (!land.has(type)) land.set(type, { polygons: 0, area: 0, lod0: 0, lod1: 0 });
      const entry = land.get(type);
      entry.area += footprint(f).area;
      entry.polygons++;
    }
    for (const [type, entry] of land)
      assert.equal(manifest.geometry.landcover[type], entry.polygons, 'Missing ' + type + ' landcover');
  }
  for (const f of graph.features) {
    if (f.estimated) continue;
    if (f.kind === 'building') {
      assert.ok(!buildings.has(f.id), 'Duplicate surveyed building ' + f.id);
      buildings.set(f.id, {
        f, ...footprint(f), lod0: 0, lod1: 0, collider: 0,
        lod0Roof: 0, lod1Roof: 0, lod0Peak: -Infinity, lod1Peak: -Infinity,
      });
    }
    if (['tree', 'tree_row', 'park'].includes(f.kind)) vegetation.set(f.id, f);
    if (f.kind === 'park') {
      const type = f.greenType ?? 'park';
      if (!greens.has(type)) greens.set(type, { polygons: 0, area: 0, lod0: 0, lod1: 0 });
      const entry = greens.get(type);
      entry.area += footprint(f).area;
      entry.polygons++;
    }
  }
  if (graph.osmCounts) {
    assert.deepEqual(manifest.osmCounts, graph.osmCounts, 'Stale OSM counts');
    assert.equal(graph.osmCounts.roadWays, new Set(graph.edges.map((e) => String(e.way).split(':')[0])).size, 'Road way count');
    const merge = graph.buildingMerge;
    if (merge) {
      assert.deepEqual(manifest.buildingMerge, merge, 'Stale footprint merge');
      assert.equal(graph.osmCounts.buildingFootprints, merge.osmFootprints, 'OSM footprint count');
      assert.equal(merge.osmFootprints + merge.externalFootprints, merge.mergedFootprints, 'Merged footprint total');
    }
    assert.equal(merge?.mergedFootprints ?? graph.osmCounts.buildingFootprints, buildings.size, 'Building footprint count');
    const parks = graph.features.filter((f) => f.kind === 'park');
    const extra = parks.filter((f) => f.source === 'overture').length;
    assert.equal(graph.osmCounts.greenPolygons, parks.length - extra);
    assert.equal(graph.overture?.added.greenPolygons ?? 0, extra);
  }

  function* ranges(extras, file) {
    const spans = extras?.roofSpanZlib ?? extras?.buildingSpanData;
    if (!spans) {
      yield* extras?.buildingRanges ?? [];
      return;
    }
    const raw = Buffer.from(spans, 'base64');
    assert.ok(!extras.buildingRanges && raw.toString('base64') === spans, file + ' malformed building spans');
    const bytes = extras.roofSpanZlib
      ? inflateSync(raw, { maxOutputLength: graph.features.length * 15 })
      : raw;
    let i = 0, index = 0, end = 0;
    function read() {
      let n = 0;
      for (let mul = 1; i < bytes.length && mul <= 2**28; mul *= 128) {
        const b = bytes[i++];
        n += (b & 127) * mul;
        if (b < 128) return n;
      }
      throw Error(file + ' malformed building span at byte ' + i);
    }
    while (i < bytes.length) {
      const delta = read(), firstTriangle = end + read(), triangleCount = read();
      index += delta % 2 ? -(delta+1)/2 : delta/2;
      end = firstTriangle + triangleCount;
      const f = graph.features[index];
      assert.ok(Number.isInteger(index) && f?.kind === 'building' && !f.estimated,
        file + ' span references a missing building at ' + index);
      yield { id: f.id, name: f.name ?? '', height: f.height, roofShape: f.roofShape ?? f.tags?.['roof:shape'] ?? 'flat',
        firstTriangle, triangleCount };
    }
  }

  let lattice;
  const grounded = new Set();
  function terrainY(x,z) {
    const i=Math.min(24,Math.floor(x/20)), j=Math.min(24,Math.floor(z/20));
    const u=x/20-i, v=z/20-j;
    const k=i+j*26;
    return lattice[k]*(1-Math.max(u,v))+lattice[k+27]*Math.min(u,v)+lattice[k+(u>v?1:26)]*Math.abs(u-v);
  }
  function checkBuildings(file, lod, x0, z0, name, ranges, pos, ids) {
    const roof = name.startsWith('Roof_');
    const collider = name === 'Track_Collider_Wall';
    const complete = !manifest.estimatedScenery && !collider;
    let last = 0;
    for (const range of ranges ?? []) {
      const { id, firstTriangle: first, triangleCount: n } = range;
      const label = file + ' ' + name + ' building ' + id;
      const record = buildings.get(id);
      assert.ok(record, label + ' has no surveyed source');
      const { f, rings } = record;
      assert.equal(range.name, f.name ?? '', label + ' name');
      assert.equal(range.height, f.height, label + ' height');
      assert.equal(range.roofShape, f.roofShape ?? f.tags?.['roof:shape'] ?? 'flat', label + ' roof:shape');
      const openRoof = f.buildingType === 'roof' && range.roofShape === 'flat';
      if (manifest.inventoryCounts && !roof && lod==='lod0' && !openRoof) {
        assert.ok(lattice, file+' lacks foundation reference');
        let bottom=Infinity;
        for (let i=3*first;i<3*(first+n);i++) bottom=Math.min(bottom,pos[3*ids[i]+1]);
        for (let i=3*first;i<3*(first+n);i++) {
          const k=3*ids[i];
          assert.ok(bottom<=terrainY(pos[k],pos[k+2])+.002, label+' floating foundation');
        }
        grounded.add(id);
      }
      const roofBase = openRoof ? Math.min(...f.points.map(p => p[1])) + f.height - .2 : null;
      assert.ok(Number.isInteger(first) && Number.isInteger(n) && n > 0 &&
        first >= last && (first + n) * 3 <= ids.length, label + ' invalid triangle range');
      if (complete) assert.equal(first, last, label + ' unassigned faces');
      last = first + n;
      for (let i = first * 3; i < last * 3; i += 3) {
        const a = ids[i] * 3, b = ids[i + 1] * 3, c = ids[i + 2] * 3;
        const ax = x0 + pos[a], az = z0 + pos[a + 2];
        const bx = x0 + pos[b], bz = z0 + pos[b + 2];
        const cx = x0 + pos[c], cz = z0 + pos[c + 2];
        if (openRoof) assert.ok(Math.min(pos[a + 1], pos[b + 1], pos[c + 1]) >= roofBase - EPS,
          label + ' closes the space under an open canopy');
        if (roof) {
          const x = (ax + bx + cx) / 3, z = (az + bz + cz) / 3;
          if (!inside(x, z, rings[0]) || rings.slice(1).some((r) => inside(x, z, r)))
            assert.ok(rings.some((r) => boundaryDistance2(x, z, r) <= sq(EPS)), label + ' roof outside footprint');
          record[lod + 'Roof'] += Math.abs(orient(ax, az, bx, bz, cx, cz)) / 2;
          record[lod + 'Peak'] = Math.max(record[lod + 'Peak'], pos[a + 1], pos[b + 1], pos[c + 1]);
        } else {
          for (const [x, z] of [[ax, az], [bx, bz], [cx, cz]])
            assert.ok(rings.some((r) => boundaryDistance2(x, z, r) <= sq(EPS)), label + ' wall off footprint');
          // Each vertical quad is a pair of triangles with the same projected length.
          record[lod] += Math.max(Math.hypot(ax - bx, az - bz), Math.hypot(bx - cx, bz - cz),
            Math.hypot(cx - ax, cz - az)) / 2;
        }
      }
    }
    if (complete) assert.equal(last * 3, ids.length, file + ' ' + name + ' missing building ranges');
  }

  function mesh(file, lod, x0, z0, name, extras, pos, ids) {
    if (lod === 'collider') {
      if (name === 'Track_Collider_Road' && extras.surface !== 'grass') clearance.road(pos, ids, x0, z0, true);
      if (name.startsWith('Track_Surface_') && name !== 'Track_Surface_Kerb') clearance.road(pos, ids, x0, z0, false);
    }
    // Projecting architecture can reach beyond the building or even its
    // tile. Validate its decoded positions against the same global shoulder
    // and junction index that protects poles and full vegetation crowns.
    if (name==='Terrain' && lod==='lod0') {
      lattice=new Float64Array(26*26).fill(NaN);
      for(let i=0;i<pos.length;i+=3) lattice[(pos[i]+26*pos[i+2])/20]=pos[i+1];
      assert.ok(lattice.every(Number.isFinite), file+' incomplete terrain grid');
    }
    if (/^(Prop_|Landmark_Fort|Landmark_Stadium_(Mast|Flood)|Building_(Shutter|Awning|Balcony|Sign_Trim|Tank))/.test(name))
      props.push({ file, x0, z0, name, pos, ids });
    if (name.startsWith('Facade_') || name.startsWith('Roof_') || name === 'Track_Collider_Wall')
      checkBuildings(file, lod, x0, z0, name, ranges(extras, file), pos, ids);
    const patch = name.startsWith('Land_') && !['Land_service','Land_path','Land_works'].includes(name);
    if (name.startsWith('Green_') || name === 'Park' || patch) {
      const layer = patch ? land.get(name.slice(5)) : greens.get(name === 'Park' ? 'park' : name.slice(6));
      assert.ok(layer, file + ' ' + name + ' has no mapped ground polygons');
      for (let i = 0; i < ids.length; i += 3) {
        const a = ids[i] * 3, b = ids[i + 1] * 3, c = ids[i + 2] * 3;
        layer[lod] += Math.abs(orient(pos[a], pos[a + 2], pos[b], pos[b + 2], pos[c], pos[c + 2])) / 2;
      }
    }
  }

  function scene(file, lod, x0, z0, rows = []) {
    assert.ok(Array.isArray(rows) && (lod !== 'collider' || rows.length === 0), file + ' invalid vegetation');
    for (const [u, y, v, h, r, kind, seed, source] of rows) {
      const label = file + ' ' + kind + ' source ' + source;
      assert.ok([u, y, v, h, r, seed].every(Number.isFinite) && r > 0 && h > 0 &&
        u >= 0 && v >= 0 && u <= manifest.tileSizeM && v <= manifest.tileSizeM, label + ' invalid instance');
      const canopy = kind === 'canopy';
      assert.ok(['tree', 'palm', 'shrub'].includes(kind) || (canopy && source === 'wc10'),
        label + ' unknown vegetation kind');
      const x = x0 + u, z = z0 + v;
      const f = vegetation.get(source);
      assert.ok(f || source === 'wc10' || manifest.estimatedScenery, label + ' has no source');
      const tally = counts[lod];
      if (source === 'wc10') {
        const land = graph.landCover;
        assert.ok(land, label + ' missing WorldCover');
        const i = Math.round((x - land.x) / land.step), j = Math.round((z - land.z) / land.step);
        assert.ok(i >= 0 && i < land.cols && land.classes[j * land.cols + i] === 10,
          label + ' outside WorldCover tree cover');
        if (kind === 'shrub') tally.coverShrubs++;
        else tally.coverTrees++;
        if (canopy) tally.roadsideCanopies++;
      } else if (f?.kind === 'tree') {
        assert.ok(Math.hypot(x - f.points[0][0], z - f.points[0][2]) <= 0.002, label + ' displaced tree');
        tally.treeNodes++;
      } else if (f?.kind === 'tree_row') {
        assert.ok(boundaryDistance2(x, z, f.points, false) <= sq(0.002), label + ' displaced tree row');
        tally.treeRows++;
      } else if (f?.kind === 'park') {
        for (const ring of [f.points, ...(f.holes ?? [])]) {
          assert.equal(inside(x, z, ring), ring === f.points, label + ' outside green polygon or in a hole');
          assert.ok(boundaryDistance2(x, z, ring) >= sq(Math.max(0, r - 0.002)), label + ' crown crosses boundary');
        }
        if (kind === 'shrub') tally.shrubs++;
        else tally.polygonTrees++;
      }
      tally.totalVegetation++;
      const key = JSON.stringify([source, x, z]);
      assert.ok(!instances[lod].has(key), label + ' duplicate placement');
      instances[lod].set(key, { x, z, r, label, crownBase: canopy ? y + .46*h : undefined,
        explicit: f?.kind === 'tree' || f?.kind === 'tree_row' });
    }
    // InstancedMesh uses a mat4 plus RGB per instance. Geometry and materials are shared.
    return rows.length * 19 * 4;
  }

  function finish() {
    for (const { f, area, perimeter, edges, ...record } of buildings.values()) {
      for (const lod of lods) {
        const actual = record[lod + 'Roof'];
        assert.ok(actual > 0 && Math.abs(area - actual) <= EPS * perimeter,
          f.id + ' ' + lod + ' roof area ' + actual + ' m², expected ' + area);
        const expectedPeak = f.points.reduce((min, p) => Math.min(min, p[1]), Infinity) + f.height;
        assert.ok(Math.abs(record[lod + 'Peak'] - expectedPeak) <= EPS,
          f.id + ' ' + lod + ' roof elevation ' + record[lod + 'Peak'] + ' m, expected ' + expectedPeak);
      }
      for (const layer of [...lods, 'collider']) {
        const actual = record[layer];
        assert.ok(actual > 0 && Math.abs(perimeter - actual) <= EPS * (edges + 4),
          f.id + ' ' + layer + ' wall perimeter ' + actual + ' m, expected ' + perimeter);
      }
    }
    for (const [type, { area, ...entry }] of [...greens, ...land])
      for (const lod of lods)
        assert.ok(entry[lod] > 0 && Math.abs(area - entry[lod]) <= Math.max(0.02, area * 0.00001),
          type + ' ' + lod + ' area ' + entry[lod] + ' m², expected ' + area);
    for (const { file, x0, z0, name, pos } of props)
      for (let i = 0; i < pos.length; i += 3)
        clearance.verify(x0 + pos[i], z0 + pos[i + 2], 0, file + ' ' + name);
    const lamps = lampCount(props);
    if (placement.streetlights !== undefined) assert.equal(lamps, placement.streetlights, 'Decoded lamp count');
    for (const lod of lods) {
      for (const [key, { x, z, r, label, explicit, crownBase }] of instances[lod]) {
        if (lod === 'lod1') assert.ok(instances.lod0.has(key), label + ' missing from near LOD');
        if (explicit) assert.ok(instances.lod1.has(key), label + ' missing from far LOD');
        clearance.verify(x, z, r, label, crownBase);
      }
    }
    if (!manifest.estimatedScenery) {
      for (const [k, n] of Object.entries(counts.lod0)) assert.equal(n, placement[k], 'Emitted ' + k);
      if (graph.osmCounts) assert.equal(counts.lod0.treeNodes + placement.rejectedTreeNodes, graph.osmCounts.treeNodes);
    }
    return {
      buildings: { checked: buildings.size, grounded: grounded.size, verifiedLayers: ['lod0', 'lod1', 'collider'] },
      greenAreasM2: Object.fromEntries(greens),
      landAreasM2: Object.fromEntries(land),
      vegetation: counts,
      clearance: { ...clearance.checks, lamps, intersections: 0 },
    };
  }
  return { scene, mesh, finish };
}
