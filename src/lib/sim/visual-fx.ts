/**
 * Visual Simulation FX: Persistent Tire Skidmark Ribbons, Instanced Tire Smoke/Gravel
 * Particles & Multiplayer/AI Opponent Car 3D Renderer
 *
 * - Dynamic persistent quad-strip ribbon mesh for 4-wheel tire skidmarks, darkened by how hard each tyre slides past
 *   its grip (`tyre-slide-fx.ts`), and furrows in grass.
 * - `THREE.InstancedMesh` tire smoke (from the same sliding, `tyre-slide-fx.ts`) and off-track gravel/grass debris
 *   particles emitted at each wheel's 3D contact patch; the cars' spray on a wet road in its own pool
 *   (`render/tyre-spray.ts`).
 * - Opponent vehicle 3D rig manager driven by `MultiplayerSyncManager` Cubic Hermite + Slerp states.
 */

import { steerNormOf } from './car-pose';
import * as THREE from 'three';
import { createF1Car2026, type PortedSkin, type SimCarRig } from '@/lib/car-builder-2026';
import { anyCarForVehicle, carForVehicle, portedSkinFor, type CarSkin } from '@/lib/cars/car-registry';
import { lightCarMemory } from '@/lib/render/car-memory';
import type { WheelSeating } from '@/lib/render/corner-rig';
import { createPortedCarRig, loadTemplate as loadPortedTemplate } from '@/lib/ported-car-model';
import { defaultGtTyreBrand, type GtTyreBrand } from '@/lib/render/gt-tyre-sidewall';
import { staticFloorOf } from '@/lib/render/body-floor';
import { skipMatrixWalk } from '@/lib/render/static-scene';
import { selectVisibleCars, type VisibleCarSlot } from '@/lib/render/visible-cars';
import { CAR_WHEEL_LOCKS_DEG, carWheelLockDeg } from '@/lib/input/device-input';
import { SUZUKI_LIANA_CONFIG } from './road/SuzukiLianaConfig';
import { MTR_496R_CONFIG } from './proto/Mtr496rConfig';
import { ZONDA_C12R_CONFIG } from './proto/ZondaC12rConfig';
import { LIGIER_JSP4_CONFIG } from './proto/LigierJsp4Config';
import { AUDI_R8_HIT_CONFIG } from './proto/AudiR8HitConfig';
import { ORECA_07_CONFIG } from './proto/Oreca07Config';
import { VANWALL_680_CONFIG } from './proto/Vanwall680Config';
import { LC_LMDH_CONFIG } from './proto/LcLmdhConfig';
import { LC_GT3_CONFIG } from './gt3/LcGt3Config';
import { NISSAN_R33_CONFIG } from './classic/NissanR33Config';
import { NISSAN_R32_CONFIG } from './classic/NissanR32Config';
import { BMW_M1_PROCAR_CONFIG } from './classic/BmwM1ProcarConfig';
import { CHAPARRAL_2D_67_CONFIG, CHAPARRAL_2D_CONFIG } from './classic/Chaparral2dConfig';
import { PORSCHE_934_RSR_CONFIG } from './classic/Porsche934RsrConfig';
import { COPA_MONTANA_CONFIG } from './stock/CopaMontanaConfig';
import { F12007_CONFIG } from './f1-2007/F12007Config';
import { KA100_KART_CONFIG } from './kart/Ka100Config';
import { CAT04_CONFIG } from './fs/Cat04Config';
import { f12007BodyUrl } from '@/lib/cars/f1-2007-skins';
import { VW_SCIROCCO_CONFIG } from './road/VwSciroccoConfig';
import { AMG_GT3_CONFIG } from './gt3/AmgGt3Config';
import { BMW_M6_GT3_CONFIG } from './gt3/BmwM6Gt3Config';
import { MX5_GT4_CONFIG } from './gt3/Mx5Gt4Config';
import { ASTON_VANTAGE_GTE_CONFIG } from './gt3/AstonVantageGteConfig';
import { PORSCHE_911_RSR_CONFIG } from './gt3/Porsche911RsrConfig';
import { FERRARI_488_GTE_CONFIG } from './gt3/Ferrari488GteConfig';
import { NISSAN_GTR_GT1_CONFIG } from './gt3/NissanGtrGt1Config';
import { LC25_MODEL_URL, LC26_MODEL_URL, loadLc26Template } from '@/lib/lc26-car-model';
import { LC25_CAR_CONFIG } from '@/lib/sim/f12025-car/Lc25Config';
import { assetProgress } from '@/lib/loading/asset-progress';
import { addContactShadow, seatContactShadow } from '@/lib/render/contact-shadow';
import { addCarShadowProxy } from '@/lib/render/car-shadow-proxy';
import { CarFxPool } from '@/lib/render/car-fx-pool';
import { OpponentCarPool, type PoolCarValues } from '@/lib/render/opponent-instanced-pool';
import { carLampLightOf, carLampsInUse } from '@/lib/render/car-lamp-light';
import { disposeTyrePoolMaterials } from '@/lib/render/tyre-deformation';
import { poolCarFx } from '@/lib/render/car-fx-slots';
import { CarHeadlights, type HeadlightBeam } from '@/lib/render/car-headlights';
import { makeWetLamp, type WetLamp } from '@/lib/render/wet-road-lamps';
import { TyreSpray } from '@/lib/render/tyre-spray';
import type { EffectsGpu } from '@/lib/render/effects-gpu';
import { disposeTree } from '@/lib/render/dispose-tree';
import { LIVERIES, liveryForDriverCode, resolveLivery } from '@/lib/track-data';
import { CarTelemetry, LiveryConfig, type VehicleModelId } from '@/types/f1';
import type { SimulatorWheel as SimWheelState } from './simulator-car';
import { applyNodePatch } from '@/lib/render/node-patches';
import { GHOST_OPACITY, ghostFade } from './ghost-align';
import { InterpolatedPeerState } from './multiplayer-sync';
import { SURFACE_CODE, tyreMarkLevel, tyreSmokeLevel, wheelSurfaceCode } from './tyre-slide-fx';
import { BrakeHeatEstimate } from '@/lib/render/brake-glow';
import { carSurfaceValuesOf, updateCarSurface } from '@/lib/render/car-surface';
import { SHADOW_PROXY_LAYER } from '@/lib/render/layers';
import { newSpawn, type GpuParticleSink } from '@/lib/render/gpu-particles-gpu';
import { fxTest } from '@/lib/render/fx-test';
import { DEBRIS_BUDGET, DebrisPool } from '@/lib/render/debris-pool';
import { GpuDebrisSink, WheelDebris, type DebrisChunk, type DebrisPuff, type DebrisSink, type DebrisWheel } from '@/lib/render/offtrack-debris';

const MAX_SKID_SEGMENTS = 900; // Ring buffer of 4-vertex quad segments across all 4 wheels
const MAX_PARTICLES = 360;
/** Quality-scaled active puff particle budgets (caps overdraw in heavy multi-car wet races) */
/** Share of an opponent's merged headlight beam lighting its reflection in a wet road, and the beam's cone (cos) */
const WET_HEADLIGHT_SHARE = 0.06;
const WET_HEADLIGHT_CONE_COS = Math.cos(0.58);

export const PARTICLE_BUDGET = { low: 120, medium: 220, high: MAX_PARTICLES } as const;
/** An opponent's tyres in its own frame (m): half the track, the axles ahead of and behind its origin */
const OPPONENT_HALF_TRACK_M = 0.8;
/** The AI cars that throw debris on the CPU: the nearest few to the camera, within this reach, at a share of the rates */
const FIELD_DEBRIS_CARS = 4;
const FIELD_DEBRIS_REACH_M = 70;
const FIELD_DEBRIS_SHARE = 0.6;
/** A tyre's rolling radius for its tread speed (m): the spin beyond rolling throws the gravel back */
const TREAD_RADIUS_M = 0.33;
const OPPONENT_FRONT_AXLE_M = 1.6;
const OPPONENT_REAR_AXLE_M = 1.45;
/** Time constant (s) of an opponent body's pitch and roll easing toward the pedals' and the steering's */
const OPPONENT_BODY_EASE_S = 0.12;
/** Opponents throw their full spray within this distance (m) of the player, less and less out to the reach */
const OPPONENT_SPRAY_FULL_M = 45;
/** Tyre smoke puffs per second from one wheel at full smoke (`tyre-slide-fx.ts`) */
const SMOKE_PUFFS_PER_S = 40;
/** Smoke builds within a few hundredths of a second of a lock-up and clears a little slower once the tyre grips again */
const SMOKE_RISE_S = 0.05;
const SMOKE_FALL_S = 0.18;
/** A skid mark darkens as quickly as the tyre starts to slide and fades out over a few centimetres of road */
const MARK_RISE_S = 0.03;
const MARK_FALL_S = 0.08;

/**
 * Soft puffs: camera-facing quads with a noisy radial falloff, fading in and out over their life, and fading out
 * close to the camera so a puff never fills the lens. Instance scale comes from the instance matrix; the per-instance
 * opacity and spin from `aPuff`.
 */
const PUFF_VERT = /* glsl */ `
attribute vec2 aPuff;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec3 center = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float scale = length(instanceMatrix[0].xyz);
  vec4 mv = modelViewMatrix * vec4(center, 1.0);
  float c = cos(aPuff.y);
  float s = sin(aPuff.y);
  mv.xy += mat2(c, s, -s, c) * position.xy * scale;
  gl_Position = projectionMatrix * mv;
  vUv = uv;
  #ifdef USE_INSTANCING_COLOR
  vColor = instanceColor;
  #else
  vColor = vec3(1.0);
  #endif
  vAlpha = aPuff.x * smoothstep(0.9, 3.5, -mv.z);
}
`;

const PUFF_FRAG = /* glsl */ `
uniform float uLight;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vColor;
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 q = vUv - 0.5;
  float r = length(q) * 2.0;
  if (r >= 1.0 || vAlpha < 0.003) discard;
  float body = 1.0 - smoothstep(0.15, 1.0, r);
  float wisp = 0.55 * noise(q * 5.0 + 3.1) + 0.45 * noise(q * 11.0 - 1.7);
  float a = body * body * (0.45 + 0.75 * wisp) * vAlpha;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vColor * uLight, a);
}
`;

interface ParticleInstance {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale0: number;
  scale1: number;
  /** Peak opacity, reached just after the puff is born */
  alpha: number;
  spin: number;
  spinRate: number;
  color: THREE.Color;
}

/** An opponent car drawn by the manager (AI or online): its rig and what its look and pose carry from frame to frame */
interface OpponentCarEntry {
  rig: SimCarRig;
  /** The car and look the rig was built for: another car rebuilds it, the other look swaps to `spare` */
  vehicle: VehicleModelId | undefined;
  ghost: boolean;
  /** The rig of the other look (solid / ghost), hidden, once the car has changed look */
  spare?: SimCarRig;
  wheelRot: number;
  /** The body's drawn pitch and roll (rad), eased toward what the pedals and steering ask for */
  bodyPitch?: number;
  bodyRoll?: number;
  telemetry?: CarTelemetry;
  /** The AI car's wheels on its ground at the drawn pose (refreshed in place each frame) */
  wheels?: WheelSeating;
  ghostCheckS?: number;
  /** A ghost's translucent materials, faded as it nears the player's car */
  ghostMats?: THREE.Material[];
  /** Last frame's braking state for opponent tail-light brightening */
  braking?: boolean;
  /** The car's disc temperatures, estimated from its brake pedal and speed (the field frame has none) */
  brakeHeat?: BrakeHeatEstimate;
  /** The car is flashing its headlights (a remote player's flash) */
  flash?: boolean;
  /** Current opponent mesh LOD (0 = full, 1 = simplified >48 m with 42 m exit hysteresis) */
  lod?: 0 | 1;
  /** What the solid rig was painted from (liveryKeyOf): a peer that picks another livery is repainted */
  liveryKey?: string;
  /** Drawn by the instanced pool (not its own meshes) */
  pooled?: boolean;
  /** The update() a replay camera last asked for this car's rig (it is then drawn as its own) */
  focusFrame?: number;
  /** Its livery brings its own body (ownBodyRigs): drawn by its own meshes */
  ownBody?: boolean;
  /** The peer as last given (a replay that turns to a hidden car poses it from this at once) */
  peer?: InterpolatedPeerState;
  /** Its place in Max visible cars (render/visible-cars.ts): drawn, or hidden with its visual work skipped */
  vis: VisibleCarSlot;
}

export class SimVisualFxManager {
  public readonly group = makeFxGroup();
  /** The solid opponents' shadow proxies, contact and tyre shadows and lamp flares, a draw or two for the whole field */
  private readonly fxPool = new CarFxPool();
  /**
   * The solid opponents' own meshes, drawn by part for the whole field (opponent-instanced-pool.ts): every car but the
   * ones close to the player's (where their tyres deform), the one a replay follows, and ghosts. `?carPool=0` turns it
   * off (A/B checks)
   */
  private readonly carPool = new OpponentCarPool();
  private readonly carPoolOn = typeof window === 'undefined' || new URLSearchParams(window.location.search).get('carPool') !== '0';
  /** update() calls, and the one the pool was last filled for */
  private frameNo = 0;
  private carPoolFrame = -1;
  /** The warm-up's rigs are in the pool: every render draws all of it (the shader compile skips what is not drawn) */
  private carPoolWarming = false;
  /**
   * Rigs whose livery brings its own body (the 2007 F1 teams): their parts share with no other team's, so they stay on
   * their own meshes
   */
  private readonly ownBodyRigs = new WeakSet<SimCarRig>();
  private readonly poolValues: PoolCarValues = { grime: null, plane: new THREE.Vector4(0, 1, 0, 0), lamp: null };
  /** Max visible cars (0: every car), this frame's cars for the selector, its scratch, and how many it drew */
  private maxVisibleCars = 0;
  private readonly visSlots: VisibleCarSlot[] = [];
  private readonly visOrder: number[] = [];
  private drawnOpponents = 0;
  /** The player's car has been driven: `playerPos` is where it last was, valid or not this frame */
  private playerPosSeen = false;
  private readonly mainViewPos = new THREE.Vector3();
  private mainViewValid = false;

