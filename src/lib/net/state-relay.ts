/**
 * The bundled relay of car states: whoever passes cars on (the race server, a big room's server, a room's host)
 * collects the newest state of each car over a tick, then sends every receiver ONE message with the others' cars
 * (state-codec.ts bundles) in place of one message per car. At 24 cars that is 24 messages a tick where it was 552.
 *
 * The packets put in here have been checked already (decodeState, sanitizePacket, who sent them, the car rule): this
 * only keeps the newest of each car and builds the bundles. No three.js and no DOM: the Worker imports this file.
 */
import { encodeBundles, encodeState, stateInfoJson, type StatePacketFields } from './state-codec';

/** How often a server relay sends its bundles (ms): every car sends at RACE_SERVER_STATE_SEND_HZ (20 Hz) */
export const SERVER_RELAY_INTERVAL_MS = 50;

/** What a flush sent: packets put in, messages out, bytes out */
export interface RelayFlushStats {
  cars: number;
  messages: number;
  bytes: number;
}

export class StateRelay<S> {
  /** Each car's newest state this tick, who it came from, and whether a packet of the tick carried its slow fields */
  private pending = new Map<string, { from: S; pkt: StatePacketFields; info: boolean }>();

  /**
   * A car's state for the next bundles (a newer one of the same car replaces it). `withInfo`: it carried its slow
   * fields, which then go along even if a later packet of the tick did not, so a receiver never misses them
   */
  put(from: S, pkt: StatePacketFields, withInfo: boolean): void {
    const prev = this.pending.get(pkt.peerId);
    if (prev && (pkt.seq ?? 0) < (prev.pkt.seq ?? 0) && prev.from === from) return;
    this.pending.set(pkt.peerId, { from, pkt, info: withInfo || (prev?.info ?? false) });
  }

  get size(): number {
    return this.pending.size;
  }

  /** Forgets a car's state not yet sent (it left, or was taken off the road) */
  drop(peerId: string): void {
    this.pending.delete(peerId);
  }

  /**
   * Sends each receiver the tick's cars it should get, in as few bundles as fit, then starts the next tick empty.
   * `include` says whether a car (by who sent it) goes to a receiver; by default every car but the receiver's own.
   */
  flush<R = S>(
    receivers: Iterable<R>,
    send: (to: R, bundle: ArrayBuffer) => void,
    include: (to: R, from: S) => boolean = (to, from) => (to as unknown) !== from,
  ): RelayFlushStats {
    const stats: RelayFlushStats = { cars: this.pending.size, messages: 0, bytes: 0 };
    if (this.pending.size === 0) return stats;
    const encoded = [...this.pending.values()].map((e) => ({
      from: e.from,
      bytes: new Uint8Array(encodeState(e.pkt, e.info ? stateInfoJson(e.pkt) : undefined)),
    }));
    this.pending.clear();
    for (const to of receivers) {
      const mine = encoded.filter((e) => include(to, e.from));
      if (mine.length === 0) continue;
      for (const bundle of encodeBundles(mine.map((e) => e.bytes))) {
        send(to, bundle);
        stats.messages++;
        stats.bytes += bundle.byteLength;
      }
    }
    return stats;
  }
}
