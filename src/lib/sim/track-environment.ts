/**
 * The track as every car on it shares it: rubber / marbles / surface temperature (`track-evolution.ts`), the weather
 * and the water on the road (`weather.ts`) and the slipstream / dirty-air wake each car sheds (`aero-wake.ts`).
 *
 * One instance per circuit, owned by the main sim loop so the player's car gets the evolving road and the wake of
 * any car near it in every mode (solo practice, an AI race, multiplayer). An `AiOpponentField` given this instance
 * leaves the update to its owner; without one (headless use) the field runs its own.
 */
import { createTrackSampleBuffer, type BuiltTrackData } from '@/lib/track-data';
import { evaluateAeroWakeDeficit, type WakeEmitterCar } from '@/lib/sim/aero-wake';
import {
  DEFAULT_TRACK_EVOLUTION_SAMPLE,
  projectWheelsToTrackSLat,
  type TrackEvolutionSample,
  TrackEvolutionState,
} from '@/lib/sim/track-evolution';
import { aiLineOffsetM } from '@/lib/sim/speed-profile';
import type { InterpolatedPeerState } from '@/lib/sim/multiplayer-sync';
import type { SimulatorCar } from '@/lib/sim/simulator-car';
import type { TireCompound } from '@/types/f1';
import {
  DEFAULT_SESSION_CONDITIONS,
  type SessionConditions,
  type WeatherContactSample,
  WeatherState,
  type WeatherSyncState,
} from '@/lib/sim/weather';
import { lowGripCall, recommendedCompound, WET_TYRE_TRAITS, wetGripFactor, wetnessFromWater } from '@/lib/sim/wet-tyres';
import { FULL_REALISM, type SimRealismFlags } from '@/lib/sim/sim-realism';

/** Below this speed a car lays no rubber (m/s) */
const MIN_ROLLING_MS = 1;
/** An AI car changes tyres once the weather has called for another compound this long (s) */
const AI_TYRE_CHANGE_S = 25;
/** Typical cornering speed the AI's wet pace is judged at (m/s) */
const AI_PACE_REF_MS = 40;

const isRainTyre = (c: TireCompound) => c === 'intermediate' || c === 'wet';

/** An AI car's standing tyre call: what the weather calls for, how long it has (s), and its own dry slick */
interface AiTyreCall {
  target: TireCompound;
  waitedS: number;
  slick: TireCompound;
}

export class TrackEnvironment {
  public readonly trackEvolution: TrackEvolutionState;
  /** Sky, temperatures and the water on the road */
  public readonly weather: WeatherState;
  /** Every car's state before any is updated, simulated cars first (reused: no per-frame allocation) */
  private readonly emitters: WakeEmitterCar[] = [];
  /** Per simulated car: its weather and track-evolution samples (reused) and its AI's tyre call (`aiTyreCall`) */
  private readonly weatherSamples = new WeakMap<SimulatorCar, WeatherContactSample>();
  private readonly evoSamples = new WeakMap<SimulatorCar, TrackEvolutionSample>();
  private readonly tyreCalls = new WeakMap<SimulatorCar, AiTyreCall>();
  private readonly wheelS: [number, number, number, number] = [0, 0, 0, 0];
  private readonly wheelLat: [number, number, number, number] = [0, 0, 0, 0];
  private readonly wheelEvoTmp: TrackEvolutionSample = { ...DEFAULT_TRACK_EVOLUTION_SAMPLE };
  /** Race control's Low Grip Conditions, declared for the whole track from the racing line's water (`lowGripCall`) */
  private lowGripDeclared = false;
  /** True until the first update of a session: the AI cars start on the right tyres */
  private freshSession = true;
  /** Restarts of the weather so far (`weatherRestarts`) */
  private restarts = 0;
  /** Simulation realism for every car on the track (the player's choice applies to the AI field too) */
  private realism: Readonly<SimRealismFlags> = FULL_REALISM;
  private readonly realismApplied = new WeakMap<SimulatorCar, Readonly<SimRealismFlags>>();
  private readonly sampleBuf = createTrackSampleBuffer();

