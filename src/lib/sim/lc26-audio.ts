/**
 * Multi-grid car sound bank for Web Audio (`/lc26/audio/` and `/gt3/audio/`).
 *
 * Engine, turbo and transmission loops are sampled across fixed parameter grids
 * (rpm × throttle, boost, drivetrain_speed), so crossfading neighbouring grid points with
 * pitch-matched playback rates reproduces continuous layer blending and pitch tracking.
 * Throttle → on-load blend uses `manifest.throttleCurve`.
 *
 * A bank with a `granular` section (an engine recorded as rev sweeps with their cycle positions) plays the player's
 * engine from the sweeps on the audio thread instead (`granular-engine.ts`), its loops left to the other cars and to
 * browsers without an AudioWorklet.
 *
 * `load()` resolves false when the manifest is absent so the caller can fall back to its
 * built-in procedural/sample layers.
 */

import { withBasePath } from '@/lib/base-path';
import {
  DEFAULT_GRANULAR_OPTIONS,
  GranularEngineNode,
  granularSupported,
  type GranularTrack,
  type GranularWeights,
} from './granular-engine';

export const LC26_AUDIO_DIR = '/lc26/audio/';

interface LoopEntry {
  file: string;
  layer: 'on' | 'off';
  channels: number;
  rms: number;
}
interface EngineEntry extends LoopEntry {
  rpm: number;
  /**
   * The loop's gain over rpm, [rpm, gain] (a bank ported from its FMOD events' own mix, port_ac_bank.py
   * `engineFromBank`): every loop of the layer sounds at once at its own gain, as the source's instruments do, with
   * `rpm` the speed it plays at its own pitch. Without it the layer's loops are anchors crossfaded with their neighbours
   */
  gain?: [number, number][];
  /**
   * With `gain`, the loop's own gain over the throttle, [throttle, gain], times its gain over rpm (a bank ported
   * automatically from its FMOD events: each instrument's own throttle curves, its layer's `throttleGain` flat)
   */
  throttle?: [number, number][];
  /**
   * Its playback rate over rpm, [rpm, rate], in place of rpm / `rpm` (an instrument with a pitch curve, one that does
   * not follow the revs, or one whose root is so far from where it plays that rpm / root leaves 0.25..4)
   */
  rate?: [number, number][];
}
interface TurboEntry extends LoopEntry {
  boost: number;
  /**
   * The loop's gain over the boost (bar, on `Lc26AudioManifest.turboMix`'s axis; a bank ported from its FMOD events): its
   * event's own curve, every such loop sounding at once, with `turboMix` for the view
   */
  gain?: [number, number][];
  /** With `gain`, its playback rate over the boost, [bar, rate] */
  rate?: [number, number][];
  /** With `gain`, its own gain over the throttle, [throttle, gain] */
  throttle?: [number, number][];
}
interface TransmissionEntry extends LoopEntry {
  drivetrainSpeed: number;
  /**
   * The loop's gain over road speed (km/h; a bank ported from its FMOD events): the one recording, pitched by speed, at
   * its event's level, with `Lc26AudioManifest.transmissionMix` for the throttle and the view
   */
  gain?: [number, number][];
  /**
   * Its playback rate over road speed, [km/h, rate], in place of speed / `drivetrainSpeed` (an event that picks among
   * several recordings by speed: each at its own root and pitch, silent off its range by its `gain`)
   */
  rate?: [number, number][];
  /** With `gain`, its own gain over the throttle, [throttle, gain] (recordings with throttle curves of their own) */
  throttle?: [number, number][];
  /** With `gain`, its gain over the engine's revs, [rpm, gain] (a recording gated on them, or with a curve on them) */
  rpm?: [number, number][];
  /**
   * Its track's three-band EQs, run live after the pitch change as its event runs them: a recording pitched over
   * octaves by speed moves through their bands, so its level and tone follow the speed (none baked into the file)
   */
  eq?: Eq3Stage[];
}

/**
 * An FMOD three-band EQ: `db` the low, mid and high bands' gains, `hz` the two crossovers, `slope` 0, 1 or 2 for 12, 24
 * or 48 dB per octave (Linkwitz-Riley crossovers, as port_ac_bank.py's `_effect_resp`)
 */
export interface Eq3Stage {
  db: [number, number, number];
  hz: [number, number];
  slope: number;
}

/**
 * A one-shot on an engine event's rpm sheet (port_ac_bank.py `rpmShots`): the source plays it once each time the revs
 * enter `range` ([lo, hi), hi null for open), at rpm / `rpm` while it sounds, its level its `gain` over rpm times its
 * `throttle` gain (both followed while it plays: its track's curves), starting `delayS` after the revs enter (the
 * runtime's start delay for an instrument its rpm sheet triggers). The MTRacing 496R's outside barks at full throttle
 * as an up-shift drops the revs through 7500, 7000, ... rpm
 */
export interface RpmShotEntry {
  file: string;
  fsbName?: string;
  channels: number;
  seconds: number;
  rpm: number;
  range: [number, number | null];
  gain: [number, number][];
  throttle: [number, number][];
  delayS?: number;
}
/** A raw bank sample looped as is (tyre skid, traction control) */
interface RawLoopEntry {
  file: string;
  channels: number;
  rms: number;
}
/** A skid loop with its event's own level and pitch (a bank ported from its FMOD events) */
interface SkidLoopEntry extends RawLoopEntry {
  /** Level at a full skid (`Lc26AudioInputs.skidAmount` 1) */
  gain?: number;
  /** Playback rate (the instrument's pitch), times `skidRate` */
  rate?: number;
}
/** The traction control's cut with its events' level and pitch per view, and their release after the cut */
interface TractionLoopEntry extends RawLoopEntry {
  gain?: Partial<Record<Lc26View, number>>;
  rate?: Partial<Record<Lc26View, number>>;
  /** Gain over the time since the cut ended (s), from its event's `decay` curve */
  release?: [number, number][];
  /**
   * A loop per view, the recording through that view's tracks' effects (their EQ and reverb), each at the view's
   * `gain` and `rate`, in place of `file` (which is then the outside's, for a player without them)
   */
  views?: Partial<Record<Lc26View, RawLoopEntry>>;
}
/**
 * An ambient loop (wind, tyres rolling, bodywork). With `gain`, its event's own curves: the gain and playback rate over
 * `param` (road speed in km/h, or the bodywork input 0..1) and the level per view
 */
interface AmbientLoopEntry extends RawLoopEntry {
  param?: 'speedKmh' | 'bodywork';
  gain?: [number, number][];
  rate?: [number, number][];
  view?: Record<Lc26View, number>;
}
interface OneshotEntry {
  file: string;
  fsbName?: string;
  role: string;
  channels: number;
  seconds: number;
  peak: number;
  /** Level and playback rate it plays at (a bank ported from its FMOD events: its event's, against the engine) */
  gain?: number;
  rate?: number;
}

/**
 * The backfire as the source's sounds.ini and events have it: one per lift, when the pedal has been at `triggerGas` or
 * more and comes down to `maxGas` or less between `minRpm` and `maxRpm`, from the view's `backfire_<view>` one-shots,
 * played with the chance its instrument has, a random pitch of up to `pitchJitterSt` semitones either way, and its
 * event's throttle curve on its level while it plays. In place of the lift-off pops and crackle
 */
/**
 * Listeners for the exhaust's pops and backfires as the sound plays them (Ultra's exhaust flames, ultra-particles.ts):
 * visual only, called after the sound is decided (they change nothing it does). `player`: its gain and its delay (s);
 * `opponent`: a near opponent's, by its id
 */
export const exhaustPopEvents: {
  player: ((gain: number, delayS: number) => void) | null;
  opponent: ((peerId: string, gain: number) => void) | null;
} = { player: null, opponent: null };

export interface BackfireSpec {
  triggerGas: number;
  maxGas: number;
  minRpm: number;
  maxRpm: number;
  throttleGain: Record<Lc26View, [number, number][]>;
  chance?: Partial<Record<Lc26View, number>>;
  pitchJitterSt?: Partial<Record<Lc26View, number>>;
}

/** The control unit's down-shift blip: the throttle up to `level` by `riseS`, held to `holdS`, back to none by `endS` */
export interface ShiftBlipSpec {
  level: number;
  riseS: number;
  holdS: number;
  endS: number;
}

/** One recorded rev sweep of a `granular` engine */
export interface GranularTrackEntry {
  file: string;
  layer: 'on' | 'off';
  /** The microphone it was recorded at (a key of `GranularSpec.mix`) */
  source: string;
  /** Its length in samples at the bank's `sampleRate`, which `grains` are counted in */
  samples: number;
  /** Where each engine cycle (two crank turns) starts, in samples: one more entry than there are cycles */
  grains: number[];
}

/** An engine played from its recorded sweeps, cycle by cycle (`granular-engine.ts`) */
export interface GranularSpec {
  tracks: GranularTrackEntry[];
  /** Each microphone's level per view */
  mix: Record<Lc26View, Record<string, number>>;
  /** How far (fraction of the revs) the next recorded cycle may be from them and still be played on into */
  trigger?: number;
  /** How near (fraction) a cycle crossed into must have been recorded to the revs */
  window?: number;
  /** Every head turns with the crank, silent layers' too (`GranularOptions.lockstep`); off when absent */
  lockstep?: boolean;
}

