/**
 * Dry-road contact-skin flash heating and Williams-Landel-Ferry (WLF) viscoelastic overheating grip loss
 * (`src/lib/sim/f12026-car/tyre-flash-thermal.ts`).
 *
 * The lumped 3-layer tyre thermal network (`VehiclePhysics.ts`) tracks a 1-2 mm tread surface node
 * (`surfaceHeatCapacity` ≈ 1500-1800 J/K, cooling time constant ~10-12 s) over the tread bulk and carcass liner.
 * Under heavy sliding past peak grip (prolonged drift/understeer scrub, brake lockups, or wheelspin bursts), shear
 * work concentrates in a thin ~0.2 mm contact skin (low thermal mass ~300 J/K) much faster than the bulk surface can
 * absorb it, shifting the elastomer's viscoelastic loss peak via the WLF time-temperature superposition relation
 * (Pacejka, Tire and Vehicle Dynamics ch. 1; Milliken, Race Car Vehicle Dynamics ch. 2).
 *
 * Design invariants:
 * - Strictly 1.000 inside the compound's normal operating window when driven at or below peak slip, preserving steady
 *   cornering, braking, and FFB baseline behaviour.
 * - Drops available grip by ~8-14% after a sustained heavy slide, lockup, or wheelspin burst on racing slicks, and
 *   recovers smoothly over ~3-6 s of clean rolling as the thin skin conducts back into the surface and air/road.
 * - Scales by tyre class (sharper on F1/GT3/prototype slicks and overheated rain compounds, milder on classic/street
 *   tyres) and by simulation realism (`realismThermalGrip`).
 * - Water film on the road quenches dry micro-asperity flash heating; wet/aquaplaning grip curves remain untouched.
 */
import type { TyresCompoundData } from './F12026CarConfig';

/** Heat capacity of the thin contact skin across the whole tread (J/K at front-tyre reference size) */
export const FLASH_HEAT_CAPACITY_JK = 300;
/** Share of frictional heat entering the surface that briefly concentrates in the thin contact skin */
const FLASH_POWER_SHARE = 0.36;
/**
 * Normalised combined slip (`combinedSlip`, 1 = peak) where excess macro-sliding flash heating begins and saturates.
 * Starting just past the C¹-flat peak crest (`1.05`) ensures steady limit cornering at/near peak grip never builds
 * flash heat while true over-slipping, sustained slides and lock-ups heat the thin contact skin rapidly.
 */
const FLASH_SLIP_ONSET = 1.05;
const FLASH_SLIP_FULL = 1.55;
/** Cooling time constant of the thin contact skin back to the tread surface node at rest (s) */
const FLASH_COOL_TAU_BASE_S = 3.4;
/** Soft saturation ceiling on skin-to-surface temperature excess (°C) */
const FLASH_DELTA_CAP_C = 72;
/** Water-film quenching of dry micro-asperity flash heating at full wetness */
const FLASH_WET_QUENCH = 0.65;

/** Headroom above the compound's peak thermal window (°C) before viscoelastic overheating loss begins */
const SURFACE_OVERHEAT_MARGIN_C = 16;
/** Headroom above the compound's peak thermal window (°C) for bulk/carcass overheating */
const BULK_OVERHEAT_MARGIN_C = 10;
/** Standard elastomer WLF shift constants (C1 = 8.86, C2 = 101.6 K) */
const WLF_C1 = 8.86;
const WLF_C2 = 101.6;
/** Viscoelastic hot-side decay rate in (log10 a_T)^2 */
const WLF_HOT_DECAY_K = 0.0102;
/** Minimum dry viscoelastic overheat multiplier (prevents ice-like collapse under extreme abuse) */
const DRY_OVERHEAT_FLOOR = 0.78;

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (x <= edge0) return 0;
  if (x >= edge1) return 1;
  const t = (x - edge0) / (edge1 - edge0);
  return t * t * (3 - 2 * t);
}

/**
 * Class-appropriate dry viscoelastic overheat sensitivity for a compound:
 * - F1 slicks: sharpest (1.05)
 * - Rain compounds run hot on a dry road: sharp (1.00)
 * - GT3 / Prototype / LMDh / JGTC slicks: sharp (0.95)
 * - Classic / vintage racing tyres: moderate (0.65)
 * - Road / street tyres: milder (0.50)
 */
export function dryOverheatSensitivityForCompound(td: TyresCompoundData): number {
  if (td.thermalData.dryOverheatSensitivity !== undefined) {
    return Math.max(0, Math.min(1.5, td.thermalData.dryOverheatSensitivity));
  }
  const wetTraits = td.wetTraits;
  // Dedicated rain compounds (inters / full wets) carry a strongly shifted cold silica window and cook rapidly when dry
  if (wetTraits && wetTraits.tempShiftC < -5) {
    return 1.0;
  }
  const dy = td.modelData.Dy0;
  const hotWin = td.thermalData.optimalTempC[1];
  const cSurf = td.thermalData.surfaceHeatCapacity;
  // Road / street tyres: lower grip, smaller thermal mass, and treaded street blocks resist sudden glassy reversion
  if (cSurf <= 1200 && dy <= 1.30) return 0.50;
  // F1 slicks operate in a high, narrow thermal window (>= 100 C upper edge)
  if (hotWin >= 100) return 1.05;
  // GT3 / prototype / LMDh / JGTC slicks
  if (dy >= 1.50 && cSurf >= 1400) return 0.95;
  // Classic / vintage racing tyres
  return 0.65;
}

/**
 * Advances each band's thin contact-skin flash temperature excess (`bandFlashC[0..2]`, °C above `bandTempsC[b]`)
 * using an unconditionally stable implicit Euler step. Allocation-free.
 *
 * Returns the contact-pressure-weighted mean flash excess (°C) for diagnostics/telemetry.
 */