  /** The track's state map draws the skid marks on the asphalt: the ribbon lays them only off it */
  public pavedMarksOnMap = false;
  // Skidmark ribbon state
  private skidGeom: THREE.BufferGeometry;
  private skidPositions: Float32Array;
  private skidColors: Float32Array;
  private skidMesh: THREE.Mesh;
  private skidHead = 0;
  private lastWheelSkidPos: readonly THREE.Vector3[] = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  private lastWheelSkidValid: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly skidContactScratch = new THREE.Vector3();

  // Instanced smoke / gravel / spray particle state (densely compacted: active slots are always [0, activeParticles))
  private particleMesh: THREE.InstancedMesh;
  private particleMat: THREE.Material;
  private readonly particleUniforms = { uLight: { value: 1 } };
  /**
   * Ultra's GPU particles (gpu-particles-gpu.ts), or null: the smoke and the dust go there instead of this pool (which
   * runs dry), thicker, and the run-off throws gravel that bounces. Set on the spray too (`spray.gpuSink`)
   */
  public gpuSink: GpuParticleSink | null = null;
  private readonly gpuSpawn = newSpawn();
  /** The smoke's daylight (`setLightLevel`), shared with Ultra's GPU particles */
  public get smokeDaylight(): { value: number } {
    return this.particleUniforms.uLight;
  }
  private puffAttr: THREE.InstancedBufferAttribute;
  private particles: ParticleInstance[] = [];
  private activeParticles = 0;
  private particleCursor = 0;
  private particleColorDirty = false;
  private emitTimer = 0;
  /** Road wetness under the player's car (0..1): rear-wheel spray at speed */
  private wetness = 0;
  /** The cars' spray on a wet road (its own pool of puffs, on the view-only layer) */
  public readonly spray: TyreSpray;
  /** The player's rear lamps for the spray's red (0 off, 1 on, more braking) */
  private playerLamp = 0;
  private readonly sprayWheels = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private readonly sprayVel = new THREE.Vector3();
  private readonly sprayFwd = new THREE.Vector3();
  private readonly sprayRight = new THREE.Vector3();
  /** Opponents' headlights (and with them their rear lamps) are on */
  private opponentLampsOn = false;
  /** Per wheel (FR, FL, RR, RL): smoothed smoke level 0..1, puffs owed, and the contact's world velocity (smoothed) */
  private readonly smokeLevel = [0, 0, 0, 0];
  /** Per wheel: smoothed skid-mark darkness 0..1 on a paved surface */
  private readonly markLevel = [0, 0, 0, 0];
  private readonly smokeOwed = [0, 0, 0, 0];
  private readonly wheelPrevPos = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private readonly wheelVel = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private wheelVelValid = false;