export interface Lc26AudioManifest {
  sampleRate: number;
  loopSeconds: number;
  engine: { ext: EngineEntry[]; int: EngineEntry[] };
  /** The engine as recorded sweeps: the player's car plays these where it can, the loops elsewhere */
  granular?: GranularSpec;
  turbo: TurboEntry[];
  transmission: TransmissionEntry[];
  /**
   * With transmission loops that carry a `gain` table: the throttle's gain on them and their level per view (the view's
   * engine scale), and the highest road speed the event's parameter reaches (km/h)
   */
  transmissionMix?: { throttleGain: [number, number][]; view: Record<Lc26View, number>; maxSpeed?: number };
  /**
   * With turbo loops that carry a `gain` table: their level per view (the view's engine scale), the top of the event's
   * boost parameter (the boost gauge, bar, is clamped to it) and its blow-off: the view's `blowoff_<view>` one-shot when
   * the boost falls under `bovBelow`, at the throttle's gain on it (`bovThrottle`)
   */
  turboMix?: { view: Record<Lc26View, number>; maxBoost: number; bovBelow?: number; bovThrottle?: [number, number][] };
  oneshots: OneshotEntry[];
  /** The source's backfire (see `BackfireSpec`); a bank with one has no `lift` pops */
  backfire?: BackfireSpec;
  /**
   * The source's events this bank leaves silent (its limiter, a turbo the car has not got), and a view's gear change its
   * gear event plays nothing for (`gear_down_ext`): nothing plays for them. `wind`: the car has no wind at all, the bank's
   * nor CarAudio's procedural one (`silencesWind`)
   */
  silentEvents?: string[];
  /** Per view, the one-shots on its engine event's rpm sheet (see `RpmShotEntry`), played on the view's bus */
  rpmShots?: Partial<Record<Lc26View, RpmShotEntry[]>>;
  /**
   * The outside from ahead of the car (a bank ported from its FMOD events): the front microphones' loops (on the
   * outside scale, played as `engine.ext` is) with their throttle gains, and `cone`: each set's gain over the cone
   * angle (0: the listener behind the car, where `engine.ext` is heard alone) and the event's low-pass (Hz) over it
   */
  engineFront?: EngineEntry[];
  throttleGainFront?: { on: [number, number][]; off: [number, number][] };
  cone?: { rear: [number, number][]; front: [number, number][]; lowpassHz?: [number, number][] };
  throttleCurve: { ext: [number, number][]; int: [number, number][] };
  /**
   * The throttle's gain on each layer, [throttle, gain], where the source sets the on-load and the overrun levels apart
   * (its own volume curves) instead of one blend: in place of `throttleCurve`'s sin/cos pair for the engine
   */
  throttleGain?: Partial<Record<'ext' | 'int', { on: [number, number][]; off: [number, number][] }>>;
  /** The engine is heard as its loops and gains have it (a source's own mix): no rpm/load low-pass or presence shelf */
  flatEngine?: boolean;
  /**
   * The lowest rpm the engine's loops are played at, in place of 0.75 of the lowest key (a bank ported automatically
   * from its FMOD events: its keys are the bank's roots, an idle loop's as high as 2000 rpm, and its loops' gains say
   * where each plays)
   */
  rpmFloor?: number;
  limiterParamEffect?: { ext: number; int: number };
  /**
   * Overrun pops on a lift above `popMinRpm`, then crackle above `crackleMinRpm` (default: the LC26's 8500 / 9000);
   * `downshiftPopChance`: chance of a pop on each off-throttle downshift blip above `popMinRpm` (default 0)
   */
  lift?: { popMinRpm: number; crackleMinRpm: number; downshiftPopChance?: number };
  /** Tyre skid loops per view, played by `Lc26AudioInputs.skid` (banks without them leave the squeal to CarAudio) */
  skid?: { int?: SkidLoopEntry; ext?: SkidLoopEntry };
  /** Traction-control cut loop, played while `Lc26AudioInputs.tcActive` */
  tractionControl?: TractionLoopEntry;
  /**
   * Ambient loops in place of CarAudio's procedural layers: the wind (by road speed), the tyres rolling (by road speed)
   * and the bodywork's rattle (by `Lc26AudioInputs.bodywork`, heard in the cockpit only)
   */
  wind?: AmbientLoopEntry;
  tyreRolling?: AmbientLoopEntry;
  bodywork?: AmbientLoopEntry;
  /** Rev-limiter one-shot retrigger interval while held on the limiter (default 0.9 s) */
  limiterRetriggerS?: number;
  /**
   * How the car changes gear. "sequential" (default): a race box, an ignition-cut bark and a 60 ms dip with the revs
   * snapping to the next gear. "manual": a road car's clutch, the throttle off for `clutchS` while the revs fall with
   * the physics, and no shift one-shots or ignition-cut bark.
   * `throttleCut`: the engine hears the gearbox as the source's own engine event does, through its throttle alone: shut
   * for `cutS` on an up-shift and lifted by the control unit's `blip` on a down-shift, the pedal as it is (no smoothing),
   * no dip or bark of the player's own; the gear sound is the view's `gear_up_<view>` / `gear_down_<view>` one-shot
   */
  shift?: { style: 'sequential' | 'manual'; clutchS?: number; cutS?: number; throttleCut?: boolean; blip?: ShiftBlipSpec };
  /**
   * The transmission loops follow the driveshafts instead of the road speed and the pedal, where the physics gives
   * `Lc26AudioInputs.driveshaftRadS`: pitch from the shaft speed (so wheelspin and a locked axle are heard), level
   * and the on/off-load blend from the shaft torque. Without those inputs the loops play as in any other bank
   */
  driveline?: DrivelineSpec;
  /** Electric machine whine: pitch from its speed, level from the power it puts in or takes out */
  mgu?: MguSpec;
  /**
   * Straight-cut gear whine: the loaded gear pair's mesh, pitched by the input shaft (the engine's speed) times the
   * teeth of that gear's input-shaft gear, so each gear has its own note that saws with the revs. The `transmission`
   * loops stay the final drive's, on the driveshafts
   */
  gearWhine?: GearWhineSpec;
  /**
   * The straight-cut pairs as layers of their own, in place of `gearWhine`'s one loop: each forward pair's mesh on its
   * drive flank and on its coast flank, locked to the engine's speed and the gear, the flanks blended (and the level
   * set) by the driveshafts' torque where the physics gives it and by the pedal where it does not
   */
  gearMesh?: GearMeshSpec;
  /**
   * The cockpit's own transaxle: its pairs, level, resonances and low-pass are the ones heard in the cockpit, and
   * `gearMesh` then plays outside only (each at its view's share while the views crossfade; this one's `gain.int` is
   * its level). Without it `gearMesh` plays in both views at its per-view `gain`
   */
  gearMeshInt?: GearMeshSpec;
  /**
   * Engine low-pass set by load alone, from `coastHz` on the overrun to `loadHz` at full load, the load smoothed
   * over `tauS` (default 0.025 s). Without it the filter follows revs and load as in any other bank
   */
  loadFilter?: LoadFilterSpec;
  /** A tone stage per view on the engine: a peak (cabin resonance) and a high shelf (air between car and camera) */
  viewTone?: Partial<Record<Lc26View, ViewToneSpec>>;
}

export interface DrivelineSpec {
  /** Road speed of the transmission loops' axis per rad/s of driveshaft: 3.6 x the driven tyre's radius (m) */
  kmhPerRadS: number;
  /** Shaft torque heard as full drive load (Nm), and as full overrun load (default: the same) */
  torqueRefNm: number;
  coastTorqueRefNm?: number;
  /** Level with no torque on the shafts, 0..1 (default 0.15): gears turning unloaded still whine a little */
  floor?: number;
  /** Level per view (default 1): the whine is a cockpit sound more than a trackside one */
  gain?: Partial<Record<Lc26View, number>>;
}

export interface GearWhineSpec extends RawLoopEntry {
  /** Mesh frequency at which the loop plays at its recorded pitch (Hz) */
  baseHz: number;
  /** Teeth of the input-shaft gear of each forward pair, 1st first */
  teeth: number[];
  /** Level with no load on the gears, 0..1 (default 0.2), where the physics gives no driveshaft torque */
  floor?: number;
  /** Level per view (default 1) */
  gain?: Partial<Record<Lc26View, number>>;
}

export interface GearMeshSpec {
  /**
   * Per forward gear, 1st first: the pair's mesh on each flank, recorded with the input shaft at `shaftHz` (rev/s; a
   * box with a reduction ahead of its pairs gives the engine's speed at which the recording plays as it is).
   * `ratio` (optional): the gearbox input shaft's turns per driveshaft turn in that gear (the pair's ratio times the
   * final drive). With it, the input shaft is never taken faster than the driveshafts allow, with a margin for other
   * gear sets: while the clutch slips on a launch the pair turns with the road speed, not the engine
   */
  gears: { drive: string; coast: string; shaftHz: number; ratio?: number }[];
  /**
   * Optional: the mesh's level by the input shaft's speed, `dbPerDoubling` dB per doubling up to `refHz` (rev/s;
   * default the pair's `shaftHz`), never above the recorded level. Without it the level does not depend on speed
   */
  speedLevel?: { dbPerDoubling: number; refHz?: number };
  /** Level with no load on the gears, 0..1 (default 0.2), where the physics gives no driveshaft torque */
  floor?: number;
  /** Level per view (default 1) */
  gain?: Partial<Record<Lc26View, number>>;
  /** Fixed resonances it is heard through (the case, the chassis, the cabin): peaks after the mesh voices */
  resonances?: { hz: number; db: number; q?: number }[];
  /** Optional: a fixed two-pole low-pass (Hz) after the resonances, the path from the case to the listener */
  lowpassHz?: number;
}

/**
 * Playback rate, level and drive-flank share of a `gearMesh` pair: the gear's pair at the engine's speed, at `load`
 * (0..1), the flanks crossed over by `onness`; silent in neutral and reverse, and in a gear the spec has no pair for
 */
export function gearMeshMix(
  spec: Pick<GearMeshSpec, 'gears' | 'gain' | 'speedLevel'>,
  rpm: number,
  gear: number,
  load: number,
  onness: number,
  viewMix: number,
  driveshaftRadS?: number
): { pair: number; rate: number; drive: number; coast: number } {
  const pair = Number.isInteger(gear) && gear >= 1 && gear <= spec.gears.length ? gear - 1 : -1;
  if (pair < 0 || !Number.isFinite(rpm) || rpm <= 0) return { pair: -1, rate: 1, drive: 0, coast: 0 };
  const viewGain = (spec.gain?.ext ?? 1) * (1 - viewMix) + (spec.gain?.int ?? 1) * viewMix;
  let level = viewGain * clamp01(Number.isFinite(load) ? load : 0);
  const on = clamp01(Number.isFinite(onness) ? onness : 0);
  const recHz = Math.max(1, spec.gears[pair].shaftHz);
  // The input shaft: the engine's speed with the clutch home, the driveshafts' (with a 15 % margin) while it slips
  let shaftHz = rpm / 60;
  const ratio = spec.gears[pair].ratio;
  if (ratio !== undefined && ratio > 0 && driveshaftRadS !== undefined && Number.isFinite(driveshaftRadS)) {
    shaftHz = Math.min(shaftHz, (Math.abs(driveshaftRadS) * ratio * 1.15) / (2 * Math.PI));
  }
  const sl = spec.speedLevel;
  if (sl && Number.isFinite(sl.dbPerDoubling)) {
    const ref = Math.max(1, sl.refHz ?? recHz);
    level *= Math.min(1, Math.pow(Math.max(1e-6, shaftHz) / ref, sl.dbPerDoubling / (20 * Math.log10(2))));
  }
  return {
    pair,
    rate: Math.min(4, Math.max(0.25, shaftHz / recHz)),
    drive: level * Math.sin(on * Math.PI * 0.5),
    coast: level * Math.cos(on * Math.PI * 0.5),
  };
}

export interface MguSpec extends RawLoopEntry {
  /** Machine speed at which the loop plays at its recorded pitch (rpm) */
  baseRpm: number;
  /** Power heard at full level (kW), driving or regenerating */
  fullKw: number;
  gain?: Partial<Record<Lc26View, number>>;
}

export interface LoadFilterSpec {
  coastHz: number;
  loadHz: number;
  tauS?: number;
}

export interface ViewToneSpec {
  peakHz: number;
  peakDb: number;
  peakQ?: number;
  shelfHz: number;
  shelfDb: number;
}

/**
 * Per-car tuning for downshift and lift-off exhaust pops/crackles.
 * Keeps overrun exhaust texture organic across cars whose oneshot recordings already contain multi-pop bursts.
 */
export interface SoundBankPopTuning {
  /** Base gain for a downshift blip pop */
  downshiftGain: number;
  /** Base gain for a lift-off backfire pop */
  liftGain: number;
  /** Base gain for an overrun crackle pop */
  crackleGain: number;
  /** Multiplicative random gain range [min, max] applied to each pop */
  gainJitter: readonly [number, number];
  /** Playback-rate randomization [min, max] per pop */
  pitchRange: readonly [number, number];
  /** Optional override for manifest `lift.downshiftPopChance` */
  downshiftChance?: number;
  /** Delay [min, max] (s) after a downshift blip before firing the pop */
  downshiftDelayRangeS: readonly [number, number];
  /** Cooldown [min, max] (s) between consecutive pops */
  cooldownRangeS: readonly [number, number];
  /** Cooldown (s) after a lift-off burst */
  liftCooldownS: number;
  /** Maximum number of pops stacked in a single lift-off burst */
  maxLiftBurstCount: number;
  /** Inter-pop gap [min, max] (s) inside a lift-off burst */
  liftBurstGapRangeS: readonly [number, number];
  /** Poisson rate (events/s) for overrun crackles while coasting */
  crackleRatePerS: number;
  /** Lift-off crackle window (s) armed by a downshift */
  liftTimerOnDownshiftS: number;
}

export const DEFAULT_POP_TUNING: SoundBankPopTuning = {
  downshiftGain: 0.42,
  liftGain: 0.4,
  crackleGain: 0.28,
  gainJitter: [0.88, 1.08],
  pitchRange: [0.95, 1.05],
  downshiftDelayRangeS: [0.04, 0.08],
  cooldownRangeS: [0.12, 0.18],
  liftCooldownS: 0.25,
  maxLiftBurstCount: 3,
  liftBurstGapRangeS: [0.06, 0.15],
  crackleRatePerS: 3.5,
  liftTimerOnDownshiftS: 0.65,
};

export function resolvePopTuning(overrides?: Partial<SoundBankPopTuning>): SoundBankPopTuning {
  return overrides ? { ...DEFAULT_POP_TUNING, ...overrides } : DEFAULT_POP_TUNING;
}

