// SPDX-License-Identifier: AGPL-3.0-or-later
import { tileId, tileIndex, TILE_SIZE, type XYZ } from './geo-projection';
import type { Spawn } from './drive-protocol';

export interface Tile {
  x: number;
  z: number;
  lod0: string;
  lod1: string;
  collider: string;
}
export interface Manifest {
  version: 1;
  tileSizeM: 500;
  synthetic: boolean;
  tiles: Record<string, Tile>;
  spawn: Spawn;
  origin: { lat: number; lon: number; alt: number };
  attribution: string;
}
export type Kind = 'lod0' | 'lod1' | 'collider';
export interface Job {
  id: string;
  tile: Tile;
  kind: Kind;
  priority: number;
}
export function planTiles(m: Manifest, p: XYZ, radius = 3, bias = 0): Job[] {
  if (m.tileSizeM !== TILE_SIZE || m.version !== 1) throw Error('Unsupported world manifest');
  const cx = tileIndex(p.x),
    cz = tileIndex(p.z),
    jobs: Job[] = [];
  for (let z = cz - radius; z <= cz + radius; z++)
    for (let x = cx - radius; x <= cx + radius; x++) {
      const id = tileId(x, z),
        tile = m.tiles[id];
      if (!tile) continue;
      const d = Math.max(Math.abs(x - cx), Math.abs(z - cz));
      if (d <= 1) jobs.push({ id, tile, kind: 'collider', priority: d });
      jobs.push({ id, tile, kind: d <= 1 - bias ? 'lod0' : 'lod1', priority: 2 + d });
    }
  return jobs.sort((a, b) => a.priority - b.priority);
}

export interface Loaded {
  /** Attach only after checking this request is still current. */
  mount(): void;
  dispose(): void;
}
type Entry = { job: Job; cancel: AbortController; loaded?: Loaded };
const key = (j: Job) => j.id + '/' + j.kind;
/** Limit downloads, keep the old visual through LOD transitions, cancel late decodes. */
export class TileStreamer {
  private entries = new Map<string, Entry>();
  private wanted = new Map<string, Job>();
  private backlog: Job[] = [];
  private active = 0;
  private signature = '';
  private retry = new Map<string, number>();
  private closed = false;
  private max: number;
  private load: (job: Job, signal: AbortSignal) => Promise<Loaded>;
  private onError: (error: unknown, job: Job) => void;
  private manifest: Manifest;
  constructor(manifest: Manifest, load: TileStreamer['load'], onError: TileStreamer['onError'], max = 4) {
    this.manifest = manifest;
    this.load = load;
    this.onError = onError;
    this.max = max;
  }
  /** Mounted GLBs only. Fetches in flight and decoded but superseded jobs don't count. */
  mounted() {
    const result: string[] = [];
    for (const [key, entry] of this.entries) if (entry.loaded) result.push(key);
    return result;
  }
  update(p: XYZ, radius = 3, bias = 0) {
    if (this.closed) return;
    const sig = [tileIndex(p.x), tileIndex(p.z), radius, bias].join('/');
    if (this.signature === sig && !this.retry.size) return;
    this.signature = sig;
    const jobs = planTiles(this.manifest, p, radius, bias);
    this.wanted = new Map(jobs.map((j) => [key(j), j]));
    for (const k of this.retry.keys()) if (!this.wanted.has(k)) this.retry.delete(k);
    for (const [k, e] of this.entries) {
      if (this.wanted.has(k)) continue;
      const alt = e.job.id + '/' + (e.job.kind === 'lod0' ? 'lod1' : 'lod0');
      if (e.loaded && e.job.kind !== 'collider' && this.wanted.has(alt) && !this.entries.get(alt)?.loaded)
        continue;
      this.remove(k);
    }
    this.backlog = jobs.filter((j) => !this.entries.has(key(j)) && (this.retry.get(key(j)) ?? 0) <= Date.now());
    this.pump();
  }
  private remove(k: string) {
    const entry = this.entries.get(k);
    this.entries.delete(k);
    if (!entry) return;
    entry.cancel.abort();
    entry.loaded?.dispose();
  }
  private pump() {
    while (!this.closed && this.backlog.length && this.active < this.max) {
      const job = this.backlog.shift()!,
        k = key(job);
      if (this.entries.has(k)) continue;
      this.active++;
      this.retry.delete(k);
      const e: Entry = { job, cancel: new AbortController() };
      this.entries.set(k, e);
      void this.load(job, e.cancel.signal)
        .then((asset) => {
          if (this.entries.get(k) !== e) {
            asset.dispose();
            return;
          }
          e.loaded = asset;
          asset.mount();
          if (job.kind !== 'collider') this.remove(job.id + '/' + (job.kind === 'lod0' ? 'lod1' : 'lod0'));
        })
        .catch((error) => {
          if (this.entries.get(k) !== e) return;
          this.remove(k);
          this.retry.set(k, Date.now() + 3000);
          this.onError(error, job);
        })
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }
  dispose() {
    this.closed = true;
    this.backlog = [];
    for (const k of this.entries.keys()) this.remove(k);
  }
}
