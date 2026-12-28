// SPDX-License-Identifier: AGPL-3.0-or-later
import { MeshoptDecoder } from 'meshoptimizer';
import { facadeRanges } from './building-spans';
import type { ColliderTile, RoadLayer } from './drive-protocol';
import type { Job } from './tile-streamer';
import type { MarketGeometry } from './bazaar-geometry';

type Index = Uint16Array | Uint32Array;
type Extras = Record<string, unknown> & {
  collider?: string; surface?: string; grip?: number; shopSigns?: unknown[];
  buildingSpanData?: string;
};
interface Primitive {
  indices: number;
  material: number;
  attributes: { POSITION: number; TEXCOORD_0?: number; COLOR_0?: number };
  mode: number;
}
interface CityGLB {
  scene: number;
  scenes: { extras?: Extras }[];
  nodes: { name: string; mesh?: number; extras?: Extras; children?: number[]; translation?: number[] }[];
  meshes: { primitives: Primitive[] }[];
  materials: { pbrMetallicRoughness: { baseColorFactor: number[] }; extras?: Extras }[];
  accessors: { bufferView: number; componentType: number; type: string; count: number }[];
  bufferViews: { byteLength: number; byteOffset: number; extensions?: { EXT_meshopt_compression?: {
    byteLength: number; byteOffset: number; byteStride: number; count: number; mode: string; filter?: string;
  } } }[];
}

export type Batch = 'Blocks' | 'Facade_Batch' | 'Track_Surface_Road_100' | 'Terrain' |
  'Water' | 'Prop_0_Light' | 'Landmark_Flood' | 'Mapped_POI' | 'Skyline';
export interface TileBatch {
  name: Batch;
  pos: Float32Array;
  indices: Index;
  colors?: Uint8Array;
  uv?: Float32Array;
  seed?: Uint8Array;
  pattern?: Uint8Array;
  extras: Extras;
  // Source vertex ranges let the visual probe count actual geometry in
  // merged meshes, including green ground, road markings and landmarks.
  spans: [string, number, number][];
}
interface Source {
  name: string;
  pos: Float32Array;
  indices: Index;
  uv?: Float32Array;
  color?: Float32Array | Uint8Array;
  tint: number[];
  extras: Extras;
}
export interface StreetPanels { matrices: Float32Array; colors: Uint8Array }
export interface VisualPacket { batches: TileBatch[]; extras: Extras; panels?: StreetPanels; market?: MarketGeometry }
export type TilePacket = VisualPacket | ColliderTile;
export interface DecodeJob { ticket: number; job: Job; bytes: ArrayBuffer; revision?: string }
export interface DecodeReply { ticket: number; packet?: TilePacket; error?: string }

/** City GLBs are flat indexed triangles in tile-local metres. Decode only
 * attributes needed by the selected tier. Cars and tracks use GLTFLoader. */
async function parse(bytes: ArrayBuffer): Promise<{ parts: Source[]; extras: Extras }> {
  const head = new Uint32Array(bytes, 0, 5);
  if (head[0] !== 0x46546c67 || head[1] !== 2 || head[2] !== bytes.byteLength || head[4] !== 0x4e4f534a)
    throw Error('Invalid city GLB header');
  const doc: CityGLB = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, head[3])));
  const binary = 28 + head[3];
  await MeshoptDecoder.ready;
  const cache = new Map<number, Float32Array | Index | Uint8Array>();
  function read(slot: number) {
    const existing = cache.get(slot);
    if (existing) return existing;
    const accessor = doc.accessors[slot];
    const view = doc.bufferViews[accessor.bufferView];
    const ext = view.extensions?.EXT_meshopt_compression;
    const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[accessor.type];
    const Type = ({ 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array })[accessor.componentType];
    if (!Type || !components || accessor.count * components * Type.BYTES_PER_ELEMENT !== view.byteLength)
      throw Error('Unsupported city attribute layout');
    const result = ext ? new Type(accessor.count * components) :
      new Type(bytes, binary + (view.byteOffset ?? 0), accessor.count * components);
    if (ext) {
      if (ext.byteStride * ext.count !== view.byteLength) throw Error('Invalid meshopt buffer size');
      MeshoptDecoder.decodeGltfBuffer(new Uint8Array(result.buffer), ext.count, ext.byteStride,
        new Uint8Array(bytes, binary + (ext.byteOffset ?? 0), ext.byteLength), ext.mode, ext.filter);
    }
    cache.set(slot, result);
    return result;
  }
  const parts: Source[] = [];
  const extras = doc.scenes[doc.scene].extras ?? {};
  for (const node of doc.nodes) {
    if (node.mesh === undefined) continue;
    if (node.children || node.translation) throw Error('Expected tile-local GLB nodes');
    for (const primitive of doc.meshes[node.mesh].primitives) {
      if ((primitive.mode ?? 4) !== 4 || primitive.indices === undefined)
        throw Error('Unsupported city primitive');
      const { POSITION, TEXCOORD_0, COLOR_0 } = primitive.attributes;
      const pos = read(POSITION) as Float32Array;
      const indices = read(primitive.indices) as Index;
      if (!(pos instanceof Float32Array) || indices.length % 3) throw Error('Invalid city triangles');
      const mat = doc.materials[primitive.material];
      parts.push({ name: node.name, pos, indices, tint: mat.pbrMetallicRoughness.baseColorFactor,
        uv: TEXCOORD_0 === undefined ? undefined : read(TEXCOORD_0) as Float32Array,
        color: COLOR_0 === undefined ? undefined : read(COLOR_0) as Source['color'],
        extras: { ...mat.extras, ...node.extras } });
    }
  }
  return { parts, extras };
}

