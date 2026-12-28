// SPDX-License-Identifier: AGPL-3.0-or-later
import { asset } from './bundled';
import type { Graph } from './navigation';

export interface RoadIndex {
  file: 'navigation.bin';
  bytes: number;
  nodes: number;
  edges: number;
  sha256: string;
}

/** ILN1 from scripts/world/navigation.py. This is a minimap/traffic index,
 * never the collision geometry or the source of attribution and way names. */
export function decodeRoadIndex(bytes: ArrayBuffer, info: RoadIndex): Graph {
  const data = new DataView(bytes);
  if (data.byteLength < 12 || data.getUint32(0) !== 0x494c4e31) throw Error('Unknown road index');
  const nodes = data.getUint32(4, true);
  const edges = data.getUint32(8, true);
  if (!nodes || !edges || nodes !== info.nodes || edges !== info.edges ||
      data.byteLength !== info.bytes || data.byteLength !== 12 * (1 + nodes + edges))
    throw Error('Truncated or stale navigation data');
  const graph: Graph = { nodes: Object.create(null), edges: new Array(edges) };
  let offset = 12;
  for (let i = 0; i < nodes; i++, offset += 12) {
    const x = data.getFloat32(offset, true);
    const y = data.getFloat32(offset + 4, true);
    const z = data.getFloat32(offset + 8, true);
    if (!Number.isFinite(x + y + z)) throw Error('Non-finite road index position');
    graph.nodes[i] = { x, y, z };
  }
  for (let i = 0; i < edges; i++, offset += 12) {
    const a = data.getUint32(offset, true);
    const b = data.getUint32(offset + 4, true);
    const width = data.getFloat32(offset + 8, true);
    if (a >= nodes || b >= nodes || !Number.isFinite(width) || !width)
      throw Error('Invalid link in road index');
    graph.edges[i] = { a: String(a), b: String(b), oneway: width < 0, width: Math.abs(width), name: '' };
  }
  return graph;
}

export async function loadRoadIndex(folder: string, info: RoadIndex, signal: AbortSignal) {
  if (info.file !== 'navigation.bin') throw Error('Unsupported navigation file');
  const response = await asset(folder + info.file, signal);
  if (!response.ok) throw Error('Navigation download failed (' + response.status + ')');
  const bytes = await response.arrayBuffer();
  if (globalThis.crypto?.subtle) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const digest = Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('');
    if (digest !== info.sha256) throw Error('Navigation data does not match this map');
  }
  signal.throwIfAborted();
  return decodeRoadIndex(bytes, info);
}
