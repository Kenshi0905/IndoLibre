// SPDX-License-Identifier: AGPL-3.0-or-later
import { tileId, tileIndex, TILE_SIZE, type XYZ } from './geo-projection';
import type { Spawn } from './drive-protocol';
import type { RoadIndex } from './road-index';

export interface Tile {
  x: number;
  z: number;
  lod0: string;
  lod1: string;
  lod2?: string;
  metadata?: string;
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
  navigation?: RoadIndex;
  roadGraphSha256?: string;
}
export type Kind = 'lod0' | 'lod1' | 'lod2' | 'collider';
const visuals = ['lod0', 'lod1', 'lod2'] as const;
export interface Job {
  id: string;
  tile: Tile;
  kind: Kind;
  priority: number;
}
// At the emergency quality floor a driver can be centimetres from three
// adjacent tiles. Promote detail before reaching a street or bridge seam.
const DETAIL_MARGIN = 100;
function adjacent(m: number, center: number) {
  const within = m - center * TILE_SIZE;
  return within <= DETAIL_MARGIN ? -1 : within >= TILE_SIZE - DETAIL_MARGIN ? 1 : 0;
}
export function planTiles(m: Manifest, p: XYZ, radius = 3, bias = 0): Job[] {
  if (m.tileSizeM !== TILE_SIZE || m.version !== 1) throw Error('Unsupported world manifest');
  const cx = tileIndex(p.x),
    cz = tileIndex(p.z),
    nx = cx + adjacent(p.x, cx),
    nz = cz + adjacent(p.z, cz),
    jobs: Job[] = [];
  radius = Math.max(1, Math.floor(radius));
  for (let z = cz - radius; z <= cz + radius; z++)
    for (let x = cx - radius; x <= cx + radius; x++) {
      const id = tileId(x, z),
        tile = m.tiles[id];
      if (!tile) continue;
      const d = Math.max(Math.abs(x - cx), Math.abs(z - cz));
      if (d <= 1) jobs.push({ id, tile, kind: 'collider', priority: d });
      if (!m.synthetic) {
        // Distance to the closest point of the tile, not its centre. A
        // street just beyond a tile edge must already be fully detailed.
        const dx = Math.max(0, Math.abs(p.x - (x + .5) * TILE_SIZE) - TILE_SIZE / 2);
        const dz = Math.max(0, Math.abs(p.z - (z + .5) * TILE_SIZE) - TILE_SIZE / 2);
        const distance = Math.hypot(dx, dz);
        if (distance > 1500) continue;
        const kind = distance <= 150 ? 'lod0' : distance <= 500 ? 'lod1' : 'lod2';
        jobs.push({ id, tile, kind, priority: d === 0 ? 2 : d === 1 ? (kind === 'lod0' ? 2.5 : 3) : 3 + distance / TILE_SIZE });
        continue;
      }
      const nearby = (x === cx || x === nx) && (z === cz || z === nz);
      const detail = nearby || (bias === 0 && d <= 1);
      jobs.push({ id, tile, kind: detail ? 'lod0' : 'lod1', priority: nearby && d ? 2.5 : 2 + d });
    }
  return jobs.sort((a, b) => a.priority - b.priority);
}

export interface Loaded {
  /** Attach only after checking this request is still current. */
  mount(): void;
  dispose(): void;
}
/** Filled by the GLB loader only when diagnostics are enabled. Measurements
 * use elapsed time, so overlapping decodes must not be summed as CPU time. */