function collider(job: Job, parts: Source[]): ColliderTile {
  const roads: RoadLayer[] = [];
  const walls: Float32Array[] = [];
  for (const { pos, indices, extras } of parts) {
    if (!extras.collider && !extras.surface) continue;
    const triangles = new Float32Array(indices.length * 3);
    for (let i = 0; i < indices.length; ++i) {
      const k = indices[i] * 3;
      if (k >= pos.length) throw Error('Collider index outside position buffer');
      triangles[i*3] = pos[k];
      triangles[i*3+1] = pos[k+1];
      triangles[i*3+2] = pos[k+2];
    }
    if (extras.collider === 'wall') walls.push(triangles);
    else roads.push({ triangles, surface: extras.surface ?? 'road', grip: extras.grip, structural: extras.collider === 'road' });
  }
  if (!roads.length) throw Error(job.id + ' has no ground');
  const combined = new Float32Array(walls.reduce((n,w) => n + w.length, 0));
  let at = 0;
  for (const w of walls) { combined.set(w, at); at += w.length; }
  return { id: job.id, x: job.tile.x * 500, z: job.tile.z * 500, roads, walls: combined };
}

function group(name: string, kind: Job['kind']): Batch {
  if (kind === 'lod2') return 'Skyline';
  if (/^Facade_/.test(name)) return 'Facade_Batch';
  if (kind === 'lod1') return 'Blocks';
  if (name === 'Mapped_POI' || name === 'Water') return name;
  if (/^Prop_\d+_Light/.test(name)) return 'Prop_0_Light';
  if (/^Landmark_.*Flood/.test(name)) return 'Landmark_Flood';
  if (/^(Terrain|Green_|Park)/.test(name)) return 'Terrain';
  if (/^Track_Surface_Road_(100|98|97|95|94|92|90)$/.test(name)) return 'Track_Surface_Road_100';
  return 'Blocks';
}

function seedOf(id: string | number) {
  let h = typeof id === 'number' ? id : 0;
  if (typeof id === 'string') for (let i = 0; i < id.length; i++) h = Math.imul(h, 31) + id.charCodeAt(i);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) & 255) || 1;
}

/** Weld only inside each original primitive. A shared LOD1 position stream
 * may carry six different material ranges, each using a different subset. */
function merge(name: Batch, parts: Source[], far: boolean): TileBatch {
  const count = parts.reduce((n,p) => n + p.indices.length, 0);
  const facade = name === 'Facade_Batch';
  const plain = name === 'Mapped_POI' || name === 'Track_Surface_Road_100' || name === 'Water';
  const pos = new Float32Array(count * 3), indices = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
  const colors = plain ? undefined : new Uint8Array(count * 3);
  const detail = name === 'Blocks' && !far;
  const uv = detail || facade || name === 'Mapped_POI' || name === 'Track_Surface_Road_100' ? new Float32Array(count * 2) : undefined;
  const seed = facade ? new Uint8Array(count) : undefined;
  const pattern = facade || detail ? new Uint8Array(count) : undefined;
  const spans: TileBatch['spans'] = [];
  const ranges: { id: string | number; firstTriangle: number; triangleCount: number }[] = [];
  let vertex = 0, write = 0;
  for (const part of parts) {
    const first = vertex;
    const style = Number(part.name.slice(7));
    const type = facade ? (style === 2 ? 2 : style === 1 || style === 3 ? 1 : 0)
      : part.name === 'Building_Shutter' ? 1 : /^(Road|Track_Surface_Gravel)/.test(part.name) ? 2 :
        /^Land_(sand|beach|wetland)/.test(part.name) ? 3 : 0;
    const tint = part.tint, rgb = part.color;
    const channels = rgb ? rgb.length * 3 / part.pos.length : 0;
    const remap = new Uint32Array(part.pos.length / 3);
    const start = write;
    for (let i = 0; i < part.indices.length; ++i) {
      const src = part.indices[i];
      if (src >= remap.length) throw Error('Tile index outside position buffer');
      if (!remap[src]) {
        remap[src] = vertex+1;
        const p = src*3, k = vertex*3;
        pos[k] = part.pos[p]; pos[k+1] = part.pos[p+1]; pos[k+2] = part.pos[p+2];
        if (colors) for (let c = 0; c < 3; c++)
          colors[k+c] = Math.round(rgb ? rgb[channels*src+c] * (rgb instanceof Uint8Array ? 1 : 255) : 255 * tint[c]);
        if (uv && detail) {
          uv[vertex*2] = (pos[k] + .52*pos[k+1])/2.5;
          uv[vertex*2+1] = (pos[k+2] + .86*pos[k+1])/2.5;
        } else if (uv) {
          uv[vertex*2] = part.uv?.[src*2] ?? (pos[k]*37 + pos[k+2]*29)/500;
          uv[vertex*2+1] = part.uv?.[src*2+1] ?? -pos[k+1]/12.6;
        }
        if (pattern) pattern[vertex] = type + (detail && part.extras.depthOffset ? 4 : 0);
        ++vertex;
      }
      indices[write++] = remap[src]-1;
    }
    if (seed) for (const range of facadeRanges(part.extras, part.indices.length / 3)) {
      const shade = seedOf(range.id);
      for (let i = start + range.start; i < start + range.end; ++i) seed[indices[i]] = shade;
      ranges.push({ id: range.id, firstTriangle: (start + range.start) / 3, triangleCount: (range.end - range.start) / 3 });
    }
    spans.push([part.name, first, vertex]);
  }
  const extras = name === 'Mapped_POI' ? parts[0].extras : facade ? { buildingRanges: ranges } : {};
  return { name, pos: pos.slice(0, vertex*3), indices, colors: colors?.slice(0, vertex*3),
    uv: uv?.slice(0, vertex*2), seed: seed?.slice(0, vertex), pattern: pattern?.slice(0, vertex), spans, extras };
}