  /** Stones, clods and torn grass thrown off the paved road, on the CPU (offtrack-debris.ts decides, this draws) */
  private readonly debrisPool = new DebrisPool();
  /** The player's wheels' debris emitters, and the AI cars' near the camera (by peer id) */
  private readonly playerDebris = [new WheelDebris(), new WheelDebris(), new WheelDebris(), new WheelDebris()];
  private readonly peerDebris = new Map<string, { wheels: WheelDebris[]; seen: number }>();
  /** The preset's share of the full debris rates (Low and phones fewer) */
  private debrisRate = 1;
  /**
   * Its share for the stones and clods, and their size: Low and phones throw fewer dust puffs but keep a few bigger
   * chunks flying (a light dust alone does not read as a car in the gravel)
   */
  private debrisChunkRate = 1;
  private debrisChunkSize = 1;
  private readonly debrisWheel: DebrisWheel = { x: 0, z: 0, ground: 0, code: 0, vx: 0, vz: 0, fx: 0, fz: 1, slide: 0, spin: 0 };
  private readonly debrisPuffVel = new THREE.Vector3();
  /** On the CPU: chunks to the instanced pool, puffs to the soft puffs */
  private readonly cpuDebris: DebrisSink = {
    chunk: (c: DebrisChunk) => this.spawnChunks(c),
    puff: (p: DebrisPuff) =>
      this.spawnPuffRgb(p.x, p.y, p.z, this.debrisPuffVel.set(p.vx, p.vy, p.vz), p.size0, p.size1, p.life, p.r, p.g, p.b, p.alpha),
  };
  /** Pieces per thrown chunk on the CPU (High throws two, spread a little, as the GPU expands its spawns) */
  private debrisThicken = 2;
  private readonly chunkSized: DebrisChunk = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: 0, size: 0, r: 0, g: 0, b: 0, bounce: 0, drag: 0, life: 1, shape: 0 };
  private readonly chunkScratch: DebrisChunk = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: 0, size: 0, r: 0, g: 0, b: 0, bounce: 0, drag: 0, life: 1, shape: 0 };
  /** On Ultra: the same to the GPU's particles (made with the sink) */
  private gpuDebris: GpuDebrisSink | null = null;
  private gpuDebrisFor: GpuParticleSink | null = null;
  /** Where the last render's camera stood (the AI cars' debris near it) */
  private readonly viewPos = new THREE.Vector3();
  private viewPosValid = false;

  // Multiplayer / AI Opponent 3D cars
  /** wheelRot: the wheels' spin angle (rad), integrated from their speed each frame */
  private opponentCars = new Map<string, OpponentCarEntry>();
  /** Lights-only CarHeadlights (front/rear flares + cloned emissive lenses, zero SpotLights) attached to solid opponent rigs */
  private readonly rigHeadlights = new Map<SimCarRig, CarHeadlights>();
  /** Tracks which CarExtFxController was last applied to each opponent rig's CarHeadlights */
  private readonly rigExtHeadlightsApplied = new WeakMap<SimCarRig, object>();
  /** The player's car (mean of its wheels) while it is driven; null in replays and menus (the ghost is not faded) */
  private readonly playerPos = new THREE.Vector3();
  private playerPosValid = false;
  /** Active graphics quality tier: Low drops opponent LOD1 threshold and skips per-frame main-thread tyre collider probing */
  private graphicsQuality: 'low' | 'medium' | 'high' = 'high';
  /** Auto-quality `farCars` rung: earlier instanced-pool & far-LOD handover and halved CPU puff/debris budgets */
  private simplerOpponents = false;
  /** Active puff particle budget (scaled by quality and halved under `simplerOpponents`) */
  private particleBudget: number = PARTICLE_BUDGET.high;

  public setGraphicsQuality(quality: 'low' | 'medium' | 'high'): void {
    this.graphicsQuality = quality;
    this.spray.setQuality(quality);
    // The AI field's liveries at half the resolution on Low and on phones
    const phone = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    this.carPool.setLiveryTile(quality === 'low' || phone ? 512 : 1024);
    this.applyOpponentBudgets(phone);
  }

  /** Toggle simpler distant opponents & halved CPU puff/debris budgets (auto-quality `farCars` rung; no shader recompile) */
  public setSimplerOpponents(on: boolean): void {
    if (on === this.simplerOpponents) return;
    this.simplerOpponents = on;
    const phone = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    this.applyOpponentBudgets(phone);
  }

  private applyOpponentBudgets(phone: boolean): void {
    const quality = this.graphicsQuality;
    const simple = this.simplerOpponents;
    // The AI cars hand over to their one-draw far level (car-far-lod.ts) sooner on phones, lighter tiers, and under `farCars`
    this.carPool.setFarPixels(...farPixelsFor(quality, phone, simple));
    const baseDebris = phone ? DEBRIS_BUDGET.phone : DEBRIS_BUDGET[quality];
    this.debrisPool.setBudget(simple ? Math.max(16, Math.round(baseDebris * 0.5)) : baseDebris);
    const baseRate = phone || quality === 'low' ? 0.4 : quality === 'medium' ? 0.65 : 1;
    this.debrisRate = simple ? baseRate * 0.5 : baseRate;
    const baseChunkRate = phone ? 0.6 : quality === 'low' ? 0.85 : baseRate;
    this.debrisChunkRate = simple ? baseChunkRate * 0.5 : baseChunkRate;
    this.debrisChunkSize = phone || quality === 'low' ? 1.5 : 1;
    this.debrisThicken = quality === 'high' && !phone && !simple ? 2 : 1;
    const budget = simple ? Math.max(24, Math.round(PARTICLE_BUDGET[quality] * 0.5)) : PARTICLE_BUDGET[quality];
    this.particleBudget = budget;
    if (this.activeParticles > budget) {
      for (let i = budget; i < this.activeParticles; i++) this.particles[i].active = false;
      this.activeParticles = budget;
      this.particleMesh.count = this.activeParticles;
      this.particleMesh.visible = this.activeParticles > 0;
    }
  }

  /** Number of active smoke/spray/dust particles currently simulated and submitted to the GPU */
  public get activeParticleCount(): number {
    return this.activeParticles;
  }

  /** Current InstancedMesh draw count submitted for puff particles */
  public get particleDrawCount(): number {
    return this.particleMesh.count;
  }

  /**
   * The lit headlight beams of the solid opponents (after `setHeadlights` this frame), into `out` from slot 0 (it
   * grows as needed); returns how many. For opponent-beams.ts, which lights the road with them
   */
  public collectBeams(out: HeadlightBeam[]): number {
    let n = 0;
    for (const entry of this.opponentCars.values()) {
      if (entry.ghost || !entry.rig.root.visible) continue;
      const hl = this.rigHeadlights.get(entry.rig);
      if (!hl) continue;
      const slot = (out[n] ??= { pos: new THREE.Vector3(), dir: new THREE.Vector3(), intensity: 0, range: 1 });
      if (hl.beam(slot)) n++;
    }
    return n;
  }

  /** The solid opponents' beams as the air shows them: one per lamp, from the lenses (CarHeadlights.lampBeam). Returns the count */
  public collectLampBeams(out: HeadlightBeam[], start = 0): number {
    let n = start;
    for (const entry of this.opponentCars.values()) {
      if (entry.ghost || !entry.rig.root.visible) continue;
      const hl = this.rigHeadlights.get(entry.rig);
      if (!hl) continue;
      for (const side of [1, -1] as const) {
        const slot = (out[n] ??= { pos: new THREE.Vector3(), dir: new THREE.Vector3(), intensity: 0, range: 1 });
        if (hl.lampBeam(slot, side)) n++;
      }
    }
    return n;
  }

  /**
   * The solid opponents' lit lamps for the wet road to mirror (wet-road-lamps.ts), into `out` from `start`: their rear
   * lamps, and the headlight beams in `beams[0..beamCount)` (this frame's collectBeams) as lamps lighting their cone.
   * Returns the next free slot
   */
  public collectWetRoadLamps(out: WetLamp[], start: number, beams: readonly HeadlightBeam[], beamCount: number): number {
    let n = start;
    for (const entry of this.opponentCars.values()) {
      if (entry.ghost || !entry.rig.root.visible) continue;
      const hl = this.rigHeadlights.get(entry.rig);
      if (hl) n += hl.wetRoadLamps(out, n);
    }
    for (let i = 0; i < beamCount; i++) {
      const b = beams[i];
      const lamp = (out[n++] ??= makeWetLamp());
      lamp.pos.copy(b.pos);
      lamp.color.setRGB(1, 0.97, 0.92).multiplyScalar(b.intensity * WET_HEADLIGHT_SHARE);
      lamp.radiusM = 0.25;
      lamp.dir = (lamp.dir ?? new THREE.Vector3()).copy(b.dir);
      lamp.coneCos = WET_HEADLIGHT_CONE_COS;
    }
    return n;
  }

  /** Every solid (non-ghost) opponent car drawn now: its rig's root */
  public forEachOpponentRoot(cb: (root: THREE.Object3D) => void): void {
    for (const entry of this.opponentCars.values()) if (!entry.ghost) cb(entry.rig.root);
  }

  /**
   * Every racing opponent rig built so far, drawn, kept as a car's other look or waiting in the pool: as
   * forEachRigRoot without the ghosts' looks (a lap ghost takes no dirt and no lamps' light)
   */
  public forEachRacingRigRoot(cb: (root: THREE.Object3D) => void): void {
    for (const entry of this.opponentCars.values()) {
      const racing = entry.ghost ? entry.spare : entry.rig;
      if (racing) cb(racing.root);
    }
    for (const [key, rigs] of this.pool) if (!key.endsWith(':ghost')) for (const rig of rigs) cb(rig.root);
  }

  /** Every opponent rig built so far, drawn or waiting in the pool (to prepare their materials while loading) */
  public forEachRigRoot(cb: (root: THREE.Object3D) => void): void {
    for (const entry of this.opponentCars.values()) {
      cb(entry.rig.root);
      if (entry.spare) cb(entry.spare.root);
    }
    for (const rigs of this.pool.values()) for (const rig of rigs) cb(rig.root);
  }

  /** Active 3D car rig for an opponent peer (used by race replay cameras to ride onboard any car) */
  public getOpponentRig(peerId: string): SimCarRig | null {
    const entry = this.opponentCars.get(peerId);
    if (!entry) return null;
    // A replay rides with this car (onboard, or close behind it): its own meshes draw it, tyres deforming
    entry.focusFrame = this.frameNo;
    if (entry.pooled) {
      entry.pooled = false;
      this.carPool.release(entry.rig.root);
    }
    // A car Max visible cars hid this frame: drawn from now on, posed where it is before the camera takes it
    if (!entry.vis.drawn && entry.peer) {
      entry.vis.followed = true;
      entry.vis.drawn = true;
      entry.vis.changedAtS = performance.now() / 1000;
      this.drawnOpponents++;
      this.poseOpponent(entry, entry.peer, 0);
    }
    return entry.rig;
  }

  /**
   * Max visible cars (render/visible-cars.ts): at most this many opponents drawn, the nearest the camera (0: all). The
   * cars past it keep racing; only their drawing and its per-frame work stop
   */
  public setMaxVisibleCars(limit: number): void {
    this.maxVisibleCars = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  }

  /**
   * The main view's camera, once a frame (the screen's or the headset's eye point, not a mirror's or the probe's): Max
   * visible cars ranks the next frame's cars by their distance to it. Until it is first noted the first render's camera
   * stands in
   */
  public noteMainView(camera: THREE.Camera): void {
    camera.getWorldPosition(this.mainViewPos);
    this.mainViewValid = true;
  }

  /** Whether an opponent is drawn this frame (false for a car Max visible cars hides, and for one not seen yet) */
  public isOpponentDrawn(peerId: string): boolean {
    return this.opponentCars.get(peerId)?.vis.drawn ?? false;
  }

  /**
   * `peers` without the cars Max visible cars hides this frame (into `out`), or `peers` itself when it hides none: for
   * what is drawn at a car outside this manager (its name over it, Ultra's particles). Call after update()
   */
  public drawnOnly(peers: readonly InterpolatedPeerState[], out: InterpolatedPeerState[]): readonly InterpolatedPeerState[] {
    if (this.drawnOpponents >= this.opponentCars.size) return peers;
    out.length = 0;
    for (const p of peers) if (this.isOpponentDrawn(p.peerId)) out.push(p);
    return out;
  }

  /** Opponents drawn and hidden by Max visible cars this frame (debugging, perf checks) */
  public visibleCarStats(): { drawn: number; hidden: number; limit: number } {
    return { drawn: this.drawnOpponents, hidden: this.opponentCars.size - this.drawnOpponents, limit: this.maxVisibleCars };
  }
  /**
   * Rigs built during loading (one racing car and one ghost per opponent model) so the shader warm-up covers them;
   * handed out to the first peers that need that model instead of being built on the first frame of a race
   */
  private pool = new Map<string, SimCarRig[]>();
  /**
   * One pre-warm per kind of car, settling true once its rigs are built (false when it failed, and then dropped so a
   * later call tries again); a call while it runs waits for the same one
   */
  private prewarms = new Map<string, Promise<boolean>>();
  /** What each parked rig was built from (renewPrewarmed builds it again) */
  private readonly prewarmBuilds = new WeakMap<SimCarRig, PrewarmBuild>();
  /**
   * The rigs the field about to race needs and has not got (`prewarmField`), built one every few frames in update():
   * ghosts first, then the solid cars of players not on the road yet
   */
  private readonly fieldQueue: PrewarmBuild[] = [];
  private fieldBuiltFrame = -Infinity;
  /** The field's ghosts built and waiting for their look (ghostify) and then their one unseen draw (`warmGhost`) */
  private readonly fieldGhosts: { rig: SimCarRig; builtFrame: number; madeFrame: number }[] = [];
  /** The ghost drawn unseen this frame where the player's car is (its programs made), parked again next frame */
  private warmingGhost: { rig: SimCarRig; mats: THREE.Material[] } | null = null;
  private disposed = false;

  /** `gpu`: on a WebGPU session, the kit's node materials for the puffs and the spray (effects-gpu.ts) */
  constructor(gpu?: EffectsGpu) {
    this.spray = new TyreSpray({ gpu });
    // 1. Initialize Persistent Tire Skidmark Ribbon Mesh
    const vertCount = MAX_SKID_SEGMENTS * 4;
    this.skidPositions = new Float32Array(vertCount * 3);
    this.skidColors = new Float32Array(vertCount * 4);
    const indices = new Uint16Array(MAX_SKID_SEGMENTS * 6);

    for (let i = 0; i < MAX_SKID_SEGMENTS; i++) {
      const v = i * 4;
      const idx = i * 6;
      indices[idx] = v;
      indices[idx + 1] = v + 1;
      indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 3;
      indices[idx + 5] = v + 2;
    }

    this.skidGeom = new THREE.BufferGeometry();
    this.skidGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(this.skidPositions, 3)
    );
    this.skidGeom.setAttribute(
      'color',
      new THREE.BufferAttribute(this.skidColors, 4)
    );
    this.skidGeom.setIndex(new THREE.BufferAttribute(indices, 1));

    const skidMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.skidMesh = new THREE.Mesh(this.skidGeom, skidMat);
    this.skidMesh.frustumCulled = false;
    this.group.add(this.skidMesh);

    // 2. Instanced soft puffs: tyre smoke, spray and off-track dust
    const puffGeom = new THREE.PlaneGeometry(1, 1);
    this.puffAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * 2), 2);
    this.puffAttr.setUsage(THREE.DynamicDrawUsage);
    puffGeom.setAttribute('aPuff', this.puffAttr);
    const puffParams = { transparent: true, depthWrite: false, fog: false };
    this.particleMat = gpu
      ? gpu.puff(this.particleUniforms, puffParams)
      : new THREE.ShaderMaterial({
          vertexShader: PUFF_VERT,
          fragmentShader: PUFF_FRAG,
          uniforms: this.particleUniforms,
          ...puffParams,
        });
    this.particleMesh = new THREE.InstancedMesh(puffGeom, this.particleMat, MAX_PARTICLES);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.renderOrder = 2;
    this.particleMesh.count = 0;
    this.particleMesh.visible = false;
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const initMat = new THREE.Matrix4().makeScale(0.001, 0.001, 0.001);
    initMat.setPosition(0, -1000, 0);
    const defaultColor = new THREE.Color(0xe2e8f0);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        age: 0,
        maxAge: 0.7,
        pos: new THREE.Vector3(0, -1000, 0),
        vel: new THREE.Vector3(),
        scale0: 0.3,
        scale1: 1.8,
        alpha: 0,
        spin: 0,
        spinRate: 0,
        color: new THREE.Color(0xe2e8f0),
      });
      this.particleMesh.setMatrixAt(i, initMat);
      this.particleMesh.setColorAt(i, defaultColor);
    }
    this.group.add(this.particleMesh);
    this.group.add(this.debrisPool.mesh);
    this.group.add(this.spray.mesh);
    this.group.add(this.fxPool.group);
    this.group.add(this.carPool.group);
  }

  /**
   * Fills the shared pools of the opponents' shadows and flares from their rigs as they stand: before every render of
   * the scene (after its world matrices are updated), with the camera that render draws for
   */
  public syncFxPool(camera: THREE.Camera, heightPx = 0): void {
    if (this.carPoolFrame !== this.frameNo && !(camera as THREE.OrthographicCamera).isOrthographicCamera && !camera.layers.isEnabled(SHADOW_PROXY_LAYER)) {
      camera.getWorldPosition(this.viewPos);
      this.viewPosValid = true;
    }
    if (this.carPoolFrame !== this.frameNo) {
      this.carPoolFrame = this.frameNo;
      this.fillCarPool();
    }
    // Each render draws the pooled cars its camera can see (the sun's shadow passes draw none of them: the cars cast
    // through their shadow proxies)
    if (!(camera as THREE.OrthographicCamera).isOrthographicCamera && !camera.layers.isEnabled(SHADOW_PROXY_LAYER)) this.carPool.draw(camera, this.carPoolWarming, heightPx);
    this.fxPool.sync(camera, this.group.children);
  }

  /** The pooled opponents' parts, once a frame (their world matrices current); the warm-up's rigs as well, unhidden */
  private fillCarPool(): void {
    const pool = this.carPool;
    if (carLampsInUse()) pool.enableLamps();
    pool.begin();
    const now = performance.now();
    const v = this.poolValues;
    for (const entry of this.opponentCars.values()) {
      if (!entry.pooled || !entry.rig.root.visible) continue;
      const root = entry.rig.root;
      const surface = carSurfaceValuesOf(root);
      v.grime = surface?.grime ?? null;
      if (surface) v.plane.copy(surface.plane);
      v.lamp = carLampLightOf(root);
      pool.add(root, v, now);
    }
    // The rigs the shader warm-up compiles: the pool's programs are built with their own
    this.carPoolWarming = false;
    if (this.carPoolOn) {
      v.grime = null;
      v.lamp = null;
      for (const [key, rigs] of this.pool) {
        if (key.endsWith(':ghost')) continue;
        for (const rig of rigs) {
          if (!rig.root.visible || this.ownBodyRigs.has(rig)) continue;
          pool.add(rig.root, v, now, false);
          this.carPoolWarming = true;
        }
      }
    }
  }

  /**
   * Instanced draws the pool makes and the car parts in them, and how many of a frame's renders packed its buffers
   * against how many kept what the render before them wrote (debugging, perf checks)
   */
  public carPoolStats(): { draws: number; instances: number; written: number; kept: number } {
    return this.carPool.stats();
  }

  /** Frees the shared pools' GPU buffers on teardown */
  public disposeFxPool(): void {
    this.fieldQueue.length = 0;
    this.fieldGhosts.length = 0;
    this.warmingGhost = null;
    this.debrisPool.dispose();
    this.fxPool.dispose();
    this.carPool.dispose();
    disposeTyrePoolMaterials();
  }

  /** Daylight on the puffs (0..1, the sky brightness): smoke and spray do not glow at dusk or under rain clouds */
  public setLightLevel(level: number): void {
    this.particleUniforms.uLight.value = THREE.MathUtils.clamp(0.3 + 0.7 * level, 0.25, 1);
  }

  /** Wetness of the road under the player's car (0..1) */
  public get roadWetness(): number {
    return this.wetness;
  }

  /** Wetness of the road under the player's car (weather.ts): spray behind the rear wheels, no smoke */
  public setWetness(wetness: number): void {
    this.wetness = THREE.MathUtils.clamp(wetness, 0, 1);
  }

  /** The player's rear lamps this frame (0 off, 1 lit, more braking): they light its spray red */
  public setPlayerLamps(level: number): void {
    this.playerLamp = Number.isFinite(level) ? Math.max(0, level) : 0;
  }

  /**
   * Drives every active non-ghost opponent's lights-only headlights (front/rear flares + cloned emissive lenses)
   * from the session's headlight state and active camera, so AI and online cars are visible ahead and in mirrors at night.
   */
  public setHeadlights(on: boolean, camera?: THREE.Camera, sunElevationDeg = 35, rainIntensity = 0): void {
    this.opponentLampsOn = on;
    for (const entry of this.opponentCars.values()) {
      // A car Max visible cars hides: its lamps are set the frame it is drawn again (this runs after update())
      if (!entry.vis.drawn) continue;
      const extFx = !entry.ghost ? entry.rig.getExtFx?.() ?? null : null;
      const hl = this.rigHeadlights.get(entry.rig);
      if (hl) {
        if (extFx && this.rigExtHeadlightsApplied.get(entry.rig) !== extFx) {
          hl.applyExtFx(extFx.extFx, extFx.bodyOffset);
          this.rigExtHeadlightsApplied.set(entry.rig, extFx);
        }
        hl.setFlash(!entry.ghost && entry.flash === true);
        hl.setEnabled(!entry.ghost && on, !entry.ghost && entry.braking === true, camera, false);
      }
      if (extFx) {
        extFx.setEnvironment({
          headlightsOn: on,
          highBeamOn: entry.flash === true,
          sunElevationDeg,
          rainIntensity,
          wiperActive: rainIntensity > 0.15,
        });
      }
      if (entry.spare) {
        const spareHl = this.rigHeadlights.get(entry.spare);
        if (spareHl && (spareHl.isOn || spareHl.isBraking || spareHl.isFlashing)) {
          spareHl.setFlash(false);
          spareHl.setEnabled(false, false);
        }
      }
    }
  }

  /** Disposes every active and pooled opponent's headlights (restoring original template materials) on teardown */
  public disposeHeadlights(): void {
    for (const hl of this.rigHeadlights.values()) hl.dispose();
    this.rigHeadlights.clear();
  }

  /** Disposes every active and parked opponent rig, shared FX pools, spray, skidmarks, and puff particles on teardown */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.opponentCars.values()) this.dropOpponentRigs(entry);
    this.opponentCars.clear();
    const parked = new Set<SimCarRig>();
    for (const rigs of this.pool.values()) for (const rig of rigs) parked.add(rig);
    for (const g of this.fieldGhosts) parked.add(g.rig);
    if (this.warmingGhost) parked.add(this.warmingGhost.rig);
    for (const rig of parked) this.dropOpponentRigs({ rig });
    this.pool.clear();
    this.prewarms.clear();
    this.disposeHeadlights();
    this.disposeFxPool();
    this.spray.dispose();
    this.skidGeom.dispose();
    if (Array.isArray(this.skidMesh.material)) {
      for (const m of this.skidMesh.material) m.dispose();
    } else {
      this.skidMesh.material.dispose();
    }
    this.particleMesh.geometry.dispose();
    this.particleMat.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }

  /**
   * Updates tire skidmarks, smoke/gravel particles, and opponent 3D cars each frame.
   * `emit` is false while the player's car is not being simulated (paused, menus, replay): its wheel state is then
   * frozen, so nothing new is laid down or spawned, but particles in flight and the opponents keep updating.
   */
  public update(
    dt: number,
    carWorldQuat: THREE.Quaternion,
    carSpeedMs: number,
    wheels: readonly [SimWheelState, SimWheelState, SimWheelState, SimWheelState],
    peers: InterpolatedPeerState[],
    emit = true
  ): void {
    if (emit) this.emitFromCar(dt, carWorldQuat, carSpeedMs, wheels);
    else {
      this.emitTimer = 0;
      this.lastWheelSkidValid.fill(false);
      this.smokeLevel.fill(0);
      this.markLevel.fill(0);
      this.smokeOwed.fill(0);
      this.wheelVelValid = false;
    }
    this.stepParticles(dt);
    this.debrisPool.step(dt);
    this.frameNo++;
    this.playerPosValid = emit;
    if (emit) {
      this.playerPosSeen = true;
      this.playerPos.set(0, 0, 0);
      for (const w of wheels) this.playerPos.add(w.worldPos);
      this.playerPos.multiplyScalar(0.25);
    }
    this.stepFieldPrewarm();
    this.updateOpponentCars(dt, peers);
    this.emitFieldDebris(dt, peers);
    this.spray.step(dt);
  }

  private readonly carRight = new THREE.Vector3();
  private readonly carForward = new THREE.Vector3();

  /** Skidmarks and smoke / gravel / spray from the player's four wheels */
  private emitFromCar(
    dt: number,
    carWorldQuat: THREE.Quaternion,
    carSpeedMs: number,
    wheels: readonly [SimWheelState, SimWheelState, SimWheelState, SimWheelState]
  ): void {
    const carRight = this.carRight.set(1, 0, 0).applyQuaternion(carWorldQuat);
    const carForward = this.carForward.set(0, 0, 1).applyQuaternion(carWorldQuat);

    // 1. Skid marks: rubber laid by a tyre sliding past its grip on a paved surface, darkest from a locked wheel
    //    (`tyre-slide-fx.ts`), and the furrow any loaded tyre leaves in grass. The rubber's darkness follows the tyre
    //    with a short rise and fall, so a mark does not break into dashes as the slide wavers
    for (let wIdx = 0; wIdx < 4; wIdx++) {
      const w = wheels[wIdx];
      const code = this.wheelCode(w);
      // Grass and gravel take a furrow, not rubber
      const isGrass = code === SURFACE_CODE.grass || code === SURFACE_CODE.gravel;
      // The track's state map lays the marks on the asphalt itself (render/track-state-map.ts); the ribbon keeps the
      // kerbs, the run-off and the grass, which the map's asphalt does not cover
      const onMap = this.pavedMarksOnMap && w.surfaceType === 'asphalt';
      const target = isGrass || onMap ? 0 : tyreMarkLevel(w.fzN, w.combinedSlipNorm, w.slideSpeedMs, w.lockShare);
      const prevLevel = this.markLevel[wIdx];
      const markLevel = prevLevel + (target - prevLevel) * (1 - Math.exp(-dt / (target > prevLevel ? MARK_RISE_S : MARK_FALL_S)));
      this.markLevel[wIdx] = markLevel;
      const isSkidding = !onMap && carSpeedMs > 2.5 && w.fzN > 250 && (isGrass || markLevel > 0.04);

      if (isSkidding) {
        const contactPt = this.skidContactScratch.set(
          w.worldPos.x,
          w.zRoad + 0.035,
          w.worldPos.z
        );
        const prevPt = this.lastWheelSkidPos[wIdx];
        const hasPrev = this.lastWheelSkidValid[wIdx];
        const distSq = hasPrev ? prevPt.distanceToSquared(contactPt) : 0;

        if (hasPrev && distSq > 0.12 && distSq < 16.0) {
          this.appendSkidQuad(
            prevPt,
            contactPt,
            carRight,
            wIdx < 2 ? 0.14 : 0.18,
            isGrass ? Math.min(0.85, (w.combinedSlipNorm - 0.62) * 1.1) : 0.12 + 0.73 * markLevel,
            isGrass ? (code === SURFACE_CODE.gravel ? 2 : 1) : 0
          );
          prevPt.copy(contactPt);
        } else if (!hasPrev || distSq >= 16.0) {
          prevPt.copy(contactPt);
          this.lastWheelSkidValid[wIdx] = true;
        }
      } else {
        this.lastWheelSkidValid[wIdx] = false;
      }
    }

    // 2. Tyre smoke, from how hard each tyre slides (`tyre-slide-fx.ts`), at a rate set by its level
    this.emitTyreSmoke(dt, carForward, carSpeedMs, wheels);

    // 3. Spray on a wet road, off the tyres on the road (render/tyre-spray.ts)
    for (let wIdx = 0; wIdx < 4; wIdx++) this.sprayWheels[wIdx].set(wheels[wIdx].worldPos.x, wheels[wIdx].zRoad, wheels[wIdx].worldPos.z);
    const onRoad = wheels.filter((w) => w.fzN > 100 && w.surfaceType !== 'grass' && w.surfaceKind !== 'gravel').length;
    if (onRoad > 0) {
      this.spray.emitCar('player', dt, this.sprayWheels, carForward, this.sprayVel.copy(carForward).multiplyScalar(carSpeedMs), this.wetness, this.playerLamp, onRoad / 4);
    }

    // 4. Off the paved road: stones off the gravel, clods, grass and mud off the grass, dust when dry
    //    (offtrack-debris.ts), on the GPU on Ultra and on the CPU otherwise
    const sink = this.debrisSink();
    const dw = this.debrisWheel;
    const flat = Math.hypot(carForward.x, carForward.z) || 1;
    dw.fx = carForward.x / flat;
    dw.fz = carForward.z / flat;
    const forceSlide = fxTest('slide');
    for (let wIdx = 0; wIdx < 4; wIdx++) {
      const w = wheels[wIdx];
      const vel = this.wheelVel[wIdx];
      dw.x = w.worldPos.x;
      dw.z = w.worldPos.z;
      dw.ground = w.zRoad;
      dw.code = w.fzN > 100 ? this.wheelCode(w) : SURFACE_CODE.air;
      dw.vx = vel.x;
      dw.vz = vel.z;
      // `?fxtest=slide`: the rear wheels spin and slide (fx-test.ts)
      const forced = forceSlide && wIdx >= 2;
      dw.slide = forced ? 1 : Math.min(1, w.slideSpeedMs / 8);
      dw.spin = forced ? 12 : Math.max(0, Math.abs(w.spinVel) * TREAD_RADIUS_M - Math.hypot(vel.x, vel.z));
      const cpu = sink === this.cpuDebris;
      this.playerDebris[wIdx].emit(dw, dt, this.wetness, cpu ? this.debrisRate : 1, sink, cpu ? this.debrisChunkRate : 1);
    }
  }

  /**
   * What a player's wheel stands on, for its effects (tyre-slide-fx.ts SURFACE_CODE). `?fxtest=gravel|grass|paved`
   * runs every wheel on that ground (fx-test.ts)
   */
  private wheelCode(w: SimWheelState): number {
    if (fxTest('gravel')) return SURFACE_CODE.gravel;
    if (fxTest('grass')) return SURFACE_CODE.grass;
    if (fxTest('paved')) return SURFACE_CODE.paved;
    return wheelSurfaceCode(w.surfaceType, Infinity, w.surfaceKind);
  }

  /** Where the debris goes this frame: Ultra's GPU particles when they run, else the CPU's pool */
  private debrisSink(): DebrisSink {
    const gpu = this.gpuSink;
    if (!gpu) return this.cpuDebris;
    if (this.gpuDebrisFor !== gpu || !this.gpuDebris) {
      this.gpuDebris = new GpuDebrisSink(gpu);
      // The player's car throws the most: each spawn twice the sink's own thickening
      this.gpuDebris.scale = 2;
      this.gpuDebrisFor = gpu;
    }
    return this.gpuDebris;
  }

  private readonly fieldNear: InterpolatedPeerState[] = [];
  private readonly fieldDist: number[] = [];
  private readonly fieldFwd = new THREE.Vector3();
  private readonly fieldRight = new THREE.Vector3();

  /**
   * The AI cars' debris on the CPU (on Ultra, ultra-particles.ts throws theirs on the GPU): the few nearest the camera,
   * within FIELD_DEBRIS_REACH_M, from each wheel's surface and slide in the field frame (`wheelFx`), fewer than the
   * player's. `?fxtest=aigravel|aigrass` runs their wheels on that ground (fx-test.ts)
   */
  private emitFieldDebris(dt: number, peers: readonly InterpolatedPeerState[]): void {
    if (this.gpuSink || !(dt > 0)) return;
    const ref = this.viewPosValid ? this.viewPos : this.playerPosValid ? this.playerPos : null;
    if (!ref) return;
    const forced = fxTest('aigravel') ? SURFACE_CODE.gravel : fxTest('aigrass') ? SURFACE_CODE.grass : null;
    const near = this.fieldNear;
    const dist = this.fieldDist;
    near.length = 0;
    dist.length = 0;
    for (const peer of peers) {
      const fx = peer.wheelFx;
      if (!fx || peer.ghost || peer.passThrough || peer.stale || peer.speedKmh < 7 || !this.isOpponentDrawn(peer.peerId)) continue;
      if (forced === null && !(fx.surface[0] >= 2 || fx.surface[1] >= 2 || fx.surface[2] >= 2 || fx.surface[3] >= 2)) continue;
      const d2 = peer.position.distanceToSquared(ref);
      if (d2 > FIELD_DEBRIS_REACH_M * FIELD_DEBRIS_REACH_M) continue;
      // Kept nearest first, at most FIELD_DEBRIS_CARS
      let at = near.length;
      while (at > 0 && dist[at - 1] > d2) at--;
      if (at >= FIELD_DEBRIS_CARS) continue;
      near.splice(at, 0, peer);
      dist.splice(at, 0, d2);
      if (near.length > FIELD_DEBRIS_CARS) {
        near.pop();
        dist.pop();
      }
    }
    const dw = this.debrisWheel;
    for (let n = 0; n < near.length; n++) {
      const peer = near[n];
      const fx = peer.wheelFx!;
      let st = this.peerDebris.get(peer.peerId);
      if (!st) this.peerDebris.set(peer.peerId, (st = { wheels: [new WheelDebris(), new WheelDebris(), new WheelDebris(), new WheelDebris()], seen: 0 }));
      st.seen = this.frameNo;
      const fwd = this.fieldFwd.set(0, 0, 1).applyQuaternion(peer.quaternion);
      fwd.y = 0;
      fwd.normalize();
      const right = this.fieldRight.crossVectors(fwd, THREE.Object3D.DEFAULT_UP).normalize();
      // Thinner further out
      const rate = this.debrisRate * FIELD_DEBRIS_SHARE * (1 - 0.6 * THREE.MathUtils.smoothstep(Math.sqrt(dist[n]), 20, FIELD_DEBRIS_REACH_M));
      const p = peer.position;
      for (let k = 0; k < 4; k++) {
        const along = k < 2 ? OPPONENT_FRONT_AXLE_M : -OPPONENT_REAR_AXLE_M;
        const across = k % 2 === 0 ? OPPONENT_HALF_TRACK_M : -OPPONENT_HALF_TRACK_M;
        dw.x = p.x + fwd.x * along + right.x * across;
        dw.z = p.z + fwd.z * along + right.z * across;
        dw.ground = p.y;
        dw.code = forced ?? fx.surface[k];
        dw.vx = peer.linearVelocity.x;
        dw.vz = peer.linearVelocity.z;
        dw.fx = fwd.x;
        dw.fz = fwd.z;
        dw.slide = THREE.MathUtils.smoothstep(fx.mark[k], 0.2, 0.9);
        dw.spin = 0;
        st.wheels[k].emit(dw, dt, this.wetness, rate, this.cpuDebris, (rate * this.debrisChunkRate) / this.debrisRate);
      }
    }
    for (const [id, st] of this.peerDebris) {
      if (this.frameNo - st.seen > 1) for (const w of st.wheels) w.reset();
      if (this.frameNo - st.seen > 600) this.peerDebris.delete(id);
    }
  }

  private readonly puffVel = new THREE.Vector3();

  /**
   * Smoke from tyres sliding past their grip, thickest from a locked wheel. Each wheel's level follows the tyre with a
   * short rise and fall (a single physics step past the peak gives at most one faint wisp), and puffs come at a rate
   * in proportion to it. A puff starts at the contact patch, carried a little way along by the air the wheel drags with it (the wheel's
   * own direction of travel, so a car sliding sideways leaves its smoke behind it, not ahead of its nose), and rises
   * slowly as it spreads.
   */
  private emitTyreSmoke(
    dt: number,
    carForward: THREE.Vector3,
    carSpeedMs: number,
    wheels: readonly [SimWheelState, SimWheelState, SimWheelState, SimWheelState]
  ): void {
    if (!(dt > 0)) return;
    // Water cools the tread and carries the rubber away: spray, not smoke, on a wet road
    const dry = 1 - THREE.MathUtils.smoothstep(this.wetness, 0.05, 0.2);
    const velBlend = 1 - Math.exp(-dt / 0.1);
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const prev = this.wheelPrevPos[i];
      const vel = this.wheelVel[i];
      const tx = (w.worldPos.x - prev.x) / dt;
      const ty = (w.worldPos.y - prev.y) / dt;
      const tz = (w.worldPos.z - prev.z) / dt;
      // A first frame or a jump (reset, teleport): the car's own speed and heading until it settles again
      if (!this.wheelVelValid || tx * tx + ty * ty + tz * tz > 150 * 150) vel.copy(carForward).multiplyScalar(carSpeedMs);
      else vel.set(vel.x + (tx - vel.x) * velBlend, vel.y + (ty - vel.y) * velBlend, vel.z + (tz - vel.z) * velBlend);
      prev.set(w.worldPos.x, w.worldPos.y, w.worldPos.z);

      // Paved run-off smokes as the road does
      const code = this.wheelCode(w);
      const onRoad = code === SURFACE_CODE.road || code === SURFACE_CODE.kerb || code === SURFACE_CODE.paved;
      // `?fxtest=smoke`: the rear tyres smoke as if they spun up (fx-test.ts)
      const forced = i >= 2 && fxTest('smoke') ? 1 : 0;
      const target = Math.max(forced, onRoad ? dry * tyreSmokeLevel(w.fzN, w.combinedSlipNorm, w.slideSpeedMs, w.lockShare) : 0);
      const level = this.smokeLevel[i];
      this.smokeLevel[i] = level + (target - level) * (1 - Math.exp(-dt / (target > level ? SMOKE_RISE_S : SMOKE_FALL_S)));
      const L = this.smokeLevel[i];
      if (L < 0.02) {
        this.smokeOwed[i] = 0;
        continue;
      }
      this.smokeOwed[i] = Math.min(3, this.smokeOwed[i] + dt * SMOKE_PUFFS_PER_S * L);
      while (this.smokeOwed[i] >= 1) {
        this.smokeOwed[i] -= 1;
        const pv = this.puffVel.copy(vel).multiplyScalar(0.25);
        pv.x += (Math.random() - 0.5) * 1.2;
        pv.y += 0.5 + Math.random() * 0.9;
        pv.z += (Math.random() - 0.5) * 1.2;
        this.spawnPuff(
          w.worldPos.x,
          w.zRoad + 0.15,
          w.worldPos.z,
          pv,
          0.35 + 0.25 * L,
          1.8 + 2.2 * L,
          0.8 + 1.2 * L,
          0xdfe2e5,
          0.1 + 0.3 * L,
          'smoke'
        );
      }
    }
    this.wheelVelValid = true;
  }

  private appendSkidQuad(
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    rightVec: THREE.Vector3,
    halfWidth: number,
    intensity: number,
    // 0 rubber, 1 a furrow in grass, 2 a furrow in gravel
    kind: 0 | 1 | 2
  ): void {
    const seg = this.skidHead % MAX_SKID_SEGMENTS;
    this.skidHead++;

    const vBase = seg * 4 * 3;
    const cBase = seg * 4 * 4;

    const l0x = p0.x - rightVec.x * halfWidth;
    const l0y = p0.y - rightVec.y * halfWidth;
    const l0z = p0.z - rightVec.z * halfWidth;
    const r0x = p0.x + rightVec.x * halfWidth;
    const r0y = p0.y + rightVec.y * halfWidth;
    const r0z = p0.z + rightVec.z * halfWidth;

    const l1x = p1.x - rightVec.x * halfWidth;
    const l1y = p1.y - rightVec.y * halfWidth;
    const l1z = p1.z - rightVec.z * halfWidth;
    const r1x = p1.x + rightVec.x * halfWidth;
    const r1y = p1.y + rightVec.y * halfWidth;
    const r1z = p1.z + rightVec.z * halfWidth;

    const pos = this.skidPositions;
    pos[vBase] = l0x;
    pos[vBase + 1] = l0y;
    pos[vBase + 2] = l0z;
    pos[vBase + 3] = r0x;
    pos[vBase + 4] = r0y;
    pos[vBase + 5] = r0z;
    pos[vBase + 6] = l1x;
    pos[vBase + 7] = l1y;
    pos[vBase + 8] = l1z;
    pos[vBase + 9] = r1x;
    pos[vBase + 10] = r1y;
    pos[vBase + 11] = r1z;

    const r = kind === 1 ? 0.28 : kind === 2 ? 0.2 : 0.06;
    const g = kind === 1 ? 0.2 : kind === 2 ? 0.18 : 0.06;
    const b = kind === 1 ? 0.12 : kind === 2 ? 0.15 : 0.07;
    const a = THREE.MathUtils.clamp(intensity, 0.12, 0.85);

    const col = this.skidColors;
    for (let k = 0; k < 4; k++) {
      const idx = cBase + k * 4;
      col[idx] = r;
      col[idx + 1] = g;
      col[idx + 2] = b;
      col[idx + 3] = a;
    }

    // Only this segment's floats go to the GPU, not the whole ring: the renderer merges a frame's neighbouring
    // segments into one upload, and a frame that wraps past the ring's end uploads its two ends separately
    const posAttr = this.skidGeom.attributes.position as THREE.BufferAttribute;
    const colAttr = this.skidGeom.attributes.color as THREE.BufferAttribute;
    posAttr.addUpdateRange(vBase, 12);
    posAttr.needsUpdate = true;
    colAttr.addUpdateRange(cBase, 16);
    colAttr.needsUpdate = true;
  }

  private readonly gravelColor = new THREE.Color();

  /** One thrown chunk into the CPU's pool, and its spread copies on High */
  private spawnChunks(c: DebrisChunk): void {
    if (this.debrisChunkSize !== 1) {
      c = Object.assign(this.chunkSized, c);
      c.size *= this.debrisChunkSize;
    }
    this.debrisPool.spawn(c);
    const k = this.chunkScratch;
    for (let n = 1; n < this.debrisThicken; n++) {
      Object.assign(k, c);
      k.x += (Math.random() - 0.5) * 0.2;
      k.z += (Math.random() - 0.5) * 0.2;
      k.vx += (Math.random() - 0.5) * 1.6;
      k.vy *= 0.7 + 0.6 * Math.random();
      k.vz += (Math.random() - 0.5) * 1.6;
      k.size *= 0.6 + 0.6 * Math.random();
      this.debrisPool.spawn(k);
    }
  }

  /** A soft puff of a linear colour (the debris' dust and mud spray); as `spawnPuff` */
  private spawnPuffRgb(wx: number, wy: number, wz: number, vel: THREE.Vector3, scale0: number, scale1: number, maxAge: number, r: number, g: number, b: number, alpha: number): void {
    this.spawnPuff(wx, wy, wz, vel, scale0, scale1, maxAge, this.gravelColor.setRGB(r, g, b).getHex(), alpha, 'dust');
  }

  /** One soft puff at (wx, wy, wz) moving at `vel` (m/s, copied) */
  private spawnPuff(
    wx: number,
    wy: number,
    wz: number,
    vel: THREE.Vector3,
    scale0: number,
    scale1: number,
    maxAge: number,
    colorHex: number,
    alpha: number,
    kind: 'smoke' | 'dust'
  ): void {
    if (this.gpuSink) {
      this.spawnGpuPuff(this.gpuSink, wx, wy, wz, vel, scale0, scale1, maxAge, colorHex, alpha, kind);
      return;
    }
    const budget = this.particleBudget;
    let idx: number;
    if (this.activeParticles < budget) {
      idx = this.activeParticles++;
    } else {
      idx = this.particleCursor % budget;
      this.particleCursor++;
    }
    const p = this.particles[idx];

    p.active = true;
    p.age = 0;
    p.maxAge = maxAge;
    p.pos.set(
      wx + (Math.random() - 0.5) * 0.22,
      wy,
      wz + (Math.random() - 0.5) * 0.22
    );
    p.vel.copy(vel);
    p.scale0 = scale0 * (0.8 + 0.4 * Math.random());
    p.scale1 = scale1 * (0.8 + 0.4 * Math.random());
    p.alpha = alpha;
    p.spin = Math.random() * Math.PI * 2;
    p.spinRate = (Math.random() - 0.5) * 1.2;
    p.color.setHex(colorHex);
    this.particleMesh.setColorAt(idx, p.color);
    this.particleColorDirty = true;
  }

  /** Ultra: the puff on the GPU, thicker (more of them round it), lit by the sun; smoke rises slowly as it spreads */
  private spawnGpuPuff(
    sink: GpuParticleSink,
    wx: number,
    wy: number,
    wz: number,
    vel: THREE.Vector3,
    scale0: number,
    scale1: number,
    maxAge: number,
    colorHex: number,
    alpha: number,
    kind: 'smoke' | 'dust'
  ): void {
    const g = this.gpuSpawn;
    const smoke = kind === 'smoke';
    g.x = wx + (Math.random() - 0.5) * 0.22;
    g.y = wy;
    g.z = wz + (Math.random() - 0.5) * 0.22;
    g.vx = vel.x;
    g.vy = vel.y;
    g.vz = vel.z;
    g.ground = wy - 0.15;
    g.life = maxAge * (smoke ? 1.2 : 1.1);
    g.size0 = scale0 * (0.8 + 0.4 * Math.random());
    g.size1 = scale1 * (0.8 + 0.4 * Math.random()) * (smoke ? 1.1 : 1);
    // Each spawn is `count` puffs on the GPU: each a little thinner, so the cloud has more shape than a wall
    g.alpha = alpha * (smoke ? 0.75 : 0.8);
    g.spin = Math.random() * Math.PI * 2;
    g.spinRate = (Math.random() - 0.5) * 1.2;
    g.glow = 0;
    g.glowFade = 0;
    this.gravelColor.setHex(colorHex);
    g.r = this.gravelColor.r;
    g.g = this.gravelColor.g;
    g.b = this.gravelColor.b;
    g.solidLight = 1;
    // The CPU's drag (2.2/s) towards still air; the smoke's heat lifts it a little
    g.drag = 2.2;
    g.gravity = 0;
    g.rise = smoke ? 0.3 : 0.05;
    g.bounce = 0;
    g.count = smoke ? sink.thicken.smoke : sink.thicken.dust;
    g.posJitter = smoke ? 0.25 : 0.2;
    g.velJitter = smoke ? 0.45 : 0.6;
    g.sizeJitter = 0.35;
    sink.spawn('soft', g);
  }

  private stepParticles(dt: number): void {
    const prevCount = this.particleMesh.count;
    if (this.activeParticles === 0) {
      if (prevCount !== 0) {
        this.particleMesh.count = 0;
        this.particleMesh.visible = false;
      }
      return;
    }

    const matArr = this.particleMesh.instanceMatrix.array as Float32Array;
    const drag = Math.max(0, 1.0 - 2.2 * dt);
    let i = 0;
    while (i < this.activeParticles) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        const last = --this.activeParticles;
        if (i < last) {
          const moved = this.particles[last];
          this.particles[i] = moved;
          this.particles[last] = p;
          this.particleMesh.setColorAt(i, moved.color);
          this.particleColorDirty = true;
        }
        continue;
      }

      const lifeT = p.age / p.maxAge;
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(drag);

      // Grows fast and then drifts out; fades in over the first 12 % of its life and thins out to nothing
      const grow = 1 - (1 - lifeT) * (1 - lifeT);
      const s = Math.max(0.01, THREE.MathUtils.lerp(p.scale0, p.scale1, grow));
      const off = i * 16;
      matArr[off] = s;
      matArr[off + 5] = s;
      matArr[off + 10] = s;
      matArr[off + 12] = p.pos.x;
      matArr[off + 13] = p.pos.y;
      matArr[off + 14] = p.pos.z;
      p.spin += p.spinRate * dt;
      this.puffAttr.setXY(i, p.alpha * THREE.MathUtils.smoothstep(lifeT, 0, 0.12) * Math.pow(1 - lifeT, 1.5), p.spin);
      i++;
    }

    this.particleMesh.count = this.activeParticles;
    this.particleMesh.visible = this.activeParticles > 0;
    if (this.activeParticles > 0) {
      // Only the live slots (packed at the front) go to the GPU, not the whole pool: the rest are not drawn
      const n = this.activeParticles;
      const matrices = this.particleMesh.instanceMatrix;
      matrices.clearUpdateRanges();
      matrices.addUpdateRange(0, n * 16);
      matrices.needsUpdate = true;
      this.puffAttr.clearUpdateRanges();
      this.puffAttr.addUpdateRange(0, n * 2);
      this.puffAttr.needsUpdate = true;
      if (this.particleColorDirty && this.particleMesh.instanceColor) {
        // A slot's colour is set whenever a particle comes to it (spawned or moved down), so only live slots need it
        const colors = this.particleMesh.instanceColor;
        colors.clearUpdateRanges();
        colors.addUpdateRange(0, n * 3);
        colors.needsUpdate = true;
        this.particleColorDirty = false;
      }
    }
  }

  private mapDriverToLivery(code: string): LiveryConfig {
    return liveryForDriverCode(code);
  }

  /** The livery the peer picked, or the one its driver code gives (AI, older clients, a player on the default) */
  private liveryOf(peer: InterpolatedPeerState): LiveryConfig {
    return chosenLiveryId(peer) !== null ? resolveLivery(peer.liveryId, peer.customLivery) : this.mapDriverToLivery(liveryCodeOf(peer));
  }

  /** The car the peer reports (AI and older clients: the AMR, which is what F1Physics2026 models) */
  private createOpponentRig(peer: InterpolatedPeerState): SimCarRig {
    const livery = this.liveryOf(peer);
    const ghost = Boolean(peer.ghost || peer.passThrough || peer.stale);
    // A ported car with liveries of its own races each driver in one of them (the ghost in the car's first)
    const skin = ghost ? null : opponentSkin(peer.vehicle, liveryCodeOf(peer), roomAiSlotOf(peer));
    const pooled = this.pool.get(poolKey(peer.vehicle, ghost))?.pop();
    const rig = pooled ?? buildOpponentRig(peer.vehicle, livery, skin, ghost);
    if (!ghost && !this.rigHeadlights.has(rig)) {
      const carId = peer.vehicle ? carForVehicle(peer.vehicle).id : 'lc26';
      const hl = new CarHeadlights(carId, { lightsOnly: true, pooledFlares: true });
      hl.attach(rig.chassisGroup);
      this.rigHeadlights.set(rig, hl);
    }
    if (pooled) {
      if (this.warmingGhost?.rig === pooled) {
        for (const m of this.warmingGhost.mats) m.opacity = GHOST_OPACITY;
        this.warmingGhost = null;
      }
      pooled.root.visible = true;
      pooled.root.userData.lcParked = false;
      if (!ghost) pooled.setLivery(livery);
    }
    rig.setSkin?.(skin);
    skipMatrixWalk(rig.root, rigOutOfWalk);
    return rig;
  }

  /**
   * During loading: fetch the opponents' model and build one racing and one ghost rig of it, parked out of sight but
   * visible so the loading screen's shader warm-up compiles them (and the ghost's translucent variants). Reports to the
   * loading screen's "opponents" task. Call `hidePrewarmed()` once the warm-up has drawn them.
   */
  public prewarm(vehicle: VehicleModelId | undefined): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const kind = rigKind(vehicle);
    let job = this.prewarms.get(kind);
    if (!job) {
      job = this.buildPrewarm(vehicle, kind);
      this.prewarms.set(kind, job);
    }
    // Each call reports to the loading screen once the rigs are there, not before
    return job.then((built) => {
      if (this.disposed) return;
      if (built) assetProgress.done('opponents');
      else assetProgress.fail('opponents');
    });
  }

  private buildPrewarm(vehicle: VehicleModelId | undefined, kind: string): Promise<boolean> {
    const template: Promise<unknown> =
      kind === 'f1'
        ? loadLc26Template(LC26_MODEL_URL, 'opponents')
        : kind === 'lc25'
          ? loadLc26Template(LC25_MODEL_URL, 'opponents')
          : // The car's GLB and the bodies the warm-up's drivers race in (a livery may bring its own)
            Promise.all([
              loadPortedTemplate(PORTED_ONLY[kind as PortedKind].url),
              ...PREWARM_DRIVERS.flatMap((code) => {
                const body = opponentSkin(vehicle, code)?.modelUrl;
                return body ? [loadPortedTemplate(body)] : [];
              }),
            ]);
    return template
      .then(() => {
        if (this.disposed) return false;
        // The rigs attach the cached template in their own `then`, registered before this one returns. One racing
        // rig per AI driver, in its livery, and one ghost
        const builds: { ghost: boolean; livery: LiveryConfig; skin: PortedSkin | null }[] = [
          ...PREWARM_DRIVERS.map((code) => ({
            ghost: false,
            livery: this.mapDriverToLivery(code),
            skin: opponentSkin(vehicle, code),
          })),
          { ghost: true, livery: LIVERIES[0], skin: null },
        ];
        for (const { ghost, livery, skin } of builds) {
          const rig = this.buildParked({ vehicle, livery, skin, ghost });
          const key = poolKey(vehicle, ghost);
          this.pool.set(key, [...(this.pool.get(key) ?? []), rig]);
        }
        // A task later the rigs have attached the cached models (each in its own promise callback)
        return new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 0));
      })
      .then((built) => {
        if (!built || this.disposed) return false;
        for (const rig of this.pool.get(poolKey(vehicle, true)) ?? []) ghostify(rig.root);
        return true;
      })
      .catch((err) => {
        if (this.disposed) return false;
        console.warn('Opponent cars not pre-warmed', err);
        // Not built: the next prewarm() of this kind tries again
        this.prewarms.delete(kind);
        return false;
      });
  }

  /**
   * The models of the cars about to share the grid (a race's lobby), fetched ahead of their rigs: a car put on the grid
   * before its model came was drawn as the grey stand-in box (playtest 2 Dec 2026, #8). Each model is fetched once
   * (the loaders keep it); nothing is built here, the rig takes the loaded model on its first frame
   */
  public preloadOpponents(cars: readonly { vehicle?: VehicleModelId; code: string }[]): void {
    for (const car of cars) {
      const kind = rigKind(car.vehicle);
      if (kind === 'f1') void loadLc26Template(LC26_MODEL_URL, 'opponents');
      else if (kind === 'lc25') void loadLc26Template(LC25_MODEL_URL, 'opponents');
      else {
        // The car's own body, and the one its driver's livery brings (a team's body)
        void loadPortedTemplate(PORTED_ONLY[kind].url);
        const body = opponentSkin(car.vehicle, car.code)?.modelUrl;
        if (body) void loadPortedTemplate(body);
      }
    }
  }

  /**
   * The rigs a race's field will need, built ahead while the grid forms (playtest 4 Dec 2026, #11): a solid rig for every
   * car of each model, and with `ghosts` a ghost for every one too. An online race's launch (and a stale or lagging car)
   * turns cars see-through, which swapped each to a ghost rig built on the spot: about ten at once at lights out, each
   * a model's clone and ~60 materials cloned, then patched and compiled in the race's first second (frames of 0.3-0.8 s,
   * then up to 2.5 s as the cars turned solid again). What the cars on the road, the pool and the queue already have is
   * not built again, so this can be asked every second. The rigs are built one every few frames in update(), parked
   * out of sight; a ghost takes its look a few frames later and, once the session's sweep has patched its materials, is
   * drawn once unseen (`stepFieldPrewarm`), so its programs are made before the lights.
   */
  public prewarmField(cars: readonly { vehicle?: VehicleModelId; code: string }[], ghosts: boolean): void {
    if (this.disposed) return;
    const want = new Map<string, { vehicle: VehicleModelId | undefined; solid: PrewarmBuild[]; ghosts: number }>();
    for (const car of cars) {
      const kind = rigKind(car.vehicle);
      let w = want.get(kind);
      if (!w) want.set(kind, (w = { vehicle: car.vehicle, solid: [], ghosts: 0 }));
      w.solid.push({ vehicle: car.vehicle, livery: this.mapDriverToLivery(car.code), skin: opponentSkin(car.vehicle, car.code), ghost: false });
      if (ghosts) w.ghosts++;
    }
    for (const [kind, w] of want) {
      // What the model has: a car on the road has its solid look, and its ghost once it has had one; the pool; the queue
      let solid = this.pool.get(poolKey(w.vehicle, false))?.length ?? 0;
      let ghost = this.pool.get(poolKey(w.vehicle, true))?.length ?? 0;
      for (const e of this.opponentCars.values()) {
        if (rigKind(e.vehicle) !== kind) continue;
        if (!e.ghost || e.spare) solid++;
        if (e.ghost || e.spare) ghost++;
      }
      for (const b of this.fieldQueue) if (rigKind(b.vehicle) === kind) b.ghost ? ghost++ : solid++;
      const ghostBuilds: PrewarmBuild[] = [];
      for (let i = ghost; i < w.ghosts; i++) ghostBuilds.push({ vehicle: w.vehicle, livery: LIVERIES[0], skin: null, ghost: true });
      // Ghosts ahead of the solid cars: the lights need them first
      const firstSolid = this.fieldQueue.findIndex((b) => !b.ghost);
      this.fieldQueue.splice(firstSolid < 0 ? this.fieldQueue.length : firstSolid, 0, ...ghostBuilds);
      for (let i = solid; i < w.solid.length; i++) this.fieldQueue.push(w.solid[i]);
    }
  }

  /** The field's rigs still to build or warm (prewarmField); 0 once they are ready */
  public fieldBuildsPending(): number {
    return this.fieldQueue.length + this.fieldGhosts.length + (this.warmingGhost ? 1 : 0);
  }

  /** One step of the field's prewarm a frame (prewarmField): an unseen ghost parked, a ghost's look, a draw or a build */
  private stepFieldPrewarm(): void {
    if (this.disposed) return;
    const warm = this.warmingGhost;
    if (warm) {
      // Drawn once: back where the pool keeps it
      this.warmingGhost = null;
      for (const m of warm.mats) m.opacity = GHOST_OPACITY;
      parkRig(warm.rig);
    }
    const inPool = (rig: SimCarRig) => this.pool.get(poolKey(this.prewarmBuilds.get(rig)?.vehicle, true))?.includes(rig) === true;
    for (let i = 0; i < this.fieldGhosts.length; i++) {
      const g = this.fieldGhosts[i];
      // Handed out meanwhile (its car turned ghost first): the car's own updates make its look
      if (!inPool(g.rig)) {
        this.fieldGhosts.splice(i--, 1);
        continue;
      }
      if (g.madeFrame < 0 && this.frameNo - g.builtFrame >= FIELD_LOOK_AFTER_FRAMES) {
        // Its model has attached (the template is cached): see-through now
        ghostify(g.rig.root);
        g.madeFrame = this.frameNo;
        return;
      }
      if (g.madeFrame >= 0 && this.frameNo - g.madeFrame >= FIELD_DRAW_AFTER_FRAMES && this.playerPosValid && !warm) {
        // Drawn once where the player's car is, fully see-through: the frame builds its programs (and uploads what it
        // brings), so the lights find them made. Its look again (a late part) first
        this.fieldGhosts.splice(i, 1);
        ghostify(g.rig.root);
        const mats = ghostMaterials(g.rig.root);
        for (const m of mats) m.opacity = 0;
        g.rig.root.position.copy(this.playerPos);
        g.rig.root.userData.lcParked = false;
        g.rig.root.visible = true;
        this.warmingGhost = { rig: g.rig, mats };
        return;
      }
    }
    if (!this.fieldQueue.length || this.frameNo - this.fieldBuiltFrame < FIELD_BUILD_EVERY_FRAMES) return;
    const b = this.fieldQueue.shift()!;
    this.fieldBuiltFrame = this.frameNo;
    const rig = this.buildParked(b);
    parkRig(rig);
    const key = poolKey(b.vehicle, b.ghost);
    this.pool.set(key, [...(this.pool.get(key) ?? []), rig]);
    if (b.ghost) this.fieldGhosts.push({ rig, builtFrame: this.frameNo, madeFrame: -1 });
  }

  /** One parked rig for the pool, out of sight (its model attaches a task later, from the cached template) */
  private buildParked(b: PrewarmBuild): SimCarRig {
    const { vehicle, livery, skin, ghost } = b;
    const rig = buildOpponentRig(vehicle, livery, skin, ghost);
    if (!ghost) {
      const carId = vehicle ? carForVehicle(vehicle).id : 'lc26';
      const hl = new CarHeadlights(carId, { lightsOnly: true, pooledFlares: true });
      hl.attach(rig.chassisGroup);
      this.rigHeadlights.set(rig, hl);
    }
    rig.root.position.set(0, -500, 0);
    if (skin?.modelUrl) this.ownBodyRigs.add(rig);
    this.group.add(rig.root);
    this.prewarmBuilds.set(rig, b);
    return rig;
  }

  /**
   * Builds the parked rigs again (the same cars in the same liveries) and resolves once their models are attached,
   * for the loading's warm-up compile, which calls it just before it patches and compiles them. Built at the start of
   * the loading, a rig took the session's patches as they came (the lamps' with the circuit's night, the probe grid's
   * with its sweeps, the dirt's last) while a rig built in the race takes them all at once in the session's order, and
   * the order is in each material's program: the warm-up compiled programs no raced car drew, and the first cars to
   * come near the player's built theirs in the race's first seconds (the tyres', the livery's, the discs'). Rigs
   * already handed out are left alone.
   */
  public renewPrewarmed(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    let renewed = 0;
    for (const rigs of this.pool.values()) {
      for (let i = 0; i < rigs.length; i++) {
        const b = this.prewarmBuilds.get(rigs[i]);
        if (!b) continue;
        this.dropOpponentRigs({ rig: rigs[i] });
        rigs[i] = this.buildParked(b);
        renewed++;
      }
    }
    if (!renewed) return Promise.resolve();
    // A task later the rigs have attached the cached models (each in its own promise callback)
    return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      if (this.disposed) return;
      for (const rigs of this.pool.values()) for (const rig of rigs) if (this.prewarmBuilds.get(rig)?.ghost) ghostify(rig.root);
    });
  }

  /** Parks the pooled rigs out of the render once the warm-up has compiled them */
  public hidePrewarmed(): void {
    for (const rigs of this.pool.values()) for (const rig of rigs) parkRig(rig);
  }

  private updateOpponentCars(dt: number, peers: InterpolatedPeerState[]): void {
    const activeIds = new Set<string>();
    // Max visible cars: each car's distances, then which are drawn (render/visible-cars.ts), before any is posed
    const slots = this.visSlots;
    slots.length = 0;
    const cam = this.mainViewValid ? this.mainViewPos : this.viewPosValid ? this.viewPos : this.playerPosValid ? this.playerPos : null;

    for (const peer of peers) {
      activeIds.add(peer.peerId);
      let entry = this.opponentCars.get(peer.peerId);
      // A car passing through the player's (an open race's fair-play rule), or not heard from for a while, is drawn as
      // the lap ghost is
      const ghost = Boolean(peer.ghost || peer.passThrough || peer.stale);
      if (entry && entry.vehicle !== peer.vehicle) {
        // The peer switched car: rebuild its rig with that car's materials
        this.dropOpponentRigs(entry);
        entry = undefined;
      } else if (entry && entry.ghost !== ghost) {
        // Became (or stopped being) a ghost: swap to the rig of the other look and keep this one for the way back.
        // In an open race a car changes look whenever it runs wide, so each car builds its second rig once at most
        const other = entry.spare ?? this.createOpponentRig(peer);
        if (!entry.spare) this.group.add(other.root);
        this.carPool.release(entry.rig.root);
        entry.pooled = false;
        entry.rig.root.visible = false;
        entry.spare = entry.rig;
        entry.rig = other;
        other.root.visible = true;
        entry.ghost = ghost;
        entry.ghostMats = undefined;
        entry.ghostCheckS = 0;
      }
      const liveryKey = liveryKeyOf(peer);
      if (!entry) {
        entry = {
          rig: this.createOpponentRig(peer),
          vehicle: peer.vehicle,
          ghost,
          wheelRot: 0,
          liveryKey,
          vis: { camDistM: 0, playerDistM: Infinity, followed: false, drawn: true, changedAtS: -Infinity },
        };
        this.opponentCars.set(peer.peerId, entry);
        this.group.add(entry.rig.root);
      } else if (!ghost && entry.liveryKey !== liveryKey) {
        // Picked another livery mid-session, or went back to the default: a ghost keeps its look until it is solid again
        entry.liveryKey = liveryKey;
        entry.ownBody = undefined;
        entry.rig.setLivery(this.liveryOf(peer));
      }
      entry.peer = peer;
      const vis = entry.vis;
      vis.followed = entry.focusFrame !== undefined && this.frameNo - entry.focusFrame < POOL_FOCUS_FRAMES;
      // Paused, the player's car stands where it was last driven: the cars around it stay drawn (no pop on pause)
      vis.playerDistM = this.playerPosSeen ? peer.position.distanceTo(this.playerPos) : Infinity;
      vis.camDistM = cam ? peer.position.distanceTo(cam) : 0;
      slots.push(vis);
    }
    this.drawnOpponents = selectVisibleCars(slots, this.maxVisibleCars, performance.now() / 1000, this.visOrder);
    for (const peer of peers) {
      const entry = this.opponentCars.get(peer.peerId);
      if (entry) this.poseOpponent(entry, peer, dt);
    }

    for (const [peerId, entry] of this.opponentCars.entries()) {
      if (!activeIds.has(peerId)) {
        this.dropOpponentRigs(entry);
        this.opponentCars.delete(peerId);
      }
    }
  }

  /**
   * Poses a car's rig for this frame from its peer state. A car Max visible cars hides is only kept current in the
   * cheap values its pose eases or integrates (wheel spin, body pitch and roll, disc heat, level of detail): hidden,
   * left out of the scene's matrix walk, and its rig, dirt, contact shadow and spray not updated
   */
  private poseOpponent(entry: OpponentCarEntry, peer: InterpolatedPeerState, dt: number): void {
    const hidden = !entry.vis.drawn;
    const carRig = entry.rig;
    carRig.root.userData.lcCulled = hidden;
    // (a ghost's own fade decides below whether a drawn ghost shows)
    carRig.root.visible = !hidden;
    const ghost = entry.ghost;
    // A late model load adds meshes to a ghost: look for them twice a second, not by walking the rig every frame
    if (ghost && !hidden && (entry.ghostCheckS = (entry.ghostCheckS ?? 0) - dt) <= 0) {
      ghostify(carRig.root);
      entry.ghostMats = ghostMaterials(carRig.root);
      entry.ghostCheckS = 0.5;
    }
    if (ghost && !hidden && entry.ghostMats) {
      // Fades out as it nears the player's car and is gone on top of it, so it never fills the cockpit
      const fade = this.playerPosValid ? ghostFade(peer.position.distanceTo(this.playerPos)) : 1;
      carRig.root.visible = fade > 0.004;
      for (const m of entry.ghostMats) m.opacity = GHOST_OPACITY * fade;
    }

    carRig.root.position.copy(peer.position);
    carRig.root.quaternion.copy(peer.quaternion);

    // Integrated, so the spokes turn smoothly with frame-time jitter and stop when the car does (paused, replay)
    const rpm = peer.wheelRPMs[0];
    const spinRadS = Number.isFinite(rpm) ? (rpm * 2 * Math.PI) / 60 : peer.speedKmh / 3.6 / 0.348;
    entry.wheelRot = (entry.wheelRot + spinRadS * dt) % (2 * Math.PI);
    const wheelRot = entry.wheelRot;
    // Eased: set straight from the pedals, the body snapped by up to 1.15° in a frame whenever the brake crossed 0.2
    const ease = 1 - Math.exp(-dt / OPPONENT_BODY_EASE_S);
    const wantPitch = peer.brake > 0.2 ? 0.012 : -peer.throttle * 0.008;
    const wantRoll = peer.steerAngle * 0.04;
    const pitchRad = (entry.bodyPitch = entry.bodyPitch === undefined ? wantPitch : entry.bodyPitch + (wantPitch - entry.bodyPitch) * ease);
    const rollRad = (entry.bodyRoll = entry.bodyRoll === undefined ? wantRoll : entry.bodyRoll + (wantRoll - entry.bodyRoll) * ease);

    // One telemetry object per opponent, refreshed in place (it was a ~70-field literal per car per frame)
    const syntheticTelemetry = (entry.telemetry ??= createPeerTelemetry());
    const speedMs = peer.speedKmh / 3.6;
    syntheticTelemetry.speedKmh = peer.speedKmh;
    syntheticTelemetry.speedMs = speedMs;
    // The car's own rpm and gear when it reports them (the AI field), else an estimate from its speed
    syntheticTelemetry.gear = peer.gear ?? Math.max(1, Math.min(8, Math.ceil(peer.speedKmh / 42)));
    syntheticTelemetry.rpm = peer.rpm ?? 8500 + (peer.speedKmh % 45) * 95;
    syntheticTelemetry.throttle = peer.throttle;
    syntheticTelemetry.brake = peer.brake;
    syntheticTelemetry.steering = THREE.MathUtils.clamp(steerNormOf(peer.steerAngle), -1, 1);
    syntheticTelemetry.activeAeroMode = peer.speedKmh > 250 && Math.abs(peer.steerAngle) < 0.05 ? 'X_MODE' : 'Z_MODE';
    syntheticTelemetry.icePowerKw = 400 * peer.throttle;
    syntheticTelemetry.mgukPowerKw = peer.throttle > 0.5 ? 250 : -80;
    syntheticTelemetry.totalPowerKw = 650 * peer.throttle;
    const braking = peer.brake > 0.2;
    entry.braking = braking;
    entry.flash = peer.flash === true;
    const heat = (entry.brakeHeat ??= new BrakeHeatEstimate());
    heat.step(peer.brake, speedMs, dt);
    const bt = syntheticTelemetry.brakeTempsC;
    for (let i = 0; i < 4; i++) bt[i] = heat.tempsC[i];
    syntheticTelemetry.trackDistanceM = peer.trackS;

    let wheels: WheelSeating | undefined;
    const isLow = this.graphicsQuality === 'low';
    const simpleOpp = isLow || this.simplerOpponents;
    if (peer.wheels) {
      wheels = entry.wheels ??= { ground: null, position: peer.position, quaternion: peer.quaternion };
      wheels.tyres = peer.wheels.tyres;
      wheels.ground = simpleOpp ? null : peer.wheels.ground;
      wheels.position = peer.position;
      wheels.quaternion = peer.quaternion;
      // Road samples under the treads, tyre shadows and opponent mesh LOD follow distance from the player's car
      if (this.playerPosValid) {
        const distM = peer.position.distanceTo(this.playerPos);
        wheels.detail = simpleOpp ? 0 : tyreDetailAt(distM);
        const enterM = simpleOpp ? OPPONENT_LOD1_LOW_ENTER_M : OPPONENT_LOD1_ENTER_M;
        const exitM = simpleOpp ? OPPONENT_LOD1_LOW_EXIT_M : OPPONENT_LOD1_EXIT_M;
        const prevLod = entry.lod ?? 0;
        const nextLod: 0 | 1 =
          prevLod === 0
            ? distM >= enterM
              ? 1
              : 0
            : distM <= exitM
              ? 0
              : 1;
        entry.lod = nextLod;
        wheels.lod = nextLod;
      } else {
        wheels.detail = simpleOpp ? 0 : 1;
        entry.lod = simpleOpp ? 1 : 0;
        wheels.lod = entry.lod;
      }
    }
    // Drawn by the instanced pool, except a ghost, a car a replay follows and one close to the player's car (where its
    // tyres deform: the pool draws them at rest). Enters past POOL_ENTER_M, leaves inside POOL_EXIT_M
    const focused = entry.focusFrame !== undefined && this.frameNo - entry.focusFrame < POOL_FOCUS_FRAMES;
    const distToPlayer = this.playerPosValid ? peer.position.distanceTo(this.playerPos) : Infinity;
    const ownBody = (entry.ownBody ??= Boolean(opponentSkin(peer.vehicle, liveryCodeOf(peer))?.modelUrl));
    const poolEnter = this.simplerOpponents && !Number.isFinite(POOL_NEAR_PARAM) ? POOL_SIMPLE_ENTER_M : POOL_ENTER_M;
    const poolExit = this.simplerOpponents && !Number.isFinite(POOL_NEAR_PARAM) ? POOL_SIMPLE_EXIT_M : POOL_EXIT_M;
    const pooled = this.carPoolOn && !entry.ghost && !ownBody && !focused && distToPlayer > (entry.pooled ? poolExit : poolEnter);
    if (entry.pooled && !pooled) this.carPool.release(carRig.root);
    entry.pooled = pooled;
    // Hidden: nothing below shows
    if (hidden) return;
    carRig.updateFromTelemetry(syntheticTelemetry, pitchRad, rollRad, wheelRot, dt, wheels);
    // Dirt from the surfaces under its wheels (a ghost stays clean)
    if (!entry.ghost) updateCarSurface(carRig.root, { surfaces: peer.wheelFx?.surface, speedMs, mud: this.wetness }, dt, performance.now());
    // On Low, wheels.ground is already null so seatContactShadow uses physics contact height with zero raycasts
    seatContactShadow(carRig.root, wheels);

    // Spray off an opponent on a wet road (the road under the player's car stands in for its own), less of it
    // the farther it is from the player, none past the tier's reach
    if (this.wetness > 0.12 && !peer.ghost && peer.speedKmh > 30) {
      const reach = this.spray.reachM;
      const distM = this.playerPosValid ? peer.position.distanceTo(this.playerPos) : 0;
      if (distM < reach) {
        const share = 1 - 0.7 * THREE.MathUtils.smoothstep(distM, OPPONENT_SPRAY_FULL_M, reach);
        const fwd = this.sprayFwd.set(0, 0, 1).applyQuaternion(peer.quaternion);
        const right = this.sprayRight.crossVectors(fwd, THREE.Object3D.DEFAULT_UP).normalize();
        const p = peer.position;
        const sw = this.sprayWheels;
        for (let k = 0; k < 4; k++) {
          const along = k < 2 ? OPPONENT_FRONT_AXLE_M : -OPPONENT_REAR_AXLE_M;
          const across = k % 2 === 0 ? OPPONENT_HALF_TRACK_M : -OPPONENT_HALF_TRACK_M;
          sw[k].set(p.x + fwd.x * along + right.x * across, p.y, p.z + fwd.z * along + right.z * across);
        }
        const lamp = (this.opponentLampsOn ? 1 : 0.3) + (braking ? 0.7 : 0);
        this.spray.emitCar(peer.peerId, dt, sw, fwd, this.sprayVel.copy(fwd).multiplyScalar(peer.speedKmh / 3.6), this.wetness, lamp, share);
      }
    }
  }

  /** Takes a car's rigs (the one drawn and the spare of its other look) out of the scene and off the GPU */
  private dropOpponentRigs(entry: { rig: SimCarRig; spare?: SimCarRig }): void {
    for (const rig of [entry.rig, entry.spare]) {
      if (!rig) continue;
      const hl = this.rigHeadlights.get(rig);
      if (hl) {
        hl.dispose();
        this.rigHeadlights.delete(rig);
      }
      this.carPool.forget(rig.root);
      this.group.remove(rig.root);
      // The rig's own dispose() only stops its updates: its canvases, geometry and materials (and the contact
      // shadow) would otherwise stay on the GPU for every car that ever left
      rig.dispose();
      disposeTree(rig.root);
    }
    entry.spare = undefined;
  }
}

