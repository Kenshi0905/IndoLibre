/**
 * The GT-Like running order's connection meter: five steps for each other driver online, from the round trip and the
 * packets lost (multiplayer-sync.ts `PeerNetStats`, polled about once a second). Pure, so
 * scripts/verify/verify-gt-like-hud.ts checks it headlessly.
 */
import type { PeerNetStats } from "@/lib/sim/multiplayer-sync";

export const NET_STEPS = 5;

/** Round trips (ms) under which a driver keeps 5, 4, 3 and 2 steps; past the last, 1 */
const RTT_STEPS = [70, 120, 180, 260] as const;
/** Losses (%) that take a step off, and two */
const LOSS_ONE = 2;
const LOSS_TWO = 8;

/** Steps lit (1..5) for a driver's connection; 0 while it is still being measured (no round trip yet) */
export function netSteps(stats: Pick<PeerNetStats, "rttMs" | "lossPct"> | undefined): number {
  if (!stats || stats.rttMs === null || !Number.isFinite(stats.rttMs)) return 0;
  let steps = NET_STEPS;
  for (const limit of RTT_STEPS) {
    if (stats.rttMs < limit) break;
    steps--;
  }
  const loss = Number.isFinite(stats.lossPct) ? stats.lossPct : 0;
  if (loss >= LOSS_TWO) steps -= 2;
  else if (loss >= LOSS_ONE) steps -= 1;
  return Math.max(1, steps);
}

/**
 * The connection of the driver on a running-order row: by name where the race names its drivers (a code can be
 * shared and is made unique by the race), else by code
 */
export function netStatsFor(
  stats: readonly PeerNetStats[] | undefined,
  row: { driverCode: string; name?: string; isPlayer: boolean },
): PeerNetStats | undefined {
  if (!stats || stats.length === 0 || row.isPlayer) return undefined;
  if (row.name) {
    for (const s of stats) if (s.name === row.name) return s;
  }
  for (const s of stats) if (s.code === row.driverCode) return s;
  return undefined;
}
