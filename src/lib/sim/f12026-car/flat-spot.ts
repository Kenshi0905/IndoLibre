/**
 * Physical flat-spot radius geometry (`src/lib/sim/f12026-car/flat-spot.ts`).
 *
 * A lock-up wears a narrow patch of tread around one circumferential sector of the tyre. Instead of treating a flat
 * spot purely as a flat grip penalty plus a synthetic cosine thump, this module evaluates the local radius drop
 * `deltaR_flat(rotationRad)` enveloped across the contact-patch length, plus its time derivative `d(deltaR_flat)/dt`
 * for vertical tyre damping.
 *
 * Subtracting `deltaR_flat` from the unloaded radius `R0` in the tyre's vertical contact deflection physically excites
 * the unsprung mass once per revolution:
 * - normal load `Fz` dips as the flattened sector passes through the patch and rebounds on exit,
 * - the load dip reduces peak braking force right at the worn sector, creating a natural tendency to re-lock on the
 *   same spot under subsequent braking,
 * - the once-per-revolution `Fz` oscillation feeds into the steering kingpin moment as a zero-mean vibration rather
 *   than a steady steering pull.
 */

const TWO_PI = 2 * Math.PI;

/** Minimum `flatSpotSeverity` below which radius geometry is bypassed (clean tyres stay bit-identical). */
export const FLAT_SPOT_ACTIVE_SEVERITY = 0.005;

/**
 * Local tread-radius loss per unit of excess circumferential sector wear (m per unit wear).
 * Since `flatSpotSeverity = min(1, (maxSecW - minSecW) * 18)`, full severity (`1.0`, excess wear `1/18 ≈ 0.0556`)
 * produces ~2.3 mm enveloped peak drop (~2.8 mm raw cap) — a realistic severe race flat spot (~80 mm chord on a 330 mm
 * tyre) that excites 300–1200 N peak-to-peak vertical load oscillation at highway/track speeds without launching the
 * hub off the road.
 */
export const FLAT_SPOT_DROP_PER_WEAR_M = 0.05;

/** Hard cap on local radius loss from a flat spot (m). */
export const FLAT_SPOT_MAX_DROP_M = 0.0028;

/**
 * Residual share of the synthetic `flatSpotThumpNm` kept alongside the physical `Fz` kingpin vibration.
 * Physical `Fz` oscillation through KPI/caster weight-jacking and high-passed scrub kick supplies roughly half of the
 * steering-wheel vibration; keeping 0.45 of the non-rectifying shake preserves tactile DD-wheel feedback without
 * double-counting or introducing a DC steering pull.
 */
export const FLAT_SPOT_SYNTHETIC_FFB_SHARE = 0.45;

export interface FlatSpotSample {
  /** Enveloped local radius reduction at the current wheel angle (m, >= 0). */
  radiusDropM: number;
  /** Time derivative d(radiusDropM)/dt from wheel rotation (m/s), for tyre vertical damping. */
  radiusDropRateMs: number;
}

export function createFlatSpotSample(): FlatSpotSample {
  return { radiusDropM: 0, radiusDropRateMs: 0 };
}

/** Linearly interpolate periodic sector array at continuous index `u` (sector `k` centred at `u = k`). */
function samplePeriodicLinear(arr: ArrayLike<number>, n: number, u: number): number {
  const wrapped = ((u % n) + n) % n;
  const i0 = Math.floor(wrapped);
  const i1 = (i0 + 1) % n;
  const t = wrapped - i0;
  return arr[i0] + (arr[i1] - arr[i0]) * t;
}

/**
 * Evaluates the contact-patch-enveloped flat-spot radius drop and its rate of change at `rotationRad`.
 * Allocation-free: writes into `out` and returns it.
 */
export function evaluateFlatSpotGeometry(
  severity: number,
  rotationRad: number,
  omegaRadS: number,
  sectorWear: ArrayLike<number>,
  radiusM: number,
  patchHalfLengthM: number,
  out: FlatSpotSample
): FlatSpotSample {
  if (severity <= FLAT_SPOT_ACTIVE_SEVERITY || sectorWear.length === 0) {
    out.radiusDropM = 0;
    out.radiusDropRateMs = 0;
    return out;
  }

  const n = sectorWear.length;
  let minWear = sectorWear[0];
  let maxWear = sectorWear[0];
  for (let i = 1; i < n; i++) {
    const w = sectorWear[i];
    if (w < minWear) minWear = w;
    if (w > maxWear) maxWear = w;
  }
  if (maxWear - minWear <= 1e-6) {
    out.radiusDropM = 0;
    out.radiusDropRateMs = 0;
    return out;
  }

  // Sector k spans [k, k+1) in frac * n, with its centre at u = k
  const frac = ((rotationRad / TWO_PI) % 1 + 1) % 1;
  const u = frac * n - 0.5;

  // Envelope across the contact-patch half-length (in sector units): a longer footprint bridges narrow dents more smoothly
  const sectorArcM = (TWO_PI * Math.max(0.2, radiusM)) / n;
  const halfSpanSec = Math.max(0.18, Math.min(0.75, (patchHalfLengthM > 0.01 ? patchHalfLengthM : 0.06) / sectorArcM));

  const wC = Math.max(0, samplePeriodicLinear(sectorWear, n, u) - minWear);
  const wL = Math.max(0, samplePeriodicLinear(sectorWear, n, u - halfSpanSec) - minWear);
  const wR = Math.max(0, samplePeriodicLinear(sectorWear, n, u + halfSpanSec) - minWear);

  const envelopedWear = 0.5 * wC + 0.25 * (wL + wR);
  const rawDrop = envelopedWear * FLAT_SPOT_DROP_PER_WEAR_M;
  const dropM = rawDrop < FLAT_SPOT_MAX_DROP_M ? rawDrop : FLAT_SPOT_MAX_DROP_M;

  // Central-difference slope d(drop)/d(theta) * omega for smooth vertical tyre damping
  const dWearDU = (wR - wL) / (2 * halfSpanSec);
  const dDropDTheta = dWearDU * FLAT_SPOT_DROP_PER_WEAR_M * (n / TWO_PI);
  out.radiusDropM = dropM;
  out.radiusDropRateMs = rawDrop < FLAT_SPOT_MAX_DROP_M ? dDropDTheta * omegaRadS : 0;
  return out;
}