export interface TileMetrics {
  bytes?: number;
  fetchMs?: number;
  decodeMs?: number;
  geometryBytes?: number;
}
export interface TileTiming extends TileMetrics {
  key: string;
  status: 'mounted' | 'cancelled' | 'error';
  /** Main-thread performance.now() at the start of the loader call. */
  startMs: number;
  queueMs: number;
  /** Includes fetch, parse and preparation. Excludes queue and mount. */
  loadMs: number;
  mountMs: number;
}
type Entry = { job: Job; cancel: AbortController; loaded?: Loaded };
const key = (j: Job) => j.id + '/' + j.kind;
/** Limit downloads, keep the old visual through LOD transitions, cancel late decodes. */
export class TileStreamer {
  private entries = new Map<string, Entry>();
  private wanted = new Map<string, Job>();
  private backlog: Job[] = [];
  private active = 0;
  private activeVisuals = 0;
  private notifyLaunch?: () => void;
  private lastPlan?: { x: number; z: number; radius: number; bias: number; dx: number; dz: number };
  private retry = new Map<string, number>();
  private timings?: TileTiming[];
  private queuedAt?: Map<string, number>;
  private closed = false;
  private max: number;
  private load: (job: Job, signal: AbortSignal, metrics?: TileMetrics) => Promise<Loaded>;
  private onError: (error: unknown, job: Job) => void;
  private manifest: Manifest;
  constructor(manifest: Manifest, load: TileStreamer['load'], onError: TileStreamer['onError'], max = 4, diagnostics = false) {
    this.manifest = manifest;
    this.load = load;
    this.onError = onError;
    this.max = max;
    if (diagnostics) this.timings = [];
  }
  /** One batch per diagnostics frame, including loads completed at spawn. */
  takeTimings(): TileTiming[] {
    if (!this.timings?.length) return [];
    const batch = this.timings;
    this.timings = [];
    return batch;
  }
  /** Mounted GLBs only. Fetches in flight and decoded but superseded jobs don't count. */
  mounted() {
    const result: string[] = [];
    for (const [key, entry] of this.entries) if (entry.loaded) result.push(key);
    return result;
  }
  /** Gate the first controllable frame on the inner visual and physics ring.
   * Long-distance scenery keeps streaming during play. */
  waitForSpawn(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.notifyLaunch) return Promise.reject(Error('Already waiting for spawn'));
    const jobs = [...this.wanted.values()];
    if (this.closed || !jobs.some(j => j.priority === 0)) return Promise.reject(Error('No tiles at launch point'));
    const inner = jobs.filter(j => j.priority <= 3).map(key);
    return new Promise<void>((resolve, reject) => {
      const check = () => {
        const cancelled = this.closed || signal.aborted || inner.some(k => !this.wanted.has(k));
        if (!cancelled && !inner.every(k => this.entries.get(k)?.loaded)) return;
        signal.removeEventListener('abort', check);
        this.notifyLaunch = undefined;
        if (cancelled) reject(signal.reason ?? new DOMException('Launch cancelled', 'AbortError'));
        else resolve();
      };
      signal.addEventListener('abort', check, { once: true });
      this.notifyLaunch = check;
      check();
    });
  }
  progress() {
    let pending = 0;
    for (const k of this.wanted.keys()) if (!this.entries.get(k)?.loaded) pending++;
    return { wanted: this.wanted.size, pending, active: this.active, retry: this.retry.size };
  }
  update(p: XYZ, radius = 3, bias = 0) {
    if (this.closed) return;
    const x = tileIndex(p.x), z = tileIndex(p.z);
    const dx = this.manifest.synthetic ? adjacent(p.x, x) : Math.floor(p.x / 5);
    const dz = this.manifest.synthetic ? adjacent(p.z, z) : Math.floor(p.z / 5);
    const prev = this.lastPlan;
    const unchanged = prev && prev.x === x && prev.z === z && prev.radius === radius &&
      prev.bias === bias && prev.dx === dx && prev.dz === dz;
    if (unchanged && !this.retry.size) return;
    const now = Date.now();
    // A failed request used to rebuild and sort the entire plan on every
    // animation frame throughout its three-second retry delay.
    if (unchanged && !this.readyToRetry(now)) return;
    this.lastPlan = { x, z, radius, bias, dx, dz };
    const jobs = planTiles(this.manifest, p, radius, bias);
    this.wanted = new Map(jobs.map((j) => [key(j), j]));
    this.notifyLaunch?.();
    for (const k of this.retry.keys()) if (!this.wanted.has(k)) this.retry.delete(k);
    for (const [k, e] of this.entries) {
      if (this.wanted.has(k)) continue;
      if (e.loaded && e.job.kind !== 'collider' && visuals.some(kind => {
        const alt = e.job.id + '/' + kind;
        return this.wanted.has(alt) && !this.entries.get(alt)?.loaded;
      })) continue;
      this.remove(k);
    }
    this.backlog = jobs.filter((j) => {
      const k = key(j);
      if (this.entries.has(k) || (this.retry.get(k) ?? 0) > now) return false;
      this.retry.delete(k);
      return true;
    });
    if (this.timings) {
      const at = performance.now();
      const next = new Map<string, number>();
      for (const job of this.backlog) {
        const k = key(job);
        next.set(k, this.queuedAt?.get(k) ?? at);
      }
      this.queuedAt = next;
    }
    this.pump();
  }
  private readyToRetry(now: number) {
    for (const at of this.retry.values()) if (at <= now) return true;
    return false;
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
      // Avoid a burst of main-thread GLTF decodes during a tile handoff.
      // Keep fetch slots free for incoming worker colliders at every preset.
      if (this.backlog[0].kind !== 'collider' && this.activeVisuals >= Math.ceil(this.max / 2)) return;
      const job = this.backlog.shift()!,
        k = key(job);
      if (this.entries.has(k)) continue;
      this.active++;
      if (job.kind !== 'collider') this.activeVisuals++;
      const e: Entry = { job, cancel: new AbortController() };
      this.entries.set(k, e);
      void this.run(k, e);
    }
  }
  private async run(k: string, entry: Entry) {
    const { job, cancel } = entry;
    const startMs = this.timings ? performance.now() : 0;
    const sample: TileTiming | undefined = this.timings ? {
      key: k, status: 'cancelled', startMs, queueMs: startMs - (this.queuedAt?.get(k) ?? startMs),
      loadMs: 0, mountMs: 0,
    } : undefined;
    this.queuedAt?.delete(k);
    try {
      const asset = await this.load(job, cancel.signal, sample);
      if (sample) sample.loadMs = performance.now() - startMs;
      if (this.entries.get(k) !== entry) {
        asset.dispose();
        return;
      }
      entry.loaded = asset;
      asset.mount();
      if (sample) {
        sample.mountMs = performance.now() - startMs - sample.loadMs;
        sample.status = 'mounted';
      }
      if (job.kind !== 'collider') {
        for (const kind of visuals) if (kind !== job.kind) this.remove(job.id + '/' + kind);
      }
      this.notifyLaunch?.();
    } catch (error) {
      if (sample && !entry.loaded) sample.loadMs = performance.now() - startMs;
      if (this.entries.get(k) !== entry) return;
      if (sample) sample.status = 'error';
      this.remove(k);
      this.retry.set(k, Date.now() + 3000);
      this.onError(error, job);
    } finally {
      if (sample && this.timings) {
        // Bound diagnostics even if the frame observer is suspended.
        if (this.timings.length >= 256) this.timings.shift();
        this.timings.push(sample);
      }
      this.active--;
      if (job.kind !== 'collider') this.activeVisuals--;
      this.pump();
    }
  }
  dispose() {
    this.closed = true;
    this.backlog = [];
    this.queuedAt?.clear();
    this.notifyLaunch?.();
    for (const k of this.entries.keys()) this.remove(k);
    this.retry.clear();
    this.wanted.clear();
  }
}