/**
 * How closely an opponent's tyres follow the road (`WheelSeating.detail`) at a distance (m) from the player's car:
 * the kerb profile across and along each tread and the tyre shadows (four draw calls a car) close up, the profile
 * across only in the middle distance, the plane under each hub beyond, where a tread is a few pixels wide. The road
 * samples cost ~25 µs a car per frame at full detail, so the radii are generous (chase and TV shots frame cars well
 * away from the player's)
 */
/** The far level's handover (start, full) in px of a car's length on its render target; `?carFarPx` overrides */
function farPixelsFor(quality: 'low' | 'medium' | 'high', phone: boolean, simpler = false): [number, number] {
  const forced = typeof window === 'undefined' ? NaN : Number(new URLSearchParams(window.location.search).get('carFarPx') ?? NaN);
  if (Number.isFinite(forced)) return [forced, forced * 0.72];
  if (simpler) return [220, 155];
  return phone || quality !== 'high' ? [110, 80] : [72, 52];
}

/**
 * A car joins the instanced pool past this distance from the player's car (m) and leaves it inside the second.
 * `?carPoolNear=<m>` sets the first (checks of the pool's look up close)
 */
const POOL_NEAR_PARAM = typeof window === 'undefined' ? NaN : Number(new URLSearchParams(window.location.search).get('carPoolNear') ?? NaN);
const POOL_ENTER_M = Number.isFinite(POOL_NEAR_PARAM) ? Math.max(0, POOL_NEAR_PARAM) : 18;
const POOL_EXIT_M = Math.max(0, POOL_ENTER_M - 3);
const POOL_SIMPLE_ENTER_M = 9;
const POOL_SIMPLE_EXIT_M = 7;
/** Frames a car stays on its own rig after a replay camera last asked for it */
const POOL_FOCUS_FRAMES = 30;

