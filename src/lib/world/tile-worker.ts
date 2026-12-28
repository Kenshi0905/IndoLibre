// SPDX-License-Identifier: AGPL-3.0-or-later
import { decodeTile, transfers, type DecodeJob } from './tile-packets';
import plan from './bazaar-plan.json';
import { bazaarGeometry, type MarketLayout } from './bazaar-geometry';

self.addEventListener('message', async ({ data: { ticket, job, bytes, revision } }: MessageEvent<DecodeJob>) => {
  try {
    const packet = await decodeTile(job, bytes);
    const layout = revision === plan.revision && (plan.tiles as Record<string,MarketLayout>)[job.id];
    if (layout && 'batches' in packet && job.kind !== 'lod2') {
      const ox=job.tile.x*500, oz=job.tile.z*500;
      if (job.kind === 'lod0') packet.market = bazaarGeometry(layout,ox,oz);
      const rows=(layout.trees??[]).map(([x,y,z,h,r,species,seed])=>
        [Number(x)-ox,y,Number(z)-oz,h,r,species,seed,'market',1]);
      packet.extras.vegetation=rows.concat((packet.extras.vegetation??[]) as (string|number)[][]);
    }
    self.postMessage({ ticket, packet }, { transfer: transfers(packet) });
  } catch (e) {
    self.postMessage({ ticket, error: String(e) });
  }
});
