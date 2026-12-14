/**
 * The GT-Like pit-lane panel's readings: whether it shows, how far through the lane the car is, and the stop's
 * likely length before the crew starts. Pure, so scripts/verify/verify-gt-like-hud.ts checks it headlessly.
 */
import type { CarTelemetry, PitTelemetry } from "@/types/f1";

/** A typical tyre change (s): a clean stop is 2.2–3.0 s (pit-stop.ts `tyreChangeS`), most are clean */
export const TYPICAL_TYRE_CHANGE_S = 2.6;

/** The panel shows in the pit lane only: in the lane, the box, the crew's work and the release out of it */
export function pitPanelShown(t: Pick<CarTelemetry, "pit" | "pitLane" | "race">): boolean {
  if (t.race?.phase === "finished" || t.race?.phase === "lights") return false;
  const phase = t.pit?.phase;
  if (phase === "lane" || phase === "box" || phase === "servicing" || phase === "released") return true;
  return Boolean(t.pitLane) && Boolean(t.pit);
}

/**
 * The stop's length (s) and whether it is known: the crew's own count once at work or done, else a typical tyre
 * change or the repairs if those take longer (the crew works on both at once)
 */
export function stopEstimate(pit: Pick<PitTelemetry, "phase" | "serviceTotalS" | "repairS" | "strategy">): { seconds: number; exact: boolean } {
  if ((pit.phase === "servicing" || pit.phase === "released") && pit.serviceTotalS > 0) return { seconds: pit.serviceTotalS, exact: true };
  const repair = pit.strategy.repairDamage ? Math.max(0, pit.repairS) : 0;
  return { seconds: Math.max(TYPICAL_TYRE_CHANGE_S, repair), exact: false };
}

/** The speed against the lane's limit as a bar (0..1, the limit at `LIMIT_AT`): room on the bar to show going over */
export const LIMIT_AT = 0.8;
export function limitBarFraction(speedKmh: number, limitKmh: number): number {
  if (!(limitKmh > 0) || !Number.isFinite(speedKmh)) return 0;
  return Math.min(1, Math.max(0, (Math.abs(speedKmh) / limitKmh) * LIMIT_AT));
}