/** Distance thresholds (m) for switching opponent cars between LOD0 (full detail) and LOD1 (simplified + micro-culled) */
const OPPONENT_LOD1_ENTER_M = 48;
const OPPONENT_LOD1_EXIT_M = 42;
/** On Low graphics, switch opponent cars to LOD1 much closer so packs of >4 cars stay vertex/draw-call light */
const OPPONENT_LOD1_LOW_ENTER_M = 12;
const OPPONENT_LOD1_LOW_EXIT_M = 8;

function tyreDetailAt(distanceM: number): 0 | 1 | 2 {
  return distanceM < 60 ? 2 : distanceM < 150 ? 1 : 0;
}

/** Telemetry stand-in for an opponent's rig; the per-frame fields are refreshed in updateOpponentCars */
function createPeerTelemetry(): CarTelemetry {
  return {
    speedKmh: 0,
    speedMs: 0,
    rpm: 8500,
    gear: 1,
    throttle: 0,
    brake: 0,
    clutch: 1,
    steering: 0,
    longitudinalG: 0,
    lateralG: 0,
    verticalG: 1,
    altitudeM: 1400,
    trackElevationM: 15,
    airDensityKgM3: 1.045,
    activeAeroMode: 'Z_MODE',
    autoXMode: true,
    downforceN: 10800,
    downforceKgf: 1100,
    frontDownforceN: 4500,
    rearDownforceN: 6300,
    groundEffectFactor: 1.3,
    dragN: 1800,
    icePowerKw: 0,
    mgukPowerKw: -80,
    totalPowerKw: 0,
    ersBatteryPercent: 75,
    manualOverrideActive: false,
    boostRemainingS: 0,
    turboBoostBar: 2.2,
    fuelKg: 35,
    tireSlipRatio: [0, 0, 0, 0],
    wheelSlipRatios: [0, 0, 0, 0],
    wheelSlipAnglesDeg: [0, 0, 0, 0],
    wheelLoadsN: [3500, 3500, 4200, 4200],
    wheelRideHeightsMm: [28, 28, 38, 38],
    suspensionTravelMm: [14, 14, 18, 18],
    suspensionVelocityMs: [0, 0, 0, 0],
    tireTempsC: [94, 94, 96, 96],
    tireWearPct: [2, 2, 3, 3],
    tireGripFactor: [1, 1, 1, 1],
    brakeTempsC: [340, 340, 320, 320],
    wheelSurfaces: ['asphalt', 'asphalt', 'asphalt', 'asphalt'],
    onKerbLeft: false,
    onKerbRight: false,
    offTrack: false,
    surface: 'asphalt',
    trackDistanceM: 0,
    trackProgress: 0,
    lateralOffsetM: 0,
    gapToRacingLineM: 0,
    headingErrorRad: 0,
    targetCornerSpeedKmh: 260,
    brakingUrgency: 0,
    currentSector: 1,
    currentTurnNumber: 0,
    currentTurnName: 'Main Straight',
    bankingDeg: 0,
    slopePercent: 0,
    lapCount: 1,
    currentLapTimeMs: 42500,
    lastLapTimeMs: null,
    bestLapTimeMs: null,
    sectorTimesMs: [0, 0, 0],
    bestSectorTimesMs: [null, null, null],
    topSpeedThisLapKmh: 310,
    allTimeTopSpeedKmh: 330,
    aiAutopilot: true,
    peers: [],
  };
}

