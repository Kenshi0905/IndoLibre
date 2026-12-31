// SPDX-License-Identifier: AGPL-3.0-or-later
import { decodeTile, transfers, type DecodeJob } from './tile-packets';
import plan from './bazaar-plan.json';
import cda from './cda-plan.json';
import { blockWalls } from './cda-blocks';
import { forestFloor } from './cda-floor';
import { packStreetCells } from './street-range';
import { bazaarGeometry, type MarketLayout } from './bazaar-geometry';

self.addEventListener('message', async ({ data: { ticket, job, bytes, revision } }: MessageEvent<DecodeJob>) => {
  try {
    const packet = await decodeTile(job, bytes);
    if (job.kind !== 'lod2') {
      // These street plans are disjoint and tied to a specific graph.
      const market = revision===plan.revision ? (plan.tiles as Record<string,MarketLayout>)[job.id] : undefined;
      const packed = revision===cda.revision ? (cda.tiles as Record<string,string>)[job.id] : undefined;
      const layout:MarketLayout|undefined = packed ? JSON.parse(packed) : market;
      const crossing=job.kind==='collider' && revision===cda.revision
        ? (cda.crossings as Record<string,number[][]>)[job.id] : undefined;
      if (layout || crossing) {
        const ox=job.tile.x*500, oz=job.tile.z*500;
        if ('roads' in packet) {
          if (layout?.blocks || crossing) {
            packet.walls=blockWalls([...(layout?.blocks??[]),...(crossing??[])],ox,oz,packet.walls);
          }
        } else if(layout) {
          const field=packed && (cda.floor as Record<string,string>)[job.id];
          if(field) forestFloor(packet.batches,field);
          if (job.kind==='lod0') {
            packet.market=bazaarGeometry(layout,ox,oz);
            if(packed) packStreetCells(packet.market);
          }
          else if (layout.blocks) packet.market=bazaarGeometry({fronts:[],blocks:layout.blocks},ox,oz,true);
          const rows=(layout.trees??[]).map(([x,y,z,h,r,species,seed])=>
            [Number(x)-ox,y,Number(z)-oz,h,r,species,seed,species==='tree'?'wc10':'market',1]);
          packet.extras.vegetation=rows.concat((packet.extras.vegetation??[]) as (string|number)[][]);
        }
      }
    }
    self.postMessage({ ticket, packet }, { transfer: transfers(packet) });
  } catch (e) {
    self.postMessage({ ticket, error: String(e) });
  }
});