const sampleRange = (range: readonly [number, number], rng: () => number): number =>
  range[0] + rng() * Math.max(0, range[1] - range[0]);

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/**
 * Where the transmission loops sit for a driveshaft speed and torque: the grid axis (km/h), the on-load share of
 * the on/off blend (drive torque 1, overrun 0, crossing over within a tenth of the drive reference either side of
 * zero) and the level (the floor at no torque, rising with the square root of the load: a whine is there early)
 */
export function drivelineMix(
  spec: DrivelineSpec,
  shaftRadS: number,
  shaftTorqueNm: number
): { axisKmh: number; onness: number; level: number } {
  const torque = Number.isFinite(shaftTorqueNm) ? shaftTorqueNm : 0;
  const ref = Math.max(1, torque >= 0 ? spec.torqueRefNm : (spec.coastTorqueRefNm ?? spec.torqueRefNm));
  const floor = clamp01(spec.floor ?? 0.15);
  return {
    axisKmh: Math.abs(Number.isFinite(shaftRadS) ? shaftRadS : 0) * spec.kmhPerRadS,
    onness: clamp01(0.5 + torque / (0.2 * Math.max(1, spec.torqueRefNm))),
    level: floor + (1 - floor) * Math.sqrt(clamp01(Math.abs(torque) / ref)),
  };
}

/**
 * Playback rate and level of the gear whine: the mesh of the pair in gear at the engine's speed, at `load` (0..1, the
 * driveline's level); silent in neutral and reverse, and in a gear the spec has no teeth for
 */
export function gearWhineMix(
  spec: Pick<GearWhineSpec, 'baseHz' | 'teeth' | 'gain'>,
  rpm: number,
  gear: number,
  load: number,
  viewMix: number
): { rate: number; gain: number } {
  const teeth = Number.isInteger(gear) && gear >= 1 ? spec.teeth[gear - 1] : undefined;
  if (!teeth || !Number.isFinite(rpm) || rpm <= 0) return { rate: 1, gain: 0 };
  const viewGain = (spec.gain?.ext ?? 1) * (1 - viewMix) + (spec.gain?.int ?? 1) * viewMix;
  const meshHz = (rpm / 60) * teeth;
  return {
    rate: Math.min(4, Math.max(0.25, meshHz / Math.max(1, spec.baseHz))),
    gain: viewGain * clamp01(Number.isFinite(load) ? load : 0),
  };
}

/** Playback rate and level of the electric machine's loop: silent with no power, whichever way it flows */
export function mguMix(
  spec: Pick<MguSpec, 'baseRpm' | 'fullKw' | 'gain'>,
  machineRpm: number,
  powerKw: number | undefined,
  viewMix: number
): { rate: number; gain: number } {
  const kw = Number.isFinite(powerKw) ? Math.abs(powerKw as number) : 0;
  const viewGain = (spec.gain?.ext ?? 1) * (1 - viewMix) + (spec.gain?.int ?? 1) * viewMix;
  return {
    rate: Math.min(4, Math.max(0.25, (Number.isFinite(machineRpm) ? machineRpm : 0) / Math.max(1, spec.baseRpm))),
    gain: viewGain * Math.pow(clamp01(kw / Math.max(1e-3, spec.fullKw)), 0.6),
  };
}

/** The down-shift blip's throttle `t` s into it (none before it starts or after it ends, or without a blip) */
export function shiftBlipLevel(blip: ShiftBlipSpec | undefined, t: number): number {
  if (!blip || t < 0 || t >= blip.endS) return 0;
  if (t < blip.riseS) return (blip.level * t) / Math.max(1e-6, blip.riseS);
  if (t < blip.holdS) return blip.level;
  return blip.level * (1 - (t - blip.holdS) / Math.max(1e-6, blip.endS - blip.holdS));
}

/** Cutoff of a load-driven engine low-pass: a constant ratio per step of load, so it opens evenly to the ear */
export function loadFilterHz(spec: LoadFilterSpec, load: number): number {
  return spec.coastHz * Math.pow(spec.loadHz / spec.coastHz, clamp01(load));
}

export type Lc26View = 'ext' | 'int';

export interface Lc26AudioInputs {
  /** The driver's pedal, when `throttle` is the engine's delivered load (lift-off pops follow the foot) */
  pedal?: number;
  rpm: number;
  throttle: number; // 0..1
  gear: number;
  speedKmh: number;
  boostBarGauge: number; // turbo boost above atmospheric (bar)
  view: Lc26View;
  limiterRpm: number;
  /** Tyre skid level 0..1 and playback rate (banks with skid loops) */
  skid?: number;
  skidRate?: number;
  /** How far into a skid the tyres are, 0..1: what a skid loop with its own `gain` is played by */
  skidAmount?: number;
  /** Traction control is cutting the engine */
  tcActive?: boolean;
  /** How hard the suspension is working, 0..1 (its travel speed): drives a bank's bodywork loop */
  bodywork?: number;
  /** Engine is stalled (manual clutch): mute combustion & turbo loops while coasting/skid sounds continue */
  stalled?: boolean;
  /** Mean speed of the driven shafts (rad/s) and the torque they carry (Nm, negative on the overrun and under
   * regeneration): banks with a `driveline` section pitch and level their transmission loops from these */
  driveshaftRadS?: number;
  driveshaftTorqueNm?: number;
  /** Electric machine: its power (kW, either sign) and speed (rpm; default: the engine's, a unit on the gearbox
   * input turns with it). Banks with an `mgu` loop stay silent without the power */
  mguPowerKw?: number;
  mguRpm?: number;
}

/** One looping grid point (buffer + lazily created voice); also used by the opponent voices (`opponent-audio.ts`) */
export class LoopVoice {
  public buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private readonly gain: GainNode;
  private silentFor = 0;
  private wasActive = false;
  /** Detached for good: set() starts nothing any more, even if a late decode hands it a buffer */
  private disposed = false;

  constructor(
    private readonly ctx: AudioContext,
    destination: AudioNode,
    public readonly key: number
  ) {
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.gain.connect(destination);
  }

  /** Drive the voice; sources are started on demand and stopped after staying silent */
  /** `pitchTau`: time constant of the pitch glide (s); longer than a frame, so the pitch moves smoothly, not in 60 Hz steps */
  /** `wakeRate`: the pitch a waking voice starts from (default: `rate`); it then glides to `rate` with the others */
  public set(target: number, rate: number, now: number, dt: number, tau: number, pitchTau = 0.02, wakeRate = rate): void {
    if (!this.buffer || this.disposed) return;
    const active = target > 1e-4;
    if (active) {
      this.silentFor = 0;
      if (!this.source) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.buffer;
        src.loop = true;
        src.playbackRate.value = wakeRate;
        src.connect(this.gain);
        // random start offset decorrelates neighbouring grid renders
        src.start(now, Math.random() * this.buffer.duration);
        this.source = src;
      } else if (!this.wasActive) {
        // Snap pitch immediately when waking a voice from silence so it never glides from a stale RPM
        this.source.playbackRate.cancelScheduledValues(now);
        this.source.playbackRate.setValueAtTime(wakeRate, now);
      }
    } else if (this.source) {
      this.silentFor += dt;
      if (this.silentFor > 0.4) {
        this.stop();
        return;
      }
    }
    this.wasActive = active;
    if (this.source) {
      this.source.playbackRate.setTargetAtTime(rate, now, pitchTau);
      this.gain.gain.setTargetAtTime(target, now, tau);
    }
  }

  public stop(): void {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        // already stopped
      }
      this.source.disconnect();
      this.source = null;
    }
    this.gain.gain.value = 0;
    this.wasActive = false;
  }

  /** Stops the source and detaches the voice from its destination for good */
  public dispose(): void {
    this.stop();
    this.gain.disconnect();
    this.disposed = true;
    this.buffer = null;
  }
}

/** Length of the upshift's ignition-cut envelope (s) */
const UPSHIFT_S = 0.06;

/**
 * A 1-D grid of loops (rpm, boost or speed) crossfaded between neighbours with equal-power weights; or, given a gain
 * table per loop (`EngineEntry.gain`), loops that all sound at once, each at its own gain along the axis
 */
export class LoopGrid {
  public readonly voices: LoopVoice[];
  /** Per voice (in key order), its gain along the axis: no neighbour crossfade */
  private readonly gains: [number, number][][] | null;
  /** Per voice (in key order), with `gains`: its own gain over the throttle (`EngineEntry.throttle`), if it has one */
  private readonly throttles: ([number, number][] | undefined)[] | null;
  /** Per voice (in key order): its playback rate along the axis (`EngineEntry.rate`), in place of x / key */
  private readonly rates: ([number, number][] | undefined)[] | null;
  /** Per voice (in key order), with `gains`: its gain over the engine's revs (`TransmissionEntry.rpm`), if it has one */
  private readonly rpms: ([number, number][] | undefined)[] | null;
  /** Where the voices' pitch glide has got to on the grid axis: a voice waking mid-sweep joins the others there, instead
   * of starting at the target up to a few semitones away from them. `glideT` < 0: no glide under way (the grid has
   * not played yet or was silent last update), so waking voices start at the target */
  private glideX = 0;
  private glideTarget = 0;
  private glideTau = 0.02;
  private glideT = -1;

  /**
   * `gains`: one table per key (in the keys' order), or none for the neighbour crossfade; `own`: per key, its own gain
   * over the throttle and over the revs and playback rate over the axis (`EngineEntry.throttle`, `rate`,
   * `TransmissionEntry.rpm`), where it has them, and the node it plays into in place of `destination` (a live EQ)
   */
  constructor(
    ctx: AudioContext,
    destination: AudioNode,
    keys: number[],
    gains?: ([number, number][] | undefined)[],
    own?: ({ throttle?: [number, number][]; rate?: [number, number][]; rpm?: [number, number][]; destination?: AudioNode } | undefined)[]
  ) {
    const order = keys.map((k, i) => ({ k, g: gains?.[i], o: own?.[i] })).sort((a, b) => a.k - b.k);
    this.voices = order.map(({ k, o }) => new LoopVoice(ctx, o?.destination ?? destination, k));
    this.gains = order.length > 0 && order.every(({ g }) => g && g.length > 0) ? order.map(({ g }) => g!) : null;
    const throttles = order.map(({ o }) => (o?.throttle?.length ? o.throttle : undefined));
    this.throttles = this.gains && throttles.some(Boolean) ? throttles : null;
    const rates = order.map(({ o }) => (o?.rate?.length ? o.rate : undefined));
    this.rates = rates.some(Boolean) ? rates : null;
    const rpms = order.map(({ o }) => (o?.rpm?.length ? o.rpm : undefined));
    this.rpms = this.gains && rpms.some(Boolean) ? rpms : null;
  }

  public voiceFor(key: number): LoopVoice | undefined {
    return this.voices.find((v) => v.key === key);
  }