/** What a parked rig is built from */
interface PrewarmBuild {
  vehicle: VehicleModelId | undefined;
  livery: LiveryConfig;
  skin: PortedSkin | null;
  ghost: boolean;
}

/** The field's prewarm (prewarmField): a rig built every this many frames, so none of them stacks up in one frame */
const FIELD_BUILD_EVERY_FRAMES = 4;
/** ... a ghost made see-through this many frames after it was built (its model attached from the cached template) */
const FIELD_LOOK_AFTER_FRAMES = 3;
/**
 * ... and drawn unseen this many frames after that: the see-through copies lose the session's patches the solid
 * materials had, and the session's sweep (every 30 frames) gives them back; drawn before it, they would be built twice
 */
const FIELD_DRAW_AFTER_FRAMES = 40;

/** Parks a pooled rig out of sight: hidden, and its ~80 nodes out of the scene's matrix walk until a car takes it */
function parkRig(rig: SimCarRig): void {
  rig.root.visible = false;
  rig.root.position.set(0, -500, 0);
  rig.root.userData.lcParked = true;
  skipMatrixWalk(rig.root, rigOutOfWalk);
}

/** A rig parked in the pool, or a car Max visible cars hides: its nodes stay out of the scene's matrix walk */
function rigOutOfWalk(root: THREE.Object3D): boolean {
  return root.userData.lcParked === true || root.userData.lcCulled === true;
}

