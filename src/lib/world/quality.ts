// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  DisplayRate,
  FrameWorkWindow,
  QualityGovernor,
  STEP_DOWN,
  frameBudgetMs,
  hasHeadroom,
  ladderFor,
  orderForBound,
  planAt,
  renderSizes,
  resolutionLast,
  resolutionStepRefused,
  stepBound,
  weakGpuStartLevel,
  type GraphicsQuality,
  type PlanOptions,
  type RenderPlan,
  type RungId,
} from '../render/adaptive-quality';
import { cpuPressure, startCpuPressure } from '../render/cpu-pressure';
import { FramePacer } from '../render/frame-pacer';
import {
  browserStore,
  classifyRenderer,
  noteRenderer,
  readLossMemory,
  recordContextLoss,
  rendererName,
  safeStartPlan,
} from '../render/gpu-health';

export interface WorldQualityOptions {
  touch: boolean;
  sharedMemory?: boolean;
  compactSkyline?: boolean;
  gl?: WebGLRenderingContext | WebGL2RenderingContext;
  weakGpu?: boolean;
  quality?: GraphicsQuality;
  renderScale?: number;
  minScale?: number;
  automatic?: boolean;
  sharpLow?: boolean;
  capFps?: number;
  /** Effects the free-roam view actually renders. Leave unused rungs out. */
  effects?: readonly Extract<RungId, 'mirrors' | 'reflections' | 'msaa' | 'shadows'>[];
}

export interface WorldPlan extends RenderPlan {
  pixelRatio: number;
  tileRadius: 1 | 2 | 3;
  lodBias: 0 | 1;
  trafficDensity: number;
  propDensity: number;
}

/** The scenery rung trims the skyline, the far-car rung thins background traffic.
 * At the floor first simplify buildings beyond the 100 m detail margin,
 * then shed the remaining distant ring. Neither affects the physics ring. */
export function worldPlan(plan: RenderPlan, extra: number, gentle: boolean, dpr: number): WorldPlan {
  const trim = gentle || plan.shortScenery;
  return {
    ...plan,
    shadows: extra >= 2 ? 'off' : plan.shadows,
    pixelRatio: renderSizes(plan, dpr, 2, null).canvasRatio,
    tileRadius: extra >= 2 ? 1 : trim ? 2 : 3,
    lodBias: extra >= 1 ? 1 : 0,
    trafficDensity: extra >= 2 ? 0 : extra >= 1 ? 0.25 : plan.farCars ? 0.5 : gentle ? 0.75 : 1,
    propDensity: extra >= 2 ? 0.15 : extra >= 1 ? 0.3 : plan.shortScenery ? 0.6 : gentle ? 0.8 : 1,
  };
}

const deviceRatio = () => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);
const optionalEffects = ['mirrors', 'reflections', 'msaa', 'shadows'] as const;

/** Renderer-only adaptation. Call frame on each RAF, after polling controls.
 * Its return value gates rendering only, never worker ticks or tile collision work. */
export class WorldQuality {
  private readonly governor: QualityGovernor;
  private readonly pacer: FramePacer;
  private readonly display = new DisplayRate();
  private readonly work = new FrameWorkWindow();
  private readonly automatic: boolean;
  private readonly gentle: boolean;
  private readonly sharedMemory: boolean;
  private readonly preset: GraphicsQuality;
  private readonly ultra: boolean;
  private readonly scale: number;
  private readonly opts: PlanOptions;
  private readonly nativeCount: number;
  // A CPU-bound session may need the city steps before dropping resolution.
  // Remember where they landed so desktop recovery unwinds them in reverse.
  private readonly citySteps = new Set<number>();
  private previousRaf = NaN;
  private previousDraw = NaN;
  private started = NaN;
  private dpr = deviceRatio();
  private current: WorldPlan;