  constructor(
    private readonly track: BuiltTrackData,
    conditions: SessionConditions = DEFAULT_SESSION_CONDITIONS
  ) {
    this.trackEvolution = new TrackEvolutionState(track.totalLengthM);
    this.weather = new WeatherState(track.totalLengthM, conditions);
    this.trackEvolution.baseTrackTempC = this.weather.trackTempC;
    if (conditions.surfacePreset) this.trackEvolution.reset(conditions.surfacePreset);
    if (conditions.surfaceTimeScale !== undefined) this.trackEvolution.timeScale = conditions.surfaceTimeScale;
  }

  /** A fresh session: back to the baseline rubber, no marbles, and the weather back to its start */
  public reset(): void {
    this.weather.reset();
    this.restartTrack();
  }

  /** The track's half of a session restart, after the weather's: the conditions' rubber, its timescale and temperature */
  private restartTrack(): void {
    this.trackEvolution.reset(this.weather.conditions.surfacePreset ?? 'natural');
    this.trackEvolution.timeScale = this.weather.conditions.surfaceTimeScale ?? 1;
    this.trackEvolution.baseTrackTempC = this.weather.trackTempC;
    this.freshSession = true;
    this.lowGripDeclared = false;
    this.restarts++;
  }

  /**
   * Counts the weather's restarts (a new session, new conditions, a host's other conditions): what follows the weather
   * on its own clock (the water on the windscreen, the wipers) starts over when it changes
   */
  public get weatherRestarts(): number {
    return this.restarts;
  }

  /** Race control's Low Grip Conditions now (FIA 2026 F1 Section B1.5.11) */
  public get lowGrip(): boolean {
    return this.lowGripDeclared;
  }

  /** Simulation realism (tyre wear, temperature grip, fuel, wet severity): reaches each car on its next update */
  public setSimRealism(flags: Readonly<SimRealismFlags>): void {
    this.realism = flags;
  }

  public get simRealism(): Readonly<SimRealismFlags> {
    return this.realism;
  }

  /** New weather / time of day for the session (restarts the weather) */
  public setConditions(conditions: SessionConditions): void {
    this.weather.reset(conditions);
    this.restartTrack();
  }

  /**
   * The host's weather, on a multiplayer guest: eased toward it while the conditions match; when the host's differ
   * (another preset, forecast, seed, rubber preset or timescale), the same full restart as `setConditions`, taken from
   * the host's state
   */
  public applyWeatherSync(snap: WeatherSyncState): void {
    // After the weather's own restart, so the track takes the host's track temperature
    if (this.weather.applySync(snap)) this.restartTrack();
  }

  /**
   * A race with a pit lane makes its AI cars' tyre calls itself and brings them in for the tyres the weather calls for
   * (pit/ai-weather-tyres.ts, the stop: pit/ai-pit.ts): true for a car whose calls the field makes. Unset or false, the
   * change is made here, at once, once the weather has called for it `AI_TYRE_CHANGE_S`
   */
  public aiTyresByField: ((sim: SimulatorCar) => boolean) | null = null;

  /**
   * An AI car's tyres (an instant change, standing in for a pit stop where there is no pit lane): on a dry track it keeps its own slick; rain tyres
   * go on, or come off again, once the weather has called for them for `AI_TYRE_CHANGE_S`. A new session, or a car
   * new to the track, starts on the right tyre at once.
   */
  private aiTyreCall(sim: SimulatorCar, calledFor: TireCompound, fresh: boolean, dt: number): void {
    const current = sim.tireCompound;
    const onRain = isRainTyre(current);
    let call = this.tyreCalls.get(sim);
    if (!call) {
      fresh = true;
      // A car new to the track on rain tyres goes back onto mediums
      call = { target: current, waitedS: 0, slick: onRain ? 'medium' : current };
      this.tyreCalls.set(sim, call);
    }
    // The slick it runs in the dry, to go back onto when the rain tyres come off
    if (!onRain) call.slick = current;
    // A race with a pit lane makes the call itself, through a stop (not at a session's start: those go on in the garage)
    if (!fresh && this.aiTyresByField?.(sim)) {
      call.target = current;
      call.waitedS = 0;
      return;
    }
    const target: TireCompound = isRainTyre(calledFor) ? calledFor : onRain ? call.slick : current;
    if (target === current) {
      call.target = target;
      call.waitedS = 0;
      return;
    }
    // Another call (intermediates to wets, say) waits its own time, not what is left of the last one's
    if (target !== call.target) {
      call.target = target;
      call.waitedS = 0;
    }
    call.waitedS += dt;
    if (fresh || call.waitedS >= AI_TYRE_CHANGE_S) {
      call.waitedS = 0;
      sim.tireCompound = target;
    }
  }