/** The AI field's drivers (ai-opponents.ts AI_DRIVERS), whose liveries the pool is built in */
const PREWARM_DRIVERS = ['KIG', 'MUS', 'NYA', 'RUB', 'HUY'] as const;
/**
 * The models with no body of their own: their opponents wear the car's ported GLB (car-registry's `modelUrl`), on the
 * model's chassis and wheel lock. The AMG's GT3s race as the Mercedes-AMG GT3 Evo, the model's own car.
 */
const PORTED_ONLY = {
  'amg-gt3': { url: '/cars/amg-gt3-evo/model/amg-gt3-evo.glb', config: AMG_GT3_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['amg-gt3'] },
  'bmw-m6-gt3': { url: '/cars/bmw-m6-gt3/model/bmw-m6-gt3.glb', config: BMW_M6_GT3_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['bmw-m6-gt3'] },
  'mx5-gt4': { url: '/cars/mx5-gt4/model/mx5-gt4.glb', config: MX5_GT4_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['mx5-gt4'] },
  'aston-vantage-gte': { url: '/cars/aston-vantage-gte/model/aston-vantage-gte.glb', config: ASTON_VANTAGE_GTE_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['aston-vantage-gte'] },
  'porsche-911-rsr': { url: '/cars/porsche-911-rsr/model/porsche-911-rsr.glb', config: PORSCHE_911_RSR_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['porsche-911-rsr'] },
  'ferrari-488-gte': { url: '/cars/ferrari-488-gte/model/ferrari-488-gte.glb', config: FERRARI_488_GTE_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['ferrari-488-gte'] },
  'nissan-gtr-gt1': { url: '/cars/nissan-gtr-gt1/model/nissan-gtr-gt1.glb', config: NISSAN_GTR_GT1_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['nissan-gtr-gt1'] },
  liana: { url: '/cars/liana/model/liana.glb', config: SUZUKI_LIANA_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG.liana },
  'mtr-496r': { url: '/cars/mtr-496r/model/mtr-496r.glb', config: MTR_496R_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['mtr-496r'] },
  'zonda-c12r': { url: '/cars/zonda-c12r/model/zonda-c12r.glb', config: ZONDA_C12R_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['zonda-c12r'] },
  'ligier-jsp4': { url: '/cars/ligier-jsp4/model/ligier-jsp4.glb', config: LIGIER_JSP4_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['ligier-jsp4'] },
  'audi-r8-hit': { url: '/cars/audi-r8-hit/model/audi-r8-hit.glb', config: AUDI_R8_HIT_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['audi-r8-hit'] },
  'oreca-07': { url: '/cars/oreca-07/model/oreca-07.glb', config: ORECA_07_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['oreca-07'] },
  'vanwall-680': { url: '/cars/vanwall-680/model/vanwall-680.glb', config: VANWALL_680_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['vanwall-680'] },
  'lc-lmdh': { url: '/cars/lc-lmdh/model/lc-lmdh.glb', config: LC_LMDH_CONFIG, lockDeg: CAR_WHEEL_LOCKS_DEG['lc-lmdh'] },
  // No lock of its own in CAR_WHEEL_LOCKS_DEG yet: the default, as the player's own LC-GT3 turns its wheel
  'lc-gt3': { url: '/cars/lc-gt3/model/lc-gt3.glb', config: LC_GT3_CONFIG, lockDeg: carWheelLockDeg('lc-gt3') },
  'nissan-r33-jgtc': {
    url: '/cars/nissan-r33-jgtc/model/nissan-r33-jgtc.glb',
    config: NISSAN_R33_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['nissan-r33-jgtc'],
  },
  'nissan-r32-jtcc': {
    url: '/cars/nissan-r32-jtcc/model/nissan-r32-jtcc.glb',
    config: NISSAN_R32_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['nissan-r32-jtcc'],
  },
  'bmw-m1-procar': {
    url: '/cars/bmw-m1-procar/model/bmw-m1-procar.glb',
    config: BMW_M1_PROCAR_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['bmw-m1-procar'],
  },
  'vw-scirocco-gtx': {
    url: '/cars/vw-scirocco-gtx/model/vw-scirocco-gtx.glb',
    config: VW_SCIROCCO_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['vw-scirocco-gtx'],
  },
  'chaparral-2d': {
    url: '/cars/chaparral-2d/model/chaparral-2d.glb',
    config: CHAPARRAL_2D_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['chaparral-2d'],
  },
  'chaparral-2d-67': {
    url: '/cars/chaparral-2d-67/model/chaparral-2d-67.glb',
    config: CHAPARRAL_2D_67_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['chaparral-2d-67'],
  },
  'porsche-934-rsr': {
    url: '/cars/porsche-934-rsr/model/porsche-934-rsr.glb',
    config: PORSCHE_934_RSR_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['porsche-934-rsr'],
  },
  'copa-montana': {
    url: '/cars/copa-montana/model/copa-montana.glb',
    config: COPA_MONTANA_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['copa-montana'],
  },
  // The Ferrari; each driver's livery brings their team's car (`opponentSkin`)
  'f1-2007': {
    url: f12007BodyUrl('ferrari'),
    config: F12007_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG['f1-2007'],
  },
  ka100: {
    url: '/cars/ka100/model/ka100.glb',
    config: KA100_KART_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG.ka100,
  },
  cat04: {
    url: '/cars/cat04/model/cat04.glb',
    config: CAT04_CONFIG,
    lockDeg: CAR_WHEEL_LOCKS_DEG.cat04,
  },
} as const satisfies Partial<Record<VehicleModelId, { url: string; config: unknown; lockDeg: number }>>;
type PortedKind = keyof typeof PORTED_ONLY;
const isPortedKind = (vehicle: VehicleModelId | undefined): vehicle is PortedKind => vehicle !== undefined && vehicle in PORTED_ONLY;
/** Which opponent rig a model's AI cars get: a ported body (`PORTED_ONLY`), the LC25 body, or the 2026 car's */
const rigKind = (vehicle: VehicleModelId | undefined): PortedKind | 'f1' | 'lc25' =>
  vehicle === 'lc25' ? 'lc25' : isPortedKind(vehicle) ? vehicle : 'f1';