  /**
   * @param x        position on the grid axis
   * @param level    overall gain
   * @param pitched  playbackRate = x / key (pitch tracks the axis) when true, 1 otherwise
   * @param rateScale multiplies every playbackRate (the Doppler shift of a car heard from outside)
   * @param throttle  the throttle the loops' own throttle gains are read at (`EngineEntry.throttle`); none: not applied
   * @param rpm       the revs the loops' own gains over them are read at (`TransmissionEntry.rpm`); none: not applied
   */
  public update(
    x: number,
    level: number,
    pitched: boolean,
    now: number,
    dt: number,
    tau: number,
    pitchTau = 0.02,
    rateScale = 1,
    throttle?: number,
    rpm?: number
  ): void {
    const vs = this.voices;
    if (vs.length === 0) return;
    const silent = level <= 1e-4;
    if (this.glideT < 0 || silent) this.glideX = x;
    else this.glideX = this.glideTarget + (this.glideX - this.glideTarget) * Math.exp(-Math.max(0, now - this.glideT) / this.glideTau);
    // A silent grid's last position is no glide to join: an opponent's voice handed to another car would otherwise
    // wake its loops at the old car's revs (or two octaves down on a fresh voice) and swoop up to the new one's
    this.glideT = silent ? -1 : now;
    this.glideTarget = x;
    this.glideTau = pitchTau;
    let i = 0;
    while (i < vs.length - 2 && x >= vs[i + 1].key) i++;
    const lo = vs[i];
    const hi = vs[Math.min(i + 1, vs.length - 1)];
    const rawF = hi === lo ? 0 : Math.min(1, Math.max(0, (x - lo.key) / (hi.key - lo.key)));
    // Wide-anchor pitched engine grids (the 4-6 anchor F1 banks) hold each anchor alone only near it and blend over
    // the middle 80 % of an interval: a narrow window swapped recordings within a frame or two on every upshift's
    // rpm drop, which the ear hears as a change of engine
    const f =
      pitched && vs.length > 1 && vs.length <= 6
        ? Math.min(1, Math.max(0, (rawF - 0.1) / 0.8))
        : rawF;
    for (let vi = 0; vi < vs.length; vi++) {
      const v = vs[vi];
      let w = 0;
      if (this.gains) w = lerpTable(this.gains[vi], x);
      else if (v === lo) w = Math.cos(f * Math.PI * 0.5);
      else if (v === hi) w = Math.sin(f * Math.PI * 0.5);
      const own = this.throttles?.[vi];
      if (own && throttle !== undefined) w *= lerpTable(own, throttle);
      const byRpm = this.rpms?.[vi];
      if (byRpm && rpm !== undefined) w *= lerpTable(byRpm, rpm);
      const rt = this.rates?.[vi];
      const rate = (rt ? lerpTable(rt, x) : pitched ? Math.min(4, Math.max(0.25, x / v.key)) : 1) * rateScale;
      const wake = (rt ? lerpTable(rt, this.glideX) : pitched ? Math.min(4, Math.max(0.25, this.glideX / v.key)) : 1) * rateScale;
      v.set(w * level, rate, now, dt, tau, pitchTau, wake);
    }
  }

  public stopAll(): void {
    for (const v of this.voices) v.stop();
  }

  public dispose(): void {
    for (const v of this.voices) v.dispose();
  }
}

/**
 * One crossover half of an FMOD three-band EQ (Linkwitz-Riley: a Butterworth of half the slope's order, squared) as
 * biquads, each Q in dB as Web Audio reads a low- or high-pass's: 12 dB a double real pole (Q 0.5), 24 dB two Butterworth
 * 2nds, 48 dB two Butterworth 4ths. A 12 dB high-pass is inverted (an odd half-order crossover sums flat only so)
 */
function lrCrossover(ctx: BaseAudioContext, type: 'lowpass' | 'highpass', hz: number, slope: number, nodes: AudioNode[]): [AudioNode, AudioNode] {
  const qs = slope <= 0 ? [0.5] : slope === 1 ? [Math.SQRT1_2, Math.SQRT1_2] : [0.5412, 1.3066, 0.5412, 1.3066];
  const chain: AudioNode[] = qs.map((q) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = Math.min(hz, ctx.sampleRate * 0.49);
    f.Q.value = 20 * Math.log10(q);
    return f;
  });
  if (type === 'highpass' && slope <= 0) {
    const inv = ctx.createGain();
    inv.gain.value = -1;
    chain.push(inv);
  }
  for (let i = 1; i < chain.length; i++) chain[i - 1].connect(chain[i]);
  nodes.push(...chain);
  return [chain[0], chain[chain.length - 1]];
}

/**
 * FMOD three-band EQs (`Eq3Stage`) in series in front of `output`, as port_ac_bank.py's `_effect_resp` models them: the
 * low band through the upper crossover's all-pass, the mid and high bands split by it. Returns the input node and every
 * node made (to disconnect). A band at -60 dB or under is left out
 */
export function connectEq3(ctx: BaseAudioContext, stages: Eq3Stage[], output: AudioNode): { input: AudioNode; nodes: AudioNode[] } {
  const nodes: AudioNode[] = [];
  const input = ctx.createGain();
  nodes.push(input);
  let head: AudioNode = input;
  for (const st of stages) {
    const sum = ctx.createGain();
    nodes.push(sum);
    const band = (from: AudioNode, db: number): void => {
      if (db <= -60) return;
      const g = ctx.createGain();
      g.gain.value = Math.pow(10, db / 20);
      from.connect(g);
      g.connect(sum);
      nodes.push(g);
    };
    const split = (src: AudioNode, lowDb: number, highDb: number): void => {
      const [lpIn, lpOut] = lrCrossover(ctx, 'lowpass', st.hz[1], st.slope, nodes);
      const [hpIn, hpOut] = lrCrossover(ctx, 'highpass', st.hz[1], st.slope, nodes);
      src.connect(lpIn);
      src.connect(hpIn);
      band(lpOut, lowDb);
      band(hpOut, highDb);
    };
    const [loIn, loOut] = lrCrossover(ctx, 'lowpass', st.hz[0], st.slope, nodes);
    const [hiIn, hiOut] = lrCrossover(ctx, 'highpass', st.hz[0], st.slope, nodes);
    head.connect(loIn);
    head.connect(hiIn);
    split(loOut, st.db[0], st.db[0]);
    split(hiOut, st.db[1], st.db[2]);
    head = sum;
  }
  head.connect(output);
  return { input, nodes };
}

export const lerpTable = (table: [number, number][], x: number): number => {
  if (table.length === 0) return x;
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (x <= table[i][0]) {
      const [x0, y0] = table[i - 1];
      const [x1, y1] = table[i];
      return y0 + ((y1 - y0) * (x - x0)) / Math.max(1e-6, x1 - x0);
    }
  }
  return table[table.length - 1][1];
};

export class Lc26SoundBank {
  public ready = false;
  private manifest: Lc26AudioManifest | null = null;
  private readonly bus: GainNode;
  private readonly engineFilter: BiquadFilterNode;
  private readonly engineShelf: BiquadFilterNode;
  private readonly viewBus: Record<Lc26View, GainNode>;
  private readonly engine: Record<Lc26View, { on: LoopGrid; off: LoopGrid }> = {
    ext: { on: null as unknown as LoopGrid, off: null as unknown as LoopGrid },
    int: { on: null as unknown as LoopGrid, off: null as unknown as LoopGrid },
  };
  private turboOn: LoopGrid | null = null;
  private turboOff: LoopGrid | null = null;
  /** The boost (on `turboMix`'s axis) the last update heard: its blow-off fires as the boost falls through `bovBelow` */
  private prevTurboBoost = 0;
  private transOn: LoopGrid | null = null;
  private transOff: LoopGrid | null = null;
  private readonly oneshots = new Map<string, AudioBuffer[]>();
  private readonly lastOneshotIdx = new Map<string, number>();
  private readonly popTuning: SoundBankPopTuning;
  private skidVoices: Partial<Record<Lc26View, LoopVoice>> = {};
  private tcVoice: LoopVoice | null = null;
  /** The traction control's loop per view (`TractionLoopEntry.views`) */
  private tcViewVoices: Partial<Record<Lc26View, LoopVoice>> = {};
  private windVoice: LoopVoice | null = null;
  /** The car's scale on the bank's own wind (`setWindGain`) */
  private windGain = 1;
  private rollingVoice: LoopVoice | null = null;
  private bodyworkVoice: LoopVoice | null = null;
  private tcLevel = 0;
  /** Time since the traction control's cut ended (s), for a bank with its release curve */
  private tcOffS = Infinity;
  /** Each event one-shot's own level and playback rate (`OneshotEntry.gain`, `rate`), by its decoded buffer */
  private readonly oneshotLevels = new Map<AudioBuffer, { gain: number; rate: number }>();
  /** A bank's backfire (`BackfireSpec`): armed by the pedal at its trigger, and the ones still playing */
  private backfireArmed = false;
  private readonly backfiresPlaying: { gain: GainNode; level: number; view: Lc26View; endsAt: number }[] = [];
  /** Active one-shot sources and gains from `playOneshot()`, stopped and disconnected on `dispose()` */
  private readonly activeOneshots = new Set<{ src: AudioBufferSourceNode; gain: GainNode }>();
  /** Time into a `shift.blip` down-shift blip (s); < 0: none under way */
  private blipT = -1;
  /** Time since a `throttleCut` up-shift (s): the throttle is shut on every frame within `shift.cutS` of it */
  private cutT = Infinity;
  private mguVoice: LoopVoice | null = null;
  private gearWhineVoice: LoopVoice | null = null;
  /** A `gearMesh` bank's pairs, 1st first: each flank's voice */
  private meshVoices: { drive: LoopVoice; coast: LoopVoice }[] = [];
  /** A `gearMeshInt` bank's cockpit pairs, the same way */
  private meshVoicesInt: { drive: LoopVoice; coast: LoopVoice }[] = [];
  /** The engine played from its recorded sweeps (a `granular` bank, where the browser can), in place of its loops */
  private granular: GranularEngineNode | null = null;
  private readonly toneNodes: AudioNode[] = [];
  /** `rpmShots`' buffers per view (in the manifest's order) and the ones sounding; the revs they were last checked at */
  private readonly rpmShotBuffers: Partial<Record<Lc26View, (AudioBuffer | null)[]>> = {};
  private readonly rpmShotsPlaying: { src: AudioBufferSourceNode; gain: GainNode; entry: RpmShotEntry; key: string; endsAt: number }[] = [];
  private rpmShotPrev = -1;

  private smoothThrottle = 0;
  /**
   * False until the first update and again after `resync()`: that frame only takes the gear and pedal as they are
   * (no shift, blip or lift is heard from them)
   */
  private primed = false;
  private prevThrottle = 0;
  private prevGear = 0;
  private audioRpm = 0;
  private upshiftTimer = 0;
  /** Length of the upshift under way (s): the sequential cut's or the manual clutch's */
  private upshiftLen = UPSHIFT_S;
  private downshiftTimer = 0;
  private liftTimer = 0;
  private popCooldown = 0;
  private limiterCooldown = 0;
  private viewMix = 0; // 0 = ext, 1 = int
  private rpmRange: [number, number] = [3500, 15500];

  constructor(
    private readonly ctx: AudioContext,
    destination: AudioNode,
    private readonly assetDir = LC26_AUDIO_DIR,
    popTuning?: Partial<SoundBankPopTuning>,
    private readonly rng: () => number = Math.random
  ) {
    this.popTuning = resolvePopTuning(popTuning);
    this.bus = ctx.createGain();
    this.bus.gain.value = 1.0;
    this.bus.connect(destination);

    // Dynamic exhaust lowpass + high-shelf presence stage so engine timbre opens up progressively with RPM & load
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 9000;
    this.engineFilter.Q.value = 0.65;

    this.engineShelf = ctx.createBiquadFilter();
    this.engineShelf.type = 'highshelf';
    this.engineShelf.frequency.value = 1650;
    this.engineShelf.gain.value = 0;

    this.engineFilter.connect(this.engineShelf);
    this.engineShelf.connect(this.bus);

    this.viewBus = { ext: ctx.createGain(), int: ctx.createGain() };
    this.viewBus.ext.connect(this.engineFilter);
    this.viewBus.int.connect(this.engineFilter);
    this.viewBus.int.gain.value = 0;
  }

  /** Fetch the manifest and decode every buffer; resolves false when the converted assets are absent */
  private disposed = false;

