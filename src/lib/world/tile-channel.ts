// SPDX-License-Identifier: AGPL-3.0-or-later
import { embeddedDriver } from './bundled';
import type { DecodeReply, TilePacket } from './tile-packets';
import type { Job } from './tile-streamer';

/** A dedicated short-lived decode queue. Physics can keep stepping while
 * Meshopt decompresses city geometry and prepares GPU buffers. */
export function tileChannel(base: string, drive: AbortSignal, revision?: string) {
  drive.throwIfAborted();
  const pending = new Map<number, (reply: DecodeReply) => void>();
  let next = 0;
  let worker: Worker | undefined;
  function stop(error: string) {
    worker?.terminate();
    worker = undefined;
    for (const [ticket, settle] of pending) settle({ ticket, error });
  }
  drive.addEventListener('abort', () => stop('Drive cancelled'), { once: true });
  function start() {
    const w = process.env.NEXT_PUBLIC_PORTABLE === '1'
      ? embeddedDriver('@tiles') ?? new Worker(base + '/_next/static/tile-worker.js', { type: 'module' })
      : new Worker(new URL('./tile-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }: MessageEvent<DecodeReply>) => pending.get(data.ticket)?.(data);
    w.onerror = e => stop(e.message || 'Tile worker failed');
    w.onmessageerror = () => stop('Unreadable tile worker response');
    return w;
  }
  return (job: Job, bytes: ArrayBuffer, signal: AbortSignal) =>
    new Promise<TilePacket>((resolve, reject) => {
      drive.throwIfAborted();
      signal.throwIfAborted();
      const w = worker ??= start();
      const ticket = ++next;
      function cleanup() {
        pending.delete(ticket);
        signal.removeEventListener('abort', abort);
      }
      function abort() {
        cleanup();
        reject(signal.reason);
      }
      signal.addEventListener('abort', abort, { once: true });
      pending.set(ticket, ({ packet, error }) => {
        cleanup();
        if (packet) resolve(packet);
        else reject(new Error(job.id + ': ' + error));
      });
      try { w.postMessage({ ticket, job, bytes, revision }, [bytes]); }
      catch (error) { cleanup(); reject(error); }
    });
}