const poolKey = (vehicle: VehicleModelId | undefined, ghost: boolean) => `${rigKind(vehicle)}${ghost ? ':ghost' : ''}`;

export function opponentGtTyreBrand(vehicle: VehicleModelId | undefined): GtTyreBrand | null {
  if (!vehicle) return null;
  const def = anyCarForVehicle(vehicle);
  return def ? defaultGtTyreBrand(def.id, def.classId) : defaultGtTyreBrand(vehicle);
}

function buildOpponentRig(
  vehicle: VehicleModelId | undefined,
  livery: LiveryConfig,
  skin: PortedSkin | null,
  ghost: boolean
): SimCarRig {
  let rig: SimCarRig;
  const kind = rigKind(vehicle);
  if (kind === 'f1') {
    rig = createF1Car2026(livery, 'medium', undefined, { opponent: true });
  } else if (kind === 'lc25') {
    rig = createF1Car2026(livery, 'medium', LC25_MODEL_URL, { opponent: true, chassis: LC25_CAR_CONFIG.chassis });
  } else {
    const own = PORTED_ONLY[kind];
    rig = createPortedCarRig({
      url: own.url,
      chassis: own.config.chassis,
      steerLockDeg: own.lockDeg / 2,
      floor: staticFloorOf(own.config),
      gtSidewall: opponentGtTyreBrand(vehicle),
      opponent: true,
      // Its livery from the start: one that brings its own body loads that body, not the car's first
      skin,
    });
  }
  // A solid car's shadows and flares go to the field's shared pools; a ghost keeps its own, which it fades
  if (!ghost) poolCarFx(rig.root);
  addContactShadow(rig.root, vehicle);
  addCarShadowProxy(rig.root, vehicle);
  return rig;
}

/**
 * The code a car's livery goes by: an AI driver's own (its id, `ai_<code>`), as a race may show it under another when
 * the player's code is theirs (`aiRaceCodes`); anyone else's driver code
 */
function liveryCodeOf(peer: InterpolatedPeerState): string {
  return peer.isAiPeer && peer.peerId.startsWith('ai_') ? peer.peerId.slice(3) : peer.driverCode;
}

/** The livery the peer picked; null when it sent none or a local-only mod livery */
function chosenLiveryId(peer: InterpolatedPeerState): string | null {
  return typeof peer.liveryId === 'string' && peer.liveryId.length > 0 && !peer.liveryId.startsWith('mod:')
    ? peer.liveryId
    : null;
}

/** Everything a peer's livery is made from, as one string: a change repaints its car */
function liveryKeyOf(peer: InterpolatedPeerState): string {
  const id = chosenLiveryId(peer);
  if (id === null) return `code:${liveryCodeOf(peer)}`;
  const c = peer.customLivery;
  return id === 'custom' && c ? `custom:${c.primary}:${c.secondary}:${c.accent}` : id;
}

/**
 * The livery an opponent in a car with its own wears: one of the car's skins picked by the driver's code, so a driver
 * keeps theirs from race to race (null: the car's first, the paint its model was made in)
 */
function opponentSkin(vehicle: VehicleModelId | undefined, driverCode: string, aiSlot: number | null = null): PortedSkin | null {
  if (!vehicle) return null;
  return portedSkinFor(carForVehicle(vehicle).id, opponentCarSkin(vehicle, driverCode, aiSlot));
}

/** A room's AI driver's place in its roster (bot_1: 1), which picks its skin; null for any other car */
function roomAiSlotOf(peer: InterpolatedPeerState): number | null {
  if (!peer.bot) return null;
  const n = Number(peer.peerId.slice(peer.peerId.indexOf('_') + 1));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** lightCarMemory, read once a page: the opponents' sound asks every frame, and their bodies must not change mid-session */
let lightOpponents: boolean | undefined;
/** A car's liveries that keep its own body, per livery list */
const ownBodySkins = new WeakMap<readonly CarSkin[], readonly CarSkin[]>();

export function opponentCarSkin(
  vehicle: VehicleModelId | undefined,
  driverCode: string,
  aiSlot: number | null = null,
  light: boolean = (lightOpponents ??= lightCarMemory())
): CarSkin | null {
  if (!vehicle) return null;
  const car = carForVehicle(vehicle);
  const all = car.physics === vehicle ? car.skins : undefined;
  // A phone races them all on the car's own body: each livery that brings another (an F1 2007 team's car) is
  // another 145-270 MB of textures, and the warm-up alone loaded four of them (#283)
  let skins = all;
  if (light && all) {
    skins = ownBodySkins.get(all);
    if (!skins) {
      skins = all.filter((s) => !s.modelUrl || s.modelUrl === car.modelUrl);
      ownBodySkins.set(all, skins);
    }
  }
  if (!skins || skins.length < 2) return null;
  // A room's AI drivers each in a skin of their own, none of them the car's first
  if (aiSlot !== null) return skins[aiSlot % skins.length];
  let h = 0;
  for (const ch of driverCode) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return skins[h % skins.length];
}

/** The livery an opponent races in (`opponentSkin`), for what else it brings (its sound); null for a ghost or the first */
export function opponentLiveryOf(peer: InterpolatedPeerState): CarSkin | null {
  if (peer.ghost || peer.passThrough || peer.stale) return null;
  return opponentCarSkin(peer.vehicle, liveryCodeOf(peer), roomAiSlotOf(peer));
}

/** The translucent materials `ghostify` gave a car */
function ghostMaterials(root: THREE.Object3D): THREE.Material[] {
  const out: THREE.Material[] = [];
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m.userData.ghost) out.push(m);
  });
  return out;
}

/** Makes a car translucent (the best-lap ghost); new meshes from a late model load are caught on later calls */
function ghostify(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    // A ghost casts no shadow: its contact shadow's flat quad, made see-through and given Ultra's rim (bright on a
    // surface seen edge-on), drew a pale rectangle on the road under it
    if (mesh.name === 'CarShadowProxy' || mesh.name === 'ContactShadow') {
      mesh.visible = false;
      return;
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.every((m) => m.userData.ghost)) return;
    const next = mats.map((m) => {
      if (m.userData.ghost) return m;
      const g = m.clone();
      g.transparent = true;
      g.opacity = GHOST_OPACITY;
      g.depthWrite = false;
      g.userData.ghost = true;
      // The clone drops the patches that give carbon's anisotropic lobe its direction; on a part without UVs three's
      // own direction is a zero vector (and WebGPU warns about the missing UVs). A see-through ghost needs no lobe.
      if ((g as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) (g as THREE.MeshPhysicalMaterial).anisotropy = 0;
      // Ultra's outline on WebGPU (webgpu/ghost-rim.ts); nothing on WebGL
      applyNodePatch('ghost-rim', g);
      return g;
    });
    mesh.material = Array.isArray(mesh.material) ? next : next[0];
  });
}

/**
 * The effects' root never moves: fixed, it no longer forces a world-matrix update on every node under it each render
 * (the nodes that move keep their own automatic updates)
 */
function makeFxGroup(): THREE.Group {
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  return group;
}