  public async load(initialView: Lc26View = 'ext'): Promise<boolean> {
    let manifest: Lc26AudioManifest;
    try {
      const res = await fetchBankFile(withBasePath(`${this.assetDir}manifest.json`));
      if (!res.ok) return false;
      manifest = (await res.json()) as Lc26AudioManifest;
    } catch {
      return false;
    }
    if (!manifest.engine?.ext?.length || !manifest.engine?.int?.length) return false;
    // Optional sections an older bank may lack: update() reads them every frame and must not throw
    manifest.throttleCurve = { ext: manifest.throttleCurve?.ext ?? [], int: manifest.throttleCurve?.int ?? [] };
    manifest.turbo ??= [];
    manifest.transmission ??= [];
    manifest.oneshots ??= [];
    this.manifest = manifest;
    const ctx = this.ctx;
    // Engine loops pitch across 0.75x of the lowest anchor up to 1.35x of the highest anchor, and at least up to the
    // car's limiter (`update`): a bank whose top anchor sits far below it still rises with the revs
    const rpms = [...manifest.engine.ext, ...manifest.engine.int].map((e) => e.rpm);
    this.rpmRange = [manifest.rpmFloor ?? Math.min(...rpms) * 0.75, Math.max(...rpms) * 1.35];

    for (const view of ['ext', 'int'] as Lc26View[]) {
      const entries = manifest.engine[view];
      const grid = (layer: 'on' | 'off') => {
        const es = entries.filter((e) => e.layer === layer);
        return new LoopGrid(
          ctx,
          this.viewBus[view],
          es.map((e) => e.rpm),
          es.map((e) => e.gain),
          es.map((e) => (e.throttle || e.rate ? { throttle: e.throttle, rate: e.rate } : undefined))
        );
      };
      this.engine[view] = { on: grid('on'), off: grid('off') };
    }
    const turboOn = manifest.turbo.filter((e) => e.layer === 'on');
    this.turboOn = new LoopGrid(
      ctx,
      this.bus,
      turboOn.map((e) => e.boost),
      turboOn.map((e) => e.gain),
      turboOn.map((e) => (e.throttle || e.rate ? { throttle: e.throttle, rate: e.rate } : undefined))
    );
    this.turboOff = new LoopGrid(ctx, this.bus, manifest.turbo.filter((e) => e.layer === 'off').map((e) => e.boost));
    const transOn = manifest.transmission.filter((e) => e.layer === 'on');
    this.transOn = new LoopGrid(
      ctx,
      this.bus,
      transOn.map((e) => e.drivetrainSpeed),
      transOn.map((e) => e.gain),
      transOn.map((e) => {
        // (A recording's live EQ: its own chain in front of the bank's bus)
        const eq = e.eq?.length ? connectEq3(ctx, e.eq, this.bus) : null;
        if (eq) this.toneNodes.push(...eq.nodes);
        return e.rate || e.throttle || e.rpm || eq
          ? { rate: e.rate, throttle: e.throttle, rpm: e.rpm, destination: eq?.input }
          : undefined;
      })
    );
    this.transOff = new LoopGrid(
      ctx,
      this.bus,
      manifest.transmission.filter((e) => e.layer === 'off').map((e) => e.drivetrainSpeed)
    );

    const rawLoops: { file: string; voice: LoopVoice }[] = [];
    for (const view of ['ext', 'int'] as Lc26View[]) {
      const entry = manifest.skid?.[view];
      if (!entry) continue;
      const voice = new LoopVoice(ctx, this.viewBus[view], 0);
      this.skidVoices[view] = voice;
      rawLoops.push({ file: entry.file, voice });
    }
    const tcViews = manifest.tractionControl?.views;
    if (tcViews?.int && tcViews.ext) {
      for (const view of ['ext', 'int'] as Lc26View[]) {
        const voice = new LoopVoice(ctx, this.bus, 0);
        this.tcViewVoices[view] = voice;
        rawLoops.push({ file: tcViews[view]!.file, voice });
      }
    } else if (manifest.tractionControl) {
      this.tcVoice = new LoopVoice(ctx, this.bus, 0);
      rawLoops.push({ file: manifest.tractionControl.file, voice: this.tcVoice });
    }
    // Ambient loops on the bank's bus, past the engine's load filter
    if (manifest.wind) {
      this.windVoice = new LoopVoice(ctx, this.bus, 0);
      rawLoops.push({ file: manifest.wind.file, voice: this.windVoice });
    }
    if (manifest.tyreRolling) {
      this.rollingVoice = new LoopVoice(ctx, this.bus, 0);
      rawLoops.push({ file: manifest.tyreRolling.file, voice: this.rollingVoice });
    }
    if (manifest.bodywork) {
      this.bodyworkVoice = new LoopVoice(ctx, this.bus, 0);
      rawLoops.push({ file: manifest.bodywork.file, voice: this.bodyworkVoice });
    }
    if (manifest.mgu?.file && manifest.mgu.baseRpm > 0 && manifest.mgu.fullKw > 0) {
      this.mguVoice = new LoopVoice(ctx, this.bus, 0);
      rawLoops.push({ file: manifest.mgu.file, voice: this.mguVoice });
    }
    if (manifest.gearWhine?.file && manifest.gearWhine.baseHz > 0 && manifest.gearWhine.teeth?.length) {
      this.gearWhineVoice = new LoopVoice(ctx, this.bus, 0);
      rawLoops.push({ file: manifest.gearWhine.file, voice: this.gearWhineVoice });
    }
    // The pairs' voices through the case's and the cabin's fixed resonances (and the spec's low-pass, where it has one);
    // a `gearMeshInt` bank's cockpit pairs through their own
    const meshSpecs: [GearMeshSpec | undefined, { drive: LoopVoice; coast: LoopVoice }[]][] = [
      [manifest.gearMesh, this.meshVoices],
      [manifest.gearMeshInt, this.meshVoicesInt],
    ];
    for (const [spec, voices] of meshSpecs) {
      if (!spec?.gears?.length) continue;
      let into: AudioNode = this.bus;
      if (spec.lowpassHz !== undefined && spec.lowpassHz > 0) {
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = spec.lowpassHz;
        // (a low-pass's Q is in dB: -3.01 dB is the two-pole Butterworth's 0.707)
        lp.Q.value = -3.0103;
        lp.connect(into);
        this.toneNodes.push(lp);
        into = lp;
      }
      for (const r of [...(spec.resonances ?? [])].reverse()) {
        const peak = ctx.createBiquadFilter();
        peak.type = 'peaking';
        peak.frequency.value = r.hz;
        peak.Q.value = r.q ?? 1;
        peak.gain.value = r.db;
        peak.connect(into);
        this.toneNodes.push(peak);
        into = peak;
      }
      for (const pair of spec.gears) {
        const v = { drive: new LoopVoice(ctx, into, 0), coast: new LoopVoice(ctx, into, 0) };
        voices.push(v);
        rawLoops.push({ file: pair.drive, voice: v.drive }, { file: pair.coast, voice: v.coast });
      }
    }
    // Per-view tone stage, between the view's bus and the shared engine filter
    for (const view of ['ext', 'int'] as Lc26View[]) {
      const tone = manifest.viewTone?.[view];
      if (!tone) continue;
      const peak = ctx.createBiquadFilter();
      peak.type = 'peaking';
      peak.frequency.value = tone.peakHz;
      peak.Q.value = tone.peakQ ?? 1;
      peak.gain.value = tone.peakDb;
      const shelf = ctx.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = tone.shelfHz;
      shelf.gain.value = tone.shelfDb;
      this.viewBus[view].disconnect();
      this.viewBus[view].connect(peak);
      peak.connect(shelf);
      shelf.connect(this.engineFilter);
      this.toneNodes.push(peak, shelf);
    }

    // Decode order: the view in use first so sound starts as early as possible
    type Job = { file: string; assign: (b: AudioBuffer) => void };
    const engineJobs = (view: Lc26View): Job[] =>
      manifest.engine[view].map((e) => ({
        file: e.file,
        assign: (b) => {
          const v = this.engine[view][e.layer].voiceFor(e.rpm);
          if (v) v.buffer = b;
        },
      }));
    const rest: Job[] = [
      ...manifest.transmission.map((e) => ({
        file: e.file,
        assign: (b: AudioBuffer) => {
          const v = (e.layer === 'on' ? this.transOn : this.transOff)?.voiceFor(e.drivetrainSpeed);
          if (v) v.buffer = b;
        },
      })),
      ...manifest.turbo.map((e) => ({
        file: e.file,
        assign: (b: AudioBuffer) => {
          const v = (e.layer === 'on' ? this.turboOn : this.turboOff)?.voiceFor(e.boost);
          if (v) v.buffer = b;
        },
      })),
      ...rawLoops.map((e) => ({
        file: e.file,
        assign: (b: AudioBuffer) => {
          e.voice.buffer = b;
        },
      })),
      ...(['ext', 'int'] as Lc26View[]).flatMap((view) =>
        (manifest.rpmShots?.[view] ?? []).map((e, i, all) => ({
          file: e.file,
          assign: (b: AudioBuffer) => {
            const list = (this.rpmShotBuffers[view] ??= all.map(() => null));
            list[i] = b;
          },
        }))
      ),
      ...manifest.oneshots.map((e) => ({
        file: e.file,
        assign: (b: AudioBuffer) => {
          const list = this.oneshots.get(e.role) ?? [];
          list.push(b);
          this.oneshots.set(e.role, list);
          if (e.gain !== undefined) this.oneshotLevels.set(b, { gain: e.gain, rate: e.rate ?? 1 });
        },
      })),
    ];

    const fetchDecode = async (job: Job): Promise<boolean> => {
      try {
        const res = await fetchBankFile(withBasePath(this.assetDir + job.file));
        if (!res.ok || this.disposed) return false;
        const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
        if (this.disposed) return false;
        job.assign(buffer);
        return true;
      } catch {
        return false;
      }
    };

    const runPool = async (list: Job[], concurrency: number): Promise<number> => {
      let next = 0;
      let failed = 0;
      const worker = async () => {
        // A disposed bank (the car swapped out, or CarAudio dropping a stale load) fetches and decodes no more files
        while (next < list.length && !this.disposed) {
          const job = list[next++];
          if (!(await fetchDecode(job))) failed++;
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
      return failed;
    };

    // A granular engine needs none of the loops; if it cannot start (no AudioWorklet, a sweep missing) the loops play
    if (manifest.granular?.tracks.length && granularSupported(ctx) && (await this.loadGranular(manifest.granular))) {
      if (this.disposed) {
        this.granular?.dispose();
        this.granular = null;
        return false;
      }
      this.ready = true;
      void runPool(rest, 4);
      return true;
    }
    // Engine loops of the initial view must all decode before taking over from the fallback engine;
    // turbo, transmission, one-shots and the other view follow in the background.
    if ((await runPool(engineJobs(initialView), 6)) > 0) return false;
    // Disposed while decoding: stay down rather than start playing (and fetching) into a dead graph
    if (this.disposed) return false;
    this.ready = true;
    void runPool([...rest, ...engineJobs(initialView === 'ext' ? 'int' : 'ext')], 4);
    return true;
  }

  /** Decodes the sweeps and starts the engine on the audio thread; false (nothing started) if any of it fails */
  private async loadGranular(spec: GranularSpec): Promise<boolean> {
    const ctx = this.ctx;
    try {
      const tracks = await Promise.all(
        spec.tracks.map(async (t): Promise<GranularTrack> => {
          const res = await fetchBankFile(withBasePath(this.assetDir + t.file));
          if (!res.ok) throw new Error(`${t.file}: ${res.status}`);
          const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
          // Decoded at the context's rate: the cycle positions scale with it
          const scale = buffer.length / Math.max(1, t.samples);
          return {
            pcm: buffer.getChannelData(0),
            grains: Float64Array.from(t.grains, (g) => g * scale),
            layer: t.layer,
            ext: spec.mix.ext?.[t.source] ?? 0,
            int: spec.mix.int?.[t.source] ?? 0,
          };
        })
      );
      if (this.disposed) return false;
      const options = {
        trigger: spec.trigger ?? DEFAULT_GRANULAR_OPTIONS.trigger,
        window: spec.window ?? DEFAULT_GRANULAR_OPTIONS.window,
        ...(spec.lockstep ? { lockstep: true } : {}),
      };
      this.granular = await GranularEngineNode.create(ctx, tracks, options, this.viewBus.ext, this.viewBus.int);
      return true;
    } catch (e) {
      console.warn('[audio] granular engine unavailable, playing the loops', e);
      return false;
    }
  }

  /** The bank brings its own tyre skid (CarAudio then mutes its synthesised squeal) */
  public get hasSkid(): boolean {
    return Object.values(this.skidVoices).some((v) => v?.buffer);
  }

  /** The bank brings its own wind (CarAudio then mutes its procedural wind) */
  public get hasWind(): boolean {
    return !!this.windVoice?.buffer;
  }

  /** The car has no wind at all (`silentEvents` lists it): CarAudio mutes its procedural wind as well */
  public get silencesWind(): boolean {
    return !!this.manifest?.silentEvents?.includes('wind');
  }

  /** The bank brings its own tyre rolling noise (CarAudio then eases its road roar) */
  public get hasTyreRolling(): boolean {
    return !!this.rollingVoice?.buffer;
  }

  private playOneshot(role: string, gain: number, when = 0, rate = 1): GainNode | null {
    if (this.disposed) return null;
    // A bank without separate exterior pops (the GT3's) uses its exterior backfires
    const list = this.oneshots.get(role) ?? (role === 'pop_ext' ? this.oneshots.get('backfire_ext') : undefined);
    if (!list || list.length === 0) return null;
    let idx = Math.floor(this.rng() * list.length);
    if (list.length > 1 && idx === this.lastOneshotIdx.get(role)) {
      idx = (idx + 1 + Math.floor(this.rng() * (list.length - 1))) % list.length;
    }
    this.lastOneshotIdx.set(role, idx);
    const buf = list[idx];
    // An event one-shot at its own level and pitch (`OneshotEntry.gain`, `rate`), times the ones asked for
    const own = this.oneshotLevels.get(buf);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate * (own?.rate ?? 1);
    const g = this.ctx.createGain();
    g.gain.value = gain * (own?.gain ?? 1);
    src.connect(g);
    g.connect(this.bus);
    const entry = { src, gain: g };
    this.activeOneshots.add(entry);
    src.start(this.ctx.currentTime + when);
    src.onended = () => {
      this.activeOneshots.delete(entry);
      src.disconnect();
      g.disconnect();
    };
    return g;
  }

  /** The view's share of a level given per view, as the engine's views cross over */
  private perView(levels: Partial<Record<Lc26View, number>>): number {
    return (levels.ext ?? 0) * Math.cos(this.viewMix * Math.PI * 0.5) + (levels.int ?? 0) * Math.sin(this.viewMix * Math.PI * 0.5);
  }

  /**
   * `rpmShots`: a shot starts its `delayS` after the revs enter its range (from outside it, not on the first frame: the
   * source starts its event with the revs already inside and the throttle shut, where the shots are silent) and, as one
   * instrument, restarts if they enter again while it waits or sounds. While it sounds it follows the revs (rate rpm /
   * its root, its gain over rpm) and the throttle (its track's curve). `rpm` < 0: the engine is off, nothing starts
   */
  private updateRpmShots(shots: Partial<Record<Lc26View, RpmShotEntry[]>>, rpm: number, throttle: number, now: number): void {
    const prev = this.rpmShotPrev;
    this.rpmShotPrev = rpm;
    const rateOf = (e: RpmShotEntry) => Math.min(4, Math.max(0.25, rpm / e.rpm));
    const levelOf = (e: RpmShotEntry) => lerpTable(e.gain, rpm) * lerpTable(e.throttle, throttle);
    if (prev >= 0 && rpm >= 0) {
      for (const view of ['ext', 'int'] as Lc26View[]) {
        const list = shots[view];
        const bufs = this.rpmShotBuffers[view];
        // (A view out of earshot starts nothing; its bus carries the crossfade for the ones sounding)
        if (!list || !bufs || (view === 'int' ? this.viewMix : 1 - this.viewMix) <= 0.002) continue;
        list.forEach((e, i) => {
          const inside = (x: number) => x >= e.range[0] && (e.range[1] === null || x < e.range[1]);
          const buffer = bufs[i];
          if (!buffer || inside(prev) || !inside(rpm)) return;
          const key = `${view}:${i}`;
          for (let k = this.rpmShotsPlaying.length - 1; k >= 0; k--) {
            const p = this.rpmShotsPlaying[k];
            if (p.key !== key) continue;
            p.gain.gain.setTargetAtTime(0, now, 0.004);
            try {
              p.src.stop(now + 0.02);
            } catch {
              // (already ended)
            }
            this.rpmShotsPlaying.splice(k, 1);
          }
          const src = this.ctx.createBufferSource();
          src.buffer = buffer;
          src.playbackRate.value = rateOf(e);
          const gain = this.ctx.createGain();
          gain.gain.value = levelOf(e);
          src.connect(gain);
          gain.connect(this.viewBus[view]);
          src.onended = () => gain.disconnect();
          const at = now + Math.max(0, e.delayS ?? 0);
          src.start(at);
          this.rpmShotsPlaying.push({ src, gain, entry: e, key, endsAt: at + buffer.duration / 0.25 + 0.05 });
        });
      }
    }
    for (let k = this.rpmShotsPlaying.length - 1; k >= 0; k--) {
      const p = this.rpmShotsPlaying[k];
      if (now > p.endsAt) {
        this.rpmShotsPlaying.splice(k, 1);
        continue;
      }
      if (rpm < 0) continue;
      p.gain.gain.setTargetAtTime(levelOf(p.entry), now, 0.01);
      p.src.playbackRate.setTargetAtTime(rateOf(p.entry), now, 0.01);
    }
  }

  /** Plays an exhaust pop/crackle with subtle gain and pitch randomization */
  private playExhaustPop(role: string, baseGain: number, when = 0): void {
    const gain = baseGain * sampleRange(this.popTuning.gainJitter, this.rng);
    const rate = sampleRange(this.popTuning.pitchRange, this.rng);
    this.playOneshot(role, gain, when, rate);
    exhaustPopEvents.player?.(gain, when);
  }

  public update(inp: Lc26AudioInputs, dt: number): void {
    if (!this.ready || !this.manifest) return;
    const now = this.ctx.currentTime;
    const tau = 0.03;
    const m = this.manifest;

    // Camera perspective crossfade (interior / exterior buses)
    const targetView = inp.view === 'int' ? 1 : 0;
    this.viewMix += (targetView - this.viewMix) * Math.min(1, dt / 0.12);
    this.viewBus.ext.gain.setTargetAtTime(Math.cos(this.viewMix * Math.PI * 0.5), now, 0.02);
    this.viewBus.int.gain.setTargetAtTime(Math.sin(this.viewMix * Math.PI * 0.5), now, 0.02);

    // Pedal smoothing (fast attack, slightly slower release; one short time constant with a load filter). A bank whose
    // engine hears the throttle as its source's event does (`shift.throttleCut`) takes it as it is: that event's
    // throttle parameter has no seek speed
    const thr = Math.min(1, Math.max(0, inp.throttle));
    const direct = m.shift?.throttleCut === true && m.shift.style !== 'manual';
    const k = m.loadFilter ? 1 / Math.max(0.005, m.loadFilter.tauS ?? 0.025) : thr > this.smoothThrottle ? 18 : 10;
    if (direct) this.smoothThrottle = thr;
    else this.smoothThrottle += (thr - this.smoothThrottle) * Math.min(1, dt * k);

    // First frame, or the first after a gap (pause, mute, restart): the gear and pedal as they are now
    const foot = Math.min(1, Math.max(0, inp.pedal ?? thr));
    if (!this.primed) {
      this.primed = true;
      this.prevGear = inp.gear;
      this.prevThrottle = foot;
    }

    // Gear change: upshift ignition cut + pitch drop, or downshift ECU throttle blip + overrun bark (a manual road
    // car: a lift and a clutch, see `Lc26AudioManifest.shift`). Between forward gears only: into or out of neutral (0)
    // or reverse (-1) is no shift to hear
    const manual = m.shift?.style === 'manual';
    if (inp.gear !== this.prevGear && direct) {
      // As the source's events hear it: the view's gear sound, and the throttle shut through the up-shift's cut or
      // lifted by the down-shift's blip (below)
      if (this.prevGear > 0 && inp.gear > 0) {
        const up = inp.gear > this.prevGear;
        this.playOneshot(`gear_${up ? 'up' : 'down'}_${inp.view}`, 1);
        if (up) {
          this.upshiftLen = m.shift?.cutS ?? UPSHIFT_S;
          this.upshiftTimer = this.upshiftLen;
          this.cutT = 0;
          this.downshiftTimer = 0;
          this.blipT = -1;
        } else {
          this.upshiftTimer = 0;
          this.cutT = Infinity;
          this.blipT = 0;
          this.downshiftTimer = m.shift?.blip?.endS ?? 0;
        }
      }
      this.prevGear = inp.gear;
    } else if (inp.gear !== this.prevGear) {
      if (this.prevGear > 0 && inp.gear > 0) {
        const up = inp.gear > this.prevGear;
        if (up) {
          this.upshiftLen = manual ? (m.shift?.clutchS ?? 0.25) : (m.shift?.cutS ?? UPSHIFT_S);
          this.upshiftTimer = this.upshiftLen;
          this.downshiftTimer = 0;
          if (!manual) {
            this.playOneshot('gear_up', 0.58);
            this.playOneshot('shift_cut', inp.view === 'int' ? 0.42 : 0.28);
          }
        } else {
          this.downshiftTimer = 0.085;
          this.upshiftTimer = 0;
          if (!manual) this.playOneshot('gear_down', 0.55);
          // Downshift blip on the overrun: unburnt fuel bangs in the exhaust and overrun crackle carries on
          const blipPop = this.popTuning.downshiftChance ?? m.lift?.downshiftPopChance ?? 0.5;
          if (blipPop > 0 && inp.throttle < 0.2 && inp.rpm > (m.lift?.popMinRpm ?? 8200)) {
            this.liftTimer = Math.max(this.liftTimer, this.popTuning.liftTimerOnDownshiftS);
            // Every pop, like the crackle, waits out the last one's cooldown
            if (this.popCooldown === 0 && this.rng() < blipPop) {
              this.playExhaustPop(
                inp.view === 'int' ? 'backfire_int' : 'pop_ext',
                this.popTuning.downshiftGain,
                sampleRange(this.popTuning.downshiftDelayRangeS, this.rng)
              );
              this.popCooldown = sampleRange(this.popTuning.cooldownRangeS, this.rng);
            }
          }
        }
      }
      this.prevGear = inp.gear;
    }

    this.upshiftTimer = Math.max(0, this.upshiftTimer - dt);
    this.downshiftTimer = Math.max(0, this.downshiftTimer - dt);

    // Audio RPM: a seamless upshift drops the revs in ~20 ms (a fast slew, under the cut's dip); elsewhere a ~25 ms
    // smoothing takes the physics' frame steps out of the pitch
    const rpmTop = Math.max(this.rpmRange[1], inp.limiterRpm * 1.05);
    const targetRpm = Math.min(rpmTop, Math.max(this.rpmRange[0], inp.rpm));
    const shifting = this.upshiftTimer > 0 || this.downshiftTimer > 0;
    if (this.audioRpm === 0 || direct) {
      // A `throttleCut` bank hears the revs as its source's event does: each frame's as they are
      this.audioRpm = targetRpm;
    } else if (shifting && !manual) {
      const span = Math.max(4000, rpmTop - this.rpmRange[0]);
      const maxSlew = span * 12 * dt;
      const diff = targetRpm - this.audioRpm;
      this.audioRpm += Math.sign(diff) * Math.min(Math.abs(diff), maxSlew);
    } else {
      this.audioRpm += (targetRpm - this.audioRpm) * Math.min(1, dt / 0.025);
    }
    const rpm = this.audioRpm;
    const pitchTau = shifting || direct ? 0.006 : 0.02;

    // Upshift cut & engagement envelope + downshift ECU auto-blip
    let shiftOnScale = 1.0;
    let shiftOffScale = 1.0;
    // The load the engine is heard under: all of the throttle, except through a manual upshift
    let clutchLoad = 1.0;
    if (direct) {
      // Nothing of the player's own: the throttle carries the shift (effThrottle below)
    } else if (this.upshiftTimer > 0 && manual) {
      // Foot off and clutch in: the engine is heard on its overrun note while the revs fall, then the throttle comes
      // back in over the last third as the clutch bites. The on-load voice hands over to the overrun one (a pedal
      // still flat on the floor holds the overrun voice down, so cutting only the on-load one left a hole)
      const p = 1 - this.upshiftTimer / this.upshiftLen;
      clutchLoad = p < 0.65 ? 0 : (p - 0.65) / 0.35;
    } else if (this.upshiftTimer > 0) {
      // The ignition cut: a short dip (not a hole: the engine never stops sounding through a seamless shift), then
      // back onto the next gear with a slight punch
      const p = 1 - this.upshiftTimer / this.upshiftLen;
      if (p < 0.4) {
        shiftOnScale = 0.55;
        shiftOffScale = 0.75;
      } else {
        const reg = (p - 0.4) / 0.6;
        shiftOnScale = 0.55 + 0.5 * Math.sin(reg * Math.PI * 0.5);
        shiftOffScale = 0.75 + 0.25 * reg;
      }
    }
    const blipThrottle = direct
      ? shiftBlipLevel(m.shift?.blip, this.blipT < 0 ? -1 : this.blipT + dt / 2)
      : this.downshiftTimer > 0
        ? Math.sin((1 - this.downshiftTimer / 0.085) * Math.PI) * 0.78
        : 0;
    if (this.blipT >= 0) this.blipT = this.blipT + dt > (m.shift?.blip?.endS ?? 0) ? -1 : this.blipT + dt;
    // Through a `throttleCut` up-shift the throttle is shut, pedal or not, on each frame within the cut (as the
    // source's game samples its physics once a frame)
    const cutOn = direct && this.cutT < (m.shift?.cutS ?? UPSHIFT_S);
    if (direct) this.cutT += dt;
    const effThrottle = cutOn ? 0 : Math.max(this.smoothThrottle, blipThrottle) * clutchLoad;

    // Dynamic exhaust filter: opens up progressively with RPM and load so high revs scream cleanly
    const rpmNorm = Math.min(1, Math.max(0, (rpm - this.rpmRange[0]) / Math.max(1000, rpmTop - this.rpmRange[0])));
    const cutoffHz = m.flatEngine
      ? this.ctx.sampleRate / 2
      : m.loadFilter
        ? loadFilterHz(m.loadFilter, effThrottle)
        : 3200 + rpmNorm * 6800 + effThrottle * 3800;
    const shelfDb = m.flatEngine ? 0 : -1.5 + rpmNorm * 5.0 * (0.4 + 0.6 * effThrottle);
    this.engineFilter.frequency.setTargetAtTime(cutoffHz, now, 0.018);
    this.engineShelf.gain.setTargetAtTime(shelfDb, now, 0.018);

    const engineAlive = inp.stalled ? 0 : 1;
    // A `throttleCut` bank's loops follow their gains within a mix block, as the source's FMOD event does (it ramps a
    // volume change over its ~11 ms block): a recording the revs bring in is there at once, not faded in over 30 ms
    const engineTau = direct ? 0.006 : this.upshiftTimer > 0 || this.downshiftTimer > 0 ? 0.012 : tau;
    const weights: GranularWeights = { onExt: 0, offExt: 0, onInt: 0, offInt: 0 };
    for (const view of ['ext', 'int'] as Lc26View[]) {
      const onness = lerpTable(m.throttleCurve[view], effThrottle);
      const tg = m.throttleGain?.[view];
      const wOn = (tg ? lerpTable(tg.on, effThrottle) : Math.sin(onness * Math.PI * 0.5)) * shiftOnScale * engineAlive;
      const wOff = (tg ? lerpTable(tg.off, effThrottle) : Math.cos(onness * Math.PI * 0.5)) * shiftOffScale * engineAlive;
      const viewLevel = view === 'int' ? this.viewMix : 1 - this.viewMix;
      const active = viewLevel > 0.002 && engineAlive > 0;
      if (this.granular) {
        weights[view === 'ext' ? 'onExt' : 'onInt'] = active ? wOn : 0;
        weights[view === 'ext' ? 'offExt' : 'offInt'] = active ? wOff : 0;
        continue;
      }
      // (Loops with their own throttle gains, `EngineEntry.throttle`, read them at the throttle the layers' are read at)
      this.engine[view].on.update(rpm, active ? wOn : 0, true, now, dt, engineTau, pitchTau, 1, effThrottle);
      this.engine[view].off.update(rpm, active ? wOff : 0, true, now, dt, engineTau, pitchTau, 1, effThrottle);
    }
    this.granular?.set(rpm, weights, now, pitchTau, engineTau);
    if (m.rpmShots) this.updateRpmShots(m.rpmShots, engineAlive > 0 ? rpm : -1, effThrottle, now);

    // Turbo (`boost` = gauge bar; pitched subtly with boost so spool rises naturally)
    const onnessExt = lerpTable(m.throttleCurve.ext, effThrottle);
    const boost = Math.max(0, inp.boostBarGauge);
    const turboMix = m.turboMix;
    if (turboMix && m.turbo.some((e) => e.gain)) {
      // The source's turbo recording(s): each one's gain and rate over its event's boost parameter, at the view's level
      const x = Math.min(turboMix.maxBoost, boost);
      this.turboOn?.update(x, engineAlive * this.perView(turboMix.view), false, now, dt, tau, 0.02, 1, effThrottle);
      // Its blow-off: as the boost falls into the low end of the event's boost sheet
      if (turboMix.bovBelow !== undefined && this.prevTurboBoost >= turboMix.bovBelow && x < turboMix.bovBelow && engineAlive > 0) {
        const g = turboMix.bovThrottle ? lerpTable(turboMix.bovThrottle, effThrottle) : 1;
        if (g > 1e-3) this.playOneshot(`blowoff_${inp.view}`, g);
      }
      this.prevTurboBoost = x;
    } else {
      const boostFade = engineAlive * Math.min(1, boost / 0.25) * (0.35 + 0.65 * Math.min(1, boost / 2.2));
      this.turboOn?.update(boost, boostFade * Math.sin(onnessExt * Math.PI * 0.5), false, now, dt, tau);
      this.turboOff?.update(boost, boostFade * Math.cos(onnessExt * Math.PI * 0.5), false, now, dt, tau);
    }

    // Transmission whine (`drivetrain_speed`; taken as road speed in km/h, clamped to its 0..300 range). A bank with
    // a `driveline` section, on physics that gives the driveshafts, takes the speed, the on/off blend and the level
    // from them instead
    const drive =
      m.driveline && inp.driveshaftRadS !== undefined
        ? drivelineMix(m.driveline, inp.driveshaftRadS, inp.driveshaftTorqueNm ?? 0)
        : null;
    const ds = Math.min(drive ? 400 : 300, Math.max(0, drive ? drive.axisKmh : inp.speedKmh));
    const minDs = this.transOn?.voices[0]?.key ?? 20;
    const dsFade = Math.min(1, ds / Math.max(20, minDs * 0.45));
    const dsAxis = Math.max(25, ds);
    const transOnness = drive ? drive.onness : onnessExt;
    const transLevel = drive
      ? dsFade *
        drive.level *
        ((m.driveline?.gain?.ext ?? 1) * (1 - this.viewMix) + (m.driveline?.gain?.int ?? 1) * this.viewMix)
      : dsFade;
    const transMix = m.transmissionMix;
    if (transMix && m.transmission.some((e) => e.gain)) {
      // The source's transmission recording(s): each one's gain table over road speed, its event's throttle curve and
      // its level against the view's engine; pitched by speed (or by its own `rate` table) up to the event parameter's top
      const speed = Math.min(transMix.maxSpeed ?? 350, Math.max(0, inp.speedKmh));
      // (Recordings with throttle and rpm gains of their own read them here; the others have none)
      this.transOn?.update(speed, lerpTable(transMix.throttleGain, effThrottle) * this.perView(transMix.view), true, now, dt, tau, 0.02, 1, effThrottle, rpm);
    } else {
      this.transOn?.update(dsAxis, transLevel * Math.sin(transOnness * Math.PI * 0.5), true, now, dt, tau);
      this.transOff?.update(dsAxis, transLevel * Math.cos(transOnness * Math.PI * 0.5), true, now, dt, tau);
    }

    // Gear whine: the loaded pair at the engine's speed, levelled by the driveshafts' torque where the physics gives it
    // and by the pedal where it does not
    if (this.gearWhineVoice && m.gearWhine) {
      const floor = clamp01(m.gearWhine.floor ?? 0.2);
      const load = drive ? drive.level : floor + (1 - floor) * effThrottle;
      const whine = gearWhineMix(m.gearWhine, inp.rpm, inp.gear, load * dsFade, this.viewMix);
      this.gearWhineVoice.set(whine.gain, whine.rate, now, dt, 0.03, 0.015);
    }
    // The transaxle's pairs: `gearMesh` in both views at its per-view gain, or outside only where the bank has the
    // cockpit's own (`gearMeshInt`), which then plays in the cockpit at its `gain.int`
    const meshes: [GearMeshSpec | undefined, { drive: LoopVoice; coast: LoopVoice }[], GearMeshSpec['gain']][] = [
      [m.gearMesh, this.meshVoices, this.meshVoicesInt.length ? { ext: m.gearMesh?.gain?.ext ?? 1, int: 0 } : m.gearMesh?.gain],
      [m.gearMeshInt, this.meshVoicesInt, { ext: 0, int: m.gearMeshInt?.gain?.int ?? 1 }],
    ];
    for (const [spec, voices, gain] of meshes) {
      if (!spec || !voices.length) continue;
      const floor = clamp01(spec.floor ?? 0.2);
      const load = drive ? drive.level : floor + (1 - floor) * effThrottle;
      const mesh = gearMeshMix(
        { gears: spec.gears, speedLevel: spec.speedLevel, gain },
        inp.rpm,
        inp.gear,
        load * dsFade,
        drive ? drive.onness : onnessExt,
        this.viewMix,
        inp.driveshaftRadS
      );
      for (let i = 0; i < voices.length; i++) {
        const on = i === mesh.pair;
        voices[i].drive.set(on ? mesh.drive : 0, mesh.rate, now, dt, 0.03, 0.015);
        voices[i].coast.set(on ? mesh.coast : 0, mesh.rate, now, dt, 0.03, 0.015);
      }
    }

    // Electric machine whine: silent unless the physics reports its power
    if (this.mguVoice && m.mgu) {
      const mgu = mguMix(m.mgu, inp.mguRpm ?? inp.rpm, inp.mguPowerKw, this.viewMix);
      this.mguVoice.set(mgu.gain, mgu.rate, now, dt, 0.04, 0.03);
    }

    // The source's own backfire (`BackfireSpec`): one per lift, from the pedal at its trigger down to its maximum
    const bf = m.backfire;
    if (bf) {
      if (foot >= bf.triggerGas) this.backfireArmed = true;
      else if (this.backfireArmed && foot <= bf.maxGas) {
        this.backfireArmed = false;
        if (rpm >= bf.minRpm && rpm <= bf.maxRpm && this.rng() < (bf.chance?.[inp.view] ?? 1)) {
          const jitter = bf.pitchJitterSt?.[inp.view] ?? 0;
          const rate = jitter > 0 ? Math.pow(2, ((2 * this.rng() - 1) * jitter) / 12) : 1;
          const level = lerpTable(bf.throttleGain[inp.view], foot);
          const g = this.playOneshot(`backfire_${inp.view}`, level, 0, rate);
          exhaustPopEvents.player?.(level, 0);
          if (g) this.backfiresPlaying.push({ gain: g, level: g.gain.value / Math.max(1e-6, level), view: inp.view, endsAt: now + 2 });
        }
      }
      // Its event's throttle curve stays on its level while it plays
      for (let i = this.backfiresPlaying.length - 1; i >= 0; i--) {
        const p = this.backfiresPlaying[i];
        if (now > p.endsAt) this.backfiresPlaying.splice(i, 1);
        else p.gain.gain.setTargetAtTime(p.level * lerpTable(bf.throttleGain[p.view], foot), now, 0.01);
      }
    }

    // Lift-off: blow-off valve + overrun backfires / pops
    this.popCooldown = Math.max(0, this.popCooldown - dt);
    const lifted = this.prevThrottle > 0.55 && foot < 0.15;
    if (lifted && bf) {
      if (boost > 0.8) this.playOneshot('blowoff', 0.35 * Math.min(1, boost / 2));
    } else if (lifted) {
      this.liftTimer = 0.9;
      if (boost > 0.8) this.playOneshot('blowoff', 0.35 * Math.min(1, boost / 2));
      // Not on top of a downshift's pop this frame or a moment ago
      if (rpm > (m.lift?.popMinRpm ?? 8500) && this.popCooldown === 0) {
        const role = inp.view === 'int' ? 'backfire_int' : this.rng() < 0.5 ? 'backfire_ext' : 'pop_ext';
        const maxBurst = Math.max(1, Math.round(this.popTuning.maxLiftBurstCount));
        const count = maxBurst === 1 ? 1 : maxBurst === 2 ? (this.rng() < 0.7 ? 1 : 2) : 1 + Math.floor(this.rng() * maxBurst);
        let delay = 0;
        for (let i = 0; i < count; i++) {
          this.playExhaustPop(role, this.popTuning.liftGain, delay);
          delay += sampleRange(this.popTuning.liftBurstGapRangeS, this.rng);
        }
        this.popCooldown = this.popTuning.liftCooldownS;
      }
    }
    this.liftTimer = Math.max(0, this.liftTimer - dt);
    const crackleMinRpm = m.lift?.crackleMinRpm ?? 9000;
    if (!bf && this.liftTimer > 0 && foot < 0.1 && rpm > crackleMinRpm && this.popCooldown === 0 && this.rng() < dt * this.popTuning.crackleRatePerS) {
      this.playExhaustPop(inp.view === 'int' ? 'backfire_int' : 'pop_ext', this.popTuning.crackleGain);
      this.popCooldown = sampleRange(this.popTuning.cooldownRangeS, this.rng);
    }
    this.prevThrottle = foot;

    // Tyre skid (the bank's own recordings, per view) and the traction-control cut
    for (const view of ['ext', 'int'] as Lc26View[]) {
      const viewLevel = view === 'int' ? this.viewMix : 1 - this.viewMix;
      const own = m.skid?.[view];
      // A skid loop with its event's own level and pitch is played by how far into the skid the tyres are
      const level = own?.gain !== undefined ? (inp.skidAmount ?? 0) * own.gain : (inp.skid ?? 0);
      this.skidVoices[view]?.set(viewLevel > 0.002 ? level : 0, (inp.skidRate ?? 1) * (own?.rate ?? 1), now, dt, 0.05);
    }
    const tcBank = m.tractionControl;
    if (tcBank?.gain && tcBank.release) {
      // The events' level and pitch per view, and their release after the cut (their `decay` curve)
      this.tcOffS = inp.tcActive ? 0 : this.tcOffS + dt;
      this.tcLevel = inp.tcActive ? this.tcLevel + (1 - this.tcLevel) * Math.min(1, dt / 0.03) : Math.min(this.tcLevel, lerpTable(tcBank.release, this.tcOffS));
      if (this.tcViewVoices.ext) {
        // Each view's own loop at its level, crossfaded as the views are
        for (const view of ['ext', 'int'] as Lc26View[]) {
          this.tcViewVoices[view]?.set(this.tcLevel * this.perView({ [view]: tcBank.gain[view] ?? 0 }), tcBank.rate?.[view] ?? 1, now, dt, 0.01);
        }
      } else {
        this.tcVoice?.set(this.tcLevel * this.perView(tcBank.gain), this.perView(tcBank.rate ?? { ext: 1, int: 1 }), now, dt, 0.01);
      }
    } else {
      this.tcLevel += ((inp.tcActive ? 1 : 0) - this.tcLevel) * Math.min(1, dt / (inp.tcActive ? 0.03 : 0.12));
      this.tcVoice?.set(this.tcLevel * 0.35, 1, now, dt, 0.03);
    }

    // Ambient loops: the wind grows with the square of the speed and rises a little in pitch, louder in the open cockpit;
    // the tyres' rolling noise comes in with speed and pitches with the wheels; the bodywork rattles in the cockpit as
    // the suspension works
    const speedShare = clamp01(inp.speedKmh / 300);
    const rollShare = clamp01(inp.speedKmh / 200);
    // A loop with its event's own curves (`AmbientLoopEntry.gain`): its gain and pitch over its parameter, its level per
    // view
    const ambient = (entry: AmbientLoopEntry, voice: LoopVoice | null, tau: number, scale = 1): boolean => {
      if (!entry.gain || !voice) return false;
      const x = entry.param === 'bodywork' ? clamp01(inp.bodywork ?? 0) : Math.max(0, inp.speedKmh);
      voice.set(scale * lerpTable(entry.gain, x) * this.perView(entry.view ?? { ext: 1, int: 1 }), entry.rate ? lerpTable(entry.rate, x) : 1, now, dt, tau);
      return true;
    };
    if (!(m.wind && ambient(m.wind, this.windVoice, 0.08, this.windGain))) {
      this.windVoice?.set(this.windGain * 0.45 * speedShare * speedShare * (0.6 + 0.4 * this.viewMix), 0.8 + 0.35 * speedShare, now, dt, 0.08);
    }
    if (!(m.tyreRolling && ambient(m.tyreRolling, this.rollingVoice, 0.08))) {
      this.rollingVoice?.set(
        0.3 * Math.pow(rollShare, 0.8) * (1 - 0.3 * this.viewMix),
        Math.min(1.5, Math.max(0.5, 0.55 + 0.75 * (inp.speedKmh / 250))),
        now,
        dt,
        0.08
      );
    }
    if (!(m.bodywork && ambient(m.bodywork, this.bodyworkVoice, 0.05))) {
      this.bodyworkVoice?.set(0.5 * clamp01(inp.bodywork ?? 0) * this.viewMix, 1, now, dt, 0.05);
    }

    // Rev limiter bounce, retriggered while held on the limiter: a bank's own limiter event per view at its level
    // (`limiter_<view>`), else the interior limiter recording
    this.limiterCooldown = Math.max(0, this.limiterCooldown - dt);
    if (rpm >= inp.limiterRpm - 60 && thr > 0.9 && this.limiterCooldown === 0) {
      if (!this.playOneshot(`limiter_${inp.view}`, 1)) this.playOneshot('limiter', inp.view === 'int' ? 0.3 : 0.18);
      this.limiterCooldown = m.limiterRetriggerS ?? 0.9;
    }
  }

  /**
   * After a gap in the updates (pause, mute, a restart): the next frame re-reads the gear and pedal instead of
   * hearing a shift or a lift from the values before the gap, and the shift and lift envelopes of before it end
   */
  public resync(): void {
    this.primed = false;
    this.rpmShotPrev = -1;
    const now = this.ctx.currentTime;
    for (const p of this.rpmShotsPlaying) {
      p.gain.gain.setTargetAtTime(0, now, 0.004);
      try {
        p.src.stop(now + 0.02);
      } catch {
        // (already ended)
      }
    }
    this.rpmShotsPlaying.length = 0;
    this.upshiftTimer = 0;
    this.downshiftTimer = 0;
    this.liftTimer = 0;
    this.blipT = -1;
    this.cutT = Infinity;
    this.backfireArmed = false;
  }

  public setLevel(level: number): void {
    this.bus.gain.setTargetAtTime(level, this.ctx.currentTime, 0.04);
  }

  /** Scales the bank's own wind loop (`CarSoundSource.windGain`) */
  public setWindGain(gain: number): void {
    this.windGain = gain;
  }

  public dispose(): void {
    this.ready = false;
    this.disposed = true;
    for (const view of ['ext', 'int'] as Lc26View[]) {
      this.engine[view].on?.dispose();
      this.engine[view].off?.dispose();
    }
    this.turboOn?.dispose();
    this.turboOff?.dispose();
    this.transOn?.dispose();
    this.transOff?.dispose();
    for (const v of Object.values(this.skidVoices)) v?.dispose();
    this.tcVoice?.dispose();
    for (const v of Object.values(this.tcViewVoices)) v?.dispose();
    this.windVoice?.dispose();
    this.rollingVoice?.dispose();
    this.bodyworkVoice?.dispose();
    this.mguVoice?.dispose();
    this.gearWhineVoice?.dispose();
    for (const v of [...this.meshVoices, ...this.meshVoicesInt]) {
      v.drive.dispose();
      v.coast.dispose();
    }
    this.granular?.dispose();
    this.granular = null;
    for (const n of this.toneNodes.splice(0)) n.disconnect();
    for (const entry of this.activeOneshots) {
      entry.src.onended = null;
      try {
        entry.src.stop();
      } catch {
        // (already ended)
      }
      entry.src.disconnect();
      entry.gain.disconnect();
    }
    this.activeOneshots.clear();
    this.backfiresPlaying.length = 0;
    for (const p of this.rpmShotsPlaying.splice(0)) {
      p.src.onended = null;
      try {
        p.src.stop();
      } catch {
        // (already ended)
      }
      p.src.disconnect();
      p.gain.disconnect();
    }
    this.oneshots.clear();
    this.oneshotLevels.clear();
    this.rpmShotBuffers.ext = undefined;
    this.rpmShotBuffers.int = undefined;
    this.viewBus.ext.disconnect();
    this.viewBus.int.disconnect();
    this.engineFilter.disconnect();
    this.engineShelf.disconnect();
    this.bus.disconnect();
  }
}

/** Responses fetched ahead (during loading) by `prefetchSoundBank`, each handed out once */
const prefetched = new Map<string, Promise<Response>>();
/**
 * Manifest URLs of the banks whose prefetch has started: a bank's files are fetched ahead once, so asking again for a
 * bank already handed out (a remount, swapping back to a car) does not download it all again
 */
const prefetchedBanks = new Set<string>();

function fetchBankFile(url: string): Promise<Response> {
  const early = prefetched.get(url);
  if (early) {
    prefetched.delete(url);
    return early.then((r) => r, () => fetch(url));
  }
  return fetch(url);
}

/** Most prefetched responses kept waiting at once; the oldest are dropped past this (a car never loaded) */
const MAX_PREFETCHED = 400;

function rememberPrefetch(url: string, response: Promise<Response>): void {
  // Handled here so a failed early fetch is not an unhandled rejection; fetchBankFile retries it
  response.catch(() => {});
  prefetched.set(url, response);
  while (prefetched.size > MAX_PREFETCHED) {
    const oldest = prefetched.keys().next().value;
    if (oldest === undefined) break;
    prefetched.delete(oldest);
  }
}

/**
 * Starts downloading a car's sound bank (manifest and every file) at low priority while the loading screen is up, so
 * the sound is there as soon as the audio unlocks on the first key press. Decoding still waits for the AudioContext.
 */
export function prefetchSoundBank(assetDir: string): void {
  if (typeof window === 'undefined') return;
  const manifestUrl = withBasePath(`${assetDir}manifest.json`);
  if (prefetchedBanks.has(manifestUrl)) return;
  prefetchedBanks.add(manifestUrl);
  const init = { priority: 'low' } as RequestInit;
  const manifest = fetch(manifestUrl, init);
  rememberPrefetch(manifestUrl, manifest.then((r) => r.clone()));
  // No manifest fetched: a later call may try again
  const forget = () => prefetchedBanks.delete(manifestUrl);
  void manifest
    .then((r) => (r.ok ? (r.json() as Promise<Lc26AudioManifest>) : null))
    .then((m) => {
      if (!m) {
        forget();
        return;
      }
      const files = new Set<string>([
        ...Object.values(m.engine ?? {}).flat().map((e) => e.file),
        ...(m.transmission ?? []).map((e) => e.file),
        ...(m.turbo ?? []).map((e) => e.file),
        ...(m.oneshots ?? []).map((e) => e.file),
        ...Object.values(m.skid ?? {}).filter(Boolean).map((e) => (e as { file: string }).file),
        ...(m.tractionControl ? [m.tractionControl.file, ...Object.values(m.tractionControl.views ?? {}).map((e) => e!.file)] : []),
        ...[m.wind, m.tyreRolling, m.bodywork].filter((e): e is RawLoopEntry => !!e).map((e) => e.file),
        ...(m.mgu?.file ? [m.mgu.file] : []),
        ...(m.gearWhine?.file ? [m.gearWhine.file] : []),
        ...(m.granular?.tracks ?? []).map((t) => t.file),
      ]);
      for (const f of files) {
        const url = withBasePath(assetDir + f);
        if (!prefetched.has(url)) rememberPrefetch(url, fetch(url, init));
      }
    })
    .catch(forget);
}