  /** What the last update found under `sim` (its water, wetness and spray), or null before its first update */
  public weatherSampleFor(sim: SimulatorCar): Readonly<WeatherContactSample> | null {
    return this.weatherSamples.get(sim) ?? null;
  }

  /** Water depth (mm) under `sim`, or `offLineM` off the racing line where deeper */
  private waterFor(sim: SimulatorCar, offLineM = 0): number {
    const w = this.weather;
    const sample = this.track.getSampleAtDistance(sim.sMeters);
    const lineM = aiLineOffsetM(sample);
    const under = w.waterAt(sim.sMeters, sim.lateralOffsetM, lineM);
    return offLineM > 0 ? Math.max(under, w.waterAt(sim.sMeters, lineM + offLineM, lineM)) : under;
  }

  /**
   * Residual wet pace margin (1 in the dry): the small extra margin for surface wetness and standing water applied on
   * top of a car's own wet-adapted `aiPlanGrip()` speed profile when it drives without an active `aiPlan`.
   */
  public weatherPaceMargin(sim: SimulatorCar, offLineM = 0): number {
    if (!(this.weather.waterMm > 0)) return 1;
    const water = this.waterFor(sim, offLineM);
    const wet = wetnessFromWater(water);
    const standingMargin = water > 1.2 ? 0.05 * Math.min(1, (water - 1.2) / 1.4) : 0;
    return 1 - 0.03 * wet - standingMargin;
  }

  /**
   * Pace multiplier for an AI car in the conditions (1 in the dry on slicks): its tyres' grip on the water of the
   * racing line here relative to dry slicks, with a little extra margin as the road gets wet. Corner speed goes
   * between √μ (mechanical grip) and faster than μ (downforce), so the grip ratio is taken to the power 0.65.
   * `offLineM`: the water this far off the racing line counts too where it is deeper than under the car (the field's
   * drive plans: a car never holds the swept line exactly)
   */
  public weatherPaceScale(sim: SimulatorCar, offLineM = 0): number {
    const w = this.weather;
    if (!(w.waterMm > 0) && sim.tireCompound !== 'intermediate' && sim.tireCompound !== 'wet') return 1;
    const water = this.waterFor(sim, offLineM);
    const traits = WET_TYRE_TRAITS[sim.tireCompound];
    const gripCorner = traits.dryGrip * wetGripFactor(traits, water, AI_PACE_REF_MS, this.realism.wetSeverity);
    // In standing water (> 1 mm), also account for high-speed aquaplaning into heavy braking zones
    const gripFast = water > 1.0 ? traits.dryGrip * wetGripFactor(traits, water, 65, this.realism.wetSeverity) : gripCorner;
    const grip = Math.min(gripCorner, 0.5 * (gripCorner + gripFast));
    const wet = wetnessFromWater(water);
    const standingMargin = water > 1.2 ? 0.05 * Math.min(1, (water - 1.2) / 1.4) : 0;
    return Math.min(1, Math.pow(Math.max(0.1, grip), 0.65) * (1 - 0.03 * wet - standingMargin));
  }