export function stepBandFlashTemps(
  bandFlashC: [number, number, number],
  bandLoadShares: readonly [number, number, number],
  fricInW: number,
  combinedSlip: number,
  speedMs: number,
  wetness: number,
  thermalSize: number,
  dt: number
): number {
  if (!(dt > 0) || !Number.isFinite(dt)) {
    return bandLoadShares[0] * bandFlashC[0] + bandLoadShares[1] * bandFlashC[1] + bandLoadShares[2] * bandFlashC[2];
  }
  const slideFrac = smoothstep(FLASH_SLIP_ONSET, FLASH_SLIP_FULL, Number.isFinite(combinedSlip) ? combinedSlip : 0);
  const w = wetness > 0 ? (wetness > 1 ? 1 : wetness) : 0;
  const quench = 1 - FLASH_WET_QUENCH * w;
  const qTotal = slideFrac > 0 && fricInW > 0 ? FLASH_POWER_SHARE * fricInW * slideFrac * quench : 0;

  const cFlash = FLASH_HEAT_CAPACITY_JK * (thermalSize > 0.2 ? thermalSize : 1);
  // Faster rolling exposes the thin contact skin to cooler air and tarmac more rapidly; water accelerates quenching
  const v = speedMs > 0 ? speedMs : 0;
  const tauCool = FLASH_COOL_TAU_BASE_S / (1 + 0.012 * v + 1.8 * w);
  const invDenom = 1 / (1 + dt / tauCool);
  const dtOverC = dt / cFlash;

  for (let b = 0; b < 3; b++) {
    const prev = bandFlashC[b] > 0 && Number.isFinite(bandFlashC[b]) ? bandFlashC[b] : 0;
    const headroom = prev < FLASH_DELTA_CAP_C ? 1 - prev / FLASH_DELTA_CAP_C : 0;
    const qBand = qTotal * (bandLoadShares[b] * 3) * headroom;
    const next = (prev + qBand * dtOverC) * invDenom;
    bandFlashC[b] = next > 0 ? (next < FLASH_DELTA_CAP_C ? next : FLASH_DELTA_CAP_C) : 0;
  }

  return bandLoadShares[0] * bandFlashC[0] + bandLoadShares[1] * bandFlashC[1] + bandLoadShares[2] * bandFlashC[2];
}

/**
 * Evaluates the dry-road WLF viscoelastic overheating grip multiplier (<= 1.0) across the three contact strips,
 * weighted by each strip's contact-pressure share. Allocation-free for the 2 kHz substep loop.
 *
 * Returns exactly 1.0 whenever every band's skin temperature (`bandTempsC + bandFlashC`) and bulk temperature
 * (`bandCarcassTempsC`) lie within the compound's hot operating window plus margin.
 */
export function evaluateDryOverheatGrip(
  bandTempsC: readonly [number, number, number],
  bandFlashC: readonly [number, number, number],
  bandCarcassTempsC: readonly [number, number, number],
  bandLoadShares: readonly [number, number, number],
  hotWindowC: number,
  sensitivity: number
): number {
  if (!(sensitivity > 0)) return 1;
  const surfOnset = hotWindowC + SURFACE_OVERHEAT_MARGIN_C;
  const bulkOnset = hotWindowC + BULK_OVERHEAT_MARGIN_C;
  const d0s = bandTempsC[0] + bandFlashC[0] - surfOnset;
  const d1s = bandTempsC[1] + bandFlashC[1] - surfOnset;
  const d2s = bandTempsC[2] + bandFlashC[2] - surfOnset;
  const d0b = bandCarcassTempsC[0] - bulkOnset;
  const d1b = bandCarcassTempsC[1] - bulkOnset;
  const d2b = bandCarcassTempsC[2] - bulkOnset;
  const d0 = d0s > d0b ? d0s : d0b;
  const d1 = d1s > d1b ? d1s : d1b;
  const d2 = d2s > d2b ? d2s : d2b;
  // Fast path: all three bands inside normal operating window (most of every clean lap)
  if (!(d0 > 0) && !(d1 > 0) && !(d2 > 0)) return 1;

  let g0 = 1;
  if (d0 > 0) {
    const c = d0 > 160 ? 160 : d0;
    const logAt = (-WLF_C1 * c) / (WLF_C2 + c);
    g0 = 1 - sensitivity * (1 - Math.exp(-WLF_HOT_DECAY_K * logAt * logAt));
    if (g0 < DRY_OVERHEAT_FLOOR) g0 = DRY_OVERHEAT_FLOOR;
  }
  let g1 = 1;
  if (d1 > 0) {
    const c = d1 > 160 ? 160 : d1;
    const logAt = (-WLF_C1 * c) / (WLF_C2 + c);
    g1 = 1 - sensitivity * (1 - Math.exp(-WLF_HOT_DECAY_K * logAt * logAt));
    if (g1 < DRY_OVERHEAT_FLOOR) g1 = DRY_OVERHEAT_FLOOR;
  }
  let g2 = 1;
  if (d2 > 0) {
    const c = d2 > 160 ? 160 : d2;
    const logAt = (-WLF_C1 * c) / (WLF_C2 + c);
    g2 = 1 - sensitivity * (1 - Math.exp(-WLF_HOT_DECAY_K * logAt * logAt));
    if (g2 < DRY_OVERHEAT_FLOOR) g2 = DRY_OVERHEAT_FLOOR;
  }
  const weighted = bandLoadShares[0] * g0 + bandLoadShares[1] * g1 + bandLoadShares[2] * g2;
  return weighted < DRY_OVERHEAT_FLOOR ? DRY_OVERHEAT_FLOOR : weighted > 1 ? 1 : weighted;
}