// Repeated boards, pole sections, barriers and awnings share one two-face
// prototype. Its third basis vector carries the taper, so even nonparallel
// edges keep their exact corner positions. Preserve clipped odd triangles
// in the static batch and leave luminous lamp lenses in their own draw.
function streetPanels(parts: Source[]): StreetPanels | undefined {
  const props = parts.filter(p => /^(Prop_\d+_Steel|Prop_(PowerPole|PowerWire|Bollard|MappedBarrier|RoadSign)|Building_(Awning_\d+|Sign_Trim))$/.test(p.name));
  const capacity = props.reduce((n, p) => n + Math.floor(p.indices.length / 6), 0);
  if (!capacity) return;
  const matrices = new Float32Array(capacity * 16);
  const colors = new Uint8Array(capacity * 3);
  let count = 0;
  for (const part of props) {
    const { indices, pos, tint } = part;
    const remainder: number[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      if (indices[i] !== indices[i+3] || indices[i+2] !== indices[i+4]) {
        remainder.push(indices[i], indices[i+1], indices[i+2]);
        continue;
      }
      const a = indices[i]*3, b = indices[i+1]*3, c = indices[i+2]*3, d = indices[i+5]*3;
      const k = 16*count;
      if (Math.max(a,b,c,d) >= pos.length) throw Error('Invalid street panel index');
      for (let axis = 0; axis < 3; axis++) {
        const origin = pos[a+axis], u = pos[b+axis]-origin, v = pos[d+axis]-origin;
        matrices[k+axis] = u;
        matrices[k+axis+4] = v;
        matrices[k+axis+8] = pos[c+axis]-origin-u-v;
        matrices[k+axis+12] = origin;
        colors[3*count+axis] = Math.round(255*tint[axis]);
      }
      matrices[k+15] = 1;
      count++;
      i += 3;
    }
    part.indices = Uint32Array.from(remainder);
  }
  if (count) return { matrices: matrices.slice(0, count*16), colors: colors.slice(0, count*3) };
}

export async function decodeTile(job: Job, bytes: ArrayBuffer): Promise<TilePacket> {
  const { parts, extras } = await parse(bytes);
  if (job.kind === 'collider') return collider(job, parts);
  const groups = new Map<Batch, Source[]>();
  const panels = job.kind === 'lod0' ? streetPanels(parts) : undefined;
  const signs: unknown[] = [];
  for (const part of parts) {
    if (part.extras.shopSigns) signs.push(...part.extras.shopSigns);
    if (!part.indices.length) continue;
    const name = group(part.name, job.kind);
    const batch = groups.get(name) ?? [];
    batch.push(part);
    groups.set(name, batch);
  }
  if (signs.length) extras.shopSigns = signs;
  if (job.kind === 'lod2') delete extras.vegetation;
  const batches = [...groups].map(([name, parts]) => merge(name, parts, job.kind !== 'lod0'));
  if (!batches.length) throw Error('Empty visual tile ' + job.id);
  return { batches, extras, panels };
}

export function transfers(packet: TilePacket): ArrayBuffer[] {
  if ('roads' in packet) return [packet.walls.buffer, ...packet.roads.map(r => r.triangles.buffer)] as ArrayBuffer[];
  const buffers = new Set<ArrayBuffer>();
  if (packet.market) for (const v of Object.values(packet.market))
    if (ArrayBuffer.isView(v)) buffers.add(v.buffer as ArrayBuffer);
  if (packet.panels) {
    buffers.add(packet.panels.matrices.buffer as ArrayBuffer);
    buffers.add(packet.panels.colors.buffer as ArrayBuffer);
  }
  for (const batch of packet.batches) for (const value of Object.values(batch))
    if (ArrayBuffer.isView(value)) buffers.add(value.buffer as ArrayBuffer);
  return [...buffers];
}