  constructor(options: WorldQualityOptions) {
    const name = rendererName(options.gl ?? null);
    if (name) noteRenderer(name);
    const safety = safeStartPlan(readLossMemory(browserStore(), Date.now()), classifyRenderer(name));
    this.gentle = options.weakGpu ?? safety.gentle;
    this.sharedMemory = !!options.sharedMemory && !options.compactSkyline;
    this.automatic = options.automatic ?? true;
    // The city uses WebGL2. Don't step through the WebGPU-only effects ladder
    // before shedding the more expensive shadows and post-processing.
    this.ultra = options.quality === 'ultra';
    this.preset = this.ultra ? 'high' : options.quality ?? (this.gentle || options.touch ? 'low' : 'medium');
    this.scale = options.renderScale ?? 1;
    this.opts = {
      touch: options.touch,
      weakGpu: this.gentle && !options.touch,
      minScale: options.minScale,
      sharpLow: options.sharpLow ?? (!this.gentle && options.touch),
      skip: optionalEffects.filter((effect) => !options.effects?.includes(effect)),
    };
    this.nativeCount = ladderFor(this.preset, this.scale, this.opts).length;
    // Honour an explicit starting preset except after a context loss. The
    // governor still adapts it during play, including on software renderers.
    const start = this.automatic && (!options.quality || safety.switchToLow)
      ? weakGpuStartLevel(this.preset, this.scale, this.opts) : 0;
    this.governor = new QualityGovernor(this.nativeCount + 2, start, { recover: !options.touch });
    this.pacer = new FramePacer(options.capFps ?? 0);
    this.current = this.readPlan();
    if (this.automatic) startCpuPressure();
  }

  get plan(): Readonly<WorldPlan> {
    return this.current;
  }

  private readPlan(): WorldPlan {
    const level = this.governor.level - this.citySteps.size;
    const base = planAt(this.preset, this.scale, level, this.opts);
    this.dpr = deviceRatio();
    const plan = worldPlan({ ...base, ultra: this.ultra && this.governor.level === 0 },
      this.citySteps.size, this.gentle, this.dpr);
    // Older worlds reuse full building geometry for their outer ring.
    // Shared-memory GPUs can retain the full 1500 m range with LOD2.
    if (this.sharedMemory && !plan.ultra && plan.tileRadius === 3) plan.tileRadius = 2;
    return plan;
  }

  setCap(capFps: number): void {
    this.pacer.setCap(capFps);
    this.interrupt();
  }

  /** Feed CPU render work after drawing. The median is sampled once a second. */
  reportWork(nowMs: number, workMs: number): void {
    this.work.add(nowMs, workMs);
  }

  interrupt(): void {
    this.governor.interrupt();
    this.work.clear();
    this.workAt = -Infinity;
    this.workMs = null;
    this.previousDraw = NaN;
  }

  contextLost(): void {
    this.interrupt();
    recordContextLoss(browserStore(), Date.now(), typeof document !== 'undefined' && document.hidden);
  }

  private workAt = -Infinity;
  private workMs: number | null = null;

  frame(nowMs: number, driving: boolean, gpuMs: number | null = null): boolean {
    const elapsed = nowMs - this.previousRaf;
    this.previousRaf = nowMs;
    this.display.add(elapsed);
    if (!driving || elapsed >= 1000) this.interrupt();
    if (!this.pacer.shouldDraw(nowMs)) return false;
    if (deviceRatio() !== this.dpr) this.current = this.readPlan();
    if (!driving || !this.automatic) return true;
    if (!Number.isFinite(this.started)) this.started = nowMs;
    const interval = nowMs - this.previousDraw;
    this.previousDraw = nowMs;
    const budget = frameBudgetMs(this.pacer.cap, this.display.intervalMs);
    if (nowMs - this.workAt >= STEP_DOWN.windowMs) {
      this.workMs = this.work.median(nowMs);
      this.workAt = nowMs;
    }
    const event = this.governor.frame(
      nowMs,
      interval,
      budget,
      cpuPressure(),
      hasHeadroom(gpuMs, this.workMs, budget),
    );
    if (!event) return true;
    const { bound, measured } = stepBound(gpuMs, this.workMs, budget, event.p90Ms);
    if (this.governor.capped) {
      if (bound === 'cpu' && measured) this.governor.rearm();
      else this.governor.uncap();
    }
    if (event.kind === 'floor') return true;
    const taken = event.level - 1 - this.citySteps.size;
    if (event.kind === 'up') {
      this.citySteps.delete(event.level + 1);
    } else if (taken >= this.nativeCount) {
      this.citySteps.add(event.level);
    } else if (!this.opts.touch) {
      let order = orderForBound(this.preset, this.scale, taken, bound, this.opts, measured);
      const grace = nowMs - this.started < STEP_DOWN.resolutionGraceMs;
      if (grace) order = resolutionLast(order, taken);
      this.opts.order = order;
      const next = ladderFor(this.preset, this.scale, this.opts)[taken]?.id;
      if (
        resolutionStepRefused(next, bound, measured, false) ||
        (grace && (next === 'res85' || next === 'res70'))
      ) {
        if (this.citySteps.size < 2) this.citySteps.add(event.level);
        else {
          this.governor.capAt(event.level - 1);
          return true;
        }
      }
    }
    this.current = this.readPlan();
    return true;
  }
}