  /**
   * Deposits rubber for and samples the road under each simulated car, then hands each the wake of every other car:
   * the other simulated cars plus `others` (cars driven elsewhere, e.g. remote players, as wake emitters only).
   */
  public update(dt: number, cars: readonly SimulatorCar[], others: readonly WakeEmitterCar[] = []): void {
    const L = this.track.totalLengthM;
    const emitters = this.emitters;
    const n = cars.length + others.length;
    while (emitters.length < n) emitters.push({ sMeters: 0, lateralOffsetM: 0, speedMs: 0 });
    emitters.length = n;
    for (let i = 0; i < cars.length; i++) {
      emitters[i].sMeters = cars[i].sMeters;
      emitters[i].lateralOffsetM = cars[i].lateralOffsetM;
      emitters[i].speedMs = cars[i].vxMs;
    }
    for (let i = 0; i < others.length; i++) {
      const e = emitters[cars.length + i];
      e.sMeters = others[i].sMeters;
      e.lateralOffsetM = others[i].lateralOffsetM;
      e.speedMs = others[i].speedMs;
    }

    // The weather moves on; the track takes its temperature and rain rinses the rubber off the line
    const weather = this.weather;
    weather.step(dt);
    this.trackEvolution.baseTrackTempC = weather.trackTempC;
    this.trackEvolution.weatherWash(weather.rainIntensity, dt);
    const fresh = this.freshSession;
    this.freshSession = false;
    const calledFor = recommendedCompound(weather.lineWaterMm);
    this.lowGripDeclared = lowGripCall(weather.lineWaterMm, this.lowGripDeclared);

    // Cars driven elsewhere (remote players) sweep the racing line dry here too, as they do on their own clients
    for (const o of others) {
      if (o.speedMs <= MIN_ROLLING_MS) continue;
      const lineLatM = aiLineOffsetM(this.track.getSampleAtDistance(o.sMeters));
      weather.depositCarPass(o.sMeters, o.lateralOffsetM - lineLatM, o.speedMs, dt);
    }

    for (let i = 0; i < cars.length; i++) {
      const sim = cars[i];
      const sample = this.track.getSampleAtDistanceInto
        ? this.track.getSampleAtDistanceInto(sim.sMeters, this.sampleBuf)
        : this.track.getSampleAtDistance(sim.sMeters);
      const racingLineLatM = aiLineOffsetM(sample, sim.racingLineId);

      // Water under the car (the cars sweep the racing line dry), the air temperature, and the AI's tyre call
      if (Math.abs(sim.vxMs) > MIN_ROLLING_MS) {
        weather.depositCarPass(sim.sMeters, sim.lateralOffsetM - racingLineLatM, Math.abs(sim.vxMs), dt);
      }
      let ws = this.weatherSamples.get(sim);
      if (!ws) {
        ws = { waterMm: 0, lineWaterMm: 0, wheelWaterMm: [0, 0, 0, 0], wetness: 0, ambientC: weather.ambientC, rain: 0, sprayIntensity: 0 };
        this.weatherSamples.set(sim, ws);
      }
      ws.waterMm = weather.waterAt(sim.sMeters, sim.lateralOffsetM, racingLineLatM);
      ws.lineWaterMm = weather.lineWaterMm;
      ws.wetness = wetnessFromWater(ws.waterMm);
      ws.ambientC = weather.ambientC;
      ws.rain = weather.rainIntensity;
      ws.humidityPct = weather.humidityPct;
      ws.windVxMs = weather.windVxMs;
      ws.windVzMs = weather.windVzMs;
      ws.lowGrip = this.lowGripDeclared;

      // Actual per-wheel (s, lat) positions in SimulatorWheel order [FR, FL, RR, RL]
      const fallbackHalfTrackM = sim.contactBox ? sim.contactBox.halfWidthM * 0.85 : 0.78;
      projectWheelsToTrackSLat(
        sim.sMeters,
        sim.lateralOffsetM,
        L,
        sim.worldPosition,
        sample.tangent,
        sample.binormal,
        sim.wheels,
        sim.wheelbaseM,
        fallbackHalfTrackM,
        this.wheelS,
        this.wheelLat
      );

      // Topographical per-wheel water film depth [FR, FL, RR, RL]
      const bankDeg = (sample.bankingRad ?? 0) * (180 / Math.PI);
      const slopePct = (sample.slopeSin ?? 0) * 100;
      const halfWidthM = (sample.width ?? 15) * 0.5;
      ws.wheelWaterMm ??= [0, 0, 0, 0];
      for (let w = 0; w < 4; w++) {
        ws.wheelWaterMm[w] = weather.waterAtTopography(
          this.wheelS[w],
          this.wheelLat[w],
          racingLineLatM,
          bankDeg,
          slopePct,
          halfWidthM
        );
      }

      const wake = evaluateAeroWakeDeficit(
        sim.sMeters,
        sim.lateralOffsetM,
        sim.vxMs,
        emitters,
        L,
        sample.curvature,
        i,
        ws.wetness
      );
      ws.sprayIntensity = wake.sprayIntensity ?? 0;

      sim.setWeatherSample?.(ws);
      if (this.realismApplied.get(sim) !== this.realism) {
        sim.setSimRealism?.(this.realism);
        this.realismApplied.set(sim, this.realism);
      }
      if (sim.aiAutoTyres && sim.aiAutopilot) this.aiTyreCall(sim, calledFor, fresh, dt);

      // Per-wheel rubber deposition & marble shedding (only while rolling)
      const absVx = Math.abs(sim.vxMs);
      if (absVx > MIN_ROLLING_MS) {
        for (let w = 0; w < 4; w++) {
          const wh = sim.wheels[w];
          const wSlipPowerW = wh ? wh.fzN * wh.combinedSlipNorm * absVx * 0.12 : 0;
          this.trackEvolution.depositWheelPass(this.wheelS[w], this.wheelLat[w], racingLineLatM, wSlipPowerW, dt);
        }
      }

      // Car-centre and per-wheel dynamic track evolution sampling (rubber, marbles, wet line)
      let evo = this.evoSamples.get(sim);
      if (!evo) {
        evo = {
          ...DEFAULT_TRACK_EVOLUTION_SAMPLE,
          wheelGripMultiplier: [1, 1, 1, 1],
          wheelMarbleLevel: [0, 0, 0, 0],
        };
        this.evoSamples.set(sim, evo);
      }
      this.trackEvolution.sampleInto(
        sim.sMeters,
        sim.lateralOffsetM,
        racingLineLatM,
        ws.wetness,
        this.realism.wetSeverity,
        evo
      );
      const wGrip = (evo.wheelGripMultiplier ??= [1, 1, 1, 1]);
      const wMarbles = (evo.wheelMarbleLevel ??= [0, 0, 0, 0]);
      for (let w = 0; w < 4; w++) {
        const wWet = ws.wheelWaterMm[w] > 0 ? wetnessFromWater(ws.wheelWaterMm[w]) : ws.wetness;
        this.trackEvolution.sampleInto(
          this.wheelS[w],
          this.wheelLat[w],
          racingLineLatM,
          wWet,
          this.realism.wetSeverity,
          this.wheelEvoTmp
        );
        wGrip[w] = this.wheelEvoTmp.gripMultiplier;
        wMarbles[w] = this.wheelEvoTmp.marbleLevel;
      }
      sim.setTrackEvolutionSample?.(evo);

      sim.setAeroWakeState?.(wake);
    }
  }
}

/**
 * Fills `out` (reused, grown as needed) with the wake emitters of the cars driven elsewhere: remote players and the
 * like, placed on the track from their interpolated pose. The best-lap ghost sheds no air and is left out.
 */
export function peerWakeEmitters(
  track: Pick<BuiltTrackData, 'projectWorldToTrack'>,
  peers: readonly InterpolatedPeerState[],
  out: WakeEmitterCar[]
): WakeEmitterCar[] {
  let n = 0;
  for (const p of peers) {
    if (p.ghost) continue;
    const proj = track.projectWorldToTrack(p.position.x, p.position.z, p.trackS);
    if (!Number.isFinite(proj.s) || !Number.isFinite(proj.lateralOffset)) continue;
    if (n >= out.length) out.push({ sMeters: 0, lateralOffsetM: 0, speedMs: 0 });
    out[n].sMeters = proj.s;
    out[n].lateralOffsetM = proj.lateralOffset;
    out[n].speedMs = p.speedKmh / 3.6;
    n++;
  }
  out.length = n;
  return out;
}
